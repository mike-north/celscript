/**
 * Tests for the Body-panel subtitle: it must NAME the in-scope variables so
 * readers don't have to infer the synthesized `const { … } = ctx;`
 * destructure from the Context pane, then state the expression authoring rule.
 */
import { describe, expect, it } from "vitest";
import { bodySubtitle } from "./playground";

describe("bodySubtitle", () => {
  it("names the in-scope variables ahead of the expression rule", () => {
    expect(bodySubtitle("code", ["user", "req", "roles"])).toBe(
      "In scope: user, req, roles — A single expression. For statements (switch, loops, const), wrap them in a zero-arg IIFE: `(() => { … })()`.",
    );
  });
  it("names a single in-scope variable", () => {
    expect(bodySubtitle("code", ["user"])).toBe(
      "In scope: user — A single expression. For statements (switch, loops, const), wrap them in a zero-arg IIFE: `(() => { … })()`.",
    );
  });
  it("falls back to the rule alone when no keys are in scope", () => {
    expect(bodySubtitle("code", [])).toBe(
      "A single expression. For statements (switch, loops, const), wrap them in a zero-arg IIFE: `(() => { … })()`.",
    );
  });
  it("keeps the chips-view subtitle unchanged", () => {
    expect(bodySubtitle("chips", ["user"])).toContain("chip render");
  });
});
