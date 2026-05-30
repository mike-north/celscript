# Numeric `int` / `double` discipline — design

**Date:** 2026-05-29
**Status:** Proposed (for review)
**Tracks:** [#7 Numeric `int` / `double` discipline at the JS↔CEL seam](https://github.com/mike-north/celscript/issues/7)

## Problem

TypeScript has one numeric type — `number`, an IEEE-754 binary64 double. CEL has three — `int` (int64), `uint` (uint64), and `double` (IEEE-754 binary64). There is **no decimal or bigint type in CEL** (verified against cel-go v0.28.1: the scalar numerics are exactly `IntType`, `UintType`, `DoubleType`).

celscript today is permissive: integer literals emit as CEL `int` (`1` → `1`), decimal literals as CEL `double`, and `number` fields pass through with whatever runtime type the host supplies. That leaks two hazards, both verified against the cel-go overload table:

1. **Mixed arithmetic is a runtime error, not a wrong number.** CEL has `add_int64`, `add_double`, `add_uint64` but **no `add_int64_double`**. So `double + int` (e.g. a `double` field plus the literal `1` emitted as CEL `int`) raises *no such overload* at evaluation time. `%` is worse: there is **no double modulo overload at all**.
2. **Integer division truncates.** `1 / 2` emits as CEL `int` division → `0`, while JS computes `0.5`.

Comparison and equality are *not* hazards: cel-go has heterogeneous overloads (`less_int64_double`, `less_double_int64`, …) and cross-numeric equality (`1 == 1.0` → `true`), and celscript evaluates via `env.Parse` (no static type-check), so mixed-numeric comparison/equality just works at runtime.

## Decision: one-world, double-domain model

**Every `number` is a CEL `double`.** This is both the pragmatic choice and the only coherent one — `double` is the only fractional numeric CEL has.

Consequences, all decided:

1. **Computation is double-domain.** All arithmetic (`+ - * /`) happens in CEL `double`. `/` is always real division, so `1 / 2` → `0.5`. The canonical `int`-division bug does not need solving — it disappears.
2. **Double arithmetic is bit-identical JS↔CEL.** Both are IEEE-754 binary64, so `a + b`, `a * b`, `a / b` produce identical bits at every magnitude, including past 2^53 and at `Infinity`. There is **no arithmetic divergence** in this model — the float carve-out granted by the project goal is not even exercised.
3. **`int64` is a boundary concept, never an arithmetic mode.** A value becomes an integer only through an explicit, author-visible coercion (`int(x)` / `uint(x)`, rounding `HALF_UP`), typically as a final step. celscript never performs integer-truncating arithmetic on the author's behalf.
4. **Host contract:** `number` Context fields are supplied to the CEL evaluator as `double`. This lets emitted CEL stay clean (no defensive casts). A host field that is genuinely a large exact `int64` (a Snowflake/DB ID, a nanosecond timestamp) must **not** be typed `number` — see *Ranges & limitations*.

We explicitly reject the alternatives: **Path B** (reject ambiguous int/double seams, force casts everywhere — heavy author burden, major migration) and a **two-world `Int64` brand** (exact int-domain arithmetic — reintroduces an overflow-divergence class and leaks CEL internals into Context types). Both are recorded as out of scope below.

## Lowering rules

### Literals

A **decimal** literal (`1.5`) always emits as CEL `double`. An **integer-valued** numeric literal `N` emits per position:

| Position of the integer-valued literal `N` | Emission | Example |
|---|---|---|
| Direct operand of a comparison/equality operator (`<` `<=` `>` `>=` `===` `!==`) | CEL `int` | `ctx.age >= 18` → `age >= 18` |
| **Int-required slot** (CEL's overload there takes `int`) | CEL `int` | `arr[0]` → `arr[0]` |
| Everything else — arithmetic operand, list/array element, object value, `const` initializer, ternary branch, non-int function/macro argument, template interpolation, standalone | CEL `double` | `ctx.price + 1` → `price + 1.0`; `[1, 2, 3]` → `[1.0, 2.0, 3.0]` |

The **int-required slots** are, exhaustively: a list index (`arr[N]`); a bitwise operand or shift count (`& | ^ << >>` and the `~` operand); the `%` operands (Task 3); the `int()` / `uint()` argument; and the integer arguments of the CEL strings extension — `.substring`/`.slice`/`.charAt` indices, the `.indexOf`/`.lastIndexOf` offset, and the `.split` limit. CEL declares `int` overloads for all of these, so emitting a `double` there is a *no-such-overload runtime error*, not just noise.

**Negation is transparent for classification.** A unary `+`/`-` wrapping a literal does not change whether the literal is `int` or `double` in its position — `arr[-1]` (rejected for other reasons) and `x << -1` classify the inner literal exactly as the bare literal would. The parent-walk skips unary `+`/`-` along with parens / `as` / `satisfies` / `!`.

This is **option B** (decided): keep the natural `int` form only where the literal is *consumed in place* by a heterogeneous-safe operator (or genuinely required to be `int`); emit `double` everywhere a literal could otherwise *flow* into arithmetic.

**Why it's safe.** CEL's only numeric hazard is `int + double` (and `%`) in *arithmetic* — comparison/equality are heterogeneous-safe at runtime. A literal that is a direct comparison/equality operand produces a `bool` and never flows anywhere, so leaving it `int` cannot reach an arithmetic site. A literal in any position from which it *could* flow (bound to a `const`, an element of a list that may be indexed, an arithmetic operand) defaults to `double`, closing the hazard. The check is purely **local** — inspect the literal's immediate parent node — not a flow analysis.

**Mixed expressions resolve per-literal.** In `ctx.x * 2 >= 10`, the `2` is an arithmetic operand → `double`, and the `10` is a comparison operand → `int`: `x * 2.0 >= 10` (the `double >= int` comparison is heterogeneous-safe). Each literal is classified by its own parent.

This needs **excellent test coverage** — see *Testing strategy* for the required position matrix.

### Operators

| TS | CEL | Notes |
|---|---|---|
| `a + b`, `a - b`, `a * b`, `a / b` | identical, double-domain | operands are `double` (fields by contract, literals by emission). `/` is real division. |
| `a % b` on `number` operands | **reject** (`CEL001 DISALLOWED_SYNTAX`) | CEL has no double modulo and JS `%` is float remainder. Message: "integer modulo requires `int(...)` operands — note it truncates." |
| `a % b` where both operands are statically integer (int-valued literals or `int()`-coerced) | `<a> % <b>` (`mod_int64`) | `5 % 2` → `5 % 2` (= 1, matches JS). |
| `a < b`, `<=`, `>`, `>=`, `===`, `!==` | identical | heterogeneous-safe at runtime; literals follow the literal rule above. |

### Coercion to `int64`: `int(x)` / `uint(x)`

`int` / `uint` (whitelisted celscript builtins) coerce a `double` to `int64` / `uint64`, **rounding `HALF_UP`** (nearest; ties away from zero) — lowered to `int(math.round(<x>))` / `uint(math.round(<x>))`. This is friendlier than CEL's native truncating `int()` and matches the lay expectation that "convert to integer" rounds.

Rules:

- **Rounding mode is `HALF_UP` only, for now.** A configurable rounding-mode argument (the Java-style `RoundingMode` vocabulary — `DOWN`/`FLOOR`/`CEILING`/`HALF_UP`/`UP`/`HALF_DOWN`/`HALF_EVEN`/`UNNECESSARY`) is **deferred** and tracked in [#106](https://github.com/mike-north/celscript/issues/106). The initial release ships `HALF_UP` with no mode parameter.
- **CEL `math.round` is `HALF_UP`** (half away from zero), which differs from JS `Math.round` (half toward +∞) on negative ties. An author who specifically wants JS tie semantics composes `int(Math.round(x))` — `Math.round` keeps its faithful JS lowering, so the two tools stay distinct.
- **Integer-valued operands are unaffected:** `math.round` of an integer is itself, and integer-valued *literals* in int-required slots emit directly as int via the literal rule (skipping the `math.round` wrapper) — `int(5)` → `5`.
- `uint` behaves identically, additionally rejecting statically-negative operands (existing behavior).
- Overflow (`|x| ≥ 2^63`) still throws at the `int(...)` cast — see *Ranges & limitations*.

### List indexing

`index_list` is `(list, int) -> A`, so a list index must be `int`.

- **Integer-valued literal index** → emitted as CEL `int` (smart detection). `arr[0]`, `tuple[1]` compile unchanged.
- **Dynamic / non-integer index** → **require explicit `arr[int(ctx.n)]`**. `arr[ctx.n]` (n is `double`) is rejected (`CEL001`), consistent with "`int64` is always an explicit step." This is a behavior change (`arr[n]` compiles today); dynamic list indices are rare in policy code. (Note: `int()` here rounds `HALF_UP`; an author wanting a different rounding for an index computes it explicitly until #106 lands.)

(String indexing and numeric map keys are already rejected — PRs #92, #95 — and are unaffected.)

## Ranges & limitations

Double-domain arithmetic is exact JS↔CEL everywhere; the **only** cliff is the `int(...)` boundary.

| Magnitude | `int64` | `double` | Behavior at the seam |
|---|---|---|---|
| `\|x\| ≤ 2^53` | exact | exact | Fully safe. `number` ↔ `int64` lossless. |
| `2^53 < \|x\| < 2^63` | exact | gaps | **Documented limitation.** A `number` here is already an approximate double (JS rounds such literals on read); exact integers in this band are unsupported. |
| `\|x\| ≥ 2^63` | overflow | finite | `int(x)` → CEL runtime **throw** (overflow). |

Enforcement:

- **`≥ 2^63`:** runtime throw is the backstop. **New ESLint rule** (working name `no-unsafe-int-coercion`) flags a static literal `≥ 2^63` (or `< -2^63`) handed directly to `int(...)`, surfacing the inevitable throw at lint time. (Out-of-int64-range bare integer literals are already rejected by the compiler.)
- **`2^53 < x < 2^63`:** documented as an intentional limitation; not a hard compile error in general (a runtime `double` can be anything), though integer literals in this band are already normalized to their rounded double by existing literal handling.

### Documented escape hatches (not built; tracked future-work)

Both limitations have the same shape of "way out": bind a utility set into the CEL world.

- **Exact large integers (`bigint`):** represent the value as a **string carrying a leading type-tag sigil** (e.g. `"#9223372036854775808"` is unambiguously a bigint, not the text `"9223372036854775808"`), with a bound function set (`bigintAdd`, `bigintCompare`, …) that parses, operates exactly, and re-tags. Keeps exact integer math inside a *bound-utilities extension* (P2-compatible) rather than a new CEL core type.
- **Exact decimals:** the same tagged-string approach with a decimal utility set.

Both are recorded alongside the limitations in `docs/js-cel-divergences.md`, with new tracking issues, and are explicitly *not* being built now.

## Surface changes

- **`@mike-north/celscript-core`:** no `int` / `uint` signature change for the initial release (the configurable `hint` parameter is deferred to #106). `Number(x)` → `double(x)` mapping is unchanged (consistent with `number = double`).
- **Compiler (`packages/compiler`):** literal-emission rule; `/` already passes through (now always double via operand emission); `%` rejection; `int`/`uint` HALF_UP-rounding lowering (`int(math.round(x))`); dynamic-list-index rejection. Diagnostics reuse `CEL001 DISALLOWED_SYNTAX` with targeted messages and a `helpUri` into the divergences doc (consistent with recent work); no new diagnostic code is required (Path B's `CEL014` is not used).
- **ESLint plugin:** new `no-unsafe-int-coercion` rule (literal `≥ 2^63` → `int(...)`).
- **Docs:** `spec/10-subset.md`, `spec/20-lowering.md` (numeric section), `docs/supported-features.md`, `docs/js-cel-divergences.md` (the `> 2^53` / decimal limitations + escape hatches), `docs/ecma262-coverage.md`.

## Migration & versioning

Behavior changes that affect already-compiling snippets:

- `1 / 2` and similar integer-literal divisions change result from `0` to `0.5` (**bug fix** — restores P1).
- Arithmetic with integer literals re-emits with double literals (`x + 1` → `x + 1.0`). Under option B, comparison/equality literals keep their natural form (`age >= 18` is unchanged), so churn is contained to arithmetic/collection/binding positions.
- `%` on `number` operands and dynamic list indices now require explicit `int(...)`.
- `int(x)` / `uint(x)` now **round `HALF_UP`** (lower to `int(math.round(x))`) instead of CEL's native truncation toward zero. Authors who relied on truncation must compose `int(math.floor(...))` (or wait for #106's `DOWN` mode).

This is a **minor** bump framed as correctness (the prior behavior was a P1 violation), with the changes called out in the changeset.

## Out of scope (recorded, not chosen)

- **Path B** (compile-time rejection of mixed int/double seams + mandatory casts).
- **Two-world `Int64` brand** for exact int-domain arithmetic inside zones.
- **Building** the bigint / decimal bound-utility extensions (documented escape hatches only).
- **Configurable `int()`/`uint()` rounding modes** (the Java-style `RoundingMode` vocabulary) — shipping `HALF_UP` only; the rest is tracked in [#106](https://github.com/mike-north/celscript/issues/106).

## Testing strategy

Excellent coverage of literal emission (option B) is a first-class requirement, because the rule is per-position and a miss is a runtime CEL error, not just a wrong value.

- **Literal-emission position matrix** — one assertion per position, both an integer-valued and (where applicable) a decimal literal:
  - comparison operands (`>=`, `>`, `<`, `<=`) → `int`: `ctx.age >= 18` → `age >= 18`
  - equality operands (`===`, `!==`) → `int`: `ctx.n === 0` → `n == 0`
  - arithmetic operands (`+`, `-`, `*`, `/`) → `double`: `ctx.price + 1` → `price + 1.0`; `1 / 2` → `1.0 / 2.0`
  - list/array element → `double`: `[1, 2, 3]` → `[1.0, 2.0, 3.0]`
  - object value, ternary branch, function/macro argument, template interpolation, standalone return → `double`
  - `const` initializer → `double`, **and** a flow test: `const n = 5; return ctx.price + n;` → `n` is `double`, no mixed-arithmetic error
  - int-required slots → `int`: `arr[0]`; bitwise operand; `int(5)`
  - **mixed expression** → per-literal: `ctx.x * 2 >= 10` → `x * 2.0 >= 10`
  - nested arithmetic in a comparison: `(ctx.a + 1) > 5` → `(a + 1.0) > 5`
- Per-operator lowering: `/` → real division; `%` accept (statically-int operands) / reject (`number`); `int`/`uint` HALF_UP rounding → `int(math.round(x))`; dynamic-index rejection.
- `int(x)` HALF_UP behavior: `int(2.5)` → `3`, `int(2.4)` → `2`, `int(-2.5)` → `-3` (via `int(math.round(x))`); integer literal `int(5)` → `5` (no `math.round` wrapper).
- Negative tests: `%` on `number` rejected; dynamic list index rejected; `≥ 2^63` literal handling.
- **Runtime equivalence (UAT against a real CEL evaluator):** for a representative set, evaluate both the TS source and the compiled CEL and assert equal values — especially the mixed-numeric cases (`double >= int`, `double == int`) that rely on CEL's heterogeneous comparison/equality, to prove the emitted CEL doesn't error and matches JS.
- ESLint: `no-unsafe-int-coercion` valid/invalid cases.
- Spec-reference comment at the top of the numeric test block linking this doc.
