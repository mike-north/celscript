---
"@mike-north/celscript-compiler": patch
---

Reject element access on a statically string-key map receiver (e.g. `Record<string, T>` or `{[k: string]: T}`) when the index is statically not string-typed. JavaScript coerces every property key through `ToPropertyKey`, so `record[0]` looks up `record["0"]`, but CEL `map[int]` against a string-keyed map errors at evaluation time — the TypeScript source and the compiled CEL would evaluate to different values (or fail entirely). The guard mirrors the existing `<non-string> in record` rejection, keeping the receiver-and-index contract symmetric across both membership and element-access forms. Array, tuple, opaque, and string-key dynamic indexes continue to work unchanged.
