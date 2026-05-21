/**
 * Public exports for the formula-bar chip-view component.
 *
 * The surface exposed here is intentionally narrow for PR 2:
 * - `FormulaBar` — top-level chip-view component (read-only).
 * - `Chip` — single chip renderer (consumed by FormulaBar; re-exported for
 *   test convenience).
 * - `FormulaBarProps` / `ChipProps` — prop types for the above.
 *
 * Inspector, Tooltip, Typeahead, and EXPLAIN map come in PR 3.
 */

export { FormulaBar } from "./formula-bar";
export type { FormulaBarProps } from "./formula-bar";
export { Chip } from "./chip";
export type { ChipProps } from "./chip";
