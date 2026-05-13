# celscript

A restricted subset of TypeScript that compiles to [Google CEL](https://github.com/google/cel-spec) (Common Expression Language).

Write policies, predicates, and side-effect-free expressions as **typed TypeScript** — get real IDE support, structural refactoring, and `tsc` checking — then compile down to CEL for use in a CEL runtime.

```ts
import { expr } from "@celscript/core";

export type Context = {
  user: { role: string; age: number };
  req: { method: string };
};

export default expr<Context>((ctx) =>
  ctx.user.role === "admin" || (ctx.user.age >= 18 && ctx.req.method === "GET")
);
//                              ↓ compiles to
// user.role == "admin" || (user.age >= 18 && req.method == "GET")
```

## Packages

| Package | Purpose |
| --- | --- |
| [`@celscript/core`](./packages/core) | The runtime entry-point marker (`expr(...)`) and shared types. The only package end-users import into their app code. |
| [`@celscript/compiler`](./packages/compiler) | Walks a typed TS AST and emits CEL. Pure, no IO. |
| [`@celscript/analyzer`](./packages/analyzer) | Extracts the "outer branching" decision tree of a zone. Used by the demo visualization. |
| [`@celscript/eslint-plugin`](./packages/eslint-plugin) | Surfaces compiler diagnostics as ESLint findings. |
| [`@celscript/ts-plugin`](./packages/ts-plugin) | TypeScript Language Service plugin: in-editor diagnostics and CEL-on-hover. |
| [`@celscript/demo`](./apps/demo) | Live Next.js demo (Monaco editor + React Flow tree). |

## Snippet format

A celscript snippet is a single TypeScript file with two exports:

1. **`Context`** — a `type` or `interface` describing the data the expression evaluates against. Drives autocomplete and type-checking inside the expression.
2. **Default export** — the entry point. Wrap an arrow function in the marker `expr(...)` and `export default` it. The compiler walks to the default export, finds the `expr(...)` call, and compiles the arrow body.

```ts
import { expr } from "@celscript/core";

export type Context = { foo: string };

export default expr<Context>((ctx) => ctx.foo === "bar");
```

The result of `expr()` is a small object you can use at runtime for local testing:

```ts
import policy from "./policy.ts";

policy.eval({ foo: "bar" }); // JS evaluator — same value as the compiled CEL
policy.cel;                  // compiled CEL string (populated at build time)
```

## TypeScript subset

The full catalog of supported forms (with the CEL each one lowers to) lives in [docs/supported-features.md](./docs/supported-features.md). Design rationale is in [docs/principles.md](./docs/principles.md); upcoming work in [docs/language-roadmap.md](./docs/language-roadmap.md). The summary below is the v0 baseline.

Allowed inside a `cel()` zone:

- Literals (number, string, bool, null, array, object)
- Member / index access
- `+ - * / %`, comparisons, `&& || !`
- `===` / `!==` (compile to CEL `==` / `!=`)
- Ternary `?:`
- Array macros: `.some` → `exists`, `.every` → `all`, `.filter` → `filter`, `.map` → `map`
- Whitelisted builtins: `size`, `matches`, `startsWith`, `endsWith`, `contains`

Disallowed (emits a structured diagnostic):

- `if`, `for`, `while`, variable declarations, assignments
- `==` / `!=` (use `===` / `!==`)
- Template literals with `${}`, regex literals
- Arbitrary function calls (only the whitelisted builtins + macro callbacks)
- `.find`, `.reduce`, other array methods without a CEL equivalent

## Development

```bash
pnpm install
pnpm build            # turbo build, all packages
pnpm test             # vitest across all packages
pnpm --filter demo dev # start Next.js demo on :3000
```

## Status

Pre-release (v0.0.0). The compiler covers the v0 subset above. Bytes/timestamps/durations, OIDC-style policy macros, and richer numeric-type handling are deferred.
