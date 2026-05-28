---
"@mike-north/celscript-compiler": patch
---

Reject `Math.abs(-9223372036854775808)` because CEL `math.abs()` overflows on the signed int64 minimum while JavaScript returns a finite number.
