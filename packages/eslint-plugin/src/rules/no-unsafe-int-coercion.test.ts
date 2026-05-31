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
    // 2^63 is a valid uint64 value (= 9223372036854775808n, within [0, 2^64)).
    // This was previously a false positive — the rule incorrectly applied int64
    // bounds to uint(), flagging a perfectly valid unsigned value.
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => uint(9223372036854775808));
      `,
    },
    // Non-integer literal inside a zone — rule skips via Number.isInteger guard
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => int(3.14));
      `,
    },
  ],
  invalid: [
    // int() with value > INT64_MAX inside a zone.
    // NOTE: Both 9223372036854775807 (INT64_MAX, 2^63-1) and 9223372036854775808 (2^63)
    // have the same float64 representation, so BigInt(9223372036854775807) produces
    // 9223372036854775808n which is > INT64_MAX. The rule correctly fires on this
    // rounded value — the literal is the trap a caller hits when trying to use INT64_MAX.
    {
      name: "int() at INT64_MAX literal (rounds up to 2^63 in float64 → overflow)",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => int(9223372036854775807));
      `,
      errors: [{ messageId: "intOverflow" }],
    },
    // int() with value strictly > INT64_MAX (2^63)
    {
      name: "int() at 2^63 (one past INT64_MAX)",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => int(9223372036854775808));
      `,
      errors: [{ messageId: "intOverflow" }],
    },
    // Negative overflow via UnaryExpression — int(-bigNegative)
    {
      name: "int() with large negative literal (UnaryExpression path)",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => int(-99999999999999999999));
      `,
      errors: [{ messageId: "intOverflow" }],
    },
    // uint(-1) — any negative is out of range for unsigned
    {
      name: "uint() with negative literal → uintOverflow",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => uint(-1));
      `,
      errors: [{ messageId: "uintOverflow" }],
    },
    // uint(2^64) — just over UINT64_MAX
    {
      name: "uint() at 2^64 (one past UINT64_MAX)",
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => uint(18446744073709551616));
      `,
      errors: [{ messageId: "uintOverflow" }],
    },
  ],
});
