---
"@mike-north/celscript-compiler": minor
---

Guard optional record fields at comparison and coalesce sites so omitted fields remain distinct from explicit null. Bare optional reads and optional top-level context fields, including root-destructured fields, now reject instead of emitting CEL that can fail on an absent value. Migrate top-level optional fields into a required record, or supply a defined `T | null` value before evaluation; use a comparison or `??` fallback for nested optional reads.
