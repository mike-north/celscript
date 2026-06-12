/**
 * Pure Markdown report builder for the "Copy report" button.
 *
 * Assembles a self-contained bug-report bundle designed to be pasted
 * to an AI agent so it can reproduce exactly what the user sees in the
 * playground without screenshots.
 *
 * The function is free of side-effects and DOM dependencies: it receives
 * all data as plain values and returns a Markdown string. This keeps it
 * unit-testable in vitest without a browser environment.
 */

import type { Diagnostic } from "@mike-north/celscript-compiler";
import type { ZoneMode } from "./synthesize";

/** A Monaco editor marker filtered to owner "typescript". */
export interface EditorMarker {
  /** "context" or "body" — which pane the marker belongs to. */
  readonly pane: "context" | "body";
  /** "error" | "warning" | "info" | "hint" */
  readonly severity: string;
  /** The TypeScript error code, e.g. 2339. May be absent for non-TS-coded markers. */
  readonly code?: number | string;
  /** Human-readable message. */
  readonly message: string;
  /** 1-based line number. */
  readonly startLineNumber: number;
  /** 1-based column number. */
  readonly startColumn: number;
}

/**
 * A celscript diagnostic tagged with which editor pane it belongs to.
 * Playground.tsx maintains `bodyDiagnostics` and `contextDiagnostics` as
 * separate arrays; the caller merges them with a `pane` tag before passing
 * them here.
 */
export interface PanedDiagnostic extends Diagnostic {
  readonly pane: "context" | "body";
}

export interface ReportInput {
  readonly compilerVersion: string;
  readonly mode: ZoneMode;
  /** Text from the Context pane (verbatim). */
  readonly context: string;
  /** Text from the Body pane (verbatim). */
  readonly body: string;
  /** Raw `zone.cel` from the compile result — NOT the Prettier-formatted
   *  display text. `null` when compilation failed. */
  readonly cel: string | null;
  /** celscript diagnostics mapped back to their user-facing pane. */
  readonly celDiagnostics: readonly PanedDiagnostic[];
  /** Monaco markers with owner "typescript" from both panes. */
  readonly editorMarkers: readonly EditorMarker[];
}

/**
 * Build a fenced Markdown report bundle suitable for pasting to an AI agent.
 *
 * The returned string starts with `## celscript playground report` and ends
 * with a trailing newline. Every section uses fenced code blocks so the
 * agent can extract the exact source text.
 */
export function buildAgentReport(input: ReportInput): string {
  const modeLabel = input.mode === "expression" ? "expression" : "function body";

  // ---- Compiled CEL section -------------------------------------------------
  const celSection =
    input.cel !== null
      ? "```cel\n" + input.cel + "\n```"
      : "_no CEL output — compile failed_";

  // ---- celscript diagnostics section ----------------------------------------
  const diagLines =
    input.celDiagnostics.length === 0
      ? "- none"
      : input.celDiagnostics
          .map(
            (d) =>
              `- \`[${d.code}]\` ${d.message} (${d.pane} pane, offsets ${String(d.range.start)}–${String(d.range.end)})`,
          )
          .join("\n");

  // ---- Monaco "typescript" markers section -----------------------------------
  const markerLines =
    input.editorMarkers.length === 0
      ? "- none"
      : input.editorMarkers
          .map((m) => {
            const codeStr =
              m.code !== undefined ? ` TS${String(m.code)}:` : ":";
            return `- ${m.pane}: ${m.severity}${codeStr} ${m.message} (${String(m.startLineNumber)}:${String(m.startColumn)})`;
          })
          .join("\n");

  return [
    "## celscript playground report",
    "",
    `- compiler: @mike-north/celscript-compiler v${input.compilerVersion}`,
    `- mode: ${modeLabel}`,
    "",
    "### Context (TypeScript)",
    "```ts",
    input.context,
    "```",
    "",
    `### Body — ${modeLabel}`,
    "```ts",
    input.body,
    "```",
    "",
    "### Compiled CEL",
    celSection,
    "",
    "### celscript diagnostics",
    diagLines,
    "",
    "### Editor (TypeScript language service) markers",
    markerLines,
    "",
  ].join("\n");
}
