/**
 * Tests for the Chip component.
 *
 * Verifies:
 *   - Given a known RenderToken, the rendered element has the correct text
 *     and data attributes.
 *   - Group-hover highlighting classes are applied correctly.
 *   - Selection state is reflected in data-selected attribute.
 *   - Click handler calls onSelect with the token id.
 *   - aria-label is set on each chip.
 */

import { render, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Chip } from "./chip";
import type { RenderToken } from "@mike-north/celscript-chip-ast";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeToken(overrides: Partial<RenderToken> = {}): RenderToken {
  return {
    id: "test-id",
    kind: "binding",
    text: "user",
    depth: 0,
    groupIds: [],
    ...overrides,
  };
}

function renderChip(
  tok: RenderToken,
  opts: {
    selected?: boolean;
    activeGroup?: string | null;
    onSelect?: (id: string) => void;
    onHoverGroup?: (id: string | null) => void;
  } = {},
) {
  const onSelect = opts.onSelect ?? vi.fn();
  const onHoverGroup = opts.onHoverGroup ?? vi.fn();
  const { container } = render(
    <Chip
      tok={tok}
      selected={opts.selected ?? false}
      activeGroup={opts.activeGroup ?? null}
      onSelect={onSelect}
      onHoverGroup={onHoverGroup}
    />,
  );
  return { container, onSelect, onHoverGroup };
}

/** Assert element exists and return it typed. Throws if absent (fails the test). */
function requireElement(
  container: Element | Document,
  selector: string,
): Element {
  const el = container.querySelector(selector);
  expect(el).not.toBeNull();
  // Safe: the expect above throws if el is null.
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return el!;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Chip", () => {
  describe("rendering", () => {
    it("renders chip text inside chip-name span", () => {
      const tok = makeToken({ kind: "binding", text: "user" });
      const { container } = renderChip(tok);
      const nameEl = requireElement(container, ".chip-name");
      expect(nameEl.textContent).toBe("user");
    });

    it("applies the correct kind class", () => {
      const tok = makeToken({ kind: "string", text: '"admin"' });
      const { container } = renderChip(tok);
      const btn = requireElement(container, "button");
      expect(btn.className).toContain("kind-string");
    });

    it("applies kind-memberSeg class for member segment tokens", () => {
      const tok = makeToken({ kind: "memberSeg", text: "role" });
      const { container } = renderChip(tok);
      expect(container.querySelector(".kind-memberSeg")).toBeTruthy();
    });

    it("sets data-token-id from tok.id", () => {
      const tok = makeToken({ id: "abc-123" });
      const { container } = renderChip(tok);
      const btn = requireElement(container, "button");
      expect(btn.getAttribute("data-token-id")).toBe("abc-123");
    });

    it("sets data-selected=false when not selected", () => {
      const tok = makeToken();
      const { container } = renderChip(tok, { selected: false });
      const btn = requireElement(container, "button");
      expect(btn.getAttribute("data-selected")).toBe("false");
    });

    it("sets data-selected=true when selected", () => {
      const tok = makeToken();
      const { container } = renderChip(tok, { selected: true });
      const btn = requireElement(container, "button");
      expect(btn.getAttribute("data-selected")).toBe("true");
    });

    it("sets data-depth from tok.depth", () => {
      const tok = makeToken({ depth: 2 });
      const { container } = renderChip(tok);
      const btn = requireElement(container, "button");
      expect(btn.getAttribute("data-depth")).toBe("2");
    });

    it("sets data-paren for paren tokens", () => {
      const tok = makeToken({
        kind: "paren",
        text: "(",
        paren: "open",
        ownerKind: "paren",
      });
      const { container } = renderChip(tok);
      const btn = requireElement(container, "button");
      expect(btn.getAttribute("data-paren")).toBe("open");
    });

    it("sets data-optional=true for optional tokens", () => {
      const tok = makeToken({
        kind: "memberSeg",
        text: "role",
        optional: true,
        connector: "?.",
      });
      const { container } = renderChip(tok);
      const btn = requireElement(container, "button");
      expect(btn.getAttribute("data-optional")).toBe("true");
    });

    it("renders connector span when connector is set", () => {
      const tok = makeToken({
        kind: "memberSeg",
        text: "role",
        connector: ".",
      });
      const { container } = renderChip(tok);
      const connEl = requireElement(container, ".chip-conn");
      expect(connEl.textContent).toBe(".");
    });

    it("does not render connector span when connector is absent", () => {
      const tok = makeToken({ kind: "binding", text: "user" });
      const { container } = renderChip(tok);
      expect(container.querySelector(".chip-conn")).toBeNull();
    });

    it("has an aria-label attribute", () => {
      const tok = makeToken({ kind: "string", text: '"admin"' });
      const { container } = renderChip(tok);
      const btn = requireElement(container, "button");
      expect(btn.getAttribute("aria-label")).toBeTruthy();
    });

    it("aria-label for binding tokens includes the text", () => {
      const tok = makeToken({ kind: "binding", text: "user" });
      const { container } = renderChip(tok);
      const btn = requireElement(container, "button");
      expect(btn.getAttribute("aria-label")).toContain("user");
    });
  });

  describe("group highlighting", () => {
    it("adds out-of-group class when activeGroup is set and chip is not in it", () => {
      const tok = makeToken({ id: "x", kind: "binding", groupIds: [] });
      const { container } = renderChip(tok, { activeGroup: "some-group" });
      const btn = requireElement(container, "button");
      expect(btn.className).toContain("out-of-group");
    });

    it("adds in-active-group class when chip groupIds includes activeGroup", () => {
      const tok = makeToken({
        id: "x",
        kind: "binding",
        groupIds: ["my-group"],
      });
      const { container } = renderChip(tok, { activeGroup: "my-group" });
      const btn = requireElement(container, "button");
      expect(btn.className).toContain("in-active-group");
    });

    it("adds active-anchor class when chip groupId matches activeGroup", () => {
      const tok = makeToken({
        id: "x",
        kind: "paren",
        text: "(",
        groupId: "my-group",
        groupIds: ["my-group"],
        paren: "open",
        ownerKind: "paren",
      });
      const { container } = renderChip(tok, { activeGroup: "my-group" });
      const btn = requireElement(container, "button");
      expect(btn.className).toContain("active-anchor");
    });

    it("has no group classes when activeGroup is null", () => {
      const tok = makeToken({ groupIds: [] });
      const { container } = renderChip(tok, { activeGroup: null });
      const btn = requireElement(container, "button");
      expect(btn.className).not.toContain("out-of-group");
      expect(btn.className).not.toContain("in-active-group");
      expect(btn.className).not.toContain("active-anchor");
    });
  });

  describe("interaction", () => {
    it("calls onSelect with tok.id on click", () => {
      const tok = makeToken({ id: "click-target" });
      const onSelect = vi.fn();
      const { container } = renderChip(tok, { onSelect });
      const btn = requireElement(container, "button");
      fireEvent.click(btn);
      expect(onSelect).toHaveBeenCalledWith("click-target");
    });

    it("calls onHoverGroup with groupId on mouseenter when groupId is set", () => {
      const tok = makeToken({ groupId: "grp-1", groupIds: ["grp-1"] });
      const onHoverGroup = vi.fn();
      const { container } = renderChip(tok, { onHoverGroup });
      const btn = requireElement(container, "button");
      fireEvent.mouseEnter(btn);
      expect(onHoverGroup).toHaveBeenCalledWith("grp-1");
    });

    it("calls onHoverGroup(null) on mouseleave", () => {
      const tok = makeToken({ groupId: "grp-1" });
      const onHoverGroup = vi.fn();
      const { container } = renderChip(tok, { onHoverGroup });
      const btn = requireElement(container, "button");
      fireEvent.mouseLeave(btn);
      expect(onHoverGroup).toHaveBeenCalledWith(null);
    });

    it("does not call onHoverGroup on mouseenter when no groupId", () => {
      const tok = makeToken({ groupId: undefined });
      const onHoverGroup = vi.fn();
      const { container } = renderChip(tok, { onHoverGroup });
      const btn = requireElement(container, "button");
      fireEvent.mouseEnter(btn);
      // Only mouse-leave fires null; enter with no groupId does nothing.
      expect(onHoverGroup).not.toHaveBeenCalled();
    });
  });

  describe("newline punct token", () => {
    it("renders a span with chip kind-punct for newline tokens", () => {
      const tok = makeToken({ kind: "punct", text: "\n" });
      const { container } = renderChip(tok);
      const span = requireElement(container, "span.chip.kind-punct");
      expect(span.getAttribute("data-newline")).toBe("true");
    });

    it("does not render a button for newline tokens", () => {
      const tok = makeToken({ kind: "punct", text: "\n" });
      const { container } = renderChip(tok);
      expect(container.querySelector("button")).toBeNull();
    });
  });

  describe("error tokens", () => {
    it("applies kind-error class for error tokens", () => {
      const tok = makeToken({ kind: "error", text: "<?>", error: "unknown" });
      const { container } = renderChip(tok);
      expect(container.querySelector(".kind-error")).toBeTruthy();
    });
  });
});

// Suppress React act() warnings from RTL in vitest jsdom environment.
beforeEach(() => {
  vi.restoreAllMocks();
});
