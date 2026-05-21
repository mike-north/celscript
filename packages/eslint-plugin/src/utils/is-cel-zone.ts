import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";

/**
 * Returns true when `node` is a default-export of a call to the marker
 * function `expr`, e.g. `export default expr((ctx) => …)`.
 *
 * Detection is syntactic: a CallExpression whose callee is an Identifier
 * named `expr`, reachable as the expression of an ExportDefaultDeclaration.
 * A type-aware detector would resolve the symbol back to `@mike-north/celscript-core`,
 * but that's heavier than this rule layer needs.
 */
export function isCelEntryPoint(node: TSESTree.Node): node is TSESTree.CallExpression {
  if (
    node.type !== AST_NODE_TYPES.CallExpression ||
    node.callee.type !== AST_NODE_TYPES.Identifier ||
    node.callee.name !== "expr"
  ) {
    return false;
  }
  return node.parent.type === AST_NODE_TYPES.ExportDefaultDeclaration;
}

/**
 * Returns true when `node` is anywhere inside an `expr(...)` call — i.e.,
 * inside the body of a celscript zone where the compiler's restrictions
 * apply. Used by rules that should only fire on code that the compiler
 * is about to lower.
 */
export function isInsideExprZone(node: TSESTree.Node): boolean {
  let current: TSESTree.Node | undefined = node.parent;
  while (current) {
    if (
      current.type === AST_NODE_TYPES.CallExpression &&
      current.callee.type === AST_NODE_TYPES.Identifier &&
      current.callee.name === "expr"
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}
