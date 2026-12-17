import { describe, expect, expectTypeOf, it } from "vitest";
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

  it("types eval with the declared result type", () => {
    const expression = expr<{ a: number }, boolean>((ctx) => ctx.a > 1);
    expectTypeOf(expression.eval).returns.toEqualTypeOf<boolean>();
    expect(expression.eval({ a: 2 })).toBe(true);
  });

  it("keeps eval returning unknown when no result type is declared", () => {
    const expression = expr<{ a: number }>((ctx) => ctx.a);
    expectTypeOf(expression.eval).returns.toEqualTypeOf<unknown>();
  });

  it("rejects a body that does not match the declared result type", () => {
    // @ts-expect-error -- a string body is not a boolean result
    expr<{ s: string }, boolean>((ctx) => ctx.s);
  });
});
