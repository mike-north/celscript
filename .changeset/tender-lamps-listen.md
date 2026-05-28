---
"@mike-north/celscript-compiler": patch
"@mike-north/celscript-core": patch
---

Reject statically string-like `.length` receivers, including branded `Bytes`, because JavaScript counts UTF-16 code units while CEL `size()` counts code points for strings and bytes for bytes.
