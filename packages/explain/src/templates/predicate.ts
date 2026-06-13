/**
 * Template builder for predicate clauses (startsWith, endsWith, contains,
 * matches, Array.isArray, typeof narrowing).
 * Stub — implementation is a future task.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Template catalog — predicate
 */
import type ts from "typescript";
import type { ClauseNode } from "../types.js";
import type { WalkContext } from "../walk-context.js";

/**
 * Returns a PredicateClause for supported predicate constructs,
 * or `null` if the node does not match.
 *
 * @returns `null` — not yet implemented.
 */
export function tryBuildPredicate(_node: ts.Expression, _ctx: WalkContext): ClauseNode | null {
  return null;
}
