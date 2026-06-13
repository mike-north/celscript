/**
 * Template builder for comparison clauses (===, !==, <, <=, >, >=).
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Template catalog — comparison
 *
 * @see spec/20-lowering.md § 20.2 operators
 * @see spec/20-lowering.md § 20.3 ARR.length → size
 * @see spec/20-lowering.md § Time and bytes
 */
import ts from "typescript";
import {
  isBrandedType,
  typeHasKnownListSemantics,
  typeHasStringLengthSemantics,
} from "@mike-north/celscript-compiler";
import type {
  ClauseNode,
  ComparisonClause,
  ComparisonOp,
  CountPhrase,
  PhraseNode,
} from "../types.js";
import type { WalkContext } from "../walk-context.js";
import { matchObjectKeysCall, rangeOf, unwrapParens } from "./ast-helpers.js";

// ---------------------------------------------------------------------------
// Operator token mapping
// ---------------------------------------------------------------------------

const OP_TOKEN_MAP = new Map<ts.SyntaxKind, ComparisonOp>([
  [ts.SyntaxKind.EqualsEqualsEqualsToken, "eq"],
  [ts.SyntaxKind.ExclamationEqualsEqualsToken, "neq"],
  [ts.SyntaxKind.LessThanToken, "lt"],
  [ts.SyntaxKind.LessThanEqualsToken, "le"],
  [ts.SyntaxKind.GreaterThanToken, "gt"],
  [ts.SyntaxKind.GreaterThanEqualsToken, "ge"],
]);

// ---------------------------------------------------------------------------
// Object-equality bail-out detection
// ---------------------------------------------------------------------------

/**
 * Returns true when the type is a plain non-branded object, array, tuple, or
 * map — types for which `===` does reference equality in JavaScript, not value
 * equality in CEL.
 *
 * Branded types (Timestamp, Duration, Bytes, BmpString, AsciiString) are fine
 * because they are strings at runtime.
 *
 * Conservative: when unsure, returns true (→ bail out to opaque).
 */
function typeIsStructural(checker: ts.TypeChecker, t: ts.Type): boolean {
  // Opaque types (any / unknown) may hold an object/array at runtime, where
  // JS `===` is reference equality but CEL `==` is value equality. Treat them
  // as structural so eq/neq bails to opaque rather than claiming "is" — the
  // "never wrong, possibly silent" invariant.
  if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;

  // Primitives are safe: string, number, boolean, null, undefined, void, never
  const primitiveFlags =
    ts.TypeFlags.String |
    ts.TypeFlags.StringLiteral |
    ts.TypeFlags.Number |
    ts.TypeFlags.NumberLiteral |
    ts.TypeFlags.Boolean |
    ts.TypeFlags.BooleanLiteral |
    ts.TypeFlags.Null |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Void |
    ts.TypeFlags.Never;
  if (t.flags & primitiveFlags) return false;

  // Enum members are numeric/string at runtime — safe
  if (t.flags & ts.TypeFlags.EnumLike) return false;

  // Branded CEL types are strings at runtime — safe
  if (
    isBrandedType(t, "Timestamp") ||
    isBrandedType(t, "Duration") ||
    isBrandedType(t, "Bytes") ||
    isBrandedType(t, "BmpString") ||
    isBrandedType(t, "AsciiString")
  ) {
    return false;
  }

  // Union: any branch that is structural makes the whole thing structural
  if (t.isUnion()) {
    return t.types.some((branch) => typeIsStructural(checker, branch));
  }

  // Intersection: the intersection of a branded type with a string is fine
  // (that is the branded type's shape). Otherwise, an intersection that
  // includes an Object branch is structural.
  if (t.isIntersection()) {
    // If any branch resolves to branded, treat intersection as safe
    if (
      t.types.some(
        (branch) =>
          isBrandedType(branch, "Timestamp") ||
          isBrandedType(branch, "Duration") ||
          isBrandedType(branch, "Bytes") ||
          isBrandedType(branch, "BmpString") ||
          isBrandedType(branch, "AsciiString")
      )
    ) {
      return false;
    }
    return t.types.some((branch) => typeIsStructural(checker, branch));
  }

  // Array/tuple types are structural
  if (checker.isArrayType(t) || checker.isTupleType(t) || checker.isArrayLikeType(t)) {
    return true;
  }

  // Object type: structural (plain object / map / interface)
  if (t.flags & ts.TypeFlags.Object) {
    return true;
  }

  return false;
}

/**
 * Returns true when op is eq/neq AND either operand has a structural type
 * (object/array/tuple/map/interface). We bail out because === on objects is
 * reference equality in JS but value equality in CEL, and we cannot phrase it.
 */
function shouldBailOnObjectEquality(
  op: ComparisonOp,
  leftType: ts.Type,
  rightType: ts.Type,
  checker: ts.TypeChecker
): boolean {
  if (op !== "eq" && op !== "neq") return false;
  return typeIsStructural(checker, leftType) || typeIsStructural(checker, rightType);
}

// ---------------------------------------------------------------------------
// Count-phrase detection
// ---------------------------------------------------------------------------

interface CountPhraseResult {
  readonly countPhrase: CountPhrase;
  readonly isStringDomain: boolean;
}

/**
 * If `expr` is a `.length` property access with a list/string receiver, returns
 * a CountPhrase (and whether it's a string-domain count).
 *
 * List receivers (array/tuple/opaque-receiver without string-length semantics)
 * → flavor "count".
 * String receivers → flavor "default" but with "string-domain-assumed" marker.
 *
 * Also recognises `Object.keys(M).length` as a list-length form.
 */
function tryBuildCountPhrase(expr: ts.Expression, ctx: WalkContext): CountPhraseResult | null {
  // Unwrap parentheses
  const current = unwrapParens(expr);

  // Must be `.length` property access
  if (!ts.isPropertyAccessExpression(current)) return null;
  if (current.name.text !== "length") return null;

  const receiver = current.expression;
  const range = rangeOf(current, ctx.sourceFile);

  // Check if receiver is `Object.keys(M)` — always list-like
  const keysArg = matchObjectKeysCall(receiver);
  if (keysArg !== null) {
    // `Object.keys(M).length` — count of map keys
    const ofPhrase = ctx.buildPhrase(keysArg, ctx);
    const countPhrase: CountPhrase = {
      kind: "count",
      of: ofPhrase,
      tsRange: range,
      simplified: [],
      templateId: "phrase.count",
    };
    return { countPhrase, isStringDomain: false };
  }

  // Check string-length semantics
  const isStringLength = typeHasStringLengthSemantics(ctx.checker, receiver);

  // For non-string receivers, verify it looks list-like.
  // We accept: known list types, opaque types (fall through to count),
  // and any PropertyAccess/Identifier rooted in the context (conservative accept).
  // We do NOT accept string-length receivers as count (they stay flavor:default with marker).
  if (isStringLength) {
    // String domain — still builds a count phrase, but caller uses flavor "default"
    // and pushes "string-domain-assumed" marker.
    const receiverPhrase = ctx.buildPhrase(receiver, ctx);
    const countPhrase: CountPhrase = {
      kind: "count",
      of: receiverPhrase,
      tsRange: range,
      simplified: ["string-domain-assumed"],
      templateId: "phrase.count",
    };
    return { countPhrase, isStringDomain: true };
  }

  // Non-string receiver — accept as list count if it has known list semantics
  // OR if its type is opaque/any (conservative: accept opaque as count).
  const receiverType = ctx.checker.getTypeAtLocation(receiver);
  const isKnownList = typeHasKnownListSemantics(ctx.checker, receiver);
  const isOpaque =
    (receiverType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) !== 0;

  if (!isKnownList && !isOpaque) return null;

  const receiverPhrase = ctx.buildPhrase(receiver, ctx);
  const countPhrase: CountPhrase = {
    kind: "count",
    of: receiverPhrase,
    tsRange: range,
    simplified: [],
    templateId: "phrase.count",
  };
  return { countPhrase, isStringDomain: false };
}

// ---------------------------------------------------------------------------
// Time-flavor detection
// ---------------------------------------------------------------------------

/**
 * Returns true when both types are Timestamp or both are Duration.
 */
function isTimeFlavor(leftType: ts.Type, rightType: ts.Type): boolean {
  return (
    (isBrandedType(leftType, "Timestamp") && isBrandedType(rightType, "Timestamp")) ||
    (isBrandedType(leftType, "Duration") && isBrandedType(rightType, "Duration"))
  );
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Returns a ComparisonClause for `===`, `!==`, `<`, `<=`, `>`, `>=`
 * binary expressions, or `null` if the node does not match.
 *
 * Never throws — unknown/unhandled shapes return null (opaque bail-out).
 */
export function tryBuildComparison(node: ts.Expression, ctx: WalkContext): ClauseNode | null {
  // Unwrap parentheses
  const current = unwrapParens(node);

  if (!ts.isBinaryExpression(current)) return null;

  const op = OP_TOKEN_MAP.get(current.operatorToken.kind);
  if (op === undefined) return null;

  const { left, right } = current;
  const checker = ctx.checker;

  // Bail out: `typeof X === "T"` and `"T" === typeof X` — these are typeof-narrowing
  // patterns that the predicate builder handles. Letting comparison claim them would
  // prevent predicate from ever seeing them (comparison runs first in clauseBuilders).
  if (ts.isTypeOfExpression(left) || ts.isTypeOfExpression(right)) {
    return null;
  }
  // Also bail if either operand unwraps to a typeof expression.
  if (ts.isTypeOfExpression(unwrapParens(left)) || ts.isTypeOfExpression(unwrapParens(right))) {
    return null;
  }

  const leftType = checker.getTypeAtLocation(left);
  const rightType = checker.getTypeAtLocation(right);

  // Bail out: object/array === or !== → can't phrase reference equality as CEL
  if (shouldBailOnObjectEquality(op, leftType, rightType, checker)) {
    return null;
  }

  const tsRange = rangeOf(current, ctx.sourceFile);

  // --- Count flavor ---

  const leftCount = tryBuildCountPhrase(left, ctx);
  const rightCount = tryBuildCountPhrase(right, ctx);

  // If either operand is a list-count or string-count, handle count flavor.
  if (leftCount !== null || rightCount !== null) {
    // Choose the count side (prefer left if both are counts).
    // Non-null: the enclosing guard ensures at least one side is non-null.
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const chosenCount = (leftCount ?? rightCount)!;

    if (chosenCount.isStringDomain) {
      // String-domain: flavor "default", but count phrase carries the marker.
      // The clause's simplified array stays empty; the marker is on the phrase.
      const leftPhrase: PhraseNode =
        leftCount !== null ? leftCount.countPhrase : ctx.buildPhrase(left, ctx);
      const rightPhrase: PhraseNode =
        rightCount !== null ? rightCount.countPhrase : ctx.buildPhrase(right, ctx);

      const clause: ComparisonClause = {
        kind: "comparison",
        op,
        left: leftPhrase,
        right: rightPhrase,
        flavor: "default",
        negated: false,
        tsRange,
        simplified: [],
        templateId: `comparison.${op}`,
      };
      return clause;
    }

    // List count — flavor "count"
    const leftPhrase: PhraseNode =
      leftCount !== null ? leftCount.countPhrase : ctx.buildPhrase(left, ctx);
    const rightPhrase: PhraseNode =
      rightCount !== null ? rightCount.countPhrase : ctx.buildPhrase(right, ctx);

    const clause: ComparisonClause = {
      kind: "comparison",
      op,
      left: leftPhrase,
      right: rightPhrase,
      flavor: "count",
      negated: false,
      tsRange,
      simplified: [],
      templateId: `comparison.count.${op}`,
    };
    return clause;
  }

  // --- Time flavor ---

  if (isTimeFlavor(leftType, rightType)) {
    const clause: ComparisonClause = {
      kind: "comparison",
      op,
      left: ctx.buildPhrase(left, ctx),
      right: ctx.buildPhrase(right, ctx),
      flavor: "time",
      negated: false,
      tsRange,
      simplified: [],
      templateId: `comparison.time.${op}`,
    };
    return clause;
  }

  // --- Default flavor ---

  const clause: ComparisonClause = {
    kind: "comparison",
    op,
    left: ctx.buildPhrase(left, ctx),
    right: ctx.buildPhrase(right, ctx),
    flavor: "default",
    negated: false,
    tsRange,
    simplified: [],
    templateId: `comparison.${op}`,
  };
  return clause;
}
