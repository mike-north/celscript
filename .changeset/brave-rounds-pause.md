---
"@mike-north/celscript-compiler": patch
---

Lower `Math.round()` with an explicit `cel.bind`/`math.floor` expression instead of CEL `math.round()`, preserving JavaScript negative-half ties and signed zero.
