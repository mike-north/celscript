---
"@mike-north/celscript-compiler": patch
---

Reject `for-of` and `for-in` over statically string-like iterables. CEL `.exists` and `.all` macros are defined for lists and maps only — there is no string-element macro — so lifting `for (const c of s) { … }` to `s.exists(c, …)` would emit invalid CEL and error at evaluation time. The new type-aware guard catches typed `string` iterables, branded `Timestamp` / `Duration` / `Bytes` iterables (which are string-backed), and matches the pre-existing `for-in`-over-array rejection so authors learn about the divergence at compile time. Untyped (`any` / `unknown`) iterables continue to lift unchanged for the in-browser fallback.
