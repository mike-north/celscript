---
"@mike-north/celscript-compiler": patch
"@mike-north/celscript-eslint-plugin": patch
---

Numeric `int`/`double` discipline: every TypeScript `number` now lowers to a CEL `double`, so arithmetic is double-domain and bit-identical to JavaScript — `1 / 2` is `0.5` (was `0`). Integer literals emit as doubles except where consumed in place by a comparison/equality/bitwise operator or required to be an integer (list index, `int()`/`uint()` argument, string-method integer arguments). `int(x)` / `uint(x)` now round `HALF_UP` (`int(math.round(x))`) instead of truncating; `%` requires statically integer operands (CEL has no `double` modulo); and a dynamic list index must be wrapped in `int(...)`. New ESLint rule `no-unsafe-int-coercion` flags `int(...)` / `uint(...)` of an out-of-range integer literal. Configurable rounding modes are tracked in #106.
