---
"@mike-north/celscript-compiler": minor
---

Guard optional record fields at comparison and coalesce sites so omitted fields remain distinct from explicit null. Guards now cover every optional step in a fused chain, including non-trivial receivers and keys that require CEL membership syntax. Bare optional reads and destructuring of optional keys at any depth now reject instead of emitting CEL that can fail on an absent value. Migrate top-level optional fields into a required record, or supply a defined `T | null` value before evaluation; use a comparison or `??` fallback for nested optional reads.
