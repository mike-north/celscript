---
"@mike-north/celscript-compiler": minor
---

Emitted CEL is substantially smaller and reads closer to the source: identity binds are elided and trivial celFn arguments are substituted.

- **Identity-bind elision**: `cel.bind(N, N, body)` — the shape every context destructure produces (`const { user, req } = ctx`), as well as same-name const aliases (`const user = ctx.user`) and same-name IIFE/helper arguments — now emits `body` directly. The initializer is an outer-scope reference to the very name being bound, so the wrapper never changed the value.
- **Trivial-argument substitution**: a `celFn` call whose argument is a trivial expression (identifier / static member chain — re-evaluation is free in side-effect-free CEL) now inlines by substituting the parameter references for the argument text instead of binding: `isAdmin(ctx.user)` with `celFn((u) => u.role === "admin")` lowers to `user.role == "admin"`. The tail-call fold's inlined predicate parameters get the same treatment (`items.exists(head, head > 2)` instead of `items.exists(head, cel.bind(n, head, n > 2))`). Inner constructs that rebind the name (macro callbacks, consts, nested helper binds) mask the substitution, and parameter names stay validated regardless of call sites.
- **Operand parenthesization**: when an inlined bare body lands where the helper call was an operand and its loosest top-level operator binds no tighter than the surrounding operator, it is parenthesized — `isElevated(ctx.user) && c` with body `a || b` lowers to `(a || b) && c`.
- **Sourcemaps**: substituted occurrences map to the call-site argument's source range (the argument is the value source); helper-body fragments keep their helper-file attribution.

Non-trivial arguments and renamed bindings keep their `cel.bind` exactly as before. Outputs for zones without destructures/helpers are byte-identical.
