---
"@mike-north/celscript-compiler": minor
---

Add the extension-pack framework core (Phase 1, additive). `compile()` now accepts `packs` and `assumeStringDomain` options, and each compiled zone reports a `requiredPacks` + `assumedPreconditions` manifest declaring what its CEL requires of the host environment and assumes about input data. Introduces the pack registry (with transitive dependency resolution and build-time validation — acyclic, deps-resolve, no capability overlap), the capability/ordered-enabler dispatch model, and the `PACK_REQUIRED` (CEL023) diagnostic. No packs ship yet and no existing output changes: with no options every zone reports empty manifests and compiles byte-identically to before. The public API gains `PackRequirement`, `Precondition`, and `StringDomain` type exports (the manifest/option types consumers need); pack-authoring types remain internal until their shape stabilizes.
