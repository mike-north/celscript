/**
 * The extension-pack registry: the canonical map of pack name -> descriptor,
 * transitive dependency resolution, and build-time validation.
 *
 * Phase 1 ships ZERO real packs. PACK_REGISTRY is empty; real packs are added
 * in later phases. The machinery is exercised by unit tests using fixtures.
 *
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md §2.4
 */
import type { PackDescriptor } from "./types.js";

/** Name -> descriptor. Empty in Phase 1. */
export const PACK_REGISTRY: ReadonlyMap<string, PackDescriptor> = new Map();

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
 * Validate a registry for consistency (duplicate names, dangling deps, etc.).
 * Stub in Phase 1 — full implementation and tests arrive in the next task.
 */
export function validateRegistry(
  _registry: ReadonlyMap<string, PackDescriptor>,
): void {
  // Phase 1 stub — intentionally empty. Real validation is added in Phase 2.
}
