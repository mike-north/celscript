import ts from "typescript";
import {
  type Diagnostic,
  type DiagnosticCode,
  createDiagnostic,
  DIAGNOSTIC_CODES,
} from "../diagnostics.js";
import type { SourceLocation } from "../sourcemap.js";
import type { EmitContext } from "./types.js";
import { CEL_RESERVED_WORDS } from "./constants.js";

/**
 * Build a `SourceLocation` for `node`. The node's own `SourceFile` is the
 * authoritative source of the file path — even when we're emitting inside
 * an inlined helper, the node we're attributing knows its own file.
 */
export function locOf(node: ts.Node): SourceLocation {
  return {
    start: node.getStart(),
    end: node.getEnd(),
    file: node.getSourceFile().fileName,
  };
}

export function diag(
  code: DiagnosticCode,
  message: string,
  node: ts.Node,
  helpUri?: string,
): Diagnostic {
  return createDiagnostic(
    code,
    message,
    { start: node.getStart(), end: node.getEnd() },
    "error",
    helpUri,
  );
}

/**
 * True iff `s` is fully wrapped in a single balanced pair of outer parens
 * (i.e. removing the first `(` and last `)` leaves a valid expression, not
 * the outer parens belong to separate sub-expressions). Lets us collapse
 * author-written parens that would otherwise double up with parens added
 * by the spread emitter for precedence safety.
 */
export function isFullyWrapped(s: string): boolean {
  if (s.length < 2 || !s.startsWith("(") || !s.endsWith(")")) return false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")") {
      depth--;
      if (depth === 0 && i < s.length - 1) return false;
    }
  }
  return depth === 0;
}

/**
 * Normalize a TypeScript numeric literal to its base-10 form, stripping
 * underscores and converting hex/octal/binary to decimal. The result can
 * safely be emitted as a CEL numeric literal. Precision is limited to JS
 * `Number` — numeric values that exceed the safe integer range (a rare
 * follow-up) can switch to `BigInt` for precision; for typical policy values
 * this isn't worth the cost.
 */
export function normalizeNumericLiteral(text: string): string {
  const clean = text.replace(/_/g, "");
  if (/^0[xX]/.test(clean)) {
    return parseInt(clean.slice(2), 16).toString();
  }
  if (/^0[oO]/.test(clean)) {
    return parseInt(clean.slice(2), 8).toString();
  }
  if (/^0[bB]/.test(clean)) {
    return parseInt(clean.slice(2), 2).toString();
  }
  return clean;
}

export function isCelReservedWord(name: string): boolean {
  return CEL_RESERVED_WORDS.has(name);
}

/**
 * True iff `name` can be emitted verbatim as a CEL identifier or `.field`
 * selector: it matches the CEL identifier grammar (ASCII letter or
 * underscore followed by ASCII alphanumerics / underscores) AND is not a
 * CEL reserved word. Used to decide between `.field` and `["field"]` for
 * member access, and to validate context-root field names that must become
 * bare identifiers.
 */
export function isValidCelIdentifier(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !isCelReservedWord(name);
}

export function freshBindName(ctx: EmitContext): string {
  // Skip any `__tN` the author used themselves (in the zone or an inlined
  // helper file). Reusing one would let the synthetic bind capture author
  // references inside its body — see `takenBindNames`. Still deterministic:
  // the chosen names are a pure function of the source text.
  do {
    ctx.bindCounter.value += 1;
  } while (ctx.takenBindNames.has(`__t${String(ctx.bindCounter.value)}`));
  return `__t${String(ctx.bindCounter.value)}`;
}

/**
 * Record every `__tN`-shaped identifier under `root` in
 * {@link EmitContext.takenBindNames} so `freshBindName` never collides with
 * an author-written name. Called with the zone body before emission starts,
 * and with each helper/arrow source file when it is registered for inlining
 * (which always happens before any synthetic name is allocated within that
 * file's body emit).
 */
export function reserveAuthorBindNames(root: ts.Node, ctx: EmitContext): void {
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && /^__t[0-9]+$/.test(node.text)) {
      ctx.takenBindNames.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
}

export function isStaticNegativeZero(node: ts.Expression): boolean {
  let unwrapped = node;
  for (;;) {
    if (ts.isParenthesizedExpression(unwrapped)) {
      unwrapped = unwrapped.expression;
    } else if (
      ts.isAsExpression(unwrapped) ||
      ts.isTypeAssertionExpression(unwrapped) ||
      ts.isSatisfiesExpression(unwrapped)
    ) {
      unwrapped = unwrapped.expression;
    } else {
      break;
    }
  }

  if (!ts.isPrefixUnaryExpression(unwrapped)) return false;
  if (unwrapped.operator === ts.SyntaxKind.PlusToken) {
    return isStaticNegativeZero(unwrapped.operand);
  }
  return (
    unwrapped.operator === ts.SyntaxKind.MinusToken &&
    staticNumericLiteralValue(unwrapped.operand) === 0
  );
}

export function isStaticZeroDivisor(node: ts.Expression): boolean {
  const value = staticNumericLiteralValue(node);
  // `-0`, `+0`, `0.0`, and parenthesized/type-only wrapped zeros all compare
  // equal to zero here. Dynamic divisors are intentionally left to CEL runtime
  // evaluation because the author can guard them with normal expressions.
  return value !== null && value === 0;
}

// String-index guards must see through TS-only wrappers because emit() strips
// them later; otherwise `(-1 as number)` would still lower to a CEL call.
export function staticNumericLiteralValue(node: ts.Expression | undefined): number | null {
  if (!node) return null;
  let unwrapped = node;
  for (;;) {
    if (ts.isParenthesizedExpression(unwrapped)) {
      unwrapped = unwrapped.expression;
    } else if (
      ts.isAsExpression(unwrapped) ||
      ts.isTypeAssertionExpression(unwrapped) ||
      ts.isSatisfiesExpression(unwrapped)
    ) {
      unwrapped = unwrapped.expression;
    } else {
      break;
    }
  }

  if (ts.isNumericLiteral(unwrapped)) {
    return staticNumericLiteralTextValue(unwrapped.text);
  }
  if (
    ts.isPrefixUnaryExpression(unwrapped) &&
    (unwrapped.operator === ts.SyntaxKind.MinusToken ||
      unwrapped.operator === ts.SyntaxKind.PlusToken)
  ) {
    const value = staticNumericLiteralValue(unwrapped.operand);
    if (value === null) return null;
    return unwrapped.operator === ts.SyntaxKind.MinusToken ? -value : value;
  }
  return null;
}

export function staticNumericLiteralTextValue(text: string): number | null {
  const value = Number(normalizeNumericLiteral(text));
  // Unknown/non-finite literals should not drive static string-bound rejection;
  // emit() remains responsible for preserving the normalized literal text.
  return Number.isFinite(value) ? value : null;
}

export function staticStringLiteralValue(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  let unwrapped = node;
  for (;;) {
    if (ts.isParenthesizedExpression(unwrapped)) {
      unwrapped = unwrapped.expression;
    } else if (
      ts.isAsExpression(unwrapped) ||
      ts.isTypeAssertionExpression(unwrapped) ||
      ts.isSatisfiesExpression(unwrapped)
    ) {
      unwrapped = unwrapped.expression;
    } else {
      break;
    }
  }
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.text;
  }
  return null;
}

export function isNonFiniteNumericLiteral(normalizedText: string): boolean {
  // TS accepts exponent literals like `1e309`, whose runtime value is
  // `Infinity`. Emitting that token would produce invalid CEL, so reject these
  // at the literal site while ordinary finite decimal/exponent forms pass.
  return !Number.isFinite(Number(normalizedText));
}

export function isOutOfRangeCelIntegerLiteral(normalizedText: string): boolean {
  if (!/^\d+$/.test(normalizedText)) return false;
  return BigInt(normalizedText) > 9223372036854775807n;
}

export function isNullLiteralExpression(expr: ts.Expression): boolean {
  return expr.kind === ts.SyntaxKind.NullKeyword;
}

export function isOptionalChainResultExpression(expr: ts.Expression): boolean {
  // Only reject when the optional chain's result is compared directly.
  // Expressions that intentionally normalize the chain first, like
  // `(a?.b ?? null) === null`, keep their authored null-handling semantics.
  return (
    (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) &&
    isOutermostOptionalChain(expr)
  );
}

export function unwrapTypeOnlySyntax(expr: ts.Expression): ts.Expression {
  // Import note: uses unwrapParens from recognizers.ts — but unwrapParens
  // is already imported in visit.ts from recognizers. We need it here too.
  // Since the task says to skip unwrapParens (it's from recognizers.ts),
  // we inline the unwrap-parens logic here locally.
  let current = expr;
  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  for (;;) {
    if (
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isSatisfiesExpression(current)
    ) {
      current = current.expression;
      while (ts.isParenthesizedExpression(current)) {
        current = current.expression;
      }
    } else {
      return current;
    }
  }
}

export function unwrapTransparentExpression(expr: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isSatisfiesExpression(expr)
  ) {
    expr = expr.expression;
  }
  return expr;
}

export function boolLiteralValue(expr: ts.Expression | undefined): boolean | undefined {
  if (!expr) return undefined;
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return false;
  return undefined;
}

export function extractIfReturnBool(stmt: ts.Statement): boolean | undefined {
  if (ts.isBlock(stmt)) {
    if (stmt.statements.length !== 1) return undefined;
    const only = stmt.statements[0];
    if (!only) return undefined;
    return extractIfReturnBool(only);
  }
  if (!ts.isReturnStatement(stmt)) return undefined;
  return boolLiteralValue(stmt.expression);
}

export function isContextParamReference(expr: ts.Expression, ctx: EmitContext): boolean {
  const unwrapped = unwrapTransparentExpression(expr);
  return (
    ctx.contextParamName !== undefined &&
    ts.isIdentifier(unwrapped) &&
    unwrapped.text === ctx.contextParamName &&
    !ctx.boundIdentifiers.has(unwrapped.text)
  );
}

export function contextParamNameForMessage(ctx: EmitContext): string {
  return ctx.contextParamName ?? "ctx";
}

export function contextFieldExample(ctx: EmitContext, field: string): string {
  return `${contextParamNameForMessage(ctx)}.${field}`;
}

export function setsEqual<T>(left: Set<T>, right: Set<T>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) return false;
  }
  return true;
}

/**
 * If `expr` is a call of the form `Object.keys(<map>)` with exactly one
 * argument, return that argument. Otherwise return `null`.
 *
 * Used to rewrite the receiver of method calls / property accesses so the
 * order-insensitive `Object.keys(m).METHOD(...)` idioms flow through existing
 * map-method dispatchers. The caller rejects list-producing key methods.
 */
export function objectKeysArgument(expr: ts.Expression): ts.Expression | null {
  if (!ts.isCallExpression(expr)) return null;
  if (!ts.isPropertyAccessExpression(expr.expression)) return null;
  const callee = expr.expression;
  if (!ts.isIdentifier(callee.expression)) return null;
  if (callee.expression.text !== "Object" || callee.name.text !== "keys") return null;
  if (expr.arguments.length !== 1) return null;
  return expr.arguments[0] ?? null;
}

export function isRegexLiteralExpression(expr: ts.Expression): boolean {
  let current = expr;
  for (;;) {
    if (ts.isParenthesizedExpression(current)) {
      current = current.expression;
    } else if (
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isSatisfiesExpression(current)
    ) {
      current = current.expression;
    } else {
      break;
    }
  }
  return ts.isRegularExpressionLiteral(current);
}

export function firstAstralCodeUnitIndex(value: string): number | null {
  for (let index = 0; index < value.length - 1; index++) {
    const high = value.charCodeAt(index);
    if (high < 0xd800 || high > 0xdbff) {
      continue;
    }
    const low = value.charCodeAt(index + 1);
    if (low >= 0xdc00 && low <= 0xdfff) {
      return index;
    }
  }
  return null;
}

/**
 * True iff `node` is the outermost element of an optional chain — i.e. it
 * carries the `OptionalChain` node flag and its parent does not. The
 * outermost is the only place where we emit the guarded expression; inner
 * chain nodes are folded into the outermost's lowering via direct AST walk.
 */
export function isOutermostOptionalChain(node: ts.Node): boolean {
  if (!(node.flags & ts.NodeFlags.OptionalChain)) return false;
  return !(node.parent.flags & ts.NodeFlags.OptionalChain);
}

/**
 * Validate a TypeScript binding name that the lowering will emit as a CEL
 * identifier (a `cel.bind` name or macro iteration variable). Two ways a
 * TS-legal name can make the emitted CEL fail to parse:
 *
 *  - it is a CEL reserved word (`loop`, `namespace`, …) → CEL024 with a
 *    rename suggestion;
 *  - it is outside the CEL identifier grammar `[A-Za-z_][A-Za-z0-9_]*` —
 *    TypeScript additionally allows `$` and non-ASCII letters (`$x`,
 *    `café`) → DISALLOWED_SYNTAX with a rename suggestion.
 *
 * Returns false (after pushing the diagnostic anchored at `node`) when
 * the name cannot be emitted.
 */
export function validateCelBindingName(
  name: string,
  kind: string,
  node: ts.Node,
  ctx: EmitContext,
): boolean {
  if (isCelReservedWord(name)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER,
        `\`${name}\` is a reserved word in CEL and cannot be used as a ${kind} name — the emitted \`cel.bind(${name}, …)\` would fail to parse. Rename it.`,
        node,
      ),
    );
    return false;
  }
  if (!isValidCelIdentifier(name)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${name}\` is not a valid CEL identifier — CEL identifiers match \`[A-Za-z_][A-Za-z0-9_]*\` (no \`$\`, no non-ASCII letters), so the emitted \`cel.bind(${name}, …)\` would fail to parse. Rename the ${kind} to ASCII letters, digits, and underscores.`,
        node,
      ),
    );
    return false;
  }
  return true;
}

/**
 * Validate that author-written string text can be represented as a CEL
 * string literal. JS strings are sequences of UTF-16 code units, so a lone
 * surrogate (`"\uD800"`) is a legal JS value — but CEL strings are
 * sequences of Unicode code points, and cel-go rejects a lone-surrogate
 * escape with "invalid unicode code point" at parse time. Per P4 the
 * compiler rejects the literal instead of emitting CEL that cannot parse.
 *
 * Returns false (after pushing a diagnostic anchored at `node`) when the
 * text contains a lone surrogate. Paired surrogates (full astral code
 * points such as emoji) are fine and return true.
 */
export function requireCelRepresentableText(
  text: string,
  node: ts.Node,
  ctx: EmitContext,
): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : -1;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++; // well-formed surrogate pair — a full code point
        continue;
      }
    } else if (c < 0xdc00 || c > 0xdfff) {
      continue;
    }
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `String literal contains a lone UTF-16 surrogate (\\u${c.toString(16).toUpperCase().padStart(4, "0")}). CEL strings are sequences of Unicode code points and cannot represent a lone surrogate — the emitted literal would fail to parse. Remove it, or pair it into a full code point.`,
        node,
      ),
    );
    return false;
  }
  return true;
}

export function isIntOrUintCallee(call: ts.CallExpression): boolean {
  return (
    ts.isIdentifier(call.expression) &&
    (call.expression.text === "int" || call.expression.text === "uint")
  );
}
