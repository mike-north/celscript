import { ESLintUtils } from "@typescript-eslint/utils";
import { isInsideExprZone } from "../utils/is-cel-zone.js";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/mike-north/celscript/blob/main/packages/eslint-plugin/docs/rules/${name}.md`
);

/**
 * Inside a celscript zone, `==` / `!=` are rejected by the compiler
 * (`CEL002 LOOSE_EQUALITY`): JavaScript loose equality coerces operand types
 * (e.g. `"5" == 5` → `true`), and CEL has no coercing-equality operator, so
 * the TypeScript source and the compiled CEL would evaluate to different
 * values. This rule surfaces the same rejection at the operator and provides
 * an auto-fix that rewrites `==` → `===` and `!=` → `!==`.
 *
 * The fix is faithful inside a zone: celscript lowers `===` / `!==` to CEL
 * `==` / `!=`, and CEL has no `undefined` value, so even the `x == null`
 * (null-or-undefined) idiom collapses to the same CEL `== null` once
 * lowered. Where `===` is *also* rejected for a more specific reason — a
 * statically disjoint type mismatch (`CEL010`), or a strict `null`
 * comparison on an optional chain (`CEL001`) — applying the fix simply
 * surfaces that more precise diagnostic, which is the correct next step.
 *
 * The rule does not fire outside celscript zones — ESLint core already ships
 * `eqeqeq` for the general TypeScript case.
 */
export const noLooseEquality = createRule({
  name: "no-loose-equality",
  meta: {
    type: "problem",
    fixable: "code",
    docs: {
      description:
        "Disallow `==` / `!=` inside celscript zones; rewrite to `===` / `!==`, which lower to CEL `==` / `!=` with matching semantics.",
    },
    schema: [],
    messages: {
      useStrictEquality:
        "`{{ loose }}` isn't supported in a celscript zone — JavaScript loose equality coerces operand types, which CEL can't preserve. Use `{{ strict }}` instead.",
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      BinaryExpression(node) {
        const strict = STRICT_FORM[node.operator];
        if (strict === undefined) return;
        if (!isInsideExprZone(node)) return;

        // The operator is the single token between the operands whose text
        // matches `==` / `!=`. (Token `type` is the string `"Punctuator"`,
        // not an `AST_NODE_TYPES` member, so match on `value` directly.)
        const operatorToken = context.sourceCode.getFirstTokenBetween(
          node.left,
          node.right,
          { filter: (token) => token.value === node.operator },
        );
        if (operatorToken === null) return;

        context.report({
          node: operatorToken,
          messageId: "useStrictEquality",
          data: { loose: node.operator, strict },
          fix(fixer) {
            return fixer.replaceText(operatorToken, strict);
          },
        });
      },
    };
  },
});

/** Loose equality operators and their strict replacements. */
const STRICT_FORM: Record<string, string | undefined> = {
  "==": "===",
  "!=": "!==",
};
