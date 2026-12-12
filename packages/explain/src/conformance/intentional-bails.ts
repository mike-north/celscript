/**
 * Intentional bail registry — lowering constructs that v1 deliberately does not
 * template-explain.
 *
 * Every entry here corresponds to an ##/###/#### heading in spec/20-lowering.md
 * that has no conformance fixture. The conformance test asserts that the union of
 * FIXTURES.specSection and INTENTIONAL_BAILS.specSection accounts for every heading
 * not in the EXCLUDED list — so this list, the FIXTURES list, and the EXCLUDED list
 * form a complete partition of spec headings.
 *
 * @see spec/20-lowering.md
 * @see docs/superpowers/specs/2026-06-12-expression-explanations-design.md §Template catalog
 */

export interface IntentionalBail {
  /**
   * EXACT heading text from spec/20-lowering.md (##/###/#### level).
   * Must match character-for-character the heading as it appears in the spec file.
   */
  readonly specSection: string;
  /** Why v1 bails on this construct, citing the design spec where appropriate. */
  readonly reason: string;
}

export const INTENTIONAL_BAILS: readonly IntentionalBail[] = [
  {
    specSection: "### Optional fields",
    reason:
      "presence-aware optional member comparisons and coalescing have no dedicated explanation template; their enclosing comparison or nullish construct supplies the explanation",
  },
  // ---------------------------------------------------------------------------
  // Math / casts — all render as inline code phrases (phrase-level bail)
  // Design spec § Template catalog: "arithmetic, Math.*, casts render as inline
  // code phrases in v1 (verbalizing math is low-ROI legalese)"
  // ---------------------------------------------------------------------------
  {
    specSection: "### Math, casts",
    reason:
      "arithmetic, Math.*, casts render as inline code phrases in v1 (design spec: verbalizing math is low-ROI legalese)",
  },

  // ---------------------------------------------------------------------------
  // Switch lifts — opaque in v1 (clean v2 candidates)
  // Design spec § Template catalog: "Opaque (clause-level bail) in v1: switch lifts"
  // ---------------------------------------------------------------------------
  {
    specSection: "### Switch lift — literal discriminator",
    reason: "opaque in v1; clean v2 candidate (morally an if/else-if list)",
  },
  {
    specSection: "### Switch lift — `switch(true)` rule chain",
    reason: "opaque in v1 (design spec § Template catalog)",
  },
  {
    specSection: "#### Fallthrough groups",
    reason: "opaque in v1 (switch fallthrough, design spec § Template catalog)",
  },

  // ---------------------------------------------------------------------------
  // celFn inlining — opaque in v1
  // Design spec § Template catalog: "Opaque (clause-level bail) in v1: celFn inlining"
  // ---------------------------------------------------------------------------
  {
    specSection: "### celFn inlining",
    reason: "opaque in v1 (design spec § Template catalog)",
  },

  // ---------------------------------------------------------------------------
  // Tail-call recursion fold — opaque in v1
  // Design spec § Template catalog: "Opaque (clause-level bail) in v1: tail-call recursion folds"
  // ---------------------------------------------------------------------------
  {
    specSection: "### Tail-call recursion fold",
    reason: "opaque in v1 (design spec § Template catalog)",
  },
  {
    specSection: "#### Multi-parameter helpers (Phase 2)",
    reason: "opaque in v1 (celFn Phase 2, design spec § Template catalog)",
  },

  // ---------------------------------------------------------------------------
  // for-of / for-in macro lift — BLOCK form bails to opaque in v1.
  // The EXPRESSION form (.some/.every) IS covered under ### Array macros fixtures.
  // The block form (for-of/for-in statement) is not handled by the walker's
  // tryBuildBinding or dispatchBlock — it falls through to opaque.
  // Design spec § Template catalog: the quantifier template handles .some/.every
  // call expressions; the for-of block lift is a separate lowering form that
  // v1 does not template-explain.
  // ---------------------------------------------------------------------------
  {
    specSection: "### `for-of` / `for-in` macro lift",
    reason:
      "block-form for-of/for-in macro lift bails to opaque in v1; the expression-form .some/.every is covered under Array macros (quantifier/some and quantifier/every fixtures); the walker's dispatchBlock does not handle ForOfStatement shapes",
  },

  // ---------------------------------------------------------------------------
  // Destructuring sub-shapes — compiler rejects; explainer bails to opaque
  // These are rejected patterns in the compiler, but appear as headings in the spec.
  // ---------------------------------------------------------------------------
  {
    specSection: "#### Array destructuring",
    reason:
      "array destructuring is a phrase-level building block (produces PathPhrase/FallbackPhrase operands); exercised within whereBinding fixtures; no standalone clause template needed",
  },
  {
    specSection: "#### IIFE parameter destructuring",
    reason:
      "IIFE parameter destructuring is handled compositionally within the whereBinding/IIFE template; exercised indirectly by the IIFE fixture",
  },
  {
    specSection: "#### Rejected sub-shapes",
    reason:
      "compiler-rejected patterns (rest, nested, computed destructuring) — explainer receives no valid zone AST for these; no explain template warranted",
  },

  // ---------------------------------------------------------------------------
  // Optional chaining — bare a?.b without ?? bails to code phrase in v1.
  // The ?? and seam-fusion forms ARE covered (fixtures: nullish/fallback,
  // nullish/seam-fusion). Bare optional chain without fallback is a conservative
  // v1 bail: the path is emitted as a code phrase (reason "optional-chain").
  // This heading covers the bare a?.b lowering that has no ?? companion.
  // ---------------------------------------------------------------------------
  {
    specSection: "### Optional chaining",
    reason:
      "bare a?.b (no ?? fallback) bails to code phrase in v1; the ?? and seam-fusion forms are covered by fixtures nullish/fallback and nullish/seam-fusion under the Nullish coalescing and Optional chain seam fusion headings respectively",
  },

  // ---------------------------------------------------------------------------
  // Time and bytes sub-sections
  // Constructors, Arithmetic, Equality-between-branded, Accessor methods:
  // These are phrase-level building blocks or compiler-rejected; no standalone
  // explain clause template is defined for them.
  //
  // Comparison ordering (Timestamp/Duration) IS covered by fixture comparison/time
  // under the "### Time and bytes" heading itself. The sub-headings below are
  // purely phrase-level or rejected.
  // ---------------------------------------------------------------------------
  {
    specSection: "#### Constructors",
    reason:
      "Timestamp/Duration/Bytes constructors are phrase-level building blocks (produce PathPhrase or code phrases); no standalone clause template; value appears inside comparison/membership operands",
  },
  {
    specSection: "#### Equality between a branded type and a non-matching peer",
    reason:
      "compiler-rejected form (STATIC_TYPE_MISMATCH); no valid zone AST reaches the explainer for this pattern",
  },
  {
    specSection: "#### Arithmetic",
    reason:
      "branded-type arithmetic (Timestamp ± Duration, Bytes concat) is a phrase-level building block rendered as code phrase in v1 (design spec: verbalizing math is low-ROI legalese)",
  },
  {
    specSection: "#### Accessor methods",
    reason:
      "Timestamp/Duration accessor methods (.getFullYear() etc.) are phrase-level building blocks rendered as code phrases in v1",
  },
];
