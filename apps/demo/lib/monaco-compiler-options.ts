/**
 * Shared TypeScript compiler settings for the playground's Monaco
 * environment — ONE literal both consumers derive from:
 *
 *   - `editor.tsx` calls `monacoCompilerOptions(monaco.languages.typescript)`
 *     to get Monaco's enum-valued options, and
 *   - `monaco-env-parity.test.ts` uses `PLAYGROUND_COMPILER_OPTIONS`
 *     (real `ts.CompilerOptions`).
 *
 * Both are built from `SHARED_SETTINGS` by enum-NAME indexing, so the two
 * environments cannot silently diverge (a wrong name fails to resolve and
 * the parity test catches the resulting behavior change).
 *
 * Key decisions:
 * - `lib: ["esnext"]` — no DOM globals. DOM globals (Event, location, name,
 *   length, …) must not leak into the playground's TS environment or they
 *   shadow Context keys with the same name, producing spurious diagnostics.
 * - `strict: true` + `noUncheckedIndexedAccess: true` — matches how the
 *   celscript compiler type-checks zones.
 */

import ts from "typescript";

const SHARED_SETTINGS = {
  target: "ES2020",
  module: "ESNext",
  /** Monaco's enum spells Node resolution "NodeJs"; ts 5 spells it Node10. */
  moduleResolution: "NodeJs",
  jsx: "Preserve",
  strict: true,
  noUncheckedIndexedAccess: true,
  allowNonTsExtensions: true,
  /** Lib NAMES as Monaco takes them; the ts side maps to lib file names. */
  libs: ["esnext"],
} as const;

/**
 * The playground's settings as real `ts.CompilerOptions`, for the parity
 * test. `noEmit` is ts-side only — the test host never emits, and Monaco
 * ignores the flag entirely.
 */
export const PLAYGROUND_COMPILER_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget[SHARED_SETTINGS.target],
  module: ts.ModuleKind[SHARED_SETTINGS.module],
  moduleResolution: ts.ModuleResolutionKind.Node10,
  jsx: ts.JsxEmit[SHARED_SETTINGS.jsx],
  strict: SHARED_SETTINGS.strict,
  noUncheckedIndexedAccess: SHARED_SETTINGS.noUncheckedIndexedAccess,
  allowNonTsExtensions: SHARED_SETTINGS.allowNonTsExtensions,
  noEmit: true,
  lib: SHARED_SETTINGS.libs.map((l) => `lib.${l}.d.ts`),
};

/**
 * The same settings as Monaco enum-valued options. Takes the
 * `monaco.languages.typescript` namespace VALUE so this module stays
 * importable in Node (the parity test) without pulling Monaco in — the
 * monaco-editor import below is type-only and erased at runtime.
 */
import type { languages } from "monaco-editor";

export function monacoCompilerOptions(
  monacoTs: typeof languages.typescript,
): languages.typescript.CompilerOptions {
  return {
    target: monacoTs.ScriptTarget[SHARED_SETTINGS.target],
    module: monacoTs.ModuleKind[SHARED_SETTINGS.module],
    moduleResolution: monacoTs.ModuleResolutionKind[SHARED_SETTINGS.moduleResolution],
    jsx: monacoTs.JsxEmit[SHARED_SETTINGS.jsx],
    strict: SHARED_SETTINGS.strict,
    noUncheckedIndexedAccess: SHARED_SETTINGS.noUncheckedIndexedAccess,
    allowNonTsExtensions: SHARED_SETTINGS.allowNonTsExtensions,
    lib: [...SHARED_SETTINGS.libs],
  };
}

/**
 * The virtual path under which Monaco (and the parity test) registers the
 * celscript-core ambient module declaration.
 */
export const CORE_DTS_PATH =
  "file:///node_modules/@mike-north/celscript-core/index.d.ts";
