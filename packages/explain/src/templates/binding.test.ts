/**
 * Tests for the binding template builders:
 *   - tryBuildBinding: const-decl chains, IIFE lifts, destructuring
 *   - tryBuildBindingPhrase: ?? / ?. seam fusion (FallbackPhrase)
 *
 * Tests use explainSource end-to-end. Because sibling leaf templates (comparison,
 * membership, predicate, booleanField) may not be merged yet, body-kind
 * assertions are deliberately tolerant (assert "not opaque with reason block-shape",
 * or just assert whereBinding structure) rather than asserting the exact body kind.
 *
 * @see spec/20-lowering.md § Block-body const-decl chain
 * @see spec/20-lowering.md § IIFE→cel.bind lift
 * @see spec/20-lowering.md § Destructuring bindings
 * @see docs/superpowers/specs/2026-06-12-expression-explanations-design.md § whereBinding
 */
import { describe, expect, it } from "vitest";
import { explainSource, type ExplanationResult } from "../index.js";

// ---------------------------------------------------------------------------
// Test helper
// ---------------------------------------------------------------------------

/**
 * Builds a complete single-zone source, runs explainSource, and returns
 * the ExplanationResult — asserting there is exactly one zone.
 */
function zoneOf(contextType: string, body: string): ExplanationResult {
  const src = [
    `import { expr } from "@mike-north/celscript-core";`,
    `type Context = ${contextType};`,
    `export default expr<Context>((ctx) => ${body});`,
  ].join("\n");
  const results = explainSource(src);
  if (results.length !== 1) {
    throw new Error(`Expected 1 zone, got ${results.length.toString()}`);
  }
  const result = results[0];
  if (result === undefined) throw new Error("no zone result");
  return result;
}

// ---------------------------------------------------------------------------
// const-chain: single binding
// ---------------------------------------------------------------------------

describe("const-chain: single binding", () => {
  it("produces root kind 'whereBinding'", () => {
    // { const adult = ctx.user.age; return ctx.flag; }
    // → root.kind "whereBinding", bindings[0].name "adult", value path "user.age"
    const result = zoneOf(
      "{ user: { age: number }; flag: boolean }",
      "{ const adult = ctx.user.age; return ctx.flag; }"
    );
    expect(result.root.kind).toBe("whereBinding");
  });

  it("bindings has length 1", () => {
    const result = zoneOf(
      "{ user: { age: number }; flag: boolean }",
      "{ const adult = ctx.user.age; return ctx.flag; }"
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    expect(result.root.bindings).toHaveLength(1);
  });

  it("bindings[0].name is 'adult'", () => {
    const result = zoneOf(
      "{ user: { age: number }; flag: boolean }",
      "{ const adult = ctx.user.age; return ctx.flag; }"
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    expect(result.root.bindings[0]?.name).toBe("adult");
  });

  it("bindings[0].value is a PathPhrase for 'user.age'", () => {
    const result = zoneOf(
      "{ user: { age: number }; flag: boolean }",
      "{ const adult = ctx.user.age; return ctx.flag; }"
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const binding = result.root.bindings[0];
    expect(binding?.value.kind).toBe("path");
    if (binding?.value.kind !== "path") throw new Error("narrowing");
    expect(binding.value.path).toBe("user.age");
  });

  it("body is a ClauseNode (not undefined)", () => {
    const result = zoneOf(
      "{ user: { age: number }; flag: boolean }",
      "{ const adult = ctx.user.age; return ctx.flag; }"
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    expect(result.root.body).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// const-chain: two bindings in order
// ---------------------------------------------------------------------------

describe("const-chain: two bindings", () => {
  it("produces root kind 'whereBinding'", () => {
    const result = zoneOf(
      "{ x: number; y: number; flag: boolean }",
      "{ const a = ctx.x; const b = ctx.y; return ctx.flag; }"
    );
    expect(result.root.kind).toBe("whereBinding");
  });

  it("preserves order: bindings[0].name='a', bindings[1].name='b'", () => {
    const result = zoneOf(
      "{ x: number; y: number; flag: boolean }",
      "{ const a = ctx.x; const b = ctx.y; return ctx.flag; }"
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    expect(result.root.bindings).toHaveLength(2);
    expect(result.root.bindings[0]?.name).toBe("a");
    expect(result.root.bindings[1]?.name).toBe("b");
  });

  it("bindings[0].value path is 'x'", () => {
    const result = zoneOf(
      "{ x: number; y: number; flag: boolean }",
      "{ const a = ctx.x; const b = ctx.y; return ctx.flag; }"
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b0 = result.root.bindings[0];
    expect(b0?.value.kind).toBe("path");
    if (b0?.value.kind !== "path") throw new Error("narrowing");
    expect(b0.value.path).toBe("x");
  });

  it("bindings[1].value path is 'y'", () => {
    const result = zoneOf(
      "{ x: number; y: number; flag: boolean }",
      "{ const a = ctx.x; const b = ctx.y; return ctx.flag; }"
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b1 = result.root.bindings[1];
    expect(b1?.value.kind).toBe("path");
    if (b1?.value.kind !== "path") throw new Error("narrowing");
    expect(b1.value.path).toBe("y");
  });
});

// ---------------------------------------------------------------------------
// IIFE lift
// ---------------------------------------------------------------------------

describe("IIFE lift", () => {
  it("produces root kind 'whereBinding'", () => {
    // ((u) => u.role === "x" ? ctx.a : ctx.b)(ctx.user)
    const result = zoneOf(
      "{ user: { role: string }; a: boolean; b: boolean }",
      '((u) => u.role === "x" ? ctx.a : ctx.b)(ctx.user)'
    );
    expect(result.root.kind).toBe("whereBinding");
  });

  it("bindings[0].name is 'u'", () => {
    const result = zoneOf(
      "{ user: { role: string }; a: boolean; b: boolean }",
      '((u) => u.role === "x" ? ctx.a : ctx.b)(ctx.user)'
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    expect(result.root.bindings[0]?.name).toBe("u");
  });

  it("bindings[0].value is a PathPhrase for 'user'", () => {
    const result = zoneOf(
      "{ user: { role: string }; a: boolean; b: boolean }",
      '((u) => u.role === "x" ? ctx.a : ctx.b)(ctx.user)'
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b0 = result.root.bindings[0];
    expect(b0?.value.kind).toBe("path");
    if (b0?.value.kind !== "path") throw new Error("narrowing");
    expect(b0.value.path).toBe("user");
  });

  it("body is defined (may be ifThenElse, comparison, or opaque depending on merged templates)", () => {
    const result = zoneOf(
      "{ user: { role: string }; a: boolean; b: boolean }",
      '((u) => u.role === "x" ? ctx.a : ctx.b)(ctx.user)'
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    expect(result.root.body).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Destructuring with default → FallbackPhrase
// ---------------------------------------------------------------------------

describe("object destructuring: default value → FallbackPhrase", () => {
  it("produces root kind 'whereBinding'", () => {
    // { const { role = "guest" } = ctx.user; return ctx.flag; }
    const result = zoneOf(
      "{ user: { role?: string }; flag: boolean }",
      '{ const { role = "guest" } = ctx.user; return ctx.flag; }'
    );
    expect(result.root.kind).toBe("whereBinding");
  });

  it("bindings has length 1 and name is 'role'", () => {
    const result = zoneOf(
      "{ user: { role?: string }; flag: boolean }",
      '{ const { role = "guest" } = ctx.user; return ctx.flag; }'
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    expect(result.root.bindings).toHaveLength(1);
    expect(result.root.bindings[0]?.name).toBe("role");
  });

  it("bindings[0].value.kind is 'fallback'", () => {
    const result = zoneOf(
      "{ user: { role?: string }; flag: boolean }",
      '{ const { role = "guest" } = ctx.user; return ctx.flag; }'
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b0 = result.root.bindings[0];
    expect(b0?.value.kind).toBe("fallback");
  });

  it("fallback.primary is a PathPhrase for 'user.role'", () => {
    const result = zoneOf(
      "{ user: { role?: string }; flag: boolean }",
      '{ const { role = "guest" } = ctx.user; return ctx.flag; }'
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b0 = result.root.bindings[0];
    if (b0?.value.kind !== "fallback") throw new Error("narrowing");
    expect(b0.value.primary.kind).toBe("path");
    if (b0.value.primary.kind !== "path") throw new Error("narrowing");
    expect(b0.value.primary.path).toBe("user.role");
  });

  it("fallback.fallback is a LiteralPhrase for 'guest'", () => {
    const result = zoneOf(
      "{ user: { role?: string }; flag: boolean }",
      '{ const { role = "guest" } = ctx.user; return ctx.flag; }'
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b0 = result.root.bindings[0];
    if (b0?.value.kind !== "fallback") throw new Error("narrowing");
    expect(b0.value.fallback.kind).toBe("literal");
    if (b0.value.fallback.kind !== "literal") throw new Error("narrowing");
    expect(b0.value.fallback.value).toBe("guest");
  });

  it("fallback.simplified includes 'fallback-collapsed'", () => {
    const result = zoneOf(
      "{ user: { role?: string }; flag: boolean }",
      '{ const { role = "guest" } = ctx.user; return ctx.flag; }'
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b0 = result.root.bindings[0];
    if (b0?.value.kind !== "fallback") throw new Error("narrowing");
    expect(b0.value.simplified).toContain("fallback-collapsed");
  });

  it("result.markers includes 'fallback-collapsed' (propagated to top level)", () => {
    const result = zoneOf(
      "{ user: { role?: string }; flag: boolean }",
      '{ const { role = "guest" } = ctx.user; return ctx.flag; }'
    );
    expect(result.markers).toContain("fallback-collapsed");
  });
});

// ---------------------------------------------------------------------------
// Context destructure elision
// ---------------------------------------------------------------------------

describe("context destructure elision", () => {
  it("{ const { user } = ctx; return ctx.flag; } — root is NOT 'whereBinding' (binding elided, returns null)", () => {
    // The only binding is a pure identity from ctx → binding elided → builder returns null
    // The walker's block path falls through to opaque with reason "block-shape"
    // (or the { return E } path if the block has only the return — but here it has
    // the const stmt too, so block-shape opaque is expected).
    const result = zoneOf(
      "{ user: { name: string }; flag: boolean }",
      "{ const { user } = ctx; return ctx.flag; }"
    );
    // Since the only binding is elided → tryBuildBinding returns null
    // → walker produces opaque with "block-shape" reason
    expect(result.root.kind).not.toBe("whereBinding");
  });

  it("elision result does not throw", () => {
    expect(() => {
      zoneOf(
        "{ user: { name: string }; flag: boolean }",
        "{ const { user } = ctx; return ctx.flag; }"
      );
    }).not.toThrow();
  });

  it("elision result produces an opaque clause (block-shape) since block has >1 stmt", () => {
    const result = zoneOf(
      "{ user: { name: string }; flag: boolean }",
      "{ const { user } = ctx; return ctx.flag; }"
    );
    // With only identity bindings elided, tryBuildBinding returns null.
    // The block has >1 statement so the { return E } path doesn't match.
    // → opaque with reason "block-shape"
    expect(result.root.kind).toBe("opaque");
    if (result.root.kind !== "opaque") throw new Error("narrowing");
    expect(result.root.reason).toBe("block-shape");
  });
});

// ---------------------------------------------------------------------------
// FallbackPhrase via ?? (phrase-level builder)
// ---------------------------------------------------------------------------

describe("FallbackPhrase via ?? in binding value", () => {
  it("{ const v = ctx.a ?? ctx.b; return ctx.flag; } — bindings[0].value.kind is 'fallback'", () => {
    // The phrase builder for ?? runs on ctx.a ?? ctx.b in phrase position.
    const result = zoneOf(
      "{ a: string | null; b: string; flag: boolean }",
      "{ const v = ctx.a ?? ctx.b; return ctx.flag; }"
    );
    expect(result.root.kind).toBe("whereBinding");
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b0 = result.root.bindings[0];
    expect(b0?.value.kind).toBe("fallback");
  });

  it("fallback.primary path is 'a'", () => {
    const result = zoneOf(
      "{ a: string | null; b: string; flag: boolean }",
      "{ const v = ctx.a ?? ctx.b; return ctx.flag; }"
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b0 = result.root.bindings[0];
    if (b0?.value.kind !== "fallback") throw new Error("narrowing");
    expect(b0.value.primary.kind).toBe("path");
    if (b0.value.primary.kind !== "path") throw new Error("narrowing");
    expect(b0.value.primary.path).toBe("a");
  });

  it("fallback.fallback path is 'b'", () => {
    const result = zoneOf(
      "{ a: string | null; b: string; flag: boolean }",
      "{ const v = ctx.a ?? ctx.b; return ctx.flag; }"
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b0 = result.root.bindings[0];
    if (b0?.value.kind !== "fallback") throw new Error("narrowing");
    expect(b0.value.fallback.kind).toBe("path");
    if (b0.value.fallback.kind !== "path") throw new Error("narrowing");
    expect(b0.value.fallback.path).toBe("b");
  });

  it("fallback.simplified includes 'fallback-collapsed'", () => {
    const result = zoneOf(
      "{ a: string | null; b: string; flag: boolean }",
      "{ const v = ctx.a ?? ctx.b; return ctx.flag; }"
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b0 = result.root.bindings[0];
    if (b0?.value.kind !== "fallback") throw new Error("narrowing");
    expect(b0.value.simplified).toContain("fallback-collapsed");
  });

  it("result.markers includes 'fallback-collapsed'", () => {
    const result = zoneOf(
      "{ a: string | null; b: string; flag: boolean }",
      "{ const v = ctx.a ?? ctx.b; return ctx.flag; }"
    );
    expect(result.markers).toContain("fallback-collapsed");
  });
});

// ---------------------------------------------------------------------------
// Rest destructure bail-out → opaque
// ---------------------------------------------------------------------------

describe("rest destructure bail-out → opaque", () => {
  it("does not throw", () => {
    expect(() => {
      zoneOf(
        "{ obj: { a: string; b: string }; flag: boolean }",
        "{ const { a, ...rest } = ctx.obj; return ctx.flag; }"
      );
    }).not.toThrow();
  });

  it("produces root kind 'opaque' with reason 'block-shape' (tryBuildBinding returns null for rest)", () => {
    // The rest element causes tryBuildBinding to return null.
    // Walker then falls to { return E } check — fails (>1 stmt) → opaque "block-shape".
    const result = zoneOf(
      "{ obj: { a: string; b: string }; flag: boolean }",
      "{ const { a, ...rest } = ctx.obj; return ctx.flag; }"
    );
    expect(result.root.kind).toBe("opaque");
    if (result.root.kind !== "opaque") throw new Error("narrowing");
    expect(result.root.reason).toBe("block-shape");
  });
});

// ---------------------------------------------------------------------------
// WhereBindingClause structure invariants
// ---------------------------------------------------------------------------

describe("whereBinding templateId", () => {
  it("templateId is 'whereBinding'", () => {
    const result = zoneOf("{ x: number; flag: boolean }", "{ const v = ctx.x; return ctx.flag; }");
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    expect(result.root.templateId).toBe("whereBinding");
  });
});

describe("whereBinding tsRange is set", () => {
  it("tsRange.end > tsRange.start", () => {
    const result = zoneOf("{ x: number; flag: boolean }", "{ const v = ctx.x; return ctx.flag; }");
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    expect(result.root.tsRange.end).toBeGreaterThan(result.root.tsRange.start);
  });
});

describe("whereBinding bindings tsRange", () => {
  it("each binding tsRange.end > tsRange.start", () => {
    const result = zoneOf("{ x: number; flag: boolean }", "{ const v = ctx.x; return ctx.flag; }");
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    for (const binding of result.root.bindings) {
      expect(binding.tsRange.end).toBeGreaterThan(binding.tsRange.start);
    }
  });
});

// ---------------------------------------------------------------------------
// FallbackPhrase (phrase-level): standalone ?? expression
// ---------------------------------------------------------------------------

describe("FallbackPhrase standalone: top-level ?? as comparison operand", () => {
  it("does not throw when ?? appears in an expression context", () => {
    // The ?? is a phrase inside a comparison; the comparison template will
    // handle the binary expression but both sides go through buildPhrase.
    expect(() => {
      zoneOf("{ a: string | null; flag: boolean }", '(ctx.a ?? "default") === "admin"');
    }).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// templateId on FallbackPhrase
// ---------------------------------------------------------------------------

describe("FallbackPhrase templateId", () => {
  it("templateId is 'phrase.fallback' for ?? phrase", () => {
    const result = zoneOf(
      "{ a: string | null; b: string; flag: boolean }",
      "{ const v = ctx.a ?? ctx.b; return ctx.flag; }"
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b0 = result.root.bindings[0];
    if (b0?.value.kind !== "fallback") throw new Error("narrowing");
    expect(b0.value.templateId).toBe("phrase.fallback");
  });

  it("templateId is 'phrase.fallback' for destructuring default", () => {
    const result = zoneOf(
      "{ user: { role?: string }; flag: boolean }",
      '{ const { role = "guest" } = ctx.user; return ctx.flag; }'
    );
    if (result.root.kind !== "whereBinding") throw new Error("narrowing");
    const b0 = result.root.bindings[0];
    if (b0?.value.kind !== "fallback") throw new Error("narrowing");
    expect(b0.value.templateId).toBe("phrase.fallback");
  });
});
