---
"@mike-north/celscript-compiler": minor
---

Names that CEL's grammar reserves can no longer produce unparseable or wrong CEL.

CEL reserves `as`, `loop`, and `namespace` (among words TypeScript also reserves), and its grammar rejects reserved words both as identifiers and as `.field` selector tokens. Previously the compiler emitted them verbatim, producing CEL that fails to parse at evaluation time — or, for the `has()` lift, emitted `has(obj.loop)` for any statically declared key, which also fails to parse for reserved-word and non-identifier keys.

- **New diagnostic `CEL024 RESERVED_CEL_IDENTIFIER`**: binding names that become CEL identifiers (`const` names, destructured names, IIFE parameters, macro callback parameters, `for-of`/`for-in` loop variables, `celFn` helper parameters, tail-call-fold list heads) reject with a rename suggestion when they are CEL reserved words. Context fields named with reserved words also reject — a top-level CEL variable has no index-access spelling, so such a field is unreferenceable from CEL entirely.
- **Member access on non-root receivers lowers to index form**: `obj.loop` now emits `obj["loop"]` (value-equivalent on maps) instead of the unparseable `obj.loop`. Optional-chain steps lower the same way.
- **`has()` lift guard**: `"loop" in obj` / `"weird-key" in obj` now stay as plain CEL `in` membership instead of lifting to `has(...)`, which only accepts field-selection syntax.

- **CEL identifier grammar enforced the same way**: TS-legal names outside `[A-Za-z_][A-Za-z0-9_]*` (e.g. `$x`, `café`) reject as binding names and context fields with `DISALLOWED_SYNTAX` (member access on non-root receivers already lowers to index form).

Spec: `spec/10-subset.md` § CEL reserved words, `spec/20-lowering.md` § 20.3 and § `has()` lift.
