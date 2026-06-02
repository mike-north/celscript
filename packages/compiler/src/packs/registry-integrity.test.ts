/**
 * Guards that the real first-party PACK_REGISTRY satisfies all structural
 * invariants. This is the CI gate that catches a malformed pack graph before
 * it ever reaches a user compile. (Empty registry in Phase 1; meaningful as
 * packs are added in later phases.)
 */
import { describe, it, expect } from "vitest";
import { PACK_REGISTRY, validateRegistry } from "./registry.js";

describe("PACK_REGISTRY integrity", () => {
  it("passes validateRegistry", () => {
    expect(() => { validateRegistry(PACK_REGISTRY); }).not.toThrow();
  });
});
