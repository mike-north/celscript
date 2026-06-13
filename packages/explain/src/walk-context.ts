/**
 * Shared walker context interface and derivation helpers.
 *
 * Placed in its own module so template builders can import it without
 * creating circular dependencies with walker.ts. Template modules import
 * WalkContext; walker.ts imports template modules — no cycle.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 */
import type ts from "typescript";
import type { ClauseNode, PhraseNode } from "./types.js";

/**
 * Immutable context threaded through the walker and every template builder.
 *
 * Template builders receive dispatch hooks so they never need to import
 * walker.ts directly, which prevents circular module dependencies.
 */
export interface WalkContext {
  /** The TypeScript type checker for the current program. */
  readonly checker: ts.TypeChecker;

  /**
   * The name of the zone's context parameter when it is a simple identifier
   * (e.g. `ctx` in `(ctx) => …`). `undefined` when the parameter uses an
   * ObjectBindingPattern — in that case member-access resolution falls back to
   * CodePhrase (conservative bail-out).
   */
  readonly contextParamName: string | undefined;

  /**
   * Names that are bound as quantifier item variables in the current scope
   * (e.g. `"item"` in `.some((item) => …)`). Maps each name to a string that
   * describes the binding (reserved for v2 display). Template builders use
   * this to identify ItemRefPhrases.
   */
  readonly itemBindings: ReadonlyMap<string, string>;

  /**
   * Names that are bound via const-decl chains or IIFE lifts in the current
   * scope. Phrase builder uses these to emit PathPhrase("name") instead of
   * CodePhrase for bare identifiers.
   */
  readonly constBindings: ReadonlyMap<string, true>;

  /** The SourceFile node for tsRange calculations. */
  readonly sourceFile: ts.SourceFile;

  /**
   * Dispatch hook — walks `node` as a clause and returns a ClauseNode.
   * Provided by walker.ts so template builders never import it directly.
   */
  readonly dispatchClause: (node: ts.Node, ctx: WalkContext) => ClauseNode;

  /**
   * Phrase dispatch hook — classifies `node` as a PhraseNode.
   * Provided by walker.ts so template builders never import it directly.
   */
  readonly buildPhrase: (node: ts.Expression, ctx: WalkContext) => PhraseNode;
}

// ---------------------------------------------------------------------------
// Context derivation helper
// ---------------------------------------------------------------------------

/**
 * Derivation changes accepted by {@link deriveContext}.
 *
 * All fields are optional — pass only what changes.
 */
export interface DeriveContextChanges {
  /**
   * Item bindings to merge on top of the existing `itemBindings`.
   * Accepts either a `ReadonlyMap<string, string>` or an array of
   * `[name, description]` pairs (convenient for single-entry callers).
   *
   * The new bindings are merged on top of the parent's map — the parent map
   * is never mutated and the returned context has its own independent copy.
   */
  readonly addItemBindings?: ReadonlyMap<string, string> | readonly (readonly [string, string])[];

  /**
   * Names to add to `constBindings` (value `true`). The parent's existing
   * const bindings are preserved unchanged.
   */
  readonly addConstBindings?: readonly string[];
}

/**
 * Returns a new frozen {@link WalkContext} that copies all fields from `ctx`
 * and applies the given `changes`.
 *
 * - `addItemBindings` entries are merged **on top of** the existing bindings
 *   (new entries win on conflict). The input `ctx.itemBindings` map is never
 *   mutated; the returned context has its own independent `Map`.
 * - `addConstBindings` names are added to a new `Map` seeded from the
 *   existing `constBindings`.
 *
 * @example Quantifier dispatching its body with a new item binding:
 * ```ts
 * ctx.dispatchClause(body, deriveContext(ctx, { addItemBindings: [[itemName, itemName]] }));
 * ```
 *
 * @example whereBinding adding const-bound names:
 * ```ts
 * ctx.dispatchClause(body, deriveContext(ctx, { addConstBindings: ["adultAge", "isActive"] }));
 * ```
 */
export function deriveContext(ctx: WalkContext, changes: DeriveContextChanges): WalkContext {
  // Build the merged itemBindings map (never mutates ctx.itemBindings).
  let itemBindings: ReadonlyMap<string, string>;
  if (changes.addItemBindings === undefined) {
    itemBindings = ctx.itemBindings;
  } else {
    const merged = new Map<string, string>(ctx.itemBindings);
    // Both ReadonlyMap and readonly pair arrays are iterable with [string, string] entries.
    const additions: Iterable<readonly [string, string]> =
      changes.addItemBindings instanceof Map
        ? (changes.addItemBindings as ReadonlyMap<string, string>)
        : changes.addItemBindings;
    for (const entry of additions) {
      merged.set(entry[0], entry[1]);
    }
    itemBindings = merged;
  }

  // Build the merged constBindings map (never mutates ctx.constBindings).
  let constBindings: ReadonlyMap<string, true>;
  if (changes.addConstBindings === undefined || changes.addConstBindings.length === 0) {
    constBindings = ctx.constBindings;
  } else {
    const merged = new Map<string, true>(ctx.constBindings);
    for (const name of changes.addConstBindings) {
      merged.set(name, true);
    }
    constBindings = merged;
  }

  return {
    checker: ctx.checker,
    contextParamName: ctx.contextParamName,
    itemBindings,
    constBindings,
    sourceFile: ctx.sourceFile,
    dispatchClause: ctx.dispatchClause,
    buildPhrase: ctx.buildPhrase,
  };
}
