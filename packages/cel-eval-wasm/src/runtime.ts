// CelRuntime owns the loaded Go WASM instance and exposes a tiny synchronous
// API mirroring the //go:wasmexport entry points:
//
//   - compile(source): { programId } | { error }
//   - evaluate(programId, contextJSON): EvalResult
//   - release(programId): void
//
// It is platform-agnostic: it doesn't reference Worker, postMessage, fetch,
// or any DOM API. Both the Web Worker entry (src/worker.ts) and the vitest
// suite (src/runtime.test.ts) consume CelRuntime directly.
//
// # WASM marshaling contract
//
// The Go side documents the protocol in tools/cel-eval-go/main.go. In brief:
//   1. host calls `alloc(size)` to reserve a buffer in WASM memory.
//   2. host writes the input bytes into that buffer.
//   3. host calls `compile(ptr, len)` or `eval(programId, ptr, len)`. Each
//      returns a uint64 that packs (resultPtr, resultLen).
//   4. host reads `resultLen` bytes at `resultPtr` and parses the JSON
//      envelope { programId?, value?, error? }.
//   5. host calls `freeResult(resultPtr, resultLen)` and `free(inputPtr, inputLen)`.
//
// We expose the same interface regardless of where the runtime runs, so the
// worker is a thin dispatcher over CelRuntime.

import type { EvalResult, ProgramId } from "./types.js";

// The Go runtime is set up by wasm_exec.js. We model it loosely — the precise
// API surface of `Go` is implementation detail of the upstream wasm_exec.js
// shim, but we only need importObject and run().
export interface GoRuntime {
  importObject: WebAssembly.Imports;
  run(instance: WebAssembly.Instance): Promise<void>;
  exited?: boolean;
}

export type GoConstructor = new () => GoRuntime;

// The exact signatures of the //go:wasmexport functions on the WASM instance.
// All pointers and lengths are uint32; the packed result is a uint64 (which
// JS exposes as a `bigint` when the function is called from JS).
interface CelExports {
  // Go's wasm_exec.js names the memory export `mem` (not `memory`). We mirror
  // that name so consumers don't have to relabel it.
  readonly mem: WebAssembly.Memory;
  readonly alloc: (size: number) => number;
  readonly free: (ptr: number, len: number) => number;
  readonly freeResult: (ptr: number, len: number) => number;
  readonly compile: (srcPtr: number, srcLen: number) => bigint;
  readonly eval: (programId: number, ctxPtr: number, ctxLen: number) => bigint;
  readonly release: (programId: number) => number;
}

// Result envelope produced by the Go side. Mirrors resultEnvelope in main.go.
interface ResultEnvelope {
  programId?: number;
  value?: unknown;
  ok?: boolean;
  error?: {
    message: string;
    celOffset?: number;
    celEnd?: number;
  };
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export class CelRuntime {
  // The Go runtime instance from wasm_exec.js. We keep a reference so callers
  // can await go.run completion if they want, though we don't await it during
  // setup (the Go program runs forever).
  readonly #go: GoRuntime;
  readonly #exports: CelExports;

  private constructor(go: GoRuntime, exports: CelExports) {
    this.#go = go;
    this.#exports = exports;
  }

  /**
   * Instantiate the WASM module and start the Go runtime.
   *
   * @param wasmBytes raw bytes of cel-eval.wasm.
   * @param GoClass the `Go` class from Go's wasm_exec.js. The caller is
   *   responsible for loading wasm_exec.js into the current global scope and
   *   passing the class through here.
   */
  static async create(wasmBytes: BufferSource, GoClass: GoConstructor): Promise<CelRuntime> {
    const go = new GoClass();
    const { instance } = await WebAssembly.instantiate(wasmBytes, go.importObject);

    // Kick off the Go scheduler. We intentionally do NOT await this — our
    // `main()` runs `select {}` forever so the promise only resolves on
    // worker termination. If `go.run` rejects synchronously (e.g. malformed
    // WASM), we catch and surface it through the next call.
    void go.run(instance).catch((err: unknown) => {
      // Surface Go runtime crashes via the console. Calls after a crash will
      // fail synchronously because the exports are no longer valid.
      console.error("cel-eval Go runtime exited:", err);
    });

    const exports = instance.exports as unknown as CelExports;
    if (typeof exports.compile !== "function") {
      throw new Error("WASM module is missing required export 'compile'");
    }
    return new CelRuntime(go, exports);
  }

  /**
   * Compile a CEL source string, returning either a program id or an error.
   */
  compile(
    source: string
  ):
    | { programId: ProgramId }
    | { error: { message: string; celOffset?: number; celEnd?: number } } {
    const sourceBytes = textEncoder.encode(source);
    const inputPtr = this.#exports.alloc(sourceBytes.length);
    try {
      this.#writeBytes(inputPtr, sourceBytes);
      const packed = this.#exports.compile(inputPtr, sourceBytes.length);
      const envelope = this.#readPackedResult(packed);
      return envelopeToCompileResult(envelope);
    } finally {
      this.#exports.free(inputPtr, sourceBytes.length);
    }
  }

  /**
   * Evaluate a compiled program with the given context. Returns a tagged
   * union — callers must branch on `result.ok`.
   */
  evaluate(programId: ProgramId, context: Record<string, unknown>): EvalResult {
    const contextJson = JSON.stringify(context);
    const ctxBytes = textEncoder.encode(contextJson);
    const inputPtr = this.#exports.alloc(ctxBytes.length);
    try {
      this.#writeBytes(inputPtr, ctxBytes);
      const packed = this.#exports.eval(programId, inputPtr, ctxBytes.length);
      const envelope = this.#readPackedResult(packed);
      return envelopeToEvalResult(envelope);
    } finally {
      this.#exports.free(inputPtr, ctxBytes.length);
    }
  }

  /**
   * Release a compiled program. Idempotent — calling release on an unknown id
   * is a no-op from the caller's perspective.
   */
  release(programId: ProgramId): void {
    this.#exports.release(programId);
  }

  /**
   * Returns true if the Go runtime has exited. After exit, all calls will
   * throw — callers should construct a fresh CelRuntime.
   */
  get exited(): boolean {
    return this.#go.exited === true;
  }

  #writeBytes(ptr: number, bytes: Uint8Array): void {
    // The memory buffer reference can be invalidated by Go growth events,
    // but we just allocated, so it's safe to take a fresh view here.
    const memory = new Uint8Array(this.#exports.mem.buffer);
    memory.set(bytes, ptr);
  }

  #readPackedResult(packed: bigint): ResultEnvelope {
    const ptr = Number(packed >> 32n);
    const len = Number(packed & 0xffffffffn);
    if (ptr === 0 || len === 0) {
      // The Go side always produces a non-empty envelope; an empty packed
      // result signals an internal failure we can't decode meaningfully.
      return { error: { message: "internal: empty WASM result envelope" } };
    }
    const memory = new Uint8Array(this.#exports.mem.buffer);
    const bytes = memory.subarray(ptr, ptr + len);
    const json = textDecoder.decode(bytes);
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch (err) {
      this.#exports.freeResult(ptr, len);
      return {
        error: { message: `internal: failed to parse WASM envelope: ${(err as Error).message}` },
      };
    }
    this.#exports.freeResult(ptr, len);
    return parsed as ResultEnvelope;
  }
}

function envelopeToCompileResult(
  envelope: ResultEnvelope
): { programId: ProgramId } | { error: { message: string; celOffset?: number; celEnd?: number } } {
  if (envelope.error) {
    return { error: cleanError(envelope.error) };
  }
  if (typeof envelope.programId !== "number") {
    return { error: { message: "internal: compile result missing programId" } };
  }
  return { programId: envelope.programId as ProgramId };
}

function envelopeToEvalResult(envelope: ResultEnvelope): EvalResult {
  if (envelope.error) {
    return { ok: false, error: cleanError(envelope.error) };
  }
  // Note: `value` may legitimately be any JSON value including `null`,
  // `false`, or `0`. We distinguish success from failure on the presence of
  // `error` only.
  return { ok: true, value: envelope.value };
}

function cleanError(err: NonNullable<ResultEnvelope["error"]>): {
  message: string;
  celOffset?: number;
  celEnd?: number;
} {
  // Strip undefined optional fields so the shape matches the public EvalError
  // type. We use a conditional spread because exactOptionalPropertyTypes
  // forbids assigning `undefined` to an optional property.
  const base: { message: string; celOffset?: number; celEnd?: number } = { message: err.message };
  if (typeof err.celOffset === "number") {
    base.celOffset = err.celOffset;
  }
  if (typeof err.celEnd === "number") {
    base.celEnd = err.celEnd;
  }
  return base;
}
