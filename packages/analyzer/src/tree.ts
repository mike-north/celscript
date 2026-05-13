import ts from "typescript";

export interface BranchNode {
  readonly kind: "branch";
  readonly id: string;
  readonly condition: string;
  readonly whenTrue: DecisionNode;
  readonly whenFalse: DecisionNode;
}

export interface LeafNode {
  readonly kind: "leaf";
  readonly id: string;
  readonly expression: string;
}

export type DecisionNode = BranchNode | LeafNode;

export interface AnalyzeResult {
  readonly tree: DecisionNode | null;
  readonly zoneCount: number;
}

/**
 * Build a decision tree from the *first* `cel()` zone in `source`.
 *
 * "Outer branching" is collected from ternaries and short-circuit `&&` / `||`
 * at the expression top level. Macro callback bodies (`.some`, `.every`, etc.)
 * are treated as opaque leaves — they get the raw source text of the callback
 * body as their expression label.
 */
export function analyze(source: string): AnalyzeResult {
  const sf = ts.createSourceFile(
    "input.ts",
    source,
    ts.ScriptTarget.Latest,
    /*setParentNodes*/ true,
    ts.ScriptKind.TS
  );

  const zone = findFirstZone(sf);
  if (!zone) {
    return { tree: null, zoneCount: 0 };
  }

  const counter = { n: 0 };
  const tree = nodeFromExpression(zone.body, zone.contextParamName, counter);
  return { tree, zoneCount: 1 };
}

interface ZoneInfo {
  readonly body: ts.Expression;
  readonly contextParamName: string | undefined;
}

function findFirstZone(sf: ts.SourceFile): ZoneInfo | null {
  for (const stmt of sf.statements) {
    if (!ts.isExportAssignment(stmt) || stmt.isExportEquals) continue;
    const call = stmt.expression;
    if (!ts.isCallExpression(call)) continue;
    if (!ts.isIdentifier(call.expression) || call.expression.text !== "expr") continue;
    const [arg] = call.arguments;
    if (!arg || !ts.isArrowFunction(arg)) continue;
    const [param] = arg.parameters;
    const paramName = param && ts.isIdentifier(param.name) ? param.name.text : undefined;
    const body = ts.isBlock(arg.body)
      ? extractReturnExpression(arg.body)
      : (arg.body as ts.Expression);
    if (body) {
      return { body, contextParamName: paramName };
    }
  }
  return null;
}

function extractReturnExpression(block: ts.Block): ts.Expression | undefined {
  if (block.statements.length === 1) {
    const stmt = block.statements[0];
    if (stmt && ts.isReturnStatement(stmt) && stmt.expression) {
      return stmt.expression;
    }
  }
  return undefined;
}

function nodeFromExpression(
  expr: ts.Expression,
  ctxName: string | undefined,
  counter: { n: number }
): DecisionNode {
  const e = unwrapParens(expr);

  if (ts.isConditionalExpression(e)) {
    return {
      kind: "branch",
      id: nextId(counter),
      condition: renderExpr(e.condition, ctxName),
      whenTrue: nodeFromExpression(e.whenTrue, ctxName, counter),
      whenFalse: nodeFromExpression(e.whenFalse, ctxName, counter),
    };
  }

  if (
    ts.isBinaryExpression(e) &&
    (e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      e.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  ) {
    const isAnd = e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
    const condition = renderExpr(e.left, ctxName);
    const rightNode = nodeFromExpression(e.right, ctxName, counter);
    const literalNode = (value: string): LeafNode => ({
      kind: "leaf",
      id: nextId(counter),
      expression: value,
    });
    return {
      kind: "branch",
      id: nextId(counter),
      condition,
      whenTrue: isAnd ? rightNode : literalNode("true"),
      whenFalse: isAnd ? literalNode("false") : rightNode,
    };
  }

  return {
    kind: "leaf",
    id: nextId(counter),
    expression: renderExpr(e, ctxName),
  };
}

function unwrapParens(node: ts.Expression): ts.Expression {
  let cur = node;
  while (ts.isParenthesizedExpression(cur)) {
    cur = cur.expression;
  }
  return cur;
}

function nextId(counter: { n: number }): string {
  counter.n += 1;
  return `n${counter.n.toString()}`;
}

/**
 * Render a TS expression as a display string. Strips the bound context
 * parameter from member chains so labels match the CEL output.
 */
function renderExpr(expr: ts.Expression, ctxName: string | undefined): string {
  const text = expr.getText();
  if (!ctxName) return text;
  const pattern = new RegExp(`\\b${escapeRegExp(ctxName)}\\.`, "g");
  return text.replace(pattern, "");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
