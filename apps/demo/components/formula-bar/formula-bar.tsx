"use client";

/**
 * FormulaBar — top-level chip-view component.
 *
 * Accepts a `ChipNode` AST, calls `flattenForRender()` to produce the linear
 * token stream, and renders a row of chips. Manages selection, active-group
 * hover state, and tooltip state internally.
 *
 * PR 3 additions over PR 2:
 *  - `useTooltip` hook — shows a floating tooltip on chip hover.
 *  - `<Tooltip>` — floating tooltip rendered directly in this component.
 *  - `<Inspector>` — two-panel inspector below the chip strip.
 *
 * No Monaco sync, no body-text regeneration — those come in PR 8.
 *
 * Used in Playground when `view === "chips"`.
 */

import { useMemo, useState } from "react";
import { type ChipNode, flattenForRender } from "@mike-north/celscript-chip-ast";
import { Chip } from "./chip";
import { Tooltip, useTooltip } from "./tooltip";
import { Inspector } from "./inspector";
import "./formula-bar.css";
import "./chips-tokens.css";

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface FormulaBarProps {
  /** The chip-AST to render. */
  ast: ChipNode;
  /**
   * Optional label shown in the header. Defaults to "celscript · read-only".
   */
  label?: string;
}

// ---------------------------------------------------------------------------
// Legend swatches
// ---------------------------------------------------------------------------

interface SwatchDef {
  label: string;
  color: string;
}

const LEGEND_SWATCHES: SwatchDef[] = [
  { label: "ctx", color: "var(--chip-ctx-bg)" },
  { label: "binding", color: "var(--chip-binding-bg)" },
  { label: "member", color: "var(--chip-member-bg)" },
  { label: "method", color: "var(--chip-method-bg)" },
  { label: "macro", color: "var(--chip-macro-bg)" },
  { label: "string", color: "var(--chip-string-bg)" },
  { label: "number", color: "var(--chip-number-bg)" },
  { label: "bool/null", color: "var(--chip-bool-bg)" },
];

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Renders a chip-AST as a read-only row of colored chips with tooltip,
 * selection, and an inspector panel.
 *
 * Selection state (which chip is "focused") and active-group hover state are
 * managed here. Neither escapes to the parent — wiring to Monaco and body text
 * is deferred to PR 8.
 */
export function FormulaBar({
  ast,
  label = "celscript · read-only",
}: FormulaBarProps): React.JSX.Element {
  const tokens = useMemo(() => flattenForRender(ast), [ast]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  const { tip, show, hide } = useTooltip();

  const handleSelect = (id: string): void => {
    setSelectedId((prev) => (prev === id ? null : id));
  };

  const handleHoverGroup = (groupId: string | null): void => {
    setActiveGroup(groupId);
  };

  return (
    <div className="formula-bar-root">
      <div className="fb-bar">
        {/* Header strip */}
        <div className="fb-head" aria-label="Formula bar header">
          <span className="fb-fx" aria-hidden="true">
            ƒ
          </span>
          <span className="fb-lang" aria-label="Language">
            CELscript
          </span>
          <span className="fb-label">{label}</span>
          <span className="fb-badge" aria-label="View mode">
            chip view
          </span>
        </div>

        {/* Chip formula row */}
        <div className="fb-body">
          <div
            className="fb-formula"
            role="list"
            aria-label="Formula chips"
            onMouseLeave={() => {
              setActiveGroup(null);
            }}
          >
            {tokens.map((tok) => (
              <div key={tok.id} role="listitem">
                <Chip
                  tok={tok}
                  selected={tok.id === selectedId}
                  activeGroup={activeGroup}
                  onSelect={handleSelect}
                  onHoverGroup={handleHoverGroup}
                  onMouseEnter={show}
                  onMouseLeave={hide}
                />
              </div>
            ))}
          </div>
        </div>

        {/* Legend */}
        <div className="fb-legend" aria-label="Token type legend">
          {LEGEND_SWATCHES.map((s) => (
            <span key={s.label} className="fb-legend-swatch">
              <span
                className="fb-legend-dot"
                style={{ background: s.color }}
                aria-hidden="true"
              />
              {s.label}
            </span>
          ))}
        </div>
      </div>

      {/* Floating tooltip — outside the chip strip so it escapes overflow clips */}
      <Tooltip tip={tip} />

      {/* Inspector panel — below the chip bar */}
      <Inspector
        tokens={tokens}
        selectedId={selectedId}
        ast={ast}
        onSelect={handleSelect}
      />
    </div>
  );
}
