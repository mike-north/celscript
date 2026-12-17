# celscript spec § 10 — Properties of the subset

This document defines, normatively, which TypeScript forms a conforming implementation MUST accept and which it MUST reject. It is the answer to "is *this* TypeScript a valid celscript snippet?"

The lowering each accepted form produces is specified separately in [`20-lowering.md`](./20-lowering.md). The principles each decision traces to are in [`00-principles.md`](./00-principles.md). The ECMA-262-aligned cross-reference table lives in [`docs/ecma262-coverage.md`](../docs/ecma262-coverage.md).

## Entry-point shape

Every conforming snippet MUST be a single TypeScript module with:

1. An `import { expr } from "@mike-north/celscript-core";` statement.
2. A `Context` type — either an `export type Context = {…}` declaration or an inline parameter type — describing the data the expression evaluates against.
3. A default export of the form `export default expr<Context>((ctx) => BODY);` (or `expr<Context, Result>(…)`, see [Declared result type](#declared-result-type)) where `BODY` is either a concise-arrow expression or a block-bodied arrow whose shape matches one of the [body shapes](#body-shapes) below.

The default-export shape is the **only** entry point the implementation MUST recognize. A snippet whose default export is not an `expr(...)` call MUST emit `CEL008 INVALID_ZONE_SHAPE`.

```ts
import { expr } from "@mike-north/celscript-core";

export type Context = { user: { role: string } };

export default expr<Context>((ctx) => ctx.user.role === "admin");
```

### Body shapes

A body MAY be one of these shapes (all are equally normative):

| Shape | Example |
|---|---|
| Concise arrow expression | `(ctx) => ctx.user.role === "admin"` |
| Block ending in `return EXPR;` | `(ctx) => { return ctx.user.role === "admin"; }` |
| Block with leading const decls + trailing return | `(ctx) => { const isAdmin = ctx.user.role === "admin"; return isAdmin; }` |
| Block with leading const decls + trailing `switch` whose every case `return`s | `(ctx) => { switch (ctx.role) { case "admin": return true; default: return false; } }` |
| Block with leading const decls + `for-of`/`for-in` loop + trailing `return BOOL;` | see [Loop macro lift](#loop-macro-lift) |

Any other block shape MUST emit `CEL008 INVALID_ZONE_SHAPE`. Specifically, the implementation MUST NOT accept:

- A block with no `return` statement.
- A block with multiple `return` statements outside the recognized macro-lift shapes.
- A block containing statements other than `const`-decls, a recognized loop, a `switch`, or the trailing return.
- A `return;` without an expression (P1: every snippet must evaluate to a value).

### Declared result type

A snippet MAY declare the type of the value it evaluates to, in either of two places:

| Form | Example |
|---|---|
| Second type argument of `expr` | `expr<Context, boolean>((ctx) => ctx.user.role === "admin")` |
| Return annotation on the arrow | `expr<Context>((ctx): boolean => ctx.user.role === "admin")` |

The second type argument defaults to `unknown`, so `expr<Context>(…)` keeps its current meaning. The type argument is the form embedders should prefer: it also types the `Expression<Context, Result>` value, so `.eval(ctx)` returns `Result` instead of `unknown`. TypeScript has no partial type-argument inference, so a snippet that names `Context` MUST also name `Result` to get a typed result; it is never inferred from the body.

The declared type is a compile-time contract only. It changes no emitted CEL (see [`20-lowering.md` § Declared result type](./20-lowering.md#declared-result-type)).

When a result type is declared, the implementation MUST check every value the body can return against it: the concise body, or each `return` expression of a block body (including every `switch` arm and every return of a loop lift; returns inside nested callbacks and IIFEs are not the snippet's returns). A returned expression whose type is not assignable to the declared type MUST emit `CEL025 RESULT_TYPE_MISMATCH` and suppress CEL output. When both forms are present, each is checked.

Assignability follows TypeScript, with two exceptions that follow CEL instead (P1), because TypeScript types the branded values (see [Time and bytes](#time-and-bytes)) as strings or numbers:

- A returned `Timestamp`, `Duration` or `Bytes` value satisfies the declared type only if that type admits the brand. `ctx.t` with `t: Timestamp` does not satisfy `string`, although TypeScript accepts it: CEL evaluates it to a timestamp, not a string.
- Branded arithmetic, which TypeScript types as `string` (`+`) or `number` (`-`), checks by the value CEL evaluates. `Timestamp - Timestamp` and `Duration ± Duration` check as `Duration`, `Timestamp ± Duration` as `Timestamp`, and `Bytes + Bytes` as `Bytes` (see [Time and bytes](#time-and-bytes)). This applies through parentheses, through the arms of `?:`, and through a `const` with no type annotation (`const x = t1 - t2; return x;` checks as `Duration`). It does not reach into a `celFn` helper or an IIFE, whose result is checked by its TypeScript type.

TypeScript itself still rejects branded arithmetic against a branded declared type (`TS2322`; `-` on branded values is already `TS2362`), so the editor shows an error that celscript does not. To satisfy both, assert the brand: `expr<Context, Timestamp>((ctx) => (ctx.t + ctx.d) as Timestamp)` compiles to `(t + d)`.

A declared result type that does not resolve (an undeclared or misspelled name) MUST emit `CEL025`: otherwise TypeScript treats it as `any` and the check silently passes everything.

Rationale. Before this rule, return annotations were erased and never checked (P5: TypeScript's own `TS2322` was not surfaced, because the compiler forwards only property-access errors as `CEL022`). A declared type that the compiler silently ignores is a weaker guarantee than TypeScript gives the same code, so P5 requires checking it. The compiler checks it itself, instead of forwarding `TS2322`, so that the branded-arithmetic exception above holds.

A declared `number` result does not distinguish CEL `int` from `double`: `xs.length` evaluates to a CEL `int` and `ctx.price` to a `double`, and both satisfy `number`. Declaring an integer result is out of scope (see [`90-future-work.md`](./90-future-work.md)).

## Supported forms

A conforming implementation MUST accept every form in this section. Each row links to its lowering in [`20-lowering.md`](./20-lowering.md).

### 10.1 Literals

| Form | Status | Notes |
|---|---|---|
| Decimal numeric `42`, `3.14` | Supported when finite and CEL-range-safe | integer-looking literals that normalize outside CEL's signed 64-bit range are rejected |
| Hex / octal / binary numeric `0xFF` / `0o17` / `0b101` | Supported when finite and CEL-range-safe | normalized to decimal at compile time; integer-looking results outside CEL's signed 64-bit range are rejected |
| Numeric separators `1_000_000` | Supported | underscores stripped |
| Exponent `1e6`, `0.5e-2` | Supported | TS pre-normalizes to expanded decimal |
| BigInt `1n` | **Inherently rejected** — P4 | CEL `int` is signed 64-bit, no arbitrary-precision; use `int("…")` |
| String literal (single or double quoted) | Supported | re-emitted with double quotes |
| String/template text containing a **lone UTF-16 surrogate** (`"a\uD800b"`) | **Inherently rejected** — P4, emits `CEL001` | JS strings are UTF-16 code-unit sequences, so a lone surrogate is a legal JS value; CEL strings are Unicode code-point sequences and cannot represent it (cel-go rejects the escape with "invalid unicode code point" at parse time). Applies to plain string literals, template literal text parts, object-literal keys, and `switch` case labels. Paired surrogates (full astral code points, e.g. emoji) remain supported. |
| Template literal without interpolation | Supported | emitted as a plain string literal |
| Template literal with interpolation `` `head${x}tail` `` | Supported with limitation | every interpolation operand MUST be type-`string`/`boolean`/`null` or `any`/`unknown`, OR a statically integer-valued `number` (integer-valued literal, or `int()`/`uint()`-wrapped). `undefined`/`void`, list, or map operands MUST emit `CEL005 TEMPLATE_INTERPOLATION` (P5 + P1). A dynamic `number`/`double` operand (not statically integer-valued) MUST reject with `CEL005 TEMPLATE_INTERPOLATION` (G5 — JS `Number::toString` and CEL `string(double)` diverge; wrap in `int(...)` if integer semantics suffice). `null`-typed or `T\|null` interpolation operands are accepted: a statically `null`-typed slot emits the literal `"null"` and a `T\|null` slot emits `(v == null ? "null" : string(v))` — avoiding a CEL runtime error from `string(null)` while matching JS `String(null)` → `"null"`. |
| Tagged template `` tag`…` `` | **Inherently rejected** — P4 | user-defined tag function at runtime has no CEL form |
| Regex literal `/foo/g` | **Inherently rejected** — P4, emits `CEL006` | use `matches(s, "foo")` |
| Boolean / null literals | Supported | identity passthrough |
| Array literal `[…]` | Supported | spread elements supported (see § 10.3) |
| Object literal `{…}` | Supported | keys quoted on emit; spread properties supported (see § 10.3); non-computed `__proto__` keys are rejected because JS gives them special object-literal semantics that CEL map entries cannot preserve |

### 10.2 Operators

| Family | Supported forms | Rejected forms (and replacement) |
|---|---|---|
| Strict equality | `===`, `!==` | `==`, `!=` → `CEL002 LOOSE_EQUALITY`, use `===`/`!==`; direct `null` comparisons on optional-chain results (e.g. `a?.b === null`) → `DISALLOWED_SYNTAX` because JS short-circuits to `undefined` while portable CEL lowering uses `null` |
| Comparison | `<`, `<=`, `>`, `>=` where both operands are in the same statically known CEL-orderable family: number, branded `Timestamp` / `Duration` / `Bytes`, or **string where both operands are statically BMP/ASCII** (a `BmpString`/`AsciiString` field or `assumeStringDomain`; lowers to base CEL and records a `string-domain` precondition) | mixed string/number/boolean/brand comparisons → `DISALLOWED_SYNTAX`; **statically string operands without a domain assertion on both sides** → `PACK_REQUIRED` (`CEL023`) — JavaScript orders strings by UTF-16 code unit while CEL orders by Unicode code point (they diverge for supplementary-plane characters); for BMP operands the two orders are identical, hence the domain-assertion gate |
| Arithmetic | `+`, `-`, `*` where non-branded operands are statically numeric or opaque; `/` where operands are statically numeric or opaque — `/` is **real (double) division**: `1 / 2` → `0.5`, consistent with JS; binary `+` as string concat only when both operands are statically string-like; documented branded timestamp/duration/bytes pairs. `%` where **both** operands are statically integer-valued (integer-valued literals or `int()`/`uint()`-coerced values) — emits as CEL `mod_int64`. `int(x)` / `uint(x)` coerce `double` → `int64` / `uint64` rounding **HALF_UP** (nearest, ties away from zero), lowered to `int(math.round(x))` / `uint(math.round(x))` — except for string-parse args and integer-producing args (`Math.floor/ceil/round/trunc/sign`, integer-valued literals in int-required positions) which pass through without a redundant `math.round` wrapper. **Int-domain operands in `+`/`-`/`*`:** when one operand is statically int-typed (an `int()`/`uint()` call or an int-domain sub-expression), an integer-literal sibling MUST emit as CEL `int` so that both sides use matching int overloads — e.g. `int(x) + 1` lowers to `int(math.round(x)) + 1` (not `+ 1.0`). Mixing an int-domain operand with a non-integer-valued `double` (a plain `number` field or expression) MUST reject with `DISALLOWED_SYNTAX` because CEL has no `add_int64_double` overload. `/` always coerces int-domain operands via `double(...)` before dividing so that real division is preserved — e.g. `int(x) / 2` → `double(int(math.round(x))) / 2.0`. | `**` → `DISALLOWED_SYNTAX` (no portable `math.pow`); `%` where either operand is not statically integer-valued → `DISALLOWED_SYNTAX` (CEL has no `double` modulo overload); statically non-numeric operands to numeric arithmetic, binary `+` with string/brand coercion, or `/`/`%` with a statically zero divisor → `DISALLOWED_SYNTAX`; `+`/`-`/`*` with one int-domain operand and one non-integer-valued `double` operand → `DISALLOWED_SYNTAX` (no mixed int/double overload in CEL) |
| Logical | `&&`, `\|\|`, `!` where every operand is statically boolean | non-boolean, `any`, or `unknown` operands → `DISALLOWED_SYNTAX` because JavaScript truthiness and operand-returning semantics have no CEL boolean-operator equivalent; `??` and `?.` are accepted but as separate features — see § 10.5 |
| Membership | `in` over object/map with a statically string-typed or opaque key (where the key is a string literal and the receiver has the field statically declared, this MUST lift to `has(obj.field)` per P5) | `in` over array literals or statically typed arrays → `CEL009 IN_OVER_ARRAY`, use `.includes(x)`; `in` over a receiver whose type has any array branch (including a union with an array branch, e.g. `string[] \| Record<string,boolean>`) → `CEL009 IN_OVER_ARRAY` (JS checks index-property presence while CEL checks value membership); statically non-string object/map keys → `DISALLOWED_SYNTAX` because JavaScript property-key coercion is not CEL map membership |
| Conditional | ternary `?:` with a statically boolean condition and compatible branch result families | non-boolean, `any`, or `unknown` conditions and statically incompatible branch result families (for example `number : string`) → `DISALLOWED_SYNTAX`; rewrite the condition to boolean and both branches to return the same CEL value family |
| Bitwise | `&`, `\|`, `^`, `<<`, `>>`, unary `~` | static fractional or out-of-signed-32-bit operands, static `<<` results outside signed 32-bit range, static negative `>>` operands, and static shift counts outside `0..31`, → `DISALLOWED_SYNTAX` (JS 32-bit coercion/masking has no CEL equivalent); `>>>` → `DISALLOWED_SYNTAX` (JS uint32 coercion/result range cannot be preserved; use `>>` only when the operand is already a non-negative signed-32-bit int) |
| Unary | boolean/opaque `!`, numeric unary `+` (lowered as a no-op), numeric unary `-`, `~` | unary `+` unless the operand is statically numeric → `DISALLOWED_SYNTAX` (CEL has no unary `+` operator); unary `-` on statically non-numeric operands → `DISALLOWED_SYNTAX` (JS numeric coercion has no CEL equivalent); `typeof`, `delete`, `void`, `++`, `--`, `instanceof`, `new`, all assignment operators → `DISALLOWED_SYNTAX` |
| Comma `a, b` | **Inherently rejected** — sequencing implies side effects; use a `const` declaration to sequence intermediate values |

### 10.3 Member access and structures

| Form | Status | Notes |
|---|---|---|
| Property access `obj.field` | Supported | passes through |
| Element access `obj[i]` | Supported with constraints | passes through for list and map receivers; statically absent or optional tuple slots MUST reject because JavaScript reads `undefined` but CEL list indexing can fail. **Integer-valued literal list index** emits as CEL `int` (int-required slot rule) — `arr[0]` compiles unchanged. **Dynamic list index** (`arr[ctx.n]` where `n` is a `number` / `double`) MUST reject with `CEL001 DISALLOWED_SYNTAX` — CEL `index_list` is `(list, int)` and there is no `(list, double)` overload; use `arr[int(ctx.n)]` (`int()` rounds HALF_UP). `Math.floor(x)` does **not** qualify as a dynamic int index (it returns a CEL `double`). Element access on a statically string-like receiver MUST reject because CEL has no `<string>[<int>]` overload — JavaScript indexes a string by UTF-16 code unit while CEL's `_[_]` operator is defined only for lists and maps; use `.charAt(i)` from the CEL strings extension. Element access on a statically string-key map receiver (e.g. `Record<string, T>` or `{[k: string]: T}`) MUST reject when the index is statically a *known* non-string type (numeric, boolean, etc.); opaque `any` / `unknown` indexes are allowed and keep the untyped lowering. JavaScript coerces property keys through `ToPropertyKey` (`record[0]` looks up `record["0"]`) but CEL `map[int]` against a string-keyed map errors at evaluation time. Use a statically string-typed key (`record["0"]`, or `record[String(i)]` when `i` is statically string/number/boolean) instead. |
| `.length` on array / tuple / list-like values | Supported | rewrites to `size(x)` |
| `.length` on a statically string-like value with a domain assertion | Supported — `size(<S>)` | the operand is statically `BmpString` / `AsciiString` (from `@mike-north/celscript-core`), or a plain `string` under `assumeStringDomain: "bmp" \| "ascii"`. Records a `string-domain` precondition. See [§ 10.4](#104-method-calls). Domain assertions take precedence over pack-based lowering. |
| `.length` on a plain `string` with the `advanced-strings` pack enabled | Supported — `strings16.length(s)` | lowers to the `strings16.length` host function (UTF-16 code-unit count, matching JavaScript) when `compile(src, { packs: ["advanced-strings"] })` is used. No domain assertion required. The compiled zone records `advanced-strings` in `requiredPacks`; the CEL host must register `strings16.length`. Domain assertions take precedence — if both are active, the domain-assertion path fires and lowers to `size()`. This is the first pack requiring host registration; see [§ 10.8](#108-extension-packs). Partially addresses [#89](https://github.com/mike-north/celscript/issues/89). |
| `.length` on a statically string-like value **without** a domain assertion **and without the `advanced-strings` pack** | **Rejected** — `PACK_REQUIRED` (`CEL023`) | JavaScript counts UTF-16 code units, but CEL `size(string)` counts Unicode code points. Either assert the domain via `BmpString`/`AsciiString` or `assumeStringDomain`, or enable the `advanced-strings` pack. |
| `Object.keys(m).length` | Supported (P3 pattern lift) | `m` must be statically map/object-shaped or opaque; rewrites to `size(m)` |
| `Object.keys(m).{some,every,includes}(…)` | Supported (P3 pattern lift) | `m` must be statically map/object-shaped or opaque; `.some` / `.every` rewrite to `m.{exists,all}(k, …)` and their predicate callbacks must return statically boolean or opaque values; `.includes(k)` rewrites to `k in m` when `k` is statically string-typed or opaque |
| `Object.keys(m)` standalone | **Rejected** — no CEL primitive | emits `CEL003 NON_WHITELISTED_CALL` with hint at the supported idioms above |
| `Object.values`, `Object.entries`, `Object.assign`, `Object.hasOwn`, `Object.fromEntries`, … | **Rejected** | no faithful CEL primitive; `Object.assign` redirects to spread |
| Array spread `[…, ...arr, …]` | Supported when the spread expression is a list/tuple/readonly array or opaque | literal-of-literal spread is statically flattened; variable spread emits `+`-concatenation. Typed non-list iterables such as `string` are rejected because CEL list `+` cannot preserve their spread semantics. |
| Object spread `{ …, ...obj, … }` | Supported when the spread expression is map/object-shaped or opaque | same flattening; variable spread emits map `+`-merge. Typed arrays are rejected because JS spreads them into numeric object keys, not map merge operands. |
| Spread in call args `f(...args)` | **Rejected** — no variadic call form in CEL |

### 10.4 Method calls

| Receiver | Supported methods |
|---|---|
| String (typed) | `.split`, `.replace`, `.startsWith`, `.endsWith`, `.contains`, `.matches`, `.includes` (type-aware dispatch — routes to `s.contains(sub)` for string receivers when `sub` is statically string-typed or opaque), `.concat` (with statically string arguments) | (boolean / structural methods — no domain assertion required) |
| String with a BMP **or** ASCII domain assertion (`BmpString` / `AsciiString` field, or `assumeStringDomain: "bmp" \| "ascii"`) | `.substring`, `.charAt`, `.indexOf`, `.lastIndexOf`, `.slice` (non-negative indices), plus `.length` → `size()` | index-exposing methods; require a BMP or ASCII domain assertion (see below). Structural rejections (reversed bounds, negative indices, etc.) still apply. |
| String with an **ASCII** domain assertion (`AsciiString` field, or `assumeStringDomain: "ascii"`) | `.toLowerCase()` → `lowerAscii()`, `.toUpperCase()` → `upperAscii()`, `.trim()` → `trim()` | ASCII case/trim methods: require the **stricter** ASCII assertion — a BMP assertion is insufficient because JS does full-Unicode case mapping and `unicode.IsSpace` trimming. Extra arguments reject with `DISALLOWED_SYNTAX`. Records a `string-domain` precondition. |
| Array | `.some`, `.every`, `.filter`, `.map`, `.includes`, `.concat` (with statically classifiable receiver/arguments), `Array.isArray` (namespaced) |
| `Math.X` namespace | `.min`, `.max`, `.abs`, `.floor`, `.ceil`, `.round`, `.trunc`, `.sign`, `.sqrt` with statically number-typed arguments; `.min`/`.max` require one or more arguments, and the other supported methods require exactly one argument. `Math.abs(-9223372036854775808)` is rejected because CEL `math.abs()` overflows on the signed int64 minimum. `Math.sign(-0)` is rejected because JavaScript preserves negative zero while CEL `math.sign()` does not distinguish zero signs. |
| Type-cast constructors | `String(x)` for statically string, boolean, or **integer-valued** operands (integer-valued literal or `int()`/`uint()`-wrapped); `Number(x)` for statically number operands, `Boolean(x)` for statically boolean operands. `String(x)` where `x` is a dynamic `number` / `double` (including any plain `number` field or expression that is not statically integer-valued) is REJECTED — JavaScript `Number::toString` and CEL `string(double)` / Go `strconv.FormatFloat` differ for large/small/scientific/`-0`/`Infinity` values. Wrap in `int(...)` to get the CEL-equivalent decimal integer string. |
| Explicit CEL casts | `int(x)`, `double(x)`, `uint(x)` (whitelisted from `@mike-north/celscript-core/builtins`) |

| Receiver-method combination | Why rejected |
|---|---|
| Array `.forEach`, `.find`, `.findIndex`, `.reduce`, `.reduceRight`, `.flat`, `.flatMap`, `.sort`, `.reverse`, `.join`, `Array.from`, `Array.of` | `CEL004 UNSUPPORTED_ARRAY_METHOD` — no CEL macro/primitive captures the semantics |
| Array macro callbacks with extra, rest, defaulted, destructured parameters, or statically non-boolean predicate results | `CEL001 DISALLOWED_SYNTAX` or `CEL019 DESTRUCTURE_IN_MACRO_CALLBACK` — CEL macros bind exactly one element value and predicate macros require boolean predicates |
| String methods on statically non-string receivers | `CEL004 UNSUPPORTED_ARRAY_METHOD` — JavaScript objects can define methods with these names, but CEL string methods only apply to strings |
| String `.toLowerCase()`, `.toUpperCase()` without an ASCII domain assertion | `PACK_REQUIRED` (`CEL023`) — JavaScript applies full-Unicode case mapping; CEL's `lowerAscii` / `upperAscii` match JS only for ASCII-only operands. Assert `AsciiString` or `assumeStringDomain: "ascii"` to unlock. A BMP assertion is insufficient. |
| String `.toLowerCase()`, `.toUpperCase()` with an ASCII domain assertion but extra arguments (arity > 0) | `CEL001 DISALLOWED_SYNTAX` — zero-argument arity required; extra arguments are always rejected regardless of domain assertion. |
| String `.trim()` without an ASCII domain assertion | `PACK_REQUIRED` (`CEL023`) — JavaScript trims the ECMA-262 WhiteSpace + LineTerminator set; the CEL strings extension `trim()` trims Go's `unicode.IsSpace` set; they agree only for ASCII whitespace. Assert `AsciiString` or `assumeStringDomain: "ascii"` to unlock. A BMP assertion is insufficient. |
| String `.trim()` with an ASCII domain assertion but extra arguments (arity > 0) | `CEL001 DISALLOWED_SYNTAX` — zero-argument arity required. |
| String `.startsWith()`, `.endsWith()`, `.contains()`, `.matches()` method forms without exactly one statically string-typed or opaque argument; function forms without exactly two statically string-typed or opaque arguments | `CEL001 DISALLOWED_SYNTAX` — JavaScript defaults/coerces or overloads arguments, while CEL requires string arguments |
| String `.includes(sub)` where `sub` is statically non-string | `CEL001 DISALLOWED_SYNTAX` — JavaScript coerces the search value to string, while CEL `.contains()` requires a string argument |
| Array `.includes(value)` where `value` is statically an object, array, tuple, or map (or a union with any such branch) | `CEL001 DISALLOWED_SYNTAX` — JavaScript `Array.prototype.includes` uses SameValueZero (reference identity for non-primitives), while the CEL lowering `<value> in <arr>` compares by structural equality. The two diverge for any pair of distinct references; compare a primitive projection (`arr.some(x => x.id === value.id)`) instead. Branded `Timestamp` / `Duration` / `Bytes` values are unaffected because their runtime representation is a string. |
| `.concat()` on a receiver that is not statically string or array; string `.concat()` with non-string/opaque arguments; array `.concat()` arguments that are neither statically array/tuple nor statically non-spreadable scalar | `CEL001 DISALLOWED_SYNTAX` — JavaScript string concat coerces, and array concat conditionally flattens arrays but appends scalars; CEL needs a single static lowering |
| `String(x)` where `x` is a dynamic `number` / `double` (not an integer-valued literal and not wrapped in `int(...)` / `uint(...)`) | `CEL001 DISALLOWED_SYNTAX` — JavaScript `Number::toString` (ECMA-262 `Number::toString` algorithm) and CEL `string(double)` / Go `strconv.FormatFloat` diverge for large/small/scientific-notation numbers, `Infinity`, and `-0`. Use `String(int(x))` if integer semantics suffice — `string(int)` matches JS decimal formatting. |
| `Number(x)`, or `Boolean(x)` where `x` is outside the statically safe operand set listed above | `CEL001 DISALLOWED_SYNTAX` — JavaScript constructor casts perform broad coercion, while CEL casts are typed runtime conversions |
| String `.substr` | `CEL001 DISALLOWED_SYNTAX` — deprecated in JS, redirect to `.substring` or `.slice` |
| String `.substring()`, `.slice()`, `.charAt()` on a plain `string` without a domain assertion | `PACK_REQUIRED` (`CEL023`) — JavaScript indexes these methods by UTF-16 code unit while CEL indexes by Unicode code point; they diverge for astral characters. Assert the domain via a `BmpString` / `AsciiString` field type or the `assumeStringDomain` compile option. These methods are **not** pack-enabled — they return a substring, which on astral text can be a lone surrogate (no valid CEL string representation; lone-surrogate wall); they remain BMP/ASCII-domain-only. |
| String `.indexOf()`, `.lastIndexOf()` on a plain `string` without a domain assertion **and** without the `advanced-strings` pack | `PACK_REQUIRED` (`CEL023`) — JavaScript indexes by UTF-16 code unit while CEL indexes by Unicode code point; they diverge for astral characters. Unlock by asserting a BMP/ASCII domain (lowers to base CEL method, records a `string-domain` precondition) **or** by enabling the `advanced-strings` pack (lowers to `strings16.indexOf` / `strings16.lastIndexOf` with UTF-16 semantics on arbitrary text). With a domain assertion active, the pack path is bypassed. |
| String `.substring()` with no start index, extra arguments, a statically negative/fractional bound, statically reversed bounds, or string literal bounds that exceed the receiver length or cross an astral-code-point boundary | `CEL001 DISALLOWED_SYNTAX` — JavaScript defaults/clamps/coerces/ignores/swaps bounds and indexes UTF-16 code units, while CEL requires explicit ordered non-negative character bounds |
| String `.substring()`, `.slice()`, `.charAt()` with a dynamic (non-literal) `number` argument that is not wrapped in `int(...)` | `CEL001 DISALLOWED_SYNTAX` — CEL strings-extension overloads for index/bound arguments require `int`; a bare `number`/`double` (e.g. `ctx.n: number`) has no matching overload. Wrap in `int(ctx.n)`. `uint(...)` is NOT accepted in string index positions (CEL string functions have `int`-only overloads, unlike list indexing) |
| String `.charAt()` with no index, extra arguments, a statically negative/fractional index, or a string literal index at/outside the receiver length or at an astral code point | `CEL001 DISALLOWED_SYNTAX` — JavaScript defaults to `0`, ignores extras, coerces fractions, returns `""`, or returns UTF-16 code units, while CEL requires exactly one valid character index |
| String `.indexOf()` / `.lastIndexOf()` with no search string, extra arguments, or a statically negative/fractional offset | `CEL001 DISALLOWED_SYNTAX` — JavaScript defaults/coerces/clamps offsets, while CEL requires an explicit search string and integer non-negative offset |
| String `.indexOf(P, F)` / `.lastIndexOf(P, F)` with a dynamic (non-literal) `number` offset that is not wrapped in `int(...)` | `CEL001 DISALLOWED_SYNTAX` — same int-only overload requirement; wrap in `int(ctx.offset)` |
| String `.indexOf("", F)` / `.lastIndexOf("", F)` where the search string is a static empty-string literal and an offset `F` is provided, **without the `advanced-strings` pack** | `CEL001 DISALLOWED_SYNTAX` — JavaScript clamps the offset to the string length when searching for `""` (e.g. `"hello".indexOf("",10)` → `5`), while base CEL returns the unclamped offset (`10`). Static empty-search without an offset continues to be accepted (both JS and CEL return `0` / `0`). **With the `advanced-strings` pack**, `strings16.indexOf` / `strings16.lastIndexOf` clamp the offset exactly as JS does, so this form is accepted and lowers normally. |
| String `.split()` without a statically known non-empty string-literal separator, with extra arguments, or with any explicit limit other than literal `0` | `CEL001 DISALLOWED_SYNTAX` — JavaScript defaults/coerces/ignores arguments, applies `ToUint32` to limits, truncates positive limits, and splits `""` by UTF-16 code units, while CEL uses different limit/Unicode semantics |
| String `.replace()` without exactly two arguments, with a statically non-string search argument, or without a statically safe replacement literal | `CEL001 DISALLOWED_SYNTAX` — JavaScript coerces missing/non-string arguments, ignores extras, and expands `$` replacement tokens, while CEL requires string arguments, treats replacements literally, and treats a third argument as a replacement limit |
| String `.slice()` with no start index, extra arguments, statically negative/fractional index, statically reversed bounds, or string literal bounds that exceed the receiver length or cross an astral-code-point boundary | `CEL001 DISALLOWED_SYNTAX` — JavaScript defaults/coerces/ignores/clamps arguments and indexes UTF-16 code units, but CEL `substring` requires explicit ordered non-negative character indices |
| `Object.keys(m).includes(k)` with a statically non-string key | `CEL001 DISALLOWED_SYNTAX` — JavaScript `Object.keys()` returns string keys, while CEL `k in m` tests the key value without string coercion |
| `Object.keys(x).{length,some,every,includes}` where `x` is statically an array/tuple/string receiver | `CEL001 DISALLOWED_SYNTAX` — JavaScript enumerates string property names such as `"0"`, while the CEL lift would operate on list values, string contents, or map keys directly |
| `Object.keys(m).filter(p)` / `Object.keys(m).map(p)` | `CEL003 NON_WHITELISTED_CALL` — JavaScript returns an ordered key array, but CEL map-key iteration order is not stable, so list-valued outputs would not be equivalent |
| Supported `Math.X` calls with invalid arity or non-number/opaque arguments | `CEL001 DISALLOWED_SYNTAX` — JavaScript supplies infinity sentinels, ignores extra arguments, or coerces operands with `ToNumber`, while CEL math functions require explicit numeric operands |
| Multi-argument `Math.min` / `Math.max` with a static `-0` operand | `CEL001 DISALLOWED_SYNTAX` — JavaScript has signed-zero tie-breaking rules for `min`/`max`; CEL comparison macros do not preserve all tied-zero cases |
| `Math.abs(-9223372036854775808)` (including parenthesized or type-only wrapped forms) | `CEL001 DISALLOWED_SYNTAX` — JavaScript returns a finite `Number`, but CEL `math.abs()` returns an overflow error for the signed int64 minimum |
| `Math.sign(-0)` (including parenthesized or type-only wrapped forms) | `CEL001 DISALLOWED_SYNTAX` — JavaScript returns `-0`, but CEL `math.sign()` returns zero without preserving the sign |
| `Math.pow`, `Math.log`, `Math.exp`, trig functions | `CEL003 NON_WHITELISTED_CALL` — not in the math extension envelope (P2) |

### 10.5 Pattern lifts

Forms where the implementation MUST detect an idiomatic TypeScript pattern and lower it to a different CEL shape than a literal translation would produce. Each entry's lowering is in [`20-lowering.md`](./20-lowering.md).

| Form | Status |
|---|---|
| Optional chaining `a?.b`, `a?.[i]`, chains | Supported (P3 + P5), except direct strict `null` comparisons — see [Optional chain limitations](#optional-chain-limitations) |
| Nullish coalescing `a ?? d` | Supported |
| Optional object field reads | Supported at comparison and `??` sites when the receiver is addressable by CEL `has()` or map membership. Every declared optional step in a fused chain needs its own presence guard. A read whose flow-narrowed type excludes `undefined` after a declared optional type included it is a plain read: TypeScript has proved presence, and CEL `&&`/ternary short-circuiting preserves that proof. A bare read that can still be absent (including an optional-chain result) and an optional top-level field MUST reject with `CEL001`. A top-level variable has no presence-test expression. |
| Optional chain + `??` seam (`a?.b ?? d`) | Supported (fused — see [`20-lowering.md`](./20-lowering.md)) |
| Optional call `a?.()` | **Rejected** — celscript does not allow arbitrary calls; no shape to short-circuit |
| `((p1, p2, …) => body)(a1, a2, …)` (IIFE) | Supported with limitations (no rest params, no defaults; object/array destructuring is accepted on parameters per [§ Destructuring bindings](#destructuring-bindings)) |
| Destructuring bindings (`const { a, b } = obj;`, `const [a, b] = arr;`) | Supported with limitations — see [Destructuring bindings](#destructuring-bindings) |
| `for (const X of/in iter) { if (cond) return <bool>; } return <opposite>;` | Supported with limitations — see [Loop macro lift](#loop-macro-lift) |
| `switch (DISCR) { case <lit>: return <expr>; …; default: return …; }` | Supported with limitations — see [Switch lift](#switch-lift) |
| `switch (true) { case <bool-expr>: return <expr>; …; default: return …; }` | Supported with limitations — same shape, predicate labels instead of literals |
| `typeof x === "T"` / `"T" === typeof x` | Supported for `T ∈ {string, boolean, number}`; rejected for `T ∈ {object, undefined, function, symbol, bigint}` with redirect |
| User-defined helpers via `celFn(...)` | Supported — see [§ celFn helpers](#celfn-helpers). Calls to non-`celFn` external functions emit `NON_CELFN_HELPER` (`CEL011`). |

### 10.6 Type-only annotations

| Form | Status |
|---|---|
| Type annotations `x: T`, parameter types | Supported — erased at emit |
| Return type of the snippet (`expr<Ctx, R>` or `(ctx): R =>`) | Supported — checked against the body (`CEL025`), then erased. See [Declared result type](#declared-result-type) |
| `x as T`, legacy `<T>x` | Supported — erased |
| `x satisfies T` | Supported — erased |
| `x!` (non-null assertion) | **Inherently rejected** — P4 (see [`00-principles.md`](./00-principles.md#p4--conceptual-identity-preservation)) |
| Generic type parameters (e.g. `expr<Ctx>`, `expr<Ctx, R>`) | Supported — erased; ctx type drives narrowing, `R` is the declared result type |
| `enum`, `namespace`, decorators | **Inherently rejected** — runtime objects with no CEL form |

### 10.7 Identifiers and bindings

A conforming implementation MUST resolve identifier references in this order:

1. The bound context parameter (the arrow's first parameter). The implementation MUST strip the parameter name from emitted CEL when it is used as a field receiver — `ctx.user.role` and `ctx["user"].role` become `user.role`. The root parameter itself is not a CEL value; `ctx`, `ctx === ctx`, root optional chains such as `ctx?.user`, and dynamic root bracket access such as `ctx[ctx.key]` MUST reject with `CEL001 DISALLOWED_SYNTAX`. Direct destructuring from the root parameter remains supported (`const { user } = ctx;`).
2. A macro-bound name (the parameter of `.some/.every/.filter/.map(<param> => …)` or a `for-of`/`for-in` loop variable). MUST emit the name unchanged.
3. A `const`-declared name in the surrounding block body or in a containing IIFE. This includes names introduced by destructuring patterns (`const { a, b } = obj;` brings `a` and `b` into the same scope as a flat declaration). MUST emit the name unchanged.
4. A whitelisted builtin: `size`, `matches`, `startsWith`, `endsWith`, `contains`, `int`, `double`, `uint`.

Any other identifier reference MUST emit `CEL007 UNBOUND_IDENTIFIER`.

#### CEL reserved words

CEL's grammar reserves `as break const continue else false for function if import in let loop namespace null package return true var void while` — these cannot appear as CEL identifiers or as `.field` selector tokens. Most are also reserved in TypeScript module code, but `as`, `loop`, and `namespace` are legal TS binding names, so a conforming implementation MUST handle them explicitly rather than emit CEL that fails to parse:

1. **Binding names** — a `const` name, destructured binding name, IIFE parameter, macro callback parameter, `for-of`/`for-in` loop variable, `celFn` helper parameter, or tail-call-fold list head whose name is a CEL reserved word MUST reject with `CEL024 RESERVED_CEL_IDENTIFIER` and a rename suggestion. (These names are emitted verbatim as `cel.bind` names or macro iteration variables, where a reserved word is a parse error.)
2. **Context fields** — `ctx.loop` / `ctx["loop"]` where the field name is a CEL reserved word MUST reject with `CEL024`. A context field becomes a *top-level* CEL identifier, which has no index-access spelling, so the field is unreferenceable from CEL entirely; the fix is renaming the field in the Context type and host environment.
3. **Member access on non-root receivers** — `obj.loop` MUST lower to the value-equivalent index form `obj["loop"]` (see [`20-lowering.md` § 20.3](./20-lowering.md#203-member-access-and-structures)). This is an accept-with-rewrite, not a rejection (P3).
4. **`has()` lift** — the `'k' in obj` → `has(obj.k)` lift MUST NOT fire when `k` is a reserved word or not a valid CEL identifier; the form lowers to plain `"k" in obj` membership instead.

In addition to reserved words, names outside the CEL identifier grammar `[A-Za-z_][A-Za-z0-9_]*` — TypeScript additionally allows `$` and non-ASCII letters (`$x`, `café`) — MUST be handled the same way: binding names and context fields reject (with `CEL001 DISALLOWED_SYNTAX` rather than `CEL024`, which is reserved-word-specific), and member access on non-root receivers lowers to index form.

`__tN`-shaped identifiers (e.g. `__t1`) remain fully supported author names: the implementation MUST allocate its synthetic bind names around them (see [`20-lowering.md` § conventions](./20-lowering.md)) rather than reject or capture them.

## Out-of-shape limitations

The forms in this section are *part of* the supported subset but have shape constraints. Violating the constraint is a compile error, not a P4 rejection.

### Loop macro lift

A `for-of` or `for-in` loop MUST satisfy ALL of the following to lift to `.exists` / `.all`:

| Constraint | Required |
|---|---|
| Loop variable | Declared with `const` (not `let`, not `var`), a single identifier. Destructured loop variables emit `DESTRUCTURE_IN_MACRO_CALLBACK` (`CEL019`) — destructure inside the loop body instead. |
| Loop body | Exactly one statement: an `if (cond) return <bool-literal>;`; `cond` MUST be statically boolean or opaque. |
| If branch | No `else`. Body is exactly `return <bool>;` (a `{ return <bool>; }` block is equivalent). |
| Trailing return | The statement immediately after the loop MUST be `return <bool-literal>;`. |
| Bool-literal opposition | The if-return and the trailing return MUST be opposite booleans (one `true`, one `false`). |
| `for-in` over an array or union-with-array-branch (type-aware P1 guard) | When the TypeChecker can prove the iterable is `Array<T>` / `ReadonlyArray<T>` / tuple, or is a union whose **any** branch is an array/tuple, the lift MUST reject with `DISALLOWED_SYNTAX` and redirect to `for-of`. A union receiver such as `string[] \| Record<string, boolean>` falls under this rule because JS for-in yields index strings while CEL `.exists` iterates values. |
| `for-in` over a nullable or undefinable receiver (type-aware P1 guard) | When the TypeChecker proves the receiver type includes `null` or `undefined` (e.g. `Record<string, T> \| null`), the lift MUST reject with `DISALLOWED_SYNTAX`. JavaScript `for-in` over `null` is a no-op (the loop body never executes), while CEL `.exists` on a `null` receiver errors at evaluation time. Remove the `null` branch or narrow the type before entering the loop. |
| `for-of` / `for-in` over a string (type-aware P1 guard) | When the TypeChecker can prove the iterable is statically string-like (including branded `Timestamp` / `Duration` / `Bytes`, which are string-backed), the lift MUST reject with `DISALLOWED_SYNTAX`. CEL `.exists` / `.all` macros are defined for lists and maps only — there is no string-element macro — so emitting `<str>.exists(c, …)` would error at evaluation time. |
| `for await (… of …)` | **Inherently rejected** — CEL has no asynchrony. |

Anything else emits `DISALLOWED_SYNTAX` with a message pointing at the `.some()` / `.every()` callback form.

### Switch lift

A `switch` statement MUST satisfy ALL of the following:

| Constraint | Required |
|---|---|
| Discriminator | Any expression. When the discriminator is the literal `true`, case labels MAY be arbitrary statically boolean or opaque expressions (rule-chain mode); otherwise case labels MUST be literals (string, number, boolean, null, or a unary-minus on a numeric literal). |
| Each case body | Exactly `return EXPR;` (a `{ return EXPR; }` block is equivalent). |
| Return result family | Every returned expression MUST share one known CEL value family after ignoring `null`-only arms; mixed string/number/boolean/list/map/brand result families are rejected because the lift emits a CEL ternary chain with one result type. A **null-only arm** is a case (or default) whose single `return` expression is the literal `null`. Arms returning any non-null value — including a variable or expression that could evaluate to null at runtime — are not null-only and count toward the family check. Example: `case "n": return null;` is a null-only arm (ignored); `case "a": return "apple";` and `default: return "other";` are both string-family (compatible) — so the switch compiles. If `case "a"` returned `1` instead (number family), the check would fail because `string` and `number` are incompatible after discarding the null arm. |
| Default clause | Required. The chain of ternaries needs a terminal fallback. |
| Multiple defaults | Forbidden. |
| Pure fallthrough | **Supported**: a contiguous run of empty `case` clauses collapses onto the next non-empty arm (`case L1: case L2: return E;`). The lift ORs the per-label equality tests together. See [`20-lowering.md` § Switch lift](./20-lowering.md#switch-lift--literal-discriminator). Fallthrough where the run terminates in `default` (rather than a labelled arm with a body) MUST emit `UNREACHABLE_CASE_FALLTHROUGH` (`CEL015`) — `default` already covers the labels. |
| Impure fallthrough | Forbidden — every non-empty `case` clause MUST end in `return`. Falling through a clause that has statements but no return is rejected by the case-body constraint above. |
| Statements other than the single `return` per case | Forbidden. |

### IIFE lift

An IIFE `((p1, p2, …) => body)(a1, a2, …)` MUST satisfy:

| Constraint | Required |
|---|---|
| Param ↔ arg arity | Equal counts. Mismatch emits `DISALLOWED_SYNTAX`. The arity check counts parameters **as written** — a destructuring pattern such as `({ x })` counts as **one** parameter regardless of how many bindings it expands to. So `(({ x }) => x)(obj, extra)` is a 1-vs-2 arity mismatch and is rejected before destructure expansion. |
| Parameters | Plain identifiers OR object/array binding patterns whose sub-shapes are accepted by [Destructuring bindings](#destructuring-bindings). Rest parameters (`...args`) emit `DISALLOWED_SYNTAX`. Default values on the parameter itself emit `DISALLOWED_SYNTAX` (defaults *inside* a destructuring pattern are accepted). |
| Body | Concise arrow expression, OR a block whose shape matches one of the [body shapes](#body-shapes) above (the block may itself contain a const-decl chain, a macro-lift loop, a switch, etc.). |

### Optional chain limitations

When `??` directly wraps an outermost optional chain (`a?.b ?? d`), the implementation MUST emit the fused single-bind form per [`20-lowering.md`](./20-lowering.md#optional-chain-seam-fusion). Other compositions (e.g. `(a?.b + "x") ?? d`) MUST use the default two-bind lowering — the LHS of `??` is not the outermost chain.

The implementation MUST reject `=== null` and `!== null` when either operand is an outermost optional-chain result, including the reversed forms `null === a?.b` / `null !== a?.b` and type-only wrappers around the optional chain. JavaScript optional chaining returns `undefined` when the receiver is nullish, but celscript's portable CEL lowering uses `null` as the short-circuit sentinel. Emitting CEL for `a?.b === null` would therefore return `true` when `a` is nullish, while JavaScript returns `false`; `!== null` has the opposite divergence. Authors SHOULD use `a?.b ?? fallback`, an explicit ternary on the receiver, or compare the optional-chain result to a non-null value.

### Destructuring bindings

Destructuring is accepted in `const` declarations and IIFE parameters. The pattern is expanded at compile time into a sequence of `cel.bind` steps — one per bound name. The full lowering is normative in [`20-lowering.md` § 20.5 Destructuring bindings](./20-lowering.md#destructuring-bindings).

An object pattern over any receiver MUST reject a declared optional key with `CEL001`, whether or not the binding has a default. Expansion reads the key before any consuming expression can guard its absence, while JavaScript would bind `undefined`. Use a guarded read such as `ctx.a.f ?? fallback` at the consuming expression.

Supported sub-shapes:

| Form | Notes |
|---|---|
| `const { a, b } = OBJ;` | Flat object pattern. Names enter scope at rule 3 of [§ 10.7](#107-identifiers-and-bindings). When `OBJ` is the bound context parameter, each source key MUST be a valid CEL identifier so it can lower to a bare field name. |
| `const { a: renamed } = OBJ;` | Property rename — `renamed` is the bound name, `OBJ.a` is the source. |
| `const { a = D } = OBJ;` | Default value — supported only for a required source property whose type does not include `null`; nullable sources emit `DISALLOWED_SYNTAX` because JavaScript preserves explicit `null` but the portable CEL missing-value guard uses `null`. `D` MUST share the source property's CEL value family because the default lowers to a CEL conditional. |
| `const [a, b] = ARR;` | Positional array pattern. For statically known tuples, every non-defaulted slot MUST be an in-range required tuple element. |
| `const [a, , c] = ARR;` | Holes (omitted slots) are skipped; indices are preserved (`c` reads slot 2). For statically known tuples, named non-defaulted slots MUST still be in-range required elements. |
| `const [a = D] = ARR;` | Default value with `size()`-guarded access — supported only when the element type does not include `null`; nullable elements emit `DISALLOWED_SYNTAX` because JavaScript preserves explicit `null` but the portable CEL missing-value guard uses `null`. `D` MUST share the element's CEL value family because the default lowers to a CEL conditional. |
| `(({a, b}) => …)(OBJ)` | IIFE parameter destructuring — same expansion rules. |

Rejected sub-shapes (each emits a targeted diagnostic):

| Form | Diagnostic | Surviving form |
|---|---|---|
| `const { ...rest } = obj;` (object rest) | `DESTRUCTURE_REST_UNSUPPORTED` (`CEL016`) | List the fields explicitly |
| `const [head, ...tail] = arr;` (array rest, outside the tail-call recursion lift) | `DESTRUCTURE_REST_UNSUPPORTED` (`CEL016`) | Access slots individually, or use the tail-call lift (see [`90-future-work.md § 90.3`](./90-future-work.md#903-tail-call-recursion--iteration-fold)) |
| `const { a: { b } } = obj;` (nested) | `DESTRUCTURE_NESTED_UNSUPPORTED` (`CEL017`) | Two flat `const` declarations |
| `const { [k]: v } = obj;` (computed key) | `DESTRUCTURE_COMPUTED_KEY` (`CEL018`) | `const v = obj[k];` |
| `const { a } = obj;` or `const { a = D } = obj;` where `a` is declared optional | `DISALLOWED_SYNTAX` (`CEL001`) | Read `obj.a ?? fallback` at the consuming expression |
| `const { a = D } = obj;` / `const [a = D] = arr;` where the source property or element can be `null` | `DISALLOWED_SYNTAX` | Handle `null` explicitly before destructuring, or remove `null` from the source type |
| `const [first] = ctx;` where `ctx` is the bound context parameter | `DISALLOWED_SYNTAX` | Destructure a list field, e.g. `const [first] = ctx.items;` |
| `const { "weird-key": v } = ctx;` where `ctx` is the bound context parameter and the key is not a valid CEL identifier | `DISALLOWED_SYNTAX` | Use an identifier-safe context field, or access the non-identifier key through a real field value first |
| `const [a] = tuple;` where `a` reads a statically absent or optional tuple slot | `DISALLOWED_SYNTAX` | Add a default value (`const [a = D] = tuple`) or destructure an in-range required slot |
| Destructured parameter in `.some/.every/.filter/.map` callback | `DESTRUCTURE_IN_MACRO_CALLBACK` (`CEL019`) | Bind one name, destructure inside the callback body |
| Destructured loop variable in `for-of`/`for-in` | `DESTRUCTURE_IN_MACRO_CALLBACK` (`CEL019`) | Bind one name, destructure inside the loop body |

### celFn helpers

Authors MAY factor sub-expressions out of zones into reusable helpers by wrapping an arrow function with `celFn(...)` from `@mike-north/celscript-core`. The compiler resolves call sites to their helper declarations via the TypeChecker and inlines each helper body at the call site — every call lowers to a `cel.bind` chain that binds the helper's parameters to the call-site arguments.

A `celFn` helper:

| Constraint | Required |
|---|---|
| Marker | Wrapped in `celFn(...)` from `@mike-north/celscript-core`. A locally-named `celFn` is not sufficient — the call must resolve to the `@mike-north/celscript-core` export. |
| Body | A single arrow expression OR a block matching one of the [body shapes](#body-shapes). The body is compiled as a celscript sub-expression — every restriction that applies to zone bodies applies to helper bodies. |
| Parameters | Each parameter MUST be a plain identifier. Rest (`...args`), default values (`(x = 0) => …`), destructuring (`({ a }) => …`), and function-typed parameters are all rejected with `HELPER_PARAMETER_INVALID` (`CEL013`). |
| Recursion | Direct and mutual recursion between helpers are rejected with `HELPER_BODY_INVALID` (`CEL012`), **except** when the body matches the [tail-call recursion fold shape](#tail-call-recursion-fold) — those folds at the call site to a CEL iteration macro and consume the recursion entirely. |
| Calls to non-`celFn` external functions | Rejected with `NON_CELFN_HELPER` (`CEL011`) — only `celFn`-marked helpers, whitelisted builtins, and array-macro callbacks can be called from a zone or helper body. |

The marker is a type-level brand only; at runtime `celFn(f) === f`. JS local-eval of a wrapped `expr(...)` zone sees the helper invoked with its regular runtime behavior, matching the inlined CEL.

The full lowering rules are in [`20-lowering.md` § celFn inlining](./20-lowering.md#celfn-inlining).

### Tail-call recursion fold

A `celFn` helper whose body recurses on a shrinking-list shape is folded into a CEL iteration macro at the call site instead of being inlined as a recursive expression. The fold runs before the regular helper-inlining path so that recursion in the recognized shape doesn't trigger the recursion rejection (`CEL012`).

A foldable helper:

| Constraint | Required |
|---|---|
| Parameters | At least one parameter — the iterable being recursed on, in position 0. Additional parameters (position 1+) are accepted and classified by usage: a parameter that appears as a `CallExpression` callee inside the predicate is treated as **function-typed**; any other parameter is treated as **value-typed**. Each parameter MUST be a plain identifier (no rest, default, or destructuring). |
| Block body with exactly four statements | (1) length-zero base-case guard, (2) head/tail destructure, (3) predicate arm, (4) recursive tail call. |
| Length-zero guard | `if (XS.length === 0) return BASE;` where `XS` is the first parameter name and `BASE` is a bool literal. |
| Destructure | `const [HEAD, ...TAIL] = XS;` — array rest is uniquely accepted here (the recognizer consumes it; the lowered CEL never contains a slice). The binding elements MUST NOT carry default initializers or property-name renames. |
| Predicate arm | `if (PRED) return EARLY;` (or `if (!PRED) return EARLY;`) where `EARLY` is a bool literal opposite to `BASE`. PRED must be statically boolean or opaque, and may reference `HEAD`, any helper parameter except the iterable and `TAIL`, and surrounding zone bindings. |
| Tail call | `return SELF(TAIL, P1, P2, …);` — the helper's own name, taking the destructured tail in position 0 and each extra helper parameter in the same position it was declared. Mutating an extra parameter (`SELF(tail, threshold + 1)`) breaks the passthrough requirement and emits `CEL021`. Recursion outside this position emits `RECURSION_NOT_TAIL_CALL` (`CEL020`). |

Classification of the macro:

| Base case | Early arm | Macro | Notes |
|---|---|---|---|
| `false` | `true` | `.exists` | `if (P) return true; return SELF(t);` → `xs.exists(head, P)` |
| `true` | `false` (non-negated `P`) | `.all` | predicate is wrapped: `xs.all(head, !P)` |
| `true` | `false` (negated `!P`) | `.all` | `!`-unwrapped: `xs.all(head, P)` (the natural form) |

**Extra parameters.** For each helper parameter beyond the iterable:

| Classification | Call-site argument | Lowering |
|---|---|---|
| Value-typed (parameter not used as a callee in the predicate) | Any celscript-subset expression | Bound via `cel.bind` around the macro call so the name is visible inside the callback. |
| Function-typed (parameter appears as a `CallExpression` callee in the predicate) | MUST be an inline arrow function OR an identifier resolving to a `celFn(...)`-marked helper. Anything else emits `HELPER_PARAMETER_INVALID` (`CEL013`). | The arrow's body is inlined at every `pred(args)` call site inside the predicate. The arrow's own parameters bind to the call's arguments via `cel.bind`. |

Helpers that recurse but don't match the shape MUST emit `RECURSION_SHAPE_UNSUPPORTED` (`CEL021`) with a message naming the specific structural failure (missing base guard, wrong destructure, mutated extra parameter, etc.). The compiler MUST NOT silently fall back to regular inlining — that would produce CEL with unbounded recursion the runtime can't evaluate.

The full lowering is in [`20-lowering.md § Tail-call recursion fold`](./20-lowering.md#tail-call-recursion-fold).

### Time and bytes

CEL has three primitive value families with no native TypeScript equivalent: `timestamp`, `duration`, and `bytes`. celscript exposes them as branded types in `@mike-north/celscript-core` — `string`-shaped at the type level, distinguished by a phantom brand symbol, with constructors that lower to the corresponding CEL casts.

```ts
import { expr, timestamp, duration } from "@mike-north/celscript-core";
import type { Timestamp } from "@mike-north/celscript-core";

export type Context = { event: { at: Timestamp } };

export default expr<Context>((ctx) =>
  ctx.event.at >= timestamp("2026-01-01T00:00:00Z") &&
  ctx.event.at <= timestamp("2026-12-31T23:59:59Z")
);
```

**Constructors.** A conforming implementation MUST recognize calls to `timestamp(...)`, `duration(...)`, and `bytes(...)` whose callee resolves to the `@mike-north/celscript-core` export and lower them to the corresponding CEL cast. Locally-named functions with the same names (shadowing the import) are NOT recognized — they fall through to the standard non-whitelisted-call rejection.

| Constructor | Lowering | Literal validation |
|---|---|---|
| `timestamp(iso)` | `timestamp("<iso>")` | When `iso` is a string literal, RFC 3339 grammar; otherwise pass through. |
| `duration(d)` | `duration("<d>")` | When `d` is a string literal, CEL duration grammar (unit-suffixed segments `h`, `m`, `s`, `ms`, `us`/`µs`, `ns`); otherwise pass through. |
| `bytes(b)` | `bytes(b"<b>")` (CEL byte-literal syntax) | None — any string is a valid bytes payload. Non-printable bytes are escaped via `\xHH` at emit. |

**Operators.** Comparison and equality between two branded values of the same type are supported and pass through to CEL identically. Branded arithmetic is supported only for the documented timestamp/duration/bytes pairs below. Mixing a branded type with a plain `string` / `number` / `Date` in `===` or `!==` MUST emit `STATIC_TYPE_MISMATCH` (`CEL010`) — even though the brand is structurally a `string`, the runtime representations diverge.

Binary `+` involving branded values is narrower: only the documented CEL arithmetic pairs (`Timestamp + Duration`, `Duration + Duration`, and `Bytes + Bytes`) are accepted. Other brand-plus combinations MUST emit `DISALLOWED_SYNTAX` because TypeScript would treat the brand as a JavaScript string while CEL evaluates it as a timestamp/duration/bytes value.

Relational comparison (`<`, `<=`, `>`, `>=`) is likewise limited to operands in the same CEL-orderable family. Mixed brand/string/number comparisons MUST emit `DISALLOWED_SYNTAX` because JavaScript may coerce strings before comparing, while CEL requires comparable runtime types.

The "Result type" column below describes the **CEL** value semantics. TypeScript's `+` and `-` operators on string-extended types always return `string`, so the brand is NOT preserved through arithmetic in the TS type system. The CEL evaluator still treats the result correctly (a `timestamp + duration` evaluates to a CEL timestamp), but TS's local view of the result is widened to `string`.

| Operation | CEL result | TS type of the resulting binding |
|---|---|---|
| `t1 < t2`, `<=`, `>`, `>=`, `===`, `!==` (both `Timestamp`) | `boolean` | `boolean` |
| `t + d`, `t - d` (`Timestamp` + `Duration`) | timestamp | `string` (brand widened) |
| `t1 - t2` (two `Timestamp`s) | duration | `string` (brand widened) |
| `d1 + d2`, `d1 - d2` (two `Duration`s) | duration | `string` (brand widened) |
| `bytes1 + bytes2` (two `Bytes`) | bytes | `string` (brand widened) |
| `bytes1.length` | **rejected** | `number`, but JS counts UTF-16 code units while CEL `size(bytes)` counts bytes |

**Consequence for `===` against arithmetic results.** A binding like `const future = t + d;` has TS type `string` even though the CEL value is a timestamp. A downstream `future === otherTimestamp` MUST then emit `STATIC_TYPE_MISMATCH` via the brand-disagreement rule — the LHS is `string`, the RHS is `Timestamp`. Authors who need the comparison can re-wrap with the constructor (`timestamp(future) === otherTimestamp`), use a type assertion (`(future as Timestamp) === otherTimestamp`), or compare via accessors (`future.getFullYear() === otherTimestamp.getFullYear()`). This is documented as a known limitation; preserving brands through `+` would require operator overloads TS doesn't support.

**Accessors.** The branded types expose CEL's built-in accessor methods. Each accessor takes zero arguments and lowers identically.

| Receiver | Methods |
|---|---|
| `Timestamp` | `.getFullYear()`, `.getMonth()`, `.getDate()`, `.getHours()`, `.getMinutes()`, `.getSeconds()`, `.getMilliseconds()`, `.getDayOfWeek()`, `.getDayOfYear()` |
| `Duration` | `.getHours()`, `.getMinutes()`, `.getSeconds()`, `.getMilliseconds()` |

The full lowering is in [`20-lowering.md § Time and bytes`](./20-lowering.md#time-and-bytes).

## Inherently rejected forms

Forms whose defining property can't survive CEL. Each is rejected with a specific diagnostic that names the surviving alternative.

| TypeScript form | Diagnostic | Surviving form |
|---|---|---|
| `let`, `var` | `DISALLOWED_SYNTAX` | `const` |
| `==`, `!=` | `LOOSE_EQUALITY` (`CEL002`) | `===`, `!==` |
| `===`, `!==` where both operands have a statically possible object, array, tuple, or map branch | `DISALLOWED_SYNTAX` | Compare specific primitive fields (e.g. `a.id === b.id`); CEL `==` is structural while JavaScript `===` is reference identity, so whole-value comparisons diverge for any pair of distinct references. Branded `Timestamp` / `Duration` / `Bytes` comparisons are unaffected because the runtime representation is a string. |
| `x!` (non-null assertion) | `DISALLOWED_SYNTAX` | `a?.b ?? fallback` or an explicit receiver ternary using supported strict comparisons |
| `'k' in [array literal]` | `IN_OVER_ARRAY` (`CEL009`) | `arr.includes(k)` |
| Negative or fractional numeric indexes on typed arrays, tuples, or strings, e.g. `arr[-1]`, `arr[1.5]` | `DISALLOWED_SYNTAX` | Use a non-negative integer index, or normalize before entering the CEL zone |
| Statically absent or optional tuple element access, e.g. `tuple[2]` on `[string]` or `tuple[0]` on `[string?]` | `DISALLOWED_SYNTAX` | Use a default/guard before entering the CEL zone, or read an in-range required tuple slot |
| Element access on a statically string-like receiver, e.g. `s[i]`, `ctx.user.name[0]`, `(s as Timestamp)[0]` | `DISALLOWED_SYNTAX` | CEL's `_[_]` operator has no `<string>[<int>]` overload — JavaScript indexes by UTF-16 code unit while CEL indexes lists and maps only. Use `.charAt(i)` from the CEL strings extension (CEL indexes by Unicode code point) or pre-compute the access outside the CEL zone. |
| Array macro calls with a second `thisArg` argument, e.g. `arr.some(x => pred(x), thisArg)` | `DISALLOWED_SYNTAX` | Close over an explicit value expression from `ctx`; CEL macros do not bind callback `this` |
| `.includes(value, fromIndex)` / `.includes(value, position)` on arrays or strings | `DISALLOWED_SYNTAX` | Pre-slice the value before the CEL zone, or use one-argument `.includes(value)` |
| Typed string `.concat(nonString)` and typed array `.concat(arg)` where the list-vs-scalar shape is opaque or union-ambiguous | `DISALLOWED_SYNTAX` | Pass statically string args to string concat; pass statically known list/scalar args to array concat |
| `Object.assign(…)` (any form) | `DISALLOWED_SYNTAX` | Object spread `{ ...a, ...b }`. ESLint plugin provides an autofix. |
| Regex literal `/foo/` | `REGEX_LITERAL` (`CEL006`) | `matches(s, "foo")` |
| `typeof x === "object"` | `DISALLOWED_SYNTAX` | Test against the value directly |
| `typeof x === "undefined"` | `DISALLOWED_SYNTAX` | `x == null` |
| `typeof x === "function"` / `"symbol"` / `"bigint"` | `DISALLOWED_SYNTAX` | (no replacement — values don't exist in CEL) |
| `typeof x` bare (no equality context) | `DISALLOWED_SYNTAX` | Compare against a value directly |
| `instanceof` | `DISALLOWED_SYNTAX` | Direct value comparison or `type(x) == TYPE_CEL` via the `typeof` lift |
| `delete x.y`, `void x` | `DISALLOWED_SYNTAX` | (no replacement — mutation/side-effect-discard has no CEL form) |
| `new X()` | `DISALLOWED_SYNTAX` | (no replacement — restructure as data) |
| `++`, `--`, compound assignment (`+=`, `-=`, `*=`, `/=`, `%=`, `&&=`, `\|\|=`, `??=`), `=` | `DISALLOWED_SYNTAX` | Restructure to use the value |
| `**` exponentiation | `DISALLOWED_SYNTAX` | (no portable `math.pow` — open) |
| `>>>` (unsigned right shift) | `DISALLOWED_SYNTAX` | No direct replacement; use supported `>>` only when the operand is already a non-negative signed-32-bit int |
| Tagged template literal | `DISALLOWED_SYNTAX` | Inline the tag's effect |
| `class`, `function`, `function*`, `async`/`await`, `yield` | `DISALLOWED_SYNTAX` | (no replacement) |
| `try`/`catch`/`throw`/`finally` | `DISALLOWED_SYNTAX` | (no replacement — CEL has no exception model) |
| Multiple decls per `const` (`const a = 1, b = 2;`) | `DISALLOWED_SYNTAX` | Split into separate statements |
| `if` / `while` / `do-while` / standalone `for(;;)` / labeled / `break` / `continue` / `with` | `DISALLOWED_SYNTAX` | Ternaries, macros, or the constrained loop/switch lift forms |
| Dynamic `import(…)`, `import.meta`, `new.target` | `DISALLOWED_SYNTAX` | (no replacement — host-time concerns) |
| Spread in call args `f(...args)` | `DISALLOWED_SYNTAX` | List/object literal with explicit elements |
| `Date`, `Map`, `Set`, `WeakMap`, `WeakSet`, `Promise`, `Proxy`, `Reflect`, `Symbol` constructors and methods | `DISALLOWED_SYNTAX` / `NON_WHITELISTED_CALL` | (no replacement in v0.1) |
| `JSON.parse`, `JSON.stringify`, `parseInt`, `parseFloat`, `isFinite`, `isNaN`, `eval`, `Function` constructor, `console.*`, `globalThis` | `NON_WHITELISTED_CALL` | (no replacement — host concerns) |
| `enum`, `namespace`, decorators (`@dec`) | TS parser rejects in module scope, or compiler emits `DISALLOWED_SYNTAX` at use site | Unioned string literal types + typed context field; functions in your harness |

## 10.8 Extension packs

Extension packs are opt-in capabilities that unlock forms which cannot lower to base CEL without registering custom host functions. A conforming implementation MUST:

1. Accept pack names via a `packs` option on `compile()`.
2. Validate that every named pack is a registered pack descriptor — unknown pack names MUST emit `PACK_REQUIRED` with a message naming the unknown pack.
3. Bridge pack descriptors to capabilities: for each enabled pack whose descriptor lists `cap.id` in `enables`, append a `pack` enabler to that capability AFTER all base and domain-assertion enablers (preserving preference order: base → domain-assertion → pack).
4. When a pack enabler is chosen, record the pack name in the zone's `requiredPacks` array.

### `advanced-strings` (shipped — 2026-06-03)

The `advanced-strings` pack provides UTF-16-indexed string operations via the `strings16` CEL namespace. This is the first pack whose lowered output requires host-function registration (P2 restatement — see [§ 00-principles.md](./00-principles.md)).

**Pack descriptor:**
- `name`: `"advanced-strings"`
- `celNamespace`: `"strings16"`
- `enables`: `["string.length", "string.index-query"]`

**Capabilities unlocked:**

| Capability | Lowering | Condition |
|---|---|---|
| `string.length` | `strings16.length(s)` | Pack enabled; no domain assertion active (domain assertion takes precedence and lowers to `size()`) |
| `string.index-query` | `strings16.indexOf(s, sub[, from])` / `strings16.lastIndexOf(s, sub[, from])` | Pack enabled; no domain assertion active (domain assertion takes precedence and lowers to the base CEL method) |

**Host registration requirement.** A conforming CEL host MUST register:

```
strings16.length(string) → int
strings16.indexOf(string, string) → int
strings16.indexOf(string, string, int) → int
strings16.lastIndexOf(string, string) → int
strings16.lastIndexOf(string, string, int) → int
```

where each implementation uses UTF-16 code-unit semantics (equivalent to the corresponding JavaScript method). For supplementary-plane characters, code-unit indices differ from Unicode code-point indices. The celscript Go/wasm evaluator registers these functions automatically.

## Cross-references

- [`docs/ecma262-coverage.md`](../docs/ecma262-coverage.md) for the section-by-section ECMA-262 audit table.
- [`docs/supported-features.md`](../docs/supported-features.md) for the user-facing examples.
- [`20-lowering.md`](./20-lowering.md) for what each supported form lowers to.
- [`30-authoring-surfaces.md`](./30-authoring-surfaces.md) for the diagnostic catalog.
- [`90-future-work.md`](./90-future-work.md) for forms agreed to be added but not yet normative.
