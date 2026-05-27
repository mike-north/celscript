// Main-thread API for @mike-north/celscript-cel-eval-wasm.
//
// Usage (browser):
//
//   import { CelEvaluator } from "@mike-north/celscript-cel-eval-wasm";
//
//   const evaluator = await CelEvaluator.create({
//     wasmUrl: "/cel-eval/cel-eval.wasm",
//     wasmExecUrl: "/cel-eval/wasm_exec.js",
//   });
//   const compiled = await evaluator.compile("name == \"alice\"");
//   if ("error" in compiled) { /* show compile error */ return; }
//   const result = await evaluator.evaluate(compiled.programId, { name: "alice" });
//   if (result.ok) console.log(result.value);
//   evaluator.terminate();
//
// The constructor is private — use {@link CelEvaluator.create} so the worker
// is fully initialized before any compile/evaluate call.

import type { CompileResult, EvalResult, ProgramId } from "./types.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";

export type {
  CompileResult,
  CompileSuccess,
  CompileFailure,
  EvalResult,
  EvalSuccess,
  EvalFailure,
  EvalError,
  ProgramId,
} from "./types.js";

/**
 * Required options for {@link CelEvaluator.create}.
 */
export interface CelEvaluatorOptions {
  /** URL of the cel-eval.wasm artifact (typically served from the app's
   * public/ directory). */
  readonly wasmUrl: string;
  /** URL of Go's wasm_exec.js shim. Bundled alongside the .wasm in this
   * package's dist/; consumers copy both to their public/ folder. */
  readonly wasmExecUrl: string;
  /**
   * Override for how to construct the underlying Worker. Defaults to spawning
   * a classic Worker from the bundled worker entry. Tests and Node consumers
   * can inject a custom worker (e.g. node:worker_threads adapter).
   */
  readonly createWorker?: () => WorkerLike;
}

/**
 * Minimal subset of the browser Worker API the evaluator depends on. Lets
 * test code provide a Node worker_threads-backed shim without depending on
 * the DOM types.
 */
export interface WorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "error", listener: (event: { message?: string }) => void): void;
  terminate(): void;
}

interface PendingRequest {
  resolve(response: WorkerResponse): void;
  reject(reason: unknown): void;
}

export class CelEvaluator {
  readonly #worker: WorkerLike;
  readonly #pending = new Map<number, PendingRequest>();
  #nextId = 1;
  #terminated = false;

  private constructor(worker: WorkerLike) {
    this.#worker = worker;
    worker.addEventListener("message", (event: { data: unknown }) => {
      const response = event.data as WorkerResponse;
      const pending = this.#pending.get(response.id);
      if (!pending) return;
      this.#pending.delete(response.id);
      pending.resolve(response);
    });
    worker.addEventListener("error", (event: { message?: string }) => {
      const message = event.message ?? "worker error";
      for (const [id, pending] of this.#pending) {
        pending.reject(new Error(message));
        this.#pending.delete(id);
      }
    });
  }

  /**
   * Spawn the worker and wait for the WASM module to finish loading.
   */
  static async create(opts: CelEvaluatorOptions): Promise<CelEvaluator> {
    const worker = opts.createWorker ? opts.createWorker() : defaultCreateWorker();
    const evaluator = new CelEvaluator(worker);
    const response = await evaluator.#send({
      type: "init",
      id: evaluator.#nextId++,
      wasmUrl: opts.wasmUrl,
      wasmExecUrl: opts.wasmExecUrl,
    });
    if (response.type !== "init") {
      throw new Error("unexpected response shape during init");
    }
    if (response.error !== undefined) {
      worker.terminate();
      throw new Error(`cel-eval init failed: ${response.error}`);
    }
    return evaluator;
  }

  async compile(source: string): Promise<CompileResult> {
    const response = await this.#send({
      type: "compile",
      id: this.#nextId++,
      source,
    });
    if (response.type !== "compile") {
      throw new Error("unexpected response shape from compile");
    }
    return response.result;
  }

  async evaluate(programId: ProgramId, context: Record<string, unknown>): Promise<EvalResult> {
    const response = await this.#send({
      type: "evaluate",
      id: this.#nextId++,
      programId,
      context,
    });
    if (response.type !== "evaluate") {
      throw new Error("unexpected response shape from evaluate");
    }
    return response.result;
  }

  async release(programId: ProgramId): Promise<void> {
    const response = await this.#send({
      type: "release",
      id: this.#nextId++,
      programId,
    });
    if (response.type !== "release") {
      throw new Error("unexpected response shape from release");
    }
  }

  terminate(): void {
    if (this.#terminated) return;
    this.#terminated = true;
    for (const [id, pending] of this.#pending) {
      pending.reject(new Error("evaluator terminated"));
      this.#pending.delete(id);
    }
    this.#worker.terminate();
  }

  #send(request: WorkerRequest): Promise<WorkerResponse> {
    if (this.#terminated) {
      return Promise.reject(new Error("evaluator terminated"));
    }
    return new Promise<WorkerResponse>((resolve, reject) => {
      this.#pending.set(request.id, { resolve, reject });
      this.#worker.postMessage(request);
    });
  }
}

function defaultCreateWorker(): WorkerLike {
  // Browser default. We import.meta.url resolves to the location of THIS
  // module, but the actual worker entry is `./worker.js` in the dist folder.
  // Consumers typically pass `createWorker` themselves to control bundling.
  if (typeof Worker === "undefined") {
    throw new Error("No Worker constructor available — pass createWorker in CelEvaluatorOptions");
  }
  // Resolve relative to this module's URL so the bundled worker is found
  // next to index.js in dist/.
  const workerUrl = new URL("./worker.js", import.meta.url);
  // DOM Worker is structurally compatible with WorkerLike (it provides
  // postMessage, addEventListener, terminate). The cast is purely nominal.
  return new Worker(workerUrl);
}
