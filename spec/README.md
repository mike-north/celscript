# celscript specification

This directory contains the normative specification for **celscript** — a restricted subset of TypeScript that compiles to [Google CEL](https://github.com/google/cel-spec) (Common Expression Language).

The specification defines:

- which TypeScript forms a conforming implementation **MUST** accept
- which TypeScript forms it **MUST** reject, and with what diagnostic
- what CEL each accepted form lowers to
- the determinism guarantee that connects the TS surface and the CEL output
- how the three authoring surfaces (compiler, TypeScript Language Service plugin, ESLint plugin) cooperate to deliver that guarantee

It does **not** specify TypeScript itself, ECMAScript itself, or the CEL language. The relevant external normative references are:

- [ECMA-262 (ECMAScript Language Specification)](https://tc39.es/ecma262/) — the source language we accept a subset of
- [TypeScript Language Reference](https://www.typescriptlang.org/docs/handbook/intro.html) — for the type-level forms (annotations, generics, `satisfies`, `as`)
- [CEL Language Definition](https://github.com/google/cel-spec/blob/master/doc/langdef.md) — the target language
- CEL extension libraries the target runtime must enable: `strings`, `math`, `bindings`

## Reading guide

| # | File | Read when you need |
|---|---|---|
| 00 | [`00-principles.md`](./00-principles.md) | The five product principles that govern every accept/reject/lower decision |
| 10 | [`10-subset.md`](./10-subset.md) | Which TypeScript forms are in the subset, with limitations |
| 20 | [`20-lowering.md`](./20-lowering.md) | The TS-to-CEL desugaring rules for every supported form |
| 30 | [`30-authoring-surfaces.md`](./30-authoring-surfaces.md) | How compiler, ts-plugin, and ESLint plugin combine to deliver authoring-time feedback |
| 90 | [`90-future-work.md`](./90-future-work.md) | Sourcemaps, user-defined utility functions, tail-call recursion, and other planned items |

Existing reference material that this spec subsumes or builds on:

- [`docs/principles.md`](../docs/principles.md) — the prose origin of the five principles. The spec's [`00-principles.md`](./00-principles.md) re-states each in normative form. The two will be kept in lockstep.
- [`docs/supported-features.md`](../docs/supported-features.md) — the user-facing feature catalog with examples. [`10-subset.md`](./10-subset.md) is its normative counterpart.
- [`docs/ecma262-coverage.md`](../docs/ecma262-coverage.md) — the ECMA-262-aligned audit table. [`10-subset.md`](./10-subset.md) cross-references it for completeness, but the spec is authoritative when they disagree.
- [`docs/language-roadmap.md`](../docs/language-roadmap.md) — implementation roadmap; some entries promoted to spec status here, others tracked as future work.

## Conformance

A celscript implementation conforms to this specification iff:

1. **Accepts the supported subset.** For every form listed in [`10-subset.md`](./10-subset.md) as *supported* or *supported with limitations*, the implementation compiles the form to the CEL specified in [`20-lowering.md`](./20-lowering.md) without emitting an error diagnostic.

2. **Rejects out-of-subset forms with the correct diagnostic code.** For every form listed in [`10-subset.md`](./10-subset.md) as *inherently rejected* or *out-of-shape limitation*, the implementation emits the diagnostic code listed in [`30-authoring-surfaces.md`](./30-authoring-surfaces.md#diagnostic-codes) at a source range that covers the offending construct.

3. **Honors the determinism guarantee.** For every value `ctx` that is well-typed under the snippet's `Context` parameter, evaluating the TypeScript form with `ctx` and evaluating the compiled CEL with the same `ctx` MUST produce the same value, *or* both MUST evaluate to an error of a kind the principles allow as a divergence carrier (see [`00-principles.md` § Value equivalence](./00-principles.md#p1-value-equivalence)).

4. **Surfaces diagnostics on every authoring surface where it has the source.** The compiler, the TypeScript Language Service plugin, and the ESLint plugin all consume the same diagnostic catalog. Each MUST emit the same code at the same source range for the same source — see [`30-authoring-surfaces.md` § Parity](./30-authoring-surfaces.md#parity).

A reference implementation lives in this repository:

- [`packages/compiler`](../packages/compiler) — the pure compile function
- [`packages/eslint-plugin`](../packages/eslint-plugin) — ESLint rules + autofixes wrapping the compiler
- [`packages/ts-plugin`](../packages/ts-plugin) — TypeScript Language Service plugin

When the reference implementation and this specification disagree, the specification is authoritative and the implementation is a bug. File an issue.

## Status and versioning

- **celscript spec v0.3** — current. All forms in [`10-subset.md`](./10-subset.md) and their lowerings in [`20-lowering.md`](./20-lowering.md) are normative.
- The "Future work" document [`90-future-work.md`](./90-future-work.md) lists items that are agreed-direction but not yet normative. Implementations MAY anticipate them; conformance is judged against the v0.3 surface.

The optional-field rules in v0.2 correct lowerings that already violated P1:
an omitted optional field produced a CEL error where TypeScript produced a
value. Rejecting an unrepresentable read removes nonconforming behavior rather
than a valid form from the normative subset, so this correction is a minor
spec revision. The compiler release is also minor because callers that relied
on those previously emitted forms must migrate their source.

v0.3 adds the [declared result type](./10-subset.md#declared-result-type)
(`expr<Context, R>`) and `CEL025 RESULT_TYPE_MISMATCH`. A return annotation on
the snippet's arrow was erased unchecked before, so a mismatched one compiled;
it now rejects. That annotation already made TypeScript report an error on the
same code, so this, like v0.2, removes a guarantee weaker than TypeScript's
(P5) rather than a valid form, and is a minor revision.

Backward-incompatible changes to any normative section bump the major version. New supported forms, new diagnostics, and new lowerings bump the minor version. Editorial changes to non-normative material (rationale, examples, cross-references) do not bump.

The spec follows the existing repo convention of pinning every accept/reject decision to one of the five principles. If a decision can't be traced to a principle, that's a signal the spec is underspecified — open a clarification PR.
