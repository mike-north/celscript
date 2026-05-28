---
"@mike-north/celscript-compiler": patch
---

Reject element access on string receivers (`s[i]`, `ctx.user.name[0]`, etc.). CEL's `_[_]` operator is defined for lists and maps only — there is no `<string>[<int>]` overload — so emitting `s[i]` would error at evaluation time, breaking value equivalence with JavaScript's UTF-16-code-unit indexing. The guard catches typed `string` receivers, branded `Timestamp` / `Duration` / `Bytes` receivers (which are string-backed), and unions where any branch is string-like. Authors should use `.charAt(i)` from the CEL strings extension (note CEL indexes by Unicode code point) or pre-compute the access outside the CEL zone.
