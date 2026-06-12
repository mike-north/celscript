---
"@mike-north/celscript-compiler": minor
---

Optional chains and `??` over trivial receivers lower to guarded ternaries with no `cel.bind`; non-trivial roots bind once instead of once per `?.`.

- `ctx.user?.role === "admin"` now compiles to `(user == null ? null : user.role) == "admin"` instead of `cel.bind(__t1, user, __t1 == null ? null : __t1.role) == "admin"`.
- `ctx.name ?? "anon"` compiles to `name == null ? "anon" : name`.
- The seam-fused `a?.b ?? d` compiles to `a == null ? d : (a.b == null ? d : a.b)`.
- A non-trivial root (e.g. a ternary or `??` receiver) keeps exactly **one** bind — `cel.bind(__t1, E, __t1 == null ? null : (__t1.x == null ? null : __t1.x.y))` — because the bound `__tN` is itself a trivial receiver for the rest of the chain.

The bind existed to avoid re-evaluating the receiver; CEL is side-effect-free, so repeating a trivial receiver in the guard is free, and the synthetic `__tN` names — meaningless to anyone auditing the emitted CEL — disappear from the common cases. Zones whose only bind-producing forms were chains over plain fields no longer require the `cel.bind` bindings extension at all. Bare guarded ternaries are parenthesized in operand positions whose operator binds at least as tightly (the same context-tier rule as inlined helper bodies), and sourcemaps attribute every repeated receiver occurrence to the receiver's source range.
