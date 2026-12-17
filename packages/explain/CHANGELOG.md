# @mike-north/celscript-explain

## 0.2.1

### Patch Changes

- Updated dependencies [46bdbb2]
  - @mike-north/celscript-compiler@0.4.0

## 0.2.0

### Minor Changes

- b1f0d01: Add `@mike-north/celscript-explain`: deterministic, template-based human-readable explanations of celscript zones.

  A new package walks a zone's TypeScript expression body and renders it as plain language for non-technical reviewers — e.g. `["admin", "super-admin"].includes(user.role)` explains as `` `user.role` is either `"admin"` or `"super-admin"` ``. The explanation is a two-level clause/phrase tree: `explainZone(zone, checker)` / `explainSource(source)` produce the tree, and `renderOutline` / `renderSentence` turn it into a neutral block/inline-run form a UI or CLI can present. Explanation is opt-in and reuses the compiler's existing `ts.Program`/`TypeChecker`, so it adds no cost to the compile path.

  Every construct is either explained by a template or explicitly bailed (an opaque clause carrying the raw source, or an inline code phrase) — there is no state where the explanation is wrong, and every simplification (e.g. an `a?.b ?? d` fallback glossed as "if not set", `.every` being vacuously true on an empty list) is recorded as a marker in the tree. A conformance corpus maps every lowering construct in `spec/20-lowering.md` to a covered fixture or an explicit intentional bail, so adding a lowering without accounting for it fails the build.

  The compiler now exports the shared type-dispatch recognizers (string- vs array-receiver classification, branded-type detection, etc.) it already used internally, plus `createZoneProgram` and `extractZones`, so the explain walker classifies receivers identically to the emitter and cannot drift from it. These are additive exports; compilation behavior is unchanged.

### Patch Changes

- Updated dependencies [d52cc99]
- Updated dependencies [463db86]
- Updated dependencies [20eaa4b]
- Updated dependencies [b1f0d01]
- Updated dependencies [70a5b40]
- Updated dependencies [492159c]
  - @mike-north/celscript-compiler@0.3.0
