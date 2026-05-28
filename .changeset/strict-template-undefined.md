---
"@mike-north/celscript-compiler": patch
---

Reject template literal interpolation of typed `undefined`, `void`, or optional values before lowering through CEL `string(...)`.
