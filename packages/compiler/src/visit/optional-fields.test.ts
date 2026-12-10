/** Checks that presence detection respects flow types under both optional-property modes. */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { EmitContext } from "./types.js";
import { optionalField } from "./optional-fields.js";

/** Build a checker with the requested TypeScript option while keeping the source fixed. */
function fieldAccesses(exactOptionalPropertyTypes: boolean) {
  const fileName = "/optional-flow.ts";
  const source = 'declare const a: { f?: string | null }; a.f !== undefined && a.f;';
  const options: ts.CompilerOptions = { strict: true, exactOptionalPropertyTypes, noEmit: true };
  const host = ts.createCompilerHost(options);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) =>
    name === fileName
      ? ts.createSourceFile(name, source, languageVersion, true)
      : originalGetSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile);
  const program = ts.createProgram({ rootNames: [fileName], options, host });
  const sourceFile = program.getSourceFile(fileName);
  if (!sourceFile) throw new Error("Missing flow test source");
  const nodes: ts.PropertyAccessExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "f") nodes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  const ctx = { checker: program.getTypeChecker(), contextParamName: undefined } as EmitContext;
  return nodes.map((node) => optionalField(node, ctx));
}

describe("optional-field flow types", () => {
  for (const exact of [false, true]) {
    it(`keeps the unguarded read guarded and handles && flow safely (exact=${String(exact)})`, () => {
      const [unguarded, narrowed] = fieldAccesses(exact);
      expect(unguarded).not.toBeNull();
      // With exact optional property types, the declared type alone cannot
      // prove that `undefined` was removed by flow, so retain the guard.
      if (exact) expect(narrowed).not.toBeNull();
      else expect(narrowed).toBeNull();
    });
  }
});
