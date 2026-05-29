import { validCelExpression } from "./rules/valid-cel-expression.js";
import { noObjectAssign } from "./rules/no-object-assign.js";
import { noLooseEquality } from "./rules/no-loose-equality.js";

const plugin = {
  meta: {
    name: "@mike-north/celscript-eslint-plugin",
    version: "0.0.0",
  },
  rules: {
    "valid-cel-expression": validCelExpression,
    "no-object-assign": noObjectAssign,
    "no-loose-equality": noLooseEquality,
  },
  configs: {} as Record<string, unknown>,
};

plugin.configs.recommended = {
  plugins: { celscript: plugin },
  rules: {
    "celscript/valid-cel-expression": "error",
    "celscript/no-object-assign": "error",
    "celscript/no-loose-equality": "error",
  },
};

export default plugin;
export { validCelExpression, noObjectAssign, noLooseEquality };
