/**
 * Tests for the Body-panel subtitle: it must NAME the in-scope variables so
 * readers don't have to infer the synthesized `const { … } = ctx;`
 * destructure from the Context pane.
 */
import { describe, expect, it } from "vitest";
import { bodySubtitle } from "./playground";

describe("bodySubtitle", () => {
  it("names the in-scope variables ahead of the expression rules", () => {
    expect(bodySubtitle("code", "expression", ["user", "req", "roles"])).toBe(
      "In scope: user, req, roles — Single expression. No `return`, no `const`, no statements.",
    );
  });
  it("names the in-scope variables in function-body mode", () => {
    expect(bodySubtitle("code", "function-body", ["user"])).toBe(
      "In scope: user — Statements ending in `return …;`. `const` declarations are supported.",
    );
  });
  it("falls back to the rules alone when no keys are in scope", () => {
    expect(bodySubtitle("code", "expression", [])).toBe(
      "Single expression. No `return`, no `const`, no statements.",
    );
  });
  it("keeps the chips-view subtitle unchanged", () => {
    expect(bodySubtitle("chips", "expression", ["user"])).toContain("chip render");
  });
});
