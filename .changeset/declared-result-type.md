---
"@mike-north/celscript-core": minor
"@mike-north/celscript-compiler": minor
---

Declare a snippet's result type with `expr<Context, R>(…)`. `Expression<Context, R>.eval` now returns `R`. It defaults to `unknown` when you name only `Context`; with no type arguments at all, TypeScript now infers `R` from the body instead of using `unknown`. The compiler checks every returned value against `R`, and against an arrow return annotation `(ctx): R =>`, and rejects a mismatch with the new diagnostic `CEL025 RESULT_TYPE_MISMATCH`. Branded values check by their CEL type: a `Timestamp` doesn't satisfy `string`, and `Timestamp - Timestamp` satisfies `Duration` (add `as Duration` to satisfy tsc too). An unresolved `R` is rejected. The emitted CEL is unchanged. A snippet whose return annotation didn't match its body used to compile and now rejects: fix the annotation or the returned value.
