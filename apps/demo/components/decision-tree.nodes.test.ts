/**
 * Unit tests for the decision-tree node/edge mapping logic.
 *
 * The `walk` function converts a `DecisionNode` tree into flat arrays of
 * React Flow nodes and edges. These tests verify that:
 *
 *  1. A quantifier node under a branch receives an incoming edge from the
 *     branch with the correct label ("true" or "false") — i.e. these tests
 *     pin the DATA contract the renderer depends on: `walk()` must emit an
 *     edge whose target is the GROUP node id. NOTE: the RBAC "floating
 *     group" bug itself was in the RENDERING half (ScopeGroupNode had no
 *     `<Handle>` components, so React Flow's getEdgePosition returned null
 *     and dropped the edge despite the data being correct). That half is a
 *     DOM/measurement behavior unit tests can't observe — it's verified in
 *     a browser (see PR #128) — so what's pinned here is that the data side
 *     stays correct and any future floating-group report must implicate the
 *     renderer, not walk().
 *
 *  2. The same edge is present for the `all` / `.every` quantifier (same
 *     code path, different macro verb).
 *
 *  3. A binding group under a branch also receives an incoming edge.
 *
 *  4. The quantifier group node carries the correct React Flow node type and
 *     label so the custom `ScopeGroupNode` renderer displays correctly.
 *
 *  5. The body of the quantifier is nested (parentId = group's id, extent =
 *     "parent") so React Flow positions it inside the container box.
 */

import { describe, expect, it } from "vitest";
import { walk, type NodeEdgeAccumulator } from "./decision-tree.nodes";
import type { DecisionNode } from "@mike-north/celscript-analyzer";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function collect(root: DecisionNode): NodeEdgeAccumulator {
  const acc: NodeEdgeAccumulator = { nodes: [], edges: [] };
  walk(root, acc, undefined);
  return acc;
}

function findEdge(
  acc: NodeEdgeAccumulator,
  source: string,
  target: string,
): NodeEdgeAccumulator["edges"][number] | undefined {
  return acc.edges.find((e) => e.source === source && e.target === target);
}

function findNode(
  acc: NodeEdgeAccumulator,
  id: string,
): NodeEdgeAccumulator["nodes"][number] | undefined {
  return acc.nodes.find((n) => n.id === id);
}

// ---------------------------------------------------------------------------
// Minimal tree builders — hand-crafted, not derived from actual compiler output
// ---------------------------------------------------------------------------

/** A leaf node with id `id` and a fixed expression label. */
function leaf(id: string, expression = "true"): DecisionNode {
  return { kind: "leaf", id, expression };
}

/** A branch with a quantifier on the true side. */
function branchWithQuantifierTrue(opts: {
  branchId: string;
  quantifierId: string;
  bodyId: string;
  macro: "some" | "every";
  falseId: string;
}): DecisionNode {
  const quantifier: DecisionNode = {
    kind: "quantifier",
    id: opts.quantifierId,
    macro: opts.macro,
    iterable: "items",
    param: "x",
    body: leaf(opts.bodyId, "x === 1"),
  };
  return {
    kind: "branch",
    id: opts.branchId,
    condition: "cond",
    whenTrue: quantifier,
    whenFalse: leaf(opts.falseId, "false"),
  };
}

/** A branch with a quantifier on the false side. */
function branchWithQuantifierFalse(opts: {
  branchId: string;
  quantifierId: string;
  bodyId: string;
  macro: "some" | "every";
  trueId: string;
}): DecisionNode {
  const quantifier: DecisionNode = {
    kind: "quantifier",
    id: opts.quantifierId,
    macro: opts.macro,
    iterable: "items",
    param: "x",
    body: leaf(opts.bodyId, "x === 1"),
  };
  return {
    kind: "branch",
    id: opts.branchId,
    condition: "cond",
    whenTrue: leaf(opts.trueId, "true"),
    whenFalse: quantifier,
  };
}

/** A branch with a binding group on the true side. */
function branchWithBindingTrue(opts: {
  branchId: string;
  bindingId: string;
  bodyId: string;
  falseId: string;
}): DecisionNode {
  const binding: DecisionNode = {
    kind: "binding",
    id: opts.bindingId,
    name: "x",
    value: "a + b",
    body: leaf(opts.bodyId, "x > 0"),
  };
  return {
    kind: "branch",
    id: opts.branchId,
    condition: "cond",
    whenTrue: binding,
    whenFalse: leaf(opts.falseId, "false"),
  };
}

// ---------------------------------------------------------------------------
// Regression tests for RBAC "any r ∈ roles" group disconnected from branch
// ---------------------------------------------------------------------------

describe("walk — quantifier on true branch receives incoming edge (RBAC data contract)", () => {
  // The RBAC policy's inner && branch has roles.some(…) on its true side.
  // walk() always emitted this edge correctly — the floating-group bug was
  // the renderer dropping it (missing <Handle>s on ScopeGroupNode). These
  // assertions keep the data half pinned so the renderer fix stays
  // sufficient.
  it("emits an edge from the branch to the .some quantifier group (true branch)", () => {
    const acc = collect(
      branchWithQuantifierTrue({
        branchId: "branch",
        quantifierId: "quant",
        bodyId: "body",
        macro: "some",
        falseId: "falseLeaf",
      }),
    );

    // The edge from the branch to the quantifier group must exist and carry
    // the "true" label.
    const edge = findEdge(acc, "branch", "quant");
    expect(
      edge,
      "expected an edge from the branch node to the quantifier group",
    ).toBeDefined();
    expect(edge?.label).toBe("true");
  });

  it("quantifier group node has type 'quantifierGroup' and correct label for .some", () => {
    const acc = collect(
      branchWithQuantifierTrue({
        branchId: "branch",
        quantifierId: "quant",
        bodyId: "body",
        macro: "some",
        falseId: "falseLeaf",
      }),
    );
    const node = findNode(acc, "quant");
    expect(node?.type).toBe("quantifierGroup");
    // "any" is the verb for `.some` — matches macroVerb("some")
    expect(node?.data.label).toBe("any x ∈ items");
  });

  it("quantifier body leaf is nested inside the group (parentId = group id, extent = 'parent')", () => {
    const acc = collect(
      branchWithQuantifierTrue({
        branchId: "branch",
        quantifierId: "quant",
        bodyId: "body",
        macro: "some",
        falseId: "falseLeaf",
      }),
    );
    const bodyNode = findNode(acc, "body");
    expect(bodyNode?.parentId).toBe("quant");
    expect(bodyNode?.extent).toBe("parent");
  });

  it("the false branch of the parent also connects (false edge exists)", () => {
    const acc = collect(
      branchWithQuantifierTrue({
        branchId: "branch",
        quantifierId: "quant",
        bodyId: "body",
        macro: "some",
        falseId: "falseLeaf",
      }),
    );
    const falseEdge = findEdge(acc, "branch", "falseLeaf");
    expect(
      falseEdge,
      "expected a false edge from the branch to the false leaf",
    ).toBeDefined();
    expect(falseEdge?.label).toBe("false");
  });
});

describe("walk — quantifier on false branch receives incoming edge", () => {
  it("emits an edge from the branch to the .some quantifier (false branch)", () => {
    const acc = collect(
      branchWithQuantifierFalse({
        branchId: "branch",
        quantifierId: "quant",
        bodyId: "body",
        macro: "some",
        trueId: "trueLeaf",
      }),
    );
    const edge = findEdge(acc, "branch", "quant");
    expect(
      edge,
      "expected an edge from the branch node to the quantifier group",
    ).toBeDefined();
    expect(edge?.label).toBe("false");
  });
});

describe("walk — .every quantifier (all) shares the same edge path", () => {
  // `.every` → macro "every" → macroVerb "all". Same walk path as .some;
  // ensure coverage so a regression on either macro is caught.
  it("emits an edge from branch to the .every quantifier group (true branch)", () => {
    const acc = collect(
      branchWithQuantifierTrue({
        branchId: "branch",
        quantifierId: "quant",
        bodyId: "body",
        macro: "every",
        falseId: "falseLeaf",
      }),
    );
    const edge = findEdge(acc, "branch", "quant");
    expect(
      edge,
      "expected an edge from the branch node to the .every quantifier group",
    ).toBeDefined();
    expect(edge?.label).toBe("true");
  });

  it(".every quantifier group has type 'quantifierGroup' and label 'all x ∈ items'", () => {
    const acc = collect(
      branchWithQuantifierTrue({
        branchId: "branch",
        quantifierId: "quant",
        bodyId: "body",
        macro: "every",
        falseId: "falseLeaf",
      }),
    );
    const node = findNode(acc, "quant");
    expect(node?.type).toBe("quantifierGroup");
    expect(node?.data.label).toBe("all x ∈ items");
  });
});

describe("walk — binding group under a branch receives incoming edge", () => {
  // Binding groups (IIFE / const scope) share ScopeGroupNode — same handle
  // absence bug applies. The binding is on the true branch here.
  it("emits an edge from the branch to the binding group (true branch)", () => {
    const acc = collect(
      branchWithBindingTrue({
        branchId: "branch",
        bindingId: "bind",
        bodyId: "body",
        falseId: "falseLeaf",
      }),
    );
    const edge = findEdge(acc, "branch", "bind");
    expect(
      edge,
      "expected an edge from the branch node to the binding group",
    ).toBeDefined();
    expect(edge?.label).toBe("true");
  });

  it("binding group node has type 'bindingGroup'", () => {
    const acc = collect(
      branchWithBindingTrue({
        branchId: "branch",
        bindingId: "bind",
        bodyId: "body",
        falseId: "falseLeaf",
      }),
    );
    const node = findNode(acc, "bind");
    expect(node?.type).toBe("bindingGroup");
  });

  it("binding body is nested inside the group (parentId = group id)", () => {
    const acc = collect(
      branchWithBindingTrue({
        branchId: "branch",
        bindingId: "bind",
        bodyId: "body",
        falseId: "falseLeaf",
      }),
    );
    const bodyNode = findNode(acc, "body");
    expect(bodyNode?.parentId).toBe("bind");
    expect(bodyNode?.extent).toBe("parent");
  });
});

describe("walk — RBAC-shaped tree: nested && with .some quantifier on true arm", () => {
  // Mirrors the exact RBAC tree shape that exposed the bug in the playground:
  //   user.role === "admin" || (user.age >= 18 && req.method === "GET" && roles.some(…))
  // Collapsed: outer || branch → inner && branch on false side → .some quantifier on true side.
  it("emits an edge from the inner && branch to the .some quantifier group", () => {
    // Build the tree bottom-up, matching the analyzer's output for RBAC.
    const quantifier: DecisionNode = {
      kind: "quantifier",
      id: "n1",
      macro: "some",
      iterable: "roles",
      param: "r",
      body: { kind: "leaf", id: "n2", expression: 'r === "reader"' },
    };
    const innerBranch: DecisionNode = {
      kind: "branch",
      id: "n3",
      condition: 'user.age >= 18 &&\n      req.method === "GET"',
      whenTrue: quantifier,
      whenFalse: { kind: "leaf", id: "n4", expression: "false" },
    };
    const outerBranch: DecisionNode = {
      kind: "branch",
      id: "n5",
      condition: 'user.role === "admin"',
      whenTrue: { kind: "leaf", id: "n6", expression: "true" },
      whenFalse: innerBranch,
    };

    const acc = collect(outerBranch);

    // The inner branch n3 must have an edge to the quantifier group n1 (true arm).
    const edge = findEdge(acc, "n3", "n1");
    expect(
      edge,
      "RBAC regression: expected edge n3 → n1 (inner && branch → .some group)",
    ).toBeDefined();
    expect(edge?.label).toBe("true");

    // The quantifier group n1 must exist and have the correct type.
    const quantNode = findNode(acc, "n1");
    expect(quantNode?.type).toBe("quantifierGroup");

    // The body node n2 is nested inside n1.
    const bodyNode = findNode(acc, "n2");
    expect(bodyNode?.parentId).toBe("n1");
  });
});

describe("walk — leaf node (negative: no edges emitted)", () => {
  it("a single leaf produces one node and zero edges", () => {
    const acc = collect(leaf("leaf1", "x === 1"));
    expect(acc.nodes).toHaveLength(1);
    expect(acc.edges).toHaveLength(0);
  });
});

describe("walk — simple branch (positive baseline)", () => {
  it("a branch over two leaves produces three nodes and two edges", () => {
    const tree: DecisionNode = {
      kind: "branch",
      id: "b",
      condition: "x > 0",
      whenTrue: leaf("t", "true"),
      whenFalse: leaf("f", "false"),
    };
    const acc = collect(tree);
    expect(acc.nodes).toHaveLength(3); // branch + true leaf + false leaf
    expect(acc.edges).toHaveLength(2); // true edge + false edge
    expect(findEdge(acc, "b", "t")?.label).toBe("true");
    expect(findEdge(acc, "b", "f")?.label).toBe("false");
  });
});
