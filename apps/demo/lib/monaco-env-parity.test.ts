/**
 * Monaco environment parity tests.
 *
 * Simulates the playground's TypeScript environment using the real TypeScript
 * compiler API (same compiler options, same extra libs, same ambient module)
 * and asserts that every `kind: "valid"` template produces zero TS diagnostics
 * in both the context and body panes.
 *
 * This test exists to catch regressions where the Monaco environment drifts
 * from the compiler's environment (e.g. stale CORE_DTS, missing builtins,
 * DOM globals leaking in), causing spurious red squiggles for valid code.
 *
 * Environment mirrors editor.tsx's handleMount:
 *   - compilerOptions: PLAYGROUND_COMPILER_OPTIONS (ES2020, lib:esnext, no DOM)
 *   - extra lib #1:    CORE_AMBIENT_DTS registered at CORE_DTS_PATH
 *   - extra lib #2:    BUILTINS_LIB.text (bare celscript builtins + branded types)
 *   - extra lib #3:    generateInScopeLib(context).text (per-template context keys)
 *
 * @see apps/demo/components/editor.tsx — handleMount
 * @see apps/demo/lib/monaco-compiler-options.ts — PLAYGROUND_COMPILER_OPTIONS
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { CORE_AMBIENT_DTS } from "@mike-north/celscript-compiler";
import { TEMPLATES } from "./templates";
import { generateInScopeLib, BUILTINS_LIB } from "./in-scope-lib";
import { PLAYGROUND_COMPILER_OPTIONS, CORE_DTS_PATH } from "./monaco-compiler-options";

// Root of the monorepo — used as baseUrl so TypeScript resolves node_modules
// from the right location regardless of where tests are invoked from. This
// file lives at apps/demo/lib/, so the root is three directories above the
// file's DIRECTORY (path.resolve on the file path itself would land on
// apps/demo).
const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);

// ---------------------------------------------------------------------------
// TypeScript program builder
//
// Builds an in-memory ts.Program using the real TS compiler host (so the
// standard lib files are loaded from node_modules) augmented with the same
// virtual extra libs the playground's Monaco environment registers.
//
// The extra libs (CORE_AMBIENT_DTS, builtins, in-scope) are injected into
// rootNames so the TS program processes them, exactly as Monaco's addExtraLib
// includes them in the ambient compilation.
// ---------------------------------------------------------------------------

interface ParityCheckResult {
  readonly contextDiagnostics: readonly ts.Diagnostic[];
  readonly bodyDiagnostics: readonly ts.Diagnostic[];
}

function checkParity(
  contextSource: string,
  bodySource: string,
): ParityCheckResult {
  // The context pane is a module (it can export `type Context = …`).
  const contextFileName = "/playground-context.ts";
  // The body pane is a script (globals from the in-scope lib must be visible).
  // In function-body mode the body contains `return …;`, which produces TS1108
  // ("A 'return' statement can only be used within a function body.") because
  // we type-check the body as a bare script rather than inside a function.
  // TS1108 is excluded below — a follow-up will replace bare-model checking
  // with shadow-zone checking that wraps the body in an arrow so `return` is
  // syntactically valid.
  const bodyFileName = "/playground-body.ts";

  const inScopeLib = generateInScopeLib(contextSource);

  // Virtual files injected into the host (extra libs + source panes).
  const virtualFiles: Record<string, string> = {
    [contextFileName]: contextSource,
    [bodyFileName]: bodySource,
    // CORE_DTS_PATH is used verbatim as a stable virtual path — the host
    // serves it from this map, so the `file:///` scheme never hits the fs.
    [CORE_DTS_PATH]: CORE_AMBIENT_DTS,
    [BUILTINS_LIB.path]: BUILTINS_LIB.text,
    [inScopeLib.path]: inScopeLib.text,
  };

  // Include all virtual files as roots so their declarations are processed
  // (mirrors Monaco's addExtraLib, which includes libs in the ambient program).
  const rootNames = [
    contextFileName,
    bodyFileName,
    CORE_DTS_PATH,
    BUILTINS_LIB.path,
    inScopeLib.path,
  ];

  // Build a real TS host (so lib.esnext.d.ts is served from node_modules) then
  // override only the methods that need to serve virtual files.
  const compilerOptions: ts.CompilerOptions = {
    ...PLAYGROUND_COMPILER_OPTIONS,
    // Set baseUrl to the repo root so TypeScript resolves node_modules
    // (lib.esnext.d.ts, etc.) from the right location.
    baseUrl: REPO_ROOT,
  };

  const realHost = ts.createCompilerHost(compilerOptions);
  const host = createAugmentedHost(realHost, virtualFiles, compilerOptions);

  const program = ts.createProgram(rootNames, compilerOptions, host);

  const contextFile = program.getSourceFile(contextFileName);
  const bodyFile = program.getSourceFile(bodyFileName);

  const contextDiags = [
    ...program.getSemanticDiagnostics(contextFile),
    ...program.getSyntacticDiagnostics(contextFile),
  ].filter((d) => d.file?.fileName === contextFileName);

  // TS1108: "A 'return' statement can only be used within a function body."
  // Fires for function-body templates because we check the body as a bare
  // script. Excluded here; a follow-up replaces bare-model checking with
  // shadow-zone checking (wrapping the body in a function so `return` is valid).
  const bodyDiags = [
    ...program.getSemanticDiagnostics(bodyFile),
    ...program.getSyntacticDiagnostics(bodyFile),
  ]
    .filter((d) => d.file?.fileName === bodyFileName)
    .filter((d) => d.code !== 1108);

  return { contextDiagnostics: contextDiags, bodyDiagnostics: bodyDiags };
}

// ---------------------------------------------------------------------------
// Augmented compiler host
//
// Wraps the real `ts.createCompilerHost` host and intercepts file lookups for
// the virtual files. All other requests fall through to the real host, so
// standard lib files (lib.esnext.d.ts, etc.) are served from node_modules.
// ---------------------------------------------------------------------------

function createAugmentedHost(
  realHost: ts.CompilerHost,
  virtualFiles: Record<string, string>,
  options: ts.CompilerOptions,
): ts.CompilerHost {
  const sourceFileCache = new Map<string, ts.SourceFile>();

  function getVirtual(fileName: string): ts.SourceFile | undefined {
    const content = virtualFiles[fileName];
    if (content === undefined) return undefined;
    let sf = sourceFileCache.get(fileName);
    if (!sf) {
      sf = ts.createSourceFile(
        fileName,
        content,
        options.target ?? ts.ScriptTarget.ES2020,
        /*setParentNodes*/ true,
      );
      sourceFileCache.set(fileName, sf);
    }
    return sf;
  }

  return {
    ...realHost,
    getSourceFile(fileName, languageVersion) {
      return getVirtual(fileName) ?? realHost.getSourceFile(fileName, languageVersion);
    },
    fileExists(fileName) {
      return fileName in virtualFiles || realHost.fileExists(fileName);
    },
    readFile(fileName) {
      return virtualFiles[fileName] ?? realHost.readFile(fileName);
    },
  };
}

// ---------------------------------------------------------------------------
// Test suite — one `it` per valid template
// ---------------------------------------------------------------------------

describe("monaco env parity — valid templates produce no TS diagnostics", () => {
  const validTemplates = TEMPLATES.filter((t) => t.kind === "valid");

  for (const tmpl of validTemplates) {
    it(`${tmpl.id}: "${tmpl.name}"`, () => {
      const { contextDiagnostics, bodyDiagnostics } = checkParity(
        tmpl.context,
        tmpl.body,
      );

      const fmt = (diags: readonly ts.Diagnostic[]): string =>
        diags
          .map((d) => {
            const msg =
              typeof d.messageText === "string"
                ? d.messageText
                : d.messageText.messageText;
            return `TS${String(d.code)}: ${msg}`;
          })
          .join("; ");

      expect(
        contextDiagnostics,
        `Context pane had unexpected TS errors for "${tmpl.id}": ${fmt(contextDiagnostics)}`,
      ).toHaveLength(0);

      expect(
        bodyDiagnostics,
        `Body pane had unexpected TS errors for "${tmpl.id}" (TS1108 excluded — bare-model limitation, follow-up will add shadow-zone checking): ${fmt(bodyDiagnostics)}`,
      ).toHaveLength(0);
    });
  }
});
