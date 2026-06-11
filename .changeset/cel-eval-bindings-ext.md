---
"@mike-north/celscript-cel-eval-wasm": minor
---

The Go/wasm evaluator now enables the CEL `bindings` extension (`cel.bind`).

`cel.bind` is one of the three extensions the README requires of every celscript host, and nearly every non-trivial lowering depends on it (`const` declarations, optional chaining, nullish coalescing, IIFE lifts, destructuring, `celFn` inlining). The evaluator previously only enabled `strings`, `math`, and `encoders`, so any compiled zone containing a `cel.bind` failed evaluation with `no such attribute(s): cel` — which also meant no runtime-conformance test had ever exercised a binding-producing lowering. A new wasm-gated conformance suite (`reserved-identifiers-conformance.test.ts`) now covers `cel.bind`-producing forms end to end.
