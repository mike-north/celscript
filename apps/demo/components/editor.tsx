"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import type { Diagnostic } from "@mike-north/celscript-compiler";
import type { BeforeMount, OnMount } from "@monaco-editor/react";
import { SHARED_GUTTER_OPTIONS, registerAllThemes } from "./monaco-shared";

const MonacoEditor = dynamic(
  () => import("@monaco-editor/react").then((m) => m.default),
  { ssr: false }
);

export interface MonacoExtraLib {
  /** Stable file path under which Monaco registers the lib. Re-adding at
   *  the same path replaces the previous version atomically. */
  readonly path: string;
  /** `.d.ts` content (or any TS source — Monaco doesn't care). */
  readonly content: string;
}

interface EditorProps {
  value: string;
  onChange: (value: string) => void;
  diagnostics: readonly Diagnostic[];
  /** Registered Monaco theme name; see `getMonacoThemeName` in monaco-shared. */
  theme: string;
  /** Stable model path so two editor instances on the same page get distinct
   *  Monaco models. Each editor must use a unique path. */
  modelPath: string;
  /** Optional extra `.d.ts` libs registered on Monaco's TS defaults. Each
   *  lib is added at its declared path; mutations come through as path-
   *  scoped replacements (Monaco's addExtraLib is idempotent on path).
   *  The shared @mike-north/celscript-core typings are always registered separately. */
  extraLibs?: readonly MonacoExtraLib[];
  /** Optional lower bound on rendered height. Default 160px. */
  minHeight?: number;
}

// Lower bound so a near-empty snippet doesn't render as a sliver. ~8 lines
// at Monaco's default line-height for fontSize 13 (~20px) + 16px chrome.
const DEFAULT_MIN_HEIGHT = 160;
// Upper bound expressed in CSS so it tracks the viewport. The page is allowed
// to scroll past this — an editor just won't push the rest off-screen in a
// single keystroke.
const MAX_EDITOR_HEIGHT_CSS = "calc(100vh - 200px)";

const CORE_DTS = `
declare module "@mike-north/celscript-core" {
  export interface Expression<Ctx> {
    readonly eval: (ctx: Ctx) => unknown;
    readonly source: string | undefined;
    readonly cel: string | undefined;
  }
  export function expr<Ctx>(fn: (ctx: Ctx) => unknown): Expression<Ctx>;
}
`;
const CORE_DTS_PATH = "file:///node_modules/@mike-north/celscript-core/index.d.ts";

export function Editor({
  value,
  onChange,
  diagnostics,
  theme,
  modelPath,
  extraLibs,
  minHeight = DEFAULT_MIN_HEIGHT,
}: EditorProps) {
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  const [contentHeight, setContentHeight] = useState<number>(minHeight);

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

  // Replay the extra-lib registration whenever the lib content changes.
  // Monaco's addExtraLib at the same path replaces in place, so this is
  // cheap. We track libs by path to detect removals — when a lib is no
  // longer in `extraLibs`, we clear its content (empty lib).
  const registeredPathsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const monaco = monacoRef.current;
    if (!monaco) return;
    const seen = new Set<string>();
    for (const lib of extraLibs ?? []) {
      monaco.languages.typescript.typescriptDefaults.addExtraLib(
        lib.content,
        lib.path
      );
      seen.add(lib.path);
      registeredPathsRef.current.add(lib.path);
    }
    // Drop libs that were registered previously but aren't in this round.
    for (const path of registeredPathsRef.current) {
      if (!seen.has(path)) {
        monaco.languages.typescript.typescriptDefaults.addExtraLib("", path);
        registeredPathsRef.current.delete(path);
      }
    }
  }, [extraLibs]);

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
      CORE_DTS_PATH
    );

    // Replay the current extraLibs into a freshly-mounted editor — the
    // useEffect above runs after mount, but `addExtraLib` is global and
    // monaco may already have stale state from a previous unmount.
    for (const lib of extraLibs ?? []) {
      monaco.languages.typescript.typescriptDefaults.addExtraLib(
        lib.content,
        lib.path
      );
      registeredPathsRef.current.add(lib.path);
    }

    const update = (): void => {
      const model = editor.getModel();
      if (!model) return;
      const lineCount = model.getLineCount();
      const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
      // 16 ≈ Monaco's internal vertical padding (top + bottom).
      const measured = lineCount * lineHeight + 16;
      setContentHeight(Math.max(minHeight, measured));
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
        theme={theme}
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
        path={modelPath}
      />
    </div>
  );
}
