/**
 * Public exports for the formula-bar chip-view component.
 *
 * The surface exposed here:
 * - `FormulaBar` — top-level chip-view component (read-only, with tooltip +
 *   inspector as of PR 3).
 * - `Chip` — single chip renderer (consumed by FormulaBar; re-exported for
 *   test convenience).
 * - `Inspector` — two-panel inspector (Inspector + AST tree).
 * - `Tooltip` / `useTooltip` — floating tooltip for chip hover.
 * - `TreeRow` — recursive AST tree row renderer.
 * - `describeToken` / `explainedKinds` — EXPLAIN map lookup.
 * - `highlightCel` — minimal CEL syntax highlighter.
 * - Prop/option types for the above.
 *
 * Inspector, Tooltip, Typeahead, and EXPLAIN map were added in PR 3.
 */

export { FormulaBar } from "./formula-bar";
export type { FormulaBarProps } from "./formula-bar";
export { Chip } from "./chip";
export type { ChipProps } from "./chip";
export { Inspector } from "./inspector";
export type { InspectorProps } from "./inspector";
export { Tooltip, useTooltip } from "./tooltip";
export type { TooltipProps, TooltipState, UseTooltipResult } from "./tooltip";
export { TreeRow } from "./tree-row";
export type { TreeRowProps } from "./tree-row";
export { describeToken, explainedKinds } from "./explain";
export type { Explanation, DescribeOptions } from "./explain";
export { highlightCel } from "./cel-highlight";
export type { CelPart } from "./cel-highlight";
