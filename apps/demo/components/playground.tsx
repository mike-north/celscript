"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { compile, type Diagnostic } from "@celscript/compiler";
import { analyze, type DecisionNode } from "@celscript/analyzer";
import { lintDemoSnippet } from "../lib/demo-lint";
import { Editor } from "./editor";
import { CelOutput } from "./cel-output";
import { DecisionTree } from "./decision-tree";
import { TemplatePicker } from "./template-picker";
import { StatusBar } from "./status-bar";
import { PANEL_PALETTE } from "./monaco-shared";

interface PlaygroundProps {
  initialSource: string;
}

const TREE_PANEL_HEIGHT = 520;

export function Playground({ initialSource }: PlaygroundProps) {
  const [source, setSource] = useState(initialSource);
  const [debouncedSource, setDebouncedSource] = useState(initialSource);

  useEffect(() => {
    const handle = setTimeout(() => {
      setDebouncedSource(source);
    }, 200);
    return () => {
      clearTimeout(handle);
    };
  }, [source]);

  const { celResult, tree, diagnostics } = useMemo(() => {
    const c = compile(debouncedSource);
    const a = analyze(debouncedSource);
    const firstZone = c.zones[0];
    const compilerDiagnostics: Diagnostic[] = c.diagnostics
      .filter((d) => d.severity !== "info")
      .map((d) => ({ ...d }));
    const demoFindings: Diagnostic[] = lintDemoSnippet({
      source: debouncedSource,
      hasZone: c.zones.length > 0,
    }).map((f) => ({
      code: f.code as Diagnostic["code"],
      severity: f.severity,
      message: f.message,
      range: f.range,
    }));
    return {
      celResult: firstZone?.cel ?? null,
      tree: a.tree,
      diagnostics: [...compilerDiagnostics, ...demoFindings],
    };
  }, [debouncedSource]);

  const isBlocked = celResult === null;

  return (
    <main
      style={{
        display: "flex",
        flexDirection: "column",
        minHeight: "100vh",
        padding: 16,
        gap: 12,
        boxSizing: "border-box",
      }}
    >
      <header>
        <h1 style={{ margin: 0, fontSize: 18 }}>
          celscript — TypeScript subset → Google CEL
        </h1>
        <p style={{ margin: "4px 0 0 0", color: "#9aa4b2", fontSize: 13 }}>
          Write a TypeScript snippet. Diagnostics show inline; the compiled CEL
          and decision tree appear further down the page.
        </p>
      </header>
      <TemplatePicker
        onLoad={(template) => {
          setSource(template.source);
        }}
      />
      <Panel title="Source (TypeScript)" autoHeight transitionHeight={false}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <Editor value={source} onChange={setSource} diagnostics={diagnostics} />
          <StatusBar diagnostics={diagnostics} />
        </div>
      </Panel>
      <Panel title="Compiled CEL (read-only)" autoHeight blocked={isBlocked}>
        <CelOutput cel={celResult} blocked={isBlocked} />
      </Panel>
      <Panel
        title="Decision tree (outer branching)"
        autoHeight={isBlocked}
        blocked={isBlocked}
        style={isBlocked ? undefined : { height: TREE_PANEL_HEIGHT }}
      >
        <DecisionTree tree={tree} blocked={isBlocked} />
      </Panel>
    </main>
  );
}

interface PanelProps {
  title: string;
  children: React.ReactNode;
  autoHeight?: boolean;
  /** Animate height changes (default true). Turn off for editors whose content
   *  changes on every keystroke — animating that feels jittery. */
  transitionHeight?: boolean;
  blocked?: boolean;
  style?: CSSProperties;
}

function Panel({
  title,
  children,
  autoHeight = false,
  transitionHeight = true,
  blocked = false,
  style,
}: PanelProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [measuredHeight, setMeasuredHeight] = useState<number | undefined>(undefined);

  useLayoutEffect(() => {
    if (!autoHeight) {
      setMeasuredHeight(undefined);
      return undefined;
    }
    const el = contentRef.current;
    if (!el) return undefined;
    const update = (): void => {
      setMeasuredHeight(el.scrollHeight);
    };
    update();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [autoHeight, children]);

  const background = blocked ? PANEL_PALETTE.blockedBg : PANEL_PALETTE.panelBg;
  const borderColor = blocked
    ? PANEL_PALETTE.blockedBorder
    : PANEL_PALETTE.panelBorder;
  const headerBg = blocked ? PANEL_PALETTE.blockedBg : PANEL_PALETTE.headerBg;
  const headerText = blocked
    ? PANEL_PALETTE.blockedHeaderText
    : PANEL_PALETTE.headerText;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        border: `1px solid ${borderColor}`,
        borderRadius: 8,
        background,
        overflow: "hidden",
        ...style,
      }}
    >
      <div
        style={{
          padding: "8px 12px",
          background: headerBg,
          borderBottom: `1px solid ${borderColor}`,
          fontSize: 12,
          color: headerText,
          textTransform: "uppercase",
          letterSpacing: "0.05em",
        }}
      >
        {title}
      </div>
      <div
        style={{
          flex: autoHeight ? "none" : 1,
          minHeight: 0,
          position: "relative",
          height: autoHeight ? measuredHeight : undefined,
          overflow: autoHeight ? "hidden" : undefined,
          transition: autoHeight && transitionHeight
            ? "height 240ms cubic-bezier(0.2, 0.8, 0.2, 1)"
            : undefined,
        }}
      >
        {autoHeight ? <div ref={contentRef}>{children}</div> : children}
      </div>
    </div>
  );
}

export type { Diagnostic, DecisionNode };
