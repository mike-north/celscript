import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const packagesRoot = join(repoRoot, "packages");

interface PackageJson {
  name?: string;
  private?: boolean;
  publishConfig?: Record<string, unknown>;
  repository?: { type?: string; url?: string; directory?: string };
}

function readPackageJson(packageDir: string): PackageJson {
  return JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as PackageJson;
}

describe("package metadata", () => {
  it("publishes all public packages to npmjs.com as cel-script or @cel-script/*", () => {
    // Release CI publishes to npmjs.com with trusted publishing (OIDC). npm
    // rejects an OIDC publish (as a misleading E404) unless repository.url
    // matches this GitHub repository exactly, and a scoped package needs
    // access "public" or its first publish defaults to restricted.
    for (const packageDirName of readdirSync(packagesRoot)) {
      const packageJson = readPackageJson(join(packagesRoot, packageDirName));
      if (packageJson.private) continue;

      expect(packageJson.name, packageDirName).toMatch(/^(cel-script|@cel-script\/[a-z0-9-]+)$/);
      expect(packageJson.publishConfig, packageDirName).toEqual({ access: "public" });
      expect(packageJson.repository, packageDirName).toEqual({
        type: "git",
        url: "git+https://github.com/mike-north/celscript.git",
        directory: `packages/${packageDirName}`,
      });
    }
  });
});
