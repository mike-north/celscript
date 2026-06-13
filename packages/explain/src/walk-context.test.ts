/**
 * Tests for WalkContext utilities — in particular the deriveContext helper.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 */
import { describe, expect, it } from "vitest";
import type { WalkContext } from "./walk-context.js";
import { deriveContext } from "./walk-context.js";

// ---------------------------------------------------------------------------
// Minimal stub WalkContext for testing derivation helpers.
// All fields that aren't exercised by deriveContext are provided as never-called
// stubs so that TypeScript is satisfied without pulling in the full TS compiler.
// ---------------------------------------------------------------------------

function makeCtx(
  itemBindings: ReadonlyMap<string, string>,
  constBindings: ReadonlyMap<string, true>
): WalkContext {
  const ctx: WalkContext = {
    // TypeScript TypeChecker — not called by deriveContext; stubs suffice.
    checker: null as unknown as WalkContext["checker"],
    contextParamName: "ctx",
    itemBindings,
    constBindings,
    sourceFile: null as unknown as WalkContext["sourceFile"],
    dispatchClause: () => {
      throw new Error("stub dispatchClause called unexpectedly");
    },
    buildPhrase: () => {
      throw new Error("stub buildPhrase called unexpectedly");
    },
  };
  return ctx;
}

// ---------------------------------------------------------------------------
// deriveContext — itemBindings merging
// ---------------------------------------------------------------------------

describe("deriveContext — itemBindings merging", () => {
  it("preserves existing item bindings when addItemBindings is undefined", () => {
    const base = makeCtx(new Map([["x", "xDesc"]]), new Map());
    const derived = deriveContext(base, {});
    expect(derived.itemBindings).toBe(base.itemBindings);
  });

  it("adds a new item binding via array pairs", () => {
    const base = makeCtx(new Map([["x", "xDesc"]]), new Map());
    const derived = deriveContext(base, { addItemBindings: [["y", "yDesc"]] });
    expect(derived.itemBindings.get("x")).toBe("xDesc");
    expect(derived.itemBindings.get("y")).toBe("yDesc");
    expect(derived.itemBindings.size).toBe(2);
  });

  it("adds a new item binding via ReadonlyMap", () => {
    const base = makeCtx(new Map([["x", "xDesc"]]), new Map());
    const additions = new Map([["y", "yDesc"]]);
    const derived = deriveContext(base, { addItemBindings: additions });
    expect(derived.itemBindings.get("x")).toBe("xDesc");
    expect(derived.itemBindings.get("y")).toBe("yDesc");
  });

  it("new binding wins over existing on conflict (shadowing safe for nested quantifiers)", () => {
    // Nested quantifier: outer bound "item", inner also uses "item" — inner wins.
    const base = makeCtx(new Map([["item", "outer"]]), new Map());
    const derived = deriveContext(base, { addItemBindings: [["item", "inner"]] });
    expect(derived.itemBindings.get("item")).toBe("inner");
    expect(derived.itemBindings.size).toBe(1);
  });

  it("does NOT mutate the input ctx.itemBindings map", () => {
    const originalMap = new Map<string, string>([["x", "xDesc"]]);
    const base = makeCtx(originalMap, new Map());
    deriveContext(base, { addItemBindings: [["y", "yDesc"]] });
    // Original map must be unchanged.
    expect(originalMap.size).toBe(1);
    expect(originalMap.has("y")).toBe(false);
  });

  it("multiple additions via array pairs all appear in the derived context", () => {
    const base = makeCtx(new Map(), new Map());
    const derived = deriveContext(base, {
      addItemBindings: [
        ["a", "aDesc"],
        ["b", "bDesc"],
        ["c", "cDesc"],
      ],
    });
    expect(derived.itemBindings.size).toBe(3);
    expect(derived.itemBindings.get("a")).toBe("aDesc");
    expect(derived.itemBindings.get("b")).toBe("bDesc");
    expect(derived.itemBindings.get("c")).toBe("cDesc");
  });
});

// ---------------------------------------------------------------------------
// deriveContext — constBindings merging
// ---------------------------------------------------------------------------

describe("deriveContext — constBindings merging", () => {
  it("preserves existing const bindings when addConstBindings is undefined", () => {
    const base = makeCtx(new Map(), new Map([["foo", true]]));
    const derived = deriveContext(base, {});
    expect(derived.constBindings).toBe(base.constBindings);
  });

  it("adds new const bindings on top of existing ones", () => {
    const base = makeCtx(new Map(), new Map([["foo", true]]));
    const derived = deriveContext(base, { addConstBindings: ["bar", "baz"] });
    expect(derived.constBindings.get("foo")).toBe(true);
    expect(derived.constBindings.get("bar")).toBe(true);
    expect(derived.constBindings.get("baz")).toBe(true);
    expect(derived.constBindings.size).toBe(3);
  });

  it("does NOT mutate the input ctx.constBindings map", () => {
    const originalMap = new Map<string, true>([["foo", true]]);
    const base = makeCtx(new Map(), originalMap);
    deriveContext(base, { addConstBindings: ["bar"] });
    // Original map must be unchanged.
    expect(originalMap.size).toBe(1);
    expect(originalMap.has("bar")).toBe(false);
  });

  it("empty addConstBindings array leaves constBindings unchanged (same reference)", () => {
    const base = makeCtx(new Map(), new Map([["foo", true]]));
    const derived = deriveContext(base, { addConstBindings: [] });
    // No new bindings — should reuse the same map.
    expect(derived.constBindings).toBe(base.constBindings);
  });
});

// ---------------------------------------------------------------------------
// deriveContext — combined changes
// ---------------------------------------------------------------------------

describe("deriveContext — combined changes", () => {
  it("applies both addItemBindings and addConstBindings in one call", () => {
    const base = makeCtx(new Map([["old", "desc"]]), new Map([["x", true]]));
    const derived = deriveContext(base, {
      addItemBindings: [["newItem", "newDesc"]],
      addConstBindings: ["newConst"],
    });
    expect(derived.itemBindings.get("old")).toBe("desc");
    expect(derived.itemBindings.get("newItem")).toBe("newDesc");
    expect(derived.constBindings.get("x")).toBe(true);
    expect(derived.constBindings.get("newConst")).toBe(true);
  });

  it("preserves all other WalkContext fields unchanged", () => {
    const base = makeCtx(new Map(), new Map());
    const derived = deriveContext(base, { addItemBindings: [["r", "r"]] });
    expect(derived.checker).toBe(base.checker);
    expect(derived.contextParamName).toBe(base.contextParamName);
    expect(derived.sourceFile).toBe(base.sourceFile);
    expect(derived.dispatchClause).toBe(base.dispatchClause);
    expect(derived.buildPhrase).toBe(base.buildPhrase);
  });
});

// ---------------------------------------------------------------------------
// deriveContext — typical quantifier usage (integration-style)
// ---------------------------------------------------------------------------

describe("deriveContext — quantifier usage pattern", () => {
  it("quantifier body can see new item binding via derived context", () => {
    const base = makeCtx(new Map(), new Map());
    // Simulate: dispatchClause(body, deriveContext(ctx, { addItemBindings: [[itemName, itemName]] }))
    const derived = deriveContext(base, { addItemBindings: [["r", "r"]] });
    expect(derived.itemBindings.has("r")).toBe(true);
    // The base context is unaffected — critical for parallelism.
    expect(base.itemBindings.has("r")).toBe(false);
  });

  it("whereBinding body can see new const bindings via derived context", () => {
    const base = makeCtx(new Map(), new Map());
    const derived = deriveContext(base, { addConstBindings: ["adultAge", "isActive"] });
    expect(derived.constBindings.has("adultAge")).toBe(true);
    expect(derived.constBindings.has("isActive")).toBe(true);
    expect(base.constBindings.has("adultAge")).toBe(false);
  });
});
