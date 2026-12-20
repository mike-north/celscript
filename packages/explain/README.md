# @cel-script/explain

Renders deterministic, template-based, human-readable explanations of [celscript](https://github.com/mike-north/celscript) zones for non-technical reviewers. Given a celscript zone, it walks the expression tree and produces natural-language sentences describing what the policy does — no CEL knowledge required to read the output. See the [expression explanations design spec](../../docs/superpowers/specs/2026-06-12-expression-explanations-design.md) for the full template catalogue and rendering rules.

## Install

```bash
npm install @cel-script/explain
# or
pnpm add @cel-script/explain
```

## Usage

```ts
import { explainSource, renderSentence } from "@cel-script/explain";

const source = `
  import { expr } from "cel-script";

  export type Context = { user: { role: string } };

  export default expr<Context>(
    (ctx) => ["admin", "super-admin"].includes(ctx.user.role)
  );
`;

const [result] = explainSource(source);
console.log(renderSentence(result.root));
// => `user.role` is either `"admin"` or `"super-admin"`
```
