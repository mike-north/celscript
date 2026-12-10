import ts from "typescript";
import type { Fragment } from "../sourcemap.js";
import { compose } from "../sourcemap.js";
import { isFullyWrapped } from "./utils.js";

/**
 * Determine the loosest (lowest-precedence) operator at bracket-depth-0
 * (bracket-depth-0, outside string literals), or null when the text is
 * atomic (identifier, member chain, call, index, literal). Tiers follow
 * the CEL grammar: 0 ternary, 1 `||`, 2 `&&`, 3 relations (`==` `!=` `<`
 * `<=` `>` `>=` `in`), 4 additive, 5 multiplicative. The emitter always
 * spaces binary/ternary operators, so a depth-0 scan over space-delimited
 * tokens is exact for our own output.
 */
export function celLoosestTopLevelTier(cel: string): number | null {
  if (isFullyWrapped(cel)) return null;
  let depth = 0;
  let inString = false;
  let loosest: number | null = null;
  const tierOf = (tok: string): number | null => {
    switch (tok) {
      case "?":
      case ":":
        return 0;
      case "||":
        return 1;
      case "&&":
        return 2;
      case "==":
      case "!=":
      case "<":
      case "<=":
      case ">":
      case ">=":
      case "in":
        return 3;
      case "+":
      case "-":
        return 4;
      case "*":
      case "/":
      case "%":
        return 5;
      default:
        return null;
    }
  };
  let token = "";
  let prevWasSpace = true;
  for (let i = 0; i <= cel.length; i++) {
    const c = i < cel.length ? cel[i] : " ";
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      token = "";
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      depth++;
      token = "";
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      depth--;
      token = "";
      continue;
    }
    if (c === " ") {
      if (depth === 0 && !prevWasSpace && token !== "") {
        const t = tierOf(token);
        if (t !== null && (loosest === null || t < loosest)) loosest = t;
      }
      token = "";
      prevWasSpace = true;
      continue;
    }
    prevWasSpace = false;
    if (depth === 0) token += c ?? "";
  }
  return loosest;
}

/**
 * Parenthesize `result` when its loosest top-level operator binds no
 * tighter than the operator context surrounding `node`. The lowerings
 * that replace an atomic TS form with a non-atomic CEL body (inlined
 * helper bodies, bind-elided chains and `??` ternaries) all route here.
 */
export function parenthesizeForContext(result: Fragment, node: ts.Expression): Fragment {
  const contextTier = operandContextTier(node);
  if (contextTier === null) return result;
  const bodyTier = celLoosestTopLevelTier(result.cel);
  if (bodyTier !== null && bodyTier <= contextTier) {
    return compose("(", result, ")");
  }
  return result;
}

/**
 * CEL precedence tier the expression's surrounding context imposes, or
 * null when the position is delimited (zone top, call argument, list
 * element, map value, ternary branch, …) and any body is safe bare. Walks
 * up through type-only wrappers; an author-written parenthesized
 * expression emits its own parens, so it also returns null. Used wherever
 * a lowering replaces an atomic TS form (a call, a `?.` chain, a `??`)
 * with a body that may bind looser than its surroundings.
 */
export function operandContextTier(expr: ts.Expression): number | null {
  let node: ts.Node = expr;
  let parent = node.parent;
  while (
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent) ||
    ts.isTypeAssertionExpression(parent)
  ) {
    node = parent;
    parent = node.parent;
  }
  if (ts.isParenthesizedExpression(parent)) return null;
  if (ts.isBinaryExpression(parent)) {
    switch (parent.operatorToken.kind) {
      case ts.SyntaxKind.BarBarToken:
        return 1;
      case ts.SyntaxKind.AmpersandAmpersandToken:
        return 2;
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      case ts.SyntaxKind.EqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsToken:
      case ts.SyntaxKind.LessThanToken:
      case ts.SyntaxKind.LessThanEqualsToken:
      case ts.SyntaxKind.GreaterThanToken:
      case ts.SyntaxKind.GreaterThanEqualsToken:
      case ts.SyntaxKind.InKeyword:
        return 3;
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.MinusToken:
        return 4;
      default:
        // Multiplicative, bitwise (lowered to math.* calls), and anything
        // else: treat as the tightest binary tier.
        return 5;
    }
  }
  // Unary operators and member/index receivers bind tighter than any
  // binary operator — any non-atomic body needs parens.
  if (ts.isPrefixUnaryExpression(parent)) return 6;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return 6;
  if (ts.isElementAccessExpression(parent) && parent.expression === node) return 6;
  // CEL's middle operand is conditionalOr, so a ternary-shaped true branch
  // must be parenthesized. The false branch absorbs right-associatively.
  if (ts.isConditionalExpression(parent) &&
      (parent.condition === node || parent.whenTrue === node)) return 0;
  return null;
}
