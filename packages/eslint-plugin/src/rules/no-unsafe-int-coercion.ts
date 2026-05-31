import { AST_NODE_TYPES, ESLintUtils, type TSESTree } from "@typescript-eslint/utils";
import { isInsideExprZone } from "../utils/is-cel-zone.js";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/celscript/celscript/blob/main/packages/eslint-plugin/docs/rules/${name}.md`,
);

const INT64_MAX = 9223372036854775807n; // 2^63 - 1
const INT64_MIN = -9223372036854775808n; // -2^63

/**
 * Inside a celscript zone, `int(N)` / `uint(N)` with a static integer literal
 * outside CEL's int64 range throws at evaluation time. Surface it at lint
 * time. The compiler also throws at runtime; this is the earlier signal.
 *
 * Note: large literals near the int64 boundary (e.g. `9223372036854775808`)
 * are not exactly representable as JS `number`s — they round to the nearest
 * float64. `Number.isInteger` is still `true` and the rounded value converted
 * via `BigInt()` is still outside the valid range, so the check fires
 * correctly on the rounded number.
 */
export const noUnsafeIntCoercion = createRule({
  name: "no-unsafe-int-coercion",
  meta: {
    type: "problem",
    docs: {
      description:
        "Flag int()/uint() of an integer literal outside CEL's int64 range [-2^63, 2^63); it throws at evaluation time.",
    },
    schema: [],
    messages: {
      intOverflow:
        "`{{ callee }}({{ value }})` is outside CEL's int64 range [-2^63, 2^63); it throws at evaluation time. Keep the value within int64 bounds.",
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node: TSESTree.CallExpression) {
        if (node.callee.type !== AST_NODE_TYPES.Identifier) return;
        const callee = node.callee.name;
        if (callee !== "int" && callee !== "uint") return;
        if (node.arguments.length !== 1) return;
        const arg = node.arguments[0];
        if (arg?.type !== AST_NODE_TYPES.Literal || typeof arg.value !== "number") return;
        if (!Number.isInteger(arg.value)) return;
        if (!isInsideExprZone(node)) return;
        const value = BigInt(arg.value);
        if (value > INT64_MAX || value < INT64_MIN) {
          context.report({
            node,
            messageId: "intOverflow",
            data: { callee, value: String(arg.value) },
          });
        }
      },
    };
  },
});
