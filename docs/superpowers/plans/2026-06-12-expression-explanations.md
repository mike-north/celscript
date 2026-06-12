# Expression Explanations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new package `@mike-north/celscript-explain` that renders a deterministic, template-based, human-readable explanation of a celscript zone, plus an "Explanation" pane in the demo app.

**Architecture:** Standalone explain pass (approach A) over the zone's TS AST, reusing the compiler's `ts.Program`/`TypeChecker` and its type-dispatch recognizers (newly exported). Two-level clause/phrase grammar; outline render-tree is the artifact, sentence collapse is a policy. Unknown constructs bail out explicitly (opaque clause / code phrase) — never heuristic prose.

**Tech Stack:** TypeScript 5.7, pnpm + turbo monorepo, tsup (esm+cjs, dts), **vitest** for runtime tests, **tsd** for the public type surface, Next.js demo app.

**Authoritative spec:** `docs/superpowers/specs/2026-06-12-expression-explanations-design.md` (approved — do not re-litigate). Normative lowering catalog: `spec/20-lowering.md`.

**Deviations from spec wording (approved by supervising session):**
- The spec says "Unit (jest)". The monorepo uses **vitest exclusively** (analyzer, compiler, demo); per the repo owner's standing rule ("match the established framework"), all runtime tests use vitest. tsd is used for the type surface as specified.
- "api-extractor" in the task brief maps to the repo's actual convention: tsup `dts: true` (no package in this repo uses api-extractor).

**Non-negotiable invariants (reviewers must reject violations):**
1. Never wrong, possibly silent: every construct is template-explained or explicitly bailed. No heuristic prose for unrecognized shapes. The walker must **never throw** on arbitrary supported-or-unsupported input.
2. Every simplification carries a marker in the tree (`simplified` array on the node + aggregated in `ExplanationResult.markers`).
3. Zero added cost on the compile path: no changes to what `compile()` does; explanation reuses `ts.Program`/`TypeChecker` and is opt-in.
4. Expected test renderings are **hand-written against the spec** — no snapshots, no capturing program output as expectations. Every expected string cites the lowering row / design-spec line it encodes.
5. Negative tests for bail paths (unknown constructs ⇒ opaque/code, with `reason`).

---

## File structure (end state)

```
packages/compiler/src/recognizers.ts        (NEW: moved type-dispatch predicates, exported)
packages/compiler/src/program.ts            (NEW: createZoneProgram — wraps existing buildProgram)
packages/compiler/src/index.ts              (MODIFIED: export recognizers, extractZones, CelZone, createZoneProgram)
packages/compiler/src/visit.ts              (MODIFIED: imports predicates from recognizers.ts; no behavior change)

packages/explain/package.json
packages/explain/tsconfig.json
packages/explain/tsup.config.ts
packages/explain/vitest.config.ts
packages/explain/README.md
packages/explain/src/index.ts               (public entrypoint)
packages/explain/src/types.ts               (data model: clause/phrase unions, markers, result)
packages/explain/src/walker.ts              (explainZone/explainSource, dispatch, connectives, bail-outs)
packages/explain/src/templates/comparison.ts
packages/explain/src/templates/membership.ts
packages/explain/src/templates/predicate.ts (predicate + booleanField)
packages/explain/src/templates/quantifier.ts
packages/explain/src/templates/binding.ts   (whereBinding + fallback/nullish phrases)
packages/explain/src/phrases.ts             (phrase builder: path/literal/literalList/count/code)
packages/explain/src/render/render-tree.ts  (RenderBlock/InlineRun types)
packages/explain/src/render/outline.ts      (renderOutline)
packages/explain/src/render/sentence.ts     (renderSentence)
packages/explain/src/conformance/constructs.ts        (lowering-row registry)
packages/explain/src/conformance/intentional-bails.ts (INTENTIONAL_BAILS)
packages/explain/src/conformance/conformance.test.ts
packages/explain/src/integration.test.ts    (examples/policies sweep)
packages/explain/test-d/index.test-d.ts     (tsd)

apps/demo/components/explanation.tsx        (NEW pane)
apps/demo/components/explanation.test.tsx
apps/demo/app/playground.tsx                (MODIFIED: wire pane)
```

**Dependency graph (honest):**
- Task 1 (compiler exports) ∥ Task 2 (scaffold) — independent, parallel.
- Task 3 (data model + tsd) needs Task 2.
- Task 4 (walker core) needs Tasks 1 + 3.
- Tasks 5a–5e (templates) need Task 4; **parallel with each other** (each owns its own `src/templates/*.ts` file; walker dispatch table is the only shared edit — each task adds its own dispatch lines, conflicts resolved by integrator).
- Task 6 (renderers) needs Task 3 only (renders hand-constructed trees) — **parallel with Task 5**.
- Task 7 (conformance + integration) needs all of 5 + 6.
- Task 8 (demo pane) needs 4 + 6 (and 7 green before acceptance).

---

## Task 1: Export compiler recognizers + zone/program machinery

**Files:**
- Create: `packages/compiler/src/recognizers.ts`
- Create: `packages/compiler/src/program.ts`
- Modify: `packages/compiler/src/visit.ts` (delete moved functions, import from recognizers)
- Modify: `packages/compiler/src/index.ts`
- Test: `packages/compiler/src/recognizers.test.ts`

This is a **move-and-export refactor with zero behavior change**, plus one new function. The emitter's type-dispatch predicates become the shared "recognizers" consumed by both the emitter and the explain walker, so classification cannot drift (design spec "Drift control" layer 3).

- [ ] **Step 1: Write the failing test** — `packages/compiler/src/recognizers.test.ts`:

```typescript
/**
 * Shared recognizer predicates — the type-dispatch decisions the emitter
 * uses (spec/20-lowering.md § 20.4 .includes dispatch, § 20.3 Object.keys,
 * § Time and bytes). Exported so the explain walker classifies receivers
 * identically to the emitter.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  createZoneProgram,
  isAssignableToString,
  isBrandedType,
  isOpaqueType,
  typeHasKnownListSemantics,
  typeHasObjectKeysReceiverSemantics,
} from "./index.js";

function zoneWith(contextType: string, body: string) {
  const src = `import { expr } from "@mike-north/celscript-core";\ntype Context = ${contextType};\nexport default expr<Context>((ctx) => ${body});`;
  const zp = createZoneProgram(src);
  if (zp.zones.length !== 1) throw new Error("expected one zone");
  return zp;
}

/** Finds the first PropertyAccess/Call receiver expression matching text. */
function findExpr(zp: ReturnType<typeof zoneWith>, text: string): ts.Expression {
  let found: ts.Expression | undefined;
  const visit = (n: ts.Node): void => {
    if (!found && ts.isExpressionNode?.(n) !== false && n.getText() === text) {
      found = n as ts.Expression;
    }
    n.forEachChild(visit);
  };
  visit(zp.sourceFile);
  if (!found) throw new Error(`expression not found: ${text}`);
  return found;
}

describe("recognizers (public)", () => {
  it("classifies a string receiver as string, not list (drives .includes → contains)", () => {
    const zp = zoneWith(`{ name: string }`, `ctx.name.includes("a")`);
    const recv = findExpr(zp, "ctx.name");
    expect(isAssignableToString(zp.checker.getTypeAtLocation(recv))).toBe(true);
    expect(typeHasKnownListSemantics(zp.checker, recv)).toBe(false);
  });

  it("classifies an array receiver as list (drives .includes → `in`)", () => {
    const zp = zoneWith(`{ roles: readonly string[] }`, `ctx.roles.includes("a")`);
    const recv = findExpr(zp, "ctx.roles");
    expect(typeHasKnownListSemantics(zp.checker, recv)).toBe(true);
    expect(isAssignableToString(zp.checker.getTypeAtLocation(recv))).toBe(false);
  });

  it("classifies a map receiver for Object.keys lifts", () => {
    const zp = zoneWith(
      `{ flags: Record<string, boolean> }`,
      `Object.keys(ctx.flags).includes("x")`
    );
    const recv = findExpr(zp, "ctx.flags");
    expect(typeHasObjectKeysReceiverSemantics(zp.checker, recv)).toBe(true);
  });

  it("rejects opaque types and recognizes branded Timestamp", () => {
    const zp = zoneWith(
      `{ when: import("@mike-north/celscript-core").Timestamp; x: unknown }`,
      `ctx.when < ctx.when`
    );
    const recv = findExpr(zp, "ctx.when");
    expect(isBrandedType(zp.checker.getTypeAtLocation(recv), "Timestamp")).toBe(true);
    const x = findExpr(zp, "ctx.x" /* appears in type only — see note */);
    void x;
  });
});
```

Note for the implementer: if `ctx.x` doesn't appear in the body, drop that lookup and instead assert `isOpaqueType` directly on `zp.checker.getAnyType?.() ?? …` — simplest correct form: add `ctx.x === ctx.x` to a body with `x: unknown` and assert `isOpaqueType(checker.getTypeAtLocation(findExpr(zp,"ctx.x")))` is `true`. Adjust the helper as needed; keep assertions spec-anchored, not implementation-derived. (If `ts.isExpressionNode` is not public API, match on `n.getText() === text && ts.isPropertyAccessExpression(n)` instead.)

- [ ] **Step 2: Run test to verify it fails** — `pnpm --filter @mike-north/celscript-compiler test` → FAIL (`createZoneProgram` / recognizers not exported).

- [ ] **Step 3: Create `src/recognizers.ts`** — *move* (not copy) these functions out of `packages/compiler/src/visit.ts`, adding `export` and TSDoc citing their lowering rows. Move the full transitive closure of private helpers they need:
  - `isOpaqueType(t: ts.Type): boolean`
  - `isAssignableToString(t: ts.Type): boolean`
  - `isArrayLikeReceiverType(checker, t): boolean`
  - `typeHasKnownListSemantics(checker, expr)` + `typeHasKnownListSemanticsType` (visit.ts ~7336, ~7422)
  - `typeHasKnownStringValueSemantics(checker, expr)` + its `…Type` helper (~6917)
  - `typeHasObjectKeysReceiverSemantics(checker, expr)` + its `…Type` helper (~6861)
  - `typeHasStringLengthSemantics(checker, expr)` + its `…Type` helper (~8004ff)
  - `isBrandedType(t, brandName)` + `declarationsAreFromCelscriptCore` (~1866ff)
  - `typeAllowsBooleanCondition(checker, expr)` + its `…Type` helper (~5739)
  - Constants: `OBJECT_KEYS_RECEIVER_METHODS`, `TIMESTAMP_ACCESSOR_MAP`, `DURATION_ACCESSOR_MAP`

  Then in `visit.ts`: `import { … } from "./recognizers.js";` and delete the moved definitions. **No edits to function bodies.**

- [ ] **Step 4: Create `src/program.ts`**:

```typescript
import ts from "typescript";
import { extractZones, type CelZone } from "./extract.js";
// move/rename nothing in compile.ts; import its private buildProgram by
// exporting it from compile.ts as `buildProgram` (keep the function where it is).

export interface ZoneProgramOptions {
  readonly fileName?: string;
  readonly host?: "auto" | "node" | "browser";
  readonly additionalFiles?: Readonly<Record<string, string>>;
}

export interface ZoneProgram {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly sourceFile: ts.SourceFile;
  readonly zones: readonly CelZone[];
}

/**
 * Builds the same in-memory ts.Program the compiler uses (same host
 * machinery, same ambient dts) and extracts zones — without compiling.
 * Used by tooling (e.g. @mike-north/celscript-explain) that needs the
 * checker but not CEL output. Does not change the compile path.
 */
export function createZoneProgram(
  source: string,
  options: ZoneProgramOptions = {}
): ZoneProgram {
  const fileName = options.fileName ?? "zone.ts";
  const program = buildProgram(source, fileName, options.host ?? "auto", options.additionalFiles);
  const sourceFile = program.getSourceFile(fileName);
  if (!sourceFile) throw new Error(`source file not found: ${fileName}`);
  return {
    program,
    checker: program.getTypeChecker(),
    sourceFile,
    zones: extractZones(sourceFile),
  };
}
```

  (Match `buildProgram`'s actual signature in `compile.ts` ~470 — add `export` to it; verify the default fileName `compile()` uses and reuse the same default.)

- [ ] **Step 5: Export from `src/index.ts`** — append:

```typescript
export { extractZones } from "./extract.js";
export type { CelZone } from "./extract.js";
export { createZoneProgram } from "./program.js";
export type { ZoneProgram, ZoneProgramOptions } from "./program.js";
export {
  isAssignableToString,
  isBrandedType,
  isOpaqueType,
  isArrayLikeReceiverType,
  typeHasKnownListSemantics,
  typeHasKnownStringValueSemantics,
  typeHasObjectKeysReceiverSemantics,
  typeHasStringLengthSemantics,
  typeAllowsBooleanCondition,
} from "./recognizers.js";
```

- [ ] **Step 6: Run the full compiler suite** — `pnpm --filter @mike-north/celscript-compiler test` → ALL PASS (refactor is behavior-preserving) including the new recognizers.test.ts. Also `pnpm --filter @mike-north/celscript-compiler lint typecheck build`.

- [ ] **Step 7: Commit** — `refactor(compiler): export shared type-dispatch recognizers and zone program builder`

---

## Task 2: Scaffold packages/explain

**Files:** Create `packages/explain/{package.json,tsconfig.json,tsup.config.ts,vitest.config.ts,README.md,src/index.ts}`; Modify root `package.json` (add `tsd` devDependency).

Follow `packages/analyzer` conventions exactly (verified: tsup esm+cjs+dts, vitest, no package-local eslint, root-hoisted dev tooling).

- [ ] **Step 1: `packages/explain/package.json`**:

```json
{
  "name": "@mike-north/celscript-explain",
  "version": "0.1.0",
  "description": "Deterministic, template-based human-readable explanations of celscript zones",
  "license": "MIT",
  "author": "Mike North <michael.l.north@gmail.com>",
  "homepage": "https://github.com/mike-north/celscript#readme",
  "bugs": "https://github.com/mike-north/celscript/issues",
  "repository": {
    "type": "git",
    "url": "git+https://github.com/mike-north/celscript.git",
    "directory": "packages/explain"
  },
  "publishConfig": {
    "registry": "https://npm.pkg.github.com",
    "access": "restricted"
  },
  "type": "module",
  "main": "./dist/index.cjs",
  "module": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js",
      "require": "./dist/index.cjs"
    }
  },
  "files": ["dist"],
  "scripts": {
    "build": "tsup",
    "dev": "tsup --watch src",
    "test": "vitest run && tsd",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit --skipLibCheck",
    "lint": "eslint src",
    "clean": "rimraf dist .turbo *.tsbuildinfo"
  },
  "tsd": {
    "directory": "test-d"
  },
  "dependencies": {
    "@mike-north/celscript-compiler": "workspace:*",
    "typescript": "^5.7.2"
  }
}
```

- [ ] **Step 2: `tsconfig.json`** (identical pattern to analyzer):

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src" },
  "include": ["src/**/*"],
  "exclude": ["dist", "node_modules"]
}
```

- [ ] **Step 3: `tsup.config.ts`**:

```typescript
import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "es2022",
  external: ["typescript", "@mike-north/celscript-compiler"],
});
```

- [ ] **Step 4: `vitest.config.ts`**:

```typescript
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["src/**/*.test.ts"] },
});
```

- [ ] **Step 5: placeholder `src/index.ts`** — `export {};` (replaced in Task 3). `README.md`: one paragraph (package purpose, link to design spec path), example usage block copying the design spec's `user.role` strawman.

- [ ] **Step 6: Add `"tsd": "^0.31.2"` to ROOT `package.json` devDependencies**; run `pnpm install`. Note: tsd runs against `src/index.ts` types via the package `types` field after build; configure `test-d/` with an empty placeholder `test-d/index.test-d.ts` containing `export {};` so `tsd` exits 0 until Task 3.

- [ ] **Step 7: Verify** — `pnpm install && pnpm --filter @mike-north/celscript-explain build test lint typecheck` → all pass (empty surface).

- [ ] **Step 8: Commit** — `feat(explain): scaffold @mike-north/celscript-explain package`

---

## Task 3: Data model (the contract — review hardest)

**Files:** Create `packages/explain/src/types.ts`; Replace `src/index.ts`; Create `test-d/index.test-d.ts`.

This is the public contract. Every later task conforms to it. Design source: spec §"Architecture: the two-level grammar" + "Node metadata".

- [ ] **Step 1: Write `src/types.ts`** (complete — this is normative for all later tasks):

```typescript
/**
 * Data model for celscript expression explanations.
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 */

/** Character-offset range into the zone's source file (enables hover-highlight, v2). */
export interface TsRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Every simplification the prose makes is recorded here; renderers decide
 * whether to surface markers, the tree never omits them.
 */
export type SimplificationMarker =
  /** `a?.b ?? d`'s two distinct nullish seams glossed as one "if not set". */
  | "fallback-collapsed"
  /** `.every` is true on an empty list; prose doesn't say so. */
  | "vacuously-true-when-empty"
  /** `int()` rounds HALF_UP; prose says "as a whole number" or elides. */
  | "rounding"
  /** comparison/length relied on a string-domain assumption. */
  | "string-domain-assumed";

interface NodeBase {
  readonly tsRange: TsRange;
  readonly simplified: readonly SimplificationMarker[];
  /** Template registry id, e.g. "comparison.ge", "membership.literal-list". */
  readonly templateId: string;
}

// ---------- Phrases (value-valued; render as noun phrases) ----------

export interface PathPhrase extends NodeBase {
  readonly kind: "path";
  /** Context-param-stripped dotted path, e.g. "user.role". */
  readonly path: string;
  /** Reserved for TSDoc display names (v2). Always undefined in v1. */
  readonly displayName?: string;
}

export interface LiteralPhrase extends NodeBase {
  readonly kind: "literal";
  readonly value: string | number | boolean | null;
}

export interface LiteralListPhrase extends NodeBase {
  readonly kind: "literalList";
  readonly items: readonly LiteralPhrase[];
}

/** From `??` / `?.` seam fusion. ALWAYS carries "fallback-collapsed". */
export interface FallbackPhrase extends NodeBase {
  readonly kind: "fallback";
  readonly primary: PhraseNode;
  readonly fallback: PhraseNode;
}

/** `.length` / `Object.keys(M).length` → "the number of items in ⟨of⟩". */
export interface CountPhrase extends NodeBase {
  readonly kind: "count";
  readonly of: PhraseNode;
}

/** The quantifier's bound variable. v1: simple substitution only. */
export interface ItemRefPhrase extends NodeBase {
  readonly kind: "itemRef";
  /** The TS binding name, e.g. "r" in `.some((r) => …)`. */
  readonly name: string;
}

/** Phrase-level bail-out: render the TS source as inline code. */
export interface CodePhrase extends NodeBase {
  readonly kind: "code";
  readonly source: string;
  readonly reason: string;
}

export type PhraseNode =
  | PathPhrase
  | LiteralPhrase
  | LiteralListPhrase
  | FallbackPhrase
  | CountPhrase
  | ItemRefPhrase
  | CodePhrase;

// ---------- Clauses (boolean-valued; render as sentences) ----------

export interface AllOfClause extends NodeBase {
  readonly kind: "allOf";
  readonly children: readonly ClauseNode[]; // n-ary, flattened && chains
}

export interface AnyOfClause extends NodeBase {
  readonly kind: "anyOf";
  readonly children: readonly ClauseNode[]; // n-ary, flattened || chains
}

/** `!` over a COMPOUND child only — leaf negation uses the leaf's `negated`. */
export interface NotClause extends NodeBase {
  readonly kind: "not";
  readonly child: ClauseNode;
}

export interface IfThenElseClause extends NodeBase {
  readonly kind: "ifThenElse";
  readonly condition: ClauseNode;
  readonly whenTrue: ClauseNode;
  readonly whenFalse: ClauseNode;
}

export type ComparisonOp = "eq" | "neq" | "lt" | "le" | "gt" | "ge";

export interface ComparisonClause extends NodeBase {
  readonly kind: "comparison";
  readonly op: ComparisonOp;
  readonly left: PhraseNode;
  readonly right: PhraseNode;
  /** "default" | "count" (lhs is CountPhrase: "has at least N items") | "time" (is before/after). */
  readonly flavor: "default" | "count" | "time";
  readonly negated: boolean;
}

export interface MembershipClause extends NodeBase {
  readonly kind: "membership";
  readonly variant:
    | "literal-list"   // ["a","b"].includes(x) → "is either …"
    | "dynamic-list"   // arr.includes(x) / x in arr → "is one of the values in ⟨arr⟩"
    | "string-contains" // s.includes(p) → "contains"
    | "has-field";     // 'k' in obj / has() lift / Object.keys(M).includes(k)
  readonly subject: PhraseNode;   // the tested value (or the map, for has-field)
  readonly object: PhraseNode;    // the list / string / key
  readonly negated: boolean;
}

export interface PredicateClause extends NodeBase {
  readonly kind: "predicate";
  readonly variant:
    | "starts-with" | "ends-with" | "contains" | "matches"
    | "is-list"      // Array.isArray
    | "is-text"      // typeof === "string"
    | "is-number"    // typeof === "number"
    | "is-boolean";  // typeof === "boolean"
  readonly subject: PhraseNode;
  /** Argument phrase; undefined for is-list / is-text / is-number / is-boolean. */
  readonly argument?: PhraseNode;
  readonly negated: boolean;
}

export interface BooleanFieldClause extends NodeBase {
  readonly kind: "booleanField";
  readonly field: PathPhrase;
  readonly negated: boolean; // "is true" / "is false"
}

export interface QuantifierClause extends NodeBase {
  readonly kind: "quantifier";
  readonly mode: "some" | "every"; // .some/.every, for-of lift, Object.keys forms
  readonly list: PhraseNode;
  /** TS binding name the body's ItemRefPhrases refer to. */
  readonly itemName: string;
  readonly body: ClauseNode;
  readonly negated: boolean;
}

export interface WhereBinding {
  readonly name: string;
  readonly value: PhraseNode;
  readonly tsRange: TsRange;
}

/** const-decl chains, IIFE lifts, destructuring binds. */
export interface WhereBindingClause extends NodeBase {
  readonly kind: "whereBinding";
  readonly bindings: readonly WhereBinding[];
  readonly body: ClauseNode;
}

/** Clause-level bail-out. Carries the raw source + reason. Never wrong. */
export interface OpaqueClause extends NodeBase {
  readonly kind: "opaque";
  readonly source: string;
  readonly reason: string;
}

export type ClauseNode =
  | AllOfClause
  | AnyOfClause
  | NotClause
  | IfThenElseClause
  | ComparisonClause
  | MembershipClause
  | PredicateClause
  | BooleanFieldClause
  | QuantifierClause
  | WhereBindingClause
  | OpaqueClause;

export type ExplanationNode = ClauseNode | PhraseNode;

// ---------- Result ----------

export interface ExplanationCoverage {
  readonly clauses: number;        // total clause nodes
  readonly opaqueClauses: number;  // kind === "opaque"
  readonly codePhrases: number;    // kind === "code"
}

export interface ExplanationResult {
  readonly root: ClauseNode;
  readonly coverage: ExplanationCoverage;
  /** Union of all markers in the tree (deduped). */
  readonly markers: readonly SimplificationMarker[];
}

export interface ExplainOptions {
  /** explainSource only: synthetic filename / host / extra in-memory files. */
  readonly fileName?: string;
  readonly host?: "auto" | "node" | "browser";
  readonly additionalFiles?: Readonly<Record<string, string>>;
}
```

- [ ] **Step 2: `src/index.ts`** — export every type above (type-only exports), plus (commented-out until Task 4 lands, then enabled there) the function exports. For now:

```typescript
export type {
  TsRange, SimplificationMarker,
  PathPhrase, LiteralPhrase, LiteralListPhrase, FallbackPhrase,
  CountPhrase, ItemRefPhrase, CodePhrase, PhraseNode,
  AllOfClause, AnyOfClause, NotClause, IfThenElseClause,
  ComparisonOp, ComparisonClause, MembershipClause, PredicateClause,
  BooleanFieldClause, QuantifierClause, WhereBinding, WhereBindingClause,
  OpaqueClause, ClauseNode, ExplanationNode,
  ExplanationCoverage, ExplanationResult, ExplainOptions,
} from "./types.js";
```

- [ ] **Step 3: tsd coverage** — `test-d/index.test-d.ts` (positive + negative + edge per the repo testing rules):

```typescript
import { expectAssignable, expectNotAssignable, expectType } from "tsd";
import type {
  ClauseNode, ComparisonClause, ExplanationResult, OpaqueClause,
  PhraseNode, SimplificationMarker,
} from "../dist/index.js";

// positive: a well-formed comparison clause is a ClauseNode
declare const cmp: ComparisonClause;
expectAssignable<ClauseNode>(cmp);
expectType<"comparison">(cmp.kind);

// discriminated-union narrowing works
declare const clause: ClauseNode;
if (clause.kind === "opaque") {
  expectType<string>(clause.reason);
  expectType<OpaqueClause>(clause);
}

// negative: a phrase is NOT a clause and vice versa
declare const phrase: PhraseNode;
expectNotAssignable<ClauseNode>(phrase);
expectNotAssignable<PhraseNode>(clause);

// negative: arbitrary strings are not markers
expectNotAssignable<SimplificationMarker>("made-up-marker" as const);
expectAssignable<SimplificationMarker>("fallback-collapsed" as const);

// result invariants
declare const result: ExplanationResult;
expectType<ClauseNode>(result.root);
expectType<number>(result.coverage.opaqueClauses);

// readonly: tree is immutable
// @ts-expect-error — nodes are deeply readonly
cmp.negated = true;
```

  (tsd runs against `dist` — ensure `build` precedes `test` locally; turbo's `test` already depends on `^build`, and `vitest run && tsd` within the package needs a built dist: change the script to `"test": "tsup && vitest run && tsd"`? **No** — keep build out of test; instead point tsd at source: set `"tsd": { "directory": "test-d", "compilerOptions": {} }` and import from `"../src/index.js"` in the test-d file. Use the src import; it avoids the build coupling.)

- [ ] **Step 4: Run** — `pnpm --filter @mike-north/celscript-explain test` → vitest green (no runtime tests yet), tsd green. `typecheck`, `lint`, `build` green.

- [ ] **Step 5: Commit** — `feat(explain): explanation data model (clause/phrase grammar, markers, result)`

---

## Task 4: Walker core — explainZone/explainSource, connectives, bail-outs

**Files:** Create `src/walker.ts`, `src/phrases.ts`; Modify `src/index.ts`; Test `src/walker.test.ts`.

**Behavioral contract (normative):**
- `explainZone(zone: CelZone, checker: ts.TypeChecker, options?: ExplainOptions): ExplanationResult`
- `explainSource(source: string, options?: ExplainOptions): ExplanationResult[]` — uses `createZoneProgram` from the compiler (Task 1), one result per zone.
- The walker dispatches the zone body in **clause position**. Dispatch table (this task implements only the rows marked ✅; everything else falls to the final row):
  - ✅ `X && Y` (nested chains) → `allOf` with **flattened** n-ary children (`a && b && c` → one allOf with 3 children, left-to-right source order)
  - ✅ `X || Y` → `anyOf`, same flattening
  - ✅ `!X` where X dispatches to a **leaf** clause (comparison/membership/predicate/booleanField/quantifier) → that leaf with `negated: true`; double negation `!!X` → X unmodified
  - ✅ `!X` where X dispatches to a **compound** (allOf/anyOf/ifThenElse/whereBinding) → `NotClause`
  - ✅ `X ? Y : Z` → `ifThenElse` (condition + both branches in clause position)
  - ✅ parenthesized expressions → unwrap transparently
  - ✅ **anything else → `OpaqueClause`** with `source: node.getText()`, `reason: "unrecognized-construct"`, `templateId: "opaque"`. NEVER throw, NEVER guess.
- Phrase-position dispatch lives in `src/phrases.ts` — `buildPhrase(node, ctx): PhraseNode`. This task implements: `path` (context-param-stripped member chains, per spec/20-lowering.md § Notation: `ctx.user.role` → `"user.role"`; `ctx["user"].role` same), `literal` (string/number/boolean/null literals), `literalList` (array literal of literals), and the bail `code` phrase (`reason: "unrecognized-construct"`). Template tasks extend it (fallback, count, itemRef).
- Leaf templates not yet implemented: this task registers an extensible `clauseBuilders` array — each template module exports `tryBuildX(node, ctx): ClauseNode | null`; walker tries each in order, falls through to opaque. `ctx` is `{ checker: ts.TypeChecker; contextParamName: string | undefined; itemBindings: ReadonlyMap<string, string>; }` (itemBindings: in-scope quantifier variable names, for ItemRef in later tasks).
- `coverage` + `markers` computed by a single post-walk traversal (`collectResult(root): ExplanationResult`).
- `tsRange` for every node: `{ start: node.getStart(sourceFile), end: node.getEnd() }`.
- Block bodies (`{ const … ; return E; }`): this task handles ONLY `return E;` with zero leading statements (dispatch E); any other block shape → opaque (`reason: "block-shape"`). Task 5e replaces this with whereBinding.

- [ ] **Step 1: failing tests** — `src/walker.test.ts` (hand-written expectations; cite design-spec sections):

```typescript
/**
 * Walker core: connective flattening, negation routing, bail-out defaults.
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * (§ Clause node kinds, § Drift control layer 1: unknown ⇒ opaque).
 */
import { describe, expect, it } from "vitest";
import { explainSource } from "./index.js";

function rootOf(contextType: string, body: string) {
  const src = `import { expr } from "@mike-north/celscript-core";\ntype Context = ${contextType};\nexport default expr<Context>((ctx) => ${body});`;
  const results = explainSource(src);
  expect(results).toHaveLength(1);
  return results[0]!;
}

describe("walker core — connectives", () => {
  it("flattens an && chain into one n-ary allOf (spec: 'n-ary, flattened && chains')", () => {
    const r = rootOf(
      `{ a: boolean; b: boolean; c: boolean }`,
      `ctx.a && ctx.b && ctx.c`
    );
    expect(r.root.kind).toBe("allOf");
    if (r.root.kind === "allOf") expect(r.root.children).toHaveLength(3);
  });

  it("respects precedence: a || (b && c) is anyOf(A, allOf(B, C))", () => {
    const r = rootOf(
      `{ a: boolean; b: boolean; c: boolean }`,
      `ctx.a || (ctx.b && ctx.c)`
    );
    expect(r.root.kind).toBe("anyOf");
    if (r.root.kind === "anyOf") {
      expect(r.root.children).toHaveLength(2);
      expect(r.root.children[1]!.kind).toBe("allOf");
    }
  });

  it("ternary becomes ifThenElse", () => {
    const r = rootOf(
      `{ a: boolean; b: boolean; c: boolean }`,
      `ctx.a ? ctx.b : ctx.c`
    );
    expect(r.root.kind).toBe("ifThenElse");
  });
});

describe("walker core — bail-outs (never wrong, possibly silent)", () => {
  it("an unrecognized clause degrades to opaque with raw source + reason, never throws", () => {
    // switch lifts are intentionally opaque in v1 (design spec § Template catalog)
    const r = rootOf(
      `{ n: number }`,
      `((x) => x)(ctx.n) === ctx.n` /* celFn-free IIFE in comparison slot — but
        comparison templates don't exist yet either, so the WHOLE body is opaque */
    );
    expect(r.root.kind).toBe("opaque");
    if (r.root.kind === "opaque") {
      expect(r.root.source).toBe("((x) => x)(ctx.n) === ctx.n");
      expect(r.root.reason).toBe("unrecognized-construct");
    }
    expect(r.coverage.opaqueClauses).toBe(1);
    expect(r.coverage.clauses).toBe(1);
  });

  it("negating an opaque (compound-ish) child yields a NotClause", () => {
    const r = rootOf(`{ a: boolean; n: number }`, `ctx.a && !(ctx.n === ((x) => x)(ctx.n))`);
    expect(r.root.kind).toBe("allOf");
    if (r.root.kind === "allOf") expect(r.root.children[1]!.kind).toBe("not");
  });

  it("explainSource never throws on a zone full of unsupported constructs", () => {
    const r = rootOf(`{ n: number }`, `(ctx.n & 3) === 1`);
    expect(r.root.kind).toBe("opaque"); // comparison template absent; later it becomes comparison-with-code-phrase
  });
});

describe("walker core — metadata", () => {
  it("every node carries a tsRange and simplified array", () => {
    const r = rootOf(`{ a: boolean; b: boolean }`, `ctx.a && ctx.b`);
    expect(r.root.tsRange.end).toBeGreaterThan(r.root.tsRange.start);
    expect(Array.isArray(r.root.simplified)).toBe(true);
    expect(r.markers).toEqual([]);
  });
});
```

  Note: `ctx.a` alone (bare boolean field) is a Task-5c template; until then it is opaque — the connective tests above only assert structural kinds of the connective layer, which is correct regardless. The `coverage.clauses` count in the flattening test will be 4 (1 allOf + 3 opaque leaves) — don't assert it here.

- [ ] **Step 2: run** → FAIL (`explainSource` not exported).
- [ ] **Step 3: implement** `src/phrases.ts` + `src/walker.ts` per the contract above; export `explainZone`, `explainSource` from `src/index.ts` (also re-export `CelZone` type from the compiler for convenience: `export type { CelZone } from "@mike-north/celscript-compiler";`).
- [ ] **Step 4: run** → PASS. Run `lint`, `typecheck`.
- [ ] **Step 5: Commit** — `feat(explain): walker core with connective flattening and explicit bail-outs`

---

## Task 5 (a–e): Leaf templates — parallelizable after Task 4

Common rules for every template task:
- Each task owns its own `src/templates/<name>.ts` exporting `tryBuild<Name>(node, ctx): ClauseNode | null` (return `null` ⇒ not my shape ⇒ next builder / opaque). Register in walker's `clauseBuilders` list.
- **Classification must use Task-1 recognizers** (e.g. `.includes` string-vs-array via `isAssignableToString` / `typeHasKnownListSemantics`) — never re-derive type dispatch locally.
- If the *shape* matches but an operand can't be phrased, the clause still builds with a `code` phrase operand (phrase-level bail, design spec: "`` `price * quantity` `` is greater than `100` — still a good sentence").
- If the shape matches but semantics are ambiguous (e.g. `.includes` receiver neither string nor list), return `null` ⇒ opaque. Never guess.
- TSDoc on each builder cites its `spec/20-lowering.md` row(s).
- Tests: positive, negated, and bail paths; expected node structures hand-written. Add `templateId` assertions.

### Task 5a: comparison

**Files:** Create `src/templates/comparison.ts`, `src/templates/comparison.test.ts`; modify `src/walker.ts` (register builder), `src/phrases.ts` (add `count` phrase).

Catalog rows: § 20.2 operators table (`===` `!==` `<` `<=` `>` `>=`), § 20.3 `ARR.length` → `size()`, § Time and bytes (Timestamp/Duration ordering).

Node-building rules:
- `X === Y` → op "eq"; `!==` → "neq"; `<` "lt"; `<=` "le"; `>` "gt"; `>=` "ge". templateId `comparison.<op>`.
- **count flavor:** if either operand is `E.length` (where `typeHasStringLengthSemantics` is false — i.e. list-like length) or `Object.keys(M).length`, that operand becomes `CountPhrase` and `flavor: "count"`, templateId `comparison.count.<op>`. If the length receiver is string-like, keep `flavor: "default"` with a `count` phrase over the string and marker `string-domain-assumed` on the phrase (spec § 20.3 STR.length rows).
- **time flavor:** if both operand types satisfy `isBrandedType(t, "Timestamp")` or both `"Duration"` → `flavor: "time"`, templateId `comparison.time.<op>`.
- Operands phrase-built via `buildPhrase`; anything unphraseable → `code` phrase (clause still builds).
- Literal `1.5`/`"x"`/`true`/`null` operands → LiteralPhrase.

Test expectations (hand-written; assert node structure, not rendered strings — rendering is Task 6):

```typescript
// `ctx.user.age >= 18` →
// { kind: "comparison", op: "ge", flavor: "default", negated: false,
//   left: { kind: "path", path: "user.age" }, right: { kind: "literal", value: 18 } }
// `ctx.tags.length >= 3` (tags: string[]) →
// { kind: "comparison", op: "ge", flavor: "count",
//   left: { kind: "count", of: { kind: "path", path: "tags" } }, right: literal 3 }
// `ctx.when < ctx.deadline` (both Timestamp) → flavor "time", templateId "comparison.time.lt"
// `!(ctx.user.age >= 18)` → same node with negated: true (leaf negation, NOT a NotClause)
// `ctx.price * ctx.qty > 100` →
//   left: { kind: "code", source: "ctx.price * ctx.qty", reason: "arithmetic" } — clause still comparison
// BAIL: `ctx.obj === ctx.obj2` where both are object-typed → null ⇒ opaque
//   (spec § 20.2: object === rejects in the compiler; explain must not pretend it's structural equality)
```

Steps: failing tests → run → implement → run → `pnpm --filter @mike-north/celscript-explain test lint typecheck` → commit `feat(explain): comparison templates (default/count/time flavors)`.

### Task 5b: membership

**Files:** Create `src/templates/membership.ts` + test; register in walker.

Catalog rows: § 20.4 `.includes` (three dispatches), § 20.2 `X in OBJ`, § `has()` lift, § 20.3 `Object.keys(M).includes`.

Rules:
- `LIST.includes(V)` where receiver is a **literal array of literals** → variant `literal-list`, subject = phrase(V), object = LiteralListPhrase. templateId `membership.literal-list`.
- `LIST.includes(V)` where `typeHasKnownListSemantics(checker, LIST)` → `dynamic-list`, templateId `membership.dynamic-list`.
- `S.includes(V)` where `isAssignableToString(type(S))` → `string-contains`, subject = phrase(S), object = phrase(V), templateId `membership.string-contains`.
- Receiver neither (ambiguous/opaque type) → `null` ⇒ opaque (negative test required).
- `'k' in obj` (string-literal key) and `Object.keys(M).includes(K)` with literal K, and the has()-lift shape → `has-field`: subject = phrase(obj/M), object = LiteralPhrase(key), templateId `membership.has-field`. Dynamic key → object = phrase(K) (still has-field; "has a field named ⟨K⟩").
- `X in OBJ` with non-literal X → has-field with dynamic key phrase.

Canonical strawman test (this exact node shape feeds the PR description demo):

```typescript
// `["admin", "super-admin"].includes(ctx.user.role)` →
// { kind: "membership", variant: "literal-list", negated: false,
//   subject: { kind: "path", path: "user.role" },
//   object: { kind: "literalList", items: [literal "admin", literal "super-admin"] } }
```

Commit: `feat(explain): membership templates (includes dispatches, in, has-field)`.

### Task 5c: predicate + booleanField

**Files:** Create `src/templates/predicate.ts` + test; register in walker.

Catalog rows: § 20.4 string methods (`startsWith`/`endsWith`/`contains`/`matches` — exactly one statically-string arg), § 20.3 `Array.isArray`, § `typeof` narrowing table.

Rules:
- `S.startsWith(P)` → variant `starts-with`, subject phrase(S), argument phrase(P); same for ends-with/contains/matches. templateIds `predicate.starts-with` etc. (`.contains` here is the *method* `S.contains(P)`; `S.includes(P)` on strings already went to membership in 5b — keep both, they're different source spellings with the same meaning; assert membership wins for `.includes` and predicate handles `.contains`.)
- `Array.isArray(X)` → `is-list`, no argument. `typeof X === "string"`/`"number"`/`"boolean"` (incl. reversed operand order, and `!==` ⇒ negated) → `is-text`/`is-number`/`is-boolean`. typeof vs `"object"`/`"undefined"`/etc. → `null` ⇒ opaque (the compiler rejects these; spec § typeof).
- **booleanField:** a bare member-access in clause position whose type is statically boolean (`typeAllowsBooleanCondition`) and which resolves to a context path → `BooleanFieldClause`, templateId `booleanField`. Bare boolean *itemRef or const-bound name* also allowed once those exist — guard: only build when `buildPhrase` yields a `path` phrase; otherwise `null`.

Negative tests: `ctx.fn()` in clause position → opaque; `typeof ctx.x === "object"` → opaque.

Commit: `feat(explain): predicate and booleanField templates`.

### Task 5d: quantifier + itemRef

**Files:** Create `src/templates/quantifier.ts` + test; modify `src/phrases.ts` (ItemRefPhrase for in-scope bindings); register in walker.

Catalog rows: § 20.4 array macros (`.some`/`.every`), § for-of/for-in macro lift, § 20.3 `Object.keys(M).some/every`.

Rules:
- `LIST.some((x) => BODY)` where `typeHasKnownListSemantics` → mode "some", `itemName: "x"`, body dispatched in clause position **with `x` added to `ctx.itemBindings`** so `buildPhrase` maps bare `x` / `x.field` references to `ItemRefPhrase` (path-suffixed refs like `x.name` become `code`? No — extend `PathPhrase`? **Decision:** `x` alone → ItemRefPhrase; `x.field` → PathPhrase with `path: "<item>.field"`? That loses the binding. v1 decision, keep honest: `x.field` builds a `code` phrase with reason `"item-member"` — UNLESS this proves too lossy in the conformance corpus, in which case integrator revisits. `x` alone → ItemRefPhrase). templateIds `quantifier.some` / `quantifier.every`.
- `.every` ALWAYS carries marker `vacuously-true-when-empty` on the QuantifierClause (spec § Node metadata).
- `Object.keys(M).some/every(k => …)` where `typeHasObjectKeysReceiverSemantics` → same node; `list` = CountPhrase? No — `list` = phrase(M) and templateId `quantifier.keys.some`/`quantifier.keys.every` (renderer says "field name in ⟨M⟩" — Task 6 handles wording by templateId).
- **for-of lift:** zone block body matching `for (const X of ITER) { if (COND) return true; } return false;` → mode "some" over ITER with body COND; `return false` inner + `return true` tail → mode "every" with body `!COND` (negation via leaf `negated` or NotClause, same routing as walker core). This requires block-body handling: implement as a `tryBuildForOfLift(block, ctx)` consulted by the walker's block-body path (coordinate with 5e's whereBinding: leading consts wrap the lifted quantifier — for-of lift runs on the post-const tail statements).
- Non-list receiver → `null` ⇒ opaque. Callback with destructured param → opaque (compiler rejects it too, CEL019).

Tests include: `ctx.roles.some((r) => r === "reader" || r === "admin")` →

```typescript
// { kind: "quantifier", mode: "some", itemName: "r",
//   list: { kind: "path", path: "roles" },
//   body: { kind: "anyOf", children: [
//     comparison eq (left: itemRef "r", right: literal "reader"),
//     comparison eq (left: itemRef "r", right: literal "admin") ] } }
```

plus `.every` marker presence, negated `!list.some(…)`, and bail (e.g. `.some` on `Record` type without Object.keys).

Commit: `feat(explain): quantifier templates with itemRef binding`.

### Task 5e: whereBinding + fallback phrases

**Files:** Create `src/templates/binding.ts` + test; modify `src/phrases.ts` (FallbackPhrase), `src/walker.ts` (block-body path delegates here); register.

Catalog rows: § Block-body const-decl chain, § IIFE → cel.bind lift, § Destructuring bindings, § Optional chaining / Nullish coalescing / seam fusion.

Rules:
- Block body `{ const A = E1; const B = E2; return EXPR; }` → `WhereBindingClause` with `bindings: [{name:"A", value: phrase(E1)}, …]`, `body: dispatch(EXPR)`. Bound names usable in body phrases: add to a `constBindings` map; bare reference to a bound name in phrase position → `PathPhrase` with `path: name` (it reads naturally: "where `adult` means …"). templateId `whereBinding`.
- IIFE `((x) => BODY)(ARG)` in clause position → WhereBindingClause `[{name:"x", value: phrase(ARG)}]` + body. Zero-arg IIFE → just dispatch BODY.
- Object destructuring `const { a, b } = OBJ` → one WhereBinding per name (`value` = PathPhrase `"<obj-path>.a"` when OBJ phrases to a path; else code phrase). Destructuring **defaults** (`const { a = D } = OBJ`) → value is `FallbackPhrase{ primary, fallback }` with marker `fallback-collapsed`.
- Context destructure `const { user } = ctx` → **no binding emitted** (identity per spec § identity-bind elision); references to `user` phrase as path `"user"`.
- **Phrase-level `??` / `?.`:** in `buildPhrase`, `A ?? D` → FallbackPhrase(primary: phrase(A), fallback: phrase(D)); `a?.b ?? d` (seam fusion) → FallbackPhrase(primary: path "a.b", fallback: phrase(d)) — both ALWAYS carry `"fallback-collapsed"` on the FallbackPhrase (spec: the two distinct nullish seams glossed as one "if not set"). Bare `a?.b` in phrase position (no `??`) → FallbackPhrase? No — bare optional chain without fallback → PathPhrase `"a.b"` with marker `fallback-collapsed` on the phrase. Clause-position `??`/`?.` (boolean fallback like `ctx.flag ?? false`) → the phrase machinery inside whatever clause template consumes it; a top-level clause that IS a fallback (`ctx.a ?? false` as whole body) → booleanField over FallbackPhrase is not representable — make it opaque with reason `"boolean-fallback"` (negative test; INTENTIONAL_BAILS candidate).
- Rest/nested/computed destructuring → opaque (compiler rejects too).

Tests: const chain (2 bindings, order preserved), IIFE lift, destructure default produces FallbackPhrase + marker, context destructure elided, `markers` aggregation in result contains `"fallback-collapsed"` exactly once (deduped).

Commit: `feat(explain): whereBinding and fallback phrase templates`.

---

## Task 6: Renderers — renderOutline + renderSentence

**Files:** Create `src/render/render-tree.ts`, `src/render/outline.ts`, `src/render/sentence.ts`, tests for each; modify `src/index.ts`.

**Depends only on Task 3** — all tests construct trees by hand (no walker), keeping this parallel with Task 5.

- [ ] **Step 1: render-tree types** (`render-tree.ts`):

```typescript
export interface InlineRun {
  readonly style: "text" | "code" | "emphasis" | "marker";
  readonly text: string;
}
export interface RenderBlock {
  readonly indent: number;          // 0-based outline depth
  readonly runs: readonly InlineRun[];
}
```

- [ ] **Step 2: template string registry** — the single place English lives. Every leaf clause renders from its `templateId` + `negated` through this table (exact strings, normative for tests; design-spec § Template catalog renderings):

| templateId | positive | negative |
|---|---|---|
| `comparison.eq` | `⟨L⟩ is ⟨R⟩` | `⟨L⟩ is not ⟨R⟩` |
| `comparison.neq` | `⟨L⟩ is not ⟨R⟩` | `⟨L⟩ is ⟨R⟩` |
| `comparison.lt` | `⟨L⟩ is less than ⟨R⟩` | `⟨L⟩ is at least ⟨R⟩` |
| `comparison.le` | `⟨L⟩ is at most ⟨R⟩` | `⟨L⟩ is greater than ⟨R⟩` |
| `comparison.gt` | `⟨L⟩ is greater than ⟨R⟩` | `⟨L⟩ is at most ⟨R⟩` |
| `comparison.ge` | `⟨L⟩ is at least ⟨R⟩` | `⟨L⟩ is less than ⟨R⟩` |
| `comparison.count.ge` | `⟨of⟩ has at least ⟨R⟩ items` | `⟨of⟩ has fewer than ⟨R⟩ items` |
| `comparison.count.gt` | `⟨of⟩ has more than ⟨R⟩ items` | `⟨of⟩ has at most ⟨R⟩ items` |
| `comparison.count.le` | `⟨of⟩ has at most ⟨R⟩ items` | `⟨of⟩ has more than ⟨R⟩ items` |
| `comparison.count.lt` | `⟨of⟩ has fewer than ⟨R⟩ items` | `⟨of⟩ has at least ⟨R⟩ items` |
| `comparison.count.eq` | `⟨of⟩ has exactly ⟨R⟩ items` | `⟨of⟩ does not have exactly ⟨R⟩ items` |
| `comparison.time.lt`/`le` | `⟨L⟩ is before ⟨R⟩` | `⟨L⟩ is not before ⟨R⟩` |
| `comparison.time.gt`/`ge` | `⟨L⟩ is after ⟨R⟩` | `⟨L⟩ is not after ⟨R⟩` |
| `membership.literal-list` (2 items) | `⟨S⟩ is either ⟨a⟩ or ⟨b⟩` | `⟨S⟩ is neither ⟨a⟩ nor ⟨b⟩` |
| `membership.literal-list` (3+) | `⟨S⟩ is one of ⟨a⟩, ⟨b⟩, or ⟨c⟩` | `⟨S⟩ is none of ⟨a⟩, ⟨b⟩, or ⟨c⟩` |
| `membership.dynamic-list` | `⟨S⟩ is one of the values in ⟨L⟩` | `⟨S⟩ is not one of the values in ⟨L⟩` |
| `membership.string-contains` | `⟨S⟩ contains ⟨V⟩` | `⟨S⟩ does not contain ⟨V⟩` |
| `membership.has-field` | `⟨M⟩ has a field named ⟨K⟩` | `⟨M⟩ does not have a field named ⟨K⟩` |
| `predicate.starts-with` | `⟨S⟩ begins with ⟨P⟩` | `⟨S⟩ does not begin with ⟨P⟩` |
| `predicate.ends-with` | `⟨S⟩ ends with ⟨P⟩` | `⟨S⟩ does not end with ⟨P⟩` |
| `predicate.contains` | `⟨S⟩ contains ⟨P⟩` | `⟨S⟩ does not contain ⟨P⟩` |
| `predicate.matches` | `⟨S⟩ matches the pattern ⟨P⟩` | `⟨S⟩ does not match the pattern ⟨P⟩` |
| `predicate.is-list` | `⟨S⟩ is a list` | `⟨S⟩ is not a list` |
| `predicate.is-text` | `⟨S⟩ is text` | `⟨S⟩ is not text` |
| `predicate.is-number` | `⟨S⟩ is a number` | `⟨S⟩ is not a number` |
| `predicate.is-boolean` | `⟨S⟩ is a true/false value` | `⟨S⟩ is not a true/false value` |
| `booleanField` | `⟨F⟩ is true` | `⟨F⟩ is false` |
| `quantifier.some` | `at least one item in ⟨L⟩ ⟨body⟩` | `no item in ⟨L⟩ ⟨body⟩` |
| `quantifier.every` | `every item in ⟨L⟩ ⟨body⟩` | `not every item in ⟨L⟩ ⟨body⟩` |
| `quantifier.keys.some` | `at least one field name in ⟨L⟩ ⟨body⟩` | `no field name in ⟨L⟩ ⟨body⟩` |
| `quantifier.keys.every` | `every field name in ⟨L⟩ ⟨body⟩` | `not every field name in ⟨L⟩ ⟨body⟩` |
| `opaque` | `an advanced condition (⟨source as code⟩)` | n/a (negation is structural) |

  Phrase renderings: `path` → code run of the dotted path; `literal` → code run (strings re-quoted `"…"`, numbers/booleans/null verbatim); `literalList` → joined per the membership wording (the membership template consumes items directly); `fallback` → `⟨primary⟩ (or ⟨fallback⟩ if not set)`; `count` → `the number of items in ⟨of⟩`; `itemRef` → `it`; `code` → code run of source.
  **Quantifier body fusion:** when the quantifier body is a single leaf clause whose subject phrase is a bare `itemRef`, the rendered body elides the subject: "at least one item in `user.roles` **is `"reader"`**" (not "… it is …"). When the body is compound or the subject isn't the bare itemRef, render `at least one item in ⟨L⟩ satisfies: ⟨body…⟩` as an outline sub-tree.

- [ ] **Step 3: `renderOutline(root: ClauseNode): RenderBlock[]`** rules:
  - leaf clause → one block from the registry, `negated` picks the variant.
  - `allOf` → header block `**all** of these hold:` (emphasis on "all") + children at indent+1. `anyOf` → `**any** of these hold:`.
  - `not` (compound child) → header `it is **not** the case that:` + child at indent+1.
  - `ifThenElse` → three blocks: `**If** ⟨condition as inline sentence if leaf, else nested⟩:`, indented whenTrue, `**otherwise:**` + indented whenFalse. When condition is compound, it becomes an indented sub-outline under the "If" header.
  - `whereBinding` → body blocks first, then one trailing block per binding at the same indent: `where ⟨name as code⟩ means ⟨value phrase⟩` (deliberately NOT inline substitution).
  - `quantifier` with compound body → `at least one item in ⟨L⟩ satisfies:` + body sub-outline.
  - Markers: append a `marker` run ` †fallback-collapsed`-style suffix? **No** — markers render as a trailing marker run only when the renderer option `{ showMarkers: true }` (default false); signature `renderOutline(root, options?: { showMarkers?: boolean })`. Tests cover both.
- [ ] **Step 4: `renderSentence(root: ClauseNode): string | null`** rules (spec § Renderers):
  - leaf → its sentence (capitalized? **No** — return lowercase fragment; callers capitalize. Tests assert exact lowercase strings).
  - A node may flatten only if every child is a leaf-sentence or a one-level group.
  - two-element `allOf` of leaves → `both ⟨A⟩ and ⟨B⟩`; two-element `anyOf` → `either ⟨A⟩ or ⟨B⟩`.
  - 3+ `allOf` → `all of the following: ⟨A⟩, ⟨B⟩, and ⟨C⟩` — **No**: spec says comma lists with scope words: `⟨A⟩, ⟨B⟩, and ⟨C⟩` for 3+ allOf; `⟨A⟩, ⟨B⟩, or ⟨C⟩` for anyOf.
  - one-level nesting uses scope words as precedence markers: `anyOf(A, allOf(B, C))` → `⟨A⟩, or both ⟨B⟩ and ⟨C⟩`; `allOf(A, anyOf(B, C))` → `⟨A⟩, and either ⟨B⟩ or ⟨C⟩`.
  - quantifier with fused leaf body counts as a leaf; quantifier with compound body → `null`.
  - `ifThenElse` of leaves → `if ⟨C⟩, then ⟨T⟩; otherwise ⟨F⟩`; any compound part → `null`.
  - `whereBinding`, `not`-over-compound, opaque-containing trees deeper than one level, anything deeper than one-level groups → `null` (surface falls back to outline).
- [ ] **Step 5: tests** — hand-written expected strings (cite design spec lines). Canonical strawman (MUST be in the test suite verbatim):

```typescript
// design spec "Problem" section strawman:
// ["admin", "super-admin"].includes(user.role) →
const node: MembershipClause = {
  kind: "membership", variant: "literal-list", negated: false,
  templateId: "membership.literal-list",
  subject: { kind: "path", path: "user.role", templateId: "phrase.path", tsRange: R, simplified: [] },
  object: { kind: "literalList", templateId: "phrase.literal-list", tsRange: R, simplified: [],
    items: [lit("admin"), lit("super-admin")] },
  tsRange: R, simplified: [],
};
expect(renderSentence(node)).toBe('`user.role` is either `"admin"` or `"super-admin"`');
```

  Decide & document inline-run→string flattening for `renderSentence`: code runs wrap in backticks (as above) — exact convention asserted in tests. Also test: scope-word example `anyOf(A, allOf(B, C))` from the spec; depth-2 tree → `null`; negation variants; `showMarkers` outline suffix.
- [ ] **Step 6: export** `renderOutline`, `renderSentence`, render-tree types from `src/index.ts`; extend `test-d/index.test-d.ts` (function signatures: `expectType<string | null>(renderSentence(clause))`, RenderBlock readonly).
- [ ] **Step 7: run package test/lint/typecheck → commit** — `feat(explain): outline and sentence renderers with scope-word collapse`

---

## Task 7: Conformance corpus + INTENTIONAL_BAILS + integration sweep

**Files:** Create `src/conformance/constructs.ts`, `src/conformance/intentional-bails.ts`, `src/conformance/conformance.test.ts`, `src/integration.test.ts`.

Drift-control layer 2 (design spec): every lowering construct is either template-covered (with a hand-written expected rendering) or explicitly registered as an intentional bail. **Adding a lowering section to spec/20-lowering.md without touching either fails CI.**

- [ ] **Step 1: constructs registry** — `constructs.ts`:

```typescript
export interface ConformanceFixture {
  /** Stable id: "<spec-section-slug>/<case>" e.g. "array-macros/some". */
  readonly id: string;
  /** spec/20-lowering.md heading this fixture witnesses. */
  readonly specSection: string; // exact heading text, e.g. "### Array macros"
  readonly contextType: string;
  readonly body: string;        // expression or block body
  /** Hand-written expected OUTLINE lines (rendered, markers hidden) — spec-first. */
  readonly expectedOutline: readonly string[];
}
export const FIXTURES: readonly ConformanceFixture[] = [ /* one per covered construct */ ];
```

  `intentional-bails.ts`:

```typescript
export interface IntentionalBail {
  readonly specSection: string; // heading text in spec/20-lowering.md
  readonly reason: string;      // why v1 bails (cite design spec § Template catalog)
}
export const INTENTIONAL_BAILS: readonly IntentionalBail[] = [
  { specSection: "### Math, casts", reason: "arithmetic/casts are code-phrase bails in v1 (design spec: verbalizing math is low-ROI)" },
  { specSection: "### Switch lift — literal discriminator", reason: "opaque in v1; clean v2 candidate" },
  { specSection: "### Switch lift — `switch(true)` rule chain", reason: "opaque in v1" },
  { specSection: "#### Fallthrough groups", reason: "opaque in v1 (switch)" },
  { specSection: "### celFn inlining", reason: "opaque in v1 (design spec)" },
  { specSection: "### Tail-call recursion fold", reason: "opaque in v1 (design spec)" },
  { specSection: "#### Multi-parameter helpers (Phase 2)", reason: "opaque in v1 (celFn)" },
  // …complete during implementation; every uncovered heading must land here with a reason.
];
```

- [ ] **Step 2: the conformance test** — reads the spec file at runtime:

```typescript
import { readFileSync } from "node:fs";
import { join } from "node:path";
const SPEC = readFileSync(
  join(__dirname, "../../../../spec/20-lowering.md"), "utf8"
);
const headings = SPEC.split("\n").filter((l) => /^#{2,4} /.test(l));
// Every content heading (excluding "## Notation", "## Cross-references",
// "## 20.6"/"## 20.7" determinism/erasure sections — keep an explicit
// EXCLUDED list with a comment per entry) must appear in
// FIXTURES[].specSection ∪ INTENTIONAL_BAILS[].specSection.
```

  (Use `fileURLToPath(import.meta.url)` instead of `__dirname` — ESM.) Then for each fixture: `explainSource(wrap(fixture))`, `renderOutline`, compare line-by-line to `expectedOutline` (flatten runs with the same backtick convention as renderSentence tests). For each INTENTIONAL_BAILS-only section there must NOT be a fixture (or the bail entry is stale — assert disjoint).
- [ ] **Step 3: fixtures** — write one fixture per covered v1 construct with **hand-written** outlines. Minimum set (ids): comparison (eq/ge/count/time), membership ×4 variants, in/has-field, predicate ×4 string methods, isArray, typeof text/number, booleanField, some/every (+keys forms, for-of lift), ternary, allOf/anyOf/not, const chain, IIFE, destructure default, `?? `fallback, seam fusion `a?.b ?? d`. Each `expectedOutline` written from the Task-6 registry table BY HAND — do not run the program to produce them. If a fixture's hand-written expectation fails, the implementation (or the registry) has a bug: debug it, don't transcribe actual output. Treat any "let me just run it and paste" instinct as a stop sign.
- [ ] **Step 4: integration sweep** — `src/integration.test.ts`: read every `*.ts` in `examples/policies` (skip non-zone files), `explainSource` each, assert: no throw, exactly 1 result, `coverage.opaqueClauses === 0`, `coverage.clauses >= 1`, `renderOutline` produces ≥1 block. (These three policies are simple membership/comparison/quantifier shapes — hand-verify coverage 0 is right when writing the test.)
- [ ] **Step 5: run, commit** — `test(explain): lowering-catalog conformance corpus and policies integration sweep`

---

## Task 8: Demo "Explanation" pane

**Files:** Create `apps/demo/components/explanation.tsx`, `apps/demo/components/explanation.test.tsx`; Modify `apps/demo/app/playground.tsx` (wire pane after Decision tree panel), `apps/demo/package.json` (add `"@mike-north/celscript-explain": "workspace:*"`).

- [ ] **Step 1: component** — props mirror existing panes:

```typescript
interface ExplanationProps {
  source: string | null;   // the synthesized zone source playground already builds
  blocked?: boolean;
}
```

  Inside: `useMemo(() => source ? explainSource(source)[0] ?? null : null, [source])` (explainSource never throws by contract; still guard with try/catch → render a quiet "No explanation available" fallback — and `console.error` — so a walker bug can't take down the playground). Render: if tree shallow enough that `renderSentence(root) !== null`, show the sentence (capitalize first letter, period); always show the outline below (or only the outline when sentence is null): map `RenderBlock[]` to `<div style={{paddingLeft: indent*16}}>` with runs as `<code>`/`<em>`/plain spans; `marker` runs as a muted `<span className="explain-marker">`. Show `coverage` line when `opaqueClauses + codePhrases > 0`: "Parts of this rule are shown as code because they have no plain-language template." Vanilla CSS consistent with globals.css custom properties (no Tailwind/modules).
- [ ] **Step 2: wire into playground** — after the Decision tree `<Panel>`:

```tsx
<Panel title="Explanation" autoHeight blocked={isBlocked}>
  <Explanation source={zone.source} blocked={isBlocked} />
</Panel>
```

  (Match the actual variable playground passes to `compile`/`analyze` — it's the synthesized `zone.source`.)
- [ ] **Step 3: component test** — `explanation.test.tsx` (jsdom, testing-library, same pattern as existing demo tests): render with the strawman policy source; assert the document contains text "is either" and code elements `user.role`, `"admin"`, `"super-admin"` (hand-written from the registry, NOT captured). Negative: a source body using `(ctx.n & 3) === 1` renders the coverage notice.
- [ ] **Step 4: run demo tests + build** — `pnpm --filter @mike-north/celscript-demo test build` → PASS.
- [ ] **Step 5: Commit** — `feat(demo): explanation pane rendering plain-language zone explanations`

---

## Verification & delivery

1. After every task: package-scoped `test`/`lint`/`typecheck` must pass before review; reviewer additionally checks the invariants block at the top of this plan.
2. Before completion: run `/clean_blt` (clean build + lint + test across the monorepo) — must be fully green.
3. Changesets (prep_pr handles creation): minor for `@mike-north/celscript-compiler` (new public exports), minor for new `@mike-north/celscript-explain`.
4. Open PR via `/prep_pr` (Copilot reviewer), then `/check_pr_later 10`. PR description MUST include the before/after canonical demo:
   - Before: `["admin", "super-admin"].includes(user.role)`
   - After: ``  `user.role` is either `"admin"` or `"super-admin"` ``
