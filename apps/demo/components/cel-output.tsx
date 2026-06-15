"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import type { BeforeMount, OnMount } from "@monaco-editor/react";
import {
  PANEL_PALETTE,
  SHARED_GUTTER_OPTIONS,
  registerAllThemes,
} from "./monaco-shared";
import { useCopyFeedback } from "../lib/use-copy-feedback";

const MonacoEditor = dynamic(
  () => import("@monaco-editor/react").then((m) => m.default),
  { ssr: false }
);

interface CelOutputProps {
  cel: string | null;
  blocked?: boolean;
  /** Registered Monaco theme name; see `getMonacoThemeName` in monaco-shared. */
  theme: string;
}

// Approximate Monaco line height for fontSize 13, default lineHeight 1.5 ≈ 19–20px.
// We require room for 2 lines so the panel never collapses below something legible.
const MIN_MONACO_HEIGHT = 40;

export function CelOutput({ cel, blocked = false, theme }: CelOutputProps) {
  const [displayed, setDisplayed] = useState<string | null>(cel);
  const [editorHeight, setEditorHeight] = useState<number>(MIN_MONACO_HEIGHT);
  const { status: copyStatus, copy } = useCopyFeedback();

  // Format the CEL via Prettier in the background. Falls back to the raw
  // string if Prettier can't parse it (or hasn't loaded yet).
  //
  // NB: all hooks must run before the `blocked` early-return below — otherwise
  // toggling between a valid and a blocked snippet changes the hook call count
  // between renders and React errors out ("Rendered fewer hooks than
  // expected"). Bailing out via JSX selection only is safe.
  useEffect(() => {
    if (!cel) {
      setDisplayed(null);
      return undefined;
    }
    setDisplayed(cel);
    let cancelled = false;
    void formatCel(cel).then((out) => {
      if (!cancelled) setDisplayed(out);
    });
    return () => {
      cancelled = true;
    };
  }, [cel]);

  const handleCopy = useCallback(() => {
    const text = displayed ?? cel;
    if (!text) return;
    copy(text);
  }, [displayed, cel, copy]);

  if (blocked) {
    return <BlockedBanner message="Resolve the source errors to see compiled CEL." />;
  }

  const handleBeforeMount: BeforeMount = (monaco) => {
    registerAllThemes(monaco);
    // Disable TS/JS validation on the CEL output pane. The model uses the
    // "javascript" language for syntax highlighting (CEL tokens are JS-like),
    // but we don't want JS semantic or syntax errors shown against CEL text.
    // JS-defaults are separate from TS-defaults, so this has no effect on
    // the editable TypeScript panes.
    monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
      noSemanticValidation: true,
      noSyntaxValidation: true,
    });
  };

  const handleMount: OnMount = (editor, monaco) => {
    const update = (): void => {
      const model = editor.getModel();
      if (!model) return;
      const lineCount = model.getLineCount();
      const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
      const measured = lineCount * lineHeight + 8;
      setEditorHeight(Math.max(measured, MIN_MONACO_HEIGHT));
    };
    editor.onDidChangeModelContent(update);
    update();
  };

  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      {displayed ? (
        <div style={{ height: editorHeight + 16, padding: "8px 0" }}>
          <MonacoEditor
            language="javascript"
            theme={theme}
            value={displayed}
            beforeMount={handleBeforeMount}
            onMount={handleMount}
            options={READ_ONLY_OPTIONS}
            height="100%"
            path="file:///compiled.cel.js"
          />
        </div>
      ) : (
        <div
          style={{
            padding: 12,
            fontFamily: "JetBrains Mono, ui-monospace, monospace",
            fontSize: 13,
            lineHeight: 1.45,
            minHeight: "calc(2 * 1.45em)",
            color: "#5c6470",
          }}
        >
          —
        </div>
      )}
      {cel && (
        <button
          type="button"
          onClick={handleCopy}
          style={{
            margin: "0 12px 12px",
            padding: "6px 10px",
            borderRadius: 6,
            border: `1px solid ${PANEL_PALETTE.buttonBorder}`,
            background: PANEL_PALETTE.buttonBg,
            color: PANEL_PALETTE.buttonText,
            fontSize: 12,
            cursor: "pointer",
            alignSelf: "flex-start",
          }}
        >
          {copyStatus === "copied"
            ? "Copied ✓"
            : copyStatus === "error"
              ? "Copy failed"
              : "Copy CEL"}
        </button>
      )}
    </div>
  );
}

// Read-only Monaco config tuned for a compact code-output panel: no minimap,
// gutters, ruler, or context menu, no cursor highlighting, no scroll wheel
// interception (the parent page scrolls instead).
//
// Gutter-shape options come from SHARED_GUTTER_OPTIONS so this editor stays
// horizontally aligned with the source editor stacked above it.
const READ_ONLY_OPTIONS = {
  ...SHARED_GUTTER_OPTIONS,
  readOnly: true,
  domReadOnly: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  wordWrap: "on",
  automaticLayout: true,
  tabSize: 2,
  contextmenu: false,
  overviewRulerLanes: 0,
  overviewRulerBorder: false,
  hideCursorInOverviewRuler: true,
  renderLineHighlight: "none",
  occurrencesHighlight: "off",
  selectionHighlight: false,
  scrollbar: {
    vertical: "hidden",
    horizontal: "auto",
    alwaysConsumeMouseWheel: false,
  },
  padding: { top: 4, bottom: 4 },
  // Render hover widgets in a fixed overlay so they escape overflow:hidden
  // clipping from the pane containers.
  fixedOverflowWidgets: true,
} as const;

export async function formatCel(cel: string): Promise<string> {
  try {
    const [prettier, babel, estree] = await Promise.all([
      import("prettier/standalone"),
      import("prettier/plugins/babel"),
      import("prettier/plugins/estree"),
    ]);
    // A bare expression is a valid babel Program (an ExpressionStatement),
    // unless it starts with `{` which babel parses as a block. Wrap in parens
    // only in that case so the result needs no post-processing.
    const startsWithBrace = cel.trimStart().startsWith("{");
    const input = startsWithBrace ? `(${cel})` : cel;
    const formatted = await prettier.format(input, {
      parser: "babel",
      plugins: [babel, estree],
      semi: false,
      singleQuote: false,
      printWidth: 80,
      // CEL map keys are expressions: {"a": 1} (string key) and {a: 1}
      // (identifier key) are DIFFERENT maps. Prettier must not unquote.
      quoteProps: "preserve",
    });
    let out = formatted.trim();
    // With semi: false, prettier emits a DEFENSIVE leading `;` when an
    // expression statement starts with `(` (or `[`). That semicolon is not
    // valid CEL — and this text feeds the Copy CEL button — so strip it
    // (before the paren-unwrap below, which expects a leading `(`).
    if (out.startsWith(";")) {
      out = out.slice(1).trimStart();
    }
    if (startsWithBrace && out.startsWith("(") && out.endsWith(")")) {
      out = out.slice(1, -1).trim();
    }
    return out;
  } catch {
    // Parser couldn't handle this CEL — show it unformatted rather than failing.
    return cel;
  }
}

export function BlockedBanner({ message }: { message: string }) {
  return (
    <div
      style={{
        padding: "12px 14px",
        fontSize: 12,
        color: PANEL_PALETTE.blockedHeaderText,
        display: "flex",
        alignItems: "center",
        gap: 10,
      }}
    >
      <span aria-hidden style={{ color: "#ff628c", fontWeight: 700 }}>
        ⊘
      </span>
      <span>{message}</span>
    </div>
  );
}
