import type { TSESTree } from "@typescript-eslint/utils";

/**
 * Returns true when `node` is a default-export of a call to the marker
 * function `expr`, e.g. `export default expr((ctx) => …)`.
 *
 * Detection is syntactic: a CallExpression whose callee is an Identifier
 * named `expr`, reachable as the expression of an ExportDefaultDeclaration.
 * A type-aware detector would resolve the symbol back to `@celscript/core`,
 * but that's heavier than this rule layer needs.
 */
export function isCelEntryPoint(node: TSESTree.Node): node is TSESTree.CallExpression {
  if (
    node.type !== "CallExpression" ||
    node.callee.type !== "Identifier" ||
    node.callee.name !== "expr"
  ) {
    return false;
  }
  return node.parent?.type === "ExportDefaultDeclaration";
}
