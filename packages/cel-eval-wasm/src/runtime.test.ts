// End-to-end test for the cel-eval WASM module.
//
// We load wasm_exec.js via Node's vm module into a fresh sandbox, instantiate
// the .wasm bytes against the Go runtime, and drive CelRuntime directly. This
// exercises the same code path the browser Worker uses — minus the
// postMessage layer — and confirms the JSON-envelope protocol round-trips
// between Go and JS.
//
// @see https://github.com/google/cel-spec for CEL evaluation semantics.

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { CelRuntime } from "./runtime.js";
import type { EvalResult, ProgramId } from "./types.js";
import { loadRuntimeFromDisk } from "./test-helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "..", "dist");
const wasmPath = join(distDir, "cel-eval.wasm");
const wasmExecPath = join(distDir, "wasm_exec.js");

const wasmAvailable = existsSync(wasmPath) && existsSync(wasmExecPath);

// `describe.skipIf(...)` would be cleaner, but vitest 2 supports
// `describe.skipIf` via `it.skipIf`. We branch on wasmAvailable and emit a
// skipped describe with a helpful name when the artifacts are missing.
const maybeDescribe = wasmAvailable
  ? describe
  : describe.skip.bind(null, "(skipped — run pnpm build:wasm to enable)");

maybeDescribe("CelRuntime", () => {
  let runtime: CelRuntime;

  beforeAll(async () => {
    runtime = await loadRuntimeFromDisk();
  });

  afterAll(() => {
    // Node's worker_threads aren't used here, but the WASM module owns a
    // sizable arena that benefits from being released when the test process
    // tears down. There's no explicit close — letting `runtime` go out of
    // scope is enough.
  });

  it("compiles and evaluates 1 + 1", () => {
    const compile = runtime.compile("1 + 1");
    expect("programId" in compile).toBe(true);
    if (!("programId" in compile)) throw new Error("compile failed");
    const result = runtime.evaluate(compile.programId, {});
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe(2);
    runtime.release(compile.programId);
  });

  it("evaluates equality against a context variable", () => {
    const compile = runtime.compile(`name == "alice"`);
    if (!("programId" in compile)) throw new Error("compile failed");
    const result = runtime.evaluate(compile.programId, { name: "alice" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe(true);
    runtime.release(compile.programId);
  });

  it("evaluates a list comprehension macro", () => {
    const compile = runtime.compile("[1, 2, 3].exists(x, x > 2)");
    if (!("programId" in compile)) throw new Error("compile failed");
    const result = runtime.evaluate(compile.programId, {});
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe(true);
    runtime.release(compile.programId);
  });

  it("handles has() short-circuit ternary", () => {
    const compile = runtime.compile("has(o.x) ? o.x : 0");
    if (!("programId" in compile)) throw new Error("compile failed");
    const result = runtime.evaluate(compile.programId, { o: { y: 5 } });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe(0);
    runtime.release(compile.programId);
  });

  it("reports a runtime error for divide-by-zero", () => {
    const compile = runtime.compile("1 / 0");
    if (!("programId" in compile)) throw new Error("compile failed");
    const result = runtime.evaluate(compile.programId, {});
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message.toLowerCase()).toMatch(/divid|zero/);
    }
    runtime.release(compile.programId);
  });

  it("reports a parse error with celOffset for incomplete input", () => {
    const compile = runtime.compile("1 + ");
    expect("error" in compile).toBe(true);
    if ("error" in compile) {
      expect(typeof compile.error.message).toBe("string");
      // The offset should land somewhere within the source.
      expect(compile.error.celOffset).toBeDefined();
      if (typeof compile.error.celOffset === "number") {
        expect(compile.error.celOffset).toBeGreaterThanOrEqual(0);
        expect(compile.error.celOffset).toBeLessThanOrEqual("1 + ".length);
      }
    }
  });

  it("returns a typed string value", () => {
    const compile = runtime.compile(`"hello"`);
    if (!("programId" in compile)) throw new Error("compile failed");
    const result: EvalResult = runtime.evaluate(compile.programId, {});
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe("hello");
    runtime.release(compile.programId);
  });

  it("returns a list value as JS array", () => {
    const compile = runtime.compile("[1, 2, 3]");
    if (!("programId" in compile)) throw new Error("compile failed");
    const result = runtime.evaluate(compile.programId, {});
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual([1, 2, 3]);
    runtime.release(compile.programId);
  });

  it("returns a map value as JS object", () => {
    const compile = runtime.compile(`{"a": 1, "b": 2}`);
    if (!("programId" in compile)) throw new Error("compile failed");
    const result = runtime.evaluate(compile.programId, {});
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ a: 1, b: 2 });
    runtime.release(compile.programId);
  });

  it("encodes bytes as a typed wrapper object", () => {
    const compile = runtime.compile(`b"hello"`);
    if (!("programId" in compile)) throw new Error("compile failed");
    const result = runtime.evaluate(compile.programId, {});
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual({ "@type": "bytes", value: "aGVsbG8=" });
    }
    runtime.release(compile.programId);
  });

  it("evaluates timestamp and returns an ISO-8601 string", () => {
    const compile = runtime.compile(`timestamp("2024-01-15T10:30:00Z")`);
    if (!("programId" in compile)) throw new Error("compile failed");
    const result = runtime.evaluate(compile.programId, {});
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(typeof result.value).toBe("string");
      expect(String(result.value)).toMatch(/^2024-01-15T10:30:00/);
    }
    runtime.release(compile.programId);
  });

  it("release of an unknown program id is a no-op", () => {
    // Should not throw. The Go side returns 0 (false) but the JS API
    // intentionally hides that distinction — callers don't need to know.
    expect(() => {
      runtime.release(99999 as ProgramId);
    }).not.toThrow();
  });
});
