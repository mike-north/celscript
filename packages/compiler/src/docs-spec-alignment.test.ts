/**
 * Spec alignment guards for prose docs whose examples are too small or too
 * table-shaped for the snippet compiler test to validate. These assertions
 * encode the current normative spec outcomes so non-normative docs cannot
 * drift back to obsolete accept/reject guidance.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DIAGNOSTIC_CODES } from "./diagnostics.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");

function readDoc(file: string): string {
  return readFileSync(join(repoRoot, file), "utf8");
}

function markdownSection(markdown: string, heading: string): string {
  const start = markdown.indexOf(heading);
  expect(start, `missing heading ${heading}`).toBeGreaterThanOrEqual(0);
  const rest = markdown.slice(start + heading.length);
  const nextHeading = rest.search(/^#{2,3} /m);
  return nextHeading === -1 ? rest : rest.slice(0, nextHeading);
}

describe("non-normative docs stay aligned with the spec", () => {
  it("keeps docs/principles examples aligned with current accept/reject behavior", () => {
    const principles = readDoc("docs/principles.md");

    expect(principles).not.toContain(
      "Template literals lower to `\"head\" + string(x) + \"tail\"`",
    );
    expect(principles).toContain("Dynamic `number` / `double` interpolation is rejected");

    expect(principles).not.toContain(
      "`s.toLowerCase()` / `s.toUpperCase()` are rejected",
    );
    expect(principles).toContain("ASCII-only `s.toLowerCase()` / `s.toUpperCase()`");
    expect(principles).toContain("declared extension packs");

    expect(principles).not.toContain("`x in arr` (when `arr` is a context-typed array)");
    expect(principles).toContain("`x in obj`");
    expect(principles).toContain("`arr.includes(x)`");
  });

  it("keeps docs/ecma262-coverage current for branded types and advanced-strings", () => {
    const coverage = readDoc("docs/ecma262-coverage.md");
    const dateSection = markdownSection(coverage, "### `Date` (ECMA § 21.4)");
    const followUps = markdownSection(coverage, "## Open follow-ups");

    expect(dateSection).not.toContain("celscript v0 doesn't model CEL timestamps");
    expect(dateSection).toContain("`Timestamp` / `Duration` / `Bytes`");
    expect(dateSection).toContain("`timestamp(...)`, `duration(...)`, and `bytes(...)`");

    expect(followUps).not.toContain("`Date` / timestamp / duration | Would need branded types");
    expect(followUps).not.toContain("no pack enabler ships in Phase 2");
    expect(followUps).toContain(
      "`advanced-strings` pack (arbitrary/astral text indexing)",
    );
    expect(followUps).toContain("✅ Shipped");
  });

  it("lists every compiler diagnostic in the ECMA-262 coverage catalog", () => {
    const coverage = readDoc("docs/ecma262-coverage.md");
    const catalog = markdownSection(coverage, "## Diagnostic codes (compiler-emitted)");

    // The public ECMA coverage catalog is a cross-reference, so it should not
    // lag the compiler's shared code list even when new diagnostics are added.
    const missingCodes = Object.values(DIAGNOSTIC_CODES).filter((code) => !catalog.includes(code));
    expect(missingCodes).toEqual([]);
  });
});
