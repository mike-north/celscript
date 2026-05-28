---
"@mike-north/celscript-compiler": patch
---

Reject `Object.keys(m).filter(...)` and `.map(...)` because CEL map-key iteration does not preserve JavaScript's ordered key-array output.
