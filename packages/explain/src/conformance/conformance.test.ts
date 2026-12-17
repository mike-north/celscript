/**
 * Conformance test — drift-control layer 2.
 *
 * Asserts that EVERY ##/###/#### heading in spec/20-lowering.md is accounted
 * for by exactly one of:
 *   - FIXTURES (template-explained construct with hand-written expected outline)
 *   - INTENTIONAL_BAILS (deliberately not template-explained in v1, with reason)
 *   - EXCLUDED (meta/notation/non-lowering heading, with reason)
 *
 * Adding a lowering heading to the spec without touching one of the three lists
 * fails this test — the anti-drift guarantee.
 *
 * Expected outline values are hand-written from the render registry in
 * src/render/templates.ts — NEVER produced by running the program.
 * If a fixture fails because hand-written expectation disagrees with output,
 * investigate the render registry first; do not blindly patch the expectation.
 *
 * @see spec/20-lowering.md — normative lowering catalog (all headings must be accounted for)
 * @see docs/superpowers/specs/2026-06-12-expression-explanations-design.md §Drift control
 * @see src/render/templates.ts — normative source for expected outline strings
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { explainSource } from "../index.js";
import { renderOutline } from "../render/outline.js";
import type { RenderBlock } from "../render/render-tree.js";
import { FIXTURES } from "./constructs.js";
import { INTENTIONAL_BAILS } from "./intentional-bails.js";

// ---------------------------------------------------------------------------
// Spec heading extraction
// ---------------------------------------------------------------------------

const SPEC_PATH = fileURLToPath(new URL("../../../../spec/20-lowering.md", import.meta.url));
const specText = readFileSync(SPEC_PATH, "utf8");

/** All ##/###/#### heading lines from the spec, including the ## prefix. */
const ALL_HEADINGS: readonly string[] = specText
  .split("\n")
  .filter((line) => /^#{2,4} /.test(line))
  .map((line) => line.trimEnd());

// ---------------------------------------------------------------------------
// EXCLUDED — meta / notation / non-construct headings with explicit reasons
//
// These headings define context, notation, determinism contracts, or cross-
// references — not lowering constructs that the explain walker needs to cover.
// Do NOT add construct headings here to avoid fixture work; a reviewer will check.
// ---------------------------------------------------------------------------

const EXCLUDED: readonly { specSection: string; reason: string }[] = [
  {
    specSection: "## Notation",
    reason: "notation/meta — defines macro symbols, not a lowering construct",
  },
  {
    specSection: "## 20.1 Literals",
    reason:
      "phrase-level building blocks (string/number/boolean/null/list/object literals); exercised as operands within clause fixtures — no standalone clause template needed",
  },
  {
    specSection: "## 20.4 Method calls — string and array",
    reason:
      "section header only; the constructs within it are covered by sub-section fixtures/bails (### Array macros, ### Relational comparisons, ### String methods, ### Math casts)",
  },
  {
    specSection: "## 20.5 Pattern lifts",
    reason: "section header only; constructs within it are covered by sub-section fixtures/bails",
  },
  {
    specSection: "### Declared result type",
    reason:
      "type-only: a declared result type emits no CEL, so the explanation is the same as for the body without it",
  },
  {
    specSection: "### Destructuring bindings",
    reason:
      "section header for the destructuring sub-sections (#### Object destructuring, #### Array destructuring, #### IIFE parameter destructuring, #### Rejected sub-shapes); the sub-sections are each individually accounted for in FIXTURES or INTENTIONAL_BAILS",
  },
  {
    specSection: "## 20.6 Type-only annotations (erasure)",
    reason:
      "type-erasure rules (as T, satisfies T) — compile-time only, produce no runtime construct for the explainer to walk",
  },
  {
    specSection: "## 20.7 Determinism contract",
    reason:
      "compiler-output determinism specification — not a lowering construct or explain template",
  },
  {
    specSection: "### Sourcemap determinism",
    reason: "sourcemap determinism spec — not an explain construct",
  },
  {
    specSection: "### Source position anchors per lowering",
    reason: "sourcemap anchor rules — not an explain construct",
  },
  {
    specSection: "## Cross-references",
    reason: "navigation links section — not a lowering construct",
  },
  // Note: the H1 title line uses a single # so it is not captured by the ##/###/#### regex above.
  {
    specSection: "### Relational comparisons",
    reason:
      "duplicate lowering sub-table — relational comparisons are covered by the comparison.* fixtures under 20.2 Operators / Time and bytes; this heading introduces no new construct beyond what those fixtures already witness",
  },
];

// ---------------------------------------------------------------------------
// Flatten convention (must match what conformance fixtures assert)
//
//   "  ".repeat(block.indent) + runs.map(r => r.style === "code" ? `\`${r.text}\`` : r.text).join("")
//
// Marker runs are omitted (showMarkers: false, the default).
// ---------------------------------------------------------------------------

function flattenBlock(block: RenderBlock): string {
  const indent = "  ".repeat(block.indent);
  const text = block.runs
    .filter((r) => r.style !== "marker")
    .map((r) => (r.style === "code" ? `\`${r.text}\`` : r.text))
    .join("");
  return indent + text;
}

function flattenOutline(blocks: RenderBlock[]): string[] {
  return blocks.map(flattenBlock);
}

// ---------------------------------------------------------------------------
// Zone wrap helper
// ---------------------------------------------------------------------------

function wrapZone(contextType: string, body: string): string {
  return [
    `import { expr } from "@mike-north/celscript-core";`,
    `type Context = ${contextType};`,
    `export default expr<Context>((ctx) => ${body});`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Partition verification — runs once at module load (fail-fast)
// ---------------------------------------------------------------------------

describe("conformance corpus — partition completeness", () => {
  it("FIXTURES and INTENTIONAL_BAILS have disjoint specSections", () => {
    const fixtureSet = new Set(FIXTURES.map((f) => f.specSection));
    const bailSet = new Set(INTENTIONAL_BAILS.map((b) => b.specSection));
    const overlap = [...fixtureSet].filter((s) => bailSet.has(s));
    expect(
      overlap,
      `specSection(s) appear in both FIXTURES and INTENTIONAL_BAILS: ${overlap.join(", ")}`
    ).toHaveLength(0);
  });

  it("every spec heading is accounted for (EXCLUDED ∪ FIXTURES ∪ INTENTIONAL_BAILS = all headings)", () => {
    const excludedSet = new Set(EXCLUDED.map((e) => e.specSection));
    const fixtureSet = new Set(FIXTURES.map((f) => f.specSection));
    const bailSet = new Set(INTENTIONAL_BAILS.map((b) => b.specSection));

    const unaccounted = ALL_HEADINGS.filter(
      (h) => !excludedSet.has(h) && !fixtureSet.has(h) && !bailSet.has(h)
    );

    expect(
      unaccounted,
      [
        "The following spec headings are not accounted for by FIXTURES, INTENTIONAL_BAILS, or EXCLUDED.",
        "Add them to one of the three lists with a reason.",
        "Unaccounted:",
        ...unaccounted.map((h) => `  ${h}`),
      ].join("\n")
    ).toHaveLength(0);
  });

  it("no extra entries in EXCLUDED/FIXTURES/INTENTIONAL_BAILS point to non-existent headings", () => {
    const headingSet = new Set(ALL_HEADINGS);

    const staleExcluded = EXCLUDED.filter((e) => !headingSet.has(e.specSection));
    const staleFixtures = FIXTURES.filter((f) => !headingSet.has(f.specSection));
    const staleBails = INTENTIONAL_BAILS.filter((b) => !headingSet.has(b.specSection));

    expect(
      staleExcluded.map((e) => e.specSection),
      "EXCLUDED entries pointing to non-existent headings"
    ).toHaveLength(0);

    expect(
      staleFixtures.map((f) => f.specSection),
      "FIXTURES entries pointing to non-existent headings"
    ).toHaveLength(0);

    expect(
      staleBails.map((b) => b.specSection),
      "INTENTIONAL_BAILS entries pointing to non-existent headings"
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Per-fixture rendering assertions
// ---------------------------------------------------------------------------

describe("conformance fixtures — expected outlines match render registry", () => {
  for (const fixture of FIXTURES) {
    it(`${fixture.id} (${fixture.specSection})`, () => {
      const source = wrapZone(fixture.contextType, fixture.body);
      const results = explainSource(source);
      expect(results, `explainSource returned no results for fixture ${fixture.id}`).toHaveLength(
        1
      );
      const result = results[0];
      expect(
        result,
        `explainSource returned undefined result for fixture ${fixture.id}`
      ).toBeDefined();
      if (result === undefined) return;

      const blocks = renderOutline(result.root);
      const actual = flattenOutline(blocks);

      expect(
        actual,
        [
          `Fixture ${fixture.id}: hand-written expectedOutline differs from actual renderOutline.`,
          `If actual is wrong → the implementation or registry has a bug; fix the implementation.`,
          `If expectedOutline is wrong → fix the expectation to match the render registry, citing the registry row.`,
          ``,
          `contextType: ${fixture.contextType}`,
          `body: ${fixture.body}`,
        ].join("\n")
      ).toEqual(fixture.expectedOutline);
    });
  }
});

// ---------------------------------------------------------------------------
// Marker assertions for constructs that must carry specific markers
// ---------------------------------------------------------------------------

describe("conformance fixtures — marker assertions", () => {
  it("quantifier/every carries vacuously-true-when-empty marker", () => {
    const fixture = FIXTURES.find((f) => f.id === "quantifier/every");
    expect(fixture).toBeDefined();
    if (fixture === undefined) return;

    const source = wrapZone(fixture.contextType, fixture.body);
    const results = explainSource(source);
    expect(results).toHaveLength(1);
    const result = results[0];
    expect(result).toBeDefined();
    if (result === undefined) return;

    // The result.markers aggregates all markers in the tree
    expect(result.markers).toContain("vacuously-true-when-empty");
  });

  it("whereBinding/destructure-default carries fallback-collapsed marker", () => {
    const fixture = FIXTURES.find((f) => f.id === "whereBinding/destructure-default");
    expect(fixture).toBeDefined();
    if (fixture === undefined) return;

    const source = wrapZone(fixture.contextType, fixture.body);
    const results = explainSource(source);
    expect(results).toHaveLength(1);
    const result = results[0];
    expect(result).toBeDefined();
    if (result === undefined) return;

    expect(result.markers).toContain("fallback-collapsed");
  });

  it("nullish/fallback carries fallback-collapsed marker", () => {
    const fixture = FIXTURES.find((f) => f.id === "nullish/fallback");
    expect(fixture).toBeDefined();
    if (fixture === undefined) return;

    const source = wrapZone(fixture.contextType, fixture.body);
    const results = explainSource(source);
    expect(results).toHaveLength(1);
    const result = results[0];
    expect(result).toBeDefined();
    if (result === undefined) return;

    expect(result.markers).toContain("fallback-collapsed");
  });

  it("nullish/seam-fusion carries fallback-collapsed marker", () => {
    const fixture = FIXTURES.find((f) => f.id === "nullish/seam-fusion");
    expect(fixture).toBeDefined();
    if (fixture === undefined) return;

    const source = wrapZone(fixture.contextType, fixture.body);
    const results = explainSource(source);
    expect(results).toHaveLength(1);
    const result = results[0];
    expect(result).toBeDefined();
    if (result === undefined) return;

    expect(result.markers).toContain("fallback-collapsed");
  });
});
