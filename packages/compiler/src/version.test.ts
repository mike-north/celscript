/**
 * Regression guard: COMPILER_VERSION must match the package.json version.
 *
 * A hardcoded literal silently drifts from the real release version, making
 * it impossible to tell which compiler produced a given CEL output. This test
 * ensures the export stays wired to the package metadata.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { COMPILER_VERSION } from "./index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgJson = JSON.parse(
  readFileSync(join(__dirname, "..", "package.json"), "utf8"),
) as { version: string };

describe("COMPILER_VERSION", () => {
  it("matches the package.json version", () => {
    // If this fails, COMPILER_VERSION has been hardcoded or is reading the
    // wrong package.json. Keep it wired to the real package metadata.
    expect(COMPILER_VERSION).toBe(pkgJson.version);
  });

  it("is a valid semver-shaped string", () => {
    // Must match X.Y.Z (with optional pre-release suffix) — not empty, not "0.0.0"
    expect(COMPILER_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});
