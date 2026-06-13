/**
 * Template builder for comparison clauses (===, !==, <, <=, >, >=).
 * Stub — implementation is a future task.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Template catalog — comparison
 */
import type ts from "typescript";
import type { ClauseNode } from "../types.js";
import type { WalkContext } from "../walk-context.js";

/**
 * Returns a ComparisonClause for `===`, `!==`, `<`, `<=`, `>`, `>=`
 * binary expressions, or `null` if the node does not match.
 *
 * @returns `null` — not yet implemented.
 */
export function tryBuildComparison(_node: ts.Expression, _ctx: WalkContext): ClauseNode | null {
  return null;
}
