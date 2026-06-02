/**
 * Tests for the extension-pack registry: dependency-closure resolution and
 * build-time validation.
 *
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md §2.4
 */
import { describe, it, expect } from "vitest";
import type { PackDescriptor } from "./types.js";
import { PACK_REGISTRY, resolvePacks, validateRegistry } from "./registry.js";

/** Fixture packs for tests — independent of the real (empty) PACK_REGISTRY. */
function fixture(over: Partial<PackDescriptor> & { name: string }): PackDescriptor {
  return {
    version: "1.0.0",
    celNamespace: over.name,
    summary: `${over.name} fixture`,
    dependsOn: [],
    providedFns: [],
    enables: [],
    docsMatrix: [],
    ...over,
  };
}

const decimal = fixture({ name: "decimal" });
const financial = fixture({ name: "financial", dependsOn: ["decimal"] });
const fixtureMap = new Map<string, PackDescriptor>([
  ["decimal", decimal],
  ["financial", financial],
]);

describe("resolvePacks — transitive dependency closure", () => {
  it("returns the requested pack when it has no deps", () => {
    const r = resolvePacks(["decimal"], fixtureMap);
    expect(r.ok).toBe(true);
    if (r.ok) expect([...r.enabled].sort()).toEqual(["decimal"]);
  });

  it("auto-enables a dependency (financial -> decimal)", () => {
    const r = resolvePacks(["financial"], fixtureMap);
    expect(r.ok).toBe(true);
    if (r.ok) expect([...r.enabled].sort()).toEqual(["decimal", "financial"]);
  });

  it("reports an unknown pack name as an error", () => {
    const r = resolvePacks(["nope"], fixtureMap);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.unknown).toEqual(["nope"]);
  });

  it("returns an empty set for no requested packs", () => {
    const r = resolvePacks([], fixtureMap);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.enabled.size).toBe(0);
  });

  it("reports ok:false when a dependency is transitively unreachable", () => {
    const onlyFinancial = new Map([["financial", financial]]); // decimal missing
    const r = resolvePacks(["financial"], onlyFinancial);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.unknown).toEqual(["decimal"]);
  });

  it("resolves a multi-hop chain a -> b -> c from a single request", () => {
    const a = fixture({ name: "a", dependsOn: ["b"] });
    const b = fixture({ name: "b", dependsOn: ["c"] });
    const c = fixture({ name: "c" });
    const m = new Map([["a", a], ["b", b], ["c", c]]);
    const r = resolvePacks(["a"], m);
    expect(r.ok).toBe(true);
    if (r.ok) expect([...r.enabled].sort()).toEqual(["a", "b", "c"]);
  });

  it("includes a shared dependency exactly once (diamond)", () => {
    const base = fixture({ name: "base" });
    const a = fixture({ name: "a", dependsOn: ["base"] });
    const b = fixture({ name: "b", dependsOn: ["base"] });
    const m = new Map([["base", base], ["a", a], ["b", b]]);
    const r = resolvePacks(["a", "b"], m);
    expect(r.ok).toBe(true);
    if (r.ok) expect([...r.enabled].sort()).toEqual(["a", "b", "base"]);
  });
});

describe("validateRegistry — build-time invariants", () => {
  it("accepts a well-formed registry", () => {
    expect(() => { validateRegistry(fixtureMap); }).not.toThrow();
  });

  it("rejects an unresolved dependency", () => {
    const bad = new Map([["a", fixture({ name: "a", dependsOn: ["missing"] })]]);
    expect(() => { validateRegistry(bad); }).toThrow(/unknown dependency "missing"/);
  });

  it("rejects a dependency cycle", () => {
    const bad = new Map([
      ["a", fixture({ name: "a", dependsOn: ["b"] })],
      ["b", fixture({ name: "b", dependsOn: ["a"] })],
    ]);
    expect(() => { validateRegistry(bad); }).toThrow(/cycle/i);
  });

  it("rejects two packs enabling the same capability (overlap)", () => {
    const bad = new Map([
      ["a", fixture({ name: "a", enables: ["cap.x"] })],
      ["b", fixture({ name: "b", enables: ["cap.x"] })],
    ]);
    expect(() => { validateRegistry(bad); }).toThrow(/overlapping/i);
  });

  it("accepts a diamond dependency (shared dep visited twice — not a cycle)", () => {
    const base = fixture({ name: "base" });
    const a = fixture({ name: "a", dependsOn: ["base"] });
    const b = fixture({ name: "b", dependsOn: ["base"] });
    const m = new Map([["base", base], ["a", a], ["b", b]]);
    expect(() => { validateRegistry(m); }).not.toThrow();
  });

  it("the real PACK_REGISTRY is valid (empty in Phase 1)", () => {
    expect(() => { validateRegistry(PACK_REGISTRY); }).not.toThrow();
  });
});
