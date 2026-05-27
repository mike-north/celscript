---
"@mike-north/celscript-compiler": patch
---

Reject statically-known negative or fractional indexes on typed array, tuple, and string receivers instead of emitting CEL sequence indexes with different JavaScript semantics.
