---
"@mike-north/celscript-compiler": patch
---

Reject `s.trim()` on string receivers. JavaScript trims the ECMA-262 WhiteSpace + LineTerminator set, which includes U+FEFF (ZWNBSP/BOM) and excludes U+0085 (NEL); the CEL strings extension `trim()` delegates to Go `strings.TrimSpace` / `unicode.IsSpace`, which excludes U+FEFF and includes U+0085. The two Unicode whitespace definitions disagree at those boundary code points, so the lowering cannot preserve value equivalence on every input. Pre-trim before entering the CEL zone, or compare against already-trimmed data — the rejection mirrors the existing treatment of `.toLowerCase()` / `.toUpperCase()`, which diverge between JavaScript's Unicode case mapping and CEL's ASCII-only helpers.
