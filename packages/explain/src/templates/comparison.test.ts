/**
 * Tests for tryBuildComparison — end-to-end via explainSource.
 *
 * Every assertion is derived from the spec, not captured from program output.
 *
 * @see spec/20-lowering.md § 20.2 operators (===, !==, <, <=, >, >=)
 * @see spec/20-lowering.md § 20.3 ARR.length → CEL size
 * @see spec/20-lowering.md § Time and bytes (Timestamp/Duration comparison)
 */
import { describe, expect, it } from "vitest";
import { explainSource } from "../index.js";

/**
 * Builds a complete single-zone source string, runs explainSource, and returns
 * the root ClauseNode from the single ExplanationResult.
 */
function rootOf(contextType: string, body: string) {
  const src = `import { expr, type Timestamp } from "@mike-north/celscript-core";\ntype Context = ${contextType};\nexport default expr<Context>((ctx) => ${body});`;
  const [r] = explainSource(src);
  if (!r) throw new Error("no zone");
  return r.root;
}

// ---------------------------------------------------------------------------
// Basic comparison nodes
// ---------------------------------------------------------------------------

describe("default flavor — scalar comparisons", () => {
  it("ctx.user.age >= 18 → comparison op ge, flavor default, negated false", () => {
    const root = rootOf("{ user: { age: number } }", "ctx.user.age >= 18");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");

    expect(root.op).toBe("ge");
    expect(root.flavor).toBe("default");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("comparison.ge");

    // Left operand is the path "user.age"
    expect(root.left.kind).toBe("path");
    if (root.left.kind !== "path") throw new Error("narrowing");
    expect(root.left.path).toBe("user.age");

    // Right operand is the literal 18
    expect(root.right.kind).toBe("literal");
    if (root.right.kind !== "literal") throw new Error("narrowing");
    expect(root.right.value).toBe(18);
  });

  it("ctx.user.age !== 18 → comparison op neq, flavor default, negated false", () => {
    const root = rootOf("{ user: { age: number } }", "ctx.user.age !== 18");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");

    expect(root.op).toBe("neq");
    expect(root.flavor).toBe("default");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("comparison.neq");
  });

  it("ctx.score < 100 → comparison op lt", () => {
    const root = rootOf("{ score: number }", "ctx.score < 100");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");
    expect(root.op).toBe("lt");
    expect(root.flavor).toBe("default");
    expect(root.templateId).toBe("comparison.lt");
  });

  it("ctx.score <= 99 → comparison op le", () => {
    const root = rootOf("{ score: number }", "ctx.score <= 99");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");
    expect(root.op).toBe("le");
    expect(root.flavor).toBe("default");
    expect(root.templateId).toBe("comparison.le");
  });

  it("ctx.score > 0 → comparison op gt", () => {
    const root = rootOf("{ score: number }", "ctx.score > 0");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");
    expect(root.op).toBe("gt");
    expect(root.flavor).toBe("default");
    expect(root.templateId).toBe("comparison.gt");
  });

  it("ctx.role === 'admin' → comparison op eq, right is string literal", () => {
    const root = rootOf("{ role: string }", "ctx.role === 'admin'");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");
    expect(root.op).toBe("eq");
    expect(root.flavor).toBe("default");

    expect(root.right.kind).toBe("literal");
    if (root.right.kind !== "literal") throw new Error("narrowing");
    expect(root.right.value).toBe("admin");
  });
});

// ---------------------------------------------------------------------------
// Negation routing — walker toggles leaf negated
// ---------------------------------------------------------------------------

describe("negation routing", () => {
  it("!(ctx.user.age >= 18) → comparison op ge with negated TRUE", () => {
    // Per spec: walker toggles negated on leaf clauses; comparison is a leaf.
    // `!=` is its own op (neq), so !(>= 18) must produce negated:true, op:ge.
    const root = rootOf("{ user: { age: number } }", "!(ctx.user.age >= 18)");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");

    expect(root.op).toBe("ge");
    expect(root.negated).toBe(true);
    // templateId stays the same — negated is a runtime flag, not a separate template
    expect(root.templateId).toBe("comparison.ge");
  });

  it("!== is op neq with negated:false — distinct from !(===)", () => {
    // spec § 20.2: !==  maps to op "neq", NOT a negated "eq"
    const root = rootOf("{ n: number }", "ctx.n !== 0");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");
    expect(root.op).toBe("neq");
    expect(root.negated).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Count flavor — .length on list receivers
// ---------------------------------------------------------------------------

describe("count flavor — list .length", () => {
  it("ctx.tags.length >= 3 → flavor count, templateId comparison.count.ge, left is count phrase", () => {
    // spec § 20.3: ARR.length → CEL size(ARR)
    const root = rootOf("{ tags: readonly string[] }", "ctx.tags.length >= 3");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");

    expect(root.flavor).toBe("count");
    expect(root.templateId).toBe("comparison.count.ge");
    expect(root.negated).toBe(false);

    // Left operand is a count phrase wrapping the "tags" path
    expect(root.left.kind).toBe("count");
    if (root.left.kind !== "count") throw new Error("narrowing");
    expect(root.left.of.kind).toBe("path");
    if (root.left.of.kind !== "path") throw new Error("narrowing");
    expect(root.left.of.path).toBe("tags");

    // Right operand is the literal 3
    expect(root.right.kind).toBe("literal");
    if (root.right.kind !== "literal") throw new Error("narrowing");
    expect(root.right.value).toBe(3);
  });

  it("ctx.items.length === 0 → flavor count, templateId comparison.count.eq", () => {
    const root = rootOf("{ items: number[] }", "ctx.items.length === 0");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");
    expect(root.flavor).toBe("count");
    expect(root.templateId).toBe("comparison.count.eq");
  });

  it("ctx.items.length < 5 → flavor count, templateId comparison.count.lt", () => {
    const root = rootOf("{ items: number[] }", "ctx.items.length < 5");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");
    expect(root.flavor).toBe("count");
    expect(root.templateId).toBe("comparison.count.lt");
  });

  it("ctx.items.length <= 10 → flavor count, templateId comparison.count.le", () => {
    const root = rootOf("{ items: number[] }", "ctx.items.length <= 10");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");
    expect(root.flavor).toBe("count");
    expect(root.templateId).toBe("comparison.count.le");
  });

  it("ctx.items.length > 2 → flavor count, templateId comparison.count.gt", () => {
    const root = rootOf("{ items: number[] }", "ctx.items.length > 2");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");
    expect(root.flavor).toBe("count");
    expect(root.templateId).toBe("comparison.count.gt");
  });
});

// ---------------------------------------------------------------------------
// String-domain count — .length on string receivers
// ---------------------------------------------------------------------------

describe("string-domain count — string .length", () => {
  it("ctx.name.length > 5 → flavor default with count phrase carrying string-domain-assumed marker", () => {
    // spec: string .length → flavor "default" but count phrase carries
    // "string-domain-assumed" marker because CEL uses size() (UTF-8 bytes),
    // not JS .length (UTF-16 code units).
    const root = rootOf("{ name: string }", "ctx.name.length > 5");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");

    // Flavor stays default (not count) for string receivers
    expect(root.flavor).toBe("default");
    expect(root.templateId).toBe("comparison.gt");

    // Left is a count phrase (wrapping the name path)
    expect(root.left.kind).toBe("count");
    if (root.left.kind !== "count") throw new Error("narrowing");

    // The count phrase carries the string-domain-assumed marker
    expect(root.left.simplified).toContain("string-domain-assumed");
  });
});

// ---------------------------------------------------------------------------
// Time flavor — Timestamp and Duration comparisons
// ---------------------------------------------------------------------------

describe("time flavor — Timestamp comparisons", () => {
  it("ctx.when < ctx.deadline → flavor time, templateId comparison.time.lt", () => {
    // spec § Time and bytes: Timestamp op Timestamp → flavor time
    const root = rootOf("{ when: Timestamp; deadline: Timestamp }", "ctx.when < ctx.deadline");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");

    expect(root.flavor).toBe("time");
    expect(root.templateId).toBe("comparison.time.lt");
    expect(root.negated).toBe(false);

    // Both operands are path phrases
    expect(root.left.kind).toBe("path");
    if (root.left.kind !== "path") throw new Error("narrowing");
    expect(root.left.path).toBe("when");

    expect(root.right.kind).toBe("path");
    if (root.right.kind !== "path") throw new Error("narrowing");
    expect(root.right.path).toBe("deadline");
  });

  it("ctx.start > ctx.end → flavor time, templateId comparison.time.gt", () => {
    const root = rootOf("{ start: Timestamp; end: Timestamp }", "ctx.start > ctx.end");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");
    expect(root.flavor).toBe("time");
    expect(root.templateId).toBe("comparison.time.gt");
  });
});

// ---------------------------------------------------------------------------
// Unphraseable operand — arithmetic falls back to code phrase
// ---------------------------------------------------------------------------

describe("unphraseable operand — falls back to code phrase", () => {
  it("ctx.price * ctx.qty > 100 → flavor default, left is code phrase (arithmetic unphraseable)", () => {
    // spec cardinal invariant: if operand can't be phrased, still build the
    // clause with a CodePhrase — a comparison with inline code is the goal.
    const root = rootOf("{ price: number; qty: number }", "ctx.price * ctx.qty > 100");

    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");

    expect(root.flavor).toBe("default");
    expect(root.op).toBe("gt");

    // Left is a code phrase (arithmetic cannot be phrased as a path)
    expect(root.left.kind).toBe("code");
    if (root.left.kind !== "code") throw new Error("narrowing");
    expect(root.left.source).toBe("ctx.price * ctx.qty");

    // Right is the literal 100
    expect(root.right.kind).toBe("literal");
    if (root.right.kind !== "literal") throw new Error("narrowing");
    expect(root.right.value).toBe(100);
  });
});

// ---------------------------------------------------------------------------
// Object === bail-out → opaque
// ---------------------------------------------------------------------------

describe("object === bail-out", () => {
  it("ctx.a === ctx.b where both are plain objects → root kind opaque", () => {
    // spec § 20.2: === on non-branded object types should not be phrased
    // because it is reference equality in JS, not value equality in CEL.
    const root = rootOf("{ a: { x: number }; b: { x: number } }", "ctx.a === ctx.b");

    // tryBuildComparison returns null → walker falls through to opaque
    expect(root.kind).toBe("opaque");
  });

  it("ctx.a !== ctx.b where both are plain objects → root kind opaque", () => {
    const root = rootOf("{ a: { x: number }; b: { x: number } }", "ctx.a !== ctx.b");
    expect(root.kind).toBe("opaque");
  });

  it("ctx.arr === ctx.arr2 where both are arrays → root kind opaque", () => {
    const root = rootOf("{ arr: number[]; arr2: number[] }", "ctx.arr === ctx.arr2");
    expect(root.kind).toBe("opaque");
  });

  it("ctx.n === ctx.m where both are numbers → comparison (numbers are safe)", () => {
    const root = rootOf("{ n: number; m: number }", "ctx.n === ctx.m");
    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");
    expect(root.op).toBe("eq");
  });

  it("ctx.role === ctx.target where both are strings → comparison (strings are safe)", () => {
    const root = rootOf("{ role: string; target: string }", "ctx.role === ctx.target");
    expect(root.kind).toBe("comparison");
    if (root.kind !== "comparison") throw new Error("narrowing");
    expect(root.op).toBe("eq");
  });

  it("ctx.a === ctx.b where both are unknown → opaque (opaque may be an object at runtime)", () => {
    // never-wrong: any/unknown can hold an object/array where JS reference
    // equality diverges from CEL value equality, so eq/neq must bail to opaque.
    const root = rootOf("{ a: unknown; b: unknown }", "ctx.a === ctx.b");
    expect(root.kind).toBe("opaque");
  });

  it("ctx.a !== ctx.b where both are any → opaque (same reason)", () => {
    const root = rootOf("{ a: any; b: any }", "ctx.a !== ctx.b");
    expect(root.kind).toBe("opaque");
  });
});

// ---------------------------------------------------------------------------
// Non-comparison binary operators → null (bail to opaque)
// ---------------------------------------------------------------------------

describe("non-comparison operators bail out", () => {
  it("ctx.a && ctx.b is handled by walker connectives, not comparison builder", () => {
    // The walker intercepts && before reaching clauseBuilders, so the root
    // is allOf, not opaque.
    const root = rootOf("{ a: boolean; b: boolean }", "ctx.a && ctx.b");
    expect(root.kind).toBe("allOf");
  });
});

// ---------------------------------------------------------------------------
// tsRange is populated correctly
// ---------------------------------------------------------------------------

describe("tsRange", () => {
  it("comparison node has tsRange.end > tsRange.start", () => {
    const root = rootOf("{ n: number }", "ctx.n > 0");
    expect(root.tsRange.end).toBeGreaterThan(root.tsRange.start);
  });
});

// ---------------------------------------------------------------------------
// Coverage tracking
// ---------------------------------------------------------------------------

describe("coverage", () => {
  it("a simple comparison contributes 1 clause node, 0 opaque, 0 code phrases", () => {
    const src = `import { expr, type Timestamp } from "@mike-north/celscript-core";\ntype Context = { n: number };\nexport default expr<Context>((ctx) => ctx.n > 0);`;
    const [r] = explainSource(src);
    if (!r) throw new Error("no zone");
    expect(r.coverage.clauses).toBe(1);
    expect(r.coverage.opaqueClauses).toBe(0);
    expect(r.coverage.codePhrases).toBe(0);
  });

  it("comparison with code-phrase operand contributes 1 clause, 0 opaque, 1 code phrase", () => {
    const src = `import { expr, type Timestamp } from "@mike-north/celscript-core";\ntype Context = { price: number; qty: number };\nexport default expr<Context>((ctx) => ctx.price * ctx.qty > 100);`;
    const [r] = explainSource(src);
    if (!r) throw new Error("no zone");
    expect(r.coverage.clauses).toBe(1);
    expect(r.coverage.opaqueClauses).toBe(0);
    expect(r.coverage.codePhrases).toBe(1);
  });
});
