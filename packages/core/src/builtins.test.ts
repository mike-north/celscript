/**
 * Tests for the JS reference implementations of CEL numeric casts.
 *
 * P1 (value equivalence): `expr.eval(ctx)` in JS must produce the SAME value as
 * the compiled CEL. Since PR #107 the compiler lowers `int(x)` / `uint(x)` to
 * CEL `int(math.round(x))` / `uint(math.round(x))`. CEL `math.round` rounds to
 * the nearest integer with ties going *away from zero* (HALF_UP) — NOT JavaScript
 * `Math.round`, which breaks ties toward +Infinity. The JS reference here must
 * match the compiled CEL, so it rounds half-away-from-zero rather than truncating.
 *
 * Regression: before this fix `int()`/`uint()` used `Math.trunc`, so `int(2.5)`
 * returned 2 in JS but the deployed CEL returned 3 — a P1 violation.
 *
 * @see https://github.com/google/cel-spec/blob/master/doc/langdef.md
 * @see docs/superpowers/specs/2026-05-29-int-double-discipline-design.md
 */
import { describe, it, expect } from "vitest";
import { int, uint, double } from "./builtins.js";

describe("int() — rounds half away from zero (matches CEL int(math.round(x)))", () => {
  it("rounds positive fractions to nearest", () => {
    expect(int(2.4)).toBe(2);
    expect(int(2.6)).toBe(3);
  });
  it("rounds positive ties away from zero (up)", () => {
    expect(int(0.5)).toBe(1);
    expect(int(1.5)).toBe(2);
    expect(int(2.5)).toBe(3);
  });
  it("rounds negative ties away from zero (down) — NOT toward +Infinity like JS Math.round", () => {
    expect(int(-0.5)).toBe(-1); // JS Math.round(-0.5) === -0; CEL math.round(-0.5) === -1
    expect(int(-1.5)).toBe(-2);
    expect(int(-2.5)).toBe(-3);
  });
  it("rounds negative fractions to nearest", () => {
    expect(int(-2.4)).toBe(-2);
    expect(int(-2.6)).toBe(-3);
  });
  it("is identity on integers", () => {
    expect(int(5)).toBe(5);
    expect(int(-5)).toBe(-5);
    expect(int(0)).toBe(0);
  });
  it("normalizes -0 to 0", () => {
    expect(Object.is(int(-0), 0)).toBe(true);
    expect(Object.is(int(-0.4), 0)).toBe(true);
  });
  it("coerces string input before rounding", () => {
    expect(int("2.5")).toBe(3);
  });
});

describe("uint() — half away from zero, clamped at 0", () => {
  it("rounds like int for non-negative values", () => {
    expect(uint(2.5)).toBe(3);
    expect(uint(0.5)).toBe(1);
    expect(uint(3.4)).toBe(3);
  });
  it("clamps negative results to 0", () => {
    expect(uint(-2.5)).toBe(0);
    expect(uint(-0.4)).toBe(0);
    expect(uint(-100)).toBe(0);
  });
});

describe("double() — identity coercion (unchanged)", () => {
  it("preserves fractional values", () => {
    expect(double(2.5)).toBe(2.5);
    expect(double("3.14")).toBe(3.14);
  });
});
