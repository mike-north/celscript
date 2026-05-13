import ts from "typescript";
import {
  type Diagnostic,
  type DiagnosticCode,
  createDiagnostic,
  DIAGNOSTIC_CODES,
} from "./diagnostics.js";
import type { CelZone } from "./extract.js";
import { ARRAY_MACRO_MAP, isWhitelistedBuiltin } from "./builtins.js";

interface EmitContext {
  readonly contextParamName: string | undefined;
  readonly boundIdentifiers: Set<string>;
  readonly diagnostics: Diagnostic[];
}

export interface EmitResult {
  readonly cel: string;
  readonly diagnostics: Diagnostic[];
}

export function emitCel(zone: CelZone, _sourceFile: ts.SourceFile): EmitResult {
  const ctx: EmitContext = {
    contextParamName: zone.contextParam?.name && ts.isIdentifier(zone.contextParam.name)
      ? zone.contextParam.name.text
      : undefined,
    boundIdentifiers: new Set(),
    diagnostics: [],
  };

  const body = zone.body;
  let expression: ts.Expression;
  if (ts.isBlock(body)) {
    const onlyStmt = body.statements.length === 1 ? body.statements[0] : undefined;
    if (onlyStmt && ts.isReturnStatement(onlyStmt) && onlyStmt.expression) {
      expression = onlyStmt.expression;
    } else {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.INVALID_ZONE_SHAPE,
          "A `cel()` zone must be a single-expression arrow function or `() => { return <expr>; }`.",
          body
        )
      );
      return { cel: "", diagnostics: ctx.diagnostics };
    }
  } else {
    expression = body as ts.Expression;
  }

  const cel = emit(expression, ctx);
  return { cel, diagnostics: ctx.diagnostics };
}

function emit(node: ts.Expression, ctx: EmitContext): string {
  if (ts.isParenthesizedExpression(node)) {
    return `(${emit(node.expression, ctx)})`;
  }

  if (ts.isNumericLiteral(node)) {
    return node.text;
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return JSON.stringify(node.text);
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return "true";
  if (node.kind === ts.SyntaxKind.FalseKeyword) return "false";
  if (node.kind === ts.SyntaxKind.NullKeyword) return "null";

  if (ts.isTemplateExpression(node)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION,
        "Template literals with `${}` interpolation are not supported in CEL. Use `+` to concatenate strings.",
        node
      )
    );
    return "";
  }

  if (ts.isRegularExpressionLiteral(node)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.REGEX_LITERAL,
        "Regex literals are not supported. Use the `matches(s, \"pattern\")` builtin instead.",
        node
      )
    );
    return "";
  }

  if (ts.isIdentifier(node)) {
    if (node.text === ctx.contextParamName) {
      return "";
    }
    if (ctx.boundIdentifiers.has(node.text)) {
      return node.text;
    }
    if (isWhitelistedBuiltin(node.text)) {
      return node.text;
    }
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.UNBOUND_IDENTIFIER,
        `Unknown identifier \`${node.text}\`. Only the bound context parameter, macro-bound variables, and whitelisted builtins are allowed.`,
        node
      )
    );
    return node.text;
  }

  if (ts.isPropertyAccessExpression(node)) {
    const target = emit(node.expression, ctx);
    const member = node.name.text;
    return target === "" ? member : `${target}.${member}`;
  }

  if (ts.isElementAccessExpression(node)) {
    const target = emit(node.expression, ctx);
    const idx = emit(node.argumentExpression, ctx);
    return target === "" ? `[${idx}]` : `${target}[${idx}]`;
  }

  if (ts.isPrefixUnaryExpression(node)) {
    if (node.operator === ts.SyntaxKind.ExclamationToken) {
      return `!${emit(node.operand, ctx)}`;
    }
    if (node.operator === ts.SyntaxKind.MinusToken) {
      return `-${emit(node.operand, ctx)}`;
    }
    if (node.operator === ts.SyntaxKind.PlusToken) {
      return `+${emit(node.operand, ctx)}`;
    }
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Only `!`, unary `+`, and unary `-` are allowed.",
        node
      )
    );
    return "";
  }

  if (ts.isBinaryExpression(node)) {
    return emitBinary(node, ctx);
  }

  if (ts.isConditionalExpression(node)) {
    const cond = emit(node.condition, ctx);
    const t = emit(node.whenTrue, ctx);
    const f = emit(node.whenFalse, ctx);
    return `${cond} ? ${t} : ${f}`;
  }

  if (ts.isArrayLiteralExpression(node)) {
    const parts = node.elements.map((el) => emit(el, ctx));
    return `[${parts.join(", ")}]`;
  }

  if (ts.isObjectLiteralExpression(node)) {
    const parts: string[] = [];
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const key = ts.isIdentifier(prop.name)
          ? JSON.stringify(prop.name.text)
          : ts.isStringLiteral(prop.name)
            ? JSON.stringify(prop.name.text)
            : emit(prop.name as ts.Expression, ctx);
        parts.push(`${key}: ${emit(prop.initializer, ctx)}`);
      } else {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "Only `key: value` object properties are allowed.",
            prop
          )
        );
      }
    }
    return `{${parts.join(", ")}}`;
  }

  if (ts.isCallExpression(node)) {
    return emitCall(node, ctx);
  }

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `Unsupported syntax: ${ts.SyntaxKind[node.kind]}.`,
      node
    )
  );
  return "";
}

function emitBinary(node: ts.BinaryExpression, ctx: EmitContext): string {
  const op = node.operatorToken.kind;
  switch (op) {
    case ts.SyntaxKind.EqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsToken:
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.LOOSE_EQUALITY,
          "`==` / `!=` are not supported. JS loose equality coerces operand types (e.g. `\"5\" == 5` → true), and CEL has no equivalent — the TypeScript source and the compiled CEL would evaluate to different values. Use `===` / `!==`, which compile to CEL `==` / `!=` with matching semantics.",
          node.operatorToken
        )
      );
      return "";
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
      return `${emit(node.left, ctx)} == ${emit(node.right, ctx)}`;
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      return `${emit(node.left, ctx)} != ${emit(node.right, ctx)}`;
    case ts.SyntaxKind.AmpersandAmpersandToken:
      return `${emit(node.left, ctx)} && ${emit(node.right, ctx)}`;
    case ts.SyntaxKind.BarBarToken:
      return `${emit(node.left, ctx)} || ${emit(node.right, ctx)}`;
    case ts.SyntaxKind.PlusToken:
    case ts.SyntaxKind.MinusToken:
    case ts.SyntaxKind.AsteriskToken:
    case ts.SyntaxKind.SlashToken:
    case ts.SyntaxKind.PercentToken:
    case ts.SyntaxKind.LessThanToken:
    case ts.SyntaxKind.LessThanEqualsToken:
    case ts.SyntaxKind.GreaterThanToken:
    case ts.SyntaxKind.GreaterThanEqualsToken:
      return `${emit(node.left, ctx)} ${node.operatorToken.getText()} ${emit(node.right, ctx)}`;
    case ts.SyntaxKind.InKeyword:
      if (ts.isArrayLiteralExpression(node.right)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.IN_OVER_ARRAY,
            "JS `in` over an array checks index properties (`\"foo\" in [\"foo\"]` is false), but CEL's `in` checks value membership — the TypeScript source and the compiled CEL would evaluate differently. Use `.includes()` for array membership, or keep `in` for object/map key checks.",
            node.operatorToken
          )
        );
        return "";
      }
      return `${emit(node.left, ctx)} in ${emit(node.right, ctx)}`;
    default:
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `Operator \`${node.operatorToken.getText()}\` is not supported in a CEL expression.`,
          node.operatorToken
        )
      );
      return "";
  }
}

function emitCall(node: ts.CallExpression, ctx: EmitContext): string {
  if (ts.isPropertyAccessExpression(node.expression)) {
    const method = node.expression.name.text;
    const target = node.expression.expression;

    // `arr.includes(val)` — array value membership. CEL's `in` operator has
    // exactly the same value-equality semantics as `Array.prototype.includes`
    // for non-NaN values, so we emit `val in arr`.
    if (method === "includes") {
      if (node.arguments.length !== 1) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.includes()` must be called with exactly one argument.",
            node
          )
        );
        return "";
      }
      const [val] = node.arguments;
      if (val && ts.isArrowFunction(val)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.includes()` takes a value, not a callback. Use `.some(x => …)` for predicate membership.",
            val
          )
        );
        return "";
      }
      return `${emit(val as ts.Expression, ctx)} in ${emit(target, ctx)}`;
    }

    const macro = ARRAY_MACRO_MAP[method as keyof typeof ARRAY_MACRO_MAP];
    if (macro) {
      const [callback] = node.arguments;
      if (!callback || !ts.isArrowFunction(callback)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `\`.${method}()\` requires an arrow-function callback.`,
            node
          )
        );
        return "";
      }
      const [param] = callback.parameters;
      if (!param || !ts.isIdentifier(param.name)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `\`.${method}()\` callback must take a single identifier parameter.`,
            callback
          )
        );
        return "";
      }
      const boundName = param.name.text;
      ctx.boundIdentifiers.add(boundName);
      try {
        const bodyExpr = ts.isBlock(callback.body)
          ? extractReturnExpr(callback.body, ctx)
          : (callback.body as ts.Expression);
        const inner = bodyExpr ? emit(bodyExpr, ctx) : "";
        const targetCel = emit(target, ctx);
        return `${targetCel}.${macro}(${boundName}, ${inner})`;
      } finally {
        ctx.boundIdentifiers.delete(boundName);
      }
    }
    // Visit the receiver so we surface any nested issues (e.g. a regex literal).
    emit(target, ctx);
    for (const arg of node.arguments) {
      // Arrow callbacks are meaningless outside a macro context — skip them
      // to avoid noisy "unsupported syntax: ArrowFunction" diagnostics.
      if (ts.isArrowFunction(arg)) continue;
      emit(arg, ctx);
    }
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD,
        `Method \`.${method}()\` has no CEL equivalent.`,
        node
      )
    );
    return "";
  }

  if (ts.isIdentifier(node.expression) && isWhitelistedBuiltin(node.expression.text)) {
    const args = node.arguments.map((a) => emit(a, ctx)).join(", ");
    return `${node.expression.text}(${args})`;
  }

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.NON_WHITELISTED_CALL,
      "Only whitelisted builtins and array-macro callbacks are callable in a CEL zone.",
      node
    )
  );
  return "";
}

function extractReturnExpr(block: ts.Block, ctx: EmitContext): ts.Expression | undefined {
  if (block.statements.length === 1) {
    const stmt = block.statements[0];
    if (stmt && ts.isReturnStatement(stmt) && stmt.expression) {
      return stmt.expression;
    }
  }
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.INVALID_ZONE_SHAPE,
      "Macro callbacks must be a single-expression arrow function.",
      block
    )
  );
  return undefined;
}

function diag(code: DiagnosticCode, message: string, node: ts.Node): Diagnostic {
  return createDiagnostic(code, message, { start: node.getStart(), end: node.getEnd() });
}

