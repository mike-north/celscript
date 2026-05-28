---
"@mike-north/celscript-compiler": patch
---

Reject unsafe string `.split()` forms that rely on JavaScript defaults, dynamic or empty separators, ignored extras, non-zero limit semantics, or empty-separator Unicode behavior.
