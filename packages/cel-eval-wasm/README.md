# @mike-north/celscript-cel-eval-wasm

A browser-friendly CEL evaluator: Google's `cel-go` runtime compiled to
WebAssembly and wrapped in a Web Worker, with a typed TypeScript API on the
main thread.

This package is the runtime companion to `@mike-north/celscript-compiler`. The compiler
takes a celscript TypeScript expression and produces CEL source; this package
evaluates that CEL source in the browser.

## What's in the box

- `tools/cel-eval-go/` — A Go program that wraps `cel-go` and exposes three
  functions (`compile`, `eval`, `release`) via `//go:wasmexport`. Built as a
  WebAssembly binary using `GOOS=js GOARCH=wasm`.
- `dist/cel-eval.wasm` — The built WASM artifact (~22 MB raw, ~4 MB gzipped).
- `dist/wasm_exec.js` — Go's WASM runtime shim, copied verbatim from
  `$(go env GOROOT)/lib/wasm/wasm_exec.js`.
- `src/index.ts` — Main-thread `CelEvaluator` API. Spawns a Worker, sends
  compile/evaluate/release messages, returns Promises.
- `src/worker.ts` — Worker entry that loads the WASM and dispatches requests.
- `src/runtime.ts` — Lower-level `CelRuntime` class. Platform-agnostic; both
  the worker and the tests consume it directly.

## Building

Building the WASM artifact requires Go **1.24 or later** (the wrapper uses
`//go:wasmexport` with `string` parameters, which landed in 1.24). The
TypeScript side has no Go dependency.

```sh
pnpm --filter @mike-north/celscript-cel-eval-wasm build
```

This runs `make wasm` in `tools/cel-eval-go/` (producing
`dist/cel-eval.wasm` and copying `wasm_exec.js`), then `tsup` bundles the
TypeScript entry points.

If you don't have Go installed, `pnpm install` still succeeds — the
postinstall script prints a note but does not fail. The TypeScript side
typechecks and tests skip when the WASM artifact is missing.

## Usage

### Browser

```ts
import { CelEvaluator } from "@mike-north/celscript-cel-eval-wasm";

// Copy dist/cel-eval.wasm and dist/wasm_exec.js to your app's public/ folder.
const evaluator = await CelEvaluator.create({
  wasmUrl: "/cel-eval/cel-eval.wasm",
  wasmExecUrl: "/cel-eval/wasm_exec.js",
});

const compile = await evaluator.compile(`name == "alice"`);
if ("error" in compile) {
  console.error("compile failed:", compile.error.message);
} else {
  const result = await evaluator.evaluate(compile.programId, { name: "alice" });
  if (result.ok) {
    console.log("result:", result.value); // true
  } else {
    console.error("eval failed:", result.error.message);
  }
  await evaluator.release(compile.programId);
}

evaluator.terminate();
```

### Result types

The Go wrapper uses standard CEL evaluation and JSON-encodes results before
returning them. Type mapping:

| CEL type    | JSON shape                                     |
| ----------- | ---------------------------------------------- |
| `int`       | JSON number                                    |
| `double`    | JSON number                                    |
| `bool`      | JSON `true` / `false`                          |
| `string`    | JSON string                                    |
| `bytes`     | `{ "@type": "bytes", "value": "<base64>" }`    |
| `list`      | JSON array                                     |
| `map`       | JSON object (keys coerced to strings)          |
| `null_type` | JSON `null`                                    |
| `timestamp` | RFC-3339 string, e.g. `"2024-01-15T10:30:00Z"` |
| `duration`  | Go duration string, e.g. `"1h0m0s"`            |

### Error shape

The error payload is the same for both APIs, but the surrounding result
type differs because `compile` and `evaluate` have different success
shapes:

```ts
// shared
interface EvalError {
  message: string;
  celOffset?: number;  // 0-based character offset into the CEL source
  celEnd?: number;
}

// CompileResult — discriminated by presence of `programId` vs `error`,
// NOT by an `ok` boolean.
type CompileResult =
  | { programId: ProgramId }
  | { error: EvalError };

// EvalResult — discriminated by the `ok` boolean for ergonomic narrowing
// at call sites that take both the value and the error path.
type EvalResult =
  | { ok: true; value: unknown }
  | { ok: false; error: EvalError };
```

`celOffset` is populated for compile errors and for runtime errors that
cel-go decorates with a line/col prefix. Consumers should highlight the
whole expression when `celOffset` is missing.

## Variable declaration

The wrapper uses `env.Parse` (not `env.Compile`) so callers don't need to
pre-declare variables. Any identifier referenced in the source becomes a
dynamic lookup against the `context` map at eval time. The tradeoff: type
errors that `Compile` would catch (e.g. comparing a string to a number)
surface as runtime errors instead.

## Size budget

CI enforces ≤ 25 MB raw and ≤ 6 MB gzipped for `cel-eval.wasm`. Current
size (cel-go v0.28.1 + Go 1.24):

```
cel-eval.wasm: 22 MB raw, 4.1 MB gzipped
```

Most of the size is Go's runtime and cel-go's standard library. Switching
to TinyGo would shrink it significantly but doesn't currently support
cel-go's reflection-heavy code paths.

## CI artifact

The `build-cel-wasm` GitHub workflow rebuilds the WASM on every change to
`tools/cel-eval-go/**` or `packages/cel-eval-wasm/**` and uploads
`cel-eval.wasm` + `wasm_exec.js` as a 14-day-retention artifact. Future PR
previews can download a vetted build without needing Go.
