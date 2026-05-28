---
"@mike-north/celscript-compiler": patch
---

Reject `Math.sign(-0)` because JavaScript preserves negative zero while CEL `math.sign()` does not distinguish positive and negative zero.
