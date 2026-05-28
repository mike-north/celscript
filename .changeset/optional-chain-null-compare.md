---
"@mike-north/celscript-compiler": patch
---

Reject strict `null` comparisons on optional-chain results where JavaScript's `undefined` short-circuit value would diverge from CEL's portable `null` sentinel.
