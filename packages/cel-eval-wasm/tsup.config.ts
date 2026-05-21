import { defineConfig } from "tsup";

// Two entry points:
//   - index.ts: the main-thread CelEvaluator API.
//   - worker.ts: the Web Worker entry that loads the WASM and services
//     compile/eval/release requests.
//
// We do NOT bundle the .wasm or wasm_exec.js files. Those ship as static
// assets in dist/ and consumers (apps/demo, etc.) copy them to their public/
// directory so the worker can fetch them at runtime.
export default defineConfig({
  entry: ["src/index.ts", "src/worker.ts"],
  format: ["esm", "cjs"],
  dts: { entry: ["src/index.ts", "src/worker.ts"] },
  sourcemap: true,
  clean: false, // preserve dist/cel-eval.wasm staged by the Makefile
  target: "es2022",
});
