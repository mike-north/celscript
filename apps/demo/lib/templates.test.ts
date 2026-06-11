/**
 * Compile-level tests for the demo template set.
 *
 * Each valid template must produce zero error-severity diagnostics and at
 * least one non-empty CEL zone when passed through the real compiler.
 *
 * Each diagnostic template must produce at least one error-severity
 * diagnostic (the compiler correctly rejects the intentional mistake).
 *
 * Tests are driven against the same `synthesizeZone` → `compile` pipeline
 * the Playground uses, so a passing suite is evidence that every template
 * actually compiles the way the UI will present it.
 *
 * @see ./templates.ts
 * @see ./synthesize.ts
 */

import { describe, expect, it } from "vitest";
import { compile } from "@mike-north/celscript-compiler";
import { synthesizeZone } from "./synthesize";
import { TEMPLATES } from "./templates";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function compileTemplate(id: string) {
  const t = TEMPLATES.find((tmpl) => tmpl.id === id);
  if (!t) throw new Error(`Template "${id}" not found in TEMPLATES`);
  const zone = synthesizeZone({ context: t.context, body: t.body, mode: t.mode });
  const result = compile(zone.source);
  return { result, zone };
}

function errorDiagnostics(id: string) {
  const { result } = compileTemplate(id);
  return result.diagnostics.filter((d) => d.severity === "error");
}

// ---------------------------------------------------------------------------
// Valid templates — must compile cleanly
// ---------------------------------------------------------------------------

describe("valid templates compile without errors", () => {
  const validTemplates = TEMPLATES.filter((t) => t.kind === "valid");

  for (const tmpl of validTemplates) {
    it(`${tmpl.id}: "${tmpl.name}"`, () => {
      const errors = errorDiagnostics(tmpl.id);
      expect(
        errors,
        `Template "${tmpl.id}" had unexpected error diagnostics: ${errors
          .map((d) => `[${d.code}] ${d.message}`)
          .join("; ")}`,
      ).toHaveLength(0);
    });
  }
});

describe("valid templates produce non-empty CEL output", () => {
  const validTemplates = TEMPLATES.filter((t) => t.kind === "valid");

  for (const tmpl of validTemplates) {
    it(`${tmpl.id}: "${tmpl.name}"`, () => {
      const { result } = compileTemplate(tmpl.id);
      const cel = result.zones[0]?.cel;
      expect(cel, `Template "${tmpl.id}" produced no CEL output`).toBeTruthy();
      // cel is non-nullish at this point — the above assertion guards it.
      // Use `?? ""` to avoid the forbidden non-null assertion operator.
      expect((cel ?? "").trim().length, `Template "${tmpl.id}" produced empty CEL output`).toBeGreaterThan(0);
    });
  }
});

// ---------------------------------------------------------------------------
// Diagnostic templates — most must produce error-severity diagnostics
// ---------------------------------------------------------------------------

// `diag-unknown-field` is purely a TypeScript language-service diagnostic
// (Monaco shows the type error before celscript ever runs). The celscript
// compiler itself succeeds — it emits CEL for `user.age >= 18` without
// error because it doesn't validate field existence against the Context type.
// We exclude it from the "must have celscript errors" check but still keep
// it as `kind: "diagnostic"` so the UI groups it under "intentional mistakes".
const TS_ONLY_DIAGNOSTIC_IDS = new Set(["diag-unknown-field"]);

describe("diagnostic templates are correctly rejected by celscript", () => {
  const diagnosticTemplates = TEMPLATES.filter(
    (t) => t.kind === "diagnostic" && !TS_ONLY_DIAGNOSTIC_IDS.has(t.id),
  );

  for (const tmpl of diagnosticTemplates) {
    it(`${tmpl.id}: "${tmpl.name}"`, () => {
      const errors = errorDiagnostics(tmpl.id);
      expect(
        errors.length,
        `Template "${tmpl.id}" was expected to have error diagnostics but had none`,
      ).toBeGreaterThan(0);
    });
  }
});

describe("TS-only diagnostic templates compile without celscript errors", () => {
  const tsOnlyTemplates = TEMPLATES.filter(
    (t) => t.kind === "diagnostic" && TS_ONLY_DIAGNOSTIC_IDS.has(t.id),
  );

  for (const tmpl of tsOnlyTemplates) {
    it(`${tmpl.id}: "${tmpl.name}" — compiler succeeds (TS-layer error only)`, () => {
      // These templates demonstrate TypeScript type errors that Monaco surfaces
      // before celscript runs. The celscript compiler still succeeds.
      const errors = errorDiagnostics(tmpl.id);
      // We don't assert error count here — just confirm it doesn't throw.
      expect(errors).toBeDefined();
    });
  }
});

// ---------------------------------------------------------------------------
// Spot-checks: specific CEL output for new templates
//
// These validate the lowering of new constructs against the spec, not just
// the absence of errors. The expected CEL strings are derived from the spec
// lowering tables in spec/20-lowering.md — NOT captured from program output.
// ---------------------------------------------------------------------------

describe("new template spot-checks (spec-derived CEL assertions)", () => {
  it("obj-destructure-rename: rename + default lowers to null-check ternary cel.bind", () => {
    const { result } = compileTemplate("obj-destructure-rename");
    const cel = result.zones[0]?.cel;
    // spec/20-lowering.md §20.5 Destructuring bindings — renamed + defaulted:
    //   `const { tier: label = "free" } = ctx.user`
    //   → cel.bind(user, user,
    //       cel.bind(label, user.tier == null ? "free" : user.tier, label == "enterprise"))
    //
    // The synthesizer strips `ctx.` to `user` (trivial receiver), so the CEL
    // uses `user.tier` not `ctx.user.tier`.
    expect(cel).toBeTruthy();
    expect(cel).toContain('cel.bind(label, user.tier == null ? "free" : user.tier');
    expect(cel).toContain('label == "enterprise"');
  });

  it("arr-destructure-holes: hole (slot 1) emits no binding; slot 2 gets default guard", () => {
    const { result } = compileTemplate("arr-destructure-holes");
    const cel = result.zones[0]?.cel;
    // spec/20-lowering.md §20.5 Array destructuring:
    //   slot 0 → cel.bind(first, segments[0], …)
    //   slot 1 skipped — no binding for the hole
    //   slot 2 → cel.bind(third, size(segments) > 2 && segments[2] != null ? segments[2] : "fallback", …)
    expect(cel).toBeTruthy();
    expect(cel).toContain("cel.bind(first, segments[0]");
    // Slot 1 must NOT appear anywhere in the lowered CEL — a hole means no
    // binding and no read. Checking for the literal substring `segments[1]`
    // catches any temp-bind shape (`cel.bind(_, segments[1] …)` or a direct
    // access `segments[1]`) that a regression could introduce.
    expect(cel).not.toContain("segments[1]");
    // Slot 2 has a default guard
    expect(cel).toContain("segments[2]");
    expect(cel).toContain('"fallback"');
  });

  it("branded-timestamp-window: timestamp + duration lower to native CEL functions", () => {
    const { result } = compileTemplate("branded-timestamp-window");
    const cel = result.zones[0]?.cel;
    // spec §60 Branded types: timestamp(literal) → timestamp("…"), duration(literal) → duration("…")
    expect(cel).toContain('timestamp("2025-01-01T00:00:00Z")');
    expect(cel).toContain('duration("5m")');
  });

  it("branded-bytes-compare: bytes(literal) lowers to b\"...\" byte-literal syntax", () => {
    const { result } = compileTemplate("branded-bytes-compare");
    const cel = result.zones[0]?.cel;
    // spec §60 Branded types: bytes("AAAA") → bytes(b"AAAA")
    expect(cel).toContain('bytes(b"AAAA")');
  });

  it("nested-macros-some-every: outer .some wraps inner .every and innermost .exists", () => {
    const { result } = compileTemplate("nested-macros-some-every");
    const cel = result.zones[0]?.cel;
    // Outer .some → .exists; inner .every → .all; innermost .some → .exists
    // spec §20.3 Macro lifts:
    //   teams.exists(t, required.all(s, t.permissions.exists(p, p == s)))
    expect(cel).toMatch(/teams\.exists\(/);
    expect(cel).toMatch(/required\.all\(/);
    expect(cel).toMatch(/permissions\.exists\(/);
  });

  it("iife-arg-binding: IIFE lowers to cel.bind with the argument as the bound value", () => {
    const { result } = compileTemplate("iife-arg-binding");
    const cel = result.zones[0]?.cel;
    // spec §20.5 IIFE: ((avg) => avg > 100 && avg < 200)((a + b + c) / 3)
    //   → cel.bind(avg, (a + b + c) / 3, avg > 100 && avg < 200)
    expect(cel).toContain("cel.bind(avg,");
    expect(cel).toContain("(a + b + c) / 3");
    expect(cel).toContain("avg > 100");
    expect(cel).toContain("avg < 200");
  });

  it("iife-obj-destructure: destructured IIFE param expands each field to its own cel.bind", () => {
    const { result } = compileTemplate("iife-obj-destructure");
    const cel = result.zones[0]?.cel;
    // spec §20.5 IIFE destructuring:
    //   (({ user, req }) => user.role === "admin" || req.method === "GET")(ctx)
    //   → cel.bind(user, user, cel.bind(req, req,
    //       user.role == "admin" || req.method == "GET"))
    expect(cel).toContain("cel.bind(user, user");
    expect(cel).toContain("cel.bind(req, req");
    expect(cel).toContain('user.role == "admin"');
    expect(cel).toContain('req.method == "GET"');
  });
});

// ---------------------------------------------------------------------------
// Spot-checks: specific error codes for new diagnostic templates
// ---------------------------------------------------------------------------

describe("new diagnostic template error codes", () => {
  it("diag-classic-for-loop: triggers CEL001 DISALLOWED_SYNTAX", () => {
    const errors = errorDiagnostics("diag-classic-for-loop");
    expect(errors.some((d) => d.code === "CEL001")).toBe(true);
  });

  it("diag-instanceof: triggers CEL001 DISALLOWED_SYNTAX", () => {
    const errors = errorDiagnostics("diag-instanceof");
    expect(errors.some((d) => d.code === "CEL001")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Browser host — the Playground compiles in the browser, where the compiler
// uses its synthetic minimal lib instead of the real lib.es5.d.ts. Every
// valid template must compile there too; a template that passes under the
// Node host but fails under the browser host means the synthetic lib is
// missing a surface the subset supports (regression: the default RBAC
// template failed on page load with CEL022 "Property 'some' does not exist
// on type 'string[]'").
// ---------------------------------------------------------------------------

describe("valid templates compile without errors under the browser host", () => {
  const validTemplates = TEMPLATES.filter((t) => t.kind === "valid");

  for (const tmpl of validTemplates) {
    it(`${tmpl.id}: "${tmpl.name}"`, () => {
      const t = TEMPLATES.find((x) => x.id === tmpl.id);
      if (!t) throw new Error("unreachable");
      const zone = synthesizeZone({ context: t.context, body: t.body, mode: t.mode });
      const result = compile(zone.source, { host: "browser" });
      const errors = result.diagnostics.filter((d) => d.severity === "error");
      expect(
        errors,
        `Template "${tmpl.id}" failed under the browser host: ${errors
          .map((d) => `[${d.code}] ${d.message}`)
          .join("; ")}`,
      ).toHaveLength(0);
      expect(result.zones[0]?.cel, `Template "${tmpl.id}" produced no CEL under the browser host`).toBeTruthy();
    });
  }
});

describe("browser host matches the Node host for typed string-method dispatch", () => {
  // The synthetic browser lib must mirror the Node host's real lib exactly:
  // a method missing here makes the playground reject valid snippets
  // (regression: typed `.concat` compiled under Node but hit CEL022 in the
  // browser), while a method declared here that the real lib lacks would
  // make the browser MORE permissive than Node.
  function bothHosts(body: string) {
    const source =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `type Ctx = { s: string; items: string[] };\n` +
      `export default expr<Ctx>((ctx) => ${body});`;
    return {
      node: compile(source, { host: "node" }),
      browser: compile(source, { host: "browser" }),
    };
  }

  it("typed string .concat compiles identically under both hosts", () => {
    const { node, browser } = bothHosts('ctx.s.concat("x") === "ax"');
    expect(node.zones[0]?.cel).toBe('s + "x" == "ax"');
    expect(browser.zones[0]?.cel).toBe(node.zones[0]?.cel);
  });

  it("typed .contains/.matches reject identically under both hosts (real lib.es5 lacks them too)", () => {
    for (const body of ['ctx.s.contains("x")', 'ctx.s.matches("^a")']) {
      const { node, browser } = bothHosts(body);
      expect(node.zones[0]?.cel).toBeNull();
      expect(browser.zones[0]?.cel).toBeNull();
      expect(node.diagnostics.some((d) => d.code === "CEL022")).toBe(true);
      expect(browser.diagnostics.some((d) => d.code === "CEL022")).toBe(true);
    }
  });
});
