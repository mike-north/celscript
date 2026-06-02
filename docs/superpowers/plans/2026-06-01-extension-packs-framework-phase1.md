# Extension Packs Framework — Phase 1 (Framework Core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the extension-pack framework's core machinery — capability/enabler model, pack registry with dependency resolution + validation, compile options, the two-axis output manifest, and the `PACK_REQUIRED` diagnostic — with ZERO real packs and zero change to existing compiled output.

**Architecture:** A new `packages/compiler/src/packs/` module holds pure, independently-testable pieces: pack types, a registry with transitive-dependency resolution and build-time validation, an ordered-enabler dispatch function, and a `PACK_REQUIRED` diagnostic builder. The `compile()` entry point gains `packs` / `assumeStringDomain` options that resolve to an enabled-pack set + string-domain, threaded through `EmitContext`. Two accumulators on `EmitContext` (`usedPacks`, `usedPreconditions`) feed new `requiredPacks` / `assumedPreconditions` fields on `CompiledZone`. In Phase 1 no real capability fires, so the accumulators stay empty and every existing zone reports `[]` — the backward-compat gate. The dispatch logic is proven via unit tests using a synthetic test-only pack, not by wiring into real lowering sites (that begins in Phase 2).

**Tech Stack:** TypeScript (strict), `jest`/`vitest` (the compiler package uses `vitest run`), the existing `packages/compiler/src` toolchain. Reference spec: `docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md`.

---

## File Structure

**Create:**
- `packages/compiler/src/packs/types.ts` — all pack/capability/enabler/manifest type definitions. One responsibility: the data model.
- `packages/compiler/src/packs/registry.ts` — `PACK_REGISTRY` (empty of real packs in Phase 1), `resolvePacks()` (transitive closure + unknown-name detection), `validateRegistry()` (deps-resolve + acyclic + no-overlap).
- `packages/compiler/src/packs/registry.test.ts` — unit tests for resolution + validation, using local fixture descriptors.
- `packages/compiler/src/packs/dispatch.ts` — `chooseEnabler()` ordered dispatch + `packRequiredDiagnostic()` builder.
- `packages/compiler/src/packs/dispatch.test.ts` — unit tests for dispatch precedence + the diagnostic message, using a synthetic capability + test pack.

**Modify:**
- `packages/compiler/src/diagnostics.ts` — add `PACK_REQUIRED: "CEL023"` to `DIAGNOSTIC_CODES`.
- `packages/compiler/src/compile.ts` — extend `CompileOptions` (`packs`, `assumeStringDomain`); validate pack names; build the pack env; extend `CompiledZone` (`requiredPacks`, `assumedPreconditions`); thread env into `emitCel` and copy the manifest out.
- `packages/compiler/src/visit.ts` — extend `EmitContext` (`enabledPacks`, `stringDomain`, `usedPacks`, `usedPreconditions`); extend `EmitResult` (`requiredPacks`, `assumedPreconditions`); accept a pack-env argument on `emitCel` and populate the manifest from the accumulators.
- `packages/compiler/src/index.ts` — re-export the new public types (`PackRequirement`, `Precondition`, `StringDomain`).

**Commands (from `packages/compiler/package.json`):**
- Test: `pnpm --filter @mike-north/celscript-compiler test -- --run`
- Single file: `pnpm --filter @mike-north/celscript-compiler test -- --run packs/registry`
- Lint: `pnpm --filter @mike-north/celscript-compiler lint`
- Build: `pnpm --filter @mike-north/celscript-compiler build`

All commands run from the worktree root: `/Users/mnorth/Development/celscript/.worktrees/js-string-indexing`. Prefix shell commands with `cd` to it (the shell cwd may reset). Commit author: `Mike North <michael.l.north@gmail.com>` (no AI attribution trailers).

---

## Task 1: Pack data model + dependency resolution

**Files:**
- Create: `packages/compiler/src/packs/types.ts`
- Create: `packages/compiler/src/packs/registry.ts`
- Create: `packages/compiler/src/packs/registry.test.ts`

- [ ] **Step 1: Write the types module**

Create `packages/compiler/src/packs/types.ts`:

```typescript
/**
 * Extension-pack framework data model (Phase 1).
 *
 * See docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md.
 * Phase 1 defines the types and the registry/dispatch machinery with NO real
 * packs; the lowering hooks that consume `ts.Node`s arrive in later phases.
 */

/** A CEL type name as it appears in a pack function signature, e.g. "string", "int", "list<string>". */
export type CelType = string;

/** A function a pack provides; the host must register it, the JS reference impl must match it. */
export interface PackFn {
  /** Dotted name as emitted in CEL, e.g. "strings16.length". */
  readonly celName: string;
  readonly params: readonly CelType[];
  readonly returns: CelType;
  /** Human-readable semantics contract (prose; the normative reference). */
  readonly semantics: string;
}

/** A branded refined type a pack introduces (e.g. decimal's `Decimal`). Phase 1 stores only the name. */
export interface BrandSpec {
  readonly brandName: string;
}

/** Identifier for a governed TypeScript form (a capability), e.g. "string.length". */
export type CapabilityId = string;

/** A row in a pack's documentation matrix: a capability and the TS surface it unlocks. */
export interface DocsMatrixRow {
  readonly capability: CapabilityId;
  readonly unlocks: readonly string[];
}

/** A declarative description of one extension pack. */
export interface PackDescriptor {
  readonly name: string;
  readonly version: string;
  /** CEL namespace all provided fns are emitted under, e.g. "strings16". */
  readonly celNamespace: string;
  readonly summary: string;
  /** Names of packs this pack requires; enabling it auto-enables these. */
  readonly dependsOn: readonly string[];
  readonly providedFns: readonly PackFn[];
  readonly brandedTypes?: readonly BrandSpec[];
  /** Capabilities for which this pack contributes a `pack` enabler. */
  readonly enables: readonly CapabilityId[];
  readonly docsMatrix: readonly DocsMatrixRow[];
}

/** Input-data domain assumption an author/integrator can assert. */
export type StringDomain = "ascii" | "bmp";

/** What a compiled zone requires of its host CEL environment. */
export interface PackRequirement {
  readonly name: string;
  readonly version: string;
}

/** What a compiled zone assumes about its input data for value-equivalence to hold. */
export interface Precondition {
  /** Stable kind discriminator, e.g. "string-domain". */
  readonly kind: string;
  /** Human-readable description, e.g. "all strings assumed BMP". */
  readonly detail: string;
}

/** The resolved pack environment threaded through compilation. */
export interface PackEnv {
  readonly enabledPacks: ReadonlySet<string>;
  readonly stringDomain?: StringDomain;
}
```

- [ ] **Step 2: Write the failing resolution test**

Create `packages/compiler/src/packs/registry.test.ts`:

```typescript
/**
 * Tests for the extension-pack registry: dependency-closure resolution and
 * build-time validation.
 *
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md §2.4
 */
import { describe, it, expect } from "vitest";
import type { PackDescriptor } from "./types.js";
import { resolvePacks, validateRegistry } from "./registry.js";

/** Fixture packs for tests — independent of the real (empty) PACK_REGISTRY. */
function fixture(over: Partial<PackDescriptor> & { name: string }): PackDescriptor {
  return {
    version: "1.0.0",
    celNamespace: over.name,
    summary: `${over.name} fixture`,
    dependsOn: [],
    providedFns: [],
    enables: [],
    docsMatrix: [],
    ...over,
  };
}

const decimal = fixture({ name: "decimal" });
const financial = fixture({ name: "financial", dependsOn: ["decimal"] });
const fixtureMap = new Map<string, PackDescriptor>([
  ["decimal", decimal],
  ["financial", financial],
]);

describe("resolvePacks — transitive dependency closure", () => {
  it("returns the requested pack when it has no deps", () => {
    const r = resolvePacks(["decimal"], fixtureMap);
    expect(r.ok).toBe(true);
    if (r.ok) expect([...r.enabled].sort()).toEqual(["decimal"]);
  });

  it("auto-enables a dependency (financial -> decimal)", () => {
    const r = resolvePacks(["financial"], fixtureMap);
    expect(r.ok).toBe(true);
    if (r.ok) expect([...r.enabled].sort()).toEqual(["decimal", "financial"]);
  });

  it("reports an unknown pack name as an error", () => {
    const r = resolvePacks(["nope"], fixtureMap);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.unknown).toEqual(["nope"]);
  });

  it("returns an empty set for no requested packs", () => {
    const r = resolvePacks([], fixtureMap);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.enabled.size).toBe(0);
  });
});
```

- [ ] **Step 3: Run to verify it fails**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing && pnpm --filter @mike-north/celscript-compiler test -- --run packs/registry`
Expected: FAIL — `Cannot find module './registry.js'`.

- [ ] **Step 4: Implement the registry resolution**

Create `packages/compiler/src/packs/registry.ts`:

```typescript
/**
 * The extension-pack registry: the canonical map of pack name -> descriptor,
 * transitive dependency resolution, and build-time validation.
 *
 * Phase 1 ships ZERO real packs. PACK_REGISTRY is empty; real packs are added
 * in later phases. The machinery is exercised by unit tests using fixtures.
 *
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md §2.4
 */
import type { PackDescriptor } from "./types.js";

/** Name -> descriptor. Empty in Phase 1. */
export const PACK_REGISTRY: ReadonlyMap<string, PackDescriptor> = new Map();

export type ResolveResult =
  | { readonly ok: true; readonly enabled: ReadonlySet<string> }
  | { readonly ok: false; readonly unknown: readonly string[] };

/**
 * Resolve a requested set of pack names to the transitive `dependsOn` closure.
 * Unknown names (not in `registry`) are collected and returned as an error.
 */
export function resolvePacks(
  requested: readonly string[],
  registry: ReadonlyMap<string, PackDescriptor> = PACK_REGISTRY,
): ResolveResult {
  const unknown: string[] = [];
  const enabled = new Set<string>();
  const stack = [...requested];
  while (stack.length > 0) {
    const name = stack.pop() as string;
    if (enabled.has(name)) continue;
    const descriptor = registry.get(name);
    if (descriptor === undefined) {
      if (!unknown.includes(name)) unknown.push(name);
      continue;
    }
    enabled.add(name);
    for (const dep of descriptor.dependsOn) stack.push(dep);
  }
  if (unknown.length > 0) return { ok: false, unknown };
  return { ok: true, enabled };
}
```

(Note: `validateRegistry` is added in Task 2 — leave it unimported until then.)

- [ ] **Step 5: Run to verify resolution tests pass**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing && pnpm --filter @mike-north/celscript-compiler test -- --run packs/registry`
Expected: the `resolvePacks` describe block PASSES. (The `validateRegistry` import at the top will currently fail to resolve — that's fixed in Task 2; if vitest errors on the missing export, comment out the `validateRegistry` import line until Task 2, then restore it.)

- [ ] **Step 6: Commit**

```bash
cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing
git add packages/compiler/src/packs/types.ts packages/compiler/src/packs/registry.ts packages/compiler/src/packs/registry.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): pack data model + transitive dependency resolution"
```

---

## Task 2: Registry validation (deps resolve, acyclic, no overlap)

**Files:**
- Modify: `packages/compiler/src/packs/registry.ts`
- Modify: `packages/compiler/src/packs/registry.test.ts`

- [ ] **Step 1: Write the failing validation tests**

Append to `packages/compiler/src/packs/registry.test.ts`:

```typescript
describe("validateRegistry — build-time invariants", () => {
  it("accepts a well-formed registry", () => {
    expect(() => validateRegistry(fixtureMap)).not.toThrow();
  });

  it("rejects an unresolved dependency", () => {
    const bad = new Map([["a", fixture({ name: "a", dependsOn: ["missing"] })]]);
    expect(() => validateRegistry(bad)).toThrow(/unknown dependency "missing"/);
  });

  it("rejects a dependency cycle", () => {
    const bad = new Map([
      ["a", fixture({ name: "a", dependsOn: ["b"] })],
      ["b", fixture({ name: "b", dependsOn: ["a"] })],
    ]);
    expect(() => validateRegistry(bad)).toThrow(/cycle/i);
  });

  it("rejects two packs enabling the same capability (overlap)", () => {
    const bad = new Map([
      ["a", fixture({ name: "a", enables: ["cap.x"] })],
      ["b", fixture({ name: "b", enables: ["cap.x"] })],
    ]);
    expect(() => validateRegistry(bad)).toThrow(/overlapping/i);
  });

  it("the real PACK_REGISTRY is valid (empty in Phase 1)", () => {
    expect(() => validateRegistry(PACK_REGISTRY)).not.toThrow();
  });
});
```

Ensure the test file imports `PACK_REGISTRY` and `validateRegistry`:

```typescript
import { PACK_REGISTRY, resolvePacks, validateRegistry } from "./registry.js";
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing && pnpm --filter @mike-north/celscript-compiler test -- --run packs/registry`
Expected: FAIL — `validateRegistry is not a function` / missing export.

- [ ] **Step 3: Implement `validateRegistry`**

Append to `packages/compiler/src/packs/registry.ts`:

```typescript
/**
 * Validate a pack registry's structural invariants. Intended to run in
 * celscript's own test suite so a malformed first-party pack graph fails fast
 * in CI, never at user compile time. Throws on the first violation.
 *
 * Invariants:
 *  - every `dependsOn` name resolves within the registry,
 *  - the dependency graph is acyclic,
 *  - no two packs declare an enabler for the same capability (unambiguous dispatch).
 */
export function validateRegistry(
  registry: ReadonlyMap<string, PackDescriptor>,
): void {
  // 1. All dependencies resolve.
  for (const pack of registry.values()) {
    for (const dep of pack.dependsOn) {
      if (!registry.has(dep)) {
        throw new Error(
          `Pack "${pack.name}" declares unknown dependency "${dep}".`,
        );
      }
    }
  }

  // 2. Acyclic — DFS with a recursion stack.
  const visited = new Set<string>();
  const inStack = new Set<string>();
  const visit = (name: string): void => {
    if (inStack.has(name)) {
      throw new Error(`Pack dependency cycle detected at "${name}".`);
    }
    if (visited.has(name)) return;
    inStack.add(name);
    const pack = registry.get(name);
    if (pack !== undefined) {
      for (const dep of pack.dependsOn) visit(dep);
    }
    inStack.delete(name);
    visited.add(name);
  };
  for (const name of registry.keys()) visit(name);

  // 3. No two packs enable the same capability.
  const owner = new Map<string, string>();
  for (const pack of registry.values()) {
    for (const cap of pack.enables) {
      const existing = owner.get(cap);
      if (existing !== undefined) {
        throw new Error(
          `Capability "${cap}" has overlapping pack enablers: "${existing}" and "${pack.name}".`,
        );
      }
      owner.set(cap, pack.name);
    }
  }
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing && pnpm --filter @mike-north/celscript-compiler test -- --run packs/registry`
Expected: PASS (all of Task 1 + Task 2 tests).

- [ ] **Step 5: Commit**

```bash
cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing
git add packages/compiler/src/packs/registry.ts packages/compiler/src/packs/registry.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): registry validation (deps resolve, acyclic, no capability overlap)"
```

---

## Task 3: `PACK_REQUIRED` diagnostic code + builder

**Files:**
- Modify: `packages/compiler/src/diagnostics.ts:81` (add the code)
- Create: `packages/compiler/src/packs/dispatch.ts`
- Create: `packages/compiler/src/packs/dispatch.test.ts`

- [ ] **Step 1: Add the diagnostic code**

In `packages/compiler/src/diagnostics.ts`, inside `DIAGNOSTIC_CODES`, immediately before `INTERNAL_UNHANDLED: "CEL999",`, add:

```typescript
  /** A governed TypeScript form was used without any enabler that would make
   *  it value-equivalent. The message enumerates every available exit
   *  (statically-safe form, an input-domain assertion, or enabling a pack). */
  PACK_REQUIRED: "CEL023",
```

- [ ] **Step 2: Write the failing builder test**

Create `packages/compiler/src/packs/dispatch.test.ts`:

```typescript
/**
 * Tests for ordered-enabler dispatch and the PACK_REQUIRED diagnostic builder.
 *
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md §3.2
 */
import { describe, it, expect } from "vitest";
import { DIAGNOSTIC_CODES } from "../diagnostics.js";
import { packRequiredDiagnostic, chooseEnabler } from "./dispatch.js";
import type { Capability, Enabler } from "./dispatch.js";

const RANGE = { start: 0, end: 1 } as const;

describe("packRequiredDiagnostic", () => {
  it("emits CEL023 and lists every exit", () => {
    const d = packRequiredDiagnostic(
      "`s.substring` on arbitrary text",
      ["statically bound the indices", "assert `assumeStringDomain`", "enable the `advanced-strings` pack"],
      RANGE,
    );
    expect(d.code).toBe(DIAGNOSTIC_CODES.PACK_REQUIRED);
    expect(d.severity).toBe("error");
    expect(d.message).toContain("statically bound the indices");
    expect(d.message).toContain("assert `assumeStringDomain`");
    expect(d.message).toContain("enable the `advanced-strings` pack");
  });
});

describe("chooseEnabler — base < domain-assertion < pack precedence", () => {
  const baseEnabler: Enabler = { kind: "base-conditional", applies: (env) => env.baseOk === true };
  const domainEnabler: Enabler = { kind: "domain-assertion", applies: (env) => env.domainOk === true };
  const packEnabler: Enabler = { kind: "pack", packName: "p", applies: (env) => env.packs.has("p") };
  const cap: Capability = {
    id: "demo.cap",
    label: "demo",
    enablers: [baseEnabler, domainEnabler, packEnabler],
  };

  it("prefers base when applicable", () => {
    const r = chooseEnabler(cap, { baseOk: true, domainOk: true, packs: new Set(["p"]) });
    expect(r?.kind).toBe("base-conditional");
  });

  it("falls to domain-assertion when base does not apply", () => {
    const r = chooseEnabler(cap, { baseOk: false, domainOk: true, packs: new Set(["p"]) });
    expect(r?.kind).toBe("domain-assertion");
  });

  it("falls to pack when only the pack applies", () => {
    const r = chooseEnabler(cap, { baseOk: false, domainOk: false, packs: new Set(["p"]) });
    expect(r?.kind).toBe("pack");
  });

  it("returns null (reject) when no enabler applies", () => {
    const r = chooseEnabler(cap, { baseOk: false, domainOk: false, packs: new Set() });
    expect(r).toBeNull();
  });
});
```

- [ ] **Step 3: Run to verify it fails**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing && pnpm --filter @mike-north/celscript-compiler test -- --run packs/dispatch`
Expected: FAIL — `Cannot find module './dispatch.js'`.

- [ ] **Step 4: Implement dispatch + builder**

Create `packages/compiler/src/packs/dispatch.ts`:

```typescript
/**
 * Ordered-enabler dispatch and the PACK_REQUIRED diagnostic builder.
 *
 * A capability (a governed TS form) lists its enablers in preference order:
 * base-conditional -> domain-assertion -> pack. Dispatch returns the first
 * applicable enabler, or null to reject (the caller then emits PACK_REQUIRED
 * enumerating every exit).
 *
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md §3.2
 */
import {
  DIAGNOSTIC_CODES,
  createDiagnostic,
  type Diagnostic,
  type SourceRange,
} from "../diagnostics.js";

/** Minimal view of the enablement environment an enabler predicate inspects. */
export interface EnablerEnv {
  readonly baseOk?: boolean;
  readonly domainOk?: boolean;
  readonly packs: ReadonlySet<string>;
}

export type EnablerKind = "base-conditional" | "domain-assertion" | "pack";

export interface Enabler {
  readonly kind: EnablerKind;
  /** For `pack` enablers, the pack whose presence is required. */
  readonly packName?: string;
  /** Whether this enabler applies in the given environment. */
  readonly applies: (env: EnablerEnv) => boolean;
}

export interface Capability {
  readonly id: string;
  /** Human-readable label for diagnostics, e.g. "`s.substring` on arbitrary text". */
  readonly label: string;
  /** Enablers in preference order (cheapest/most-portable first). */
  readonly enablers: readonly Enabler[];
}

/** Return the first applicable enabler (preference order), or null to reject. */
export function chooseEnabler(cap: Capability, env: EnablerEnv): Enabler | null {
  for (const enabler of cap.enablers) {
    if (enabler.applies(env)) return enabler;
  }
  return null;
}

/**
 * Build the multi-exit PACK_REQUIRED diagnostic. `exits` are short phrases,
 * each describing one way to make the form compile.
 */
export function packRequiredDiagnostic(
  formLabel: string,
  exits: readonly string[],
  range: SourceRange,
  helpUri?: string,
): Diagnostic {
  const message =
    `${formLabel} is rejected because no enabled capability makes it ` +
    `value-equivalent. To compile it: ${exits.join("; ")}.`;
  return createDiagnostic(
    DIAGNOSTIC_CODES.PACK_REQUIRED,
    message,
    range,
    "error",
    helpUri,
  );
}
```

(`SourceRange` is `{ start: number; end: number }`, exported from `packages/compiler/src/diagnostics.ts`.)

- [ ] **Step 5: Run to verify it passes**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing && pnpm --filter @mike-north/celscript-compiler test -- --run packs/dispatch`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing
git add packages/compiler/src/diagnostics.ts packages/compiler/src/packs/dispatch.ts packages/compiler/src/packs/dispatch.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): PACK_REQUIRED diagnostic (CEL023) + ordered-enabler dispatch"
```

---

## Task 4: Compile options (`packs`, `assumeStringDomain`) + name validation

**Files:**
- Modify: `packages/compiler/src/compile.ts:12-40` (extend `CompileOptions`), and the body of `compile()` (`compile.ts:191+`)
- Modify: `packages/compiler/src/compile.test.ts` (add a describe block)

- [ ] **Step 1: Write the failing test**

Append to `packages/compiler/src/compile.test.ts` (it already imports `compile` and `DIAGNOSTIC_CODES`; if not, add `import { DIAGNOSTIC_CODES } from "./diagnostics.js";`):

```typescript
describe("compile — pack options validation (Phase 1)", () => {
  const src =
    `import { expr } from "@mike-north/celscript-core";\n` +
    `export default expr((ctx) => ctx.role === "admin");`;

  it("compiles unchanged with no pack options", () => {
    const r = compile(src);
    expect(r.zones[0]?.cel).toBe('role == "admin"');
    expect(r.diagnostics).toHaveLength(0);
  });

  it("accepts an empty packs array", () => {
    const r = compile(src, { packs: [] });
    expect(r.zones[0]?.cel).toBe('role == "admin"');
  });

  it("rejects an unknown pack name with a top-level diagnostic", () => {
    const r = compile(src, { packs: ["no-such-pack"] });
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.diagnostics.some((d) => d.message.includes("no-such-pack"))).toBe(true);
  });

  it("accepts a string-domain assumption without error", () => {
    const r = compile(src, { assumeStringDomain: "bmp" });
    expect(r.zones[0]?.cel).toBe('role == "admin"');
    expect(r.diagnostics).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing && pnpm --filter @mike-north/celscript-compiler test -- --run compile`
Expected: FAIL — `packs`/`assumeStringDomain` not assignable to `CompileOptions` (type error), and the unknown-pack test fails.

- [ ] **Step 3: Extend `CompileOptions`**

In `packages/compiler/src/compile.ts`, add to the `CompileOptions` interface (after `additionalFiles`):

```typescript
  /**
   * Extension packs to enable for this compilation. The integrator declares
   * which packs the target CEL runtime registers. Default: none (base envelope
   * only). Unknown names produce a top-level PACK_REQUIRED diagnostic.
   * See docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md.
   */
  readonly packs?: readonly string[];
  /**
   * Assert the input-data string domain so the compiler may lower UTF-16
   * string APIs to base CEL (value-equivalent for BMP/ASCII text). A
   * trust-boundary assertion; default: no assumption.
   */
  readonly assumeStringDomain?: import("./packs/types.js").StringDomain;
```

- [ ] **Step 4: Resolve + validate pack names in `compile()`**

At the top of `packages/compiler/src/compile.ts`, add imports:

```typescript
import { resolvePacks } from "./packs/registry.js";
import { packRequiredDiagnostic } from "./packs/dispatch.js";
import type { PackEnv } from "./packs/types.js";
```

Inside `compile()`, after `const checker = program.getTypeChecker();` (compile.ts:209) and before the zones loop, insert:

```typescript
  const resolved = resolvePacks(options.packs ?? []);
  if (!resolved.ok) {
    return {
      zones: [],
      diagnostics: [
        packRequiredDiagnostic(
          `Unknown extension pack(s): ${resolved.unknown.map((n) => `"${n}"`).join(", ")}`,
          ["pass only registered pack names to the `packs` compile option"],
          { start: 0, end: 0 },
        ),
      ],
    };
  }
  const packEnv: PackEnv = {
    enabledPacks: resolved.enabled,
    stringDomain: options.assumeStringDomain,
  };
```

(`packEnv` is consumed in Task 5. If TypeScript flags it unused until then, add a temporary `void packEnv;` and remove it in Task 5.)

- [ ] **Step 5: Run to verify it passes**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing && pnpm --filter @mike-north/celscript-compiler test -- --run compile`
Expected: PASS for the new describe block; all pre-existing compile tests still pass.

- [ ] **Step 6: Commit**

```bash
cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing
git add packages/compiler/src/compile.ts packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): packs/assumeStringDomain compile options with name validation"
```

---

## Task 5: Thread `PackEnv` + accumulators through `EmitContext` / `emitCel`

**Files:**
- Modify: `packages/compiler/src/visit.ts:188-240` (`EmitContext`), `:262-265` (`EmitResult`), `:268-290` (`emitCel`)
- Modify: `packages/compiler/src/compile.ts:225-233` (pass env, copy manifest)
- Modify: `packages/compiler/src/compile.test.ts`

- [ ] **Step 1: Write the failing test**

Append to the "pack options validation" describe block in `packages/compiler/src/compile.test.ts`:

```typescript
  it("a base-only zone reports empty requiredPacks and assumedPreconditions", () => {
    const r = compile(src, { packs: [], assumeStringDomain: "bmp" });
    expect(r.zones[0]?.requiredPacks).toEqual([]);
    expect(r.zones[0]?.assumedPreconditions).toEqual([]);
  });
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing && pnpm --filter @mike-north/celscript-compiler test -- --run compile`
Expected: FAIL — `requiredPacks`/`assumedPreconditions` do not exist on `CompiledZone`.

- [ ] **Step 3: Extend `EmitContext` and `EmitResult`**

In `packages/compiler/src/visit.ts`, add to the `EmitContext` interface (after `sources`):

```typescript
  /** Packs enabled for this compilation (resolved transitive closure). */
  readonly enabledPacks: ReadonlySet<string>;
  /** Asserted input string domain, if any. */
  readonly stringDomain?: import("./packs/types.js").StringDomain;
  /** Packs whose lowerings actually fired (drives requiredPacks). Phase 1: stays empty. */
  readonly usedPacks: Set<string>;
  /** Preconditions actually relied upon (drives assumedPreconditions). Phase 1: stays empty. */
  readonly usedPreconditions: import("./packs/types.js").Precondition[];
```

Extend the `EmitResult` interface (visit.ts:262):

```typescript
export interface EmitResult {
  readonly cel: string;
  readonly diagnostics: Diagnostic[];
  readonly sourceMap: SourceMap;
  readonly requiredPacks: import("./packs/types.js").PackRequirement[];
  readonly assumedPreconditions: import("./packs/types.js").Precondition[];
}
```

- [ ] **Step 4: Accept env in `emitCel` and populate the manifest**

Change the `emitCel` signature (visit.ts:268) to accept the env:

```typescript
export function emitCel(
  zone: CelZone,
  checker: ts.TypeChecker,
  zoneIndex: number,
  packEnv: import("./packs/types.js").PackEnv,
): EmitResult {
```

In the `ctx` object literal (visit.ts:274), add the four new fields:

```typescript
    sources: new Map([[zoneSourceFile.fileName, zoneSourceFile.text]]),
    enabledPacks: packEnv.enabledPacks,
    stringDomain: packEnv.stringDomain,
    usedPacks: new Set<string>(),
    usedPreconditions: [],
```

Replace the final `return` (visit.ts:290) with one that derives the manifest from the accumulators. The `requiredPacks` is the dependency closure of `usedPacks` (Phase 1: empty, so `[]`):

```typescript
  const requiredPacks = packRequirementsFor(ctx.usedPacks);
  return {
    cel: fragment.cel,
    diagnostics: ctx.diagnostics,
    sourceMap,
    requiredPacks,
    assumedPreconditions: [...ctx.usedPreconditions],
  };
```

Add a helper near the top of visit.ts (after imports) that maps used pack names to `PackRequirement` (name + version) via the registry, expanding the dependency closure:

```typescript
import { PACK_REGISTRY, resolvePacks } from "./packs/registry.js";
import type { PackRequirement } from "./packs/types.js";

/** Expand the set of fired packs to its dependency closure and stamp versions. */
function packRequirementsFor(usedPacks: ReadonlySet<string>): PackRequirement[] {
  if (usedPacks.size === 0) return [];
  const resolved = resolvePacks([...usedPacks]);
  const names = resolved.ok ? [...resolved.enabled] : [...usedPacks];
  return names
    .map((name) => PACK_REGISTRY.get(name))
    .filter((d): d is NonNullable<typeof d> => d !== undefined)
    .map((d) => ({ name: d.name, version: d.version }));
}
```

- [ ] **Step 5: Extend `CompiledZone` and pass env from `compile()`**

In `packages/compiler/src/compile.ts`, add to the `CompiledZone` interface (after `sourceMap`):

```typescript
  /** Packs this zone's compiled CEL requires the host environment to register. */
  readonly requiredPacks: readonly import("./packs/types.js").PackRequirement[];
  /** Input-data assumptions under which this zone's CEL is value-equivalent. */
  readonly assumedPreconditions: readonly import("./packs/types.js").Precondition[];
```

Update the `emitCel` call and `CompiledZone` construction (compile.ts:225-233):

```typescript
    const emitted = emitCel(zone, checker, zoneIndex, packEnv);
    const diagnostics = [...typeDiagnostics, ...emitted.diagnostics];
    const hasError = diagnostics.some((d) => d.severity === "error");
    const compiledZone: CompiledZone = {
      zoneRange: rangeOf(zone.exportAssignment),
      bodyRange: rangeOf(zone.body),
      cel: hasError ? null : emitted.cel,
      diagnostics,
      sourceMap: hasError ? emptySourceMap(zoneIndex) : emitted.sourceMap,
      requiredPacks: emitted.requiredPacks,
      assumedPreconditions: emitted.assumedPreconditions,
    };
```

Remove any temporary `void packEnv;` added in Task 4.

- [ ] **Step 6: Run to verify it passes**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing && pnpm --filter @mike-north/celscript-compiler test -- --run`
Expected: PASS — the new manifest test, plus ALL pre-existing tests (the backward-compat gate; existing zones now carry `requiredPacks: []` / `assumedPreconditions: []`).

- [ ] **Step 7: Commit**

```bash
cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing
git add packages/compiler/src/visit.ts packages/compiler/src/compile.ts packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): thread PackEnv through EmitContext; emit requiredPacks/assumedPreconditions manifest"
```

---

## Task 6: Public exports + registry self-validation gate

**Files:**
- Modify: `packages/compiler/src/index.ts`
- Create: `packages/compiler/src/packs/registry-integrity.test.ts`

- [ ] **Step 1: Write the failing exports + integrity test**

Create `packages/compiler/src/packs/registry-integrity.test.ts`:

```typescript
/**
 * Guards that the real first-party PACK_REGISTRY satisfies all structural
 * invariants. This is the CI gate that catches a malformed pack graph before
 * it ever reaches a user compile. (Empty registry in Phase 1; meaningful as
 * packs are added in later phases.)
 */
import { describe, it, expect } from "vitest";
import { PACK_REGISTRY, validateRegistry } from "./registry.js";

describe("PACK_REGISTRY integrity", () => {
  it("passes validateRegistry", () => {
    expect(() => validateRegistry(PACK_REGISTRY)).not.toThrow();
  });
});
```

Add a public-export assertion to the existing `packages/compiler/src/compile.test.ts` (or wherever public API is tested). If there is no such test, add this to `compile.test.ts`:

```typescript
describe("public API — pack manifest types are exported", () => {
  it("re-exports PackRequirement/Precondition/StringDomain from the package root", async () => {
    const mod = await import("./index.js");
    // Types are erased at runtime; assert the module imports without error and
    // that a compiled zone exposes the manifest shape (structural smoke test).
    const r = (await import("./compile.js")).compile(
      `import { expr } from "@mike-north/celscript-core";\nexport default expr((c) => true);`,
    );
    expect(Array.isArray(r.zones[0]?.requiredPacks)).toBe(true);
    expect(Array.isArray(r.zones[0]?.assumedPreconditions)).toBe(true);
    expect(mod).toBeDefined();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing && pnpm --filter @mike-north/celscript-compiler test -- --run packs/registry-integrity compile`
Expected: the integrity test PASSES already (empty registry is valid); the export test PASSES structurally. If the export test fails because `index.js` doesn't surface the types, proceed to Step 3. (Type-only re-exports won't change runtime, so this test is a structural smoke test; the real check is `build`/`typecheck` in Step 4.)

- [ ] **Step 3: Add public type re-exports**

In `packages/compiler/src/index.ts`, add:

```typescript
export type {
  PackRequirement,
  Precondition,
  StringDomain,
  PackDescriptor,
} from "./packs/types.js";
```

- [ ] **Step 4: Run full build + typecheck + tests**

Run:
```bash
cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing
pnpm --filter @mike-north/celscript-compiler typecheck
pnpm --filter @mike-north/celscript-compiler test -- --run
pnpm --filter @mike-north/celscript-compiler lint
pnpm --filter @mike-north/celscript-compiler build
```
Expected: all PASS. The build confirms the type-only re-exports resolve.

- [ ] **Step 5: Commit**

```bash
cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing
git add packages/compiler/src/index.ts packages/compiler/src/packs/registry-integrity.test.ts packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): export pack manifest types; add PACK_REGISTRY integrity gate"
```

---

## Task 7: Changeset + clean verification

**Files:**
- Create: `.changeset/extension-packs-framework-core.md`

- [ ] **Step 1: Write the changeset**

Create `.changeset/extension-packs-framework-core.md`:

```markdown
---
"@mike-north/celscript-compiler": minor
---

Add the extension-pack framework core (Phase 1, additive): `compile()` now accepts `packs` and `assumeStringDomain` options, and each compiled zone reports a `requiredPacks` + `assumedPreconditions` manifest. Introduces the pack registry (with transitive dependency resolution and build-time validation), the capability/ordered-enabler model, and the `PACK_REQUIRED` (CEL023) diagnostic. No packs ship yet and no existing output changes: with no options, every zone reports empty manifests and compiles byte-identically to before.
```

- [ ] **Step 2: Full clean verification**

Run:
```bash
cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing
pnpm --filter @mike-north/celscript-compiler test -- --run && \
pnpm --filter @mike-north/celscript-compiler lint && \
pnpm --filter @mike-north/celscript-compiler build && \
pnpm --filter @mike-north/celscript-core test -- --run
```
Expected: all PASS. (Run `/clean_blt` if available for a from-scratch build.)

- [ ] **Step 3: Commit**

```bash
cd /Users/mnorth/Development/celscript/.worktrees/js-string-indexing
git add .changeset/extension-packs-framework-core.md
git commit --author="Mike North <michael.l.north@gmail.com>" -m "chore: changeset for extension-packs framework core"
```

---

## After implementation

- This is **Phase 1 of 4**. Phase 2 (string base tier: `BmpString`/`AsciiString` + `assumeStringDomain` lowerings, folding in #98) is the first real consumer of these rails and will validate end-to-end gating in a real zone. Phases 3 (`advanced-strings` pack) and 4 (`decimal` pack) follow.
- Open a PR per the repo workflow, request Copilot review, schedule `/check_pr_later`.
- The capability registry's lowering hooks (which consume `ts.Node`) are intentionally deferred to Phase 2 — Phase 1 ships the rails and proves them with unit tests + the backward-compat gate.
```
