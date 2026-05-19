import { describe, expect, it } from "vitest";
import { celFn } from "./celFn.js";

describe("celFn()", () => {
  it("returns a callable that invokes the wrapped function at runtime", () => {
    // The brand is type-level only; at runtime the helper IS the function
    // it wraps. This matches the compiled CEL inlining — the JS evaluator
    // (used for local testing of `expr(...)` zones) sees the same value.
    const isAdmin = celFn((user: { role: string }) => user.role === "admin");
    expect(isAdmin({ role: "admin" })).toBe(true);
    expect(isAdmin({ role: "guest" })).toBe(false);
  });

  it("accepts multi-parameter helpers", () => {
    const within = celFn((value: number, lo: number, hi: number) =>
      value >= lo && value <= hi,
    );
    expect(within(5, 0, 10)).toBe(true);
    expect(within(-1, 0, 10)).toBe(false);
  });

  it("preserves the wrapped function's identity (runtime is a pass-through)", () => {
    const fn = (n: number): boolean => n > 0;
    expect(celFn(fn)).toBe(fn);
  });
});
