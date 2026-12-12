# Embedding celscript in your product

This guide covers the end-to-end path for shipping celscript as an authoring surface in a product — from letting users write typed TypeScript expressions, through compiling them at build time, to evaluating the resulting CEL strings in your backend runtime.

## Table of contents

1. [Authoring surface setup](#1-authoring-surface-setup)
2. [Build-time compilation](#2-build-time-compilation)
3. [Shipping the CEL string and required runtime extensions](#3-shipping-the-cel-string-and-required-runtime-extensions)
4. [Validation responsibilities](#4-validation-responsibilities)
5. [Versioning and compatibility](#5-versioning-and-compatibility)
6. [Testing strategy for adopters](#6-testing-strategy-for-adopters)

---

## 1. Authoring surface setup

### The snippet format

A celscript snippet is a single TypeScript file with two exports:

1. **`Context`** — a `type` describing the data the expression evaluates against. Drives autocomplete and type-checking inside the expression body.
2. **Default export** — the `expr(...)` marker wrapping the arrow function the compiler compiles.

```ts
// policy.ts
import { expr } from "@mike-north/celscript-core";

export type Context = {
  user: { role: string; tags?: string[] };
  req: { method: string; path: string };
};

export default expr<Context>((ctx) =>
  ctx.user.role === "admin" ||
  (ctx.req.method === "GET" && (ctx.user.tags ?? []).some((t) => t === "reader"))
);
```

Install `@mike-north/celscript-core` as a dependency in the snippet project:

```bash
# .npmrc
@mike-north:registry=https://npm.pkg.github.com

pnpm add @mike-north/celscript-core
```

### TypeScript Language Service plugin (in-editor diagnostics)

Add `@mike-north/celscript-ts-plugin` to the snippet project's `tsconfig.json` to get inline `[CEL00X]` diagnostics and compiled-CEL-on-hover in VS Code and other TypeScript-aware editors:

```json
{
  "compilerOptions": {
    "plugins": [
      { "name": "@mike-north/celscript-ts-plugin" }
    ]
  }
}
```

VS Code users: select **TypeScript: Select TypeScript Version → Use Workspace Version** to activate the plugin.

### ESLint plugin (lint-time diagnostics + autofixes)

Add `@mike-north/celscript-eslint-plugin` to the snippet project and use the `recommended` config:

```js
// eslint.config.mjs
import celscript from "@mike-north/celscript-eslint-plugin";

export default [
  celscript.configs.recommended,
];
```

The recommended config enables four rules:

| Rule | Purpose | Autofix |
|---|---|---|
| `celscript/valid-cel-expression` | All compiler diagnostics as ESLint errors | No |
| `celscript/no-loose-equality` | `==` → `===` | Yes |
| `celscript/no-object-assign` | `Object.assign()` → object spread | Yes |
| `celscript/no-unsafe-int-coercion` | Out-of-range `int()`/`uint()` literals | No |

---

## 2. Build-time compilation

Use `@mike-north/celscript-compiler`'s `compile()` function in your build step to translate every snippet to a CEL string. The compiler returns a `CompileResult` — stop the build on any error-level diagnostic.

### Basic compile step

```ts
import { readFileSync } from "node:fs";
import { compile, type CompileResult } from "@mike-north/celscript-compiler";

function buildSnippet(filePath: string): string {
  const source = readFileSync(filePath, "utf-8");
  const result: CompileResult = compile(source, {
    fileName: filePath,
    // Declare which extension packs the target CEL runtime registers.
    // Unknown names produce a PACK_REQUIRED diagnostic.
    packs: [],
  });

  const errors = result.diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0) {
    for (const err of errors) {
      console.error(`${filePath}: [${err.code}] ${err.message}`);
    }
    process.exit(1);
  }

  const zone = result.zones[0];
  if (!zone?.cel) {
    throw new Error(`No zone found in ${filePath}`);
  }

  return zone.cel;
}
```

### `CompileResult` shape

```ts
interface CompileResult {
  readonly zones: readonly CompiledZone[];
  readonly diagnostics: readonly Diagnostic[];
}

interface CompiledZone {
  readonly cel: string | null;                   // null when the zone has errors
  readonly diagnostics: readonly Diagnostic[];
  readonly sourceMap: SourceMap;                 // bidirectional TS↔CEL map
  readonly requiredPacks: readonly PackRequirement[];
  readonly assumedPreconditions: readonly Precondition[];
}

interface Diagnostic {
  readonly code: DiagnosticCode;  // e.g. "CEL002"
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  readonly range: SourceRange;    // 0-based UTF-16 offsets into source
  readonly helpUri?: string;      // doc link for inherent JS↔CEL divergences
}
```

A snippet with multiple `export default expr(...)` statements produces one `CompiledZone` per statement. Most snippets have exactly one zone.

### Injecting the compiled CEL at build time

The standard pattern is to inject the compiled CEL string into the snippet's `ExprOptions.cel` field so `policy.cel` is available at runtime for shipping to the backend:

```ts
// Build script
const cel = buildSnippet("./policy.ts");
// Write out policy.cel.ts or pass cel to your bundler plugin
// so `import policy from "./policy.ts"; policy.cel` returns the string.
```

---

## 3. Shipping the CEL string and required runtime extensions

The compiled CEL string is what you ship to your backend CEL runtime. It must be evaluated under the correct extension libraries.

### Required CEL runtime extensions

All celscript output relies on three standard CEL extension libraries:

| Extension | What it provides |
|---|---|
| **strings** | `.trim`, `.split`, `.replace`, `.contains`, `.startsWith`, `.endsWith`, `.matches`, `.substring` |
| **math** | `math.least`, `math.greatest`, `math.abs`, `math.floor`, `math.ceil`, `math.round`, `math.trunc`, `math.sign`, `math.sqrt` |
| **bindings** | `cel.bind` — used for every `const` declaration, IIFE lift, optional-chain step, and `??` |

Any snippet that uses `const`, `?.`, or `??` requires the bindings extension. Any use of string methods or `Math.*` requires the corresponding extension. In practice, enable all three by default.

### cel-go example

```go
import (
  "github.com/google/cel-go/cel"
  "github.com/google/cel-go/ext"
)

func NewEnv(vars ...cel.EnvOption) (*cel.Env, error) {
  return cel.NewEnv(
    cel.Variables(vars...),
    ext.Strings(),
    ext.Math(),
    ext.Bindings(),
  )
}
```

### Checking required packs at compile time

If your runtime has extension packs beyond the base three (e.g. `advanced-strings`, which registers the `strings16.*` host functions for JS-compatible UTF-16 string operations), declare them in the `packs` compile option:

```ts
const result = compile(source, { packs: ["advanced-strings"] });
```

The compiler will emit a `CEL023 PACK_REQUIRED` diagnostic for any operation that requires a pack the author didn't request. Inspect `zone.requiredPacks` to understand what your emitted CEL depends on:

```ts
for (const req of result.zones[0]?.requiredPacks ?? []) {
  console.log(req.name, req.version);
}
```

---

## 4. Validation responsibilities

The celscript compiler validates the **authoring surface** — it ensures the TypeScript source is accepted, rejects prohibited forms, and guarantees value equivalence between the JS evaluator and the compiled CEL for well-typed inputs.

Your product has two additional validation responsibilities:

### 1. CEL target validation (build/CI)

Before shipping a compiled CEL string, parse and type-check it under your target CEL environment. A CEL-target parse failure caused by valid celscript source is a compiler bug; file an issue. A failure caused by an unsupported extension or a context-type mismatch is a configuration issue on your end.

For the validation strategy details and the division of responsibility between the three authoring surfaces, see [spec/30-authoring-surfaces.md § Validation responsibility](../spec/30-authoring-surfaces.md#validation-responsibility).

### 2. Runtime data validation

At evaluation time, the CEL host receives a context value. Ensure the context conforms to the `Context` type you declared in the snippet:

- Missing required fields cause CEL field-access errors at runtime.
- Extra fields are ignored.
- Type mismatches (e.g. passing a string for a `number` field) cause CEL type errors at runtime.

Validate the context at the trust boundary before evaluation. Put fields that may be omitted inside a required record so the compiler can guard each read with a presence test. Supply a defined value for each top-level context field; CEL cannot presence-test a bare variable.

---

## 5. Versioning and compatibility

celscript follows the spec version declared in [`spec/README.md`](../spec/README.md):

- **celscript spec v0.1** — current. All forms in [`spec/10-subset.md`](../spec/10-subset.md) and their lowerings in [`spec/20-lowering.md`](../spec/20-lowering.md) are normative.
- **Backward-incompatible changes** bump the major spec version; new supported forms and diagnostics bump the minor version.
- **Package versions** follow [changesets](../.changeset/) — each package has an independent semver version.

Check [CHANGELOG.md files](../packages/compiler/CHANGELOG.md) in individual packages for what changed between versions. For stable adoption:

- Pin exact compiler and core versions in your build tooling.
- Treat any `CEL0XX` diagnostic change as a potential breaking change and review the changelog entry.

---

## 6. Testing strategy for adopters

### Authoring-time: JS `.eval()` parity

The `expr(...)` marker attaches a `.eval(ctx)` method to every zone. This method calls your **original arrow function** in JavaScript — useful for unit-testing the logical structure of your expressions without a CEL runtime:

```ts
import policy from "./policy.ts";

// Fast authoring-time check — JS semantics
expect(policy.eval({ user: { role: "admin" }, req: { method: "POST", path: "/" } })).toBe(true);
expect(policy.eval({ user: { role: "guest" }, req: { method: "POST", path: "/" } })).toBe(false);
```

`.eval()` is faithful for the vast majority of expressions. Exceptions:

- **Branded types** (`Timestamp`, `Duration`, `Bytes`): accessor methods (`.getFullYear()`, etc.) and time arithmetic do not exist on plain strings at runtime. Test those against a real CEL runtime.
- **Residual IEEE-754 edge cases** (`NaN` in `.includes()`, `-0` in `Math.sign`): `.eval()` uses JavaScript semantics which diverge from CEL for these specific values. These are documented in [docs/js-cel-divergences.md § Residual divergences](../docs/js-cel-divergences.md#residual-divergences-accepted-but-watch-the-runtime-edge-cases).

### Build-time: compilation passes without errors

Add a test that compiles each snippet and asserts no error diagnostics:

```ts
import { readFileSync } from "node:fs";
import { compile } from "@mike-north/celscript-compiler";

it("policy.ts compiles without errors", () => {
  const source = readFileSync("./policy.ts", "utf-8");
  const result = compile(source);
  const errors = result.diagnostics.filter((d) => d.severity === "error");
  expect(errors).toEqual([]);
  expect(result.zones[0]?.cel).not.toBeNull();
});
```

### Integration: evaluate compiled CEL in your runtime

For complete confidence, evaluate the compiled CEL string in your target runtime with representative inputs. The `@mike-north/celscript-cel-eval-wasm` package provides a Go-compiled WebAssembly evaluator backed by [cel-go](https://github.com/google/cel-go) that can be used as a reference harness in browser and Node.js tests — it enables the same three extension libraries (strings, math, bindings) and serves as a proxy for what your production runtime would do:

```ts
import { evaluate } from "@mike-north/celscript-cel-eval-wasm";
import { compile } from "@mike-north/celscript-compiler";
import { readFileSync } from "node:fs";

it("compiled CEL evaluates correctly", async () => {
  const source = readFileSync("./policy.ts", "utf-8");
  const cel = compile(source).zones[0]?.cel ?? "";

  const result = await evaluate(cel, {
    user: { role: "admin" },
    req: { method: "POST", path: "/" },
  });

  expect(result).toBe(true);
});
```

This three-layer strategy — `.eval()` for authoring-time speed, compile-error checks for build safety, and runtime evaluation for integration confidence — gives you the same diagnostic agreement the three authoring surfaces provide at development time.
