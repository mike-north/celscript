import ts from "typescript";
import type { BrandedConstructorName } from "./types.js";

/**
 * JS method names on string/array targets that lower directly to a CEL method
 * on the same target. Source `t.method(args)` → CEL `t.<MAP[method]>(args)`.
 *
 * These mappings are limited to methods whose JavaScript behavior can be
 * preserved by the CEL strings extension.
 */
export const STRING_METHOD_MAP: Record<string, string> = {
  startsWith: "startsWith",
  endsWith: "endsWith",
  contains: "contains",
  matches: "matches",
  // `trim` is intentionally excluded from the direct-passthrough map: the JS
  // and CEL whitespace sets disagree for non-ASCII strings. Instead, an
  // explicit guard above handles `trim` with ASCII-domain gating — lowers to
  // CEL `trim()` under an ASCII assertion, rejects with CEL023 otherwise.
  split: "split",
  replace: "replace",
  substring: "substring",
  charAt: "charAt",
  indexOf: "indexOf",
  lastIndexOf: "lastIndexOf",
};

/**
 * `Math.X(args)` → `math.<MATH_METHOD_MAP[X]>(args)` (CEL math extension).
 *
 * Only includes methods that are in the cel-go math extension (i.e. portable
 * across the common CEL runtimes). `Math.pow`, `Math.log`, `Math.exp`, and
 * trig functions are intentionally absent — they're not in the math extension
 * spec, so emitting them would violate the "stay inside CEL's capability
 * envelope" principle. `Math.round` is handled as a special case instead of
 * appearing here because its JavaScript semantics require more than a direct
 * `math.round` call: CEL's `math.round` rounds negative ties away from zero,
 * while JavaScript rounds ties toward +Infinity and preserves signed zero.
 */
export const MATH_METHOD_MAP: Record<string, string> = {
  min: "least",
  max: "greatest",
  abs: "abs",
  floor: "floor",
  ceil: "ceil",
  trunc: "trunc",
  sign: "sign",
  sqrt: "sqrt",
};

export const DOUBLE_OPERAND_MATH_METHODS = new Set(["floor", "ceil", "trunc"]);

/**
 * JS-style constructor casts → CEL casts.
 *
 * `Number(x)` maps to `double(x)` because JS `Number` is a 64-bit float and
 * `double` is the closest CEL type — choosing `int` here would silently
 * truncate. Authors who specifically want CEL integer narrowing can call
 * `int(x)` directly (it's whitelisted from `@mike-north/celscript-core/builtins`).
 */
export const TYPE_CAST_MAP: Record<string, string> = {
  String: "string",
  Number: "double",
  Boolean: "bool",
};

/**
 * Branded-type constructors from `@mike-north/celscript-core` (issue #6).
 *
 * Each constructor lowers to the corresponding CEL cast at the call site:
 *
 *   timestamp(iso) → timestamp("<iso>")
 *   duration(d)    → duration("<d>")
 *   bytes(b)       → bytes(b"<b>")    (CEL byte-literal syntax)
 *
 * Constructor calls are only recognized when the callee's symbol resolves to
 * the `@mike-north/celscript-core` export. A locally-declared `timestamp()` function
 * shadows the core export and falls through to the regular call-handling
 * path (which rejects with CEL003 / CEL011 as appropriate).
 */
export const BRANDED_CONSTRUCTOR_NAMES = ["timestamp", "duration", "bytes"] as const;

export function isBrandedConstructorName(name: string): name is BrandedConstructorName {
  return (BRANDED_CONSTRUCTOR_NAMES as readonly string[]).includes(name);
}

export const INT32_MIN = -2147483648;
export const INT32_MAX = 2147483647;
export const MAX_JS_SHIFT_COUNT = 31;
export const INT64_MIN_LITERAL_MAGNITUDE = "9223372036854775808";
export const INT64_MIN_LITERAL = `-${INT64_MIN_LITERAL_MAGNITUDE}`;

/**
 * CEL reserved words (cel-spec langdef § Syntax). The grammar rejects these
 * both as identifiers and as `.field` selector tokens, so none of them may
 * ever appear verbatim as an emitted CEL identifier. Most are also reserved
 * in TypeScript module (strict) code, but `as`, `loop`, and `namespace` are
 * legal TS binding names — those are the ones authors can actually write.
 *
 * @see https://github.com/google/cel-spec/blob/master/doc/langdef.md#syntax
 */
export const CEL_RESERVED_WORDS: ReadonlySet<string> = new Set([
  "as", "break", "const", "continue", "else", "false", "for", "function",
  "if", "import", "in", "let", "loop", "namespace", "null", "package",
  "return", "true", "var", "void", "while",
]);

export const COMPARISON_EQUALITY_OPS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

// Operands of these stay CEL `int`. `%` is included because integer modulo
// is the only `%` CEL offers (see Task 3); its operands are validated to be
// statically integer before emission, so keeping them int is correct.
export const INT_OPERAND_BINARY_OPS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.CaretToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.PercentToken,
]);

// String methods whose numeric arguments CEL treats as `int` offsets/indices.
// CEL's strings extension overloads are typed (string, int) → string/int, so
// passing a `double` here would be a no-such-overload runtime error.
export const STRING_INT_INDEX_METHODS: ReadonlySet<string> = new Set([
  "substring",
  "slice",
  "charAt",
  "indexOf",
  "lastIndexOf",
]);

// The subset of STRING_INT_INDEX_METHODS that return a UTF-16 code-unit *index*
// (an int — always a valid CEL int, no representability issue). These can be
// pack-enabled via `strings16.indexOf` / `strings16.lastIndexOf`.
// The slice-returning methods (substring/slice/charAt) are NOT here because they
// cannot be pack-enabled: see STRING_INDEXED_OP in string-capabilities.ts and
// the lone-surrogate wall in plan §"The P1 constraint".
export const STRING_INDEX_QUERY_METHODS: ReadonlySet<string> = new Set(["indexOf", "lastIndexOf"]);

// Arithmetic operators that require matching int/double domains in CEL.
// `+`, `-`, `*` have no mixed `int op double` overload; both operands must be
// in the same numeric family. When one operand is statically int-typed, the
// other must be as well — a numeric literal sibling must stay in int form.
export const ADDITIVE_MULTIPLICATIVE_OPS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
]);

// Integer-producing Math functions: rounding family (always integral) + sign
// (-1/0/1). `abs` is intentionally excluded because Math.abs(1.5) is fractional.
export const INTEGER_PRODUCING_MATH = new Set(["floor", "ceil", "round", "trunc", "sign"]);
