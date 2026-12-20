# @cel-script/eslint-plugin

## 0.2.0

### Minor Changes

- 5bfc86a: Rename packages and move publishing from GitHub Packages to npmjs.com. `@mike-north/celscript-core` is now `cel-script`, and every other `@mike-north/celscript-<name>` package is now `@cel-script/<name>`. Update imports (`import { expr } from "cel-script"`), dependencies, and the `@cel-script/ts-plugin` entry in `tsconfig.json`, and drop the `@mike-north:registry=https://npm.pkg.github.com` line from `.npmrc`. The compiler now recognizes `cel-script` as the marker module. Releases are published with npm trusted publishing and carry provenance attestations.

### Patch Changes

- Updated dependencies [5bfc86a]
  - @cel-script/compiler@0.5.0

## 0.1.2

### Patch Changes

- Updated dependencies [46bdbb2]
  - @mike-north/celscript-compiler@0.4.0

## 0.1.1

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

- 6335df8: Add the `celscript/no-loose-equality` rule. Inside a celscript zone it flags `==` / `!=` (which the compiler rejects as `CEL002 LOOSE_EQUALITY`) and provides an auto-fix that rewrites them to `===` / `!==`. The fix is faithful within a zone: celscript lowers `===` / `!==` to CEL `==` / `!=`, and CEL has no `undefined`, so even the `x == null` idiom collapses to the same CEL `== null` once lowered. Where `===` is _also_ rejected for a more specific reason (a statically disjoint type mismatch, or a strict `null` comparison on an optional chain), applying the fix surfaces that more precise diagnostic. The rule does not fire outside zones — ESLint core's `eqeqeq` covers the general case. Enabled in the `recommended` config.

### Patch Changes

- db7da1c: Link the inherent JavaScript↔CEL divergences to author-facing docs. Diagnostics for the permanent, no-future-unlock divergences — loose equality, reference-vs-structural equality (`===`/`!==`/`.includes` on objects/arrays/maps), statically disjoint equality, non-string map keys, `in` over arrays, and the runtime-only operators (`typeof`/`instanceof`/`delete`/`void`/`new`) — now carry an optional `helpUri` (exposed via the new `DIVERGENCE_DOCS` export) pointing at a new `docs/js-cel-divergences.md` guide that explains why each diverges and what to write instead. The ESLint `valid-cel-expression` rule and the TS server plugin append that link to the surfaced message, so an author's editor squiggle links straight to the explanation. `Diagnostic` gains an optional `helpUri` field; this is additive and backward-compatible.
- a3b5fc3: Rule documentation now exists and `meta.docs.url` points at the real repository.

  Each rule's `meta.docs.url` linked to `github.com/celscript/celscript`, an organization that doesn't exist, so "learn more" links from editors returned 404s. The URLs now point at `github.com/mike-north/celscript`, and the linked rule docs (`docs/rules/*.md`) are written: rule details, correct/incorrect examples taken from the rule tests, autofix behavior, and when-not-to-use guidance for all four rules.

- 70097b2: Numeric `int`/`double` discipline: every TypeScript `number` now lowers to a CEL `double`, so arithmetic is double-domain and bit-identical to JavaScript — `1 / 2` is `0.5` (was `0`). Integer literals emit as doubles except where consumed in place by a comparison/equality/bitwise operator or required to be an integer (list index, `int()`/`uint()` argument, string-method integer arguments). `int(x)` / `uint(x)` now round `HALF_UP` (`int(math.round(x))`) instead of truncating; `%` requires statically integer operands (CEL has no `double` modulo); and a dynamic list index must be wrapped in `int(...)`. New ESLint rule `no-unsafe-int-coercion` flags `int(...)` / `uint(...)` of an out-of-range integer literal. Configurable rounding modes are tracked in #106.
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
