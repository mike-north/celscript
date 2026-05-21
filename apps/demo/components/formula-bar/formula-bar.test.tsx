/**
 * Tests for the FormulaBar component.
 *
 * Uses sampleAst (user.role === "admin") from @mike-north/celscript-chip-ast.
 *
 * Verifies:
 *   - The chip text, when concatenated, approximates the expected expression.
 *   - The formula-bar-root container and fb-bar structure are present.
 *   - Clicking a chip updates selection (data-selected flips to "true").
 *   - The legend swatches are rendered.
 */

import { render, fireEvent } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { sampleAst, flattenForRender } from "@mike-north/celscript-chip-ast";
import { FormulaBar } from "./formula-bar";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Assert element exists and return it typed. Throws if absent (fails test).
 */
function requireElement(container: Element | Document, selector: string): Element {
  const el = container.querySelector(selector);
  expect(el).not.toBeNull();
  // Safe: the expect above throws before this line when el is null.
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return el!;
}

/**
 * Collect the visible text from all chip-name spans in the rendered formula.
 * Connector spans are included if present (e.g. "." for member access).
 */
function getChipTexts(container: HTMLElement): string[] {
  const chips = Array.from(container.querySelectorAll(".chip"));
  return chips
    .map((el) => {
      const conn = el.querySelector(".chip-conn");
      const name = el.querySelector(".chip-name");
      return (conn ? conn.textContent : "") + (name ? name.textContent : "");
    })
    .filter((t) => t.trim() !== "");
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("FormulaBar", () => {
  describe("rendering with sampleAst", () => {
    it("renders the formula-bar-root container", () => {
      const { container } = render(<FormulaBar ast={sampleAst} />);
      expect(container.querySelector(".formula-bar-root")).toBeTruthy();
    });

    it("renders the fb-bar panel", () => {
      const { container } = render(<FormulaBar ast={sampleAst} />);
      expect(container.querySelector(".fb-bar")).toBeTruthy();
    });

    it("renders the fb-formula row with role=list", () => {
      const { container } = render(<FormulaBar ast={sampleAst} />);
      expect(
        container.querySelector('[role="list"].fb-formula'),
      ).toBeTruthy();
    });

    it('renders chip-name spans matching the expected expression "user.role === admin"', () => {
      const { container } = render(<FormulaBar ast={sampleAst} />);
      const texts = getChipTexts(container);
      const joined = texts.join("");

      // The expression is: user [.role] [===] ["admin"]
      // With connectors: user.role===admin (with visible text portions).
      // We assert each expected token appears in the joined string.
      expect(texts.some((t) => t.includes("user"))).toBe(true);
      expect(texts.some((t) => t.includes("role"))).toBe(true);
      expect(texts.some((t) => t.includes("==="))).toBe(true);
      expect(texts.some((t) => t.includes("admin"))).toBe(true);

      // The joined text (without spaces) should contain all key substrings.
      expect(joined).toContain("user");
      expect(joined).toContain("role");
      expect(joined).toContain("===");
      expect(joined).toContain("admin");
    });

    it("renders the correct number of chips from flattenForRender", () => {
      const tokens = flattenForRender(sampleAst);
      const { container } = render(<FormulaBar ast={sampleAst} />);
      const chipEls = container.querySelectorAll(".chip");
      expect(chipEls.length).toBe(tokens.length);
    });

    it("renders legend swatches", () => {
      const { container } = render(<FormulaBar ast={sampleAst} />);
      const swatches = container.querySelectorAll(".fb-legend-swatch");
      expect(swatches.length).toBeGreaterThan(0);
    });

    it("renders the header with the formula-bar label", () => {
      const { container } = render(
        <FormulaBar ast={sampleAst} label="test expression" />,
      );
      const label = requireElement(container, ".fb-label");
      expect(label.textContent).toContain("test expression");
    });

    it('renders the "chip view" badge in the header', () => {
      const { container } = render(<FormulaBar ast={sampleAst} />);
      const badge = requireElement(container, ".fb-badge");
      expect(badge.textContent).toContain("chip view");
    });
  });

  describe("selection interaction", () => {
    it("no chip is selected by default (all data-selected=false)", () => {
      const { container } = render(<FormulaBar ast={sampleAst} />);
      const selected = container.querySelectorAll('[data-selected="true"]');
      expect(selected.length).toBe(0);
    });

    it("clicking a chip button sets data-selected=true on that chip", () => {
      const { container } = render(<FormulaBar ast={sampleAst} />);
      const buttons = Array.from(container.querySelectorAll("button.chip"));
      expect(buttons.length).toBeGreaterThan(0);
      const first = requireElement(container, "button.chip");
      fireEvent.click(first);
      expect(first.getAttribute("data-selected")).toBe("true");
    });

    it("clicking the same chip again deselects it", () => {
      const { container } = render(<FormulaBar ast={sampleAst} />);
      const first = requireElement(container, "button.chip");
      fireEvent.click(first);
      expect(first.getAttribute("data-selected")).toBe("true");
      fireEvent.click(first);
      expect(first.getAttribute("data-selected")).toBe("false");
    });

    it("clicking a different chip deselects the previously selected chip", () => {
      const { container } = render(<FormulaBar ast={sampleAst} />);
      const buttons = Array.from(container.querySelectorAll("button.chip"));
      // Need at least 2 selectable chips
      expect(buttons.length).toBeGreaterThanOrEqual(2);
      const first = buttons[0];
      const second = buttons[1];
      // Both buttons are present per the assertion above.
      if (first === undefined || second === undefined) return;
      fireEvent.click(first);
      expect(first.getAttribute("data-selected")).toBe("true");
      fireEvent.click(second);
      expect(first.getAttribute("data-selected")).toBe("false");
      expect(second.getAttribute("data-selected")).toBe("true");
    });
  });

  describe("group hover", () => {
    it("mouseLeave on the formula container clears activeGroup (no chips stay anchored)", () => {
      const { container } = render(<FormulaBar ast={sampleAst} />);
      const formula = requireElement(container, ".fb-formula");
      // First enter a chip to activate a group (if any chips have groupId).
      const chipsWithGroup = Array.from(
        container.querySelectorAll("button.chip"),
      ).filter((b) => b.getAttribute("data-role") === "callee");
      if (chipsWithGroup.length > 0) {
        const callee = chipsWithGroup[0];
        if (callee !== undefined) {
          fireEvent.mouseEnter(callee);
          fireEvent.mouseLeave(formula);
          const anchors = container.querySelectorAll(".active-anchor");
          expect(anchors.length).toBe(0);
        }
      } else {
        // sampleAst has no callee chips — just assert formula is clean.
        expect(container.querySelectorAll(".active-anchor").length).toBe(0);
      }
    });
  });
});
