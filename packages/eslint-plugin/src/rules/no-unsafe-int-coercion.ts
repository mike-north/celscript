import { AST_NODE_TYPES, ESLintUtils, type TSESTree } from "@typescript-eslint/utils";
import { isInsideExprZone } from "../utils/is-cel-zone.js";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/mike-north/celscript/blob/main/packages/eslint-plugin/docs/rules/${name}.md`,
);

const INT64_MAX = 9223372036854775807n; // 2^63 - 1
const INT64_MIN = -9223372036854775808n; // -2^63
const UINT64_MAX = 18446744073709551615n; // 2^64 - 1

/**
 * Inside a celscript zone, `int(N)` / `uint(N)` with a static integer literal
 * outside the callee's CEL range throws at evaluation time. Surface it at lint
 * time ahead of the compiler.
 *
 * - `int`:  valid range [-2^63, 2^63)   i.e. [INT64_MIN, INT64_MAX]
 * - `uint`: valid range [0,     2^64)   i.e. [0, UINT64_MAX]
 *
 * Note: large literals near the int64 boundary (e.g. `9223372036854775808`)
 * are not exactly representable as JS `number`s — they round to the nearest
 * float64. `Number.isInteger` is still `true` and the rounded value converted
 * via `BigInt()` remains outside the valid range, so the check fires
 * correctly on the rounded number.
 *
 * Negative literals (e.g. `int(-99999999999999999999)`) parse as a
 * `UnaryExpression('-', Literal(...))` rather than a bare `Literal`. Both
 * forms are handled.
 */
export const noUnsafeIntCoercion = createRule({
  name: "no-unsafe-int-coercion",
  meta: {
    type: "problem",
    docs: {
      description:
        "Flag int()/uint() of an integer literal outside the callee's CEL range; it throws at evaluation time.",
    },
    schema: [],
    messages: {
      intOverflow:
        "`{{ callee }}({{ value }})` is outside CEL's int64 range [-2^63, 2^63); it throws at evaluation time. Keep the value within int64 bounds.",
      uintOverflow:
        "`{{ callee }}({{ value }})` is outside CEL's uint64 range [0, 2^64); it throws at evaluation time. Keep the value within uint64 bounds.",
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
        if (!isInsideExprZone(node)) return;

        const arg = node.arguments[0];
        const extracted = extractIntegerValue(arg);
        if (extracted === null) return;
        const { value, displayValue } = extracted;

        const messageId =
          callee === "uint"
            ? value < 0n || value > UINT64_MAX
              ? "uintOverflow"
              : null
            : value > INT64_MAX || value < INT64_MIN
              ? "intOverflow"
              : null;

        if (messageId !== null) {
          context.report({
            node,
            messageId,
            data: { callee, value: displayValue },
          });
        }
      },
    };
  },
});

/**
 * Extract a BigInt value and a display string from a call argument that is
 * either a numeric integer Literal or a unary-minus applied to one.
 * Returns `null` for anything else (non-integer, non-numeric, other AST forms).
 */
function extractIntegerValue(
  arg: TSESTree.CallExpressionArgument | undefined,
): { value: bigint; displayValue: string } | null {
  if (arg === undefined) return null;

  // Bare positive literal: `int(42)`, `int(9223372036854775808)`
  if (arg.type === AST_NODE_TYPES.Literal) {
    if (typeof arg.value !== "number" || !Number.isInteger(arg.value)) return null;
    const value = BigInt(arg.value);
    return { value, displayValue: String(arg.value) };
  }

  // Negated literal: `int(-99999999999999999999)`, `uint(-1)`
  if (
    arg.type === AST_NODE_TYPES.UnaryExpression &&
    arg.operator === "-" &&
    arg.argument.type === AST_NODE_TYPES.Literal &&
    typeof arg.argument.value === "number" &&
    Number.isInteger(arg.argument.value)
  ) {
    const value = -BigInt(arg.argument.value);
    return { value, displayValue: String(-arg.argument.value) };
  }

  return null;
}
