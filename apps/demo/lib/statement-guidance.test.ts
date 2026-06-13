/**
 * Tests for statement-vs-expression guidance.
 *
 * The expression-only body pane shows ONE targeted message (plus a "Wrap in
 * IIFE" affordance) when an author types statements instead of an expression.
 * These tests pin both the detection and the lossless wrap rewrite.
 *
 * @see ./statement-guidance.ts
 */

import { describe, expect, it } from "vitest";
import { compile } from "@mike-north/celscript-compiler";
import { synthesizeZone } from "./synthesize";
import { detectStatementGuidance, wrapInIife } from "./statement-guidance";

describe("detectStatementGuidance — expressions (no guidance)", () => {
  it("returns null for a simple binary expression", () => {
    expect(detectStatementGuidance(`user.role === "admin"`)).toBeNull();
  });

  it("returns null for a ternary expression", () => {
    expect(
      detectStatementGuidance(`req.path === "/public" ? true : user.role === "admin"`),
    ).toBeNull();
  });

  it("returns null for a macro call expression", () => {
    expect(detectStatementGuidance(`roles.some((r) => r === "reader")`)).toBeNull();
  });

  it("returns null for an already-wrapped zero-arg IIFE", () => {
    // The IIFE is itself an expression (a CallExpression) — no guidance.
    expect(
      detectStatementGuidance(`(() => {\n  switch (role) {\n    default:\n      return false;\n  }\n})()`),
    ).toBeNull();
  });

  it("returns null for empty / whitespace-only input", () => {
    expect(detectStatementGuidance("")).toBeNull();
    expect(detectStatementGuidance("   \n  ")).toBeNull();
  });
});

describe("detectStatementGuidance — statements (guidance shown)", () => {
  it("names a bare switch", () => {
    const g = detectStatementGuidance(`switch (role) {\n  default:\n    return false;\n}`);
    expect(g?.keyword).toBe("switch");
    expect(g?.message).toBe(
      "`switch` is a statement, not an expression — wrap it in a zero-arg IIFE: `(() => { … })()`",
    );
  });

  it("names a const declaration", () => {
    const g = detectStatementGuidance(`const mask = 4 | 2;\nreturn mask;`);
    expect(g?.keyword).toBe("const");
  });

  it("names a let declaration", () => {
    expect(detectStatementGuidance(`let x = 1; return x;`)?.keyword).toBe("let");
  });

  it("names a bare return", () => {
    expect(detectStatementGuidance(`return user.role === "admin";`)?.keyword).toBe(
      "return",
    );
  });

  it("names a for-of loop", () => {
    const g = detectStatementGuidance(
      `for (const r of roles) {\n  if (r === required) return true;\n}\nreturn false;`,
    );
    expect(g?.keyword).toBe("for");
  });

  it("names an if statement", () => {
    expect(detectStatementGuidance(`if (x) { return true; } return false;`)?.keyword).toBe(
      "if",
    );
  });

  it("names a while loop", () => {
    expect(detectStatementGuidance(`while (x) { x = false; } return x;`)?.keyword).toBe(
      "while",
    );
  });

  it("flags multiple statements even when the first is an expression", () => {
    // `doThing(); return 1;` — leading expression statement followed by more.
    const g = detectStatementGuidance(`foo();\nreturn 1;`);
    expect(g).not.toBeNull();
  });
});

describe("wrapInIife", () => {
  it("wraps a single statement and indents it one level", () => {
    expect(wrapInIife(`return user.role === "admin";`)).toBe(
      `(() => {\n  return user.role === "admin";\n})()`,
    );
  });

  it("wraps multi-line statements preserving relative indentation", () => {
    const body = `const mask = 4 | 2;\nreturn (permissions & mask) === mask;`;
    expect(wrapInIife(body)).toBe(
      `(() => {\n  const mask = 4 | 2;\n  return (permissions & mask) === mask;\n})()`,
    );
  });

  it("preserves nested indentation inside the wrapped block", () => {
    const body = `switch (role) {\n  case "admin":\n    return true;\n}`;
    expect(wrapInIife(body)).toBe(
      `(() => {\n  switch (role) {\n    case "admin":\n      return true;\n  }\n})()`,
    );
  });

  it("leaves blank lines blank (no trailing-space indent)", () => {
    const body = `const a = 1;\n\nreturn a;`;
    expect(wrapInIife(body)).toBe(`(() => {\n  const a = 1;\n\n  return a;\n})()`);
  });
});

describe("wrapInIife — round-trips through the compiler", () => {
  // The wrap must be lossless: the wrapped body compiles to the same CEL the
  // author intended. Detection + wrap is the affordance the UI offers.
  it("a flagged switch body compiles after wrapping", () => {
    const body = `switch (role) {\n  case "admin":\n  case "editor":\n    return true;\n  case "guest":\n    return false;\n  default:\n    return fallback;\n}`;
    // Before: detection flags it.
    expect(detectStatementGuidance(body)?.keyword).toBe("switch");

    // After: wrap, synthesize, compile — clean CEL, no errors.
    const wrapped = wrapInIife(body);
    expect(detectStatementGuidance(wrapped)).toBeNull();
    const zone = synthesizeZone({
      context: `type Context = { role: "admin" | "editor" | "guest"; fallback: boolean };`,
      body: wrapped,
    });
    const result = compile(zone.source);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    // spec § 20.5 Switch lift — fallthrough groups OR the equality tests.
    expect(result.zones[0]?.cel).toBe(
      `(role == "admin" || role == "editor") ? true : role == "guest" ? false : fallback`,
    );
  });
});

describe("detectStatementGuidance — expression-position parsing (no false positives)", () => {
  // The synthesized zone evaluates the body in `return (<body>);` — an
  // object literal is a valid expression there even though it parses as a
  // block statement at script top level (regression: the banner wrongly
  // suggested wrapping `{ a: 1 }` in an IIFE).
  it("does not flag a bare object literal", () => {
    expect(detectStatementGuidance('{ a: 1 }')).toBeNull();
  });
  it("does not flag an object literal with a trailing semicolon (synthesize trims it)", () => {
    expect(detectStatementGuidance('{ a: 1 };')).toBeNull();
  });
  it("does not flag a multi-line object literal", () => {
    expect(detectStatementGuidance('{\n  a: 1,\n  b: "x",\n}')).toBeNull();
  });
  it("still flags a real block of statements", () => {
    expect(detectStatementGuidance('const a = 1; return a;')).not.toBeNull();
  });
  it("still flags a switch", () => {
    expect(detectStatementGuidance('switch (x) { default: return 1; }')?.keyword).toBe("switch");
  });
});
