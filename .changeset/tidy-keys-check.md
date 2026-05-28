---
"@mike-north/celscript-compiler": patch
---

Reject statically non-string object/map `in` keys so JavaScript property-key coercion is not emitted as direct CEL map membership.
