/**
 * Unit tests for the agent-report Markdown builder.
 *
 * All expected strings are hand-written from the report-format spec in the
 * task description — never captured from program output (per testing.md).
 *
 * @see apps/demo/lib/agent-report.ts
 */

import { describe, expect, it } from "vitest";
import { compile, COMPILER_VERSION } from "@mike-north/celscript-compiler";
import { synthesizeZone } from "./synthesize";
import { TEMPLATES } from "./templates";
import {
  buildAgentReport,
  type EditorMarker,
  type PanedDiagnostic,
  type ReportInput,
} from "./agent-report";

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

// Arbitrary version string: these tests validate report FORMATTING, not a
// specific release number — a real version here would break on every bump.
const TEST_VERSION = "9.9.9-test";

const BASE_INPUT: ReportInput = {
  compilerVersion: TEST_VERSION,
  mode: "expression",
  context: `export type Context = {\n  user: { role: string };\n};`,
  body: `user.role === "admin"`,
  cel: `user.role == "admin"`,
  celDiagnostics: [],
  editorMarkers: [],
};

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe("buildAgentReport — happy path", () => {
  it("starts with the report header line", () => {
    const report = buildAgentReport(BASE_INPUT);
    expect(report.startsWith("## celscript playground report\n")).toBe(true);
  });

  it("includes the compiler version line", () => {
    const report = buildAgentReport(BASE_INPUT);
    expect(report).toContain(
      `- compiler: @mike-north/celscript-compiler v${TEST_VERSION}`,
    );
  });

  it("includes mode: expression for expression mode", () => {
    const report = buildAgentReport(BASE_INPUT);
    expect(report).toContain("- mode: expression");
  });

  it("includes mode: function body for function-body mode", () => {
    const report = buildAgentReport({ ...BASE_INPUT, mode: "function-body" });
    expect(report).toContain("- mode: function body");
  });

  it("includes the context text verbatim inside a ts code block", () => {
    const report = buildAgentReport(BASE_INPUT);
    expect(report).toContain("### Context (TypeScript)");
    expect(report).toContain("```ts\n" + BASE_INPUT.context + "\n```");
  });

  it("includes the body text verbatim inside a ts code block", () => {
    const report = buildAgentReport(BASE_INPUT);
    expect(report).toContain("### Body — expression");
    expect(report).toContain("```ts\n" + BASE_INPUT.body + "\n```");
  });

  it("body section header says 'function body' in function-body mode", () => {
    const report = buildAgentReport({ ...BASE_INPUT, mode: "function-body" });
    expect(report).toContain("### Body — function body");
  });

  it("includes the raw CEL output inside a cel code block", () => {
    const report = buildAgentReport(BASE_INPUT);
    // BASE_INPUT.cel is non-null — it's a fixed string in this fixture.
    const rawCel = BASE_INPUT.cel ?? "";
    expect(report).toContain(`### Compiled CEL\n\`\`\`cel\n${rawCel}\n\`\`\``);
  });

  it("shows '- none' for celscript diagnostics when empty", () => {
    const report = buildAgentReport(BASE_INPUT);
    expect(report).toContain("### celscript diagnostics\n- none");
  });

  it("shows '- none' for editor markers when empty", () => {
    const report = buildAgentReport(BASE_INPUT);
    expect(report).toContain(
      "### Editor (TypeScript language service) markers\n- none",
    );
  });

  it("ends with a trailing newline", () => {
    const report = buildAgentReport(BASE_INPUT);
    expect(report.endsWith("\n")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Null CEL (compile failed)
// ---------------------------------------------------------------------------

describe("buildAgentReport — null CEL", () => {
  it("emits the 'compile failed' placeholder", () => {
    const report = buildAgentReport({ ...BASE_INPUT, cel: null });
    expect(report).toContain(
      "### Compiled CEL\n_no CEL output — compile failed_",
    );
    expect(report).not.toContain("```cel");
  });
});

// ---------------------------------------------------------------------------
// celscript diagnostics present
// ---------------------------------------------------------------------------

describe("buildAgentReport — celDiagnostics", () => {
  const diag: PanedDiagnostic = {
    pane: "body",
    code: "CEL002",
    severity: "error",
    message: "Use `===` instead of `==`",
    range: { start: 10, end: 12 },
  };

  it("formats a single diagnostic as a bullet with code, message, pane, and offsets", () => {
    const report = buildAgentReport({
      ...BASE_INPUT,
      celDiagnostics: [diag],
    });
    expect(report).toContain(
      "- `[CEL002]` Use `===` instead of `==` (body pane, offsets 10–12)",
    );
  });

  it("formats context-pane diagnostics with 'context pane'", () => {
    const ctxDiag: PanedDiagnostic = { ...diag, pane: "context" };
    const report = buildAgentReport({
      ...BASE_INPUT,
      celDiagnostics: [ctxDiag],
    });
    expect(report).toContain("(context pane,");
  });

  it("emits one bullet per diagnostic", () => {
    const diag2: PanedDiagnostic = {
      ...diag,
      code: "CEL001",
      message: "Disallowed syntax",
      range: { start: 0, end: 5 },
    };
    const report = buildAgentReport({
      ...BASE_INPUT,
      celDiagnostics: [diag, diag2],
    });
    const lines = report.split("\n");
    const diagSection = lines.findIndex((l) =>
      l.startsWith("### celscript diagnostics"),
    );
    // Both bullets appear immediately after the section header
    expect(lines[diagSection + 1]).toContain("CEL002");
    expect(lines[diagSection + 2]).toContain("CEL001");
  });
});

// ---------------------------------------------------------------------------
// Editor markers present
// ---------------------------------------------------------------------------

describe("buildAgentReport — editorMarkers", () => {
  const marker: EditorMarker = {
    pane: "body",
    severity: "error",
    code: 2339,
    message: "Property 'role' does not exist on type 'string'",
    startLineNumber: 1,
    startColumn: 5,
  };

  it("formats a marker with pane, severity, TS code, message, line and column", () => {
    const report = buildAgentReport({ ...BASE_INPUT, editorMarkers: [marker] });
    expect(report).toContain(
      "- body: error TS2339: Property 'role' does not exist on type 'string' (1:5)",
    );
  });

  it("omits 'TS' prefix when code is absent", () => {
    const noCode: EditorMarker = {
      pane: "context",
      severity: "warning",
      message: "Implicit any",
      startLineNumber: 2,
      startColumn: 1,
    };
    const report = buildAgentReport({ ...BASE_INPUT, editorMarkers: [noCode] });
    expect(report).toContain("- context: warning: Implicit any (2:1)");
    expect(report).not.toContain("TSundefined");
  });

  it("emits one bullet per marker", () => {
    const marker2: EditorMarker = {
      pane: "context",
      severity: "error",
      code: 1005,
      message: "'}' expected",
      startLineNumber: 3,
      startColumn: 1,
    };
    const report = buildAgentReport({
      ...BASE_INPUT,
      editorMarkers: [marker, marker2],
    });
    expect(report).toContain("TS2339");
    expect(report).toContain("TS1005");
  });
});

// ---------------------------------------------------------------------------
// Integration: report built from a real compile() result
// ---------------------------------------------------------------------------

describe("buildAgentReport — integration with real compile()", () => {
  it("admin-check template: report contains the correct raw CEL", () => {
    const tmpl = TEMPLATES.find((t) => t.id === "admin-check");
    if (!tmpl) throw new Error('Template "admin-check" not found');

    const zone = synthesizeZone({
      context: tmpl.context,
      body: tmpl.body,
      mode: tmpl.mode,
    });
    const result = compile(zone.source);
    const rawCel = result.zones[0]?.cel ?? null;

    const report = buildAgentReport({
      compilerVersion: COMPILER_VERSION,
      mode: tmpl.mode,
      context: tmpl.context,
      body: tmpl.body,
      cel: rawCel,
      celDiagnostics: [],
      editorMarkers: [],
    });

    // The admin-check template lowers `user.role === "admin"` to
    // `user.role == "admin"` (spec §20.2: === → == in CEL).
    expect(rawCel).toBe('user.role == "admin"');

    // The report must embed the raw CEL (not Prettier-formatted text)
    expect(report).toContain('```cel\nuser.role == "admin"\n```');

    // The compiler version must reflect the real package version
    expect(report).toContain(`v${COMPILER_VERSION}`);

    // Context and body text must appear verbatim
    expect(report).toContain(tmpl.context);
    expect(report).toContain(tmpl.body);
  });
});
