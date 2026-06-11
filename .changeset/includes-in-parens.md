---
"@mike-north/celscript-compiler": patch
---

The `.includes()` → CEL `in` lowering is now parenthesized: `arr.includes(v)` emits `(v in arr)` and `Object.keys(m).includes(k)` emits `(k in m)`.

The rewrite turns a TypeScript call — atomic in TS precedence — into a binary CEL `in` expression. Without parens the grouping changed under tighter-binding parents: `!ctx.items.includes("a")` emitted `!"a" in items`, which CEL parses as `(!"a") in items` and fails at evaluation time with `no such overload` (found by the differential fuzz suite at 2000-run depth); `ctx.flag === ctx.items.includes("a")` similarly misparsed as `(flag == "a") in items`. The TS `in` operator lowering is unchanged — TS source precedence already forces explicit parens there.
