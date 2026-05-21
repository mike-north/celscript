import { describe, expect, it } from "vitest";
import { compile, DIAGNOSTIC_CODES } from "@mike-north/celscript-compiler";

/**
 * Until a full ts.LanguageService fixture harness is wired up, this smoke
 * suite asserts the data flow our plugin relies on:
 *   - the compiler reports diagnostics for invalid zones
 *   - those diagnostics carry ranges that can be mapped to ts.Diagnostic
 */
describe("ts-plugin data flow", () => {
  it("compiler emits a ranged diagnostic that can be translated to ts shape", () => {
    const src = `
      import { expr } from "@mike-north/celscript-core";
      export default expr((ctx) => ctx.role == "admin");
    `;
    const result = compile(src);
    const looseEq = result.diagnostics.find(
      (d) => d.code === DIAGNOSTIC_CODES.LOOSE_EQUALITY
    );
    expect(looseEq).toBeDefined();
    expect(looseEq?.range.start).toBeGreaterThan(0);
    expect(looseEq?.range.end).toBeGreaterThan(looseEq?.range.start ?? 0);
  });
});
