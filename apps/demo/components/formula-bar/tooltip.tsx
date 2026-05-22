"use client";

/**
 * Floating Tooltip component for chip hover.
 *
 * Ported from `~/Downloads/Formula editor/editor.jsx` (lines ~87–101,
 * the `Tooltip` component and the `useTooltip` hook), adapted to TypeScript
 * + the typed `RenderToken` and `Explanation` shapes.
 *
 * The tooltip is absolutely positioned relative to the viewport (via
 * `position: fixed`) so it escapes any `overflow: hidden` container. It is
 * rendered directly in the `FormulaBar` — no React portal needed because the
 * demo's CSS does not clip the formula-bar-root container.
 *
 * Styling is in `formula-bar.css` under the `.fb-tooltip` ruleset.
 */

import { type ReactNode, useCallback, useState } from "react";
import type { RenderToken } from "@mike-north/celscript-chip-ast";
import { describeToken, type DescribeOptions, type Explanation } from "./explain";

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export interface TooltipState {
  /** Viewport X center of the anchor chip. */
  readonly x: number;
  /** Viewport Y of the bottom edge of the anchor chip (tooltip appears below). */
  readonly y: number;
  /** The token being hovered. */
  readonly tok: RenderToken;
  /** The explanation entry for this token. */
  readonly info: Explanation;
}

export interface UseTooltipResult {
  readonly tip: TooltipState | null;
  /**
   * Call on chip `onMouseEnter`. Computes the anchor position from the
   * event's `currentTarget` bounding rect and sets the tooltip state.
   */
  readonly show: (e: React.MouseEvent, tok: RenderToken, opts?: DescribeOptions) => void;
  /** Call on chip `onMouseLeave`. Clears the tooltip. */
  readonly hide: () => void;
}

/**
 * Manages tooltip state for the chip strip.
 *
 * Show/hide are stable callbacks (wrapped in `useCallback`) so they don't
 * force re-renders of the chip list when the tooltip state is unchanged.
 */
export function useTooltip(): UseTooltipResult {
  const [tip, setTip] = useState<TooltipState | null>(null);

  const show = useCallback(
    (e: React.MouseEvent, tok: RenderToken, opts: DescribeOptions = {}): void => {
      const info = describeToken(tok.kind, { opKind: tok.opKind, ...opts });
      if (info === null) return; // `punct` and other no-tooltip kinds
      const r = e.currentTarget.getBoundingClientRect();
      setTip({
        x: r.left + r.width / 2,
        y: r.bottom + 8,
        tok,
        info,
      });
    },
    [],
  );

  const hide = useCallback((): void => {
    setTip(null);
  }, []);

  return { tip, show, hide };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface TooltipProps {
  /** The current tooltip state, or `null` when no tooltip should be shown. */
  tip: TooltipState | null;
}

/**
 * Renders a floating chip tooltip anchored below the hovered chip.
 *
 * The tooltip is a fixed-position element that does not participate in layout.
 * It shows the chip's `kind` category, the EXPLAIN `title`, the EXPLAIN `body`,
 * and optionally a "Lowers to …" CEL hint. Error chips also show the error
 * message in red.
 *
 * Accessibility: the div carries `role="tooltip"` so screen readers can
 * associate it with the hovered chip (the chip itself should carry
 * `aria-describedby` pointing at this element's id, but that wiring is
 * deferred to PR 8 when the chip is editable and keyboard-focused).
 */
export function Tooltip({ tip }: TooltipProps): ReactNode {
  if (tip === null) return null;
  const { x, y, info, tok } = tip;
  return (
    <div
      className={`fb-tooltip fb-tooltip-show${tok.kind === "error" ? " fb-tooltip-err" : ""}`}
      role="tooltip"
      style={{ left: x, top: y, transform: "translate(-50%, 0)" }}
    >
      <div className="fb-tt-kind">{info.kind}</div>
      <div>
        <span className="fb-tt-mono">{info.title}</span>
        {" — "}
        {info.body}
      </div>
      {info.cel !== undefined ? (
        <div className="fb-tt-hint">
          {"Lowers to "}
          <span className="fb-tt-mono">{info.cel}</span>
        </div>
      ) : null}
      {tok.error !== undefined ? (
        <div className="fb-tt-hint fb-tt-err-msg">{tok.error}</div>
      ) : null}
    </div>
  );
}
