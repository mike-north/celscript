import { describe, expect, it } from "vitest";
import { bytes, duration, timestamp } from "./branded.js";

describe("branded constructors", () => {
  // The brand exists at the type level only. The runtime behavior is the
  // identity function so the JS evaluator used by `expr(...).eval(ctx)` for
  // local zone testing sees plain strings, matching what the compiled CEL
  // operates on.
  it("timestamp() is the identity function", () => {
    expect(timestamp("2026-01-01T00:00:00Z")).toBe("2026-01-01T00:00:00Z");
  });

  it("duration() is the identity function", () => {
    expect(duration("60s")).toBe("60s");
  });

  it("bytes() is the identity function", () => {
    expect(bytes("hello")).toBe("hello");
  });

  it("two timestamps with the same ISO compare equal at runtime", () => {
    // P1 sanity check: equality on the wrapped strings agrees with what the
    // CEL evaluator does on `timestamp("...") == timestamp("...")`. The
    // JS-side identity makes the local evaluator faithful to the CEL side.
    expect(timestamp("2026-01-01T00:00:00Z") === timestamp("2026-01-01T00:00:00Z")).toBe(
      true,
    );
  });
});
