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
import { size, int, uint, double } from "./builtins.js";

describe("size() — counts string code points, not UTF-16 code units", () => {
  it("counts ASCII characters", () => {
    expect(size("hello")).toBe(5);
  });

  it("counts astral-plane characters as one code point", () => {
    expect(size("\u{1F600}")).toBe(1);
    expect(size("a\u{1F600}b")).toBe(3);
  });

  it("keeps array and object sizing unchanged", () => {
    expect(size([1, 2, 3])).toBe(3);
    expect(size({ a: 1, b: 2 })).toBe(2);
  });
});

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

// PR #108 fix 5: uint() must THROW for negative rounded inputs (P1 violation to clamp).
// CEL `uint(-1)` is a runtime error; JS must match that by throwing rather than clamping to 0.
describe("uint() — PR #108 fix 5: throws on negative rounded input (P1: CEL uint(-1) errors)", () => {
  it("returns 3 for uint(2.5) — non-negative is unchanged", () => {
    // Hand-derived: roundHalfAway(2.5) = 3 ≥ 0 → 3
    expect(uint(2.5)).toBe(3);
  });
  it("returns 1 for uint(0.5) — tie rounds away from zero", () => {
    // Hand-derived: roundHalfAway(0.5) = 1 ≥ 0 → 1
    expect(uint(0.5)).toBe(1);
  });
  it("returns 3 for uint(3.4) — non-negative rounds down", () => {
    // Hand-derived: roundHalfAway(3.4) = 3 ≥ 0 → 3
    expect(uint(3.4)).toBe(3);
  });
  it("returns 0 for uint(-0.4) — rounds to 0, which is non-negative", () => {
    // Hand-derived: roundHalfAway(-0.4) = 0 (not negative) → 0
    expect(uint(-0.4)).toBe(0);
  });
  it("throws RangeError for uint(-0.5) — rounds to -1 (negative → CEL error)", () => {
    // Hand-derived: roundHalfAway(-0.5) = -1 < 0 → CEL uint(-1) errors → throw
    expect(() => uint(-0.5)).toThrow(RangeError);
  });
  it("throws RangeError for uint(-2.5) — rounds to -3 (was wrongly clamped to 0)", () => {
    // Hand-derived: roundHalfAway(-2.5) = -3 < 0 → CEL uint(-3) errors → throw
    expect(() => uint(-2.5)).toThrow(RangeError);
  });
  it("throws RangeError for uint(-100) — clearly negative integer input", () => {
    // Hand-derived: roundHalfAway(-100) = -100 < 0 → throw
    expect(() => uint(-100)).toThrow(RangeError);
  });
  it("throws RangeError for uint(-1) — integer negative input", () => {
    expect(() => uint(-1)).toThrow(RangeError);
  });
});

describe("double() — identity coercion (unchanged)", () => {
  it("preserves fractional values", () => {
    expect(double(2.5)).toBe(2.5);
    expect(double("3.14")).toBe(3.14);
  });
});
