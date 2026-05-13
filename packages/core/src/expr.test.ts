import { describe, expect, it } from "vitest";
import { expr } from "./expr.js";

describe("expr()", () => {
  it("returns an expression object whose .eval invokes the original function", () => {
    interface Ctx {
      readonly value: number;
    }
    const expression = expr<Ctx>((ctx) => ctx.value > 10);
    expect(expression.eval({ value: 11 })).toBe(true);
    expect(expression.eval({ value: 5 })).toBe(false);
  });

  it("carries optional source and cel strings when provided", () => {
    const expression = expr<{ a: number }>(
      (ctx) => ctx.a,
      { source: "(ctx) => ctx.a", cel: "a" }
    );
    expect(expression.source).toBe("(ctx) => ctx.a");
    expect(expression.cel).toBe("a");
  });

  it("defaults source and cel to undefined when not provided", () => {
    const expression = expr<{ a: number }>((ctx) => ctx.a);
    expect(expression.source).toBeUndefined();
    expect(expression.cel).toBeUndefined();
  });
});
