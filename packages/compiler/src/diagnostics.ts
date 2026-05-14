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
