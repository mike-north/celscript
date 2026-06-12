# Expression explanations — design

**Date:** 2026-06-12
**Status:** Approved (brainstorm complete; implementation not started)

## Problem

celscript expressions encode policies — frequently authorization policies — that people who do not
read TypeScript or CEL must review and approve. Today the only renderings of a zone are code-shaped:
the TS source, the compiled CEL, the demo's chip bar, and the decision-tree graph. None of them
answer "what does this rule mean?" for a non-technical reviewer.

We want a **deterministic, template-based, human-readable explanation** of a zone. Example:

```ts
["admin", "super-admin"].includes(user.role)
```

> `user.role` is either `"admin"` or `"super-admin"`

Hard requirements established during design review:

- **No LLM at runtime.** Purely template-based; same input → same output (matters for approval
  audit trails).
- **Audience is non-technical reviewers** (as close as pragmatically possible). Authz approval is
  the anchor use case.
- **Authz rules out silent approximation.** Prose may simplify, but every simplification is
  recorded in the output structure. There is no state where the explanation is *wrong*; unexplainable
  constructs bail out explicitly.
- **~Zero added compile cost.** Explanation is opt-in and must not slow the TS→CEL compile path.

Deferred by explicit decision (not feasibility-critical):

- **Human-friendly field names.** `user.role` renders as the raw dotted path for now. TSDoc on
  `Context` fields (which the compiler's TypeChecker already sees) is the planned v2 source of
  display names; the data model reserves the slot from day one.

## Decision: standalone explain pass over the TS AST (approach A)

A new package `@mike-north/celscript-explain` performs its **own walk of the zone's TS expression
body**, reusing the `ts.Program` / `TypeChecker` the compiler already built. Parsing and
type-checking dominate compile cost and are shared; the explain walk is a single O(nodes) pass with
no I/O, run only when requested.

Rejected alternatives:

- **B — build on chip-ast:** chip-ast is token/render-shaped (chips in a formula bar), not
  clause-shaped, and lacks checker-derived facts. Bending it into a sentence composer distorts both
  consumers.
- **C — emit explanations inside the compile walk:** taxes every compile (or forks emitter code
  paths), and emitter fragments are CEL-output-shaped while explanations need TS-intent shape
  (explain `?.`/`??` as the author's fallback intent, not the lowered ternary chains).

The analyzer's `DecisionNode` tree was considered as a skeleton input; rejected for v1 because its
notion of "leaf" stops where visualization stops, while the explainer must keep descending into
comparisons. The explainer's node taxonomy stays deliberately parallel to the analyzer's.

### Public API

```ts
// For tooling already holding a program (demo, ts-plugin):
explainZone(zone: CelZone, checker: ts.TypeChecker, options?: ExplainOptions): ExplanationResult;

// Convenience: drives the compiler's existing host machinery.
explainSource(source: string, options?: ExplainOptions): ExplanationResult[];
```

```ts
interface ExplanationResult {
  root: ExplanationNode;
  coverage: { clauses: number; opaqueClauses: number; codePhrases: number };
  markers: SimplificationMarker[]; // union of all markers in the tree
}
```

## Architecture: the two-level grammar

English has the same two syntactic levels the expression does; modeling both is what lets templates
compose instead of combinatorially exploding:

- **Clauses** — boolean-valued subtrees that render as sentences ("`user.role` is `"admin"`",
  "at least one item in `user.tags` is `"reader"`").
- **Phrases** — value-valued subtrees that render as noun phrases inside clauses ("`user.role`",
  "the number of items in `user.tags`", "`user.role` (or `defaults.role` if not set)").

Clause templates have phrase slots; phrases nest only in limited, vetted shapes. **Bail-out exists
at both levels:** an inexplicable operand degrades to a code-styled phrase (`` `price * quantity` ``
is greater than `100` — still a good sentence) without sinking the clause; an inexplicable clause
degrades to an opaque leaf ("an advanced condition", carrying the raw source) without sinking the
outline.

### Clause node kinds

| Kind | Source constructs |
|---|---|
| `allOf` | n-ary, flattened `&&` chains |
| `anyOf` | n-ary, flattened `\|\|` chains |
| `not` | `!` over a compound child (leaf negation prefers template-level negative forms) |
| `ifThenElse` | ternary |
| `quantifier` | `.some` / `.every`, the `for-of` macro lift, `Object.keys(M).some/every` |
| `comparison` | `===` `!==` `<` `<=` `>` `>=` (incl. Timestamp/Duration "is before / is after") |
| `membership` | array/string `.includes`, `in`, the `has()` lift, `Object.keys(M).includes` |
| `predicate` | `startsWith` / `endsWith` / `contains` / `matches`, `Array.isArray`, `typeof` narrowing |
| `booleanField` | bare boolean context field reference |
| `whereBinding` | const-decl chains, IIFE lifts, destructuring binds |
| `opaque` | clause-level bail-out; carries raw source text + reason |

### Phrase node kinds

| Kind | Notes |
|---|---|
| `path` | context field reference; carries a display-name slot (TSDoc, v2) |
| `literal` | string / number / boolean / null |
| `literalList` | literal array, for enumerations ("either `"a"` or `"b"`") |
| `fallback` | from `??` / `?.` seam fusion: "⟨X⟩ (or ⟨D⟩ if not set)"; always marked simplified |
| `count` | `.length` / `size()`: "the number of items in ⟨list⟩" |
| `itemRef` | the quantifier's bound variable ("that tag" / "it") |
| `code` | phrase-level bail-out: render the TS source as inline code |

### Node metadata (every node)

- `tsRange` — source range, enabling hover-highlight linking in the demo (sibling of the compiler's
  sourcemap discipline).
- `simplified: SimplificationMarker[]` — e.g. `fallback-collapsed` (the two distinct nullish seams
  of `a?.b ?? d` glossed as one "if not set"), `vacuously-true-when-empty` (`.every`),
  `rounding` (`int()` HALF_UP), `string-domain-assumed`. Renderers decide whether to surface
  markers; the tree never omits them.
- Template **IDs**, not baked strings — keeps the door open for adopter overrides and i18n without
  committing to either now.

## Renderers: outline is the artifact, sentence collapse is a policy

Two pure functions over the tree, shipped in the package. Output is a small neutral render-tree
(blocks + inline runs styled `code` / `emphasis` / `marker`) so the demo maps it to React and a CLI
maps it to text; the package picks no UI framework.

- **`renderOutline(root)`** — structured form. Connectives become "**any** of these hold:" /
  "**all** of these hold:" headers with indented children; `ifThenElse` becomes "If ⟨C⟩: ⟨T⟩;
  otherwise: ⟨F⟩"; `whereBinding` renders a trailing "where ⟨X⟩ means ⟨phrase⟩" definition list
  (deliberately *not* inline substitution, which explodes sentence length).
- **`renderSentence(root) → string | null`** — the collapse. A node may flatten only if every child
  is a leaf-sentence or a one-level group, using **scope words as precedence markers**:
  `anyOf(A, allOf(B, C))` → "⟨A⟩, **or both** ⟨B⟩ **and** ⟨C⟩." Two-element groups use
  *both / either*; 3+ use *all of / any of* with comma lists; anything deeper returns `null` and
  the surface falls back to the outline.
- **Negation:** each leaf template ships positive and negative variants ("does **not** include");
  structural `not` ("it is not the case that…") is the fallback for compound children only.

## Template catalog — v1 scope, mapped to spec § 20

Every template cites its lowering row in `spec/20-lowering.md`.

**Explained in v1:**

| Construct | Rendering sketch |
|---|---|
| `===` `!==` `<` `<=` `>` `>=` | "is / is not / is less than / is at least …"; count-aware special case: `tags.length >= 3` → "`user.tags` has at least 3 items"; Timestamp/Duration → "is before / is after" |
| `&&` / `\|\|` / `!` / ternary | connective + scope-word machinery |
| `.includes` (all three type-dispatches) | literal array → "is either `"a"` or `"b"`"; dynamic array → "is one of the values in ⟨list⟩"; string receiver → "contains" |
| `in` / `has()` lift / `Object.keys(M).includes` | "⟨M⟩ has a field named `"k"`" |
| `.some` / `.every` (+ `for-of` lift, `Object.keys` forms) | "at least one item in ⟨list⟩ ⟨body with itemRef⟩" / "every item in ⟨list⟩ …"; `.every` carries `vacuously-true-when-empty` |
| `?.` / `??` / seam fusion | `fallback` phrase, `fallback-collapsed` marker |
| const / IIFE / destructuring binds | "where ⟨X⟩ means ⟨phrase⟩"; destructuring defaults reuse the `fallback` phrase |
| boolean fields, `typeof`, `Array.isArray` | "`user.isActive` is true", "is text / is a number", "is a list" |
| `startsWith` / `endsWith` / `contains` / `matches` | "begins with / ends with / contains / matches the pattern" |

**Code-phrase (phrase-level bail) in v1:** arithmetic, `Math.*`, bitwise, casts (`int()` adds the
`rounding` marker), string transform chains (`substring` / `slice` / `indexOf` / case-mapping /
`trim`), standalone `.map` / `.filter` operands. These read fine inline as code; verbalizing math
is low-ROI legalese.

**Opaque (clause-level bail) in v1:** switch lifts, `celFn` inlining, tail-call recursion folds,
anything unrecognized. Switch-literal-discriminator is a clean v2 candidate (morally an
if/else-if list).

## Drift control

The known cost of approach A is a second walker that must track the emitter. Three layers:

1. **Unknown ⇒ opaque.** New lowerings degrade to bail-out, never to wrong prose. Drift makes
   explanations *quieter*, not *false*.
2. **Catalog conformance test.** A fixtures corpus with one snippet per lowering construct; CI
   asserts every fixture is either covered by a template (with a hand-written expected rendering —
   spec-first assertions, no snapshots) or listed in an explicit `INTENTIONAL_BAILS` registry with
   a reason. Adding a lowering without touching either fails the build.
3. **Shared recognizers.** The type-dispatch predicates the emitter already uses (e.g. string- vs
   array-receiver `.includes`) are exported from the compiler's internals and consumed by both
   walkers, so *classification* cannot drift even when templates lag.

## Testing

- **Unit (jest):** per-template tests — positive, negated, and bail paths; hand-written expected
  renderings citing the lowering row they encode.
- **Type (tsd):** public node-type unions and API signatures; positive + negative.
- **Integration:** explain every snippet in `examples/policies`; assert no throws and a minimum
  coverage ratio.
- **Conformance:** the drift-control corpus above.

## Surfaces and sequencing

- **v1:** the package + an "Explanation" pane in the demo (outline renderer, sentence collapse
  applied to shallow trees). The demo is the dogfooding surface for whether prose lands with the
  target audience.
- **v2 candidates (explicitly out of scope):** TSDoc-driven display names, ts-plugin hover prose,
  switch templates, adopter template overrides / i18n, hover-highlight linking via `tsRange`.

## Known risks (accepted)

- **Pronoun quality in quantifier bodies** is the riskiest prose problem; v1 scopes `itemRef` to
  simple substitution ("that tag" / "it"), not real anaphora.
- **`whereBinding` placement** (trailing definitions rather than inline substitution) trades
  immediacy for bounded sentence length; revisit only with user feedback.
