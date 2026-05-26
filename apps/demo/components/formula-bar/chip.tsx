"use client";

/**
 * Single chip render component.
 *
 * Accepts a `RenderToken` from `flattenForRender` and renders it as a
 * `<button>` with appropriate CSS classes and data attributes. Supports
 * group-hover highlighting (in-group / out-of-group / active-anchor) and
 * selection state.
 *
 * This component is intentionally read-only in PR 2. Click handling sets
 * selection state only — no Monaco sync, no text editing. Bidirectional
 * editing ships in PR 8.
 */

import type { RenderToken } from "@mike-north/celscript-chip-ast";

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface ChipProps {
  /** The token to render. */
  tok: RenderToken;
  /** Whether this chip is currently selected (shows accent ring). */
  selected: boolean;
  /**
   * The group id that is currently being hovered/activated. When set, chips
   * whose groupIds do NOT contain this id are dimmed (out-of-group), while
   * the token with groupId === activeGroup gets the active-anchor highlight.
   */
  activeGroup: string | null;
  /** Called with the token id when the user clicks this chip. */
  onSelect: (nodeId: string) => void;
  /**
   * Called with the group id to activate (or null to clear). Fired on
   * mouse enter / leave. The parent owns the activeGroup state.
   */
  onHoverGroup: (groupId: string | null) => void;
  /**
   * Optional callback fired on mouse enter. Used by the parent to show a
   * tooltip for this token. Receives the mouse event and the token.
   */
  onMouseEnter?: (e: React.MouseEvent, tok: RenderToken) => void;
  /**
   * Optional callback fired on mouse leave. Used by the parent to hide the
   * tooltip.
   */
  onMouseLeave?: () => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Compute the CSS class string for a chip token.
 *
 * The original flatten.jsx used the same group-membership logic; this version
 * is typed against `RenderToken` and replaces the untyped `tok.groupIds`
 * array check with the explicit fields from the typed surface.
 */
function chipClasses(
  tok: RenderToken,
  // Selection state renders via `data-selected` / `aria-pressed` on the
  // element (the accent ring is painted off the data attribute), not via
  // a class. The parameter is kept for symmetry with the call site; the
  // `_` prefix satisfies `noUnusedParameters`.
  _selected: boolean,
  activeGroup: string | null,
): string {
  const inActiveGroup =
    activeGroup !== null && tok.groupIds.includes(activeGroup);
  const isActiveAnchor = activeGroup !== null && tok.groupId === activeGroup;
  const outOfGroup =
    activeGroup !== null &&
    !inActiveGroup &&
    tok.groupId !== activeGroup;

  return [
    "chip",
    `kind-${tok.kind}`,
    inActiveGroup ? "in-active-group" : "",
    isActiveAnchor ? "active-anchor" : "",
    outOfGroup ? "out-of-group" : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Build a human-readable aria-label for the chip — used for accessibility
 * and asserted in tests.
 */
function chipAriaLabel(tok: RenderToken): string {
  switch (tok.kind) {
    case "ctx":
      return "context reference ctx";
    case "binding":
      return `context binding ${tok.text}`;
    case "ident":
      return `identifier ${tok.text}`;
    case "memberSeg":
      return `member access ${tok.text}`;
    case "method":
      return `method ${tok.text}`;
    case "arrayMacro":
      return `array macro ${tok.text}`;
    case "builtin":
      return `builtin ${tok.text}`;
    case "param":
      return `parameter ${tok.text}`;
    case "string":
      return `string literal ${tok.text}`;
    case "number":
      return `number literal ${tok.text}`;
    case "bool":
      return `boolean literal ${tok.text}`;
    case "null":
      return "null literal";
    case "template":
      return `template literal ${tok.text}`;
    case "op":
      return `operator ${tok.text}`;
    case "unary":
      return `unary operator ${tok.text}`;
    case "arrow":
      return "arrow function";
    case "paren":
      return tok.paren === "open" ? "open parenthesis" : "close parenthesis";
    case "punct":
      return tok.text === "," ? "comma separator" : `punctuation ${tok.text}`;
    case "keyword":
      return `keyword ${tok.text}`;
    case "placeholder":
      return `collapsed construct ${tok.text}`;
    case "indexSeg":
      return "index access";
    case "error":
      return `error token ${tok.text}`;
    default:
      return tok.text;
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Renders a single chip from the flattened render-token stream.
 *
 * The `<button>` element keeps chips keyboard-reachable by default. Full
 * keyboard navigation (ArrowLeft/Right, Home/End) ships in PR 8.
 */
export function Chip({
  tok,
  selected,
  activeGroup,
  onSelect,
  onHoverGroup,
  onMouseEnter,
  onMouseLeave: onMouseLeaveProp,
}: ChipProps): React.JSX.Element {
  // Newline punct tokens get a special block treatment so they force a
  // visual line break in the flex formula row.
  if (tok.kind === "punct" && tok.text === "\n") {
    return (
      <span
        className="chip kind-punct"
        data-newline="true"
        aria-hidden="true"
      />
    );
  }

  const classes = chipClasses(tok, selected, activeGroup);

  const handleMouseEnter = (e: React.MouseEvent): void => {
    if (tok.groupId !== undefined) {
      onHoverGroup(tok.groupId);
    }
    onMouseEnter?.(e, tok);
  };

  const handleMouseLeave = (): void => {
    onHoverGroup(null);
    onMouseLeaveProp?.();
  };

  const handleClick = (): void => {
    // Don't steal selection when the user is dragging text over chips.
    const sel = typeof window !== "undefined" ? window.getSelection() : null;
    if (sel !== null && !sel.isCollapsed && sel.toString().length > 0) return;
    onSelect(tok.id);
  };

  return (
    <button
      type="button"
      className={classes}
      data-token-id={tok.id}
      data-selected={selected ? "true" : "false"}
      data-role={tok.role}
      data-paren={tok.paren}
      data-owner-kind={tok.ownerKind}
      data-depth={tok.depth}
      data-op-kind={tok.opKind}
      data-optional={tok.optional === true ? "true" : undefined}
      aria-label={chipAriaLabel(tok)}
      aria-pressed={selected}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onClick={handleClick}
    >
      {tok.connector !== undefined ? (
        <span className="chip-conn">{tok.connector}</span>
      ) : null}
      <span className="chip-name">{tok.text}</span>
    </button>
  );
}
