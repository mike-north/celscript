// Web Worker entry point. Loads wasm_exec.js and the cel-eval WASM binary,
// then dispatches compile/evaluate/release requests from the main thread.
//
// # Worker style
//
// This module is written to run as a *classic* Worker — `new Worker(url)`
// without `type: "module"`. We chose classic over module because:
//   - Go's wasm_exec.js attaches its `Go` class to `globalThis` via `(() => {
//     ...; globalThis.Go = class { ... } })();`. The cleanest way to load
//     that IIFE in a worker is `importScripts(...)`, which is classic-only.
//   - The TypeScript output is plain ES2022; tsup emits both ESM and CJS,
//     but the Worker only needs the IIFE-friendly CJS at the entry point.
//
// Consumers in module-worker contexts (e.g. Vite's default) should explicitly
// spawn the classic build via `new Worker(workerUrl)`. The package's
// `./worker` export points at the tsup-emitted ESM bundle
// (`./dist/worker.js`) — that's what `defaultCreateWorker()` loads. The
// emitted ESM build is what runs as the worker; the CJS sibling exists
// only for downstream tooling that prefers `require()` resolution and is
// not the worker entry point.
//
// # Test path
//
// In Node tests we don't go through this file. The test imports CelRuntime
// directly, loads wasm_exec.js via the `vm` module to populate `globalThis.Go`,
// and then drives compile/evaluate/release synchronously. See runtime.test.ts.

import { CelRuntime, type GoConstructor } from "./runtime.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";

// Minimal ambient declarations for the worker globals we touch. We avoid the
// `webworker` TS lib because it conflicts with `dom` (used by index.ts for
// the main-thread Worker constructor). These declarations cover only what
// worker.ts actually uses.
interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: WorkerRequest }) => void): void;
  Go?: GoConstructor;
}

declare const importScripts: (...urls: string[]) => void;
declare const self: WorkerScope;

let runtime: CelRuntime | null = null;

self.addEventListener("message", (event: { data: WorkerRequest }) => {
  const message = event.data;
  void handle(message).then((response) => {
    self.postMessage(response);
  });
});

async function handle(message: WorkerRequest): Promise<WorkerResponse> {
  try {
    switch (message.type) {
      case "init":
        await initRuntime(message.wasmUrl, message.wasmExecUrl);
        return { type: "init", id: message.id };
      case "compile": {
        const rt = requireRuntime();
        const result = rt.compile(message.source);
        return { type: "compile", id: message.id, result };
      }
      case "evaluate": {
        const rt = requireRuntime();
        const result = rt.evaluate(message.programId, message.context);
        return { type: "evaluate", id: message.id, result };
      }
      case "release": {
        const rt = requireRuntime();
        rt.release(message.programId);
        return { type: "release", id: message.id };
      }
    }
  } catch (err) {
    const message_ = err instanceof Error ? err.message : String(err);
    if (message.type === "init") {
      return { type: "init", id: message.id, error: message_ };
    }
    if (message.type === "compile") {
      return { type: "compile", id: message.id, result: { error: { message: message_ } } };
    }
    if (message.type === "evaluate") {
      return {
        type: "evaluate",
        id: message.id,
        result: { ok: false, error: { message: message_ } },
      };
    }
    return { type: "release", id: message.id };
  }
}

function requireRuntime(): CelRuntime {
  if (!runtime) {
    throw new Error("worker not initialized — send 'init' first");
  }
  return runtime;
}

async function initRuntime(wasmUrl: string, wasmExecUrl: string): Promise<void> {
  // Load Go's wasm_exec.js shim. importScripts evaluates synchronously and
  // attaches globalThis.Go.
  importScripts(wasmExecUrl);
  const GoClass = self.Go;
  if (typeof GoClass !== "function") {
    throw new Error("wasm_exec.js did not define globalThis.Go");
  }
  const response = await fetch(wasmUrl);
  if (!response.ok) {
    throw new Error(`failed to fetch WASM: HTTP ${String(response.status)}`);
  }
  const bytes = await response.arrayBuffer();
  runtime = await CelRuntime.create(bytes, GoClass);
}
