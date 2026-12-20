# @cel-script/analyzer

## 0.3.0

### Minor Changes

- 5bfc86a: Rename packages and move publishing from GitHub Packages to npmjs.com. `@mike-north/celscript-core` is now `cel-script`, and every other `@mike-north/celscript-<name>` package is now `@cel-script/<name>`. Update imports (`import { expr } from "cel-script"`), dependencies, and the `@cel-script/ts-plugin` entry in `tsconfig.json`, and drop the `@mike-north:registry=https://npm.pkg.github.com` line from `.npmrc`. The compiler now recognizes `cel-script` as the marker module. Releases are published with npm trusted publishing and carry provenance attestations.

### Patch Changes

- Updated dependencies [5bfc86a]
  - @cel-script/compiler@0.5.0

## 0.2.1

### Patch Changes

- Updated dependencies [46bdbb2]
  - @mike-north/celscript-compiler@0.4.0

## 0.2.0

### Minor Changes

- fd70f7d: Decision trees now extract through zero-arg IIFE bodies ending in a `switch`, and IIFE-body `const` declarations support destructuring.

  `(() => { switch (x) { … } })()` is the JavaScript-native spelling of a statement in expression position, and the playground's examples are moving to it. The analyzer's IIFE path previously required a trailing `return` and identifier-only consts; it now supports exactly what zone block bodies support — leading consts (including destructuring, with the same context-alias and per-name expansion rules) and a trailing `return` or `switch`.

### Patch Changes

- Updated dependencies [d52cc99]
- Updated dependencies [463db86]
- Updated dependencies [20eaa4b]
- Updated dependencies [b1f0d01]
- Updated dependencies [70a5b40]
- Updated dependencies [492159c]
  - @mike-north/celscript-compiler@0.3.0

## 0.1.0

### Minor Changes

- 11193e8: The decision-tree analyzer now sees through destructuring `const` declarations.

  Previously any zone whose block body opened with a destructuring declaration returned `zoneCount: 0` — which meant the playground's decision-tree pane never rendered for typed snippets, because the demo synthesizes `const { … } = ctx;` into every zone with a Context type. A context destructure is now treated as transparent aliasing (no binding nodes; renames and defaults still render), and destructures from other receivers expand into per-name binding scopes (`role = user.role`, `first = items[0]`, `r = user.role ?? "guest"`). Rest, nested, and computed-key patterns still return no tree, mirroring the compiler's destructuring limits.

### Patch Changes

- a3b5fc3: Add per-package READMEs (purpose, install, minimal real usage examples derived from each package's exports and tests, links to the root README and spec). These ship in the published tarballs.
- Updated dependencies [1c9dbb9]
- Updated dependencies [dcbf158]
- Updated dependencies [604e02b]
- Updated dependencies [74694e1]
- Updated dependencies [50dcecf]
- Updated dependencies [642eaac]
- Updated dependencies [e25266c]
- Updated dependencies [d8e407f]
- Updated dependencies [db7da1c]
- Updated dependencies [50f1598]
- Updated dependencies [9f50b35]
- Updated dependencies [75891b5]
- Updated dependencies [e597cc6]
- Updated dependencies [c87ffb2]
- Updated dependencies [e597cc6]
- Updated dependencies [adbd4d6]
- Updated dependencies [dd6233a]
- Updated dependencies [80249e3]
- Updated dependencies [70097b2]
- Updated dependencies [a2d1a23]
- Updated dependencies [7b2c839]
- Updated dependencies [a3b5fc3]
- Updated dependencies [c4f957d]
- Updated dependencies [8a247dc]
- Updated dependencies [49cff04]
- Updated dependencies [88df682]
- Updated dependencies [fcff750]
- Updated dependencies [f60309d]
- Updated dependencies [c2c237f]
- Updated dependencies [5615494]
- Updated dependencies [2a0de5a]
- Updated dependencies [7cf8a27]
- Updated dependencies [1268ccf]
- Updated dependencies [d594be3]
- Updated dependencies [6b946c2]
- Updated dependencies [7688f73]
- Updated dependencies [1999564]
- Updated dependencies [649e51e]
- Updated dependencies [b435e49]
- Updated dependencies [e597cc6]
- Updated dependencies [7360751]
- Updated dependencies [41b1542]
- Updated dependencies [9263288]
- Updated dependencies [cb17d4c]
- Updated dependencies [318c956]
- Updated dependencies [dd124f1]
- Updated dependencies [5e63124]
- Updated dependencies [a580dcf]
- Updated dependencies [1311704]
- Updated dependencies [d2b00f4]
- Updated dependencies [83f2fa0]
- Updated dependencies [f730637]
- Updated dependencies [bfa1e88]
- Updated dependencies [ff0606a]
- Updated dependencies [57a9998]
- Updated dependencies [6e3bcfb]
- Updated dependencies [d93d805]
- Updated dependencies [db43f93]
- Updated dependencies [e597cc6]
- Updated dependencies [6ae786d]
- Updated dependencies [16cae8a]
- Updated dependencies [6bd8528]
- Updated dependencies [961a47d]
- Updated dependencies [e830bb5]
- Updated dependencies [fcb40c6]
  - @mike-north/celscript-compiler@0.2.0

## 0.0.1

### Patch Changes

- Updated dependencies [a2436c6]
- Updated dependencies [483f833]
- Updated dependencies [b458f59]
- Updated dependencies [c167f38]
- Updated dependencies [9594e73]
- Updated dependencies [346716c]
- Updated dependencies [2ab0a12]
- Updated dependencies [c881fbb]
  - @mike-north/celscript-compiler@0.1.0
