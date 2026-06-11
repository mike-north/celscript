# @mike-north/celscript-analyzer

Extracts the outer-branching decision tree from a [celscript](https://github.com/mike-north/celscript) zone for visualization. Used by the live demo to build a [React Flow](https://reactflow.dev/) graph of how an expression evaluates.

The analyzer is **a visualization aid, not a compiler**. It does not emit CEL. It works entirely from the TypeScript AST (no TypeChecker needed) and is safe to run in a browser.

## Install

Packages are published to GitHub Packages under the `@mike-north` scope.

```bash
# .npmrc (add to your project)
@mike-north:registry=https://npm.pkg.github.com

npm install @mike-north/celscript-analyzer
# or
pnpm add @mike-north/celscript-analyzer
```

## Usage

```ts
import { analyze } from "@mike-north/celscript-analyzer";

const source = `
  import { expr } from "@mike-north/celscript-core";

  export type Context = { user: { role: string }; req: { method: string } };

  export default expr<Context>(
    (ctx) => ctx.user.role === "admin" || ctx.req.method === "GET"
  );
`;

const { tree, zoneCount } = analyze(source);

console.log(zoneCount); // 1
console.log(tree);
// {
//   kind: "branch",
//   id: "n3",
//   condition: "user.role === \"admin\"",
//   whenTrue: { kind: "leaf", id: "n1", expression: "true" },
//   whenFalse: {
//     kind: "branch",
//     id: "n2",
//     condition: "req.method === \"GET\"",
//     whenTrue:  { kind: "leaf", id: "n4", expression: "true" },
//     whenFalse: { kind: "leaf", id: "n5", expression: "false" },
//   },
// }
```

### `analyze(source)`

Parses the first `export default expr(...)` zone in `source` and returns:

```ts
interface AnalyzeResult {
  readonly tree: DecisionNode | null;  // null when no zone is found
  readonly zoneCount: number;
}
```

`tree` is `null` when no recognizable zone exists. `zoneCount` is currently always `0` or `1` — multi-zone support is future work.

### Node types

```ts
type DecisionNode = BranchNode | LeafNode | QuantifierNode | BindingNode;
```

| Kind | Description |
|---|---|
| `BranchNode` | A ternary, `&&`, `||`, or `switch` case — has `condition`, `whenTrue`, `whenFalse` |
| `LeafNode` | A non-branching expression — has `expression` (source text with `ctx.` prefix stripped) |
| `QuantifierNode` | A `.some` / `.every` / `.filter` / `.map` macro — has `macro`, `iterable`, `param`, `body` |
| `BindingNode` | A `const` declaration or IIFE — has `name`, `value`, `body` |

Every node carries a stable string `id` (e.g. `"n1"`) assigned in pre-order for use as React keys.

### Context-parameter stripping

Condition and expression strings have the context parameter prefix removed so they match CEL-like syntax. For `(ctx) => ctx.user.role === "admin"`, the condition renders as `user.role === "admin"`, not `ctx.user.role === "admin"`.

## Exports

| Export | Kind | Description |
|---|---|
| `analyze(source)` | function | Build the decision tree from the first zone in `source` |
| `AnalyzeResult` | type | `{ tree, zoneCount }` |
| `DecisionNode` | type | Union of all node kinds |
| `BranchNode` | type | A two-way conditional branch |
| `LeafNode` | type | A non-branching leaf expression |
| `QuantifierNode` | type | A macro callback expanded as a scoped quantifier |
| `BindingNode` | type | A `const` or IIFE binding scope |

## Further reading

- [Root README](../../README.md) — language coverage and the full package table
- [spec/](../../spec/README.md) — normative specification (v0.1)
