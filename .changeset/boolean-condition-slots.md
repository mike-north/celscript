---
"@mike-north/celscript-compiler": patch
---

Reject non-boolean operands in logical operators, unary not, and ternary conditions instead of relying on JavaScript truthiness that CEL cannot preserve.
