---
"@mike-north/celscript-demo": patch
---

Collapse the playground to a single expression-only authoring mode. The
Expression / Function-body toggle is gone; statement-oriented snippets are
authored as a zero-arg IIFE (`(() => { … })()`), which is itself the
expression a user would write to use those statements in an expression slot.
Typing a bare statement now surfaces one targeted message and a one-click
"Wrap in IIFE" affordance instead of a cascade of compile errors.

The language is unchanged — block-bodied zones remain fully supported for
pro-code authors; this is a demo-surface change only.
