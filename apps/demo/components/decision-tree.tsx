"use client";

import { useEffect, useMemo } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  useReactFlow,
  type Edge,
  type Node,
} from "@xyflow/react";
import dagre from "dagre";
import type { DecisionNode } from "@celscript/analyzer";
import { BlockedBanner } from "./cel-output";

import "@xyflow/react/dist/style.css";

interface DecisionTreeProps {
  tree: DecisionNode | null;
  blocked?: boolean;
}

const NODE_WIDTH = 220;
const NODE_HEIGHT = 56;
const FIT_VIEW_OPTIONS = {
  padding: 0.18,
  // Cap zoom-in so single-node or shallow trees stay at native size and
  // remain readable; zoom-out is allowed down to 0.4× for narrow viewports.
  maxZoom: 1,
  minZoom: 0.4,
  duration: 200,
} as const;

export function DecisionTree({ tree, blocked = false }: DecisionTreeProps) {
  if (blocked) {
    return <BlockedBanner message="Resolve the source errors to see the decision tree." />;
  }
  if (!tree) {
    return (
      <div
        style={{
          position: "absolute",
          inset: 0,
          display: "grid",
          placeItems: "center",
          color: "#9aa4b2",
          fontSize: 13,
        }}
      >
        No zone to visualize.
      </div>
    );
  }

  return (
    <div style={{ position: "absolute", inset: 0 }}>
      <ReactFlowProvider>
        <Flow tree={tree} />
      </ReactFlowProvider>
    </div>
  );
}

function Flow({ tree }: { tree: DecisionNode }) {
  const { fitView } = useReactFlow();

  const { nodes, edges } = useMemo(() => {
    const collected = { nodes: [] as Node[], edges: [] as Edge[] };
    walk(tree, collected);
    return layout(collected.nodes, collected.edges);
  }, [tree]);

  useEffect(() => {
    if (nodes.length === 0) return;
    // Re-fit when the tree changes so a new policy lands centered at the
    // configured zoom.
    void fitView(FIT_VIEW_OPTIONS);
  }, [fitView, nodes, edges]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      fitView
      fitViewOptions={FIT_VIEW_OPTIONS}
      minZoom={FIT_VIEW_OPTIONS.minZoom}
      maxZoom={2}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={false}
      proOptions={{ hideAttribution: true }}
    >
      <Background color="#232833" />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

function walk(node: DecisionNode, acc: { nodes: Node[]; edges: Edge[] }): void {
  if (node.kind === "leaf") {
    acc.nodes.push({
      id: node.id,
      data: { label: node.expression },
      position: { x: 0, y: 0 },
      style: leafStyle,
    });
    return;
  }
  if (node.kind === "quantifier") {
    acc.nodes.push({
      id: node.id,
      data: { label: `${macroVerb(node.macro)} ${node.param} ∈ ${node.iterable}` },
      position: { x: 0, y: 0 },
      style: quantifierStyle,
    });
    walk(node.body, acc);
    acc.edges.push({
      id: `${node.id}->${node.body.id}-each`,
      source: node.id,
      target: node.body.id,
      label: `for each ${node.param}`,
      labelStyle: { fill: "#cba6f7", fontWeight: 600, fontSize: 11 },
      labelBgStyle: { fill: "#1e1e1e", stroke: "#3d2d5a", strokeWidth: 1 },
      labelBgPadding: [4, 6],
      labelBgBorderRadius: 4,
      style: { stroke: "#cba6f7" },
    });
    return;
  }
  acc.nodes.push({
    id: node.id,
    data: { label: node.condition },
    position: { x: 0, y: 0 },
    style: branchStyle,
  });
  walk(node.whenTrue, acc);
  walk(node.whenFalse, acc);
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

/** Natural-language verb for the quantifier header — keeps the visual
 *  hint about *what* the macro asks of each element. */
function macroVerb(macro: "some" | "every" | "filter" | "map"): string {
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

function layout(nodes: Node[], edges: Edge[]): { nodes: Node[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: "TB", nodesep: 40, ranksep: 60 });
  for (const node of nodes) {
    g.setNode(node.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }
  for (const edge of edges) {
    g.setEdge(edge.source, edge.target);
  }
  dagre.layout(g);
  const positioned = nodes.map((node) => {
    const pos = g.node(node.id);
    return {
      ...node,
      position: {
        x: pos.x - NODE_WIDTH / 2,
        y: pos.y - NODE_HEIGHT / 2,
      },
    };
  });
  return { nodes: positioned, edges };
}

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

// Quantifier nodes get a distinct violet palette so the "this is a macro
// scope" hint reads at a glance, separately from the green/red true/false
// edges and the green leaf borders.
const quantifierStyle = {
  ...branchStyle,
  background: "#1a1830",
  border: "1.5px solid #5a4a8c",
} as const;
