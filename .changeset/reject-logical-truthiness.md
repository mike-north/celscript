---
"@mike-north/celscript-compiler": patch
---

Reject statically non-boolean values in CEL boolean contexts, including logical operators, ternary conditions, predicate macros, loop/switch lifts, and folded recursion predicates, so JavaScript truthiness is not emitted as invalid or non-equivalent CEL boolean logic.
