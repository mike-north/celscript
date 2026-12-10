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
});
