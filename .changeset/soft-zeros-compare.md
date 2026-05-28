---
"@mike-north/celscript-compiler": patch
---

Preserve static unary `Math.min(-0)` and `Math.max(-0)` as `-0.0`, and reject multi-argument min/max calls with static `-0` because CEL comparison macros do not preserve JavaScript's signed-zero tie-breaking.
