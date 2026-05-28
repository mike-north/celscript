---
"@mike-north/celscript-compiler": patch
---

Reject `Math.round()` instead of lowering to CEL `math.round()`, because JavaScript and CEL round negative half ties differently.
