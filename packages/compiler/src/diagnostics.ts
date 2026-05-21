/**
 * Diagnostic codes emitted by the celscript compiler.
 *
 * Each code is shared by the compiler, the ESLint plugin, and the TS server
 * plugin so that messages match across surfaces. Add new codes here only —
 * downstream packages key off `DiagnosticCode` exhaustively.
 */
export const DIAGNOSTIC_CODES = {
  /** A syntactic form not allowed inside a `cel()` zone (e.g. `if`, `for`, `class`). */
  DISALLOWED_SYNTAX: "CEL001",
  /** `==` / `!=` used in a `cel()` zone — must be `===` / `!==`. */
  LOOSE_EQUALITY: "CEL002",
  /** A function call whose callee isn't a whitelisted builtin or macro callback. */
  NON_WHITELISTED_CALL: "CEL003",
  /** An array method that has no CEL equivalent (e.g. `.find`, `.reduce`). */
  UNSUPPORTED_ARRAY_METHOD: "CEL004",
  /** A template literal with interpolations — must use `+` concatenation. */
  TEMPLATE_INTERPOLATION: "CEL005",
  /** A regex literal — must use the `matches(s, pattern)` builtin. */
  REGEX_LITERAL: "CEL006",
  /** Identifier reference outside the bound context parameter. */
  UNBOUND_IDENTIFIER: "CEL007",
  /** The `cel()` callback isn't a single-expression arrow function. */
  INVALID_ZONE_SHAPE: "CEL008",
  /** `val in [array literal]` — JS checks index properties, CEL checks value
   *  membership; the two evaluate differently. Use `.includes()` instead. */
  IN_OVER_ARRAY: "CEL009",
  /** `===` or `!==` between operands whose TypeScript types share no values
   *  (e.g. `ctx.n === "x"` with `ctx.n: number`). JS returns `false`, CEL
   *  errors at runtime — surface it at compile time instead. */
  STATIC_TYPE_MISMATCH: "CEL010",
  /** A function call whose callee resolves to an external declaration that
   *  isn't a `celFn(...)` helper. Cross-module helpers need the explicit
   *  marker so the compiler knows the body is itself celscript-subset.
   *  See spec/10-subset.md § celFn helpers for the supported authoring
   *  form and spec/20-lowering.md § celFn inlining for the lowering. */
  NON_CELFN_HELPER: "CEL011",
  /** A `celFn(...)` helper whose body uses forms outside the celscript
   *  subset (e.g. `let`, an unknown call). Reported at the call site with
   *  a message naming the helper. */
  HELPER_BODY_INVALID: "CEL012",
  /** A `celFn(...)` helper whose parameters use disallowed shapes — rest,
   *  default, destructured, or function-typed. Reported at the call site
   *  with a message naming the helper. */
  HELPER_PARAMETER_INVALID: "CEL013",
  /** A `case` clause has no statements and falls through into `default` —
   *  the fallthrough labels are unreachable. Almost always an author
   *  mistake (forgotten `return`, or labels that belong on a real arm). */
  UNREACHABLE_CASE_FALLTHROUGH: "CEL015",
  /** `...rest` in an object or array destructuring pattern. CEL has no
   *  portable list-slice or object-exclude primitive; supporting rest would
   *  require unbounded loop emission or an extension dependency. */
  DESTRUCTURE_REST_UNSUPPORTED: "CEL016",
  /** A nested destructuring pattern like `const { a: { b } } = obj`. The
   *  recognizer + emitter complexity isn't worth the readability win;
   *  authors can chain two flat `const` declarations instead. */
  DESTRUCTURE_NESTED_UNSUPPORTED: "CEL017",
  /** A computed key in an object destructuring pattern: `{ [k]: v } = obj`.
   *  CEL field access requires a static string; use bracket-access on a
   *  bound name instead. */
  DESTRUCTURE_COMPUTED_KEY: "CEL018",
  /** A `celFn(...)` helper that recurses, but not in tail position — the
   *  recursive call appears inside an arithmetic or composite expression
   *  rather than as the direct return. CEL has no recursion, and only
   *  tail-position recursion is foldable to `.exists` / `.all`. */
  RECURSION_NOT_TAIL_CALL: "CEL020",
  /** A `celFn(...)` helper recurses in tail position but the surrounding
   *  shape isn't one the compiler can fold to a CEL iteration macro.
   *  Tail-call recursion is only foldable for the shrinking-list shape
   *  documented in spec/20-lowering.md § Tail-call recursion fold. */
  RECURSION_SHAPE_UNSUPPORTED: "CEL021",
  /** TypeScript itself rejected a typed celscript zone expression. The
   *  compiler must not emit CEL for code the TypeChecker already proves
   *  invalid, such as a missing property on a declared Context type. */
  TYPESCRIPT_TYPE_ERROR: "CEL022",
  /** A destructured parameter inside a `.some` / `.every` / `.filter` /
   *  `.map` callback. CEL macros bind a single name; bind the destructure
   *  in the callback body via `const { … } = name` instead. */
  DESTRUCTURE_IN_MACRO_CALLBACK: "CEL019",
  /** Internal compiler bug — unhandled node kind. */
  INTERNAL_UNHANDLED: "CEL999",
} as const;

export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[keyof typeof DIAGNOSTIC_CODES];

export type DiagnosticSeverity = "error" | "warning" | "info";

export interface SourceRange {
  /** 0-based offset into the source string, inclusive. */
  readonly start: number;
  /** 0-based offset into the source string, exclusive. */
  readonly end: number;
}

export interface Diagnostic {
  readonly code: DiagnosticCode;
  readonly severity: DiagnosticSeverity;
  readonly message: string;
  readonly range: SourceRange;
}

export function createDiagnostic(
  code: DiagnosticCode,
  message: string,
  range: SourceRange,
  severity: DiagnosticSeverity = "error"
): Diagnostic {
  return { code, severity, message, range };
}
