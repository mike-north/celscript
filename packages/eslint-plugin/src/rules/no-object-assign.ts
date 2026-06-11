import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from "@typescript-eslint/utils";
import { isInsideExprZone } from "../utils/is-cel-zone.js";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/mike-north/celscript/blob/main/packages/eslint-plugin/docs/rules/${name}.md`
);

type Ctx = TSESLint.RuleContext<"preferSpread", []>;

/**
 * Inside a celscript zone, `Object.assign(...)` is rejected by the compiler
 * because its defining property (mutating the first argument) has no CEL
 * equivalent. This rule surfaces a lint error at the call site and provides
 * an auto-fix that rewrites the call as an object spread — the form whose
 * identity *does* survive CEL.
 *
 * The autofix is always safe inside a zone:
 *
 * - `Object.assign({}, a, b)`  →  `{ ...a, ...b }`
 * - `Object.assign(target, src)`  →  `{ ...target, ...src }`
 *   (no mutation; the original mutation would have been rejected anyway)
 * - `Object.assign({}, a)`  →  `{ ...a }`
 * - `Object.assign({})`  →  `{}`
 *
 * The rule does not fire outside celscript zones — ESLint core already ships
 * `prefer-object-spread` for the general TS case.
 */
export const noObjectAssign = createRule({
  name: "no-object-assign",
  meta: {
    type: "problem",
    fixable: "code",
    docs: {
      description:
        "Disallow `Object.assign` inside celscript zones; suggest object spread (the form whose identity survives CEL).",
    },
    schema: [],
    messages: {
      preferSpread:
        "`Object.assign()` mutates its first argument — CEL has no mutation primitive. Use object spread `{ ...a, ...b }` instead.",
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node) {
        if (!isObjectAssignCall(node)) return;
        if (!isInsideExprZone(node)) return;
        context.report({
          node,
          messageId: "preferSpread",
          fix(fixer) {
            return fixer.replaceText(node, buildSpread(node, context));
          },
        });
      },
    };
  },
});

function isObjectAssignCall(node: TSESTree.CallExpression): boolean {
  return (
    node.callee.type === AST_NODE_TYPES.MemberExpression &&
    !node.callee.computed &&
    node.callee.object.type === AST_NODE_TYPES.Identifier &&
    node.callee.object.name === "Object" &&
    node.callee.property.type === AST_NODE_TYPES.Identifier &&
    node.callee.property.name === "assign"
  );
}

function buildSpread(node: TSESTree.CallExpression, context: Ctx): string {
  const args = node.arguments;
  // Always parenthesize — an object-literal arrow body (`(ctx) => { ...x }`)
  // is otherwise parsed as a function body with an illegal spread statement.
  // Parens are harmless in other positions.
  if (args.length === 0) return "({})";

  // Drop a literal empty-object first argument — it's only there to dodge
  // mutation in the original idiom and adds nothing in the spread form.
  const meaningful = args.filter((arg, i) => {
    if (i !== 0) return true;
    return !(arg.type === AST_NODE_TYPES.ObjectExpression && arg.properties.length === 0);
  });
  if (meaningful.length === 0) return "({})";

  const parts = meaningful.map((arg) => `...${context.sourceCode.getText(arg)}`);
  return `({ ${parts.join(", ")} })`;
}
