---
"@mike-north/celscript-compiler": patch
---

String literals containing a lone UTF-16 surrogate now reject at compile time instead of emitting CEL that fails to parse.

JS strings are UTF-16 code-unit sequences, so `"a\uD800b"` is a legal JS value — but CEL strings are Unicode code-point sequences, and cel-go rejects the emitted `"\ud800"` escape with "invalid unicode code point" at parse time. The compiler now rejects such literals with `DISALLOWED_SYNTAX` (a P4 representability rejection, like the lone-surrogate wall already documented for `.substring`/`.slice`/`.charAt`). Applies to plain string literals, template-literal text parts, object-literal keys, and `switch` case labels. Paired surrogates (full astral code points such as emoji) are unaffected.
