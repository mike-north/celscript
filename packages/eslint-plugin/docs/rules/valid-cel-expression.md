# celscript/valid-cel-expression

Ensure the expression inside an `expr()` zone compiles to valid Google CEL.

## Rule details

This rule invokes the celscript compiler on every file that contains an `export default expr(...)` zone and reports any error-level diagnostic as an ESLint error. It is the primary celscript rule — it surfaces the full compiler diagnostic catalog at the ESLint layer, giving the same feedback as `pnpm build` but on every save.

Diagnostics include `CEL002 LOOSE_EQUALITY`, `CEL004 UNSUPPORTED_ARRAY_METHOD`, `CEL010 STATIC_TYPE_MISMATCH`, and every other code in the catalog. See the [root README diagnostic table](../../../../README.md#diagnostic-codes) for the full list.

This rule has **no autofix**. For common patterns that have faithful replacements, dedicated autofixable rules exist:

- `celscript/no-loose-equality` autofixes `==` → `===`
- `celscript/no-object-assign` autofixes `Object.assign()` → object spread

### Incorrect

```ts
/*eslint celscript/valid-cel-expression: "error"*/
import { expr } from "@mike-north/celscript-core";

// CEL002 LOOSE_EQUALITY: == is rejected; use ===
export default expr((ctx) => ctx.role == "admin");
```

```ts
/*eslint celscript/valid-cel-expression: "error"*/
import { expr } from "@mike-north/celscript-core";

// CEL004 UNSUPPORTED_ARRAY_METHOD: .find() has no CEL equivalent
export default expr((ctx) => ctx.items.find(x => x > 0));
```

```ts
/*eslint celscript/valid-cel-expression: "error"*/
import { expr } from "@mike-north/celscript-core";

// CEL006 REGEX_LITERAL: use matches(s, "pattern") instead
export default expr((ctx) => /admin/.test(ctx.role));
```

### Correct

```ts
/*eslint celscript/valid-cel-expression: "error"*/
import { expr } from "@mike-north/celscript-core";

export default expr((ctx) => ctx.user.role === "admin");
```

```ts
/*eslint celscript/valid-cel-expression: "error"*/
import { expr } from "@mike-north/celscript-core";

export default expr((ctx) => ctx.nums.every(n => n > 0));
```

```ts
/*eslint celscript/valid-cel-expression: "error"*/
import { expr } from "@mike-north/celscript-core";

export default expr((ctx) => ctx.role.matches("adm.*"));
```

## Help URIs

Diagnostics for inherent JavaScript↔CEL divergences include a `helpUri` in the error message. The rule appends these as `See <url>` so you can click through to [docs/js-cel-divergences.md](../../../../docs/js-cel-divergences.md) for the rationale and the recommended pattern.

## When not to use this rule

Disable this rule only if you are running the celscript compiler separately in CI and don't need editor-integrated feedback. If you disable it, add `@mike-north/celscript-compiler` to your build script to maintain the safety guarantee.

## Related rules

- [`celscript/no-loose-equality`](./no-loose-equality.md) — autofixable version of the `CEL002` check
- [`celscript/no-object-assign`](./no-object-assign.md) — autofixable version of the `Object.assign` check
- [`celscript/no-unsafe-int-coercion`](./no-unsafe-int-coercion.md) — early static check for out-of-range `int()`/`uint()` literals
