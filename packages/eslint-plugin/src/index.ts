import { validCelExpression } from "./rules/valid-cel-expression.js";

const plugin = {
  meta: {
    name: "@celscript/eslint-plugin",
    version: "0.0.0",
  },
  rules: {
    "valid-cel-expression": validCelExpression,
  },
  configs: {} as Record<string, unknown>,
};

plugin.configs.recommended = {
  plugins: { celscript: plugin },
  rules: {
    "celscript/valid-cel-expression": "error",
  },
};

export default plugin;
export { validCelExpression };
