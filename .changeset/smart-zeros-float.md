---
"@mike-north/celscript-compiler": patch
---

Preserve static `Number(-0)` as a CEL double literal `-0.0` instead of emitting `double(-0)`, which can normalize through integer zero before the cast.
