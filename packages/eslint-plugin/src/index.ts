import { validCelExpression } from "./rules/valid-cel-expression.js";
import { noObjectAssign } from "./rules/no-object-assign.js";

const plugin = {
  meta: {
    name: "@mike-north/celscript-eslint-plugin",
    version: "0.0.0",
  },
  rules: {
    "valid-cel-expression": validCelExpression,
    "no-object-assign": noObjectAssign,
  },
  configs: {} as Record<string, unknown>,
};

plugin.configs.recommended = {
  plugins: { celscript: plugin },
  rules: {
    "celscript/valid-cel-expression": "error",
    "celscript/no-object-assign": "error",
  },
};

export default plugin;
export { validCelExpression, noObjectAssign };
