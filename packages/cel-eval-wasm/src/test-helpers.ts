// Shared helpers for the test suite. Lives under src/ so vitest's tsconfig
// picks it up; tsup's bundler excludes anything matching `*.test.ts` but we
// also keep this file out of the runtime entrypoints (index.ts / worker.ts /
// runtime.ts) so it never ships in the published artifact.
//
// Loads Go's wasm_exec.js into a vm sandbox and instantiates the cel-eval
// WASM binary. The sandbox approach mirrors what a browser Worker does at
// load time, but contains the global pollution to a single context object.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createContext, runInContext } from "node:vm";

import { CelRuntime, type GoConstructor } from "./runtime.js";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "..", "dist");
const wasmPath = join(distDir, "cel-eval.wasm");
const wasmExecPath = join(distDir, "wasm_exec.js");

export async function loadRuntimeFromDisk(): Promise<CelRuntime> {
  const wasmExecSource = readFileSync(wasmExecPath, "utf8");
  const sandbox: Record<string, unknown> = {
    WebAssembly,
    console,
    performance,
    TextEncoder,
    TextDecoder,
    setTimeout: setTimeout.bind(globalThis),
    clearTimeout: clearTimeout.bind(globalThis),
    setInterval: setInterval.bind(globalThis),
    clearInterval: clearInterval.bind(globalThis),
    Date,
    Math,
    crypto: globalThis.crypto,
    process,
    Error,
    Uint8Array,
    Int8Array,
    Uint32Array,
    Int32Array,
    Float64Array,
    DataView,
    ArrayBuffer,
    Symbol,
    JSON,
    Object,
    Array,
    Map,
    Set,
    Promise,
    Reflect,
    Proxy,
    String,
    Number,
    Boolean,
    BigInt,
    NaN,
    Infinity,
    undefined,
    isNaN,
    isFinite,
    parseInt,
    parseFloat,
    encodeURIComponent,
    decodeURIComponent,
    fetch: globalThis.fetch,
  };
  sandbox.globalThis = sandbox;
  const context = createContext(sandbox);
  runInContext(wasmExecSource, context, { filename: "wasm_exec.js" });
  const GoClass = (sandbox as { Go?: GoConstructor }).Go;
  if (typeof GoClass !== "function") {
    throw new Error("wasm_exec.js did not register globalThis.Go");
  }
  const wasmBytes = readFileSync(wasmPath);
  return CelRuntime.create(wasmBytes, GoClass);
}
