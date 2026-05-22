import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    // Tests spin up Node worker_threads and instantiate the Go WASM module,
    // which takes longer than the default 5s timeout on cold runs.
    testTimeout: 30000,
  },
});
