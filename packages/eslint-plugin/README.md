# @mike-north/celscript-eslint-plugin

ESLint plugin for [celscript](https://github.com/mike-north/celscript) — surfaces compiler diagnostics as ESLint findings inside `expr()` zones, and ships autofixes for forms with faithful replacements.

## Install

Packages are published to GitHub Packages under the `@mike-north` scope.

```bash
# .npmrc (add to your project)
@mike-north:registry=https://npm.pkg.github.com

npm install --save-dev @mike-north/celscript-eslint-plugin
# or
pnpm add -D @mike-north/celscript-eslint-plugin
```

Peer dependency: `eslint ^8.57 || ^9`.

## Configuration

### ESLint flat config (recommended, ESLint 9+)

```js
// eslint.config.mjs
import celscript from "@mike-north/celscript-eslint-plugin";

export default [
  celscript.configs.recommended,
  // ... your other configs
];
```

### Legacy `.eslintrc` (ESLint 8)

```json
{
  "plugins": ["celscript"],
  "rules": {
    "celscript/valid-cel-expression": "error",
    "celscript/no-object-assign": "error",
    "celscript/no-loose-equality": "error",
    "celscript/no-unsafe-int-coercion": "error"
  }
}
```

The `recommended` config enables all four rules at `"error"` level.

## Rules

| Rule | Description | Autofix |
|---|---|---|
| [`celscript/valid-cel-expression`](./docs/rules/valid-cel-expression.md) | Surface all compiler errors from inside `expr()` zones | No |
| [`celscript/no-object-assign`](./docs/rules/no-object-assign.md) | Disallow `Object.assign()` inside zones; rewrite to object spread | Yes |
| [`celscript/no-loose-equality`](./docs/rules/no-loose-equality.md) | Disallow `==` / `!=`; rewrite to `===` / `!==` | Yes |
| [`celscript/no-unsafe-int-coercion`](./docs/rules/no-unsafe-int-coercion.md) | Flag `int()` / `uint()` calls outside the CEL 64-bit integer range | No |

### How the rules work together

`valid-cel-expression` is the primary rule — it invokes the celscript compiler on the entire file and reports every error-level diagnostic. The other rules target specific patterns that either have autofixes (`no-object-assign`, `no-loose-equality`) or require early static detection ahead of the compiler (`no-unsafe-int-coercion`). Enabling all four in `recommended` gives you:

1. All compiler diagnostics as ESLint errors.
2. One-click autofixes for `Object.assign()` → spread and `==` → `===`.
3. Range-checked `int()` / `uint()` literals with a descriptive error message.

### Scope: zones only

`no-object-assign` and `no-loose-equality` fire **only inside `expr(...)` zones**. Outside zones, ESLint already ships `prefer-object-spread` and `eqeqeq` for those cases. `no-unsafe-int-coercion` likewise only fires inside zones.

## Example

```ts
import { expr } from "@mike-north/celscript-core";

export type Context = { role: string; config: Record<string, string> };

export default expr<Context>((ctx) => {
  // ❌ celscript/no-loose-equality  →  autofix: ctx.role === "admin"
  // ❌ celscript/no-object-assign  →  autofix: ({ ...ctx.config, extra: "x" })
  return ctx.role == "admin" && Object.assign({}, ctx.config, { extra: "x" });
});
```

After `eslint --fix`:

```ts
export default expr<Context>((ctx) => {
  return ctx.role === "admin" && ({ ...ctx.config, extra: "x" });
});
```

## Further reading

- [Root README](../../README.md) — language coverage and CEL runtime requirements
- [spec/30-authoring-surfaces.md](../../spec/30-authoring-surfaces.md) — the three-surface authoring model and autofix contract
- [docs/js-cel-divergences.md](../../docs/js-cel-divergences.md) — inherent JS↔CEL semantic gaps
