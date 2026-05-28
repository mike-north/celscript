---
"@mike-north/celscript-compiler": patch
---

Reject static string `.substring()`, `.charAt()`, and `.slice()` bounds that exceed a string literal receiver's length or cross astral-code-point boundaries before emitting CEL that would not preserve JavaScript's clamping, empty-string fallback, or UTF-16 code-unit indexing.
