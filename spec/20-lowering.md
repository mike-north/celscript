# celscript spec § 20 — Lowering rules

This document defines, for every supported TypeScript form, the CEL it MUST lower to. The lowering is normative — a conforming implementation MUST produce CEL whose evaluation satisfies P1 (value equivalence) against the same input. The *exact text* of the emitted CEL need not match character-for-character across implementations, but the structure MUST satisfy the constraints listed per row (operator precedence, name binding, short-circuit shape, etc.).

The subset that's accepted is defined in [`10-subset.md`](./10-subset.md). The principles every lowering traces to are in [`00-principles.md`](./00-principles.md).

## Notation

In the lowering tables:

- `X`, `Y`, `Z` are arbitrary supported TypeScript expressions; `<X>` is their compiled CEL.
- `LIT` is a literal.
- `NAME` is an identifier.
- `__t1`, `__t2`, `…` are fresh `cel.bind` names. The implementation MUST allocate them with a per-emit-pass counter so any single zone uses each name exactly once, and MUST skip any `__tN` identifier that appears in author code — the zone body or any inlined helper/arrow source file (each scanned before any synthetic name is allocated inside its body emit). `__tN` is a legal TypeScript identifier, so without the skip a synthetic bind could capture an author's `__tN` references inside its body and silently change the value (a P1 violation). The skip keeps output deterministic: the chosen names remain a pure function of the source text, so the lowering tables below show the names a source with no author `__tN` produces.
- The bound context parameter's name is stripped from member chains: `ctx.user.role` and `ctx["user"].role` produce `user.role`, not `ctx.user.role`. The context root itself has no CEL value; emitters MUST reject it outside direct field access or destructuring. The strip applies only to the outer arrow's parameter — macro-bound, IIFE-bound, and `const`-bound names emit unchanged.
- "P-marker" links each lowering to the principle(s) that justify it.

The reference implementation lives in [`packages/compiler/src/visit.ts`](../packages/compiler/src/visit.ts) and [`packages/compiler/src/compile.test.ts`](../packages/compiler/src/compile.test.ts) provides hand-written conformance assertions for every entry below.

## 20.1 Literals

| TS | CEL | P-marker |
|---|---|---|
| `42`, `3.14` | Decimal literals: a **decimal** literal (e.g. `3.14`) always emits as CEL `double`. An **integer-valued** literal (e.g. `42`) emits as CEL `double` (e.g. `42.0`) in all positions **except** the following *int-required slots*, where it emits as CEL `int`: a direct operand of a comparison/equality operator (`<` `<=` `>` `>=` `===` `!==`); a list index; a bitwise operand or shift count; the operands of `%`; the argument to `int()`/`uint()`; and the integer arguments of the CEL strings extension (`.substring`/`.slice`/`.charAt` indices, `.indexOf`/`.lastIndexOf` offsets, `.split` limit). In all other positions (arithmetic operands, list/array element, object value, `const` initializer, ternary branch, non-int function argument, standalone) the integer-valued literal emits as `double` — e.g. `ctx.price + 1` → `price + 1.0`; `[1, 2, 3]` → `[1.0, 2.0, 3.0]`. Integer-looking literals outside CEL's signed 64-bit range reject before lowering. | P1 + P5 |
| `0xFF`, `0o17`, `0b101`, `1_000_000`, `1e6`, `0.5e-2` | Normalized to decimal: `255`, `15`, `5`, `1000000`, `1000000`, `0.005`; non-finite numeric literals such as `1e309` and integer-looking literals outside CEL's signed 64-bit range reject before lowering | P2 (portability across CEL parsers) + P5 |
| `'hi'` or `"hi"` | `"hi"` (re-quoted to double; JSON-compatible `\uXXXX` escaping, which CEL accepts). Text containing a **lone UTF-16 surrogate** MUST reject with `CEL001 DISALLOWED_SYNTAX` — CEL strings are code-point sequences and cannot represent a lone surrogate (see [`10-subset.md` § 10.1](./10-subset.md#101-literals)). | P1 + P4 |
| `true`, `false`, `null` | `true`, `false`, `null` | P1 |
| `` `plain` `` | `"plain"` | P1 |
| `` `head${X}mid${Y}tail` `` where every `<X>` is statically `string`-typed | `"head" + <X> + "mid" + <Y> + "tail"` (no cast) | P1 + P5 |
| `` `head${X}` `` where `<X>` is statically `boolean` or opaque (`any`/`unknown`) | `"head" + string(<X>)` | P1 |
| `` `head${X}` `` where `<X>` is statically `null`-typed | `"head" + "null"` (literal `"null"`) | P1 — CEL has no `string(null)` overload; JS `String(null)` → `"null"`. Example: `ctx.v: null` → `` `x${ctx.v}` `` → `"x" + "null"` |
| `` `head${X}` `` where `<X>` is statically `T\|null` — `T` may be any non-null interpolable type (`string`, string-literal union, `boolean`, or an integer-valued type) | `"head" + (<X> == null ? "null" : string(<X>))` | P1 — guards the null branch to match JS `String(null)` → `"null"`. Examples: `ctx.v: string\|null` → `` `x${ctx.v}` `` → `"x" + (v == null ? "null" : v)`; `ctx.v: "a"\|null` → same ternary form (string-literal union is still `T\|null`). The cast inside the non-null branch is pruned to a bare reference when `T` is statically string (as in both examples). |
| `` `head${X}` `` where `<X>` is a dynamic `number`/`double` (not statically integer-valued) | **reject** with `CEL005 TEMPLATE_INTERPOLATION` | P1 — JS `Number::toString` and CEL `string(double)` diverge for large/small/scientific/`-0`/`Infinity` values; wrap in `int(...)` if integer semantics suffice |
| `` `head${X}` `` where `<X>` is statically integer-valued (integer-valued literal or `int()`/`uint()`-wrapped) | `"head" + string(<X>)` | P1 — `string(int)` matches JS decimal integer formatting |
| `[X, Y, Z]` (no spreads) | `[<X>, <Y>, <Z>]` | P1 |
| `[X, ...[Y, Z], W]` (all spreads are literals) | `[<X>, <Y>, <Z>, <W>]` (statically flattened) | P3 |
| `[X, ...arr, Y]` (mixed literal + variable spread; `arr` is statically list-like or opaque) | `([<X>] + <arr> + [<Y>])` — multi-segment outputs are wrapped in parens for safe composition | P1 + P3 |
| `[...arr]` (sole variable spread; `arr` is statically list-like or opaque) | `<arr>` | P3 |
| `{ a: X, b: Y }` | `{"a": <X>, "b": <Y>}` (keys always quoted) | P1 |
| `{ ...obj, a: X }` (single literal segment + variable spread; `obj` is statically map/object-shaped or opaque) | `(<obj> + {"a": <X>})` | P1 |
| `{ ...a, ...b }` (each spread is statically map/object-shaped or opaque) | `(<a> + <b>)` (canonical Object.assign replacement) | P4 |
| `{ a: X, ...{ b: Y }, c: Z }` | `{"a": <X>, "b": <Y>, "c": <Z>}` (statically flattened) | P3 |

## 20.2 Operators

| TS | CEL | P-marker |
|---|---|---|
| `X === Y` | `<X> == <Y>` when neither operand has a statically possible object/array/tuple/map branch; otherwise **reject** with `CEL001 DISALLOWED_SYNTAX` because JavaScript `===` compares reference identity while CEL `==` is structural. Branded `Timestamp` / `Duration` / `Bytes` operands are unaffected — their runtime representation is a string. | P1 + P5 |
| `X !== Y` | `<X> != <Y>` under the same conditions as `===`; otherwise **reject** with `CEL001 DISALLOWED_SYNTAX` for the same reason | P1 + P5 |
| `X && Y` | `<X> && <Y>` when both operands are statically boolean; statically non-boolean or opaque operands are rejected | P1 + P5 |
| `X \|\| Y` | `<X> \|\| <Y>` when both operands are statically boolean; statically non-boolean or opaque operands are rejected | P1 + P5 |
| `!X` | `!<X>` when `X` is statically boolean; statically non-boolean or opaque operands are rejected | P1 + P5 |
| `X + Y` | `<X> + <Y>` when both operands are statically numeric/opaque, both operands are statically string, or the operands match a documented branded CEL arithmetic pair; otherwise rejected | P1 |
| `int(X) + Y` / `int(X) - Y` / `int(X) * Y` (int-domain left operand) | When the left operand is statically int-typed (an `int()`/`uint()` call or an int-domain `+`/`-`/`*` sub-expression), and the right operand is an integer-valued literal, the literal MUST emit as CEL `int` (e.g. `int(math.round(<X>)) + 1`). When the right operand is a non-integer-valued `double` (plain `number` field or expression), MUST **reject** with `CEL001 DISALLOWED_SYNTAX` — CEL has no `add_int64_double` overload. The same rule applies symmetrically when the right operand is int-typed. | P1 |
| `int(X) / Y` (int-domain left operand in division) | MUST coerce the int-domain operand via `double(...)` before dividing: `double(int(math.round(<X>))) / <Y>`. This preserves real (double) division for all operand combinations and satisfies CEL's `div_double` overload. | P1 |
| `X - Y`, `X * Y`, `X / Y` | `<X> - <Y>`, etc. when both operands are statically numeric/opaque; `-` also accepts documented branded timestamp/duration arithmetic pairs; statically non-numeric operands are rejected because JS numeric coercion has no CEL equivalent. `/` is **real division** — both non-int-domain operands are emitted as `double` (via the integer-literal emission rule), so `1 / 2` → `1.0 / 2.0` → `0.5`; `/` also rejects a statically zero divisor before lowering. | P1 + P5 |
| `X % Y` on `number` operands where either operand is not statically integer-valued | **reject** (`CEL001 DISALLOWED_SYNTAX`) — CEL has no `double` modulo overload; the diagnostic directs the author to wrap both operands in `int(...)` (noting that `int()` rounds first) | P1 + P5 |
| `X % Y` where both operands are statically integer-valued (integer-valued literals, or `int()`/`uint()`-coerced) | `<X> % <Y>` (`mod_int64`) — `5 % 2` → `5 % 2` (= 1, matches JS integer remainder) | P1 |
| `X < Y`, `X <= Y`, `X > Y`, `X >= Y` | identical, when `X`/`Y` share a CEL-orderable family: number, or the branded `Timestamp` / `Duration` / `Bytes` families, or **both are statically string-typed with a domain assertion** (each operand is `BmpString`/`AsciiString` or covered by `assumeStringDomain`; records a `string-domain` precondition, deduped per domain value). Without a domain assertion on both string operands: **reject** with `PACK_REQUIRED` (`CEL023`) — JavaScript orders strings by UTF-16 code unit while CEL orders by Unicode code point (diverges on supplementary-plane characters); for BMP the two orders agree. Mixed-family operands also reject. Opaque (`any` / `unknown`) operands keep the identity lowering. | P1 + P5 |
| `X ? Y : Z` when `X` is statically boolean and `Y`/`Z` have compatible CEL result families | `<X> ? <Y> : <Z>` | P1 + P5; CEL conditionals type-check as one result type, so celscript rejects known truthiness and incompatible value families before lowering |
| `LIT in OBJ` where `LIT` is a string literal AND `OBJ`'s type statically declares the property AND `LIT` is a valid, non-reserved CEL identifier | `has(<OBJ>.LIT)` (type-aware lift, P5; see § `has()` lift for the reserved-word / non-identifier fallback) | P5 |
| `X in OBJ` where `X` is statically string-typed or opaque and `OBJ` is not an array literal, not a statically typed array, and has no union branch that is an array/tuple | `<X> in <OBJ>` | P1 |
| `X in OBJ` where `OBJ`'s type has any array/tuple branch (including union with an array branch, e.g. `string[] \| Record<string, boolean>`) | **reject** with `CEL009 IN_OVER_ARRAY` — JS `in` checks index-property membership (e.g. `"0" in ["a"]` → `true`), while CEL `in` checks value membership (`"0" in ["a"]` → `false`). The guard is union-aware: if any branch of the receiver type is an array or tuple, the expression is rejected. | P1 |
| `X in OBJ` where `X` is statically non-string | **reject** with `CEL001 DISALLOWED_SYNTAX` | P1 + P5; JavaScript property-key coercion converts number keys to strings, while CEL map membership tests the key value directly |
| Unary `+X` | `<X>` when `X` is statically numeric; otherwise rejected because CEL has no unary `+` operator and JS numeric coercion cannot be preserved | P1 |
| Unary `-X` | `-<X>` when `X` is statically numeric or opaque; statically non-numeric operands are rejected because JS numeric coercion has no CEL equivalent | P1 |
| `X & Y` | `math.bitAnd(<X>, <Y>)`; reject static operands that would require JS 32-bit coercion | P2 |
| `X \| Y` | `math.bitOr(<X>, <Y>)`; reject static operands that would require JS 32-bit coercion | P2 |
| `X ^ Y` | `math.bitXor(<X>, <Y>)`; reject static operands that would require JS 32-bit coercion | P2 |
| `X << Y` | `math.bitShiftLeft(<X>, <Y>)`; reject static non-Int32 left operands, static shift counts outside `0..31`, or static results outside signed 32-bit range | P2 |
| `X >> Y` | `math.bitShiftRight(<X>, <Y>)`; reject static negative or non-Int32 left operands and static shift counts outside `0..31` because CEL shifts int operands through unsigned representation | P2 |
| `~X` | `math.bitNot(<X>)`; reject static operands that would require JS 32-bit coercion | P2 |

Logical operators and ternary conditions MUST reject non-boolean, `any`, or `unknown` operands instead of lowering. JavaScript converts arbitrary operands through truthiness, and `&&` / `||` return one of their original operands; CEL boolean operators and ternary conditions require boolean inputs. Emitting those forms would either produce invalid CEL or a value that differs from JavaScript's operand-returning result.

## 20.3 Member access and structures

| TS | CEL | P-marker |
|---|---|---|
| `OBJ.field` | `<OBJ>.field` (passthrough; context-param strip per [`10-subset.md` § Identifiers](./10-subset.md#107-identifiers-and-bindings)) | P1 |
| `OBJ.field` where `field` is a **CEL reserved word** (`as`, `loop`, `namespace`, …) and `OBJ` is not the bound context parameter | `<OBJ>["field"]` — CEL's grammar rejects reserved words as `.field` selector tokens, and map index access is the value-equivalent spelling. Optional-chain steps lower the same way (`a?.loop` → `… __t1["loop"] …`). | P1 + P3 |
| `ctx.field`, `(ctx).field`, `ctx["field"]` where `ctx` is the bound context parameter and `"field"` is a valid CEL identifier | `field` | P1 + P2 |
| `ctx.field` / `ctx["field"]` where `field` is a **CEL reserved word** | **reject** with `CEL024 RESERVED_CEL_IDENTIFIER` — a context field becomes a *top-level* CEL identifier, which has no index-access spelling, so a reserved-word field is unreferenceable from CEL entirely. The message directs the author to rename the Context field. | P1 + P5 |
| `ctx`, `ctx === ctx`, `` `${ctx}` ``, `ctx?.field`, or `ctx[dynamic]` where `ctx` is the bound context parameter | **reject** with `CEL001 DISALLOWED_SYNTAX` | P1 + P5 |
| `OBJ[N]` where `OBJ` is statically list-like (array/tuple) and `N` is an integer-valued literal | `<OBJ>[N]` — the literal emits as CEL `int` (int-required slot rule) | P1 |
| `OBJ[i]` where `OBJ` is statically list-like (array/tuple) and `i` is a dynamic (non-literal) expression | **require explicit `OBJ[int(i)]`** — `OBJ[i]` where `i` is a `number`/`double` rejects with `CEL001 DISALLOWED_SYNTAX` because CEL `index_list` takes `(list, int)` and there is no `(list, double)` overload. `Math.floor(x)` does **not** qualify — it returns a CEL `double`. Use `int(ctx.n)` (rounds `HALF_UP`; see design spec) to produce the required `int`. | P1 + P5 |
| `OBJ[i]` when `OBJ` is a map-like receiver, is not string-like, `i` is not a statically-known negative/fractional number on a typed array/tuple receiver, is not a statically absent or optional tuple slot, and (when `OBJ` is statically a string-key map) `i` is statically string-typed or opaque | `<OBJ>[<i>]` | P1 |
| `STR[i]` when `STR` is statically string-like (including branded `Timestamp` / `Duration` / `Bytes`) | **reject** with `CEL001 DISALLOWED_SYNTAX` — CEL's `_[_]` operator has no `<string>[<int>]` overload; JavaScript indexes a string by UTF-16 code unit while CEL's element-access operator is defined only for lists and maps. Use `.charAt(i)` from the CEL strings extension. | P1 + P5 |
| `MAP[i]` where `MAP` is statically a string-key map (e.g. `Record<string, T>` or `{[k: string]: T}`) and `i` is statically a *known* non-string type (numeric, boolean, etc. — opaque `any` / `unknown` indexes are allowed and fall through to the untyped lowering above) | **reject** with `CEL001 DISALLOWED_SYNTAX` — JavaScript coerces property keys through `ToPropertyKey` (`record[0]` → `record["0"]`), but CEL `map[int]` against a string-keyed map errors at evaluation time. Use a statically string-typed key. | P1 + P5 |
| `ARR[-1]`, `ARR[1.5]`, `STR[-1]` when the receiver is statically array/tuple/string; `TUPLE[i]` when `i` is statically out of range or names an optional tuple element | **reject** with `CEL001 DISALLOWED_SYNTAX` | P1 + P5 |
| `ARR.length` where `ARR` is statically array/tuple/list-like or opaque | `size(<ARR>)` | P1 |
| `STR.length` where `STR` is statically string-like and the operand is `BmpString` / `AsciiString` or the compile option `assumeStringDomain` is set | `size(<STR>)`; records a `string-domain` precondition in the zone's `assumedPreconditions` | P1 + P5 — UTF-16 code units equal Unicode code points when all code points are ≤ U+FFFF (BMP) |
| `STR.length` where `STR` is statically string-like and **no** domain assertion applies | **reject** with `PACK_REQUIRED` (`CEL023`); JS counts UTF-16 code units while CEL `size(string)` counts Unicode code points; direct with `BmpString`/`AsciiString` or `assumeStringDomain` | P1 + P5 |
| `Object.keys(M).length` where `M` is statically map/object-shaped or opaque | `size(<M>)` | P3 (receiver rewrite) |
| `Object.keys(M).some(K => <COND>)` where `M` is statically map/object-shaped or opaque | `<M>.exists(K, <COND>)`; `<COND>` must be statically boolean or opaque | P3 |
| `Object.keys(M).every(K => <COND>)` where `M` is statically map/object-shaped or opaque | `<M>.all(K, <COND>)`; `<COND>` must be statically boolean or opaque | P3 |
| `Object.keys(M).includes(K)` where `M` is statically map/object-shaped or opaque and `K` is statically string-typed or opaque | `(<K> in <M>)` — parenthesized because the rewrite turns a TS call (atomic precedence) into a binary `in`; without parens `!Object.keys(m).includes(k)` would emit `!k in m`, which CEL parses as `(!k) in m` | P3; JS `Object.keys()` produces string keys, so statically non-string keys are rejected instead of lowering to CEL membership without JS string coercion |
| `Object.keys(X).{length,some,every,includes}` where `X` is statically an array/tuple/string receiver | **reject** with `CEL001 DISALLOWED_SYNTAX` | P1 + P5; JavaScript enumerates string property names such as `"0"`, but the CEL lift operates on list values, string contents, or map keys directly |
| `Object.keys(M).filter(K => <COND>)` / `.map(K => <EXPR>)` | **reject** with `CEL003 NON_WHITELISTED_CALL`; CEL map-key iteration order is not stable, so list-valued outputs cannot preserve JavaScript's ordered `Object.keys()` array | P1 + P5 |
| `Object.keys(M)` (standalone) | **reject** with `CEL003 NON_WHITELISTED_CALL` (hint at supported idioms) | P2 |
| `Array.isArray(X)` | `type(<X>) == list` | P3 |

Non-computed object-literal keys named `__proto__` MUST emit `DISALLOWED_SYNTAX`. JavaScript gives `__proto__: value` special object-literal semantics that can mutate the prototype instead of defining a normal own data property, while CEL map literals can only create entries. Computed keys are already rejected with the general computed-key diagnostic.

## 20.4 Method calls — string and array

### Array macros

| TS | CEL |
|---|---|
| `ARR.some(X => <P>)` | `<ARR>.exists(X, <P>)`; `<P>` must be statically boolean or opaque |
| `ARR.every(X => <P>)` | `<ARR>.all(X, <P>)`; `<P>` must be statically boolean or opaque |
| `ARR.filter(X => <P>)` | `<ARR>.filter(X, <P>)`; `<P>` must be statically boolean or opaque |
| `ARR.map(X => <E>)` | `<ARR>.map(X, <E>)` |
| `ARR.includes(V)` where `ARR` is statically `string` and `V` is statically string-typed or opaque | `<ARR>.contains(<V>)` (type-aware dispatch, P5) |
| `ARR.includes(V)` where `ARR` is statically array AND `V` has no object/array/tuple/map identity branch (or `ARR` is untyped) | `(<V> in <ARR>)` — parenthesized because the rewrite turns a TS call (atomic precedence) into a binary `in`; without parens `!arr.includes(v)` would emit `!v in arr`, which CEL parses as `(!v) in arr` and errors at evaluation time. The TS `in` operator lowering keeps no extra parens (TS source precedence already forces them). |
| `ARR.includes(V)` where `ARR` is statically array AND `V` is statically an object, array, tuple, or map (or a union with any such branch) | **reject** with `CEL001 DISALLOWED_SYNTAX` — JavaScript `Array.prototype.includes` uses SameValueZero (reference identity for non-primitives) while CEL `<V> in <ARR>` is structural; the two diverge for any distinct reference. Compare a primitive projection (e.g. `arr.some(x => x.id === value.id)`) instead. Branded `Timestamp` / `Duration` / `Bytes` values are unaffected because their runtime representation is a string. |
| `ARR.concat(LIST, VALUE, …)` where `ARR` and `LIST` are statically arrays/tuples and `VALUE` is statically non-spreadable scalar | `<ARR> + <LIST> + [<VALUE>] + …` |
| `S.concat(X, Y, …)` where `S`, `X`, and `Y` are statically strings | `<S> + <X> + <Y> + …` |
| `ARR1 + ARR2` (lists OR maps) | `<ARR1> + <ARR2>` (CEL `+` is overloaded) |
| `S + X` where one side can be statically string-like but both sides are not statically string-like | **reject** `DISALLOWED_SYNTAX` — JS string coercion is not CEL `+` |

### Relational comparisons

| TS | CEL |
|---|---|
| `A < B`, `A <= B`, `A > B`, `A >= B` where both operands are statically in the same CEL-orderable family | identical |
| `A < B`, `A <= B`, `A > B`, `A >= B` where both operands are statically string-typed **and** both operands are statically BMP/ASCII (each is a `BmpString`/`AsciiString` field or covered by `assumeStringDomain`) | identical; records a `string-domain` precondition (deduped per domain value — two same-domain operands yield one entry) in the zone's `assumedPreconditions` — for BMP, UTF-16 code-unit order equals Unicode code-point order so the comparison is value-equivalent |
| `A < B`, `A <= B`, `A > B`, `A >= B` where both operands are statically string-typed **without** both operands satisfying a domain assertion | **reject** `PACK_REQUIRED` (`CEL023`) — JS orders by UTF-16 code unit; CEL orders by Unicode code point; they diverge for supplementary-plane characters. Assert `BmpString`/`AsciiString` on both operands, or set `assumeStringDomain`. |
| Mixed statically known families (`string` vs `number`, `boolean`, branded CEL value vs plain `string` / `number`, multi-family union) | **reject** `DISALLOWED_SYNTAX` — JS coercion is not CEL comparison |

### String methods

The strings extension on every reference CEL runtime exposes these names. celscript only accepts JavaScript method spellings whose value behavior can be preserved by those CEL functions.

| TS | CEL | Notes |
|---|---|---|
| `S.toLowerCase()` where `S` has an ASCII domain assertion (`AsciiString` field or `assumeStringDomain: "ascii"`) | `<S>.lowerAscii()` — records a `string-domain` precondition | `lowerAscii` converts `A–Z` to `a–z` only; for ASCII-only strings this is value-equivalent to JS `toLowerCase`. Exactly zero arguments required; extra arguments reject with `DISALLOWED_SYNTAX` before the domain check. |
| `S.toUpperCase()` where `S` has an ASCII domain assertion | `<S>.upperAscii()` — records a `string-domain` precondition | analogous to `toLowerCase`; `upperAscii` converts `a–z` to `A–Z` only |
| `S.toLowerCase()` / `S.toUpperCase()` without an ASCII domain assertion | **reject** with `PACK_REQUIRED` (`CEL023`) | A BMP assertion is insufficient — BMP includes code points with Unicode case-mapping outside `A–Z`/`a–z` (e.g. `Ä`). Assert `AsciiString` or `assumeStringDomain: "ascii"`. |
| `S.trim()` where `S` has an ASCII domain assertion (`AsciiString` field or `assumeStringDomain: "ascii"`) | `<S>.trim()` — records a `string-domain` precondition | CEL `trim()` trims Go's `unicode.IsSpace` set (`\t\n\v\f\r` + space); JS trims the ECMA-262 WhiteSpace + LineTerminator set; they agree for ASCII whitespace. Exactly zero arguments required; extra arguments reject with `DISALLOWED_SYNTAX`. |
| `S.trim()` without an ASCII domain assertion | **reject** with `PACK_REQUIRED` (`CEL023`) | A BMP assertion is insufficient — the two whitespace sets diverge on non-ASCII code points (U+FEFF, U+0085, etc.). Assert `AsciiString` or `assumeStringDomain: "ascii"`. |
| `S.split(P)`, `S.split(P, 0)` | identical | separator `P` must be a statically known non-empty string literal because JS `""` splitting uses UTF-16 code units while CEL runtimes split by UTF-8/rune boundaries; explicit limits are rejected except literal `0` because positive JS limits truncate while CEL keeps the unsplit remainder |
| `S.replace(A, B)` | `<S>.replace(<A>, <B>, 1)` | requires a statically string-typed or opaque search value and a statically known replacement string literal without `$` replacement tokens; CEL's two-argument `replace` replaces every occurrence, so celscript emits an explicit limit of `1` to preserve JavaScript string-pattern first-match semantics |
| `S.startsWith(P)`, `S.endsWith(P)`, `S.contains(P)`, `S.matches(P)` | identical | method form requires exactly one statically string-typed or opaque argument; function form `startsWith(S, P)` / etc. requires exactly two statically string-typed or opaque arguments (P3) |
| `S.substring(start, end?)` where the operand has a domain assertion (`BmpString` / `AsciiString` or `assumeStringDomain`) | identical; records a `string-domain` precondition | requires one or two integer arguments; statically negative, fractional, or reversed bounds are rejected. On string literal receivers, out-of-range or astral-boundary-crossing bounds also rejected. **Dynamic `number` bounds** must be wrapped in `int(ctx.n)`. |
| `S.substring(...)` on a plain `string` without a domain assertion | **reject** with `PACK_REQUIRED` (`CEL023`) | JavaScript indexes by UTF-16 code unit; CEL indexes by Unicode code point — value-equivalent only when BMP/ASCII is guaranteed. |
| `S.charAt(I)` where the operand has a domain assertion | identical; records a `string-domain` precondition | requires exactly one statically non-negative integer index; literal-receiver out-of-range and astral code-point indexes rejected. **Dynamic `number` index** must be wrapped in `int(ctx.i)`. |
| `S.charAt(I)` on a plain `string` without a domain assertion | **reject** with `PACK_REQUIRED` (`CEL023`) | same root cause as `substring`. |
| `S.indexOf(P, F?)`, `S.lastIndexOf(P, F?)` where the operand has a domain assertion | identical; records a `string-domain` precondition | requires an explicit search string and, when present, a statically non-negative integer offset. **Dynamic `number` offset** must be wrapped in `int(...)`. **Static empty-string search with an offset** (`S.indexOf("", F)`) remains rejected on the domain-assertion path (JS clamps to length; base CEL does not). Empty-string search without an offset is accepted. |
| `S.indexOf(...)` / `S.lastIndexOf(...)` on a plain `string` without a domain assertion **and** without the `advanced-strings` pack | **reject** with `PACK_REQUIRED` (`CEL023`) | same root cause as `substring`. With the `advanced-strings` pack enabled, these lower to `strings16.indexOf(s, …)` / `strings16.lastIndexOf(s, …)` (UTF-16 code-unit semantics); the pack is recorded in `requiredPacks`. The `strings16.*` host functions clamp empty-search offsets exactly as JS does, so `S.indexOf("", F)` is accepted and lowers normally on the pack path. |
| `S.slice(start, end?)` where the operand has a domain assertion | `<S>.substring(<start>, <end>?)`; records a `string-domain` precondition | requires one or two integer arguments; statically negative, fractional, out-of-range, astral-boundary-crossing, or reversed indices rejected. **Dynamic `number` bounds** must be wrapped in `int(...)`. |
| `S.slice(...)` on a plain `string` without a domain assertion | **reject** with `PACK_REQUIRED` (`CEL023`) | same root cause as `substring`. |

### Math, casts

| TS | CEL | Notes |
|---|---|---|
| `Math.min(X, Y, …)` | `math.least(<X>, <Y>, …)` | rename to math ext; requires one or more arguments, all statically number-typed |
| `Math.max(X, Y, …)` | `math.greatest(<X>, <Y>, …)` | requires one or more arguments, all statically number-typed |
| `Math.abs(X)`, `.round`, `.sign`, `.sqrt` | `math.abs(<X>)`, etc. | each requires exactly one statically number-typed argument; `Math.abs()` rejects the static signed int64 minimum because CEL `math.abs()` overflows for that value; `Math.sign()` rejects static negative zero because CEL `math.sign()` does not preserve the zero sign |
| `Math.floor(X)`, `.ceil`, `.trunc` | `math.floor(double(<X>))`, `math.ceil(double(<X>))`, `math.trunc(double(<X>))` | each requires exactly one statically number-typed argument; `double()` keeps the output valid when a TypeScript `number` is backed by a CEL int value |
| `String(X)` where `X` is statically string, boolean, or **integer-valued** (integer-valued literal, or `int()`/`uint()`-wrapped) | `string(<X>)` | JS-style cast over primitives whose CEL `string()` result is equivalent. `String(X)` where `X` is a dynamic `number` / `double` is **rejected** (`CEL001`) — JavaScript `Number::toString` and CEL `string(double)` / Go `strconv.FormatFloat` differ for large/small/scientific-notation numbers, `Infinity`, and `-0` (e.g. JS `String(1e20)` → `"100000000000000000000"`, CEL → `"1e+20"`; `String(-0)` → `"0"`, CEL `string(-0.0)` → `"-0"`). Use `String(int(x))` if integer-decimal formatting is sufficient. |
| `Number(X)` where `X` is statically number | `double(<X>)` | JS `Number` is a 64-bit float; `double` is the closest CEL type |
| `Boolean(X)` where `X` is statically boolean | `bool(<X>)` | rejects JS truthiness coercion |
| `int(X)` (whitelisted) | `int(math.round(<X>))` — rounds `HALF_UP` (nearest, ties away from zero) — **except** when `X` is an integer-valued literal (emitted directly as CEL `int`, no `math.round` wrapper), or when `X` is a call to `Math.floor`/`Math.ceil`/`Math.round`/`Math.trunc`/`Math.sign` (already integer-producing, no wrapper needed). String-parse arguments (e.g. `int("42")`) pass through without a `math.round` wrapper. See design spec and [#106](https://github.com/mike-north/celscript/issues/106) for configurable rounding modes. | P1 |
| `uint(X)` (whitelisted) | Same rounding rule as `int(X)`, additionally rejects statically negative operands. | P1 |
| `double(X)` (whitelisted) | identical | explicit CEL `double` cast |

## 20.5 Pattern lifts

### Optional chaining

A `?.` step guards its receiver against `null`. When the receiver is **trivial** (the same "trivial receiver" predicate defined for destructuring) the guard repeats the receiver text directly — CEL is side-effect-free, so re-evaluation is free — and no `cel.bind` is emitted. A **non-trivial** root binds once to a fresh `__tN`; the bound name is itself trivial, so the rest of the chain continues bind-free. A guarded-ternary continuation nested in an else branch is parenthesized.

| TS | CEL |
|---|---|
| `a?.b` (trivial `a`) | `<a> == null ? null : <a>.b` |
| `a?.[I]` (trivial `a`) | `<a> == null ? null : <a>[<I>]` |
| `a?.b.c` (chain continues after `?.` without another `?.`) | `<a> == null ? null : <a>.b.c` |
| `a?.b?.c` (trivial `a`) | `<a> == null ? null : (<a>.b == null ? null : <a>.b.c)` |
| `E?.x?.y` (non-trivial `E`) | `cel.bind(__t1, <E>, __t1 == null ? null : (__t1.x == null ? null : __t1.x.y))` — one bind total, not one per `?.` |

A lowered chain whose result is a bare guarded ternary is the loosest CEL precedence tier; in an operand position whose operator binds at least as tightly, it is parenthesized — `a?.b === "x"` lowers to `(<a> == null ? null : <a>.b) == "x"` (same context-tier rule as inlined helper bodies).

An outermost optional-chain result MUST NOT be lowered as either operand of a direct strict `null` comparison (`a?.b === null`, `a?.b !== null`, or reversed forms). JavaScript produces `undefined` when the optional receiver is nullish, but the portable CEL lowering above uses `null` as the short-circuit sentinel. That sentinel is observationally different for strict `null` equality, so these forms MUST emit `DISALLOWED_SYNTAX` instead of `<chain> == null` / `<chain> != null`. Non-null comparisons such as `a?.b === "admin"` and the nullish-coalescing seam below remain supported.

### Nullish coalescing

| TS | CEL |
|---|---|
| `a ?? d` (trivial `a`; LHS is not an outermost optional chain; non-null `a` and `d` have compatible CEL result families) | `<a> == null ? <d> : <a>` (parenthesized in operand position, per the context-tier rule) |
| `a ?? d` (non-trivial `a`; same conditions) | `cel.bind(__t1, <a>, __t1 == null ? <d> : __t1)` |

### Optional fields

An optional field may be omitted from a CEL map. Its absence is distinct from
an explicitly present `null`: JavaScript reads `undefined` for the former.
For a nested optional field `a.f` (including `a["f"]`), the compiler MUST
test presence before reading it. With a valid CEL selector, presence is
`has(a.f)`; otherwise it is `"f" in a`. At a direct `??` site the lowering is
`has(a.f) && a.f != null ? a.f : d`. Strict equality to `null` is
`has(a.f) && a.f == null`; strict equality to `undefined` is `!has(a.f)`.
For non-null strict equality, absence produces `false`; for inequality it
produces `true`. The reversed operand order has the same absence branch.
The narrow `a.f == null` form means `!has(a.f) || a.f == null`; other loose
equality remains rejected. An optional-chain `??` seam applies the same
presence test at every declared optional step after guarding its nullable
receiver. When a key requires `"key" in map`, absence MUST group the membership
test as `!("key" in map)` so CEL does not parse the negation as an operand of
`in`. A non-trivial chain receiver MUST be bound before testing its field's
presence. These branches preserve P1 without inventing a CEL `undefined` value.
An optional top-level context field, including a binding destructured from
the root context, MUST reject: CEL cannot apply `has()` to a bare variable.
Authors can put the optional field inside a required record or supply a
defined value before CEL evaluation.

Any object destructuring pattern that binds a declared optional key MUST
reject with `CEL001`, including patterns over nested records and defaulted
bindings. Destructuring reads the key before a later expression can test its
presence, and a default cannot preserve explicit `null` while representing
omission. Authors can read `a.f ?? fallback` at the use site instead.

At each read, TypeScript's flow-narrowed type is authoritative for whether a
declared optional field can still be absent. When its declared type contains
`undefined` but the read's flow type does not, emit the plain field access;
for example `a.f !== undefined && a.f !== null && a.f.startsWith("x")`
becomes `has(a.f) && a.f != null && a.f.startsWith("x")`. CEL's `&&` and
conditional branches short-circuit as JavaScript does, so later reads cannot
observe an omitted field. If exact optional property types make the declared
type omit `undefined`, retain the presence guard instead of inferring that
the read was narrowed. A `??` lowering in the true branch of a CEL conditional
MUST be parenthesized because that branch's grammar accepts `conditionalOr`,
not an unparenthesized nested conditional.

### Optional chain seam fusion

When `??` directly wraps an outermost optional chain, the implementation MUST emit the fused single-bind form. The fallback is inlined at each `?.` step's null branch and at a final inline null check. The fallback result family MUST be compatible with the optional chain's non-null result family because the fused form is still a CEL conditional.

| TS | CEL |
|---|---|
| `a?.b ?? d` (trivial `a`) | `<a> == null ? <d> : (<a>.b == null ? <d> : <a>.b)` |
| `a?.b?.c ?? d` (trivial `a`) | `<a> == null ? <d> : (<a>.b == null ? <d> : (<a>.b.c == null ? <d> : <a>.b.c))` |
| `a?.b.c ?? d` (chain continues after `?.`, trivial `a`) | `<a> == null ? <d> : (<a>.b.c == null ? <d> : <a>.b.c)` |
| `E?.b ?? d` (non-trivial `E`) | `cel.bind(__t1, <E>, __t1 == null ? <d> : (__t1.b == null ? <d> : __t1.b))` |

The fusion saves a `cel.bind` over the naive composition (`cel.bind(__t, <chain>, __t == null ? <d> : __t)` wrapping `<chain>`), and trivial receivers save the rest. The fallback and the final access expression are inlined at each substitution point — celscript is side-effect-free so this is purely a code-size cost, not a correctness one. Receiver text repeats once per subsequent guard, so output grows quadratically with chain length for trivial receivers; chains in policy code are short, and a non-trivial root caps the repetition at the bound `__tN` name.

### IIFE → `cel.bind` lift

| TS | CEL |
|---|---|
| `((X) => <BODY>)(<A>)` | `cel.bind(X, <A>, <BODY>)` |
| `((X, Y) => <BODY>)(<A>, <B>)` | `cel.bind(X, <A>, cel.bind(Y, <B>, <BODY>))` |
| `(() => <BODY>)()` | `<BODY>` (zero-arg form drops the bind chain entirely) |

When the arrow body is a block, the block MUST itself match a recognized [body shape](./10-subset.md#body-shapes); the block's contents emit normally inside the bind chain.

### Declared result type

A declared result type (`expr<Context, R>(…)` or `(ctx): R => …`, see [`10-subset.md` § Declared result type](./10-subset.md#declared-result-type)) emits nothing. The CEL output of a snippet with a declared result type MUST be byte-identical to the output of the same snippet without it. A mismatch rejects with `CEL025` before lowering; it never changes the lowering.

| TS | CEL |
|---|---|
| `expr<Context, boolean>((ctx) => ctx.n > 1)` | `n > 1` |
| `expr<Context>((ctx): boolean => ctx.n > 1)` | `n > 1` |

### Block-body const-decl chain

A block-bodied arrow with leading `const` declarations followed by a `return EXPR;` lowers identically to an IIFE: each declaration becomes one `cel.bind` wrapping the body.

| TS | CEL |
|---|---|
| `(ctx) => { const X = <A>; return <BODY>; }` | `cel.bind(X, <A>, <BODY>)` |
| `(ctx) => { const X = <A>; const Y = <B>; return <BODY>; }` | `cel.bind(X, <A>, cel.bind(Y, <B>, <BODY>))` |

Later initializers MAY reference earlier names (matches JS top-to-bottom `const` scoping).

**Identity-bind elision (applies to every `cel.bind` chain in this spec — const decls, IIFE parameters, destructuring steps, helper parameter binds, fold value binds):** when a binding's emitted initializer is exactly the bound name (`cel.bind(N, N, <BODY>)`), the implementation MUST elide the wrapper and emit `<BODY>` directly. The initializer is an outer-scope reference to the very name being bound, so the bind would shadow the name with its own value — references inside the body resolve to the same entity either way. This is the shape every context destructure produces (`const { user } = ctx` — the initializer strips to `user`), as well as same-name const aliases (`const user = ctx.user`) and same-name IIFE/helper arguments. Synthetic `__tN` binds are never identity binds (their initializers are non-trivial by construction).

### Destructuring bindings

A `const` declaration (or IIFE parameter) whose LHS is an object- or array-binding pattern lowers to a sequence of `cel.bind` steps — one per named binding. The pattern is expanded at compile time; the resulting chain is structurally identical to what an author would write by hand with one `const` per field.

The "trivial receiver" predicate determines whether a synthetic `__tN` temp wraps the chain. A receiver expression is trivial iff it matches one of the following shapes (evaluated recursively):

1. **Bare identifier** — `obj`, `ctx`, `users` (any `Identifier` node).
2. **Parenthesized trivial expression** — `(E)` where `E` is trivial.
3. **Non-optional property access on a trivial base** — `E.field` where `E` is trivial and there is no `?.` token.
4. **Non-optional element access on a trivial base with a literal or identifier index** — `E[K]` where `E` is trivial, there is no `?.` token, and `K` is a string literal, a numeric literal, or an identifier.

Every other node shape — call expressions, ternaries, optional chains (`?.`), nullish coalescing, template literals, arithmetic, binary expressions, etc. — is non-trivial and MUST bind to a fresh `__tN`. Non-trivial receivers MUST bind to a fresh `__tN` so they aren't re-evaluated per field. CEL is side-effect-free, so this is purely a code-size optimization, not a correctness requirement.

#### Object destructuring

| TS | CEL |
|---|---|
| `const { a, b } = OBJ;` (trivial OBJ) | `cel.bind(a, <OBJ>.a, cel.bind(b, <OBJ>.b, <BODY>))` |
| `const { a, b } = OBJ;` (non-trivial OBJ) | `cel.bind(__t1, <OBJ>, cel.bind(a, __t1.a, cel.bind(b, __t1.b, <BODY>)))` |
| `const { a: renamed } = OBJ;` (trivial OBJ) | `cel.bind(renamed, <OBJ>.a, <BODY>)` |
| `const { a = D } = OBJ;` (trivial OBJ, required source property excludes `null`) | `cel.bind(a, <OBJ>.a == null ? <D> : <OBJ>.a, <BODY>)` |
| `const { a: renamed = D } = OBJ;` (trivial OBJ, required source property excludes `null`) | `cel.bind(renamed, <OBJ>.a == null ? <D> : <OBJ>.a, <BODY>)` |

Defaulted object destructuring MUST reject when the source property type can include `null`. JavaScript destructuring defaults only fire for `undefined`, while the portable CEL guard above uses `null` for a missing field. If explicit `null` can arrive, the lowering would replace it with the default instead of preserving it.

When OBJ is the bound context parameter (stripped to `""` per § 10.7), valid CEL-identifier fields become bare: `const { user } = ctx;` would lower to `cel.bind(user, user, <BODY>)`, which identity-bind elision (§ Block-body const-decl chain) reduces to `<BODY>` — the destructure costs nothing in the output. Renamed fields keep the bind: `const { user: u } = ctx;` lowers to `cel.bind(u, user, <BODY>)`. This is the only non-member-access use of the root context parameter that lowers. Root array destructuring and root object destructuring keys that are not valid CEL identifiers MUST reject because they would otherwise emit `[0]` or `["key"]` with no receiver.

Property names that aren't valid CEL identifiers use bracket-string access: `const { "weird-key": v } = obj;` lowers to `cel.bind(v, obj["weird-key"], <BODY>)`.

Default values lower to CEL conditionals, so the default expression MUST share the same CEL value family as the non-null source property value. Statically incompatible default families MUST be rejected before lowering.

#### Array destructuring

| TS | CEL |
|---|---|
| `const [a, b] = ARR;` (trivial ARR; each named tuple slot is in-range and required when statically known) | `cel.bind(a, <ARR>[0], cel.bind(b, <ARR>[1], <BODY>))` |
| `const [a, b] = ARR;` (non-trivial ARR; same tuple-slot constraint) | `cel.bind(__t1, <ARR>, cel.bind(a, __t1[0], cel.bind(b, __t1[1], <BODY>)))` |
| `const [a, , c] = ARR;` (trivial ARR; hole at index 1; named tuple slots in-range and required when statically known) | `cel.bind(a, <ARR>[0], cel.bind(c, <ARR>[2], <BODY>))` |
| `const [a = D] = ARR;` (trivial ARR, element type excludes `null`) | `cel.bind(a, size(<ARR>) > 0 && <ARR>[0] != null ? <ARR>[0] : <D>, <BODY>)` |

Indices are positional — a default on slot 0 does NOT renumber slot 1: `const [a = 0, b] = ARR;` still binds `b` to `<ARR>[1]`.

Non-defaulted array destructuring MUST reject when a statically known tuple slot is out of range or optional. JavaScript would bind `undefined`; CEL has no `undefined`, and direct list indexing can fail before the expression produces a value. A defaulted binding is the supported spelling for absent tuple slots because its lowering guards the index with `size()`.

Defaulted array destructuring MUST reject when the source element type can include `null`. The `size()` guard preserves the absent-slot case, but the `!= null` check cannot distinguish an absent slot from an explicit `null` value.

Array defaults follow the same conditional typing rule as object defaults: the default expression MUST share the element's CEL value family, because the lowered expression is a CEL conditional between the existing slot value and the default.

#### IIFE parameter destructuring

An IIFE parameter that is a binding pattern composes the IIFE lift with the destructuring expansion. The argument expression becomes the receiver (with the trivial-receiver rule applied).

| TS | CEL |
|---|---|
| `(({ a, b }) => <BODY>)(OBJ)` (trivial OBJ) | `cel.bind(a, <OBJ>.a, cel.bind(b, <OBJ>.b, <BODY>))` |
| `(({ a }, other) => <BODY>)(OBJ, X)` (trivial OBJ) | `cel.bind(a, <OBJ>.a, cel.bind(other, <X>, <BODY>))` |
| `(([head, tail]) => <BODY>)(ARR)` (trivial ARR) | `cel.bind(head, <ARR>[0], cel.bind(tail, <ARR>[1], <BODY>))` |

#### Rejected sub-shapes

| Form | Diagnostic |
|---|---|
| Object rest `const { a, ...rest } = obj;` | `DESTRUCTURE_REST_UNSUPPORTED` (`CEL016`) — no portable `Object.exclude` |
| Array rest `const [a, ...rest] = arr;` | `DESTRUCTURE_REST_UNSUPPORTED` (`CEL016`) — no portable list slice |
| Nested pattern `const { a: { b } } = obj;` | `DESTRUCTURE_NESTED_UNSUPPORTED` (`CEL017`) |
| Computed key `const { [k]: v } = obj;` | `DESTRUCTURE_COMPUTED_KEY` (`CEL018`) |
| Destructured macro-callback parameter `arr.some(({a}) => …)` | `DESTRUCTURE_IN_MACRO_CALLBACK` (`CEL019`) |
| Destructured loop variable `for (const {a} of arr) …` | `DESTRUCTURE_IN_MACRO_CALLBACK` (`CEL019`) |

Multiple violations in one pattern MUST all be reported (validator surfaces every disallowed element before aborting).

### `for-of` / `for-in` macro lift

The lift only fires when the block shape matches the constraints in [`10-subset.md` § Loop macro lift](./10-subset.md#loop-macro-lift). Inside the predicate, the loop variable is in scope (added to `boundIdentifiers` during emit).

| TS | CEL |
|---|---|
| `for (const X of <ITER>) { if (<COND>) return true; } return false;` | `<ITER>.exists(X, <COND>)`; `<COND>` must be statically boolean or opaque |
| `for (const X of <ITER>) { if (<COND>) return false; } return true;` | `<ITER>.all(X, !<COND>)`; `<COND>` must be statically boolean or opaque |
| Same with `<COND>` of form `!<P>`, lift unwraps | `<ITER>.all(X, <P>)` |
| `for (const K in <MAP>) { … }` (when `<MAP>` is statically map/object-shaped and has no null/undefined or array branch) | Same patterns; CEL macros on maps iterate keys natively |
| `for (const K in <ARR>)` where `<ARR>` is `Array<T>` / `ReadonlyArray<T>` / tuple, or any union whose **any** branch is an array/tuple | **reject** with `DISALLOWED_SYNTAX` (P1 — JS yields index strings for arrays; CEL `.exists/.all` iterates values; use `for-of` instead) |
| `for (const K in <RECV>)` where `<RECV>` includes a `null` or `undefined` branch | **reject** with `DISALLOWED_SYNTAX` (P1 — JS `for-in null` is a no-op; CEL `.exists` on a `null` receiver is a runtime error; narrow or guard before the loop) |
| `for (const X of <STR>)` / `for (const K in <STR>)` where `<STR>` is statically string-like (including branded `Timestamp` / `Duration` / `Bytes`) | **reject** with `DISALLOWED_SYNTAX` — CEL `.exists` / `.all` macros are defined for lists and maps only; emitting `<STR>.exists(X, …)` would error at evaluation time because CEL has no string-element macro. |

When leading `const` declarations precede the loop, they wrap the lifted expression: `cel.bind(NAME, INIT, <ITER>.exists(X, <COND>))`. Names declared in the block ARE visible inside `<COND>`.

### Switch lift — literal discriminator

| TS | CEL |
|---|---|
| `switch (<D>) { case L1: return <E1>; case L2: return <E2>; default: return <ED>; }` | `<D> == <L1> ? <E1> : <D> == <L2> ? <E2> : <ED>` |

Case labels MUST be literals per [`10-subset.md` § Switch lift](./10-subset.md#switch-lift). A `case -N:` (unary-minus on a numeric literal) is supported and emits `-<N>`.

Because the lift emits nested CEL conditionals, every returned expression in the switch MUST share one compatible CEL result family after ignoring `null`-only arms. A **null-only arm** is a case (or default) whose single `return` expression is the literal `null`; arms returning any non-null expression are not null-only. A TypeScript switch whose non-null arms return incompatible families, such as `number` in one branch and `string` in another, MUST be rejected before lowering.

Worked example: `switch (ctx.tag) { case "a": return "apple"; case "n": return null; default: return "other"; }` — the `"n"` arm is null-only (ignored for the family check); `"apple"` and `"other"` are both string-family (compatible), so the switch compiles to `tag == "a" ? "apple" : tag == "n" ? null : "other"`. If the `default` arm returned `2` (a number), the check would fail because `string` and `number` are incompatible after discarding the null arm.

#### Fallthrough groups

A contiguous run of empty `case` clauses preceding a non-empty arm collapses onto that arm. The lift ORs the per-label equality tests together, wrapping the disjunction in parens for explicit grouping.

| TS | CEL |
|---|---|
| `case L1: case L2: return <E>;` | `(<D> == <L1> \|\| <D> == <L2>) ? <E> : …` |
| `case L1: case L2: case L3: return <E>;` | `(<D> == <L1> \|\| <D> == <L2> \|\| <D> == <L3>) ? <E> : …` |

Single-label arms MUST NOT be wrapped in parens — the single-label lowering is unchanged from the pre-fallthrough form. The disjunction grouping fires only when there are two or more labels on the same arm.

A fallthrough chain that terminates in `default` (rather than a labelled arm with a body) MUST emit `UNREACHABLE_CASE_FALLTHROUGH` (`CEL015`): `default` already matches every value, so the labels are unreachable. Trailing fallthrough labels at the end of the switch with no terminating arm MUST emit `DISALLOWED_SYNTAX`.

### Switch lift — `switch(true)` rule chain

| TS | CEL |
|---|---|
| `switch (true) { case <C1>: return <E1>; case <C2>: return <E2>; default: return <ED>; }` | `<C1> ? <E1> : <C2> ? <E2> : <ED>`; case predicates must be statically boolean or opaque |

In this mode case labels are arbitrary boolean expressions (predicates) rather than literal values; the lift drops the `discriminator == label` wrap.

The same result-family rule from literal-discriminator switch lowering applies: all returned arm/default expressions MUST share one compatible CEL result family because the output is still a nested CEL conditional.

Fallthrough groups in `switch(true)` mode OR the case predicates directly:

| TS | CEL |
|---|---|
| `case <C1>: case <C2>: return <E>;` | `(<C1> \|\| <C2>) ? <E> : …` |

Same rules: single-label arms stay unwrapped; fallthrough into `default` emits `CEL015`.

### `typeof` narrowing in equality context

When `typeof X` appears as one operand of `===` / `!==` against a string-literal tag, the implementation MUST emit the type-aware CEL form. `typeof X` in any other position MUST emit `DISALLOWED_SYNTAX`.

| TS | CEL |
|---|---|
| `typeof X === "string"` | `type(<X>) == string` |
| `typeof X === "boolean"` | `type(<X>) == bool` |
| `typeof X === "number"` | `(type(<X>) == int \|\| type(<X>) == double)` (CEL distinguishes int and double; JS does not) |
| `typeof X !== "T"` | Same with `!=` instead of `==` (and the disjunction inverted for `"number"`) |
| `"T" === typeof X` (reversed) | Identical to the non-reversed form |
| `typeof X === "object"` / `"undefined"` / `"function"` / `"symbol"` / `"bigint"` | **reject** with `DISALLOWED_SYNTAX` (P4 — see [`10-subset.md` § Inherently rejected forms](./10-subset.md#inherently-rejected-forms)) |

### `has()` lift for `'k' in obj`

When the left side of `in` is a string literal AND the right side has the named property statically declared (NOT via an index signature, NOT on an inline object literal), AND the key is a valid CEL identifier that is not a reserved word, the implementation MUST emit the `has()` lift instead of bare `in`.

| TS | CEL |
|---|---|
| `'role' in ctx.user` where `Context.user` has a `role` property | `has(user.role)` |
| `'role' in ctx.user` where `ctx.user` is `Record<string, T>` (index signature) | `"role" in user` (no lift — the property isn't statically declared) |
| `'role' in obj` where `obj` is an inline object literal `{ role: … }` | `"role" in {…}` (no lift — the user wrote a literal membership check, not a field-presence check) |
| `'role' in ctx.user` with no Context type (browser fallback) | `"role" in user` (no type info to drive the lift) |
| `'loop' in ctx.user` / `'weird-key' in ctx.user` (key is a CEL reserved word or not a valid CEL identifier) | `"loop" in user` / `"weird-key" in user` (no lift — `has()` accepts only field-selection syntax, and CEL's grammar rejects these keys as `.field` selector tokens; map membership is the value-equivalent spelling) |

### celFn inlining

A call site whose callee resolves to a `celFn(...)`-marked declaration lowers by inlining the helper body inside a `cel.bind` chain that binds each helper parameter to the corresponding call-site argument.

| TS | CEL |
|---|---|
| `helper(<A>)` where `helper = celFn((p) => <BODY>)` and `<A>` is **non-trivial** | `cel.bind(p, <A>, <BODY>)` |
| `helper(<A>)` where `<A>` is **trivial** (the same "trivial receiver" predicate defined for destructuring above) | `<BODY>` with every reference to `p` substituted by `<A>` — e.g. `isAdmin(ctx.user)` with `isAdmin = celFn((u) => u.role === "admin")` lowers to `user.role == "admin"`. CEL is side-effect-free, so re-evaluating a trivial expression per reference is free; the bind was only ever a code-size choice. Substitution is masked by any inner construct that rebinds the name (a macro callback parameter, a `const`, a nested helper's bound parameter): bound names take precedence over substitutions during identifier resolution, so shadowed references keep their inner meaning. Parameter names are validated (reserved words / identifier grammar) regardless of substitution, so a helper's validity doesn't depend on its call sites. The same substitution applies to the tail-call fold's inlined predicate parameters (`items.exists(head, head > 2)` instead of `items.exists(head, cel.bind(n, head, n > 2))`). |
| `helper(<A>, <B>)` where `helper = celFn((p, q) => <BODY>)` | per-parameter: trivial arguments substitute, non-trivial arguments bind — `cel.bind`s nest in parameter order for the bound subset |

`<BODY>` is compiled in the calling zone's emit context with the helper's bound parameters added to scope and its substituted parameters resolved through the substitution map. Substituted arguments are emitted once, at the call site, in the caller's scope.

**Operand parenthesization:** a helper call is atomic in TS precedence, but the bare body that substitution (or identity-bind elision, or an elided IIFE) puts in its place may not be. When the call sits in an operand position and the body's loosest top-level operator binds no tighter than the surrounding operator, the implementation MUST parenthesize the inlined body — `isElevated(ctx.user) && c` with body `a || b` lowers to `(a || b) && c`, and `!isAdmin(ctx.user)` to `!(a)`-style wrapping. Delimited positions (the zone top, call arguments, list elements, and a ternary's false branch) take the bare body; a ternary-shaped true branch MUST be parenthesized for CEL's `conditionalOr` grammar.

**Sourcemap attribution for substituted occurrences:** each substituted occurrence of `<A>` in the output maps to the call-site argument's source range (the zone), not the helper-file parameter reference — sourcemaps serve runtime-error attribution, and the substituted text is the argument's value source. Helper-body fragments around it keep their helper-file attribution.

Transitive helper calls compose by nesting; a parameter forwarded as a bare identifier is itself a trivial argument, so the chain collapses:

| TS | CEL |
|---|---|
| `outer(<A>)` where `outer = celFn((u) => inner(u))` and `inner = celFn((v) => <BODY>)`, `<A>` non-trivial | `cel.bind(u, <A>, <BODY with v -> u>)` |
| same, `<A>` trivial | `<BODY with v -> <A>>` |

Helper resolution rules:

- The call-site identifier MUST resolve to a single `VariableDeclaration` whose initializer is a `celFn(...)` call.
- The `celFn` identifier inside the helper module MUST itself resolve to the `@mike-north/celscript-core` export — a locally-named `celFn` is not sufficient.
- Aliased imports (`import { isAdmin as adminCheck } from "./helpers"`) resolve through the alias chain.
- Direct and mutual recursion are rejected (CEL has no recursion), **except** when the body matches the [Tail-call recursion fold](#tail-call-recursion-fold) shape — those are folded at the call site to a CEL macro instead of being inlined. Recursion detection MUST track the inlining stack across helper boundaries.

Diagnostics emitted while compiling a helper body (e.g. a `let` in the body) MUST be rewritten so that:

- The **diagnostic code** is `CEL012 HELPER_BODY_INVALID`.
- The **source range** covers the call-site expression (e.g. `badHelper(ctx.s)`) in the zone's file — not any position inside the helper's source file.
- The **message** has the form: `` Helper `NAME` body uses unsupported syntax (ORIG_CODE): ORIG_MESSAGE `` — where `NAME` is the helper's exported identifier, `ORIG_CODE` is the diagnostic code from the helper body (e.g. `CEL001`), and `ORIG_MESSAGE` is the original diagnostic message verbatim.

Example: a helper `badHelper` whose body uses `let` (which emits `CEL001`) produces: `` Helper `badHelper` body uses unsupported syntax (CEL001): `let` isn't supported. Use `const` — … `` anchored at the call-site range.

Transitive rewrites (an inner helper's body error bubbling through an outer helper) MUST NOT re-wrap the already-rewritten message; they preserve the inner message verbatim and only update the source range to the outermost call site. This avoids the doubly-nested form `` Helper a body uses … (CEL012): Helper b body uses … ``. The outermost range is the one authors see, and the inner helper name is already visible inside `ORIG_MESSAGE`.

Helper parameter validation (`HELPER_PARAMETER_INVALID`, `CEL013`):

| Parameter shape | Reject |
|---|---|
| `(...args)` (rest) | Yes — CEL has no variadic call form |
| `(x = 0)` (default) | Yes — default values are lazy semantics not in CEL |
| `({ a })` (destructured) | Yes — each parameter must be a single identifier |
| `(fn: (n: number) => boolean)` (function-typed) | Yes — CEL has no first-class functions |
| Argument count mismatch at the call site | Yes — same diagnostic family |

### Tail-call recursion fold

A `celFn` helper whose body matches the recognized tail-call shape lowers to a CEL iteration macro at the call site instead of being inlined as a recursive expression. The recognized shapes (see [`10-subset.md § Tail-call recursion fold`](./10-subset.md#tail-call-recursion-fold) for the structural constraints):

| Helper body | CEL at call site `helper(<ARG>)` |
|---|---|
| `if (xs.length === 0) return false; const [h, ...t] = xs; if (P) return true; return SELF(t);` | `<ARG>.exists(h, P)`; `P` must be statically boolean or opaque |
| `if (xs.length === 0) return true; const [h, ...t] = xs; if (P) return false; return SELF(t);` | `<ARG>.all(h, !P)`; `P` must be statically boolean or opaque |
| `if (xs.length === 0) return true; const [h, ...t] = xs; if (!P) return false; return SELF(t);` | `<ARG>.all(h, P)` (the leading `!` on the early-arm condition is unwrapped) |

The predicate `P` is compiled in the calling zone's emit context with `h` (the destructured head) added to scope as a bound identifier — the same way macro-callback bound names are tracked elsewhere in the compiler. The macro receiver `<ARG>` is the call-site argument expression compiled in the outer scope (before `h` is bound).

The destructured `t` (rest) binding is consumed by the recognizer: the rest pattern is uniquely accepted in this position despite the general `DESTRUCTURE_REST_UNSUPPORTED` (`CEL016`) rule, because the fold never actually emits a CEL list-slice. The recognizer matches the syntactic shape and emits the macro instead.

#### Multi-parameter helpers (Phase 2)

Helpers with extra parameters beyond the iterable are folded the same way; the recognizer classifies each extra parameter by syntactic use in the predicate body and emits each accordingly.

| Extra parameter | Call-site argument | Where it appears in the lowered CEL |
|---|---|---|
| **Value-typed** (used only in value positions) | Any celscript-subset expression | `cel.bind(<param>, <arg>, <macro-call>)` wraps the macro call, so the name is in scope inside the callback. |
| **Function-typed** (used as a `CallExpression` callee) | Inline arrow OR identifier resolving to a `celFn(...)`-marked helper | The arrow's body is inlined at each `pred(args)` call site inside the predicate. The arrow's parameters bind to the call's arguments via `cel.bind`. |

Recursive-call signature: every extra parameter MUST appear in the recursive call **at the same position** as it was declared, with **no transformation** — `return SELF(tail, p1, p2);` is fine; `return SELF(tail, p1 + 1, p2);` emits `CEL021` (the parameter would change across iterations, which the macro callback can't model).

Worked examples:

| TS | CEL |
|---|---|
| `anyMatching(items, target)` where `anyMatching = celFn((items, target) => { if (items.length === 0) return false; const [h, ...t] = items; if (h === target) return true; return anyMatching(t, target); })` | `cel.bind(target, <target-arg>, <items-arg>.exists(h, h == target))` |
| `anyMatching(items, (n) => n.kind === "leaf")` where the helper takes a function-typed `predicate` | `<items-arg>.exists(h, cel.bind(n, h, n.kind == "leaf"))` |
| `anyMatching(items, isLeaf)` where `isLeaf = celFn((n) => n.kind === "leaf")` | Same shape as above — the identifier resolves through `findCelFnHelper`, the celFn's arrow is the inlining target. |

Rejection paths (the compiler MUST surface, not silently fall back to recursive inlining):

| Failure | Diagnostic |
|---|---|
| Recursion appears in the body but not in tail position (e.g. inside an arithmetic expression or as one operand of `&&` / `\|\|`) | `RECURSION_NOT_TAIL_CALL` (`CEL020`) |
| Recursion is in tail position but the surrounding shape doesn't match (missing base guard, wrong destructure, base and early arms returning the same bool, extra param mutated across the recursive call, etc.) | `RECURSION_SHAPE_UNSUPPORTED` (`CEL021`) |
| A function-typed parameter receives a non-inlineable call-site argument (a runtime value, an external function reference) | `HELPER_PARAMETER_INVALID` (`CEL013`) |

The fold runs before the standard helper-inlining path; specifically, before the recursion guard in `tryInlineCelFnCall`. Without that ordering the self-call inside the helper body would trigger `HELPER_BODY_INVALID` (`CEL012`) before the recognizer got a chance to fire.

### Time and bytes

The branded value types (`Timestamp` / `Duration` / `Bytes` from `@mike-north/celscript-core`, issue #6) lower constructors to CEL casts and accessor methods to CEL methods of the same name. Call recognition is symbol-based — the callee MUST resolve to the `@mike-north/celscript-core` export, not to a locally-named shadow.

#### Constructors

| TS | CEL | Compile-time validation |
|---|---|---|
| `timestamp("2026-01-01T00:00:00Z")` | `timestamp("2026-01-01T00:00:00Z")` | RFC 3339 grammar |
| `timestamp(<NON-LITERAL>)` | `timestamp(<NON-LITERAL-CEL>)` | None — runtime parses on each eval |
| `duration("60s")`, `duration("1h30m")` | `duration("...")` | CEL duration grammar (unit-suffixed segments) |
| `duration(<NON-LITERAL>)` | `duration(<NON-LITERAL-CEL>)` | None |
| `bytes("hello")` | `bytes(b"hello")` (CEL byte-literal syntax with `b` prefix) | None — any string is a valid bytes payload |
| `bytes(<NON-LITERAL>)` | `bytes(<NON-LITERAL-CEL>)` | None |

For `bytes(...)` literals, the emitter re-escapes the source string for CEL's byte-literal lexer: quotes / backslashes are backslash-escaped; non-printable bytes (`< 0x20` or `>= 0x7f`) become `\xHH`.

#### Equality between a branded type and a non-matching peer

| TS | CEL |
|---|---|
| `<BRAND-X> === <BRAND-X>` (same brand, both sides) | `<X1> == <X2>` |
| `<BRAND-X> === <BRAND-Y>` (different brand) | **reject** `STATIC_TYPE_MISMATCH` (`CEL010`) |
| `<BRAND> === string` / `<BRAND> === number` / `<BRAND> === Date` | **reject** `STATIC_TYPE_MISMATCH` (`CEL010`) |

The check fires for `===` / `!==` only. Branded types are structurally `string & {brand}` — assignable to plain `string` — so the regular `typesAreDisjoint` check does NOT catch this case. A separate `hasBrandedTypeDisagreement` check fires when one side is a branded type and the other isn't the same brand.

#### Arithmetic

TypeScript's `+` and `-` operators on string-extended types always return `string` — the brand intersection is **not** preserved through arithmetic. The CEL evaluator still treats the lowered expression with the correct value semantics (`timestamp + duration` evaluates as a CEL timestamp), but the TS view of the resulting binding is widened to plain `string`. The "TS type" column documents what TS infers; the "CEL value" column documents what CEL computes.

Binary `+` with a branded operand MUST match one of the rows below. Other brand-plus combinations are rejected before lowering because TypeScript would use JavaScript string coercion while CEL would attempt timestamp/duration/bytes arithmetic.

| TS | CEL | CEL value | TS type of the resulting binding |
|---|---|---|---|
| `<Timestamp> + <Duration>`, `<Timestamp> - <Duration>` | `<t> + <d>`, `<t> - <d>` | timestamp | `string` |
| `<Timestamp1> - <Timestamp2>` | `<t1> - <t2>` | duration | `string` |
| `<Duration> + <Duration>`, `<Duration> - <Duration>` | `<d1> + <d2>`, `<d1> - <d2>` | duration | `string` |
| `<Bytes> + <Bytes>` (concat) | `<b1> + <b2>` | bytes | `string` |

**Implication for `===` against arithmetic results.** `(t + d) === otherTimestamp` MUST emit `STATIC_TYPE_MISMATCH` via the brand-disagreement rule — the LHS has TS type `string` while the RHS is `Timestamp`. This is consistent with the rest of the brand-vs-non-brand defense; widening would defeat the purpose. Authors who need the comparison can re-wrap with the constructor (`timestamp(t + d)`), use a type assertion, or compare via accessors. See [`10-subset.md § Time and bytes`](./10-subset.md#time-and-bytes) for the worked-out workarounds.

#### Accessor methods

| Receiver | Method | CEL |
|---|---|---|
| `Timestamp` | `.getFullYear()`, `.getMonth()`, `.getDate()`, `.getHours()`, `.getMinutes()`, `.getSeconds()`, `.getMilliseconds()`, `.getDayOfWeek()`, `.getDayOfYear()` | `<t>.<method>()` (identical name; zero arguments) |
| `Duration` | `.getHours()`, `.getMinutes()`, `.getSeconds()`, `.getMilliseconds()` | `<d>.<method>()` |

Each accessor takes zero arguments. Passing arguments emits `DISALLOWED_SYNTAX`. The CEL `getX(tz)` time-zone-aware overloads aren't exposed in v0.1 — the brand declarations don't accept a string argument, and a unit's natural lowering doesn't depend on a configurable zone.

## 20.6 Type-only annotations (erasure)

| TS | CEL |
|---|---|
| `X as T` | `<X>` |
| `<T>X` (legacy assertion) | `<X>` |
| `X satisfies T` | `<X>` |

All other TS-only constructs (type alias declarations, interface declarations, generic type parameters on the entry-point `expr<Ctx>`) MUST be erased before emit — they appear in the source for the TypeScript checker but contribute nothing to the CEL output.

## 20.7 Determinism contract

For any zone S and any well-typed context value `v`:

```
TS-eval(S, v)  ≡  CEL-eval(compile(S), v)
```

…where `≡` is "produces the same value" per P1. The contract is *output-equivalence*, not *path-equivalence*:

- CEL is free to evaluate argument lists in a different order than JS.
- CEL may short-circuit at a different boundary than the TS source suggests, as long as the final value is unchanged.
- `cel.bind` may evaluate an initializer eagerly that JS-`const` would not, as long as no observable effect depends on the timing. Since neither language has effects in this subset, this is safe.

When the contract cannot be honored (the TS form has no equivalent CEL value), the implementation MUST reject at compile time per the relevant principle, not emit a "close enough" lowering.

The contract is testable: see [`packages/compiler/src/compile.test.ts`](../packages/compiler/src/compile.test.ts) for the hand-written conformance pattern (every expected CEL string is derived from the spec, not captured from the compiler's current output — a failing test indicates a compiler bug, not a snapshot to regenerate).

### Sourcemap determinism

Every `CompiledZone` carries a `sourceMap: SourceMap` whose construction is itself part of the deterministic output. Given identical input source (and identical resolved helper-file source contents for any `celFn` inlining), a conforming implementation MUST produce a sourcemap whose:

- `entries` array — including element order, `celStart`/`celEnd` offsets, `ts.start`/`ts.end`/`ts.file` ranges, and `synthetic` flag values — is byte-identical across compilations.
- `sources` array is sorted lexicographically (the deterministic, locale-independent sort).
- `toV3().mappings` string is byte-identical across compilations.

The sourcemap layer follows the lowering's anchor rules (specified per-rule below in §§ 20.2–20.5). When a lifted form synthesizes CEL with no 1:1 TS character, the synthetic span is anchored to the named TS token in this section's "Source positions" subsection for that rule and the entry's `synthetic` flag is `true`. Authoring-time diagnostic ranges (which still hoist to the call site for celFn inlining errors, per [`30-authoring-surfaces.md`](./30-authoring-surfaces.md)) are independent of sourcemap entries; sourcemap entries preserve the actual originating file and position even when that file is a helper module.

### Source position anchors per lowering

For lowerings whose CEL output contains characters that don't correspond 1:1 to TS source characters, the implementation MUST anchor the synthetic spans as follows:

| Lowering | Synthetic span | Anchor (`ts.start`/`ts.end`/`ts.file`) |
|---|---|---|
| Optional chain `cel.bind(__tN, …)` (§ 20.5 *Optional chaining*) | The whole bind wrapper, including the synthesized `__tN` name and the `cel.bind(`, `,`, `)` scaffolding | The outermost optional-chain expression in TS (the `PropertyAccessExpression`/`ElementAccessExpression` carrying the `questionDotToken`) |
| Nullish coalescing `cel.bind(__tN, …)` (§ 20.5 *Nullish coalescing*) | Same as above for the standalone form | The `BinaryExpression` whose operator is `??` |
| Optional chain seam fusion (§ 20.5 *Optional chain seam fusion*) | The fused `cel.bind` chain | The outermost optional access; the fallback expression keeps its own attribution to the `??` RHS |
| `for-of` / `for-in` macro lift (§ 20.5 *`for-of` / `for-in` macro lift*) | The `.exists(`/`.all(`/`.filter(`/`.map(` skeleton and the `,`/`)` punctuation | The `ForOfStatement`/`ForInStatement` node. The iterable, bound name, and predicate body each keep their own (non-synthetic) attributions to their TS tokens |
| Tail-call recursion fold (§ 20.5 *Tail-call recursion fold*, both Phase 1 and Phase 2) | The macro skeleton over the lifted helper | The `CallExpression` at the zone call site. Helper body entries (the predicate, the head/tail destructure binds) preserve helper-file positions |
| Destructuring expansion (§ 20.5 *Destructuring bindings*) | The synthesized `__tN` temp bind when the receiver is non-trivial | The `BindingPattern` node |
| IIFE → `cel.bind` lift (§ 20.5 *IIFE → `cel.bind` lift*) | Each parameter's `cel.bind(name, init, …)` wrapper | The corresponding `ParameterDeclaration` |
| Block-body const-decl chain (§ 20.5 *Block-body const-decl chain*) | The chain's `cel.bind` scaffolding | The `VariableDeclaration` for each binding |
| Identifier reference (§ 20.3) when the receiver is the stripped context parameter | The bare property name | The `Identifier` of the property name (leaf), with the parent `PropertyAccessExpression` providing a wider, lower-specificity entry |

`SourceMap.lookup(celOffset)` returns the smallest-span entry containing the offset; ties on CEL width are broken by smaller TS width, so leaves (an `Identifier`) win over their containers (a `PropertyAccessExpression`) at the same CEL offset. Tooling that wants the coarse container can iterate `entries` directly.

## Cross-references

- [`10-subset.md`](./10-subset.md) for what is/isn't accepted in the first place.
- [`30-authoring-surfaces.md`](./30-authoring-surfaces.md) for the diagnostic catalog that backs the "reject with …" entries above.
- [`00-principles.md`](./00-principles.md) for the principle each P-marker references.
- [`docs/supported-features.md`](../docs/supported-features.md) for user-facing examples of each lowering in context.
