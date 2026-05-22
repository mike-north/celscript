---
"@mike-north/celscript-compiler": patch
---

Reject JavaScript-only `thisArg` and `fromIndex` arguments on CEL-lowered array and string methods instead of silently dropping them.
