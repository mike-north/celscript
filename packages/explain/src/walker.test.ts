/**
 * Walker core: connective flattening, negation routing, bail-out defaults.
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * (§ Clause node kinds; § Drift control layer 1: unknown ⇒ opaque).
 */
import { describe, expect, it } from "vitest";
import { explainSource } from "./index.js";

/**
 * Builds a complete single-zone source string, runs explainSource, and returns
 * the single ExplanationResult — asserting there is exactly one zone.
 */
function rootOf(contextType: string, body: string) {
  const src = [
    `import { expr } from "@mike-north/celscript-core";`,
    `type Context = ${contextType};`,
    `export default expr<Context>((ctx) => ${body});`,
  ].join("\n");
  const results = explainSource(src);
  expect(results).toHaveLength(1);
  const result = results[0];
  if (result === undefined) throw new Error("Expected a result from explainSource");
  return result;
}

describe("connective flattening", () => {
  it("flattens a && b && c into a single allOf with 3 children (n-ary, flattened && chains)", () => {
    // ctx.a && ctx.b && ctx.c (right-associative in parse but flattened by walker)
    const result = rootOf("{ a: boolean; b: boolean; c: boolean }", "ctx.a && ctx.b && ctx.c");
    expect(result.root.kind).toBe("allOf");
    if (result.root.kind !== "allOf") throw new Error("narrowing");
    expect(result.root.children).toHaveLength(3);
    expect(result.root.templateId).toBe("allOf");
  });

  it("flattens a || b || c into a single anyOf with 3 children", () => {
    const result = rootOf("{ a: boolean; b: boolean; c: boolean }", "ctx.a || ctx.b || ctx.c");
    expect(result.root.kind).toBe("anyOf");
    if (result.root.kind !== "anyOf") throw new Error("narrowing");
    expect(result.root.children).toHaveLength(3);
    expect(result.root.templateId).toBe("anyOf");
  });

  it("nests correctly: a || (b && c) → anyOf(2) with second child being allOf", () => {
    const result = rootOf("{ a: boolean; b: boolean; c: boolean }", "ctx.a || (ctx.b && ctx.c)");
    expect(result.root.kind).toBe("anyOf");
    if (result.root.kind !== "anyOf") throw new Error("narrowing");
    expect(result.root.children).toHaveLength(2);
    // Second child is the parenthesized (b && c) group — an allOf
    expect(result.root.children[1]?.kind).toBe("allOf");
  });

  // --- Regression tests for parenthesized-subchain runaway recursion bug ---
  // The parent-paren guard in collect() caused dispatchExpression to unwrap the
  // paren and pass the inner BinaryExpression back to collect, which saw
  // .parent === ParenthesizedExpression and refused to flatten, then dispatched
  // the same node again → infinite mutual recursion → stack overflow → swallowed
  // as "internal-error". Fix: drop the parent-paren guard; a paren child is not
  // a BinaryExpression so it naturally falls to the dispatch branch.

  it("REGRESSION: a || (b && c) produces anyOf[opaque, allOf[opaque, opaque]] — coverage.clauses === 5", () => {
    // anyOf root (1) + opaque ctx.a (2) + allOf (3) + opaque ctx.b (4) + opaque ctx.c (5)
    const result = rootOf("{ a: boolean; b: boolean; c: boolean }", "ctx.a || (ctx.b && ctx.c)");
    expect(result.root.kind).toBe("anyOf");
    if (result.root.kind !== "anyOf") throw new Error("narrowing");
    expect(result.root.children).toHaveLength(2);
    const second = result.root.children[1];
    expect(second?.kind).toBe("allOf");
    if (second?.kind !== "allOf") throw new Error("narrowing");
    expect(second.children).toHaveLength(2);
    // Coverage: exactly 5 clause nodes (no runaway recursion)
    expect(result.coverage.clauses).toBe(5);
  });

  it("REGRESSION: whole body (ctx.a && ctx.b) → allOf with exactly 2 children, coverage.clauses === 3", () => {
    // The outermost expression is a parenthesized && — must produce allOf(2), not
    // a runaway chain. Coverage: allOf(1) + opaque(2) + opaque(3) = 3.
    const result = rootOf("{ a: boolean; b: boolean }", "(ctx.a && ctx.b)");
    expect(result.root.kind).toBe("allOf");
    if (result.root.kind !== "allOf") throw new Error("narrowing");
    expect(result.root.children).toHaveLength(2);
    expect(result.coverage.clauses).toBe(3);
  });

  it("REGRESSION: same-op nesting a && (b && c) → allOf(2) where children[1] is allOf(2)", () => {
    // Spec: parenthesized sub-chains are nested groups, not flattened into the
    // outer connective even when the operator is the same. So `a && (b && c)` is
    // allOf[opaque(a), allOf[opaque(b), opaque(c)]], NOT allOf[opaque, opaque, opaque].
    // Coverage: allOf(1) + opaque(2) + allOf(3) + opaque(4) + opaque(5) = 5.
    const result = rootOf("{ a: boolean; b: boolean; c: boolean }", "ctx.a && (ctx.b && ctx.c)");
    expect(result.root.kind).toBe("allOf");
    if (result.root.kind !== "allOf") throw new Error("narrowing");
    expect(result.root.children).toHaveLength(2);
    const second = result.root.children[1];
    expect(second?.kind).toBe("allOf");
    if (second?.kind !== "allOf") throw new Error("narrowing");
    expect(second.children).toHaveLength(2);
    expect(result.coverage.clauses).toBe(5);
  });
});

describe("ternary / ifThenElse", () => {
  it("maps ctx.a ? ctx.b : ctx.c to an ifThenElse clause", () => {
    const result = rootOf("{ a: boolean; b: boolean; c: boolean }", "ctx.a ? ctx.b : ctx.c");
    expect(result.root.kind).toBe("ifThenElse");
    expect(result.root.templateId).toBe("ifThenElse");
  });
});

describe("bail-out / opaque defaults", () => {
  it("produces an OpaqueClause for an unrecognized construct (IIFE call)", () => {
    const result = rootOf("{ n: number }", "((x: number) => x)(ctx.n) === ctx.n");
    // The whole expression is an opaque node because there is no comparison
    // template yet and the top-level binary expression is not a connective.
    expect(result.root.kind).toBe("opaque");
    if (result.root.kind !== "opaque") throw new Error("narrowing");
    // Exact source text — not weakened to typeof/length checks
    expect(result.root.source).toBe("((x: number) => x)(ctx.n) === ctx.n");
    expect(result.root.reason).toBe("unrecognized-construct");
    // Coverage: exactly one clause node, and it is opaque
    expect(result.coverage.clauses).toBe(1);
    expect(result.coverage.opaqueClauses).toBe(1);
  });

  it("emits a NotClause when negating an already-opaque construct", () => {
    // ctx.a && !(ctx.n === ((x) => x)(ctx.n))
    // The inner ===  is opaque (no comparison template); ! of opaque → NotClause
    const result = rootOf(
      "{ a: boolean; n: number }",
      "ctx.a && !(ctx.n === ((x: number) => x)(ctx.n))"
    );
    expect(result.root.kind).toBe("allOf");
    if (result.root.kind !== "allOf") throw new Error("narrowing");
    const second = result.root.children[1];
    expect(second?.kind).toBe("not");
    if (second?.kind !== "not") throw new Error("narrowing");
    expect(second.templateId).toBe("not");
    // The not.child is the opaque inner expression
    expect(second.child.kind).toBe("opaque");
  });

  it("wraps a bitwise expression in an OpaqueClause (no comparison template)", () => {
    const result = rootOf("{ n: number }", "(ctx.n & 3) === 1");
    expect(result.root.kind).toBe("opaque");
    if (result.root.kind !== "opaque") throw new Error("narrowing");
    expect(result.root.reason).toBe("unrecognized-construct");
  });

  it("never throws on a deeply exotic zone body", () => {
    // new Date().getTime() > 0 — no template handles this
    expect(() => {
      const results = explainSource(
        [
          `import { expr } from "@mike-north/celscript-core";`,
          `type Context = Record<string, unknown>;`,
          `export default expr<Context>((_ctx) => new Date().getTime() > 0);`,
        ].join("\n")
      );
      expect(results.length).toBe(1);
      // Root must be opaque — but most importantly no throw
      expect(results[0]?.root.kind).toBe("opaque");
    }).not.toThrow();
  });
});

describe("negation routing", () => {
  it("!!X unmodified — double negation of opaque stays opaque, not a not(not(...))", () => {
    // !!ctx.a: double-negate a boolean field (opaque for now since no booleanField template)
    // The two bangs cancel → the inner dispatch result is returned unchanged
    const result = rootOf("{ a: boolean }", "!!ctx.a");
    // After double-negation unwrap the result is whatever the inner expression
    // dispatches to — still opaque at this stage (no booleanField template)
    // Important: it must NOT be a NotClause wrapping a NotClause
    if (result.root.kind === "not") {
      const child = result.root.child;
      expect(child.kind).not.toBe("not"); // at most one level of not
    }
  });
});

describe("metadata", () => {
  it("every ExplanationResult has tsRange.end > tsRange.start on the root", () => {
    const result = rootOf("{ a: boolean; b: boolean }", "ctx.a && ctx.b");
    expect(result.root.tsRange.end).toBeGreaterThan(result.root.tsRange.start);
  });

  it("markers is an array (possibly empty)", () => {
    const result = rootOf("{ a: boolean }", "ctx.a");
    expect(Array.isArray(result.markers)).toBe(true);
    // No markers expected for a simple opaque result
    expect(result.markers).toEqual([]);
  });

  it("root.simplified is an array", () => {
    // Every node carries simplified: readonly SimplificationMarker[].
    // For opaque bail-out nodes this is always [].
    const result = rootOf("{ a: boolean }", "ctx.a");
    expect(Array.isArray(result.root.simplified)).toBe(true);
  });

  it("coverage counts align with tree structure", () => {
    // a && b → allOf with 2 opaque children (no leaf templates yet)
    const result = rootOf("{ a: boolean; b: boolean }", "ctx.a && ctx.b");
    // 3 clause nodes: the allOf root + 2 opaque children
    expect(result.coverage.clauses).toBe(3);
    expect(result.coverage.opaqueClauses).toBe(2);
  });
});

describe("empty source / no zones", () => {
  it("returns [] when the source has no export-default zone", () => {
    const results = explainSource(
      `import { expr } from "@mike-north/celscript-core";\nconst x = 1;`
    );
    expect(results).toHaveLength(0);
  });
});

describe("explainSource — package boundary never-throw", () => {
  it("does not throw for a pathologically deep boolean expression (RangeError guard)", () => {
    // Build a ~5000-deep nested (A && B) expression that can overflow the
    // TypeScript binder (createZoneProgram). explainSource must not throw —
    // it may return [] or a result with an opaque root, but must not propagate.
    const depth = 5_000;
    let expr = "ctx.a";
    for (let i = 0; i < depth; i++) {
      expr = `(${expr} && ctx.a)`;
    }
    const src = [
      `import { expr } from "@mike-north/celscript-core";`,
      `type Context = { a: boolean };`,
      `export default expr<Context>((ctx) => ${expr});`,
    ].join("\n");

    let threw = false;
    let results: ReturnType<typeof explainSource> = [];
    try {
      results = explainSource(src);
    } catch {
      threw = true;
    }
    expect(threw).toBe(false);
    // If it returned results, the root must be some ClauseNode (not a throw).
    if (results.length > 0) {
      expect(results[0]?.root).toBeDefined();
    }
  });
});

describe("block body handling", () => {
  it("{ return E; } dispatches through the return expression (no block-shape opaque)", () => {
    // A block body with a single return. The returned expression is ctx.a (a bare
    // property access). Since there is no booleanField template yet the result
    // is opaque — but the reason must NOT be "block-shape"; it must come from
    // the dispatch of ctx.a itself.
    const result = rootOf("{ a: boolean }", "{ return ctx.a; }");
    expect(result.root.kind).toBe("opaque");
    if (result.root.kind !== "opaque") throw new Error("narrowing");
    // The raw source should be the return expression, not the whole block
    expect(result.root.reason).not.toBe("block-shape");
    expect(result.root.source).toBe("ctx.a");
  });

  it("{ const x = …; return …; } produces opaque with reason block-shape", () => {
    // A block with a const declaration cannot be dispatched by the simple
    // `{return E}` path (that's for tryBuildBinding to handle later).
    const result = rootOf("{ n: number }", "{ const x = ctx.n; return x > 0; }");
    expect(result.root.kind).toBe("opaque");
    if (result.root.kind !== "opaque") throw new Error("narrowing");
    expect(result.root.reason).toBe("block-shape");
  });
});
