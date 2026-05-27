---
"@mike-north/celscript-compiler": patch
---

Preserve JavaScript string `.replace(search, replacement)` first-match semantics by emitting CEL's explicit replacement limit and rejecting unsupported `.replace()` arities, non-string search arguments, dynamic replacements, and replacement strings with `$` tokens.
