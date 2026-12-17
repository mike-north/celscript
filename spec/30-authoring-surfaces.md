# celscript spec § 30 — Authoring surfaces

celscript's determinism guarantee (P1) is delivered to authors through **three cooperating surfaces** that all share a single source of truth: the compiler. Each surface adds a different latency / context envelope around the same diagnostic catalog.

| Surface                                                         | Activation                                                           | Latency                         | What it adds beyond the compiler                                                          |
| --------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------- |
| **`@mike-north/celscript-compiler`**                                       | Programmatic, build-time, CI                                         | One-shot per source             | The ground truth — emits CEL, computes diagnostics                                        |
| **`@mike-north/celscript-ts-plugin`** (TypeScript Language Service plugin) | The user's editor (VS Code, etc.) when configured in `tsconfig.json` | As the user types               | Diagnostics inline; CEL output on hover                                                   |
| **`@mike-north/celscript-eslint-plugin`**                                  | `eslint` runs (editor, pre-commit, CI)                               | Per file save / lint invocation | Same diagnostics as `lint`-level errors; autofixes for the cases that have a faithful one |

This document specifies the contract each surface MUST honor for the determinism guarantee to hold end-to-end. The catalog of diagnostic codes is normative across all three surfaces.

## The "three-surface" model

The compiler is the **only** surface that knows how to lower TypeScript to CEL. That makes it the validation kernel for celscript: every surface that reports celscript-specific accept/reject feedback MUST ultimately consume compiler diagnostics rather than reimplementing the subset rules.

Both the ESLint plugin and the TS-server plugin are thin adapters that:

1. Locate every celscript zone in the file (`export default expr(…)`).
2. Invoke the compiler on each zone's source.
3. Map the compiler's `Diagnostic[]` output into the surface's native diagnostic format.
4. (Optionally) provide surface-specific extras — autofixes (ESLint), CEL-on-hover (ts-plugin).

A conforming implementation MUST NOT duplicate the compiler's reject/accept decisions in either adapter. If a snippet compiles cleanly in the compiler but the ESLint plugin reports an error on it, that's a divergence bug, not a feature.

```
                    ┌─────────────────────────────┐
                    │     @mike-north/celscript-compiler     │
                    │                             │
                    │  compile(source) → {        │
                    │    cel: string | null,      │
                    │    diagnostics: [{ code,    │
                    │      message, range }, …]   │
                    │  }                          │
                    └────────────┬────────────────┘
                                 │
            ┌────────────────────┼────────────────────┐
            ▼                    ▼                    ▼
   ┌────────────────┐   ┌────────────────┐   ┌────────────────┐
   │   CLI / CI /   │   │   ts-plugin    │   │ eslint-plugin  │
   │   build step   │   │ (in editor TS  │   │ (lint runner)  │
   │                │   │   service)     │   │                │
   └────────────────┘   └────────────────┘   └────────────────┘
```

## Validation responsibility

Every validation rule SHOULD live at the earliest surface that has enough information to report it accurately, while still being enforced by the compiler before CEL is emitted.

| Rule kind                        | Primary owner                                              | Required behavior                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plain TypeScript correctness     | TypeScript checker                                         | Field existence, call arity, type assignability, and ordinary narrowing errors SHOULD appear as normal TypeScript diagnostics in pro-code editors and any formula-bar implementation backed by equivalent type context.                                                                                                                                                                                                                                  |
| celscript subset and equivalence | Compiler                                                   | Unsupported syntax, invalid zone shapes, non-whitelisted calls, unsafe JS/CEL semantic mismatches, and type-aware celscript rules MUST be compiler diagnostics from the shared catalog.                                                                                                                                                                                                                                                                  |
| Surface delivery                 | TS-server plugin, ESLint plugin, formula-bar/demo adapters | Delivery surfaces MUST preserve compiler diagnostic code, range intent, and actionable guidance for compiler errors, adapting only presentation to the host UI. Non-error compiler diagnostics MAY be omitted unless a delivery surface explicitly supports them.                                                                                                                                                                                        |
| CEL target validity              | Build/host validation backstop                             | Build or release pipelines SHOULD parse and type-check emitted CEL under the portable target envelope from [`00-principles.md` § P2](./00-principles.md#p2--capability-envelope) before shipping it. This is a required validation strategy, not yet an `@mike-north/celscript-compiler` guarantee. A CEL-target failure caused by valid source is a compiler bug; a failure caused by an author-visible construct SHOULD become a first-class `CEL00X` diagnostic. |
| Runtime data failures            | CEL host + sourcemap consumers                             | Runtime evaluation SHOULD only be left with data-dependent failures that cannot be known statically, such as malformed dynamic timestamps, divide-by-zero, or context values that violate the declared `Context` shape.                                                                                                                                                                                                                                  |

The goal is to minimize "compiled successfully, failed immediately at CEL runtime" outcomes. If a future change introduces a runtime failure that can be predicted from source, the validation belongs in TypeScript, the compiler, or CEL target checking rather than in host documentation alone.

## Parity

The three surfaces MUST agree on:

| Property                    | Required parity                                                                                                                                                                                                                                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Diagnostic code**         | All three emit the same `CEL00X` code for the same source. The catalog below is the source of truth.                                                                                                                                                                                                     |
| **Source range**            | All three locate the diagnostic at a source range that overlaps the offending construct. Exact start/end UTF-16 source-string offsets MAY differ where the host's diagnostic model demands wider/narrower ranges (e.g. some hosts highlight whole expressions; others highlight just an operator token). |
| **Accept/reject decision**  | The set of programs each surface flags as ERROR-level is identical to the set the compiler flags. Surfaces MAY add WARNING-level diagnostics not present in the compiler (e.g. style preferences); they MUST NOT downgrade compiler errors below ERROR level.                                            |
| **Diagnostic message text** | SHOULD match across surfaces. Implementations MAY adapt the text slightly to the host's idioms (an ESLint message saying "Replace this with …" vs the compiler saying "Use … instead") as long as the substantive guidance and the named replacement form are identical.                                 |

If a snippet compiles cleanly with the celscript compiler but ESLint reports an error code in the `CEL` family on it, that's a divergence bug. The conformance corpus includes "parity tests" that compile the same fixture through all three surfaces and assert equal sets of diagnostic codes.

### Formula-bar and pro-code parity

Formula-bar authoring surfaces, including the demo's split Context/Body editors, synthesize full celscript source before invoking the compiler. They are therefore part of the same feedback contract as pro-code authoring when they have equivalent source and type context.

The required parity is about **what kind of feedback is surfaced**, not whether the UI looks identical:

| Feedback property              | Required parity                                                                                                                                                                                                                                     |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compiler diagnostic categories | If a pro-code surface would show a `CEL00X` error for the synthesized source, the formula-bar surface MUST show the same kind of author-actionable feedback in the pane that owns the offending text whenever the diagnostic can be mapped there.   |
| TypeScript diagnostics         | If the formula-bar surface provides equivalent `Context` type information, it SHOULD surface ordinary TypeScript errors for the authored expression just as pro-code editors do.                                                                    |
| Severity and actionability     | Formula-bar feedback MUST NOT downgrade compiler errors to warnings or hide them behind a successful CEL output. Presentation MAY differ: markers, status rows, inline messages, or disabled output are all acceptable.                             |
| Graceful degradation           | When a formula-bar surface lacks type information, source mapping, or a host feature available to pro-code authoring, the limitation MUST be documented or made visible enough that authors do not mistake missing feedback for validation success. |

Formula-bar-only convenience diagnostics such as `DEMO001` MAY exist, but they MUST NOT replace or contradict compiler diagnostics.

## Diagnostic codes

The diagnostic catalog is normative. Adding a new code is a minor-version bump; changing what an existing code means is a major-version bump. The implementation source of truth is [`packages/compiler/src/diagnostics.ts`](../packages/compiler/src/diagnostics.ts).

| Code     | Name                             | Severity | Triggered by                                                                                                                                                                                                                                  | Principle          |
| -------- | -------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `CEL001` | `DISALLOWED_SYNTAX`              | error    | Any rejected form not covered by a more specific code, including bare optional field reads and optional top-level or root-destructured context fields that CEL cannot presence-test. Carries a targeted message naming the surviving form when one exists. | P1 + P4 |
| `CEL002` | `LOOSE_EQUALITY`                 | error    | `==` or `!=` in a celscript zone.                                                                                                                                                                                                             | P1                 |
| `CEL003` | `NON_WHITELISTED_CALL`           | error    | A function or namespaced call whose callee isn't a whitelisted builtin, a recognized macro receiver, a JS-style cast, or an IIFE.                                                                                                             | P2                 |
| `CEL004` | `UNSUPPORTED_ARRAY_METHOD`       | error    | A method call on an array (or string) receiver whose name isn't supported (`.find`, `.reduce`, `.flat`, `.flatMap`, `.sort`, `.reverse`, `.join`, …).                                                                                         | P2                 |
| `CEL005` | `TEMPLATE_INTERPOLATION`         | error    | A template literal whose interpolated operand is statically `undefined`/`void`, list, or map typed — CEL `string()` has no equivalent JavaScript `String(undefined)` value and rejects aggregates at runtime.                                | P5 + P1            |
| `CEL006` | `REGEX_LITERAL`                  | error    | A `/foo/` regex literal in source.                                                                                                                                                                                                            | P4                 |
| `CEL007` | `UNBOUND_IDENTIFIER`             | error    | An identifier reference that isn't the context parameter, a macro/IIFE-bound name, a const declaration in scope, or a whitelisted builtin.                                                                                                    | P2                 |
| `CEL008` | `INVALID_ZONE_SHAPE`             | error    | Missing `export default expr(…)`, or a block body that doesn't end with a recognized trailing form. Surfaces also emit `DEMO001` for some zone-shape issues — that's a demo-only convenience and not part of the spec.                        | P4                 |
| `CEL009` | `IN_OVER_ARRAY`                  | error    | `val in [array literal]` — JS index-property semantics diverge from CEL value-membership.                                                                                                                                                     | P1                 |
| `CEL010` | `STATIC_TYPE_MISMATCH`           | error    | `===` / `!==` between two operands whose TS types share no common values (e.g. `ctx.n === "x"` with `n: number`).                                                                                                                             | P5                 |
| `CEL011` | `NON_CELFN_HELPER`               | error    | A call to a function defined in another module that isn't wrapped in `celFn(...)`. Cross-module calls require the marker so the compiler knows the body is itself celscript-subset.                                                           | P2                 |
| `CEL012` | `HELPER_BODY_INVALID`            | error    | A `celFn(...)` helper whose body uses forms outside the celscript subset, or that recurses (direct or mutual) outside the tail-call recursion fold shape. Reported at the call site, prefixed with the helper's name and the underlying code. | P4                 |
| `CEL013` | `HELPER_PARAMETER_INVALID`       | error    | A `celFn(...)` helper whose parameters use disallowed shapes — rest, default, destructured, function-typed — or an arg-count mismatch at the call site.                                                                                       | P2                 |
| `CEL015` | `UNREACHABLE_CASE_FALLTHROUGH`   | error    | A `switch` `case` clause has no statements and falls through into `default`; the labels are unreachable because `default` already matches them. Usually a forgotten `return` or labels misattached to the wrong arm.                          | P4                 |
| `CEL016` | `DESTRUCTURE_REST_UNSUPPORTED`   | error    | `...rest` in an object or array destructuring pattern. CEL has no portable list-slice or object-exclude primitive.                                                                                                                            | P2                 |
| `CEL017` | `DESTRUCTURE_NESTED_UNSUPPORTED` | error    | A nested binding pattern like `const { a: { b } } = obj`. Use two flat `const` declarations.                                                                                                                                                  | P4                 |
| `CEL018` | `DESTRUCTURE_COMPUTED_KEY`       | error    | A computed key in an object destructuring pattern: `{ [k]: v } = obj`. CEL field access requires a static string.                                                                                                                             | P2                 |
| `CEL019` | `DESTRUCTURE_IN_MACRO_CALLBACK`  | error    | Destructured parameter in `.some/.every/.filter/.map` callback, or a destructured `for-of`/`for-in` loop variable. CEL macros bind a single name.                                                                                             | P2                 |
| `CEL020` | `RECURSION_NOT_TAIL_CALL`        | error    | A `celFn(...)` helper recurses, but the recursive call appears in non-tail position (inside an arithmetic, logical, or composite expression). Only tail-position recursion is foldable to `.exists` / `.all`.                                 | P2                 |
| `CEL021` | `RECURSION_SHAPE_UNSUPPORTED`    | error    | A `celFn(...)` helper recurses in tail position but the surrounding shape doesn't match the foldable shrinking-list pattern documented in `spec/20-lowering.md § Tail-call recursion fold`.                                                   | P4                 |
| `CEL022` | `TYPESCRIPT_TYPE_ERROR`          | error    | TypeScript rejected a property or element access inside an explicitly typed celscript zone expression. The compiler reports the TypeScript diagnostic and does not emit CEL for invalid Context field access.                                 | P5                 |
| `CEL023` | `PACK_REQUIRED`                  | error    | A governed TypeScript form was used without any enabler that would make it value-equivalent. The message enumerates every available exit: a statically-safe form, an input-domain assertion (`BmpString` / `AsciiString` / `assumeStringDomain`), or enabling an extension pack.                | P1 + P2            |
| `CEL024` | `RESERVED_CEL_IDENTIFIER`        | error    | A TypeScript name that must be emitted as a CEL identifier (a binding name, macro variable, or context field) is a CEL reserved word (`as`, `loop`, `namespace`, …). Emitting it verbatim would produce CEL that fails to parse. Rename the binding or context field. Member access on non-root receivers does not use this code — it lowers to index form instead (see `10-subset.md` § CEL reserved words). | P1 + P5            |
| `CEL025` | `RESULT_TYPE_MISMATCH`           | error    | A value the snippet returns is not assignable to its declared result type (`expr<Context, R>` or `(ctx): R =>`), or the declared type does not resolve. Branded values check by their CEL type (`Timestamp - Timestamp` is a `Duration`; a `Timestamp` is not a `string`). Fix the declared type or the returned value. See `10-subset.md` § Declared result type. | P5                 |
| `CEL999` | `INTERNAL_UNHANDLED`             | error    | An AST node kind the emitter didn't recognize. Indicates a compiler bug — never an author error.                                                                                                                                              | —                  |

### Diagnostic delivery

Each surface MUST surface diagnostics in its native idiom:

| Surface          | Delivery                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compiler         | `Diagnostic[]` in the `compile()` return value. Each diagnostic has `{ code, message, severity, range: { start, end } }` (0-based UTF-16 code-unit offsets into the source string) and MAY carry an optional `helpUri: string` linking to author-facing documentation for the diagnostic. The compiler sets `helpUri` for the inherent JavaScript↔CEL divergences (the stable anchors are exported as `DIVERGENCE_DOCS`; the guide is [`docs/js-cel-divergences.md`](../docs/js-cel-divergences.md)). Each `CompiledZone` also carries `sourceMap: SourceMap` (see _Sourcemap surface_ below).                                                                                                                                                      |
| TS-server plugin | `ts.DiagnosticWithLocation` reported via the language service. Code mapped to `CEL_CODE_BASE + Number.parseInt(code.replace(/^CEL/, ""), 10)` — e.g. `CEL010` becomes `9010` in TS's diagnostic-code namespace. Source = `"celscript"`. When a diagnostic carries a `helpUri`, the plugin appends it to the rendered `messageText` so the editor links to the explanation. The plugin also augments `getQuickInfoAtPosition` for any source position inside a zone to show the compiled CEL on hover.                                                                |
| ESLint plugin    | `RuleContext.report(...)` from `celscript/valid-cel-expression` for compiler-diagnostic passthroughs, or from a domain-specific rule such as `celscript/no-object-assign` where autofix is appropriate. Passthrough reports MUST preserve the compiler diagnostic code in either their `messageId` or message data, and SHOULD append a diagnostic's `helpUri` (when present) to the reported message; domain-specific rules MAY use rule-owned message IDs and MUST NOT replace or contradict compiler diagnostics. |

## Sourcemap surface

Each `CompiledZone` exposes a `SourceMap` whose contract is:

```ts
interface SourceLocation {
  readonly start: number;
  readonly end: number;
  readonly file: string; // absolute path; may differ from the zone's file
  // when celFn helper inlining crosses a module boundary
}

interface SourceMapEntry {
  readonly celStart: number;
  readonly celEnd: number;
  readonly ts: SourceLocation;
  readonly synthetic: boolean; // true for lifted/synthesized CEL with no 1:1 TS source character
}

interface SourceMap {
  readonly sources: readonly string[];
  readonly entries: readonly SourceMapEntry[];
  lookup(celOffset: number): SourceMapEntry | undefined;
  findCelSpans(loc: SourceLocation): readonly SourceMapEntry[];
  toV3(): SourceMapV3;
}
```

The map is per-zone — multi-zone files produce N independent maps. Zone N's `toV3().file` is `"zone-N.cel"`. Sourcemap determinism, the per-lowering anchor rules, and the `lookup` tiebreaker semantics are all normative in [`20-lowering.md § 20.7`](./20-lowering.md#207-determinism-contract).

`SourceMap.entries` may include nested entries that share a CEL offset (an outer `wrap` over an inner emit). `lookup` returns the most-specific one (smallest CEL span; ties broken by smallest TS span). Consumers that want every overlapping span — for "highlight every CEL fragment derived from this TS expression" — use `findCelSpans(loc)`.

Cross-file attribution diverges intentionally from diagnostic-range hoisting: when a `celFn` helper body is inlined, the **diagnostic** range for body-level errors is rewritten to point at the call site (so authors see one file in their editor), but **sourcemap entries** for the inlined body's CEL preserve the helper file's actual positions (so runtime-error attribution and devtools navigation point at the line of helper code that produced the misbehaving CEL fragment). Both `sources` are listed in the sourcemap; tooling consumes both.

The wire format follows the [Source Map v3 spec](https://sourcemaps.info/spec.html). `toV3()` returns a JSON-serializable object suitable for `JSON.stringify`; browser devtools, `@jridgewell/trace-mapping`, and IDE consumers all read it.

## Autofixes

The ESLint plugin MAY ship autofixes for any rejected form whose replacement form is unambiguous and structure-preserving. An autofix MUST:

1. **Preserve P1.** The post-fix CEL produces the same value as the pre-fix TypeScript for every input the pre-fix TypeScript would have accepted.
2. **Compile cleanly.** Running the fixed source through the compiler MUST produce no diagnostics for the fixed construct (other diagnostics in the file are unaffected).
3. **Be deterministic.** The fix output is a pure function of the source range — no environmental inputs.
4. **Be opt-out-able at the rule level.** ESLint's standard rule-disable comments are honored.

v0.1 includes one autofix:

| Rule                         | Related compiler diagnostic                                      | Fix                                                                                                                                                                                                                                                                  |
| ---------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `celscript/no-object-assign` | `CEL001 DISALLOWED_SYNTAX` (with message naming `Object.assign`) | Rewrites `Object.assign(...)` inside `expr()` zones to the equivalent object spread `{ ...a, ...b }`. The output is always parenthesized as `({ ...a, ...b })` because an arrow concise body `(ctx) => { ...x }` parses as a block with an illegal spread statement. |

Future autofixes are tracked in [`90-future-work.md`](./90-future-work.md) (notably `.indexOf(x) !== -1 → .includes(x)`).

## Type-checker integration

celscript's type-aware features — those that use the TypeChecker to disambiguate (e.g. `.includes()` string-vs-array dispatch) or to reject what's statically nonsensical (`CEL010 STATIC_TYPE_MISMATCH`) — rely on the TypeScript checker for operand-type information. The implementation MUST handle the _availability_ of type info gracefully: features that require types degrade to their syntactic forms when types aren't available, never to a wrong-value lowering.

### Type-info availability matrix

| Surface                                                     | Type-info availability                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compiler running in Node (`ts.sys` defined)                 | Full — wraps `ts.createCompilerHost` so the standard `lib.es*.d.ts` files are loaded, the user's Context type is resolvable, and primitive generics like `Array<T>` / `Record<K, V>` resolve correctly.                                                                                                  |
| Compiler running in the browser (`ts.sys` undefined)        | Minimal synthetic lib — `Array<T>`, `ReadonlyArray<T>`, `Record<K, V>` declared; primitive types (`string`, `number`, `boolean`) recognized by the parser. Features that depend on these resolve correctly.                                                                                              |
| Compiler explicitly invoked with `{ host: "browser" }`      | Same as above. Used for testing the browser path from Node.                                                                                                                                                                                                                                              |
| ESLint plugin via `@typescript-eslint/utils` parserServices | Parser services can provide full project type information when `parserOptions.project` is configured. The current adapter calls the compiler on source text and does not yet pass parser-service project context, so ESLint type-aware parity depends on the compiler host and file context it provides. |
| ts-server plugin                                            | The host's TypeScript Language Service — full type info, including IDE-time refactors.                                                                                                                                                                                                                   |

### Graceful degradation contract

The implementation MUST satisfy these rules for type-aware features:

| Type-aware feature                                       | When type info is present                                                              | When type info is absent                                                                                                                   |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `.includes()` string-vs-array dispatch                   | Route to `.contains()` for string receivers, `in` for array.                           | Emit `in` (the syntactic default — safe for arrays, **errors at CEL runtime for string receivers** because CEL's `in` operator has no string overload; `ctx.s.includes("x")` without a Context type compiles to `"x" in s`, which will error at evaluation time when `s` is a string). |
| `in` over typed arrays                                   | Emit `CEL009 IN_OVER_ARRAY`; JS checks index properties, while CEL checks list values. | No diagnostic; emit the plain `in` lowering.                                                                                               |
| `===` / `!==` between statically disjoint types          | Emit `CEL010 STATIC_TYPE_MISMATCH`.                                                    | No diagnostic; emit the plain `==` / `!=` lowering. **Note:** if the operands are genuinely type-disjoint at runtime (e.g. `ctx.n` is a CEL `int` and the literal is a `string`), the emitted CEL may produce a type-mismatch error at evaluation time — the same outcome `CEL010` would have caught statically. |
| TypeScript property/element access errors in zone bodies | Emit `CEL022 TYPESCRIPT_TYPE_ERROR` and suppress CEL output.                           | No diagnostic; keep the untyped/browser fallback.                                                                                          |
| Declared result type (`CEL025`)                          | Check each returned value against the declared type.                                   | Not applicable: declaring a result type is itself type information, so the check always runs.                                             |
| `has()` lift for `'k' in obj`                            | Lift when `obj` has `k` as a statically declared property.                             | No lift; emit `"k" in obj`.                                                                                                                |
| Template literal cast pruning                            | Drop `string(…)` around already-string operands.                                       | Keep the cast.                                                                                                                             |
| Template literal undefined/list/map rejection (`CEL005`) | Emit when operand is typed as `undefined`/`void`, list, or map.                        | No diagnostic.                                                                                                                             |
| `for-in` over a typed array (P1 guard)                   | Emit `DISALLOWED_SYNTAX` with redirect to `for-of`.                                    | No diagnostic; lift to `.exists`/`.all` (the lift is correct for non-array iterables; misuse on an array surfaces as a CEL runtime error). |

The degradation strategy follows P5's "preserve or strengthen TS's compile-time guarantees" — full type info means stricter diagnostics; missing type info means falling back to _safe_ lowerings, never _wrong_ ones.

## Determinism delivery, end-to-end

Pulling the threads together: the determinism guarantee in [`00-principles.md` § P1](./00-principles.md#p1--value-equivalence) is delivered to authors through these mechanisms, in roughly the order they fire:

1. **The TypeScript checker** (in the editor, via the TS-server plugin) catches type-level problems first: wrong field names, type-incompatible operands, missing arguments. Most of these are TS errors with no celscript involvement.

2. **The celscript ts-plugin** (in the editor) adds celscript-specific diagnostics: `CEL002` if you wrote `==`, `CEL006` for a regex literal, `CEL010` for a disjoint `===`. Hover any zone to see the CEL it'll compile to.

3. **The ESLint plugin** (on save / pre-commit / CI) catches the same diagnostics again with autofix offers where applicable. ESLint's standard "fix on save" flow surfaces them.

4. **The compiler** (at build time or in a test runner) is the final gate. The build MUST fail if the compiler emits any error diagnostic.

5. **At runtime**, the CEL host evaluates the compiled output. By P1, the value matches what the same TypeScript would have computed. Authors can also call `policy.eval(ctx)` against the JS evaluator embedded in `@mike-north/celscript-core` to sanity-check during development.

Steps 2–4 are all consuming the same compiler. The diagnostic an author sees in their editor matches the one CI emits matches the one ESLint surfaces. There is no separate "celscript runtime" disagreement to chase.

## Cross-references

- [`00-principles.md` § P1](./00-principles.md#p1--value-equivalence) — the determinism contract this document's parity rules deliver.
- [`10-subset.md`](./10-subset.md) — what each diagnostic code rejects.
- [`20-lowering.md`](./20-lowering.md) — what passes the diagnostic gate and what it compiles to.
- [`packages/compiler/src/diagnostics.ts`](../packages/compiler/src/diagnostics.ts) — the implementation source of truth for the catalog.
- [`packages/eslint-plugin/src/rules/`](../packages/eslint-plugin/src) — the autofix-bearing rules.
- [`packages/ts-plugin/src/index.ts`](../packages/ts-plugin/src/index.ts) — the language-service adapter.
