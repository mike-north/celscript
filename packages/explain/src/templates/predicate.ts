/**
 * Template builder for predicate clauses (startsWith, endsWith, contains,
 * matches, Array.isArray, typeof narrowing) and booleanField clauses.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Template catalog — predicate / booleanField
 *
 * @see spec/20-lowering.md § 20.3 Array.isArray
 * @see spec/20-lowering.md § 20.4 string methods
 */
import ts from "typescript";
import { typeAllowsBooleanCondition } from "@mike-north/celscript-compiler";
import type { BooleanFieldClause, ClauseNode, PredicateClause } from "../types.js";
import type { WalkContext } from "../walk-context.js";

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Maps a `typeof` string literal to its predicate variant.
 * Returns `null` for unsupported typeof targets (object, undefined, etc.)
 * which cannot be expressed in CEL and should bail out.
 */
function typeofLiteralToVariant(text: string): PredicateClause["variant"] | null {
  switch (text) {
    case "string":
      return "is-text";
    case "number":
      return "is-number";
    case "boolean":
      return "is-boolean";
    default:
      // "object", "undefined", "function", "symbol", "bigint" → not supported
      return null;
  }
}

/**
 * Attempts to match a BinaryExpression of the form:
 *   `typeof X === "T"` or `typeof X !== "T"`
 *   `"T" === typeof X` or `"T" !== typeof X`
 *
 * Returns a PredicateClause or null.
 */
function tryBuildTypeofNarrowing(
  node: ts.BinaryExpression,
  ctx: WalkContext
): PredicateClause | null {
  const op = node.operatorToken.kind;
  if (
    op !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
    op !== ts.SyntaxKind.ExclamationEqualsEqualsToken
  ) {
    return null;
  }

  const negated = op === ts.SyntaxKind.ExclamationEqualsEqualsToken;

  // Determine which operand is `typeof X` and which is the string literal.
  let typeofExpr: ts.TypeOfExpression | undefined;
  let literalNode: ts.StringLiteral | undefined;

  if (ts.isTypeOfExpression(node.left) && ts.isStringLiteral(node.right)) {
    typeofExpr = node.left;
    literalNode = node.right;
  } else if (ts.isStringLiteral(node.left) && ts.isTypeOfExpression(node.right)) {
    literalNode = node.left;
    typeofExpr = node.right;
  } else {
    return null;
  }

  const variant = typeofLiteralToVariant(literalNode.text);
  if (variant === null) {
    // e.g. typeof X === "object" — bail out; not a CEL-supported predicate
    return null;
  }

  const subject = ctx.buildPhrase(typeofExpr.expression, ctx);
  const tsRange = {
    start: node.getStart(ctx.sourceFile),
    end: node.getEnd(),
  };

  const clause: PredicateClause = {
    kind: "predicate",
    variant,
    subject,
    negated,
    tsRange,
    simplified: [],
    templateId: `predicate.${variant}`,
  };
  return clause;
}

/**
 * Attempts to match `Array.isArray(X)` — a CallExpression where the callee is
 * the member access `Array.isArray` and there is exactly one argument.
 *
 * Returns a PredicateClause or null.
 */
function tryBuildArrayIsArray(node: ts.CallExpression, ctx: WalkContext): PredicateClause | null {
  const callee = node.expression;

  // callee must be `Array.isArray` (PropertyAccessExpression on identifier "Array")
  if (!ts.isPropertyAccessExpression(callee)) return null;
  if (!ts.isIdentifier(callee.expression)) return null;
  if (callee.expression.text !== "Array") return null;
  if (callee.name.text !== "isArray") return null;

  // Exactly one argument
  if (node.arguments.length !== 1) return null;
  const arg = node.arguments[0];
  if (arg === undefined) return null;

  const subject = ctx.buildPhrase(arg, ctx);
  const tsRange = {
    start: node.getStart(ctx.sourceFile),
    end: node.getEnd(),
  };

  const clause: PredicateClause = {
    kind: "predicate",
    variant: "is-list",
    subject,
    negated: false,
    tsRange,
    simplified: [],
    templateId: "predicate.is-list",
  };
  return clause;
}

/**
 * Attempts to match a string method call of the form:
 *   `receiver.startsWith(arg)` / `.endsWith(arg)` / `.contains(arg)` / `.matches(arg)`
 *
 * NOTE: `.includes` on strings is handled by the membership builder, NOT here.
 * `.contains` is a CEL-specific method and IS handled here.
 *
 * Returns a PredicateClause or null.
 */
function tryBuildStringMethod(node: ts.CallExpression, ctx: WalkContext): PredicateClause | null {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) return null;

  const methodName = callee.name.text;

  type StringMethodVariant = Extract<
    PredicateClause["variant"],
    "starts-with" | "ends-with" | "contains" | "matches"
  >;

  const variantMap: Record<string, StringMethodVariant> = {
    startsWith: "starts-with",
    endsWith: "ends-with",
    contains: "contains",
    matches: "matches",
  };

  const variant = variantMap[methodName];
  if (variant === undefined) return null;

  // Exactly one argument required
  if (node.arguments.length !== 1) return null;
  const argNode = node.arguments[0];
  if (argNode === undefined) return null;

  const subject = ctx.buildPhrase(callee.expression, ctx);
  const argument = ctx.buildPhrase(argNode, ctx);
  const tsRange = {
    start: node.getStart(ctx.sourceFile),
    end: node.getEnd(),
  };

  const clause: PredicateClause = {
    kind: "predicate",
    variant,
    subject,
    argument,
    negated: false,
    tsRange,
    simplified: [],
    templateId: `predicate.${variant}`,
  };
  return clause;
}

/**
 * Attempts to match a bare boolean expression in clause position — i.e. a
 * value expression that is statically boolean AND resolves to a context path.
 *
 * This handles `ctx.user.isActive` used directly as a clause condition.
 * Checked LAST (after call/binary shapes) since a PropertyAccess is neither.
 *
 * Returns a BooleanFieldClause or null.
 */
function tryBuildBooleanField(node: ts.Expression, ctx: WalkContext): BooleanFieldClause | null {
  // Must be statically boolean according to the type checker
  if (!typeAllowsBooleanCondition(ctx.checker, node)) return null;

  // Must resolve to a path phrase — anything else (CodePhrase, LiteralPhrase, etc.) → bail
  const phrase = ctx.buildPhrase(node, ctx);
  if (phrase.kind !== "path") return null;

  const tsRange = {
    start: node.getStart(ctx.sourceFile),
    end: node.getEnd(),
  };

  const clause: BooleanFieldClause = {
    kind: "booleanField",
    field: phrase,
    negated: false,
    tsRange,
    simplified: [],
    templateId: "booleanField",
  };
  return clause;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Returns a PredicateClause or BooleanFieldClause for supported predicate
 * constructs, or `null` if the node does not match any supported shape.
 *
 * Shape dispatch order (first match wins):
 * 1. String method calls: `.startsWith` / `.endsWith` / `.contains` / `.matches`
 * 2. `Array.isArray(X)` — is-list predicate
 * 3. `typeof X === "T"` / `typeof X !== "T"` (and reversed operand order)
 * 4. BooleanField — bare boolean path (checked last, most permissive shape)
 *
 * Cardinal invariant: never throws. Non-matching or ambiguous → `null`.
 */
export function tryBuildPredicate(node: ts.Expression, ctx: WalkContext): ClauseNode | null {
  // --- 1. String method calls (CallExpression with named method) ---
  if (ts.isCallExpression(node)) {
    const stringMethod = tryBuildStringMethod(node, ctx);
    if (stringMethod !== null) return stringMethod;

    // --- 2. Array.isArray(X) ---
    const arrayIsArray = tryBuildArrayIsArray(node, ctx);
    if (arrayIsArray !== null) return arrayIsArray;
  }

  // --- 3. typeof narrowing (BinaryExpression with ===, !==) ---
  if (ts.isBinaryExpression(node)) {
    const typeofClause = tryBuildTypeofNarrowing(node, ctx);
    if (typeofClause !== null) return typeofClause;
  }

  // --- 4. BooleanField (last — most permissive, catches bare boolean paths) ---
  return tryBuildBooleanField(node, ctx);
}
