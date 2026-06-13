/**
 * renderOutline — structured outline renderer.
 *
 * Converts a ClauseNode tree into a flat list of RenderBlocks at varying indent levels.
 * Connective nodes become header blocks with indented children; leaf nodes become single blocks.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md §Renderers
 */

import type { ClauseNode, QuantifierClause, SimplificationMarker } from "../types.js";
import type { InlineRun, RenderBlock } from "./render-tree.js";
import { bodySubjectIsBareItemRef, elideItemRefSubject, isLeafClause } from "./clause-shape.js";
import {
  buildOpaqueRuns,
  code,
  concat,
  emphasis,
  quantifierFusedRuns,
  quantifierHeaderRuns,
  renderClauseRuns,
  renderPhrase,
  text,
} from "./templates.js";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface RenderOutlineOptions {
  /** When true, append marker annotation runs to each block. Default false. */
  readonly showMarkers?: boolean;
}

/**
 * Renders a ClauseNode tree into a flat array of RenderBlocks.
 * Each block has an `indent` (0-based depth) and `runs` (styled inline text).
 */
export function renderOutline(root: ClauseNode, options: RenderOutlineOptions = {}): RenderBlock[] {
  const showMarkers = options.showMarkers === true;
  return renderNode(root, 0, showMarkers);
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function makeBlock(
  indent: number,
  runs: readonly InlineRun[],
  markers: readonly SimplificationMarker[],
  showMarkers: boolean
): RenderBlock {
  if (showMarkers && markers.length > 0) {
    const markerRuns: InlineRun[] = markers.map((m) => ({
      style: "marker" as const,
      text: ` [${m}]`,
    }));
    return { indent, runs: [...runs, ...markerRuns] };
  }
  return { indent, runs };
}

function renderNode(node: ClauseNode, indent: number, showMarkers: boolean): RenderBlock[] {
  switch (node.kind) {
    case "allOf":
      return renderAllOf(node.children, indent, showMarkers, node.simplified);
    case "anyOf":
      return renderAnyOf(node.children, indent, showMarkers, node.simplified);
    case "not":
      return renderNot(node.child, indent, showMarkers, node.simplified);
    case "ifThenElse":
      return renderIfThenElse(node, indent, showMarkers);
    case "whereBinding":
      return renderWhereBinding(node, indent, showMarkers);
    case "quantifier":
      return renderQuantifier(node, indent, showMarkers);
    default: {
      // Leaf clause (comparison, membership, predicate, booleanField, opaque)
      const runs = renderClauseRuns(node);
      const nodeSource = (node as { source?: string }).source ?? node.templateId;
      const leafRuns: readonly InlineRun[] = runs ?? buildOpaqueRuns(nodeSource);
      return [makeBlock(indent, leafRuns, node.simplified, showMarkers)];
    }
  }
}

// ---------------------------------------------------------------------------
// allOf / anyOf
// ---------------------------------------------------------------------------

function renderAllOf(
  children: readonly ClauseNode[],
  indent: number,
  showMarkers: boolean,
  markers: readonly SimplificationMarker[]
): RenderBlock[] {
  const headerRuns: readonly InlineRun[] = [emphasis("all"), text(" of these hold:")];
  const header = makeBlock(indent, headerRuns, markers, showMarkers);
  const childBlocks = children.flatMap((child) => renderNode(child, indent + 1, showMarkers));
  return [header, ...childBlocks];
}

function renderAnyOf(
  children: readonly ClauseNode[],
  indent: number,
  showMarkers: boolean,
  markers: readonly SimplificationMarker[]
): RenderBlock[] {
  const headerRuns: readonly InlineRun[] = [emphasis("any"), text(" of these hold:")];
  const header = makeBlock(indent, headerRuns, markers, showMarkers);
  const childBlocks = children.flatMap((child) => renderNode(child, indent + 1, showMarkers));
  return [header, ...childBlocks];
}

// ---------------------------------------------------------------------------
// not (compound child only)
// ---------------------------------------------------------------------------

function renderNot(
  child: ClauseNode,
  indent: number,
  showMarkers: boolean,
  markers: readonly SimplificationMarker[]
): RenderBlock[] {
  const headerRuns: readonly InlineRun[] = [
    text("it is "),
    emphasis("not"),
    text(" the case that:"),
  ];
  const header = makeBlock(indent, headerRuns, markers, showMarkers);
  const childBlocks = renderNode(child, indent + 1, showMarkers);
  return [header, ...childBlocks];
}

// ---------------------------------------------------------------------------
// ifThenElse
// ---------------------------------------------------------------------------

function renderIfThenElse(
  node: {
    kind: "ifThenElse";
    condition: ClauseNode;
    whenTrue: ClauseNode;
    whenFalse: ClauseNode;
    simplified: readonly SimplificationMarker[];
    templateId: string;
    tsRange: { start: number; end: number };
  },
  indent: number,
  showMarkers: boolean
): RenderBlock[] {
  const { condition, whenTrue, whenFalse } = node;
  const isLeafCondition = isLeafClause(condition);

  const blocks: RenderBlock[] = [];

  if (isLeafCondition) {
    // Inline the condition runs: [emphasis "If"] + condition inline runs + ":"
    const condRuns = renderClauseRuns(condition) ?? [code(condition.templateId)];
    const ifRuns: readonly InlineRun[] = concat([emphasis("If"), text(" ")], condRuns, [text(":")]);
    blocks.push(makeBlock(indent, ifRuns, node.simplified, showMarkers));
  } else {
    // Compound condition: "If " header alone, condition sub-outline at indent+1
    const ifRuns: readonly InlineRun[] = [emphasis("If"), text(":")];
    blocks.push(makeBlock(indent, ifRuns, node.simplified, showMarkers));
    blocks.push(...renderNode(condition, indent + 1, showMarkers));
    // then: block
    blocks.push(makeBlock(indent, [text("then:")], [], showMarkers));
  }

  // whenTrue at indent+1
  blocks.push(...renderNode(whenTrue, indent + 1, showMarkers));

  // "otherwise:" at same indent as If
  blocks.push(makeBlock(indent, [text("otherwise:")], [], showMarkers));

  // whenFalse at indent+1
  blocks.push(...renderNode(whenFalse, indent + 1, showMarkers));

  return blocks;
}

// ---------------------------------------------------------------------------
// whereBinding
// ---------------------------------------------------------------------------

function renderWhereBinding(
  node: {
    kind: "whereBinding";
    bindings: readonly {
      name: string;
      value: import("../types.js").PhraseNode;
      tsRange: { start: number; end: number };
    }[];
    body: ClauseNode;
    simplified: readonly SimplificationMarker[];
    templateId: string;
    tsRange: { start: number; end: number };
  },
  indent: number,
  showMarkers: boolean
): RenderBlock[] {
  // Body blocks first (same indent), then per binding a block
  const bodyBlocks = renderNode(node.body, indent, showMarkers);
  const bindingBlocks: RenderBlock[] = node.bindings.map((binding) => {
    const valueRuns = renderPhrase(binding.value);
    const runs: readonly InlineRun[] = concat(
      [text("where "), code(binding.name), text(" means ")],
      valueRuns
    );
    return makeBlock(indent, runs, [], showMarkers);
  });
  return [...bodyBlocks, ...bindingBlocks];
}

// ---------------------------------------------------------------------------
// quantifier
// ---------------------------------------------------------------------------

function renderQuantifier(
  node: QuantifierClause,
  indent: number,
  showMarkers: boolean
): RenderBlock[] {
  const { body } = node;

  if (isLeafClause(body) && bodySubjectIsBareItemRef(node, body)) {
    // Fused form: single block with quantifier header + body leaf runs (subject elided)
    const bodyRuns = renderClauseRuns(body);
    if (bodyRuns !== null) {
      const elided = elideItemRefSubject(body, bodyRuns);
      const fusedRuns = quantifierFusedRuns(node, elided);
      return [makeBlock(indent, fusedRuns, node.simplified, showMarkers)];
    }
  }

  // Non-fusable: header "at least one item in ⟨L⟩ satisfies:" + body sub-outline
  const headerRuns = concat(quantifierHeaderRuns(node), [text(" satisfies:")]);
  const header = makeBlock(indent, headerRuns, node.simplified, showMarkers);
  const bodyBlocks = renderNode(body, indent + 1, showMarkers);
  return [header, ...bodyBlocks];
}
