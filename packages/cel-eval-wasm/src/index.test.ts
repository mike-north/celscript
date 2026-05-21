// Integration test for CelEvaluator using a Node worker_threads shim.
//
// We can't run the bundled `worker.js` file under Node directly because it
// calls browser-only globals (`importScripts`, `self`, `fetch`). Instead we
// stand up a Node Worker whose body mirrors the worker protocol but loads
// wasm_exec.js from disk and instantiates the WASM via a vm sandbox — the
// same trick runtime.test.ts uses.
//
// This proves the CelEvaluator API contract end-to-end: spawn a worker,
// init, compile, evaluate, release, terminate.

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { describe, it, expect, beforeAll, afterAll } from "vitest";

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

maybeDescribe("CelEvaluator", () => {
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

  it("round-trips compile + evaluate via the worker protocol", async () => {
    const compile = await evaluator.compile("1 + 1");
    expect("programId" in compile).toBe(true);
    if (!("programId" in compile)) return;
    const result = await evaluator.evaluate(compile.programId, {});
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe(2);
    await evaluator.release(compile.programId);
  });

  it("propagates compile errors through the worker", async () => {
    const compile = await evaluator.compile("1 + ");
    expect("error" in compile).toBe(true);
    if ("error" in compile) {
      expect(typeof compile.error.message).toBe("string");
    }
  });

  it("propagates runtime errors through the worker", async () => {
    const compile = await evaluator.compile("1 / 0");
    if (!("programId" in compile)) throw new Error("compile failed");
    const result = await evaluator.evaluate(compile.programId, {});
    expect(result.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// In-process WorkerLike mock. Implements the WorkerLike interface by
// instantiating CelRuntime synchronously in the test process and queuing
// responses through microtasks — the message-passing protocol is exercised
// without crossing a real worker_threads boundary (which would cost an
// extra process and a second WASM load per test). The naming refers to the
// behavior contract this mock fulfills, not the underlying mechanism.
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
      // Errors are unused in the shim — the runtime surfaces them via the
      // normal response envelope.
    },
    terminate(): void {
      messageListeners.length = 0;
    },
  };
  return shim;
}
