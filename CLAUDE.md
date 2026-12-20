# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

celscript is a pnpm/Turbo TypeScript monorepo: a restricted, typed subset of TypeScript that compiles to [Google CEL](https://github.com/google/cel-spec). Authors write `export default expr<Context>((ctx) => …)` snippets; the compiler emits a CEL string that must evaluate to the **same value** as the TypeScript would.

## Commands

```bash
pnpm install --frozen-lockfile
pnpm build                 # turbo, all packages
pnpm test                  # vitest, all packages
pnpm lint                  # eslint, all packages
pnpm typecheck             # REQUIRED separately — vitest's esbuild transform does NOT typecheck
pnpm --filter @cel-script/compiler test            # one package
pnpm --filter @cel-script/compiler exec vitest run compile.test.ts -t "name substring"   # one test
pnpm --filter demo dev     # Next.js playground on :3000
pnpm changeset status --since origin/main   # changeset check for a PR branch
```

WASM evaluator (needed to un-skip the conformance/fuzz suites; requires Go 1.24+):

```bash
cd tools/cel-eval-go && make wasm    # builds packages/cel-eval-wasm/dist/cel-eval.wasm
pnpm --filter @cel-script/cel-eval-wasm test
```

Without the `.wasm` artifact those suites skip silently and report green — do not mistake that for coverage. CI runs them via the `conformance` job in `.github/workflows/build-cel-wasm.yml`.

## The spec is normative

`spec/` governs all behavior; when docs and spec conflict, the spec wins. Read `spec/README.md` first, then:

- `spec/00-principles.md` — the five principles every decision traces to. **P1 (value equivalence)** is the load-bearing one: the TS function and the compiled CEL must produce identical values, or both error. Never silently widen the supported subset — if a form can't preserve equivalence, reject it with a diagnostic that names the closest surviving form.
- `spec/10-subset.md` — accept/reject decisions. `spec/20-lowering.md` — the exact CEL output per form, including the determinism contract and fresh-`__tN` name rules. `spec/30-authoring-surfaces.md` — diagnostic catalog (CEL001–CEL025, stable across all surfaces) and the three-surface model.

Behavior changes must update the spec in the same PR (with rationale). Implementing behavior the spec doesn't define is itself a defect — spec leads, implementation follows.

## Architecture

**The compiler is the validation kernel.** `packages/compiler` exposes `compile(source, options) → { zones, diagnostics }`. The ESLint plugin, TS Language Service plugin, and the demo are thin adapters that locate zones, invoke the compiler, and map `Diagnostic[]` into their surface's format. Never reimplement accept/reject logic in an adapter; never push to runtime a failure that is predictable at compile time.

- `packages/compiler/src/visit.ts` (~10k lines) is the entire emitter — a recursive visitor producing `Fragment`s (CEL text + sourcemap entries). `compile.ts` orchestrates: builds a `ts.Program`, extracts zones, runs type-aware checks when a `Context` type exists.
- **Dual host modes**: Node uses the real `lib.es5.d.ts`; the browser (playground) uses `SYNTHETIC_LIB_DTS` in `compile.ts`. That synthetic lib must mirror the subset's method surface exactly — a typed method that works under Node but emits `CEL022 TS2339` under `host: "browser"` means a declaration is missing there. `apps/demo/lib/templates.test.ts` compiles every playground template under both hosts to guard this.
- `packages/core` is the only end-user import: `expr()`/`celFn()` markers (runtime identity; `.eval()` runs the author's original function), plus branded `Timestamp`/`Duration`/`Bytes`/`BmpString`/`AsciiString`. The compiler has its own ambient copy of these types (`AMBIENT_DTS` in `compile.ts`) — keep them in sync.
- `packages/cel-eval-wasm` + `tools/cel-eval-go` — cel-go compiled to WASM, the reference evaluator. The Go host must register exactly what emitted CEL needs: `strings`, `math`, `bindings` extensions plus the `strings16.*` host functions for the `advanced-strings` pack.
- `packages/analyzer` (decision-tree extraction for the demo), `packages/chip-ast` (visual-editor AST), `apps/demo` (playground; `synthesizeZone` wraps the editor panes into a full snippet, opening typed zones with `const { … } = ctx;`).

## Emitter invariants (each guards a past P1/parse bug)

- **Emitted identifiers**: every TS name that becomes a CEL identifier (bind names, macro variables, context fields) must pass `isValidCelIdentifier` — CEL grammar `[A-Za-z_][A-Za-z0-9_]*` AND not a CEL reserved word (`as`, `loop`, `namespace` are legal TS but reserved CEL). Member access on non-root receivers lowers to index form (`obj["loop"]`) instead; top-level context fields have no index spelling and must reject (CEL024).
- **Synthetic `__tN` names**: `freshBindName` skips any `__tN` the author wrote (zone + inlined helper files) — reusing one silently captures author references.
- **Precedence**: any lowering that replaces an atomic TS form (a call, a `?.` chain, a `??`) with a non-atomic CEL body must parenthesize via `parenthesizeForContext` / `celLoosestTopLevelTier`. Past bugs: `!arr.includes(v)` → `(!v) in arr`; helper body `a || b` under `&&`.
- **Trivial receivers** (`isTrivialReceiverExpression`): the gate for bind elision. Identity binds (`cel.bind(N, N, …)`) elide; trivial celFn arguments substitute instead of binding; trivial `?.`/`??` receivers emit guarded ternaries with no bind. Re-evaluating a trivial expression is free because CEL is side-effect-free.
- **String representability**: lone UTF-16 surrogates reject (CEL strings are code-point sequences); string literals emit via `JSON.stringify` (valid CEL escaping for everything else).

## Testing discipline

- **Tests first; expected CEL is hand-written from the spec, never captured from output.** A failing conformance test is a compiler bug, not a fixture to regenerate. No snapshots.
- The strongest guarantee is **differential**: `packages/cel-eval-wasm/src/*-conformance.test.ts` compile TS → CEL → evaluate in real cel-go → compare against JS semantics; `differential-fuzz.test.ts` (fast-check, fixed seed, `FUZZ_RUNS` env to soak) generates random typed expressions and asserts JS ≡ CEL. When changing lowerings, run these — and consider whether the fuzz grammar should cover the new form.
- `packages/compiler/src/docs-snippets.test.ts` compiles every complete `expr` snippet in `README.md` and `docs/embedding-guide.md` and exact-matches adjacent ```cel blocks — update docs and code together or it fails.
- The demo's CEL display formatter (`apps/demo/components/cel-output.tsx`) feeds the Copy button; it must never alter CEL semantics (quoted map keys ≠ identifier keys; no defensive semicolons).

## Workflow

- Add a changeset for any consumer-visible package change (`.changeset/*.md`; publishes to npmjs.com as `cel-script` and `@cel-script/*` via trusted publishing).
- Keep changes small; avoid formatting churn in `visit.ts` and `compile.test.ts` (large files with Prettier drift).
- Comment only semantic boundaries, spec rationale, or non-obvious TS↔CEL equivalences.
- Stacked PR branches base on their parent, not `main`; verify PR health with `gh pr view <n> --json mergeStateStatus,mergeable,statusCheckRollup,reviewDecision`.
