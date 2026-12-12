#!/usr/bin/env node
// Release guard: every workspace package must stay on 0.x until a 1.0
// release is deliberately planned. A `major` changeset on a 0.x package
// bumps it to 1.0.0, so pending major changesets fail too.
//
// Runs before `changeset publish` (the `release` script) and in CI, so a
// "Version Packages" PR that would produce a non-0.x version goes red
// before it can merge. Remove this guard on purpose when 1.0 ships.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const problems = [];

for (const group of ["packages", "apps"]) {
  const dir = join(root, group);
  if (!existsSync(dir)) continue;
  for (const name of readdirSync(dir)) {
    const manifest = join(dir, name, "package.json");
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    if (typeof pkg.version === "string" && !/^0\./.test(pkg.version)) {
      problems.push(
        `${pkg.name}@${pkg.version} (${group}/${name}/package.json) is not a 0.x version`
      );
    }
  }
}

const changesetDir = join(root, ".changeset");
if (existsSync(changesetDir)) {
  for (const file of readdirSync(changesetDir)) {
    if (!file.endsWith(".md") || file === "README.md") continue;
    const text = readFileSync(join(changesetDir, file), "utf8");
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
    for (const line of front.split(/\r?\n/)) {
      const m = /^\s*["']?([^"':]+)["']?\s*:\s*["']?major["']?\s*$/.exec(line);
      if (m)
        problems.push(
          `.changeset/${file} requests a major bump for ${m[1]}, which would leave 0.x`
        );
    }
  }
}

if (problems.length > 0) {
  console.error("Release guard: only 0.x versions may be published.\n");
  for (const p of problems) console.error(`  - ${p}`);
  console.error("\nUse a minor changeset for breaking changes while on 0.x.");
  process.exit(1);
}
console.log("Release guard: all package versions are 0.x and no changeset requests a major bump.");
