# celscript — TypeScript-subset language roadmap

Draft. This is the living plan for which TS forms we accept, what they lower to, and what's deliberately out of scope.

## Why this exists (the differentiator)

> celscript isn't "CEL with prettier syntax". It's **every TypeScript tool you already use** — `satisfies`, `strictNullChecks`, `noUncheckedIndexedAccess`, autocomplete, jump-to-definition, refactor — *plus* a faithful CEL backend for the runtime.

The TS surface earns its weight by giving authors compile-time guarantees that bare CEL can't. If a feature would weaken those guarantees (e.g. silently accept code whose TS evaluation diverges from the emitted CEL), it doesn't ship.

## Core principles

The full reference lives in [principles.md](./principles.md). At a glance:

1. **Value equivalence** — TS and emitted CEL must evaluate to the same value.
2. **Stay inside CEL's capability envelope** — spec core + `strings` + `math` + `bindings` extensions only.
3. **Broad TS support** — accept every idiomatic spelling when the construct's identity survives CEL.
4. **Conceptual-identity preservation** — when the construct's identity *doesn't* survive, require the TS form whose identity does (e.g. `const` over `let`, `===` over `==`, `matches(…)` over regex literal).
5. **Type-checking is a first-class differentiator** — preserve and strengthen TS's compile-time guarantees; the type surface is what makes celscript more than "CEL with prettier syntax".

When a decision feels ambiguous, run it through the checklist at the bottom of [principles.md](./principles.md#how-to-apply-these-principles).

## CEL runtime requirements

Hosts consuming the compiled CEL must enable these extension libraries on their CEL environment:

| Extension | Purpose | Symbols we emit |
|---|---|---|
| `strings` | string helpers | `trim`, `split`, `replace`, `contains`, `startsWith`, `endsWith`, `matches` (method form) |
| `math` | numeric helpers | `math.least`, `math.greatest`, `math.abs`, `math.floor`, `math.ceil`, `math.sign` |
| `bindings` | let-bindings | `cel.bind` (emitted by every `const` declaration) |

cel-go example:

```go
env, _ := cel.NewEnv(
  cel.Variables(...),
  ext.Strings(),
  ext.Math(),
  ext.Bindings(),
)
```

If a host can't enable the bindings extension, a future `--no-bind` compile mode will inline-substitute the bindings (re-evaluating each RHS at every use site instead of caching). Open issue, not yet implemented.

---

## Tier 1 — purely syntactic (✅ shipped)

No type-checker needed. Each entry has a 1:1 (or 1:n) AST-level mapping and corresponding conformance tests in [`packages/compiler/src/compile.test.ts`](../packages/compiler/src/compile.test.ts).

### Operators

| TS | CEL | Notes |
|---|---|---|
| `===` `!==` | `==` `!=` | Strict-equality compiles cleanly |
| `&&` `\|\|` `!` | same | Short-circuit semantics match |
| `+ - * / %` | same | Numeric operators require statically numeric/opaque operands, except documented string `+` and branded CEL arithmetic pairs |
| `< <= > >=` | same | |
| `?:` ternary | same | |
| `in` over object | `in` | JS and CEL agree on key-presence semantics |

### Literals

- `number`: decimal, hex (`0xFF`), octal (`0o17`), binary (`0b101`), separators (`1_000_000`), exponent (`1e6`, `0.5e-2`) — normalized to a portable decimal form
- `string`, `boolean`, `null`, array `[…]`, object `{…}` — pass through
- Template literals (no interpolation) — pass through
- Template literals **with** interpolation → `"head" + string(expr) + "mid" + string(expr) + "tail"` (CEL's `+` is strictly typed; we insert explicit `string(…)` casts)
- `BigInt` literals (`1n`) — **rejected** (CEL's `int` is signed 64-bit; remove the `n` suffix for values that fit, or parse from a string with `int("…")`)

### Member access & calls

| TS | CEL | Notes |
|---|---|---|
| `obj.field`, `obj["field"]` | same | |
| `arr[i]` | same | |
| `arr.length` | `size(arr)` | string `.length` is rejected when statically known because JS counts UTF-16 code units and CEL `size(string)` counts Unicode code points |
| `arr.some(x => p)` | `arr.exists(x, p)` | |
| `arr.every(x => p)` | `arr.all(x, p)` | |
| `arr.filter(x => p)` | `arr.filter(x, p)` | |
| `arr.map(x => p)` | `arr.map(x, p)` | |
| `arr.includes(v)` | `v in arr` | Value membership; not the JS-`in` key check |
| `str.startsWith / endsWith / contains / matches` | identity passthrough | Method form takes one string argument; function form takes two string arguments |
| `str.trim()` | identity passthrough | No arguments |
| `str.split("separator")`, `str.split("separator", 0)` | identity passthrough | Static non-empty separator required; explicit limits other than `0` rejected |
| `str.replace(search, replacement)` | `str.replace(search, replacement, 1)` | Static replacement literals only; limit preserves JS first-match string replacement |
| `str.toLowerCase()`, `str.toUpperCase()` | **Rejected** | JS is Unicode-aware; CEL `lowerAscii` / `upperAscii` would only preserve ASCII input |
| `Math.min / max / abs / floor / ceil / round / trunc / sign` | `math.least / greatest / abs / floor(double(...)) / ceil(double(...)) / cel.bind+math.floor / trunc(double(...)) / sign` | `Math.round` uses a special lowering instead of CEL `math.round` so JavaScript negative-half ties and signed zero are preserved |

### `const` bindings inside block bodies

```ts
export default expr<Ctx>((ctx) => {
  const isAdmin = ctx.user.role === "admin";
  const isAdult = ctx.user.age >= 18;
  return isAdmin || (isAdult && ctx.req.method === "GET");
});
```

lowers to a `cel.bind` chain that mirrors JS `const`'s lexical scoping (later bindings see earlier ones; single evaluation per binding; no rebinding). Const works inside macro callbacks too — `.some/.every/.filter/.map((x) => { const y = …; return …; })` nests `cel.bind` inside the macro.

### Type-only annotations (stripped)

`x as T`, `<T>x`, `x satisfies T` — all emit their inner expression. The TypeScript compiler still checks them at author time. These carry type-system claims (refinement, validation) but not runtime claims, so stripping them matches vanilla TS's no-op behavior cleanly.

Note: `x!` (non-null assertion) is **not** in this set — see "Won't support" for the rationale.

### Explicit rejections (with targeted messages)

`typeof x`, `x instanceof Y`, `delete x`, `void x`, `new X()`, `++x`/`x--`/`x += y`, `x ?? y`, `x ** y`, `let`/`var`, regex literals, `==`/`!=`, `in [array literal]`.

(Destructuring in `const` and IIFE parameters is **supported** as of 2026-05-18 — see [`supported-features.md` § Destructuring](./supported-features.md#destructuring). The earlier roadmap rejection has been superseded.)

---

## Tier 2 — type-aware (✅ shipped)

The compiler builds a `ts.Program` with a `TypeChecker` (foundation in Batch G) and the emitter consults it for the features below. Detailed batch-by-batch plan in [`tier-2-implementation-plan.md`](./tier-2-implementation-plan.md).

### What's in

| Feature | What types enable | Batch |
|---|---|---|
| `.includes()` disambiguation: array → `v in arr`, string → `str.contains(sub)` | Same JS method name, different CEL emission depending on receiver type | H |
| Reject `===` between statically disjoint types | JS returns `false`, CEL errors — both wrong; catch at compile time | I |
| `has()` lift: `"field" in obj` → `has(obj.field)` for typed receivers | Only sound when the field is statically declared (CEL `has()` requires this) | J |
| Strip redundant `string(…)` casts in template lowering | When the operand is already typed `string`, the cast is no-op churn | K |
| Reject template-literal interpolation of list/map operands | CEL `string(list)` runtime-errors; surface at compile time | L |

### What's deferred to Tier 2 follow-ups

- **`.indexOf(x) !== -1` → `.includes(x)` ESLint autofix** — needs `parserServices` integration to expose the TypeChecker inside ESLint rules. Independent of the compiler's Tier 2 work.
- **Numeric `int` / `double` discipline** — open design question (do we strictly track operand subtypes and inject casts at the seams, or default to `double` everywhere?). Punted to a separate scoping doc.

### Cross-environment notes

- **Node** (compiler tests, ts-server-plugin, ESLint plugin): the host wraps `ts.createCompilerHost` so `lib.es*.d.ts` is loaded and the checker has full type info.
- **Browser** (the demo): `ts.sys` is undefined, so the host is fully synthetic and lib types degrade to `any`. The syntactic emission still works; Tier 2 features no-op gracefully until type info is available.
- The demo currently rebuilds the program on every keystroke (debounced ~200ms). Caching the program across compiles is a worthwhile follow-up.

---

## Tier 3 — semantic rewrites (✅ shipped)

Pattern-detections over the Tier 2 emitter that rewrite imperative-looking TS forms into the equivalent CEL macro or guarded expression. Detailed batch-by-batch plan in [`tier-3-implementation-plan.md`](./tier-3-implementation-plan.md).

### What's in

| Feature | Lowering | Batch |
|---|---|---|
| Optional chaining `a?.b`, `a?.[i]` | `cel.bind(__t, a, __t == null ? null : __t.b)` (nested one bind per `?.`) | M |
| Nullish coalescing `a ?? d` | `cel.bind(__t, a, __t == null ? d : __t)` | M |
| IIFE `((x, y) => body)(a, b)` | `cel.bind(x, a, cel.bind(y, b, body))` (block or expression body) | N |
| Constrained `for-of` / `for-in` → `.exists` / `.all` | `for (const x of/in iter) { if (cond) return <bool>; } return <opposite>;` lifts to `iter.exists/all(x, …)` | O |
| Optional-chain seam `a?.b ?? d` | folded — fallback inlined at each `?.` step's null branch and a final inline check, saving one `cel.bind` over the naive composition | P |

Together these close the `x!` story: where vanilla-TS authors reach for non-null assertion, celscript authors write `ctx.user?.role ?? "guest"` and get safe null-checked access with a faithful CEL lowering.

### Out of scope

- `?.()` (optional call) — celscript doesn't allow arbitrary call expressions in the first place, so optional calls have nothing to short-circuit
- Native CEL `optionals` extension (`a.?b`, `a.?b.orValue(d)`) — a future "emit native optionals when host enables the extension" mode is possible but isn't shipping by default since the bindings-based form is portable across all CEL runtimes

---

## Won't support (with the conceptually-identical replacement)

Every rejection below is grounded in principle 4: a defining semantic property of the TS construct can't be preserved in CEL, so we reject it and point at the TS form whose identity *does* survive.

| Form | Property CEL can't carry | Use instead |
|---|---|---|
| `let` | Reassignability | `const` |
| `var` | Reassignability + hoisting | `const` |
| `==`, `!=` | Type coercion | `===`, `!==` |
| `x!` (non-null assertion) | Author's runtime claim "this isn't null" — CEL has no `throw` to enforce it, and stripping silently turns the claim into a lie | Optional chaining `a?.b` with `?? fallback`, or an explicit receiver ternary using supported strict comparisons |
| `/foo/g` (regex literal) | RegExp object (stateful `lastIndex`, `.test()`, etc.) | `matches(s, "foo")` |
| `obj instanceof X` | Prototype chain lookup | Compare against the value directly |
| `typeof x` | JS runtime type tags | Compare against the value directly |
| `in` over array literals | JS checks index properties; CEL would check values | `.includes(x)` |
| `Object.assign(target, …)` | mutates `target` — including the throwaway `Object.assign({}, …)` form, whose keyword identity is still mutation even when the target is discarded | object spread `{ ...a, ...b }` (preserves "non-mutating merge" identity) |
| Tagged template literals | User-defined tag function executed at runtime | Inline the resulting expression |
| `delete x.y` | Mutation | (no replacement — restructure the expression) |
| `void x` | Discards the value of a side-effecting operand | (no replacement — CEL has no side effects) |
| `new X()` | Object construction with constructors | (no replacement — CEL has no constructors) |
| `++`, `--`, `+=`, `-=`, `=`, etc. | Mutation | (no replacement — refactor to use the value) |
| `class` declarations | Method dispatch, prototypes, `this` | (no replacement — restructure as data + functions in your harness) |
| `async`, `await`, `yield` | Asynchrony, suspension | (no replacement — CEL is synchronous) |
| `try` / `catch` / `throw` | Exceptions | (no replacement — CEL has no exception model) |
| Spread `...` (in calls, arrays, objects) | Iterator protocol / dynamic argument splat | List/object literals with explicit elements |
| Destructuring (`const {a, b} = obj`) | Pattern-based multi-binding | Multiple `const` declarations |
| `if`/`for`/`while`/`switch` as statements (outside the Tier-3 patterns) | Statement-level control flow | Ternary, macros, or the constrained loop forms in Tier 3 |
| `**` exponentiation | Not a core CEL operator | Tier 3 will lower to `math.pow` if the math extension is available |
| `JSON.parse`, `JSON.stringify` | Runtime serialization | (no replacement — do this in the harness) |
| `Date`, `Map`, `Set`, `Promise`, `RegExp` constructors | Runtime types not modeled in CEL | (no replacement) |

## Diagnostic codes

Issued from [`packages/compiler/src/diagnostics.ts`](../packages/compiler/src/diagnostics.ts). Stable across the compiler, ESLint plugin, and TS server plugin.

| Code | Meaning |
|---|---|
| `CEL001` `DISALLOWED_SYNTAX` | Any rejected form; carries the specific reason in the message |
| `CEL002` `LOOSE_EQUALITY` | `==`/`!=` used |
| `CEL003` `NON_WHITELISTED_CALL` | Unknown function/namespaced call (e.g. unmapped `Math.X`) |
| `CEL004` `UNSUPPORTED_ARRAY_METHOD` | Method call we can't lower (e.g. `.find`, `.reduce`) |
| `CEL005` `TEMPLATE_INTERPOLATION` | Interpolating a list/map/object into a template literal — CEL's `string()` cast accepts primitives only |
| `CEL006` `REGEX_LITERAL` | Regex literal |
| `CEL007` `UNBOUND_IDENTIFIER` | Identifier not in scope (not context param, not `boundIdentifiers`, not a builtin) |
| `CEL008` `INVALID_ZONE_SHAPE` | Missing `export default expr(...)`, or block body doesn't end with `return` |
| `CEL009` `IN_OVER_ARRAY` | `val in [array literal]` |
| `CEL010` `STATIC_TYPE_MISMATCH` | `===` / `!==` between operands whose TS types share no values |
| `CEL999` `INTERNAL_UNHANDLED` | Compiler bug — unhandled AST node kind |

Demo-only:

| Code | Meaning |
|---|---|
| `DEMO001` | The playground snippet has no valid entry point (`export default expr(...)`) |

## Open design questions

- **Numeric type handling.** Tier 2 will need to decide: do we follow CEL's int/double split strictly (forcing `int(x)` / `double(x)` casts when operands don't match), or do we emit `double` for everything and accept the loss of CEL's integer arithmetic mode? Strict matches JS less faithfully but matches CEL more faithfully.
- **Timestamps & durations.** CEL has first-class `timestamp` and `duration` types. JS doesn't. We could introduce branded types in `@mike-north/celscript-core` (`Timestamp<Ctx>`, etc.) that lower to CEL casts. Not in scope until someone asks.
- **Custom function registration.** Some hosts register their own functions (e.g. `geo.distance(a, b)`). Currently every unknown call is a `CEL003`. We could let users declare custom signatures in a config so the compiler whitelists them. Open question whether that belongs in `@mike-north/celscript-core` or a separate config package.
