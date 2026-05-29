import { RuleTester } from "@typescript-eslint/rule-tester";
import {
  compile,
  DIAGNOSTIC_CODES,
  DIVERGENCE_DOCS,
} from "@mike-north/celscript-compiler";
import { afterAll, describe, it } from "vitest";
import { validCelExpression } from "./valid-cel-expression.js";

RuleTester.afterAll = afterAll;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.describe = describe;

// The loose-equality snippet used as an invalid case below. Pull the
// compiler's exact diagnostic message so the RuleTester `data` assertion
// (which must hydrate every template placeholder) doesn't hand-copy it.
const LOOSE_EQ_SRC = `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.role == "admin");
      `;
const looseEqMessage =
  compile(LOOSE_EQ_SRC).diagnostics.find(
    (d) => d.code === DIAGNOSTIC_CODES.LOOSE_EQUALITY,
  )?.message ?? "";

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
      code: LOOSE_EQ_SRC,
      // Inherent-divergence diagnostics surface the doc link in `help`.
      errors: [
        {
          messageId: "compileError",
          data: {
            message: looseEqMessage,
            code: "CEL002",
            help: ` See ${DIVERGENCE_DOCS.looseEquality}`,
          },
        },
      ],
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
