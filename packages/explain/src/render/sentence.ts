/**
 * renderSentence — collapses a ClauseNode tree to a single string fragment, or null.
 *
 * String flattening convention (NORMATIVE):
 *   - code runs → wrapped in backticks
 *   - emphasis/text → plain text
 *
 * Returns a lowercase sentence fragment (no trailing period, no capitalization), or null
 * when the tree is too deep or contains constructs that cannot collapse.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md §Renderers
 */

import type { ClauseNode, QuantifierClause } from "../types.js";
import type { InlineRun } from "./render-tree.js";
import { bodySubjectIsBareItemRef, elideItemRefSubject, isLeafClause } from "./clause-shape.js";
import { quantifierFusedRuns, renderClauseRuns } from "./templates.js";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Attempts to render a ClauseNode tree as a single sentence fragment string.
 * Returns null when the tree is too deep or contains non-collapsible constructs.
 */
export function renderSentence(root: ClauseNode): string | null {
  const result = collapseNode(root);
  return result;
}

// ---------------------------------------------------------------------------
// Tagged collapse result
// ---------------------------------------------------------------------------

/**
 * A collapsed fragment tagged with whether it originated from a plain leaf
 * (direct clause text) or a scope-word group ("both A and B", "either A or B", etc.).
 *
 * This distinction drives the outer joining rule:
 * - ALL plain leaves + count 2 → "both/either" scope words
 * - ANY scope-word group present, OR count 3+ → comma + conjunction
 */
type CollapseResult =
  | { readonly tag: "leaf"; readonly text: string }
  | { readonly tag: "group"; readonly text: string };

function leafResult(text: string): CollapseResult {
  return { tag: "leaf", text };
}

function groupResult(text: string): CollapseResult {
  return { tag: "group", text };
}

// ---------------------------------------------------------------------------
// Run flattening
// ---------------------------------------------------------------------------

function flattenRuns(runs: readonly InlineRun[]): string {
  return runs.map((run) => (run.style === "code" ? `\`${run.text}\`` : run.text)).join("");
}

// ---------------------------------------------------------------------------
// Core collapse logic
// ---------------------------------------------------------------------------

/**
 * Attempt to collapse a node to a string fragment.
 * Returns null on failure.
 */
function collapseNode(node: ClauseNode): string | null {
  const result = collapseNodeTagged(node);
  // Use != null (not !==) to safely guard against undefined from unrecognized runtime kinds
  return result != null ? result.text : null;
}

function collapseNodeTagged(node: ClauseNode): CollapseResult | null {
  switch (node.kind) {
    case "comparison":
    case "membership":
    case "predicate":
    case "booleanField": {
      const frag = collapseLeaf(node);
      return frag !== null ? leafResult(frag) : null;
    }
    case "opaque":
      // Opaque anywhere → null
      return null;
    case "quantifier": {
      const frag = collapseQuantifier(node);
      return frag !== null ? leafResult(frag) : null;
    }
    case "allOf":
      return collapseAllOf(node.children);
    case "anyOf":
      return collapseAnyOf(node.children);
    case "ifThenElse":
      return collapseIfThenElse(node);
    case "not":
      // not-over-compound → null for sentence
      return null;
    case "whereBinding":
      // whereBinding → null for sentence
      return null;
    default:
      // Unknown kind at runtime (e.g., future node kinds or invalid input) → never throw
      return null;
  }
}

// ---------------------------------------------------------------------------
// Leaf collapse
// ---------------------------------------------------------------------------

function collapseLeaf(node: ClauseNode): string | null {
  const runs = renderClauseRuns(node);
  if (runs === null) return null;
  return flattenRuns(runs);
}

// ---------------------------------------------------------------------------
// Quantifier collapse
// ---------------------------------------------------------------------------

function collapseQuantifier(node: QuantifierClause): string | null {
  const { body } = node;
  // Only fusable if body is a leaf with bare itemRef subject
  if (!isLeafClause(body)) return null;
  if (!bodySubjectIsBareItemRef(node, body)) return null;

  const bodyRuns = renderClauseRuns(body);
  if (bodyRuns === null) return null;

  const elided = elideItemRefSubject(body, bodyRuns);
  const fusedRuns = quantifierFusedRuns(node, elided);
  return flattenRuns(fusedRuns);
}

// ---------------------------------------------------------------------------
// allOf collapse
// ---------------------------------------------------------------------------

function collapseAllOf(children: readonly ClauseNode[]): CollapseResult | null {
  if (children.length === 0) return null;

  // Each child must be either a plain leaf or a one-level group of leaves
  const tagged: CollapseResult[] = [];
  for (const child of children) {
    const result = collapseAsLeafOrOneLevel(child);
    if (result === null) return null;
    tagged.push(result);
  }

  return groupResult(joinTagged(tagged, "allOf"));
}

// ---------------------------------------------------------------------------
// anyOf collapse
// ---------------------------------------------------------------------------

function collapseAnyOf(children: readonly ClauseNode[]): CollapseResult | null {
  if (children.length === 0) return null;

  const tagged: CollapseResult[] = [];
  for (const child of children) {
    const result = collapseAsLeafOrOneLevel(child);
    if (result === null) return null;
    tagged.push(result);
  }

  return groupResult(joinTagged(tagged, "anyOf"));
}

// ---------------------------------------------------------------------------
// ifThenElse collapse — ALL parts must be plain leaves (not compound-collapsed)
// ---------------------------------------------------------------------------

function collapseIfThenElse(node: {
  kind: "ifThenElse";
  condition: ClauseNode;
  whenTrue: ClauseNode;
  whenFalse: ClauseNode;
}): CollapseResult | null {
  // All three parts must collapse as plain leaves (no compound groups)
  const c = collapseNodeTagged(node.condition);
  const t = collapseNodeTagged(node.whenTrue);
  const f = collapseNodeTagged(node.whenFalse);
  if (c === null || t === null || f === null) return null;
  // If any part is a compound group or itself an ifThenElse, return null (too deep for sentence collapse).
  // collapseIfThenElse returns groupResult so nested ifThenElse parts are tagged "group" and rejected here.
  if (c.tag === "group" || t.tag === "group" || f.tag === "group") return null;
  return groupResult(`if ${c.text}, then ${t.text}; otherwise ${f.text}`);
}

// ---------------------------------------------------------------------------
// Joining with scope words
// ---------------------------------------------------------------------------

/**
 * Join tagged fragments with scope words.
 *
 * Rules (from spec):
 * - ALL plain leaves + count == 2 → "both A and B" / "either A or B"
 * - Otherwise (any group present, OR count 3+) → comma list + conjunction
 *   e.g. "A, and B" / "A, B, and C" for allOf
 *        "A, or B" / "A, B, or C" for anyOf
 *
 * The comma-list with 2 items uses the comma-conjunction form when mixing:
 *   "A, and either B or C"  (not "both A and either B or C")
 */
function joinTagged(tagged: CollapseResult[], operator: "allOf" | "anyOf"): string {
  if (tagged.length === 1) return tagged[0]?.text ?? "";

  const allLeaves = tagged.every((t) => t.tag === "leaf");
  const fragments = tagged.map((t) => t.text);

  if (operator === "allOf") {
    if (allLeaves && fragments.length === 2) {
      return `both ${fragments[0] ?? ""} and ${fragments[1] ?? ""}`;
    }
    if (fragments.length === 2) {
      return `${fragments[0] ?? ""}, and ${fragments[1] ?? ""}`;
    }
    // 3+: Oxford comma with "and"
    const last = fragments[fragments.length - 1] ?? "";
    const rest = fragments.slice(0, -1).join(", ");
    return `${rest}, and ${last}`;
  }

  // anyOf
  if (allLeaves && fragments.length === 2) {
    return `either ${fragments[0] ?? ""} or ${fragments[1] ?? ""}`;
  }
  if (fragments.length === 2) {
    return `${fragments[0] ?? ""}, or ${fragments[1] ?? ""}`;
  }
  // 3+: Oxford comma with "or"
  const last = fragments[fragments.length - 1] ?? "";
  const rest = fragments.slice(0, -1).join(", ");
  return `${rest}, or ${last}`;
}

/**
 * Attempt to collapse a node as either:
 *   - a plain leaf (comparison, membership, predicate, booleanField, fusable quantifier)
 *   - a one-level group of plain leaves (allOf/anyOf containing only leaves)
 *
 * Returns null if neither applies (too deep, contains opaque, etc.).
 */
function collapseAsLeafOrOneLevel(node: ClauseNode): CollapseResult | null {
  // Try as plain leaf first
  const leafFrag = collapseNodeAsLeaf(node);
  if (leafFrag !== null) return leafResult(leafFrag);

  // Try as one-level group (allOf/anyOf containing only plain leaves)
  if (node.kind === "allOf") {
    const childFragments = collapseChildrenAsLeaves(node.children);
    if (childFragments === null) return null;
    return groupResult(scopeWordJoin(childFragments, "allOf"));
  }
  if (node.kind === "anyOf") {
    const childFragments = collapseChildrenAsLeaves(node.children);
    if (childFragments === null) return null;
    return groupResult(scopeWordJoin(childFragments, "anyOf"));
  }

  return null;
}

/**
 * Try to collapse a node as a plain leaf (no compound groups).
 */
function collapseNodeAsLeaf(node: ClauseNode): string | null {
  switch (node.kind) {
    case "comparison":
    case "membership":
    case "predicate":
    case "booleanField":
      return collapseLeaf(node);
    case "quantifier":
      return collapseQuantifier(node);
    default:
      return null;
  }
}

function collapseChildrenAsLeaves(children: readonly ClauseNode[]): string[] | null {
  const frags: string[] = [];
  for (const child of children) {
    const f = collapseNodeAsLeaf(child);
    if (f === null) return null;
    frags.push(f);
  }
  return frags;
}

/**
 * Scope-word join for inner groups (one-level sub-groups).
 * Used to build the inner group's scope-word string.
 *
 * 2 items: "both A and B" / "either A or B"
 * 3+ items: "all of A, B, and C" / "any of A, B, or C"
 */
function scopeWordJoin(fragments: string[], op: "allOf" | "anyOf"): string {
  if (fragments.length === 0) return "";
  if (fragments.length === 1) return fragments[0] ?? "";

  if (op === "allOf") {
    if (fragments.length === 2) {
      return `both ${fragments[0] ?? ""} and ${fragments[1] ?? ""}`;
    }
    const last = fragments[fragments.length - 1] ?? "";
    const rest = fragments.slice(0, -1).join(", ");
    return `all of ${rest}, and ${last}`;
  }
  // anyOf
  if (fragments.length === 2) {
    return `either ${fragments[0] ?? ""} or ${fragments[1] ?? ""}`;
  }
  const last = fragments[fragments.length - 1] ?? "";
  const rest = fragments.slice(0, -1).join(", ");
  return `any of ${rest}, or ${last}`;
}
