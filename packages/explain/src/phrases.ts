/**
 * Phrase-level builder for the explain walker.
 *
 * Classifies a TypeScript expression as a PhraseNode:
 *   - PathPhrase   — member chains rooted at the context param
 *   - ItemRefPhrase — bare identifier that is an item binding
 *   - LiteralPhrase — string / number / boolean / null literals (incl. negative numerics)
 *   - LiteralListPhrase — array literal whose every element is a literal
 *   - [phrase extension builders] — pluggable; currently only tryBuildBindingPhrase
 *   - CodePhrase    — catch-all bail-out
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Phrase node kinds
 */
import ts from "typescript";
import { tryBuildBindingPhrase } from "./templates/binding.js";
import type {
  CodePhrase,
  ItemRefPhrase,
  LiteralListPhrase,
  LiteralPhrase,
  PathPhrase,
  PhraseNode,
} from "./types.js";
import type { WalkContext } from "./walk-context.js";

// ---------------------------------------------------------------------------
// Extension point: phrase builders tried before the CodePhrase fallback.
// Later tasks register their builders here without touching this file.
// ---------------------------------------------------------------------------

type PhraseBuilder = (node: ts.Expression, ctx: WalkContext) => PhraseNode | null;

/**
 * Ordered list of phrase-level extension builders.
 * Each is tried in order; the first non-null result wins.
 * If all return null, buildPhrase falls back to CodePhrase.
 */
const phraseBuilders: readonly PhraseBuilder[] = [tryBuildBindingPhrase];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Resolves a member-access chain to a dotted path string rooted at the
 * context parameter, stripping the leading parameter name.
 *
 * Returns `undefined` if the chain is not rooted at the context param, or
 * if the contextParamName is unknown (binding-pattern context).
 *
 * Examples:
 *   ctx.user.role            → "user.role"
 *   ctx["user"].role         → "user.role"
 *   ctx.items                → "items"
 *
 * Only PropertyAccessExpression and ElementAccessExpression (with a string
 * literal key) are traversed. Any other shape returns undefined.
 */
function resolveContextPath(node: ts.Expression, ctx: WalkContext): string | undefined {
  if (ctx.contextParamName === undefined) return undefined;

  const segments: string[] = [];
  let current: ts.Expression = node;

  for (;;) {
    // Unwrap parentheses
    while (ts.isParenthesizedExpression(current)) {
      current = current.expression;
    }

    if (ts.isPropertyAccessExpression(current)) {
      segments.unshift(current.name.text);
      current = current.expression;
    } else if (ts.isElementAccessExpression(current)) {
      const arg = current.argumentExpression;
      if (!ts.isStringLiteral(arg)) return undefined;
      segments.unshift(arg.text);
      current = current.expression;
    } else if (ts.isIdentifier(current)) {
      if (current.text !== ctx.contextParamName) return undefined;
      // Reached the root — ctx itself
      if (segments.length === 0) {
        // Bare `ctx` reference — not a field path; treat as code phrase
        return undefined;
      }
      return segments.join(".");
    } else {
      return undefined;
    }
  }
}

/**
 * Extracts the numeric value from a numeric literal node, including
 * negative numeric literals produced by a prefix `-` operator.
 *
 * TypeScript represents `-1` as a PrefixUnaryExpression whose operand is
 * a NumericLiteral — not as a negative NumericLiteral node.
 */
function extractNumericLiteral(node: ts.Expression): number | undefined {
  if (ts.isNumericLiteral(node)) {
    return Number(node.text);
  }
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(node.operand)
  ) {
    return -Number(node.operand.text);
  }
  return undefined;
}

/**
 * Attempts to classify a node as a LiteralPhrase.
 * Returns undefined if the node is not a recognized literal.
 */
function tryLiteralPhrase(node: ts.Expression, ctx: WalkContext): LiteralPhrase | undefined {
  const range = {
    start: node.getStart(ctx.sourceFile),
    end: node.getEnd(),
  };

  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return {
      kind: "literal",
      value: node.text,
      tsRange: range,
      simplified: [],
      templateId: "phrase.literal",
    };
  }

  const numValue = extractNumericLiteral(node);
  if (numValue !== undefined) {
    return {
      kind: "literal",
      value: numValue,
      tsRange: range,
      simplified: [],
      templateId: "phrase.literal",
    };
  }

  if (node.kind === ts.SyntaxKind.TrueKeyword) {
    return {
      kind: "literal",
      value: true,
      tsRange: range,
      simplified: [],
      templateId: "phrase.literal",
    };
  }
  if (node.kind === ts.SyntaxKind.FalseKeyword) {
    return {
      kind: "literal",
      value: false,
      tsRange: range,
      simplified: [],
      templateId: "phrase.literal",
    };
  }
  if (node.kind === ts.SyntaxKind.NullKeyword) {
    return {
      kind: "literal",
      value: null,
      tsRange: range,
      simplified: [],
      templateId: "phrase.literal",
    };
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Classifies a TypeScript expression as a PhraseNode.
 *
 * Never throws — unknown/unhandled expressions produce a CodePhrase.
 */
export function buildPhrase(node: ts.Expression, ctx: WalkContext): PhraseNode {
  // Unwrap parentheses transparently
  while (ts.isParenthesizedExpression(node)) {
    node = node.expression;
  }

  const range = {
    start: node.getStart(ctx.sourceFile),
    end: node.getEnd(),
  };

  // 1. Bare identifier — check item bindings, const bindings, or context param itself
  if (ts.isIdentifier(node)) {
    const name = node.text;

    if (ctx.itemBindings.has(name)) {
      const result: ItemRefPhrase = {
        kind: "itemRef",
        name,
        tsRange: range,
        simplified: [],
        templateId: "phrase.item-ref",
      };
      return result;
    }

    if (ctx.constBindings.has(name)) {
      const result: PathPhrase = {
        kind: "path",
        path: name,
        tsRange: range,
        simplified: [],
        templateId: "phrase.path",
      };
      return result;
    }

    // Bare context-param name (e.g. just `ctx`) → code phrase
    // Fall through to CodePhrase below.
  }

  // 2. Context-param member-access chain → PathPhrase
  const contextPath = resolveContextPath(node, ctx);
  if (contextPath !== undefined) {
    const result: PathPhrase = {
      kind: "path",
      path: contextPath,
      tsRange: range,
      simplified: [],
      templateId: "phrase.path",
    };
    return result;
  }

  // 3. Literal → LiteralPhrase
  const literalPhrase = tryLiteralPhrase(node, ctx);
  if (literalPhrase !== undefined) {
    return literalPhrase;
  }

  // 4. Array literal with all-literal elements → LiteralListPhrase
  if (ts.isArrayLiteralExpression(node)) {
    const items: LiteralPhrase[] = [];
    let allLiterals = true;
    for (const element of node.elements) {
      const lit = tryLiteralPhrase(element, ctx);
      if (lit === undefined) {
        allLiterals = false;
        break;
      }
      items.push(lit);
    }
    if (allLiterals) {
      const result: LiteralListPhrase = {
        kind: "literalList",
        items,
        tsRange: range,
        simplified: [],
        templateId: "phrase.literal-list",
      };
      return result;
    }
  }

  // 5. Extension builders (e.g. tryBuildBindingPhrase for ??/?.  seam fusion)
  for (const builder of phraseBuilders) {
    const result = builder(node, ctx);
    if (result !== null) return result;
  }

  // 6. CodePhrase catch-all
  const codePhrase: CodePhrase = {
    kind: "code",
    source: node.getText(ctx.sourceFile),
    reason: "unrecognized-construct",
    tsRange: range,
    simplified: [],
    templateId: "phrase.code",
  };
  return codePhrase;
}
