/**
 * Tests for synthesizeZone.
 *
 * Each test asserts the full synthesized snippet so reviewers can see the
 * exact wrapper shape the compiler will consume. The shape is the contract
 * between the demo and the compiler — if the compiler's accepted snippet
 * format changes, these tests are the canary.
 *
 * @see ../synthesize.ts
 */

import { describe, expect, it } from "vitest";
import { compile, DIAGNOSTIC_CODES } from "@mike-north/celscript-compiler";
import { mapRangeToBody, synthesizeZone } from "./synthesize";

describe("synthesizeZone — expression mode", () => {
  it("wraps an expression with destructured context", () => {
    const result = synthesizeZone({
      context: `export type Context = { user: { role: string }; req: { method: string } };`,
      body: `user.role === "admin" && req.method === "GET"`,
      mode: "expression",
    });

    expect(result.destructuredKeys).toEqual(["user", "req"]);
    expect(result.source).toBe(
      `import { expr } from "@mike-north/celscript-core";\n\n` +
        `export type Context = { user: { role: string }; req: { method: string } };\n\n` +
        `export default expr<Context>((ctx) => {\n` +
        `  const { user, req } = ctx;\n` +
        `  return user.role === "admin" && req.method === "GET";\n` +
        `});\n`,
    );
  });

  it("strips a trailing semicolon from the body", () => {
    // Authors who reach for the trailing `;` shouldn't get a syntax error.
    const result = synthesizeZone({
      context: `type Context = { a: number };`,
      body: `a > 0;`,
      mode: "expression",
    });
    expect(result.source).toContain(`return a > 0;`);
    expect(result.source).not.toContain(`return a > 0;;`);
  });

  it("falls back to `true` when the body is empty", () => {
    // Empty body → `return true;` — still compilable while the user types.
    const result = synthesizeZone({
      context: `type Context = { a: number };`,
      body: "",
      mode: "expression",
    });
    expect(result.source).toContain(`return true;`);
  });

  it("omits the destructuring step when Context has no parseable keys", () => {
    const result = synthesizeZone({
      context: `type Context = number;`, // not an object shape
      body: `ctx > 0`,
      mode: "expression",
    });
    expect(result.destructuredKeys).toEqual([]);
    expect(result.source).not.toContain(`const {`);
    expect(result.source).toContain(`return ctx > 0;`);
  });

  it("omits both the type param and destructuring when Context is missing", () => {
    const result = synthesizeZone({
      context: "",
      body: `ctx.x > 0`,
      mode: "expression",
    });
    expect(result.destructuredKeys).toEqual([]);
    expect(result.source).toContain(`expr((ctx) => {`);
    expect(result.source).not.toContain(`<Context>`);
    expect(result.source).not.toContain(`const {`);
  });
});

describe("synthesizeZone — function-body mode", () => {
  it("wraps a multi-statement body with destructured context", () => {
    const result = synthesizeZone({
      context: `type Context = { user: { role: string; age: number } };`,
      body:
        `const isAdmin = user.role === "admin";\n` +
        `const isAdult = user.age >= 18;\n` +
        `return isAdmin || isAdult;`,
      mode: "function-body",
    });

    expect(result.destructuredKeys).toEqual(["user"]);
    expect(result.source).toBe(
      `import { expr } from "@mike-north/celscript-core";\n\n` +
        `type Context = { user: { role: string; age: number } };\n\n` +
        `export default expr<Context>((ctx: Context) => {\n` +
        `  const { user } = ctx;\n` +
        `  const isAdmin = user.role === "admin";\n` +
        `  const isAdult = user.age >= 18;\n` +
        `  return isAdmin || isAdult;\n` +
        `});\n`,
    );
  });

  it("annotates ctx with `: Context` in function-body mode for the signature affordance", () => {
    // The read-only function-signature strip in the playground reads
    // `(ctx: Context) => boolean` — the annotation in the synthesized
    // arrow keeps the TS inference consistent with what's displayed.
    const result = synthesizeZone({
      context: `type Context = { x: number };`,
      body: `return x > 0;`,
      mode: "function-body",
    });
    expect(result.source).toContain(`(ctx: Context) =>`);
  });

  it("does not annotate ctx in expression mode (no signature strip)", () => {
    const result = synthesizeZone({
      context: `type Context = { x: number };`,
      body: `x > 0`,
      mode: "expression",
    });
    expect(result.source).toContain(`(ctx) =>`);
    expect(result.source).not.toContain(`ctx: Context`);
  });

  it("handles a body that's a single `return …;`", () => {
    const result = synthesizeZone({
      context: `type Context = { x: number };`,
      body: `return x > 0;`,
      mode: "function-body",
    });
    expect(result.source).toContain(`  return x > 0;\n`);
    // The user-authored line should be the only return.
    expect(result.source.split("return").length).toBe(2);
  });

  it("falls back to `return true;` for an empty function body", () => {
    const result = synthesizeZone({
      context: `type Context = { x: number };`,
      body: "",
      mode: "function-body",
    });
    expect(result.source).toContain(`  return true;\n`);
  });
});

describe("synthesizeZone — end-to-end compile", () => {
  // Each test runs the synthesized output through the real compiler and
  // asserts the expected CEL. This is the apples-to-apples claim from
  // issue #9: the body the author writes lines up character-for-character
  // with the compiled CEL.
  function celOf(zone: ReturnType<typeof synthesizeZone>): string {
    const r = compile(zone.source);
    if (!r.zones[0]?.cel) {
      throw new Error(
        `compile failed: ${r.diagnostics
          .map((d) => `[${d.code}] ${d.message}`)
          .join("; ")}`,
      );
    }
    return r.zones[0].cel;
  }

  it("optional chaining in expression mode lowers to the bind form", () => {
    const zone = synthesizeZone({
      context: `type Context = { user?: { role?: string }; defaults: { role: string } };`,
      body: `(user?.role ?? defaults.role) === "admin"`,
      mode: "expression",
    });
    // The destructured `user` and `defaults` collapse to bare names; the
    // compiler's context-strip leaves them unchanged. The body author
    // wrote a parenthesized sub-expression as the LHS of `===`; the
    // compiler preserves the grouping in the CEL output to match
    // precedence faithfully (spec § 20.2 — operators pass through).
    expect(celOf(zone)).toBe(
      `cel.bind(user, user, cel.bind(defaults, defaults, (cel.bind(__t1, user, __t1 == null ? defaults.role : (__t1.role == null ? defaults.role : __t1.role))) == "admin"))`,
    );
  });

  it("function-body with const + return lowers to a const-bind chain", () => {
    const zone = synthesizeZone({
      context: `type Context = { user: { role: string; age: number } };`,
      body:
        `const isAdmin = user.role === "admin";\n` +
        `return isAdmin || user.age >= 18;`,
      mode: "function-body",
    });
    expect(celOf(zone)).toBe(
      `cel.bind(user, user, cel.bind(isAdmin, user.role == "admin", isAdmin || user.age >= 18))`,
    );
  });

  it("an expression-mode body without destructured keys still compiles when it avoids root ctx", () => {
    // When Context has no parseable keys, synthesizeZone omits the
    // destructuring line. Expressions that don't depend on the root context
    // still compile normally while the author is working on the context type.
    const zone = synthesizeZone({
      context: `type Context = number;`,
      body: `true`,
      mode: "expression",
    });
    expect(celOf(zone)).toBe(`true`);
  });

  it("an expression-mode body using root ctx gets compiler feedback", () => {
    const zone = synthesizeZone({
      context: `type Context = number;`,
      body: `ctx > 0`,
      mode: "expression",
    });
    const r = compile(zone.source);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
});

describe("synthesizeZone — bodyMapping", () => {
  it("expression mode points at the body text after `  return `", () => {
    const body = `user.role === "admin"`;
    const zone = synthesizeZone({
      context: `type Context = { user: { role: string } };`,
      body,
      mode: "expression",
    });
    const span = zone.source.slice(
      zone.bodyMapping.bodyContentStart,
      zone.bodyMapping.bodyContentEnd,
    );
    expect(span).toBe(body);
    expect(zone.bodyMapping.bodyIndented).toBe(false);
  });

  it("function-body mode points at the spliced indented body block", () => {
    const body = `const isAdmin = user.role === "admin";\nreturn isAdmin;`;
    const zone = synthesizeZone({
      context: `type Context = { user: { role: string } };`,
      body,
      mode: "function-body",
    });
    // The indented span starts at the first character of the first
    // indented line and ends right before the closing `});`.
    const span = zone.source.slice(
      zone.bodyMapping.bodyContentStart,
      zone.bodyMapping.bodyContentEnd,
    );
    expect(span).toBe(
      `  const isAdmin = user.role === "admin";\n  return isAdmin;`,
    );
    expect(zone.bodyMapping.bodyIndented).toBe(true);
  });
});

describe("mapRangeToBody", () => {
  it("expression mode maps a body-internal range 1:1", () => {
    const body = `user.role === "admin"`;
    const zone = synthesizeZone({
      context: `type Context = { user: { role: string } };`,
      body,
      mode: "expression",
    });
    // `user.role` is at body offsets [0, 9). Translate the same range
    // through the synthesizer's offset.
    const synthStart = zone.bodyMapping.bodyContentStart;
    const result = mapRangeToBody(
      { start: synthStart, end: synthStart + 9 },
      body,
      zone.bodyMapping,
    );
    expect(result).toEqual({ start: 0, end: 9 });
  });

  it("expression mode returns null for a range outside the body", () => {
    const zone = synthesizeZone({
      context: `type Context = { user: { role: string } };`,
      body: `user.role === "admin"`,
      mode: "expression",
    });
    // Offset 0 is inside the `import` line — well before the body.
    const result = mapRangeToBody(
      { start: 0, end: 5 },
      `user.role === "admin"`,
      zone.bodyMapping,
    );
    expect(result).toBeNull();
  });

  it("function-body mode strips the 2-space indent for first-column matches", () => {
    const body = `const x = 1;\nreturn x > 0;`;
    const zone = synthesizeZone({
      context: `type Context = { x: number };`,
      body,
      mode: "function-body",
    });
    // In the synthesized source, the `const x` line starts at
    // bodyContentStart+2 (after the 2-space indent). The user's body
    // has `const x` starting at offset 0. Picking up the `x` itself:
    // synthesized offset of the `x` identifier:
    const synthOfX = zone.source.indexOf("const x = 1;") + "const ".length;
    const result = mapRangeToBody(
      { start: synthOfX, end: synthOfX + 1 },
      body,
      zone.bodyMapping,
    );
    expect(result).toEqual({
      start: "const ".length,
      end: "const ".length + 1,
    });
  });

  it("function-body mode strips the indent on a second line too", () => {
    const body = `const x = 1;\nreturn x > 0;`;
    const zone = synthesizeZone({
      context: `type Context = { x: number };`,
      body,
      mode: "function-body",
    });
    // Pick up the `return` keyword on line 2.
    const synthOfReturn = zone.source.indexOf("  return x > 0;") + 2;
    const result = mapRangeToBody(
      { start: synthOfReturn, end: synthOfReturn + 6 },
      body,
      zone.bodyMapping,
    );
    expect(result).not.toBeNull();
    expect(body.slice(result?.start, result?.end)).toBe("return");
  });
});
