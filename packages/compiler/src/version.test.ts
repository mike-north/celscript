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

  it("is a valid semver-shaped string and not the 0.0.0 placeholder", () => {
    // Anchored: X.Y.Z with an optional pre-release/build suffix, nothing
    // else. "0.0.0" is the conventional fallback placeholder when version
    // resolution fails — a real build must never report it.
    expect(COMPILER_VERSION).toMatch(
      /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/,
    );
    expect(COMPILER_VERSION).not.toBe("0.0.0");
  });
});
