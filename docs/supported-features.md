# Supported features

Running catalog of every TypeScript form celscript accepts, with the CEL it lowers to. When a new feature lands, add it here under the right category.

For the longer story (why something is or isn't supported), see [principles.md](./principles.md). For what's coming next, see [language-roadmap.md](./language-roadmap.md). For the JavaScript constructs celscript **rejects** because they can't preserve value equivalence — and what to write instead — see [js-cel-divergences.md](./js-cel-divergences.md).

---

## How to read this doc

Each row shows a real example you could write inside a `cel()` arrow body. The "CEL output" column shows what the compiler emits — modulo the implicit context-parameter strip (we drop the bound parameter name from member chains, so `ctx.user.role` and `ctx["user"].role` show up as `user.role` in CEL). The bound context parameter itself is not a CEL value; use fields or destructure them first.

Symbols:
- 🆕 = added in the current campaign (Tier 1 expansion); the rest were in the initial v0 surface

---

## Operators

| TS | CEL output | Notes |
|---|---|---|
| `===`, `!==` | `==`, `!=` | strict equality only — `==`/`!=` are rejected (would diverge under JS coercion). 🆕 strict equality between object/array/tuple/map operands is also rejected because JavaScript `===` compares reference identity while CEL `==` is structural; compare specific primitive fields instead (`a.id === b.id`). Branded `Timestamp` / `Duration` / `Bytes` comparisons remain supported because the runtime representation is a string. |
| `&&`, `\|\|`, `!` | identical | operands must be statically boolean; JS truthiness and operand-returning logical semantics are rejected |
| `+`, `-`, `*`, `/` | identical where operand families match | works on numbers (double-domain — all arithmetic is `double`, bit-identical to JS). `+` also concatenates statically string-like pairs and lists/maps. String/brand coercion forms are rejected. `/` is **real division**: `1 / 2` → `0.5` (integer literals in arithmetic positions emit as `double`, e.g. `1.0 / 2.0`). **Int-domain operands:** when one side is `int()`/`uint()`-typed, an integer-literal sibling emits as CEL `int` (so `int(x) + 1` → `int(math.round(x)) + 1`); mixing an int-domain operand with a non-integer-valued `double` (plain `number` field) is **rejected** — CEL has no mixed `int`/`double` arithmetic overload. `/` always wraps int-domain operands in `double(...)` to preserve real division (`int(x) / 2` → `double(int(math.round(x))) / 2.0`). |
| `%` | `%` — requires **statically integer-valued** operands | `5 % 2` → `5 % 2` (= 1). `%` on plain `number` operands rejects with `CEL001` — CEL has no `double` modulo overload. Use `int(...)` to coerce operands: `int(ctx.a) % int(ctx.b)`. |
| `<`, `<=`, `>`, `>=` | identical where operand families match | mixed string/number/boolean/brand coercion forms are rejected. 🆕 comparisons between two **strings** now lower to CEL when **both** operands are statically BMP or ASCII (a `BmpString`/`AsciiString` field or `assumeStringDomain`) — for BMP, UTF-16 code-unit order equals Unicode code-point order, so the result is value-equivalent to JavaScript. Without a domain assertion on both operands, rejects with `PACK_REQUIRED` (`CEL023`). Number and branded `Timestamp` / `Duration` / `Bytes` orderings always pass through; opaque (`any`) operands keep the untyped lowering. The zone records a `string-domain` precondition (deduped per domain value — two same-domain operands yield a single entry) when the lowering fires. |
| `?:` ternary | identical | condition must be statically boolean and branches must share a CEL value family; JS truthiness and incompatible branch families are rejected |
| `in` over object | `key in obj` | object/map key-presence check with a statically string-typed or opaque key; rejected over array literals — use `.includes()` instead. **🆕 type-aware**: when the key is a string literal and the receiver has that field statically declared, lifts to `has(obj.field)` (CEL's idiomatic field-presence form, especially useful for optional fields). Statically non-string keys reject because JavaScript coerces property keys to strings while CEL tests key values directly. **`in` over a union-with-array-branch receiver** (e.g. `string[] \| Record<string, boolean>`) also rejects (`CEL009 IN_OVER_ARRAY`) — JS `in` checks index-property membership while CEL `in` checks value membership, and the guard is union-aware. |
| unary `+`, `-` | unary `+x` emits `x`; unary `-` emits identically | unary `+` requires a statically numeric operand because CEL has no unary `+` operator. Unary `-` rejects statically non-numeric operands because JS numeric coercion has no CEL equivalent. `++`/`--` rejected (mutation) |
| 🆕 `&`, `\|`, `^` | `math.bitAnd(a, b)`, `math.bitOr(a, b)`, `math.bitXor(a, b)` | bitwise via CEL math extension; static operands must already be signed 32-bit integers |
| 🆕 `<<`, `>>` | `math.bitShiftLeft(a, b)`, `math.bitShiftRight(a, b)` | static shift counts must be `0..31`; static `<<` results must stay signed 32-bit; static negative `>>` operands are rejected because CEL shifts int operands through unsigned representation. `>>>` is rejected because its full JS uint32 coercion/result model is not preserved |
| 🆕 unary `~` | `math.bitNot(x)` | bitwise NOT; static operands must already be signed 32-bit integers |
| 🆕 `typeof x === "T"` | `type(x) == <celtype>` | runtime-type discriminator; `"string"`→`string`, `"boolean"`→`bool`, `"number"`→`(type(x) == int \|\| type(x) == double)`. `"object"` / `"undefined"` / `"function"` / `"symbol"` / `"bigint"` rejected with redirects |

## Literals

| TS | CEL output | Notes |
|---|---|---|
| `42`, `1.5` | `42.0`, `1.5` | every `number` is a CEL `double`. Integer-valued literals emit as `double` (e.g. `42.0`) in arithmetic, collection, binding, and most other positions. **Exception — int-required slots**: an integer literal used directly as a comparison/equality operand (`ctx.age >= 18` → `age >= 18`), a list index (`arr[0]` → `arr[0]`), a bitwise operand, a `%` operand, an `int()`/`uint()` argument, or a string-method integer argument emits as CEL `int` (the natural form), because CEL requires `int` there. Mixed expressions resolve per-literal: `ctx.x * 2 >= 10` → `x * 2.0 >= 10`. |
| 🆕 `0xFF`, `0x10` | `255`, `16` | hex normalized to decimal for runtime portability |
| 🆕 `0o17` | `15` | octal normalized |
| 🆕 `0b101` | `5` | binary normalized |
| 🆕 `1_000_000`, `0xFF_FF` | `1000000`, `65535` | underscore separators stripped |
| 🆕 `1e6`, `0.5e-2` | `1000000`, `0.005` | exponent forms (TS pre-normalizes these to expanded decimal) |
| `"hello"`, `'hi'` | `"hello"`, `"hi"` | always emit double-quoted strings |
| `true`, `false`, `null` | identical | |
| `[1, 2, 3]` | `[1, 2, 3]` | list literal |
| `{ foo: 1, bar: "x" }` | `{"foo": 1, "bar": "x"}` | map literal — keys always quoted |
| `` `plain` `` | `"plain"` | template literal without interpolation |
| `` `hi ${name}` `` | `"hi " + string(name)` | each interpolated slot is wrapped in `string(…)` so CEL's strict `+` typing is satisfied. **🆕 type-aware**: when the slot's TS type is already `string`, the cast is dropped (`"hi " + name`). A `null`-typed slot emits the literal `"null"`; a `T\|null` slot emits `(v == null ? "null" : string(v))` to avoid a CEL `string(null)` runtime error while matching JS `String(null)` → `"null"`. A dynamic `number`/`double` slot (not statically integer-valued) is **rejected** — JS `Number::toString` and CEL `string(double)` diverge for large/small/scientific/`-0`/`Infinity` values; wrap in `int(...)` for integer-decimal formatting. |

## Member access & indexing

| TS | CEL output | Notes |
|---|---|---|
| `obj.field` | `obj.field` | dot access. 🆕 When `field` is a **CEL reserved word** (`as`, `loop`, `namespace` — legal TS names that CEL's grammar rejects as `.field` selectors), the access lowers to the value-equivalent index form `obj["loop"]` instead. |
| `obj["field"]`, `arr[0]` | `obj["field"]`, `arr[0]` | bracket access on list and map receivers. **Integer-valued literal list index** emits as CEL `int` (int-required slot) — `arr[0]` compiles unchanged. **Dynamic list index** (`arr[ctx.n]` where `n` is a `number`) is rejected — CEL `index_list` takes `(list, int)`, not `(list, double)`. Use `arr[int(ctx.n)]`; `Math.floor(x)` does not qualify (it returns `double`). Statically absent or optional tuple slots are rejected because JS would read `undefined` while CEL list indexing can fail. 🆕 element access on a statically string-like receiver (`s[i]`) is rejected because CEL has no `<string>[<int>]` overload — JS indexes by UTF-16 code unit while CEL's `_[_]` operator is defined only for lists and maps; use `.charAt(i)` (CEL strings extension) instead. 🆕 a statically *known* non-string index (numeric, boolean, etc.) on a string-key map receiver — `Record<string, T>` or `{[k: string]: T}` — is also rejected because JS coerces property keys (`record[0]` → `record["0"]`) while CEL `map[int]` against a string-keyed map errors at evaluation time; use a statically string-typed key (`record["0"]`, or `record[String(i)]` when `i` is statically string/number/boolean) instead. Opaque (`any` / `unknown`) keys are allowed and keep the untyped lowering, so `record[anyKey]` is not rejected. |
| `ctx.field`, `ctx["field"]` | `field` | root context field access strips `ctx`; dynamic root access like `ctx[ctx.key]` and root optional access like `ctx?.field` are rejected. 🆕 A context field named with a CEL reserved word rejects with `RESERVED_CEL_IDENTIFIER` (`CEL024`) — top-level CEL variables have no index-access spelling, so the field is unreferenceable; rename it in the Context type. |
| `arr.length`, `tuple.length`, `list.length` | `size(arr)` | array/tuple/list-like receivers only. `.length` on a statically **string-like** receiver requires a domain assertion (see below). |
| 🆕 `(ctx.name as BmpString).length`, `.length` on a `BmpString`/`AsciiString` field | `size(name)` | lowers to `size()` when the operand is statically `BmpString` / `AsciiString` (from `@mike-north/celscript-core`) or a plain `string` under the `assumeStringDomain: "bmp" \| "ascii"` compile option. The compiled zone records a `string-domain` entry in `assumedPreconditions`. Without a domain assertion and without the `advanced-strings` pack, `.length` on a plain `string` receiver rejects with `PACK_REQUIRED` (`CEL023`) — JavaScript counts UTF-16 code units while CEL `size(string)` counts Unicode code points; they agree only when all code points are ≤ U+FFFF (BMP). |
| 🆕 `.length` on a plain `string` with `advanced-strings` pack enabled | `strings16.length(s)` | lowers to the `strings16.length` host function (UTF-16 code-unit count, matching JavaScript) when `compile(src, { packs: ["advanced-strings"] })` is used. No domain assertion required — value-equivalent to JS `.length` for all text including astral / supplementary-plane characters (e.g. `"a👋b".length === 4`). The compiled zone records `requiredPacks: [{ name: "advanced-strings" }]`; the CEL host must register `strings16.length`. Domain assertions take precedence: if both a domain assertion and `advanced-strings` are active, `.length` still lowers to `size()` (the cheaper base form). See [Extension packs](#extension-packs). |

## Array methods (macros)

| TS | CEL output | Notes |
|---|---|---|
| `arr.some(x => p)` | `arr.exists(x, p)` | existential |
| `arr.every(x => p)` | `arr.all(x, p)` | universal |
| `arr.filter(x => p)` | `arr.filter(x, p)` | |
| `arr.map(x => p)` | `arr.map(x, p)` | |
| `arr.includes(v)` | `(v in arr)` | value membership (parenthesized — the call→`in` rewrite must not regroup under `!` or a relation, e.g. `!arr.includes(v)` → `!(v in arr)`); **🆕 type-aware**: when the receiver is typed `string`, lowers to `s.contains(v)` instead, provided `v` is statically string-typed or opaque (CEL splits the JS-overloaded method into two distinct primitives and cannot preserve JS string coercion). 🆕 array `.includes(v)` where `v` is statically an object, array, tuple, or map is **rejected** because JavaScript SameValueZero compares references while CEL `v in arr` is structural; compare a primitive projection (e.g. `arr.some(x => x.id === v.id)`) instead. Branded `Timestamp` / `Duration` / `Bytes` values are unaffected because their runtime representation is a string. |
| 🆕 `arr.concat(other, value)` | `arr + other + [value]` | array receiver and each argument must be statically classifiable; array/tuple args flatten, non-spreadable scalar args append |
| 🆕 `s.concat(t, "!")` | `s + t + "!"` | string receiver and arguments must be statically strings; JS coercion is rejected |
| 🆕 `arr1 + arr2` | `arr1 + arr2` | direct concat via CEL `+` |
| 🆕 `Array.isArray(x)` | `type(x) == list` | namespaced call |
| 🆕 `[...arr]` | `arr` | sole-spread array literal; typed receiver must be list-like |
| 🆕 `[1, ...arr, 2]` | `([1] + arr + [2])` | mixed literal + variable spread; typed receiver must be list-like; result is parenthesized for safe composition |
| 🆕 `[1, ...[2, 3], 4]` | `[1, 2, 3, 4]` | statically flattened when the spread operand is itself an array literal (recurses for nested literals) |

## Map / object merging

| TS | CEL output | Notes |
|---|---|---|
| 🆕 `map1 + map2` | `map1 + map2` | CEL `+` merges maps. JS `+` on plain objects is string-coercion, so this is type-checked by TS (a no-op for the JS reader but meaningful for CEL); Tier 2 will tighten the equivalence check |
| 🆕 `{ ...obj }` | `obj` | sole-spread object literal; typed receiver must be map/object-shaped |
| 🆕 `{ ...a, ...b }` | `(a + b)` | canonical replacement for `Object.assign({}, a, b)` — non-mutating merge with right-side-wins on conflicting keys; typed receivers must be map/object-shaped |
| 🆕 `{ a: 1, ...obj, b: 2 }` | `({"a": 1} + obj + {"b": 2})` | mixed literal + variable spread; typed receiver must be map/object-shaped; segments grouped so consecutive literal pairs stay together |
| 🆕 `{ a: 1, ...{ b: 2 }, c: 3 }` | `{"a": 1, "b": 2, "c": 3}` | statically flattened when the spread operand is an object literal |

Non-computed `__proto__` keys are rejected because JavaScript gives them special object-literal semantics that can mutate the prototype instead of creating a data property, while CEL map literals only create data entries.

`Object.assign()` is **rejected** wholesale — its defining property is mutation of the first argument, which has no CEL analogue. See the "Won't support" table.

🆕 `@mike-north/celscript-eslint-plugin/recommended` ships an autofix: `celscript/no-object-assign` rewrites any `Object.assign(...)` call inside an `expr()` zone to the equivalent object spread. The fix is always safe inside a zone because the original code was about to be rejected by the compiler anyway:

```ts
// before
Object.assign({}, a, b)
Object.assign(target, src)

// after (autofix)
({ ...a, ...b })
({ ...target, ...src })
```

The callback body can itself be a block with `const` bindings — those nest cleanly inside the macro (see [Const bindings](#const-bindings)).

## String methods

| TS | CEL output | Notes |
|---|---|---|
| 🆕 `s.toLowerCase()`, `s.toUpperCase()` | `s.lowerAscii()`, `s.upperAscii()` | **Requires an ASCII assertion** (`AsciiString` typed field, or `assumeStringDomain: "ascii"`). JavaScript case conversion is fully Unicode-aware; CEL's `lowerAscii`/`upperAscii` convert only `A–Z` ↔ `a–z` and are value-equivalent to JS only when the operand contains no non-ASCII characters. A BMP assertion is **insufficient** — BMP includes code points such as `Ä` (U+00C4) that JavaScript maps correctly but CEL's ASCII functions leave unchanged. Without an ASCII assertion, rejects with `PACK_REQUIRED` (`CEL023`) pointing at the ASCII exit. Extra arguments always reject with `DISALLOWED_SYNTAX` (arity). The zone records a `string-domain` precondition when the lowering fires. |
| 🆕 `s.trim()` | `s.trim()` | **Requires an ASCII assertion** (`AsciiString` typed field, or `assumeStringDomain: "ascii"`). JavaScript trims the ECMA-262 WhiteSpace + LineTerminator set (which includes U+FEFF and excludes U+0085); the CEL strings extension `trim()` trims Go's `unicode.IsSpace` set (which excludes U+FEFF and includes U+0085). The two sets agree only for ASCII whitespace (`\t\n\v\f\r` and space). A BMP assertion is insufficient. Without an ASCII assertion, rejects with `PACK_REQUIRED` (`CEL023`). The zone records a `string-domain` precondition when the lowering fires. |
| `.split("sep")`, `.split("sep", 0)` | identical | split requires a static non-empty string separator; explicit limits other than `0` are rejected |
| `s.replace(a, b)` | `s.replace(a, b, 1)` | explicit string search and a static replacement literal without `$` tokens required; CEL's limit argument preserves JavaScript string-pattern first-match semantics |
| `s.startsWith(p)` (method) | `s.startsWith(p)` | exactly one string argument; method form alongside function-form builtin |
| `s.endsWith(p)`, `s.contains(sub)`, `s.matches(re)` | identical | exactly one string argument |
| 🆕 `s.substring(start)`, `s.substring(start, end)` | identical | **Requires a domain assertion** (a `BmpString` / `AsciiString` typed operand, or `assumeStringDomain`). Without one, rejects with `PACK_REQUIRED` (`CEL023`) — JavaScript indexes by UTF-16 code unit while CEL indexes by Unicode code point. With a domain assertion: explicit integer start required; statically unsafe bounds (literal-receiver out-of-range, astral-boundary-crossing, reversed bounds) and extra args still reject. **Dynamic `number` bounds** must be wrapped in `int(ctx.n)`. The zone records a `string-domain` precondition. |
| 🆕 `s.charAt(i)` | identical | **Requires a domain assertion** (same rule as `substring`). With an assertion: exactly one statically valid non-negative integer index required; literal-receiver out-of-range and astral-code-point indexes still reject. **Dynamic `number` index** must be wrapped in `int(ctx.i)`. |
| 🆕 `s.indexOf(sub)`, `s.indexOf(sub, from)` | `strings16.indexOf(s, sub[, from])` or identical | With the `advanced-strings` pack on any `string`: lowers to `strings16.indexOf(s, sub[, from])` — UTF-16 code-unit index, value-equivalent to JavaScript including astral text (e.g. `"a👋b".indexOf("b") === 3`). Without the pack: **requires a domain assertion** (BMP/ASCII). With an assertion: explicit search string required, statically unsafe offsets rejected. **Dynamic `number` offset** must be wrapped in `int(ctx.from)`. **`s.indexOf("", from)`** on the domain-assertion path still **rejected** (JS clamps, base CEL does not); the pack path accepts it (strings16 clamps like JS). |
| 🆕 `s.lastIndexOf(sub)`, `s.lastIndexOf(sub, from)` | `strings16.lastIndexOf(s, sub[, from])` or identical | With the `advanced-strings` pack on any `string`: lowers to `strings16.lastIndexOf(s, sub[, from])` — UTF-16 code-unit index. Without the pack: **requires a domain assertion** (same rule as `indexOf`). With an assertion: explicit search string required, statically unsafe offsets rejected. **Dynamic `number` offset** must be wrapped in `int(...)`. **`s.lastIndexOf("", from)`** on the domain-assertion path still **rejected**; accepted on the pack path. |
| 🆕 `s.slice(start, end?)` | `s.substring(start, end?)` | **Requires a domain assertion** (same rule as `substring`). With an assertion: explicit integer start required; statically negative, out-of-range, astral-boundary-crossing, and reversed indices still reject. **Dynamic `number` bounds** must be wrapped in `int(...)`. |
| 🆕 `s.substr(start, length)` | **rejected** | deprecated in JS; use `.substring(start, end)` or `.slice(start, end)` |

## Math namespace

| TS | CEL output | Notes |
|---|---|---|
| `Math.min(a, b, …)` | `math.least(a, b, …)` | math extension; one or more arguments, all statically number-typed. Static unary `Math.min(-0)` emits `math.least(-0.0)`; multi-argument calls with static `-0` are rejected. |
| `Math.max(a, b, …)` | `math.greatest(a, b, …)` | one or more arguments, all statically number-typed. Static unary `Math.max(-0)` emits `math.greatest(-0.0)`; multi-argument calls with static `-0` are rejected. |
| `Math.abs(x)` | `math.abs(x)` | exactly one statically number-typed argument; static signed int64 minimum rejected |
| `Math.floor(x)`, `Math.ceil(x)` | `math.floor(double(x))`, `math.ceil(double(x))` | exactly one statically number-typed argument; `double()` keeps the CEL expression valid for int-backed `number` inputs |
| 🆕 `Math.round(x)` | `cel.bind(__t, double(x), … math.floor(__t + 0.5))` | special lowering that preserves JavaScript negative-half ties and signed zero; does not emit CEL `math.round` |
| 🆕 `Math.trunc(x)` | `math.trunc(double(x))` | exactly one statically number-typed argument; `double()` keeps the CEL expression valid for int-backed `number` inputs |
| `Math.sign(x)` | `math.sign(x)` | exactly one statically number-typed argument; static negative zero rejected |
| 🆕 `Math.sqrt(x)` | `math.sqrt(x)` | exactly one statically number-typed argument |

`Math.round(x)` is accepted, but celscript does not lower it to CEL `math.round(x)`. JavaScript rounds negative half ties toward positive infinity and preserves `-0`, while CEL `math.round(x)` rounds ties away from zero. The compiler emits an equivalent `cel.bind`/`math.floor` expression with a signed-zero guard instead.

Math calls that rely on JavaScript defaults, ignored extra arguments, or non-number `ToNumber` coercion are **rejected**. `Math.pow`, `Math.log`, `Math.exp`, and trig functions are also **rejected** — they aren't in the cel-go math extension, so emitting them would violate the capability-envelope principle.

## Function calls

| TS | CEL output | Notes |
|---|---|---|
| `size(x)`, `matches(s, p)` | identical | whitelisted builtins from `@mike-north/celscript-core/builtins` |
| `startsWith(s, p)`, `endsWith(s, p)`, `contains(s, sub)` | identical | exactly two string arguments; function-form builtins (method forms also accepted) |
| 🆕 `int(x)`, `uint(x)` | `int(math.round(x))`, `uint(math.round(x))` | coerce `double` → `int64`/`uint64` rounding **HALF_UP** (nearest, ties away from zero). Exceptions: integer-valued literal args (`int(5)` → `5`), string-parse args (`int("42")`), and integer-producing args (`int(Math.floor(x))` → no extra `math.round`) pass through without a wrapper. `uint` additionally rejects statically negative operands. Overflow (`\|x\| ≥ 2^63`) throws at CEL runtime — see ESLint rule `no-unsafe-int-coercion`. Configurable rounding modes tracked in [#106](https://github.com/mike-north/celscript/issues/106). |
| 🆕 `double(x)` | identical | explicit CEL `double` cast |

## Type casts (JS constructor form)

| TS | CEL output | Notes |
|---|---|---|
| 🆕 `String(x)` | `string(x)` | JS-style cast for statically string, boolean, or **integer-valued** operands (integer-valued literal or `int()`/`uint()`-wrapped). `String(x)` where `x` is a dynamic `number`/`double` is **rejected** — JS `Number::toString` and CEL `string(double)` diverge for large/small/scientific-notation values, `Infinity`, and `-0`; use `String(int(x))` for integer-decimal formatting. |
| 🆕 `Number(x)` | `double(x)`; static `Number(-0)` emits `-0.0` | only for statically number operands. Use explicit `double(x)` when you want CEL runtime parsing/casting |
| 🆕 `Boolean(x)` | `bool(x)` | only for statically boolean operands; JS truthiness coercion is rejected |

Unknown identifier calls (anything not in the whitelist or a recognised method) emit `CEL003 NON_WHITELISTED_CALL`.

## Optional chaining & nullish coalescing

| TS | CEL output | Notes |
|---|---|---|
| 🆕 `a?.b` | `a == null ? null : a.b` | trivial receivers guard without a bind — CEL is side-effect-free, so repeating the receiver is free; in operand position the ternary is parenthesized (`(a == null ? null : a.b) == "x"`) |
| 🆕 `a?.[i]` | `a == null ? null : a[i]` | optional element access |
| 🆕 `a?.b.c` | `a == null ? null : a.b.c` | chain after `?.` continues normally (matches JS — only one null guard per `?.`) |
| 🆕 `a?.b?.c` | `a == null ? null : (a.b == null ? null : a.b.c)` | nested guards, one per `?.`; a non-trivial root binds once (`cel.bind(__t1, E, __t1 == null ? null : (__t1.b == null ? null : __t1.b.c))`) and the rest of the chain stays bind-free |
| 🆕 `a ?? d` | `a == null ? d : a` | nullish coalescing — `d` when `a` is null, else `a`; a declared optional field needs a presence guard; fallback family must match the non-null `a` result family; non-trivial LHS binds (`cel.bind(__t1, E, __t1 == null ? d : __t1)`) |

Declared optional fields inside a required record use a presence branch at each comparison or coalesce site. For example, `a.f ?? d` becomes `has(a.f) && a.f != null ? a.f : d`, while `a.f === null` becomes `has(a.f) && a.f == null`. A missing field stays distinct from an explicit `null`. A bare read, including a bare optional-chain result, is rejected when its final field is optional. Optional fields at the top level of `Context`, including root-destructured bindings, are rejected because CEL cannot test whether a bare variable exists. Put such fields in a required record or supply a defined value before evaluation.

Destructuring a declared optional key from any record is rejected, including a binding with a default. Read the field where its absence can be handled, such as `ctx.a.f ?? fallback`.

Trivial receivers need no `cel.bind` at all — zones whose only chain/`??` forms are over plain fields don't require the **bindings** extension for them. Only a **non-trivial** root (a ternary, a `??` result, …) introduces a single `cel.bind` (same host extension as `const`) so that receiver is evaluated exactly once; the bound name carries the rest of the chain bind-free.

When `??` directly wraps an optional chain, the seam is fused: the fallback is inlined into each `?.` step's null branch and into a final inline null check, saving one `cel.bind` over the naive composition.

```ts
a?.b ?? d
// → a == null ? d : (a.b == null ? d : a.b)

a?.b?.c ?? d
// → a == null ? d : (a.b == null ? d : (a.b.c == null ? d : a.b.c))
```

Direct strict comparisons between an optional-chain result and `null` are rejected: `a?.b === null`, `a?.b !== null`, and the reversed forms. JavaScript returns `undefined` when the optional receiver is nullish, while the portable CEL lowering uses `null` as its sentinel, so those comparisons can flip truth values. Use `a?.b ?? fallback`, an explicit receiver ternary, or compare against a non-null value.

## Type-only annotations (stripped)

| TS | CEL output | Notes |
|---|---|---|
| `x as T` | `x` | TS-only cast |
| `<T>x` | `x` | legacy assertion syntax |
| `x satisfies T` | `x` | TS structural check |

Note: `x!` (non-null assertion) is **rejected** — its runtime claim ("this isn't null") can't be enforced without `throw`. Use [optional chaining `a?.b`](#optional-chaining--nullish-coalescing) with nullish coalescing (`?? fallback`) for null-safe access, or an explicit receiver ternary using supported strict comparisons before reading the property.

## IIFE → `cel.bind` lift

Immediately-invoked arrow functions desugar to `cel.bind` chains — the same mechanism that lowers block-level `const` declarations:

```ts
((x) => x === "admin")(ctx.user.role)
// → cel.bind(x, user.role, x == "admin")

((a, b) => a > b ? a : b)(ctx.x, ctx.y)
// → cel.bind(a, x, cel.bind(b, y, a > b ? a : b))

((target) => { for (const r of ctx.roles) { if (r === target) return true; } return false; })("admin")
// → cel.bind(target, "admin", roles.exists(r, r == target))
```

The arrow's body can be either an expression or a block (the same shapes that work for `expr<Ctx>((ctx) => …)`). Zero-parameter IIFEs `(() => body)()` simply emit the body.

**Rejections:** rest parameters (`...args`), default values on the parameter (`(x = …) => …`), and arg-count mismatches. CEL has no variadic call form and no lazy-default semantics, so these don't lift cleanly. Destructured parameters (`({ a }) => …`, `([h, t]) => …`) **are** supported — see [Destructuring](#destructuring).

## `Object.keys(m)` idioms

`Object.keys(m)` standalone has no CEL primitive — there's no JavaScript-equivalent ordered "list of map keys" value type. Order-insensitive use sites over statically map/object-shaped receivers have clean CEL forms via map key membership or macros:

| TS | CEL output |
|---|---|
| 🆕 `Object.keys(m).length` | `size(m)` |
| 🆕 `Object.keys(m).some(k => p)` | `m.exists(k, p)` |
| 🆕 `Object.keys(m).every(k => p)` | `m.all(k, p)` |
| 🆕 `Object.keys(m).includes(k)` | `(k in m)` when `k` is statically string-typed or opaque (parenthesized — the call→`in` rewrite must not regroup under `!` or a relation) |

`Object.keys(m).includes(k)` rejects statically non-string keys because JavaScript `Object.keys()` returns string keys, while CEL map membership tests `k` without string coercion. `Object.keys(x)` lifts also reject typed array/tuple/string receivers because JavaScript would enumerate string property names such as `"0"`, while the CEL forms would operate on list values, string contents, or map keys directly. `Object.keys(m).filter(...)` and `.map(...)` are rejected because they return lists, and CEL map-key iteration order is not stable enough to preserve JavaScript's ordered key-array result.

Other `Object.*` methods (`.values`, `.entries`, `.fromEntries`, `.assign`) are rejected — none have faithful CEL lowerings.

## `switch` → ternary chain lift

```ts
export default expr<Context>((ctx) => {
  switch (ctx.role) {
    case "admin": return true;
    case "guest": return false;
    default: return ctx.fallback;
  }
});
```

→ `role == "admin" ? true : role == "guest" ? false : fallback`

**Constraints:**

- Each non-empty `case` / `default` body is exactly `return EXPR;` (a `{ return … }` block is fine).
- A `default` clause is required — the chain of ternaries needs a terminal fallback.
- Case labels must be literals (string / number / boolean / null / `-number`).
- Every returned arm/default expression must share one CEL value family, because the lift emits a nested ternary chain with one result type.
- **Pure fallthrough is supported**: a contiguous run of empty `case` clauses collapses onto the next non-empty arm. `case "admin": case "editor": return true;` lowers to `(role == "admin" \|\| role == "editor") ? true : …`. Single-label arms are unchanged. Fallthrough into `default` is rejected (`CEL015 UNREACHABLE_CASE_FALLTHROUGH`) because `default` already covers every label.
- `const` declarations *before* the switch are allowed and bind into scope of every case's expression.

🆕 **`switch (true) { case <cond>: … }`** is the JS rule-chain idiom — each `case` is an arbitrary boolean predicate (the first match wins). celscript lifts it to nested ternaries without the `discr == label` wrap, so the case labels can be full predicates rather than literal values:

```ts
switch (true) {
  case ctx.action.type === "read":  return !ctx.action.sensitive;
  case ctx.action.type === "write": return ctx.user.role === "admin";
  default: return false;
}
// → action.type == "read" ? !action.sensitive :
//   action.type == "write" ? user.role == "admin" : false
```

## Constrained `for…of` / `for…in` lifts

Imperative-looking loops that follow the *if-return-bool followed by trailing-return-bool* pattern lift to `.exists` or `.all` macros so authors get a clean CEL output without having to know about macro callbacks:

```ts
// Existence check (early return true / trailing return false)
for (const r of ctx.roles) {
  if (r === "admin") return true;
}
return false;
```

→ `roles.exists(r, r == "admin")`

```ts
// Universal check (early return false / trailing return true)
for (const r of ctx.roles) {
  if (!(r === "blocked")) return false;
}
return true;
```

→ `roles.all(r, r == "blocked")` (the `!` is unwrapped from the condition)

```ts
// for-in over a map iterates keys — matches CEL's .exists/.all on a map
for (const k in ctx.labels) {
  if (k === "env") return true;
}
return false;
```

→ `labels.exists(k, k == "env")`

**Constraints** (any deviation produces a diagnostic with a hint to use `.some()` / `.every()` callbacks directly):

- Loop variable is a single `const` identifier — `let` is rejected; destructured loop vars emit `CEL019` (destructure inside the loop body instead)
- Loop body is a block containing exactly one statement: `if (cond) return <bool>;`
- The if has no `else` branch
- The trailing return is the opposite bool literal — same value would be a no-op
- No `break`, `continue`, or nested loops
- `const` declarations are allowed before the loop and bind in scope of the predicate
- **`for-in` over a typed array or union-with-array-branch is rejected** — JS `for-in` over an array yields index strings (`"0"`, `"1"`, …), while CEL `.exists/.all` iterates values; the guard is union-aware, so `string[] | Record<string, boolean>` also rejects. Use `for-of` for value iteration.
- **`for-in` over a nullable receiver is rejected** — JS `for-in null` is a no-op (loop body never executes), while CEL `.exists` on a `null` receiver errors; narrow or guard the receiver type before entering the loop.

## Const bindings

```ts
export default expr<Ctx>((ctx) => {
  const isAdmin = ctx.user.role === "admin";
  const isAdult = ctx.user.age >= 18;
  return isAdmin || (isAdult && ctx.req.method === "GET");
});
```

→

```cel
cel.bind(isAdmin, user.role == "admin",
  cel.bind(isAdult, user.age >= 18,
    isAdmin || (isAdult && req.method == "GET")))
```

**Rules**

- `const` only (never `let` or `var`).
- Each declaration is `const NAME = …;` OR a flat destructuring pattern — `const { a, b } = obj;` / `const [a, b] = arr;` — see [Destructuring](#destructuring) below.
- Block must end with a single `return <expression>;`.
- Later initializers can reference earlier names (matches JS top-to-bottom scoping).
- Works inside macro callbacks too — `.some/.every/.filter/.map((x) => { const y = …; return …; })` nests `cel.bind` inside the macro.

Requires the **bindings** extension to be enabled on the host CEL environment.

## Destructuring

Flat object and array destructuring is supported in `const` declarations and IIFE parameters. Each named binding becomes one `cel.bind` step in a chain; the receiver is wrapped in a temp bind (`__tN`) only when it's non-trivial.

```ts
export default expr<Ctx>((ctx) => {
  const { user, req } = ctx;
  const { role = "guest" } = user;
  return role === "admin" || req.method === "GET";
});
```

→

```cel
cel.bind(role, user.role == null ? "guest" : user.role,
  role == "admin" || req.method == "GET")
```

🆕 The `user` / `req` self-binds from the context destructure are elided — a `cel.bind(N, N, …)` shadows the name with its own value, so the wrapper adds nothing (identity-bind elision). Renamed or defaulted bindings (like `role` above) keep their bind.

**Supported sub-shapes:**

| TS | CEL |
|---|---|
| `const { a, b } = obj` | `cel.bind(a, obj.a, cel.bind(b, obj.b, …))` |
| `const { a: foo } = obj` | `cel.bind(foo, obj.a, …)` |
| `const { a = D } = obj` | `cel.bind(a, obj.a == null ? D : obj.a, …)` when `a` cannot be `null`; nullable sources are rejected, and `D` must share the source property's CEL value family |
| `const [a, b] = arr` | `cel.bind(a, arr[0], cel.bind(b, arr[1], …))`; named slots in statically known tuples must be in-range required elements |
| `const [a, , c] = arr` | `cel.bind(a, arr[0], cel.bind(c, arr[2], …))` (hole skipped); named tuple slots still must be in-range required elements |
| `const [a = D] = arr` | `cel.bind(a, size(arr) > 0 && arr[0] != null ? arr[0] : D, …)` when elements cannot be `null`; nullable elements are rejected, and `D` must share the element's CEL value family |
| `(({ a, b }) => …)(obj)` | Same expansion, with the argument as receiver |

When destructuring directly from the bound context parameter, only identifier-safe object fields are supported: `const { user } = ctx` lowers to a bare `user` field bind. Array destructuring from `ctx`, and non-identifier keys such as `const { "weird-key": v } = ctx`, are rejected because the context root itself has no CEL value.

**Rejections** (each with a targeted hint):

- `...rest` in object or array patterns → `CEL016` (CEL has no portable list-slice or object-exclude)
- Nested patterns `const { a: { b } } = obj` → `CEL017` (use two flat `const`s)
- Computed keys `const { [k]: v } = obj` → `CEL018` (use `const v = obj[k];`)
- Defaults on nullable source properties/elements → `CEL001` (JS defaults only fire for `undefined`, but the portable CEL guard uses `null` for missing values)
- Destructured parameter in a macro callback (`arr.some(({a}) => …)`) → `CEL019` (destructure inside the callback body)
- Destructured `for-of` / `for-in` loop variable → `CEL019` (destructure inside the loop body)

## User-defined helpers (`celFn`)

Wrap a reusable arrow function in `celFn(...)` from `@mike-north/celscript-core` to let it be called from a zone. Every call site is inlined at compile time as a `cel.bind` chain — there's no runtime function call in the compiled CEL.

```ts
// policy-helpers.ts
import { celFn } from "@mike-north/celscript-core";

export const isAdminOrEditor = celFn(
  (user: { role: string }) =>
    user.role === "admin" || user.role === "editor",
);
```

```ts
// policy.ts
import { expr } from "@mike-north/celscript-core";
import { isAdminOrEditor } from "./policy-helpers";

export type Context = {
  user: { role: string };
  req: { method: string };
};

export default expr<Context>((ctx) =>
  isAdminOrEditor(ctx.user) && ctx.req.method === "GET"
);
```

→

```cel
(user.role == "admin" || user.role == "editor") && req.method == "GET"
```

🆕 The trivial argument `ctx.user` is substituted for the helper parameter (no `cel.bind`), and the inlined body is parenthesized because its top-level `||` binds looser than the surrounding `&&`.

**Rules:**

- The helper must be wrapped in `celFn(...)` from `@mike-north/celscript-core`. A locally-named `celFn` is not sufficient — the marker resolves through TypeScript's symbol resolution.
- Each parameter must be a plain identifier. Rest, default, destructured, and function-typed parameters all emit `CEL013 HELPER_PARAMETER_INVALID`.
- The helper body must satisfy the celscript subset — same restrictions as a zone body. Violations emit `CEL012 HELPER_BODY_INVALID` *at the call site*, prefixed with the helper's name.
- Direct and mutual recursion between helpers are rejected with `CEL012`. CEL has no recursion. (The tail-call recursion fold in [`spec/90-future-work.md § 90.3`](../spec/90-future-work.md#903-tail-call-recursion--iteration-fold) will be the successor path for tail-recursive shapes.)
- Calling an external function that isn't a `celFn` helper emits `CEL011 NON_CELFN_HELPER` with a pointer at `celFn`.
- Aliased imports (`import { isAdmin as adminCheck }`) inline correctly through the alias chain.
- Transitive calls (a `celFn` body that calls another `celFn`) nest cleanly.

## Tail-call recursion fold

A `celFn` helper that recurses on a shrinking list folds at every call site to a CEL iteration macro. The author writes a familiar recursive predicate; the compiler emits `.exists` / `.all` instead of recursive CEL (which doesn't exist).

```ts
// policy-helpers.ts
import { celFn } from "@mike-north/celscript-core";

export const anyAdminInChain = celFn((roles: string[]): boolean => {
  if (roles.length === 0) return false;
  const [head, ...tail] = roles;
  if (head === "admin") return true;
  return anyAdminInChain(tail);
});
```

```ts
// policy.ts
import { expr } from "@mike-north/celscript-core";
import { anyAdminInChain } from "./policy-helpers";

export type Context = { roles: string[] };
export default expr<Context>((ctx) => anyAdminInChain(ctx.roles));
```

→ `roles.exists(head, head == "admin")`

**Three recognized shapes:**

| Helper body | CEL at call site |
|---|---|
| `if (xs.length === 0) return false; const [h, ...t] = xs; if (P) return true; return SELF(t);` | `<arg>.exists(h, P)` |
| `if (xs.length === 0) return true;  const [h, ...t] = xs; if (P) return false; return SELF(t);` | `<arg>.all(h, !P)` |
| `if (xs.length === 0) return true;  const [h, ...t] = xs; if (!P) return false; return SELF(t);` | `<arg>.all(h, P)` (the `!` is unwrapped for the natural form) |

**Constraints:**

- At least one parameter — the iterable in position 0. Extra parameters (position 1+) are accepted; each is classified by usage in the predicate (see Multi-parameter helpers below).
- The body must be exactly 4 statements: length-zero guard, head/tail destructure, predicate arm, recursive return.
- The recursive call must be in **tail position** (`return SELF(tail, …);`). A call wrapped in any expression (e.g. `return SELF(tail) || X;`) emits `CEL020 RECURSION_NOT_TAIL_CALL`.
- The recursive call's first argument must be exactly the destructured `tail` binding; positions 1+ must pass each extra helper parameter unchanged. Passing the original list (`SELF(roles)` instead of `SELF(tail)`) or mutating an extra parameter emits `CEL021 RECURSION_SHAPE_UNSUPPORTED`.
- Base case and predicate arm must return **opposite booleans** — otherwise there's no way to map to `.exists` vs `.all`.

The array-rest destructure (`[head, ...tail]`) is **uniquely accepted** inside the tail-call shape. The recognizer matches it syntactically and consumes it — the lowered CEL never emits a list slice. Outside the tail-call shape, array rest still emits `CEL016 DESTRUCTURE_REST_UNSUPPORTED` (CEL has no portable list-slice).

### Multi-parameter helpers

Extra parameters beyond the iterable are classified by syntactic use in the predicate body:

- **Value-typed** (the parameter never appears as a callee) — bound via `cel.bind` around the macro call so the name is in scope inside the callback. The call-site argument may be any celscript-subset expression.

```ts
export const anyAbove = celFn(
  (items: number[], threshold: number): boolean => {
    if (items.length === 0) return false;
    const [head, ...tail] = items;
    if (head > threshold) return true;
    return anyAbove(tail, threshold);
  },
);

// anyAbove(ctx.scores, ctx.min)
// → cel.bind(threshold, min, scores.exists(head, head > threshold))
```

- **Function-typed** (the parameter appears as a `CallExpression` callee) — the call-site argument must be an inline arrow OR an identifier resolving to a `celFn(...)` helper. The arrow's body is inlined at each `pred(args)` call site inside the predicate.

```ts
export const anyMatching = celFn(
  (items: Item[], predicate: (i: Item) => boolean): boolean => {
    if (items.length === 0) return false;
    const [head, ...tail] = items;
    if (predicate(head)) return true;
    return anyMatching(tail, predicate);
  },
);

// anyMatching(ctx.items, (n) => n.kind === "leaf")
// → items.exists(head, cel.bind(n, head, n.kind == "leaf"))

// anyMatching(ctx.items, isLeaf) where isLeaf = celFn((n) => …)
// → same shape; isLeaf's arrow is the inlining target
```

Passing a non-inlineable value (a runtime function reference from the Context, an external function from a non-`celFn` module) for a function-typed parameter emits `CEL013 HELPER_PARAMETER_INVALID`.

## String domain assertions (`BmpString` / `AsciiString` / `assumeStringDomain`)

JavaScript indexes strings by **UTF-16 code unit**; CEL indexes by **Unicode code point**. They agree only when every code point is ≤ U+FFFF (the Basic Multilingual Plane, BMP) — outside the BMP (astral characters such as emoji), UTF-16 encodes a single code point as two surrogate units. So `.length`, `substring`, `charAt`, `indexOf`, `lastIndexOf`, and `slice` are value-equivalent between JS and CEL **only** when the operand is statically guaranteed BMP or ASCII.

celscript makes this guarantee explicit through two mechanisms:

**Per-field branded types** (from `@mike-north/celscript-core`):

```ts
import type { BmpString, AsciiString } from "@mike-north/celscript-core";

export type Context = {
  name: BmpString;   // caller promises: only code points ≤ U+FFFF
  code: AsciiString; // caller promises: only code points ≤ U+007F (stricter)
};
```

- `BmpString = string & { [brand]: "BmpString" }` — guarantees BMP-only content.
- `AsciiString = string & { [brand]: "AsciiString" }` — guarantees ASCII-only content (a stricter subtype that also unambiguously defines case-mapping, for future ASCII `toLowerCase`/`toUpperCase`/`trim` support in Phase 2b).

**Compile-wide assertion** (in `compile()` options):

```ts
compile(src, { assumeStringDomain: "bmp" });  // all plain strings treated as BMP
compile(src, { assumeStringDomain: "ascii" }); // all plain strings treated as ASCII
```

This is the same trust boundary as `ctx.age: number` — celscript cannot verify the runtime value, but the author guarantees it. When an index-exposing string op fires under a domain assertion, the compiled zone records a `string-domain` entry in `assumedPreconditions` so the host can surface the requirement.

Without a domain assertion, calling `.length` on a plain `string` rejects unless the `advanced-strings` pack is enabled (which lowers to `strings16.length`). `.substring`, `.slice`, and `.charAt` reject without a domain assertion and are **not** pack-enabled (lone-surrogate wall — they can return a substring that is a lone surrogate, which has no valid CEL string representation). `.indexOf` and `.lastIndexOf` reject without **both** a domain assertion **and** without the `advanced-strings` pack; with the pack enabled they lower to `strings16.indexOf` / `strings16.lastIndexOf`. Boolean methods (`startsWith`, `endsWith`, `contains`, `matches`) and `split` (with a non-empty separator) are **not** index-exposing and always lower on a plain string without a domain assertion.

**Index query via the `advanced-strings` pack:** `.indexOf` and `.lastIndexOf` can also be used on arbitrary text (including astral / supplementary-plane characters) without a domain assertion when the `advanced-strings` pack is enabled. The pack lowers to `strings16.indexOf` / `strings16.lastIndexOf`, which use UTF-16 code-unit semantics matching JavaScript. `.substring`, `.slice`, and `.charAt` are **not** pack-enabled even with `advanced-strings` — see the [lone-surrogate wall note](#advanced-strings) in the Extension packs section.

See [`spec/10-subset.md`](../spec/10-subset.md) for the normative rules and [`docs/js-cel-divergences.md`](./js-cel-divergences.md) for the UTF-16 divergence rationale.

## Time and bytes (branded value types)

CEL's `timestamp`, `duration`, and `bytes` primitives have no native TypeScript equivalent. celscript bridges them with three branded types in `@mike-north/celscript-core` — `string`-shaped at the type level, distinguished by phantom brand symbols.

```ts
import { expr, timestamp, duration } from "@mike-north/celscript-core";
import type { Timestamp, Duration } from "@mike-north/celscript-core";

export type Context = {
  event: { at: Timestamp };
  window: Duration;
};

export default expr<Context>((ctx) =>
  ctx.event.at + ctx.window >= timestamp("2026-01-01T00:00:00Z") &&
  ctx.event.at.getFullYear() === 2026
);
```

→

```cel
event.at + window >= timestamp("2026-01-01T00:00:00Z") &&
event.at.getFullYear() == 2026
```

**Constructors** (literal validation at compile time; non-literals pass through to CEL runtime parsing):

- `timestamp(iso)` → `timestamp("<iso>")` — validates RFC 3339 grammar
- `duration(d)` → `duration("<d>")` — validates CEL duration grammar (`60s`, `1h30m`, `100ms`, `-2h`)
- `bytes(b)` → `bytes(b"<b>")` — CEL byte-literal syntax; non-printable bytes escaped as `\xHH`

**Operators.** Comparison and equality between two branded values of the same type pass through. Branded arithmetic is limited to the timestamp/duration/bytes pairs below. Mixing a branded type with a plain `string` / `number` / `Date` in `===` or `!==` is rejected by the brand-disagreement check with `CEL010 STATIC_TYPE_MISMATCH` — even though the brand is structurally a string, the CEL runtime representations diverge.

```ts
// Allowed
ctx.start < ctx.end                  // Timestamp < Timestamp
ctx.start + duration("1h")           // Timestamp + Duration → Timestamp
ctx.end - ctx.start                  // Timestamp - Timestamp → Duration

// Rejected with CEL010
ctx.event.at === "2026-01-01T00:00:00Z"   // Timestamp vs string
ctx.event.at === ctx.window               // Timestamp vs Duration
```

**Accessors.** Each accessor takes zero arguments and lowers identically:

| Receiver | Methods |
|---|---|
| `Timestamp` | `.getFullYear()`, `.getMonth()`, `.getDate()`, `.getHours()`, `.getMinutes()`, `.getSeconds()`, `.getMilliseconds()`, `.getDayOfWeek()`, `.getDayOfYear()` |
| `Duration` | `.getHours()`, `.getMinutes()`, `.getSeconds()`, `.getMilliseconds()` |

The accessors are type-level declarations on the branded types — they exist so the TypeChecker accepts the call inside a zone. **Local eval via `expr(...).eval(ctx)` is NOT faithful for branded-type operations**: at JS runtime the underlying value is a plain string, so:

- **Accessor methods** (`.getFullYear()`, `.getHours()`, etc.) throw — the methods don't exist on strings.
- **Arithmetic** (`t + d`, `t1 - t2`) is JS string concatenation/subtraction, not CEL time arithmetic. (Subtraction on two non-numeric strings yields `NaN`.)
- **Comparison** (`<`, `<=`, `>`, `>=`) on two `Timestamp` strings happens to agree with CEL ordering **only** when both values are well-formed RFC 3339 strings in the same timezone — lexicographic sort coincides with calendar ordering on that subset. Mixing offsets breaks this; treat the agreement as a coincidence, not a guarantee.
- **Equality** (`===`, `!==`) is plain string equality, which agrees with CEL when both sides are byte-for-byte identical.

**Arithmetic results widen to `string`.** TS's `+` and `-` on string-extended types return `string`, so the brand is NOT preserved through arithmetic: `const future = t + d;` has TS type `string`, even though CEL evaluates the same expression as a timestamp. Downstream `future === otherTimestamp` therefore trips the brand-disagreement check (`CEL010`). Workarounds: re-wrap (`timestamp(future)`), assert (`future as Timestamp`), or compare via accessors.

Treat local eval as a tool for testing the zone's logical structure (which branches fire on which inputs) rather than for asserting time/byte values. Tests that exercise arithmetic or accessors should run against a real CEL runtime.

## Entry-point shape

```ts
import { expr } from "@mike-north/celscript-core";

export type Context = { /* … */ };   // recommended but optional
export default expr<Context>((ctx) => /* expression */);
```

The compiler keys off `export default expr(…)`. The `Context` name is a convention authors can pick — inline `(ctx: { foo: string }) => …` works just as well.

---

## What's deliberately rejected

See the "Won't support" table in [language-roadmap.md](./language-roadmap.md#wont-support-with-the-conceptually-identical-replacement) for the full list with rationale. Highlights:

- `==`, `!=` (coercion) → use `===`, `!==`
- `let`, `var` (reassignability/hoisting) → use `const`
- `x!` (non-null assertion) → use optional chaining or explicit null handling
- `'foo' in [array]` (JS-`in` over array) → use `.includes(x)`
- non-string `in` keys over objects/maps → use an explicit string key before entering the CEL zone
- binary numeric operators on statically non-numeric operands → use explicit numeric fields or casts before entering the CEL zone
- regex literals → use `matches(s, "pattern")`
- `instanceof`, `typeof`, `delete`, `void`, `new`, `++`/`--`, compound assignment, async, classes, `try`/`catch`
- `Math.pow`, `Math.log`, `Math.exp`, trig — not in cel math extension
- 🆕 `BigInt` literals (`1n`) — CEL's `int` is signed 64-bit; use `int("…")` for parsing larger numeric strings

---

## Extension packs

Extension packs unlock string operations on arbitrary text (including astral / supplementary-plane characters) that cannot lower to base CEL without host cooperation. Enable a pack by passing its name to the `packs` compile option:

```ts
import { compile } from "@mike-north/celscript-compiler";

const result = compile(src, { packs: ["advanced-strings"] });
```

When a lowering fires via a pack, the compiled zone records the pack name in `requiredPacks`. The CEL host must register the corresponding host functions — celscript's own Go/wasm evaluator does this automatically.

### `advanced-strings`

Registers the `strings16.*` function namespace in the CEL host, providing UTF-16-indexed string operations. These are value-equivalent to JavaScript for all text including astral characters (where CEL's built-in `size(string)` and index-based methods diverge from JavaScript's UTF-16 model).

| Capability unlocked | CEL form | Notes |
|---|---|---|
| `.length` on any `string` | `strings16.length(s)` | UTF-16 code-unit count — matches JavaScript `s.length` for all text including astral characters (e.g. `"a👋b".length === 4`). Domain assertions take precedence: if a domain assertion is also active, `.length` still lowers to `size()`. |
| `.indexOf(sub[, from])` on any `string` | `strings16.indexOf(s, sub[, from])` | UTF-16 code-unit index — matches JavaScript `s.indexOf(sub[, from])` for all text including astral characters. Keystone: `"a👋b".indexOf("b") === 3` (UTF-16; base-CEL code-point indexing would give `2`). The `fromIndex`, if provided, must be a literal `int` or a dynamic `int(...)`-wrapped value. `s.indexOf("", from)` is accepted (strings16 clamps offset to string length, matching JS). |
| `.lastIndexOf(sub[, from])` on any `string` | `strings16.lastIndexOf(s, sub[, from])` | UTF-16 code-unit index, backwards search — matches JavaScript `s.lastIndexOf(sub[, from])` for all text including astral characters. Same rules as `indexOf`. |

**Lone-surrogate wall — why `substring`/`slice`/`charAt` are NOT pack-enabled:** JavaScript's `substring`, `slice`, and `charAt` operate on UTF-16 code units and can return a lone surrogate (e.g. `"a👋b".substring(0,2)` → `"a\uD83D"`). A lone surrogate is not a valid Unicode scalar value and has no valid CEL string representation. Emitting such a value would violate value-equivalence (P1) — the host fn cannot return a value that JS would, because CEL strings cannot represent it. Accordingly, these methods remain **BMP/ASCII-domain-only** regardless of whether `advanced-strings` is enabled.

**Host registration requirement:** a conforming CEL host must register the following functions. The celscript Go/wasm evaluator registers all of them automatically when loaded. For custom cel-go environments:

```go
env, _ := cel.NewEnv(
  // ...standard extensions...
  // strings16.length — UTF-16 code-unit count
  cel.Function("strings16.length",
    cel.Overload("strings16_length_string",
      []*cel.Type{cel.StringType}, cel.IntType,
      cel.UnaryBinding(func(v ref.Val) ref.Val {
        s, ok := v.(types.String)
        if !ok {
          return types.NewErr("strings16.length expects a string")
        }
        n := 0
        for _, r := range string(s) {
          n += utf16.RuneLen(r)
        }
        return types.Int(n)
      }),
    ),
  ),
  // strings16.indexOf — UTF-16 indexOf (2-arg and 3-arg fromIndex overloads)
  // semantics: matches JS String.prototype.indexOf
  strings16IndexOfOption(),
  // strings16.lastIndexOf — UTF-16 lastIndexOf (2-arg and 3-arg fromIndex overloads)
  // semantics: matches JS String.prototype.lastIndexOf
  strings16LastIndexOfOption(),
)
```

See `tools/cel-eval-go/main.go` for the complete `strings16IndexOfOption()` and `strings16LastIndexOfOption()` implementations, including JS-compatible `fromIndex` clamping for both the 2-arg and 3-arg overloads.

---

## CEL runtime requirements

The compiled CEL relies on three standard extension libraries being enabled on the host:

- **strings** — `trim`, `split`, `replace`, `contains`, `startsWith`, `endsWith`, `matches`, `substring`
- **math** — `math.least`, `math.greatest`, `math.abs`, `math.floor`, `math.ceil`, `math.round`, `math.trunc`, `math.sign`, `math.sqrt`, bitwise helpers
- **bindings** — `cel.bind` (every `const` declaration uses this)

Example for cel-go:

```go
env, _ := cel.NewEnv(
  cel.Variables(...),
  ext.Strings(),
  ext.Math(),
  ext.Bindings(),
)
```

Zones compiled with extension packs additionally require the pack's host functions (see [Extension packs](#extension-packs) above).

---

## Change log

When a new batch lands, append an entry here so the diff between releases is visible.

| Date | Batch | Additions |
|---|---|---|
| 2026-12-17 | Declared result type | **`expr<Context, R>(…)`** declares the type of the value a snippet returns; `Expression<Context, R>.eval` returns `R` (default `unknown`, so existing snippets are unchanged). The arrow's own annotation `(ctx): R =>` is now checked too. **New diagnostic `RESULT_TYPE_MISMATCH` (`CEL025`)** when a returned value isn't assignable to `R`. Branded values check by their CEL type (`Timestamp - Timestamp` is a `Duration`; a `Timestamp` doesn't satisfy `string`). An unresolved `R` rejects. Emitted CEL is unchanged. |
| 2026-06-11 | Chain/nullish bind elision | Optional chains and `??` over **trivial receivers** (identifier / static member chain) now lower to guarded ternaries with no `cel.bind`: `a?.b` → `a == null ? null : a.b`, `a ?? d` → `a == null ? d : a`, seam-fused `a?.b ?? d` → `a == null ? d : (a.b == null ? d : a.b)`. CEL is side-effect-free, so repeating a trivial receiver in the guard is free. Non-trivial roots bind **once** (the bound `__tN` is itself trivial, so the rest of the chain stays bind-free) instead of once per `?.`. Bare ternaries are parenthesized in operand positions per the context-tier rule. Sourcemaps: both occurrences of a repeated receiver map to the receiver's source range. |
| 2026-06-11 | Lowering simplification — identity-bind elision + trivial-argument substitution | Emitted CEL is substantially smaller and closer to the source. **Identity-bind elision**: `cel.bind(N, N, body)` — the shape every context destructure produces (`const { user } = ctx`), plus same-name const aliases and same-name IIFE/helper arguments — now elides to `body`. **Trivial-argument substitution**: a `celFn` call whose argument is a trivial expression (identifier / static member chain) now inlines by substituting the parameter references instead of binding — `isAdmin(ctx.user)` → `user.role == "admin"`; the tail-call fold's inlined predicate parameters get the same treatment (`items.exists(head, head > 2)`). Inner constructs that rebind the name mask the substitution; substituted bodies are parenthesized when they land in an operand position whose operator binds at least as tightly as the body's loosest operator. Substituted occurrences map to the call-site argument in sourcemaps. Non-trivial arguments and renamed bindings keep their `cel.bind` exactly as before. |
| 2026-06-11 | `.includes()` precedence fix | The `.includes()` → CEL `in` lowering is now parenthesized (`(v in arr)`, `(k in m)`): the rewrite turns a TS call (atomic precedence) into a binary `in`, so `!arr.includes(v)` previously emitted `!v in arr`, which CEL parses as `(!v) in arr` and errors at runtime (found by the new differential fuzz suite). |
| 2026-06-11 | CEL reserved-word identifiers + synthetic-bind hygiene | **New diagnostic `RESERVED_CEL_IDENTIFIER` (`CEL024`)**: binding names that become CEL identifiers (`const` names, destructured names, IIFE / macro callback / `celFn` parameters, loop variables) reject when they are CEL reserved words (`as`, `loop`, `namespace`) — previously the compiler emitted `cel.bind(loop, …)`, which fails to parse at evaluation time. Context fields named with reserved words also reject (top-level CEL variables are unreferenceable by any other spelling). **Member access** on non-root receivers lowers to index form (`obj.loop` → `obj["loop"]`), and the `has()` lift falls back to plain `in` membership for reserved-word / non-identifier keys (`has(obj.loop)` would not parse). **Synthetic bind names** (`__t1`, `__t2`, …) now skip any `__tN` the author wrote — previously a user `const __t1` referenced inside a synthetic bind body was silently captured, producing a wrong value (P1 violation). The Go/wasm evaluator also now enables the CEL `bindings` extension, and a new wasm-gated conformance suite covers `cel.bind`-producing lowerings end to end. |
| 2026-06-04 | `advanced-strings` pack — `strings16.indexOf` / `strings16.lastIndexOf` ([#89](https://github.com/mike-north/celscript/issues/89)) | The `advanced-strings` pack now enables JS-compatible UTF-16 `indexOf`/`lastIndexOf` on arbitrary text. Enabling `compile(src, { packs: ["advanced-strings"] })` lowers `s.indexOf(sub[, from])` and `s.lastIndexOf(sub[, from])` on any plain `string` to `strings16.indexOf(s, sub[, from])` / `strings16.lastIndexOf(s, sub[, from])` — UTF-16 code-unit indices, value-equivalent to JavaScript for all text including astral / supplementary-plane characters (e.g. `"a👋b".indexOf("b") === 3`; base-CEL code-point indexing would give `2`). The pack also accepts `s.indexOf("", from)` / `s.lastIndexOf("", from)` (the G6 clamping divergence does not apply because strings16.* clamp offset to string length, matching JS). `.substring`, `.slice`, and `.charAt` are **not** pack-enabled due to the lone-surrogate representability wall (see the Extension packs section). A conforming CEL host must register `strings16.indexOf` (2-arg + 3-arg overloads) and `strings16.lastIndexOf` (2-arg + 3-arg overloads); the celscript Go/wasm evaluator does this automatically. Fully addresses [#89](https://github.com/mike-north/celscript/issues/89) for index-query operations. |
| 2026-06-03 | `advanced-strings` pack — `strings16.length` ([#89](https://github.com/mike-north/celscript/issues/89) partial) | First extension pack with host functions. Enabling `compile(src, { packs: ["advanced-strings"] })` lowers `s.length` on a plain `string` to `strings16.length(s)` — UTF-16 code-unit count, value-equivalent to JavaScript `.length` for all text including astral / supplementary-plane characters (emoji, etc.). No BMP/ASCII domain assertion required. The compiled zone declares `advanced-strings` in `requiredPacks`; a conforming CEL host must register `strings16.length`. Without the pack (and without a domain assertion), `s.length` continues to reject with `PACK_REQUIRED` (`CEL023`). This is the first pack whose output requires host registration (P2 restatement from the extension-packs design is now active for zones that opt in). Partially addresses [#89](https://github.com/mike-north/celscript/issues/89) — `strings16.indexOf`/`strings16.lastIndexOf` follow in a subsequent change. |
| 2026-06-03 | String base tier follow-up (Phase 2b) | **String relational ordering** (`<`/`<=`/`>`/`>=`): now lowers to CEL when both operands are statically BMP or ASCII (a `BmpString`/`AsciiString` field or `assumeStringDomain`). For BMP, UTF-16 code-unit order equals Unicode code-point order. Without both operands meeting the assertion, rejects with `PACK_REQUIRED` (`CEL023`). The zone records a `string-domain` precondition (deduped per domain value). **`toLowerCase`/`toUpperCase`/`trim`**: now lower to `lowerAscii()`/`upperAscii()`/`trim()` under a **stricter ASCII assertion** (`AsciiString` field or `assumeStringDomain: "ascii"`) — BMP is insufficient because JS does full-Unicode case mapping and whitespace trimming. Without an ASCII assertion, rejects with `PACK_REQUIRED` (`CEL023`). Extra arguments to these methods always reject with `DISALLOWED_SYNTAX`. Closes the ASCII portion of [#98](https://github.com/mike-north/celscript/issues/98). Both additions are purely additive unlocks of previously-rejected forms. |
| 2026-06-01 | String base tier (Phase 2) | New `BmpString` / `AsciiString` refinement types (exported from `@mike-north/celscript-core`) and the `assumeStringDomain: "ascii" \| "bmp"` compile option let UTF-16-indexed string APIs lower to base CEL when the operand is statically guaranteed BMP/ASCII (where UTF-16 code units equal Unicode code points). **`.length`** lowers to `size()` under a domain assertion; without one it rejects with `PACK_REQUIRED` (`CEL023`). **Tightening (P1 correctness):** `substring`, `slice`, `charAt`, `indexOf`, and `lastIndexOf` previously lowered on a plain `string` but are UTF-16-vs-code-point divergent for astral text. They now **require** a domain assertion and reject without one (`CEL023`). Boolean methods (`startsWith`, `endsWith`, `contains`, `matches`) and `split` are unaffected. When a domain-asserted string op fires, the zone records a `string-domain` entry in `assumedPreconditions`. Structural rejections (reversed `substring` bounds, negative `slice` indices, etc.) are unchanged. String relational ordering (`<`/`>`) and ASCII `toLowerCase`/`toUpperCase`/`trim` remain deferred. |
| 2026-05-31 | Value-equivalence gap sweep (G0–G6) | **G0** — `int()`/`uint()` JS reference now rounds half-away-from-zero (matching compiled `int(math.round(x))`); the spec already stated HALF_UP and the core reference implementation is now consistent. **G1** — `for-in` over a union-with-array-branch receiver rejected (JS yields index strings, CEL iterates values); `for-in` over a nullable/undefinable receiver rejected (JS no-op vs CEL runtime error); `in` over a union-with-array-branch receiver rejected (`CEL009`). **G2** — dynamic `number` arguments to `.charAt`, `.indexOf`/`.lastIndexOf` offset, `.substring`/`.slice` bounds now require `int(...)` wrapping (`uint(...)` is not accepted in string positions — CEL string functions have int-only overloads). **G3** — int-domain operands in `+`/`-`/`*`: an integer-literal sibling emits as CEL `int` (not `double`) so overloads match; mixing an int-domain operand with a non-integer-valued `double` is rejected; `/` always coerces int-domain operands via `double(...)`. **G4** — template `${null}` and `String(null)` emit `"null"` rather than calling CEL `string(null)` (which has no overload); `T\|null` slots emit `(v == null ? "null" : string(v))`. **G5** — `String(x)` and template `${x}` where `x` is a dynamic `number`/`double` are rejected (JS `Number::toString` and CEL `string(double)` / Go `strconv.FormatFloat` diverge; use `String(int(x))` for integer-decimal formatting). **G6** — `s.indexOf("", offset)` / `s.lastIndexOf("", offset)` with a static empty-search string and an explicit offset are rejected (JS clamps to length; CEL does not). See [`docs/js-cel-divergences.md`](./js-cel-divergences.md) for the residual `Array.includes(NaN)` and runtime `-0` cases (documented, not rejected). |
| 2026-05-29 | Numeric int/double discipline (#7) | Every TS `number` is a CEL `double`. Arithmetic is double-domain (bit-identical to JS); `/` is real division (`1 / 2` → `0.5`). Integer literals emit as `double` everywhere except int-required slots (comparison/equality operands, list index, bitwise operands, `%` operands, `int()`/`uint()` args, string-method int args). `%` on plain `number` operands now rejects (`CEL001`) — CEL has no `double` modulo; both operands must be statically integer-valued. Dynamic list index (`arr[ctx.n]`) now rejects — use `arr[int(ctx.n)]`. `int(x)` / `uint(x)` round `HALF_UP` (`int(math.round(x))`), except integer-valued literal args, string-parse args, and integer-producing args pass through without a wrapper. New ESLint rule `no-unsafe-int-coercion` flags out-of-range literals passed to `int(...)` (`≥ 2^63` or `< -2^63`) or `uint(...)` (negative or `≥ 2^64`). |
| 2026-05-28 | Math round tie-mode lowering | `Math.round(x)` now lowers through `cel.bind`, `double`, and `math.floor` instead of CEL `math.round(x)`, preserving JavaScript negative-half ties and signed zero. |
| 2026-05-28 | Math min/max negative-zero guard | Static unary `Math.min(-0)` / `Math.max(-0)` now emit `-0.0`; multi-argument `Math.min` / `Math.max` with static `-0` rejects because CEL macros cannot preserve JavaScript's signed-zero tie-breaking. |
| 2026-05-28 | String includes search coercion | String `.includes(v)` now rejects statically non-string search values instead of lowering JavaScript's `ToString` coercion to CEL `.contains(v)`, which requires a string argument. |
| 2026-05-28 | Double-cast CEL-only double math calls | `Math.floor(x)`, `Math.ceil(x)`, and `Math.trunc(x)` now lower as `math.floor(double(x))`, etc., so TS `number` inputs backed by CEL ints still type-check against cel-go's double-only overloads. |
| 2026-05-28 | Math.abs int64-min guard | `Math.abs(-9223372036854775808)` now rejects because JavaScript returns a finite `Number`, but CEL `math.abs()` overflows for the signed int64 minimum. Parenthesized and type-only wrapped forms are rejected too. |
| 2026-05-28 | Math.sign negative-zero guard | `Math.sign(-0)` now rejects because JavaScript preserves `-0`, but CEL `math.sign()` returns zero without distinguishing positive and negative zero. Parenthesized and type-only wrapped forms are rejected too. |
| 2026-05-28 | Tuple absent-slot rejection | Element access and non-defaulted array destructuring now reject statically absent or optional tuple slots. JavaScript would produce `undefined`; CEL has no `undefined`, and direct list indexing can fail before producing a value. Defaulted array destructuring remains supported because it guards the slot with `size()`. |
| 2026-05-28 | Object `in` key validation | Object/map `in` expressions now reject statically non-string keys instead of relying on JavaScript property-key coercion that CEL map membership does not perform. |
| 2026-05-28 | Object.keys receiver validation | `Object.keys(m).{length,some,every,includes}` now requires `m` to be statically map/object-shaped or opaque. Typed array/tuple/string receivers reject because JavaScript enumerates string property names, while the CEL lifts operate on list values, string contents, or map keys directly. |
| 2026-05-20 | Branded value types (#6) | `Timestamp` / `Duration` / `Bytes` from `@mike-north/celscript-core` lower to CEL casts of the same name via the constructors `timestamp(iso)` / `duration(d)` / `bytes(b)`. Literal arguments are validated at compile time (RFC 3339 for timestamps, CEL duration grammar for durations); non-literals pass through to runtime parsing. Accessor methods on `Timestamp` (`.getFullYear()`, `.getMonth()`, `.getDate()`, `.getHours()`, `.getMinutes()`, `.getSeconds()`, `.getMilliseconds()`, `.getDayOfWeek()`, `.getDayOfYear()`) and `Duration` (`.getHours()`, `.getMinutes()`, `.getSeconds()`, `.getMilliseconds()`) pass through as CEL method calls. The new `hasBrandedTypeDisagreement` check rejects cross-brand `===` (e.g. `Timestamp === string`) with `CEL010 STATIC_TYPE_MISMATCH` even though the brand is structurally a string. |
| 2026-05-28 | Nullable destructuring defaults | Defaulted object and array destructuring now rejects nullable source properties/elements. JavaScript defaults fire only for `undefined`, but the portable CEL guard uses `null` for missing values and would otherwise replace explicit `null` with the default. |
| 2026-05-28 | Ordered `Object.keys` outputs | `Object.keys(m).filter(...)` and `.map(...)` now reject because they produce ordered JavaScript arrays, while CEL map-key iteration order is not stable. Order-insensitive idioms remain supported: `.length`, `.some(...)`, `.every(...)`, and `.includes(...)`. |
| 2026-05-27 | Math call constraints | Supported `Math.*` calls now reject unsupported arities and non-number operands instead of relying on JavaScript defaults, ignored arguments, or `ToNumber` coercion that CEL math functions cannot preserve. |
| 2026-05-27 | Object literal `__proto__` guard | Non-computed `__proto__` object-literal keys are rejected so JavaScript's special object-literal semantics are not lowered as a normal CEL map entry. |
| 2026-05-20 | Tail-call recursion fold — Phase 2 (#3) | Multi-parameter recursive `celFn` helpers now fold. Extra parameters beyond the iterable are classified by syntactic use in the predicate: **value-typed** params are bound via `cel.bind` around the macro; **function-typed** params (used as `CallExpression` callees) inline the call-site arrow's body inside the predicate. The call-site argument for a function-typed param must be an inline arrow or an identifier resolving to a `celFn` helper. Passing a non-inlineable value emits `CEL013`. The recursive call's extras must pass through unchanged — mutating one (`SELF(tail, threshold + 1)`) emits `CEL021`. |
| 2026-05-20 | Tail-call recursion fold (#3) | Phase 1: single-parameter (iterable-only) `celFn` helpers whose body matches the shrinking-list shape (`if (xs.length === 0) return BASE; const [h, ...t] = xs; if (P) return EARLY; return SELF(t);`) fold at every call site to `xs.exists(h, P)` or `xs.all(h, …)`. The array-rest destructure is uniquely accepted inside this shape (the recognizer consumes it). Recursion in non-tail position emits `CEL020 RECURSION_NOT_TAIL_CALL`; recursion in tail position but outside the recognized shape emits `CEL021 RECURSION_SHAPE_UNSUPPORTED`. |
| 2026-05-19 | celFn helpers (#4) | Cross-module user-defined helpers via `celFn((...) => …)` from `@mike-north/celscript-core`. Every call site inlines as `cel.bind(p, <arg>, <body>)`; transitive helper calls compose. Helper-body diagnostics are rewritten to point at the call site and prefixed with the helper name. New diagnostics `CEL011 NON_CELFN_HELPER`, `CEL012 HELPER_BODY_INVALID`, `CEL013 HELPER_PARAMETER_INVALID`. Compile API extended with `additionalFiles` for in-memory cross-module imports. |
| 2026-05-28 | Optional-chain null comparisons | Direct `=== null` / `!== null` comparisons on optional-chain results are rejected because JavaScript observes `undefined` for a nullish receiver while the portable CEL lowering uses `null` as its sentinel. |
| 2026-05-28 | Boolean-only logical and ternary slots | `&&`, `\|\|`, `!`, and ternary conditions reject non-boolean, `any`, or `unknown` operands before lowering because CEL boolean operators and ternaries do not perform JavaScript truthiness coercion or operand-returning `&&` / `\|\|` semantics. |
| 2026-05-18 | Switch fallthrough (#2) | Pure fallthrough case clauses lift to OR'd label tests: `case L1: case L2: return E;` → `(DISCR == L1 \|\| DISCR == L2) ? E : …` for the literal-discriminator form, or `(C1 \|\| C2) ? E : …` for `switch(true)`. Single-label arms keep the unwrapped form. Fallthrough into `default` is rejected with the new `CEL015 UNREACHABLE_CASE_FALLTHROUGH`. |
| 2026-05-18 | Destructuring bindings (#8) | Flat object and array destructuring in `const` declarations and IIFE parameters. `const { a, b } = obj;` / `const [a, b] = arr;` expand at compile time into a chain of `cel.bind` steps, one per bound name. Supports renames (`{ a: foo }`), defaults (`{ a = D }`, `[a = D]`), and array holes (`[a, , c]`). Non-trivial receivers introduce a synthetic `__tN` temp. Rest patterns (`CEL016`), nested patterns (`CEL017`), computed keys (`CEL018`), and destructured macro-callback / loop-variable parameters (`CEL019`) are rejected with targeted hints. |
| 2026-05-14 | Bitwise + Object.keys + typeof + switch | Bitwise operators (`& \| ^ << >> ~`) lower to `math.bitAnd`/`bitOr`/`bitXor`/`bitShiftLeft`/`bitShiftRight`/`bitNot` (math extension). `Object.keys(m).{length,some,every,includes}` rewrite to `size(m)` / `m.exists` / `m.all` / `k in m` — receiver-side lift for order-insensitive key checks. `typeof x === "T"` lifts to `type(x) == <celtype>` for `string`/`boolean`/`number` (with int/double disjunction for the latter); `object`/`undefined`/`function`/`symbol`/`bigint` rejected with redirects. `switch` with literal labels lifts to a chain of ternaries; requires a `default` clause and each case must `return`. |
| 2026-05-13 | Tier 3 / P | Optional-chain seam optimization: when `??` directly wraps an optional chain, the fallback is folded into each `?.` step's null branch and into a final inline null check on the chain's value, saving one `cel.bind` over the naive composition. Plain `??` (without an optional chain on the left) is unchanged. |
| 2026-05-13 | Tier 3 / N | IIFE → `cel.bind` lift: `((x, y) => body)(a, b)` lowers to a nested `cel.bind` chain. Supports expression and block bodies (which can themselves contain const declarations or the Tier 3 macro-lift loop). Rejects rest params, default values, destructuring, and arg-count mismatches. |
| 2026-05-13 | Tier 3 / O | Constrained `for-of` / `for-in` lift: `for (const x of/in iter) { if (cond) return <bool>; } return <opposite-bool>;` lowers to `.exists(x, cond)` or `.all(x, !cond)` (with `!` unwrapped when natural). Anything outside the strict shape rejects with a hint pointing at `.some()` / `.every()` callbacks. `const` declarations before the loop bind in scope of the predicate. |
| 2026-05-13 | Tier 3 / M | Optional chaining (`a?.b`, `a?.[i]`, multi-step chains) and nullish coalescing (`a ?? d`) lower to `cel.bind`-guarded expressions. Updates the `x!` rejection message to point at the new feature. |
| 2026-05-13 | Tier 2 / L | `CEL005 TEMPLATE_INTERPOLATION` (previously reserved) now fires: rejects interpolating an `undefined`/`void`, list, map, or other object-typed operand into a template literal. Defined primitives (string/number/bool/null/etc.) and the untyped fallback are unchanged. |
| 2026-05-13 | Tier 2 / K | Template literal cast pruning: `` `hi ${name}` `` with `name: string` now emits `"hi " + name` instead of `"hi " + string(name)`. Non-string operands and the untyped fallback continue to insert the cast. |
| 2026-05-13 | Tier 2 / J | `has()` lift: `"field" in obj` where `obj` has `field` as a statically declared property → `has(obj.field)`. Skipped for inline object literals (their `in` check is membership in a hardcoded set, not field-presence on a value), for variable keys, and for receivers typed as `Record<string, T>` (index signatures don't yield static declarations). |
| 2026-05-13 | Tier 2 / I | New diagnostic `CEL010 STATIC_TYPE_MISMATCH`: rejects `===` / `!==` between operands whose TS types share no values (e.g. `ctx.n === "x"` with `n: number`). Conservative — partial-overlap unions are accepted; untyped operands fall through to the syntactic emitter. |
| 2026-05-13 | Tier 2 / H | `.includes()` dispatch: when the receiver is typed `string`, emits `s.contains(v)` (CEL strings extension); array receiver continues to emit `v in arr`; untyped fallback keeps the array form for backwards compatibility. |
| 2026-05-13 | Tier 2 / G | Foundation upgrade: compiler now builds a `ts.createProgram` with a `TypeChecker` and threads it through the emitter. No user-visible behavior change — all 135 conformance tests pass byte-identical. Unblocks every type-aware Tier 2 feature. |
| 2026-05-13 | Tier 1 / F | Array spread (`[1, ...arr, 2]` → `([1] + arr + [2])`; literal-spread statically flattened); object spread (`{ ...a, ...b }` → `(a + b)`; mixed literal+spread grouped into segments); spread in function-call args rejected (no CEL variadic). Parenthesized-expression handler de-duplicates author parens against emitter-added precedence parens. |
| 2026-05-13 | ESLint autofix | `celscript/no-object-assign` rule rewrites `Object.assign(...)` calls inside `expr()` zones to object spread (parenthesized to handle arrow-body parse ambiguity). Added to the `recommended` config. |
| 2026-05-13 | Tier 1 / E (revised) | `arr.concat(other, value)` → `arr + other + [value]` when argument shapes are static; array/tuple args flatten and non-spreadable scalar args append; string concat requires string arguments; `Array.isArray(x)` → `type(x) == list`. `Object.assign(...)` rejected wholesale — its defining property (mutation of first arg) doesn't survive CEL; use object spread `{...a, ...b}` (shipping in Batch F). |
| 2026-05-13 | Tier 1 / D | JS-style casts are type constrained: `String(x)` → `string(x)` for string/number/boolean operands, `Number(x)` → `double(x)` for number operands, `Boolean(x)` → `bool(x)` for boolean operands. New explicit CEL casts whitelisted: `int(x)`, `double(x)`, `uint(x)` |
| 2026-05-13 | Tier 1 / C | String methods: `.substring`, `.charAt`, `.indexOf`, `.lastIndexOf` (identity passthroughs); `.slice(start, end?)` rewrites to `.substring` with literal-negative-index rejection; `.substr` rejected (deprecated in JS) |
| 2026-05-13 | Tier 1 / B | `Math.trunc(x)` → `math.trunc(double(x))`; `Math.sqrt(x)` → `math.sqrt(x)` |
| 2026-05-13 | Tier 1 / A | Hex/octal/binary/separator/exponent numeric literal normalization; `BigInt` literal rejection |
| 2026-05-28 | Numeric operator guard | Binary numeric operators (`+ - * / %`) now reject statically non-numeric operands instead of relying on JavaScript numeric coercion that CEL arithmetic cannot preserve |
| 2026-05-13 | Tier 1 baseline | `const` bindings, template literal lowering, `Math.{min,max,abs,floor,ceil,round,sign}`, `.includes()`, `.length` → `size`, `.trim/.split/.replace` method forms, type-only annotation stripping, explicit rejections of `let`/`var`/`==`/etc. |
| 2026-05-13 | v0 surface | Core operators, primitive literals, member access, array macros, `cel()` zone marker (later renamed to `expr()`), function-form builtins |
