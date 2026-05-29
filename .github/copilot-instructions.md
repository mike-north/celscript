# celscript Copilot review guidance

Treat `spec/` as the normative source for celscript behavior. User-facing docs in `docs/` and `README.md` must agree with the spec; if they conflict, the spec wins.

When reviewing code changes that affect celscript behavior, run a dissonance check against `spec/` — look for any gap between what the spec says and what the implementation does:

- Identify the spec section(s) governing the changed behavior and confirm the code conforms to them. Cite the specific section when flagging dissonance.
- Measure dissonance against the spec, not against current implementation behavior — accept/reject decisions, JS↔CEL value-equivalence rules, and the supported TypeScript subset are all spec-governed.
- If a change contradicts the spec, treat the dissonance as a defect unless the same PR resolves it by updating the spec with a clear rationale.
- If a change implements behavior the spec does not define, that silent gap is itself dissonance: the spec should lead and the implementation follow, so flag it and ask whether the spec needs updating first.

When reviewing code changes, check validation placement first:

- Prefer authoring-time or compile-time validation whenever a CEL runtime failure can be predicted from TypeScript source, type information, or emitted CEL.
- Keep `@mike-north/celscript-compiler` as the validation kernel for celscript accept/reject decisions. ESLint rules, the TypeScript server plugin, and formula-bar/demo adapters should deliver compiler diagnostics rather than reimplementing subset semantics.
- Use ordinary TypeScript diagnostics for ordinary TypeScript problems, compiler diagnostics for celscript subset/equivalence problems, CEL target validation for emitted-CEL parse/type/environment problems, and runtime only for data-dependent failures that cannot be known statically.
- Do not silently widen the supported TypeScript subset. If JavaScript and CEL value equivalence cannot be preserved, require a diagnostic and point authors toward the closest surviving form when one exists.

Also check authoring-surface parity:

- Formula-bar/demo authoring and pro-code authoring should surface the same categories of feedback when they have equivalent source and type context.
- Parity means diagnostic kind, code, severity, and actionability; the UI presentation does not need to be identical.
- If a surface lacks type info or source mapping that another surface has, the limitation should be explicit rather than making missing feedback look like validation success.

For docs-only changes, verify that the docs do not promise implemented behavior unless the text clearly marks it as a requirement, strategy, or future implementation work.
