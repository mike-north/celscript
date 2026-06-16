# Engineering team instructions (fleet working agreement)

The working agreement every fleet member honors when picking up celscript issues. Keep
this to ~one page; every rule traces to a real failure mode. The PM maintains it.

## The queue

1. **GitHub issues are the only work queue.** Anything not filed as an issue does not get
   built. Ranked ready list: `gh-queue.mjs list` (deadline → priority label → number).
2. **Before starting an issue, run `gh-queue.mjs ground-truth <N>`.** If safe, claim it:
   `issue-label.sh <N> add "in progress"` + `issue-comment.sh <N> "<intent>"`. Never start
   work that duplicates an open PR or another claimed issue.
3. **Labels mean what they say.** `needs-decision` (design unresolved) and `backlog`
   (deferred / blocked on a dependency) are **not for pickup** — if you think one is ready,
   ask the PM to unlabel it; don't build around it. Priority: `P0` > `P1` > unlabeled.
4. **Blocked or descoping? Say so** (`issue-comment.sh`) and release the claim
   (`issue-label.sh <N> remove "in progress"`). Never go silent on a claimed issue.

## Acceptance criteria are the contract

5. Each issue's acceptance criteria are written to be testable. Implement against them and
   say so in the PR ("criterion N → test X"). If a criterion is wrong or unachievable,
   comment on the issue **before** building around it.

## Specs are normative — celscript's load-bearing rule

6. **The spec governs; the implementation is a bug when they disagree.** The normative spec
   is `spec/00-principles.md … 30-authoring-surfaces.md`. A behavior change updates the
   matching spec/doc **in the same PR**.
7. **P1 (value equivalence) is the invariant you protect.** Evaluating a snippet as
   TypeScript and evaluating its compiled CEL on the same input must produce
   **SameValueZero-equal** results — the author's own TS tests are a valid oracle. Never
   emit a lowering that diverges; reject the form instead. **P1 takes precedence over P2**
   (portability): a faithful lowering that escapes the base envelope is emitted by default
   and marked, not suppressed.
8. **Surface unsupported user constructs as error-level diagnostics, never thrown
   exceptions or silent miscompiles** — this keeps "does it compile?" a single, uniform
   signal (see #141).

## Building and tests

9. **Tests at the right layer.** Bug fixes ship a regression test that fails pre-fix.
   Behavior touching the compiler gets differential conformance coverage (TS → CEL →
   evaluate in `cel-eval-wasm` → compare to JS), not a hand-built approximation. Derive
   expected CEL **by hand from the spec**, never by snapshotting current output.
10. **Quality gate before opening a PR:** `pnpm build && pnpm lint && pnpm typecheck &&
    pnpm test` green; run the formatter (`pnpm format`) **before** every push and re-check
    it — a format slip fails CI fast and masks test results. If a workspace package's
    `dist` is missing, build it first (the demo's lint needs workspace deps built).
11. **Changesets** are required for any published-package behavior or public-type change;
    **not** for docs, CI, the spec, or the demo app (it is `private`). Never a `major` bump
    without an issue explicitly authorizing it.

## Commits, PRs, review, merge

12. **Commit authorship:** always `--author="Mike North <michael.l.north@gmail.com>"`.
    Never add AI-attribution trailers (`Co-authored-by`, `Assisted-by`, etc.).
13. **Reference issues with `Refs #N`, never `Closes #N`/`Fixes #N`** unless the PR
    completes the issue's full acceptance criteria — closing keywords close tracking issues
    out from under the queue.
14. **Implementers stop at PR-open.** Open the PR, comment its link on the issue, and stop.
    Do **not** self-address review comments — the orchestrator runs the review cycle.
15. **Every review comment gets a reply before merge** (what you changed, or why you
    respectfully didn't) and resolve the threads you addressed.

## Hard rules

16. **Never touch release / "Version Packages" PRs** — their blocked state is a deliberate
    human release gate. Releases happen only through CI.
17. **Never flip repo visibility, publish packages locally, or add/modify repo secrets.**
18. **No internal codenames / wave numbers / agent attribution in public-facing content**
    (published package READMEs, the docs site, the demo). Repo-internal docs, issues, and
    branch names may reference them freely.
