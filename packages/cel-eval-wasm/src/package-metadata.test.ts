import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const packagesRoot = join(repoRoot, "packages");

interface PackageJson {
  name?: string;
  private?: boolean;
  publishConfig?: { registry?: string; access?: string };
}

function readPackageJson(packageDir: string): PackageJson {
  return JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as PackageJson;
}

describe("package metadata", () => {
  it("publishes all public packages to GitHub Packages under the repository owner scope", () => {
    // Release CI configures npm.pkg.github.com for the @mike-north scope.
    // Public package names and publishConfig must match that registry boundary
    // or Changesets can fall back to npmjs.org and fail with ENEEDAUTH.
    for (const packageDirName of readdirSync(packagesRoot)) {
      const packageJson = readPackageJson(join(packagesRoot, packageDirName));
      if (packageJson.private) continue;

      expect(packageJson.name, packageDirName).toMatch(/^@mike-north\/celscript-/);
      expect(packageJson.publishConfig, packageDirName).toEqual({
        registry: "https://npm.pkg.github.com",
        access: "restricted",
      });
    }
  });
});
