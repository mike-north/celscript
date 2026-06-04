---
"@mike-north/celscript-compiler": minor
---

First extension pack with host functions: enabling the `advanced-strings` pack (`compile(src, { packs: ["advanced-strings"] })`) lowers `s.length` on arbitrary text to the host function `strings16.length(s)` (UTF-16 code units, matching JavaScript) — no BMP/ASCII assertion required. The compiled zone declares `advanced-strings` in `requiredPacks`; a conforming CEL host must register the `strings16.length` function (celscript's own Go/wasm evaluator does). Without the pack (and without a domain assertion), `s.length` continues to reject with `PACK_REQUIRED` (`CEL023`). Remaining `strings16.*` methods (substring/slice/charAt/indexOf/lastIndexOf/split) follow in a subsequent change.
