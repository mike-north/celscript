# Tier 1 implementation plan

Concrete, batched plan for the **remaining** Tier 1 work — purely syntactic features that don't require the type checker. Each batch is sized to land as a focused commit, with its own tests and a principles check against [principles.md](./principles.md).

Tier 1 already in (✅): primitive literals, template literals with interpolation, core operators, member access, `.length`, array macros, `.includes()`, string method lowerings (`.trim`/`.split`/`.replace`/etc.; Unicode case conversion rejected), arity- and type-constrained `Math.{min,max,abs,floor,ceil,round,trunc,sign,sqrt}`, type-only stripping (`as`/`<T>`/`satisfies`), `const` bindings, and all the explicit rejections.

What follows is everything in Tier 1 that's **not yet shipped**, ordered by smallest blast radius first so each batch can land independently.

---

## Ordering principle

Each batch is independent. Recommended order is by ascending risk:

1. **Batch A** — Numeric literal forms (~30 min) ✅ shipped
2. **Batch B** — `Math.*` expansion (~15 min) ✅ shipped
3. **Batch C** — String-method expansion (~30 min) ✅ shipped
4. **Batch D** — Type casts (`String`/`Number`/`Boolean` + explicit `int`/`double`/`uint`) ✅ shipped
5. **Batch E** — Array/map concatenation + `Array.isArray` (~45 min) ✅ shipped
6. **Batch F** — Static spread flattening (~45 min) ✅ shipped

Each batch is verified independently by the full test suite (`pnpm test` — currently 100 tests). No batch depends on a later batch.

---

## Batch A — Numeric literal forms ✅ shipped

### Scope

| TS source | Expected CEL |
|---|---|
| `0xFF` (hex) | `255` |
| `0o17` (octal) | `15` |
| `0b101` (binary) | `5` |
| `1_000_000` (separators) | `1000000` |
| `1e6` (exponent) | `1000000` (or pass through as `1e6` — CEL accepts both) |
| `0.5e-2` | `0.005` |

### Implementation

`ts.NumericLiteral.text` preserves the source spelling. Two options:
- **A1.** Always emit `node.text` and let CEL's parser handle the alternative bases. CEL's parser supports `0x`, `0o`, `0b` and exponents in newer implementations — but base support is uneven across cel-go vs cel-cpp vs cel-java.
- **A2 (recommended).** Normalize at compile time: parse the TS literal as a JS `Number` (or `BigInt` for hex/octal/binary), emit the decimal representation.

Choosing A2 because it's portable across CEL runtimes and removes ambiguity. Implementation in [`visit.ts`](../packages/compiler/src/visit.ts) `emit()`:

```ts
if (ts.isNumericLiteral(node)) {
  return normalizeNumericLiteral(node.text);
}
```

`normalizeNumericLiteral` strips `_` separators, then:
- Source matches `/^0[xX]/` → emit `parseInt(text.slice(2), 16).toString()`
- Source matches `/^0[oO]/` → emit `parseInt(text.slice(2), 8).toString()`
- Source matches `/^0[bB]/` → emit `parseInt(text.slice(2), 2).toString()`
- Otherwise (decimal or exponent) → emit the cleaned text as-is

### Tests

- `0xFF` → `255`
- `0xff` → `255` (lowercase)
- `0o17` → `15`
- `0b101` → `5`
- `1_000_000` → `1000000`
- `1e6` → `1e6` (or `1000000` — pick one, document)
- `0.5e-2` → reasonable float repr
- `BigInt` literal `1n` → reject (no `n` suffix in CEL — needs decision; default reject)

### Principles check

- **P1 (value equivalence):** ✅ — `0xFF` evaluates to `255` in both TS and CEL.
- **P2 (capability envelope):** ✅ — emits a plain integer/float literal.
- **P3 (broad TS support):** ✅ — accepting all four literal bases plus separators.
- **P4 (conceptual identity):** N/A (no rejection).

---

## Batch B — `Math.*` expansion

### Scope

Add to `MATH_METHOD_MAP` in [`visit.ts`](../packages/compiler/src/visit.ts):

| TS | CEL |
|---|---|
| `Math.sqrt(x)` | `math.sqrt(x)` |
| `Math.trunc(x)` | `math.trunc(double(x))` |
| `Math.pow(b, e)` | rejected — not in the portable math extension envelope |
| `Math.log(x)` | rejected — not in the portable math extension envelope |
| `Math.exp(x)` | rejected — not in the portable math extension envelope |

### Implementation

Single-line additions to `MATH_METHOD_MAP`, plus arity/type validation before lowering. The `Math.X` dispatch in `emitCall` already handles unknown methods with an actionable diagnostic.

### Tests

One typed `celOf("Math.sqrt(ctx.x)")` per new method, plus coverage that supported methods reject JS-only arity defaults, ignored extra arguments, and non-number coercion. The existing "rejects unsupported Math methods" test still passes for genuinely unsupported entries (`Math.tan`, etc.).

### Decision

Audit cel-go's `ext.Math()` to confirm which methods are reliably available. Items not in the cel-go math ext shouldn't ship in this batch — defer until we either confirm they're in cel-cpp/cel-java too, or accept the portability cost. Initial safe set shipped as `sqrt` and `trunc`; `pow`/`log`/`exp`/trig remain rejected.

### Principles check

- **P2 (envelope):** ✅ once the audit confirms each method is in the math extension.
- **P3:** ✅ — accepting the natural JS spelling.

---

## Batch C — String method expansion ✅ shipped

### Scope

Add to `STRING_METHOD_MAP`:

| TS | CEL | Status |
|---|---|---|
| `s.substring(start, end?)` | `s.substring(start, end?)` | identity |
| `s.slice(start, end?)` | `s.substring(start, end?)` | rename (JS `slice` ≈ CEL `substring`; reject negative indices in a separate diagnostic since CEL substring doesn't support them) |
| `s.charAt(i)` | `s.substring(i, i+1)` | rewrite (no direct CEL `charAt`) |
| `s.indexOf(sub)` | `s.indexOf(sub)` | identity, returns int |
| `s.lastIndexOf(sub)` | `s.lastIndexOf(sub)` | identity |

Reject (with redirect):
- `s.substr(start, length)` — deprecated in JS, redirect to `.substring(start, start + length)` or `.slice()`
- `s.repeat(n)` — defer to a follow-up batch unless cel-go strings ext confirms it (uncertain availability)
- `s.padStart/padEnd` — defer (uncertain availability)

### Implementation

Identity mappings are one-line additions to `STRING_METHOD_MAP`. The `charAt` rewrite needs a small special case in `emitCall` since it transforms args (`charAt(i)` → `substring(i, i+1)`).

### Risks

- `s.slice(-1)` (negative index for last char) is idiomatic in JS but CEL's `substring` doesn't support negatives. Solution: emit a diagnostic when the argument is a `NumericLiteral` with a `MinusToken` prefix. For computed negative indices we can't catch at compile time — they'll fail at CEL runtime.
- Empty-arg `s.substring()` defaults to start=0 in JS. Reject for safety; require explicit `0`.

### Principles check

- **P1:** ✅ for `substring`/`slice`/`indexOf` over non-negative integer args. The negative-index edge case is rejected per P4 (identity property "negative-index support" doesn't survive).
- **P3:** ✅ — accepting `slice` and `substring` as synonyms.

---

## Batch D — Type casts (`String` / `Number` / `Boolean`) ✅ shipped

### Scope

| TS | CEL |
|---|---|
| `String(x)` | `string(x)` for statically string/number/boolean operands |
| `Boolean(x)` | `bool(x)` for statically boolean operands |
| `Number(x)` | `double(x)` for statically number operands; static `Number(-0)` emits `-0.0` |

### Implementation

Add an identifier-call dispatch in `emitCall` alongside the existing builtin-call path. Detect `CallExpression` whose callee is `Identifier` named `String`, `Number`, or `Boolean`, require one argument, validate that the argument type has equivalent JS/CEL cast semantics, then route to the CEL cast.

```ts
const TYPE_CAST_MAP: Record<string, string> = {
  String: "string",
  Boolean: "bool",
  Number: "double",  // see decision
};
```

### Open design decision

**`Number(x)` → `int(x)` or `double(x)`?**

CEL has both. JS `Number(x)` returns a (float) `number`. Three options:

1. **Default to `double` (recommended for now)** — matches JS's "all numbers are doubles" model. Authors can write `int(x)` explicitly when they want integer narrowing.
2. **Default to `int`** — matches CEL's policy-typical use case but loses precision on fractional inputs.
3. **Wait for Tier 2** — disambiguate based on the argument's TS type. `Number(x)` where `x: string "42"` → `int`; where `x: string "3.14"` → `double`. Heavier.

Picking option 1 for statically number operands. Numeric strings and other coercion shapes are rejected; authors who want CEL runtime parsing should use the explicit CEL builtin (`int(x)` / `double(x)`).

**Sub-decision: expose `int(x)` and `double(x)` as TS-callable functions?**

Yes — extend [`@mike-north/celscript-core/builtins`](../packages/core/src/builtins.ts) with `int()`, `double()`, `uint()`, `bytes()` so users can write the explicit CEL cast from TS. The compiler whitelists them; they're TS-typed appropriately.

### Tests

- `String(ctx.n)` → `string(n)` when `n: number`
- `Boolean(ctx.flag)` → `bool(flag)` when `flag: boolean`
- `Number(ctx.n)` → `double(n)` when `n: number`
- `Number(ctx.s)`, `Boolean(ctx.s)`, and `String(ctx.items)` reject
- Explicit `int(ctx.s)` and `double(ctx.s)` work from the new builtins
- `String(ctx.s).trim()` composes correctly

### Principles check

- **P1:** ✅ for statically safe primitives (string/number/boolean for `String`, number for `Number`, boolean for `Boolean`).
- **P3:** ✅ — accepting both the JS-style `String(x)` and the CEL-style `string(x)` builtin.
- **P4:** ✅ — broad JS constructor coercion (`Number("1")`, `Boolean("false")`, `String(list)`) is rejected rather than silently remapped to different CEL cast semantics.

---

## Batch E — Array/map concatenation + `Array.isArray` ✅ shipped

### Scope

| TS | CEL | Status |
|---|---|---|
| `arr1 + arr2` | `arr1 + arr2` | already passes through; needs a test |
| `arr.concat(other, value)` | `arr + other + [value]` | requires static receiver/argument classification |
| `Object.assign(...)` | rejected | mutation identity has no CEL equivalent; use object spread |
| `Array.isArray(x)` | `type(x) == list` | dispatch on identifier-call `Array.isArray` |

### Implementation

- `arr.concat(other, value)` — classify the receiver and arguments. String concat requires string arguments. Array concat lowers array/tuple arguments as list concatenation and non-spreadable scalar arguments as singleton-list append.
- `Object.assign(...)` — reject every form. Even a throwaway first argument still uses a mutation-shaped JavaScript primitive; object spread is the accepted non-mutating form.
- `Array.isArray(x)` — namespaced call like `Math.X`.

### Risks

- Untyped `.concat()` receivers/arguments are rejected because JavaScript's runtime string coercion and array flattening require different CEL lowerings.
- `Object.assign(target, src)` and `Object.assign({}, src)` are both rejected by principle 4 since mutation-shaped JavaScript identity is not preserved.

### Tests

- `ctx.a + ctx.b` for two lists → identity passthrough
- `ctx.a.concat(ctx.b)` where both are typed lists → `a + b`
- `ctx.a.concat(ctx.value)` where `value` is a typed scalar → `a + [value]`
- `Object.assign({}, ctx.a, ctx.b)` → rejected
- `Object.assign(ctx.target, ctx.src)` → rejected (mutation)
- `Array.isArray(ctx.x)` → `type(x) == list`

### Principles check

- **P1:** ✅ — CEL `+` on lists and maps has matching semantics when concat shapes are static.
- **P3:** ✅ — accepting both `arr1 + arr2` and `.concat()` for statically known list concatenation/append shapes.
- **P4:** ✅ — `Object.assign(...)` correctly rejected.

---

## Batch F — Static spread flattening ✅ shipped

### Scope

Only the case where every spread operand is itself a literal array. Other shapes fall through to the existing "unsupported syntax" path.

| TS | CEL |
|---|---|
| `[1, ...[2, 3], 4]` | `[1, 2, 3, 4]` |
| `[...[1, 2]]` | `[1, 2]` |
| `[1, ...ctx.arr, 2]` | could lower to `[1] + arr + [2]` — see decision |

### Implementation

In `emit()` for `ArrayLiteralExpression`, walk elements:
- Regular element → emit as-is
- `SpreadElement` where `expression` is itself `ArrayLiteralExpression` → recursively flatten
- `SpreadElement` over a variable → either reject (conservative) or emit list concat (`[before] + var + [after]`)

### Open decision

Should `[a, ...ctx.arr, b]` lower to `[a] + ctx.arr + [b]`? Pros: matches the natural JS pattern and uses CEL list concat which is well-defined. Cons: more complex emitter, slight perf cost (constructs the intermediate single-element arrays).

Recommend **support it** — the lowering is principled (P1: same semantic), well-bounded, and a common pattern.

### Tests

- `[1, ...[2, 3], 4]` → `[1, 2, 3, 4]`
- `[...[1, 2]]` → `[1, 2]`
- `[1, ...ctx.arr]` → `[1] + arr`
- `[...ctx.arr, 99]` → `arr + [99]`
- `[1, ...ctx.arr, 2]` → `[1] + arr + [2]`
- Reject object spread `{...obj}` (out of scope; principle 4 — CEL has map `+` but JS spread has its own copy semantics)

### Principles check

- **P1:** ✅ — concatenation has matching semantics.
- **P3:** ✅ — accepting both literal-flatten and runtime-concat forms.

---

## Verification per batch

After each batch:

```bash
pnpm --filter @mike-north/celscript-compiler test    # local quick check
pnpm test                                  # full sweep
```

Each batch should leave **all** existing tests green. The compiler test file ([`packages/compiler/src/compile.test.ts`](../packages/compiler/src/compile.test.ts)) is the conformance suite — adding `describe`/`it` blocks in the right section per batch.

---

## What this plan deliberately doesn't include

These belong in Tier 2 or Tier 3, not in the Tier 1 extension:

- **`.includes()` substring on strings** — needs type info to disambiguate from array membership (Tier 2)
- **`a?.b`, `a ?? b`** — semantic rewrites; need careful null-handling logic (Tier 3, prerequisite for replacing the rejected `x!`)
- **`for…of` / `for…in` lift** — pattern detection over block bodies (Tier 3)
- **IIFE → `cel.bind` lift** — pattern detection over call expressions (Tier 3)
- **`.indexOf(x) !== -1` → `.includes(x)` autofix** — needs type info to verify receiver shape (Tier 2)

When Tier 1 is fully shipped, the compiler will have a clean line: anything beyond it genuinely needs either a type checker or pattern-based semantic rewriting, and Tier 2 / Tier 3 can be planned with the same batched-and-tested approach.

---

## After Tier 1 ships

Update [language-roadmap.md](./language-roadmap.md) to move the Tier 1 batch entries from the "Shippable next" column into the ✅ section. The "Won't support" table stays as-is — none of the Tier 1 work changes the rejection set, except that Batch D adds explicit `int(x)`/`double(x)` casts which authors can reach for when they want CEL's narrower numeric types.
