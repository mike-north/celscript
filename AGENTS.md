# celscript agent instructions

## Project shape

- This is a pnpm/Turbo TypeScript monorepo for celscript, a restricted TypeScript subset that compiles to Google CEL.
- Treat `spec/` as normative. Start with `spec/README.md`, then use `spec/10-subset.md` and `spec/20-lowering.md` for accept/reject/lowering behavior.
- The main compiler implementation and conformance tests live in `packages/compiler/src/visit.ts` and `packages/compiler/src/compile.test.ts`.
- User-facing docs in `docs/` should agree with the normative spec, but when they conflict, the spec wins.
- Go (1.24+) is required only when building `@mike-north/celscript-cel-eval-wasm` — the cel-go → WASM evaluator under `tools/cel-eval-go/` and `packages/cel-eval-wasm/`. Other packages need only Node + pnpm; `pnpm install` does not fail when Go is missing.

## Development rules

- Write tests first for behavior changes. Tests must encode the intended spec behavior or a precise desired outcome, not simply preserve current output.
- Keep functionality well commented. Add comments where they explain a semantic boundary, spec rationale, or non-obvious TypeScript/CEL equivalence.
- Prefer small, focused changes. Avoid unrelated formatting churn, especially in large files with existing Prettier drift.
- For compiler changes, add or update a Changeset when consumer-visible behavior changes.
- Do not silently widen the supported TypeScript subset. If a form cannot preserve JavaScript/CEL value equivalence, reject it with an appropriate diagnostic.

## Useful commands

- Install: `pnpm install --frozen-lockfile`
- Full build: `pnpm build`
- Full test: `pnpm test`
- Full lint: `pnpm lint`
- Typecheck: `pnpm typecheck`
- Compiler tests: `pnpm --filter @mike-north/celscript-compiler test`
- Compiler lint: `pnpm --filter @mike-north/celscript-compiler lint`
- Compiler build: `pnpm --filter @mike-north/celscript-compiler build`
- Changeset check for a PR branch: `pnpm changeset status --since <base-ref>`
- Whitespace check: `git diff --check`

## PR and stack workflow

- Keep stacked PR branches based on their parent branch, not directly on `main`.
- After rebasing a base PR, restack dependent PR branches and rerun focused verification before force-pushing with lease.
- Use `gh pr view <number> --json mergeStateStatus,mergeable,statusCheckRollup,reviewDecision,reviewRequests` to verify PR health.
