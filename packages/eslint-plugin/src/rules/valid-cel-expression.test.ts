import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { validCelExpression } from "./valid-cel-expression.js";

RuleTester.afterAll = afterAll;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.describe = describe;

const tester = new RuleTester();

tester.run("valid-cel-expression", validCelExpression, {
  valid: [
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.user.role === "admin");
      `,
    },
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.nums.every(n => n > 0));
      `,
    },
  ],
  invalid: [
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.role == "admin");
      `,
      errors: [{ messageId: "compileError" }],
    },
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.items.find(x => x > 0));
      `,
      errors: [{ messageId: "compileError" }],
    },
  ],
});
