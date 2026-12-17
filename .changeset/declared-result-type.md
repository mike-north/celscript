---
"@mike-north/celscript-core": minor
"@mike-north/celscript-compiler": minor
---

Declare a snippet's result type with `expr<Context, R>(…)`. `Expression<Context, R>.eval` now returns `R` (it defaults to `unknown`, so existing snippets are unchanged). The compiler checks every returned value against `R`, and against an arrow return annotation `(ctx): R =>`, and rejects a mismatch with the new diagnostic `CEL025 RESULT_TYPE_MISMATCH`. Branded arithmetic checks by its CEL result, so `Timestamp - Timestamp` satisfies `Duration`. The emitted CEL is unchanged. A snippet whose return annotation didn't match its body used to compile and now rejects: fix the annotation or the returned value.
