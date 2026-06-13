/**
 * Template builder for quantifier clauses (.some, .every, Object.keys(M).some/every).
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Template catalog — quantifier
 *
 * @see spec/20-lowering.md § 20.4 array macros .some/.every
 * @see spec/20-lowering.md § 20.3 Object.keys(M).some/every
 */
import ts from "typescript";
import {
  typeHasKnownListSemantics,
  typeHasObjectKeysReceiverSemantics,
} from "@mike-north/celscript-compiler";
import type { ClauseNode, QuantifierClause, SimplificationMarker } from "../types.js";
import { deriveContext, type WalkContext } from "../walk-context.js";
import { matchObjectKeysCall, rangeOf, unwrapParens } from "./ast-helpers.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Attempts to match a `.some(cb)` or `.every(cb)` CallExpression where
 * `cb` is an ArrowFunction with exactly one simple-identifier parameter.
 *
 * Returns `{ recv, mode, itemName, cbBody }` if matched, `null` otherwise.
 *
 * Returns `null` (bail to opaque) when:
 * - The node is not a call on a property named "some" or "every"
 * - The argument is not a single-parameter ArrowFunctionExpression
 * - The callback parameter is not a simple identifier (e.g. destructuring)
 */
function matchQuantifierCall(node: ts.Expression): {
  recv: ts.Expression;
  mode: "some" | "every";
  itemName: string;
  cbBody: ts.ConciseBody;
} | null {
  if (!ts.isCallExpression(node)) return null;

  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) return null;

  const methodName = callee.name.text;
  if (methodName !== "some" && methodName !== "every") return null;
  const mode = methodName;

  // Exactly one argument that is an arrow function
  if (node.arguments.length !== 1) return null;
  const cbArg = node.arguments[0];
  if (cbArg === undefined) return null;
  if (!ts.isArrowFunction(cbArg)) return null;

  // Arrow function must have exactly one parameter
  if (cbArg.parameters.length !== 1) return null;
  const param = cbArg.parameters[0];
  if (param === undefined) return null;

  // Parameter must be a simple identifier — not a destructuring pattern (CEL019)
  if (!ts.isIdentifier(param.name)) return null;

  const itemName = param.name.text;
  const recv = callee.expression;
  const cbBody = cbArg.body;

  return { recv, mode, itemName, cbBody };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Returns a QuantifierClause for `.some`/`.every` and `Object.keys(M).some/every`
 * constructs, or `null` if the node does not match (→ opaque bail-out in walker).
 *
 * Handles:
 *   1. `LIST.some(cb)` / `LIST.every(cb)` — when receiver has list semantics
 *   2. `Object.keys(M).some(cb)` / `Object.keys(M).every(cb)` — keys quantifier
 *
 * Cardinal invariant: never throws; unrecognized/non-list → `return null`.
 * Negation is always `false` — the walker toggles it via `!`.
 * `.every` always carries the `"vacuously-true-when-empty"` simplification marker.
 *
 * itemRef binding: the callback parameter name is added to `ctx.itemBindings`
 * via {@link deriveContext} before dispatching the body. Any bare identifier
 * matching `itemName` in the body will thus be emitted as an `ItemRefPhrase`
 * automatically by `buildPhrase`.
 */
export function tryBuildQuantifier(node: ts.Expression, ctx: WalkContext): ClauseNode | null {
  // Unwrap parentheses
  const current = unwrapParens(node);

  const match = matchQuantifierCall(current);
  if (match === null) return null;

  const { recv, mode, itemName, cbBody } = match;

  const tsRange = rangeOf(current, ctx.sourceFile);

  // Simplified markers: .every always carries "vacuously-true-when-empty"
  const simplified: readonly SimplificationMarker[] =
    mode === "every" ? ["vacuously-true-when-empty"] : [];

  // Derive the body context with the item binding registered
  const bodyCtx = deriveContext(ctx, { addItemBindings: [[itemName, itemName]] });

  // --- Case 2: Object.keys(M).some/every ---
  const objectKeysArg = matchObjectKeysCall(recv);
  if (objectKeysArg !== null && typeHasObjectKeysReceiverSemantics(ctx.checker, objectKeysArg)) {
    const listPhrase = ctx.buildPhrase(objectKeysArg, ctx);
    const body = ctx.dispatchClause(cbBody, bodyCtx);

    const clause: QuantifierClause = {
      kind: "quantifier",
      mode,
      list: listPhrase,
      itemName,
      body,
      negated: false,
      tsRange,
      simplified,
      templateId: mode === "some" ? "quantifier.keys.some" : "quantifier.keys.every",
    };
    return clause;
  }

  // --- Case 1: LIST.some/every with known list semantics ---
  if (!typeHasKnownListSemantics(ctx.checker, recv)) {
    // Receiver is not a recognized list — bail to opaque
    return null;
  }

  const listPhrase = ctx.buildPhrase(recv, ctx);
  const body = ctx.dispatchClause(cbBody, bodyCtx);

  const clause: QuantifierClause = {
    kind: "quantifier",
    mode,
    list: listPhrase,
    itemName,
    body,
    negated: false,
    tsRange,
    simplified,
    templateId: mode === "some" ? "quantifier.some" : "quantifier.every",
  };
  return clause;
}
