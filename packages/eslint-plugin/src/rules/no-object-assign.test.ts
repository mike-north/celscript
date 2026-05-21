import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noObjectAssign } from "./no-object-assign.js";

RuleTester.afterAll = afterAll;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.describe = describe;

const tester = new RuleTester();

tester.run("no-object-assign", noObjectAssign, {
  valid: [
    // Outside an expr() zone — rule doesn't fire (ESLint core's
    // prefer-object-spread is the general-purpose tool).
    {
      code: `
        const merged = Object.assign({}, a, b);
      `,
    },
    // Inside the zone but using spread already — fine.
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ({ ...ctx.a, ...ctx.b }));
      `,
    },
  ],
  invalid: [
    {
      name: "Object.assign({}, a, b) — throwaway target",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => Object.assign({}, ctx.a, ctx.b));
      `,
      errors: [{ messageId: "preferSpread" }],
      output: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ({ ...ctx.a, ...ctx.b }));
      `,
    },
    {
      name: "Object.assign(target, src) — mutating form",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => Object.assign(ctx.target, ctx.src));
      `,
      errors: [{ messageId: "preferSpread" }],
      output: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ({ ...ctx.target, ...ctx.src }));
      `,
    },
    {
      name: "Object.assign({}, a) — single source after throwaway",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => Object.assign({}, ctx.a));
      `,
      errors: [{ messageId: "preferSpread" }],
      output: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ({ ...ctx.a }));
      `,
    },
    {
      name: "Object.assign({}) — empty case",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => Object.assign({}));
      `,
      errors: [{ messageId: "preferSpread" }],
      output: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => ({}));
      `,
    },
  ],
});
