---
"@mike-north/celscript-analyzer": minor
---

The decision-tree analyzer now sees through destructuring `const` declarations.

Previously any zone whose block body opened with a destructuring declaration returned `zoneCount: 0` — which meant the playground's decision-tree pane never rendered for typed snippets, because the demo synthesizes `const { … } = ctx;` into every zone with a Context type. A context destructure is now treated as transparent aliasing (no binding nodes; renames and defaults still render), and destructures from other receivers expand into per-name binding scopes (`role = user.role`, `first = items[0]`, `r = user.role ?? "guest"`). Rest, nested, and computed-key patterns still return no tree, mirroring the compiler's destructuring limits.
