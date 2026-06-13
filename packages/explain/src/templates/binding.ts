/**
 * Template builders for binding constructs: const-decl chains, IIFE lifts,
 * destructuring binds, and the ??/?. fallback phrase builder.
 * Stubs — implementation is a future task.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Template catalog — whereBinding
 *
 * Notes on extension points:
 * - `tryBuildBinding` receives both BLOCK bodies (for const-chain unwrapping)
 *   and IIFE call expressions (for IIFE-lift pattern).
 * - `tryBuildBindingPhrase` is the phrase-level builder for `??` / `?.`
 *   seam fusion; it is registered in phrases.ts's phraseBuilders array.
 */
import type ts from "typescript";
import type { ClauseNode, PhraseNode } from "../types.js";
import type { WalkContext } from "../walk-context.js";

/**
 * Returns a WhereBindingClause for const-decl chains, IIFE lifts, or
 * destructuring binds, or `null` if the node does not match.
 *
 * Receives both Block nodes (for `{ const x = …; return …; }` patterns)
 * and CallExpression nodes (for `((x) => body)(arg)` IIFE lifts).
 *
 * @returns `null` — not yet implemented.
 */
export function tryBuildBinding(_node: ts.Node, _ctx: WalkContext): ClauseNode | null {
  return null;
}

/**
 * Phrase-level builder for `??` / `?.` seam-fusion patterns.
 * Returns a FallbackPhrase or `null` if the node does not match.
 *
 * Registered in phrases.ts's `phraseBuilders` extension array.
 *
 * @returns `null` — not yet implemented.
 */
export function tryBuildBindingPhrase(_node: ts.Expression, _ctx: WalkContext): PhraseNode | null {
  return null;
}
