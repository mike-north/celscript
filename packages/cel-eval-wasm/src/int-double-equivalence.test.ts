/**
 * Runtime-equivalence UAT: proves that celscript-emitted CEL evaluates to the
 * same value as the JS source expression for the mixed-numeric cases that rely
 * on CEL's double-domain model and heterogeneous comparison/equality.
 *
 * Expected values are derived by hand from:
 *   - IEEE-754 binary64 (real division: 1/2 = 0.5, not integer 0)
 *   - CEL heterogeneous comparison/equality overloads (double ≥ int, double == int)
 *   - HALF_UP rounding rule: int(2.5) = 3
 *
 * This test is wasm-gated — it skips when the compiled cel-eval.wasm is absent
 * (i.e. when Go is not installed or `pnpm build:wasm` has not been run).
 *
 * @see docs/superpowers/specs/2026-05-29-int-double-discipline-design.md
 * @see https://github.com/google/cel-spec/blob/master/doc/langdef.md
 * @see https://pkg.go.dev/github.com/google/cel-go/cel
 */

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { compile as celscriptCompile } from "@mike-north/celscript-compiler";
import { CelEvaluator, type WorkerLike } from "./index.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "..", "dist");
const wasmPath = join(distDir, "cel-eval.wasm");
const wasmExecPath = join(distDir, "wasm_exec.js");
const wasmAvailable = existsSync(wasmPath) && existsSync(wasmExecPath);

const maybeDescribe = wasmAvailable
  ? describe
  : describe.skip.bind(null, "(skipped — run pnpm build:wasm to enable)");

// ---------------------------------------------------------------------------
// Test cases: each case specifies the TypeScript source expression (wrapped in
// an expr<Ctx> zone internally), the context supplied to CEL eval, and the
// expected JS result. Expected values are spec-derived, NOT captured from
// program output.
// ---------------------------------------------------------------------------
interface EquivCase {
  /** Human-readable label for the test name. */
  label: string;
  /** The TypeScript context type (e.g. "{ a: number; b: number }") */
  ctxType: string;
  /** The expression body (the part inside `(ctx) => <here>`) */
  src: string;
  /** Context values supplied to the CEL evaluator. */
  ctx: Record<string, unknown>;
  /**
   * Expected result, derived from spec / known-correct math:
   *  - 1/2 = 0.5   (IEEE-754 real division, not integer truncation)
   *  - age>=18 with age=18 → true   (double ≥ int heterogeneous, CEL returns bool)
   *  - n===0 with n=0 → true        (double == int heterogeneous equality)
   *  - x+1 with x=2 → 3            (2.0+1.0=3.0, JSON round-trips as 3)
   *  - int(2.5) → 3                 (HALF_UP rounding rule)
   */
  expected: unknown;
}

const cases: EquivCase[] = [
  {
    label: "double-domain division: 1/2 = 0.5 (not integer 0)",
    ctxType: "{ a: number; b: number }",
    src: "ctx.a / ctx.b",
    ctx: { a: 1, b: 2 },
    expected: 0.5,
  },
  {
    label: "double >= int heterogeneous comparison: age(double) >= 18(int) → true",
    ctxType: "{ age: number }",
    src: "ctx.age >= 18",
    ctx: { age: 18 },
    expected: true,
  },
  {
    label: "double == int heterogeneous equality: n(double) === 0(int) → true",
    ctxType: "{ n: number }",
    src: "ctx.n === 0",
    ctx: { n: 0 },
    expected: true,
  },
  {
    label: "field + integer literal: x(double)+1(double literal) → 3",
    ctxType: "{ x: number }",
    src: "ctx.x + 1",
    ctx: { x: 2 },
    expected: 3,
  },
  {
    label: "int(x) HALF_UP coercion: int(2.5) → 3",
    ctxType: "{ x: number }",
    src: "int(ctx.x)",
    ctx: { x: 2.5 },
    expected: 3,
  },
];

// ---------------------------------------------------------------------------
// Helper — compile a typed celscript expression into a CEL string.
// Wraps src in `export default expr<Ctx>((ctx) => <src>)`.
// ---------------------------------------------------------------------------
function compileToCel(ctxType: string, src: string): string {
  const source =
    `import { expr } from "@mike-north/celscript-core";\n` +
    `type Ctx = ${ctxType};\n` +
    `export default expr<Ctx>((ctx) => ${src});`;
  const result = celscriptCompile(source);
  const errors = result.diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0) {
    throw new Error(
      `celscript compile error for \`${src}\`: ${errors.map((d) => `[${d.code}] ${d.message}`).join("; ")}`
    );
  }
  const cel = result.zones[0]?.cel;
  if (cel == null) {
    throw new Error(`celscript produced no CEL output for \`${src}\``);
  }
  return cel;
}

// ---------------------------------------------------------------------------
// Worker shim — mirrors the one in index.test.ts to avoid a real worker_threads
// boundary. Loads the WASM runtime in-process via the test-helpers module.
// ---------------------------------------------------------------------------
function createNodeShimWorker(): WorkerLike {
  const messageListeners: ((event: { data: unknown }) => void)[] = [];
  let runtimePromise: Promise<unknown> | null = null;

  const dispatchResponse = (response: WorkerResponse): void => {
    queueMicrotask(() => {
      for (const listener of messageListeners) {
        listener({ data: response });
      }
    });
  };

  const handleRequest = async (request: WorkerRequest): Promise<void> => {
    const { loadRuntimeFromDisk } = await import("./test-helpers.js");
    if (request.type === "init") {
      runtimePromise = loadRuntimeFromDisk();
      try {
        await runtimePromise;
        dispatchResponse({ type: "init", id: request.id });
      } catch (err) {
        dispatchResponse({
          type: "init",
          id: request.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    if (!runtimePromise) {
      const errMsg = "worker not initialized";
      if (request.type === "compile") {
        dispatchResponse({
          type: "compile",
          id: request.id,
          result: { error: { message: errMsg } },
        });
      } else if (request.type === "evaluate") {
        dispatchResponse({
          type: "evaluate",
          id: request.id,
          result: { ok: false, error: { message: errMsg } },
        });
      } else {
        dispatchResponse({ type: "release", id: request.id });
      }
      return;
    }
    const runtime = (await runtimePromise) as Awaited<
      ReturnType<(typeof import("./runtime.js"))["CelRuntime"]["create"]>
    >;
    switch (request.type) {
      case "compile":
        dispatchResponse({
          type: "compile",
          id: request.id,
          result: runtime.compile(request.source),
        });
        break;
      case "evaluate":
        dispatchResponse({
          type: "evaluate",
          id: request.id,
          result: runtime.evaluate(request.programId, request.context),
        });
        break;
      case "release":
        runtime.release(request.programId);
        dispatchResponse({ type: "release", id: request.id });
        break;
    }
  };

  const shim: WorkerLike = {
    postMessage(message: unknown): void {
      void handleRequest(message as WorkerRequest);
    },
    addEventListener(type, listener): void {
      if (type === "message") {
        messageListeners.push(listener as (event: { data: unknown }) => void);
      }
    },
    terminate(): void {
      messageListeners.length = 0;
    },
  };
  return shim;
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------
maybeDescribe("int/double runtime equivalence (wasm-gated)", () => {
  let evaluator: CelEvaluator;

  beforeAll(async () => {
    evaluator = await CelEvaluator.create({
      wasmUrl: "ignored",
      wasmExecUrl: "ignored",
      createWorker: () => createNodeShimWorker(),
    });
  });

  afterAll(() => {
    evaluator.terminate();
  });

  for (const { label, ctxType, src, ctx, expected } of cases) {
    it(label, async () => {
      // Step 1: compile the celscript source to CEL — must produce no errors.
      const cel = compileToCel(ctxType, src);
      expect(typeof cel).toBe("string");
      expect(cel.length).toBeGreaterThan(0);

      // Step 2: compile CEL via the wasm evaluator.
      const compileResult = await evaluator.compile(cel);
      expect(
        "programId" in compileResult,
        `CEL compile failed for \`${cel}\`: ${"error" in compileResult ? compileResult.error.message : "unknown"}`
      ).toBe(true);
      if (!("programId" in compileResult)) return;

      // Step 3: evaluate with the given context — must not produce a CEL runtime error.
      const evalResult = await evaluator.evaluate(compileResult.programId, ctx);
      expect(
        evalResult.ok,
        `CEL eval failed for \`${cel}\` with ctx ${JSON.stringify(ctx)}: ${!evalResult.ok ? evalResult.error.message : ""}`
      ).toBe(true);

      // Step 4: the runtime value must match the spec-derived expected value.
      if (evalResult.ok) {
        expect(evalResult.value).toEqual(expected);
      }

      await evaluator.release(compileResult.programId);
    });
  }
});
