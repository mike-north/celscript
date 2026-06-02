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
    expect(d.message).toContain("s.substring");
  });

  it("threads helpUri through when provided", () => {
    const d = packRequiredDiagnostic("form", ["exit A"], RANGE, "https://example.com/doc");
    expect(d.helpUri).toBe("https://example.com/doc");
  });

  it("omits helpUri when not provided", () => {
    const d = packRequiredDiagnostic("form", ["exit A"], RANGE);
    expect(d.helpUri).toBeUndefined();
  });

  it("omits the 'To compile it' clause when there are no exits", () => {
    const d = packRequiredDiagnostic("form", [], RANGE);
    expect(d.message).not.toContain("To compile it");
    expect(d.message).toContain("form");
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

  it("returns null for a capability with no enablers defined", () => {
    const emptyCap: Capability = { id: "empty", label: "empty", enablers: [] };
    expect(chooseEnabler(emptyCap, { packs: new Set() })).toBeNull();
  });
});
