# Value-equivalence gap sweep (2026-05-31)

Findings from a 5-investigator parallel sweep for TS→CEL constructs that **compile (no diagnostic) but evaluate to a different value** than the JavaScript reference — P1 violations that are NOT currently rejected. Rejected forms are safe and excluded. The deliberately-deferred #89 (UTF-16 string indexing) and #98 (Unicode trim/case) rejected cases are excluded.

"JS side" of P1 = the `@mike-north/celscript-core` reference implementation used by `expr.eval(ctx)`. "CEL side" = the compiled CEL evaluated by cel-go.

## P0 — regression shipped in #107 (urgent)

### G0. Core `int()`/`uint()` truncate but compiled CEL rounds HALF_UP
- **Where:** `packages/core/src/builtins.ts` `int()` = `Math.trunc(Number(v))`, `uint()` = `Math.max(0, Math.trunc(...))`.
- **Compiler emits:** `int(math.round(x))` / `uint(math.round(x))` (HALF_UP, ties away from zero) — shipped in PR #107.
- **Divergence:** `int(2.5)` → JS `2`, CEL `3`. `int(-2.5)` → JS `-2`, CEL `-3` (CEL `math.round` is half *away from zero*, not JS `Math.round`'s half-toward-+∞).
- **Fix:** Update core `int()`/`uint()` to round half-away-from-zero to match `math.round`, then the integer value. Add core tests. (Note: cannot use JS `Math.round` directly — it rounds half toward +∞; use sign-aware rounding.)
- **Confidence:** Certain. Core was out of scope of the #107 plan and was missed.

## P1 — clear active bugs, clear faithful fix

### G1. `for-in` / `in` over union-with-array-branch and nullable receivers
- **G1a `for-in` union+array:** `for (const k in ctx.data)` where `data: string[] | Record<string,boolean>` → emits `data.exists(k, …)` over **values**; JS yields index **strings**. Guard uses `isArrayType(union)` → false, so it slips. Repro: `data=["a","b"]`, body `k==="0"` → JS `true`, CEL `false`.
- **G1b `for-in` nullable:** `Record<string,T> | null` → `m.exists(...)`; JS `for-in` over `null` is a no-op (well-defined), CEL `.exists` on null **errors**.
- **G1c `in` union+array:** `"0" in ctx.data` (`string[]|Record`) → `"0" in data`; JS checks index property (`true`), CEL checks value membership (`false`). Guard `typeHasKnownListSemantics` uses `every` over unions → misses.
- **Fix:** union-aware `typeHasArrayBranchType` (any branch array/tuple → reject for-in + `in`); null-branch detection for for-in receiver → reject with guidance.
- **Confidence:** Confirmed (probes). `visit.ts` ~3799 (for-in), ~1028 (`in`).

### G2. Dynamic `number` args to string index methods not wrapped in `int()`
- `s.substring(ctx.n)`, `s.charAt(ctx.n)`, `s.indexOf(sub, ctx.n)`, `s.lastIndexOf(sub, ctx.n)`, `s.split(sep, ctx.limit)` with `n: number` → emits e.g. `s.indexOf("x", n)`; CEL overloads require `int`, `number`→`double` → **runtime error: no such overload**.
- **Fix:** exact analog of the shipped dynamic-list-index guard (#107 Task 5) — require these positions to be `int(...)`-wrapped (reject bare dynamic `number`, allow `int(...)`/static int literal).
- **Confidence:** Confirmed via cel-go. `validateStringIndexArgument`.

### G3. `int()`/`uint()`-typed operand in arithmetic with a `double`
- `int(ctx.x) + 1` → `int(math.round(x)) + 1.0` (literal forced to double in arith slot) → CEL **no `add_int64_double` overload** → error. `int(ctx.x) + ctx.y` (y double) likewise.
- **Fix:** when one arithmetic (`+`,`-`,`*`) operand is statically int-typed (`int()`/`uint()` call), emit an integer-literal sibling as **int** (so `int(x)+1` → `int(math.round(x)) + 1`, valid, and value-equivalent once G0 fixes the JS side); reject when the sibling is a non-integer `double` (field/expr) — no faithful CEL form.
- **Confidence:** Confirmed. `numericLiteralKeepsIntForm` / arithmetic emission.

### G4. Template-literal interpolation of `null`
- `` `v: ${ctx.val}` `` where `val: null` → `"v: " + string(val)`; CEL has **no `string(null)` overload** → error; JS → `"v: null"`.
- **Fix:** emit literal `"null"` for null-typed interpolation (or `val == null ? "null" : string(val)` for `T|null`).
- **Confidence:** Confirmed via cel-go.

## P1 — clear divergence, reject is the faithful resolution

### G5. `String(number)` / template `${number}` formatting divergence
- `String(ctx.n)` / `` `${ctx.n}` `` → `string(n)`. JS `Number::toString` (ECMA-262) vs Go `strconv.FormatFloat(_, 'g', -1, 64)` diverge: `1e20`→`"100000000000000000000"` vs `"1e+20"`; `1e-7`→`"1e-7"` vs `"1e-07"`; `1000000`→`"1000000"` vs `"1e+06"`; `2^53` expanded vs scientific; `-0`→`"0"` vs `"-0"`; `Infinity`→`"Infinity"` vs `"+Inf"`.
- The code comment at `visit.ts:~2933` wrongly asserts `string()`==`String()` for `double`. True for int/bool/string/null only.
- **Fix:** reject `String(x)` and template interpolation when `x` is statically `number`/`double` and not integer-valued; allow `String(int(x))` and integer-valued literals. Correct the comment.
- **Confidence:** Triple-confirmed (string, numeric, eq investigators) via node + cel-go.

### G6. `indexOf("", n)` / `lastIndexOf("", n)` empty-search offset clamping
- JS clamps empty-search offset to length (`"hello".indexOf("",10)` → `5`); cel-go returns offset unclamped (`10`).
- **Fix:** reject static empty-search-string `indexOf`/`lastIndexOf` with an offset (analog to split empty-separator reject).
- **Confidence:** Confirmed via cel-go. Lower severity (unusual form).

### G7. `String(-0)` static literal
- `String(-0)` → `string(-0.0)`; JS `"0"`, CEL `"-0"`. (Subsumed by G5's dynamic case; the static literal is independently guardable like the existing `Number(-0)` special-case.)

## Document-as-residual (no static detection possible; consistent with existing -0 carve-outs)

### R1. `Array.includes(number)` NaN divergence
- `arr.includes(ctx.n)` on `number[]` → `n in items`. JS `includes` uses SameValueZero (`NaN`≡`NaN` → membership `true`); CEL `in` uses IEEE (`NaN`≠`NaN` → `false`). Diverges only when a runtime NaN is present (NaN cannot arrive via JSON). Rejecting all `.includes(number[])` is disproportionate; document as residual + recommend `.some(x => x === v)` (which agrees in both). Matches the existing treatment of runtime `-0` in `Math.min/max`.

### R2. Runtime `-0` in `Math.sign` / `Math.min` / `Math.max`
- Already an acknowledged residual (static `-0` rejected; runtime `-0` undetectable). `Math.sign(-0)`→JS `-0`, CEL `0.0`; `Math.min(-0,0)`→JS `-0`, CEL `0.0`. No new action beyond ensuring it's documented.

## Decisions (default, P1-consistent — surfaced for redirection)

- G0–G4, G6, G7: **fix** (reject the unfaithful form, or correct the lowering). 
- G5: **reject** dynamic non-integer `number` in `String()`/template interpolation (faithful; matches the project's reject-the-unfaithful-form philosophy).
- R1, R2: **document as residual divergences** in `docs/js-cel-divergences.md` (cannot be statically detected; rejecting common forms is disproportionate). Optional later: ESLint nudges.
