---
"@mike-north/celscript-compiler": patch
---

Reject `Object.keys(m).includes(k)` when `k` is statically non-string, since JavaScript checks a string-key array while CEL map membership tests the key value without string coercion.
