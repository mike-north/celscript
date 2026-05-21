import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "es2022",
  external: ["typescript", "typescript/lib/tsserverlibrary.js", "@mike-north/celscript-compiler"],
});
