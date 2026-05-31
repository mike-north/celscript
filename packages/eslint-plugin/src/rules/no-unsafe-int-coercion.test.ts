import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noUnsafeIntCoercion } from "./no-unsafe-int-coercion.js";

RuleTester.afterAll = afterAll;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.describe = describe;

const tester = new RuleTester();

tester.run("no-unsafe-int-coercion", noUnsafeIntCoercion, {
  valid: [
    // Small in-range literal inside a zone — no error
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => int(5));
      `,
    },
    // Outside a zone — rule doesn't fire regardless of value
    {
      code: `const x = int(99999999999999999999);`,
    },
    // uint with a small value inside a zone — valid
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => uint(42));
      `,
    },
    // Boundary: Number.MAX_SAFE_INTEGER (2^53 - 1) — well within int64 range
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => int(9007199254740991));
      `,
    },
  ],
  invalid: [
    // int() with value > INT64_MAX inside a zone (2^63, one past the max)
    // Note: 9223372036854775808 is also the float64 representation of 2^63-1
    // because both round to the same double — the check fires on the rounded value.
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => int(9223372036854775808));
      `,
      errors: [{ messageId: "intOverflow" }],
    },
    // uint() with the same overflow — also flagged
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => uint(9223372036854775808));
      `,
      errors: [{ messageId: "intOverflow" }],
    },
  ],
});
