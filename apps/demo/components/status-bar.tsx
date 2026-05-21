"use client";

import type { CSSProperties } from "react";
import type { Diagnostic } from "@mike-north/celscript-compiler";
import { PANEL_PALETTE } from "./monaco-shared";

interface StatusBarProps {
  diagnostics: readonly Diagnostic[];
}

const SEVERITY_COLOR = {
  error: "#f38ba8",
  warning: "#f9e2af",
  info: "#7dd3fc",
} as const;

const CLEAN_COLOR = "#a6e3a1";

export function StatusBar({ diagnostics }: StatusBarProps) {
  const visible = diagnostics
    .filter((d) => d.severity === "error" || d.severity === "warning")
    .slice()
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity));

  if (visible.length === 0) {
    return (
      <div style={cleanRowStyle}>
        <span aria-hidden style={{ color: CLEAN_COLOR, fontWeight: 600 }}>
          ✓
        </span>
        <span style={{ color: CLEAN_COLOR }}>No problems detected</span>
      </div>
    );
  }

  const errorCount = visible.filter((d) => d.severity === "error").length;
  const warningCount = visible.length - errorCount;

  return (
    <div style={containerStyle}>
      <div style={summaryRowStyle}>
        {errorCount > 0 && (
          <span style={{ color: SEVERITY_COLOR.error, fontWeight: 600 }}>
            {errorCount} {errorCount === 1 ? "error" : "errors"}
          </span>
        )}
        {warningCount > 0 && (
          <span style={{ color: SEVERITY_COLOR.warning, fontWeight: 600 }}>
            {warningCount} {warningCount === 1 ? "warning" : "warnings"}
          </span>
        )}
      </div>
      <ul style={listStyle}>
        {visible.map((d, i) => (
          <DiagnosticRow
            key={`${d.code}:${String(d.range.start)}:${String(i)}`}
            diagnostic={d}
          />
        ))}
      </ul>
    </div>
  );
}

function DiagnosticRow({ diagnostic }: { diagnostic: Diagnostic }) {
  const color = SEVERITY_COLOR[diagnostic.severity];
  return (
    <li style={rowStyle}>
      <span aria-hidden style={{ color, flexShrink: 0, fontWeight: 700 }}>
        ●
      </span>
      <span
        style={{
          color,
          flexShrink: 0,
          fontWeight: 600,
          fontFamily: "JetBrains Mono, ui-monospace, monospace",
        }}
      >
        {diagnostic.code}
      </span>
      <span
        style={{
          color: "#cdd4df",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
        title={diagnostic.message}
      >
        {diagnostic.message}
      </span>
    </li>
  );
}

function severityRank(s: Diagnostic["severity"]): number {
  return s === "error" ? 0 : s === "warning" ? 1 : 2;
}

const containerStyle: CSSProperties = {
  flexShrink: 0,
  borderTop: `1px solid ${PANEL_PALETTE.statusBorder}`,
  background: PANEL_PALETTE.statusBg,
  maxHeight: 140,
  overflowY: "auto",
  display: "flex",
  flexDirection: "column",
};

const summaryRowStyle: CSSProperties = {
  display: "flex",
  gap: 12,
  padding: "6px 12px",
  fontSize: 11,
  textTransform: "uppercase",
  letterSpacing: "0.05em",
  borderBottom: `1px solid ${PANEL_PALETTE.statusBorder}`,
};

const listStyle: CSSProperties = {
  listStyle: "none",
  margin: 0,
  padding: 0,
};

const rowStyle: CSSProperties = {
  display: "flex",
  gap: 10,
  alignItems: "baseline",
  padding: "5px 12px",
  fontSize: 12,
  borderBottom: `1px solid ${PANEL_PALETTE.statusBorder}`,
};

const cleanRowStyle: CSSProperties = {
  flexShrink: 0,
  borderTop: `1px solid ${PANEL_PALETTE.statusBorder}`,
  background: PANEL_PALETTE.statusBg,
  padding: "8px 12px",
  fontSize: 12,
  display: "flex",
  gap: 8,
  alignItems: "center",
};
