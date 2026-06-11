# celscript/no-loose-equality

Disallow `==` / `!=` inside `expr()` zones; rewrite to `===` / `!==`.

## Rule details

Inside a celscript zone, `==` and `!=` are rejected by the compiler (`CEL002 LOOSE_EQUALITY`): JavaScript loose equality coerces operand types (`"5" == 5` → `true`, `null == undefined` → `true`), and CEL has no coercing-equality operator. Lowering `==` to CEL `==` would change the result whenever JavaScript's coercion would have fired, violating the value-equivalence guarantee.

This rule surfaces the same rejection as an ESLint error and provides an **autofix** that rewrites `==` → `===` and `!=` → `!==` at the operator token. The rewrite is faithful: celscript lowers `===` / `!==` to CEL `==` / `!=` with matching semantics.

The rule fires **only inside `expr(...)` zones**. `==` / `!=` outside a zone is unaffected; use ESLint core's `eqeqeq` for that case.

### Incorrect

```ts
/*eslint celscript/no-loose-equality: "error"*/
import { expr } from "@mike-north/celscript-core";

// CEL002: == must be ===
export default expr((ctx) => ctx.role == "admin");
```

```ts
/*eslint celscript/no-loose-equality: "error"*/
import { expr } from "@mike-north/celscript-core";

// CEL002: != must be !==
export default expr((ctx) => ctx.role != "guest");
```

### Correct

```ts
/*eslint celscript/no-loose-equality: "error"*/
import { expr } from "@mike-north/celscript-core";

export default expr((ctx) => ctx.role === "admin");
```

```ts
/*eslint celscript/no-loose-equality: "error"*/
import { expr } from "@mike-north/celscript-core";

export default expr((ctx) => ctx.role !== "guest");
```

```ts
/*eslint celscript/no-loose-equality: "error"*/
// Outside a zone — rule doesn't fire
const ok = a == b;
```

## Autofix

This rule is **fixable**. Running `eslint --fix` replaces the `==` or `!=` token with `===` or `!==`. Only the operator token is rewritten; operands are left untouched.

### Note: applying the fix may surface a more specific diagnostic

In some cases `===` is also rejected for a different reason:

- **`CEL010 STATIC_TYPE_MISMATCH`** — the operands are statically disjoint types (e.g. `ctx.n === "x"` with `n: number`). Applying the `==` → `===` fix surfaces this more precise diagnostic, which is the correct next step.
- **`CEL001`** — a `null` comparison on an optional chain. This is also the correct next step after the fix.

The fix is always safe to apply: it surfaces any remaining issues rather than hiding them.

## Why `==` / `!=` in the `null` check pattern (`x == null`)

Even the idiomatic JavaScript null-or-undefined check `x == null` is rejected. Inside a celscript zone this collapses to `x === null` anyway (CEL has no `undefined` value), so the fix is both faithful and sufficient.

## When not to use this rule

This rule fires only inside celscript zones, so there is generally no reason to disable it. If you intentionally need to test the rejection behavior (e.g. in a test fixture), use `// eslint-disable-next-line celscript/no-loose-equality`.

## Related rules

- [`celscript/valid-cel-expression`](./valid-cel-expression.md) — also reports `CEL002`, but without an autofix
- [docs/js-cel-divergences.md § Loose equality](../../../../docs/js-cel-divergences.md#loose-equality) — the full rationale for the rejection
