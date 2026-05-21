---
"@mike-north/celscript-compiler": minor
---

Add bidirectional sourcemap support. Each `CompiledZone` now carries a
`sourceMap: SourceMap` mapping CEL output offsets to TypeScript source
ranges, with file attribution so `celFn` helper inlining across module
boundaries is faithful. `SourceMap.lookup(celOffset)` returns the
most-specific containing entry; `findCelSpans(loc)` provides the
inverse direction; `toV3()` emits canonical Source Map v3 JSON via
`@jridgewell/sourcemap-codec` for browser-devtools and IDE consumers.
