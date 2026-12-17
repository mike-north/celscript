# ECMA-262 → celscript feature coverage

A systematic walk through the ECMA-262 specification (ES2027 draft at the time of writing — sections are stable from ES2024 onward) asking the same question of every feature: **can it be lowered to CEL without lying about semantics?**

This is the canonical reference for *why* every TS feature is or isn't accepted in a celscript zone. For the user-facing catalog with concrete examples, see [`supported-features.md`](./supported-features.md). For the principles that gate every decision, see [`principles.md`](./principles.md).

---

## Legend

| Mark | Meaning |
|---|---|
| ✅ | Supported (with batch reference — see `tier-1`/`tier-2`/`tier-3-implementation-plan.md`) |
| 🟡 | Partial — some shapes accepted, others rejected with a redirect |
| ❌ | Out of scope — rejected with a targeted diagnostic |
| n/a | Not part of the celscript surface (host concern, build step, etc.) |

The "principle" column references the load-bearing rule from [`principles.md`](./principles.md):

| Code | Principle |
|---|---|
| P1 | Value equivalence — TS and CEL evaluate to the same value |
| P2 | Capability envelope — only CEL spec core + `strings` / `math` / `bindings` extensions |
| P3 | Broad TS support — accept every idiomatic spelling whose identity survives |
| P4 | Conceptual-identity preservation — reject when the keyword's defining property doesn't survive |
| P5 | Type-checking is a first-class differentiator |

When a feature ships, the "Batch" column points at the implementing batch in the tier plans. Tier 1 = syntactic, Tier 2 = type-aware, Tier 3 = semantic rewrites.

---

## Section 12 — Lexical Grammar

### 12.1 Identifiers, keywords, reserved words

| Feature | celscript | Batch | Principle |
|---|---|---|---|
| Identifier names (Unicode-conformant) | ✅ | T1 baseline | P3 |
| Reserved words used as identifiers | ❌ (handled by TS parser; celscript inherits) | — | P3 |
| Strict-mode reserved words | ❌ (TS is implicitly strict) | — | n/a |

### 12.2 White space, line terminators, comments

| Feature | celscript | Batch | Principle |
|---|---|---|---|
| Whitespace, line terminators | ✅ (lexer concern, transparent) | — | n/a |
| Single-line `//`, multi-line `/* */`, JSDoc `/** */` | ✅ (stripped at parse time) | — | n/a |
| Hashbang `#!` | n/a (snippets are module bodies, never scripts) | — | — |

### 12.3 Punctuators

| Feature | celscript | Batch | Principle |
|---|---|---|---|
| All ASCII punctuators used in supported operators | ✅ | various | — |

### 12.4 Numeric literals

| Form | ECMA § | celscript | Batch | Notes |
|---|---|---|---|---|
| Decimal `42`, `3.14` | 12.9.3 | ✅ | T1 baseline | passes through |
| Hex `0xFF` | 12.9.3 | ✅ | A | normalized to decimal for portability |
| Octal `0o17` | 12.9.3 | ✅ | A | normalized |
| Binary `0b101` | 12.9.3 | ✅ | A | normalized |
| Separators `1_000_000` | 12.9.3 | ✅ | A | underscores stripped |
| Exponent `1e6`, `0.5e-2` | 12.9.3 | ✅ | A | TS pre-normalizes to expanded decimal |
| Legacy octal `017` | 12.9.3 (Annex B) | ❌ (rejected by TS parser in strict mode) | — | P3 |
| BigInt `1n` | 12.9.3 | ❌ | A | CEL `int` is signed 64-bit; use `int("…")` for parsing large numeric strings — keyword identity (arbitrary-precision) doesn't survive (P4) |

### 12.9.4 String literals

| Form | celscript | Batch | Notes |
|---|---|---|---|
| Single-quoted `'hi'` | ✅ | T1 baseline | re-emitted as double-quoted in CEL |
| Double-quoted `"hi"` | ✅ | T1 baseline | passes through |
| Escape sequences (`\n`, `\t`, `\u…`, `\x…`) | ✅ | T1 baseline | JSON.stringify handles round-trip |
| Line continuation `\<newline>` | ✅ | T1 baseline | transparent |

### 12.9.6 Template literals

| Form | celscript | Batch | Notes |
|---|---|---|---|
| No-substitution `` `plain` `` | ✅ | T1 baseline | emitted as plain string literal |
| With interpolation `` `${x}` `` | ✅ | T1 baseline | lowered to `"" + string(x)` concat; Tier 2/K drops `string()` for typed-string operands |
| Tagged `` tag`…` `` | ❌ | — | runtime tag function with no CEL analogue (P4) |
| Undefined/list/map operand interpolation | ❌ | T2/L | `CEL005 TEMPLATE_INTERPOLATION` — CEL has no `undefined` value and `string(list)` errors |

### 12.9.5 Regular-expression literals

| Form | celscript | Batch | Notes |
|---|---|---|---|
| `/pat/flags` | ❌ | T1 baseline | `CEL006 REGEX_LITERAL` — RegExp objects carry state (`lastIndex`, `.test`); use `matches(s, "pat")` (P4) |

---

## Section 13 — Expressions

### 13.1 Identifier references

| Form | celscript | Notes |
|---|---|---|
| Bound context parameter | ✅ | name stripped from member chains |
| Macro-bound variable (inside `.some/.every/…`, IIFE, for-of lift) | ✅ | scoped via `boundIdentifiers` set |
| `const`-declared name | ✅ | scoped via `cel.bind` |
| Whitelisted builtin (`size`, `matches`, `int`, `double`, `uint`, `startsWith`, `endsWith`, `contains`) | ✅ | from `@mike-north/celscript-core/builtins` |
| `this` | ❌ | no `this` in CEL — refactor to context access |
| `arguments` | ❌ | not supported in arrow functions anyway |
| `super` | ❌ | no inheritance in CEL |
| Any other free identifier | ❌ | `CEL007 UNBOUND_IDENTIFIER` |

### 13.2 Primary expressions

| Form | ECMA § | celscript | Batch | Notes |
|---|---|---|---|---|
| `this` | 13.2.1 | ❌ | — | see above |
| Identifier reference | 13.2.2 | ✅ | — | see 13.1 |
| Literal (numeric / string / boolean / null) | 13.2.3 | ✅ | T1 | `undefined` is not a literal — it's a global; celscript accepts only `null` in source. JS `undefined` operands at runtime coerce to CEL `null` only when typed as such; otherwise rejected. |
| Array initializer `[…]` | 13.2.4 | ✅ | T1 + F (spread) | spread of array literals statically flattened; spread of variable lowers to list concat |
| Object initializer `{…}` | 13.2.5 | ✅ | T1 + F (spread) | keys always quoted in CEL; spread of object literals statically flattened; spread of variable lowers to map `+` merge; non-computed `__proto__` keys rejected because their special JS object-literal semantics cannot be preserved by CEL map entries |
| Function expression `function() {…}` | 13.2.6 | ❌ | — | no named-function expressions — celscript uses arrow only |
| Class expression | 13.2.7 | ❌ | — | no classes |
| Generator expression | 13.2.8 | ❌ | — | no generators |
| Async function expression | 13.2.9 | ❌ | — | no async |
| Regex literal | 13.2.10 | ❌ | — | see 12.9.5 |
| Template literal | 13.2.11 | ✅ | T1 + K | see 12.9.6 |
| Cover-parenthesized expression `(e)` | 13.2.12 | ✅ | T1 baseline | parens preserved on emit except where redundant with emitter-added precedence parens |

### 13.3 Left-hand-side expressions

| Form | ECMA § | celscript | Batch | Notes |
|---|---|---|---|---|
| Property access `a.b` | 13.3.2 | ✅ | T1 baseline | `.length` rewrites to `size(x)` |
| Element access `a[b]` | 13.3.2 | ✅ | T1 baseline | passes through |
| Optional `a?.b` | 13.3.9 | ✅ | T3/M | `cel.bind(__t, a, __t == null ? null : __t.b)` |
| Optional `a?.[b]` | 13.3.9 | ✅ | T3/M | element-access analogue |
| Optional `a?.()` (call) | 13.3.9 | ❌ | — | celscript already rejects arbitrary calls; optional-call has nothing to short-circuit |
| Chains `a?.b?.c`, `a?.b.c` | 13.3.9 | ✅ | T3/M | nested binds where each `?.` introduces one |
| Chain + `??` seam `a?.b ?? d` | — | ✅ (fused) | T3/P | fallback inlined at each `?.` step + final inline null check — saves one bind over naive composition |
| `new X(…)` | 13.3.5 | ❌ | T1 baseline | no constructors in CEL (P4) |
| `new.target` | 13.3.12 | ❌ | — | reflective, no CEL analogue |
| Function call `f(args)` | 13.3.6 | 🟡 | T1 + N | only whitelisted builtins, mapped namespaced calls (`Math.X`, `String/Number/Boolean` casts, `Array.isArray`), and IIFEs (T3/N) — `Object.assign` rejected wholesale (P4, see ESLint autofix) |
| `super.x`, `super(…)` | 13.3.7 | ❌ | — | no inheritance |
| Tagged template `` tag`…` `` | 13.3.11 | ❌ | — | runtime tag function (P4) |
| Dynamic `import(…)` | 13.3.10 | ❌ | — | no module loader in CEL runtime |
| `import.meta` | 13.3.12 | ❌ | — | reflective, no CEL analogue |

### 13.4 Update operators

| Form | celscript | Batch | Notes |
|---|---|---|---|
| Prefix `++x`, `--x` | ❌ | T1 baseline | mutation has no CEL analogue (P4) |
| Postfix `x++`, `x--` | ❌ | T1 baseline | same |

### 13.5 Unary operators

| Operator | celscript | Batch | Notes |
|---|---|---|---|
| `!x` | ✅ | T1 baseline | passes through for statically boolean/opaque operands; statically non-boolean truthiness rejected |
| Unary `+x` | ✅ | T1 baseline | stripped for statically numeric operands; other operands rejected because CEL has no unary `+` operator and JS numeric coercion cannot be preserved |
| Unary `-x` | ✅ | T1 baseline | passes through for numeric/opaque operands; statically non-numeric operands rejected to avoid JS numeric coercion |
| `typeof x` | 🟡 | — | standalone rejected; `typeof x === "T"` lifts to `type(x) == <celtype>` for `string`/`boolean`/`number` (with int/double disjunction); `object`/`undefined`/etc. rejected with redirects |
| `delete x.y` | ❌ | T1 baseline | mutation (P4) |
| `void x` | ❌ | T1 baseline | discards a side-effecting value; CEL has no side effects (P4) |
| `~x` (bitwise NOT) | ✅ | — | `math.bitNot(x)` via the math extension; rejects static operands that would require JS 32-bit coercion |
| `await x` | ❌ | — | no asynchrony (P4) |

### 13.6 Exponentiation `**`

| celscript | Batch | Notes |
|---|---|---|
| ❌ | T1 baseline | not a core CEL operator. A future Tier 3 batch could lower to `math.pow(b, e)` when host has the math extension; not shipped because the math-ext `pow` availability varies across CEL implementations |

### 13.7–13.8 Multiplicative & additive

| Operator | celscript | Notes |
|---|---|---|
| `*` | ✅ | T1 baseline. Double-domain — operands are `double` (fields by contract, literals by emission rule). |
| `/` | ✅ | T1 baseline. **Real division** — both operands emit as `double`, so `1 / 2` → `1.0 / 2.0` → `0.5`. Integer-division truncation bug (#7) is eliminated by the double-domain model. |
| `%` | 🟡 | T1 baseline + #7. `%` where both operands are statically integer-valued (integer-valued literals or `int()`/`uint()`-coerced) lowers to CEL `mod_int64`. `%` where either operand is a plain `number` / `double` rejects with `CEL001` — CEL has no `double` modulo overload. |
| `+`, `-` | ✅ | T1 baseline + Tier 1/E. CEL `+` is overloaded: numeric add (double-domain), string concat, list concat, map merge — same as JS for the first three; map merge is a celscript-specific affordance via spread/concat |

### 13.9 Bitwise shift `<<`, `>>`, `>>>`

| Operator | celscript | Notes |
|---|---|---|
| `<<` | ✅ | `math.bitShiftLeft(a, b)`; rejects static operands, counts, or overflowing results that would require JS 32-bit coercion/masking |
| `>>` | ✅ | `math.bitShiftRight(a, b)`; rejects static negative operands because JS sign-extension differs from CEL's unsigned-representation shift; static shift counts must be `0..31` |
| `>>>` | ❌ | unsigned shift — no direct celscript replacement for JS uint32 coercion and unsigned 32-bit results; use supported `>>` only when the operand is already a non-negative signed-32-bit int |

### 13.10 Relational

| Operator | celscript | Notes |
|---|---|---|
| `<`, `<=`, `>`, `>=` | 🟡 | T1 baseline + Phase 2b — number and branded `Timestamp` / `Duration` / `Bytes` orderings pass through; mixed-family comparisons reject. **String** operands now lower when both are statically BMP/ASCII (`BmpString`/`AsciiString` field or `assumeStringDomain`): for BMP, UTF-16 code-unit order equals Unicode code-point order. Without both operands satisfying a domain assertion, rejects with `PACK_REQUIRED` (`CEL023`). Opaque operands keep the untyped lowering. |
| `in` | 🟡 | T1 + T2/J + 2026-05-31 — over object/map values with statically string/opaque keys: passes through; over a string-literal key with a typed receiver: lifts to `has(obj.field)`; over statically non-string object keys: rejected because JS property-key coercion is not CEL map membership; over an array literal or a receiver whose type has any array/tuple branch (union-with-array): `CEL009 IN_OVER_ARRAY` because JS checks index properties and CEL checks value membership (P1 divergence) |
| `instanceof` | ❌ | prototype-chain lookup has no CEL analogue (P4) |

### 13.11 Equality

| Operator | celscript | Batch | Notes |
|---|---|---|---|
| `===`, `!==` | ✅ | T1 + T2/I | passes through to CEL `==`/`!=`. Tier 2/I rejects when operand types are statically disjoint (`CEL010 STATIC_TYPE_MISMATCH`) |
| `==`, `!=` | ❌ | T1 baseline | `CEL002 LOOSE_EQUALITY` — JS coerces, CEL doesn't; would diverge under P1 |

### 13.12 Binary bitwise `&`, `^`, `|`

| Operator | celscript | Notes |
|---|---|---|
| `&` | ✅ | `math.bitAnd(a, b)`; rejects static operands that would require JS 32-bit coercion |
| `\|` | ✅ | `math.bitOr(a, b)`; rejects static operands that would require JS 32-bit coercion |
| `^` | ✅ | `math.bitXor(a, b)`; rejects static operands that would require JS 32-bit coercion |

### 13.13 Logical & nullish

| Operator | celscript | Batch | Notes |
|---|---|---|---|
| `&&`, `\|\|` | ✅ | T1 baseline | short-circuit semantics match CEL for boolean operands; statically non-boolean truthiness rejected |
| `??` | ✅ | T3/M | `cel.bind(__t, a, __t == null ? d : __t)`; T3/P fuses with optional-chain LHS |

### 13.14 Conditional `c ? t : f`

| celscript | Notes |
|---|---|
| ✅ | T1 baseline. Maps directly to CEL ternary when the condition is statically boolean/opaque; statically non-boolean truthiness rejected. |

### 13.15 Assignment

| Form | celscript | Notes |
|---|---|---|
| Simple `=` | ❌ | mutation (P4) |
| Compound `+=`, `-=`, `*=`, `/=`, `%=`, `&&=`, `\|\|=`, `??=` | ❌ | mutation |
| Destructuring assignment `[a, b] = x`, `{a, b} = x` | ❌ | mutation + binding (P4 + statement-level) |

### 13.16 Comma operator

| celscript | Notes |
|---|---|
| ❌ | sequencing implies side effects; CEL expressions are pure. Sequence intermediate values with `const` bindings instead. *(Falls through "operator not supported" — could be made an explicit diagnostic if it comes up.)* |

### 13.x Spread

| Position | celscript | Batch | Notes |
|---|---|---|---|
| Array literal `[a, ...b]` | ✅ | T1/F | statically flattens array-literal spreads; variable spreads lower to list `+` concat |
| Object literal `{...a}` | ✅ | T1/F | statically flattens object-literal spreads; variable spreads lower to map `+` merge |
| Function-call arguments `f(...args)` | ❌ | T1/F | no variadic call form in CEL |

---

## Section 14 — Statements and Declarations

celscript bodies are *expression-shaped*. Most statements only appear in a block-bodied arrow (`expr<Ctx>((ctx) => { … })`), which `lowerBlock` validates against a strict shape.

### 14.2 Block

| celscript | Notes |
|---|---|
| 🟡 | accepted only as an arrow's body (entry-point arrow or IIFE T3/N or macro-callback). Inner blocks are limited to specific lifted shapes (T3/O loop body) |

### 14.3 Variable / `let`-`const` declarations

| Declaration | celscript | Batch | Notes |
|---|---|---|---|
| `const x = …` | ✅ | T1 baseline | lowers to `cel.bind(x, init, …)` |
| `let x = …` | ❌ | T1 baseline | reassignability has no CEL analogue (P4) |
| `var x = …` | ❌ | T1 baseline | reassignability + hoisting (P4) |
| Destructuring `const {a, b} = obj`, `const [a, b] = arr` | ✅ | 2026-05-18 (#8) | expanded into a chain of `cel.bind` steps, one per name; supports renames, defaults, and array holes. Rest (`...`), nested patterns, and computed keys are rejected with `CEL016`–`CEL018`. |
| Multiple bindings in one `const A=1, B=2;` | ❌ | T1 baseline | split into separate statements |

### 14.4 Empty statement `;`

| celscript | Notes |
|---|---|
| ❌ | `lowerBlock` rejects anything that isn't a recognised statement form |

### 14.5 Expression statement

| celscript | Notes |
|---|---|
| ❌ | block bodies are validated as `[const …]* (for-loop)? return`; lone expression statements have no place |

### 14.6 `if` statement

| celscript | Notes |
|---|---|
| 🟡 | accepted only as the predicate inside a Tier 3/O macro-lift loop (`for (…) { if (cond) return <bool>; }`). At statement scope: `CEL001` — use a ternary (`c ? t : f`) |

### 14.7 Iteration statements

| Statement | celscript | Batch | Notes |
|---|---|---|---|
| `do … while (…)` | ❌ | — | imperative loop; use `.exists` / `.all` macros |
| `while (…)` | ❌ | — | same |
| `for (…; …; …)` | ❌ | — | same |
| `for (… of …)` | 🟡 | T3/O | lifted to `.exists` / `.all` when the body shape matches; otherwise rejected with a redirect to `.some()`/`.every()` |
| `for (… in …)` | 🟡 | T3/O + 2026-05-31 | same lift; semantics match CEL `.exists/.all` over a map's keys. Rejected over array receivers, unions-with-array-branch, and nullable/undefinable receivers — see gap sweep. |
| `for await (… of …)` | ❌ | — | no asynchrony |

### 14.8–14.10 `break`, `continue`, `return`

| Statement | celscript | Notes |
|---|---|---|
| `return <expr>;` | ✅ | required as the final statement of a block body |
| `return <bool-literal>;` inside a Tier 3/O loop body | ✅ | drives the macro lift |
| Bare `return;` (no value) | ❌ | `INVALID_ZONE_SHAPE` — every block must end with `return <expression>;` |
| `break`, `continue` | ❌ | inside the only loop shape we accept (T3/O), they'd break the lift |
| Labelled `break` / `continue` | ❌ | same |

### 14.11 `with`

| celscript | Notes |
|---|---|
| ❌ | implicit scope binding has no CEL analogue (and is strict-mode-illegal in JS anyway) |

### 14.12 `switch`

| Form | celscript | Notes |
|---|---|---|
| `switch (DISCR) { case L1: return E1; …; default: return ED; }` | ✅ | lifts to a chain of ternaries `DISCR == L1 ? E1 : … : ED`. Requires a `default`; each non-empty case is exactly `return EXPR;`; labels must be literals (string/number/bool/null/`-number`) |
| `switch` with pure fallthrough (`case L1: case L2: return E;`) | ✅ | 2026-05-18 (#2) — ORs the per-label tests: `(DISCR == L1 \|\| DISCR == L2) ? E : …`. Single-label arms remain unwrapped. |
| `switch` without `default` | ❌ | rejected — the ternary chain needs a terminal fallback. Add an explicit `default: return …` |
| `switch` with non-literal labels | ❌ | rejected — `case ctx.target:` can't be checked statically |
| `switch` with impure fallthrough (case body has statements but no return) | ❌ | rejected — every non-empty case must end with `return` |
| `switch` with `case` falling through into `default` | ❌ | rejected with `CEL015 UNREACHABLE_CASE_FALLTHROUGH` — `default` already matches everything |

### 14.13 Labelled statements

| celscript | Notes |
|---|---|
| ❌ | only meaningful with `break`/`continue` |

### 14.14 `throw` / 14.15 `try`-`catch`-`finally`

| celscript | Notes |
|---|---|
| ❌ | CEL has no exception model. Errors during evaluation surface as runtime failures the host catches; there's no per-expression `try`. |

### 14.16 `debugger`

| celscript | Notes |
|---|---|
| ❌ | development-time hook; meaningless in compiled CEL |

---

## Section 15 — Functions and Classes

### 15.1 Function declarations / 15.2 Function expressions

| Form | celscript | Notes |
|---|---|---|
| `function f() {}`, `function() {}` | ❌ | celscript uses arrow functions only — they have lexical `this` and a clean syntactic boundary |

### 15.2 Arrow functions

| Form | celscript | Batch | Notes |
|---|---|---|---|
| `(ctx) => expr` | ✅ | T1 baseline | the canonical entry-point shape |
| `(ctx) => { …; return expr; }` | ✅ | T1 baseline | block body with `const`+`return` pattern |
| `(ctx) => { for (…) {…} return <bool>; }` | ✅ | T3/O | loop-lift shape |
| Inside a macro callback `arr.some((x) => …)` | ✅ | T1 baseline | both expression and block bodies |
| Single-param without parens `x => …` | ✅ | T1 baseline | TS parser handles |
| IIFE `((x) => x)(value)` | ✅ | T3/N | lifts to `cel.bind` |
| Rest parameters `(...args) => …` | ❌ | T3/N | no variadic in CEL |
| Default parameters `(x = 1) => …` | ❌ | T3/N | lazy-default semantics don't survive |
| Destructured parameters `({a}) => …`, `([a]) => …` | ✅ | 2026-05-18 (#8) | accepted in IIFE positions; same expansion as `const` destructuring. Destructured params in macro callbacks (`arr.some(({a}) => …)`) still rejected with `CEL019` (CEL macros bind one name). |

### 15.3 Method definitions, accessors, computed names

| Form | celscript | Notes |
|---|---|---|
| Object-literal method shorthand `{ f() {} }` | ❌ | celscript objects are data only (no methods) |
| Getter/setter `{ get x() {…}, set x(v) {…} }` | ❌ | function-valued properties have no CEL analogue |
| Computed property `{ [k]: v }` | 🟡 | accepted only when `k` resolves to a string literal at parse time (TS feature, not currently emitted by celscript — falls through "key kind" handler) |

### 15.4 Generator function definitions

| Form | celscript | Notes |
|---|---|---|
| `function*` / `yield` / `yield*` | ❌ | suspended computation, no CEL analogue |

### 15.5 Async function definitions

| Form | celscript | Notes |
|---|---|---|
| `async function`, `async () => …`, `await` | ❌ | CEL is synchronous |

### 15.6 Async generators

| celscript | Notes |
|---|---|
| ❌ | combination of unsupported features |

### 15.7 Class definitions

| Form | celscript | Notes |
|---|---|---|
| `class X {}`, `class X extends Y {}` | ❌ | method dispatch + prototype chain + `this` — none survive CEL (P4) |
| Static members, private fields `#x`, decorators | ❌ | same |

---

## Section 16 — Scripts and Modules

| Form | celscript | Notes |
|---|---|---|
| `import { … } from "…"` | n/a | only `import { expr } from "@mike-north/celscript-core";` is recognised at zone discovery time; type-only imports are stripped |
| `import * as ns from "…"` | n/a | not used by zone discovery |
| `import "…"` (side-effect) | n/a | celscript snippets don't run side effects at compile time |
| `import.meta` | ❌ | reflective |
| `export { … }`, `export default …` | 🟡 | `export default expr<Ctx>((ctx) => …)` is the canonical entry point; other exports are ignored by the compiler |
| `export … from "…"` (re-export) | n/a | irrelevant to a single snippet |

A celscript snippet is a *module body* whose `export default` value is a `CelExpression<Ctx>` produced by the `expr()` marker. Everything else in the module (type aliases, other top-level statements) is invisible to the emitter but visible to the TS type-checker — which is the whole point of P5.

---

## Built-in objects (selected)

ECMA-262 sections 19–28 define the global library. celscript whitelists only the names whose semantics survive a clean CEL lowering.

### `Math` (ECMA § 21.3)

| TS | CEL | Batch | Notes |
|---|---|---|---|
| `Math.min`, `Math.max` | `math.least`, `math.greatest` | T1 baseline | math extension; require one or more arguments, all statically number-typed; multi-argument calls with static `-0` rejected to avoid signed-zero tie divergence |
| `Math.abs`, `Math.floor`, `Math.ceil`, `Math.trunc`, `Math.sign` | `math.abs`, `math.floor(double(...))`, … | T1 baseline + B | math extension; require exactly one statically number-typed argument; double-only CEL overloads receive `double(...)` casts; `Math.abs(-9223372036854775808)` rejected because CEL overflows on int64 min; `Math.sign(-0)` rejected because CEL does not preserve negative zero |
| `Math.round` | ✅ | T1/B | special `cel.bind` + `math.floor` lowering preserves JavaScript negative-half ties and signed zero |
| `Math.sqrt` | `math.sqrt` | T1/B | math extension; requires exactly one statically number-typed argument |
| `Math.pow`, `Math.log`, `Math.exp`, trig functions | ❌ | — | not portable across CEL math-extension implementations (P2) |
| `Math.PI`, `Math.E` constants | ❌ | — | no constant lookups in math ext; inline the literal |
| `Math.random` | ❌ | — | non-pure (P1) |

### `String` prototype (ECMA § 22.1)

| TS | CEL | Batch | Notes |
|---|---|---|---|
| `String(x)` cast | `string(x)` | T1/D + 2026-05-31 | statically string, boolean, or integer-valued operands only. Dynamic `number`/`double` rejected — JS `Number::toString` and CEL `string(double)` / Go `strconv.FormatFloat` diverge for large/small/scientific/`-0`/`Infinity` values. |
| `.length` | `size(s)` under a domain assertion; `strings16.length(s)` with the `advanced-strings` pack | T1 baseline + Phase 2 + Phase 3a | shared with Array. `BmpString`/`AsciiString` or `assumeStringDomain` lowers to base CEL and records a `string-domain` precondition. Plain `string` lowers through the shipped `advanced-strings` pack when enabled; otherwise it rejects with `PACK_REQUIRED` (`CEL023`) because UTF-16 code units ≠ Unicode code points for astral text |
| `.toLowerCase`, `.toUpperCase` | 🟡 | Phase 2b (#98 ASCII portion) | Under an **ASCII domain assertion** (`AsciiString` field or `assumeStringDomain: "ascii"`), lowers to `lowerAscii()` / `upperAscii()` — value-equivalent because JS and CEL agree on `A–Z` / `a–z` case pairs for ASCII-only strings. A BMP assertion is insufficient (BMP includes non-ASCII case pairs). Without an ASCII assertion, rejects with `PACK_REQUIRED` (`CEL023`). Non-ASCII Unicode case-fold deferred to a future Unicode-case pack. |
| `.trim` | 🟡 | Phase 2b (#98 ASCII portion) | Under an **ASCII domain assertion** (`AsciiString` field or `assumeStringDomain: "ascii"`), lowers to CEL `trim()` — value-equivalent because the ECMA-262 and Go `unicode.IsSpace` whitespace sets agree for ASCII whitespace. A BMP assertion is insufficient. Without an ASCII assertion, rejects with `PACK_REQUIRED` (`CEL023`). |
| `.startsWith`, `.endsWith`, `.contains`, `.matches` | identical | T1 baseline | method form takes one string argument; function form takes two string arguments |
| `.split("separator")`, `.split("separator", 0)` | identical | T1 baseline | static non-empty separator required; explicit limits other than `0` rejected |
| `.replace(search, replacement)` | `.replace(search, replacement, 1)` | T1 baseline | replacement must be a static literal without `$` tokens; limit preserves JS first-match string replacement |
| `.substring`, `.charAt` | identical (under a domain assertion) | T1/C + Phase 2 | **Requires `BmpString`/`AsciiString` or `assumeStringDomain`**; without a domain assertion rejects with `PACK_REQUIRED` (`CEL023`). With a domain assertion: unsafe static bounds (reversed, out-of-range, astral-boundary) still rejected. Records `string-domain` precondition. |
| `.indexOf`, `.lastIndexOf` | identical under a domain assertion; `strings16.indexOf` / `strings16.lastIndexOf` with the `advanced-strings` pack | T1/C + Phase 2 + Phase 3b | A BMP/ASCII domain assertion lowers to base CEL and records a `string-domain` precondition. Plain `string` lowers through the shipped `advanced-strings` pack when enabled; otherwise it rejects with `PACK_REQUIRED` (`CEL023`). Missing search strings, extra arguments, and statically unsafe offsets reject in both paths; empty-search-with-offset is accepted only through the pack path, whose host functions preserve JS clamping semantics. |
| `.slice(start, end?)` | `.substring(start, end?)` (under a domain assertion) | T1/C + Phase 2 | **Requires a domain assertion** (same rule). With a domain assertion: negative/reversed/out-of-range/astral-boundary-crossing indices still rejected. |
| `.substr` | ❌ | T1/C | deprecated in JS |
| `.includes(sub)` (substring) | `.contains(sub)` | T2/H | type-aware — string receiver routes to `.contains` when `sub` is statically string-typed or opaque |
| `.repeat`, `.padStart`, `.padEnd`, `.normalize`, `.codePointAt`, etc. | ❌ | — | not in strings ext (P2) |

### `Number` (ECMA § 21.1)

| TS | CEL | Batch | Notes |
|---|---|---|---|
| `Number(x)` cast | `double(x)`; static `Number(-0)` emits `-0.0` | T1/D | statically number operands only; consistent with the `number = double` model. Explicit `double(x)` remains available. |
| `int(x)`, `uint(x)` (explicit CEL casts, whitelisted) | `int(math.round(x))`, `uint(math.round(x))` — HALF_UP rounding | T1/D + #7 | coerce `double` → `int64`/`uint64`. Exceptions that pass through without `math.round`: integer-valued literal args, string-parse args, and integer-producing args (`Math.floor/ceil/round/trunc/sign`). Overflow (`\|x\| ≥ 2^63`) throws at CEL runtime; ESLint rule `no-unsafe-int-coercion` flags static literals. Configurable rounding tracked in [#106](https://github.com/mike-north/celscript/issues/106). |
| `double(x)` (explicit CEL cast, whitelisted) | identical | T1/D | explicit `double` cast |
| `Number.parseInt`, `Number.parseFloat` | ❌ | — | not in core |
| `Number.isNaN`, `isFinite`, etc. | ❌ | — | CEL has no `NaN` |

### `Boolean` (ECMA § 20.3)

| TS | CEL | Batch | Notes |
|---|---|---|---|
| `Boolean(x)` cast | `bool(x)` | T1/D | statically boolean operands only; JS truthiness coercion rejected |

### `Array` prototype (ECMA § 23.1)

| TS | CEL | Batch | Notes |
|---|---|---|---|
| `.length` | `size(arr)` | T1 baseline | shared with String |
| `.some(p)` | `.exists(x, p)` | T1 baseline | macro |
| `.every(p)` | `.all(x, p)` | T1 baseline | macro |
| `.filter(p)` | `.filter(x, p)` | T1 baseline | macro |
| `.map(p)` | `.map(x, p)` | T1 baseline | macro |
| `.includes(v)` (array) | `v in arr` | T1 baseline | type-aware Tier 2/H disambiguates from string |
| `.concat(b, …)` | `arr + b` or `arr + [b]` | T1/E | requires static receiver/argument classification; array/tuple args flatten, non-spreadable scalar args append |
| `.forEach`, `.find`, `.findIndex`, `.reduce`, `.reduceRight`, `.flat`, `.flatMap`, `.sort`, `.reverse` | ❌ | T1 baseline | `CEL004 UNSUPPORTED_ARRAY_METHOD` — no matching CEL primitive |
| `.join` | ❌ | — | no `string.join` in CEL strings extension |
| `Array.isArray(x)` | `type(x) == list` | T1/E | namespaced |
| `Array.from`, `Array.of` | ❌ | — | constructor-style, no CEL form |

### `Object` (ECMA § 20.1)

| TS | CEL | Batch | Notes |
|---|---|---|---|
| Spread `{...a, ...b}` | map `+` merge | T1/F | canonical |
| `Object.assign(target, …)` | ❌ | T1/E | mutation (P4); ESLint autofix rewrites to spread inside `expr()` zones |
| `Object.keys(m).length` / `.some` / `.every` / `.includes` | ✅ | — | receiver-side rewrite to `size(m)` / `m.exists` / `m.all` / `k in m`; supported for statically map/object-shaped receivers because these idioms are order-insensitive; typed array/tuple/string receivers reject because JS enumerates string property names; `.includes(k)` requires string/opaque `k` because JS keys are strings |
| `Object.keys(m).filter` / `.map` | ❌ | — | JavaScript returns an ordered key array, while CEL map-key iteration order is not stable enough for list-valued outputs |
| `Object.keys(m)` standalone | ❌ | — | no ordered "list of map keys" value in CEL core; standalone use rejected with redirect to the supported idioms |
| `Object.values`, `Object.entries` | ❌ | — | no CEL primitive for iterating map values or entry-pairs into a list |
| `Object.hasOwn`, `Object.fromEntries`, `Object.freeze`, `Object.defineProperty` | ❌ | — | reflective / mutating |

### `JSON` (ECMA § 25.5)

| TS | celscript | Notes |
|---|---|---|
| `JSON.parse`, `JSON.stringify` | ❌ | runtime serialization, no CEL analogue. Do this in the host. |

### `Date` (ECMA § 21.4)

| TS | celscript | Notes |
|---|---|---|
| `new Date(…)`, `Date.now`, `Date.parse` | ❌ | JavaScript `Date` objects and host-clock reads remain out of scope; construct CEL time values with the branded `Timestamp` / `Duration` / `Bytes` surface from `@mike-north/celscript-core` instead |
| `timestamp(...)`, `duration(...)`, and `bytes(...)` | ✅ | Recognized constructors lower to CEL `timestamp(...)`, `duration(...)`, and `bytes(b"...")` for string-literal byte payloads when imported from `@mike-north/celscript-core`; local functions with the same names are not treated as constructors |
| Branded timestamp/duration accessors | ✅ | `Timestamp` supports CEL accessors such as `.getFullYear()` / `.getMonth()` / `.getDayOfYear()`; `Duration` supports `.getHours()` / `.getMinutes()` / `.getSeconds()` / `.getMilliseconds()` |
| `Date.prototype` methods such as `.toISOString()` | ❌ | JavaScript object methods and locale/host formatting are not part of CEL's timestamp family |

### `RegExp` (ECMA § 22.2)

| TS | celscript | Notes |
|---|---|---|
| `new RegExp("…")`, regex literals | ❌ | use `matches(s, "pattern")` builtin (P4) |

### `Map`, `Set`, `WeakMap`, `WeakSet` (ECMA § 24)

| TS | celscript | Notes |
|---|---|---|
| `new Map`, `.set`, `.get`, `.has`, `.delete` | ❌ | CEL has no `Map`/`Set` types separate from `map`/`list`; mutation methods don't survive (P4). Use plain object/map literals + `in` + `has()` |
| `new Set` | ❌ | same |

### `Promise`, `Reflect`, `Proxy`, `Symbol` (ECMA § 27, 28)

| TS | celscript | Notes |
|---|---|---|
| Any | ❌ | asynchrony / metaprogramming / runtime introspection — none survive (P4) |

### Other globals

| TS | celscript | Notes |
|---|---|---|
| `console.*`, `globalThis`, `eval`, `Function` constructor | ❌ | runtime-only / hostile to static analysis |
| `Error`, `TypeError`, etc. | ❌ | no exception model in CEL |
| `parseInt`, `parseFloat`, `isFinite`, `isNaN`, `encodeURIComponent`, etc. | ❌ | not in CEL stdlib |

---

## TypeScript-specific syntax (not in ECMA-262)

TypeScript adds syntactic forms over JS. celscript treats most as *erasable* — kept for the type checker, stripped from the CEL output — and rejects the few that carry runtime claims.

| TS form | celscript | Notes |
|---|---|---|
| Type annotations `x: T`, parameter types, return types | ✅ (erased) | T1 baseline — TS-only, stripped. The snippet's own return type (`expr<Ctx, R>` or `(ctx): R =>`) is checked against the body first (`CEL025`) |
| `x as T`, legacy `<T>x` | ✅ (erased) | T1 baseline |
| `x satisfies T` | ✅ (erased) | T1 baseline |
| `x!` (non-null assertion) | ❌ | runtime claim "this isn't null" with no `throw` to enforce — silently stripping would lie (P4). Use optional chaining `a?.b` + `?? fallback` (T3/M) or an explicit receiver ternary using supported strict comparisons |
| `enum` declarations | ❌ | runtime objects with reverse-lookup tables; use unioned string literals + a typed context field instead |
| `namespace` / `module` declarations | ❌ | runtime IIFE-emitted objects |
| Generics `<T>` on functions / interfaces / types | ✅ (erased) | T1 baseline — used for `expr<Ctx>` and `expr<Ctx, R>` |
| Type aliases `type T = …`, `interface I {}` | ✅ (erased) | T1 baseline |
| Decorators `@dec` | ❌ | runtime side effects |
| Conditional types, mapped types, template literal types, key remapping | n/a | TS type-level only; never reach the emitter |
| Tuple types `[A, B]`, readonly array types | ✅ (erased) | T1 baseline — affects type-checker only; emitter doesn't distinguish from regular array |

---

## Diagnostic codes (compiler-emitted)

All celscript-specific compile errors carry one of these codes. The catalog also lives in [`packages/compiler/src/diagnostics.ts`](../packages/compiler/src/diagnostics.ts).

| Code | Trigger |
|---|---|
| `CEL001 DISALLOWED_SYNTAX` | Any rejected form not covered by a more specific code |
| `CEL002 LOOSE_EQUALITY` | `==` / `!=` |
| `CEL003 NON_WHITELISTED_CALL` | Unknown function / namespaced call |
| `CEL004 UNSUPPORTED_ARRAY_METHOD` | Method call with no CEL equivalent (`.find`, `.reduce`, …) |
| `CEL005 TEMPLATE_INTERPOLATION` | Interpolating an undefined/list/map operand into a template literal (T2/L) |
| `CEL006 REGEX_LITERAL` | Regex literal |
| `CEL007 UNBOUND_IDENTIFIER` | Reference to a name not in scope |
| `CEL008 INVALID_ZONE_SHAPE` | Missing `export default expr(…)`, or a block body that doesn't end with `return` |
| `CEL009 IN_OVER_ARRAY` | `val in [array literal]` |
| `CEL010 STATIC_TYPE_MISMATCH` | `===` / `!==` between operands whose types share no values (T2/I) |
| `CEL011 NON_CELFN_HELPER` | External function call that is not marked with `celFn(...)` |
| `CEL012 HELPER_BODY_INVALID` | `celFn(...)` helper body uses out-of-subset forms or unsupported recursion |
| `CEL013 HELPER_PARAMETER_INVALID` | `celFn(...)` helper parameters or call-site arity do not match the supported helper shape |
| `CEL015 UNREACHABLE_CASE_FALLTHROUGH` | Empty `switch` case falls through into `default` |
| `CEL016 DESTRUCTURE_REST_UNSUPPORTED` | `...rest` in an object or array destructuring pattern |
| `CEL017 DESTRUCTURE_NESTED_UNSUPPORTED` | Nested destructuring pattern |
| `CEL018 DESTRUCTURE_COMPUTED_KEY` | Computed key in an object destructuring pattern |
| `CEL019 DESTRUCTURE_IN_MACRO_CALLBACK` | Destructured parameter in an array macro callback or destructured loop variable in a macro-lift loop |
| `CEL020 RECURSION_NOT_TAIL_CALL` | Recursive `celFn(...)` helper call appears outside tail position |
| `CEL021 RECURSION_SHAPE_UNSUPPORTED` | Tail-recursive `celFn(...)` helper does not match the foldable shrinking-list shape |
| `CEL022 TYPESCRIPT_TYPE_ERROR` | TypeScript rejects a typed celscript zone expression |
| `CEL023 PACK_REQUIRED` | Governed form needs a domain assertion or extension pack to preserve value equivalence |
| `CEL024 RESERVED_CEL_IDENTIFIER` | Binding, macro variable, or context field must become a CEL identifier but is reserved by CEL |
| `CEL025 RESULT_TYPE_MISMATCH` | A returned value is not assignable to the snippet's declared result type |
| `CEL999 INTERNAL_UNHANDLED` | Compiler bug — unhandled AST node kind |

---

## Coverage summary

Counting the leaf entries in this document by status:

- **✅ Supported**: ~70 forms — every operator with a clean CEL equivalent, the spreadable `[…]` / `{…}` literals, the macro-mappable `Array` methods, the `strings` / `math` extension methods, optional chaining and nullish coalescing, IIFE and constrained for-loop lifts, the canonical type-only TS forms.
- **🟡 Partial**: ~6 forms — `in` (lifts in some cases, rejects in others), `for-of`/`for-in` (lift only when the loop body has the strict shape), `if` / `block` (only as part of recognised lifts), method definitions on objects (computed names only).
- **❌ Out of scope**: ~80 forms — mutation, asynchrony, classes, runtime introspection, regex literals, tagged templates, JS-overloaded constructs whose identity (`==`, `for-in` over arrays, `x!`) can't survive CEL.

Every rejection traces back to one of the five principles. The most common driver is **P4** (conceptual-identity preservation) — when the keyword's defining property can't survive, we point at the surviving spelling instead of silently stripping the property. The second most common is **P2** (capability envelope) — when emitting would require an extension beyond `strings` / `math` / `bindings`.

---

## Open follow-ups

Forms where shipping is plausible but currently deferred:

| Form | Reason for deferral |
|---|---|
| ~~Bitwise `&`, `\|`, `^`, `<<`, `>>`, `~`~~ | ✅ Shipped — all bitwise operators (except `>>>` unsigned right shift) lower to the corresponding `math.bit*` calls. |
| `**` exponentiation | Would lower to `math.pow`. Deferred because `math.pow` availability varies across CEL implementations (cel-go has it; cel-cpp's surface is leaner) |
| Comma operator | Currently falls through to the generic "operator not supported" message. A targeted message saying "use `const` to sequence intermediate values" would be a small UX improvement |
| Bare `return;` (no expression) | Currently rejected by `INVALID_ZONE_SHAPE`. Could be rejected at the parse stage with a more targeted message |
| ~~`Object.keys`, `Object.values`, `Object.entries`~~ | ✅ Order-insensitive `Object.keys(m)` idioms shipped (`.length`, `.some`, `.every`, `.includes`); list-valued `.filter` / `.map`, `.values`, and `.entries` remain out of scope (no faithful CEL primitive). |
| ~~`Date` / timestamp / duration / bytes branded surface~~ | ✅ Shipped — JavaScript `Date` constructors remain out of scope, but branded `Timestamp`, `Duration`, and `Bytes` values plus `timestamp(...)`, `duration(...)`, and `bytes(...)` constructors are supported. |
| ~~Reject `for-in` over a typed array~~ | ✅ Shipped (2026-05-31 gap sweep) — `for-in` over an array receiver, or over a union whose **any** branch is an array/tuple, is now rejected with `DISALLOWED_SYNTAX` and redirected to `for-of`. `for-in` over a nullable/undefinable receiver is also rejected (JS no-op vs CEL runtime error). `in` over a union-with-array-branch receiver is rejected as `CEL009 IN_OVER_ARRAY`. The latent P1 violation is resolved. |
| ~~Numeric `int` / `double` discipline~~ | ✅ Shipped (#7) — one-world double-domain model. Every `number` is `double`; `/` is real division; integer literals emit as `double` except in int-required slots; `%` requires statically integer operands; `int()`/`uint()` round HALF_UP. See `spec/10-subset.md` and `spec/20-lowering.md`. |
| ~~String UTF-16 indexing (`.length`, `substring`, `charAt`, `indexOf`, `lastIndexOf`, `slice`)~~ | ✅ Shipped (Phase 2, string base tier) — index-exposing string ops lower to base CEL when the operand is statically `BmpString` / `AsciiString`, or a plain `string` under `assumeStringDomain`. Without a domain assertion they now reject with `PACK_REQUIRED` (`CEL023`) rather than silently emitting divergent CEL. Boolean methods (`startsWith`, `endsWith`, `contains`, `matches`) and `split` are unaffected. |
| ~~String relational ordering (`<` / `>` on strings)~~ | ✅ Shipped (Phase 2b) — both operands statically BMP/ASCII unlocks base CEL comparison; for BMP, UTF-16 code-unit order equals Unicode code-point order. Without a domain assertion on both operands, rejects with `PACK_REQUIRED` (`CEL023`). |
| ~~ASCII `toLowerCase` / `toUpperCase` / `trim` (#98 — ASCII portion)~~ | ✅ Shipped (Phase 2b) — under an **ASCII** domain assertion (`AsciiString` or `assumeStringDomain: "ascii"`), lowers to `lowerAscii()` / `upperAscii()` / `trim()`. BMP is insufficient. Non-ASCII Unicode case-fold deferred to a future Unicode-case pack. |
| ~~`advanced-strings` pack (arbitrary/astral text indexing)~~ | ✅ Shipped — enabling `packs: ["advanced-strings"]` lowers plain-string `.length`, `.indexOf`, and `.lastIndexOf` to host-registered `strings16.*` functions with JavaScript UTF-16 code-unit semantics. Substring-producing operations (`substring`, `slice`, `charAt`) remain domain-only because they can produce lone surrogates, which CEL strings cannot represent. |

None of these are blocking — every shipped batch closes off the previously-blocking unknowns. The remaining surface is *optional polish*, and the principles in `principles.md` are the rubric for deciding whether to add each one.
