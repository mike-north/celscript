# @mike-north/celscript-core

Runtime entry point and shared types for [celscript](https://github.com/mike-north/celscript) — a restricted TypeScript subset that compiles to [Google CEL](https://github.com/google/cel-spec).

This is the **only package end-users import** in their celscript snippet files. It provides the `expr(...)` zone marker, the `celFn(...)` helper marker, and branded value types for CEL primitives.

## Install

Packages are published to GitHub Packages under the `@mike-north` scope.

```bash
# .npmrc (add to your project)
@mike-north:registry=https://npm.pkg.github.com

npm install @mike-north/celscript-core
# or
pnpm add @mike-north/celscript-core
```

## Usage

### Basic snippet

A celscript snippet is a single TypeScript file with two exports: a `Context` type and a default `expr(...)` export.

```ts
import { expr } from "@mike-north/celscript-core";

export type Context = {
  user?: { role?: string };
  req: { method: string };
};

export default expr<Context>(
  (ctx) => ctx.user?.role === "admin" || ctx.req.method === "GET"
);
```

The compiler walks to the `export default`, finds the `expr(...)` call, and compiles the arrow body to CEL. At build time the compiled CEL string is injected into `options.cel`:

```ts
import policy from "./policy.ts";

// Local evaluation (authoring-time testing) — JS semantics
policy.eval({ user: { role: "admin" }, req: { method: "POST" } }); // true

// Compiled CEL string (injected at build time)
policy.cel; // e.g. "user.role == \"admin\" || req.method == \"GET\""
```

### `celFn` — reusable helper functions

Mark a pure helper with `celFn(...)` to let the compiler inline it at every call site inside a zone:

```ts
import { celFn, expr } from "@mike-north/celscript-core";

// policy-helpers.ts
export const isPrivileged = celFn(
  (user: { role: string }) => user.role === "admin" || user.role === "editor"
);

// policy.ts
import { isPrivileged } from "./policy-helpers.ts";

export type Context = { user: { role: string }; action: string };

export default expr<Context>(
  (ctx) => isPrivileged(ctx.user) && ctx.action === "read"
);
// compiles to: cel.bind(user, user, user.role == "admin" || user.role == "editor") && action == "read"
```

Without `celFn`, the compiler rejects cross-module calls with `CEL011 NON_CELFN_HELPER`.

### Branded CEL types

CEL has first-class `timestamp`, `duration`, and `bytes` values; TypeScript has no direct equivalents. `@mike-north/celscript-core` provides branded string types so the type checker can distinguish them:

```ts
import { expr, timestamp, duration } from "@mike-north/celscript-core";
import type { Timestamp, Duration } from "@mike-north/celscript-core";

export type Context = {
  event: { at: Timestamp };
  ttl: Duration;
};

export default expr<Context>((ctx) =>
  ctx.event.at >= timestamp("2026-01-01T00:00:00Z") &&
  ctx.event.at.getFullYear() === 2026
);
// compiles to: event.at >= timestamp("2026-01-01T00:00:00Z") && event.at.getFullYear() == 2026
```

**Local eval caveat.** Inside `.eval(ctx)` the branded values are plain strings at runtime — `timestamp(s) === s`. Accessor methods like `.getFullYear()` do not exist on plain strings. Use `.eval()` for testing logical structure (comparisons, conditionals), but test time arithmetic and accessors against a real CEL runtime.

#### String domain types

For string operations whose behavior depends on Unicode representation (`.length`, `.substring`, `.indexOf`), celscript requires an explicit domain assertion:

- `BmpString` — guarantees all characters are in the Unicode BMP (≤ U+FFFF), making UTF-16 code-unit counts equal Unicode code-point counts.
- `AsciiString` — guarantees all characters are ASCII (≤ U+007F); additionally enables `.toLowerCase()` / `.toUpperCase()` / `.trim()`.

```ts
import type { BmpString } from "@mike-north/celscript-core";

export type Context = { name: BmpString };
// ctx.name.length and ctx.name.substring(0, 3) now compile to CEL
```

## Exports

| Export | Kind | Description |
|---|---|---|
| `expr<Ctx, Result = unknown>(fn, options?)` | function | Mark an arrow function as a celscript zone entry point; `Result` declares (and the compiler checks) the value it returns |
| `Expression<Ctx, Result = unknown>` | type | Return type of `expr(...)`; `eval` returns `Result` |
| `ExprOptions` | type | Optional `{ source?, cel? }` injected by the build tooling |
| `celFn<Args, R>(fn)` | function | Mark a helper arrow as a celscript-subset helper |
| `CelFn<Args, R>` | type | Branded function type returned by `celFn(...)` |
| `timestamp(iso)` | function | Construct a CEL `Timestamp` from an ISO 8601 string |
| `duration(d)` | function | Construct a CEL `Duration` from a duration string (e.g. `"60s"`) |
| `bytes(b)` | function | Construct a CEL `Bytes` value from a string |
| `Timestamp` | type | Branded string representing a CEL timestamp |
| `Duration` | type | Branded string representing a CEL duration |
| `Bytes` | type | Branded string representing a CEL bytes value |
| `BmpString` | type | String guaranteed to contain only BMP code points |
| `AsciiString` | type | String guaranteed to be ASCII-only (subset of `BmpString`) |

## Further reading

- [Root README](../../README.md) — full language coverage, snippet format, and CEL runtime requirements
- [spec/](../../spec/README.md) — normative specification (v0.1)
- [docs/supported-features.md](../../docs/supported-features.md) — feature catalog with examples
- [docs/js-cel-divergences.md](../../docs/js-cel-divergences.md) — permanent TS/CEL semantic gaps
