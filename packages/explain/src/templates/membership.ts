/**
 * Template builder for membership clauses (.includes, in, has() lift,
 * Object.keys(M).includes).
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Template catalog — membership
 *
 * @see spec/20-lowering.md § 20.4 .includes (3 dispatches)
 * @see spec/20-lowering.md § 20.2 X in OBJ
 * @see spec/20-lowering.md § 20.3 Object.keys(M).includes
 */
import ts from "typescript";
import {
  isAssignableToString,
  typeHasKnownListSemantics,
  typeHasObjectKeysReceiverSemantics,
} from "@mike-north/celscript-compiler";
import type { LiteralListPhrase, LiteralPhrase, MembershipClause } from "../types.js";
import type { WalkContext } from "../walk-context.js";
import { matchObjectKeysCall, rangeOf } from "./ast-helpers.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Checks if a call expression has the shape `RECV.includes(arg)`:
 * - CallExpression
 * - callee is a PropertyAccessExpression with name "includes"
 * - exactly one argument
 *
 * Returns `{ recv, arg }` if matched, `null` otherwise.
 */
function matchIncludesCall(
  node: ts.Expression
): { recv: ts.Expression; arg: ts.Expression } | null {
  if (!ts.isCallExpression(node)) return null;
  const { expression: callee, arguments: args } = node;
  if (!ts.isPropertyAccessExpression(callee)) return null;
  if (callee.name.text !== "includes") return null;
  if (args.length !== 1) return null;
  const arg = args[0];
  if (arg === undefined) return null;
  return { recv: callee.expression, arg };
}

/**
 * Attempts to build a LiteralListPhrase from an array literal expression.
 * Returns the phrase if all elements are literals, `null` if any element is
 * not a literal (caller should treat as dynamic-list instead).
 *
 * Uses buildPhrase on each element and keeps only literal-kinded results,
 * falling back to null for the whole list if any element is non-literal.
 */
function tryBuildLiteralListPhraseFromArrayLiteral(
  node: ts.ArrayLiteralExpression,
  ctx: WalkContext
): LiteralListPhrase | null {
  const items: LiteralPhrase[] = [];
  for (const element of node.elements) {
    const phrase = ctx.buildPhrase(element, ctx);
    if (phrase.kind !== "literal") return null;
    items.push(phrase);
  }
  return {
    kind: "literalList",
    items,
    tsRange: rangeOf(node, ctx.sourceFile),
    simplified: [],
    templateId: "phrase.literal-list",
  };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Returns a MembershipClause for supported membership constructs,
 * or `null` if the node does not match (→ opaque bail-out in the walker).
 *
 * Handles:
 *   1. `RECV.includes(V)` — literal-list, dynamic-list, or string-contains
 *   2. `X in OBJ`         — has-field
 *   3. `Object.keys(M).includes(K)` — has-field
 *
 * Cardinal invariant: never throws; ambiguous/non-matching → `return null`.
 * Negation is always `false` — the walker toggles it via `!`.
 */
export function tryBuildMembership(node: ts.Expression, ctx: WalkContext): MembershipClause | null {
  // --- Case 2: X in OBJ (BinaryExpression with InKeyword) ---
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword) {
    const subjectPhrase = ctx.buildPhrase(node.right, ctx);
    const objectPhrase = ctx.buildPhrase(node.left, ctx);
    return {
      kind: "membership",
      variant: "has-field",
      subject: subjectPhrase,
      object: objectPhrase,
      negated: false,
      tsRange: rangeOf(node, ctx.sourceFile),
      simplified: [],
      templateId: "membership.has-field",
    };
  }

  // --- Cases 1 and 3: RECV.includes(V) ---
  const includesMatch = matchIncludesCall(node);
  if (includesMatch === null) return null;

  const { recv, arg } = includesMatch;

  // --- Case 3: Object.keys(M).includes(K) ---
  const objectKeysArg = matchObjectKeysCall(recv);
  if (objectKeysArg !== null && typeHasObjectKeysReceiverSemantics(ctx.checker, objectKeysArg)) {
    const subjectPhrase = ctx.buildPhrase(objectKeysArg, ctx);
    const objectPhrase = ctx.buildPhrase(arg, ctx);
    return {
      kind: "membership",
      variant: "has-field",
      subject: subjectPhrase,
      object: objectPhrase,
      negated: false,
      tsRange: rangeOf(node, ctx.sourceFile),
      simplified: [],
      templateId: "membership.has-field",
    };
  }

  // --- Case 1a: Array literal with all-literal elements → literal-list ---
  if (ts.isArrayLiteralExpression(recv)) {
    const literalList = tryBuildLiteralListPhraseFromArrayLiteral(recv, ctx);
    if (literalList !== null) {
      // All elements are literals → literal-list variant
      const subjectPhrase = ctx.buildPhrase(arg, ctx);
      return {
        kind: "membership",
        variant: "literal-list",
        subject: subjectPhrase,
        object: literalList,
        negated: false,
        tsRange: rangeOf(node, ctx.sourceFile),
        simplified: [],
        templateId: "membership.literal-list",
      };
    }
    // Array literal with non-literal elements: fall through to dynamic-list check
  }

  // --- Case 1b: typeHasKnownListSemantics(recv) → dynamic-list ---
  if (typeHasKnownListSemantics(ctx.checker, recv)) {
    const subjectPhrase = ctx.buildPhrase(arg, ctx);
    const objectPhrase = ctx.buildPhrase(recv, ctx);
    return {
      kind: "membership",
      variant: "dynamic-list",
      subject: subjectPhrase,
      object: objectPhrase,
      negated: false,
      tsRange: rangeOf(node, ctx.sourceFile),
      simplified: [],
      templateId: "membership.dynamic-list",
    };
  }

  // --- Case 1c: isAssignableToString(recv type) → string-contains ---
  // NOTE: subject is the string (RECV), object is the substring (arg)
  // "⟨S⟩ contains ⟨V⟩"
  const recvType = ctx.checker.getTypeAtLocation(recv);
  if (isAssignableToString(recvType)) {
    const subjectPhrase = ctx.buildPhrase(recv, ctx);
    const objectPhrase = ctx.buildPhrase(arg, ctx);
    return {
      kind: "membership",
      variant: "string-contains",
      subject: subjectPhrase,
      object: objectPhrase,
      negated: false,
      tsRange: rangeOf(node, ctx.sourceFile),
      simplified: [],
      templateId: "membership.string-contains",
    };
  }

  // Receiver is neither a known list nor a string — ambiguous/opaque
  return null;
}
