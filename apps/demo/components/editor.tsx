"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import type { Diagnostic } from "@celscript/compiler";
import type { BeforeMount, OnMount } from "@monaco-editor/react";
import { SHARED_GUTTER_OPTIONS, registerAllThemes } from "./monaco-shared";

const MonacoEditor = dynamic(
  () => import("@monaco-editor/react").then((m) => m.default),
  { ssr: false }
);

interface EditorProps {
  value: string;
  onChange: (value: string) => void;
  diagnostics: readonly Diagnostic[];
  /** Registered Monaco theme name; see `getMonacoThemeName` in monaco-shared. */
  theme: string;
}

// Lower bound so a near-empty snippet doesn't render as a sliver. ~8 lines
// at Monaco's default line-height for fontSize 13 (~20px) + 16px chrome.
const MIN_EDITOR_HEIGHT = 160;
// Upper bound expressed in CSS so it tracks the viewport. The page is allowed
// to scroll past this — the source pane just won't push CEL/tree off-screen
// in a single keystroke. 120px ≈ page padding + header + picker + gaps + chrome.
const MAX_EDITOR_HEIGHT_CSS = "calc(100vh - 200px)";

const CORE_DTS = `
declare module "@celscript/core" {
  export interface Expression<Ctx> {
    readonly eval: (ctx: Ctx) => unknown;
    readonly source: string | undefined;
    readonly cel: string | undefined;
  }
  export function expr<Ctx>(fn: (ctx: Ctx) => unknown): Expression<Ctx>;
}
`;

export function Editor({ value, onChange, diagnostics, theme }: EditorProps) {
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  const [contentHeight, setContentHeight] = useState<number>(MIN_EDITOR_HEIGHT);

  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;
    const model = editor.getModel();
    if (!model) return;

    monaco.editor.setModelMarkers(
      model,
      "celscript",
      diagnostics.map((d) => {
        const startPos = model.getPositionAt(d.range.start);
        const endPos = model.getPositionAt(d.range.end);
        return {
          startLineNumber: startPos.lineNumber,
          startColumn: startPos.column,
          endLineNumber: endPos.lineNumber,
          endColumn: endPos.column,
          message: `[${d.code}] ${d.message}`,
          severity:
            d.severity === "error"
              ? monaco.MarkerSeverity.Error
              : d.severity === "warning"
                ? monaco.MarkerSeverity.Warning
                : monaco.MarkerSeverity.Info,
        };
      })
    );
  }, [diagnostics]);

  const handleBeforeMount: BeforeMount = (monaco) => {
    registerAllThemes(monaco);
  };

  const handleMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;

    monaco.languages.typescript.typescriptDefaults.setCompilerOptions({
      target: monaco.languages.typescript.ScriptTarget.ES2020,
      module: monaco.languages.typescript.ModuleKind.ESNext,
      moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
      strict: true,
      noUncheckedIndexedAccess: true,
      jsx: monaco.languages.typescript.JsxEmit.Preserve,
      allowNonTsExtensions: true,
    });

    monaco.languages.typescript.typescriptDefaults.addExtraLib(
      CORE_DTS,
      "file:///node_modules/@celscript/core/index.d.ts"
    );

    const update = (): void => {
      const model = editor.getModel();
      if (!model) return;
      const lineCount = model.getLineCount();
      const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
      // 16 ≈ Monaco's internal vertical padding (top + bottom).
      const measured = lineCount * lineHeight + 16;
      setContentHeight(Math.max(MIN_EDITOR_HEIGHT, measured));
    };
    editor.onDidChangeModelContent(update);
    update();
  };

  return (
    <div
      style={{
        height: contentHeight,
        maxHeight: MAX_EDITOR_HEIGHT_CSS,
      }}
    >
      <MonacoEditor
        language="typescript"
        theme={CELSCRIPT_THEME}
        value={value}
        onChange={(v) => {
          onChange(v ?? "");
        }}
        beforeMount={handleBeforeMount}
        onMount={handleMount}
        height="100%"
        options={{
          ...SHARED_GUTTER_OPTIONS,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          wordWrap: "on",
          automaticLayout: true,
          tabSize: 2,
          // Monaco 0.52 enables an experimental EditContext-API input path by
          // default. It drops certain printable keys (spaces among them) on
          // some browsers — opt back into the classic textarea-backed input.
          // The runtime accepts this option, but @monaco-editor/react's bundled
          // type defs haven't caught up yet.
          // @ts-expect-error -- editContext is a real Monaco 0.52 option not yet in @types
          editContext: false,
        }}
        path="file:///playground.ts"
      />
    </div>
  );
}
