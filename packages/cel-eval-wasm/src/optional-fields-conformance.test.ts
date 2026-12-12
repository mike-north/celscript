/** Verifies the specified absence and null branches against the cel-go evaluator. */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it, beforeAll } from "vitest";
import { compile } from "@mike-north/celscript-compiler";
import { loadRuntimeFromDisk } from "./test-helpers.js";
import type { CelRuntime } from "./runtime.js";

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
/** The suite must execute the reference evaluator, not silently pass when it is absent. */
const ready = existsSync(join(dist, "cel-eval.wasm")) && existsSync(join(dist, "wasm_exec.js"));
/** A required outer record lets CEL test presence of its optional members. */
const contextType = '{ a: { f?: string | null; g?: { h?: string | null } | null } }';
/** Each expected row follows JavaScript's omitted, null, and present semantics. */
const rules = [
  ['ctx.a.f ?? "d"', ['d', 'd', 'x']],
  ['ctx.a.f !== ""', [true, true, true]],
  ['ctx.a.f === null', [false, true, false]],
  ['ctx.a.f === undefined', [true, false, false]],
  ['ctx.a.f == null', [true, true, false]],
  ['"f" in ctx.a', [false, true, true]],
  ['ctx.a["f"] ?? "d"', ['d', 'd', 'x']],
  ['ctx.a.g?.h ?? "d"', ['d', 'd', 'x']],
  ['ctx.a.f !== undefined && ctx.a.f !== null && ctx.a.f.startsWith("x")', [false, false, true]],
  ['ctx.a.f !== undefined ? ctx.a.f ?? "n" : "d"', ['d', 'n', 'x']],
] as const;
/** The same three records exercise every rule, including an absent `g` receiver. */
const records = [
  { a: {} },
  { a: { f: null, g: { h: null } } },
  { a: { f: 'x', g: { h: 'x' } } },
];
/** These contexts distinguish omission from explicit null and a present value at each guard. */
const edgeRules = [
  { type: '{ a: { loop?: string | null } }', rule: 'ctx.a.loop !== "x"', records: [{ a: {} }, { a: { loop: null } }, { a: { loop: 'x' } }], expected: [true, true, false] },
  { type: '{ a: { loop?: string | null } }', rule: 'ctx.a.loop === undefined', records: [{ a: {} }, { a: { loop: null } }, { a: { loop: 'x' } }], expected: [true, false, false] },
  { type: '{ a: { loop?: string | null } }', rule: 'ctx.a.loop == null', records: [{ a: {} }, { a: { loop: null } }, { a: { loop: 'x' } }], expected: [true, true, false] },
  { type: '{ a: { "my-key"?: string | null } }', rule: 'ctx.a["my-key"] !== "x"', records: [{ a: {} }, { a: { 'my-key': null } }, { a: { 'my-key': 'x' } }], expected: [true, true, false] },
  { type: '{ a: { loop?: { h?: string | null } | null } }', rule: 'ctx.a.loop?.h ?? "d"', records: [{ a: {} }, { a: { loop: null } }, { a: { loop: {} } }, { a: { loop: { h: null } } }, { a: { loop: { h: 'x' } } }], expected: ['d', 'd', 'd', 'd', 'x'] },
  { type: '{ u: { g?: { h?: string | null } } | null }', rule: 'ctx.u?.g?.h ?? "d"', records: [{ u: null }, { u: {} }, { u: { g: {} } }, { u: { g: { h: null } } }, { u: { g: { h: 'x' } } }], expected: ['d', 'd', 'd', 'd', 'x'] },
  { type: '{ flag: boolean; a: { f?: string | null } | null; b: { f?: string | null } | null }', rule: '(ctx.flag ? ctx.a : ctx.b)?.f ?? "d"', records: [{ flag: true, a: {}, b: null }, { flag: false, a: null, b: null }, { flag: true, a: { f: null }, b: null }, { flag: false, a: null, b: { f: 'x' } }], expected: ['d', 'd', 'd', 'x'] },
] as const;

(ready ? describe : describe.skip)("optional field conformance in cel-go", () => {
  let runtime: CelRuntime;
  beforeAll(async () => { runtime = await loadRuntimeFromDisk(); });
  for (const [rule, expected] of rules) {
    it(rule, () => {
      const source = `import { expr } from "@mike-north/celscript-core"; type Ctx = ${contextType}; export default expr<Ctx>((ctx) => ${rule});`;
      const result = compile(source);
      expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      const cel = result.zones[0]?.cel;
      expect(cel).toBeTruthy();
      if (cel == null) throw new Error(`No CEL for ${rule}`);
      const program = runtime.compile(cel);
      expect('programId' in program).toBe(true);
      if (!('programId' in program)) return;
      records.forEach((record, index) => {
        const value = runtime.evaluate(program.programId, record);
        expect(value.ok).toBe(true);
        if (value.ok) expect(value.value).toEqual(expected[index]);
      });
      runtime.release(program.programId);
    });
  }
  for (const { type, rule, records: inputs, expected } of edgeRules) {
    it(rule, () => {
      const source = `import { expr } from "@mike-north/celscript-core"; type Ctx = ${type}; export default expr<Ctx>((ctx) => ${rule});`;
      const result = compile(source);
      expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      const cel = result.zones[0]?.cel;
      if (cel == null) throw new Error(`No CEL for ${rule}`);
      const program = runtime.compile(cel);
      expect('programId' in program).toBe(true);
      if (!('programId' in program)) return;
      inputs.forEach((input, index) => {
        const value = runtime.evaluate(program.programId, input);
        expect(value.ok).toBe(true);
        if (value.ok) expect(value.value).toEqual(expected[index]);
      });
      runtime.release(program.programId);
    });
  }
  it("rejects every nested optional destructuring form before CEL evaluation", () => {
    for (const body of ['{ const { f } = ctx.a; return f ?? "d"; }', '{ const { f } = ctx.a; return f === null; }', '{ const { f = "d" } = ctx.a; return f; }']) {
      const source = `import { expr } from "@mike-north/celscript-core"; type Ctx = { a: { f?: string | null } }; export default expr<Ctx>((ctx) => ${body});`;
      const result = compile(source);
      expect(result.diagnostics.some((d) => d.code === 'CEL001' && d.message.includes('ctx.a.f ?? fallback'))).toBe(true);
      expect(result.zones[0]?.cel).toBeNull();
    }
  });
});
