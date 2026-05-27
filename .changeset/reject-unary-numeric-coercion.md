---
"@mike-north/celscript-compiler": patch
---

Reject unary `+` and `-` forms that depend on JavaScript numeric coercion, and lower statically numeric unary `+` as a CEL no-op instead of emitting invalid CEL.
