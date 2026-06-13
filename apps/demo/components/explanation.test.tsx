/**
 * Tests for the Explanation component.
 *
 * The expected DOM content is derived from the ExplanationResult produced by
 * explainSource on known inputs — not from captured snapshots. Each assertion
 * cites the render rule it is verifying.
 *
 * @see packages/explain/src/render/sentence.ts  — renderSentence contract
 * @see packages/explain/src/render/outline.ts   — renderOutline contract
 * @see docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 */

import { render } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { explainSource } from "@mike-north/celscript-explain";
import { Explanation } from "./explanation";

// ---------------------------------------------------------------------------
// Shared test source strings
// ---------------------------------------------------------------------------

/**
 * Canonical strawman: ["admin","super-admin"].includes(ctx.user.role)
 *
 * Expected render (from spec):
 *   sentence: `user.role` is either `"admin"` or `"super-admin"`
 *   outline block runs: code("user.role"), text(" is either "), code('"admin"'),
 *                       text(" or "), code('"super-admin"')
 *   coverage: { clauses:1, opaqueClauses:0, codePhrases:0 } → NO coverage note
 */
const CANONICAL_SRC = [
  `import { expr } from "@mike-north/celscript-core";`,
  `type Context = { user: { role: string } };`,
  `export default expr<Context>((ctx) => ["admin", "super-admin"].includes(ctx.user.role));`,
].join("\n");

/**
 * Bitwise op: (ctx.n & 3) === 1
 *
 * The bitwise `&` is an opaque code phrase (no template) so:
 *   coverage.codePhrases: 1 → coverage note MUST render
 */
const BITWISE_SRC = [
  `import { expr } from "@mike-north/celscript-core";`,
  `type Context = { n: number };`,
  `export default expr<Context>((ctx) => (ctx.n & 3) === 1);`,
].join("\n");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Assert element is present and return it. Throws if absent (fails the test). */
function requireElement(container: Element | Document, selector: string): Element {
  const el = container.querySelector(selector);
  expect(el).not.toBeNull();
  // Safe: the expect above throws before this line when el is null.
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return el!;
}

/**
 * Get the first ExplanationResult from explainSource, asserting it exists.
 * Using a helper avoids `?? null` (which @typescript-eslint/no-unnecessary-condition
 * flags because the ESLint parser doesn't pick up noUncheckedIndexedAccess).
 */
function getFirstResult(src: string) {
  const results = explainSource(src);
  expect(results.length).toBeGreaterThan(0);
  const result = results[0];
  // Narrowing: after the above assertion, result is defined.
  if (result === undefined) throw new Error("explainSource returned no results");
  return result;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Explanation", () => {
  describe("blocked state", () => {
    it("renders the blocked banner when blocked=true and result is null", () => {
      // The BlockedBanner is rendered directly — no outline, no sentence.
      const { container } = render(<Explanation result={null} blocked />);
      // BlockedBanner emits the ⊘ glyph span
      expect(container.textContent).toContain("Resolve the source errors to see the explanation.");
    });

    it("does not render outline blocks when blocked", () => {
      const result = getFirstResult(CANONICAL_SRC);
      const { container } = render(<Explanation result={result} blocked />);
      // No explanation outline should be visible
      expect(container.querySelector(".explanation-outline")).toBeNull();
    });

    it("does not throw when result is null and blocked", () => {
      // Regression: Explanation must never throw regardless of inputs.
      expect(() => render(<Explanation result={null} blocked />)).not.toThrow();
    });
  });

  describe("null result (not blocked)", () => {
    it("renders a quiet 'No explanation available.' message", () => {
      const { container } = render(<Explanation result={null} />);
      expect(container.textContent).toContain("No explanation available.");
    });

    it("does not render an outline", () => {
      const { container } = render(<Explanation result={null} />);
      expect(container.querySelector(".explanation-outline")).toBeNull();
    });
  });

  describe("canonical source: user.role membership in literal list", () => {
    it("renders the explanation root", () => {
      const result = getFirstResult(CANONICAL_SRC);
      const { container } = render(<Explanation result={result} />);
      expect(container.querySelector(".explanation-root")).toBeTruthy();
    });

    it("renders the sentence summary containing 'is either'", () => {
      // renderSentence → `user.role` is either `"admin"` or `"super-admin"`
      // Component capitalizes and appends a period.
      const result = getFirstResult(CANONICAL_SRC);
      const { container } = render(<Explanation result={result} />);
      const sentence = requireElement(container, ".explanation-sentence");
      expect(sentence.textContent).toContain("is either");
    });

    it("renders the sentence with a period at the end", () => {
      // Component appends "." to the sentence fragment from renderSentence.
      const result = getFirstResult(CANONICAL_SRC);
      const { container } = render(<Explanation result={result} />);
      const sentence = requireElement(container, ".explanation-sentence");
      expect(sentence.textContent).toMatch(/\.$/);
    });

    it("renders a <code> element with text 'user.role'", () => {
      // From spec: path phrase renders as inline code in the outline
      const result = getFirstResult(CANONICAL_SRC);
      const { container } = render(<Explanation result={result} />);
      const codes = Array.from(container.querySelectorAll("code"));
      const hasRole = codes.some((c) => c.textContent === "user.role");
      expect(hasRole).toBe(true);
    });

    it("renders a <code> element with text '\"admin\"'", () => {
      const result = getFirstResult(CANONICAL_SRC);
      const { container } = render(<Explanation result={result} />);
      const codes = Array.from(container.querySelectorAll("code"));
      const hasAdmin = codes.some((c) => c.textContent === '"admin"');
      expect(hasAdmin).toBe(true);
    });

    it("renders a <code> element with text '\"super-admin\"'", () => {
      const result = getFirstResult(CANONICAL_SRC);
      const { container } = render(<Explanation result={result} />);
      const codes = Array.from(container.querySelectorAll("code"));
      const hasSuperAdmin = codes.some((c) => c.textContent === '"super-admin"');
      expect(hasSuperAdmin).toBe(true);
    });

    it("does NOT render the coverage note when there are no opaque/code phrases", () => {
      // canonical: codePhrases=0, opaqueClauses=0 → no note
      const result = getFirstResult(CANONICAL_SRC);
      const { container } = render(<Explanation result={result} />);
      const note = container.querySelector(".explanation-coverage-note");
      expect(note).toBeNull();
    });

    it("renders the outline block container", () => {
      const result = getFirstResult(CANONICAL_SRC);
      const { container } = render(<Explanation result={result} />);
      expect(container.querySelector(".explanation-outline")).toBeTruthy();
    });

    it("renders at least one explanation block", () => {
      const result = getFirstResult(CANONICAL_SRC);
      const { container } = render(<Explanation result={result} />);
      const blocks = container.querySelectorAll(".explanation-block");
      expect(blocks.length).toBeGreaterThan(0);
    });
  });

  describe("bitwise op source: opaque code phrase triggers coverage note", () => {
    it("renders the coverage note when codePhrases > 0", () => {
      // bitwise &: no template → codePhrases=1 → note must be shown
      const result = getFirstResult(BITWISE_SRC);
      const { container } = render(<Explanation result={result} />);
      const note = requireElement(container, ".explanation-coverage-note");
      expect(note.textContent).toContain("shown as code");
    });

    it("still renders outline blocks for the bitwise source", () => {
      const result = getFirstResult(BITWISE_SRC);
      const { container } = render(<Explanation result={result} />);
      const blocks = container.querySelectorAll(".explanation-block");
      expect(blocks.length).toBeGreaterThan(0);
    });
  });
});
