---
"@mike-north/celscript-core": patch
"@mike-north/celscript-compiler": patch
---

Close a set of TS↔CEL value-equivalence gaps (P1) found in a follow-up sweep after the numeric int/double work:

- **Core `int()`/`uint()` now round half away from zero** (matching the compiled `int(math.round(x))`) instead of truncating — so `expr.eval(ctx)` agrees with deployed CEL for fractional inputs (`int(2.5)` is `3`, not `2`). `uint()` now throws on a negative rounded input (CEL `uint(-1)` is a runtime error) rather than clamping to `0`.
- **`for-in` / `in` over a possible array or nullable receiver are rejected.** JavaScript `for-in` over an array yields index strings (CEL `.exists` iterates values), `for-in` over `null` is a no-op (CEL errors), and `in` over an array checks index-property presence (CEL checks value membership) — each is now caught (union-aware) with a redirect to `for-of` / `.includes()` / a null guard.
- **String methods require integer arguments.** A dynamic `number` (CEL `double`) passed to `charAt`/`indexOf`/`lastIndexOf`/`substring`/`slice` is rejected (wrap in `int(...)`); `uint(...)` is not accepted in these positions (CEL string functions are int-only). `indexOf("", offset)` / `lastIndexOf("", offset)` are rejected (JS clamps the empty-search offset; CEL does not).
- **int/double arithmetic is domain-checked.** An integer literal beside an `int()`/`uint()`-typed operand in `+`/`-`/`*` stays `int`; mixing an int-typed operand with a `double` is rejected (no `add_int64_double` overload); real division `/` coerces int-typed operands via `double(...)`. Detection is recursive over compound expressions.
- **`String(number)` / template interpolation is faithful.** A static numeric literal emits the exact JavaScript `String(value)` (JS and CEL `string(double)` formatting diverge for large/small/`-0`/`Infinity` values); a dynamic `number` is rejected (use `int(...)` for integer semantics). Interpolating a `null` emits `"null"` instead of erroring.

Residual divergences that cannot be detected statically (`Array.includes(NaN)`; runtime `-0` in `Math.sign`/`min`/`max`) are documented in `docs/js-cel-divergences.md`.
