# Extension Packs — Phase 3a (`advanced-strings` pack pipeline, proven on `strings16.length`) Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) tracking.

**Goal:** Stand up the ENTIRE `advanced-strings` host-function pipeline end-to-end on the single simplest function — `strings16.length` — so `.length` on **arbitrary/astral** plain strings lowers (no domain assertion) when the `advanced-strings` pack is enabled. This is the first pack with real host functions; it bridges `PackDescriptor.enables` → `Capability` (the Phase-1 design debt) and registers a custom CEL function in the Go/wasm evaluator. Phase 3b adds the remaining `strings16.*` methods.

**Architecture (key simplification, verified):** `expr.eval(ctx)` runs the author's NATIVE arrow (`(ctx) => ctx.s.length`), and native JS `.length` is already UTF-16 — matching `strings16.length`. The compiler only emits the CEL *string*. So **no compiler import-collection and no JS-reference-impl are needed** for advanced-strings equivalence (those are only relevant for packs with explicit author-facing functions, e.g. `decimal`). The conformance UAT computes expected values directly from native JS `String.prototype.length`. The pieces:
1. **Go `cel.Function`** options registering `strings16.length(string)→int` (UTF-16 code-unit count) in the cel-eval-go env; rebuild wasm.
2. **`advanced-strings` `PackDescriptor`** added to the compiler `PACK_REGISTRY` (no longer empty) — `enables: ["string.length"]`, `celNamespace: "strings16"`.
3. **Assembly bridge** `withPackEnablers(cap, enabledPacks)` — appends a `pack` enabler to a capability for each enabled pack whose descriptor lists `cap.id` in `enables`. Called at the dispatch site.
4. **`.length` site:** handle `enabler.kind === "pack"` → emit `strings16.length(target)` + `ctx.usedPacks.add("advanced-strings")`.
5. **Conformance UAT** (wasm-gated): compile `ctx.s.length` with `packs:["advanced-strings"]`, evaluate the CEL via the wasm evaluator over BMP/astral/combining inputs, assert it equals native JS `s.length`.

**Tech Stack:** TS strict; Go (cel-go v0.28.1); vitest. Worktree `/Users/mnorth/Development/celscript/.worktrees/advanced-strings-pack`, branch `claude/advanced-strings-pack` (stacked on Phase 2b #111). Author `Mike North <michael.l.north@gmail.com>`, no AI trailers. Prefix shell commands with `cd` to the worktree.

**Integration points (verified):**
- Go env: `tools/cel-eval-go/main.go` `getEnv()` (~88-105) `cel.NewEnv(ext.Strings(), ext.Math(), ext.Encoders())`. Go module `tools/cel-eval-go/go.mod` (cel-go v0.28.1). Build: `pnpm --filter @mike-north/celscript-cel-eval-wasm build:wasm` (runs `make -C tools/cel-eval-go wasm`). Requires Go installed; the wasm UAT skips when absent.
- `PACK_REGISTRY`: `packages/compiler/src/packs/registry.ts` (currently empty `new Map()`); `validateRegistry` runs in `packs/registry-integrity.test.ts`.
- `STRING_LENGTH` capability + `chooseEnabler`: `packs/string-capabilities.ts`, `packs/dispatch.ts`. The `.length` site + its `// TODO (Phase 3)` marker: `visit.ts` ~476-494.
- Conformance UAT precedent: `packages/cel-eval-wasm/src/int-double-equivalence.test.ts` (compile → wasm-eval → assert). The `CelEvaluator` API + Go-skip guard are there.

---

## Task 1: Register `strings16.length` in the Go/wasm evaluator

**Files:** Modify `tools/cel-eval-go/main.go`; rebuild wasm. Test: a Go-side smoke (optional) + the wasm UAT lands in Task 3.

- [ ] **Step 1: Add the function option.** In `main.go`, add (near `getEnv`):

```go
import (
    // ...existing...
    "unicode/utf16"
    "github.com/google/cel-go/common/types"
    "github.com/google/cel-go/common/types/ref"
)

// strings16Length returns the JavaScript UTF-16 code-unit length of a string
// (s.length in JS), which differs from CEL size(string) (Unicode code points)
// for supplementary-plane characters. Part of the `advanced-strings` pack.
func strings16LengthOption() cel.EnvOption {
    return cel.Function("strings16.length",
        cel.Overload("strings16_length_string",
            []*cel.Type{cel.StringType}, cel.IntType,
            cel.UnaryBinding(func(v ref.Val) ref.Val {
                s, ok := v.(types.String)
                if !ok {
                    return types.NewErr("strings16.length expects a string")
                }
                return types.Int(len(utf16.Encode([]rune(string(s)))))
            }),
        ),
    )
}
```

Add `strings16LengthOption()` to the `cel.NewEnv(...)` option list in `getEnv()`.

- [ ] **Step 2: Build the wasm.**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/advanced-strings-pack && pnpm --filter @mike-north/celscript-cel-eval-wasm build:wasm`
Expected: builds successfully (requires Go). If Go is absent, note it — Task 3's UAT skip-guard covers the no-Go case, but Step 2 must succeed in a Go environment before the conformance UAT can pass; report whether Go was available.

- [ ] **Step 3: Verify via a throwaway eval** (Go available): write a tiny temporary check (or extend an existing wasm test scratch) compiling/evaluating `strings16.length("a👋b")` directly and confirm it returns `4` (a=1, 👋=2 UTF-16 units, b=1). Delete the scratch. (If no Go, skip and note.)

- [ ] **Step 4: Commit.**
```bash
cd /Users/mnorth/Development/celscript/.worktrees/advanced-strings-pack
git add tools/cel-eval-go/main.go
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(cel-eval): register strings16.length (UTF-16) host function for advanced-strings"
```
(Do NOT commit the built wasm artifact unless the repo tracks it — check `git status`; `dist/*.wasm` is likely gitignored.)

---

## Task 2: `advanced-strings` pack descriptor + assembly bridge + `.length` pack lowering

**Files:** Modify `packages/compiler/src/packs/registry.ts` (add the descriptor), `packages/compiler/src/packs/string-capabilities.ts` (the `withPackEnablers` bridge), `packages/compiler/src/visit.ts` (the `.length` site); Test `packages/compiler/src/compile.test.ts`.

- [ ] **Step 1: Write failing tests** — new `describe("compile — advanced-strings pack: .length (Phase 3a)")`:

```typescript
it("lowers .length on a plain string to strings16.length when advanced-strings is enabled (no domain assertion)", () => {
  const r = compile(
    `import { expr } from "@mike-north/celscript-core";\nexport default expr<{ s: string }>((ctx) => ctx.s.length);`,
    { packs: ["advanced-strings"] },
  );
  expect(r.zones[0]?.cel).toBe("strings16.length(s)");
  expect(r.zones[0]?.requiredPacks.some((p) => p.name === "advanced-strings")).toBe(true);
});

it("still rejects .length with no pack and no domain assertion (CEL023)", () => {
  const r = compile(
    `import { expr } from "@mike-north/celscript-core";\nexport default expr<{ s: string }>((ctx) => ctx.s.length);`,
  );
  expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
});

it("prefers the base domain-assertion path over the pack when a domain is asserted (size(), no requiredPacks)", () => {
  // base/domain-assertion enabler is earlier in preference order than the pack enabler.
  const r = compile(
    `import { expr } from "@mike-north/celscript-core";\nexport default expr<{ s: string }>((ctx) => ctx.s.length);`,
    { packs: ["advanced-strings"], assumeStringDomain: "bmp" },
  );
  expect(r.zones[0]?.cel).toBe("size(s)");
  expect(r.zones[0]?.requiredPacks.length).toBe(0);
});

it("Timestamp/Bytes .length still reject regardless of advanced-strings (non-text brand)", () => {
  const r = compile(
    `import { expr, type Bytes } from "@mike-north/celscript-core";\nexport default expr<{ b: Bytes }>((ctx) => ctx.b.length);`,
    { packs: ["advanced-strings"] },
  );
  expect(r.zones[0]?.cel).toBeNull();
});
```

- [ ] **Step 2: Run to verify failure** (`-- --run "advanced-strings pack: .length"`). Expected: `advanced-strings` is an unknown pack (registry empty) → the first test currently errors with the unknown-pack diagnostic, and `.length` doesn't yet pack-lower.

- [ ] **Step 3: Add the `PackDescriptor`.** In `packages/compiler/src/packs/registry.ts`, replace the empty `PACK_REGISTRY` with one containing `advanced-strings`:

```typescript
import type { PackDescriptor } from "./types.js";

const ADVANCED_STRINGS: PackDescriptor = {
  name: "advanced-strings",
  version: "1.0.0",
  celNamespace: "strings16",
  summary: "UTF-16-indexed string operations on arbitrary text (no BMP/ASCII assertion).",
  dependsOn: [],
  providedFns: [
    { celName: "strings16.length", params: ["string"], returns: "int", semantics: "JS s.length — UTF-16 code-unit count." },
  ],
  enables: ["string.length"],
  docsMatrix: [{ capability: "string.length", unlocks: ["`s.length` on arbitrary/astral text"] }],
};

export const PACK_REGISTRY: ReadonlyMap<string, PackDescriptor> = new Map([
  [ADVANCED_STRINGS.name, ADVANCED_STRINGS],
]);
```

(The `registry-integrity.test.ts` now validates a real pack — it must still pass: `advanced-strings` has no deps, no cycle, and is the sole enabler of `string.length`, so no overlap.)

- [ ] **Step 4: Add the assembly bridge.** In `packs/string-capabilities.ts` (or a small new `packs/assembly.ts`), add:

```typescript
import { PACK_REGISTRY } from "./registry.js";
import type { Capability, Enabler } from "./dispatch.js";

/**
 * Return `cap` with a `pack` enabler appended for each enabled pack whose
 * descriptor lists `cap.id` in its `enables`. This is the registry→dispatch
 * bridge: `PackDescriptor.enables: CapabilityId[]` becomes `pack` Enablers on
 * the capability, consulted by `chooseEnabler` (after the base/domain enablers,
 * preserving preference order: base → domain-assertion → pack).
 */
export function withPackEnablers(cap: Capability, enabledPacks: ReadonlySet<string>): Capability {
  const packEnablers: Enabler[] = [];
  for (const name of enabledPacks) {
    const descriptor = PACK_REGISTRY.get(name);
    if (descriptor?.enables.includes(cap.id)) {
      packEnablers.push({ kind: "pack", packName: name, applies: (env) => env.packs.has(name) });
    }
  }
  if (packEnablers.length === 0) return cap;
  return { ...cap, enablers: [...cap.enablers, ...packEnablers] };
}
```

- [ ] **Step 5: Wire the `.length` site.** In `visit.ts`, at the `.length` string-domain dispatch (~471), wrap the capability with `withPackEnablers` and handle the pack enabler:

```typescript
        const enabler = chooseEnabler(withPackEnablers(STRING_LENGTH, ctx.enabledPacks), {
          domainOk: domain !== undefined,
          packs: ctx.enabledPacks,
        });
        if (enabler?.kind === "domain-assertion" && domain !== undefined) {
          recordStringDomainPrecondition(ctx, domain);
          return wrap(compose("size(", target, ")"), locOf(node));
        }
        if (enabler?.kind === "pack") {
          ctx.usedPacks.add(enabler.packName);
          return wrap(compose(enabler.packName === "advanced-strings" ? "strings16" : enabler.packName, ".length(", target, ")"), locOf(node));
        }
        ctx.diagnostics.push(packRequiredDiagnostic("`s.length` on arbitrary text", STRING_DOMAIN_EXITS, { start: node.name.getStart(), end: node.name.getEnd() }));
        return EMPTY_FRAGMENT;
```

(Cleaner: emit using the pack's `celNamespace` from `PACK_REGISTRY.get(enabler.packName)?.celNamespace` rather than the inline ternary — use that. Also: note the base/domain-assertion check runs FIRST, so an asserted domain prefers `size()` — matching the preference-order test. Add `withPackEnablers` to the imports.)

Remove/keep the existing `// TODO (Phase 3)` marker (it's now resolved for `.length`).

- [ ] **Step 6: Run the full suite + typecheck + lint.** Expected: the 4 new tests pass; `registry-integrity` passes with the real pack; all pre-existing tests pass (backward-compat: no pack enabled ⇒ no pack enabler appended ⇒ identical behavior). Fix regressions.

- [ ] **Step 7: Commit.**
```bash
git add packages/compiler/src/packs/registry.ts packages/compiler/src/packs/string-capabilities.ts packages/compiler/src/visit.ts packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): advanced-strings pack — bridge PackDescriptor.enables to capabilities; lower .length to strings16.length"
```

---

## Task 3: Conformance UAT + docs + changeset + clean verify

**Files:** Create `packages/cel-eval-wasm/src/advanced-strings-conformance.test.ts`; modify `docs/supported-features.md`, `spec/10-subset.md`, `spec/90-future-work.md`; create `.changeset/advanced-strings-length.md`.

- [ ] **Step 1: Write the conformance UAT** (Go/wasm-gated; mirror `int-double-equivalence.test.ts`'s harness + skip guard). For each input, compile `ctx.s.length` with `packs:["advanced-strings"]`, evaluate the emitted CEL via the wasm `CelEvaluator` with `{ s: input }`, and assert the result equals **native JS `input.length`** (the UTF-16 reference — the value-equivalence target):

```typescript
const cases = ["", "hello", "Café", "a👋b", "👋👋", "\u{10000}\u{10FFFF}", "é", "日本語"];
// For each: compile ctx.s.length (packs: ["advanced-strings"]) → assert cel === "strings16.length(s)";
//           evaluate via wasm with { s } → assert evalResult === s.length (native JS UTF-16).
```
Assert compile produced CEL with no diagnostics first. The key proof: `strings16.length` in the Go host equals JS `.length` for astral text (e.g. `"a👋b".length === 4`).

- [ ] **Step 2: Build wasm + run** (Go required): `pnpm --filter @mike-north/celscript-cel-eval-wasm build:wasm && pnpm --filter @mike-north/celscript-cel-eval-wasm test -- --run advanced-strings-conformance`. Without Go → skips (note it).

- [ ] **Step 3: Docs.** `docs/supported-features.md`: `.length` row — with `advanced-strings` enabled, lowers to `strings16.length(s)` for arbitrary text (records `requiredPacks: ["advanced-strings"]`); changelog entry. `spec/10-subset.md`/`spec/90-future-work.md`: note the first shipped pack (advanced-strings, `.length`); #89 partially addressed (length). The P2 restatement (§4.4 of the design) becomes relevant — note advanced-strings is the first pack requiring host registration (P2 restatement now lands; coordinate with `spec/00-principles.md` if appropriate, or note it as the trigger). `git diff --check`.

- [ ] **Step 4: Changeset** — `.changeset/advanced-strings-length.md`:
```markdown
---
"@mike-north/celscript-compiler": minor
---

First extension pack with host functions: enabling the `advanced-strings` pack (`compile(src, { packs: ["advanced-strings"] })`) lowers `s.length` on arbitrary text to the host function `strings16.length(s)` (UTF-16 code units, matching JavaScript) — no BMP/ASCII assertion required. The compiled zone declares `advanced-strings` in `requiredPacks`; a conforming CEL host must register the `strings16.length` function (celscript's own Go/wasm evaluator does). Without the pack (and without a domain assertion), `s.length` continues to reject. Remaining `strings16.*` methods (substring/slice/charAt/indexOf/lastIndexOf/split) follow in a subsequent change.
```

- [ ] **Step 5: Clean verification** (compiler typecheck/test/lint/build; core test/lint; and `build:wasm` + the conformance UAT if Go is present). All green.

- [ ] **Step 6: Commit.**
```bash
git add packages/cel-eval-wasm/src/advanced-strings-conformance.test.ts docs spec .changeset/advanced-strings-length.md
git commit --author="Mike North <michael.l.north@gmail.com>" -m "test+docs: advanced-strings strings16.length conformance UAT + spec/changeset (#89)"
```

---

## After implementation
- Open a PR (stacked on #111, or on `main` if #110/#111 merged). Request Copilot review; `/check_pr_later`.
- **Phase 3b:** add `strings16.codeUnitSlice`/`indexOf`/`lastIndexOf`/`split` (Go + descriptor `providedFns`/`enables: ["string.indexed-op"]`) and the compiler lowerings — `substring`/`slice`/`charAt` via `codeUnitSlice` + argument normalization (negative handling, clamp, swap), `indexOf`/`lastIndexOf` direct, `split` direct — pack-enabling the `STRING_INDEXED_OP` capability for arbitrary text. Relational stays domain-assertion-only (no `strings16.compare`); case/trim stay deferred to a future Unicode-case pack.
