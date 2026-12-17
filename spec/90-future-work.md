# celscript spec § 90 — Future work

This document lists items that are *direction-agreed but not yet normative*. Each entry has:

- A description of the feature
- The motivating use case
- A sketch of how it would fit into the existing spec (which sections would change)
- Open design questions blocking it
- Whether shipping it is a minor or major version bump

Implementations MAY anticipate any of these. Conformance is judged against the v0.3 surface; future-work entries are informational here and become normative when they ship.

This document is the canonical spec-level view of pending work. Some of the same items also appear in development-time tracking docs alongside the implementation source — those are working notes, not spec material; this file is authoritative.

---

## 90.1 Sourcemap support

**Status: shipped (2026-05-21).** This section is preserved for historical context; the normative spec for sourcemaps now lives in [`20-lowering.md § 20.7`](./20-lowering.md#207-determinism-contract) (per-lowering anchor rules and determinism) and [`30-authoring-surfaces.md`](./30-authoring-surfaces.md#sourcemap-surface) (the public `SourceMap` API and cross-file attribution policy). The implementation entry-points are [`packages/compiler/src/sourcemap.ts`](../packages/compiler/src/sourcemap.ts) (the map module and Source Map v3 serializer) and [`packages/compiler/src/visit.ts`](../packages/compiler/src/visit.ts) (the Fragment-based emit refactor that records entries during lowering).

The shipped surface diverges from the original sketch in three ways worth calling out:

- **Per-zone, not per-file.** Each `CompiledZone` carries its own `SourceMap`. Multi-zone files have N independent maps. This matches celscript's zone-independent compilation model and avoids the offset-collision question.
- **`findCelSpans(loc)` replaces `tsToCel`.** The original `ReadonlyMap<SourceRange, …>` was object-identity-keyed and would have been unusable in practice; the method form covers the same use case (find every CEL span derived from a TS range) without the broken Map keying.
- **Cross-file attribution preserves helper-file positions.** When a `celFn` helper body inlines into a zone across a module boundary, sourcemap entries point at the *helper's* actual TS positions (not the call site). This diverges from the diagnostic-range hoisting in `tryInlineCelFnCall`, deliberately — sourcemaps serve runtime-error attribution and devtools navigation, where the helper file is the more useful target.

---

## 90.2 User-defined utility functions

**Status: shipped (2026-05-18).** This section is preserved for historical context; the normative spec for `celFn` helpers now lives in [`10-subset.md § celFn helpers`](./10-subset.md#celfn-helpers) and [`20-lowering.md § celFn inlining`](./20-lowering.md#celfn-inlining). The diagnostic codes `CEL011`, `CEL012`, and `CEL013` are catalogued in [`30-authoring-surfaces.md`](./30-authoring-surfaces.md).

**Remaining follow-ups** (the [open questions](#open-questions) below — inlined-body caching/dedupe and cross-package helper resolution) are tracked in [#101](https://github.com/mike-north/celscript/issues/101).

### Goal

Authors should be able to define small named helpers in a celscript zone (or in a shared module imported by one) and use them in expressions, *as long as the function body stays within the celscript expression subset.* This avoids forcing every shared predicate to be inlined.

### Use cases

```ts
// in policy-helpers.ts
import { celFn } from "@mike-north/celscript-core";

export const isAdminOrEditor = celFn(
  (user: { role: string }) => user.role === "admin" || user.role === "editor"
);

// in policy.ts
import { expr } from "@mike-north/celscript-core";
import { isAdminOrEditor } from "./policy-helpers";

export default expr<Context>((ctx) =>
  isAdminOrEditor(ctx.user) && ctx.req.method === "GET"
);
```

### Constraints

To preserve P1 and P2, a user-defined helper MUST:

| Constraint | Rationale |
|---|---|
| Be wrapped in a marker (e.g. `celFn`) so the compiler recognizes it as an expression-level helper, not a runtime function. | Without a marker, every external function call would have to be analyzed; with a marker, the boundary is explicit. |
| Have a single arrow expression body (or a block matching one of the [body shapes](./10-subset.md#body-shapes)). | Same expression-subset constraints as a zone body. |
| Take primitive / list / map / record parameters only. | Function-typed parameters can't be lowered (no first-class functions in CEL). |
| Return a value typed by the celscript subset (no `void`, no class instances, no Promises). | Return type must lower. |
| Not invoke `eval`, `Function`, or any non-helper external function. | All transitively-called functions must themselves be `celFn` helpers. |

The compiler enforces these as compile-time errors when it inlines a helper.

### Lowering strategy

Helpers MUST be *inlined* into the calling zone at compile time. The compiler:

1. Resolves the helper's module via TypeScript's module resolution.
2. Compiles the helper's body as a celscript sub-expression, with the helper's parameters in scope.
3. Replaces the call site `isAdminOrEditor(ctx.user)` with the helper's body expression, substituting parameters for arguments.
4. Wraps with `cel.bind` if any argument is a non-trivial expression that would be evaluated multiple times by the inlined body.

Alternative: lower to a CEL named expression registered with the host environment. This would require P2 widening to allow custom function registration, and is therefore explicitly rejected — inlining keeps the capability envelope clean.

### Spec impact

- New section in [`10-subset.md`](./10-subset.md): `celFn` markers and the helper-import path.
- New section in [`20-lowering.md`](./20-lowering.md): inline-and-bind lowering rule.
- New diagnostic codes:
  - `CEL011 NON_CELFN_HELPER` — a function call to an external function that isn't a `celFn`-marked helper.
  - `CEL012 HELPER_BODY_INVALID` — a helper whose body uses forms outside the celscript subset (reports the inner-most violation).
  - `CEL013 HELPER_PARAMETER_INVALID` — a helper with disallowed parameter shapes (rest, default, destructured, function-typed).
- ESLint plugin: a rule to lint helper modules independently (since they're "celscript sub-expressions" not zones, they don't naturally fall under the current `valid-cel-expression` rule).

### Open questions

- **Module boundary handling.** If the helper is in a different package, do we follow npm dependencies? Best-case: only helpers in the same workspace, identified by their `celFn` marker, are eligible. External packages would need to opt in.
- **Caching.** Repeated calls to the same helper with different arguments produce the same inlined body N times. CEL doesn't dedupe at parse time. A future optimization could lift the inlined body once via `cel.bind`, but only when there are zero references to the bound name elsewhere.
- **Recursion.** Direct recursion is rejected. Mutual recursion is rejected. See [§ 90.3](#903-tail-call-recursion-iteration-fold) for the planned successor story.

### Version impact

Minor — purely additive. Existing zones continue to work.

---

## 90.3 Tail-call recursion → iteration fold

**Status: shipped — Phase 1 (2026-05-20) and Phase 2 (2026-05-20).** The full tail-call fold — single-parameter helpers AND multi-parameter helpers with both value-typed and function-typed extra parameters — is now normative. The normative spec lives in [`10-subset.md § Tail-call recursion fold`](./10-subset.md#tail-call-recursion-fold), [`20-lowering.md § Tail-call recursion fold`](./20-lowering.md#tail-call-recursion-fold), and [`30-authoring-surfaces.md`](./30-authoring-surfaces.md). The remainder of this section is preserved for historical context.

**Deferred follow-up:** the reduce/accumulator fold shape (and the indefinitely-deferred mutual-recursion case) is tracked in [#100](https://github.com/mike-north/celscript/issues/100).

### Goal

A small set of recursive helpers can be transformed into CEL iteration (`.exists` / `.all` / `.filter` / `.map` / explicit `cel.bind` chain) by the compiler. This makes "recursive predicate" code natural to write in TypeScript without forcing authors into the imperative loop shapes of [§ 10.5](./10-subset.md#105-pattern-lifts).

### Use cases

```ts
import { celFn } from "@mike-north/celscript-core";

// A flatten-and-find helper expressed recursively
export const anyNodeMatching = celFn(
  (nodes: readonly Node[], predicate: (n: Node) => boolean): boolean => {
    if (nodes.length === 0) return false;
    const [head, ...tail] = nodes;
    if (predicate(head)) return true;
    return anyNodeMatching(tail, predicate);
  }
);
```

The intent here is clearly "is there any node satisfying the predicate?" — equivalent to `nodes.some(predicate)`. The compiler should recognize the tail-recursive shape and lower to `nodes.exists(n, predicate(n))`.

### Restricted to tail-call shapes

Only the *tail-call-on-a-shrinking-list* shape is supported in v0.2:

| Pattern recognized | Lowers to |
|---|---|
| `if (xs.length === 0) return BASE; const [h, ...t] = xs; if (P(h)) return EARLY; return F(t, …);` where `EARLY` and `BASE` are opposite bool literals | `xs.exists(h, P(h))` or `xs.all(h, !P(h))` depending on which bool fires early |
| `if (xs.length === 0) return ACC; const [h, ...t] = xs; return F(t, REDUCE(ACC, h));` | (deferred — needs CEL `reduce` semantics; no portable primitive in v0.2 — tracked in [#100](https://github.com/mike-north/celscript/issues/100)) |

Anything else (multiple recursion calls, recursion on subtree structure, ackermann-like patterns) is rejected — TypeScript-level mutual recursion or tree recursion has no CEL form.

### Spec impact

- Inherits the `celFn` machinery from § 90.2.
- New section in [`20-lowering.md`](./20-lowering.md): tail-call recognition rules.
- New diagnostic codes:
  - `CEL020 RECURSION_NOT_TAIL_CALL` — a `celFn` helper that recurses but not in tail position.
  - `CEL021 RECURSION_SHAPE_UNSUPPORTED` — a `celFn` helper with a recursion shape the compiler can't fold to iteration.

### Open questions

- ~~Destructuring (`const [h, ...t] = xs`) is currently rejected by [§ 10.7](./10-subset.md#107-identifiers-and-bindings).~~ **Resolved.** Flat destructuring is now supported per [`10-subset.md § Destructuring bindings`](./10-subset.md#destructuring-bindings), but array rest (`...t`) remains rejected outside this lift — there is no portable CEL list-slice. The recognizer for the tail-call lift MUST match the *syntactic* `const [h, ...t] = xs` shape directly and never emit a slice; the rest binding is consumed by the fold and never appears in the lowered CEL.
- Mutual recursion between two `celFn`s — defer indefinitely; the analysis cost vs. value isn't favorable for policy code.

### Version impact

Minor.

---

## 90.4 Numeric `int` / `double` discipline

**Status: shipped** (tracked in [#7](https://github.com/mike-north/celscript/issues/7)). The normative spec lives in [`10-subset.md § 10.2 Operators`](./10-subset.md#102-operators), [`10-subset.md § 10.3 Member access`](./10-subset.md#103-member-access-and-structures), and [`20-lowering.md §§ 20.1–20.3`](./20-lowering.md). The remainder of this section documents the shipped model, its known limitations, and tracked escape hatches.

### Shipped model — one-world, double-domain

Every TypeScript `number` is a CEL `double`. Arithmetic is double-domain and bit-identical to JavaScript (both are IEEE-754 binary64). `/` is real division — `1 / 2` → `0.5`. Integer literals emit as `double` in all positions except *int-required slots* (comparison/equality operand, list index, bitwise operand/shift count, `%` operand, `int()`/`uint()` argument, string-method integer arguments). `%` requires both operands to be statically integer-valued; `%` on `number` operands rejects with `CEL001`.

`int(x)` / `uint(x)` coerce a `double` to `int64` / `uint64` rounding **HALF_UP** (nearest, ties away from zero), lowered to `int(math.round(x))` / `uint(math.round(x))` — except string-parse arguments and integer-producing arguments (`Math.floor`/`ceil`/`round`/`trunc`/`sign`, integer-valued literals in int-required slots) which pass through without a redundant `math.round` wrapper.

Dynamic list index must use explicit `int(...)` — `arr[ctx.n]` (where `n` is `double`) rejects; `Math.floor(x)` does not qualify (it returns `double`).

### Ranges & limitations

| Magnitude | Behavior |
|---|---|
| `\|x\| ≤ 2^53` | Fully safe. `number` ↔ `int64` round-trip is lossless. |
| `2^53 < \|x\| < 2^63` | **Documented limitation.** A `number` in this band is already an approximate double (JS rounds such literals on read); exact integers are unsupported. |
| `\|x\| ≥ 2^63` | `int(x)` → CEL runtime **throw** (overflow). The new ESLint rule `no-unsafe-int-coercion` flags a static literal handed directly to `int(...)` or `uint(...)` that lies outside the target type's range — for `int(...)`, `≥ 2^63` or `< -2^63`; for `uint(...)`, negative or `≥ 2^64` — surfacing the inevitable throw at lint time. |

### Configurable rounding modes (deferred — [#106](https://github.com/mike-north/celscript/issues/106))

The initial release ships `HALF_UP` only. A configurable rounding-mode argument (the Java-style `RoundingMode` vocabulary — `DOWN`/`FLOOR`/`CEILING`/`HALF_UP`/`UP`/`HALF_DOWN`/`HALF_EVEN`/`UNNECESSARY`) is deferred to [#106](https://github.com/mike-north/celscript/issues/106). Authors who need a different rounding today can compose `int(Math.floor(x))`, `int(Math.ceil(x))`, etc.

### Escape hatches for large integers and exact decimals (not built — future work)

Both the `> 2^53` exact-integer limitation and the absence of exact decimal arithmetic have the same shape of "way out": bind a utility set into the CEL world.

- **Exact large integers (`bigint`):** represent the value as a **string carrying a leading type-tag sigil** (e.g. `"#9223372036854775808"`), with a bound function set (`bigintAdd`, `bigintCompare`, …) that parses, operates exactly, and re-tags. Keeps exact integer math inside a *bound-utilities extension* without requiring a new CEL core type.
- **Exact decimals:** the same tagged-string approach with a decimal utility set.

Both are documented in [`docs/js-cel-divergences.md`](../docs/js-cel-divergences.md) with tracking issues. Neither is being built now.

### Version impact

Minor (behavior changes are correctness fixes for P1 violations; called out in the changeset).

---

## 90.5 `Timestamp` / `Duration` / `Bytes` branded types

**Status: shipped (2026-05-20).** The branded value types and their constructor + accessor surface are now normative. The full specification lives in [`10-subset.md § Time and bytes`](./10-subset.md#time-and-bytes) and [`20-lowering.md § Time and bytes`](./20-lowering.md#time-and-bytes); the cross-brand `STATIC_TYPE_MISMATCH` defense is in [`30-authoring-surfaces.md`](./30-authoring-surfaces.md). The remainder of this section is preserved for historical context.

### Goal

Real-world policy code is time-aware. Today celscript has no story for CEL's `timestamp` / `duration` / `bytes` value families.

### Sketch

Add three branded types to `@mike-north/celscript-core`:

```ts
declare const __timestampBrand: unique symbol;
declare const __durationBrand: unique symbol;
declare const __bytesBrand: unique symbol;

export type Timestamp = string & { readonly [__timestampBrand]: "Timestamp" };
export type Duration = string & { readonly [__durationBrand]: "Duration" };
export type Bytes = string & { readonly [__bytesBrand]: "Bytes" };

export function timestamp(iso: string): Timestamp;
export function duration(d: string): Duration;
export function bytes(b: string): Bytes;
```

A snippet uses them as:

```ts
import { expr, timestamp, duration } from "@mike-north/celscript-core";

export type Context = { event: { at: Timestamp } };

export default expr<Context>((ctx) =>
  ctx.event.at >= timestamp("2026-01-01T00:00:00Z") &&
  ctx.event.at <= timestamp("2026-12-31T23:59:59Z")
);
```

→ `event.at >= timestamp("2026-01-01T00:00:00Z") && event.at <= timestamp("2026-12-31T23:59:59Z")`

### Spec impact

- New section in [`10-subset.md`](./10-subset.md): branded-type literals as accepted forms.
- New entries in [`20-lowering.md`](./20-lowering.md): the three constructors map to their CEL casts.
- New supported operations: timestamp/duration arithmetic, `getFullYear`/etc.-style accessors that CEL exposes on timestamps.
- The Context type author imports the branded types from `@mike-north/celscript-core` for fields they want to be time-typed.

### Open questions

- Do we expose CEL's full timestamp accessor library (`.getDate()`, `.getFullYear()`, …)? Probably yes — they're portable across runtimes via the CEL spec core.
- Conversions: `Date` ↔ `Timestamp`. JS `Date` has no celscript form; converting requires `.toISOString()` at the host boundary. The branded type avoids the in-zone `Date` problem entirely.

### Version impact

Minor (purely additive).

---

## 90.6 Other tracked items

These are smaller and don't warrant their own section.

| Item | Status |
|---|---|
| **`.indexOf(x) !== -1 → .includes(x)` ESLint autofix** | Needs `parserServices` integration so the rule can ask the TypeChecker whether the receiver is a string or array before rewriting. |
| **`**` exponentiation** | Would lower to `math.pow(x, y)` when the math extension supports it. cel-go does; cel-cpp is less consistent. Rejected for now (P2). |
| **Comma operator** | Falls through to the generic "operator not supported" message today. A targeted message saying "use `const` to sequence values" would be UX polish; no semantic change. |
| **In-browser sourcemaps via the playground** | Once § 90.1 lands, the demo's CEL output pane should highlight the source range when hovering compiled CEL. |
| **Result type for hosts and integer results** | A declared result type ([`10-subset.md` § Declared result type](./10-subset.md#declared-result-type)) is checked but not reported. A `CompiledZone.resultType` (bool, string, double, list, …) would let hosts that need a specific CEL type, such as a bool-only admission policy, check it without re-parsing. A branded `Int` result would let a snippet promise a CEL `int` instead of `number`. Neither is built. |
| **Native CEL `optionals` extension** | Optional emission mode: when the host enables `optionals`, the compiler could emit `a.?b` / `a.?b.orValue(d)` instead of the `cel.bind`-based lowering. Shorter output; needs a per-emit "enabled extensions" flag. Out of scope for v0.1 because the bindings-based form is the portable default. |

## 90.7 String UTF-16 / Unicode semantics

JavaScript treats strings as sequences of UTF-16 code units and applies Unicode algorithms (case mapping, whitespace trimming) per the ECMA-262 spec; CEL treats strings as Unicode code points and exposes only ASCII/code-point primitives. Some string operations are therefore rejected outright today, and some are accepted only in constrained forms that stay safe — in both cases rather than lowering to subtly-divergent CEL (P1). Each has a tracked unlock path:

| Concern | Today's status | Unlock tracking |
|---|---|---|
| **UTF-16 indexing & position** — JS counts/indexes by UTF-16 code unit; CEL by code point | **Partially addressed.** `s.length` (Phase 3a, 2026-06-03) and `s.indexOf` / `s.lastIndexOf` (Phase 3b, 2026-06-03 via the `advanced-strings` pack `string.index-query` capability) now lower on arbitrary text. Remaining: `s[i]` element indexing and `for-of` / `for-in` over strings remain out of scope. String relational ordering `<`/`<=`/`>`/`>=` is intentionally domain-only by prior decision. `.substring`, `.slice`, and `.charAt` are intentionally domain-only by design (lone-surrogate wall — they return a substring that can be a lone surrogate, which has no valid CEL string representation, so they cannot be pack-enabled). See [§ 10.8 Extension packs](./10-subset.md#108-extension-packs) and [§ 90.8](#908-extension-packs--phase-3b-strings16-completion). | [#89](https://github.com/mike-north/celscript/issues/89) |
| **Unicode transformation algorithms** — JS whitespace set / case mapping differ from CEL/Go | **Partially addressed.** `toLowerCase`/`toUpperCase`/`trim` lower via the ASCII assertion (shipped Phase 2b, 2026-06-03). Remaining: full-Unicode (non-ASCII) case mapping and whitespace trimming. | [#98](https://github.com/mike-north/celscript/issues/98) — a future Unicode-case pack would register the JS-equivalent transformation functions as host functions, matching the `advanced-strings` pattern. |

The ASCII/BMP-restricted refined-type path (domain assertions) and the extension-pack path are now both active for different operations; the domain-assertion path is cheaper (no host registration) and preferred when the domain is statically provable, while the pack path covers arbitrary text at the cost of host registration.

## 90.8 Extension packs — Phase 3b (`strings16.*` completion)

Phase 3a shipped `strings16.length` (2026-06-03). Phase 3b shipped `strings16.indexOf` / `strings16.lastIndexOf` (2026-06-03) via the new `string.index-query` capability in the `advanced-strings` pack. The table below records what shipped, what is intentionally not being done, and what is genuinely deferred.

| JS method | Status | Notes |
|---|---|---|
| `s.indexOf(sub)` / `s.indexOf(sub, from)` | **Shipped** (Phase 3b, 2026-06-03) | `strings16.indexOf(s, sub)` / `strings16.indexOf(s, sub, from)` — UTF-16 code-unit semantics; enabled via `string.index-query` capability. |
| `s.lastIndexOf(sub)` / `s.lastIndexOf(sub, from)` | **Shipped** (Phase 3b, 2026-06-03) | `strings16.lastIndexOf(s, sub)` / `strings16.lastIndexOf(s, sub, from)` — same. |
| `s.substring(start, end?)` / `s.slice(start, end?)` / `s.charAt(i)` on arbitrary text | **Intentionally not pack-enabled (by design)** | These methods return a substring, which on astral text can be a lone surrogate. A lone surrogate is not a valid Unicode scalar value and has no valid CEL string representation — a `strings16.codeUnitSlice` or `strings16.charAt` host function cannot be value-equivalent to JS on such inputs (returning U+FFFD or erroring both violate P1). They remain BMP/ASCII-domain-only. This is not deferred work; it is a permanent design boundary. |
| `s.split("")` (empty-separator, code-unit splitting) | **Deferred (minor)** | Non-empty-separator `split` already works on arbitrary text. Empty-separator code-unit splitting is a niche case; deferred. |

String relational ordering (`<`/`<=`/`>`/`>=`) on arbitrary text is intentionally domain-only by a prior design decision (not tracked here).

## Cross-references

- [`docs/ecma262-coverage.md` § Open follow-ups](../docs/ecma262-coverage.md#open-follow-ups) — the ECMA-262-aligned forms still under consideration.
- [`00-principles.md`](./00-principles.md) — every future-work item is also tested against the five principles before promotion.
