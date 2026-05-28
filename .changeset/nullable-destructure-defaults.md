---
"@mike-north/celscript-compiler": patch
---

Reject destructuring defaults on nullable source properties or elements where JavaScript would preserve `null` but the CEL missing-value guard would use the default.
