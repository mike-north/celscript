// Ambient declaration for `monaco-themes`'s per-theme JSON files. The package
// ships them at `monaco-themes/themes/<Name>.json` but does not list them in
// its `exports`/`types`, so TS can't resolve the import on its own even with
// `resolveJsonModule: true`. Each file matches Monaco's `IStandaloneThemeData`
// shape at runtime; the cast happens at the call site.
declare module "monaco-themes/themes/*.json" {
  const theme: unknown;
  export default theme;
}
