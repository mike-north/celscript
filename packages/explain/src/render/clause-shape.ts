/**
 * Shared helpers for inspecting the "shape" of a leaf ClauseNode used by both
 * the sentence and outline renderers.
 *
 * Extracted to avoid copy-paste between renderers (which had already drifted).
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 */

import type { ClauseNode, PhraseNode, QuantifierClause } from "../types.js";
import type { InlineRun } from "./render-tree.js";
import { text } from "./templates.js";

// ---------------------------------------------------------------------------
// Leaf detection
// ---------------------------------------------------------------------------

/**
 * Returns true when the clause renders as a single fusable block.
 *
 * Leaf kinds are those with a single-line template:
 * comparison, membership, predicate, booleanField, opaque.
 * A quantifier is also considered a leaf when its body is itself a leaf
 * whose primary subject is a bare `ItemRefPhrase` (enabling fused rendering).
 */
export function isLeafClause(node: ClauseNode): boolean {
  switch (node.kind) {
    case "comparison":
    case "membership":
    case "predicate":
    case "booleanField":
    case "opaque":
      return true;
    case "quantifier":
      // A quantifier with a fusable leaf body counts as a leaf
      return isLeafClause(node.body) && bodySubjectIsBareItemRef(node, node.body);
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Subject extraction
// ---------------------------------------------------------------------------

/**
 * Returns the "primary subject" phrase of a leaf clause, or null when the
 * clause kind has no single subject slot.
 */
export function getClauseSubject(node: ClauseNode): PhraseNode | null {
  switch (node.kind) {
    case "comparison":
      return node.left;
    case "membership":
      return node.subject;
    case "predicate":
      return node.subject;
    case "booleanField":
      return node.field;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Bare ItemRef check
// ---------------------------------------------------------------------------

/**
 * Returns true if the body clause's primary subject phrase is a bare
 * `ItemRefPhrase` referencing the quantifier's `itemName`.
 *
 * Note: the function name was previously `bodySubjectIsBarItemRef` (typo);
 * the correct spelling is `bodySubjectIsBareItemRef`.
 */
export function bodySubjectIsBareItemRef(quantifier: QuantifierClause, body: ClauseNode): boolean {
  const subject = getClauseSubject(body);
  if (subject === null) return false;
  if (subject.kind !== "itemRef") return false;
  return subject.name === quantifier.itemName;
}

// ---------------------------------------------------------------------------
// Subject elision
// ---------------------------------------------------------------------------

/**
 * Given the rendered runs for a leaf body clause, strips the leading runs
 * that correspond to the bare `ItemRefPhrase` subject ("it") so that the
 * fused quantifier sentence reads naturally.
 *
 * Example: runs = [text("it"), text(" is "), code('"reader"')]
 *   → [text("is "), code('"reader"')]
 *
 * Returns the original `runs` unchanged when the clause subject is not an
 * `ItemRefPhrase` (safe no-op for non-fusable bodies).
 */
export function elideItemRefSubject(
  body: ClauseNode,
  runs: readonly InlineRun[]
): readonly InlineRun[] {
  const subject = getClauseSubject(body);
  if (subject?.kind !== "itemRef") return runs;

  // The itemRef phrase always renders as [text("it")].
  const subjectRender = [text("it")];

  // Strip each run that matches the subject render prefix.
  let idx = 0;
  for (const sRun of subjectRender) {
    const current = runs[idx];
    if (idx < runs.length && current?.text === sRun.text && current.style === sRun.style) {
      idx++;
    }
  }

  // Strip a leading space in the next run so the remainder reads naturally.
  const remaining = runs.slice(idx);
  const first = remaining[0];
  if (first?.style === "text" && first.text.startsWith(" ")) {
    return [{ style: "text", text: first.text.slice(1) }, ...remaining.slice(1)];
  }
  return remaining;
}
