/**
 * Tests for synthesizeZone.
 *
 * Each test asserts the full synthesized snippet so reviewers can see the
 * exact wrapper shape the compiler will consume. The shape is the contract
 * between the demo and the compiler — if the compiler's accepted snippet
 * format changes, these tests are the canary.
 *
 * The playground is expression-only; statement-oriented snippets are
 * authored as a zero-arg IIFE (`(() => { … })()`), which is itself an
 * expression and flows through the single expression path below.
 *
 * @see ../synthesize.ts
 */

import { describe, expect, it } from "vitest";
import { compile, DIAGNOSTIC_CODES } from "@mike-north/celscript-compiler";
import { mapRangeToBody, synthesizeZone } from "./synthesize";

describe("synthesizeZone", () => {
  it("wraps an expression with destructured context", () => {
    const result = synthesizeZone({
      context: `export type Context = { user: { role: string }; req: { method: string } };`,
      body: `user.role === "admin" && req.method === "GET"`,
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
    });
    expect(result.source).toContain(`return a > 0;`);
    expect(result.source).not.toContain(`return a > 0;;`);
  });

  it("falls back to `true` when the body is empty", () => {
    // Empty body → `return true;` — still compilable while the user types.
    const result = synthesizeZone({
      context: `type Context = { a: number };`,
      body: "",
    });
    expect(result.source).toContain(`return true;`);
  });

  it("omits the destructuring step when Context has no parseable keys", () => {
    const result = synthesizeZone({
      context: `type Context = number;`, // not an object shape
      body: `ctx > 0`,
    });
    expect(result.destructuredKeys).toEqual([]);
    expect(result.source).not.toContain(`const {`);
    expect(result.source).toContain(`return ctx > 0;`);
  });

  it("omits both the type param and destructuring when Context is missing", () => {
    const result = synthesizeZone({
      context: "",
      body: `ctx.x > 0`,
    });
    expect(result.destructuredKeys).toEqual([]);
    expect(result.source).toContain(`expr((ctx) => {`);
    expect(result.source).not.toContain(`<Context>`);
    expect(result.source).not.toContain(`const {`);
  });

  it("never annotates ctx with `: Context` (expression-only, no signature strip)", () => {
    const result = synthesizeZone({
      context: `type Context = { x: number };`,
      body: `x > 0`,
    });
    expect(result.source).toContain(`(ctx) =>`);
    expect(result.source).not.toContain(`ctx: Context`);
  });

  it("splices a zero-arg IIFE body verbatim into the return slot", () => {
    // Statement-oriented snippets are authored as an IIFE — a single
    // expression as far as the synthesizer is concerned.
    const result = synthesizeZone({
      context: `type Context = { role: "admin" | "guest" };`,
      body: `(() => {\n  switch (role) {\n    case "admin":\n      return true;\n    default:\n      return false;\n  }\n})()`,
    });
    expect(result.source).toBe(
      `import { expr } from "@mike-north/celscript-core";\n\n` +
        `type Context = { role: "admin" | "guest" };\n\n` +
        `export default expr<Context>((ctx) => {\n` +
        `  const { role } = ctx;\n` +
        `  return (() => {\n` +
        `  switch (role) {\n` +
        `    case "admin":\n` +
        `      return true;\n` +
        `    default:\n` +
        `      return false;\n` +
        `  }\n` +
        `})();\n` +
        `});\n`,
    );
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

  it("optional chaining lowers to the bind form", () => {
    const zone = synthesizeZone({
      context: `type Context = { user: { role?: string } | null; defaults: { role: string } };`,
      body: `(user?.role ?? defaults.role) === "admin"`,
    });
    // The destructured `user` and `defaults` collapse to bare names; the
    // compiler's context-strip leaves them unchanged. The body author
    // wrote a parenthesized sub-expression as the LHS of `===`; the
    // compiler preserves the grouping in the CEL output to match
    // precedence faithfully (spec § 20.2 — operators pass through).
    expect(celOf(zone)).toBe(
      `(user == null ? defaults.role : (has(user.role) && user.role != null ? user.role : defaults.role)) == "admin"`,
    );
  });

  it("an IIFE with const + return lowers to a const-bind chain", () => {
    // Spec § 20.5: a zero-arg IIFE lowers identically to the equivalent
    // block body — `const x = …; return …;` becomes a cel.bind chain.
    const zone = synthesizeZone({
      context: `type Context = { user: { role: string; age: number } };`,
      body:
        `(() => {\n` +
        `  const isAdmin = user.role === "admin";\n` +
        `  return isAdmin || user.age >= 18;\n` +
        `})()`,
    });
    expect(celOf(zone)).toBe(
      `cel.bind(isAdmin, user.role == "admin", isAdmin || user.age >= 18)`,
    );
  });

  it("a body without destructured keys still compiles when it avoids root ctx", () => {
    // When Context has no parseable keys, synthesizeZone omits the
    // destructuring line. Expressions that don't depend on the root context
    // still compile normally while the author is working on the context type.
    const zone = synthesizeZone({
      context: `type Context = number;`,
      body: `true`,
    });
    expect(celOf(zone)).toBe(`true`);
  });

  it("a body using root ctx gets compiler feedback", () => {
    const zone = synthesizeZone({
      context: `type Context = number;`,
      body: `ctx > 0`,
    });
    const r = compile(zone.source);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
});

describe("synthesizeZone — bodyMapping", () => {
  it("points at the body text after `  return `", () => {
    const body = `user.role === "admin"`;
    const zone = synthesizeZone({
      context: `type Context = { user: { role: string } };`,
      body,
    });
    const span = zone.source.slice(
      zone.bodyMapping.bodyContentStart,
      zone.bodyMapping.bodyContentEnd,
    );
    expect(span).toBe(body);
  });

  it("points at a multi-line IIFE body verbatim", () => {
    const body = `(() => {\n  const x = 1;\n  return x > 0;\n})()`;
    const zone = synthesizeZone({
      context: `type Context = { x: number };`,
      body,
    });
    const span = zone.source.slice(
      zone.bodyMapping.bodyContentStart,
      zone.bodyMapping.bodyContentEnd,
    );
    expect(span).toBe(body);
  });
});

describe("mapRangeToBody", () => {
  it("maps a body-internal range 1:1", () => {
    const body = `user.role === "admin"`;
    const zone = synthesizeZone({
      context: `type Context = { user: { role: string } };`,
      body,
    });
    // `user.role` is at body offsets [0, 9). Translate the same range
    // through the synthesizer's offset.
    const synthStart = zone.bodyMapping.bodyContentStart;
    const result = mapRangeToBody(
      { start: synthStart, end: synthStart + 9 },
      zone.bodyMapping,
    );
    expect(result).toEqual({ start: 0, end: 9 });
  });

  it("returns null for a range outside the body", () => {
    const zone = synthesizeZone({
      context: `type Context = { user: { role: string } };`,
      body: `user.role === "admin"`,
    });
    // Offset 0 is inside the `import` line — well before the body.
    const result = mapRangeToBody({ start: 0, end: 5 }, zone.bodyMapping);
    expect(result).toBeNull();
  });

  it("returns null for a range that overruns the body end", () => {
    const zone = synthesizeZone({
      context: `type Context = { x: number };`,
      body: `x > 0`,
    });
    // A range starting in the body but ending past `bodyContentEnd`
    // (e.g. spanning into the trailing `;`) is not author-fixable text.
    const result = mapRangeToBody(
      {
        start: zone.bodyMapping.bodyContentStart,
        end: zone.bodyMapping.bodyContentEnd + 1,
      },
      zone.bodyMapping,
    );
    expect(result).toBeNull();
  });
});
