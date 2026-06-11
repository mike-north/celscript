# @mike-north/celscript-ts-plugin

TypeScript Language Service plugin for [celscript](https://github.com/mike-north/celscript). Adds two capabilities inside any file that contains an `expr(...)` zone:

1. **Inline diagnostics** — the same `[CEL00X]` errors you'd see from `compile()` or the ESLint plugin appear as red squiggles in your editor.
2. **CEL-on-hover** — hovering anywhere inside a zone shows the compiled CEL output.

## Install

Packages are published to GitHub Packages under the `@mike-north` scope.

```bash
# .npmrc (add to your project)
@mike-north:registry=https://npm.pkg.github.com

npm install --save-dev @mike-north/celscript-ts-plugin
# or
pnpm add -D @mike-north/celscript-ts-plugin
```

Peer dependency: `typescript ^5.0`.

## Configuration

Add the plugin to your `tsconfig.json`. VS Code and most TypeScript-aware editors pick it up automatically when using the workspace TypeScript version.

```json
{
  "compilerOptions": {
    "plugins": [
      { "name": "@mike-north/celscript-ts-plugin" }
    ]
  }
}
```

**VS Code users:** open the command palette and select **"TypeScript: Select TypeScript Version"** → **"Use Workspace Version"** to ensure the plugin loads. The plugin is a Language Service plugin and does not run in tsc directly.

## What you see

### Diagnostics

The plugin reports compiler diagnostics as standard TypeScript errors via `getSemanticDiagnostics`. Diagnostic codes are offset to avoid collisions with TypeScript's own codes:

| Compiler code | TS diagnostic code | Example message |
|---|---|---|
| `CEL002` | `9002` | `[CEL002] == isn't supported in a celscript zone — use === instead` |
| `CEL010` | `9010` | `[CEL010] STATIC_TYPE_MISMATCH: operands share no values` |

When a diagnostic has a `helpUri` (the inherent JS↔CEL divergences), the plugin appends `See <url>` to the rendered message so the editor hover links directly to the explanation.

### Hover output

Hovering inside an `expr(...)` zone shows the compiled CEL string in a quick-info popup:

```
CEL: user.role == "admin" || req.method == "GET"
```

If the zone has compile errors, the popup shows `CEL: <compile error>`.

## Relationship to other surfaces

The plugin is one of three cooperating surfaces — all sharing the same compiler and diagnostic catalog:

| Surface | When it fires |
|---|---|
| **ts-plugin** (this package) | As you type in the editor |
| **eslint-plugin** | On save / lint / pre-commit |
| **compiler** | At build time / in CI |

All three emit the same `CEL00X` code for the same source. If the plugin reports an error that the compiler does not, that is a divergence bug — please file an issue.

## Further reading

- [Root README](../../README.md) — language coverage and CEL runtime requirements
- [spec/30-authoring-surfaces.md](../../spec/30-authoring-surfaces.md) — parity contract between the three authoring surfaces
- [docs/js-cel-divergences.md](../../docs/js-cel-divergences.md) — inherent JS↔CEL semantic gaps with doc links
