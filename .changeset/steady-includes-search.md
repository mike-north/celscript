---
"@mike-north/celscript-compiler": patch
---

Reject string `.includes()` calls whose search value is statically non-string, avoiding JavaScript `ToString` coercion that CEL `.contains()` cannot preserve.
