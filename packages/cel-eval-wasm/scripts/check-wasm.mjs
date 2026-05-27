// Postinstall check: if the prebuilt WASM artifact is already staged, do
// nothing. Otherwise print a one-line note so contributors without a Go
// toolchain know what to do. Never fail — contributors working on other
// packages should be able to `pnpm install` without Go.

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(here, "..", "dist", "cel-eval.wasm");

if (existsSync(wasmPath)) {
  // Already built — silent success.
  process.exit(0);
}

console.log(
  "@mike-north/celscript-cel-eval-wasm: WASM not built. Run " +
    "'pnpm --filter @mike-north/celscript-cel-eval-wasm build:wasm' if you have Go, " +
    "or skip if you don't need eval."
);
process.exit(0);
