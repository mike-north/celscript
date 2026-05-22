import { defineConfig } from "tsup";

export default defineConfig({
  // Multi-entry build. `types` and `samples` are exposed as their own subpath
  // exports so consumers that only need the type definitions or only the
  // sample data can pull a smaller subset of the package.
  entry: ["src/index.ts", "src/types.ts", "src/samples.ts"],
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "es2022",
  external: ["typescript"],
});
