# @cel-script/cel-eval-wasm

## 0.2.0

### Minor Changes

- 5bfc86a: Rename packages and move publishing from GitHub Packages to npmjs.com. `@mike-north/celscript-core` is now `cel-script`, and every other `@mike-north/celscript-<name>` package is now `@cel-script/<name>`. Update imports (`import { expr } from "cel-script"`), dependencies, and the `@cel-script/ts-plugin` entry in `tsconfig.json`, and drop the `@mike-north:registry=https://npm.pkg.github.com` line from `.npmrc`. The compiler now recognizes `cel-script` as the marker module. Releases are published with npm trusted publishing and carry provenance attestations.

## 0.1.0

### Minor Changes

- 1c9dbb9: The `advanced-strings` pack now enables JS-compatible UTF-16 `indexOf`/`lastIndexOf` on arbitrary text via `strings16.indexOf`/`strings16.lastIndexOf`.

  Enabling `compile(src, { packs: ["advanced-strings"] })` lowers `s.indexOf(sub[, from])` and `s.lastIndexOf(sub[, from])` on any plain `string` to the new Go host functions `strings16.indexOf(s, sub[, from])` and `strings16.lastIndexOf(s, sub[, from])` — UTF-16 code-unit indices, value-equivalent to JavaScript for all text including astral / supplementary-plane characters. For example, `"a👋b".indexOf("b")` correctly returns `3` (UTF-16) rather than `2` (CEL code-point).

  The pack also accepts `s.indexOf("", from)` / `s.lastIndexOf("", from)` with an offset (previously rejected on the base-CEL path as a G6 clamping divergence — `strings16.*` replicates JS clamping semantics, so the divergence does not apply).

  `.substring`, `.slice`, and `.charAt` are not pack-enabled: JavaScript's slice-returning methods can produce lone surrogates (e.g. `"a👋b".substring(0,2)` → `"a\uD83D"`), which have no valid CEL string representation. These methods remain BMP/ASCII-domain-only.

  A conforming CEL host must register `strings16.indexOf` and `strings16.lastIndexOf` (each with 2-arg and 3-arg fromIndex overloads). The celscript Go/wasm evaluator registers these automatically.

- 5565e8b: The Go/wasm evaluator now enables the CEL `bindings` extension (`cel.bind`).

  `cel.bind` is one of the three extensions the README requires of every celscript host, and nearly every non-trivial lowering depends on it (`const` declarations, optional chaining, nullish coalescing, IIFE lifts, destructuring, `celFn` inlining). The evaluator previously only enabled `strings`, `math`, and `encoders`, so any compiled zone containing a `cel.bind` failed evaluation with `no such attribute(s): cel` — which also meant no runtime-conformance test had ever exercised a binding-producing lowering. A new wasm-gated conformance suite (`reserved-identifiers-conformance.test.ts`) now covers `cel.bind`-producing forms end to end.

### Patch Changes

- 5565e8b: Add a property-based differential test suite (`differential-fuzz.test.ts`) that
  guards the core value-equivalence invariant (P1): a TypeScript expression and the
  CEL the compiler emits for it must evaluate to the same value over the same
  context. The suite uses `fast-check` to generate random typed boolean expressions
  over a small, known-equivalent grammar (numeric/string comparisons, `&&`/`||`/`!`,
  ternary, `startsWith`/`endsWith`/`includes`, `some`/`every`, optional-chain +
  nullish, and exactly-representable double arithmetic), compiles each to CEL,
  evaluates it in the cel-go-via-WASM runtime, evaluates the same source as a JS
  function over the same context, and asserts deep equality. It runs with a fixed
  seed and a bounded run count (200), and is wasm-gated like the other conformance
  suites (skips cleanly when the compiled `cel-eval.wasm` is absent). On failure it
  shrinks and reports the TS source, emitted CEL, context, and both results.

  A 2000-run soak surfaced a genuine compiler precedence bug:
  `!ctx.items.includes(LIT)` lowered `Array.prototype.includes` to CEL's binary
  `in` operator without parenthesizing it, and CEL's `!` binds tighter than `in`,
  so the emitted `!"a" in items` parsed as `(!"a") in items` and failed at runtime
  with `no such overload`. The compiler now parenthesizes the rewrite (see the
  companion `@mike-north/celscript-compiler` changeset), and the `arrIncludes`
  production stays in the grammar as a regression guard.
