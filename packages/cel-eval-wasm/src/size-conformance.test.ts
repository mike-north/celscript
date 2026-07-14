/**
 * Wasm-gated conformance UAT for base CEL `size(string)`.
 *
 * This pins the P1 boundary that differs from JavaScript `.length`: CEL
 * `size(string)` counts Unicode code points, while JS `.length` counts UTF-16
 * code units. The JS reference helper in `@mike-north/celscript-core/builtins`
 * must match CEL here so `expr.eval(ctx)` and deployed CEL stay equivalent.
 */

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { compile as celscriptCompile } from "@mike-north/celscript-compiler";
import { CelEvaluator, type WorkerLike } from "./index.js";
import type { ProgramId } from "./types.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "..", "dist");
const wasmPath = join(distDir, "cel-eval.wasm");
const wasmExecPath = join(distDir, "wasm_exec.js");
const wasmAvailable = existsSync(wasmPath) && existsSync(wasmExecPath);

const maybeDescribe = wasmAvailable
  ? describe
  : describe.skip.bind(null, "(skipped — run pnpm build:wasm to enable)");

function compileToCel(): string {
  const source =
    `import { expr } from "@mike-north/celscript-core";\n` +
    `export default expr<{ name: string }>((ctx) => size(ctx.name));`;
  const result = celscriptCompile(source);
  const errors = result.diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0) {
    throw new Error(
      `celscript compile error: ${errors.map((d) => `[${d.code}] ${d.message}`).join("; ")}`
    );
  }
  const cel = result.zones[0]?.cel;
  if (cel == null) {
    throw new Error("celscript produced no CEL output for size(ctx.name)");
  }
  return cel;
}

function countCodePoints(value: string): number {
  let count = 0;
  for (const _codePoint of value) {
    count += 1;
  }
  return count;
}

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

maybeDescribe("base CEL size(string) conformance (wasm-gated)", () => {
  let evaluator: CelEvaluator;
  let programId: ProgramId;

  beforeAll(async () => {
    evaluator = await CelEvaluator.create({
      wasmUrl: "ignored",
      wasmExecUrl: "ignored",
      createWorker: () => createNodeShimWorker(),
    });

    const cel = compileToCel();
    expect(cel).toBe("size(name)");

    const compileResult = await evaluator.compile(cel);
    expect(
      "programId" in compileResult,
      `CEL compile failed for \`${cel}\`: ${"error" in compileResult ? compileResult.error.message : "unknown"}`
    ).toBe(true);
    if (!("programId" in compileResult)) {
      throw new Error("CEL wasm compile failed");
    }
    programId = compileResult.programId;
  });

  afterAll(async () => {
    if (programId) {
      await evaluator.release(programId);
    }
    evaluator.terminate();
  });

  it('counts "a\\u{1F600}b" as 3 Unicode code points', async () => {
    const name = "a\u{1F600}b";
    expect(name.length).toBe(4);
    expect(countCodePoints(name)).toBe(3);

    const evalResult = await evaluator.evaluate(programId, { name });
    expect(
      evalResult.ok,
      `CEL eval failed for size(name): ${!evalResult.ok ? evalResult.error.message : ""}`
    ).toBe(true);
    if (evalResult.ok) {
      expect(evalResult.value).toBe(3);
      expect(evalResult.value).toBe(countCodePoints(name));
    }
  });
});
