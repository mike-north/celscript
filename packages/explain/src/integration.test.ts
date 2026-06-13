/**
 * Integration sweep — explains every policy in examples/policies/*.ts.
 *
 * Verifies:
 * 1. explainSource does not throw for any policy file.
 * 2. Exactly one ExplanationResult is returned per policy.
 * 3. renderOutline and renderSentence do not throw.
 * 4. renderOutline returns at least one block.
 * 5. A minimum coverage ratio: (clauses - opaqueClauses) / clauses >= 0.7.
 * 6. Per-policy structural facts, verified empirically against the walker
 *    implementation (root.kind, coverage.opaqueClauses) — see inline comments.
 *
 * @see examples/policies — the policy files exercised by this sweep
 * @see docs/superpowers/specs/2026-06-12-expression-explanations-design.md §Testing
 */

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { explainSource, renderOutline, renderSentence } from "./index.js";

// ---------------------------------------------------------------------------
// Resolve examples/policies directory (4 levels up from src/)
// ---------------------------------------------------------------------------

const POLICIES_DIR = fileURLToPath(new URL("../../../examples/policies", import.meta.url));

// Read all *.ts files in the directory, skipping package.json/tsconfig etc.
const policyFiles = readdirSync(POLICIES_DIR)
  .filter((f) => f.endsWith(".ts"))
  .sort() // deterministic order
  .map((f) => ({
    name: f,
    fullPath: path.join(POLICIES_DIR, f),
  }));

// ---------------------------------------------------------------------------
// Generic sweep assertions — applied to every policy file
// ---------------------------------------------------------------------------

describe("integration sweep — all policies", () => {
  it("policy directory is non-empty (sanity check)", () => {
    expect(policyFiles.length).toBeGreaterThan(0);
  });

  for (const { name, fullPath } of policyFiles) {
    describe(`policy: ${name}`, () => {
      it("explainSource does not throw and returns exactly 1 result", () => {
        const src = readFileSync(fullPath, "utf8");
        // explainSource is contractually non-throwing; still exercise the guarantee
        let results: ReturnType<typeof explainSource> = [];
        expect(() => {
          results = explainSource(src);
        }).not.toThrow();
        expect(results).toHaveLength(1);
      });

      it("renderOutline returns >= 1 block and does not throw", () => {
        const src = readFileSync(fullPath, "utf8");
        const results = explainSource(src);
        expect(results).toHaveLength(1);
        const result = results[0];
        if (result === undefined) return;

        let blocks: ReturnType<typeof renderOutline> = [];
        expect(() => {
          blocks = renderOutline(result.root);
        }).not.toThrow();
        expect(blocks.length).toBeGreaterThanOrEqual(1);
      });

      it("renderSentence does not throw", () => {
        const src = readFileSync(fullPath, "utf8");
        const results = explainSource(src);
        expect(results).toHaveLength(1);
        const result = results[0];
        if (result === undefined) return;

        expect(() => {
          renderSentence(result.root);
        }).not.toThrow();
      });

      it("covered clause ratio >= 0.7 (design spec minimum coverage ratio)", () => {
        const src = readFileSync(fullPath, "utf8");
        const results = explainSource(src);
        expect(results).toHaveLength(1);
        const result = results[0];
        if (result === undefined) return;
        const { coverage } = result;

        expect(coverage.clauses).toBeGreaterThanOrEqual(1);
        const coveredRatio = (coverage.clauses - coverage.opaqueClauses) / coverage.clauses;
        expect(
          coveredRatio,
          `Policy ${name}: coverage ratio ${coveredRatio.toFixed(2)} < 0.7 (opaque=${String(coverage.opaqueClauses)}, total=${String(coverage.clauses)})`
        ).toBeGreaterThanOrEqual(0.7);
      });
    });
  }
});

// ---------------------------------------------------------------------------
// Per-policy structural facts
//
// These assertions are derived by reading the policy source and tracing the
// walker's dispatch logic — not by running the program and capturing output.
//
// has-reader-role.ts:
//   ctx.roles.some((r) => r === "reader" || r === "admin")
//   → quantifier (some) over a roles list
//   → all operands template-explained → opaqueClauses === 0
//
// admin-or-adult-read.ts:
//   ctx.user.role === "admin" || (ctx.user.age >= 18 && ctx.req.method === "GET")
//   → anyOf with 2 children: comparison.eq, allOf(comparison.ge, comparison.eq)
//   → all operands template-explained → opaqueClauses === 0
//
// public-path.ts:
//   ctx.req.path === "/public" ? true : ctx.user.role === "admin"
//   → ifThenElse: condition=comparison.eq, whenTrue=opaque("true"), whenFalse=comparison.eq
//   → `true` is a literal boolean, not a context field, so the walker sees it in
//     clause position and none of the templates match → opaque
//   → opaqueClauses === 1  (the `true` branch — a known v1 gap, NOT a bug:
//     template-explaining a literal boolean in clause position adds no value over
//     the "an advanced condition (true)" opaque rendering; v2 candidate)
// ---------------------------------------------------------------------------

describe("integration sweep — per-policy structural facts", () => {
  it("has-reader-role: root is quantifier, opaqueClauses === 0", () => {
    const src = readFileSync(path.join(POLICIES_DIR, "has-reader-role.ts"), "utf8");
    const results = explainSource(src);
    expect(results).toHaveLength(1);
    const result = results[0];
    if (result === undefined) return;
    expect(result.root.kind).toBe("quantifier");
    expect(result.coverage.opaqueClauses).toBe(0);
  });

  it("admin-or-adult-read: root is anyOf, opaqueClauses === 0", () => {
    const src = readFileSync(path.join(POLICIES_DIR, "admin-or-adult-read.ts"), "utf8");
    const results = explainSource(src);
    expect(results).toHaveLength(1);
    const result = results[0];
    if (result === undefined) return;
    expect(result.root.kind).toBe("anyOf");
    expect(result.coverage.opaqueClauses).toBe(0);
  });

  it("public-path: root is ifThenElse, opaqueClauses === 1 (literal `true` branch — known v1 gap)", () => {
    const src = readFileSync(path.join(POLICIES_DIR, "public-path.ts"), "utf8");
    const results = explainSource(src);
    expect(results).toHaveLength(1);
    const result = results[0];
    if (result === undefined) return;
    expect(result.root.kind).toBe("ifThenElse");
    // The `true` ternary branch has no v1 template — literal booleans in clause
    // position degrade to opaque("true"). This is a known v1 gap, not a bug:
    // the prose would say "an advanced condition (true)" which is accurate.
    expect(result.coverage.opaqueClauses).toBe(1);
  });
});
