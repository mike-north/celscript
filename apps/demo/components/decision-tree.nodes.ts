/**
 * Pure node/edge construction for the decision-tree React Flow diagram.
 *
 * This module is intentionally free of React and JSX so that the node/edge
 * mapping logic can be unit-tested without a browser DOM. It imports only
 * type-level symbols from @xyflow/react, which Vitest can handle in a jsdom
 * environment since no runtime React code is involved.
 */

import type { Edge, Node } from "@xyflow/react";
import type { DecisionNode } from "@mike-north/celscript-analyzer";

// ---------------------------------------------------------------------------
// Layout constants — decision-tree.tsx imports these (single definition)
// ---------------------------------------------------------------------------

export const NODE_WIDTH = 220;
export const NODE_HEIGHT = 56;
/** Reserved padding inside a scope group so children don't overlap the header. */
export const GROUP_PADDING = 24;
export const GROUP_HEADER_HEIGHT = 36;

// ---------------------------------------------------------------------------
// Styles (defined here so tests can verify that group/leaf/branch nodes get
// the right visual treatment without having to render the full component).
// ---------------------------------------------------------------------------

const branchStyle = {
  background: "#1c2230",
  color: "#e6e9ee",
  border: "1px solid #3a4358",
  borderRadius: 8,
  padding: 8,
  width: NODE_WIDTH,
  fontFamily: "JetBrains Mono, ui-monospace, monospace",
  fontSize: 11,
} as const;

const leafStyle = {
  ...branchStyle,
  background: "#0f1a18",
  border: "1px solid #2d5a4a",
} as const;

// ---------------------------------------------------------------------------
// Accumulator type
// ---------------------------------------------------------------------------

export interface NodeEdgeAccumulator {
  nodes: Node[];
  edges: Edge[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function nestingProps(
  parentId: string | undefined,
): { parentId?: string; extent?: "parent" } {
  if (!parentId) return {};
  return { parentId, extent: "parent" };
}

/** Natural-language verb for the quantifier header label. */
export function macroVerb(
  macro: "some" | "every" | "filter" | "map",
): string {
  switch (macro) {
    case "some":
      return "any";
    case "every":
      return "all";
    case "filter":
      return "filter";
    case "map":
      return "map";
  }
}

// ---------------------------------------------------------------------------
// Core mapping
// ---------------------------------------------------------------------------

/**
 * Walk a `DecisionNode` tree into a flat list of React Flow nodes and edges.
 *
 * Scope groups (quantifier / binding) are emitted with their group type so
 * the layout pass can nest descendants visually. Each group node receives a
 * **target handle** and a **source handle** via the rendered component
 * ({@link ScopeGroupNode} in decision-tree.tsx) — this registration is
 * required because React Flow only renders edges when BOTH endpoints have a
 * registered handle. Without handles on the group node, the edge from a
 * parent branch to the group is silently dropped (getEdgePosition returns
 * null → sourceX === null → the EdgeComponent returns null).
 *
 * Branch children are walked with the branch's own `parentId` (not the
 * branch's id) so they share scope with the branch — keeping the flat
 * top-level layout intact. Scope group children are walked with the group's
 * id as parentId so they render inside the container box.
 */
export function walk(
  node: DecisionNode,
  acc: NodeEdgeAccumulator,
  parentId: string | undefined,
): void {
  if (node.kind === "leaf") {
    acc.nodes.push({
      id: node.id,
      data: { label: node.expression },
      position: { x: 0, y: 0 },
      style: leafStyle,
      ...nestingProps(parentId),
    });
    return;
  }
  if (node.kind === "quantifier") {
    acc.nodes.push({
      id: node.id,
      type: "quantifierGroup",
      data: {
        label: `${macroVerb(node.macro)} ${node.param} ∈ ${node.iterable}`,
      },
      position: { x: 0, y: 0 },
      ...nestingProps(parentId),
    });
    walk(node.body, acc, node.id);
    return;
  }
  if (node.kind === "binding") {
    acc.nodes.push({
      id: node.id,
      type: "bindingGroup",
      data: { label: `${node.name} = ${node.value}` },
      position: { x: 0, y: 0 },
      ...nestingProps(parentId),
    });
    walk(node.body, acc, node.id);
    return;
  }
  // branch
  acc.nodes.push({
    id: node.id,
    data: { label: node.condition },
    position: { x: 0, y: 0 },
    style: branchStyle,
    ...nestingProps(parentId),
  });
  walk(node.whenTrue, acc, parentId);
  walk(node.whenFalse, acc, parentId);
  acc.edges.push({
    id: `${node.id}->${node.whenTrue.id}-true`,
    source: node.id,
    target: node.whenTrue.id,
    label: "true",
    labelStyle: { fill: "#a6e3a1", fontWeight: 600, fontSize: 11 },
    labelBgStyle: { fill: "#1e1e1e", stroke: "#2d5a4a", strokeWidth: 1 },
    labelBgPadding: [4, 6],
    labelBgBorderRadius: 4,
    style: { stroke: "#a6e3a1" },
  });
  acc.edges.push({
    id: `${node.id}->${node.whenFalse.id}-false`,
    source: node.id,
    target: node.whenFalse.id,
    label: "false",
    labelStyle: { fill: "#f38ba8", fontWeight: 600, fontSize: 11 },
    labelBgStyle: { fill: "#1e1e1e", stroke: "#5a3540", strokeWidth: 1 },
    labelBgPadding: [4, 6],
    labelBgBorderRadius: 4,
    style: { stroke: "#f38ba8" },
  });
}
