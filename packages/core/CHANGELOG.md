# cel-script

## 0.3.0

### Minor Changes

- 5bfc86a: Rename packages and move publishing from GitHub Packages to npmjs.com. `@mike-north/celscript-core` is now `cel-script`, and every other `@mike-north/celscript-<name>` package is now `@cel-script/<name>`. Update imports (`import { expr } from "cel-script"`), dependencies, and the `@cel-script/ts-plugin` entry in `tsconfig.json`, and drop the `@mike-north:registry=https://npm.pkg.github.com` line from `.npmrc`. The compiler now recognizes `cel-script` as the marker module. Releases are published with npm trusted publishing and carry provenance attestations.

## 0.2.0

### Minor Changes

- 46bdbb2: Declare a snippet's result type with `expr<Context, R>(…)`. `Expression<Context, R>.eval` now returns `R`. It defaults to `unknown` when you name only `Context`; with no type arguments at all, TypeScript now infers `R` from the body instead of using `unknown`. The compiler checks every returned value against `R`, and against an arrow return annotation `(ctx): R =>`, and rejects a mismatch with the new diagnostic `CEL025 RESULT_TYPE_MISMATCH`. Branded values check by their CEL type: a `Timestamp` doesn't satisfy `string`, and `Timestamp - Timestamp` satisfies `Duration` (add `as Duration` to satisfy tsc too). An unresolved `R` is rejected. The emitted CEL is unchanged. A snippet whose return annotation didn't match its body used to compile and now rejects: fix the annotation or the returned value.

## 0.1.1

### Patch Changes

- 667f6ca: Make the `size()` JavaScript reference helper count string Unicode code points, matching CEL `size(string)` behavior for astral-plane characters.

## 0.1.0

### Minor Changes

- d93d805: String base tier (first extension-framework capability): new `BmpString` / `AsciiString` refinement types and an `assumeStringDomain` compile option let UTF-16-indexed string APIs lower to base CEL when the operand is statically guaranteed BMP/ASCII (where UTF-16 code units equal Unicode code points). `.length` lowers to `size()`, and `substring`/`slice`/`charAt`/`indexOf`/`lastIndexOf` lower as before, under such an assertion; zones record a `string-domain` entry in `assumedPreconditions`. **Breaking (P1 correctness):** without a domain assertion these index-exposing methods now reject (`PACK_REQUIRED`) instead of silently emitting CEL that diverges from JavaScript for astral/emoji text. Boolean methods (`startsWith`/`endsWith`/`contains`/`matches`) and `split` are unaffected. String relational ordering and Unicode case/trim remain deferred.

### Patch Changes

- a3b5fc3: Add per-package READMEs (purpose, install, minimal real usage examples derived from each package's exports and tests, links to the root README and spec). These ship in the published tarballs.
- 6ae786d: Reject statically string-like `.length` receivers, including branded `Bytes`, because JavaScript counts UTF-16 code units while CEL `size()` counts code points for strings and bytes for bytes.
- e830bb5: Close a set of TS↔CEL value-equivalence gaps (P1) found in a follow-up sweep after the numeric int/double work:
  - **Core `int()`/`uint()` now round half away from zero** (matching the compiled `int(math.round(x))`) instead of truncating — so `expr.eval(ctx)` agrees with deployed CEL for fractional inputs (`int(2.5)` is `3`, not `2`). `uint()` now throws on a negative rounded input (CEL `uint(-1)` is a runtime error) rather than clamping to `0`.
  - **`for-in` / `in` over a possible array or nullable receiver are rejected.** JavaScript `for-in` over an array yields index strings (CEL `.exists` iterates values), `for-in` over `null` is a no-op (CEL errors), and `in` over an array checks index-property presence (CEL checks value membership) — each is now caught (union-aware) with a redirect to `for-of` / `.includes()` / a null guard.
  - **String methods require integer arguments.** A dynamic `number` (CEL `double`) passed to `charAt`/`indexOf`/`lastIndexOf`/`substring`/`slice` is rejected (wrap in `int(...)`); `uint(...)` is not accepted in these positions (CEL string functions are int-only). `indexOf("", offset)` / `lastIndexOf("", offset)` are rejected (JS clamps the empty-search offset; CEL does not).
  - **int/double arithmetic is domain-checked.** An integer literal beside an `int()`/`uint()`-typed operand in `+`/`-`/`*` stays `int`; mixing an int-typed operand with a `double` is rejected (no `add_int64_double` overload); real division `/` coerces int-typed operands via `double(...)`. Detection is recursive over compound expressions.
  - **`String(number)` / template interpolation is faithful.** A static numeric literal emits the exact JavaScript `String(value)` (JS and CEL `string(double)` formatting diverge for large/small/`-0`/`Infinity` values); a dynamic `number` is rejected (use `int(...)` for integer semantics). Interpolating a `null` emits `"null"` instead of erroring.

  Residual divergences that cannot be detected statically (`Array.includes(NaN)`; runtime `-0` in `Math.sign`/`min`/`max`) are documented in `docs/js-cel-divergences.md`.
