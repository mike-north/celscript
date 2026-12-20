---
"cel-script": minor
"@cel-script/compiler": minor
"@cel-script/analyzer": minor
"@cel-script/eslint-plugin": minor
"@cel-script/ts-plugin": minor
"@cel-script/explain": minor
"@cel-script/chip-ast": minor
"@cel-script/cel-eval-wasm": minor
---

Rename packages and move publishing from GitHub Packages to npmjs.com. `@mike-north/celscript-core` is now `cel-script`, and every other `@mike-north/celscript-<name>` package is now `@cel-script/<name>`. Update imports (`import { expr } from "cel-script"`), dependencies, and the `@cel-script/ts-plugin` entry in `tsconfig.json`, and drop the `@mike-north:registry=https://npm.pkg.github.com` line from `.npmrc`. The compiler now recognizes `cel-script` as the marker module. Releases are published with npm trusted publishing and carry provenance attestations.
