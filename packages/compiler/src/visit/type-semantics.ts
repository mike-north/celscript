import ts from "typescript";
import type { StringDomain } from "../packs/types.js";
import {
  isArrayLikeReceiverType,
  isAssignableToString,
  isBrandedType,
  isOpaqueType,
  typeHasKnownListSemanticsType,
  typeHasStringLengthSemanticsType,
  unwrapParens,
} from "../recognizers.js";
import type {
  CelResultFamily,
  EmitContext,
  RelationalFamilies,
  RelationalFamily,
} from "./types.js";
import {
  isIntOrUintCallee,
  setsEqual,
  unwrapTransparentExpression,
} from "./utils.js";

// ─── Branded Arithmetic Allowances ──────────────────────────────────────────

export function isAllowedBrandedPlus(left: ts.Type, right: ts.Type): boolean {
  return (
    (isBrandedType(left, "Timestamp") && isBrandedType(right, "Duration")) ||
    (isBrandedType(left, "Duration") && isBrandedType(right, "Duration")) ||
    (isBrandedType(left, "Bytes") && isBrandedType(right, "Bytes"))
  );
}

export function isAllowedBrandedMinus(left: ts.Type, right: ts.Type): boolean {
  return (
    (isBrandedType(left, "Timestamp") && isBrandedType(right, "Timestamp")) ||
    (isBrandedType(left, "Timestamp") && isBrandedType(right, "Duration")) ||
    (isBrandedType(left, "Duration") && isBrandedType(right, "Duration"))
  );
}

// ─── Base Constraint / Branded Detection ────────────────────────────────────

export function typeWithBaseConstraint(checker: ts.TypeChecker, t: ts.Type): ts.Type {
  return checker.getBaseConstraintOfType(t) ?? t;
}

export function typeHasAnyBrandedCelType(checker: ts.TypeChecker, t: ts.Type): boolean {
  return (
    typeCanBeBrandedType(t, "Timestamp", checker) ||
    typeCanBeBrandedType(t, "Duration", checker) ||
    typeCanBeBrandedType(t, "Bytes", checker)
  );
}

export function typeCanBeBrandedType(
  t: ts.Type,
  brandName: "Timestamp" | "Duration" | "Bytes",
  checker?: ts.TypeChecker,
): boolean {
  if (isBrandedType(t, brandName)) return true;
  const constraint = checker?.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) return typeCanBeBrandedType(constraint, brandName, checker);
  if (t.isUnion()) return t.types.some((part) => typeCanBeBrandedType(part, brandName, checker));
  if (t.isIntersection()) {
    return t.types.some((part) => typeCanBeBrandedType(part, brandName, checker));
  }
  return false;
}

// ─── CEL Result Family Classification ───────────────────────────────────────

export function conditionalBranchesHaveCompatibleCelType(
  checker: ts.TypeChecker,
  whenTrue: ts.Expression,
  whenFalse: ts.Expression,
): boolean {
  const trueType = checker.getTypeAtLocation(whenTrue);
  const falseType = checker.getTypeAtLocation(whenFalse);
  return typesHaveCompatibleCelFamilies(checker, trueType, falseType);
}

export function nullishBranchesHaveCompatibleCelType(
  checker: ts.TypeChecker,
  left: ts.Expression,
  fallback: ts.Expression,
): boolean {
  const leftType = checker.getTypeAtLocation(left);
  const fallbackType = checker.getTypeAtLocation(fallback);
  return typesHaveCompatibleCelFamilies(checker, leftType, fallbackType);
}

export function typesHaveCompatibleCelFamilies(
  checker: ts.TypeChecker,
  leftType: ts.Type,
  rightType: ts.Type,
): boolean {
  if (isOpaqueType(leftType) || isOpaqueType(rightType)) return true;

  const leftFamilies = celResultFamilies(checker, leftType, new Set());
  const rightFamilies = celResultFamilies(checker, rightType, new Set());
  if (leftFamilies === null || rightFamilies === null) return true;

  const leftNonNull = withoutNullFamily(leftFamilies);
  const rightNonNull = withoutNullFamily(rightFamilies);
  if (leftNonNull.size === 0 || rightNonNull.size === 0) return true;
  return setsEqual(leftNonNull, rightNonNull);
}

export function commonKnownCelResultFamilies(
  checker: ts.TypeChecker,
  expressions: readonly ts.Expression[],
): Set<CelResultFamily> | false | null {
  let expected: Set<CelResultFamily> | null = null;
  for (const expression of expressions) {
    const type = checker.getTypeAtLocation(expression);
    if (isOpaqueType(type)) return null;

    const families = celResultFamilies(checker, type, new Set());
    if (families === null) return null;

    const nonNull = withoutNullFamily(families);
    if (nonNull.size === 0) continue;
    if (expected === null) {
      expected = nonNull;
      continue;
    }
    if (!setsEqual(expected, nonNull)) return false;
  }
  return expected;
}


export function celResultFamilies(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): Set<CelResultFamily> | null {
  if (seen.has(t)) return null;
  seen.add(t);
  if (isOpaqueType(t)) return null;
  if (t.isUnion()) {
    const result = new Set<CelResultFamily>();
    for (const part of t.types) {
      const partFamilies = celResultFamilies(checker, part, new Set(seen));
      if (partFamilies === null) return null;
      for (const family of partFamilies) result.add(family);
    }
    return result;
  }
  if (isBrandedType(t, "Timestamp")) return new Set(["timestamp"]);
  if (isBrandedType(t, "Duration")) return new Set(["duration"]);
  if (isBrandedType(t, "Bytes")) return new Set(["bytes"]);
  if (t.isIntersection()) {
    const result = new Set<CelResultFamily>();
    for (const part of t.types) {
      const partFamilies = celResultFamilies(checker, part, new Set(seen));
      if (partFamilies === null) continue;
      for (const family of partFamilies) result.add(family);
    }
    return result.size === 0 ? null : result;
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return celResultFamilies(checker, constraint, seen);
  }
  if (t.flags & ts.TypeFlags.StringLike) return new Set(["string"]);
  if (t.flags & ts.TypeFlags.NumberLike) return new Set(["number"]);
  if (t.flags & ts.TypeFlags.BooleanLike) return new Set(["boolean"]);
  if (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) {
    return new Set(["null"]);
  }
  if (typeHasKnownListSemanticsType(checker, t, new Set())) return new Set(["list"]);
  if (t.flags & ts.TypeFlags.Object) return new Set(["object"]);
  return null;
}

export function withoutNullFamily(families: Set<CelResultFamily>): Set<CelResultFamily> {
  return new Set([...families].filter((family) => family !== "null"));
}

// ─── Relational Family Analysis ─────────────────────────────────────────────

export function relationalFamiliesForExpression(
  expr: ts.Expression,
  ctx: EmitContext,
): RelationalFamilies {
  const arithmeticFamily = brandedArithmeticRelationalFamily(expr, ctx.checker);
  if (arithmeticFamily !== null) {
    return { kind: "orderable", families: new Set([arithmeticFamily]) };
  }
  return relationalFamilies(ctx.checker, ctx.checker.getTypeAtLocation(expr));
}

export function brandedArithmeticRelationalFamily(
  expr: ts.Expression,
  checker: ts.TypeChecker,
): "timestamp" | "duration" | "bytes" | null {
  const unwrapped = unwrapParens(expr);
  if (!ts.isBinaryExpression(unwrapped)) return null;
  const left = checker.getTypeAtLocation(unwrapped.left);
  const right = checker.getTypeAtLocation(unwrapped.right);
  const leftBrand = brandedRelationalFamilyFromType(left);
  const rightBrand = brandedRelationalFamilyFromType(right);
  if (unwrapped.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    if (leftBrand === "timestamp" && rightBrand === "duration") {
      return "timestamp";
    }
    if (leftBrand === "duration" && rightBrand === "duration") {
      return "duration";
    }
    if (leftBrand === "bytes" && rightBrand === "bytes") {
      return "bytes";
    }
  }
  if (unwrapped.operatorToken.kind === ts.SyntaxKind.MinusToken) {
    if (leftBrand === "timestamp" && rightBrand === "timestamp") {
      return "duration";
    }
    if (leftBrand === "timestamp" && rightBrand === "duration") {
      return "timestamp";
    }
    if (leftBrand === "duration" && rightBrand === "duration") {
      return "duration";
    }
  }
  return null;
}

export function relationalFamilies(checker: ts.TypeChecker, t: ts.Type): RelationalFamilies {
  if (isOpaqueType(t)) return { kind: "opaque" };
  const brandFamily = brandedRelationalFamilyFromType(t);
  if (brandFamily !== null) {
    return { kind: "orderable", families: new Set([brandFamily]) };
  }
  if (t.isUnion()) {
    const families = new Set<RelationalFamily>();
    for (const part of t.types) {
      const partFamilies = relationalFamilies(checker, part);
      if (partFamilies.kind !== "orderable") return partFamilies;
      for (const family of partFamilies.families) families.add(family);
    }
    return { kind: "orderable", families };
  }
  if (t.isIntersection()) {
    const families = new Set<RelationalFamily>();
    for (const part of t.types) {
      const partFamilies = relationalFamilies(checker, part);
      if (partFamilies.kind !== "orderable") continue;
      for (const family of partFamilies.families) families.add(family);
    }
    return families.size > 0 ? { kind: "orderable", families } : { kind: "unsupported" };
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) return relationalFamilies(checker, constraint);
  if (t.flags & ts.TypeFlags.NumberLike) {
    return { kind: "orderable", families: new Set(["number"]) };
  }
  if (t.flags & ts.TypeFlags.StringLike) {
    return { kind: "orderable", families: new Set(["string"]) };
  }
  if (t.flags & ts.TypeFlags.BooleanLike) {
    return { kind: "orderable", families: new Set(["boolean"]) };
  }
  return { kind: "unsupported" };
}

export function brandedRelationalFamilyFromType(t: ts.Type): "timestamp" | "duration" | "bytes" | null {
  if (isBrandedType(t, "Timestamp")) {
    return "timestamp";
  }
  if (isBrandedType(t, "Duration")) {
    return "duration";
  }
  if (isBrandedType(t, "Bytes")) {
    return "bytes";
  }
  return null;
}

// ─── String Method/Value Semantics ──────────────────────────────────────────

export function typeHasStringValueSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasStringValueSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

export function typeHasKnownStringCastSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasKnownStringCastSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

export function typeHasKnownNumberCastSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasKnownNumberCastSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

export function typeHasKnownBooleanCastSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasKnownBooleanCastSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

export function typeHasKnownStringCastSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t) || isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) => typeHasKnownStringCastSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasKnownStringCastSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownStringCastSemanticsType(checker, constraint, seen);
  }
  return hasStringCastPrimitiveSemantics(t);
}

export function typeHasKnownNumberCastSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) => typeHasKnownNumberCastSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasKnownNumberCastSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownNumberCastSemanticsType(checker, constraint, seen);
  }
  return (t.flags & ts.TypeFlags.NumberLike) !== 0;
}

export function typeHasKnownBooleanCastSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) => typeHasKnownBooleanCastSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasKnownBooleanCastSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownBooleanCastSemanticsType(checker, constraint, seen);
  }
  return (t.flags & ts.TypeFlags.BooleanLike) !== 0;
}

export function hasStringCastPrimitiveSemantics(t: ts.Type): boolean {
  // Null is included: JS String(null) === "null". The emitter handles null
  // specially (emitting the literal "null") because CEL has no string(null)
  // overload. Number is included too; dynamic number args are rejected later
  // (G5) once we know whether the expression is a static literal or an int/uint
  // call — the type gate alone is not enough to make that determination.
  const safeFlags =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.Null;
  return (t.flags & safeFlags) !== 0;
}

export function typeHasStringValueSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return true;
  if (isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) => typeHasStringValueSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasStringValueSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasStringValueSemanticsType(checker, constraint, seen);
  }
  return isAssignableToString(t) || checker.isTypeAssignableTo(t, checker.getStringType());
}

/**
 * Guard JS method lowerings whose names overlap across strings, lists, and
 * user objects. Opaque receivers preserve the untyped/browser fallback, but
 * known non-equivalent receivers are rejected before emitting CEL.
 */
export function typeHasStringMethodSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasStringMethodSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

export function typeHasKnownStringSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) => typeHasKnownStringSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasKnownStringSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownStringSemanticsType(checker, constraint, seen);
  }
  return isAssignableToString(t) || checker.isTypeAssignableTo(t, checker.getStringType());
}

export function typeCanBeKnownStringSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.some((part) => typeCanBeKnownStringSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeCanBeKnownStringSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeCanBeKnownStringSemanticsType(checker, constraint, seen);
  }
  return isAssignableToString(t) || checker.isTypeAssignableTo(t, checker.getStringType());
}

export function typeHasStringMethodSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return true;
  if (isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) => typeHasStringMethodSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasStringMethodSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasStringMethodSemanticsType(checker, constraint, seen);
  }
  return isAssignableToString(t) || checker.isTypeAssignableTo(t, checker.getStringType());
}

// ─── List Method Semantics ──────────────────────────────────────────────────

export function typeHasListMethodSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasListMethodSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

/**
 * True iff the type, or ANY union/intersection branch of the type
 * (recursively), is an array-like type (mutable or readonly array, tuple).
 *
 * Motivation (P1): JS `for-in` over an array yields index strings ("0",
 * "1", …) while CEL `.exists` on a list iterates *values*. Similarly, JS
 * `in` over an array checks index-property presence while CEL `in` checks
 * value membership. Both diverge if any reachable runtime type is an array.
 * `typeHasKnownListSemanticsType` uses `.every()` for unions, so a union
 * like `string[] | Record<string, T>` returns `false` and slips through.
 * This helper uses `.some()` so the mixed union case is caught.
 *
 * Uses `isArrayLikeReceiverType` at the leaf (which covers mutable arrays,
 * readonly arrays, and tuples via `isArrayType` / `isArrayLikeType` /
 * `isTupleType`) with an explicit string-exclusion guard matching the
 * pattern in `typeHasKnownListSemanticsType` — strings have numeric index
 * signatures so `isArrayLikeType` would otherwise match them.
 *
 * The intersection arm mirrors `typeHasKnownListSemanticsType`: if any
 * constituent of an intersection is array-like, the whole intersection is
 * treated as array-like for the purposes of this P1 guard.
 */
export function typeHasArrayBranchType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen = new Set<ts.Type>(),
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (t.isUnion()) {
    return t.types.some((part) => typeHasArrayBranchType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasArrayBranchType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasArrayBranchType(checker, constraint, new Set(seen));
  }
  // Strings have numeric index signatures and would satisfy isArrayLikeType;
  // exclude them explicitly so `for-in` over a string receiver continues to
  // be caught by its own dedicated guard rather than the array guard.
  if (checker.isTypeAssignableTo(t, checker.getStringType())) return false;
  return isArrayLikeReceiverType(checker, t);
}

/**
 * True iff the type includes `null` or `undefined` as a union branch.
 *
 * Motivation (P1): JS `for-in` over `null`/`undefined` is a well-defined
 * no-op (zero iterations). CEL `.exists` on `null` throws a runtime error.
 * The two behaviours diverge, so we must reject when the receiver type
 * admits a null/undefined value.
 *
 * Reuses the `isNullishType` leaf predicate defined elsewhere in this file.
 */
export function typeIncludesNullOrUndefined(t: ts.Type, seen = new Set<ts.Type>()): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isNullishType(t)) return true;
  if (t.isUnion()) {
    return t.types.some((part) => typeIncludesNullOrUndefined(part, new Set(seen)));
  }
  return false;
}

// ─── Concat Semantics ───────────────────────────────────────────────────────

export function typeHasKnownConcatArraySemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasKnownConcatArraySemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

export function typeHasKnownConcatScalarSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasKnownConcatScalarSemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

export function typeHasKnownConcatArraySemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (hasNonTrueConcatSpreadableOverride(checker, t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeHasKnownConcatArraySemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasKnownConcatArraySemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownConcatArraySemanticsType(checker, constraint, seen);
  }
  if (checker.isTypeAssignableTo(t, checker.getStringType())) return false;
  return isArrayLikeReceiverType(checker, t);
}

export function typeHasKnownConcatScalarSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeHasKnownConcatScalarSemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.every((part) =>
      typeHasKnownConcatScalarSemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownConcatScalarSemanticsType(checker, constraint, seen);
  }
  if (typeLooksConcatSpreadable(t) || hasNonFalseConcatSpreadableOverride(checker, t)) {
    return false;
  }
  return !isArrayLikeReceiverType(checker, t);
}

export function typeLooksConcatSpreadable(t: ts.Type): boolean {
  const symbolName = t.getSymbol()?.name ?? t.aliasSymbol?.name;
  return symbolName === "ConcatArray";
}

export function hasNonTrueConcatSpreadableOverride(checker: ts.TypeChecker, t: ts.Type): boolean {
  const spreadable = concatSpreadableProperty(t);
  if (!spreadable) return false;
  const spreadableType = checker.getTypeOfSymbol(spreadable);
  return checker.typeToString(spreadableType) !== "true";
}

export function hasNonFalseConcatSpreadableOverride(checker: ts.TypeChecker, t: ts.Type): boolean {
  const spreadable = concatSpreadableProperty(t);
  if (!spreadable) return false;
  const spreadableType = checker.getTypeOfSymbol(spreadable);
  return checker.typeToString(spreadableType) !== "false";
}

export function concatSpreadableProperty(t: ts.Type): ts.Symbol | undefined {
  return t
    .getProperties()
    .find((prop) => prop.escapedName.toString().includes("isConcatSpreadable"));
}

export function typeHasListMethodSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return true;
  if (t.isUnion()) {
    return t.types.every((part) => typeHasListMethodSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasListMethodSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasListMethodSemanticsType(checker, constraint, seen);
  }
  if (checker.isTypeAssignableTo(t, checker.getStringType())) return false;
  return isArrayLikeReceiverType(checker, t);
}

export function typeHasSequenceIndexSemantics(checker: ts.TypeChecker, t: ts.Type): boolean {
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    const nonNullish = t.types.filter((part) => !isNullishType(part));
    return (
      nonNullish.length > 0 &&
      nonNullish.every((part) => typeHasSequenceIndexSemantics(checker, part))
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasSequenceIndexSemantics(checker, part));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) return typeHasSequenceIndexSemantics(checker, constraint);
  return isAssignableToString(t) || isArrayLikeReceiverType(checker, t);
}

// ─── Nullish / Null / Double Checks ────────────────────────────────────────

export function isNullishType(t: ts.Type): boolean {
  return (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0;
}

// ─── Numeric Operator Semantics ─────────────────────────────────────────────

/**
 * True iff unary numeric operators can preserve TypeScript/CEL value
 * equivalence for every statically-known value of `expr`.
 *
 * JavaScript permits coercive forms such as `+"1"` and `-true`; CEL does
 * not. Opaque operands keep the legacy untyped fallback, but once the
 * TypeChecker proves a non-numeric branch exists we reject instead of
 * emitting CEL that will fail or compute a different value.
 */
export function typeHasNumericOperatorSemantics(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  return typeHasNumericOperatorSemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

export function typeHasKnownNumericOperatorSemantics(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  return typeHasKnownNumericOperatorSemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

export function typeHasNumericOperatorSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return true;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeHasNumericOperatorSemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasNumericOperatorSemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasNumericOperatorSemanticsType(checker, constraint, seen);
  }
  return checker.isTypeAssignableTo(t, checker.getNumberType());
}

export function typeHasKnownNumericOperatorSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeHasKnownNumericOperatorSemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasKnownNumericOperatorSemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownNumericOperatorSemanticsType(checker, constraint, seen);
  }
  return checker.isTypeAssignableTo(t, checker.getNumberType());
}

// ─── Object Identity / Equality Checks ─────────────────────────────────────

/**
 * True iff any constituent of `t` is an object, array, tuple, or map type
 * whose JavaScript `===` semantics would diverge from CEL `==`. CEL `==` is
 * structural for maps and lists, while JS `===` is reference identity.
 *
 * Pure-primitive constituents (string, number, boolean, null, undefined,
 * bigint, symbol) and branded string types (`Timestamp`, `Duration`, `Bytes`)
 * are excluded — their `===` semantics already match CEL `==`. Opaque types
 * (`any`/`unknown`/`never`) short-circuit to false so the existing untyped
 * fallback continues to lower unchanged.
 *
 * Used by the strict-equality guard in `emitBinary` to reject expressions
 * where TypeScript and the compiled CEL would evaluate to different values
 * for the same input.
 */
export function typeHasObjectIdentityBranch(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  const primitiveFlags =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.ESSymbolLike |
    ts.TypeFlags.Null |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Void;
  if ((t.flags & primitiveFlags) !== 0) return false;
  if (
    isBrandedType(t, "Timestamp") ||
    isBrandedType(t, "Duration") ||
    isBrandedType(t, "Bytes")
  ) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.some((part) =>
      typeHasObjectIdentityBranch(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasObjectIdentityBranch(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasObjectIdentityBranch(checker, constraint, seen);
  }
  return (t.flags & ts.TypeFlags.Object) !== 0;
}

// ─── Interpolation / Static Type Checks ────────────────────────────────────

/**
 * True iff every possible value of `t` is a primitive that CEL's `string()`
 * cast can render — i.e. a defined primitive, not a list/map and not
 * TypeScript's `undefined`/`void`, which CEL has no value for. Used to reject
 * template interpolations whose operand would otherwise fail or diverge when
 * lowered through `string(...)`.
 *
 * `any`/`unknown`/`never` short-circuit to true so the syntactic emitter
 * (untyped fallback) is unchanged. For unions, every branch must be
 * interpolable — a single object branch poisons the whole template span.
 */
export function isInterpolableType(t: ts.Type): boolean {
  const opaque = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  if (t.flags & opaque) return true;
  if (t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return false;
  if (t.isUnion()) return t.types.every(isInterpolableType);
  // Object types include arrays, tuples, maps, class instances — anything
  // CEL `string()` won't accept. Primitives are what's left.
  return (t.flags & ts.TypeFlags.Object) === 0;
}

/**
 * True iff `t` is purely the `null` type (no union branches, no opaque types).
 * Used to detect `val: null` fields for G4 null-interpolation handling.
 */
export function typeIsStaticallyNull(t: ts.Type): boolean {
  return (t.flags & ts.TypeFlags.Null) !== 0 && !t.isUnion();
}

/**
 * True iff `t` contains a `null` branch anywhere (union or pure null).
 * Used to detect whether a null-guard ternary is needed.
 */
export function typeHasNullBranch(t: ts.Type): boolean {
  if (t.flags & ts.TypeFlags.Null) return true;
  if (t.isUnion()) return t.types.some(typeHasNullBranch);
  return false;
}

/**
 * True iff `t` has a number/double branch that is NOT consumed by a union
 * that only contains safe-for-string(int) cases.
 *
 * Used by the G5 guard to detect dynamic double args that diverge from JS
 * when passed to CEL's `string()`.
 */
export function typeHasDoubleBranch(t: ts.Type): boolean {
  if (t.flags & ts.TypeFlags.NumberLike) return true;
  if (t.isUnion()) return t.types.some(typeHasDoubleBranch);
  return false;
}

/**
 * True iff `expr` is an `int(...)` or `uint(...)` call (directly or wrapped in
 * transparent TS-only expressions). These are safe to pass to CEL `string()`:
 * CEL `string(int)` uses decimal formatting, which matches JS `String(int)`.
 */
export function isIntOrUintCallExpr(expr: ts.Expression): boolean {
  // Use unwrapTransparentExpression so that TS-only wrappers such as
  // `(int(ctx.n) as number)` or `(int(ctx.n) satisfies number)` are stripped
  // before checking for an int()/uint() call. Fixes: String((int(ctx.n) as number))
  // was wrongly rejected because unwrapParens left the `as` wrapper in place.
  const e = unwrapTransparentExpression(expr);
  return ts.isCallExpression(e) && isIntOrUintCallee(e);
}

// ─── Size / Length Semantics ────────────────────────────────────────────────

export function typeHasSizeLength(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  const t = checker.getTypeAtLocation(expr);
  return typeHasSizeLengthType(checker, t, new Set());
}

/**
 * True iff the static type of `expr` is one of the non-text CEL brands:
 * `Timestamp`, `Duration`, or `Bytes`. These types are structurally
 * string-assignable (they're all `string & brand`) but semantically unrelated
 * to text — `.length` on them must never be routed through the string-domain
 * dispatch path.
 *
 * A union is considered a non-text brand only if ALL members are non-text
 * brands (mirror of how `isBrandedType` walks unions).
 */
export function isNonTextCelBrand(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  const t = checker.getTypeAtLocation(expr);
  return isNonTextCelBrandType(t, checker);
}

export function isNonTextCelBrandType(t: ts.Type, checker: ts.TypeChecker): boolean {
  if (t.isUnion()) return t.types.every((b) => isNonTextCelBrandType(b, checker));
  if (
    isBrandedType(t, "Timestamp") ||
    isBrandedType(t, "Duration") ||
    isBrandedType(t, "Bytes")
  ) {
    return true;
  }
  // Check the constraint for generic types (e.g. T extends Timestamp)
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) return isNonTextCelBrandType(constraint, checker);
  return false;
}

// ─── String Domain ──────────────────────────────────────────────────────────

/**
 * The statically-known string domain of an operand, if any: a branded
 * `AsciiString`/`BmpString` type, or the compilation-wide `assumeStringDomain`
 * assertion. `undefined` means the operand may contain arbitrary text and
 * UTF-16 string ops cannot be lowered to base CEL.
 *
 * Returns `undefined` for `Bytes` operands — even when `assumeStringDomain` is
 * set, `Bytes.length` counts bytes, not code points, and cannot be lowered via
 * this path.
 */
export function stringDomainOf(
  checker: ts.TypeChecker,
  expr: ts.Expression,
  ctx: EmitContext,
): StringDomain | undefined {
  return domainOfType(checker, checker.getTypeAtLocation(expr), ctx);
}

/**
 * Recursive, union-aware domain resolution. A union resolves to a domain only
 * when EVERY member independently resolves to one; any member that is a
 * non-text CEL brand (`Timestamp`/`Duration`/`Bytes`), nullish, or non-string
 * makes the whole operand domain-unsafe (`undefined`). When all members
 * resolve, the combined domain is the weaker guarantee — `"bmp"` if any member
 * is `"bmp"`, else `"ascii"` (so `AsciiString | BmpString` collapses to
 * `"bmp"`). A bare `string` member resolves to the compile-level
 * `assumeStringDomain` assertion (which may itself be `undefined`).
 */
export function domainOfType(
  checker: ts.TypeChecker,
  t: ts.Type,
  ctx: EmitContext,
): StringDomain | undefined {
  if (t.isUnion()) {
    let sawBmp = false;
    let sawAscii = false;
    for (const part of t.types) {
      const d = domainOfType(checker, part, ctx);
      if (d === undefined) return undefined; // any unsafe branch → whole unsafe
      if (d === "bmp") sawBmp = true;
      else sawAscii = true;
    }
    if (sawBmp) return "bmp";
    if (sawAscii) return "ascii";
    return undefined; // empty union — defensive
  }
  // Non-text CEL brands and nullish members are never text-domain-safe,
  // regardless of any compile-level assumption.
  if (
    isBrandedType(t, "Timestamp") ||
    isBrandedType(t, "Duration") ||
    isBrandedType(t, "Bytes")
  ) {
    return undefined;
  }
  if (isNullishType(t)) return undefined;
  if (isBrandedType(t, "AsciiString")) return "ascii";
  if (isBrandedType(t, "BmpString")) return "bmp";
  // Generic type parameter, e.g. `T extends BmpString`.
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return domainOfType(checker, constraint, ctx);
  }
  // A bare string-like member adopts the compile-level assertion (may be
  // undefined); anything non-string is domain-unsafe.
  if (checker.isTypeAssignableTo(t, checker.getStringType())) {
    return ctx.stringDomain;
  }
  return undefined;
}

/** Record a deduped string-domain precondition (idempotent per domain value). */
export function recordStringDomainPrecondition(
  ctx: EmitContext,
  domain: StringDomain,
): void {
  const detail = `string operands assumed ${domain.toUpperCase()} (UTF-16 == code points)`;
  if (!ctx.usedPreconditions.some((p) => p.kind === "string-domain" && p.detail === detail)) {
    ctx.usedPreconditions.push({ kind: "string-domain", detail });
  }
}

export function typeHasSizeLengthType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);

  const opaque = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  if (t.flags & opaque) return true;
  if (typeHasStringLengthSemanticsType(checker, t, new Set())) return false;
  if (t.isUnion()) {
    return t.types.every((part) => typeHasSizeLengthType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasSizeLengthType(checker, part, new Set(seen)));
  }

  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t && typeHasSizeLengthType(checker, constraint, seen)) {
    return true;
  }

  if (checker.isArrayType(t) || checker.isTupleType(t)) return true;

  // Readonly arrays, array subclasses, and branded arrays can lose the direct
  // array flag, but they retain a numeric index signature. Plain `{ length }`
  // objects do not, so they still fall through to property access.
  return checker.getIndexTypeOfType(t, ts.IndexKind.Number) !== undefined;
}

// ─── Static Field / Type Disagreement / Disjointness ────────────────────────

/**
 * True iff the type at `expr` has a directly-declared property named `name` —
 * i.e. a member visible in the source rather than synthesized by an index
 * signature. Used by the `has()` lift: emitting `has(obj.field)` is only
 * sound when the field is statically declared (CEL `has` requires this).
 *
 * Index signatures (e.g. `Record<string, T>`) yield a property symbol with
 * no `declarations`, which is how we distinguish them from real fields.
 * Union types where `name` isn't present on every branch also short-circuit
 * because `getPropertyOfType` returns undefined there.
 */
export function hasStaticField(
  checker: ts.TypeChecker,
  expr: ts.Expression,
  name: string
): boolean {
  const t = checker.getTypeAtLocation(expr);
  if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return false;
  const prop = checker.getPropertyOfType(t, name);
  if (!prop) return false;
  return (prop.declarations?.length ?? 0) > 0;
}

/**
 * True iff one operand is a branded value type (`Timestamp` / `Duration`
 * / `Bytes` from `@mike-north/celscript-core`) and the other side isn't the same
 * brand (issue #6).
 *
 * The brand types are intersections (`string & { … brand … }`) — so
 * `Timestamp` is structurally assignable to `string`, and the regular
 * `typesAreDisjoint` check correctly says they aren't disjoint (a
 * Timestamp value IS a string). But comparing a Timestamp to a plain
 * string is still a static-type error per P5: the runtime
 * representations diverge (CEL's `timestamp(...)` returns an opaque
 * timestamp object, not a string), so the comparison would always
 * yield `false` in JS and error in CEL.
 *
 * The check fires for `===` / `!==` only — value-typed operators
 * (`<`, `+`, etc.) between Timestamp/Duration ARE meaningful, just
 * not equality against a non-branded peer.
 */
export function hasBrandedTypeDisagreement(
  checker: ts.TypeChecker,
  left: ts.Expression,
  right: ts.Expression,
): boolean {
  const lt = checker.getTypeAtLocation(left);
  const rt = checker.getTypeAtLocation(right);
  const opaque = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  if (lt.flags & opaque || rt.flags & opaque) return false;
  for (const brand of ["Timestamp", "Duration", "Bytes"] as const) {
    const lhsBranded = isBrandedType(lt, brand);
    const rhsBranded = isBrandedType(rt, brand);
    // If one side is definitely this brand and the other side isn't
    // assignable to (or itself) this brand, the comparison can't yield
    // a meaningful boolean.
    if (lhsBranded && !rhsBranded) return true;
    if (rhsBranded && !lhsBranded) return true;
  }
  return false;
}

/**
 * True iff TypeScript can prove the two operands' types share no values —
 * e.g. `string` vs `number`, or `"admin"` vs `5`. When the type system
 * lacks information (either side is `any`, `unknown`, or `never`), returns
 * false so the syntactic emitter takes over.
 *
 * For unions, each pair of constituents is checked independently. The types
 * overlap if *any* pair is mutually assignable in either direction, so e.g.
 * `string | number` vs `string | boolean` is *not* disjoint (they share
 * `string`). Only when every pair fails both directions of assignability
 * do we conclude there can be no value in common.
 */
export function typesAreDisjoint(
  checker: ts.TypeChecker,
  left: ts.Expression,
  right: ts.Expression
): boolean {
  const opaque = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  const lt = checker.getTypeAtLocation(left);
  const rt = checker.getTypeAtLocation(right);
  if (lt.flags & opaque || rt.flags & opaque) return false;

  const ltParts = lt.isUnion() ? lt.types : [lt];
  const rtParts = rt.isUnion() ? rt.types : [rt];

  for (const a of ltParts) {
    if (a.flags & opaque) return false;
    for (const b of rtParts) {
      if (b.flags & opaque) return false;
      if (checker.isTypeAssignableTo(a, b) || checker.isTypeAssignableTo(b, a)) {
        return false;
      }
    }
  }
  return true;
}

// ─── String-Key Map Receiver ────────────────────────────────────────────────

export function typeIsStringKeyMapReceiver(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type> = new Set<ts.Type>(),
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (
    isBrandedType(t, "Timestamp") ||
    isBrandedType(t, "Duration") ||
    isBrandedType(t, "Bytes")
  ) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeIsStringKeyMapReceiver(checker, part, new Set(seen)),
    );
  }
  // Intersections are NOT split per-constituent. A naive `some(...)` would
  // misclassify `Record<string, T> & number[]` (or any intersection that
  // also carries a numeric index signature / array-like behavior) as a
  // string-key map, causing false-positive rejections of valid list-style
  // element access. Instead, let the intersection fall through to the
  // index-signature checks below, which TypeScript computes on the combined
  // intersection type — so a numeric index signature contributed by *any*
  // constituent disqualifies the receiver.
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeIsStringKeyMapReceiver(checker, constraint, seen);
  }
  if (checker.isArrayType(t) || checker.isTupleType(t)) return false;
  if (isAssignableToString(t)) return false;
  // Accept both plain object types (`Object` flag) and intersections
  // (`Intersection` flag). For intersections, TypeScript computes combined
  // index signatures, so the checks below see the merged numeric/string
  // index info from every constituent.
  if (
    (t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) === 0
  ) {
    return false;
  }
  // A numeric index signature on the (possibly combined intersection) type
  // means the receiver is numeric-indexable, so element access by number is
  // valid and must not be rejected.
  if (checker.getIndexTypeOfType(t, ts.IndexKind.Number) !== undefined) {
    return false;
  }
  return checker.getIndexTypeOfType(t, ts.IndexKind.String) !== undefined;
}

// ─── Object Spread Semantics ────────────────────────────────────────────────

export function typeHasObjectSpreadSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return true;
  // Branded CEL scalars are represented as TS intersections with `string`,
  // but spreading them would use JS string/object-copy semantics rather than
  // CEL map merge semantics.
  if (isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) => typeHasObjectSpreadSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.every((part) => typeHasObjectSpreadSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasObjectSpreadSemanticsType(checker, constraint, seen);
  }
  if (checker.isTypeAssignableTo(t, checker.getStringType()) || isArrayLikeReceiverType(checker, t)) {
    return false;
  }
  return (t.flags & ts.TypeFlags.Object) !== 0;
}
