/**
 * Tests for the display-only CEL preview.
 *
 * The preview is a tooltip approximation, NOT the real lowering — these
 * tests guard against regressions in the structural rendering (binding
 * gets `ctx.` prepended, `===` becomes `==`, etc.) but make no claim
 * about parity with `@mike-north/celscript-compiler` output.
 */

import { describe, expect, it } from "vitest";

import { lowerToCelPreview } from "./lower-preview.js";
import { sampleAltAst, sampleAst } from "./samples.js";

describe("lowerToCelPreview", () => {
  it("produces non-empty output for sampleAst", () => {
    const out = lowerToCelPreview(sampleAst);
    expect(out.length).toBeGreaterThan(0);
  });

  it("produces non-empty output for sampleAltAst", () => {
    const out = lowerToCelPreview(sampleAltAst);
    expect(out.length).toBeGreaterThan(0);
  });

  it("lowers the access-rule sample to the expected approximate CEL", () => {
    // `user.role === "admin"` →
    //   binding "user"   → ctx.user
    //   .role            → ctx.user.role
    //   ===              → ==
    //   "admin"          → "admin"
    expect(lowerToCelPreview(sampleAst)).toBe(`ctx.user.role == "admin"`);
  });

  it("lowers the numeric-comparison sample to the expected approximate CEL", () => {
    // `user.age >= 18 && req.method === "GET"` →
    //   ctx.user.age >= 18 && ctx.req.method == "GET"
    expect(lowerToCelPreview(sampleAltAst)).toBe(
      `ctx.user.age >= 18 && ctx.req.method == "GET"`,
    );
  });

  it("rewrites `===` to `==` and `!==` to `!=`", () => {
    const eq = lowerToCelPreview({
      id: "$",
      kind: "binop",
      op: "===",
      range: { start: 0, end: 6 },
      left: {
        id: "$.left",
        kind: "bool",
        value: true,
        range: { start: 0, end: 4 },
      },
      right: {
        id: "$.right",
        kind: "bool",
        value: false,
        range: { start: 8, end: 13 },
      },
    });
    expect(eq).toBe("true == false");

    const neq = lowerToCelPreview({
      id: "$",
      kind: "binop",
      op: "!==",
      range: { start: 0, end: 6 },
      left: {
        id: "$.left",
        kind: "number",
        value: 1,
        raw: "1",
        range: { start: 0, end: 1 },
      },
      right: {
        id: "$.right",
        kind: "number",
        value: 2,
        raw: "2",
        range: { start: 5, end: 6 },
      },
    });
    expect(neq).toBe("1 != 2");
  });

  it("rewrites bitwise binops to math.bit* calls", () => {
    expect(
      lowerToCelPreview({
        id: "$",
        kind: "binop",
        op: "&",
        range: { start: 0, end: 5 },
        left: {
          id: "$.left",
          kind: "number",
          value: 6,
          raw: "6",
          range: { start: 0, end: 1 },
        },
        right: {
          id: "$.right",
          kind: "number",
          value: 4,
          raw: "4",
          range: { start: 4, end: 5 },
        },
      }),
    ).toBe("math.bitAnd(6, 4)");
  });

  it("rewrites `typeof x` to `type(x)`", () => {
    expect(
      lowerToCelPreview({
        id: "$",
        kind: "unary",
        op: "typeof",
        range: { start: 0, end: 8 },
        argument: {
          id: "$.argument",
          kind: "binding",
          text: "x",
          range: { start: 7, end: 8 },
        },
      }),
    ).toBe("type(ctx.x)");
  });

  it("renders unknown nodes with their reason as a comment", () => {
    expect(
      lowerToCelPreview({
        id: "$",
        kind: "unknown",
        source: "foo()",
        reason: "unsupported callee",
        range: { start: 0, end: 5 },
      }),
    ).toContain("unsupported callee");
  });

  // Regression: pattern-local bindings (LocalBindingNode) must lower to
  // bare names, NOT `ctx.<name>`. ArrPatNode.elements was previously typed
  // as BindingNode[], whose lowering emits `ctx.<name>` — so a destructure
  // like `const [a, b] = arr` previewed as `[ctx.a, ctx.b]`.
  it("lowers a localBinding to the bare identifier (no ctx prefix)", () => {
    expect(
      lowerToCelPreview({
        id: "$",
        kind: "localBinding",
        text: "label",
        range: { start: 0, end: 5 },
      }),
    ).toBe("label");
  });

  it("lowers an arrPat with localBinding elements and holes", () => {
    expect(
      lowerToCelPreview({
        id: "$",
        kind: "arrPat",
        range: { start: 0, end: 12 },
        elements: [
          { id: "$.a", kind: "localBinding", text: "a", range: { start: 1, end: 2 } },
          null,
          { id: "$.c", kind: "localBinding", text: "c", range: { start: 5, end: 6 } },
        ],
      }),
    ).toBe("[a, , c]");
  });
});
