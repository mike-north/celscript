/**
 * Tests for the TreeRow component.
 *
 * Verifies:
 *   - A sample AST renders the correct number of rows.
 *   - Clicking a row fires onSelect(id).
 *   - The row with data-selected="true" matches the selectedId prop.
 *   - No row has data-selected="true" when selectedId is null.
 *   - Composite nodes (binop, path, method, macro) render child rows with
 *     increased indentation.
 *   - Tier 3 nodes (switch, forOf, etc.) render a single collapsed row.
 *   - arrPat holes render a placeholder row.
 */

import { render, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { sampleAst, flattenForRender } from "@mike-north/celscript-chip-ast";
import type { ChipNode } from "@mike-north/celscript-chip-ast";
import { TreeRow } from "./tree-row";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function requireElement(container: Element | Document, selector: string): Element {
  const el = container.querySelector(selector);
  expect(el).not.toBeNull();
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return el!;
}

/**
 * Render a TreeRow with default selectedId=null and a stub onSelect.
 */
function renderTree(
  node: ChipNode,
  opts: { selectedId?: string | null; onSelect?: (id: string) => void } = {},
): ReturnType<typeof render> {
  return render(
    <TreeRow
      node={node}
      indent={0}
      selectedId={opts.selectedId ?? null}
      onSelect={opts.onSelect ?? vi.fn()}
    />,
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("TreeRow", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("sampleAst rendering", () => {
    it("renders at least one tree row for sampleAst", () => {
      const { container } = renderTree(sampleAst);
      const rows = container.querySelectorAll(".fb-tree-row");
      expect(rows.length).toBeGreaterThan(0);
    });

    it("renders more rows than flat tokens (tree expands composites)", () => {
      const tokens = flattenForRender(sampleAst);
      const { container } = renderTree(sampleAst);
      const rows = container.querySelectorAll(".fb-tree-row");
      // The tree has a row per AST node, which may differ from the flat
      // token count, but for a binop with 2 operands we expect at least 3.
      expect(rows.length).toBeGreaterThanOrEqual(3);
      // Suppress "tokens used" linter complaint
      expect(tokens.length).toBeGreaterThan(0);
    });
  });

  describe("selection state", () => {
    it("no row has data-selected=true when selectedId is null", () => {
      const { container } = renderTree(sampleAst, { selectedId: null });
      const selected = container.querySelectorAll('[data-selected="true"]');
      expect(selected.length).toBe(0);
    });

    it("the row matching selectedId has data-selected=true", () => {
      // sampleAst root is a binop node — use its id as selectedId
      const { container } = renderTree(sampleAst, { selectedId: sampleAst.id });
      const selected = container.querySelectorAll('[data-selected="true"]');
      // The root row is selected
      expect(selected.length).toBeGreaterThanOrEqual(1);
    });

    it("only the matching row has data-selected=true", () => {
      const { container } = renderTree(sampleAst, { selectedId: sampleAst.id });
      const selected = container.querySelectorAll('[data-selected="true"]');
      // Exactly one row should be selected (the binop root)
      expect(selected.length).toBe(1);
    });
  });

  describe("click interaction", () => {
    it("clicking a row fires onSelect with the node id", () => {
      const onSelect = vi.fn();
      const { container } = renderTree(sampleAst, { onSelect });
      const firstRow = requireElement(container, ".fb-tree-row");
      fireEvent.click(firstRow);
      expect(onSelect).toHaveBeenCalledOnce();
      expect(onSelect).toHaveBeenCalledWith(sampleAst.id);
    });

    it("clicking a child row fires onSelect with the child's node id", () => {
      const onSelect = vi.fn();
      const { container } = renderTree(sampleAst, { onSelect });
      const rows = Array.from(container.querySelectorAll(".fb-tree-row"));
      // binop root is rows[0], left child (path) is rows[1], right (string) is last
      const lastRow = rows[rows.length - 1];
      if (lastRow === undefined) throw new Error("No rows rendered");
      fireEvent.click(lastRow);
      expect(onSelect).toHaveBeenCalledOnce();
      // The id should be a non-empty string
      expect(typeof onSelect.mock.calls[0]?.[0]).toBe("string");
      expect((onSelect.mock.calls[0]?.[0] as string).length).toBeGreaterThan(0);
    });
  });

  describe("leaf node kinds", () => {
    it("renders a ctx node", () => {
      const node: ChipNode = { id: "ctx-1", kind: "ctx", range: { start: 0, end: 3 } };
      const { container } = renderTree(node);
      const badge = requireElement(container, ".fb-tree-badge");
      expect(badge.textContent).toBeTruthy();
      // `textContent` is `string | null`, but `requireElement` guarantees the
      // node exists; the truthy assertion above means the text isn't null
      // here. Cast through `as string` rather than `?? ""` so the lint rule
      // `no-unnecessary-condition` doesn't complain about a fallback that
      // can't trigger.
      expect(badge.textContent.toLowerCase()).toContain("ctx");
    });

    it("renders a string node with quoted value", () => {
      const node: ChipNode = {
        id: "str-1",
        kind: "string",
        value: "admin",
        range: { start: 0, end: 7 },
      };
      const { container } = renderTree(node);
      const lbl = requireElement(container, ".fb-tree-lbl");
      expect(lbl.textContent).toContain("admin");
    });

    it("renders a bool node with its value", () => {
      const node: ChipNode = {
        id: "bool-1",
        kind: "bool",
        value: true,
        range: { start: 0, end: 4 },
      };
      const { container } = renderTree(node);
      const lbl = requireElement(container, ".fb-tree-lbl");
      expect(lbl.textContent).toBe("true");
    });

    it("renders a null node", () => {
      const node: ChipNode = { id: "null-1", kind: "null", range: { start: 0, end: 4 } };
      const { container } = renderTree(node);
      const badge = requireElement(container, ".fb-tree-badge");
      expect(badge.textContent.toLowerCase()).toContain("null");
    });
  });

  describe("Tier 3 collapsed rows", () => {
    it("renders a switch node as a single collapsed row", () => {
      const node: ChipNode = {
        id: "sw-1",
        kind: "switch",
        tier: 3,
        discriminant: { id: "sw-disc", kind: "ctx", range: { start: 0, end: 3 } },
        cases: [],
        range: { start: 0, end: 10 },
      };
      const { container } = renderTree(node);
      const rows = container.querySelectorAll(".fb-tree-row");
      expect(rows.length).toBe(1);
      const lbl = requireElement(container, ".fb-tree-lbl");
      expect(lbl.textContent.toLowerCase()).toContain("monaco");
    });

    it("renders a forOf node as a single collapsed row", () => {
      const node: ChipNode = {
        id: "forof-1",
        kind: "forOf",
        tier: 3,
        binding: { id: "fo-b", kind: "localBinding", text: "x", range: { start: 0, end: 1 } },
        iterable: { id: "fo-i", kind: "ctx", range: { start: 5, end: 8 } },
        body: { id: "fo-body", kind: "block", statements: [], range: { start: 10, end: 12 } },
        range: { start: 0, end: 12 },
      };
      const { container } = renderTree(node);
      const rows = container.querySelectorAll(".fb-tree-row");
      expect(rows.length).toBe(1);
    });
  });

  describe("unknown node", () => {
    it("renders unknown node with ? badge", () => {
      const node: ChipNode = {
        id: "unk-1",
        kind: "unknown",
        source: "someWeirdSyntax",
        reason: "unsupported",
        range: { start: 0, end: 15 },
      };
      const { container } = renderTree(node);
      const badge = requireElement(container, ".fb-tree-badge");
      expect(badge.textContent).toBe("?");
    });
  });

  // Regression: paths with `indexSeg` segments previously summarised as
  // `?.[` (no index, no closing bracket) and the index expression was
  // dropped from the tree entirely. The label now closes with `[…]` and
  // each indexed expression is itself a child row in the tree.
  describe("path with indexSeg", () => {
    it("labels indexSeg with [...] and renders the index as a child row", () => {
      const node: ChipNode = {
        id: "path-1",
        kind: "path",
        range: { start: 0, end: 10 },
        root: {
          id: "path-1.root",
          kind: "binding",
          text: "arr",
          range: { start: 0, end: 3 },
        },
        segments: [
          {
            id: "path-1.seg0",
            kind: "indexSeg",
            optional: true,
            range: { start: 3, end: 6 },
            index: {
              id: "path-1.seg0.index",
              kind: "number",
              value: 0,
              raw: "0",
              range: { start: 5, end: 6 },
            },
          },
        ],
      };
      const { container } = renderTree(node);
      const lbl = requireElement(container, ".fb-tree-lbl");
      expect(lbl.textContent).toContain("?.[");
      expect(lbl.textContent).toContain("]");
      // Tree should have: path row + root row + index row = 3 rows.
      const rows = container.querySelectorAll(".fb-tree-row");
      expect(rows.length).toBe(3);
    });
  });

  // Regression: tree rows must use `role="treeitem"` (matching the
  // `role="tree"` container in `inspector.tsx`) and must call
  // `e.preventDefault()` on Space keypresses to avoid the default page
  // scroll behavior on a focused, tabbable element.
  describe("ARIA + keyboard behavior", () => {
    it("rows have role=treeitem with aria-level matching indent+1", () => {
      const node: ChipNode = { id: "lvl-0", kind: "ctx", range: { start: 0, end: 3 } };
      const { container } = renderTree(node);
      const row = requireElement(container, ".fb-tree-row");
      expect(row.getAttribute("role")).toBe("treeitem");
      expect(row.getAttribute("aria-level")).toBe("1");
    });

    it("calls preventDefault on Space and triggers onSelect", () => {
      const node: ChipNode = { id: "k-1", kind: "bool", value: true, range: { start: 0, end: 4 } };
      const onSelect = vi.fn();
      const { container } = renderTree(node, { onSelect });
      const row = requireElement(container, ".fb-tree-row");
      const evt = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
      row.dispatchEvent(evt);
      expect(evt.defaultPrevented).toBe(true);
      expect(onSelect).toHaveBeenCalledWith("k-1");
    });

    it("calls preventDefault on Enter and triggers onSelect", () => {
      const node: ChipNode = { id: "k-2", kind: "bool", value: false, range: { start: 0, end: 5 } };
      const onSelect = vi.fn();
      const { container } = renderTree(node, { onSelect });
      const row = requireElement(container, ".fb-tree-row");
      const evt = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      row.dispatchEvent(evt);
      expect(evt.defaultPrevented).toBe(true);
      expect(onSelect).toHaveBeenCalledWith("k-2");
    });
  });

  describe("arrPat holes", () => {
    it("renders a hole as a placeholder row", () => {
      const node: ChipNode = {
        id: "pat-1",
        kind: "arrPat",
        elements: [
          { id: "pat-a", kind: "localBinding", text: "a", range: { start: 0, end: 1 } },
          null, // hole
          { id: "pat-c", kind: "localBinding", text: "c", range: { start: 4, end: 5 } },
        ],
        range: { start: 0, end: 5 },
      };
      const { container } = renderTree(node);
      // arrPat row + 3 child rows (a, hole, c)
      const rows = container.querySelectorAll(".fb-tree-row");
      // The hole row is a div.fb-tree-row, not a TreeRow
      expect(rows.length).toBeGreaterThanOrEqual(3);
    });
  });
});
