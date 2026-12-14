# Spec internal-consistency audit 2026-06-15

## Summary

- Total audited units: 145
- Issues filed: 6
- S1: 4
- S2: 2
- S3: 0
- Duplicate findings: 0
- Spec/docs/code files modified: none

Filed issues:

- https://github.com/mike-north/celscript/issues/134 - S1 branded time/bytes operations violate P1
- https://github.com/mike-north/celscript/issues/135 - S1 extension packs contradict P2
- https://github.com/mike-north/celscript/issues/136 - S1 `spec/20` rejects pack-enabled string `.length`
- https://github.com/mike-north/celscript/issues/137 - S2 `docs/principles.md` examples contradict current subset
- https://github.com/mike-north/celscript/issues/138 - S2 `docs/ecma262-coverage.md` stale for shipped features/catalog
- https://github.com/mike-north/celscript/issues/139 - S1 accepted NaN/signed-zero divergences lack P1 carve-out

## Coverage ledger - spec sections

| Unit | Verdict | Issue link | Notes |
|---|---|---|---|
| `spec/README.md` reading guide | Clean | | Correctly identifies normative files and lockstep docs. |
| `spec/README.md` conformance | Issue | #136 | Conformance requires every supported `10` form to have a `20` lowering; pack-enabled string `.length` violates that. |
| `spec/README.md` status/versioning | Clean | | Future-work non-normativity is clear. |
| `spec/00-principles.md` P1 value equivalence | Issue | #134, #139 | Branded value operations and documented accepted NaN/signed-zero residuals do not satisfy P1 as written. |
| `spec/00-principles.md` P2 capability envelope | Issue | #135 | P2 forbids custom function registration while `advanced-strings` requires `strings16.*`. |
| `spec/00-principles.md` P3 broad TypeScript support | Clean | | Principle is internally bounded by P1/P2/P4/P5. Docs example drift filed separately. |
| `spec/00-principles.md` P4 conceptual identity | Clean | | Rejection examples align with `10`/`30`. |
| `spec/00-principles.md` P5 type-checking | Clean | | Type-info obligations align with `30` degradation matrix. |
| `spec/00-principles.md` application checklist | Issue | #135 | Checklist still says drop features requiring custom functions; extension packs are now normative. |
| `spec/10-subset.md` entry-point shape | Clean | | `expr<Context>((ctx) => BODY)` and `CEL008` are defined and cataloged. |
| `spec/10-subset.md` body shapes | Clean | | Accepted block shapes have lowering coverage in `20.5`; invalid shapes map to `CEL008`/`CEL001`. |
| `spec/10-subset.md` supported forms overview | Clean | | Cross-reference intent is clear. |
| `spec/10-subset.md` 10.1 literals | Clean | | Literal accept/reject rows have matching lowering/rejection entries. |
| `spec/10-subset.md` 10.2 operators | Clean | | Operator rows are covered in `20.2`/`20.4`; residual IEEE edge filed under P1. |
| `spec/10-subset.md` 10.3 member access and structures | Issue | #136 | String `.length` with `advanced-strings` is supported here but contradicted by `20.3`. |
| `spec/10-subset.md` 10.4 method calls | Clean | | Method accept/reject rows have `20.4` coverage. |
| `spec/10-subset.md` 10.5 pattern lifts | Clean | | Optional chain, IIFE, destructuring, loop, switch, `typeof`, and `celFn` are covered in `20.5`. |
| `spec/10-subset.md` 10.6 type-only annotations | Clean | | Erasure covered in `20.6`; non-null assertion rejection covered in `30`. |
| `spec/10-subset.md` 10.7 identifiers and bindings | Clean | | Resolution order and reserved-word handling covered in `20.3` and diagnostics. |
| `spec/10-subset.md` out-of-shape loop limitations | Clean | | `for-of`/`for-in` lift constraints covered in `20.5`; diagnostics defined. |
| `spec/10-subset.md` switch lift limitations | Clean | | Literal and `switch(true)` lowerings covered in `20.5`. |
| `spec/10-subset.md` IIFE lift limitations | Clean | | Arity/parameter/body constraints covered in `20.5`. |
| `spec/10-subset.md` optional-chain limitations | Clean | | Direct null comparison rejection covered in `20.5`. |
| `spec/10-subset.md` destructuring bindings | Clean | | Supported and rejected sub-shapes covered in `20.5`; diagnostics defined. |
| `spec/10-subset.md` celFn helpers | Clean | | Helper rules covered in `20.5` and `30`. |
| `spec/10-subset.md` tail-call recursion fold | Clean | | Fold shapes and rejection paths covered in `20.5`. |
| `spec/10-subset.md` time and bytes | Issue | #134 | Normative branded operations conflict with P1 TypeScript runtime equivalence. |
| `spec/10-subset.md` inherently rejected forms | Clean | | Rejected form diagnostics are all cataloged in `30`. |
| `spec/10-subset.md` 10.8 extension packs | Issue | #135, #136 | Pack model conflicts with P2; string `.length` pack lowering contradicted by `20`. |
| `spec/20-lowering.md` notation | Clean | | Synthetic bind hygiene is specified; no catalog mismatch. |
| `spec/20-lowering.md` 20.1 literals | Clean | | Literal lowerings match `10.1`, including template numeric rejection. |
| `spec/20-lowering.md` 20.2 operators | Clean | | Operator lowerings match `10.2`; accepted IEEE residuals filed against P1 scope. |
| `spec/20-lowering.md` 20.3 member access | Issue | #136 | No-domain string `.length` row rejects even when `advanced-strings` is enabled. |
| `spec/20-lowering.md` 20.4 array macros | Clean | | Array macro and `.includes` rows match `10.4`. |
| `spec/20-lowering.md` 20.4 relational comparisons | Clean | | String-domain and mixed-family behavior matches `10.2`. |
| `spec/20-lowering.md` 20.4 string methods | Clean | | Pack-enabled `indexOf`/`lastIndexOf` are described; `.length` remains the separate gap. |
| `spec/20-lowering.md` 20.4 math/casts | Clean | | Math and cast lowerings match `10.4`; dynamic number stringification rejected. |
| `spec/20-lowering.md` 20.5 optional chaining | Clean | | Null sentinel and direct null comparison rejection are explicit. |
| `spec/20-lowering.md` 20.5 nullish coalescing | Clean | | Compatible-family guard is specified. |
| `spec/20-lowering.md` 20.5 optional-chain seam fusion | Clean | | Fused single-bind form is deterministic. |
| `spec/20-lowering.md` 20.5 IIFE and const bind lifts | Clean | | Arity/body constraints and identity-bind elision are specified. |
| `spec/20-lowering.md` 20.5 destructuring | Clean | | Object, array, IIFE, and rejection sub-shapes are covered. |
| `spec/20-lowering.md` 20.5 loop macro lift | Clean | | Loop constraints and map/list/string guards match `10`. |
| `spec/20-lowering.md` 20.5 switch lift | Clean | | Literal, fallthrough, and `switch(true)` lowerings match `10`. |
| `spec/20-lowering.md` 20.5 `typeof` and `has()` lift | Clean | | Supported tags and rejected tags match `10`. |
| `spec/20-lowering.md` 20.5 celFn inlining | Clean | | Helper diagnostics and substitution/parenthesization are specified. |
| `spec/20-lowering.md` 20.5 tail-call recursion fold | Clean | | Single and multi-parameter folds match `10`. |
| `spec/20-lowering.md` time and bytes | Issue | #134 | Lowerings produce CEL time/bytes semantics that TS runtime branded strings do not produce. |
| `spec/20-lowering.md` 20.6 type-only annotations | Clean | | Erasure rules match `10.6`. |
| `spec/20-lowering.md` 20.7 determinism contract | Issue | #134, #139 | Contract lacks carve-outs for branded operations and residual IEEE accepted divergences. |
| `spec/20-lowering.md` sourcemap determinism and anchors | Clean | | Sourcemap API aligns with `30`. |
| `spec/30-authoring-surfaces.md` three-surface model | Clean | | Compiler-as-kernel rule is internally consistent. |
| `spec/30-authoring-surfaces.md` validation responsibility | Clean | | TypeScript/compiler/host responsibility split is clear. |
| `spec/30-authoring-surfaces.md` parity | Clean | | Code/range/decision/message parity is specified. |
| `spec/30-authoring-surfaces.md` formula-bar parity | Clean | | Degradation is documented. |
| `spec/30-authoring-surfaces.md` diagnostic codes | Clean | | Every `CEL00X` mentioned in `spec/` is defined here. |
| `spec/30-authoring-surfaces.md` diagnostic delivery | Clean | | Compiler, TS plugin, and ESLint delivery contracts are defined. |
| `spec/30-authoring-surfaces.md` sourcemap surface | Clean | | Matches `20.7`. |
| `spec/30-authoring-surfaces.md` autofixes | Clean | | Object.assign autofix is scoped and P1-gated. |
| `spec/30-authoring-surfaces.md` type-checker integration | Clean | | Degradation matrix is explicit; some fallbacks can runtime-error but are documented as missing-type-info degradation. |
| `spec/30-authoring-surfaces.md` determinism delivery | Clean | | End-to-end delivery matches the diagnostic catalog. |
| `spec/90-future-work.md` 90.1 sourcemap support | Clean | | Clearly marked shipped/historical and points to normative sections. |
| `spec/90-future-work.md` 90.2 user-defined utility functions | Clean | | Clearly marked shipped/historical; remaining follow-ups tracked. |
| `spec/90-future-work.md` 90.3 tail-call recursion fold | Clean | | Clearly marked shipped/historical; reduce follow-up remains future. |
| `spec/90-future-work.md` 90.4 numeric discipline | Clean | | Historical plus future rounding modes; no internal contradiction beyond P1 residual filed separately. |
| `spec/90-future-work.md` 90.5 branded types | Issue | #134 | Historical section is not the defect; the shipped normative surface it points to conflicts with P1. |
| `spec/90-future-work.md` 90.6 other tracked items | Clean | | Non-normative tracking table. |
| `spec/90-future-work.md` 90.7 string semantics | Clean | | Points to shipped pack/domain split. |
| `spec/90-future-work.md` 90.8 extension packs | Issue | #135 | Confirms host-function pack model that P2 still forbids. |

## Coverage ledger - diagnostic codes

| Unit | Verdict | Issue link | Notes |
|---|---|---|---|
| `CEL001 DISALLOWED_SYNTAX` | Clean | | Defined in `30`; all generic rejection references resolve. |
| `CEL002 LOOSE_EQUALITY` | Clean | | Defined and used for `==`/`!=`. |
| `CEL003 NON_WHITELISTED_CALL` | Clean | | Defined and used for unknown calls/standalone `Object.keys`. |
| `CEL004 UNSUPPORTED_ARRAY_METHOD` | Clean | | Defined and used for unsupported array/string receiver methods. |
| `CEL005 TEMPLATE_INTERPOLATION` | Clean | | Defined; docs/principles stale example filed separately under #137. |
| `CEL006 REGEX_LITERAL` | Clean | | Defined and used for regex literals. |
| `CEL007 UNBOUND_IDENTIFIER` | Clean | | Defined and used for free identifiers. |
| `CEL008 INVALID_ZONE_SHAPE` | Clean | | Defined and used for bad entry/body shapes. |
| `CEL009 IN_OVER_ARRAY` | Clean | | Defined and used for array/union-array `in`; docs/principles contradiction filed #137. |
| `CEL010 STATIC_TYPE_MISMATCH` | Clean | | Defined and used for disjoint and branded equality checks. |
| `CEL011 NON_CELFN_HELPER` | Clean | | Defined and used for non-`celFn` external calls. |
| `CEL012 HELPER_BODY_INVALID` | Clean | | Defined and used for helper body/recursion errors. |
| `CEL013 HELPER_PARAMETER_INVALID` | Clean | | Defined and used for helper parameter/call mismatch errors. |
| `CEL015 UNREACHABLE_CASE_FALLTHROUGH` | Clean | | Defined and used for switch fallthrough into default. |
| `CEL016 DESTRUCTURE_REST_UNSUPPORTED` | Clean | | Defined and used for object/array rest destructuring. |
| `CEL017 DESTRUCTURE_NESTED_UNSUPPORTED` | Clean | | Defined and used for nested destructuring. |
| `CEL018 DESTRUCTURE_COMPUTED_KEY` | Clean | | Defined and used for computed destructuring keys. |
| `CEL019 DESTRUCTURE_IN_MACRO_CALLBACK` | Clean | | Defined and used for macro callback/loop destructuring. |
| `CEL020 RECURSION_NOT_TAIL_CALL` | Clean | | Defined and used for non-tail recursive helper calls. |
| `CEL021 RECURSION_SHAPE_UNSUPPORTED` | Clean | | Defined and used for unrecognized tail recursion shape. |
| `CEL022 TYPESCRIPT_TYPE_ERROR` | Clean | | Defined and used for typed access errors. |
| `CEL023 PACK_REQUIRED` | Issue | #135 | Code is defined; the issue is that pack-enabled exits conflict with P2. |
| `CEL024 RESERVED_CEL_IDENTIFIER` | Clean | | Defined and used for reserved names/context fields. |
| `CEL999 INTERNAL_UNHANDLED` | Clean | | Defined as compiler bug, not author error. |

## Coverage ledger - supported forms and lowerings

| Unit | Verdict | Issue link | Notes |
|---|---|---|---|
| Decimal numeric literals | Clean | | Supported with finite/range constraints; lowering specified in `20.1`. |
| Hex/octal/binary numeric literals | Clean | | Normalized lowering specified. |
| Numeric separators | Clean | | Underscore stripping specified. |
| Exponent numeric literals | Clean | | Expanded decimal normalization specified. |
| String literals | Clean | | Double-quote re-emission and lone-surrogate rejection specified. |
| No-substitution template literals | Clean | | Plain string lowering specified. |
| Template interpolation | Clean | | String/boolean/null/integer forms specified; dynamic number rejection covered. |
| Boolean and null literals | Clean | | Identity lowering specified. |
| Array literals without spread | Clean | | List literal lowering specified. |
| Array literal spread | Clean | | Literal flattening and variable concat specified. |
| Object literals without spread | Clean | | Map literal lowering and `__proto__` rejection specified. |
| Object spread | Clean | | Map merge/static flattening specified. |
| Strict equality/inequality | Clean | | Primitive/brand pass-through and structural identity rejection specified. |
| Relational comparisons | Clean | | Number/brand/string-domain rules specified. |
| Arithmetic `+ - * /` | Clean | | Double-domain, int-domain, brand pairs, and zero-divisor rules specified; branded P1 filed #134. |
| Modulo `%` | Clean | | Integer-valued-only rule specified. |
| Logical `&&`, `||`, `!` | Clean | | Boolean-only rule specified. |
| `in` membership/object key presence | Clean | | Object/map and `has()` lift specified; array rejection specified. |
| Ternary conditional | Clean | | Boolean condition and branch-family rule specified. |
| Bitwise operators | Clean | | `math.bit*` lowerings and static guards specified. |
| Unary `+`, `-`, `~` | Clean | | Numeric/bitwise lowerings and coercion rejections specified. |
| Property access | Clean | | Context strip, reserved-word rewrite, root rejection specified. |
| Element access | Clean | | List/map constraints, dynamic int requirements, string rejection specified. |
| Array/list `.length` | Clean | | `size()` lowering specified. |
| String `.length` with domain assertion | Clean | | `size()` plus precondition specified. |
| String `.length` with `advanced-strings` | Issue | #136 | Supported in `10`, rejected/missing in `20`. |
| `Object.keys(m).length` | Clean | | `size(m)` lowering specified. |
| `Object.keys(m).some/every/includes` | Clean | | Map macro/membership lowerings specified. |
| String boolean methods `.startsWith/.endsWith/.contains/.matches/.includes` | Clean | | Method/function arity and type constraints specified. |
| String `.concat` | Clean | | Static string concat specified. |
| String ASCII `.toLowerCase/.toUpperCase/.trim` | Clean | | ASCII-domain lowering specified; docs/principles stale rejection filed #137. |
| String `.split` | Clean | | Static non-empty separator and limit rules specified. |
| String `.replace` | Clean | | First-match limit and replacement-literal constraints specified. |
| String `.substring/.slice/.charAt` domain path | Clean | | Domain-only lowering and lone-surrogate wall specified. |
| String `.indexOf/.lastIndexOf` domain path | Clean | | Base lowering, offset guards, empty-search caveat specified. |
| String `.indexOf/.lastIndexOf` `advanced-strings` path | Clean | | Pack lowering described in `20.4`; P2 pack model filed #135. |
| Array `.some/.every/.filter/.map` | Clean | | CEL macro lowerings specified. |
| Array `.includes` | Issue | #139 | Lowering specified; accepted NaN edge lacks P1 carve-out. |
| Array `.concat` | Clean | | Static list/scalar concatenation specified. |
| `Array.isArray` | Clean | | `type(x) == list` specified. |
| `Math.min/.max` | Issue | #139 | Lowering specified; runtime `-0` edge lacks P1 carve-out. |
| `Math.abs/.floor/.ceil/.round/.trunc/.sign/.sqrt` | Issue | #139 | Lowerings specified; `Math.sign(ctx.x)` `-0` edge lacks P1 carve-out. |
| `String/Number/Boolean` casts | Clean | | Safe operand sets and dynamic number rejection specified. |
| Explicit `int/double/uint` casts | Clean | | Rounding/pass-through rules specified. |
| Optional chaining | Clean | | Trivial/non-trivial lowering and null comparison rejection specified. |
| Nullish coalescing | Clean | | Bind/ternary lowering specified. |
| Optional chain plus `??` seam | Clean | | Fused lowering specified. |
| IIFE lift | Clean | | `cel.bind` lowering and constraints specified. |
| Block `const` chain | Clean | | `cel.bind` chain and identity-bind elision specified. |
| Destructuring bindings | Clean | | Flat object/array/IIFE expansion and rejection codes specified. |
| `for-of`/`for-in` macro lift | Clean | | `.exists/.all` lowering and type-aware guards specified. |
| Switch literal discriminator | Clean | | Ternary chain, default requirement, and fallthrough specified. |
| `switch(true)` rule chain | Clean | | Predicate ternary chain specified. |
| `typeof x === "T"` | Clean | | Supported tags and rejected tags specified. |
| `has()` lift | Clean | | Static-declared-property conditions specified. |
| `celFn` helpers | Clean | | Inlining, diagnostics, recursion handling specified. |
| Tail-call recursion fold | Clean | | Exists/all fold and multi-parameter rules specified. |
| Branded `timestamp/duration/bytes` constructors | Issue | #134 | CEL lowering specified, but local TS runtime equivalence is not. |
| Branded time/duration/bytes comparisons/arithmetic/accessors | Issue | #134 | Normative lowerings conflict with P1 TypeScript execution. |
| Type annotations/assertions/`satisfies` | Clean | | Erasure specified. |

## Coverage ledger - rejected and limitation groups

| Unit | Verdict | Issue link | Notes |
|---|---|---|---|
| `let`/`var` | Clean | | Rejected with `DISALLOWED_SYNTAX`; surviving `const` form named. |
| Loose equality `==`/`!=` | Clean | | Rejected with `CEL002`; strict forms named. |
| Whole object/array/map strict equality | Clean | | Rejected due reference-vs-structural identity. |
| Non-null assertion `x!` | Clean | | Rejected; optional/ternary alternatives named. |
| `in` over arrays/union arrays | Clean | | Rejected with `CEL009`. |
| Invalid tuple/string indexes | Clean | | Rejected due undefined/string-index semantics. |
| Optional-chain direct null comparison | Clean | | Rejected due null sentinel mismatch. |
| Unsupported array methods | Clean | | Rejected with `CEL004` or `CEL001` as specified. |
| Unsupported string/method arities/coercions | Clean | | Rejections and `PACK_REQUIRED` exits specified. |
| Unsupported Math arities/coercions/functions | Clean | | Rejections specified. |
| Object.values/entries/assign/hasOwn/fromEntries | Clean | | Rejection rationale specified. |
| Regex literals and tagged templates | Clean | | Rejected with `CEL006`/`CEL001`. |
| Runtime operators `typeof` bare, `instanceof`, `delete`, `void`, `new` | Clean | | Rejections specified. |
| Mutation/update/assignment | Clean | | Rejected with `DISALLOWED_SYNTAX`. |
| Statements outside body shapes | Clean | | Rejected with `CEL008`/`CEL001`. |
| `class`, function declarations/generators/async/try/throw | Clean | | Rejected with no CEL equivalent. |
| Dynamic import/import.meta/new.target/globals | Clean | | Rejections specified. |
| Destructuring rest/nested/computed/macro callback | Clean | | Targeted diagnostics `CEL016`-`CEL019` defined. |
| Helper invalid body/params/non-helper calls | Clean | | `CEL011`-`CEL013` defined. |
| Tail recursion invalid shape/non-tail | Clean | | `CEL020`/`CEL021` defined. |
| Reserved CEL identifiers | Clean | | `CEL024` defined and lowering fallback for non-root members specified. |

## Coverage ledger - docs lockstep and P1 stress tests

| Unit | Verdict | Issue link | Notes |
|---|---|---|---|
| `docs/principles.md` lockstep with `spec/00` | Issue | #137 | Examples for template interpolation, string case conversion, and `x in arr` are stale. |
| `docs/supported-features.md` feature catalog | Considered-no-defect | | Broadly agrees with current spec; branded local-eval caveat is evidence for #134 rather than a separate doc defect. |
| `docs/ecma262-coverage.md` ECMA cross-reference | Issue | #138 | Stale for branded types, advanced-strings, and `CEL011`-`CEL024`. |
| `docs/js-cel-divergences.md` inherent divergence guide | Issue | #139 | Residual accepted `NaN`/`-0` divergences conflict with P1 as written. |
| P1 claim: literal and primitive lowerings produce same value | Clean | | Numeric, string, boolean, null lowerings are constrained to avoid known divergences. |
| P1 claim: dynamic number stringification is rejected | Clean | | `10`/`20` reject dynamic number template/String cases. |
| P1 claim: string UTF-16/code-point boundary is gated | Clean | | Domain assertions, pack paths, and lone-surrogate rejections are documented. |
| P1 claim: object identity is rejected where CEL structural equality would differ | Clean | | Whole object equality and object-valued `.includes` are rejected. |
| P1 claim: optional chaining uses null sentinel safely | Clean | | Direct null comparisons are rejected; `??` seam fused. |
| P1 claim: branded time/bytes operations produce same value | Issue | #134 | TypeScript branded strings do not evaluate like CEL timestamp/duration/bytes. |
| P1 claim: accepted IEEE residuals are acceptable | Issue | #139 | P1 has no input-domain carve-out for `NaN` and runtime `-0`. |

## Cross-reference maps

Diagnostic map verdict:

- All `CEL00X` codes mentioned in `spec/00`, `spec/10`, `spec/20`, `spec/30`, `spec/90`, and `spec/README` are defined in `spec/30-authoring-surfaces.md`.
- `docs/ecma262-coverage.md` has a stale diagnostic table that omits `CEL011`-`CEL024`; filed as #138.

Form-to-lowering verdict:

- Every supported form in `spec/10-subset.md` has a matching lowering or explicit rejection path in `spec/20-lowering.md` except pack-enabled plain-string `.length`; filed as #136.
- Pack-enabled `.indexOf`/`.lastIndexOf` are described in `20.4`, although the broader pack model conflicts with P2; filed as #135.

Lowering-to-form verdict:

- Every lowering family in `spec/20-lowering.md` has a corresponding accepted form or limitation in `spec/10-subset.md`.
- Time/bytes lowerings have corresponding `10` forms but conflict with P1; filed as #134.

Duplicate search receipts:

- Searched existing issues for `advanced-strings P2 custom host registration`, `strings16 length lowering spec/20 advanced-strings`, `docs principles in over array`, `ecma262 timestamp diagnostic catalog stale`, `Timestamp Duration P1 value equivalence local eval branded types`, and `NaN Array.includes Math.sign -0 P1 value equivalence`.
- Also reviewed all current `spec`-labeled issues before filing.
- No duplicate issue found for any filed finding.
