import ts from "typescript";
import {
  type Diagnostic,
  DIAGNOSTIC_CODES,
  DIVERGENCE_DOCS,
} from "../diagnostics.js";
import {
  type Fragment,
  EMPTY_FRAGMENT,
  compose,
  frag,
  wrap,
} from "../sourcemap.js";
import {
  typeAllowsBooleanCondition,
  typeHasKnownListSemantics,
  typeHasObjectKeysReceiverSemantics,
  typeHasStringLengthSemanticsType,
  unwrapParens,
} from "../recognizers.js";
import type {
  ChainStep,
  ConstBinding,
  EmitContext,
} from "./types.js";
import {
  boolLiteralValue,
  contextFieldExample,
  diag,
  extractIfReturnBool,
  freshBindName,
  isContextParamReference,
  isIntOrUintCallee,
  isValidCelIdentifier,
  locOf,
  requireCelRepresentableText,
  staticNumericLiteralValue,
  validateCelBindingName,
} from "./utils.js";
import {
  celLoosestTopLevelTier,
  operandContextTier,
  parenthesizeForContext,
} from "./precedence.js";
import {
  emitNumericLiteral,
} from "./math-numeric.js";
import {
  conditionalBranchesHaveCompatibleCelType,
  nullishBranchesHaveCompatibleCelType,
  typeHasArrayBranchType,
  typeHasKnownNumberCastSemantics,
  typeHasSequenceIndexSemantics,
  typeHasStringValueSemantics,
  typeIncludesNullOrUndefined,
  typeIsStringKeyMapReceiver,
} from "./type-semantics.js";
import {
  emit,
  interleaveJoin,
} from "./emit.js";
import { optionalField, absenceOf, presenceOnReceiver, absenceOnReceiver, guardedRead, rejectTopLevelOptional } from "./optional-fields.js";
import {
  emitWithBindingsAround,
  expandDestructuringBinding,
  isTrivialReceiverExpression,
  lowerBlock,
  tupleIndexCanBeAbsent,
  validateSwitchReturnBranches,
} from "./blocks-destructuring.js";

/**
 * Try to lift a constrained `for…of` / `for…in` loop followed by a trailing
 * `return <bool>;` into a CEL `.exists` or `.all` macro call.
 *
 * Recognized shapes:
 *
 *   for (const X of ITER) { if (COND) return true; }   return false;
 *   for (const X of ITER) { if (COND) return false; }  return true;
 *
 * → `ITER.exists(X, COND)` and `ITER.all(X, !COND)` respectively. If COND
 * is itself a leading `!` negation, the predicate is unwrapped so the
 * common idiom `if (!ok) return false` lowers to `ITER.all(x, ok)`.
 *
 * Returns null and emits a diagnostic when any constraint fails. The hint
 * points authors at the equivalent `.some/.every` macro-callback form,
 * which the existing macro emitter handles directly.
 */
export function tryLiftLoop(
  loop: ts.ForOfStatement | ts.ForInStatement,
  trailingReturn: ts.ReturnStatement,
  ctx: EmitContext
): Fragment | null {
  const kind = ts.isForOfStatement(loop) ? "for-of" : "for-in";
  const hint =
    kind === "for-of"
      ? " (or use `.some()` / `.every()` callback form directly)"
      : " (or use `.exists()` / `.all()` callback form directly)";

  if (ts.isForOfStatement(loop)) {
    const iterableType = ctx.checker.getTypeAtLocation(loop.expression);
    if (
      typeHasStringLengthSemanticsType(ctx.checker, iterableType, new Set())
    ) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`for-of` over a string isn't supported because CEL `.exists` / `.all` macros are defined for lists and maps only — there is no string-element macro, so lifting the loop would error at evaluation time. JavaScript iterates strings by Unicode code point; if you need to test characters, split the work into separate string predicates (`.startsWith`, `.contains`, `.matches`, etc.) or precompute the iteration outside the CEL zone.",
          loop.expression,
        ),
      );
      return null;
    }
  }
  if (ts.isForInStatement(loop)) {
    const iterableType = ctx.checker.getTypeAtLocation(loop.expression);
    if (
      ctx.checker.isArrayType(iterableType) ||
      ctx.checker.isTupleType(iterableType)
    ) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`for-in` over an array iterates index strings (\"0\", \"1\", …) in JS, but CEL `.exists` / `.all` on a list iterates values — the TypeScript source and the compiled CEL would evaluate differently. Use `for (const x of …)` to iterate values, or `.some()` / `.every()` callback form directly.",
          loop.expression
        )
      );
      return null;
    }
    if (typeHasArrayBranchType(ctx.checker, iterableType)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`for-in` over a type that may be an array iterates index strings (\"0\", \"1\", …) in JS, but CEL `.exists` / `.all` on a list iterates values — the TypeScript source and the compiled CEL would evaluate differently. Use `for (const x of …)` to iterate values, `Object.keys(arr)` to iterate index strings, or narrow the type to a plain `Record<string, …>` before the loop.",
          loop.expression,
        ),
      );
      return null;
    }
    if (typeIncludesNullOrUndefined(iterableType)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`for-in` over a receiver that may be `null` or `undefined` is a no-op in JS but CEL `.exists` / `.all` on `null` throws a runtime error — the TypeScript source and the compiled CEL would diverge. Guard the receiver before the loop (e.g. `const safe = ctx.m ?? {}; for (const k in safe) { … }`).",
          loop.expression,
        ),
      );
      return null;
    }
    if (
      typeHasStringLengthSemanticsType(ctx.checker, iterableType, new Set())
    ) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`for-in` over a string isn't supported because CEL `.exists` / `.all` macros are defined for lists and maps only — there is no string-element macro, so the lift would error at evaluation time. JavaScript's index-string enumeration over a string has no CEL analogue; restructure as `.some()` / `.every()` over a list or use the string method that captures the intent (`.contains`, `.matches`, etc.).",
          loop.expression,
        ),
      );
      return null;
    }
  }

  const trailingBool = boolLiteralValue(trailingReturn.expression);
  if (trailingBool === undefined) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${kind}\` loops can only be lifted when followed by \`return true;\` or \`return false;\` — the trailing return is what determines whether the loop maps to \`.exists\` or \`.all\`.${hint}`,
        trailingReturn
      )
    );
    return null;
  }

  if (ts.isForOfStatement(loop) && loop.awaitModifier) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "`for await` isn't supported — CEL has no asynchrony.",
        loop
      )
    );
    return null;
  }

  const loopVarInfo = parseLoopVariable(loop, ctx);
  if (!loopVarInfo) return null;
  const loopVar = loopVarInfo.name;
  const loopVarNode = loopVarInfo.nameNode;
  if (!validateCelBindingName(loopVar, "loop variable", loopVarNode, ctx)) {
    return null;
  }

  if (!ts.isBlock(loop.statement)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${kind}\` body must be a block containing exactly \`if (cond) return <bool>;\`${hint}.`,
        loop.statement
      )
    );
    return null;
  }
  if (loop.statement.statements.length !== 1) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${kind}\` body must contain exactly one statement — an \`if (cond) return <bool>;\`${hint}.`,
        loop.statement
      )
    );
    return null;
  }
  const inner = loop.statement.statements[0];
  if (!inner || !ts.isIfStatement(inner) || inner.elseStatement) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${kind}\` body must be \`if (cond) return <bool>;\` with no \`else\` branch${hint}.`,
        inner ?? loop.statement
      )
    );
    return null;
  }
  const earlyBool = extractIfReturnBool(inner.thenStatement);
  if (earlyBool === undefined) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `The \`if\` body must be exactly \`return true;\` or \`return false;\`${hint}.`,
        inner.thenStatement
      )
    );
    return null;
  }
  if (earlyBool === trailingBool) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `The \`if\` return (\`${String(earlyBool)}\`) and the trailing return (\`${String(
          trailingBool
        )}\`) must be opposite booleans — otherwise the loop is a no-op${hint}.`,
        trailingReturn
      )
    );
    return null;
  }

  const macro = earlyBool ? "exists" : "all";
  let predicateExpr = inner.expression;
  let negate = macro === "all";
  if (
    negate &&
    ts.isPrefixUnaryExpression(predicateExpr) &&
    predicateExpr.operator === ts.SyntaxKind.ExclamationToken
  ) {
    predicateExpr = unwrapParens(predicateExpr.operand);
    negate = false;
  }
  if (!typeAllowsBooleanCondition(ctx.checker, predicateExpr)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Lifted loop predicates must be statically boolean in celscript. JavaScript truthiness in `if` conditions has no CEL macro equivalent.",
        predicateExpr,
      ),
    );
    return null;
  }

  const iterableCel = emit(loop.expression, ctx);
  ctx.boundIdentifiers.add(loopVar);
  try {
    const predicateCel = emit(predicateExpr, ctx);
    const finalPredicate: Fragment = negate
      ? compose("!(", predicateCel, ")")
      : predicateCel;
    return wrap(
      compose(
        iterableCel,
        `.${macro}(`,
        frag(loopVar, locOf(loopVarNode)),
        ", ",
        finalPredicate,
        ")",
      ),
      locOf(loop),
      { synthetic: true },
    );
  } finally {
    ctx.boundIdentifiers.delete(loopVar);
  }
}

/**
 * Lower a `switch` to a chain of ternaries.
 */
export function tryLiftSwitch(sw: ts.SwitchStatement, ctx: EmitContext): Fragment | null {
  const clauses = sw.caseBlock.clauses;
  if (clauses.length === 0) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "`switch` must have at least one case (and a `default`).",
        sw
      )
    );
    return null;
  }

  const boolDispatch = sw.expression.kind === ts.SyntaxKind.TrueKeyword;

  interface CaseGroup {
    readonly labels: readonly Fragment[];
    readonly bodyCel: Fragment;
  }
  const groups: CaseGroup[] = [];
  let defaultCel: Fragment | null = null;
  const returnBodies: ts.Expression[] = [];
  let pendingLabelClauses: ts.CaseClause[] = [];

  for (const clause of clauses) {
    if (ts.isCaseClause(clause) && clause.statements.length === 0) {
      pendingLabelClauses.push(clause);
      continue;
    }

    const body = extractCaseReturn(clause, ctx);
    if (body === null) return null;
    const bodyCel = emit(body, ctx);
    returnBodies.push(body);

    if (ts.isDefaultClause(clause)) {
      if (pendingLabelClauses.length > 0) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.UNREACHABLE_CASE_FALLTHROUGH,
            "Case label(s) fall through into `default`; they would never match because `default` already covers them. Add a `return …;` to make the labels reach a real arm, or remove them.",
            pendingLabelClauses[0] ?? clause
          )
        );
        return null;
      }
      if (defaultCel !== null) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`switch` can have at most one `default` clause.",
            clause
          )
        );
        return null;
      }
      defaultCel = bodyCel;
      continue;
    }

    const labelClauses = [...pendingLabelClauses, clause];
    pendingLabelClauses = [];

    const labels: Fragment[] = [];
    for (const lc of labelClauses) {
      if (
        boolDispatch &&
        !typeAllowsBooleanCondition(ctx.checker, lc.expression)
      ) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`switch (true)` case labels must be statically boolean in celscript. JavaScript truthiness in case predicates has no CEL equivalent.",
            lc.expression,
          ),
        );
        return null;
      }
      const label = boolDispatch
        ? emit(lc.expression, ctx)
        : caseLabelCel(lc.expression, ctx);
      if (label === null) return null;
      labels.push(label);
    }
    groups.push({ labels, bodyCel });
  }

  if (pendingLabelClauses.length > 0) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Trailing `case` label(s) have no body — every fallthrough chain must terminate in a `return <expression>;` clause.",
        pendingLabelClauses[0] ?? sw
      )
    );
    return null;
  }

  if (defaultCel === null) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "`switch` must include a `default` clause — the chain of ternaries needs a terminal fallback.",
        sw
      )
    );
    return null;
  }
  if (!validateSwitchReturnBranches(sw, returnBodies, ctx)) {
    return null;
  }

  let out: Fragment = defaultCel;
  const discrCel = boolDispatch ? null : emit(sw.expression, ctx);
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (!g) continue;
    const condition = buildGroupCondition(g.labels, discrCel, boolDispatch);
    out = compose(condition, " ? ", g.bodyCel, " : ", out);
  }
  return wrap(out, locOf(sw));
}

function buildGroupCondition(
  labels: readonly Fragment[],
  discrCel: Fragment | null,
  boolDispatch: boolean,
): Fragment {
  if (labels.length === 1) {
    const only = labels[0];
    if (only === undefined) {
      throw new Error(
        "buildGroupCondition: invariant violation — empty label group",
      );
    }
    return boolDispatch || discrCel === null
      ? only
      : compose(discrCel, " == ", only);
  }
  const tests: Fragment[] = boolDispatch || discrCel === null
    ? labels.slice()
    : labels.map((l) => compose(discrCel, " == ", l));
  return compose("(", interleaveJoin(tests, " || "), ")");
}

function extractCaseReturn(
  clause: ts.CaseOrDefaultClause,
  ctx: EmitContext
): ts.Expression | null {
  const stmts = clause.statements;
  let stmt: ts.Statement | undefined = stmts[0];
  if (stmts.length === 1 && stmt && ts.isBlock(stmt) && stmt.statements.length === 1) {
    stmt = stmt.statements[0];
  }
  if (stmts.length !== 1 || !stmt || !ts.isReturnStatement(stmt) || !stmt.expression) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Each `case` / `default` must be exactly `return <expression>;` (a `{ return … }` block is fine). Fallthrough, multiple statements, and bare `return;` aren't supported.",
        clause
      )
    );
    return null;
  }
  return stmt.expression;
}

function caseLabelCel(label: ts.Expression, ctx: EmitContext): Fragment | null {
  if (ts.isStringLiteralLike(label)) {
    if (!requireCelRepresentableText(label.text, label, ctx)) return null;
    return frag(JSON.stringify(label.text), locOf(label));
  }
  if (ts.isNumericLiteral(label)) return emitNumericLiteral(label, ctx);
  if (label.kind === ts.SyntaxKind.TrueKeyword) return frag("true", locOf(label));
  if (label.kind === ts.SyntaxKind.FalseKeyword) return frag("false", locOf(label));
  if (label.kind === ts.SyntaxKind.NullKeyword) return frag("null", locOf(label));
  if (
    ts.isPrefixUnaryExpression(label) &&
    label.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(label.operand)
  ) {
    const operand = emitNumericLiteral(label.operand, ctx);
    if (operand.cel === "") return EMPTY_FRAGMENT;
    return frag(`-${operand.cel}`, locOf(label));
  }
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "`case` labels must be literal values (string / number / boolean / null). Computed labels can't be checked at compile time.",
      label
    )
  );
  return null;
}

function parseLoopVariable(
  loop: ts.ForOfStatement | ts.ForInStatement,
  ctx: EmitContext
): { readonly name: string; readonly nameNode: ts.Identifier } | null {
  const init = loop.initializer;
  if (!ts.isVariableDeclarationList(init) || !(init.flags & ts.NodeFlags.Const)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Loop variable must be declared with `const` — celscript bindings are immutable.",
        init
      )
    );
    return null;
  }
  if (init.declarations.length !== 1) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Loop must declare exactly one variable.",
        init
      )
    );
    return null;
  }
  const decl = init.declarations[0];
  if (!decl) {
    ctx.diagnostics.push(
      diag(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX, "Empty loop declaration.", init)
    );
    return null;
  }
  if (
    ts.isObjectBindingPattern(decl.name) ||
    ts.isArrayBindingPattern(decl.name)
  ) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DESTRUCTURE_IN_MACRO_CALLBACK,
        "Destructuring isn't supported in the loop variable — CEL macros bind one name. Bind a single identifier and destructure inside the loop body.",
        decl.name
      )
    );
    return null;
  }
  if (!ts.isIdentifier(decl.name)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Loop variable must be a single identifier.",
        decl.name
      )
    );
    return null;
  }
  return { name: decl.name.text, nameNode: decl.name };
}

/**
 * Lower an IIFE `((P1, …) => body)(A1, …)` into a nested `cel.bind` chain.
 */
export function emitIIFE(
  arrow: ts.ArrowFunction,
  call: ts.CallExpression,
  ctx: EmitContext
): Fragment {
  for (const p of arrow.parameters) {
    if (p.dotDotDotToken) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "Rest parameters (`...args`) aren't supported in IIFEs — CEL has no variadic call form.",
          p
        )
      );
      return EMPTY_FRAGMENT;
    }
    if (p.initializer) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "Default parameter values aren't supported in IIFEs — pass the value explicitly at the call site.",
          p.initializer
        )
      );
      return EMPTY_FRAGMENT;
    }
  }

  if (arrow.parameters.length !== call.arguments.length) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `IIFE argument count (${String(call.arguments.length)}) doesn't match parameter count (${String(arrow.parameters.length)}). Each parameter must receive exactly one argument.`,
        call
      )
    );
    return EMPTY_FRAGMENT;
  }

  const bindings: ConstBinding[] = [];
  for (let i = 0; i < arrow.parameters.length; i++) {
    const p = arrow.parameters[i];
    const a = call.arguments[i];
    if (!p || !a) continue;
    if (ts.isIdentifier(p.name)) {
      if (!validateCelBindingName(p.name.text, "IIFE parameter", p.name, ctx)) {
        return EMPTY_FRAGMENT;
      }
      bindings.push({ name: p.name.text, source: a, anchor: p });
      continue;
    }
    if (ts.isObjectBindingPattern(p.name) || ts.isArrayBindingPattern(p.name)) {
      const expanded = expandDestructuringBinding(p.name, a, ctx);
      if (!expanded) return EMPTY_FRAGMENT;
      bindings.push(...expanded);
      continue;
    }
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Unsupported parameter shape in IIFE.",
        p.name
      )
    );
    return EMPTY_FRAGMENT;
  }

  const body = arrow.body;
  let result = emitWithBindingsAround(
    bindings,
    () => (ts.isBlock(body) ? lowerBlock(body, ctx) : emit(body, ctx)),
    ctx
  );
  if (result !== null) {
    const contextTier = operandContextTier(call);
    if (contextTier !== null) {
      const bodyTier = celLoosestTopLevelTier(result.cel);
      if (bodyTier !== null && bodyTier <= contextTier) {
        result = compose("(", result, ")");
      }
    }
  }
  return result ?? EMPTY_FRAGMENT;
}



export function validateObjectKeysReceiver(
  expr: ts.Expression,
  node: ts.Node,
  ctx: EmitContext,
): boolean {
  if (typeHasObjectKeysReceiverSemantics(ctx.checker, expr)) return true;
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "`Object.keys(...)` lifts require a statically map/object-shaped receiver. JavaScript returns string property names for arrays and strings, but the CEL lowering iterates or tests map keys directly.",
      node,
    ),
  );
  return false;
}

export function validateConditionalBranches(node: ts.ConditionalExpression, ctx: EmitContext): boolean {
  if (conditionalBranchesHaveCompatibleCelType(ctx.checker, node.whenTrue, node.whenFalse)) {
    return true;
  }
  const trueType = ctx.checker.typeToString(ctx.checker.getTypeAtLocation(node.whenTrue));
  const falseType = ctx.checker.typeToString(ctx.checker.getTypeAtLocation(node.whenFalse));
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `CEL ternary branches must share a compatible result type. TypeScript allows \`${trueType} | ${falseType}\`, but CEL conditionals type-check as one result type; rewrite the branches to return the same CEL value family.`,
      node,
    ),
  );
  return false;
}

export function validateNullishCoalescingBranches(node: ts.BinaryExpression, ctx: EmitContext): boolean {
  if (nullishBranchesHaveCompatibleCelType(ctx.checker, node.left, node.right)) {
    return true;
  }
  const leftType = ctx.checker.typeToString(ctx.checker.getTypeAtLocation(node.left));
  const fallbackType = ctx.checker.typeToString(ctx.checker.getTypeAtLocation(node.right));
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `CEL nullish coalescing lowers to a conditional, so the non-nullish left value and fallback must share a compatible result type. TypeScript allows \`${leftType} | ${fallbackType}\`, but CEL conditionals type-check as one result type.`,
      node.operatorToken,
    ),
  );
  return false;
}


function rootContextOptionalChainDiagnostic(
  node: ts.Node,
  ctx: EmitContext,
): Diagnostic {
  return diag(
    DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
    `Optional chaining cannot start at the bound context parameter because celscript strips that root from CEL. Reference a field directly, such as \`${contextFieldExample(ctx, "user")}\`, then optional-chain from that field if needed.`,
    node,
  );
}


export function emitOptionalChain(
  top: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  ctx: EmitContext
): Fragment {
  if (optionalField(top, ctx, true)) {
    ctx.diagnostics.push(diag(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `A bare optional field read can produce undefined in JavaScript but has no CEL value for absence. Use \`${top.getText()} ?? fallback\` or narrow the receiver and field with \`!== undefined\` before a plain read.`, top));
    return EMPTY_FRAGMENT;
  }
  const steps: ChainStep[] = [];
  let cursor: ts.Node = top;
  while (
    (ts.isPropertyAccessExpression(cursor) || ts.isElementAccessExpression(cursor)) &&
    cursor.flags & ts.NodeFlags.OptionalChain
  ) {
    const optional = cursor.questionDotToken !== undefined;
    if (ts.isPropertyAccessExpression(cursor)) {
      steps.unshift({
        kind: "prop",
        name: cursor.name.text,
        optional,
        accessNode: cursor,
        nameNode: cursor.name,
      });
    } else {
      if (!validateElementAccessIndex(cursor, ctx)) return EMPTY_FRAGMENT;
      steps.unshift({
        kind: "index",
        index: emit(cursor.argumentExpression, ctx),
        optional,
        accessNode: cursor,
      });
    }
    cursor = cursor.expression;
  }
  if (isContextParamReference(cursor as ts.Expression, ctx)) {
    ctx.diagnostics.push(rootContextOptionalChainDiagnostic(top, ctx));
    return EMPTY_FRAGMENT;
  }
  const receiver = emit(cursor as ts.Expression, ctx);
  const cheap = isTrivialReceiverExpression(cursor as ts.Expression);
  return parenthesizeForContext(buildChain(receiver, steps, ctx, cheap), top);
}

export function emitOptionalChainWithFallback(
  top: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  fallback: Fragment,
  outerNode: ts.BinaryExpression,
  ctx: EmitContext
): Fragment {
  const steps: ChainStep[] = [];
  let cursor: ts.Node = top;
  while (
    (ts.isPropertyAccessExpression(cursor) || ts.isElementAccessExpression(cursor)) &&
    cursor.flags & ts.NodeFlags.OptionalChain
  ) {
    const optional = cursor.questionDotToken !== undefined;
    if (ts.isPropertyAccessExpression(cursor)) {
      steps.unshift({
        kind: "prop",
        name: cursor.name.text,
        optional,
        accessNode: cursor,
        nameNode: cursor.name,
      });
    } else {
      if (!validateElementAccessIndex(cursor, ctx)) return EMPTY_FRAGMENT;
      steps.unshift({
        kind: "index",
        index: emit(cursor.argumentExpression, ctx),
        optional,
        accessNode: cursor,
      });
    }
    cursor = cursor.expression;
  }
  if (isContextParamReference(cursor as ts.Expression, ctx)) {
    ctx.diagnostics.push(rootContextOptionalChainDiagnostic(top, ctx));
    return EMPTY_FRAGMENT;
  }
  const rootField = optionalField(cursor as ts.Expression, ctx);
  if (rootField && rejectTopLevelOptional(rootField, ctx)) return EMPTY_FRAGMENT;
  // An absent optional receiver short-circuits before either the chain guard
  // or its final field access, matching JavaScript's `?.`/`??` seam.
  const receiver = rootField ? guardedRead(rootField, ctx) : emit(cursor as ts.Expression, ctx);
  const cheap = isTrivialReceiverExpression(cursor as ts.Expression);
  if (rootField) ctx.optionalReadDepth = (ctx.optionalReadDepth ?? 0) + 1;
  let chain: Fragment;
  try { chain = buildChainWithFallback(receiver, steps, fallback, ctx, cheap); }
  finally { if (rootField) ctx.optionalReadDepth = (ctx.optionalReadDepth ?? 1) - 1; }
  return parenthesizeForContext(
    wrap(
      rootField
        ? compose(absenceOf(rootField, ctx), " ? ", fallback, " : (", chain, ")")
        : chain,
      locOf(outerNode),
      { synthetic: true },
    ),
    outerNode,
  );
}

function buildChainWithFallback(
  receiver: Fragment,
  steps: readonly ChainStep[],
  fallback: Fragment,
  ctx: EmitContext,
  cheapReceiver: boolean,
): Fragment {
  if (steps.length === 0) {
    return compose("(", receiver, " == null ? ", fallback, " : ", receiver, ")");
  }
  const [step, ...rest] = steps;
  if (!step) return receiver;
  if (step.optional) {
    if (cheapReceiver) {
      const access = applyStep(receiver, step);
      const field = optionalField(step.accessNode, ctx, true);
      const innerRaw = field
        ? rest.length === 0
          ? compose(presenceOnReceiver(field, receiver), " && ", access, " != null ? ", access, " : ", fallback)
          : compose(absenceOnReceiver(field, receiver), " ? ", fallback, " : (", buildChainWithFallback(access, rest, fallback, ctx, true), ")")
        : buildChainWithFallback(access, rest, fallback, ctx, true);
      const inner =
        celLoosestTopLevelTier(innerRaw.cel) === 0
          ? compose("(", innerRaw, ")")
          : innerRaw;
      return wrap(
        compose(receiver, " == null ? ", fallback, " : ", inner),
        locOf(step.accessNode),
        { synthetic: true },
      );
    }
    const name = freshBindName(ctx);
    const boundReceiver = frag(name, locOf(step.accessNode), { synthetic: true });
    const access = applyStep(boundReceiver, step);
    const field = optionalField(step.accessNode, ctx, true);
    const innerRaw = field
      ? rest.length === 0
        ? compose(presenceOnReceiver(field, boundReceiver), " && ", access, " != null ? ", access, " : ", fallback)
        : compose(absenceOnReceiver(field, boundReceiver), " ? ", fallback, " : (", buildChainWithFallback(access, rest, fallback, ctx, true), ")")
      : buildChainWithFallback(access, rest, fallback, ctx, true);
    const inner =
      celLoosestTopLevelTier(innerRaw.cel) === 0
        ? compose("(", innerRaw, ")")
        : innerRaw;
    return wrap(
      compose(
        "cel.bind(",
        name,
        ", ",
        receiver,
        ", ",
        name,
        " == null ? ",
        fallback,
        " : ",
        inner,
        ")",
      ),
      locOf(step.accessNode),
      { synthetic: true },
    );
  }
  return buildChainWithFallback(applyStep(receiver, step), rest, fallback, ctx, cheapReceiver);
}

function buildChain(
  receiver: Fragment,
  steps: readonly ChainStep[],
  ctx: EmitContext,
  cheapReceiver: boolean,
): Fragment {
  if (steps.length === 0) return receiver;
  const [step, ...rest] = steps;
  if (!step) return receiver;
  if (step.optional) {
    if (cheapReceiver) {
      const inner = buildChain(applyStep(receiver, step), rest, ctx, true);
      const innerWrapped =
        celLoosestTopLevelTier(inner.cel) === 0
          ? compose("(", inner, ")")
          : inner;
      return wrap(
        compose(receiver, " == null ? null : ", innerWrapped),
        locOf(step.accessNode),
        { synthetic: true },
      );
    }
    const name = freshBindName(ctx);
    const innerRaw = buildChain(
      applyStep(frag(name, locOf(step.accessNode), { synthetic: true }), step),
      rest,
      ctx,
      true,
    );
    const inner =
      celLoosestTopLevelTier(innerRaw.cel) === 0
        ? compose("(", innerRaw, ")")
        : innerRaw;
    return wrap(
      compose(
        "cel.bind(",
        name,
        ", ",
        receiver,
        ", ",
        name,
        " == null ? null : ",
        inner,
        ")",
      ),
      locOf(step.accessNode),
      { synthetic: true },
    );
  }
  return buildChain(applyStep(receiver, step), rest, ctx, cheapReceiver);
}

function applyStep(
  receiver: Fragment,
  step: ChainStep,
): Fragment {
  if (step.kind === "prop") {
    if (!isValidCelIdentifier(step.name)) {
      const quotedFrag = frag(JSON.stringify(step.name), locOf(step.nameNode));
      return compose(receiver, "[", quotedFrag, "]");
    }
    const nameFrag = frag(step.name, locOf(step.nameNode));
    return receiver.cel === "" ? nameFrag : compose(receiver, ".", nameFrag);
  }
  return receiver.cel === ""
    ? compose("[", step.index, "]")
    : compose(receiver, "[", step.index, "]");
}


export function validateElementAccessIndex(
  node: ts.ElementAccessExpression,
  ctx: EmitContext
): boolean {
  const receiverType = ctx.checker.getTypeAtLocation(node.expression);

  if (typeIsStringKeyMapReceiver(ctx.checker, receiverType)) {
    if (!typeHasStringValueSemantics(ctx.checker, node.argumentExpression)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "Element access on a string-key map receiver requires a statically string-typed or opaque index. JavaScript coerces non-string property keys through `ToPropertyKey`, so `record[0]` looks up `record[\"0\"]`, but CEL `map[int]` against a string-keyed map errors at evaluation time. Use a statically string-typed key — a string literal (`record[\"0\"]`), a string-typed field, or `record[String(i)]` when `i` is statically numeric (the `String(...)` cast is only accepted for statically string/number/boolean operands).",
          node.argumentExpression,
          DIVERGENCE_DOCS.mapKeyCoercion,
        ),
      );
      return false;
    }
  }

  const literalIndex = staticNumericLiteralValue(node.argumentExpression);

  if (
    literalIndex !== null &&
    (!Number.isInteger(literalIndex) || literalIndex < 0) &&
    typeHasSequenceIndexSemantics(ctx.checker, receiverType)
  ) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Negative and fractional indexes on array-like or string receivers aren't supported. JavaScript treats them as object-property lookups, while CEL sequence indexes must be non-negative integers.",
        node.argumentExpression
      )
    );
    return false;
  }

  if (typeHasStringLengthSemanticsType(ctx.checker, receiverType, new Set())) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Element access on a string receiver isn't supported because CEL's `_[_]` operator is only defined for lists and maps. JavaScript indexes a string by UTF-16 code unit while CEL has no `<string>[<int>]` overload, so emitting `s[i]` would error at evaluation time. Use `.charAt(i)` from the CEL strings extension (CEL indexes by Unicode code point) or pre-compute the access outside the CEL zone.",
        node.argumentExpression,
      ),
    );
    return false;
  }

  if (typeHasKnownListSemantics(ctx.checker, node.expression)) {
    const index = unwrapParens(node.argumentExpression);
    const literal = staticNumericLiteralValue(index);
    const isIntLiteral = literal !== null && Number.isInteger(literal);
    const isIntCall = ts.isCallExpression(index) && isIntOrUintCallee(index);
    const isOpaque = !typeHasKnownNumberCastSemantics(ctx.checker, index);
    if (!isIntLiteral && !isIntCall && !isOpaque) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "A dynamic list index must be an integer. `number` is a CEL `double`, and CEL list indexing requires `int`. Wrap the index in `int(...)` (note it rounds), e.g. `arr[int(ctx.i)]`.",
          node.argumentExpression,
        ),
      );
      return false;
    }
  }

  if (literalIndex === null) return true;

  if (Number.isInteger(literalIndex) && literalIndex >= 0) {
    if (tupleIndexCanBeAbsent(ctx.checker, receiverType, literalIndex)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "This tuple index is statically out of range or optional. JavaScript would read `undefined`, while CEL list indexing would fail at runtime; add a default/guard or use an in-range required tuple slot.",
          node.argumentExpression,
        ),
      );
      return false;
    }
    return true;
  }

  return true;
}
