/**
 * Declared result type: `expr<Context, R>(…)` and `(ctx): R => …`.
 * See spec/10-subset.md § Declared result type and spec/20-lowering.md
 * § Declared result type. Expected CEL is hand-written from the spec: a
 * declared result type emits nothing.
 */
import { describe, expect, it } from "vitest";
import { compile, DIAGNOSTIC_CODES } from "./index.js";

const HEADER =
  'import { expr, type Timestamp, type Duration, type Bytes } from "@mike-north/celscript-core";\n' +
  "export type Context = {\n" +
  "  n: number; s: string; xs: number[];\n" +
  "  t: Timestamp; u: Timestamp; d: Duration; b: Bytes;\n" +
  "};\n";

function compileSnippet(defaultExport: string, host: "node" | "browser" = "node") {
  return compile(`${HEADER}export default ${defaultExport};`, { host });
}

function mismatches(defaultExport: string, host: "node" | "browser" = "node") {
  return compileSnippet(defaultExport, host).diagnostics.filter(
    (d) => d.code === DIAGNOSTIC_CODES.RESULT_TYPE_MISMATCH,
  );
}

describe.each(["node", "browser"] as const)("declared result type (%s host)", (host) => {
  describe("accepts a body that matches, and emits the same CEL as without it", () => {
    const cases: [string, string][] = [
      ["expr<Context, boolean>((ctx) => ctx.n > 1)", "n > 1"],
      ["expr<Context>((ctx): boolean => ctx.n > 1)", "n > 1"],
      ["expr<Context, boolean>((ctx): boolean => ctx.n > 1)", "n > 1"],
      ["expr<Context, number>((ctx) => ctx.xs.length)", "size(xs)"],
      ["expr<Context, string | null>((ctx) => ctx.n > 1 ? ctx.s : null)", "n > 1 ? s : null"],
      ["expr<Context, unknown>((ctx) => ctx.s)", "s"],
      ['expr<Context, "a" | "b">((ctx) => ctx.n > 1 ? "a" : "b")', 'n > 1 ? "a" : "b"'],
      [
        "expr<Context, boolean>((ctx) => { const big = ctx.n > 1; return big; })",
        "cel.bind(big, n > 1, big)",
      ],
      [
        'expr<Context, string>((ctx) => { switch (ctx.s) { case "a": return "x"; default: return "y"; } })',
        's == "a" ? "x" : "y"',
      ],
      // A block-bodied callback's own `return` is not the snippet's return.
      [
        "expr<Context, boolean>((ctx) => ctx.xs.some((x) => { return x > 1; }))",
        "xs.exists(x, x > 1)",
      ],
    ];
    it.each(cases)("%s", (source, cel) => {
      const r = compileSnippet(source, host);
      expect(r.diagnostics).toEqual([]);
      expect(r.zones[0]?.cel).toBe(cel);
    });
  });

  describe("rejects a body that does not match with CEL025", () => {
    const cases: [string, string, string][] = [
      ["expr<Context, boolean>((ctx) => ctx.s)", "ctx.s", "string"],
      ["expr<Context>((ctx): boolean => ctx.s)", "ctx.s", "string"],
      ["expr<Context, number>((ctx) => { const a = ctx.s; return a; })", "a", "string"],
      ['expr<Context, "a" | "b">((ctx) => ctx.s)', "ctx.s", "string"],
      // Branded values are strings to TypeScript but not to CEL.
      ["expr<Context, string>((ctx) => ctx.t)", "ctx.t", "Timestamp"],
      ["expr<Context, string>((ctx) => ctx.b)", "ctx.b", "Bytes"],
      [
        "expr<Context, Duration>((ctx) => ctx.n > 1 ? ctx.t - ctx.u : null)",
        "ctx.n > 1 ? ctx.t - ctx.u : null",
        "Duration | null",
      ],
      [
        'expr<Context, number>((ctx) => { switch (ctx.s) { case "a": return 1; default: return "y"; } })',
        '"y"',
        '"y"',
      ],
    ];
    it.each(cases)("%s", (source, returned, actualType) => {
      const r = compileSnippet(source, host);
      const found = mismatches(source, host);
      expect(found).toHaveLength(1);
      const [diagnostic] = found;
      if (!diagnostic) throw new Error("expected a CEL025 diagnostic");
      const text = `${HEADER}export default ${source};`;
      expect(text.slice(diagnostic.range.start, diagnostic.range.end)).toBe(returned);
      expect(diagnostic.message).toContain(`returns \`${actualType}\``);
      expect(r.zones[0]?.cel).toBeNull();
    });
  });

  it("rejects a declared result type that does not resolve", () => {
    const r = compileSnippet("expr<Context, Undeclared>((ctx) => ctx.s)", host);
    const found = mismatches("expr<Context, Undeclared>((ctx) => ctx.s)", host);
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("`Undeclared` does not resolve");
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("checks both declarations when the type argument and the annotation disagree", () => {
    expect(mismatches("expr<Context, boolean>((ctx): string => ctx.s)", host)).toHaveLength(1);
  });

  describe("checks branded arithmetic by its CEL result, not TypeScript's number", () => {
    it.each([
      ["expr<Context, Duration>((ctx) => ctx.t - ctx.u)", "t - u"],
      ["expr<Context, Duration>((ctx) => ctx.d + ctx.d)", "d + d"],
      ["expr<Context, Timestamp>((ctx) => ctx.t + ctx.d)", "t + d"],
      // The form that also satisfies tsc (see spec § Declared result type).
      ["expr<Context, Timestamp>((ctx) => (ctx.t + ctx.d) as Timestamp)", "(t + d)"],
      ["expr<Context, Timestamp>((ctx) => ctx.t)", "t"],
      ["expr<Context, Timestamp>((ctx) => (ctx.t - ctx.d))", "(t - d)"],
      ["expr<Context, Bytes>((ctx) => ctx.b + ctx.b)", "b + b"],
      [
        "expr<Context, Duration>((ctx) => { const gap = ctx.t - ctx.u; return gap; })",
        "cel.bind(gap, t - u, gap)",
      ],
    ])("accepts %s", (source, cel) => {
      const r = compileSnippet(source, host);
      expect(r.diagnostics).toEqual([]);
      expect(r.zones[0]?.cel).toBe(cel);
    });

    it("rejects branded arithmetic against a different declared type, naming the CEL type", () => {
      const [diagnostic] = mismatches("expr<Context, number>((ctx) => ctx.t - ctx.u)", host);
      expect(diagnostic?.message).toContain("returns `Duration`");
    });
  });
});
