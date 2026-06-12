---
"@mike-north/celscript-compiler": patch
---

Export `CORE_AMBIENT_DTS` from the compiler package so authoring surfaces (demo editor, LSP plugin, ESLint plugin) can register the exact ambient module text the compiler type-checks against, eliminating spurious TS diagnostics caused by stale or incomplete local copies.
