# celscript/no-unsafe-int-coercion

Flag `int()` / `uint()` calls with a static integer literal outside the callee's CEL 64-bit integer range.

## Rule details

Inside a celscript zone, `int(N)` and `uint(N)` coerce a number to a CEL integer. If `N` is a static integer literal that falls outside the callee's valid CEL range, the call **throws at evaluation time** in the CEL runtime. This rule surfaces that error ahead of runtime — at lint time — so authors see a descriptive message immediately rather than a cryptic runtime failure.

Valid ranges:

| Callee | Valid range | Equivalent |
|---|---|---|
| `int` | `[-2^63, 2^63)` | `[-9223372036854775808, 9223372036854775807]` |
| `uint` | `[0, 2^64)` | `[0, 18446744073709551615]` |

The rule fires **only inside `expr(...)` zones** and **only on static integer literals** (positive or negated). Non-integer literals (e.g. `int(3.14)`) and dynamic expressions (e.g. `int(ctx.n)`) are not checked.

**Important float64 rounding note.** Large integer literals near the `int64` boundary are not exactly representable as JavaScript `number`s. The literal `9223372036854775807` (INT64_MAX) rounds to `9223372036854775808` in float64, so `BigInt(9223372036854775807)` produces `9223372036854775808n`, which is one over `INT64_MAX`. The rule correctly fires on this rounded value — it is the exact trap an author hits when trying to write `INT64_MAX` as a JS number literal.

This rule has **no autofix** because there is no universally correct replacement for an out-of-range literal; the fix depends on what the author intended.

### Incorrect

```ts
/*eslint celscript/no-unsafe-int-coercion: "error"*/
import { expr } from "@mike-north/celscript-core";

// int() at INT64_MAX literal — rounds up to 2^63 in float64 → overflow
export default expr((ctx) => int(9223372036854775807));
```

```ts
/*eslint celscript/no-unsafe-int-coercion: "error"*/
import { expr } from "@mike-north/celscript-core";

// int() with a large negative literal (UnaryExpression path)
export default expr((ctx) => int(-99999999999999999999));
```

```ts
/*eslint celscript/no-unsafe-int-coercion: "error"*/
import { expr } from "@mike-north/celscript-core";

// uint() with a negative literal — negative numbers are always out of range
export default expr((ctx) => uint(-1));
```

```ts
/*eslint celscript/no-unsafe-int-coercion: "error"*/
import { expr } from "@mike-north/celscript-core";

// uint() just over UINT64_MAX (2^64)
export default expr((ctx) => uint(18446744073709551616));
```

### Correct

```ts
/*eslint celscript/no-unsafe-int-coercion: "error"*/
import { expr } from "@mike-north/celscript-core";

// Small in-range int literal
export default expr((ctx) => int(5));
```

```ts
/*eslint celscript/no-unsafe-int-coercion: "error"*/
import { expr } from "@mike-north/celscript-core";

// uint within [0, 2^64)
export default expr((ctx) => uint(42));
```

```ts
/*eslint celscript/no-unsafe-int-coercion: "error"*/
import { expr } from "@mike-north/celscript-core";

// 2^63 is a valid uint64 value (within [0, 2^64)), even though it overflows int64
export default expr((ctx) => uint(9223372036854775808));
```

```ts
/*eslint celscript/no-unsafe-int-coercion: "error"*/
// Outside a zone — rule doesn't fire
const x = int(99999999999999999999);
```

## When not to use this rule

Disable this rule if you are producing the integer literal programmatically (e.g. via a code generator that guarantees valid ranges) and the static analysis produces false positives in your code generation pattern.

## Related rules

- [`celscript/valid-cel-expression`](./valid-cel-expression.md) — reports all compiler-level errors from zone compilation
