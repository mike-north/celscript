---
"@mike-north/celscript-compiler": patch
---

Reject `.toLowerCase()` and `.toUpperCase()` in CEL zones because JavaScript applies Unicode case mapping, while CEL only exposes ASCII-only case conversion helpers.
