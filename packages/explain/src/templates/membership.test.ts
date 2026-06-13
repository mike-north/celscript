/**
 * Tests for the membership template builder (tryBuildMembership).
 *
 * Covers .includes dispatch (literal-list, dynamic-list, string-contains),
 * `in` operator (has-field), and Object.keys(M).includes (has-field).
 *
 * @see spec/20-lowering.md § 20.4 .includes (3 dispatches)
 * @see spec/20-lowering.md § 20.2 X in OBJ
 * @see spec/20-lowering.md § 20.3 Object.keys(M).includes
 */
import { describe, expect, it } from "vitest";
import { explainSource, renderSentence } from "../index.js";

// ---------------------------------------------------------------------------
// Test helper
// ---------------------------------------------------------------------------

/**
 * Builds a complete single-zone source, runs explainSource, and returns
 * the root ClauseNode — asserting there is exactly one zone.
 */
function rootOf(contextType: string, body: string) {
  const src = [
    `import { expr } from "@mike-north/celscript-core";`,
    `type Context = ${contextType};`,
    `export default expr<Context>((ctx) => ${body});`,
  ].join("\n");
  const results = explainSource(src);
  if (results.length !== 1) throw new Error(`Expected 1 zone, got ${results.length.toString()}`);
  const result = results[0];
  if (result === undefined) throw new Error("no zone");
  return result.root;
}

// ---------------------------------------------------------------------------
// literal-list variant
// ---------------------------------------------------------------------------

describe("membership — literal-list", () => {
  it("2-item literal list: structure (variant, subject path, object literalList items)", () => {
    // spec: ["admin","super-admin"].includes(ctx.user.role)
    // → variant literal-list, subject path "user.role", object literalList 2 items
    const root = rootOf(
      "{ user: { role: string } }",
      '["admin", "super-admin"].includes(ctx.user.role)'
    );
    expect(root.kind).toBe("membership");
    if (root.kind !== "membership") throw new Error("narrowing");

    expect(root.variant).toBe("literal-list");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("membership.literal-list");

    // subject is the tested value: user.role
    expect(root.subject.kind).toBe("path");
    if (root.subject.kind !== "path") throw new Error("narrowing");
    expect(root.subject.path).toBe("user.role");

    // object is the literal list
    expect(root.object.kind).toBe("literalList");
    if (root.object.kind !== "literalList") throw new Error("narrowing");
    expect(root.object.items).toHaveLength(2);

    const item0 = root.object.items[0];
    const item1 = root.object.items[1];
    if (item0 === undefined || item1 === undefined) throw new Error("narrowing");
    expect(item0.value).toBe("admin");
    expect(item1.value).toBe("super-admin");
  });

  it("2-item literal list: rendered sentence", () => {
    // spec: '`user.role` is either `"admin"` or `"super-admin"`'
    const root = rootOf(
      "{ user: { role: string } }",
      '["admin", "super-admin"].includes(ctx.user.role)'
    );
    expect(renderSentence(root)).toBe('`user.role` is either `"admin"` or `"super-admin"`');
  });

  it("3-item literal list: structure has 3 items", () => {
    // spec: ["a","b","c"].includes(ctx.x) → literalList with 3 items
    const root = rootOf("{ x: string }", '["a", "b", "c"].includes(ctx.x)');
    expect(root.kind).toBe("membership");
    if (root.kind !== "membership") throw new Error("narrowing");
    expect(root.variant).toBe("literal-list");

    expect(root.object.kind).toBe("literalList");
    if (root.object.kind !== "literalList") throw new Error("narrowing");
    expect(root.object.items).toHaveLength(3);

    const item0 = root.object.items[0];
    const item1 = root.object.items[1];
    const item2 = root.object.items[2];
    if (item0 === undefined || item1 === undefined || item2 === undefined)
      throw new Error("narrowing");
    expect(item0.value).toBe("a");
    expect(item1.value).toBe("b");
    expect(item2.value).toBe("c");
  });

  it("3-item literal list: rendered sentence uses Oxford 'one of … , … , or …'", () => {
    // spec: '`x` is one of `"a"`, `"b"`, or `"c"`'
    const root = rootOf("{ x: string }", '["a", "b", "c"].includes(ctx.x)');
    expect(renderSentence(root)).toBe('`x` is one of `"a"`, `"b"`, or `"c"`');
  });
});

// ---------------------------------------------------------------------------
// dynamic-list variant
// ---------------------------------------------------------------------------

describe("membership — dynamic-list", () => {
  it("array-typed receiver: variant dynamic-list, subject=role, object=roles", () => {
    // spec: ctx.roles.includes(ctx.role) → variant dynamic-list
    const root = rootOf(
      "{ roles: readonly string[]; role: string }",
      "ctx.roles.includes(ctx.role)"
    );
    expect(root.kind).toBe("membership");
    if (root.kind !== "membership") throw new Error("narrowing");
    expect(root.variant).toBe("dynamic-list");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("membership.dynamic-list");

    // subject is the tested value (arg to .includes): role
    expect(root.subject.kind).toBe("path");
    if (root.subject.kind !== "path") throw new Error("narrowing");
    expect(root.subject.path).toBe("role");

    // object is the list receiver: roles
    expect(root.object.kind).toBe("path");
    if (root.object.kind !== "path") throw new Error("narrowing");
    expect(root.object.path).toBe("roles");
  });

  it("dynamic-list rendered sentence", () => {
    const root = rootOf(
      "{ roles: readonly string[]; role: string }",
      "ctx.roles.includes(ctx.role)"
    );
    expect(renderSentence(root)).toBe("`role` is one of the values in `roles`");
  });
});

// ---------------------------------------------------------------------------
// string-contains variant
// ---------------------------------------------------------------------------

describe("membership — string-contains", () => {
  it("string receiver: variant string-contains, subject=string path, object=substring literal", () => {
    // spec: ctx.name.includes("z") → variant string-contains
    // subject is the string (RECV), object is the substring (arg) — "⟨S⟩ contains ⟨V⟩"
    const root = rootOf("{ name: string }", 'ctx.name.includes("z")');
    expect(root.kind).toBe("membership");
    if (root.kind !== "membership") throw new Error("narrowing");
    expect(root.variant).toBe("string-contains");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("membership.string-contains");

    // subject is the string receiver: name
    expect(root.subject.kind).toBe("path");
    if (root.subject.kind !== "path") throw new Error("narrowing");
    expect(root.subject.path).toBe("name");

    // object is the substring arg: "z"
    expect(root.object.kind).toBe("literal");
    if (root.object.kind !== "literal") throw new Error("narrowing");
    expect(root.object.value).toBe("z");
  });

  it("string-contains rendered sentence", () => {
    const root = rootOf("{ name: string }", 'ctx.name.includes("z")');
    expect(renderSentence(root)).toBe('`name` contains `"z"`');
  });
});

// ---------------------------------------------------------------------------
// has-field variant — `in` operator
// ---------------------------------------------------------------------------

describe("membership — has-field via `in` operator", () => {
  it("'role' in ctx.user → variant has-field, subject=user path, object=literal 'role'", () => {
    // spec: "role" in ctx.user → has-field
    // subject is OBJ (ctx.user), object is the key ("role")
    const root = rootOf("{ user: { role: string } }", '"role" in ctx.user');
    expect(root.kind).toBe("membership");
    if (root.kind !== "membership") throw new Error("narrowing");
    expect(root.variant).toBe("has-field");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("membership.has-field");

    // subject is OBJ: user
    expect(root.subject.kind).toBe("path");
    if (root.subject.kind !== "path") throw new Error("narrowing");
    expect(root.subject.path).toBe("user");

    // object is the key: "role"
    expect(root.object.kind).toBe("literal");
    if (root.object.kind !== "literal") throw new Error("narrowing");
    expect(root.object.value).toBe("role");
  });

  it("'role' in ctx.user rendered sentence", () => {
    const root = rootOf("{ user: { role: string } }", '"role" in ctx.user');
    expect(renderSentence(root)).toBe('`user` has a field named `"role"`');
  });
});

// ---------------------------------------------------------------------------
// has-field variant — Object.keys(M).includes(K)
// ---------------------------------------------------------------------------

describe("membership — has-field via Object.keys(M).includes(K)", () => {
  it("Object.keys(ctx.flags).includes(ctx.k) → variant has-field, subject=flags, object=k", () => {
    // spec: Object.keys(ctx.flags).includes(ctx.k) → has-field
    // subject is M (ctx.flags), object is K (ctx.k)
    const root = rootOf(
      "{ flags: Record<string, boolean>; k: string }",
      "Object.keys(ctx.flags).includes(ctx.k)"
    );
    expect(root.kind).toBe("membership");
    if (root.kind !== "membership") throw new Error("narrowing");
    expect(root.variant).toBe("has-field");
    expect(root.negated).toBe(false);
    expect(root.templateId).toBe("membership.has-field");

    // subject is M: flags
    expect(root.subject.kind).toBe("path");
    if (root.subject.kind !== "path") throw new Error("narrowing");
    expect(root.subject.path).toBe("flags");

    // object is K: k
    expect(root.object.kind).toBe("path");
    if (root.object.kind !== "path") throw new Error("narrowing");
    expect(root.object.path).toBe("k");
  });

  it("Object.keys(ctx.flags).includes(ctx.k) rendered sentence", () => {
    const root = rootOf(
      "{ flags: Record<string, boolean>; k: string }",
      "Object.keys(ctx.flags).includes(ctx.k)"
    );
    expect(renderSentence(root)).toBe("`flags` has a field named `k`");
  });
});

// ---------------------------------------------------------------------------
// Negation — walker toggles negated flag
// ---------------------------------------------------------------------------

describe("membership — negation", () => {
  it("!ctx.roles.includes(ctx.role) → dynamic-list with negated=true", () => {
    // The walker toggles `negated` when it encounters `!expr`
    const root = rootOf(
      "{ roles: readonly string[]; role: string }",
      "!ctx.roles.includes(ctx.role)"
    );
    expect(root.kind).toBe("membership");
    if (root.kind !== "membership") throw new Error("narrowing");
    expect(root.variant).toBe("dynamic-list");
    expect(root.negated).toBe(true);
  });

  it("!ctx.roles.includes(ctx.role) rendered sentence uses 'not one of the values in'", () => {
    const root = rootOf(
      "{ roles: readonly string[]; role: string }",
      "!ctx.roles.includes(ctx.role)"
    );
    expect(renderSentence(root)).toBe("`role` is not one of the values in `roles`");
  });
});

// ---------------------------------------------------------------------------
// Bail-out: ambiguous receiver → opaque
// ---------------------------------------------------------------------------

describe("membership — bail-out for ambiguous/opaque receivers", () => {
  it(".includes on an unknown receiver → root is opaque (tryBuildMembership returns null)", () => {
    // ctx.u has type `unknown` — neither a known list nor a string
    // tryBuildMembership returns null → walker falls back to OpaqueClause
    const root = rootOf("{ u: unknown }", 'ctx.u.includes("x")');
    // The property access ctx.u.includes("x") on unknown type may not even be
    // valid TypeScript; regardless, the membership builder should bail and produce opaque.
    expect(root.kind).toBe("opaque");
  });
});
