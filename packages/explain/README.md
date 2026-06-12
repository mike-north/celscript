# @mike-north/celscript-explain

Renders deterministic, template-based, human-readable explanations of [celscript](https://github.com/mike-north/celscript) zones for non-technical reviewers. Given a celscript zone, it walks the expression tree and produces natural-language sentences describing what the policy does — no CEL knowledge required to read the output. See the [expression explanations design spec](../../docs/superpowers/specs/2026-06-12-expression-explanations-design.md) for the full template catalogue and rendering rules.

> **Note:** The `explainSource` / `explainZone` implementations land in subsequent tasks. The snippet below documents the spec'd API shape.

## Install

Packages are published to GitHub Packages under the `@mike-north` scope.

```bash
# .npmrc (add to your project)
@mike-north:registry=https://npm.pkg.github.com

npm install @mike-north/celscript-explain
# or
pnpm add @mike-north/celscript-explain
```

## Usage

```ts
import { explainSource, renderSentence } from "@mike-north/celscript-explain";

const source = `
  import { expr } from "@mike-north/celscript-core";

  export type Context = { user: { role: string } };

  export default expr<Context>(
    (ctx) => ["admin", "super-admin"].includes(ctx.user.role)
  );
`;

const [result] = explainSource(source);
console.log(renderSentence(result.root));
// => `user.role` is either `"admin"` or `"super-admin"`
```
