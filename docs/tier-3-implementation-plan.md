# Tier 3 implementation plan

Concrete, batched plan for the **semantic-rewrite** compiler features. Tier 1 (syntactic) and Tier 2 (type-aware) are fully shipped — see [`tier-1-implementation-plan.md`](./tier-1-implementation-plan.md) and [`tier-2-implementation-plan.md`](./tier-2-implementation-plan.md). Tier 3 builds on the Tier 2 foundation; each batch detects an imperative-looking TS pattern and rewrites it into the equivalent CEL macro or guarded expression.

The principle 4 / principle 5 framing still applies. The features below all preserve the construct's conceptual identity — null-checked access stays null-checked, let-bindings stay let-bindings, existential loops stay existential loops — and surface them as recognizable CEL.

## Ordering principle

Each batch is independently testable. Recommended order:

1. **Batch M** — Optional chaining (`a?.b`, `a?.[i]`, chains) + nullish coalescing (`a ?? d`)
2. **Batch N** — IIFE → `cel.bind` lift
3. **Batch O** — Constrained `for…of` / `for…in` lift to `.exists` / `.all`
4. **Batch P** — Optional-chain seam optimization (`a?.b ?? d` → single guarded form)

After each batch the full suite stays green and the relevant section of [`supported-features.md`](./supported-features.md) is updated.

---

## Batch M — Optional chaining + nullish coalescing ✅ shipped

### Scope

Lower the null-handling family to `cel.bind`-guarded expressions:

| TS | CEL |
|---|---|
| `a?.b` | `cel.bind(__t1, a, __t1 == null ? null : __t1.b)` |
| `a?.[i]` | `cel.bind(__t1, a, __t1 == null ? null : __t1[i])` |
| `a?.b.c` | `cel.bind(__t1, a, __t1 == null ? null : __t1.b.c)` — chain continues normally after `?.` |
| `a?.b?.c` | `cel.bind(__t1, a, __t1 == null ? null : cel.bind(__t2, __t1.b, __t2 == null ? null : __t2.c))` |
| `a ?? d` | `cel.bind(__t1, a, __t1 == null ? d : __t1)` |
| `a?.b ?? d` | composed: `cel.bind(__t2, <a?.b>, __t2 == null ? d : __t2)` (Batch P will tighten the seam) |

Update the `x!` rejection diagnostic to point at `a?.b` and `a ?? d` as the now-shipping replacements.

### Why bundle these two

`??` exists in TS *because* of optional chaining — its purpose is "if the chain produces null, use this default." Lowering one without the other leaves authors with a half-finished null-handling story. Both desugar to the same `cel.bind`-then-null-check shape, so the implementation reuses the same machinery.

### Implementation

1. **Bind counter** — extend `EmitContext` with a monotonically increasing counter that emits fresh names like `__t1`, `__t2`. Names are scoped to a single emit pass; collisions with author-bound names are statically impossible because `__t` is a reserved prefix and (per Tier 1) authors can only bind via `const` whose names must be identifiers.

2. **`emitOptionalChain(top, ctx)`** — when `emit` encounters a `PropertyAccessExpression` or `ElementAccessExpression` with `ts.NodeFlags.OptionalChain` set *and* the parent does not carry the same flag, this node is the outermost of an optional chain. Walk down via `.expression`, collecting steps with their `optional` flag, until a node without `OptionalChain` is reached — that's the receiver. Recursively build a `cel.bind` wrap for each optional step, threading the bound name as the new receiver for the subsequent steps.

3. **`??` lowering** — in `emitBinary` for `QuestionQuestionToken`, emit `cel.bind(__tN, <left>, __tN == null ? <right> : __tN)`. Remove the previous "not supported yet" rejection.

4. **Update `x!` diagnostic** — change the message from "use optional chaining when it lands" to "use optional chaining (`a?.b`) or an explicit receiver ternary using supported strict comparisons."

### Tests

- Property access: `ctx.a?.b`, `ctx.a?.b?.c`, `ctx.a?.b.c` (chain continuation after `?.`)
- Index access: `ctx.arr?.[0]`, `ctx.maybe?.tags?.[0]`
- Mixed: `ctx.user?.roles?.[0]`
- Nullish coalescing alone: `ctx.name ?? "anon"`
- Combined: `ctx.user?.role ?? "guest"` (verbose Tier 3M form — Batch P will tighten)
- Composition with existing operators: `ctx.user?.role === "admin"`, `(ctx.maybe?.value ?? 0) > 5`
- Negative: `ctx.x!` continues to reject, message points at the new feature

### Principles check

- **P1 (value equivalence):** ✅ — JS `a?.b` returns `undefined` when `a` is nullish, else `a.b`. CEL's `null` stands in for both `null` and `undefined` since CEL has no `undefined`; the value-comparison `__t == null` matches JS's `==` against `null` (which also matches `undefined`). For non-nullish `a`, both evaluate `a.b`.
- **P2 (capability envelope):** ✅ — uses spec core (ternary, equality) and `bindings` (`cel.bind`); no new extension dependencies.
- **P3 (broad TS support):** ✅ — accepting the canonical JS spelling.
- **P4 (conceptual identity preservation):** ✅ — null-checked access stays null-checked. This is what enables retiring the `x!` rejection note about "Tier 3" — the replacement is real now.
- **P5 (type-checking):** ✅ — TS's `strictNullChecks` already narrows `a?.b` to `T | undefined`, which is what celscript authors get for free.

---

## Batch N — IIFE → `cel.bind` lift ✅ shipped

### Scope

`((x: T) => body)(value)` and `((x) => body)(value)` lower to `cel.bind(x, value, body)`.

The shape is already supported by the `const` lowering — it's the same emitter machinery, applied to a different AST surface. Worth its own batch because pattern detection (CallExpression where callee is an ArrowFunction) is a separate concern from the lowering.

### Open questions

- Should multiple-param IIFEs (`((a, b) => …)(1, 2)`) be supported? Probably yes, but it's not common in CEL contexts.

---

## Batch O — Constrained `for…of` / `for…in` lift ✅ shipped

### Scope

Pattern-match arrow bodies that are blocks with the shapes:

```ts
// existence → .exists
for (const r of arr) { if (p(r)) return true; }
return false;

// universal → .all
for (const x of arr) { if (!p(x)) return false; }
return true;

// for…in over object keys → .exists on the map
for (const k in obj) { if (p(k)) return true; }
return false;
```

Constraints for safe lift: loop body is a single `if (cond) return <bool-literal>;`; trailing statement is `return <opposite-bool-literal>;`; no `break`/`continue`/mutation/nested loops; loop variable used only inside the predicate.

Anything else → reject with a hint pointing at the macro form.

---

## Batch P — Optional-chain seam optimization ✅ shipped

### Scope

When a `??` directly wraps an optional chain, avoid re-binding by lowering the whole thing into a single guarded expression:

| TS | Tier 3M output | Batch P output |
|---|---|---|
| `a?.b ?? d` | `cel.bind(__t2, cel.bind(__t1, a, __t1 == null ? null : __t1.b), __t2 == null ? d : __t2)` | `cel.bind(__t1, a, __t1 == null ? d : (__t1.b == null ? d : __t1.b))` |

Saves one `cel.bind` and one null comparison per seam. Pattern detection: `BinaryExpression` with `QuestionQuestionToken` whose `left` is an optional chain whose final step's value (and only that step's value) is being compared to null.

---

## After Tier 3 — known follow-ups

These aren't full batches but are worth tracking so they don't drift:

- **Demo templates for Tier 3 features.** [`apps/demo/lib/templates.ts`](../apps/demo/lib/templates.ts) currently demos Tier 1 and Tier 2 patterns (admin checks, RBAC, path allowlists, quantified resource checks, intentional teaching mistakes). It doesn't yet exercise optional chaining (`?.`), nullish coalescing (`??`), the `for-of` / `for-in` macro-lift, IIFEs, or the `?.b ?? d` seam optimization. Add ≥1 template per Tier 3 feature so the playground's CEL-output pane shows the lowering live and the dropdown becomes a fair survey of what celscript accepts.
- **Beef up the `for-of → .exists` template.** The current snippet compiles to `roles.exists(r, r == required)` — a one-line predicate that doesn't really sell the lift. A better example would have a multi-clause predicate (e.g. `r.kind === "tag" && (r.scope === "all" || r.scope === ctx.scope)`) so the imperative form's verbosity is visible *and* the macro callback in the tree shows real branching inside its quantifier scope.
- ~~**In-browser Tier 2 defenses.**~~ ✅ Shipped — the compiler now ships a synthetic minimal lib (`Array<T>`, `ReadonlyArray<T>`, `Record<K, V>`) that activates whenever the real `ts.sys` host isn't available. The `for-in` array rejection now fires in the demo playground; the corresponding `"Mistake: for-in over an array"` template has been re-added.
- **Numeric `int` / `double` discipline.** Tier 2 has the type info but doesn't yet enforce CEL's int/double split at the seam where operand types differ. Today `Number(x)` always emits `double(x)` even when context shows the operand is integer-typed; `1 / 2` emits `1 / 2` (CEL: integer 0) while `1.0 / 2` emits `1.0 / 2` (CEL: 0.5). Needs a scoping doc first: default-everything-to-double vs. require explicit `int(x)` / `double(x)` casts at seams.
- **Timestamp / Duration / Bytes branded types.** The biggest gap for production-grade policy code (most real-world CEL is time-aware). Plan: ship `Timestamp<Ctx>` / `Duration<Ctx>` / `Bytes<Ctx>` branded types in `@mike-north/celscript-core` (symbol-keyed brands per the typescript.md rule) with constructors that accept their string forms; lower to CEL `timestamp("…")` / `duration("…")` / `bytes("…")` casts. Needs new core types + emitter dispatch + Monaco type wiring + at least one demo template per type.
