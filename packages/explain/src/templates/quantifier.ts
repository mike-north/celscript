/**
 * Template builder for quantifier clauses (.some, .every, for-of macro lift,
 * Object.keys(M).some/every).
 * Stub — implementation is a future task.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Template catalog — quantifier
 */
import type ts from "typescript";
import type { ClauseNode } from "../types.js";
import type { WalkContext } from "../walk-context.js";

/**
 * Returns a QuantifierClause for supported quantifier constructs,
 * or `null` if the node does not match.
 *
 * @returns `null` — not yet implemented.
 */
export function tryBuildQuantifier(_node: ts.Expression, _ctx: WalkContext): ClauseNode | null {
  return null;
}
