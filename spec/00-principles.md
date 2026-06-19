# celscript spec § 00 — Principles

The five product principles that govern every accept/reject/lower decision. They are normative — every other section of this spec is derivable from them. When the principles and the prose elsewhere conflict, the principles win.

The original prose statement of each principle lives in [`docs/principles.md`](../docs/principles.md). This document re-states each as a normative rule, with the validation handle each principle implies.

---

## P1 — Value equivalence

> **For every well-typed input value, evaluating a snippet as TypeScript and evaluating its compiled CEL form against the same input MUST produce the same value, OR both MUST raise an error that the principles allow as a divergence carrier.**

This is the load-bearing contract. It is what makes celscript a *subset of TS that compiles to CEL* rather than *a new language that happens to look like TS*.

### Normative obligations

| Subject | Obligation |
|---|---|
| Primitive values (`string`, `number`, `boolean`, `null`) | Bit-for-bit equal. |
| Composite values (list, map) | Deeply equal element-by-element, including order for lists. |
| Operand or member resolution that is well-defined in both languages | MUST produce the same value. |
| Operand or member resolution that is well-defined in TS but throws in CEL (e.g. `null.field`, `1 / 0`, `string()` on a list) | MAY surface as a CEL runtime error. This is an acceptable divergence carrier — the JS source was relying on a behavior the corresponding CEL value family does not model, and the runtime error signals that to the host. |
| Any case where the TS evaluation and the CEL evaluation both succeed and produce *different non-error values* | The implementation MUST NOT emit this lowering. It MUST either reject the construct at compile time or rewrite to a form that restores equivalence. |

### What is NOT promised

- **Operational behavior** is not preserved. CEL is free to evaluate arguments in a different order, short-circuit differently, or share subexpression results. P1 is about output values, not execution traces.
- **Time and memory bounds** are not preserved. A `cel.bind` lift may reduce repeated work; a spread literal may allocate intermediates the TS form would not. Neither violates P1.
- **Error message content** is not preserved. A celscript-side `CEL004` and the JS-side `TypeError` it stands in for differ in wording and surface; only their *existence* in matching shapes is promised.

### Validation handle

P1 is conformance-checkable by the test harness pattern documented in [`docs/principles.md` § "What 'same value' means precisely"](../docs/principles.md#p1-value-equivalence). The pattern:

1. Compile snippet S to CEL string C.
2. For each input value `v` in a conformance corpus, evaluate both `S(v)` (via the TS-runtime helper that `@mike-north/celscript-core` exposes for testing) and `cel-eval(C, v)`.
3. Assert deep equality of the two outputs, OR (if either errors) assert both error.

A spec violation surfaces as one input producing different non-error values on the two sides.

---

## P2 — Capability envelope

> **The compiled CEL MUST run on a CEL environment whose base extension set is at most: CEL spec core + `strings` + `math` + `bindings`, plus any extension packs the author explicitly opts into and the compiled zone declares. No emitted form may require undeclared host functions or implicit extensions.**

This makes celscript output portable across every major CEL runtime (cel-go, cel-cpp, cel-java) without per-host configuration beyond enabling three well-known extensions and any explicitly declared pack functions required by a compiled zone.

### Normative obligations

| The emitter MAY produce | The emitter MUST NOT produce |
|---|---|
| Any operator or built-in defined by the CEL spec core (ternary, equality, `has()`, `all()`, `exists()`, `exists_one()`, `filter()`, `map()`, `size()`, `type()`, `int(x)`, `double(x)`, `uint(x)`, `bool(x)`, `string(x)`, `bytes(x)`, `timestamp(x)`, `duration(x)`) | Any undeclared function, including: `JSON.parse`, `RegExp.test`, application-specific predicates, host-injected helpers |
| `strings` extension: `lowerAscii`, `upperAscii`, `trim`, `split`, `replace`, `contains`, `startsWith`, `endsWith`, `matches`, `substring`, `charAt`, `indexOf`, `lastIndexOf` | Identity references to runtime functions outside this set, even if a particular host environment provides them |
| `math` extension: `math.least`, `math.greatest`, `math.abs`, `math.floor`, `math.ceil`, `math.trunc`, `math.sign`, `math.sqrt`, `math.bitAnd`, `math.bitOr`, `math.bitXor`, `math.bitNot`, `math.bitShiftLeft`, `math.bitShiftRight` | Math primitives not portable or not JavaScript-equivalent across the three reference runtimes (e.g. `math.pow`, `math.log`, trig functions, `math.round`) |
| `bindings` extension: `cel.bind(NAME, VALUE, BODY)` | — |
| Functions from an enabled extension pack that the compiled zone records in `requiredPacks`, such as `strings16.length` / `strings16.indexOf` / `strings16.lastIndexOf` from `advanced-strings` | Pack functions when the pack was not requested, not recognized, or not recorded in the compiled zone |

### Future-extension policy

If a future principle change widens the base envelope (e.g. to include the `optionals` extension), it MUST be a major-version bump and the spec MUST add the new extension to this table. Adding a declared extension pack is a minor-version change when the pack's host-function contract and compiler opt-in are documented.

Extension availability is not enough to accept a TypeScript spelling. For example, `lowerAscii` and `upperAscii` are in the CEL strings extension, but JavaScript `.toLowerCase()` / `.toUpperCase()` lower through those helpers only under an ASCII domain assertion; without that assertion they MUST be rejected rather than lowered to ASCII-only CEL helpers.

### Validation handle

For every form listed in [`20-lowering.md`](./20-lowering.md), the right-hand-side CEL MUST parse and type-check under a CEL environment configured with exactly the base envelope plus any packs recorded in the compiled zone. Any undeclared out-of-envelope reference in the conformance test suite is a P2 violation.

---

## P3 — Broad TypeScript support

> **When a TypeScript construct's defining semantic property is preserved by CEL, the implementation MUST accept every idiomatic spelling. The implementation MUST NOT pick a "canonical form" and redirect equivalent spellings to it.**

This is what makes celscript feel like TS and not "TS-flavored CEL syntax." Authors should write whatever spelling reads most naturally to them, within the constraints imposed by the other four principles.

### Normative obligations

| Equivalence group | Implementation MUST accept all |
|---|---|
| Membership test on an array | `arr.includes(v)`, `arr.some((x) => x === v)` — both lower correctly per [`20-lowering.md`](./20-lowering.md). JS `v in arr` checks index properties, not element membership, so it is rejected under P4. |
| Method form vs function form for whitelisted string builtins | `s.startsWith(p)` and `startsWith(s, p)` both work — both lower to the same CEL. |
| Conjunction / disjunction styles | `&&` / `\|\|` / multi-line ternary chains / `switch(true)` rule chains all accepted — see [`20-lowering.md` § Switch lift](./20-lowering.md#switch-statements). |
| Casting forms | `String(x)` / `(x as string)` / explicit `string(x)` builtin — all accepted where types allow. |
| Concise vs block arrow bodies in macro callbacks | `arr.some(x => P(x))` and `arr.some(x => { return P(x); })` both accepted. |

### Limit of the principle

P3 operates only *within* the set of forms the other principles allow. When a spelling carries a property CEL cannot preserve, P4 takes over — see below. P3 never overrides P1/P2/P4/P5.

### Validation handle

The conformance corpus includes "equivalence group" tests: at least two equivalent spellings of every supported operation. The implementation MUST compile every spelling in a group to the lowering each individual entry specifies — different spellings need not produce *identical* CEL text, but they MUST produce CEL whose evaluation satisfies P1 against the same input.

---

## P4 — Conceptual-identity preservation

> **When a TypeScript construct's defining semantic property is NOT preserved by CEL, the implementation MUST reject the construct and point the diagnostic at the surviving TS form whose identity matches what CEL provides. The implementation MUST NOT silently strip the disallowed property and accept the keyword anyway.**

This is the rule that says "we don't redefine what the keyword means." If `let` allows reassignment in JS and CEL has no mutation primitive, we don't quietly accept `let` and forbid reassignment; we reject `let` and tell authors to use `const`.

### Normative obligations

| TypeScript construct | Property CEL can't carry | Surviving form the diagnostic MUST point at |
|---|---|---|
| `let`, `var` | reassignability, hoisting | `const` |
| `==`, `!=` | type coercion | `===`, `!==` |
| `x!` (non-null assertion) | runtime "this isn't null" claim — no `throw` in CEL to enforce | Optional chaining `a?.b` with `?? fallback`, or an explicit receiver ternary using supported strict comparisons |
| `/foo/g` (regex literal) | stateful RegExp object (`lastIndex`, `.test`, etc.) | `matches(s, "foo")` |
| `instanceof X` | prototype chain | Direct value comparison (`x.kind === "X"`) |
| `typeof x` (bare) | JS runtime type tags | `type(x) == TYPE_CEL` via the `typeof x === "T"` lift (see [`20-lowering.md`](./20-lowering.md)) |
| `'k' in [array literal]` | JS index-property check (false for value `'k'` in `['k']`) | `.includes(k)` |
| `Object.assign(target, …)` | mutation of first argument | object spread `{ ...a, ...b }` |
| Tagged template literals | user-defined tag function at runtime | Inline the resulting expression |
| Assignment family `=`, `+=`, …, `&&=`, `\|\|=`, `??=` | mutation | Restructure to use the value |
| `++`, `--` (any position) | mutation | Restructure to use the value |
| `delete x.y`, `void x` | mutation / side-effect discard | (no replacement — refactor) |
| `new X()` | object construction | (no replacement — restructure as data) |
| `class`, `function*`, `async`/`await`, `try`/`catch`/`throw` | method dispatch, prototypes, asynchrony, exceptions | (no replacement) |
| `>>>` (unsigned right shift) | JS uint32 coercion and unsigned 32-bit result range cannot be preserved by CEL int lowering | No direct replacement; use supported `>>` only when the operand is already a non-negative signed-32-bit int |

### Boundary with P3

P3 says "accept any idiomatic spelling." P4 says "but reject spellings whose identity can't survive." They are complementary — the set P3 permits is exactly the set P4 does not reject.

### Validation handle

Every entry above corresponds to one diagnostic code (or `DISALLOWED_SYNTAX`/`LOOSE_EQUALITY`/etc.) in the diagnostic catalog. The conformance corpus contains at least one snippet per row triggering that diagnostic at the offending source range. The diagnostic message MUST name the surviving form. See [`30-authoring-surfaces.md` § Diagnostic codes](./30-authoring-surfaces.md#diagnostic-codes).

---

## P5 — TypeScript's type-checking is a first-class differentiator

> **celscript is "every TypeScript tool you already use — `satisfies`, `strictNullChecks`, `noUncheckedIndexedAccess`, autocomplete, refactor — plus a faithful CEL backend." A design decision that would weaken TS's compile-time guarantees MUST be replaced with one that preserves or strengthens them.**

This principle is *generative*. It tells the implementation what to invest in, not just what to avoid.

### Normative obligations

| Design choice | The implementation MUST |
|---|---|
| Selecting between two equivalent spellings of a construct | Pick the spelling that narrows further under TS's type checker. (E.g. `const` over `let` partly because `const x = ctx.role` narrows to a literal union type while `let x = …` widens to `string`.) |
| Stripping a TS-only annotation | Strip annotations that carry no runtime claim (`x as T`, `<T>x`, `x satisfies T`). Reject annotations that carry a runtime claim that can't survive — `x!` is the canonical instance. |
| Disambiguating a JS overload (`.includes` on string vs. array, `typeof` discriminator) | Consult the TypeChecker when available. Emit the type-appropriate CEL form. When type info is missing (browser path with no lib loaded), fall back to the syntactic emission rather than guessing. |
| Catching a constraint the runtime would surface | Use type info to surface it at compile time when possible. `CEL010 STATIC_TYPE_MISMATCH` (rejecting `===` between disjoint types) is the canonical instance. |
| Designing a new feature | Prefer the design that makes more bugs catchable by `tsc`, `eslint`, or the ts-server plugin without running the snippet. |

### Validation handle

P5 manifests as a set of conformance tests where:

- a specific TypeScript program contains a P5-detectable error, **and**
- the implementation MUST emit a celscript diagnostic for it at compile time, **and**
- removing the type information (e.g. omitting the `Context` type) MUST cause the diagnostic to gracefully drop without false positives.

The test pattern is documented in [`packages/compiler/src/compile.test.ts`](../packages/compiler/src/compile.test.ts) under the `host: "browser"` and `host: "node"` cases.

---

## How to apply the principles

For every accept/reject decision, walk this checklist:

1. **P1 (value equivalence).** Can the TS and CEL evaluations produce the same value for every input? If not, can the divergent property be isolated and rejected (per P4) while accepting the surviving form?
2. **P2 (capability envelope).** Does the lowering only use CEL spec core + `strings` + `math` + `bindings`? If it requires anything else, drop the form.
3. **P4 (conceptual identity).** Is the construct's defining property preserved by CEL? If yes, accept (P3); if no, reject and redirect.
4. **P5 (type-checking).** Does the design preserve or strengthen TS's static guarantees? If a different design would, prefer the stronger one.
5. **Record the decision.** Add the form to [`10-subset.md`](./10-subset.md) and its lowering to [`20-lowering.md`](./20-lowering.md), or to the won't-support row in [`docs/language-roadmap.md`](../docs/language-roadmap.md#wont-support-with-the-conceptually-identical-replacement).

The order of the checklist is also the priority order. P1 dominates P2 dominates P4 dominates P5; P3 only governs choices within what the first four allow.
