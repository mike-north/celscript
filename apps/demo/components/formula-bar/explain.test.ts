/**
 * Tests for the EXPLAIN map and `describeToken` lookup.
 *
 * Verifies:
 *   - Every `RenderTokenKind` value has an entry in the EXPLAIN map (either
 *     an Explanation or an explicit null for no-tooltip kinds like `punct`).
 *   - `describeToken` returns the correct base entry for sampled kinds.
 *   - Per-macro-name overrides work for `arrayMacro` tokens.
 *   - Per-opKind overrides work for `op` tokens.
 *   - `localBinding` override returns distinct semantics from `binding`.
 *   - Unknown kinds return `null` gracefully.
 */

import { describe, it, expect } from "vitest";
import { describeToken, explainedKinds } from "./explain";
import type { RenderTokenKind } from "@mike-north/celscript-chip-ast";

// ---------------------------------------------------------------------------
// All RenderTokenKind values — kept in sync with flatten.ts
// ---------------------------------------------------------------------------

/**
 * The exhaustive list of `RenderTokenKind` values as defined in
 * `packages/chip-ast/src/flatten.ts`. Copied here so the test can verify the
 * EXPLAIN map covers every kind.
 */
const ALL_RENDER_TOKEN_KINDS: RenderTokenKind[] = [
  "ctx",
  "ident",
  "binding",
  "param",
  "string",
  "number",
  "bool",
  "null",
  "template",
  "memberSeg",
  "indexSeg",
  "op",
  "unary",
  "paren",
  "punct",
  "method",
  "arrayMacro",
  "builtin",
  "arrow",
  "keyword",
  "placeholder",
  "error",
];

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("explainedKinds", () => {
  it("covers every RenderTokenKind (exhaustiveness check)", () => {
    const explained = explainedKinds();
    for (const kind of ALL_RENDER_TOKEN_KINDS) {
      expect(
        explained.has(kind),
        `RenderTokenKind "${kind}" is missing from EXPLAIN map`,
      ).toBe(true);
    }
  });
});

describe("describeToken", () => {
  describe("base entries", () => {
    it("returns a non-null entry for ctx", () => {
      const info = describeToken("ctx");
      expect(info).not.toBeNull();
      expect(info?.kind).toBe("context parameter");
    });

    it("returns a non-null entry for binding", () => {
      const info = describeToken("binding");
      expect(info).not.toBeNull();
      expect(info?.kind).toBe("destructured binding");
    });

    it("returns null for punct (intentional no-tooltip)", () => {
      const info = describeToken("punct");
      expect(info).toBeNull();
    });

    it("returns a non-null entry for memberSeg", () => {
      const info = describeToken("memberSeg");
      expect(info).not.toBeNull();
      expect(info?.kind).toBe("member access");
    });

    it("returns a non-null entry for string", () => {
      const info = describeToken("string");
      expect(info).not.toBeNull();
      expect(info?.title).toBe("string");
    });

    it("returns a non-null entry for arrow", () => {
      const info = describeToken("arrow");
      expect(info).not.toBeNull();
      expect(info?.title).toBe("=>");
    });

    it("returns a non-null entry for error", () => {
      const info = describeToken("error");
      expect(info).not.toBeNull();
      expect(info?.kind).toBe("error");
    });

    it("returns a non-null entry for placeholder (Tier 3)", () => {
      const info = describeToken("placeholder");
      expect(info).not.toBeNull();
      expect(info?.kind).toBe("collapsed construct");
    });
  });

  describe("localBinding override", () => {
    it("returns different semantics for binding when isLocalBinding=true", () => {
      const binding = describeToken("binding");
      const local = describeToken("binding", { isLocalBinding: true });
      expect(local).not.toBeNull();
      expect(local?.kind).toBe("local binding");
      expect(local?.kind).not.toBe(binding?.kind);
    });

    it("local binding body mentions it has no ctx. prefix", () => {
      const local = describeToken("binding", { isLocalBinding: true });
      expect(local?.body).toContain("ctx.");
    });
  });

  describe("arrayMacro per-name overrides", () => {
    it("returns .some override with CEL exists lowering", () => {
      const info = describeToken("arrayMacro", { macroName: "some" });
      expect(info).not.toBeNull();
      expect(info?.title).toBe(".some");
      expect(info?.cel).toBe("array.exists(x, predicate)");
    });

    it("returns .every override with CEL all lowering", () => {
      const info = describeToken("arrayMacro", { macroName: "every" });
      expect(info?.title).toBe(".every");
      expect(info?.cel).toBe("array.all(x, predicate)");
    });

    it("returns .filter override", () => {
      const info = describeToken("arrayMacro", { macroName: "filter" });
      expect(info?.title).toBe(".filter");
    });

    it("returns .includes override with membership CEL", () => {
      const info = describeToken("arrayMacro", { macroName: "includes" });
      expect(info?.cel).toBe("value in array");
    });

    it("falls back to base arrayMacro entry for unknown macro name", () => {
      const info = describeToken("arrayMacro", { macroName: "unknownMacro" });
      expect(info).not.toBeNull();
      expect(info?.kind).toBe("array macro");
      // No per-name cel entry
      expect(info?.cel).toBeUndefined();
    });

    it("returns base arrayMacro when no macroName is provided", () => {
      const info = describeToken("arrayMacro");
      expect(info).not.toBeNull();
      expect(info?.title).toBe("array macro");
    });
  });

  describe("op per-opKind overrides", () => {
    it("returns nullish coalescing entry for opKind=nullish", () => {
      const info = describeToken("op", { opKind: "nullish" });
      expect(info).not.toBeNull();
      expect(info?.title).toBe("??");
      expect(info?.cel).toBeDefined();
    });

    it("returns logical entry for opKind=logical", () => {
      const info = describeToken("op", { opKind: "logical" });
      expect(info?.title).toBe("logical");
    });

    it("returns equality entry for opKind=equality", () => {
      const info = describeToken("op", { opKind: "equality" });
      expect(info?.title).toBe("===");
    });

    it("falls back to base operator entry for unknown opKind", () => {
      const info = describeToken("op", { opKind: "someUnknownOp" });
      expect(info).not.toBeNull();
      expect(info?.kind).toBe("operator");
    });

    it("returns base operator entry when no opKind is provided", () => {
      const info = describeToken("op");
      expect(info).not.toBeNull();
      expect(info?.title).toBe("operator");
    });
  });

  describe("negative cases", () => {
    it("returns null for a completely unknown kind string", () => {
      // @ts-expect-error — intentionally passing an invalid kind to test
      // the runtime fallback path in describeToken (EXPLAIN_BASE lookup miss).
      const info = describeToken("notAKindAtAll");
      expect(info).toBeNull();
    });

    it("all non-null entries have non-empty kind, title, and body", () => {
      for (const kind of ALL_RENDER_TOKEN_KINDS) {
        const info = describeToken(kind);
        if (info !== null) {
          expect(info.kind.length, `kind.kind is empty for "${kind}"`).toBeGreaterThan(0);
          expect(info.title.length, `kind.title is empty for "${kind}"`).toBeGreaterThan(0);
          expect(info.body.length, `kind.body is empty for "${kind}"`).toBeGreaterThan(0);
        }
      }
    });
  });
});
