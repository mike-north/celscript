# JavaScript ↔ CEL divergences (inherent limitations)

celscript compiles a subset of TypeScript to [Google CEL](https://github.com/google/cel-spec). Its first principle is **value equivalence** ([P1](../spec/00-principles.md#p1--value-equivalence)): the TypeScript you write inside a `cel()` / `expr()` zone must evaluate to the **same value** as the CEL it compiles to, for every input.

Some JavaScript constructs **cannot** preserve that guarantee, because JavaScript and CEL define the operation differently at a level the compiler cannot bridge. Rather than emit CEL that silently computes a different answer, celscript **rejects these forms at compile time** with a targeted diagnostic.

This page documents the divergences that are **inherent** — they are *permanent* parts of the language gap, not features waiting to be built. (For rejections that *may* relax in the future — `int`/`double` discipline, etc. — see [`spec/90-future-work.md`](../spec/90-future-work.md), which links the tracking issues.)

> **String UTF-16 indexing is no longer a permanent rejection.** As of the string base tier (Phase 2), `.length`, `substring`, `slice`, `charAt`, `indexOf`, and `lastIndexOf` lower to base CEL when the operand is statically guaranteed BMP/ASCII — via a `BmpString` / `AsciiString` field type or the `assumeStringDomain` compile option. Without a domain assertion these forms still reject (`PACK_REQUIRED`, `CEL023`). See [`docs/supported-features.md`](./supported-features.md#string-domain-assertions-bmpstring--asciistring--assumestringdomain) for the full rules.

> **String relational ordering and ASCII case/trim are no longer permanent rejections (Phase 2b).** `<`/`<=`/`>`/`>=` on strings now lower to CEL when **both** operands are statically BMP or ASCII — for BMP, UTF-16 code-unit order equals Unicode code-point order. `toLowerCase`/`toUpperCase`/`trim` now lower to `lowerAscii`/`upperAscii`/`trim` under a **stricter ASCII** assertion (`AsciiString` or `assumeStringDomain: "ascii"`); a BMP assertion is insufficient because JS does full-Unicode case mapping and whitespace trimming. Without the required assertion these forms reject with `PACK_REQUIRED` (`CEL023`). Non-ASCII Unicode case-fold remains deferred. See [`docs/supported-features.md`](./supported-features.md) for examples.

## How you'll encounter these

You don't have to memorize this page. Every divergence below is caught for you:

- **In your editor (TypeScript):** the [celscript TS server plugin](../packages/ts-plugin) surfaces each as a red squiggle (`[CEL0xx] …`), with a `See <url>` link back to the relevant section here.
- **In lint/CI:** the [`@mike-north/celscript-eslint-plugin`](../packages/eslint-plugin) `valid-cel-expression` rule reports the same diagnostic, also with the doc link.
- **At compile time:** `compile(...)` returns the diagnostic in its `diagnostics` array (with a `helpUri` pointing here).

The diagnostics for the forms below all carry that `helpUri`, so the squiggle links straight to the matching heading.

---

## Loose equality

```ts
ctx.role == "admin"; // ❌ CEL002 LOOSE_EQUALITY
```

**Why they disagree.** JavaScript `==` / `!=` apply *abstract* equality, coercing operand types first — `"5" == 5` is `true`, `null == undefined` is `true`, `0 == ""` is `true`. CEL has no coercing-equality operator; its `==` requires matching types. Lowering `==` to CEL `==` would change the result whenever JavaScript's coercion would have fired.

**Write instead.** Use strict equality `===` / `!==`, which lower to CEL `==` / `!=` with matching semantics:

```ts
ctx.role === "admin"; // ✅ → role == "admin"
```

The ESLint plugin's `celscript/no-loose-equality` rule auto-fixes `==` → `===` and `!=` → `!==` inside a zone (`eslint --fix`, or the editor quick-fix).

---

## Reference vs structural equality

```ts
ctx.a === ctx.b;            // ❌ CEL001 — a, b are objects/arrays/tuples/maps
ctx.items.includes(ctx.x); // ❌ CEL001 — x is an object/array/tuple/map
```

**Why they disagree.** JavaScript `===` (and `Array.prototype.includes`, via SameValueZero) compares objects, arrays, and maps by **reference identity** — two distinct values are unequal even if structurally identical, so `{a:1} === {a:1}` is `false`. CEL has no concept of reference identity; its `==` (and `in`) compares by **structure**, so the equivalent CEL `{a:1} == {a:1}` is `true`. The two disagree for any pair of distinct references.

This applies to `===`, `!==`, and `.includes()` whenever an operand's static type is an object, array, tuple, or map (or a union containing one).

> Branded `Timestamp` / `Duration` / `Bytes` values are **not** affected — their runtime representation is a string, so they compare by value in both languages.

**Write instead.** Compare a specific primitive projection rather than whole values:

```ts
ctx.a.id === ctx.b.id;                       // ✅ compare an identifying field
ctx.items.some((x) => x.id === ctx.x.id);    // ✅ membership by a primitive key
```

---

## Statically disjoint equality

```ts
ctx.n === "admin"; // ❌ CEL010 STATIC_TYPE_MISMATCH — n: number
```

**Why they disagree.** When TypeScript proves the two operands share no values (here `number` vs the string `"admin"`), JavaScript `===` simply returns `false` (and `!==` returns `true`) without error. CEL `==` between mismatched types is a **runtime error**, not `false`. So the JavaScript expression evaluates to a boolean while the compiled CEL fails — never equivalent. celscript surfaces this as a compile-time bug rather than emitting failing CEL.

**Write instead.** This almost always indicates a real bug (comparing the wrong fields, or a stale type). Compare values that *can* be equal:

```ts
ctx.role === "admin"; // ✅ role is string-typed, so overlap exists
```

---

## Map keys are not coerced

```ts
ctx.config[0];      // ❌ CEL001 — config: Record<string, T>
ctx.config[ctx.i]; // ❌ CEL001 — i: number
```

**Why they disagree.** JavaScript coerces every property key through [`ToPropertyKey`](https://tc39.es/ecma262/#sec-topropertykey): `config[0]` actually looks up `config["0"]`, and `config[true]` looks up `config["true"]`. CEL map indexing performs **no** coercion — `map[int]` against a map whose keys are strings is a **runtime error**. So `config[0]` returns a value in JavaScript but fails in CEL.

This applies when the receiver is a statically string-keyed map (`Record<string, T>`, `{ [k: string]: T }`) and the index is a statically-known non-string type. (Opaque `any` / `unknown` indexes are left alone, and arrays/tuples — which are genuinely numeric-indexed — are unaffected.)

**Write instead.** Use a statically string-typed key:

```ts
ctx.config["0"];          // ✅ string-literal key
ctx.config[ctx.key];      // ✅ key is string-typed
ctx.config[String(ctx.i)]; // ✅ String(...) of a static string/number/boolean
```

---

## `in` over arrays

```ts
"admin" in ctx.roles; // ❌ CEL009 IN_OVER_ARRAY — roles: string[]
```

**Why they disagree.** JavaScript `in` checks **index-property** membership on the left operand's string key: `"foo" in ["foo"]` is `false` (because `"foo"` is not an index like `"0"`), and `"0" in ["foo"]` is `true`. CEL `in` checks **value membership** in the list. The two compute different booleans, so the lowering can't preserve the value.

**Write instead.** Use `.includes()` for value membership; keep `in` for object/map key-presence checks:

```ts
ctx.roles.includes("admin"); // ✅ → "admin" in roles  (value membership)
"role" in ctx.user;           // ✅ object key-presence (lowers to has(user.role))
```

---

## Runtime-only operators

```ts
typeof ctx.x;          // ❌ CEL001 (standalone)
ctx.x instanceof Foo;  // ❌ CEL001
delete ctx.obj.field;  // ❌ CEL001
void ctx.x;            // ❌ CEL001
new Date();            // ❌ CEL001
```

**Why they disagree.** These operators depend on a JavaScript **runtime** that CEL doesn't have:

- `typeof` / `instanceof` inspect the runtime type tag / prototype chain — CEL values have neither. (The one supported form, `typeof x === "string" | "number" | "boolean"`, is *lifted* to CEL `type(x) == …`; everything else is rejected.)
- `delete` mutates an object; CEL expressions are side-effect free.
- `void` evaluates and discards its operand to produce `undefined`, which CEL has no value for.
- `new X(...)` constructs an object instance; CEL has no object construction.

There is no CEL form that preserves these, so they are permanently rejected.

**Write instead.** Compare against the value you expect, or restructure as data:

```ts
ctx.x === "expected";   // instead of typeof / instanceof checks
ctx.action === "read";  // instead of inspecting runtime classes
```

---

## Residual divergences (accepted, but watch the runtime edge cases)

Everything above is **rejected** at compile time. The two cases below are **accepted** — they lower to CEL and are equivalent for almost all inputs — but they have a rare runtime edge case that the compiler *cannot detect statically* (the divergent value can only arrive at evaluation time). Rejecting the common, safe form would be disproportionate, so celscript lowers them and documents the edge here. Both involve special IEEE-754 float values (`NaN`, `-0`) that **cannot be expressed in JSON**, so they only occur when the host injects such a value directly into the evaluation context.

### `NaN` membership in `Array.prototype.includes`

```ts
ctx.items.includes(ctx.n); // items: number[], n: number
//                          → n in items
```

**The edge case.** JavaScript `Array.prototype.includes` uses *SameValueZero*, under which `NaN` is considered equal to itself — so `[NaN].includes(NaN)` is `true`. CEL's `in` uses standard equality (IEEE-754), under which `NaN != NaN` — so `NaN in [NaN]` is `false`. The two disagree **only** when a `NaN` is present on both sides.

**Write instead** (if a `NaN` could appear and you need JS semantics): compare with strict equality, which agrees in both languages (`NaN === NaN` is `false` in JS and CEL alike):

```ts
ctx.items.some((x) => x === ctx.n); // agrees with CEL for every input, including NaN
```

### Signed-zero in `Math.sign` / `Math.min` / `Math.max`

```ts
Math.sign(ctx.x);          // → math.sign(x)
Math.min(ctx.a, ctx.b);    // → math.least(a, b)
```

**The edge case.** JavaScript distinguishes `-0` from `0`: `Math.sign(-0)` is `-0`, and `Math.min(-0, 0)` is `-0`. CEL's `math.sign` / `math.least` / `math.greatest` normalize the sign of zero, returning `0`. A *static* `-0` literal in these positions is already rejected; the residual case is a `-0` that arrives as a runtime context value, which can't be detected at compile time.

There is no rewrite that recovers the `-0` distinction in CEL — if your policy depends on the sign of zero, compute it at the host boundary before entering the zone.

---

## Related

- [`spec/00-principles.md`](../spec/00-principles.md) — the value-equivalence principle (P1) these rejections enforce.
- [`spec/10-subset.md`](../spec/10-subset.md) — the normative accept/reject rules.
- [`docs/supported-features.md`](./supported-features.md) — the catalog of what *is* supported.
- [`spec/90-future-work.md`](../spec/90-future-work.md) — rejections that may relax later (`int`/`double` discipline, etc.), with tracking-issue links. The divergences on *this* page are not on that list — they are inherent.
- [`docs/supported-features.md § String domain assertions`](./supported-features.md#string-domain-assertions-bmpstring--asciistring--assumestringdomain) — the BMP/ASCII path that unlocks UTF-16-indexed string ops under a domain assertion.
