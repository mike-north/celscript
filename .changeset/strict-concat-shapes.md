---
"@mike-north/celscript-compiler": patch
---

Preserve JavaScript concat semantics by requiring statically classifiable string or array concat shapes, and by wrapping array concat scalar arguments as single-element CEL lists.
