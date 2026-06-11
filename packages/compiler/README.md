# @mike-north/celscript-compiler

Compiles a typed TypeScript expression (a [celscript](https://github.com/mike-north/celscript) snippet) to [Google CEL](https://github.com/google/cel-spec) source. Pure function API — no file writes, no process-level side effects.

## Install

Packages are published to GitHub Packages under the `@mike-north` scope.

```bash
# .npmrc (add to your project)
@mike-north:registry=https://npm.pkg.github.com

npm install @mike-north/celscript-compiler
# or
pnpm add @mike-north/celscript-compiler
```

Peer dependency: `typescript ^5.7` (installed automatically as a regular dependency).

## Usage

### Basic compilation

```ts
import { compile } from "@mike-north/celscript-compiler";

const source = `
  import { expr } from "@mike-north/celscript-core";

  export type Context = { user: { role: string }; req: { method: string } };

  export default expr<Context>(
    (ctx) => ctx.user.role === "admin" || ctx.req.method === "GET"
  );
`;

const result = compile(source);

if (result.diagnostics.some((d) => d.severity === "error")) {
  for (const diag of result.diagnostics) {
    console.error(`[${diag.code}] ${diag.message}`);
  }
} else {
  const cel = result.zones[0]?.cel;
  console.log(cel);
  // user.role == "admin" || req.method == "GET"
}
```

### `compile(source, options?)`

| Option | Type | Default | Description |
|---|---|---|---|
| `fileName` | `string` | `"/input.ts"` | Synthetic filename used in diagnostics |
| `host` | `"auto" \| "node" \| "browser"` | `"auto"` | Compiler host: `"node"` wraps `ts.createCompilerHost` (full `lib.es*.d.ts`); `"browser"` uses a minimal synthetic lib (Array, ReadonlyArray, Record); `"auto"` detects from `ts.sys` |
| `additionalFiles` | `Record<string, string>` | — | In-memory source files keyed by absolute virtual path; used for `celFn` helpers and in-browser playgrounds |
| `packs` | `string[]` | `[]` | Extension pack names the target CEL runtime registers (e.g. `["advanced-strings"]`, which enables the `strings16.*` host functions) |
| `assumeStringDomain` | `"bmp" \| "ascii"` | — | Assert all string context values are BMP/ASCII; unlocks `.length`, `.substring`, etc. |

### `CompileResult`

```ts
interface CompileResult {
  readonly zones: readonly CompiledZone[];
  readonly diagnostics: readonly Diagnostic[];
}

interface CompiledZone {
  readonly zoneRange: SourceRange;   // span of the export default statement
  readonly bodyRange: SourceRange;   // span of the arrow body
  readonly cel: string | null;       // null when the zone has errors
  readonly diagnostics: readonly Diagnostic[];
  readonly sourceMap: SourceMap;     // bidirectional TS↔CEL source map
  readonly requiredPacks: readonly PackRequirement[];
  readonly assumedPreconditions: readonly Precondition[];
}
```

`cel` is `null` whenever any diagnostic in the zone has `severity === "error"`. The `sourceMap` is always present (an empty map for error zones) so consumers don't need to null-check.

### Diagnostics

```ts
interface Diagnostic {
  readonly code: DiagnosticCode;       // e.g. "CEL002"
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  readonly range: SourceRange;         // 0-based UTF-16 offsets
  readonly helpUri?: string;           // doc link for inherent JS↔CEL divergences
}
```

Diagnostic codes are stable across the compiler, ESLint plugin, and TS server plugin. See the [root README diagnostic table](../../README.md#diagnostic-codes) for the full catalog and [`DIAGNOSTIC_CODES`](./src/diagnostics.ts) for the implementation.

### Working with `celFn` helpers

```ts
import { compile } from "@mike-north/celscript-compiler";

const helperSource = `
  import { celFn } from "@mike-north/celscript-core";
  export const isAdmin = celFn((u: { role: string }) => u.role === "admin");
`;

const zoneSource = `
  import { expr } from "@mike-north/celscript-core";
  import { isAdmin } from "./helpers";

  export type Context = { user: { role: string } };
  export default expr<Context>((ctx) => isAdmin(ctx.user));
`;

const result = compile(zoneSource, {
  additionalFiles: { "/helpers.ts": helperSource },
});
// result.zones[0].cel → cel.bind(u, user, u.role == "admin")
```

### Checking required runtime extensions

```ts
const result = compile(source, { packs: ["advanced-strings"] });
for (const pack of result.zones[0]?.requiredPacks ?? []) {
  console.log(pack.name); // e.g. "advanced-strings"
}
```

## Exports

| Export | Kind | Description |
|---|---|---|
| `compile(source, options?)` | function | Compile a celscript snippet to CEL |
| `CompileOptions` | type | Options for `compile()` |
| `CompileResult` | type | Return type of `compile()` |
| `CompiledZone` | type | Per-zone result: CEL string, diagnostics, sourcemap |
| `Diagnostic` | type | A single compiler diagnostic |
| `DiagnosticCode` | type | Union of all `"CEL00X"` code strings |
| `DiagnosticSeverity` | type | `"error" \| "warning" \| "info"` |
| `SourceRange` | type | `{ start: number; end: number }` (UTF-16 offsets) |
| `SourceMap` | type | Bidirectional TS↔CEL source map |
| `SourceMapEntry` | type | One entry in the source map |
| `SourceLocation` | type | File + range |
| `SourceMapV3` | type | JSON-serializable Source Map v3 object |
| `PackRequirement` | type | A pack name + version the compiled CEL requires |
| `Precondition` | type | An input-data assumption (e.g. string domain) |
| `StringDomain` | type | `"bmp" \| "ascii"` |
| `DIAGNOSTIC_CODES` | const | Map from diagnostic name to `"CEL00X"` code |
| `DIVERGENCE_DOCS` | const | Stable doc URLs for inherent JS↔CEL divergences |
| `createDiagnostic(...)` | function | Diagnostic constructor (used by the ESLint and TS plugins) |

## Further reading

- [Root README](../../README.md) — language coverage, snippet format, CEL runtime requirements
- [spec/](../../spec/README.md) — normative specification (v0.1)
- [spec/20-lowering.md](../../spec/20-lowering.md) — TS-to-CEL lowering rules for every supported form
- [spec/30-authoring-surfaces.md](../../spec/30-authoring-surfaces.md) — how the compiler, ESLint plugin, and TS plugin cooperate
