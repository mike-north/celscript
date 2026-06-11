---
"@mike-north/celscript-compiler": patch
---

Synthetic `cel.bind` names (`__t1`, `__t2`, …) now skip any `__tN` identifier the author used.

`__tN` is a legal TypeScript identifier. Previously the fresh-name counter ignored author code, so a zone like `const __t1 = "guest"; return (ctx.user?.role ?? __t1) === "guest";` reused `__t1` for the synthetic optional-chain bind — the `?? __t1` fallback was captured by the synthetic binding and the compiled CEL evaluated to the wrong value (false instead of true with `user` absent), silently violating value equivalence (P1).

The generator now scans the zone body (and every inlined `celFn` helper / arrow source file, before any synthetic name is allocated within it) and allocates around author-used `__tN` names. Output remains deterministic: the chosen names are a pure function of the source text, and sources that don't use `__tN` names compile byte-identically to before.
