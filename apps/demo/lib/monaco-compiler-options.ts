/**
 * Shared TypeScript compiler options for the playground's Monaco environment.
 *
 * Exported as plain `ts.CompilerOptions` so they can be shared between:
 *   - `editor.tsx` (which translates them to Monaco's enum-based API), and
 *   - `monaco-env-parity.test.ts` (which uses the real TS API directly).
 *
 * Keeping one definition ensures the parity test exercises the same TS
 * environment the editor presents to the user.
 *
 * Key decisions:
 * - `lib: ["esnext"]` — no DOM globals. DOM globals (Event, location, name,
 *   length, …) must not leak into the playground's TS environment or they
 *   shadow Context keys with the same name, producing spurious diagnostics.
 * - `strict: true` + `noUncheckedIndexedAccess: true` — matches how the
 *   celscript compiler type-checks zones.
 * - `noEmit: true` — the playground never emits JS; checking is the only goal.
 */

import ts from "typescript";

export const PLAYGROUND_COMPILER_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2020,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noUncheckedIndexedAccess: true,
  allowNonTsExtensions: true,
  noEmit: true,
  // ES-only libs: no DOM, no DOM.iterable, no DOM.asynciterable.
  // Matches the `lib: ["esnext"]` set in editor.tsx's setCompilerOptions.
  lib: ["lib.esnext.d.ts"],
};

/**
 * The virtual path under which Monaco (and the parity test) registers the
 * celscript-core ambient module declaration.
 */
export const CORE_DTS_PATH =
  "file:///node_modules/@mike-north/celscript-core/index.d.ts";
