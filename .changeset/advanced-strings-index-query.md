---
"@mike-north/celscript-compiler": minor
"@mike-north/celscript-cel-eval-wasm": minor
---

The `advanced-strings` pack now enables JS-compatible UTF-16 `indexOf`/`lastIndexOf` on arbitrary text via `strings16.indexOf`/`strings16.lastIndexOf`.

Enabling `compile(src, { packs: ["advanced-strings"] })` lowers `s.indexOf(sub[, from])` and `s.lastIndexOf(sub[, from])` on any plain `string` to the new Go host functions `strings16.indexOf(s, sub[, from])` and `strings16.lastIndexOf(s, sub[, from])` — UTF-16 code-unit indices, value-equivalent to JavaScript for all text including astral / supplementary-plane characters. For example, `"a👋b".indexOf("b")` correctly returns `3` (UTF-16) rather than `2` (CEL code-point).

The pack also accepts `s.indexOf("", from)` / `s.lastIndexOf("", from)` with an offset (previously rejected on the base-CEL path as a G6 clamping divergence — `strings16.*` replicates JS clamping semantics, so the divergence does not apply).

`.substring`, `.slice`, and `.charAt` are not pack-enabled: JavaScript's slice-returning methods can produce lone surrogates (e.g. `"a👋b".substring(0,2)` → `"a\uD83D"`), which have no valid CEL string representation. These methods remain BMP/ASCII-domain-only.

A conforming CEL host must register `strings16.indexOf` and `strings16.lastIndexOf` (each with 2-arg and 3-arg fromIndex overloads). The celscript Go/wasm evaluator registers these automatically.
