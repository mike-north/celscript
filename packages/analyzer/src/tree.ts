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

/**
 * A `cel.bind`-style binding scope: a name bound to a value, with a body
 * that can reference the name. Three TS shapes lower to this node kind:
 *
 *  - IIFE: `((avg) => body)(sum / count)`
 *  - Block-body const decl: `(ctx) => { const avg = sum / count; return body; }`
 *  - Tier 3 `??` and `?.` lowerings (left implicit — those are syntactic
 *    sugar and we don't expose their internals in the tree)
 *
 * Like a quantifier, a binding visually encloses its body so the scope of
 * the bound name is obvious. Multi-parameter IIFEs unfold into a chain of
 * nested BindingNodes.
 */
export interface BindingNode {
  readonly kind: "binding";
  readonly id: string;
  /** Bound name (e.g. `avg`). */
  readonly name: string;
  /** Source text of the value expression, with the ctx prefix stripped. */
  readonly value: string;
  /** Analyzed body. References to `name` render as-is. */
  readonly body: DecisionNode;
}

export type DecisionNode = BranchNode | LeafNode | QuantifierNode | BindingNode;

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
  let tree: DecisionNode =
    zone.body.kind === "expr"
      ? nodeFromExpression(zone.body.expr, zone.contextParamName, counter)
      : nodeFromSwitch(zone.body.switch, zone.contextParamName, counter);

  // Wrap leading const decls as binding scopes (innermost-last so the body
  // sees every name in lexical order).
  for (let i = zone.body.leadingBindings.length - 1; i >= 0; i--) {
    const b = zone.body.leadingBindings[i];
    if (!b) continue;
    tree = {
      kind: "binding",
      id: nextId(counter),
      name: b.name,
      value:
        typeof b.value === "string"
          ? b.value
          : renderExpr(b.value, zone.contextParamName),
      body: tree,
    };
  }

  return { tree, zoneCount: 1 };
}

/**
 * The visualizable shape of a zone's body. Either an expression (the
 * canonical concise-arrow case, or a block ending in `return EXPR;`) or
 * a switch statement (mapped to a left-leaning chain of branches).
 * Either form can carry leading `const` declarations from the block body
 * — those wrap the result in a chain of binding scopes.
 */
/**
 * A leading binding's value is either the initializer expression (plain
 * `const x = EXPR`) or a pre-rendered string (destructured bindings, whose
 * per-name value — `user.role`, `items[0]`, `user.role ?? "guest"` — has no
 * single source AST node).
 */
interface LeadingBinding {
  name: string;
  value: ts.Expression | string;
}

type ZoneBody =
  | {
      readonly kind: "expr";
      readonly expr: ts.Expression;
      readonly leadingBindings: readonly LeadingBinding[];
    }
  | {
      readonly kind: "switch";
      readonly switch: ts.SwitchStatement;
      readonly leadingBindings: readonly LeadingBinding[];
    };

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
    const body: ZoneBody | null = ts.isBlock(arg.body)
      ? zoneBodyFromBlock(arg.body, paramName)
      : { kind: "expr", expr: arg.body, leadingBindings: [] };
    if (body) {
      return { body, contextParamName: paramName };
    }
  }
  return null;
}

/**
 * Expand one `const` declaration into leading-binding entries.
 *
 *  - `const x = EXPR`                → one entry carrying the initializer.
 *  - `const { a, b } = ctx`          → NO entries — the demo's synthesized
 *    zones open with this context destructure so authors write bare names;
 *    the aliases are ambient scope, not decision structure. (Rename or
 *    default still produces an entry so the alias is visible.)
 *  - `const { a, b: c = D } = EXPR`  → one entry per name with a rendered
 *    value (`<recv>.a`, `<recv>.b ?? <D>`).
 *  - `const [x, , y] = EXPR`         → indexed entries (`<recv>[0]`, `<recv>[2]`).
 *
 * Returns null (no visualizable zone) for rest, nested, or computed-key
 * patterns — mirroring the compiler's destructuring limits.
 */
function bindingsFromConstDecl(
  d: ts.VariableDeclaration,
  ctxName: string | undefined,
): LeadingBinding[] | null {
  if (!d.initializer) return null;
  if (ts.isIdentifier(d.name)) {
    return [{ name: d.name.text, value: d.initializer }];
  }
  const receiverIsCtx =
    ctxName !== undefined &&
    ts.isIdentifier(d.initializer) &&
    d.initializer.text === ctxName;
  if (ts.isObjectBindingPattern(d.name)) {
    const out: LeadingBinding[] = [];
    for (const el of d.name.elements) {
      if (el.dotDotDotToken) return null;
      if (!ts.isIdentifier(el.name)) return null; // nested pattern
      let key: string;
      if (el.propertyName) {
        if (
          !ts.isIdentifier(el.propertyName) &&
          !ts.isStringLiteralLike(el.propertyName)
        ) {
          return null; // computed key
        }
        key = el.propertyName.text;
      } else {
        key = el.name.text;
      }
      // Context destructure: the names ARE the top-level context fields the
      // emitter strips to. A plain alias adds no information; render only
      // renames/defaults.
      //
      // Non-identifier keys (`"weird-key"`) render with bracket access —
      // `obj.weird-key` reads as subtraction — matching the compiler's
      // member/key handling.
      const dotSafe = /^[A-Za-z_][A-Za-z0-9_]*$/.test(key);
      const base = receiverIsCtx
        ? key
        : dotSafe
          ? `${renderExpr(d.initializer, ctxName)}.${key}`
          : `${renderExpr(d.initializer, ctxName)}[${JSON.stringify(key)}]`;
      const isPlainCtxAlias = receiverIsCtx && !el.propertyName && !el.initializer;
      if (isPlainCtxAlias) continue;
      out.push({
        name: el.name.text,
        value: el.initializer
          ? `${base} ?? ${renderExpr(el.initializer, ctxName)}`
          : base,
      });
    }
    return out;
  }
  if (ts.isArrayBindingPattern(d.name)) {
    if (receiverIsCtx) return null; // compiler rejects array destructure from ctx
    const recv = renderExpr(d.initializer, ctxName);
    const out: LeadingBinding[] = [];
    for (let i = 0; i < d.name.elements.length; i++) {
      const el = d.name.elements[i];
      if (!el || ts.isOmittedExpression(el)) continue;
      if (el.dotDotDotToken) return null;
      if (!ts.isIdentifier(el.name)) return null;
      const base = `${recv}[${String(i)}]`;
      out.push({
        name: el.name.text,
        value: el.initializer
          ? `${base} ?? ${renderExpr(el.initializer, ctxName)}`
          : base,
      });
    }
    return out;
  }
  return null;
}

/**
 * Find the trailing visualizable form in a block — either the last
 * `return EXPR;` or the last `switch` statement. Leading `const`
 * declarations are surfaced as a chain of `BindingNode`s wrapping the
 * trailing expression, so a block-bodied arrow with `const x = …; return
 * …;` renders the binding scope explicitly instead of hiding it.
 */
function zoneBodyFromBlock(block: ts.Block, ctxName: string | undefined): ZoneBody | null {
  const stmts = block.statements;
  const last = stmts[stmts.length - 1];
  if (!last) return null;

  const bindings: LeadingBinding[] = [];
  for (let i = 0; i < stmts.length - 1; i++) {
    const s = stmts[i];
    if (!s || !ts.isVariableStatement(s)) return null;
    if (!(s.declarationList.flags & ts.NodeFlags.Const)) return null;
    if (s.declarationList.declarations.length !== 1) return null;
    const d = s.declarationList.declarations[0];
    if (!d) return null;
    const expanded = bindingsFromConstDecl(d, ctxName);
    if (!expanded) return null;
    bindings.push(...expanded);
  }

  if (ts.isReturnStatement(last) && last.expression) {
    return { kind: "expr", expr: last.expression, leadingBindings: bindings };
  }
  if (ts.isSwitchStatement(last)) {
    return { kind: "switch", switch: last, leadingBindings: bindings };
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
    const iife = tryIIFEBindings(e, ctxName, counter);
    if (iife) return iife;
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
 * Detect `((p1, p2, …) => body)(a1, a2, …)` and turn it into a chain of
 * `BindingNode`s wrapping the analyzed body. Multi-parameter IIFEs nest
 * one binding per pair, matching the compiler's `cel.bind` chain.
 *
 * Returns null when the call isn't an IIFE, parameter / argument counts
 * mismatch, or the arrow body has a shape the analyzer can't visualize
 * cleanly. Zero-parameter IIFEs `(() => body)()` skip the binding chain
 * and return the body's analysis directly.
 */
function tryIIFEBindings(
  call: ts.CallExpression,
  ctxName: string | undefined,
  counter: { n: number }
): DecisionNode | null {
  const callee = unwrapParens(call.expression);
  if (!ts.isArrowFunction(callee)) return null;
  if (callee.parameters.length !== call.arguments.length) return null;

  // Bail out on rest / default / destructuring parameters — the compiler
  // rejects these forms too, so they don't have a meaningful CEL lowering.
  const paramNames: string[] = [];
  for (const param of callee.parameters) {
    if (param.dotDotDotToken || param.initializer) return null;
    if (!ts.isIdentifier(param.name)) return null;
    paramNames.push(param.name.text);
  }

  // Body comes from either the concise-arrow expression or the trivial
  // `{ return EXPR; }` block. Block bodies with leading const decls fall
  // back to a leaf via the recursive `bodyFromArrow` helper if a richer
  // shape isn't recognized.
  const body = bodyFromArrow(callee, ctxName, counter, paramNames, call.arguments);
  return body;
}

/**
 * Build the body decision tree for an arrow function — handling both
 * expression bodies and block bodies. Param bindings (from the surrounding
 * IIFE call) are emitted as a chain of `BindingNode`s; leading `const`
 * decls in a block body are likewise emitted as bindings before the final
 * `return` expression is analyzed.
 */
function bodyFromArrow(
  arrow: ts.ArrowFunction,
  ctxName: string | undefined,
  counter: { n: number },
  paramNames: readonly string[],
  args: readonly ts.Expression[]
): DecisionNode | null {
  let inner: DecisionNode;
  const blockBindings: LeadingBinding[] = [];
  if (ts.isBlock(arrow.body)) {
    // Walk leading const decls (destructure-aware, same rules as zone
    // block bodies), then expect a final return or switch — the IIFE is
    // the JS-native spelling of statements in expression position, so it
    // supports exactly what a zone block body supports.
    const stmts = arrow.body.statements;
    for (let i = 0; i < stmts.length - 1; i++) {
      const s = stmts[i];
      if (!s || !ts.isVariableStatement(s)) return null;
      if (!(s.declarationList.flags & ts.NodeFlags.Const)) return null;
      if (s.declarationList.declarations.length !== 1) return null;
      const d = s.declarationList.declarations[0];
      if (!d) return null;
      const expanded = bindingsFromConstDecl(d, ctxName);
      if (!expanded) return null;
      blockBindings.push(...expanded);
    }
    const last = stmts[stmts.length - 1];
    if (last && ts.isReturnStatement(last) && last.expression) {
      inner = nodeFromExpression(last.expression, ctxName, counter);
    } else if (last && ts.isSwitchStatement(last)) {
      inner = nodeFromSwitch(last, ctxName, counter);
    } else {
      return null;
    }
  } else {
    inner = nodeFromExpression(arrow.body, ctxName, counter);
  }

  // Wrap block-level const bindings (innermost-last semantics — the last
  // declared name is visible inside the body, so it's the innermost wrap).
  for (let i = blockBindings.length - 1; i >= 0; i--) {
    const b = blockBindings[i];
    if (!b) continue;
    inner = {
      kind: "binding",
      id: nextId(counter),
      name: b.name,
      value: typeof b.value === "string" ? b.value : renderExpr(b.value, ctxName),
      body: inner,
    };
  }

  // Wrap the IIFE parameter bindings (last param is innermost — matches
  // the compiler's `cel.bind(p1, a1, cel.bind(p2, a2, body))` shape).
  for (let i = paramNames.length - 1; i >= 0; i--) {
    const name = paramNames[i];
    const arg = args[i];
    if (!name || !arg) continue;
    inner = {
      kind: "binding",
      id: nextId(counter),
      name,
      value: renderExpr(arg, ctxName),
      body: inner,
    };
  }

  return inner;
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
  // Groups mirror the compiler's fallthrough grouping (issue #2): a run
  // of empty `case` clauses collapses onto the next non-empty arm, and
  // the branch condition becomes an OR of the per-label tests. Single-
  // label arms stay as a plain `discr === label` (or just the predicate
  // in `switch(true)` mode) so the visualization matches what an author
  // would draw by hand.
  const groups: { readonly labels: readonly ts.Expression[]; readonly body: ts.Expression }[] = [];
  let pendingLabels: ts.Expression[] = [];
  let defaultBody: ts.Expression | null = null;
  for (const clause of sw.caseBlock.clauses) {
    if (ts.isCaseClause(clause) && clause.statements.length === 0) {
      pendingLabels.push(clause.expression);
      continue;
    }
    const body = caseReturnExpression(clause);
    if (!body) {
      return {
        kind: "leaf",
        id: nextId(counter),
        expression: `<${ts.SyntaxKind[clause.kind].toLowerCase()} body too complex>`,
      };
    }
    if (ts.isDefaultClause(clause)) {
      // Labels falling through into `default` are rejected by the
      // compiler (CEL015). Render an opaque leaf so the visualization
      // matches the failed-compile state without crashing.
      if (pendingLabels.length > 0) {
        return {
          kind: "leaf",
          id: nextId(counter),
          expression: "<fallthrough into default>",
        };
      }
      defaultBody = body;
    } else {
      const labels = [...pendingLabels, clause.expression];
      pendingLabels = [];
      groups.push({ labels, body });
    }
  }

  // Trailing fallthrough labels with no terminating arm — same handling
  // as the compiler (DISALLOWED_SYNTAX). Visualize as an opaque leaf.
  if (pendingLabels.length > 0) {
    return {
      kind: "leaf",
      id: nextId(counter),
      expression: "<trailing fallthrough has no body>",
    };
  }

  const tailExpr = defaultBody;
  let tail: DecisionNode = tailExpr
    ? nodeFromExpression(tailExpr, ctxName, counter)
    : { kind: "leaf", id: nextId(counter), expression: "false" };

  const discrText = isBoolDispatch ? null : renderExpr(sw.expression, ctxName);
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (!g) continue;
    const condition = groupCondition(g.labels, discrText, isBoolDispatch, ctxName);
    tail = {
      kind: "branch",
      id: nextId(counter),
      condition,
      whenTrue: nodeFromExpression(g.body, ctxName, counter),
      whenFalse: tail,
    };
  }
  return tail;
}

/**
 * Build the human-readable branch condition for a (possibly multi-label)
 * group. Mirrors the compiler's `buildGroupCondition` shape: single-label
 * arms stay unwrapped, multi-label groups are an OR'd disjunction in parens.
 */
function groupCondition(
  labels: readonly ts.Expression[],
  discrText: string | null,
  isBoolDispatch: boolean,
  ctxName: string | undefined,
): string {
  const labelText = (l: ts.Expression): string =>
    isBoolDispatch || discrText === null
      ? renderExpr(l, ctxName)
      : `${discrText} === ${renderExpr(l, ctxName)}`;
  // Callers MUST pass at least one label — `nodeFromSwitch` filters out
  // empty groups before invoking this. An explicit throw surfaces an
  // unexpected empty group as a real bug instead of silently rendering
  // "false" as a branch condition.
  if (labels.length === 1) {
    const only = labels[0];
    if (only === undefined) {
      throw new Error(
        "groupCondition: invariant violation — empty label group",
      );
    }
    return labelText(only);
  }
  return `(${labels.map(labelText).join(" || ")})`;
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
