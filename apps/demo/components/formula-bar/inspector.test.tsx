/**
 * Tests for the Inspector component.
 *
 * Verifies:
 *   - Empty state renders when selectedId is null.
 *   - With a known sample AST + selected chip id, the panel shows:
 *       • the right kind tag in the panel header
 *       • the right role (EXPLAIN kind)
 *       • the right semantics body text
 *   - CEL-lowering preview renders (non-empty).
 *   - The AST tree panel renders with a `role="tree"` element.
 *   - Clicking a tree row fires `onSelect(id)`.
 *   - Inspector with a `string` chip (has EXPLAIN.cel) shows "lowers to" row.
 *   - Inspector with an `error` chip shows the error row.
 */

import { render, fireEvent, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { sampleAst, flattenForRender } from "@mike-north/celscript-chip-ast";
import type { RenderToken } from "@mike-north/celscript-chip-ast";
import { Inspector } from "./inspector";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getTokens(): RenderToken[] {
  return flattenForRender(sampleAst);
}

function requireElement(container: Element | Document, selector: string): Element {
  const el = container.querySelector(selector);
  expect(el).not.toBeNull();
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return el!;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Inspector", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("empty state", () => {
    it("shows the empty-state message when selectedId is null", () => {
      const tokens = getTokens();
      const { container } = render(
        <Inspector
          tokens={tokens}
          selectedId={null}
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      const empty = requireElement(container, ".fb-inspector-empty");
      expect(empty.textContent).toContain("Select a token");
    });

    it("does not render the kv table when no token is selected", () => {
      const tokens = getTokens();
      const { container } = render(
        <Inspector
          tokens={tokens}
          selectedId={null}
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      expect(container.querySelector(".fb-kv")).toBeNull();
    });

    it("still renders the CEL lowering preview in empty state", () => {
      const tokens = getTokens();
      render(
        <Inspector
          tokens={tokens}
          selectedId={null}
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      const preview = screen.getByLabelText("CEL lowering preview");
      expect(preview.textContent).toBeTruthy();
    });

    it("renders the AST tree panel in empty state", () => {
      const tokens = getTokens();
      render(
        <Inspector
          tokens={tokens}
          selectedId={null}
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      expect(screen.getByRole("tree")).toBeTruthy();
    });
  });

  describe("selected state", () => {
    it("shows the kind tag for the selected token", () => {
      const tokens = getTokens();
      // First token of sampleAst is the "user" binding
      const firstToken = tokens[0];
      if (firstToken === undefined) throw new Error("sampleAst produced no tokens");

      const { container } = render(
        <Inspector
          tokens={tokens}
          selectedId={firstToken.id}
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      const tag = requireElement(container, ".fb-panel-tag");
      expect(tag.textContent).toBe(firstToken.kind);
    });

    it("shows token text in the kv table", () => {
      const tokens = getTokens();
      const firstToken = tokens[0];
      if (firstToken === undefined) throw new Error("sampleAst produced no tokens");

      const { container } = render(
        <Inspector
          tokens={tokens}
          selectedId={firstToken.id}
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      // "token" row value is in a <code> inside the .fb-kv-v
      const kvTable = requireElement(container, ".fb-kv");
      expect(kvTable.textContent).toContain(firstToken.text);
    });

    it("shows role (EXPLAIN kind) for a binding token", () => {
      const tokens = getTokens();
      // sampleAst root is binop; first leaf is the "user" binding
      const bindingToken = tokens.find((t) => t.kind === "binding");
      if (bindingToken === undefined) throw new Error("No binding token found in sampleAst");

      const { container } = render(
        <Inspector
          tokens={tokens}
          selectedId={bindingToken.id}
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      // EXPLAIN.binding.kind = "destructured binding"
      const kvTable = requireElement(container, ".fb-kv");
      expect(kvTable.textContent).toContain("destructured binding");
    });

    it("shows semantics body for a binding token", () => {
      const tokens = getTokens();
      const bindingToken = tokens.find((t) => t.kind === "binding");
      if (bindingToken === undefined) throw new Error("No binding token found");

      const { container } = render(
        <Inspector
          tokens={tokens}
          selectedId={bindingToken.id}
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      // EXPLAIN.binding.body mentions "ctx"
      const kvTable = requireElement(container, ".fb-kv");
      expect(kvTable.textContent).toContain("ctx");
    });

    it("shows depth value in the kv table", () => {
      const tokens = getTokens();
      const bindingToken = tokens.find((t) => t.kind === "binding");
      if (bindingToken === undefined) throw new Error("No binding token found");

      const { container } = render(
        <Inspector
          tokens={tokens}
          selectedId={bindingToken.id}
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      const kvTable = requireElement(container, ".fb-kv");
      expect(kvTable.textContent).toContain(String(bindingToken.depth));
    });
  });

  describe("CEL lowering preview", () => {
    it("renders the CEL preview for sampleAst (user.role === admin)", () => {
      const tokens = getTokens();
      render(
        <Inspector
          tokens={tokens}
          selectedId={null}
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      const preview = screen.getByLabelText("CEL lowering preview");
      // sampleAst lowers to something like `ctx.user.role == "admin"`
      expect(preview.textContent).toContain("admin");
    });
  });

  describe("AST tree interaction", () => {
    it("renders the tree with at least one row", () => {
      const tokens = getTokens();
      const { container } = render(
        <Inspector
          tokens={tokens}
          selectedId={null}
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      const rows = container.querySelectorAll(".fb-tree-row");
      expect(rows.length).toBeGreaterThan(0);
    });

    it("the selected row in the tree reflects selectedId", () => {
      const tokens = getTokens();
      const bindingToken = tokens.find((t) => t.kind === "binding");
      if (bindingToken === undefined) throw new Error("No binding token");

      const { container } = render(
        <Inspector
          tokens={tokens}
          selectedId={bindingToken.id}
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      const selected = container.querySelectorAll('[data-selected="true"]');
      expect(selected.length).toBeGreaterThan(0);
    });

    it("clicking a tree row fires onSelect with the node id", () => {
      const tokens = getTokens();
      const onSelect = vi.fn();

      const { container } = render(
        <Inspector
          tokens={tokens}
          selectedId={null}
          ast={sampleAst}
          onSelect={onSelect}
        />,
      );
      const rows = container.querySelectorAll(".fb-tree-row");
      const firstRow = rows[0];
      if (firstRow === undefined) throw new Error("No tree rows rendered");
      fireEvent.click(firstRow);
      expect(onSelect).toHaveBeenCalledOnce();
      expect(typeof onSelect.mock.calls[0]?.[0]).toBe("string");
    });
  });

  describe("lowers-to row", () => {
    it("shows 'lowers to' row for an op token with nullish opKind", () => {
      // Build a custom token list with a nullish op token
      const nullishToken: RenderToken = {
        id: "nullish-op",
        kind: "op",
        text: "??",
        depth: 0,
        groupIds: [],
        opKind: "nullish",
      };
      const tokens = [nullishToken];

      render(
        <Inspector
          tokens={tokens}
          selectedId="nullish-op"
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      // EXPLAIN_OP.nullish has a cel field → "lowers to" row shows
      expect(screen.getByText(/lowers to/i, { exact: false })).toBeTruthy();
    });
  });

  describe("error row", () => {
    it("shows error row when selected token has an error field", () => {
      const errorToken: RenderToken = {
        id: "err-tok",
        kind: "error",
        text: "<?>",
        depth: 0,
        groupIds: [],
        error: "unsupported expression syntax",
      };
      const tokens = [errorToken];

      render(
        <Inspector
          tokens={tokens}
          selectedId="err-tok"
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      expect(screen.getByText("unsupported expression syntax", { exact: false })).toBeTruthy();
    });
  });

  // Regression: a binding token with `isLocal: true` (sourced from a
  // `LocalBindingNode`, e.g. `const [a] = arr`) must route to the
  // `localBinding` EXPLAIN entry — "local binding introduced by a
  // pattern" — NOT the `binding` entry that says "destructured from ctx".
  describe("localBinding vs binding semantics", () => {
    it("routes a binding token with isLocal=true to the localBinding explainer", () => {
      const localTok: RenderToken = {
        id: "lb-tok",
        kind: "binding",
        text: "label",
        depth: 0,
        groupIds: [],
        isLocal: true,
      };
      render(
        <Inspector
          tokens={[localTok]}
          selectedId="lb-tok"
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      // The localBinding EXPLAIN body mentions "pattern" (e.g. "local
      // binding introduced by a destructuring pattern or loop variable").
      // The plain binding EXPLAIN body talks about destructured ctx keys.
      expect(screen.getByText(/pattern/i, { exact: false })).toBeTruthy();
    });

    it("routes a binding token without isLocal to the ctx-key explainer", () => {
      const ctxTok: RenderToken = {
        id: "ctx-tok",
        kind: "binding",
        text: "user",
        depth: 0,
        groupIds: [],
      };
      render(
        <Inspector
          tokens={[ctxTok]}
          selectedId="ctx-tok"
          ast={sampleAst}
          onSelect={vi.fn()}
        />,
      );
      // Phrases unique to the ctx-binding EXPLAIN body — neither
      // "Equivalent" nor "top of the expression" appears in the
      // localBinding body, so a match here proves we routed correctly.
      expect(screen.getByText(/equivalent.*to writing/i, { exact: false })).toBeTruthy();
    });
  });
});
