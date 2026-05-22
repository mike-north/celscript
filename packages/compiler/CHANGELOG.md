# @mike-north/celscript-compiler

## 0.1.0

### Minor Changes

- 483f833: Report TypeScript semantic errors inside explicitly typed celscript zones instead of emitting CEL for invalid code.
- c881fbb: Add bidirectional sourcemap support. Each `CompiledZone` now carries a
  `sourceMap: SourceMap` mapping CEL output offsets to TypeScript source
  ranges, with file attribution so `celFn` helper inlining across module
  boundaries is faithful. `SourceMap.lookup(celOffset)` returns the
  most-specific containing entry; `findCelSpans(loc)` provides the
  inverse direction; `toV3()` emits canonical Source Map v3 JSON via
  `@jridgewell/sourcemap-codec` for browser-devtools and IDE consumers.

### Patch Changes

- a2436c6: Reject typed string-method calls and array-macro callback shapes that cannot lower to equivalent CEL.
- b458f59: Reject JavaScript-only `thisArg` and `fromIndex` arguments on CEL-lowered array and string methods instead of silently dropping them.
- c167f38: Fix CEL lowering for numeric object literal keys.
- 9594e73: Reject unsupported `Object.keys(m)` receiver methods instead of lowering them as generic string or array calls.
- 346716c: Reject typed receiver method calls that cannot lower to equivalent CEL string, list, or map operations.
- 2ab0a12: Preserve typed object `.length` property access instead of lowering it to CEL `size()`.
