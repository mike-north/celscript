---
"@mike-north/celscript-eslint-plugin": minor
---

Add the `celscript/no-loose-equality` rule. Inside a celscript zone it flags `==` / `!=` (which the compiler rejects as `CEL002 LOOSE_EQUALITY`) and provides an auto-fix that rewrites them to `===` / `!==`. The fix is faithful within a zone: celscript lowers `===` / `!==` to CEL `==` / `!=`, and CEL has no `undefined`, so even the `x == null` idiom collapses to the same CEL `== null` once lowered. Where `===` is *also* rejected for a more specific reason (a statically disjoint type mismatch, or a strict `null` comparison on an optional chain), applying the fix surfaces that more precise diagnostic. The rule does not fire outside zones — ESLint core's `eqeqeq` covers the general case. Enabled in the `recommended` config.
