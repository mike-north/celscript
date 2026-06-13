/**
 * Shared AST utility helpers for the explain template builders.
 *
 * These are internal helpers — not exported from the package index.
 * All three are pure structural predicates over the TypeScript AST.
 */
import ts from "typescript";

// ---------------------------------------------------------------------------
// unwrapParens
// ---------------------------------------------------------------------------

/**
 * Strips nested {@link ts.ParenthesizedExpression} wrappers from `expr`,
 * returning the innermost non-parenthesized expression.
 *
 * ```ts
 * unwrapParens(((x)))  // → x
 * unwrapParens(x)      // → x (no-op)
 * ```
 *
 * Correctness note: paren-unwrapping is semantics-preserving in TypeScript's
 * AST — parentheses never alter the value of an expression.
 */
export function unwrapParens(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

// ---------------------------------------------------------------------------
// rangeOf
// ---------------------------------------------------------------------------

/**
 * Returns the source-range of `node` as a `{ start, end }` object matching
 * the `TsRange` shape used throughout the explain data model.
 *
 * - `start` uses `node.getStart(sourceFile)` so that leading trivia (spaces,
 *   comments) is excluded.
 * - `end` uses `node.getEnd()` which is the absolute position of the last
 *   character + 1.
 */
export function rangeOf(node: ts.Node, sourceFile: ts.SourceFile): { start: number; end: number } {
  return {
    start: node.getStart(sourceFile),
    end: node.getEnd(),
  };
}

// ---------------------------------------------------------------------------
// matchObjectKeysCall
// ---------------------------------------------------------------------------

/**
 * If `node` is a call of the form `Object.keys(M)` — a {@link ts.CallExpression}
 * whose callee is the property access `Object.keys` and which has exactly one
 * argument — returns the argument expression `M`.
 *
 * Returns `null` for any other shape (wrong callee name, wrong object, zero or
 * multiple arguments, etc.).
 *
 * The check does **not** unwrap outer parentheses on `node` itself; callers
 * that need paren-stripping should call {@link unwrapParens} first.
 *
 * ```ts
 * matchObjectKeysCall(Object.keys(m))   // → m
 * matchObjectKeysCall(Object.values(m)) // → null
 * matchObjectKeysCall(Object.keys(a,b)) // → null (two args)
 * ```
 */
export function matchObjectKeysCall(node: ts.Node): ts.Expression | null {
  if (!ts.isCallExpression(node)) return null;
  const { expression: callee, arguments: args } = node;
  if (!ts.isPropertyAccessExpression(callee)) return null;
  if (callee.name.text !== "keys") return null;
  if (!ts.isIdentifier(callee.expression)) return null;
  if (callee.expression.text !== "Object") return null;
  if (args.length !== 1) return null;
  const arg = args[0];
  if (arg === undefined) return null;
  return arg;
}
