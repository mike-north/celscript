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
  /** A governed TypeScript form was used without any enabler that would make
   *  it value-equivalent. The message enumerates every available exit
   *  (statically-safe form, an input-domain assertion, or enabling a pack). */
  PACK_REQUIRED: "CEL023",
  /** A TypeScript name that must be emitted as a CEL identifier is a CEL
   *  reserved word (`as`, `loop`, `namespace`, …). CEL's grammar rejects
   *  reserved words both as identifiers and as `.field` selectors, so
   *  emitting the name verbatim would produce CEL that fails to parse.
   *  Binding names must be renamed; context fields named with reserved
   *  words cannot be referenced from CEL at all. (Member access on
   *  non-root receivers is silently lowered to index form — `obj["loop"]`
   *  — and does not use this code.) */
  RESERVED_CEL_IDENTIFIER: "CEL024",
  RESULT_TYPE_MISMATCH: "CEL025",
  /** Internal compiler bug — unhandled node kind. */
  INTERNAL_UNHANDLED: "CEL999",
} as const;

export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[keyof typeof DIAGNOSTIC_CODES];

/**
 * Base URL of the author-facing "JavaScript ↔ CEL divergences" guide. The
 * inherent (no-future-unlock) divergences each get a stable anchor here so
 * editor surfaces (ESLint plugin, TS server plugin) and CLI output can link
 * an author straight from a diagnostic to the explanation and the
 * recommended pattern.
 */
const DIVERGENCE_DOC_BASE =
  "https://github.com/mike-north/celscript/blob/main/docs/js-cel-divergences.md";

/**
 * Stable doc anchors for the inherent JavaScript↔CEL divergences. Keep the
 * anchor slugs in sync with the headings in `docs/js-cel-divergences.md`.
 */
export const DIVERGENCE_DOCS = {
  /** `==` / `!=` loose equality coercion. */
  looseEquality: `${DIVERGENCE_DOC_BASE}#loose-equality`,
  /** `===` / `!==` / `.includes()` on objects, arrays, tuples, or maps —
   *  JavaScript reference identity vs CEL structural equality. */
  referenceEquality: `${DIVERGENCE_DOC_BASE}#reference-vs-structural-equality`,
  /** `===` / `!==` between statically disjoint types — JS returns a boolean,
   *  CEL errors at runtime. */
  disjointEquality: `${DIVERGENCE_DOC_BASE}#statically-disjoint-equality`,
  /** `record[0]` / non-string index on a string-key map — JavaScript
   *  `ToPropertyKey` coercion has no CEL analogue. */
  mapKeyCoercion: `${DIVERGENCE_DOC_BASE}#map-keys-are-not-coerced`,
  /** `value in [array]` — JS index-property check vs CEL value membership. */
  inOverArray: `${DIVERGENCE_DOC_BASE}#in-over-arrays`,
  /** `typeof` / `instanceof` / `delete` / `void` / `new` — runtime-only
   *  operators with no CEL equivalent. */
  runtimeOperators: `${DIVERGENCE_DOC_BASE}#runtime-only-operators`,
} as const;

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
  /**
   * Optional URL to author-facing documentation that explains this
   * diagnostic in depth — currently set for the inherent JavaScript↔CEL
   * divergences (see {@link DIVERGENCE_DOCS}). Editor surfaces append it to
   * the rendered message so authors can click through to the rationale and
   * the recommended pattern.
   */
  readonly helpUri?: string;
}

export function createDiagnostic(
  code: DiagnosticCode,
  message: string,
  range: SourceRange,
  severity: DiagnosticSeverity = "error",
  helpUri?: string
): Diagnostic {
  return helpUri === undefined
    ? { code, severity, message, range }
    : { code, severity, message, range, helpUri };
}
