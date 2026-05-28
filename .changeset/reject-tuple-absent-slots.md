---
"@mike-north/celscript-compiler": patch
---

Reject statically absent or optional tuple slot reads that would produce `undefined` in JavaScript but can fail as CEL list indexing.
