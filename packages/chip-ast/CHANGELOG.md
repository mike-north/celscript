# @cel-script/chip-ast

## 0.1.0

### Minor Changes

- 5bfc86a: Rename packages and move publishing from GitHub Packages to npmjs.com. `@mike-north/celscript-core` is now `cel-script`, and every other `@mike-north/celscript-<name>` package is now `@cel-script/<name>`. Update imports (`import { expr } from "cel-script"`), dependencies, and the `@cel-script/ts-plugin` entry in `tsconfig.json`, and drop the `@mike-north:registry=https://npm.pkg.github.com` line from `.npmrc`. The compiler now recognizes `cel-script` as the marker module. Releases are published with npm trusted publishing and carry provenance attestations.

## 0.0.1

### Patch Changes

- a3b5fc3: Add per-package READMEs (purpose, install, minimal real usage examples derived from each package's exports and tests, links to the root README and spec). These ship in the published tarballs.
