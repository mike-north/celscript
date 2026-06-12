---
"@mike-north/celscript-analyzer": minor
---

Decision trees now extract through zero-arg IIFE bodies ending in a `switch`, and IIFE-body `const` declarations support destructuring.

`(() => { switch (x) { … } })()` is the JavaScript-native spelling of a statement in expression position, and the playground's examples are moving to it. The analyzer's IIFE path previously required a trailing `return` and identifier-only consts; it now supports exactly what zone block bodies support — leading consts (including destructuring, with the same context-alias and per-name expansion rules) and a trailing `return` or `switch`.
