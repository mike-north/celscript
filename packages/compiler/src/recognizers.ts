/**
 * Shared type-dispatch predicates.
 *
 * These are the recognizer functions the emitter uses to classify receivers
 * and determine which CEL lowering applies. Extracted here so tooling (e.g.
 * `@mike-north/celscript-explain`) can classify receivers identically to the
 * emitter without duplicating the logic.
 *
 * Every function is a pure predicate over `ts.Type` or `ts.Expression` — they
 * observe the TypeChecker but never emit diagnostics or CEL output.
 */
import ts from "typescript";

// ---------------------------------------------------------------------------
// Internal: exported for visit.ts only; not part of the public API
// ---------------------------------------------------------------------------

/**
 * Strips parentheses from an expression, returning the inner expression.
 *
 * Exported so `visit.ts` can import it (circular-import avoided: recognizers
 * does not import from visit.ts).
 *
 * @internal
 */
export function unwrapParens(expr: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expr)) {
    expr = expr.expression;
  }
  return expr;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Accessor methods exposed on a CEL `Timestamp` receiver (issue #6).
 *
 * Maps the TypeScript method name to the CEL method name. All names are
 * identical in this map, but the map serves as the authoritative allowlist.
 *
 * @see spec/20-lowering.md § Time and bytes — Accessor methods
 * @internal
 */
export const TIMESTAMP_ACCESSOR_MAP: Record<string, string> = {
  getFullYear: "getFullYear",
  getMonth: "getMonth",
  getDate: "getDate",
  getHours: "getHours",
  getMinutes: "getMinutes",
  getSeconds: "getSeconds",
  getMilliseconds: "getMilliseconds",
  getDayOfWeek: "getDayOfWeek",
  getDayOfYear: "getDayOfYear",
};

/**
 * Accessor methods exposed on a CEL `Duration` receiver (issue #6).
 *
 * CEL durations expose only the "absolute total" accessors — there's no
 * `getYears` / `getMonths` (those aren't well-defined for a duration
 * since month length varies). Same renaming convention as
 * `TIMESTAMP_ACCESSOR_MAP`.
 *
 * @see spec/20-lowering.md § Time and bytes — Accessor methods
 * @internal
 */
export const DURATION_ACCESSOR_MAP: Record<string, string> = {
  getHours: "getHours",
  getMinutes: "getMinutes",
  getSeconds: "getSeconds",
  getMilliseconds: "getMilliseconds",
};

/**
 * `Object.keys(m)` is only lowerable when the following method can be mapped
 * onto CEL's native map-key iteration or key membership operations.
 *
 * @see spec/20-lowering.md § 20.3 Member access and structures
 * @internal
 */
export const OBJECT_KEYS_RECEIVER_METHODS = new Set([
  "some",
  "every",
  "includes",
]);

// ---------------------------------------------------------------------------
// Leaf predicates (no checker needed)
// ---------------------------------------------------------------------------

/**
 * True iff `t` is opaque — `any`, `unknown`, or `never`.
 *
 * Opaque types preserve the untyped/demo fallback; the emitter does not
 * specialize lowering for them.
 *
 * @see spec/20-lowering.md § 20.4 Method calls — string and array
 */
export function isOpaqueType(t: ts.Type): boolean {
  return (
    (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) !==
    0
  );
}

/**
 * True iff every union branch of `t` is string-like (string literal, string
 * enum member, or `string`).
 *
 * @see spec/20-lowering.md § 20.4 Method calls — string and array (.includes dispatch)
 */
export function isAssignableToString(t: ts.Type): boolean {
  if (t.flags & ts.TypeFlags.StringLike) return true;
  if (t.isUnion()) return t.types.every(isAssignableToString);
  return false;
}

/**
 * True iff `t` is an array, readonly array, or tuple.
 *
 * @see spec/20-lowering.md § 20.4 Method calls — string and array (.includes dispatch)
 */
export function isArrayLikeReceiverType(
  checker: ts.TypeChecker,
  t: ts.Type,
): boolean {
  return (
    checker.isArrayType(t) ||
    checker.isTupleType(t) ||
    checker.isArrayLikeType(t)
  );
}

// ---------------------------------------------------------------------------
// Branded-type recognition
// ---------------------------------------------------------------------------

/**
 * True iff every branch of `t` is the named branded type from
 * `@mike-north/celscript-core` (issue #6).
 *
 * Walks both alias resolution (the user wrote `Timestamp` directly) and
 * the structural form (the intersection `string & { __celTimestampBrand
 * }` reached via property access through a Context). For union types,
 * every branch must be the branded type — a single non-branded branch
 * disqualifies the whole expression.
 *
 * @see spec/20-lowering.md § Time and bytes
 */
export function isBrandedType(
  t: ts.Type,
  brandName: "Timestamp" | "Duration" | "Bytes" | "BmpString" | "AsciiString",
): boolean {
  if (t.isUnion()) return t.types.every((b) => isBrandedType(b, brandName));
  // Direct alias reference: `let t: Timestamp = …`.
  if (t.aliasSymbol?.name === brandName) {
    return declarationsAreFromCelscriptCore(t.aliasSymbol.declarations);
  }
  // Indirect reference via property access — the alias is preserved
  // along the chain, so the apparent symbol's name still matches.
  const sym = t.getSymbol();
  if (sym?.name === brandName) {
    return declarationsAreFromCelscriptCore(sym.declarations);
  }
  return false;
}

/** @internal */
export function declarationsAreFromCelscriptCore(
  decls: readonly ts.Declaration[] | undefined,
): boolean {
  if (!decls) return false;
  for (const decl of decls) {
    const fileName = decl.getSourceFile().fileName;
    if (
      fileName.includes("__celscript_ambient__") ||
      fileName.includes("@mike-north/celscript-core") ||
      fileName.includes("celscript/core")
    ) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Object-keys receiver semantics
// ---------------------------------------------------------------------------

/**
 * True iff `expr` is a statically-known map/object-shaped receiver for
 * `Object.keys(expr)` — i.e. the CEL lifts (`.some`, `.every`, `.includes`,
 * `.length`) apply.
 *
 * @see spec/20-lowering.md § 20.3 Member access and structures
 */
export function typeHasObjectKeysReceiverSemantics(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  return typeHasObjectKeysReceiverSemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

function typeHasObjectKeysReceiverSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return true;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeHasObjectKeysReceiverSemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.every((part) =>
      typeHasObjectKeysReceiverSemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasObjectKeysReceiverSemanticsType(checker, constraint, seen);
  }
  // `Object.keys(arrayOrString)` enumerates JS property names such as
  // `"0"`, while the CEL lifts below operate on map keys or map macro
  // bindings. Only map/object-shaped receivers preserve that meaning.
  if (
    checker.isTypeAssignableTo(t, checker.getStringType()) ||
    isArrayLikeReceiverType(checker, t)
  ) {
    return false;
  }
  return (t.flags & ts.TypeFlags.Object) !== 0;
}

// ---------------------------------------------------------------------------
// Known string-value semantics
// ---------------------------------------------------------------------------

/**
 * True iff `expr` is statically known to be a string value (excluding
 * branded CEL types such as `Timestamp`, `Duration`, `Bytes`).
 *
 * @see spec/20-lowering.md § 20.4 Method calls — string and array
 */
export function typeHasKnownStringValueSemantics(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  return typeHasKnownStringValueSemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

function typeHasKnownStringValueSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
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
      typeHasKnownStringValueSemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasKnownStringValueSemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownStringValueSemanticsType(checker, constraint, seen);
  }
  return (
    isAssignableToString(t) ||
    checker.isTypeAssignableTo(t, checker.getStringType())
  );
}

// ---------------------------------------------------------------------------
// Known list semantics
// ---------------------------------------------------------------------------

/**
 * True iff `expr` is statically known to have list (CEL list / JS array)
 * semantics — e.g. the receiver of `.includes(v)` should lower to `v in arr`.
 *
 * @see spec/20-lowering.md § 20.4 Method calls — string and array (.includes dispatch)
 */
export function typeHasKnownListSemantics(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  return typeHasKnownListSemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

/** @internal */
export function typeHasKnownListSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeHasKnownListSemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasKnownListSemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownListSemanticsType(checker, constraint, seen);
  }
  if (checker.isTypeAssignableTo(t, checker.getStringType())) return false;
  return isArrayLikeReceiverType(checker, t);
}

// ---------------------------------------------------------------------------
// String-length semantics
// ---------------------------------------------------------------------------

/**
 * True iff `expr` has string `.length` semantics (UTF-16 code-unit count).
 *
 * Used by the `.length` property-access guard to decide whether to lower
 * to CEL's `size()` function (which counts Unicode code points for strings).
 *
 * @see spec/20-lowering.md § 20.4 Method calls — string and array
 */
export function typeHasStringLengthSemantics(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  const t = checker.getTypeAtLocation(expr);
  return typeHasStringLengthSemanticsType(checker, t, new Set());
}

/** @internal */
export function typeHasStringLengthSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);

  const opaque = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  if (t.flags & opaque) return false;
  if (t.isUnion()) {
    return t.types.some((part) =>
      typeHasStringLengthSemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasStringLengthSemanticsType(checker, part, new Set(seen)),
    );
  }

  const constraint = checker.getBaseConstraintOfType(t);
  if (
    constraint &&
    constraint !== t &&
    typeHasStringLengthSemanticsType(checker, constraint, seen)
  ) {
    return true;
  }

  return (
    (t.flags & ts.TypeFlags.StringLike) !== 0 ||
    isBoxedStringObjectType(checker, t) ||
    checker.isTypeAssignableTo(t, checker.getStringType())
  );
}

function isBoxedStringObjectType(
  checker: ts.TypeChecker,
  t: ts.Type,
): boolean {
  // The boxed `String` interface has a numeric index signature like arrays do,
  // but its `.length` still has JavaScript string semantics.
  return (
    t.getSymbol()?.getName() === "String" ||
    checker.getApparentType(t).getSymbol()?.getName() === "String"
  );
}

// ---------------------------------------------------------------------------
// Boolean-condition semantics
// ---------------------------------------------------------------------------

/**
 * True iff `expr` can safely appear in a CEL boolean context (`!`, `&&`,
 * `||`, or a ternary condition) without relying on JavaScript truthiness.
 *
 * JavaScript accepts arbitrary values here and coerces or returns them;
 * CEL boolean operators require bool operands. Opaque values keep the
 * untyped/demo fallback, but statically-known non-boolean branches reject.
 *
 * @see spec/20-lowering.md § 20.2 Operators
 */
export function typeAllowsBooleanCondition(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  return expressionAllowsBooleanCondition(checker, expr);
}

function unwrapBooleanConditionSyntax(expr: ts.Expression): ts.Expression {
  let current = unwrapParens(expr);
  for (;;) {
    if (
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isSatisfiesExpression(current)
    ) {
      current = unwrapParens(current.expression);
    } else {
      return current;
    }
  }
}

/** @internal */
export function expressionAllowsBooleanCondition(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  const unwrapped = unwrapBooleanConditionSyntax(expr);
  const resultTypeAllowed = typeAllowsBooleanConditionType(
    checker,
    checker.getTypeAtLocation(unwrapped),
    new Set(),
  );
  if (!resultTypeAllowed) return false;

  // CEL boolean slots do not perform JavaScript truthiness conversion. When
  // syntax such as `!`, `&&`, `||`, or `?:` can manufacture a boolean from a
  // non-boolean operand, validate the contributing operands structurally too.
  if (
    ts.isPrefixUnaryExpression(unwrapped) &&
    unwrapped.operator === ts.SyntaxKind.ExclamationToken
  ) {
    return expressionAllowsBooleanCondition(checker, unwrapped.operand);
  }

  if (
    ts.isBinaryExpression(unwrapped) &&
    (unwrapped.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      unwrapped.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  ) {
    return (
      expressionAllowsBooleanCondition(checker, unwrapped.left) &&
      expressionAllowsBooleanCondition(checker, unwrapped.right)
    );
  }

  if (ts.isConditionalExpression(unwrapped)) {
    return (
      expressionAllowsBooleanCondition(checker, unwrapped.condition) &&
      expressionAllowsBooleanCondition(checker, unwrapped.whenTrue) &&
      expressionAllowsBooleanCondition(checker, unwrapped.whenFalse)
    );
  }

  return true;
}

/** @internal */
export function typeAllowsBooleanConditionType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  // Opaque `any` / `unknown` values are not safe as CEL conditions. JavaScript
  // coerces or returns arbitrary operands; CEL boolean slots require booleans.
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeAllowsBooleanConditionType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeAllowsBooleanConditionType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeAllowsBooleanConditionType(checker, constraint, seen);
  }
  return checker.isTypeAssignableTo(t, checker.getBooleanType());
}
