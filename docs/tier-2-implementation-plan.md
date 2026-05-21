# Tier 2 implementation plan

Concrete, batched plan for the **type-aware** compiler features. Tier 1 is fully shipped (see [`tier-1-implementation-plan.md`](./tier-1-implementation-plan.md)); everything below depends on a real `ts.TypeChecker`, so the first batch is a foundation upgrade with no user-visible behavior change.

Tier 2 is what makes celscript more than "CEL with prettier syntax". It's the principle-5 payoff (see [`principles.md`](./principles.md)): the TS type surface starts catching mistakes the syntactic compiler can't, and the emitter starts making choices that bare CEL can't.

## Ordering principle

Each batch is independently testable. Recommended order is by ascending risk:

1. **Batch G** — `ts.createProgram` + `TypeChecker` foundation, no behavior change
2. **Batch H** — `.includes()` string vs. array disambiguation
3. **Batch I** — reject `===` between statically disjoint types
4. **Batch J** — `has()` lift for `k in obj` over map-shaped values
5. **Batch K** — strip redundant `string(…)` in template lowering
6. **Batch L** — reject template interpolation of list/map operands

After each batch the full suite (currently 155 tests) stays green.

### Deferred to Tier 2 follow-ups

- `.indexOf(x) !== -1 → .includes(x)` ESLint autofix — needs `parserServices` integration to run the checker inside the ESLint rule; can land independently after Batch G.
- Numeric `int` / `double` discipline — open design question (`Number(x) → double`, but seam casts at `int / double` mixes are ergonomically heavy). Punted to a separate scoping doc once the foundation is in.

---

## Batch G — `ts.createProgram` foundation ✅ shipped

### Scope

Switch [`compile.ts`](../packages/compiler/src/compile.ts) from `ts.createSourceFile` to `ts.createProgram` + `TypeChecker`. Thread the checker into [`visit.ts`](../packages/compiler/src/visit.ts)'s `EmitContext`. **No behavior change.** All 135 compiler conformance tests pass with byte-identical CEL output.

### Why this is a single batch

Switching APIs is a structural change. Doing it independently of any feature lets us verify the existing test suite still passes before introducing type-aware logic. If any test diverges, we know the foundation change caused it, not a new feature.

### Implementation

1. **In-memory compiler host.** Build a `ts.CompilerHost` that:
   - Returns the input source under `options.fileName` (default `input.ts`).
   - Provides a virtual `node_modules/@mike-north/celscript-core/index.d.ts` containing the `expr<Ctx>` declaration. (The real package's `.d.ts` works but coupling the compiler to a built sibling package complicates the in-browser story; vendoring a minimal declaration is cleaner.)
   - Delegates everything else (lib files, file existence) to `ts.createCompilerHost({})` in Node. For browser hosts (later) we'll override the lib-file getters separately.
2. **Construct the program.** `ts.createProgram({ rootNames: [fileName], options: { …strict, target: Latest, module: ESNext, moduleResolution: Bundler, noLib: false }, host })`.
3. **Get the checker** and pass to `emitCel` via `EmitContext.checker`.
4. **Refactor `extract.ts`** — the source-file lookup now comes from `program.getSourceFile(fileName)` instead of being the result of `createSourceFile`. Same `CelZone` shape.

### EmitContext shape

```ts
interface EmitContext {
  readonly contextParamName: string | undefined;
  readonly boundIdentifiers: Set<string>;
  readonly diagnostics: Diagnostic[];
  readonly checker: ts.TypeChecker;  // new
}
```

The checker is used opportunistically — if a future batch's logic asks "is this expression's apparent type `string`?", it queries `checker.getTypeAtLocation(node)` and reads flags. When the answer is `any`/`unknown` (no type info), the emitter falls back to current behavior. This keeps the door open for callers (the demo, ad-hoc compiles) that don't supply a `Ctx` type.

### Open question: lib files

`ts.createProgram` with `noLib: false` will try to load `lib.d.ts` from disk. In Node that works via the bundled TS install. In the browser it doesn't — we'd need to ship the lib files as assets.

For Batch G we use Node-only resolution; the in-browser demo continues to use the syntactic emitter (which still works because Tier 1 features are syntactic). Wiring the browser-side TypeChecker is a separate piece tracked under "demo polish" — landing Tier 2 in the demo doesn't block landing Tier 2 in the compiler.

### Tests

- All 135 existing tests pass with no change to expected output.
- Add one test that exercises a typed context to confirm the checker is wired:
  ```ts
  compileTyped({
    context: "{ role: string }",
    body: "ctx.role === \"admin\"",
  });
  // → role == "admin"
  ```

### Principles check

- **P1:** ✅ (no behavior change).
- **P2:** ✅ (no new CEL emission).
- **P5:** 🟢 enabling — this batch sets up the machinery that subsequent batches use to strengthen TS guarantees.

---

## Batch H — `.includes()` disambiguation ✅ shipped

### Scope

`receiver.includes(value)` lowers to one of two CEL forms based on the receiver's apparent type:

| Receiver type | TS source | CEL |
|---|---|---|
| `string` | `s.includes(sub)` | `s.contains(sub)` |
| `readonly T[]` / `T[]` | `arr.includes(v)` | `v in arr` |
| `any` / unresolved | `x.includes(v)` | `v in x` (current behavior, conservative fallback) |

### Why this matters

This is the canonical Tier 2 win. JS overloads `Array.prototype.includes` and `String.prototype.includes` to the same name; CEL splits them into two different operations (`in` for lists, `.contains()` for strings). Without type info we can't distinguish — today we always emit `in`, which gives a CEL runtime error when the receiver is a string.

### Implementation

In `emitCall`, when `method === "includes"`:

```ts
const receiverType = ctx.checker.getTypeAtLocation(target);
if (isAssignableToString(receiverType)) {
  return `${emit(target, ctx)}.contains(${emit(val, ctx)})`;
}
// fall through to existing `v in target` emission
```

`isAssignableToString` accepts the `string` primitive and string-literal types, and rejects `string | number` unions (ambiguous) — defer that case to the conservative fallback with a TODO.

### Tests

- `"hi".includes("h")` → `"hi".contains("h")`
- `ctx.tags.includes("admin")` with `ctx.tags: string[]` → `"admin" in tags`
- `ctx.name.includes("foo")` with `ctx.name: string` → `name.contains("foo")`
- Untyped fallback: bare `ctx.x.includes(y)` (no Ctx type) → `y in x` (current behavior)

### Principles check

- **P1:** ✅ — CEL `.contains()` on a string and JS `.includes()` on a string have matching semantics.
- **P3:** ✅ — accepting the natural JS spelling for both shapes.
- **P5:** ✅ — type info disambiguates a JS overload that CEL can't.

---

## Batch I — Reject `===` between statically disjoint types ✅ shipped

### Scope

`a === b` where the checker proves the two operand types share no values (e.g. `string === number`) emits a new diagnostic instead of CEL `==`.

JS returns `false`; CEL errors at runtime. P1 says different *values* (false vs. error) is acceptable when nonsensical — but P5 says we should reject at compile time when we know it's nonsensical.

### Implementation

In `emitBinary` for `EqualsEqualsEqualsToken` / `ExclamationEqualsEqualsToken`:

```ts
const lt = ctx.checker.getTypeAtLocation(node.left);
const rt = ctx.checker.getTypeAtLocation(node.right);
if (typesAreDisjoint(ctx.checker, lt, rt)) {
  // emit CEL010 STATIC_TYPE_MISMATCH diagnostic
}
```

`typesAreDisjoint`: returns true if neither type is assignable to the other and they don't share a common base. Skip if either is `any`/`unknown`.

### New diagnostic code

`CEL010` `STATIC_TYPE_MISMATCH` — added to [`diagnostics.ts`](../packages/compiler/src/diagnostics.ts).

### Tests

- `ctx.n === "x"` with `ctx.n: number` → CEL010
- `ctx.s === 5` with `ctx.s: string` → CEL010
- `ctx.a === ctx.b` with both `string` → passes
- `ctx.x === ctx.y` with both `any` → passes (no type info)
- Inverse `!==` cases also emit CEL010

### Principles check

- **P1:** ✅ — replaces a runtime CEL error with a compile-time error; strictly better.
- **P5:** ✅ — uses the TS type surface to surface mistakes the syntactic compiler can't.

---

## Batch J — `has()` lift for `k in obj` ✅ shipped

### Scope

`"key" in obj` where `obj` is a map-shaped type lifts to CEL `has(obj.key)` when `key` is a string literal. (Without the lift, plain `in` already works; the lift uses CEL's idiomatic field-presence form when applicable.)

| TS source | Receiver type | CEL |
|---|---|---|
| `"role" in ctx.user` | `{ role?: string; … }` | `has(user.role)` |
| `key in ctx.user` (key is a variable) | any | `key in user` (current) |
| `"role" in ctx.user` | `Record<string, unknown>` | `"role" in user` (no `has()` — `has()` requires a static field name) |

### Why this matters

`has()` is CEL's idiomatic "is this field set" check, with cleaner semantics than `in` over a map (which checks raw key presence). The lift only fires when both pieces are statically known: the key is a literal, and the receiver is a typed object with that field. Anything else falls through to current `in` emission.

### Implementation

In `emitBinary` for `InKeyword` (already a dispatch site):

```ts
if (
  ts.isStringLiteral(node.left) &&
  hasStaticField(ctx.checker, node.right, node.left.text)
) {
  return `has(${emit(node.right, ctx)}.${node.left.text})`;
}
```

### Tests

- `"role" in ctx.user` with `user: { role?: string }` → `has(user.role)`
- `"missing" in ctx.user` with `user: { role: string }` (no `missing` field) — TS type-checker rejects at author time; compiler emits anyway (the TS error is the safety net)
- `ctx.k in ctx.user` (variable key) → `k in user` (current)

### Principles check

- **P1:** ✅ — `has(obj.field)` and `"field" in obj` agree on map-shaped values per CEL spec.
- **P3:** ✅ — both spellings still accepted; lift fires only when types allow.
- **P5:** ✅ — type info routes to the more idiomatic CEL form.

---

## Batch K — Strip redundant `string(…)` in template lowering ✅ shipped

### Scope

`` `head${x}tail` `` currently emits `"head" + string(x) + "tail"` regardless of `x`'s type. When the checker proves `x` is already `string`, drop the cast: `"head" + x + "tail"`.

### Implementation

In `emitTemplate`:

```ts
const operandType = ctx.checker.getTypeAtLocation(span.expression);
const inner = isStringLike(operandType)
  ? emit(span.expression, ctx)
  : `string(${emit(span.expression, ctx)})`;
parts.push(inner);
```

### Tests

- `` `hi ${ctx.name}` `` with `name: string` → `"hi " + name`
- `` `n=${ctx.n}` `` with `n: number` → `"n=" + string(n)` (unchanged)
- Untyped fallback retains `string(…)` (current behavior)

### Principles check

- **P1:** ✅ — `string(s)` is identity on strings; stripping is value-preserving.
- **P5:** ✅ — emits tighter CEL when types allow.

---

## Batch L — Reject template interpolation of list/map operands ✅ shipped

### Scope

`` `tags=${ctx.tags}` `` where `tags: string[]` is currently emitted as `"tags=" + string(tags)`, which CEL rejects at runtime (no `string(list)` cast in core). Catch this at compile time.

### Implementation

In `emitTemplate`:

```ts
if (isListOrMapType(operandType)) {
  ctx.diagnostics.push(diag(DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION, …));
  return "";
}
```

This is what diagnostic code `CEL005 TEMPLATE_INTERPOLATION` was reserved for — it's currently unused.

### Tests

- `` `tags=${ctx.tags}` `` with `tags: string[]` → CEL005
- `` `user=${ctx.user}` `` with `user: { id: string }` → CEL005
- `` `n=${ctx.n}` `` with `n: number` → passes (`"n=" + string(n)`)

### Principles check

- **P1:** ✅ — replaces a runtime CEL error with a compile-time error.
- **P5:** ✅ — uses type info to reject nonsense before it reaches CEL.

---

## Verification per batch

```bash
pnpm --filter @mike-north/celscript-compiler test    # local quick check
pnpm test                                  # full sweep across all packages
```

Each batch must leave **all** existing tests green and add ≥3 new tests covering positive, negative, and untyped-fallback cases.

---

## After Tier 2 ships

- Update [language-roadmap.md](./language-roadmap.md) to move the Tier 2 entries from "⏳ planned" to "✅ shipped".
- Update [supported-features.md](./supported-features.md) with a Tier 2 section and a change-log entry per batch.
- Open the question of in-browser type checking — the demo will keep working without it, but full Tier 2 in the playground needs the lib-file bundling story sorted.
- Open the question of numeric `int`/`double` discipline as a separate scoping doc.
