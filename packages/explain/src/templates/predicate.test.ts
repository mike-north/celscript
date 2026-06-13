/**
 * Tests for tryBuildPredicate — covers PredicateClause (string methods,
 * Array.isArray, typeof narrowing) and BooleanFieldClause (bare boolean fields).
 *
 * All tests are end-to-end via explainSource / rootOf to validate the full
 * dispatch chain including walker negation routing.
 *
 * @see spec/20-lowering.md § 20.3 Array.isArray
 * @see spec/20-lowering.md § 20.4 string methods (startsWith/endsWith/contains/matches)
 * @see docs/superpowers/specs/2026-06-12-expression-explanations-design.md § Template catalog
 */
import { describe, expect, it } from "vitest";
import { explainSource } from "../index.js";

/**
 * Builds a complete single-zone source string, runs explainSource, and returns
 * the root ClauseNode — asserting exactly one zone was found.
 */
function rootOf(contextType: string, body: string) {
  const src = [
    `import { expr } from "@mike-north/celscript-core";`,
    `type Context = ${contextType};`,
    `export default expr<Context>((ctx) => ${body});`,
  ].join("\n");
  const results = explainSource(src);
  if (results.length !== 1) throw new Error(`Expected 1 zone, got ${String(results.length)}`);
  const result = results[0];
  if (result === undefined) throw new Error("no zone");
  return result.root;
}

// ---------------------------------------------------------------------------
// String method predicates
// ---------------------------------------------------------------------------

describe("string method predicates", () => {
  it("startsWith — variant starts-with, subject path, argument literal", () => {
    const root = rootOf("{ name: string }", 'ctx.name.startsWith("/")');
    expect(root.kind).toBe("predicate");
    if (root.kind !== "predicate") throw new Error("narrowing");
    expect(root.variant).toBe("starts-with");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("predicate.starts-with");
    // subject is the path phrase for "name"
    expect(root.subject.kind).toBe("path");
    if (root.subject.kind !== "path") throw new Error("narrowing");
    expect(root.subject.path).toBe("name");
    // argument is the literal "/"
    expect(root.argument).toBeDefined();
    expect(root.argument?.kind).toBe("literal");
    if (root.argument?.kind !== "literal") throw new Error("narrowing");
    expect(root.argument.value).toBe("/");
  });

  it("endsWith — variant ends-with, subject path, argument literal", () => {
    const root = rootOf("{ path: string }", 'ctx.path.endsWith(".js")');
    expect(root.kind).toBe("predicate");
    if (root.kind !== "predicate") throw new Error("narrowing");
    expect(root.variant).toBe("ends-with");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("predicate.ends-with");
    expect(root.subject.kind).toBe("path");
    if (root.subject.kind !== "path") throw new Error("narrowing");
    expect(root.subject.path).toBe("path");
    expect(root.argument?.kind).toBe("literal");
    if (root.argument?.kind !== "literal") throw new Error("narrowing");
    expect(root.argument.value).toBe(".js");
  });

  it("matches — variant matches, subject path, argument literal pattern", () => {
    const root = rootOf("{ s: string }", 'ctx.s.matches("[a-z]+")');
    expect(root.kind).toBe("predicate");
    if (root.kind !== "predicate") throw new Error("narrowing");
    expect(root.variant).toBe("matches");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("predicate.matches");
    expect(root.subject.kind).toBe("path");
    if (root.subject.kind !== "path") throw new Error("narrowing");
    expect(root.subject.path).toBe("s");
    expect(root.argument?.kind).toBe("literal");
    if (root.argument?.kind !== "literal") throw new Error("narrowing");
    expect(root.argument.value).toBe("[a-z]+");
  });

  it("negated startsWith via ! — walker toggles negated flag", () => {
    const root = rootOf("{ name: string }", '!ctx.name.startsWith("/")');
    expect(root.kind).toBe("predicate");
    if (root.kind !== "predicate") throw new Error("narrowing");
    expect(root.variant).toBe("starts-with");
    // walker sees `!` on a leaf → toggles negated
    expect(root.negated).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Array.isArray predicate
// ---------------------------------------------------------------------------

describe("Array.isArray predicate", () => {
  it("Array.isArray(X) → variant is-list, subject built from argument, no argument field", () => {
    const root = rootOf("{ val: unknown }", "Array.isArray(ctx.val)");
    expect(root.kind).toBe("predicate");
    if (root.kind !== "predicate") throw new Error("narrowing");
    expect(root.variant).toBe("is-list");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("predicate.is-list");
    // subject is the phrase for the argument (ctx.val → path "val")
    expect(root.subject.kind).toBe("path");
    if (root.subject.kind !== "path") throw new Error("narrowing");
    expect(root.subject.path).toBe("val");
    // no argument phrase (is-list has no pattern argument)
    expect(root.argument).toBeUndefined();
  });

  it("!Array.isArray(X) → is-list negated true", () => {
    const root = rootOf("{ val: unknown }", "!Array.isArray(ctx.val)");
    expect(root.kind).toBe("predicate");
    if (root.kind !== "predicate") throw new Error("narrowing");
    expect(root.variant).toBe("is-list");
    expect(root.negated).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// typeof narrowing
// ---------------------------------------------------------------------------

describe("typeof narrowing", () => {
  it('typeof ctx.x === "string" → variant is-text, negated false', () => {
    const root = rootOf("{ x: string | number }", 'typeof ctx.x === "string"');
    expect(root.kind).toBe("predicate");
    if (root.kind !== "predicate") throw new Error("narrowing");
    expect(root.variant).toBe("is-text");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("predicate.is-text");
    expect(root.subject.kind).toBe("path");
    if (root.subject.kind !== "path") throw new Error("narrowing");
    expect(root.subject.path).toBe("x");
    expect(root.argument).toBeUndefined();
  });

  it('typeof ctx.x !== "number" → variant is-number, negated TRUE', () => {
    const root = rootOf("{ x: string | number }", 'typeof ctx.x !== "number"');
    expect(root.kind).toBe("predicate");
    if (root.kind !== "predicate") throw new Error("narrowing");
    expect(root.variant).toBe("is-number");
    // !== at the operator level → real negation, not a walker toggle
    expect(root.negated).toBe(true);
    expect(root.templateId).toBe("predicate.is-number");
  });

  it('typeof ctx.x === "boolean" → variant is-boolean, negated false', () => {
    const root = rootOf("{ x: boolean | string }", 'typeof ctx.x === "boolean"');
    expect(root.kind).toBe("predicate");
    if (root.kind !== "predicate") throw new Error("narrowing");
    expect(root.variant).toBe("is-boolean");
    expect(root.negated).toBe(false);
  });

  it('reversed operand order: "string" === typeof ctx.x → variant is-text', () => {
    const root = rootOf("{ x: string | number }", '"string" === typeof ctx.x');
    expect(root.kind).toBe("predicate");
    if (root.kind !== "predicate") throw new Error("narrowing");
    expect(root.variant).toBe("is-text");
    expect(root.negated).toBe(false);
    expect(root.subject.kind).toBe("path");
    if (root.subject.kind !== "path") throw new Error("narrowing");
    expect(root.subject.path).toBe("x");
  });

  it('reversed operand order with !==: "number" !== typeof ctx.x → variant is-number, negated true', () => {
    const root = rootOf("{ x: string | number }", '"number" !== typeof ctx.x');
    expect(root.kind).toBe("predicate");
    if (root.kind !== "predicate") throw new Error("narrowing");
    expect(root.variant).toBe("is-number");
    expect(root.negated).toBe(true);
  });

  it('BAIL: typeof ctx.x === "object" → opaque (not a supported CEL predicate)', () => {
    // "object" is not a valid CEL typeof target; should bail to opaque
    const root = rootOf("{ x: object | string }", 'typeof ctx.x === "object"');
    expect(root.kind).toBe("opaque");
  });
});

// ---------------------------------------------------------------------------
// BooleanField
// ---------------------------------------------------------------------------

describe("booleanField", () => {
  it("bare boolean path ctx.user.isActive → kind booleanField, field path user.isActive, negated false", () => {
    const root = rootOf("{ user: { isActive: boolean } }", "ctx.user.isActive");
    expect(root.kind).toBe("booleanField");
    if (root.kind !== "booleanField") throw new Error("narrowing");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("booleanField");
    expect(root.field.kind).toBe("path");
    expect(root.field.path).toBe("user.isActive");
  });

  it("!ctx.user.isActive → booleanField negated TRUE (walker toggles the leaf flag)", () => {
    const root = rootOf("{ user: { isActive: boolean } }", "!ctx.user.isActive");
    expect(root.kind).toBe("booleanField");
    if (root.kind !== "booleanField") throw new Error("narrowing");
    expect(root.negated).toBe(true);
    expect(root.field.path).toBe("user.isActive");
  });

  it("top-level boolean field in allOf → booleanField clause, not opaque", () => {
    // Both sides are boolean fields — should produce allOf(booleanField, booleanField)
    const root = rootOf(
      "{ user: { isActive: boolean; isAdmin: boolean } }",
      "ctx.user.isActive && ctx.user.isAdmin"
    );
    expect(root.kind).toBe("allOf");
    if (root.kind !== "allOf") throw new Error("narrowing");
    expect(root.children[0]?.kind).toBe("booleanField");
    expect(root.children[1]?.kind).toBe("booleanField");
  });

  it("does not throw on string path coerced to boolean via cast (smoke: booleanField dispatch)", () => {
    // A `as unknown as boolean` cast makes the TypeScript type boolean, so whether
    // booleanField claims it depends on how the type checker resolves the cast.
    // This test is a no-throw guard: the builder must never throw regardless.
    // The real behavioral negative (plain non-cast string path → opaque) is covered
    // in the bail-out section below.
    expect(() => {
      rootOf("{ user: { name: string } }", "ctx.user.name as unknown as boolean");
    }).not.toThrow();
    expect(() => {
      rootOf("{ user: { name: string } }", "(ctx.user.name as unknown as boolean)");
    }).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Bail-out and negative cases
// ---------------------------------------------------------------------------

describe("bail-out / negative cases", () => {
  it("non-boolean string path ctx.user.name → opaque (not claimed by booleanField)", () => {
    // A plain string property — booleanField must not claim it
    // Walker dispatches through all builders → no match → opaque
    const root = rootOf("{ user: { name: string } }", "ctx.user.name");
    expect(root.kind).toBe("opaque");
  });

  it("string method with wrong method name (.trim) → opaque, not predicate", () => {
    // .trim() is not a predicate method; should not be claimed
    const root = rootOf("{ s: string }", "ctx.s.trim() as unknown as boolean");
    // Might be opaque or booleanField depending on type resolution of the cast
    // but must NOT be a predicate
    expect(root.kind).not.toBe("predicate");
  });

  it("string .includes → not claimed by predicate (membership's job)", () => {
    // .includes on a string is handled by membership, not predicate
    const root = rootOf("{ s: string }", 'ctx.s.includes("foo")');
    // Must NOT produce a predicate clause — should be membership or opaque
    expect(root.kind).not.toBe("predicate");
  });

  it("typeof ctx.x === 'string' with == (not ===) → opaque (only strict equality supported)", () => {
    // == is not a valid CEL operator; the typeof recognizer only handles ===
    // TypeScript parses == as EqualsEqualsToken, not EqualsEqualsEqualsToken
    const root = rootOf("{ x: string | number }", 'typeof ctx.x == "string"');
    // == is not handled → null → opaque
    expect(root.kind).toBe("opaque");
  });

  it("does not throw when Array.isArray has zero args — not claimed as predicate (smoke)", () => {
    // Zero args → tryBuildArrayIsArray returns null (exactly one arg required).
    // The cast makes the TS type boolean so booleanField may or may not claim it,
    // but it must never be a predicate and must never throw.
    let root: ReturnType<typeof rootOf> | undefined;
    expect(() => {
      root = rootOf("{ val: unknown }", "Array.isArray() as unknown as boolean");
    }).not.toThrow();
    expect(root?.kind).not.toBe("predicate");
  });

  it("never throws on any recognized or unrecognized shape", () => {
    expect(() => {
      rootOf("{ val: unknown }", "ctx.val");
    }).not.toThrow();

    expect(() => {
      rootOf("{ s: string }", 'ctx.s.startsWith("/")');
    }).not.toThrow();

    expect(() => {
      rootOf("{ x: boolean | string }", 'typeof ctx.x === "boolean"');
    }).not.toThrow();
  });
});
