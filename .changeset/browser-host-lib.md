---
"@mike-north/celscript-compiler": patch
---

The browser host's synthetic TypeScript lib now declares the full method surface the celscript subset supports.

Previously the synthetic lib declared only `Array<T>.length`, an index signature, and `Record`, so compiling a snippet with an explicit Context type in the browser (the playground's mode) failed with `CEL022 TS2339` for any array macro (`.some`, `.every`, …), string method (`.startsWith`, …), `Object.keys`, `Array.isArray`, `Math.*`, or `for-of` loop — the playground's default snippet showed two errors on page load. The lib now declares surface-only signatures for the supported array/string methods, the `Object`/`Array`/`Math` namespaces, the `String`/`Number`/`Boolean` cast functions, and the ES2015 iterator protocol (for `for-of` element typing), deliberately narrowed to the subset's own constraints (single-parameter, boolean-returning macro callbacks). Typed snippets now compile in the browser exactly as they do under the Node host, including type-aware dispatch.
