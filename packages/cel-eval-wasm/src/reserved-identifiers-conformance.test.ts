/**
 * Runtime-equivalence UAT: proves that the lowerings for names that CEL's
 * grammar rejects as identifiers — reserved words like `loop` used as object
 * field names — produce CEL that actually parses and evaluates to the same
 * value as the JS source, and that synthetic `__tN` bind names never capture
 * an author-declared `__tN` binding.
 *
 * Expected values are derived by hand from JS semantics:
 *   - `obj.loop` reads the `"loop"` key; the lowered `obj["loop"]` must read
 *     the same key (CEL map index ≡ map field selection).
 *   - `"loop" in obj` is key membership; `has(obj.loop)` would fail to parse
 *     (reserved word as a `.field` selector), so the lowering keeps `in`.
 *   - `(ctx.user?.role ?? __t1)` with `user` null falls back to the author's
 *     `__t1` binding ("guest"), NOT the synthetic optional-chain bind.
 *
 * This test is wasm-gated — it skips when the compiled cel-eval.wasm is absent
 * (i.e. when Go is not installed or `pnpm build:wasm` has not been run).
 *
 * @see https://github.com/google/cel-spec/blob/master/doc/langdef.md#syntax
 * @see spec/10-subset.md § Identifiers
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

interface EquivCase {
  /** Human-readable label for the test name. */
  label: string;
  /** The TypeScript context type (e.g. "{ obj: { loop: string } }") */
  ctxType: string;
  /** The expression body (the part inside `(ctx) => <here>`) */
  src: string;
  /** Context values supplied to the CEL evaluator. */
  ctx: Record<string, unknown>;
  /** Expected result, hand-derived from JS semantics. */
  expected: unknown;
}

const cases: EquivCase[] = [
  {
    label:
      "reserved-word member name lowers to index access: obj.loop → obj[\"loop\"] (hit)",
    ctxType: "{ obj: { loop: string } }",
    src: 'ctx.obj.loop === "x"',
    ctx: { obj: { loop: "x" } },
    expected: true,
  },
  {
    label:
      "reserved-word member name lowers to index access: obj.loop → obj[\"loop\"] (miss)",
    ctxType: "{ obj: { loop: string } }",
    src: 'ctx.obj.loop === "x"',
    ctx: { obj: { loop: "y" } },
    expected: false,
  },
  {
    label:
      "reserved-word key skips the has() lift: \"loop\" in obj stays `in` (present)",
    ctxType: "{ obj: { loop?: string } }",
    src: '"loop" in ctx.obj',
    ctx: { obj: { loop: "x" } },
    expected: true,
  },
  {
    label:
      "reserved-word key skips the has() lift: \"loop\" in obj stays `in` (absent)",
    ctxType: "{ obj: { loop?: string } }",
    src: '"loop" in ctx.obj',
    ctx: { obj: {} },
    expected: false,
  },
  {
    label:
      "reserved-word step in an optional chain lowers to an index step (null receiver)",
    ctxType: "{ obj?: { loop?: string } | null }",
    src: 'ctx.obj?.loop ?? "fallback"',
    ctx: { obj: null },
    expected: "fallback",
  },
  {
    label:
      "synthetic __tN binds skip an author __t1 (regression: `?? __t1` fallback was captured and evaluated wrong)",
    // JS: (null?.role ?? "guest") === "guest" → true. Before the fix the
    // synthetic optional-chain bind reused __t1, so the fallback read the
    // synthetic (null) and the whole expression evaluated false.
    ctxType: "{ user?: { role?: string } | null }",
    src: '(() => { const __t1 = "guest"; return (ctx.user?.role ?? __t1) === "guest"; })()',
    ctx: { user: null },
    expected: true,
  },
  {
    label: "synthetic __tN binds skip an author __t1 (role present → comparison still sees the real role)",
    ctxType: "{ user?: { role?: string } | null }",
    src: '(() => { const __t1 = "guest"; return (ctx.user?.role ?? __t1) === "guest"; })()',
    ctx: { user: { role: "admin" } },
    expected: false,
  },
];

// ---------------------------------------------------------------------------
// Helper — compile a typed celscript expression into a CEL string.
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
// Worker shim — mirrors the one in index.test.ts to avoid a real
// worker_threads boundary. Loads the WASM runtime in-process.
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
maybeDescribe("reserved-identifier lowering runtime equivalence (wasm-gated)", () => {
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

      // Step 2: compile CEL via the wasm evaluator — proves the lowering
      // PARSES (the whole point for reserved words: `obj.loop` would not).
      const compileResult = await evaluator.compile(cel);
      expect(
        "programId" in compileResult,
        `CEL compile failed for \`${cel}\`: ${"error" in compileResult ? compileResult.error.message : "unknown"}`
      ).toBe(true);
      if (!("programId" in compileResult)) return;

      // Step 3: evaluate with the given context.
      const evalResult = await evaluator.evaluate(compileResult.programId, ctx);
      expect(
        evalResult.ok,
        `CEL eval failed for \`${cel}\` with ctx ${JSON.stringify(ctx)}: ${!evalResult.ok ? evalResult.error.message : ""}`
      ).toBe(true);

      // Step 4: the runtime value must match the JS-derived expected value.
      if (evalResult.ok) {
        expect(evalResult.value).toEqual(expected);
      }
    });
  }
});
