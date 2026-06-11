# celscript/no-object-assign

Disallow `Object.assign()` inside `expr()` zones; rewrite to object spread.

## Rule details

Inside a celscript zone, `Object.assign(...)` is rejected by the compiler (`CEL001 DISALLOWED_SYNTAX`): its defining property — mutating its first argument — has no CEL equivalent. CEL expressions are side-effect free. This rule surfaces the same rejection as an ESLint error and provides an **autofix** that rewrites the call to an object spread `{ ...a, ...b }`, which is the form whose identity does survive CEL.

The rule fires **only inside `expr(...)` zones**. `Object.assign()` outside a zone is unaffected; use ESLint core's `prefer-object-spread` rule for that case.

### Fix behavior

| Input | Output |
|---|---|
| `Object.assign({}, a, b)` | `({ ...a, ...b })` |
| `Object.assign(target, src)` | `({ ...target, ...src })` |
| `Object.assign({}, a)` | `({ ...a })` |
| `Object.assign({})` | `({})` |

The output is always parenthesized as `({ ... })` because an arrow concise body `(ctx) => { ...x }` is otherwise parsed as a function block body with an illegal spread statement. The parens are harmless in all other positions.

A leading literal-empty-object first argument (`{}`) is dropped — it was there only to avoid mutation in the original idiom and adds nothing in the spread form.

### Incorrect

```ts
/*eslint celscript/no-object-assign: "error"*/
import { expr } from "@mike-north/celscript-core";

// throwaway target
export default expr((ctx) => Object.assign({}, ctx.a, ctx.b));
```

```ts
/*eslint celscript/no-object-assign: "error"*/
import { expr } from "@mike-north/celscript-core";

// mutating form (mutation is rejected in CEL regardless)
export default expr((ctx) => Object.assign(ctx.target, ctx.src));
```

```ts
/*eslint celscript/no-object-assign: "error"*/
import { expr } from "@mike-north/celscript-core";

// single source after throwaway
export default expr((ctx) => Object.assign({}, ctx.a));
```

### Correct

```ts
/*eslint celscript/no-object-assign: "error"*/
import { expr } from "@mike-north/celscript-core";

export default expr((ctx) => ({ ...ctx.a, ...ctx.b }));
```

```ts
/*eslint celscript/no-object-assign: "error"*/
// Outside a zone — rule doesn't fire
const merged = Object.assign({}, a, b);
```

## Autofix

This rule is **fixable**. Running `eslint --fix` (or using your editor's "fix on save" feature) rewrites `Object.assign(...)` to the spread form automatically.

## When not to use this rule

This rule fires only inside celscript zones, so there is generally no reason to disable it. If you have a case where the autofix produces incorrect spread syntax (which would be a bug), disable the rule locally with `// eslint-disable-next-line celscript/no-object-assign` and file an issue.

## Related rules

- [`celscript/valid-cel-expression`](./valid-cel-expression.md) — also reports the `CEL001` diagnostic for `Object.assign`, but without an autofix
