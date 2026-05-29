---
"@mike-north/celscript-compiler": patch
"@mike-north/celscript-eslint-plugin": patch
"@mike-north/celscript-ts-plugin": patch
---

Link the inherent JavaScript↔CEL divergences to author-facing docs. Diagnostics for the permanent, no-future-unlock divergences — loose equality, reference-vs-structural equality (`===`/`!==`/`.includes` on objects/arrays/maps), statically disjoint equality, non-string map keys, `in` over arrays, and the runtime-only operators (`typeof`/`instanceof`/`delete`/`void`/`new`) — now carry an optional `helpUri` (exposed via the new `DIVERGENCE_DOCS` export) pointing at a new `docs/js-cel-divergences.md` guide that explains why each diverges and what to write instead. The ESLint `valid-cel-expression` rule and the TS server plugin append that link to the surfaced message, so an author's editor squiggle links straight to the explanation. `Diagnostic` gains an optional `helpUri` field; this is additive and backward-compatible.
