# Plan: advanced-strings Pack — Phase 3b (index-query pack enablement)

**Date:** 2026-06-03
**Issue context:** #89 (JS-compatible string indexing) via the extension-packs framework
**Design ref:** `docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md` §5.3
**Builds on:** Phase 3a (#112, merged) — `strings16.length` host fn + `.length` pack lowering.

## Summary

Phase 3b pack-enables **`indexOf` / `lastIndexOf`** on arbitrary (non-BMP) text via
new `strings16.indexOf` / `strings16.lastIndexOf` Go host functions returning
**UTF-16 code-unit indices** (the value JS computes; base CEL's code-point indexing
diverges on astral text).

## The P1 constraint that shapes scope (read first)

The provisional Phase 3b scope imagined pack-enabling the full index-method set
(`substring`/`slice`/`charAt`/`indexOf`/`lastIndexOf`). Investigation surfaced a
**hard value-equivalence (P1) wall** that splits that set in two:

- **A CEL `string` is, by spec, a sequence of Unicode code points.** A *lone surrogate*
  (e.g. `"\uD83D"`) is **not** a valid Unicode scalar value and therefore has **no valid
  CEL string representation**.
- JS `substring`/`slice`/`charAt` operate on UTF-16 **code units** and will happily cut
  *between* a surrogate pair, yielding a lone-surrogate string. Example:
  `"a👋b".substring(0,2)` → `"a\uD83D"` (a + lone high surrogate). There is **no CEL string
  value equal to that** — so a `strings16.substring` host fn *cannot* be value-equivalent
  to JS on such inputs. Returning U+FFFD or erroring both violate P1 (JS returns a value;
  we'd return a different value or an error).

Therefore:

| Method group | Returns | Astral representability | Phase 3b treatment |
|---|---|---|---|
| `substring` / `slice` / `charAt` | a **substring** (can be a lone surrogate) | ❌ not representable | **domain-assertion-only** (unchanged from Phase 2; under BMP/ASCII no surrogate pairs exist, so already value-equivalent). NOT pack-enabled. |
| `indexOf` / `lastIndexOf` | an **int index** | ✅ always representable | **domain-assertion + pack** (this phase). |
| `split` (non-empty separator) | list of substrings, never splits a pair | ✅ | already value-equivalent on arbitrary text; **no change**. |
| relational `< <= > >=` | boolean | ✅ representable, but **prior decision: domain-only** | unchanged (convert TODO to permanent comment). |

This is consistent with the framework principle the user articulated: *a TS language
feature does not map 1:1 to a pack*. The `advanced-strings` pack enables the **capability**
"UTF-16 index query," not "every index-taking method."

## Scope

### In scope
1. **Go host fns** `strings16.indexOf`, `strings16.lastIndexOf` (UTF-16 code-unit
   semantics; `-1` not-found sentinel; 2-arg and 3-arg `fromIndex` overloads).
2. **Capability split**: new `STRING_INDEX_QUERY` (id `"string.index-query"`) for
   `indexOf`/`lastIndexOf` — domain-assertion + (pack); `STRING_INDEXED_OP`
   (`substring`/`slice`/`charAt`) stays domain-only.
3. **Registry**: `advanced-strings.enables += "string.index-query"`; `providedFns +=`
   indexOf/lastIndexOf; `docsMatrix` row.
4. **Emitter wiring**: pack-lower `indexOf`/`lastIndexOf` to `strings16.indexOf(target, …)`
   / `strings16.lastIndexOf(target, …)` (function form, receiver→first arg, mirroring
   `strings16.length`). Convert the three Phase-3b TODO comments (slice site, index-method
   site, relational site) to **permanent explanatory comments** documenting the
   lone-surrogate wall / prior decision.
5. **Tests**: compiler unit tests + wasm-gated conformance UAT.
6. Docs + changeset + clean verify + PR.

### Out of scope (explicitly)
- Pack-enabling `substring`/`slice`/`charAt` (lone-surrogate wall — would need a future
  representability story, e.g. a Bytes-returning variant; not now).
- Pack-enabling relational (prior decision: domain-only).
- `split` empty-separator code-unit splitting (niche; defer).

## Value-equivalence reference (write expected values from the JS spec, never from output)

JS `indexOf` returns a **UTF-16 code-unit** index; base CEL `indexOf` returns a code-point
(rune) index. They diverge exactly when astral chars precede the match:

```
"a👋b".indexOf("b")  // JS → 3 (code units: a=0, 👋=1,2, b=3)
                     // base CEL → 2 (runes: a=0, 👋=1, b=2)   ← the divergence the pack fixes
```

`strings16.indexOf("a👋b", "b")` MUST return `3`. `fromIndex` is also a code-unit offset.
`lastIndexOf` is the same in reverse.

## Tasks

### T1 — Go host functions (`tools/cel-eval-go/main.go`)  [parallel with T2]
- Add `strings16IndexOfOption()` and `strings16LastIndexOfOption()` mirroring
  `strings16LengthOption()`. Register both in `getEnv()`'s `cel.NewEnv(...)`.
- Each needs a 2-arg overload `(string, string) -> int` and a 3-arg overload
  `(string, string, int) -> int` (the `fromIndex`). Use `cel.Overload(...)` per arity.
- Semantics (replicate JS exactly):
  - Work in **UTF-16 code units**. Convert the Go string to `[]uint16` via
    `utf16.Encode([]rune(s))` (or stream-count, but a `[]uint16` is simplest and correct
    here — clarity over the micro-allocation; the `length` fn's allocation-free style was a
    review nit specific to that hot path, not a blanket rule). Convert the search string
    likewise. Implement code-unit `indexOf`/`lastIndexOf` over the `[]uint16` slices,
    honoring `fromIndex` (JS clamps: `indexOf` clamps fromIndex to `[0,len]`; `lastIndexOf`
    clamps to `[0,len]` and searches *backwards* from there, default `len`).
  - Return `types.Int(-1)` when not found. Empty-search-string JS semantics:
    `"".indexOf("")===0`, `"abc".indexOf("", 5)===3` (clamped to len), etc. — match JS.
  - Ok-check the argument types (`v.(types.String)`), return `types.NewErr(...)` on
    mismatch (consistent with the post-#112 length fn).
- Rebuild: `pnpm --filter @mike-north/celscript-cel-eval-wasm build:wasm`. Run `gofmt -l`
  (must print nothing) and `go vet ./...` in `tools/cel-eval-go`.
- Add focused Go-level reasoning in comments citing the JS spec (TC39 String.prototype.indexOf).

### T2 — Compiler capability split + pack lowering  [parallel with T1]
Files: `packages/compiler/src/packs/string-capabilities.ts`, `packs/registry.ts`,
`packs/types.ts` (if a CapabilityId union is enumerated), `visit.ts`, compiler tests.

1. **`string-capabilities.ts`**: add
   ```ts
   export const STRING_INDEX_QUERY: Capability = {
     id: "string.index-query",
     label: "UTF-16 index query (indexOf/lastIndexOf)",
     enablers: [{ kind: "domain-assertion", applies: (env) => env.domainOk === true }],
   };
   ```
   Keep `STRING_INDEXED_OP` as-is (substring/slice/charAt, domain-only). Update its
   doc-comment to name only those three and reference the lone-surrogate wall for why
   indexOf/lastIndexOf split off.
2. **`registry.ts`** `ADVANCED_STRINGS`:
   - `enables: ["string.length", "string.index-query"]`
   - `providedFns += { celName: "strings16.indexOf", params: ["string","string"], returns: "int", semantics: "JS s.indexOf(search[, from]) — UTF-16 code-unit index." }` and the `lastIndexOf` analogue. (Match the existing `providedFns` shape; if `params` can't express optional arity, document the optional `fromIndex` in `semantics`.)
   - `docsMatrix += { capability: "string.index-query", unlocks: ["`s.indexOf`/`s.lastIndexOf` on arbitrary/astral text (UTF-16 indices)"] }`.
3. **`visit.ts`** STRING_METHOD_MAP index-method site (~1918): branch the capability by
   method. Define `const STRING_INDEX_QUERY_METHODS: ReadonlySet<string> = new Set(["indexOf","lastIndexOf"])`.
   - For `indexOf`/`lastIndexOf`: use `withPackEnablers(STRING_INDEX_QUERY, ctx.enabledPacks)`;
     on `enabler.kind === "pack"`, `ctx.usedPacks.add(...)` and emit
     `<celNamespace>.<method>(<target>, <args…>)` (function form — receiver becomes first
     arg; mirror the `.length` pack branch at ~487). Domain-assertion path unchanged
     (emits the base CEL method form + records precondition).
   - For `substring`/`slice`/`charAt`: keep `STRING_INDEXED_OP`, domain-only. Replace the
     `// TODO (Phase 3b)` at ~1924 and the slice site ~1322 with a permanent comment:
     these are slice-returning and cannot be pack-enabled (lone-surrogate representability
     wall — see plan/spec); they remain BMP/ASCII-domain-only.
   - Pack-path arg handling for indexOf/lastIndexOf must reuse the SAME arg validation /
     int-coercion the domain path uses (the `fromIndex` int() rule from G2). Do not bypass
     `validateStringMethodBounds`/arg checks — the pack changes *indexing semantics*, not
     *argument typing*.
4. **Relational site** (~6570): convert the `// TODO (Phase 3b)` to a permanent comment —
   relational is intentionally domain-only by prior design decision (a future
   `strings16.compare` pack capability could lift it; not now).
5. **`visit.ts` top TODO (~40)**: update — index-query is now wired; remaining unwired-by-design
   sites are the slice-returning ops (wall) and relational (decision).
6. **Compiler unit tests** (alongside existing pack/string tests):
   - With `packs: ["advanced-strings"]`: `s.indexOf("x")` on a plain `string` lowers to
     `strings16.indexOf(s, "x")`; `s.lastIndexOf("x", n)` → `strings16.lastIndexOf(s, "x", n)`;
     `usedPacks`/`requiredPacks` includes `advanced-strings`.
   - WITHOUT the pack but with a BMP/ASCII domain: still lowers to base CEL `s.indexOf(...)`
     + records the string-domain precondition (regression guard — domain path intact).
   - Negative: `s.substring(0,2)` / `s.slice(0,2)` / `s.charAt(0)` on a plain `string`
     **still** emit `PACK_REQUIRED` **even with `advanced-strings` enabled** — and the
     diagnostic's exits do NOT advertise advanced-strings (proving the wall;
     `packExitsFor("string.indexed-op", …)` is empty because the pack doesn't enable it).
   - Negative: bad `fromIndex` (non-int dynamic number without `int()`) is still rejected
     under the pack (arg typing unchanged).

### T3 — Conformance UAT + docs + changeset + PR  [blocked by T1, T2]
- `packages/cel-eval-wasm/src/advanced-strings-index-conformance.test.ts` (wasm-gated,
  Go-skip-guard pattern from the existing `advanced-strings-conformance.test.ts`):
  - For a table of `{ s, search, from? }` cases spanning BMP + astral + combining +
    not-found + empty-search + fromIndex, compile `s.indexOf(search[, from])` and
    `s.lastIndexOf(...)` with `packs: ["advanced-strings"]`, assert compiled CEL is
    `strings16.indexOf(...)` / `strings16.lastIndexOf(...)`, wasm-eval, and assert the
    result `=== ` **native JS** `s.indexOf(search, from)` (the UTF-16 target, computed at
    test time — NOT hardcoded, NOT snapshotted). Module-level `@see` to TC39 + cel-spec.
  - Include the keystone astral case `"a👋b".indexOf("b") === 3` with a comment showing the
    base-CEL code-point answer (2) it corrects.
- Docs: update the advanced-strings pack matrix / capability docs — indexOf/lastIndexOf now
  unlocked on arbitrary text; add a short note that substring/slice/charAt remain
  BMP/ASCII-domain-only due to the lone-surrogate representability wall (so users
  understand why the pack doesn't lift them).
- Changeset (minor; the pack gains capabilities — non-breaking, additive).
- Run `/clean_blt`; fix until green. Open PR with base `main`, before/after CLI-diff blocks
  not needed (no CLI surface change), but include the P1-wall rationale in the description.

## Risks / notes
- **Empty-search & fromIndex edge cases** are the most error-prone part of the Go fns —
  the conformance table must cover them against native JS (negative test rule).
- The capability split touches the central `STRING_METHOD_MAP` dispatch; the regression
  guard (domain path still works without the pack) is essential.
- Keep emitted function form (`strings16.indexOf(s, …)`) — NOT method form — matching the
  `strings16.length(s)` precedent and the Go `cel.Function` registration.
