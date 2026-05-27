---
"@mike-north/celscript-compiler": patch
---

Reject statically non-boolean `switch (true)` case labels so rule-chain switches cannot emit invalid CEL ternary conditions.
