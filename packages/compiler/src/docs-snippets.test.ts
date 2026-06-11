/**
 * Documentation snippet guard: every complete celscript snippet shown in the
 * repo's user-facing markdown MUST actually compile, and where the doc shows
 * the compiled CEL alongside, the compiler MUST produce exactly that CEL.
 *
 * This exists because the README's headline example once drifted from the
 * implementation and stopped compiling — the front-page promise should be
 * enforced, not aspirational.
 *
 * Scope: fenced ```ts blocks that contain `export default expr` (i.e. a
 * complete snippet, not a fragment). A ```cel block immediately following a
 * compiling ```ts block is asserted as the exact emitted output (joined to
 * one line — docs may wrap for readability).
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compile } from "./index.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");

const DOC_FILES = ["README.md", join("docs", "embedding-guide.md")];

interface Snippet {
  file: string;
  /** 1-based line of the opening fence, for failure messages. */
  line: number;
  source: string;
  /** The contents of a ```cel block immediately following, if any. */
  expectedCel: string | null;
}

function extractSnippets(file: string): Snippet[] {
  const path = join(repoRoot, file);
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n");
  const snippets: Snippet[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^```(ts|typescript)\s*$/.exec(lines[i] ?? "");
    if (!open) continue;
    const start = i + 1;
    let j = start;
    while (j < lines.length && !(lines[j] ?? "").startsWith("```")) j++;
    const source = lines.slice(start, j).join("\n");
    i = j;
    if (!source.includes("export default expr")) continue;

    // Look ahead (skipping prose) for an immediately following ```cel block.
    let expectedCel: string | null = null;
    let k = j + 1;
    while (k < lines.length && (lines[k] ?? "").trim() !== "" && !(lines[k] ?? "").startsWith("```")) k++;
    while (k < lines.length && (lines[k] ?? "").trim() === "") k++;
    // Allow one prose line ("compiles to") between the blocks.
    if (k < lines.length && !(lines[k] ?? "").startsWith("```")) {
      k++;
      while (k < lines.length && (lines[k] ?? "").trim() === "") k++;
    }
    if (k < lines.length && /^```cel\s*$/.test(lines[k] ?? "")) {
      const celStart = k + 1;
      let m = celStart;
      while (m < lines.length && !(lines[m] ?? "").startsWith("```")) m++;
      expectedCel = lines
        .slice(celStart, m)
        .map((l) => l.trim())
        .filter((l) => l !== "")
        .join(" ");
    }
    snippets.push({ file, line: start, source, expectedCel });
  }
  return snippets;
}

describe("documentation snippets compile", () => {
  const all = DOC_FILES.flatMap(extractSnippets);

  it("found the README headline snippet", () => {
    // Guard against the extractor silently matching nothing.
    expect(all.length).toBeGreaterThan(0);
  });

  for (const snippet of all) {
    it(`${snippet.file}:${String(snippet.line)} compiles${snippet.expectedCel ? " to the CEL shown" : ""}`, () => {
      const result = compile(snippet.source);
      const errors = result.diagnostics.filter((d) => d.severity === "error");
      expect(
        errors.map((d) => `[${d.code}] ${d.message}`),
        `snippet at ${snippet.file}:${String(snippet.line)} must compile`,
      ).toEqual([]);
      const cel = result.zones[0]?.cel;
      expect(cel, "snippet must produce CEL output").toBeTruthy();
      if (snippet.expectedCel !== null) {
        expect(cel).toBe(snippet.expectedCel);
      }
    });
  }
});
