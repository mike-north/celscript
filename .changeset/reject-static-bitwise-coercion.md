---
"@mike-north/celscript-compiler": patch
---

Reject static bitwise operands and shift counts that would rely on JavaScript's signed 32-bit coercion or shift-count masking instead of emitting non-equivalent CEL math bit calls.
