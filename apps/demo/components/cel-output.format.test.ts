/**
 * Tests for the CEL display formatter.
 *
 * The formatted text feeds BOTH the read-only pane and the "Copy CEL"
 * button, so it must remain valid CEL. With `semi: false`, prettier emits
 * a defensive leading `;` when an expression statement starts with `(` —
 * regression: paren-leading outputs (now common: guarded-ternary chain
 * lowerings in operand position) copied as `;(user == null ? …`, which no
 * CEL parser accepts.
 *
 * @see https://prettier.io/docs/en/options.html#semicolons
 */
import { describe, expect, it } from "vitest";
import { formatCel } from "./cel-output";

describe("formatCel", () => {
  it("does not prefix paren-leading expressions with a defensive semicolon", async () => {
    const out = await formatCel('(user == null ? null : user.role) == "admin"');
    expect(out.startsWith(";")).toBe(false);
    expect(out).toContain("user == null");
  });

  it("leaves plain expressions untouched apart from formatting", async () => {
    const out = await formatCel('user.role == "admin"');
    expect(out).toBe('user.role == "admin"');
  });

  it("unwraps the brace-disambiguation parens and preserves quoted map keys", async () => {
    // {"a": 1} (string key) and {a: 1} (identifier key) are DIFFERENT CEL
    // maps — prettier must not unquote keys (regression: displayed and
    // copied {"a": 1.0} as { a: 1.0 }).
    const out = await formatCel('{"a": 1.0}');
    expect(out.startsWith("{")).toBe(true);
    expect(out).toContain('"a"');
    expect(out.startsWith(";")).toBe(false);
  });
});
