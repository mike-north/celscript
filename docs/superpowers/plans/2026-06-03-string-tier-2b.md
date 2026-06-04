# Extension Packs — Phase 2b (string relational ordering + #98 ASCII case/trim) Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) tracking.

**Goal:** Two pure, additive unlocks of currently-rejected string forms, gated on the Phase 2 string-domain assertion: (1) string relational ordering `<`/`<=`/`>`/`>=` under any BMP/ASCII assertion; (2) `toLowerCase`/`toUpperCase`/`trim` under an ASCII assertion (closing issue #98).

**Architecture:** Reuse the Phase 2 machinery (`stringDomainOf`, `recordStringDomainPrecondition`, `chooseEnabler`, the capability pattern). Relational ordering is **BMP-sufficient** (for BMP, code-unit value == code-point value → ordering agrees) and uses the existing `domainOk`. #98 case/trim is **ASCII-required** (JS does full-Unicode case-mapping/whitespace-trimming; CEL `lowerAscii`/`upperAscii`/`trim` match JS only for ASCII content), so a new `asciiOk` flag is added to `EnablerEnv`; the site sets it = resolved domain is `"ascii"`. Both unlock currently-*rejected* forms — non-breaking. When an unlock fires, the zone records a `string-domain` precondition.

**Tech Stack:** TS strict; vitest. Worktree `/Users/mnorth/Development/celscript/.worktrees/string-tier-2b`, branch `claude/string-tier-2b` (stacked on Phase 2 #110). Commands: `pnpm --filter @mike-north/celscript-compiler {typecheck,test -- --run,lint,build}`. Author `Mike North <michael.l.north@gmail.com>`, no AI trailers. Prefix shell commands with `cd` to the worktree.

**Verified CEL semantics (the value-equivalence basis):**
- Relational: CEL string `<` is Unicode code-point order; for BMP, code unit == code point, so it equals JS UTF-16-code-unit order.
- `lowerAscii`/`upperAscii`: case-convert only `A–Z`↔`a–z`; ASCII has no other case pairs, so they equal JS `toLowerCase`/`toUpperCase` for ASCII-only strings.
- CEL `trim` (Go `unicode.IsSpace`: `\t\n\v\f\r` + space) equals JS `trim`'s whitespace removal for ASCII-only strings (the two sets diverge only on non-ASCII whitespace like NBSP/U+FEFF/U+0085).

**Integration points (verified; confirm before editing):**
- Relational rejection: `validateRelationalComparison` (`visit.ts` ~6477), the `if (leftFamily === "string")` branch that pushes `DISALLOWED_SYNTAX`. Called from the `<`/`<=`/`>`/`>=` operator cases (~951-955). Returning `true` lets the downstream operator emit proceed.
- `toLowerCase`/`toUpperCase` rejection: `visit.ts` ~1789. `trim` rejection: ~1820. Both in `emitCall`'s string-method preflight, before `STRING_METHOD_MAP`. `target` is the receiver expression.
- Phase 2 helpers (in `visit.ts`): `stringDomainOf(checker, expr, ctx)`, `recordStringDomainPrecondition(ctx, domain)`. Capabilities in `packs/string-capabilities.ts`; dispatch in `packs/dispatch.ts` (`EnablerEnv`, `chooseEnabler`, `packRequiredDiagnostic`, `STRING_DOMAIN_EXITS`).
- Emit helpers: `compose`, `wrap`, `frag`, `locOf`, `EMPTY_FRAGMENT` (match surrounding usage). Diagnostic `range` is a `{start,end}` `SourceRange`.

---

## Task 1: String relational ordering under a domain assertion

**Files:** Modify `packages/compiler/src/visit.ts` (`validateRelationalComparison`), `packages/compiler/src/packs/string-capabilities.ts`; Test `packages/compiler/src/compile.test.ts`.

- [ ] **Step 1: Add the capability.** In `string-capabilities.ts`:

```typescript
/** String relational ordering (`<`/`<=`/`>`/`>=`): UTF-16-code-unit order in JS,
 *  code-point order in CEL — equal only for BMP/ASCII operands. BMP-sufficient. */
export const STRING_RELATIONAL: Capability = {
  id: "string.relational",
  label: "relational comparison of strings",
  enablers: [{ kind: "domain-assertion", applies: (env) => env.domainOk === true }],
};
```

- [ ] **Step 2: Write failing tests** (new `describe("compile — string relational ordering (Phase 2b)")`). Derive expected CEL by hand (it's the identity operator emit). Use `compileTypedWithBrands` (Phase 2 helper) / `compile(..., { assumeStringDomain })`:

```typescript
it("rejects string relational with NO domain assertion (DISALLOWED_SYNTAX)", () => {
  const r = compileTyped("{ a: string; b: string }", "ctx.a < ctx.b");
  expect(r.zones[0]?.cel).toBeNull();
});
it("lowers string < on BmpString operands + records precondition", () => {
  const r = compileTypedWithBrands("{ a: BmpString; b: BmpString }", "ctx.a < ctx.b");
  expect(r.zones[0]?.cel).toBe("a < b");
  expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
});
it("lowers string <= under assumeStringDomain", () => {
  const r = compileTypedWithBrands("{ a: string; b: string }", "ctx.a <= ctx.b", undefined, "bmp");
  expect(r.zones[0]?.cel).toBe("a <= b");
});
// + >, >= variants; + a mixed (BmpString vs plain string under assumeStringDomain) case.
// Regression: numeric relational unchanged (ctx.x < ctx.y where x,y:number → "x < y"); Timestamp relational still lowers (native CEL ordering).
```

- [ ] **Step 3: Run to verify failure** (`-- --run "string relational ordering (Phase 2b)"`).

- [ ] **Step 4: Implement.** In `validateRelationalComparison`, replace the `if (leftFamily === "string")` unconditional rejection with a domain check on BOTH operands:

```typescript
      if (leftFamily === "string") {
        const leftDomain = stringDomainOf(ctx.checker, node.left, ctx);
        const rightDomain = stringDomainOf(ctx.checker, node.right, ctx);
        const enabler = chooseEnabler(STRING_RELATIONAL, {
          domainOk: leftDomain !== undefined && rightDomain !== undefined,
          packs: ctx.enabledPacks,
        });
        // TODO (Phase 3): handle a `pack` enabler (advanced-strings) here too.
        if (enabler?.kind === "domain-assertion" && leftDomain !== undefined && rightDomain !== undefined) {
          recordStringDomainPrecondition(ctx, leftDomain);
          recordStringDomainPrecondition(ctx, rightDomain);
          return true; // downstream emits the relational operator
        }
        ctx.diagnostics.push(
          packRequiredDiagnostic(
            `Relational \`${node.operatorToken.getText()}\` on strings (UTF-16 vs code-point ordering)`,
            STRING_DOMAIN_EXITS,
            { start: node.operatorToken.getStart(), end: node.operatorToken.getEnd() },
          ),
        );
        return false;
      }
```

Add imports to `visit.ts` if not present: `STRING_RELATIONAL` from `./packs/string-capabilities.js`. (`chooseEnabler`, `packRequiredDiagnostic`, `STRING_DOMAIN_EXITS`, `stringDomainOf`, `recordStringDomainPrecondition` already imported from Phase 2.)

- [ ] **Step 5: Run full suite + typecheck + lint.** Migrate any pre-existing test that asserted the OLD string-relational rejection: if it asserted `DISALLOWED_SYNTAX` for plain-string `<`, it now gets `PACK_REQUIRED` (CEL023) — update the code/message expectation (note why); if it intended "this should compile," add a domain assertion. Backward-compat: numeric/Timestamp/Duration relational unchanged; plain-string relational still rejects (now CEL023).

- [ ] **Step 6: Commit.**
```bash
git add packages/compiler/src/visit.ts packages/compiler/src/packs/string-capabilities.ts packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): allow string relational ordering under a BMP/ASCII domain assertion"
```

---

## Task 2: #98 — `toLowerCase`/`toUpperCase`/`trim` under an ASCII assertion

**Files:** Modify `packages/compiler/src/packs/dispatch.ts` (`EnablerEnv`), `packages/compiler/src/packs/string-capabilities.ts`, `packages/compiler/src/visit.ts` (the case/trim sites); Test `packages/compiler/src/compile.test.ts`.

- [ ] **Step 1: Extend `EnablerEnv` with `asciiOk`.** In `dispatch.ts`:

```typescript
export interface EnablerEnv {
  readonly baseOk?: boolean;
  readonly domainOk?: boolean;
  /** True when the operand's resolved string domain is the stricter `"ascii"`
   *  (required for Unicode-sensitive ops: case mapping, whitespace trim). */
  readonly asciiOk?: boolean;
  readonly packs: ReadonlySet<string>;
}
```

- [ ] **Step 2: Add capabilities + ASCII exits.** In `string-capabilities.ts`:

```typescript
/** ASCII-strict exit phrase: these ops need the stricter ASCII domain (not BMP). */
export const STRING_ASCII_EXITS: readonly string[] = [
  "type the field as `AsciiString`, or pass `assumeStringDomain: \"ascii\"`",
];

/** ASCII case mapping (`toLowerCase`/`toUpperCase` → `lowerAscii`/`upperAscii`):
 *  value-equivalent only for ASCII-only strings (no non-A–Z case pairs). */
export const STRING_ASCII_CASE: Capability = {
  id: "string.ascii-case",
  label: "ASCII case conversion",
  enablers: [{ kind: "domain-assertion", applies: (env) => env.asciiOk === true }],
};

/** ASCII whitespace trim (`trim` → CEL `trim`): the JS and CEL whitespace sets
 *  agree only for ASCII whitespace. */
export const STRING_ASCII_TRIM: Capability = {
  id: "string.ascii-trim",
  label: "ASCII whitespace trim",
  enablers: [{ kind: "domain-assertion", applies: (env) => env.asciiOk === true }],
};
```

- [ ] **Step 3: Write failing tests** (`describe("compile — #98 ASCII case/trim (Phase 2b)")`):

```typescript
it("rejects toLowerCase with no domain (CEL023)", () => {
  const r = compileTyped("{ s: string }", "ctx.s.toLowerCase()");
  expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
});
it("rejects toLowerCase under BMP (needs ASCII) with CEL023", () => {
  const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.toLowerCase()");
  expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
  const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
  expect(d?.message).toMatch(/AsciiString|ascii/);
});
it("lowers toLowerCase on AsciiString → lowerAscii() + precondition", () => {
  const r = compileTypedWithBrands("{ s: AsciiString }", "ctx.s.toLowerCase()");
  expect(r.zones[0]?.cel).toBe("s.lowerAscii()");
  expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
});
it("lowers toUpperCase under assumeStringDomain ascii → upperAscii()", () => {
  const r = compileTypedWithBrands("{ s: string }", "ctx.s.toUpperCase()", undefined, "ascii");
  expect(r.zones[0]?.cel).toBe("s.upperAscii()");
});
it("lowers trim on AsciiString → trim()", () => {
  const r = compileTypedWithBrands("{ s: AsciiString }", "ctx.s.trim()");
  expect(r.zones[0]?.cel).toBe("s.trim()");
});
it("rejects trim under BMP (needs ASCII)", () => {
  const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.trim()");
  expect(r.zones[0]?.cel).toBeNull();
});
```
(Verify the exact emitted CEL — `s.lowerAscii()` vs `lowerAscii(s)` — against how CEL string methods are composed in this file; cel-go's strings ext uses receiver-style `s.lowerAscii()`. Match the file's existing method-emit pattern.)

- [ ] **Step 4: Implement.** At the `toLowerCase`/`toUpperCase` rejection (`visit.ts` ~1789) and the `trim` rejection (~1820), replace the unconditional rejection with an ASCII-domain dispatch:

```typescript
    if (method === "toLowerCase" || method === "toUpperCase") {
      if (!typeHasStringMethodSemantics(ctx.checker, target)) { /* keep existing non-string guard */ }
      const domain = stringDomainOf(ctx.checker, target, ctx);
      const enabler = chooseEnabler(STRING_ASCII_CASE, {
        asciiOk: domain === "ascii",
        packs: ctx.enabledPacks,
      });
      if (enabler?.kind === "domain-assertion" && domain === "ascii") {
        recordStringDomainPrecondition(ctx, domain);
        const cel = method === "toLowerCase" ? "lowerAscii" : "upperAscii";
        return wrap(compose(emit(target, ctx), ".", cel, "()"), locOf(node)); // match the file's method-emit shape
      }
      ctx.diagnostics.push(
        packRequiredDiagnostic(
          `\`.${method}()\` (JS Unicode case mapping; CEL has ASCII-only)`,
          STRING_ASCII_EXITS,
          { start: node.expression.name.getStart(), end: node.expression.name.getEnd() },
        ),
      );
      return EMPTY_FRAGMENT;
    }
```

Analogous for `trim` (→ CEL `trim`, capability `STRING_ASCII_TRIM`). Confirm whether these run only for string receivers (the existing rejections already assume a string receiver via the surrounding method dispatch — preserve any non-string-receiver guard). Add imports for the new capabilities + `STRING_ASCII_EXITS`.

- [ ] **Step 5: Run full suite + typecheck + lint.** Migrate pre-existing tests that asserted the old `toLowerCase`/`toUpperCase`/`trim` rejections (now CEL023; update message/code, or add an ASCII assertion if the intent is "compiles"). Confirm: no-domain and BMP-only still reject (BMP is insufficient for #98); ASCII lowers.

- [ ] **Step 6: Commit.**
```bash
git add packages/compiler/src/packs/dispatch.ts packages/compiler/src/packs/string-capabilities.ts packages/compiler/src/visit.ts packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): lower toLowerCase/toUpperCase/trim under an ASCII domain assertion (closes #98)"
```

---

## Task 3: Docs, changeset, clean verification

**Files:** Modify `docs/supported-features.md`, `spec/10-subset.md`, `spec/20-lowering.md`, `docs/ecma262-coverage.md`, `docs/js-cel-divergences.md`; Create `.changeset/string-tier-2b.md`.

- [ ] **Step 1: Docs.** Document: string relational `<`/`<=`/`>`/`>=` lowers under any BMP/ASCII assertion (records `string-domain` precondition); `toLowerCase`/`toUpperCase`/`trim` lower under an **ASCII** assertion (`lowerAscii`/`upperAscii`/`trim`) — BMP is insufficient. Mark #98 (Unicode case/trim via native primitives — ASCII subset) as addressed for the ASCII case. In `ecma262-coverage.md`, update the relational and case/trim rows. Reference design §5. `git diff --check`.

- [ ] **Step 2: Changeset** — `.changeset/string-tier-2b.md`:
```markdown
---
"@mike-north/celscript-compiler": minor
---

String base tier follow-up: string relational ordering (`<`/`<=`/`>`/`>=`) now lowers to CEL when both operands are statically BMP/ASCII (a `BmpString`/`AsciiString` field or `assumeStringDomain`), and `toLowerCase`/`toUpperCase`/`trim` lower to CEL `lowerAscii`/`upperAscii`/`trim` under the stricter ASCII assertion (`AsciiString` or `assumeStringDomain: "ascii"`) — closing the ASCII portion of #98. Without the required assertion these forms continue to reject (with the `PACK_REQUIRED` diagnostic pointing at the assertion). Zones record a `string-domain` entry in `assumedPreconditions` when these fire.
```

- [ ] **Step 3: Clean verification** (compiler typecheck + test + lint + build; core test + lint). All green.

- [ ] **Step 4: Commit.**
```bash
git add docs spec .changeset/string-tier-2b.md
git commit --author="Mike North <michael.l.north@gmail.com>" -m "docs: string relational + ASCII case/trim — spec/coverage + changeset (#98)"
```

---

## After implementation
- Open a PR against `main` (Phase 2 #110 should be merged by then; if not, stacked on it). Request Copilot review; `/check_pr_later`.
- Remaining: Phase 3 — the `advanced-strings` pack (`strings16.*`) for arbitrary/astral text, adding a `pack` enabler to all the string capabilities (`.length`, index methods, relational) and bridging `PackDescriptor.enables` → `Capability`. (Non-ASCII Unicode case/trim beyond the ASCII subset would need a separate Unicode-case pack.)
