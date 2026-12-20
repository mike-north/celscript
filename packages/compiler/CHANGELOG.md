# @cel-script/compiler

## 0.5.0

### Minor Changes

- 5bfc86a: Rename packages and move publishing from GitHub Packages to npmjs.com. `@mike-north/celscript-core` is now `cel-script`, and every other `@mike-north/celscript-<name>` package is now `@cel-script/<name>`. Update imports (`import { expr } from "cel-script"`), dependencies, and the `@cel-script/ts-plugin` entry in `tsconfig.json`, and drop the `@mike-north:registry=https://npm.pkg.github.com` line from `.npmrc`. The compiler now recognizes `cel-script` as the marker module. Releases are published with npm trusted publishing and carry provenance attestations.

### Patch Changes

- Updated dependencies [5bfc86a]
  - cel-script@0.3.0

## 0.4.0

### Minor Changes

- 46bdbb2: Declare a snippet's result type with `expr<Context, R>(…)`. `Expression<Context, R>.eval` now returns `R`. It defaults to `unknown` when you name only `Context`; with no type arguments at all, TypeScript now infers `R` from the body instead of using `unknown`. The compiler checks every returned value against `R`, and against an arrow return annotation `(ctx): R =>`, and rejects a mismatch with the new diagnostic `CEL025 RESULT_TYPE_MISMATCH`. Branded values check by their CEL type: a `Timestamp` doesn't satisfy `string`, and `Timestamp - Timestamp` satisfies `Duration` (add `as Duration` to satisfy tsc too). An unresolved `R` is rejected. The emitted CEL is unchanged. A snippet whose return annotation didn't match its body used to compile and now rejects: fix the annotation or the returned value.

### Patch Changes

- Updated dependencies [46bdbb2]
  - @mike-north/celscript-core@0.2.0

## 0.3.0

### Minor Changes

- d52cc99: Optional chains and `??` over trivial receivers lower to guarded ternaries with no `cel.bind`; non-trivial roots bind once instead of once per `?.`.
  - `ctx.user?.role === "admin"` now compiles to `(user == null ? null : user.role) == "admin"` instead of `cel.bind(__t1, user, __t1 == null ? null : __t1.role) == "admin"`.
  - `ctx.name ?? "anon"` compiles to `name == null ? "anon" : name`.
  - The seam-fused `a?.b ?? d` compiles to `a == null ? d : (a.b == null ? d : a.b)`.
  - A non-trivial root (e.g. a ternary or `??` receiver) keeps exactly **one** bind — `cel.bind(__t1, E, __t1 == null ? null : (__t1.x == null ? null : __t1.x.y))` — because the bound `__tN` is itself a trivial receiver for the rest of the chain.

  The bind existed to avoid re-evaluating the receiver; CEL is side-effect-free, so repeating a trivial receiver in the guard is free, and the synthetic `__tN` names — meaningless to anyone auditing the emitted CEL — disappear from the common cases. Zones whose only bind-producing forms were chains over plain fields no longer require the `cel.bind` bindings extension at all. Bare guarded ternaries are parenthesized in operand positions whose operator binds at least as tightly (the same context-tier rule as inlined helper bodies), and sourcemaps attribute every repeated receiver occurrence to the receiver's source range.

- b1f0d01: Add `@mike-north/celscript-explain`: deterministic, template-based human-readable explanations of celscript zones.

  A new package walks a zone's TypeScript expression body and renders it as plain language for non-technical reviewers — e.g. `["admin", "super-admin"].includes(user.role)` explains as `` `user.role` is either `"admin"` or `"super-admin"` ``. The explanation is a two-level clause/phrase tree: `explainZone(zone, checker)` / `explainSource(source)` produce the tree, and `renderOutline` / `renderSentence` turn it into a neutral block/inline-run form a UI or CLI can present. Explanation is opt-in and reuses the compiler's existing `ts.Program`/`TypeChecker`, so it adds no cost to the compile path.

  Every construct is either explained by a template or explicitly bailed (an opaque clause carrying the raw source, or an inline code phrase) — there is no state where the explanation is wrong, and every simplification (e.g. an `a?.b ?? d` fallback glossed as "if not set", `.every` being vacuously true on an empty list) is recorded as a marker in the tree. A conformance corpus maps every lowering construct in `spec/20-lowering.md` to a covered fixture or an explicit intentional bail, so adding a lowering without accounting for it fails the build.

  The compiler now exports the shared type-dispatch recognizers (string- vs array-receiver classification, branded-type detection, etc.) it already used internally, plus `createZoneProgram` and `extractZones`, so the explain walker classifies receivers identically to the emitter and cannot drift from it. These are additive exports; compilation behavior is unchanged.

- 70a5b40: Emitted CEL is substantially smaller and reads closer to the source: identity binds are elided and trivial celFn arguments are substituted.
  - **Identity-bind elision**: `cel.bind(N, N, body)` — the shape every context destructure produces (`const { user, req } = ctx`), as well as same-name const aliases (`const user = ctx.user`) and same-name IIFE/helper arguments — now emits `body` directly. The initializer is an outer-scope reference to the very name being bound, so the wrapper never changed the value.
  - **Trivial-argument substitution**: a `celFn` call whose argument is a trivial expression (identifier / static member chain — re-evaluation is free in side-effect-free CEL) now inlines by substituting the parameter references for the argument text instead of binding: `isAdmin(ctx.user)` with `celFn((u) => u.role === "admin")` lowers to `user.role == "admin"`. The tail-call fold's inlined predicate parameters get the same treatment (`items.exists(head, head > 2)` instead of `items.exists(head, cel.bind(n, head, n > 2))`). Inner constructs that rebind the name (macro callbacks, consts, nested helper binds) mask the substitution, and parameter names stay validated regardless of call sites.
  - **Operand parenthesization**: when an inlined bare body lands where the helper call was an operand and its loosest top-level operator binds no tighter than the surrounding operator, it is parenthesized — `isElevated(ctx.user) && c` with body `a || b` lowers to `(a || b) && c`.
  - **Sourcemaps**: substituted occurrences map to the call-site argument's source range (the argument is the value source); helper-body fragments keep their helper-file attribution.

  Non-trivial arguments and renamed bindings keep their `cel.bind` exactly as before. Outputs for zones without destructures/helpers are byte-identical.

- 492159c: Guard optional record fields at comparison and coalesce sites so omitted fields remain distinct from explicit null. Guards now cover every optional step in a fused chain, including non-trivial receivers and keys that require CEL membership syntax. Bare optional reads and destructuring of optional keys at any depth now reject instead of emitting CEL that can fail on an absent value. Migrate top-level optional fields into a required record, or supply a defined `T | null` value before evaluation; use a comparison or `??` fallback for nested optional reads.

### Patch Changes

- 463db86: Export `COMPILER_VERSION` string sourced from package.json so consumers can report the exact compiler release that produced a given CEL output.
- 20eaa4b: Export `CORE_AMBIENT_DTS` from the compiler package so authoring surfaces (demo editor, LSP plugin, ESLint plugin) can register the exact ambient module text the compiler type-checks against, eliminating spurious TS diagnostics caused by stale or incomplete local copies.
- Updated dependencies [667f6ca]
  - @mike-north/celscript-core@0.1.1

## 0.2.0

### Minor Changes

- 1c9dbb9: The `advanced-strings` pack now enables JS-compatible UTF-16 `indexOf`/`lastIndexOf` on arbitrary text via `strings16.indexOf`/`strings16.lastIndexOf`.

  Enabling `compile(src, { packs: ["advanced-strings"] })` lowers `s.indexOf(sub[, from])` and `s.lastIndexOf(sub[, from])` on any plain `string` to the new Go host functions `strings16.indexOf(s, sub[, from])` and `strings16.lastIndexOf(s, sub[, from])` — UTF-16 code-unit indices, value-equivalent to JavaScript for all text including astral / supplementary-plane characters. For example, `"a👋b".indexOf("b")` correctly returns `3` (UTF-16) rather than `2` (CEL code-point).

  The pack also accepts `s.indexOf("", from)` / `s.lastIndexOf("", from)` with an offset (previously rejected on the base-CEL path as a G6 clamping divergence — `strings16.*` replicates JS clamping semantics, so the divergence does not apply).

  `.substring`, `.slice`, and `.charAt` are not pack-enabled: JavaScript's slice-returning methods can produce lone surrogates (e.g. `"a👋b".substring(0,2)` → `"a\uD83D"`), which have no valid CEL string representation. These methods remain BMP/ASCII-domain-only.

  A conforming CEL host must register `strings16.indexOf` and `strings16.lastIndexOf` (each with 2-arg and 3-arg fromIndex overloads). The celscript Go/wasm evaluator registers these automatically.

- dcbf158: First extension pack with host functions: enabling the `advanced-strings` pack (`compile(src, { packs: ["advanced-strings"] })`) lowers `s.length` on arbitrary text to the host function `strings16.length(s)` (UTF-16 code units, matching JavaScript) — no BMP/ASCII assertion required. The compiled zone declares `advanced-strings` in `requiredPacks`; a conforming CEL host must register the `strings16.length` function (celscript's own Go/wasm evaluator does). Without the pack (and without a domain assertion), `s.length` continues to reject with `PACK_REQUIRED` (`CEL023`). Remaining `strings16.*` methods (substring/slice/charAt/indexOf/lastIndexOf/split) follow in a subsequent change.
- 50f1598: Add the extension-pack framework core (Phase 1, additive). `compile()` now accepts `packs` and `assumeStringDomain` options, and each compiled zone reports a `requiredPacks` + `assumedPreconditions` manifest declaring what its CEL requires of the host environment and assumes about input data. Introduces the pack registry (with transitive dependency resolution and build-time validation — acyclic, deps-resolve, no capability overlap), the capability/ordered-enabler dispatch model, and the `PACK_REQUIRED` (CEL023) diagnostic. No packs ship yet and no existing output changes: with no options every zone reports empty manifests and compiles byte-identically to before. The public API gains `PackRequirement`, `Precondition`, and `StringDomain` type exports (the manifest/option types consumers need); pack-authoring types remain internal until their shape stabilizes.
- e597cc6: Names that CEL's grammar reserves can no longer produce unparseable or wrong CEL.

  CEL reserves `as`, `loop`, and `namespace` (among words TypeScript also reserves), and its grammar rejects reserved words both as identifiers and as `.field` selector tokens. Previously the compiler emitted them verbatim, producing CEL that fails to parse at evaluation time — or, for the `has()` lift, emitted `has(obj.loop)` for any statically declared key, which also fails to parse for reserved-word and non-identifier keys.
  - **New diagnostic `CEL024 RESERVED_CEL_IDENTIFIER`**: binding names that become CEL identifiers (`const` names, destructured names, IIFE parameters, macro callback parameters, `for-of`/`for-in` loop variables, `celFn` helper parameters, tail-call-fold list heads) reject with a rename suggestion when they are CEL reserved words. Context fields named with reserved words also reject — a top-level CEL variable has no index-access spelling, so such a field is unreferenceable from CEL entirely.
  - **Member access on non-root receivers lowers to index form**: `obj.loop` now emits `obj["loop"]` (value-equivalent on maps) instead of the unparseable `obj.loop`. Optional-chain steps lower the same way.
  - **`has()` lift guard**: `"loop" in obj` / `"weird-key" in obj` now stay as plain CEL `in` membership instead of lifting to `has(...)`, which only accepts field-selection syntax.
  - **CEL identifier grammar enforced the same way**: TS-legal names outside `[A-Za-z_][A-Za-z0-9_]*` (e.g. `$x`, `café`) reject as binding names and context fields with `DISALLOWED_SYNTAX` (member access on non-root receivers already lowers to index form).

  Spec: `spec/10-subset.md` § CEL reserved words, `spec/20-lowering.md` § 20.3 and § `has()` lift.

- d93d805: String base tier (first extension-framework capability): new `BmpString` / `AsciiString` refinement types and an `assumeStringDomain` compile option let UTF-16-indexed string APIs lower to base CEL when the operand is statically guaranteed BMP/ASCII (where UTF-16 code units equal Unicode code points). `.length` lowers to `size()`, and `substring`/`slice`/`charAt`/`indexOf`/`lastIndexOf` lower as before, under such an assertion; zones record a `string-domain` entry in `assumedPreconditions`. **Breaking (P1 correctness):** without a domain assertion these index-exposing methods now reject (`PACK_REQUIRED`) instead of silently emitting CEL that diverges from JavaScript for astral/emoji text. Boolean methods (`startsWith`/`endsWith`/`contains`/`matches`) and `split` are unaffected. String relational ordering and Unicode case/trim remain deferred.
- db43f93: String base tier follow-up: string relational ordering (`<`/`<=`/`>`/`>=`) now lowers to CEL when both operands are statically BMP/ASCII (a `BmpString`/`AsciiString` field or `assumeStringDomain`), and `toLowerCase`/`toUpperCase`/`trim` lower to CEL `lowerAscii`/`upperAscii`/`trim` under the stricter ASCII assertion (`AsciiString` or `assumeStringDomain: "ascii"`) — closing the ASCII portion of #98. Without the required assertion these forms reject with the `PACK_REQUIRED` diagnostic; zones record a `string-domain` entry in `assumedPreconditions` when they fire.

### Patch Changes

- 604e02b: Reject non-boolean operands in logical operators, unary not, and ternary conditions instead of relying on JavaScript truthiness that CEL cannot preserve.
- 74694e1: Reject unsafe `indexOf` and `lastIndexOf` search offset forms that rely on JavaScript defaults or coercion.
- 50dcecf: Lower `Math.round()` with an explicit `cel.bind`/`math.floor` expression instead of CEL `math.round()`, preserving JavaScript negative-half ties and signed zero.
- 642eaac: The browser host's synthetic TypeScript lib now declares the full method surface the celscript subset supports.

  Previously the synthetic lib declared only `Array<T>.length`, an index signature, and `Record`, so compiling a snippet with an explicit Context type in the browser (the playground's mode) failed with `CEL022 TS2339` for any array macro (`.some`, `.every`, …), string method (`.startsWith`, …), `Object.keys`, `Array.isArray`, `Math.*`, or `for-of` loop — the playground's default snippet showed two errors on page load. The lib now declares surface-only signatures for the supported array/string methods, the `Object`/`Array`/`Math` namespaces, the `String`/`Number`/`Boolean` cast functions, and the ES2015 iterator protocol (for `for-of` element typing), deliberately narrowed to the subset's own constraints (single-parameter, boolean-returning macro callbacks). Typed snippets now compile in the browser exactly as they do under the Node host, including type-aware dispatch.

- e25266c: Reject `Object.keys(m).includes(k)` when `k` is statically non-string, since JavaScript checks a string-key array while CEL map membership tests the key value without string coercion.
- d8e407f: Reject unsafe string `.split()` forms that rely on JavaScript defaults, dynamic or empty separators, ignored extras, non-zero limit semantics, or empty-separator Unicode behavior.
- db7da1c: Link the inherent JavaScript↔CEL divergences to author-facing docs. Diagnostics for the permanent, no-future-unlock divergences — loose equality, reference-vs-structural equality (`===`/`!==`/`.includes` on objects/arrays/maps), statically disjoint equality, non-string map keys, `in` over arrays, and the runtime-only operators (`typeof`/`instanceof`/`delete`/`void`/`new`) — now carry an optional `helpUri` (exposed via the new `DIVERGENCE_DOCS` export) pointing at a new `docs/js-cel-divergences.md` guide that explains why each diverges and what to write instead. The ESLint `valid-cel-expression` rule and the TS server plugin append that link to the surfaced message, so an author's editor squiggle links straight to the explanation. `Diagnostic` gains an optional `helpUri` field; this is additive and backward-compatible.
- 9f50b35: Reject division and modulo expressions with statically zero divisors before lowering to CEL.
- 75891b5: Reject numeric literals that would emit out-of-range CEL integer tokens.
- e597cc6: The `.includes()` → CEL `in` lowering is now parenthesized: `arr.includes(v)` emits `(v in arr)` and `Object.keys(m).includes(k)` emits `(k in m)`.

  The rewrite turns a TypeScript call — atomic in TS precedence — into a binary CEL `in` expression. Without parens the grouping changed under tighter-binding parents: `!ctx.items.includes("a")` emitted `!"a" in items`, which CEL parses as `(!"a") in items` and fails at evaluation time with `no such overload` (found by the differential fuzz suite at 2000-run depth); `ctx.flag === ctx.items.includes("a")` similarly misparsed as `(flag == "a") in items`. The TS `in` operator lowering is unchanged — TS source precedence already forces explicit parens there.

- c87ffb2: Reject `Object.keys(...)` map-key lifts on typed array, tuple, and string receivers so JavaScript property-name enumeration is not lowered as CEL list, string, or map-key operations.
- e597cc6: String literals containing a lone UTF-16 surrogate now reject at compile time instead of emitting CEL that fails to parse.

  JS strings are UTF-16 code-unit sequences, so `"a\uD800b"` is a legal JS value — but CEL strings are Unicode code-point sequences, and cel-go rejects the emitted `"\ud800"` escape with "invalid unicode code point" at parse time. The compiler now rejects such literals with `DISALLOWED_SYNTAX` (a P4 representability rejection, like the lone-surrogate wall already documented for `.substring`/`.slice`/`.charAt`). Applies to plain string literals, template-literal text parts, object-literal keys, and `switch` case labels. Paired surrogates (full astral code points such as emoji) are unaffected.

- adbd4d6: Reject `Math.abs(-9223372036854775808)` because CEL `math.abs()` overflows on the signed int64 minimum while JavaScript returns a finite number.
- dd6233a: Reject `Math.sign(-0)` because JavaScript preserves negative zero while CEL `math.sign()` does not distinguish positive and negative zero.
- 80249e3: Reject destructuring defaults on nullable source properties or elements where JavaScript would preserve `null` but the CEL missing-value guard would use the default.
- 70097b2: Numeric `int`/`double` discipline: every TypeScript `number` now lowers to a CEL `double`, so arithmetic is double-domain and bit-identical to JavaScript — `1 / 2` is `0.5` (was `0`). Integer literals emit as doubles except where consumed in place by a comparison/equality/bitwise operator or required to be an integer (list index, `int()`/`uint()` argument, string-method integer arguments). `int(x)` / `uint(x)` now round `HALF_UP` (`int(math.round(x))`) instead of truncating; `%` requires statically integer operands (CEL has no `double` modulo); and a dynamic list index must be wrapped in `int(...)`. New ESLint rule `no-unsafe-int-coercion` flags `int(...)` / `uint(...)` of an out-of-range integer literal. Configurable rounding modes are tracked in #106.
- a2d1a23: Reject strict `null` comparisons on optional-chain results where JavaScript's `undefined` short-circuit value would diverge from CEL's portable `null` sentinel.
- 7b2c839: Reject `Object.keys(m).filter(...)` and `.map(...)` because CEL map-key iteration does not preserve JavaScript's ordered key-array output.
- a3b5fc3: Add per-package READMEs (purpose, install, minimal real usage examples derived from each package's exports and tests, links to the root README and spec). These ship in the published tarballs.
- c4f957d: Reject unsafe string method and builtin calls that rely on JavaScript default, coercion, overload, or ignored-argument behavior for trim/case conversion and prefix/suffix/search predicates.
- 8a247dc: Preserve JavaScript string `.replace(search, replacement)` first-match semantics by emitting CEL's explicit replacement limit and rejecting unsupported `.replace()` arities, non-string search arguments, dynamic replacements, and replacement strings with `$` tokens.
- 49cff04: Reject non-computed `__proto__` object-literal keys so JavaScript prototype-setting syntax is not lowered as a normal CEL map entry.
- 88df682: Reject ternary and nullish coalescing expressions whose branch result families are statically incompatible in CEL.
- fcff750: Reject array `.includes(value)` when `value` is statically an object, array, tuple, or map (or a union with any such branch). JavaScript `Array.prototype.includes` uses SameValueZero, which on non-primitive values is reference identity; the CEL lowering `value in arr` compares by structural equality, so the two diverge for any pair of distinct references. The new guard mirrors the strict-equality rejection for object/array/tuple/map operands and points authors at primitive-projection workarounds (`arr.some(x => x.id === value.id)`). Branded `Timestamp` / `Duration` / `Bytes` values are unaffected because their runtime representation is a string; primitive values, branded comparisons, and the untyped fallback continue to work unchanged.
- f60309d: Reject `for-of` and `for-in` over statically string-like iterables. CEL `.exists` and `.all` macros are defined for lists and maps only — there is no string-element macro — so lifting `for (const c of s) { … }` to `s.exists(c, …)` would emit invalid CEL and error at evaluation time. The new type-aware guard catches typed `string` iterables, branded `Timestamp` / `Duration` / `Bytes` iterables (which are string-backed), and matches the pre-existing `for-in`-over-array rejection so authors learn about the divergence at compile time. Untyped (`any` / `unknown`) iterables continue to lift unchanged for the in-browser fallback.
- c2c237f: Reject statically non-boolean values in CEL boolean contexts, including logical operators, ternary conditions, predicate macros, loop/switch lifts, and folded recursion predicates, so JavaScript truthiness is not emitted as invalid or non-equivalent CEL boolean logic.
- 5615494: Reject element access on a statically string-key map receiver (e.g. `Record<string, T>` or `{[k: string]: T}`) when the index is statically not string-typed. JavaScript coerces every property key through `ToPropertyKey`, so `record[0]` looks up `record["0"]`, but CEL `map[int]` against a string-keyed map errors at evaluation time — the TypeScript source and the compiled CEL would evaluate to different values (or fail entirely). The guard mirrors the existing `<non-string> in record` rejection, keeping the receiver-and-index contract symmetric across both membership and element-access forms. Array, tuple, opaque, and string-key dynamic indexes continue to work unchanged.
- 2a0de5a: Reject `===` / `!==` between operands whose statically known types both include an object, array, tuple, or map branch. JavaScript `===` compares reference identity while CEL `==` is structural, so whole-value comparisons diverge for any pair of distinct references. Authors should compare specific primitive fields instead (e.g. `a.id === b.id`). Branded `Timestamp` / `Duration` / `Bytes` comparisons are unaffected because the runtime representation is a string.
- 7cf8a27: Reject relational comparisons that rely on JavaScript coercion and cannot be preserved by CEL ordering operators.
- 1268ccf: Reject static bitwise operands and shift counts that would rely on JavaScript's signed 32-bit coercion or shift-count masking instead of emitting non-equivalent CEL math bit calls.
- d594be3: Reject element access on string receivers (`s[i]`, `ctx.user.name[0]`, etc.). CEL's `_[_]` operator is defined for lists and maps only — there is no `<string>[<int>]` overload — so emitting `s[i]` would error at evaluation time, breaking value equivalence with JavaScript's UTF-16-code-unit indexing. The guard catches typed `string` receivers, branded `Timestamp` / `Duration` / `Bytes` receivers (which are string-backed), and unions where any branch is string-like. Authors should use `.charAt(i)` from the CEL strings extension (note CEL indexes by Unicode code point) or pre-compute the access outside the CEL zone.
- 6b946c2: Reject binary `+` forms that rely on JavaScript string coercion and cannot be preserved by CEL `+`.
- 7688f73: Reject relational comparison (`<`, `<=`, `>`, `>=`) between two statically string-typed operands. JavaScript orders strings by UTF-16 code unit, while CEL's string comparison (Go `strings.Compare`) is byte-wise UTF-8 — i.e. Unicode code-point order. The two diverge for supplementary-plane characters (code points > U+FFFF, e.g. emoji and rare CJK): JS sorts a character's lead surrogate (`0xD800`–`0xDBFF`) below BMP characters in `U+E000`–`U+FFFF`, while CEL sorts the whole code point above them, so `"\u{10000}" < ""` is `true` in JS but `false` in CEL. This is the same root cause as the already-shipped `.length` and `.trim()` rejections, and removes an inconsistency where those were rejected but string ordering was not. Number comparisons and the branded `Timestamp` / `Duration` / `Bytes` orderings (which have native CEL orderings) are unaffected; opaque (`any` / `unknown`) operands keep the untyped lowering. Authors who need ordering should compare normalized/ASCII-restricted data outside the CEL zone.
- 1999564: Reject `s.trim()` on string receivers. JavaScript trims the ECMA-262 WhiteSpace + LineTerminator set, which includes U+FEFF (ZWNBSP/BOM) and excludes U+0085 (NEL); the CEL strings extension `trim()` delegates to Go `strings.TrimSpace` / `unicode.IsSpace`, which excludes U+FEFF and includes U+0085. The two Unicode whitespace definitions disagree at those boundary code points, so the lowering cannot preserve value equivalence on every input. Pre-trim before entering the CEL zone, or compare against already-trimmed data — the rejection mirrors the existing treatment of `.toLowerCase()` / `.toUpperCase()`, which diverge between JavaScript's Unicode case mapping and CEL's ASCII-only helpers.
- 649e51e: Reject statically absent or optional tuple slot reads that would produce `undefined` in JavaScript but can fail as CEL list indexing.
- b435e49: Reject unary `+` and `-` forms that depend on JavaScript numeric coercion, and lower statically numeric unary `+` as a CEL no-op instead of emitting invalid CEL.
- 7360751: Reject root context parameter value uses that cannot lower to CEL, while preserving bare-field lowering for context member access.
- 41b1542: Reject string `.substring()`, `.charAt()`, and `.slice()` calls whose JavaScript default, extra-argument, fractional-index, negative-index, or reversed-bound behavior cannot be preserved in CEL.
- 9263288: Reject switch lifts whose returned branch expressions would produce incompatible CEL conditional result families.
- cb17d4c: Reject `.toLowerCase()` and `.toUpperCase()` in CEL zones because JavaScript applies Unicode case mapping, while CEL only exposes ASCII-only case conversion helpers.
- 318c956: Reject static string `.substring()`, `.charAt()`, and `.slice()` bounds that exceed a string literal receiver's length or cross astral-code-point boundaries before emitting CEL that would not preserve JavaScript's clamping, empty-string fallback, or UTF-16 code-unit indexing.
- dd124f1: Reject destructuring defaults whose generated CEL conditional would mix incompatible result families.
- 5e63124: Reject typed array and object spread receivers whose JavaScript spread semantics cannot be represented by CEL list or map concatenation.
- a580dcf: Preserve static `Number(-0)` as a CEL double literal `-0.0` instead of emitting `double(-0)`, which can normalize through integer zero before the cast.
- 1311704: Reject binary numeric operators whose typed operands would rely on JavaScript numeric coercion that CEL arithmetic cannot preserve.
- d2b00f4: Preserve static unary `Math.min(-0)` and `Math.max(-0)` as `-0.0`, and reject multi-argument min/max calls with static `-0` because CEL comparison macros do not preserve JavaScript's signed-zero tie-breaking.
- 83f2fa0: Reject string `.includes()` calls whose search value is statically non-string, avoiding JavaScript `ToString` coercion that CEL `.contains()` cannot preserve.
- f730637: Reject JavaScript-style constructor casts whose operands rely on coercion behavior that CEL casts cannot preserve.
- bfa1e88: Preserve JavaScript concat semantics by requiring statically classifiable string or array concat shapes, and by wrapping array concat scalar arguments as single-element CEL lists.
- ff0606a: Reject Math calls whose arity or operand types rely on JavaScript defaults, ignored arguments, or numeric coercion that CEL math functions cannot preserve.
- 57a9998: Reject string method calls whose search, bound, or offset arguments would rely on JavaScript coercion before lowering to CEL string functions.
- 6e3bcfb: Reject template literal interpolation of typed `undefined`, `void`, or optional values before lowering through CEL `string(...)`.
- e597cc6: Synthetic `cel.bind` names (`__t1`, `__t2`, …) now skip any `__tN` identifier the author used.

  `__tN` is a legal TypeScript identifier. Previously the fresh-name counter ignored author code, so a zone like `const __t1 = "guest"; return (ctx.user?.role ?? __t1) === "guest";` reused `__t1` for the synthetic optional-chain bind — the `?? __t1` fallback was captured by the synthetic binding and the compiled CEL evaluated to the wrong value (false instead of true with `user` absent), silently violating value equivalence (P1).

  The generator now scans the zone body (and every inlined `celFn` helper / arrow source file, before any synthetic name is allocated within it) and allocates around author-used `__tN` names. Output remains deterministic: the chosen names are a pure function of the source text, and sources that don't use `__tN` names compile byte-identically to before.

- 6ae786d: Reject statically string-like `.length` receivers, including branded `Bytes`, because JavaScript counts UTF-16 code units while CEL `size()` counts code points for strings and bytes for bytes.
- 16cae8a: Reject statically-known negative or fractional indexes on typed array, tuple, and string receivers instead of emitting CEL sequence indexes with different JavaScript semantics.
- 6bd8528: Lower `Math.floor()`, `Math.ceil()`, and `Math.trunc()` operands through `double()` so emitted CEL type-checks when TypeScript `number` values are represented as CEL ints.
- 961a47d: Reject statically non-string object/map `in` keys so JavaScript property-key coercion is not emitted as direct CEL map membership.
- e830bb5: Close a set of TS↔CEL value-equivalence gaps (P1) found in a follow-up sweep after the numeric int/double work:
  - **Core `int()`/`uint()` now round half away from zero** (matching the compiled `int(math.round(x))`) instead of truncating — so `expr.eval(ctx)` agrees with deployed CEL for fractional inputs (`int(2.5)` is `3`, not `2`). `uint()` now throws on a negative rounded input (CEL `uint(-1)` is a runtime error) rather than clamping to `0`.
  - **`for-in` / `in` over a possible array or nullable receiver are rejected.** JavaScript `for-in` over an array yields index strings (CEL `.exists` iterates values), `for-in` over `null` is a no-op (CEL errors), and `in` over an array checks index-property presence (CEL checks value membership) — each is now caught (union-aware) with a redirect to `for-of` / `.includes()` / a null guard.
  - **String methods require integer arguments.** A dynamic `number` (CEL `double`) passed to `charAt`/`indexOf`/`lastIndexOf`/`substring`/`slice` is rejected (wrap in `int(...)`); `uint(...)` is not accepted in these positions (CEL string functions are int-only). `indexOf("", offset)` / `lastIndexOf("", offset)` are rejected (JS clamps the empty-search offset; CEL does not).
  - **int/double arithmetic is domain-checked.** An integer literal beside an `int()`/`uint()`-typed operand in `+`/`-`/`*` stays `int`; mixing an int-typed operand with a `double` is rejected (no `add_int64_double` overload); real division `/` coerces int-typed operands via `double(...)`. Detection is recursive over compound expressions.
  - **`String(number)` / template interpolation is faithful.** A static numeric literal emits the exact JavaScript `String(value)` (JS and CEL `string(double)` formatting diverge for large/small/`-0`/`Infinity` values); a dynamic `number` is rejected (use `int(...)` for integer semantics). Interpolating a `null` emits `"null"` instead of erroring.

  Residual divergences that cannot be detected statically (`Array.includes(NaN)`; runtime `-0` in `Math.sign`/`min`/`max`) are documented in `docs/js-cel-divergences.md`.

- fcb40c6: Preserve JavaScript `.concat()` semantics for typed array scalar arguments and reject typed concat forms that cannot lower to equivalent CEL.
- Updated dependencies [a3b5fc3]
- Updated dependencies [d93d805]
- Updated dependencies [6ae786d]
- Updated dependencies [e830bb5]
  - @mike-north/celscript-core@0.1.0

## 0.1.0

### Minor Changes

- 483f833: Report TypeScript semantic errors inside explicitly typed celscript zones instead of emitting CEL for invalid code.
- c881fbb: Add bidirectional sourcemap support. Each `CompiledZone` now carries a
  `sourceMap: SourceMap` mapping CEL output offsets to TypeScript source
  ranges, with file attribution so `celFn` helper inlining across module
  boundaries is faithful. `SourceMap.lookup(celOffset)` returns the
  most-specific containing entry; `findCelSpans(loc)` provides the
  inverse direction; `toV3()` emits canonical Source Map v3 JSON via
  `@jridgewell/sourcemap-codec` for browser-devtools and IDE consumers.

### Patch Changes

- a2436c6: Reject typed string-method calls and array-macro callback shapes that cannot lower to equivalent CEL.
- b458f59: Reject JavaScript-only `thisArg` and `fromIndex` arguments on CEL-lowered array and string methods instead of silently dropping them.
- c167f38: Fix CEL lowering for numeric object literal keys.
- 9594e73: Reject unsupported `Object.keys(m)` receiver methods instead of lowering them as generic string or array calls.
- 346716c: Reject typed receiver method calls that cannot lower to equivalent CEL string, list, or map operations.
- 2ab0a12: Preserve typed object `.length` property access instead of lowering it to CEL `size()`.
