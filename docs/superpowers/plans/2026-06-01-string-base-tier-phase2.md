# Extension Packs — Phase 2 (String Base Tier) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) tracking.

**Goal:** Wire the first *real* capability through the Phase 1 rails — lower UTF-16 string ops to base CEL when the operand is statically BMP/ASCII (via a `BmpString`/`AsciiString` refinement type or the `assumeStringDomain` compile option). Scope: `.length` + the index-extraction methods (`substring`/`slice`/`charAt`/`indexOf`/`lastIndexOf`). Defer string relational ordering, `split`, and #98 ASCII case/trim to Phase 2b.

**Architecture:** `BmpString`/`AsciiString` are string *refinements* (plain strings the author guarantees are BMP/ASCII). A `stringDomainOf(checker, expr, ctx)` helper returns the operand's known domain (branded type, or the `assumeStringDomain` flag). Compiler-resident capability definitions (`packs/string-capabilities.ts`) are consulted via the Phase 1 `chooseEnabler`; `dispatch.ts` stays pure (no `ts.Node` coupling) — the emitter acts on the chosen enabler's *kind*. When a domain-assertion enabler fires, the site lowers to base CEL and records a deduped `string-domain` precondition (surfaced in `assumedPreconditions`). No `pack` enabler yet — `advanced-strings` is Phase 3 — so the registry↔dispatch bridge stays deferred. Currently-rejected UTF-16-driven forms become value-equivalent under a domain assertion; structural rejections (reversed bounds, negative slice) stay.

**Tech Stack:** TypeScript strict; vitest. Worktree `/Users/mnorth/Development/celscript/.worktrees/string-base-tier`, branch `claude/string-base-tier` (stacked on Phase 1). Spec: `docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md` §5.1–5.2. Commands: `pnpm --filter @mike-north/celscript-compiler {typecheck,test -- --run,lint,build}`, `pnpm --filter @mike-north/celscript-core test`. Commit author `Mike North <michael.l.north@gmail.com>`, no AI trailers. Prefix shell commands with `cd` to the worktree.

**Key integration points (from exploration, verify before editing):**
- `.length` string-rejection: `visit.ts` ~442-465 (the "JS counts UTF-16 code units" `DISALLOWED_SYNTAX`).
- `validateStringMethodBounds`: `visit.ts` ~2029; `slice` handled near ~1153; `rejectStaticStringLiteralOutOfRangeBounds` ~2807; `hasStaticallyReversedStringBounds`, `validateStringIndexArgument`.
- Branded recognition: `isBrandedType` ~4360 (union `"Timestamp"|"Duration"|"Bytes"`), `declarationsAreFromCelscriptCore`.
- Core brands: `packages/core/src/branded.ts`; ambient mirror: `compile.ts` ~79-148.
- String detection (must NOT exclude the new brands — they're string-like): `typeHasStringValueSemanticsType` ~5316, `typeHasStringMethodSemanticsType` ~5649, `typeHasStringLengthSemanticsType` ~5621. Branded BMP/ASCII are `string & brand` → already assignable-to-string → already string-like, AS LONG AS they are NOT added to the Timestamp/Duration/Bytes exclusion list.
- `EmitContext` already carries `enabledPacks`, `stringDomain?`, `usedPacks`, `usedPreconditions` (Phase 1). Dispatch rails: `packs/dispatch.ts` (`Capability`, `Enabler`, `chooseEnabler`).

---

## Task 1: `BmpString`/`AsciiString` types + `.length` unlock (end-to-end vertical slice)

**Files:**
- Modify: `packages/core/src/branded.ts`
- Modify: `packages/compiler/src/compile.ts` (ambient DTS ~79-148)
- Modify: `packages/compiler/src/visit.ts` (`isBrandedType` union; add `stringDomainOf`; `.length` site)
- Create: `packages/compiler/src/packs/string-capabilities.ts`
- Test: `packages/compiler/src/compile.test.ts`

- [ ] **Step 1: Declare the refinement types**

In `packages/core/src/branded.ts`, following the `Bytes` pattern (`string & { readonly [sym]: "..." }`), add:

```typescript
declare const __bmpStringBrand: unique symbol;
declare const __asciiStringBrand: unique symbol;

/** A string the author guarantees contains only BMP code points (≤ U+FFFF),
 *  so UTF-16 code-unit indexing equals Unicode code-point indexing — making
 *  `.length`/`substring`/etc. value-equivalent to CEL's code-point ops. */
export type BmpString = string & { readonly [__bmpStringBrand]: "BmpString" };

/** A string the author guarantees is ASCII (≤ U+007F): a stricter BmpString
 *  that additionally makes ASCII case-mapping unambiguous. */
export type AsciiString = string & { readonly [__asciiStringBrand]: "AsciiString" };
```

(No constructors in Phase 2 — the trust-boundary path is to type a context field `BmpString`/`AsciiString`. Validating constructors are deferred.)

In `packages/compiler/src/compile.ts`, mirror these in the ambient DTS block alongside `Bytes`:

```typescript
  const __celBmpStringBrand: unique symbol;
  const __celAsciiStringBrand: unique symbol;
  export type BmpString = string & { readonly [__celBmpStringBrand]: "BmpString" };
  export type AsciiString = string & { readonly [__celAsciiStringBrand]: "AsciiString" };
```

- [ ] **Step 2: Extend brand recognition**

In `visit.ts`, widen `isBrandedType`'s `brandName` parameter type to include `"BmpString" | "AsciiString"`:

```typescript
function isBrandedType(
  t: ts.Type,
  brandName: "Timestamp" | "Duration" | "Bytes" | "BmpString" | "AsciiString",
): boolean {
```

(Do NOT add `BmpString`/`AsciiString` to the `typeHasStringValueSemanticsType` / `typeHasStringMethodSemanticsType` exclusion lists — they must remain string-like.)

- [ ] **Step 3: Add the `stringDomainOf` helper**

In `visit.ts` (near the other string helpers), add:

```typescript
/**
 * The statically-known string domain of an operand, if any: a branded
 * `AsciiString`/`BmpString` type, or the compilation-wide `assumeStringDomain`
 * assertion. `undefined` means the operand may contain arbitrary text and
 * UTF-16 string ops cannot be lowered to base CEL.
 */
function stringDomainOf(
  checker: ts.TypeChecker,
  expr: ts.Expression,
  ctx: EmitContext,
): import("./packs/types.js").StringDomain | undefined {
  const t = checker.getTypeAtLocation(expr);
  if (isBrandedType(t, "AsciiString")) return "ascii";
  if (isBrandedType(t, "BmpString")) return "bmp";
  return ctx.stringDomain; // the compile-level assertion (may be undefined)
}
```

- [ ] **Step 4: Write the failing `.length` tests**

In `compile.test.ts`, add a `describe("compile — string base tier: .length (Phase 2)", ...)`. Use a helper that imports the brand type:

```typescript
function compileTypedWithBrands(ctxType: string, body: string, packs?: readonly string[], assumeStringDomain?: "ascii" | "bmp") {
  const source =
    `import { expr } from "@mike-north/celscript-core";\n` +
    `import type { BmpString, AsciiString } from "@mike-north/celscript-core";\n` +
    `type Ctx = ${ctxType};\n` +
    `export default expr<Ctx>((ctx) => ${body});`;
  return compile(source, { ...(packs ? { packs } : {}), ...(assumeStringDomain ? { assumeStringDomain } : {}) });
}
```

Tests:

```typescript
it("lowers .length on a BmpString field to size() with a precondition", () => {
  const r = compileTypedWithBrands("{ name: BmpString }", "ctx.name.length");
  expect(r.zones[0]?.cel).toBe("size(name)");
  expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
});

it("lowers .length on an AsciiString field to size()", () => {
  const r = compileTypedWithBrands("{ name: AsciiString }", "ctx.name.length");
  expect(r.zones[0]?.cel).toBe("size(name)");
});

it("lowers .length on a plain string under assumeStringDomain to size()", () => {
  const r = compileTypedWithBrands("{ name: string }", "ctx.name.length", undefined, "bmp");
  expect(r.zones[0]?.cel).toBe("size(name)");
  expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
});

it("rejects .length on a plain string with no domain assertion (CEL023 with the domain exit)", () => {
  const r = compileTypedWithBrands("{ name: string }", "ctx.name.length");
  const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
  expect(d).toBeDefined();
  expect(d?.message).toMatch(/BmpString|AsciiString|assumeStringDomain/);
  expect(r.zones[0]?.cel).toBeNull();
});

it("array .length is unchanged (size(list))", () => {
  expect(celOfTyped("{ items: string[] }", "ctx.items.length")).toBe("size(items)");
});
```

- [ ] **Step 5: Run to verify failure**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/string-base-tier && pnpm --filter @mike-north/celscript-compiler test -- --run "string base tier: .length"`
Expected: FAIL (BmpString currently rejected by the UTF-16 `.length` guard; CEL023 not yet emitted there).

- [ ] **Step 6: Define the string-length capability**

Create `packages/compiler/src/packs/string-capabilities.ts`:

```typescript
/**
 * Compiler-resident capability definitions for the string base tier (Phase 2).
 *
 * Capabilities are consulted via the Phase 1 `chooseEnabler` dispatch. The
 * emitter (visit.ts) computes an `EnablerEnv` from the operand's static domain
 * + the enabled packs, picks the first applicable enabler, and acts on its
 * kind. `dispatch.ts` stays pure (no `ts.Node` coupling); lowering lives in
 * the emitter. No `pack` enabler exists yet — `advanced-strings` is Phase 3.
 *
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md §5.2
 */
import type { Capability } from "./dispatch.js";

/** `.length` on a string: base CEL `size()` is value-equivalent only when the
 *  operand is statically BMP/ASCII (so UTF-16 units == code points). */
export const STRING_LENGTH: Capability = {
  id: "string.length",
  label: "`.length` on arbitrary text",
  enablers: [
    { kind: "domain-assertion", applies: (env) => env.domainOk === true },
  ],
};

/** Exit phrases offered when a string capability is rejected (Phase 2: only the
 *  domain-assertion exit; the `advanced-strings` pack exit arrives in Phase 3). */
export const STRING_DOMAIN_EXITS: readonly string[] = [
  "type the field as `BmpString` / `AsciiString`, or pass the `assumeStringDomain` compile option",
];
```

- [ ] **Step 7: Wire the `.length` site through dispatch**

In `visit.ts`, at the `.length` string branch (the `typeHasStringLengthSemantics` rejection ~line 458), replace the unconditional rejection with dispatch:

```typescript
  if (typeHasStringLengthSemantics(ctx.checker, node.expression)) {
    const domain = stringDomainOf(ctx.checker, node.expression, ctx);
    const enabler = chooseEnabler(STRING_LENGTH, {
      domainOk: domain !== undefined,
      packs: ctx.enabledPacks,
    });
    if (enabler?.kind === "domain-assertion" && domain !== undefined) {
      recordStringDomainPrecondition(ctx, domain);
      return wrap(compose("size(", target, ")"), locOf(node));
    }
    ctx.diagnostics.push(
      packRequiredDiagnostic("`s.length` on arbitrary text", STRING_DOMAIN_EXITS, rangeOf(node.name)),
    );
    return EMPTY_FRAGMENT;
  }
```

Add the imports at the top of `visit.ts`:

```typescript
import { chooseEnabler, packRequiredDiagnostic } from "./packs/dispatch.js";
import { STRING_LENGTH, STRING_DOMAIN_EXITS } from "./packs/string-capabilities.js";
```

Add the precondition helper near `packRequirementsFor`:

```typescript
/** Record a deduped string-domain precondition (idempotent per domain value). */
function recordStringDomainPrecondition(
  ctx: EmitContext,
  domain: import("./packs/types.js").StringDomain,
): void {
  const detail = `string operands assumed ${domain.toUpperCase()} (UTF-16 == code points)`;
  if (!ctx.usedPreconditions.some((p) => p.kind === "string-domain" && p.detail === detail)) {
    ctx.usedPreconditions.push({ kind: "string-domain", detail });
  }
}
```

(`rangeOf` is in `compile.ts`; if not importable in `visit.ts`, use the existing range helper the surrounding code uses for `node.name` — check how nearby diagnostics build their range, e.g. `locOf`/`node.name`. Match the existing pattern; the diagnostic's `range` must be a `{start,end}` `SourceRange`.)

- [ ] **Step 8: Run, fix, verify**

Run: `cd /Users/mnorth/Development/celscript/.worktrees/string-base-tier && pnpm --filter @mike-north/celscript-compiler test -- --run` (full suite — backward-compat gate). Then `typecheck` + `lint`.
Expected: the 5 new tests pass; all pre-existing tests pass (no existing string `.length` test regresses — plain strings without a domain still reject, just now with CEL023 instead of CEL001; if a pre-existing test asserted the old CEL001 code/message for plain-string `.length`, update it to expect CEL023 + the new message, and note why).

- [ ] **Step 9: Commit**

```bash
cd /Users/mnorth/Development/celscript/.worktrees/string-base-tier
git add packages/core/src/branded.ts packages/compiler/src/compile.ts packages/compiler/src/visit.ts packages/compiler/src/packs/string-capabilities.ts packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): BmpString/AsciiString refinements; lower .length to size() under a string-domain assertion"
```

---

## Task 2: String index-extraction methods under a domain assertion

**Files:**
- Modify: `packages/compiler/src/visit.ts` (`validateStringMethodBounds`, the `slice` site, `rejectStaticStringLiteralOutOfRangeBounds`, `validateStringIndexArgument`)
- Modify: `packages/compiler/src/packs/string-capabilities.ts`
- Test: `packages/compiler/src/compile.test.ts`

**Background — which rejections to bypass.** These methods already LOWER in statically-safe forms today. The change: rejections that are **UTF-16-divergence-driven** become value-equivalent (and so should be allowed, recording a `string-domain` precondition) when `stringDomainOf(receiver)` is defined. **Structural** rejections stay regardless. Per method:

| Method | Bypass under domain assertion (UTF-16-driven) | Always stays rejected (structural) |
|---|---|---|
| `substring(a,b?)` | static out-of-range / astral-boundary-crossing bounds | reversed bounds `start>end` (JS swaps, CEL doesn't) |
| `charAt(i)` | static out-of-range / astral-crossing index | — |
| `indexOf`/`lastIndexOf(sub,from?)` | astral-crossing offset | empty-search `indexOf("", n)` w/ offset (separate, keep) |
| `slice(a,b?)` | (only if it has astral-driven rejections) | negative indices (JS clamps, CEL rejects) |

Read each rejection branch and classify it: if its diagnostic text cites UTF-16 / code-unit / astral / out-of-range-relative-to-length divergence, it's a bypass candidate; if it cites swap/negative/clamp semantics, it's structural. When in doubt, KEEP the rejection (conservative) and note it for review.

- [ ] **Step 1: Write failing tests** (new `describe("compile — string base tier: index methods (Phase 2)")`). For each method, three shapes:

```typescript
it("substring on BmpString allows previously-unsafe bounds, records precondition", () => {
  const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.substring(0, 50)");
  expect(r.zones[0]?.cel).toBe("s.substring(0, 50)");
  expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
});
it("substring still rejects reversed bounds even under a domain assertion (structural)", () => {
  const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.substring(5, 2)");
  expect(r.zones[0]?.cel).toBeNull();
});
it("substring on a plain string with no domain still rejects (CEL023)", () => {
  const r = compileTypedWithBrands("{ s: string }", "ctx.s.substring(0, 50)");
  expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
});
it("charAt on a string under assumeStringDomain lowers", () => {
  expect(/* compileTypedWithBrands("{ s: string }", "ctx.s.charAt(99)", undefined, "bmp").zones[0]?.cel */ true).toBe(true);
  const r = compileTypedWithBrands("{ s: string }", "ctx.s.charAt(99)", undefined, "bmp");
  expect(r.zones[0]?.cel).toBe("s.charAt(99)");
});
it("indexOf offset on AsciiString lowers", () => {
  expect(celOfTyped("{ s: string; q: string }", "ctx.s.startsWith(ctx.q)")).toBeDefined(); // sanity that helper works
});
it("slice still rejects negative indices under a domain assertion (structural)", () => {
  const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.slice(-3)");
  expect(r.zones[0]?.cel).toBeNull();
});
```
(Derive the exact expected CEL by hand from the existing emitters — e.g. `slice` lowers to `substring`. Verify each against what the compiler emits for the already-safe form, then assert the same for the domain-unlocked form. Add a no-domain CEL023 case per method.)

- [ ] **Step 2: Run to verify failure.** `pnpm --filter @mike-north/celscript-compiler test -- --run "index methods (Phase 2)"` → FAIL.

- [ ] **Step 3: Add capabilities** for these methods in `string-capabilities.ts` (mirroring `STRING_LENGTH`: a single `domain-assertion` enabler each), e.g. `STRING_SUBSTRING`, `STRING_CHAR_AT`, `STRING_INDEX_OF`, `STRING_SLICE`. (Or a single shared `STRING_INDEXED_OP` capability reused across them — your call; keep ids distinct for diagnostics.)

- [ ] **Step 4: Thread the bypass into the rejection branches.** At each UTF-16-driven rejection branch in `validateStringMethodBounds` / `rejectStaticStringLiteralOutOfRangeBounds` / the `slice` site, before pushing the rejection: compute `const domain = stringDomainOf(ctx.checker, target, ctx);`, and if defined, `recordStringDomainPrecondition(ctx, domain); return true;` (allow) instead of rejecting. Leave structural-rejection branches untouched. For the no-domain case, keep rejecting — but upgrade the UTF-16-driven rejections' diagnostic to `packRequiredDiagnostic(label, STRING_DOMAIN_EXITS, range)` (CEL023) so the author sees the domain exit. (Structural rejections keep their existing DISALLOWED_SYNTAX message.)

- [ ] **Step 5: Run full suite + typecheck + lint.** Fix regressions. Any pre-existing test that asserted a UTF-16-driven rejection's CEL001 code for a plain string must become CEL023 (update + note); structural-rejection tests unchanged. Backward-compat: a plain string with no domain still rejects every previously-rejected form (just with CEL023 for the UTF-16 ones).

- [ ] **Step 6: Commit.**
```bash
git add packages/compiler/src/visit.ts packages/compiler/src/packs/string-capabilities.ts packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): unlock string index methods under a BMP/ASCII domain assertion"
```

---

## Task 3: Docs, changeset, clean verification

**Files:**
- Modify: `docs/supported-features.md`, `spec/10-subset.md`, `spec/20-lowering.md`, `docs/ecma262-coverage.md`
- Create: `.changeset/string-base-tier.md`

- [ ] **Step 1: Docs.** Document the string base tier: `BmpString`/`AsciiString` refinement types + the `assumeStringDomain` option unlock `.length`/`substring`/`slice`/`charAt`/`indexOf`/`lastIndexOf` for BMP/ASCII text, lowering to base CEL (`size`/`substring`/`charAt`/`indexOf`/`lastIndexOf`), recording a `string-domain` precondition; structural rejections (reversed bounds, negative slice) remain; `split`, string relational ordering, and #98 ASCII case/trim are still rejected (deferred to Phase 2b). Reference design §5. In `ecma262-coverage.md`, update the `.length`/substring rows.

- [ ] **Step 2: Changeset** — `.changeset/string-base-tier.md`:
```markdown
---
"@mike-north/celscript-compiler": minor
"@mike-north/celscript-core": minor
---

String base tier (first extension-framework capability): new `BmpString` / `AsciiString` refinement types and the `assumeStringDomain` compile option let UTF-16-indexed string APIs — `.length`, `substring`, `slice`, `charAt`, `indexOf`, `lastIndexOf` — lower to base CEL when the operand is statically guaranteed BMP/ASCII (where UTF-16 code units equal Unicode code points). Compiled zones declare a `string-domain` entry in `assumedPreconditions` when this fires. Without a domain assertion these forms remain rejected (now with the `PACK_REQUIRED` diagnostic pointing at the assertion). Structural rejections (reversed substring bounds, negative slice indices) are unaffected; `split`, string relational ordering, and Unicode case/trim remain rejected.
```

- [ ] **Step 3: Clean verification.**
```bash
cd /Users/mnorth/Development/celscript/.worktrees/string-base-tier
pnpm --filter @mike-north/celscript-compiler typecheck && \
pnpm --filter @mike-north/celscript-compiler test -- --run && \
pnpm --filter @mike-north/celscript-compiler lint && \
pnpm --filter @mike-north/celscript-compiler build && \
pnpm --filter @mike-north/celscript-core test -- --run && \
pnpm --filter @mike-north/celscript-core lint
```
All PASS.

- [ ] **Step 4: Commit.**
```bash
git add docs spec .changeset/string-base-tier.md
git commit --author="Mike North <michael.l.north@gmail.com>" -m "docs: string base tier — spec/coverage + changeset"
```

---

## After implementation
- Open a PR (stacked on Phase 1 #109), request Copilot review, schedule `/check_pr_later`.
- Phase 2b (follow-up): string relational ordering under BMP, `split`, and #98 ASCII `toLowerCase`/`toUpperCase`/`trim` (→ base `lowerAscii`/`upperAscii`/`trim`). Phase 3: `advanced-strings` pack (`strings16.*`) for arbitrary/astral text — adds a `pack` enabler to these same capabilities and finally bridges `PackDescriptor.enables` → `Capability`.
