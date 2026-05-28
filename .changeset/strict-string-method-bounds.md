---
"@mike-north/celscript-compiler": patch
---

Reject string method calls whose search, bound, or offset arguments would rely on JavaScript coercion before lowering to CEL string functions.
