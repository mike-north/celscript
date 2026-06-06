/**
 * The extension-pack registry: the canonical map of pack name -> descriptor,
 * transitive dependency resolution, and build-time validation.
 *
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md §2.4
 */
import type { PackDescriptor } from "./types.js";

const ADVANCED_STRINGS: PackDescriptor = {
  name: "advanced-strings",
  version: "1.0.0",
  celNamespace: "strings16",
  summary: "UTF-16-indexed string operations on arbitrary text (no BMP/ASCII assertion).",
  dependsOn: [],
  providedFns: [
    {
      celName: "strings16.length",
      params: ["string"],
      returns: "int",
      semantics: "JS s.length — UTF-16 code-unit count.",
    },
    {
      celName: "strings16.indexOf",
      params: ["string", "string"],
      returns: "int",
      semantics:
        "JS s.indexOf(search[, fromIndex]) — UTF-16 code-unit index of first occurrence of search in s, or -1 if not found. Optional UTF-16 code-unit fromIndex (clamped to [0, len]; defaults to 0).",
    },
    {
      celName: "strings16.lastIndexOf",
      params: ["string", "string"],
      returns: "int",
      semantics:
        "JS s.lastIndexOf(search[, fromIndex]) — UTF-16 code-unit index of last occurrence of search in s, or -1 if not found. Optional UTF-16 code-unit fromIndex (clamped to [0, len]; default searches from the end).",
    },
  ],
  enables: ["string.length", "string.index-query"],
  docsMatrix: [
    { capability: "string.length", unlocks: ["`s.length` on arbitrary/astral text"] },
    {
      capability: "string.index-query",
      unlocks: ["`s.indexOf`/`s.lastIndexOf` on arbitrary/astral text (UTF-16 indices)"],
    },
  ],
};

/** Name -> descriptor. */
export const PACK_REGISTRY: ReadonlyMap<string, PackDescriptor> = new Map([
  [ADVANCED_STRINGS.name, ADVANCED_STRINGS],
]);

export type ResolveResult =
  | { readonly ok: true; readonly enabled: ReadonlySet<string> }
  | { readonly ok: false; readonly unknown: readonly string[] };

/**
 * Resolve a requested set of pack names to the transitive `dependsOn` closure.
 * Unknown names (not in `registry`) are collected and returned as an error.
 */
export function resolvePacks(
  requested: readonly string[],
  registry: ReadonlyMap<string, PackDescriptor> = PACK_REGISTRY,
): ResolveResult {
  const unknown: string[] = [];
  const enabled = new Set<string>();
  // Use a mutable work-list; for-of re-reads length on each iteration so
  // newly pushed entries are visited without needing pop() or non-null casts.
  const worklist: string[] = [...requested];
  for (const name of worklist) {
    if (enabled.has(name)) continue;
    const descriptor = registry.get(name);
    if (descriptor === undefined) {
      if (!unknown.includes(name)) unknown.push(name);
      continue;
    }
    enabled.add(name);
    for (const dep of descriptor.dependsOn) worklist.push(dep);
  }
  if (unknown.length > 0) return { ok: false, unknown };
  return { ok: true, enabled };
}

/**
 * Validate a pack registry's structural invariants. Intended to run in
 * celscript's own test suite so a malformed first-party pack graph fails fast
 * in CI, never at user compile time. Throws on the first violation.
 *
 * Invariants:
 *  - every `dependsOn` name resolves within the registry,
 *  - the dependency graph is acyclic,
 *  - no two packs declare an enabler for the same capability (unambiguous dispatch).
 */
export function validateRegistry(
  registry: ReadonlyMap<string, PackDescriptor>,
): void {
  // 1. All dependencies resolve.
  for (const pack of registry.values()) {
    for (const dep of pack.dependsOn) {
      if (!registry.has(dep)) {
        throw new Error(
          `Pack "${pack.name}" declares unknown dependency "${dep}".`,
        );
      }
    }
  }

  // 2. Acyclic — DFS with a recursion stack.
  const visited = new Set<string>();
  const inStack = new Set<string>();
  const visit = (name: string): void => {
    // inStack: still on the active recursion path → genuine cycle.
    // visited: already fully processed and popped → safe to skip.
    if (inStack.has(name)) {
      throw new Error(`Pack dependency cycle detected at "${name}".`);
    }
    if (visited.has(name)) return;
    inStack.add(name);
    const pack = registry.get(name);
    if (pack !== undefined) {
      for (const dep of pack.dependsOn) visit(dep);
    }
    inStack.delete(name);
    visited.add(name);
  };
  for (const name of registry.keys()) visit(name);

  // 3. No two packs enable the same capability.
  const owner = new Map<string, string>();
  for (const pack of registry.values()) {
    for (const cap of pack.enables) {
      const existing = owner.get(cap);
      if (existing !== undefined) {
        throw new Error(
          `Capability "${cap}" has overlapping pack enablers: "${existing}" and "${pack.name}".`,
        );
      }
      owner.set(cap, pack.name);
    }
  }
}
