---
"@mike-north/celscript-compiler": patch
---

Reject array `.includes(value)` when `value` is statically an object, array, tuple, or map (or a union with any such branch). JavaScript `Array.prototype.includes` uses SameValueZero, which on non-primitive values is reference identity; the CEL lowering `value in arr` compares by structural equality, so the two diverge for any pair of distinct references. The new guard mirrors the strict-equality rejection for object/array/tuple/map operands and points authors at primitive-projection workarounds (`arr.some(x => x.id === value.id)`). Branded `Timestamp` / `Duration` / `Bytes` values are unaffected because their runtime representation is a string; primitive values, branded comparisons, and the untyped fallback continue to work unchanged.
