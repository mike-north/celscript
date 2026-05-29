import { describe, expect, it } from "vitest";
import {
  compile,
  DIAGNOSTIC_CODES,
  DIVERGENCE_DOCS,
} from "@mike-north/celscript-compiler";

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

  it("inherent-divergence diagnostics carry a helpUri the plugin appends to messageText", () => {
    const src = `
      import { expr } from "@mike-north/celscript-core";
      export default expr((ctx) => ctx.role == "admin");
    `;
    const looseEq = compile(src).diagnostics.find(
      (d) => d.code === DIAGNOSTIC_CODES.LOOSE_EQUALITY
    );
    expect(looseEq).toBeDefined();
    if (!looseEq) return;
    expect(looseEq.helpUri).toBe(DIVERGENCE_DOCS.looseEquality);
    // Mirror the plugin's messageText composition (celToTsDiagnostic).
    const messageText = looseEq.helpUri
      ? `[${looseEq.code}] ${looseEq.message} See ${looseEq.helpUri}`
      : `[${looseEq.code}] ${looseEq.message}`;
    expect(messageText).toContain(DIVERGENCE_DOCS.looseEquality);
  });
});
