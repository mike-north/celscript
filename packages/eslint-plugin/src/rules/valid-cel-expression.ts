import { ESLintUtils } from "@typescript-eslint/utils";
import { compile } from "@mike-north/celscript-compiler";
import { isCelEntryPoint } from "../utils/is-cel-zone.js";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/mike-north/celscript/blob/main/packages/eslint-plugin/docs/rules/${name}.md`
);

export const validCelExpression = createRule({
  name: "valid-cel-expression",
  meta: {
    type: "problem",
    docs: {
      description:
        "Ensure the expression inside a cel() zone compiles to valid Google CEL.",
    },
    schema: [],
    messages: {
      // `help` is the empty string for most diagnostics; for the inherent
      // JavaScript↔CEL divergences the compiler attaches a `helpUri` that we
      // append so authors can click through to the explanation.
      compileError: "{{ message }} ({{ code }}){{ help }}",
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node) {
        if (!isCelEntryPoint(node)) return;
        const source = context.sourceCode.getText();
        const result = compile(source);
        for (const diag of result.diagnostics) {
          if (diag.severity !== "error") continue;
          context.report({
            loc: {
              start: context.sourceCode.getLocFromIndex(diag.range.start),
              end: context.sourceCode.getLocFromIndex(diag.range.end),
            },
            messageId: "compileError",
            data: {
              message: diag.message,
              code: diag.code,
              help: diag.helpUri ? ` See ${diag.helpUri}` : "",
            },
          });
        }
      },
    };
  },
});
