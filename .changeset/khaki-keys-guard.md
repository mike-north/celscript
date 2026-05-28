---
"@mike-north/celscript-compiler": patch
---

Reject `Object.keys(...)` map-key lifts on typed array, tuple, and string receivers so JavaScript property-name enumeration is not lowered as CEL list, string, or map-key operations.
