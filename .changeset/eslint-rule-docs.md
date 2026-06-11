---
"@mike-north/celscript-eslint-plugin": patch
---

Rule documentation now exists and `meta.docs.url` points at the real repository.

Each rule's `meta.docs.url` linked to `github.com/celscript/celscript`, an organization that doesn't exist, so "learn more" links from editors returned 404s. The URLs now point at `github.com/mike-north/celscript`, and the linked rule docs (`docs/rules/*.md`) are written: rule details, correct/incorrect examples taken from the rule tests, autofix behavior, and when-not-to-use guidance for all four rules.
