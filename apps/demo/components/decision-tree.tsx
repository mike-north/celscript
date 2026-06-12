"use client";

import { useEffect, useMemo } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  Handle,
  Position,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react";
import dagre from "dagre";
import type { DecisionNode } from "@mike-north/celscript-analyzer";
import { BlockedBanner } from "./cel-output";
import {
  walk,
  GROUP_HEADER_HEIGHT,
  GROUP_PADDING,
  NODE_HEIGHT,
  NODE_WIDTH,
} from "./decision-tree.nodes";

import "@xyflow/react/dist/style.css";

/**
 * Custom React Flow node for quantifier / binding scope groups.
 *
 * The built-in `type: "group"` is a bare container with no label rendering;
 * this version keeps the same container behavior (children sit on top via
 * z-order) but pins the macro header — e.g. "all r ∈ resources" — to the
 * top of the box so the relationship reads at a glance.
 *
 * Handles are required for edge rendering: React Flow's `getEdgePosition`
 * returns null when the source OR target node has no registered handles,
 * which silently prevents the edge component from rendering. Without handles
 * the incoming branch→group edge was dropped, causing the group box to float
 * disconnected from the rest of the diagram.
 */
function ScopeGroupNode({
  data,
  background,
  border,
  color,
}: NodeProps & { background: string; border: string; color: string }) {
  const label = typeof data.label === "string" ? data.label : "";
  return (
    <>
      {/* Target handle — accepts the incoming edge from the parent branch. */}
      <Handle
        type="target"
        position={Position.Top}
        style={{ background: "transparent", border: "none" }}
        isConnectable={false}
      />
      <div
        style={{
          position: "absolute",
          inset: 0,
          borderRadius: 12,
          background,
          border,
          pointerEvents: "none",
        }}
      >
        <div
          style={{
            position: "absolute",
            top: 8,
            left: 12,
            right: 12,
            textAlign: "center",
            color,
            fontFamily: "JetBrains Mono, ui-monospace, monospace",
            fontSize: 11,
            fontWeight: 600,
            letterSpacing: 0.2,
          }}
        >
          {label}
        </div>
      </div>
      {/* Source handle — required by React Flow even when no outgoing edges
          exist; omitting it causes getEdgePosition to return null for any
          edge that targets a child of this group from outside. */}
      <Handle
        type="source"
        position={Position.Bottom}
        style={{ background: "transparent", border: "none" }}
        isConnectable={false}
      />
    </>
  );
}

function QuantifierGroupNode(props: NodeProps) {
  return (
    <ScopeGroupNode
      {...props}
      background="rgba(26, 24, 48, 0.55)"
      border="1.5px solid #5a4a8c"
      color="#cba6f7"
    />
  );
}

/**
 * Binding scopes (IIFE param, `const NAME = …` in a block body) get a
 * distinct teal palette so the "name is in scope here" hint reads
 * separately from the violet "iterating over values" of a quantifier.
 */
function BindingGroupNode(props: NodeProps) {
  return (
    <ScopeGroupNode
      {...props}
      background="rgba(20, 36, 40, 0.55)"
      border="1.5px solid #3f7e80"
      color="#a4dde2"
    />
  );
}

const NODE_TYPES: NodeTypes = {
  quantifierGroup: QuantifierGroupNode,
  bindingGroup: BindingGroupNode,
};

interface DecisionTreeProps {
  tree: DecisionNode | null;
  blocked?: boolean;
}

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
    walk(tree, collected, undefined);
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
      nodeTypes={NODE_TYPES}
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

function isScopeGroup(node: { type?: string }): boolean {
  return node.type === "quantifierGroup" || node.type === "bindingGroup";
}

/**
 * Position every node via per-scope dagre layouts so quantifier groups
 * auto-size to enclose their descendants.
 *
 * Each "scope" is a flat set of siblings sharing a parent (the top level
 * has parent `undefined`; each quantifier body has its quantifier's id).
 * We process scopes bottom-up: every quantifier's body is laid out first,
 * its bounding box becomes the quantifier's size, then its parent scope
 * picks up that size and runs dagre treating the quantifier as a single
 * sized rectangle. React Flow needs nested-node positions to be relative
 * to their immediate parent, which matches the scope-local positions
 * dagre produces.
 *
 * dagre 0.8.x's built-in compound-graph layout (`new Graph({ compound:
 * true })`) crashes on this tree shape — known upstream issue — so this
 * recursive approach is the safer path.
 */
function layout(nodes: Node[], edges: Edge[]): { nodes: Node[]; edges: Edge[] } {
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // Group node ids by their immediate parent. `undefined` is the top-level
  // scope.
  const childrenOf = new Map<string | undefined, string[]>();
  for (const n of nodes) {
    const parent = typeof n.parentId === "string" ? n.parentId : undefined;
    let bucket = childrenOf.get(parent);
    if (!bucket) {
      bucket = [];
      childrenOf.set(parent, bucket);
    }
    bucket.push(n.id);
  }

  // Each edge belongs to the scope of its source/target (both have the
  // same parent — we only emit intra-scope edges).
  const edgesByScope = new Map<string | undefined, Edge[]>();
  for (const e of edges) {
    const src = byId.get(e.source);
    const scope = typeof src?.parentId === "string" ? src.parentId : undefined;
    let bucket = edgesByScope.get(scope);
    if (!bucket) {
      bucket = [];
      edgesByScope.set(scope, bucket);
    }
    bucket.push(e);
  }

  // Order scope groups (quantifier + binding) by depth, deepest-first, so
  // each group's size is known before its parent scope is laid out.
  const groupDepth = new Map<string, number>();
  for (const n of nodes) {
    if (isScopeGroup(n)) {
      let depth = 0;
      let cur: string | undefined =
        typeof n.parentId === "string" ? n.parentId : undefined;
      while (cur !== undefined) {
        depth++;
        const parentNode = byId.get(cur);
        cur =
          parentNode && typeof parentNode.parentId === "string"
            ? parentNode.parentId
            : undefined;
      }
      groupDepth.set(n.id, depth);
    }
  }
  const groupIdsByDepth = Array.from(groupDepth.entries())
    .sort(([, ad], [, bd]) => bd - ad)
    .map(([id]) => id);

  const groupSize = new Map<string, { width: number; height: number }>();
  const scopePositions = new Map<
    string | undefined,
    Map<string, { x: number; y: number }>
  >();

  function sizeOf(id: string): { width: number; height: number } {
    const cached = groupSize.get(id);
    if (cached) return cached;
    return { width: NODE_WIDTH, height: NODE_HEIGHT };
  }

  function layoutScope(scope: string | undefined): {
    width: number;
    height: number;
  } {
    const ids = childrenOf.get(scope) ?? [];
    const scopedEdges = edgesByScope.get(scope) ?? [];
    if (ids.length === 0) return { width: 0, height: 0 };

    const g = new dagre.graphlib.Graph();
    g.setDefaultEdgeLabel(() => ({}));
    g.setGraph({ rankdir: "TB", nodesep: 40, ranksep: 60 });

    for (const id of ids) {
      const sz = sizeOf(id);
      g.setNode(id, { width: sz.width, height: sz.height });
    }
    // Use only intra-scope edges for layout — branch edges that cross
    // into a quantifier scope are handled by the parent's containment.
    for (const e of scopedEdges) {
      g.setEdge(e.source, e.target);
    }
    dagre.layout(g);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const absolute = new Map<string, { x: number; y: number }>();
    for (const id of ids) {
      const pos = g.node(id);
      const sz = sizeOf(id);
      const x = pos.x - sz.width / 2;
      const y = pos.y - sz.height / 2;
      absolute.set(id, { x, y });
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x + sz.width > maxX) maxX = x + sz.width;
      if (y + sz.height > maxY) maxY = y + sz.height;
    }

    // Normalize so this scope's positions start at (0, 0). For nested
    // scopes that's the position relative to the parent group's content
    // area; the final mapping below offsets into the parent's interior.
    const normalized = new Map<string, { x: number; y: number }>();
    for (const [id, p] of absolute) {
      normalized.set(id, { x: p.x - minX, y: p.y - minY });
    }
    scopePositions.set(scope, normalized);
    return { width: maxX - minX, height: maxY - minY };
  }

  // 1. Lay out each quantifier's body scope (bottom-up), saving group sizes.
  for (const gid of groupIdsByDepth) {
    const bodyBbox = layoutScope(gid);
    groupSize.set(gid, {
      width: bodyBbox.width + GROUP_PADDING * 2,
      height: bodyBbox.height + GROUP_PADDING * 2 + GROUP_HEADER_HEIGHT,
    });
  }
  // 2. Lay out the top level using each group's computed size.
  layoutScope(undefined);

  // 3. Apply positions. Top-level positions are absolute; nested positions
  //    are relative to the parent group (offset into its interior so they
  //    don't overlap the header band).
  const positioned = nodes.map((node) => {
    const scope =
      typeof node.parentId === "string" ? node.parentId : undefined;
    const fromScope = scopePositions.get(scope)?.get(node.id);
    const base = fromScope ?? { x: 0, y: 0 };
    const position =
      scope === undefined
        ? base
        : {
            x: base.x + GROUP_PADDING,
            y: base.y + GROUP_PADDING + GROUP_HEADER_HEIGHT,
          };
    const isGroup = isScopeGroup(node);
    return {
      ...node,
      position,
      ...(isGroup
        ? {
            style: {
              ...(node.style ?? {}),
              width: groupSize.get(node.id)?.width,
              height: groupSize.get(node.id)?.height,
            },
          }
        : {}),
    };
  });

  // Ensure group containers render BEHIND their children — React Flow
  // honors source order for z-index when nodes have the same z value.
  positioned.sort((a, b) => {
    const ag = isScopeGroup(a) ? 0 : 1;
    const bg = isScopeGroup(b) ? 0 : 1;
    return ag - bg;
  });

  return { nodes: positioned, edges };
}
