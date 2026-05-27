---
"@mike-north/celscript-compiler": patch
---

Reject string `.substring()`, `.charAt()`, and `.slice()` calls whose JavaScript default, extra-argument, fractional-index, negative-index, or reversed-bound behavior cannot be preserved in CEL.
