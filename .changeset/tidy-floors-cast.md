---
"@mike-north/celscript-compiler": patch
---

Lower `Math.floor()`, `Math.ceil()`, and `Math.trunc()` operands through `double()` so emitted CEL type-checks when TypeScript `number` values are represented as CEL ints.
