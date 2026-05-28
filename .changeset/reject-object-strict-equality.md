---
"@mike-north/celscript-compiler": patch
---

Reject `===` / `!==` between operands whose statically known types both include an object, array, tuple, or map branch. JavaScript `===` compares reference identity while CEL `==` is structural, so whole-value comparisons diverge for any pair of distinct references. Authors should compare specific primitive fields instead (e.g. `a.id === b.id`). Branded `Timestamp` / `Duration` / `Bytes` comparisons are unaffected because the runtime representation is a string.
