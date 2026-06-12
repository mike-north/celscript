/**
 * The version of the compiler package, sourced from package.json at build
 * time. Bundled into the dist output so consumers can report which compiler
 * version produced a given CEL string without relying on the package
 * registry.
 */
import pkg from "../package.json" with { type: "json" };

/** The semver string for this compiler release, e.g. `"0.2.0"`. */
export const COMPILER_VERSION: string = pkg.version;
