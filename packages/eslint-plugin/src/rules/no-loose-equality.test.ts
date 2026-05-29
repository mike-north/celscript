import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noLooseEquality } from "./no-loose-equality.js";

RuleTester.afterAll = afterAll;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.describe = describe;

const tester = new RuleTester();

tester.run("no-loose-equality", noLooseEquality, {
  valid: [
    // Outside an expr() zone — rule doesn't fire (ESLint core's `eqeqeq`
    // is the general-purpose tool).
    {
      code: `const ok = a == b;`,
    },
    // Inside the zone but already strict — fine.
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.role === "admin");
      `,
    },
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.role !== "admin");
      `,
    },
  ],
  invalid: [
    {
      name: "`==` → `===`",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.role == "admin");
      `,
      errors: [
        {
          messageId: "useStrictEquality",
          data: { loose: "==", strict: "===" },
        },
      ],
      output: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.role === "admin");
      `,
    },
    {
      name: "`!=` → `!==`",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.role != "admin");
      `,
      errors: [
        {
          messageId: "useStrictEquality",
          data: { loose: "!=", strict: "!==" },
        },
      ],
      output: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.role !== "admin");
      `,
    },
    {
      name: "only the operator token is rewritten — operands untouched",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.a.b == ctx.c.d);
      `,
      errors: [{ messageId: "useStrictEquality" }],
      output: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.a.b === ctx.c.d);
      `,
    },
    {
      name: "fires on each loose operator and leaves nested strict ones alone",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.a == ctx.b && ctx.c === ctx.d);
      `,
      errors: [{ messageId: "useStrictEquality" }],
      output: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ctx.a === ctx.b && ctx.c === ctx.d);
      `,
    },
  ],
});
