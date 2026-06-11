---
"@mike-north/celscript-cel-eval-wasm": patch
---

Add a property-based differential test suite (`differential-fuzz.test.ts`) that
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
