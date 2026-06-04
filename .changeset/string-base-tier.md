---
"@mike-north/celscript-compiler": minor
"@mike-north/celscript-core": minor
---

String base tier (first extension-framework capability): new `BmpString` / `AsciiString` refinement types and an `assumeStringDomain` compile option let UTF-16-indexed string APIs lower to base CEL when the operand is statically guaranteed BMP/ASCII (where UTF-16 code units equal Unicode code points). `.length` lowers to `size()`, and `substring`/`slice`/`charAt`/`indexOf`/`lastIndexOf` lower as before, under such an assertion; zones record a `string-domain` entry in `assumedPreconditions`. **Breaking (P1 correctness):** without a domain assertion these index-exposing methods now reject (`PACK_REQUIRED`) instead of silently emitting CEL that diverges from JavaScript for astral/emoji text. Boolean methods (`startsWith`/`endsWith`/`contains`/`matches`) and `split` are unaffected. String relational ordering and Unicode case/trim remain deferred.
