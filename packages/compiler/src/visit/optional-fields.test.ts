/** Checks presence detection under the compiler's TypeScript defaults. */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { EmitContext } from "./types.js";
import { optionalField } from "./optional-fields.js";

/** The compiler does not inherit a caller's tsconfig, so use its default optional-property mode. */
function fieldAccesses() {
  const fileName = "/optional-flow.ts";
  const source = 'declare const a: { f?: string | null }; a.f !== undefined && a.f;';
  const options: ts.CompilerOptions = { strict: true, noEmit: true };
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
  it("guards an unguarded read and honors a preceding definedness check", () => {
    const [unguarded, narrowed] = fieldAccesses();
    expect(unguarded).not.toBeNull();
    expect(narrowed).toBeNull();
  });
});
