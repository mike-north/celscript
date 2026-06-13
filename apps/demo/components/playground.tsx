"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  compile,
  COMPILER_VERSION,
  type Diagnostic,
} from "@mike-north/celscript-compiler";
import { analyze, type DecisionNode } from "@mike-north/celscript-analyzer";
import { tsToChipAst, type ChipNode } from "@mike-north/celscript-chip-ast";
import {
  explainSource,
  type ExplanationResult,
} from "@mike-north/celscript-explain";
import { useMonaco } from "@monaco-editor/react";
import { Editor } from "./editor";
import { CelOutput } from "./cel-output";
import { DecisionTree } from "./decision-tree";
import { Explanation } from "./explanation";
import { FormulaBar } from "./formula-bar";
import { TemplatePicker } from "./template-picker";
import { ThemePicker } from "./theme-picker";
import { StatusBar } from "./status-bar";
import {
  DEFAULT_THEME,
  PANEL_PALETTE,
  applyThemeChrome,
  getMonacoThemeName,
  isThemeKey,
  type ThemeKey,
} from "./monaco-shared";
import { mapRangeToBody, synthesizeZone } from "../lib/synthesize";
import {
  detectStatementGuidance,
  wrapInIife,
  type StatementGuidance,
} from "../lib/statement-guidance";
import { generateInScopeLib, BUILTINS_LIB } from "../lib/in-scope-lib";
import type { Template } from "../lib/templates";
import {
  buildAgentReport,
  type EditorMarker,
  type PanedDiagnostic,
} from "../lib/agent-report";

/**
 * Which authoring view is active in the body pane.
 * - `"code"` — Monaco editor.
 * - `"chips"` — Read-only chip view. As of PR 4 it reads from the user's
 *   actual body text via `tsToChipAst(debouncedBody)`. Bidirectional editing
 *   (chip → body writeback) ships in PR 7+8.
 */
type ChipView = "code" | "chips";

interface PlaygroundProps {
  initialContext: string;
  initialBody: string;
}

const TREE_PANEL_HEIGHT = 520;
const THEME_STORAGE_KEY = "celscript:theme";

/**
 * The two-pane playground.
 *
 * Layout (top to bottom):
 *   1. Header + template/theme pickers + code/chips toggle
 *   2. Context pane (Monaco) — user's `type Context = { … }`
 *   3. Body pane (Monaco) — a single expression
 *   4. Compiled CEL pane
 *   5. Decision tree
 *
 * State flow:
 *   context + body
 *     → synthesizeZone()      → full TS snippet
 *     → compile() + analyze() → CEL string + decision tree
 *
 * The Body editor receives a synthetic `.d.ts` extra-lib that declares
 * each top-level Context field as a `const` so authors can use bare
 * names (`user.role` instead of `ctx.user.role`). The lib is
 * regenerated whenever the Context pane changes.
 */
/**
 * Body-panel subtitle: names the variables the synthesized zone destructures
 * into scope (so readers don't have to infer the `const { … } = ctx;`
 * wrapper from the Context pane), then the expression authoring rule.
 * Exported for tests.
 */
export function bodySubtitle(
  view: ChipView,
  inScopeKeys: readonly string[],
): string {
  if (view === "chips") {
    return "Read-only chip render of the body text. Edits in Monaco refresh the chip strip on debounce; bidirectional editing ships in a later PR.";
  }
  const scope =
    inScopeKeys.length > 0 ? `In scope: ${inScopeKeys.join(", ")}` : "";
  const rules =
    "A single expression. For statements (switch, loops, const), wrap them in a zero-arg IIFE: `(() => { … })()`.";
  return scope === "" ? rules : `${scope} — ${rules}`;
}

export function Playground({ initialContext, initialBody }: PlaygroundProps) {
  const [context, setContext] = useState(initialContext);
  const [body, setBody] = useState(initialBody);
  const [view, setView] = useState<ChipView>("code");
  const [debouncedContext, setDebouncedContext] = useState(initialContext);
  const [debouncedBody, setDebouncedBody] = useState(initialBody);
  const [themeKey, setThemeKey] = useState<ThemeKey>(DEFAULT_THEME);

  // Theme persistence (kept identical to the prior playground).
  useLayoutEffect(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved && isThemeKey(saved) && saved !== DEFAULT_THEME) {
        setThemeKey(saved);
      }
    } catch {
      // Private mode / disabled storage — fall back to the default.
    }
  }, []);
  useLayoutEffect(() => {
    applyThemeChrome(themeKey);
  }, [themeKey]);
  useEffect(() => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, themeKey);
    } catch {
      // Persistence is best-effort.
    }
  }, [themeKey]);

  // Debounce both inputs together so the compile pass runs once per
  // "settled" state, not per keystroke per pane.
  useEffect(() => {
    const handle = setTimeout(() => {
      setDebouncedContext(context);
      setDebouncedBody(body);
    }, 200);
    return () => {
      clearTimeout(handle);
    };
  }, [context, body]);

  // Regenerate the in-scope lib whenever the Context pane settles. The
  // path is stable, so addExtraLib replaces the previous version atomically.
  const inScopeLib = useMemo(
    () => generateInScopeLib(debouncedContext),
    [debouncedContext],
  );

  // Parse the debounced body into a chip-AST whenever the body settles.
  // The chip view consumes this directly — it stays in sync with the
  // Monaco-backed source on a 200ms cadence (same as the compile pass).
  // When the body is empty or whitespace-only we skip the parse entirely
  // (`chipAst === null`) and render an `EmptyBodyChipsPlaceholder` in
  // place of the chip strip — avoids both an unnecessary `tsToChipAst`
  // call AND the visual oddness of a strip containing a single
  // placeholder unknown chip.
  const chipAst: ChipNode | null = useMemo(
    () => (debouncedBody.trim() === "" ? null : tsToChipAst(debouncedBody)),
    [debouncedBody],
  );

  // Detect the "typed statements into an expression slot" case so we can show
  // ONE targeted message + a "Wrap in IIFE" affordance, instead of the cascade
  // of compile errors a bare `switch` / `const` / `return` would otherwise
  // produce. Computed off the debounced body (same cadence as the compile).
  const statementGuidance: StatementGuidance | null = useMemo(
    () => detectStatementGuidance(debouncedBody),
    [debouncedBody],
  );

  const handleWrapInIife = useCallback(() => {
    setBody((current) => wrapInIife(current));
  }, []);

  // Synthesize + compile + analyze. The pure-logic path is independent of
  // the editor state — only `debouncedContext / Body` flow in.
  const {
    celResult,
    tree,
    contextDiagnostics,
    bodyDiagnostics,
    destructuredKeys,
    explanation,
  } = useMemo(() => {
    const zone = synthesizeZone({
      context: debouncedContext,
      body: debouncedBody,
    });

    const c = compile(zone.source);
    const a = analyze(zone.source);

    let explanation: ExplanationResult | null = null;
    try {
      explanation = explainSource(zone.source)[0] ?? null;
    } catch (err) {
      console.error("explain failed", err);
    }
    const firstZone = c.zones[0];

    // Map compiler diagnostics back to the user-facing panes. A diag
    // whose range falls inside the body region maps to the Body editor;
    // a diag whose range falls inside the Context region (the
    // `contextBlock` we splice verbatim) maps to the Context editor;
    // everything else (synthesizer-wrapper issues) is silently dropped
    // because the user can't directly fix it.
    const bodyDiags: Diagnostic[] = [];
    const ctxDiags: Diagnostic[] = [];
    const contextStart =
      `import { expr } from "@mike-north/celscript-core";\n\n`.length;
    const contextEnd = contextStart + debouncedContext.trim().length;

    for (const d of c.diagnostics) {
      if (d.severity === "info") continue;
      const mapped = mapRangeToBody(d.range, zone.bodyMapping);
      if (mapped) {
        bodyDiags.push({ ...d, range: mapped });
        continue;
      }
      if (
        debouncedContext.trim() !== "" &&
        d.range.start >= contextStart &&
        d.range.end <= contextEnd
      ) {
        ctxDiags.push({
          ...d,
          range: {
            start: d.range.start - contextStart,
            end: d.range.end - contextStart,
          },
        });
      }
      // Anything else (e.g. wrapper-level INVALID_ZONE_SHAPE) is dropped —
      // the synthesizer's wrapper is always well-formed, so wrapper-level
      // diagnostics indicate an internal bug, not author error.
    }

    return {
      celResult: firstZone?.cel ?? null,
      tree: a.tree,
      bodyDiagnostics: bodyDiags,
      contextDiagnostics: ctxDiags,
      destructuredKeys: zone.destructuredKeys,
      explanation,
    };
  }, [debouncedContext, debouncedBody]);

  const isBlocked = celResult === null;
  const monacoTheme = getMonacoThemeName(themeKey);

  // useMonaco() resolves once @monaco-editor/react has loaded the Monaco
  // runtime. It returns null on first render (SSR / before the dynamic import
  // completes). We use it to read model markers at click time.
  const monaco = useMonaco();
  const [reportCopied, setReportCopied] = useState(false);

  const handleCopyReport = useCallback(() => {
    // Collect Monaco "typescript" owner markers from both editor panes at the
    // moment the button is clicked (not debounced — we want the live state).
    const editorMarkers: EditorMarker[] = [];
    if (monaco) {
      for (const raw of monaco.editor.getModelMarkers({ owner: "typescript" })) {
        const uri = raw.resource.toString();
        const pane: "context" | "body" | null = uri.includes(
          "/playground-context.ts",
        )
          ? "context"
          : uri.includes("/playground-body.ts")
            ? "body"
            : null;
        if (pane === null) continue;
        editorMarkers.push({
          pane,
          severity: severityLabel(raw.severity),
          code:
            raw.code === undefined
              ? undefined
              : typeof raw.code === "string"
                ? raw.code
                : raw.code.value,
          message: raw.message,
          startLineNumber: raw.startLineNumber,
          startColumn: raw.startColumn,
        });
      }
    }

    // Tag each diagnostic with its pane for the report.
    const panedDiagnostics: PanedDiagnostic[] = [
      ...contextDiagnostics.map((d): PanedDiagnostic => ({ ...d, pane: "context" })),
      ...bodyDiagnostics.map((d): PanedDiagnostic => ({ ...d, pane: "body" })),
    ];

    // Live (non-debounced) pane state: the report must match what the user
    // SEES at click time. The CEL/diagnostics derive from the debounced
    // compile — when the user clicks mid-debounce they may trail the text
    // by a beat, but the text itself must never be stale.
    const markdown = buildAgentReport({
      compilerVersion: COMPILER_VERSION,
      context,
      body,
      cel: celResult,
      celDiagnostics: panedDiagnostics,
      editorMarkers,
    });

    void navigator.clipboard.writeText(markdown).then(() => {
      setReportCopied(true);
      setTimeout(() => {
        setReportCopied(false);
      }, 1500);
    });
  }, [monaco, contextDiagnostics, bodyDiagnostics, context, body, celResult]);

  const handleLoadTemplate = (template: Template): void => {
    setContext(template.context);
    setBody(template.body);
  };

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
          Define a Context type, then write a TypeScript expression against
          it. The compiled CEL appears below.
        </p>
      </header>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 16,
          flexWrap: "wrap",
        }}
      >
        <TemplatePicker onLoad={handleLoadTemplate} />
        <CodeChipsToggle value={view} onChange={setView} />
        <ThemePicker value={themeKey} onChange={setThemeKey} />
        <button
          type="button"
          onClick={handleCopyReport}
          title="Copy a Markdown bug-report bundle to the clipboard — paste it to an AI agent to reproduce what you see."
          style={{
            padding: "4px 10px",
            borderRadius: 6,
            border: `1px solid ${PANEL_PALETTE.buttonBorder}`,
            background: PANEL_PALETTE.buttonBg,
            color: PANEL_PALETTE.buttonText,
            fontSize: 12,
            cursor: "pointer",
          }}
        >
          {reportCopied ? "Copied ✓" : "Copy report"}
        </button>
      </div>

      <Panel
        title="Context (TypeScript)"
        subtitle={
          destructuredKeys.length > 0
            ? "Top-level fields are destructured into scope in the body below"
            : "No top-level keys detected — define a `type Context = { … }` for in-scope bindings"
        }
        autoHeight
        transitionHeight={false}
      >
        <Editor
          value={context}
          onChange={setContext}
          diagnostics={contextDiagnostics}
          theme={monacoTheme}
          modelPath="file:///playground-context.ts"
          minHeight={120}
        />
      </Panel>

      <Panel
        title={view === "chips" ? "Body — chip view (live)" : "Body — expression"}
        subtitle={bodySubtitle(view, destructuredKeys)}
        autoHeight
        transitionHeight={false}
      >
        {view === "chips" ? (
          <div style={{ padding: "12px" }}>
            {chipAst === null ? (
              <EmptyBodyChipsPlaceholder />
            ) : (
              <FormulaBar ast={chipAst} label="celscript expression · read-only" />
            )}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column" }}>
            <Editor
              value={body}
              onChange={setBody}
              diagnostics={bodyDiagnostics}
              theme={monacoTheme}
              modelPath="file:///playground-body.ts"
              extraLibs={[
                { path: inScopeLib.path, content: inScopeLib.text },
                { path: BUILTINS_LIB.path, content: BUILTINS_LIB.text },
              ]}
            />
            {statementGuidance && (
              <StatementGuidanceBanner
                guidance={statementGuidance}
                onWrap={handleWrapInIife}
              />
            )}
            <StatusBar
              diagnostics={[...bodyDiagnostics, ...contextDiagnostics]}
            />
          </div>
        )}
      </Panel>

      <Panel title="Compiled CEL (read-only)" autoHeight blocked={isBlocked}>
        <CelOutput cel={celResult} blocked={isBlocked} theme={monacoTheme} />
      </Panel>
      <Panel
        title="Decision tree (outer branching)"
        autoHeight={isBlocked}
        blocked={isBlocked}
        style={isBlocked ? undefined : { height: TREE_PANEL_HEIGHT }}
      >
        <DecisionTree tree={tree} blocked={isBlocked} />
      </Panel>
      <Panel title="Explanation" autoHeight blocked={isBlocked}>
        <Explanation result={explanation} blocked={isBlocked} />
      </Panel>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Code / Chips toggle
// ---------------------------------------------------------------------------

interface CodeChipsToggleProps {
  value: ChipView;
  onChange: (next: ChipView) => void;
}

/**
 * Toggle between the Monaco code editor and the read-only chip view.
 */
function CodeChipsToggle({
  value,
  onChange,
}: CodeChipsToggleProps): React.JSX.Element {
  return (
    <div
      role="radiogroup"
      aria-label="Body view"
      data-testid="code-chips-toggle"
      style={{
        display: "inline-flex",
        border: "1px solid var(--btn-border)",
        borderRadius: 6,
        overflow: "hidden",
        fontSize: 12,
      }}
    >
      <ModeOption
        active={value === "code"}
        onClick={() => {
          onChange("code");
        }}
        label="Code"
        title="Monaco code editor — write TypeScript directly."
      />
      <ModeOption
        active={value === "chips"}
        onClick={() => {
          onChange("chips");
        }}
        label="Chips"
        title="Chip view — read-only chip-based rendering of the expression."
      />
    </div>
  );
}

function ModeOption({
  active,
  onClick,
  label,
  title,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  title: string;
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      title={title}
      style={{
        background: active ? "var(--btn-bg-active, #1f4f88)" : "var(--btn-bg)",
        color: active ? "var(--btn-text-active, #ffffff)" : "var(--btn-text)",
        border: "none",
        padding: "4px 10px",
        cursor: "pointer",
        fontSize: 12,
        fontWeight: active ? 600 : 400,
      }}
    >
      {label}
    </button>
  );
}

interface PanelProps {
  title: string;
  /** Secondary line shown under the title — used for in-scope chips, mode
   *  hints, etc. */
  subtitle?: string;
  children: React.ReactNode;
  autoHeight?: boolean;
  /** Animate height changes (default true). */
  transitionHeight?: boolean;
  blocked?: boolean;
  style?: CSSProperties;
}

function Panel({
  title,
  subtitle,
  children,
  autoHeight = false,
  transitionHeight = true,
  blocked = false,
  style,
}: PanelProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [measuredHeight, setMeasuredHeight] = useState<number | undefined>(
    undefined,
  );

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
          display: "flex",
          flexDirection: "column",
          gap: 2,
        }}
      >
        <span>{title}</span>
        {subtitle && (
          <span
            style={{
              fontSize: 11,
              textTransform: "none",
              letterSpacing: 0,
              opacity: 0.75,
            }}
          >
            {subtitle}
          </span>
        )}
      </div>
      <div
        style={{
          flex: autoHeight ? "none" : 1,
          minHeight: 0,
          position: "relative",
          height: autoHeight ? measuredHeight : undefined,
          overflow: autoHeight ? "hidden" : undefined,
          transition:
            autoHeight && transitionHeight
              ? "height 240ms cubic-bezier(0.2, 0.8, 0.2, 1)"
              : undefined,
        }}
      >
        {autoHeight ? <div ref={contentRef}>{children}</div> : children}
      </div>
    </div>
  );
}

/**
 * Placeholder shown in the chip pane when the body is empty (or all
 * whitespace). Avoids handing `tsToChipAst` an empty string and rendering
 * a bare "no content" unknown chip.
 */
function EmptyBodyChipsPlaceholder(): React.JSX.Element {
  return (
    <div
      style={{
        padding: "16px 20px",
        border: "1px dashed var(--panel-border, #2a3142)",
        borderRadius: 6,
        color: "var(--panel-header-text, #9aa4b2)",
        fontSize: 13,
        fontStyle: "italic",
      }}
    >
      Type a body in the Code view to see chips here.
    </div>
  );
}

interface StatementGuidanceBannerProps {
  guidance: StatementGuidance;
  onWrap: () => void;
}

/**
 * Targeted banner shown when the body parses as statements rather than an
 * expression. Replaces the cascade of compile errors a bare `switch` /
 * `const` / `return` would produce with ONE message and a one-click
 * "Wrap in IIFE" affordance that losslessly rewrites the body.
 */
function StatementGuidanceBanner({
  guidance,
  onWrap,
}: StatementGuidanceBannerProps): React.JSX.Element {
  return (
    <div
      role="status"
      data-testid="statement-guidance"
      style={{
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "8px 12px",
        borderTop: "1px solid var(--panel-border, #2a3142)",
        background: "var(--panel-header-bg, #2a2410)",
        fontSize: 12,
        color: "#f9e2af",
      }}
    >
      <span aria-hidden style={{ flexShrink: 0, fontWeight: 700 }}>
        ⚠
      </span>
      <span style={{ flex: 1 }}>{guidance.message}</span>
      <button
        type="button"
        onClick={onWrap}
        title="Rewrite the body as (() => { … })() — lossless; the compiler lowers it identically to a block body."
        style={{
          flexShrink: 0,
          padding: "4px 10px",
          borderRadius: 6,
          border: "1px solid var(--btn-border)",
          background: "var(--btn-bg-active, #1f4f88)",
          color: "var(--btn-text-active, #ffffff)",
          fontSize: 12,
          fontWeight: 600,
          cursor: "pointer",
        }}
      >
        Wrap in IIFE
      </button>
    </div>
  );
}

/**
 * Map a Monaco `MarkerSeverity` integer to the label used in the report.
 * Monaco uses a numeric enum: Error=8, Warning=4, Info=2, Hint=1.
 */
function severityLabel(severity: number): string {
  // MarkerSeverity numeric values from the Monaco API.
  if (severity === 8) return "error";
  if (severity === 4) return "warning";
  if (severity === 2) return "info";
  return "hint";
}

export type { Diagnostic, DecisionNode, ExplanationResult };
