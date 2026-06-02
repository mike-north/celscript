# Extension packs framework — design

**Date:** 2026-06-01
**Status:** design approved; implementation pending (phased)
**Related:** [#89](https://github.com/mike-north/celscript/issues/89) (JS string indexing), [#98](https://github.com/mike-north/celscript/issues/98) (Unicode trim/case), [#106](https://github.com/mike-north/celscript/issues/106) (rounding modes); principle P2 in `spec/00-principles.md`.

## 1. Motivation

celscript compiles a TypeScript subset to Google CEL under principle **P1 (value equivalence)**: the TypeScript inside a zone must evaluate to the same value as the compiled CEL. Principle **P2 (capability envelope)** currently freezes the runtime surface: emitted CEL must run on *CEL core + `strings` + `math` + `bindings`* with **no custom function registration**.

That frozen envelope keeps output maximally portable, but it permanently rejects whole classes of useful TypeScript:

- UTF-16-indexed string APIs over arbitrary text (`.length`, `substring`, `charAt`, `indexOf`, …) — CEL strings are code-point indexed (#89).
- Unicode `trim`/`toLowerCase`/`toUpperCase` (#98).
- Exact decimal arithmetic — CEL has only int64/uint64/double.
- Richer loop macros (e.g. `reduce`).

Each of these is unlockable only if the compiler may emit something beyond the base envelope. Rather than widen P2 ad hoc per feature, this design introduces a **capability-pack framework**: a principled way to declare named bundles of additional capability, document exactly which TypeScript features each unlocks, and have compiled output **declare** what it requires so hosts can satisfy (and verify) it.

The framework is co-designed with two concrete exemplars — **`advanced-strings`** and **`decimal`** — chosen because they stress different parts of the abstraction. Future packs (`bigint`, `financial`, `reduce`) are out of scope here but must fit the same shape.

## 2. Core model

### 2.1 Base vs. packs

The **base envelope** (CEL core + `strings` + `math` + `bindings`) is unchanged: always portable, zero host registration, the default. A **pack** is a named, versioned bundle of host-registered CEL functions plus the celscript lowerings it unlocks. Packs are purely additive — with no packs enabled and no domain assertions, the compiler behaves exactly as today (full backward compatibility; output byte-identical).

### 2.2 Enablement (source of truth: the compile option)

The integrator declares enabled packs (and string-domain assumptions) at compile time:

```ts
compile(src, {
  packs: ["advanced-strings", "decimal"],
  assumeStringDomain: "bmp", // "ascii" | "bmp" | undefined (default = no assumption)
});
```

The enabled-pack set (after dependency-closure resolution, §2.4) is the single source of truth for what the compiler will lower. This mirrors a deployment fact the integrator knows — which functions their CEL runtime registers — rather than inferring capability from imports. Importing a pack's types/constructors (e.g. `decimal`) is how an author *uses* a pack, but it does not silently change what the target runtime can run.

### 2.3 Capability-centric registry (many-to-many)

A TypeScript feature does **not** map one-to-one to a pack. One feature can be unlocked by several enablers, and one pack unlocks many features. The registry is therefore keyed by **capability** (a governed TypeScript form), and each capability lists its **enablers** in preference order:

1. **`base-conditional`** — a predicate; lowers to base CEL when statically safe (e.g. `substring` with statically in-range non-negative bounds — already supported today).
2. **`domain-assertion`** — requires a precondition the integrator asserts about input data (a `BmpString`/`AsciiString` branded operand, or `assumeStringDomain`). Lowers to base CEL, value-equivalent *given the assertion*.
3. **`pack`** — requires a pack enabled. Lowers to that pack's namespaced functions.

A `PackDescriptor` (§2.5) *contributes* `pack` enablers to capabilities; it is one enabler variety among several, not the center of the model.

### 2.4 Packs, descriptors, and dependencies

Two structures cooperate. **`PACK_REGISTRY`** maps pack *name → descriptor* (used to validate the `packs` option and resolve dependencies). A derived **capability registry** maps each *governed form → its ordered enablers*, assembled once from the base-conditional rules, the domain-assertion rules, and every pack descriptor's `enablers`. The capability registry is what §3.2 dispatch walks; `PACK_REGISTRY` is what §3.1 validation consults.

```ts
interface PackDescriptor {
  name: string;            // "advanced-strings"
  version: string;         // semver; flows into requiredPacks
  celNamespace: string;    // "strings16" — all provided fns emitted as <ns>.<fn>
  summary: string;
  dependsOn: string[];     // pack names; e.g. financial -> ["decimal"]
  providedFns: PackFn[];   // { celName, CEL param/return types, semantics spec } — imported from core's contract
  brandedTypes?: BrandSpec[]; // e.g. decimal's `Decimal`; empty for advanced-strings
  enablers: CapabilityEnabler[]; // which capabilities this pack enables and how to lower them
  docsMatrix: { capability: string; unlocks: string[] }[]; // pack -> TS features, drives the doc page
}
```

- **Dependencies.** `dependsOn` lists pack names. Enabling a pack resolves the **transitive closure** (enabling `financial` auto-enables `decimal`), so the compiler recognizes the dependency's types/functions while compiling the dependent pack. Auto-enable (rather than erroring "financial requires decimal") is ergonomic and safe because the manifest still makes the full requirement explicit. A dependent pack's lowerings may compose any transitively-enabled pack's functions (e.g. `financial` emits `decimal.*` calls), keeping domain packs thin.
- **Registry validation (build-time, in celscript's own tests):** every `dependsOn` name resolves; the dependency graph is acyclic; no two packs declare overlapping capability matchers (so dispatch is unambiguous). Malformed pack graphs fail fast in CI, never at user compile time.
- **Versioning:** first-party packs ship from the monorepo and version together, so `dependsOn` carries names only for v1. Version *ranges* are a natural later extension (the resolver has the hook).

### 2.5 Single-sourcing the contract

A pack's CEL function names + signatures live **once**, in `@mike-north/celscript-core/packs/<name>` (§4). The compiler descriptor and the docs matrix both reference that contract, so the emitted CEL, the JS reference impl, the host contract, and the docs cannot drift.

## 3. Compiler integration & gating

### 3.1 Threading enablement

`compile()`: validate each requested pack name against `PACK_REGISTRY` (unknown → error); resolve the `dependsOn` closure; build `enabledPacks: ReadonlySet<string>`; capture `assumeStringDomain`. These are placed on the existing per-compile `EmitContext`, alongside two accumulators: `usedPacks` and `usedPreconditions`. Empty `packs` + no domain assumption ⇒ no pack/assertion enabler can fire ⇒ output identical to today.

### 3.2 Ordered-enabler dispatch (the three-way decision)

At each governed capability site the compiler walks the capability's enablers in preference order (base-conditional → domain-assertion → pack) and takes the **first applicable** one:

1. **An enabler applies** → use its lowering. If it is a `domain-assertion`, record the precondition into `usedPreconditions`. If it is a `pack`, record the pack into `usedPacks`.
2. **No enabler applies, but enablers exist** → reject with a new **`PACK_REQUIRED`** diagnostic whose message enumerates *every* exit (e.g. *"`s.substring` on arbitrary text is rejected: statically bound the indices, assert `assumeStringDomain`/`BmpString`, or enable the `advanced-strings` pack"*), with a `helpUri` to the capability's doc entry. This is the actionable-rejection payoff — derived from the registry, not hand-coded per site.
3. **No enablers at all** → today's behavior unchanged (lower if base-safe, else the existing inherent rejection).

Preferring base → domain-assertion → pack means the compiler always picks the cheapest, most-portable value-equivalent lowering available.

### 3.3 The output contract: two axes

Each `CompiledZone` gains two declarations, derived automatically from what fired:

- **`requiredPacks: PackRequirement[]`** (name + version) — the dependency closure of every pack whose lowering fired. What the host **environment** must register. A base-only zone reports `[]` and runs anywhere, as today. Enables host **pre-flight**: refuse a zone whose required packs aren't registered, instead of a missing-function runtime error.
- **`assumedPreconditions: Precondition[]`** — e.g. *"field `name` assumed BMP"*, *"all strings assumed ASCII"*. What the **input data** must satisfy for the compiled CEL to be value-equivalent.

Together they state everything that must hold: environment requirements **and** input assumptions.

## 4. Runtime / host contract

### 4.1 Namespacing in emitted CEL

Each pack declares a stable `celNamespace`; all its functions are emitted **dotted**, like cel-go's `math.greatest`: `strings16.length(s)`, `strings16.substring(s, 0, 20)`, `decimal.add(a, b)`. This is collision-safe against the stdlib/`strings` ext and across packs, and makes output self-describing (the namespace identifies the owning pack).

### 4.2 Three artifacts per pack (single-sourced)

1. **Contract** — dotted function signatures + precise semantics, in the normative spec.
2. **JS reference impls** — in `@mike-north/celscript-core/packs/<name>`, powering `expr.eval(ctx)` so authors can unit-test policies; the P1 "reference" side. Extends the existing `builtins.ts` pattern.
3. **Conformance vectors** — `{ call, inputs, expectedOutput }` data committed to the repo. The JS reference impls are tested against them; celscript's own Go/wasm evaluator is tested against them; third-party hosts run them to certify. This guarantees *JS reference == host CEL == spec* — no silent P1 drift across runtimes.

### 4.3 celscript's own evaluator

The Go/wasm evaluator (currently registers `ext.Strings()`, `ext.Math()`, `ext.Encoders()`) additionally registers all first-party pack libraries (`strings16`, `decimal`, …) as `cel.Library` implementations, so the playground, tests, and the runtime-equivalence UAT exercise pack output end-to-end.

### 4.4 P2 (planned restatement)

**Status: not yet normative.** `spec/00-principles.md` still defines P2 as *"output requires no custom function registration."* That frozen rule remains in force for as long as no pack ships. This section describes the restatement that will land **together with the first phase that ships a real pack** (the phase that actually makes pack-requiring output possible) — likely a minor or major version bump. Until then, the framework is inert and P2 is unchanged.

The planned restatement: P2 shifts from *"output requires no custom function registration"* to:

> The compiled CEL requires nothing beyond the base envelope plus the packs it explicitly declares in `requiredPacks`, and is value-equivalent only when its `assumedPreconditions` hold. The base still requires zero registration; every capability beyond it is a named, spec'd, declared, conformance-tested requirement.

Portability becomes **declared and certifiable**, not frozen. When this ships, `spec/00-principles.md` is updated with this revision, framed as the determinism/portability contract; this design doc is not itself normative.

## 5. Exemplar pack A: `advanced-strings` (+ the string base tier)

The string-manipulation surface (`.length`, `substring`, `slice`, `charAt`, `indexOf`, `lastIndexOf`, `split`) has **two interchangeable routes** to value-equivalence; the integrator picks based on what they can promise about their data.

### 5.1 The divergence and the precise gate

JS indexes strings by **UTF-16 code unit**; CEL by **Unicode code point**. They differ *only* for code points **≥ U+10000** (astral/supplementary planes — emoji, rare CJK ext), which UTF-16 encodes as surrogate pairs (2 units) but are 1 code point. The condition that closes the gap is **all code points ≤ U+FFFF (BMP)**, or the stricter **ASCII (≤ U+007F)**. ("Valid UTF-8" is *not* the gate — UTF-8 encodes astral code points fine; cel-go already requires strings be valid UTF-8 regardless.)

### 5.2 Path (a) — input-domain assertion (base, no pack)

When a string operand is statically known BMP/ASCII, the compiler lowers the operations directly to existing base CEL (`size`, `substring`, `charAt`, `indexOf`, `lastIndexOf`, `split`) — value-equivalent, zero new functions, fully portable. Two granularities, both reducing to "this operand is statically BMP/ASCII":

- **Per-field branded type:** `ctx.name: BmpString` (when only some fields are constrained).
- **Context/compile-level default:** `assumeStringDomain: "ascii" | "bmp"` (ergonomic "all strings here are constrained"; brands every string field).
- **ASCII bonus:** ASCII case-mapping is unambiguous, so `"ascii"` *also* unlocks `toLowerCase`/`toUpperCase`/`trim` (#98) via base `lowerAscii`/`upperAscii`/`trim`.

This is a **trust-boundary assertion** — the same trust celscript already places in the context type (`ctx.age: number` is also unverified). The one asymmetry: a violated string-domain promise produces a *silent* value divergence rather than a type error, so celscript also offers validating `bmpString(s)`/`asciiString(s)` refinements that lower to a `matches("^[\\x{0}-\\x{FFFF}]*$")`-style guard for authors who want it checked.

### 5.3 Path (b) — the `advanced-strings` pack (host fns)

For **plain `string` with arbitrary/astral text**, base CEL genuinely cannot express UTF-16 semantics, so the pack provides host functions (`celNamespace: "strings16"`):

- `strings16.length(s) → int` — JS `s.length`.
- `strings16.codeUnitSlice(s, start, end) → string` — **raw** half-open extract for `0 ≤ start ≤ end ≤ length`. Each JS method's argument normalization (negative handling, swap, clamp) is replicated in the **compiler lowering** atop this one primitive + `strings16.length` + base math, so one host primitive powers `substring`/`slice`/`charAt`.
- `strings16.indexOf(s, search, from) → int`, `strings16.lastIndexOf(s, search, from) → int` — UTF-16 offsets, `-1` when absent.
- `strings16.split(s, sep, limit) → list<string>` — JS UTF-16 split, including `split("")` into code units.

### 5.4 The picker and unlocked surface

At a string-op site: operand statically BMP/ASCII → base lowering (no pack); else `advanced-strings` enabled → `strings16.*`; else `PACK_REQUIRED` offering both exits.

| Capability | base-conditional | domain-assertion | pack (`advanced-strings`) |
|---|---|---|---|
| `s.length` | — | `size(s)` | `strings16.length(s)` |
| `s.substring`/`slice`/`charAt` | statically safe bounds | `substring`/`charAt` | `strings16.codeUnitSlice(...)` + normalization |
| `s.indexOf`/`lastIndexOf` | — | `indexOf`/`lastIndexOf` | `strings16.indexOf`/`lastIndexOf` |
| `s.split` | non-empty literal sep, limit `0` | `split` | `strings16.split` |
| `s.toLowerCase`/`toUpperCase`/`trim` (#98) | — | ASCII only → `lowerAscii`/`upperAscii`/`trim` | (future Unicode-case pack) |

### 5.5 Deliberate exclusions

- **`s[i]` bracket indexing** stays rejected: JS returns `undefined` out-of-range, which has no CEL value. (`charAt`, which returns `""` OOB, is unlocked instead.)
- **`for-of` over a string** stays rejected here: JS `for...of` iterates by **code point**, a different axis from this pack.

## 6. Exemplar pack B: `decimal`

A useful contrast: decimal has **no base or domain-assertion enabler** — no promise about your data makes a `double` represent `0.1` exactly — so its sole enabler is the pack. It also introduces a **branded type + operator lowering** and **seeds a dependent pack**.

### 6.1 Wire format

A `Decimal` is a **plain canonical stringified numeral that always carries a decimal point**: `"0.1"`, `"19.99"`, integer values as `"19.0"`. No sigil. The decimal-point's presence is the structural discriminator, deliberately reserving **point-free** stringified numerals (`"9223372036854775808"`) for a future sibling **`bigint`/`int64` pack** — the two foundation numeric packs share one "stringified number" representation family distinguished by structure. Host `decimal.*` functions validate the numeral form; the branded TS type does the static separation.

### 6.2 Surface

- Core: symbol-branded `Decimal = string & { readonly [__decimalBrand]: "Decimal" }`; constructor `decimal("19.99")` → lowers to `decimal.parse("19.99")`.
- Provided functions (`celNamespace: "decimal"`): `parse`, `add`, `sub`, `mul`, `div`, `compare → int`, `toNumber → double` (explicit, lossy), `format → string`.

### 6.3 Operator lowering (capability-centric)

When an operand is statically `Decimal`:

- `a + b → decimal.add(a, b)` (`-`, `*` likewise).
- `a < b → decimal.compare(a, b) < 0` (and `<=`/`>`/`>=`).
- `a === b → decimal.compare(a, b) == 0` (so `"1.0"` equals `"1.00"`).
- **Mixed `Decimal` + `number` is rejected** — the author coerces explicitly (`decimal(x)`), mirroring the int/double domain discipline.

### 6.4 The hard sub-decision — deferred

`decimal.div` can be non-terminating (`1/3`), so it needs a **scale + rounding mode**, which entangles with the deferred `RoundingMode` work (#106). **This design fixes decimal's framework *shape* only** (type, wire format, operator-lowering pattern, mixed-domain rejection, dependency seed, conformance requirement). Decimal's precise arithmetic/rounding/scale semantics and `div` policy are deferred to the decimal pack's **own implementation spec**.

### 6.5 `financial` seed

A future `financial` pack would `dependsOn: ["decimal"]` and provide `financial.pmt`/`npv`/… over `Decimal`, composing `decimal.*` — exercising the dependency model.

### 6.6 Conformance is load-bearing

The JS reference impl and the Go host impl must produce **bit-identical** rounding; the conformance vectors (especially division/rounding cases) are what guarantee it.

## 7. Testing strategy

- **Compiler unit:** each capability lowers correctly under each enabler (base / domain-assertion / pack), and rejects with the multi-exit `PACK_REQUIRED` diagnostic when none applies. **Backward-compat gate:** with no packs and no assertions, output byte-identical to today.
- **Reference impls (core):** spec-derived `jest` tests for `strings16.*` / `decimal.*` JS impls.
- **Conformance vectors (cross-runtime guarantee):** shared `{call, inputs, expected}` data run against *both* the JS reference impls *and* the Go/wasm host libs — BMP/astral/combining/lone-surrogate for `strings16`; arithmetic + rounding edges for `decimal`.
- **Manifest/registry:** zones emit correct `requiredPacks` + `assumedPreconditions`; dependency closure (`financial`→`decimal`) resolves; registry validation rejects unknown deps, cycles, overlapping matchers.
- **UAT (wasm, Go-gated):** compile→evaluate pack-requiring CEL end-to-end, assert against the JS expected value.

Test expectations are **spec-first** (hand-derived from the contract), never captured from program output.

## 8. Build sequencing (each its own implementation plan)

1. **Framework core** — capability registry + enabler model, `PackDescriptor`, compile options (`packs`, `assumeStringDomain`), `EmitContext` threading, `requiredPacks`/`assumedPreconditions` manifest, `PACK_REQUIRED` diagnostic, registry validation. Ships with zero packs (or a trivial test pack) and is fully backward-compatible.
2. **String base tier** — `BmpString`/`AsciiString` branded types + `assumeStringDomain` + base lowerings; folds in #98 for ASCII case/trim.
3. **`advanced-strings` pack** — `strings16.*` contract, JS ref, Go host lib, lowerings, conformance vectors.
4. **`decimal` pack (shape)** — `Decimal` type + wire format + operator lowerings + `decimal.*` contract, JS ref, Go host, conformance vectors; deep arithmetic semantics deferred.

## 9. Explicitly deferred

- decimal's precise arithmetic/rounding/scale + `div` policy (own spec; tied to #106).
- the `bigint`/`int64` pack (point-free stringified numbers).
- the `financial` pack (dependent on `decimal`).
- `reduce`/loop-macro packs.
- pack version *ranges* in `dependsOn` (names-only for v1).
- `for-of`-over-string (code-point iteration) and `s[i]` bracket access (`undefined` OOB).

## 10. Principles impact

- **P2** will be restated (§4.4) — *planned, not yet normative* — when the first real pack ships: base envelope + explicitly-declared packs + declared input preconditions, replacing the frozen "no custom registration" rule. Until then `spec/00-principles.md`'s frozen P2 stands.
- **P1** is preserved and strengthened: the conformance-vector mechanism makes JS-reference/host/spec equivalence testable across runtimes, and `assumedPreconditions` makes the data-domain conditions under which equivalence holds explicit.
