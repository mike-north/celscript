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

/**
 * A `.some` / `.every` / `.filter` / `.map` macro call expanded so its
 * callback body's branching is visible in the tree. The macro is rendered
 * as a wrapping node that scopes a single bound parameter, and the body
 * is a regular `DecisionNode` recursively analyzed — so a `.every(r => r.x
 * === "a" || r.y === "b")` becomes a quantifier above a logical-`||`
 * branch above two leaves, not an opaque "<macro call>" leaf.
 */
export interface QuantifierNode {
  readonly kind: "quantifier";
  readonly id: string;
  /** The JS macro name as it appears in source: `some`, `every`, `filter`, `map`. */
  readonly macro: "some" | "every" | "filter" | "map";
  /** Source text of the iterable expression, with the ctx prefix stripped. */
  readonly iterable: string;
  /** Bound parameter name (e.g. `r` for `.every(r => …)`). */
  readonly param: string;
  /** Analyzed callback body. References to `param` render as-is. */
  readonly body: DecisionNode;
}

export type DecisionNode = BranchNode | LeafNode | QuantifierNode;

export interface AnalyzeResult {
  readonly tree: DecisionNode | null;
  readonly zoneCount: number;
}

/**
 * Build a decision tree from the *first* `cel()` zone in `source`.
 *
 * "Outer branching" is collected from ternaries, short-circuit `&&` / `||`,
 * and `switch` statements (including the `switch (true) { case <cond>: … }`
 * rule-chain idiom) at the expression top level. Macro callbacks
 * (`.some`, `.every`, `.filter`, `.map`) expand into a `QuantifierNode`
 * that scopes the bound parameter over the recursively-analyzed body,
 * so a callback with an internal `||` or ternary shows its branching
 * inside the macro instead of collapsing to one opaque leaf.
 *
 * Leading `const` declarations before the final return/switch are skipped
 * over for visualization — the bound names render as identifiers inline.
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
  const tree =
    zone.body.kind === "expr"
      ? nodeFromExpression(zone.body.expr, zone.contextParamName, counter)
      : nodeFromSwitch(zone.body.switch, zone.contextParamName, counter);
  return { tree, zoneCount: 1 };
}

/**
 * The visualizable shape of a zone's body. Either an expression (the
 * canonical concise-arrow case, or a block ending in `return EXPR;`) or
 * a switch statement (mapped to a left-leaning chain of branches).
 */
type ZoneBody =
  | { readonly kind: "expr"; readonly expr: ts.Expression }
  | { readonly kind: "switch"; readonly switch: ts.SwitchStatement };

interface ZoneInfo {
  readonly body: ZoneBody;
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
    const body = ts.isBlock(arg.body) ? zoneBodyFromBlock(arg.body) : { kind: "expr" as const, expr: arg.body };
    if (body) {
      return { body, contextParamName: paramName };
    }
  }
  return null;
}

/**
 * Find the trailing visualizable form in a block — either the last
 * `return EXPR;` or the last `switch` statement. Leading `const`
 * declarations are skipped; the analyzer doesn't render them as
 * separate nodes (their bound names appear inline in case/leaf labels).
 */
function zoneBodyFromBlock(block: ts.Block): ZoneBody | null {
  const last = block.statements[block.statements.length - 1];
  if (!last) return null;
  if (ts.isReturnStatement(last) && last.expression) {
    return { kind: "expr", expr: last.expression };
  }
  if (ts.isSwitchStatement(last)) {
    return { kind: "switch", switch: last };
  }
  return null;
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

  if (ts.isCallExpression(e)) {
    const quantifier = tryMacroQuantifier(e, ctxName, counter);
    if (quantifier) return quantifier;
  }

  return {
    kind: "leaf",
    id: nextId(counter),
    expression: renderExpr(e, ctxName),
  };
}

const MACRO_METHODS: ReadonlySet<QuantifierNode["macro"]> = new Set([
  "some",
  "every",
  "filter",
  "map",
]);

/**
 * Detect `<iter>.{some,every,filter,map}(<param> => <body>)` and turn it
 * into a `QuantifierNode` whose body is the recursively-analyzed callback.
 * Returns null when the call isn't a recognised macro, the callback isn't
 * a single-param arrow, or the arrow's block body has a shape the analyzer
 * doesn't yet visualize (more than one statement / non-`return` statement).
 */
function tryMacroQuantifier(
  call: ts.CallExpression,
  ctxName: string | undefined,
  counter: { n: number }
): QuantifierNode | null {
  if (!ts.isPropertyAccessExpression(call.expression)) return null;
  const method = call.expression.name.text;
  if (!isMacroMethod(method)) return null;
  const [callback] = call.arguments;
  if (!callback || !ts.isArrowFunction(callback)) return null;
  const [param] = callback.parameters;
  if (!param || !ts.isIdentifier(param.name)) return null;

  let bodyExpr: ts.Expression;
  if (ts.isBlock(callback.body)) {
    // Only the trivial `{ return EXPR; }` block — anything richer (const
    // decls inside the callback) falls back to an opaque leaf for now.
    const stmts = callback.body.statements;
    const only = stmts.length === 1 ? stmts[0] : undefined;
    if (!only || !ts.isReturnStatement(only) || !only.expression) return null;
    bodyExpr = only.expression;
  } else {
    bodyExpr = callback.body;
  }

  return {
    kind: "quantifier",
    id: nextId(counter),
    macro: method,
    iterable: renderExpr(call.expression.expression, ctxName),
    param: param.name.text,
    body: nodeFromExpression(bodyExpr, ctxName, counter),
  };
}

function isMacroMethod(name: string): name is QuantifierNode["macro"] {
  return MACRO_METHODS.has(name as QuantifierNode["macro"]);
}

/**
 * Convert a SwitchStatement into a left-leaning chain of branches, mirroring
 * the compiler's lift to nested ternaries. Each `case` becomes a branch on
 * the case condition (or `discr === label` for value-discriminator switches);
 * the `default` clause supplies the tail node.
 *
 * Anything outside the strict shape the compiler accepts (every case must
 * `return EXPR;`, default required) becomes an opaque "<switch>" leaf so the
 * visualization stays meaningful even when the snippet has compile errors.
 */
function nodeFromSwitch(
  sw: ts.SwitchStatement,
  ctxName: string | undefined,
  counter: { n: number }
): DecisionNode {
  const isBoolDispatch = sw.expression.kind === ts.SyntaxKind.TrueKeyword;
  const cases: { readonly label: ts.Expression; readonly body: ts.Expression }[] = [];
  let defaultBody: ts.Expression | null = null;
  for (const clause of sw.caseBlock.clauses) {
    const body = caseReturnExpression(clause);
    if (!body) {
      return {
        kind: "leaf",
        id: nextId(counter),
        expression: `<${ts.SyntaxKind[clause.kind].toLowerCase()} body too complex>`,
      };
    }
    if (ts.isDefaultClause(clause)) {
      defaultBody = body;
    } else {
      cases.push({ label: clause.expression, body });
    }
  }

  const tailExpr = defaultBody;
  let tail: DecisionNode = tailExpr
    ? nodeFromExpression(tailExpr, ctxName, counter)
    : { kind: "leaf", id: nextId(counter), expression: "false" };

  for (let i = cases.length - 1; i >= 0; i--) {
    const c = cases[i];
    if (!c) continue;
    const condition = isBoolDispatch
      ? renderExpr(c.label, ctxName)
      : `${renderExpr(sw.expression, ctxName)} === ${renderExpr(c.label, ctxName)}`;
    tail = {
      kind: "branch",
      id: nextId(counter),
      condition,
      whenTrue: nodeFromExpression(c.body, ctxName, counter),
      whenFalse: tail,
    };
  }
  return tail;
}

/**
 * Pull `return EXPR;` out of a case body — handling both the bare form and
 * the `{ return EXPR; }` block wrapper that's syntactically equivalent.
 * Returns null when the case has a different shape (multiple statements,
 * fallthrough, bare `return;`); the caller renders an opaque leaf in that
 * case.
 */
function caseReturnExpression(clause: ts.CaseOrDefaultClause): ts.Expression | null {
  const stmts = clause.statements;
  let stmt: ts.Statement | undefined = stmts[0];
  if (stmts.length === 1 && stmt && ts.isBlock(stmt) && stmt.statements.length === 1) {
    stmt = stmt.statements[0];
  }
  if (stmts.length !== 1 || !stmt || !ts.isReturnStatement(stmt) || !stmt.expression) {
    return null;
  }
  return stmt.expression;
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
