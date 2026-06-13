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
  it("produces a ComparisonClause for IIFE === path — IIFE left operand becomes a code phrase", () => {
    // With the comparison template in place, === is handled. The IIFE call
    // ((x: number) => x)(ctx.n) cannot be phrased as a path, so it becomes
    // a CodePhrase — but the clause itself is a comparison, not opaque.
    const result = rootOf("{ n: number }", "((x: number) => x)(ctx.n) === ctx.n");
    expect(result.root.kind).toBe("comparison");
    if (result.root.kind !== "comparison") throw new Error("narrowing");
    expect(result.root.op).toBe("eq");
    // Left is a code phrase (the IIFE call is unphraseable)
    expect(result.root.left.kind).toBe("code");
    // Right is a path phrase (ctx.n → "n")
    expect(result.root.right.kind).toBe("path");
    // Coverage: 1 clause, 0 opaque, 1 code phrase
    expect(result.coverage.clauses).toBe(1);
    expect(result.coverage.opaqueClauses).toBe(0);
    expect(result.coverage.codePhrases).toBe(1);
  });

  it("emits a negated ComparisonClause when negating a comparison construct", () => {
    // ctx.a && !(ctx.n === ((x) => x)(ctx.n))
    // With the comparison template: the inner === produces a comparison leaf.
    // ! of a leaf toggles negated, NOT a NotClause wrapper.
    const result = rootOf(
      "{ a: boolean; n: number }",
      "ctx.a && !(ctx.n === ((x: number) => x)(ctx.n))"
    );
    expect(result.root.kind).toBe("allOf");
    if (result.root.kind !== "allOf") throw new Error("narrowing");
    const second = result.root.children[1];
    // Leaf negation: the comparison itself has negated:true, no NotClause wrapper
    expect(second?.kind).toBe("comparison");
    if (second?.kind !== "comparison") throw new Error("narrowing");
    expect(second.negated).toBe(true);
    expect(second.op).toBe("eq");
  });

  it("wraps a bitwise === in a ComparisonClause — bitwise left operand becomes code phrase", () => {
    // (ctx.n & 3) === 1: the === is handled; (ctx.n & 3) is unphraseable → code phrase.
    const result = rootOf("{ n: number }", "(ctx.n & 3) === 1");
    expect(result.root.kind).toBe("comparison");
    if (result.root.kind !== "comparison") throw new Error("narrowing");
    expect(result.root.op).toBe("eq");
    expect(result.root.left.kind).toBe("code");
    expect(result.root.right.kind).toBe("literal");
  });

  it("never throws on a deeply exotic zone body", () => {
    // new Date().getTime() > 0 — > is a comparison operator; left is a
    // call expression (code phrase), right is literal 0. With the comparison
    // template in place, this produces a comparison clause, not opaque.
    // The key invariant is: must not throw.
    expect(() => {
      const results = explainSource(
        [
          `import { expr } from "@mike-north/celscript-core";`,
          `type Context = Record<string, unknown>;`,
          `export default expr<Context>((_ctx) => new Date().getTime() > 0);`,
        ].join("\n")
      );
      expect(results.length).toBe(1);
      // Root is a comparison clause (not opaque, since > is handled)
      expect(results[0]?.root.kind).toBe("comparison");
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

  it("!(!X) parenthesized double negation also cancels — booleanField, not not(not())", () => {
    // The inner `!` is wrapped in parentheses; the cancellation must unwrap
    // parens so it takes the same fast-path as `!!X`.
    const result = rootOf("{ a: boolean }", "!(!ctx.a)");
    expect(result.root.kind).toBe("booleanField");
    if (result.root.kind !== "booleanField") throw new Error("narrowing");
    // Cancelled cleanly: positive boolean field, no negation, no not-wrapper.
    expect(result.root.negated).toBe(false);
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
    // a && b → allOf with 2 booleanField children (the predicate template now handles
    // bare boolean paths; no opaque nodes in this expression)
    const result = rootOf("{ a: boolean; b: boolean }", "ctx.a && ctx.b");
    // 3 clause nodes: the allOf root + 2 booleanField children
    expect(result.coverage.clauses).toBe(3);
    expect(result.coverage.opaqueClauses).toBe(0);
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
    // boolean property access). The predicate template handles bare boolean paths
    // as a booleanField clause. The key check is that it's NOT block-shape opaque.
    const result = rootOf("{ a: boolean }", "{ return ctx.a; }");
    // The result is a booleanField, not opaque — the block was unwrapped and
    // the inner expression was dispatched correctly.
    expect(result.root.kind).toBe("booleanField");
    if (result.root.kind !== "booleanField") throw new Error("narrowing");
    // The field path should be "a" (stripped of the ctx prefix)
    expect(result.root.field.path).toBe("a");
  });

  it("{ const x = …; return …; } is handled by the binding template (whereBinding)", () => {
    // A block with a const declaration is handled by tryBuildBinding, which
    // produces a whereBinding clause. The simple `{return E}` path is only for
    // single-statement return blocks with no prior declarations.
    const result = rootOf("{ n: number }", "{ const x = ctx.n; return x > 0; }");
    expect(result.root.kind).toBe("whereBinding");
  });
});
