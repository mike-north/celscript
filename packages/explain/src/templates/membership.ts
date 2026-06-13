/**
 * Template builder for membership clauses (.includes, in, has() lift,
 * Object.keys(M).includes).
 * Stub — implementation is a future task.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Template catalog — membership
 */
import type ts from "typescript";
import type { ClauseNode } from "../types.js";
import type { WalkContext } from "../walk-context.js";

/**
 * Returns a MembershipClause for supported membership constructs,
 * or `null` if the node does not match.
 *
 * @returns `null` — not yet implemented.
 */
export function tryBuildMembership(_node: ts.Expression, _ctx: WalkContext): ClauseNode | null {
  return null;
}
