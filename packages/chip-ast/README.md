# @mike-north/celscript-chip-ast

Chip-based AST for the celscript Formula Editor. Provides the node taxonomy, a render-token flattener, a display-only CEL preview lowerer, and a TypeScript-to-chip-AST parser. No React, no compiler dependency.

A "chip" is one meaningful authoring unit in the Formula Editor — a literal, an operator, a method call, a macro callback. The chip AST is a discriminated union of typed node kinds that maps cleanly onto the editor's visual strip of chips.

## Install

Packages are published to GitHub Packages under the `@mike-north` scope.

```bash
# .npmrc (add to your project)
@mike-north:registry=https://npm.pkg.github.com

npm install @mike-north/celscript-chip-ast
# or
pnpm add @mike-north/celscript-chip-ast
```

## Usage

### Parse a TypeScript expression body to a chip AST

```ts
import { tsToChipAst } from "@mike-north/celscript-chip-ast";

const source = `
  import { expr } from "@mike-north/celscript-core";
  export default expr((ctx) => ctx.user.role === "admin");
`;

const ast = tsToChipAst(source);
// Returns the ChipNode tree for the expression body
```

### Flatten to a render-token stream

```ts
import { tsToChipAst, flattenForRender, computeIds } from "@mike-north/celscript-chip-ast";

const ast = tsToChipAst(source);
const withIds = computeIds(ast);        // assigns stable path-derived ids
const tokens = flattenForRender(withIds); // linear array of RenderToken
// Each token: { kind, text, depth, groupIds, ... }
```

### Generate a display-only CEL preview

```ts
import { tsToChipAst, lowerToCelPreview } from "@mike-north/celscript-chip-ast";

const ast = tsToChipAst(source);
const preview = lowerToCelPreview(ast);
// "user.role == \"admin\""
```

`lowerToCelPreview` is a display aid for tooltips and hover cards — it is **not** the authoritative CEL output. The `@mike-north/celscript-compiler` package owns the real lowering and source map.

## Node taxonomy

The `ChipNode` discriminated union covers every celscript construct:

| Tier | Kinds | Description |
|---|---|---|
| 1 — leaves | `ctx`, `ident`, `binding`, `localBinding`, `param`, `string`, `number`, `bool`, `null`, `template` | Atomic values and name references |
| 1 — structural | `path`, `binop`, `unary`, `ternary`, `paren`, `arrow`, `call`, `method`, `macro`, `builtinCall`, `array`, `object`, `const`, `return`, `block` | Composite expressions and statements |
| 3 — placeholders | `switch`, `forOf`, `forIn`, `iife`, `typeofNarrow` | Carry `tier: 3`; rendered as collapsed placeholders until the chip renderer ships full support |
| escape hatch | `unknown` | Verbatim TS slice for unrecognized forms; round-trips byte-identically |

Every node carries `id: string` (path-derived, stable across non-structural edits, usable as a React key) and `range: TsRange` (character offsets into the originating TS source for sourcemap-driven cross-highlighting).

## Exports

### Main entry (`.`)

| Export | Kind | Description |
|---|---|---|
| `tsToChipAst(source)` | function | Parse a celscript snippet to a `ChipNode` tree |
| `computeIds(node)` | function | Assign stable path-derived ids in pre-order |
| `flattenForRender(node)` | function | Produce the linear `RenderToken[]` stream |
| `lowerToCelPreview(node)` | function | Display-only CEL preview string |
| `sampleAst`, `sampleAltAst` | const | Hand-authored sample chip-ASTs for testing renderers |
| All `ChipNode` member types | types | `BinopNode`, `PathNode`, `MacroNode`, etc. |
| `RenderToken`, `RenderTokenKind`, `TokenRole`, `ParenOwner`, `ParenSide` | types | Render-token stream types |
| `TsRange`, `NodeBase` | types | Shared building blocks |

### Types sub-path (`./types`)

Re-exports the complete `ChipNode` type surface for consumers that only need the types.

### Samples sub-path (`./samples`)

Re-exports `sampleAst` and `sampleAltAst` — hand-authored trees used in tests and early renderer development.

## Further reading

- [Root README](../../README.md) — language coverage and the full package table
- [spec/](../../spec/README.md) — normative specification (v0.1)
