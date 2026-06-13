/**
 * Data model for celscript expression explanations.
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 */

/** Character-offset range into the zone's source file (enables hover-highlight, v2). */
export interface TsRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Every simplification the prose makes is recorded here; renderers decide
 * whether to surface markers, the tree never omits them.
 */
export type SimplificationMarker =
  /** `a?.b ?? d`'s two distinct nullish seams glossed as one "if not set". */
  | "fallback-collapsed"
  /** `.every` is true on an empty list; prose doesn't say so. */
  | "vacuously-true-when-empty"
  /** `int()` rounds HALF_UP; prose says "as a whole number" or elides. */
  | "rounding"
  /** comparison/length relied on a string-domain assumption. */
  | "string-domain-assumed";

interface NodeBase {
  readonly tsRange: TsRange;
  readonly simplified: readonly SimplificationMarker[];
  /** Template registry id, e.g. "comparison.ge", "membership.literal-list". */
  readonly templateId: string;
}

// ---------- Phrases (value-valued; render as noun phrases) ----------

export interface PathPhrase extends NodeBase {
  readonly kind: "path";
  /** Context-param-stripped dotted path, e.g. "user.role". */
  readonly path: string;
  /** Reserved for TSDoc display names (v2). Always undefined in v1. */
  readonly displayName?: string;
}

export interface LiteralPhrase extends NodeBase {
  readonly kind: "literal";
  readonly value: string | number | boolean | null;
}

export interface LiteralListPhrase extends NodeBase {
  readonly kind: "literalList";
  readonly items: readonly LiteralPhrase[];
}

/** From `??` / `?.` seam fusion. ALWAYS carries "fallback-collapsed". */
export interface FallbackPhrase extends NodeBase {
  readonly kind: "fallback";
  readonly primary: PhraseNode;
  readonly fallback: PhraseNode;
}

/** `.length` / `Object.keys(M).length` → "the number of items in ⟨of⟩". */
export interface CountPhrase extends NodeBase {
  readonly kind: "count";
  readonly of: PhraseNode;
}

/** The quantifier's bound variable. v1: simple substitution only. */
export interface ItemRefPhrase extends NodeBase {
  readonly kind: "itemRef";
  /** The TS binding name, e.g. "r" in `.some((r) => …)`. */
  readonly name: string;
}

/** Phrase-level bail-out: render the TS source as inline code. */
export interface CodePhrase extends NodeBase {
  readonly kind: "code";
  readonly source: string;
  readonly reason: string;
}

export type PhraseNode =
  | PathPhrase
  | LiteralPhrase
  | LiteralListPhrase
  | FallbackPhrase
  | CountPhrase
  | ItemRefPhrase
  | CodePhrase;

// ---------- Clauses (boolean-valued; render as sentences) ----------

export interface AllOfClause extends NodeBase {
  readonly kind: "allOf";
  readonly children: readonly ClauseNode[]; // n-ary, flattened && chains
}

export interface AnyOfClause extends NodeBase {
  readonly kind: "anyOf";
  readonly children: readonly ClauseNode[]; // n-ary, flattened || chains
}

/** `!` over a COMPOUND child only — leaf negation uses the leaf's `negated`. */
export interface NotClause extends NodeBase {
  readonly kind: "not";
  readonly child: ClauseNode;
}

export interface IfThenElseClause extends NodeBase {
  readonly kind: "ifThenElse";
  readonly condition: ClauseNode;
  readonly whenTrue: ClauseNode;
  readonly whenFalse: ClauseNode;
}

export type ComparisonOp = "eq" | "neq" | "lt" | "le" | "gt" | "ge";

export interface ComparisonClause extends NodeBase {
  readonly kind: "comparison";
  readonly op: ComparisonOp;
  readonly left: PhraseNode;
  readonly right: PhraseNode;
  /** "default" | "count" (lhs is CountPhrase: "has at least N items") | "time" (is before/after). */
  readonly flavor: "default" | "count" | "time";
  readonly negated: boolean;
}

export interface MembershipClause extends NodeBase {
  readonly kind: "membership";
  readonly variant:
    | "literal-list" // ["a","b"].includes(x) → "is either …"
    | "dynamic-list" // arr.includes(x) / x in arr → "is one of the values in ⟨arr⟩"
    | "string-contains" // s.includes(p) → "contains"
    | "has-field"; // 'k' in obj / has() lift / Object.keys(M).includes(k)
  readonly subject: PhraseNode; // the tested value (or the map, for has-field)
  readonly object: PhraseNode; // the list / string / key
  readonly negated: boolean;
}

export interface PredicateClause extends NodeBase {
  readonly kind: "predicate";
  readonly variant:
    | "starts-with"
    | "ends-with"
    | "contains"
    | "matches"
    | "is-list" // Array.isArray
    | "is-text" // typeof === "string"
    | "is-number" // typeof === "number"
    | "is-boolean"; // typeof === "boolean"
  readonly subject: PhraseNode;
  /** Argument phrase; undefined for is-list / is-text / is-number / is-boolean. */
  readonly argument?: PhraseNode;
  readonly negated: boolean;
}

export interface BooleanFieldClause extends NodeBase {
  readonly kind: "booleanField";
  readonly field: PathPhrase;
  readonly negated: boolean; // "is true" / "is false"
}

export interface QuantifierClause extends NodeBase {
  readonly kind: "quantifier";
  readonly mode: "some" | "every"; // .some/.every, for-of lift, Object.keys forms
  readonly list: PhraseNode;
  /** TS binding name the body's ItemRefPhrases refer to. */
  readonly itemName: string;
  readonly body: ClauseNode;
  readonly negated: boolean;
}

export interface WhereBinding {
  readonly name: string;
  readonly value: PhraseNode;
  readonly tsRange: TsRange;
}

/** const-decl chains, IIFE lifts, destructuring binds. */
export interface WhereBindingClause extends NodeBase {
  readonly kind: "whereBinding";
  readonly bindings: readonly WhereBinding[];
  readonly body: ClauseNode;
}

/** Clause-level bail-out. Carries the raw source + reason. Never wrong. */
export interface OpaqueClause extends NodeBase {
  readonly kind: "opaque";
  readonly source: string;
  readonly reason: string;
}

export type ClauseNode =
  | AllOfClause
  | AnyOfClause
  | NotClause
  | IfThenElseClause
  | ComparisonClause
  | MembershipClause
  | PredicateClause
  | BooleanFieldClause
  | QuantifierClause
  | WhereBindingClause
  | OpaqueClause;

export type ExplanationNode = ClauseNode | PhraseNode;

// ---------- Result ----------

export interface ExplanationCoverage {
  readonly clauses: number; // total clause nodes
  readonly opaqueClauses: number; // kind === "opaque"
  readonly codePhrases: number; // kind === "code"
}

export interface ExplanationResult {
  readonly root: ClauseNode;
  readonly coverage: ExplanationCoverage;
  /** Union of all markers in the tree (deduped). */
  readonly markers: readonly SimplificationMarker[];
}

export interface ExplainOptions {
  /** explainSource only: synthetic filename / host / extra in-memory files. */
  readonly fileName?: string;
  readonly host?: "auto" | "node" | "browser";
  readonly additionalFiles?: Readonly<Record<string, string>>;
}
