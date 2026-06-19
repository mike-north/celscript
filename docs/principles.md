# celscript — design principles

The load-bearing rules that govern every feature decision in this project. When a question comes up like *"should we accept this TS form?"*, *"why are we rejecting this?"*, or *"is this a real divergence or an acceptable trade-off?"* — the answer should be derivable from these principles.

If you're adding a feature or evaluating a PR, run it past all of them. If you're proposing a new principle, add it here.

---

## 1. Value equivalence

> **A celscript snippet, evaluated as TypeScript, must produce the same value as the compiled CEL evaluated against the same context.**

This is the load-bearing contract. The whole product proposition — "write TypeScript, ship as CEL" — collapses if the two evaluations can diverge. When equivalence can't be preserved, **reject** the construct with a diagnostic; never "best-effort" rewrite into something that looks similar but evaluates differently.

**What "same value" means precisely**

- For primitive values (string, number, boolean, null) — bit-for-bit equal.
- For composite values (list, map) — deeply equal element-by-element.
- A CEL runtime error is an acceptable outcome when the corresponding JS expression would be nonsensical (e.g. interpolating a list into a string, or comparing a string and a number with `===`). The compiler can't always tell at compile time whether the input is sensible; surfacing the runtime error is a fair signal.
- A *different* non-error value, however, is never acceptable.

**Examples in action**

- ✅ `===` and `!==` compile to CEL `==` and `!=` — strict equality has matching semantics.
- ❌ `==` is rejected — JS coerces (`"5" == 5` → true), CEL doesn't (`"5" == 5` → type error). Different values.
- ❌ `in [array literal]` is rejected — JS checks index properties (`"foo" in ["foo"]` is false), CEL checks value membership (true). Different values.
- 🟡 Template literals lower to string concatenation only when each interpolation has value-equivalent stringification semantics. Dynamic `number` / `double` interpolation is rejected because JS `Number::toString` and CEL `string(double)` diverge; use `int(...)` first when integer semantics are intended.

---

## 2. Stay inside CEL's capability envelope

> **The compiled CEL must run on a CEL environment with the documented base extensions enabled, plus any extension packs the author explicitly opts into. Don't emit functions the host has not declared.**

The base extension envelope is:

- **CEL spec core** — operators, ternary, `has()`, `all()`, `exists()`, `exists_one()`, `filter()`, `map()`, the type casts (`int`, `double`, `string`, `bool`, etc.), `size()`.
- **strings** extension — `lowerAscii`, `upperAscii`, `trim`, `split`, `replace`, `contains`, `startsWith`, `endsWith`, `matches`, `substring`, `charAt`, `indexOf`, `lastIndexOf`.
- **math** extension — `math.least`, `math.greatest`, `math.abs`, `math.floor`, `math.ceil`, `math.sign`, `math.bitAnd`, etc.
- **bindings** extension — `cel.bind`.

These libraries are shipped by every major CEL implementation (cel-go, cel-cpp, cel-java) and can be enabled with one line of host configuration. We document the required set in the runtime requirements section of the [language roadmap](./language-roadmap.md). Forms outside the base envelope can ship only through declared extension packs, such as `advanced-strings`, where the compiler records the required pack and the CEL host registers the corresponding functions.

If a TS feature would require us to invent an undeclared CEL function or assume something beyond the base envelope and declared extension packs, **don't ship it** — even if the feature would be useful. Out-of-envelope code makes the compiler output unportable, which defeats the purpose of compiling down to CEL in the first place.

**Examples in action**

- ✅ `Math.min(a, b)` → `math.least(a, b)` — uses the math extension that hosts already enable.
- ✅ Plain-string `.length` / `.indexOf()` can lower to `strings16.*` only when the `advanced-strings` pack is enabled and declared in the compiled output.
- 🟡 ASCII-only `s.toLowerCase()` / `s.toUpperCase()` lower to CEL `lowerAscii()` / `upperAscii()` under an `AsciiString` or `assumeStringDomain: "ascii"` assertion. Without that assertion they are rejected, because JavaScript case conversion is Unicode-aware but CEL only exposes ASCII-only case helpers.
- 🟡 `**` exponentiation is deferred to Tier 3 only after we confirm `math.pow` is in the math extension. If it weren't, we'd reject `**` permanently.
- ❌ `JSON.parse` is rejected — no CEL extension provides JSON parsing across runtimes.

---

## 3. Broad TS support

> **When a TS construct's defining semantic property is preserved by CEL, accept every idiomatic spelling. Don't pick a "canonical form" and lint-redirect the rest.**

Authors should be able to write TS in whatever spelling reads most naturally to them. There is no value in restricting which of several equivalent forms they use — JS culture (and the TypeScript style ecosystem) already accommodates multiple ways to express the same operation, and adding a per-celscript-project preference would just create friction.

This principle is what makes the project feel like TypeScript and not "TypeScript-flavored CEL syntax".

**Examples in action**

- ✅ `arr.includes(x)` and `arr.some(y => y === x)` both compile for array membership, while `x in obj` compiles for object/map membership. `x in arr` is rejected because JavaScript checks array index properties, not element membership.
- ✅ `Math.min(a, b)` and `a <= b ? a : b` both compile cleanly. Either is fine.
- ✅ Method form (`s.startsWith(p)`) and function form (`startsWith(s, p)`) of builtin string ops both work — CEL accepts both, so we do too.

**Limits**

This principle does *not* mean "accept whatever the user types". Principles 1, 2, and 4 still constrain the set. Principle 3 only governs how we behave *within* the set of forms that the other principles allow.

---

## 4. Conceptual-identity preservation

> **When a TS construct's defining semantic property *isn't* preserved by CEL, reject the construct and require the closest TS form whose identity survives. Don't silently disable the disallowed property while accepting the keyword.**

This is the rule that determines *which* TS form we require when several would lower to the same CEL.

A construct's "conceptual identity" is the semantic property a JS developer assumes when they reach for it. If we accept the construct but quietly forbid that property, we've made the keyword lie. The author writes "I want a reassignable variable" (`let`) and is surprised later when reassignment is rejected; the author writes "I want loose equality with coercion" (`==`) and is surprised when their `"5" == 5` test fails. Both are confusing diagnostics that we can prevent by requiring the form whose identity *does* survive: `const`, `===`.

**Examples in action**

| TS construct | Property CEL can't carry | Closest surviving form |
|---|---|---|
| `let x = …` | reassignability | `const x = …` |
| `var x = …` | reassignability + hoisting | `const x = …` |
| `==` / `!=` | type coercion | `===` / `!==` |
| `/foo/g` (regex literal) | RegExp object (stateful `lastIndex`, methods) | `matches(s, "foo")` builtin |
| `obj instanceof X` | prototype chain | comparison against the value |
| `typeof x` | JS runtime type tags | comparison against the value |
| `x!` (non-null assertion) | runtime claim "this isn't null" with no enforcement primitive in CEL (no `throw`) | optional chaining `a?.b` or an explicit receiver ternary using supported strict comparisons |
| `'foo' in [array literal]` | index-property check (always false for strings on arrays) | `.includes(x)` |
| `Object.assign(target, …)` | mutates the first argument — the keyword's defining property, present even in the throwaway `Object.assign({}, …)` form | object spread `{ ...a, ...b }` |
| Tagged template literals | user-defined tag function executed at runtime | inline the resulting expression |

When *no* surviving TS form exists (e.g. `delete`, `void`, `++`, mutation, `async`/`await`), reject without redirect — there's nothing to point at.

**This principle is complementary to principle 3, not in tension with it.** Principle 3 says "accept many spellings when they all work"; principle 4 says "when a spelling doesn't work, require the spelling whose identity matches what CEL provides".

---

## 5. TypeScript's type-checking is a first-class differentiator

> **celscript isn't "CEL with prettier syntax". It's every TypeScript tool you already use — `satisfies`, `strictNullChecks`, `noUncheckedIndexedAccess`, autocomplete, refactor — *plus* a faithful CEL backend at the runtime end.**

The TS surface earns its weight by giving authors compile-time guarantees that bare CEL can't. If a design decision would weaken those guarantees (e.g. silently widen a type because the CEL form would still compile), prefer the option that preserves stronger type information.

This principle is *generative* — it tells us what to lean into, not just what to avoid.

**Examples in action**

- ✅ `const x = …` is required over `let x = …` partly because TS narrows `const` more aggressively than `let` (`const role = ctx.user.role` → `"admin" | "editor"`; `let role = …` → `string`).
- ✅ Type-only annotations that carry no runtime claim (`x as T`, `<T>x`, `x satisfies T`) are stripped from the CEL output but kept in the TS surface so the type checker can use them. `x!` is *not* in this set — its runtime claim ("this isn't null") can't be enforced without `throw`, so we reject it under P4 and require optional chaining or explicit null handling instead.
- 🟡 Tier 2 (the `ts.createProgram` upgrade) is partly motivated by this principle — it lets us reject `===` between known-different types, disambiguate `.includes()` array-vs-string by receiver type, and surface celscript-specific diagnostics co-located with the TS type errors.

---

## How to apply these principles

When proposing a new TS feature for support, walk this checklist:

1. **Value equivalence (P1).** Can the TS evaluation and the compiled CEL evaluation produce the same value? If not, can you isolate the divergent property and reject the construct (per P4) while accepting the closest surviving form?
2. **Capability envelope (P2).** Does the lowering require only CEL spec core + `strings` + `math` + `bindings`? If it requires a custom function or an obscure extension, drop the feature.
3. **Conceptual-identity (P4).** Is the TS construct's defining property preserved by CEL? If yes, you can accept this construct alongside any other equivalent spelling (P3). If no, reject this construct and point at the form that survives.
4. **Type-checking (P5).** Does the proposed feature preserve or strengthen TS's compile-time guarantees? If it would weaken them, prefer an alternative design.
5. **Document the decision.** Add a row to the appropriate section of the [language roadmap](./language-roadmap.md) — the supported tier, or the "Won't support" table with the surviving form.

When proposing a *new principle*, add it here as a numbered section, with the statement-rationale-examples structure used above.
