import ts from "typescript";

/**
 * A located celscript zone.
 *
 * A snippet's entry point is `export default expr(<arrow>)`. The compiler
 * walks to the file's default-export assignment, verifies the value is a
 * call to the identifier `expr`, and takes the first argument's arrow body
 * as the expression to compile.
 *
 * The arrow's first parameter is the bound context; its name is stripped
 * from member-access chains during emission. The companion
 * `export type Context = …` is a tooling convention — the compiler does
 * not read it.
 */
export interface CelZone {
  /** The whole `export default …` assignment. */
  readonly exportAssignment: ts.ExportAssignment;
  /** The `expr(...)` call wrapping the arrow. */
  readonly markerCall: ts.CallExpression;
  /** The wrapped arrow function. */
  readonly arrow: ts.ArrowFunction;
  readonly contextParam: ts.ParameterDeclaration | undefined;
  readonly body: ts.Node;
}

export const MARKER_NAME = "expr";

export function extractZones(sourceFile: ts.SourceFile): CelZone[] {
  const zones: CelZone[] = [];
  for (const stmt of sourceFile.statements) {
    if (!ts.isExportAssignment(stmt) || stmt.isExportEquals) continue;
    const zone = zoneFromExportDefault(stmt);
    if (zone) zones.push(zone);
  }
  return zones;
}

function zoneFromExportDefault(stmt: ts.ExportAssignment): CelZone | null {
  const expression = stmt.expression;
  if (!ts.isCallExpression(expression)) return null;
  if (!isMarkerCallee(expression.expression)) return null;
  const [firstArg] = expression.arguments;
  if (!firstArg || !ts.isArrowFunction(firstArg)) return null;
  return {
    exportAssignment: stmt,
    markerCall: expression,
    arrow: firstArg,
    contextParam: firstArg.parameters[0],
    body: firstArg.body,
  };
}

function isMarkerCallee(node: ts.Expression): boolean {
  return ts.isIdentifier(node) && node.text === MARKER_NAME;
}
