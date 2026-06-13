/**
 * Core AST walker for @mike-north/celscript-explain.
 *
 * Implements clause-position dispatch, connective flattening (n-ary &&/||),
 * negation routing, and opaque bail-out defaults. Template-level recognition
 * is delegated to the clauseBuilders array — each builder is a pure function
 * that returns a ClauseNode or null. New templates register themselves there
 * without modifying this file.
 *
 * CARDINAL INVARIANT: never wrong, possibly silent.
 *   - Unknown clause shapes → OpaqueClause (raw source + reason).
 *   - Unknown phrase shapes → CodePhrase.
 *   - This module NEVER throws on any input.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Clause node kinds; § Drift control layer 1: unknown ⇒ opaque
 */
import ts from "typescript";
import { buildPhrase } from "./phrases.js";
import { unwrapParens } from "./templates/ast-helpers.js";
import { tryBuildBinding } from "./templates/binding.js";
import { tryBuildComparison } from "./templates/comparison.js";
import { tryBuildMembership } from "./templates/membership.js";
import { tryBuildPredicate } from "./templates/predicate.js";
import { tryBuildQuantifier } from "./templates/quantifier.js";
import type {
  AllOfClause,
  AnyOfClause,
  ClauseNode,
  ExplanationCoverage,
  ExplanationResult,
  IfThenElseClause,
  NotClause,
  OpaqueClause,
  PhraseNode,
  SimplificationMarker,
} from "./types.js";
import type { WalkContext } from "./walk-context.js";

// ---------------------------------------------------------------------------
// Leaf clause kinds — used to decide whether ! should toggle `negated` or
// produce a NotClause wrapper.
// ---------------------------------------------------------------------------

/**
 * The set of clause kinds that support a `negated` toggle on themselves.
 * Negating one of these flips its own `negated` flag rather than wrapping
 * in a NotClause.
 */
const LEAF_KINDS = new Set<ClauseNode["kind"]>([
  "comparison",
  "membership",
  "predicate",
  "booleanField",
  "quantifier",
]);

/** Returns true iff the clause kind supports inline negation (has a `negated` field). */
function isLeafKind(kind: ClauseNode["kind"]): boolean {
  return LEAF_KINDS.has(kind);
}

// ---------------------------------------------------------------------------
// Extension point: clause builders tried before the opaque fallback.
// Entries are tried in order; the first non-null result wins.
// ---------------------------------------------------------------------------

type ClauseBuilder = (node: ts.Expression, ctx: WalkContext) => ClauseNode | null;

/**
 * Ordered list of clause-level extension builders.
 * New templates append here — walker.ts is never modified for new templates.
 */
const clauseBuilders: readonly ClauseBuilder[] = [
  tryBuildComparison,
  tryBuildMembership,
  tryBuildPredicate,
  tryBuildQuantifier,
  // tryBuildBinding accepts ts.Node, not ts.Expression, so we wrap it here
  // to satisfy the ClauseBuilder signature. Only Expression subtypes reach
  // this point (non-expression nodes are block bodies, handled separately).
  (node, ctx) => tryBuildBinding(node, ctx),
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeOpaque(node: ts.Node, ctx: WalkContext, reason: string): OpaqueClause {
  return {
    kind: "opaque",
    source: node.getText(ctx.sourceFile),
    reason,
    tsRange: {
      start: node.getStart(ctx.sourceFile),
      end: node.getEnd(),
    },
    simplified: [],
    templateId: "opaque",
  };
}

/**
 * Toggles the `negated` field on a leaf clause node.
 * Returns a new node object — all nodes are treated as immutable.
 */
function toggleNegated(node: ClauseNode): ClauseNode {
  switch (node.kind) {
    case "comparison":
      return { ...node, negated: !node.negated };
    case "membership":
      return { ...node, negated: !node.negated };
    case "predicate":
      return { ...node, negated: !node.negated };
    case "booleanField":
      return { ...node, negated: !node.negated };
    case "quantifier":
      return { ...node, negated: !node.negated };
    // These kinds do not have a negated field — should not be called for them.
    case "allOf":
    case "anyOf":
    case "not":
    case "ifThenElse":
    case "whereBinding":
    case "opaque":
      // Unreachable: callers check isLeafKind before calling toggleNegated.
      return node;
  }
}

// ---------------------------------------------------------------------------
// Core dispatch
// ---------------------------------------------------------------------------

/**
 * Dispatches a TypeScript AST node to a ClauseNode.
 *
 * This is the recursive entry point. It is threaded through WalkContext so
 * template builders can call it without importing walker.ts.
 */
export function dispatchClause(node: ts.Node, ctx: WalkContext): ClauseNode {
  try {
    return dispatchClauseUnsafe(node, ctx);
  } catch {
    // Safety net — the cardinal invariant requires we never throw.
    return makeOpaque(node, ctx, "internal-error");
  }
}

function dispatchClauseUnsafe(node: ts.Node, ctx: WalkContext): ClauseNode {
  // Block body: only `{ return E; }` (zero leading statements) is handled
  // here. Everything else is routed through tryBuildBinding first, then falls
  // back to opaque with reason "block-shape".
  if (ts.isBlock(node)) {
    return dispatchBlock(node, ctx);
  }

  // From here on every branch expects an Expression.
  if (!ts.isExpression(node)) {
    return makeOpaque(node, ctx, "non-expression");
  }

  return dispatchExpression(node, ctx);
}

function dispatchBlock(block: ts.Block, ctx: WalkContext): ClauseNode {
  // Route through tryBuildBinding first — it handles const-chain patterns.
  const binding = tryBuildBinding(block, ctx);
  if (binding !== null) return binding;

  // Simple `{ return E; }` — exactly one statement that is a return.
  const firstStmt = block.statements[0];
  if (
    block.statements.length === 1 &&
    firstStmt !== undefined &&
    ts.isReturnStatement(firstStmt) &&
    firstStmt.expression !== undefined
  ) {
    return dispatchClause(firstStmt.expression, ctx);
  }

  // Any other block shape → opaque with "block-shape" until the binding task
  // handles const chains, destructuring, etc.
  return makeOpaque(block, ctx, "block-shape");
}

function dispatchExpression(expr: ts.Expression, ctx: WalkContext): ClauseNode {
  // Unwrap parentheses transparently.
  while (ts.isParenthesizedExpression(expr)) {
    expr = expr.expression;
  }

  // --- Connectives ---

  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;

    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return buildNAry("allOf", expr, ctx);
    }
    if (op === ts.SyntaxKind.BarBarToken) {
      return buildNAry("anyOf", expr, ctx);
    }
  }

  // --- Logical NOT ---

  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.ExclamationToken) {
    return dispatchNot(expr, ctx);
  }

  // --- Ternary ---

  if (ts.isConditionalExpression(expr)) {
    const ifThen: IfThenElseClause = {
      kind: "ifThenElse",
      condition: dispatchClause(expr.condition, ctx),
      whenTrue: dispatchClause(expr.whenTrue, ctx),
      whenFalse: dispatchClause(expr.whenFalse, ctx),
      tsRange: {
        start: expr.getStart(ctx.sourceFile),
        end: expr.getEnd(),
      },
      simplified: [],
      templateId: "ifThenElse",
    };
    return ifThen;
  }

  // --- Template builders ---

  for (const builder of clauseBuilders) {
    const result = builder(expr, ctx);
    if (result !== null) return result;
  }

  // --- Opaque fallback ---

  return makeOpaque(expr, ctx, "unrecognized-construct");
}

/**
 * Flattens a left-recursive binary `&&` or `||` chain into a single n-ary
 * AllOfClause or AnyOfClause.
 *
 * TypeScript parses `a && b && c` as `(a && b) && c` (left-associative).
 * We flatten the entire chain so the result has all three children at the same
 * level, matching CEL semantics and producing a cleaner prose outline.
 */
function buildNAry(
  kind: "allOf" | "anyOf",
  root: ts.BinaryExpression,
  ctx: WalkContext
): AllOfClause | AnyOfClause {
  const opKind =
    kind === "allOf" ? ts.SyntaxKind.AmpersandAmpersandToken : ts.SyntaxKind.BarBarToken;

  const children: ClauseNode[] = [];

  function collect(node: ts.Expression): void {
    // Flatten ONLY when the node is itself a same-operator BinaryExpression
    // (no paren guard needed — a ParenthesizedExpression is never a
    // BinaryExpression, so paren-wrapped sub-chains naturally fall into the
    // else branch and become a single nested child via dispatchClause).
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === opKind) {
      collect(node.left);
      collect(node.right);
    } else {
      children.push(dispatchClause(node, ctx));
    }
  }

  collect(root);

  const clause: AllOfClause | AnyOfClause = {
    kind,
    children,
    tsRange: {
      start: root.getStart(ctx.sourceFile),
      end: root.getEnd(),
    },
    simplified: [],
    templateId: kind,
  };

  return clause;
}

/**
 * Handles `!expr`.
 *
 * Rules:
 * 1. Dispatch the inner expression first.
 * 2. `!!X` — double negation: the inner result of `!X` may already be a leaf
 *    with `negated` toggled; double-negation cancels. We detect the case where
 *    the inner operand is itself a PrefixUnary `!` and dispatch straight
 *    through, effectively cancelling the two bangs.
 * 3. If the result is a LEAF kind → toggle `negated`.
 * 4. If the result is compound or opaque → wrap in NotClause.
 */
function dispatchNot(expr: ts.PrefixUnaryExpression, ctx: WalkContext): ClauseNode {
  const operand = expr.operand;

  // Double negation: !!X → dispatch X unchanged (the two ! cancel). Unwrap
  // parentheses first so `!(!X)` / `!!(X)` also take the fast-path instead of
  // producing a redundant not(not(...)).
  const unwrapped = unwrapParens(operand);
  if (
    ts.isPrefixUnaryExpression(unwrapped) &&
    unwrapped.operator === ts.SyntaxKind.ExclamationToken
  ) {
    return dispatchClause(unwrapped.operand, ctx);
  }

  const inner = dispatchClause(operand, ctx);

  if (isLeafKind(inner.kind)) {
    return toggleNegated(inner);
  }

  // Compound or opaque → structural NotClause.
  const notClause: NotClause = {
    kind: "not",
    child: inner,
    tsRange: {
      start: expr.getStart(ctx.sourceFile),
      end: expr.getEnd(),
    },
    simplified: [],
    templateId: "not",
  };
  return notClause;
}

// ---------------------------------------------------------------------------
// Coverage and result assembly
// ---------------------------------------------------------------------------

/**
 * Traverses the entire clause+phrase tree to count nodes and collect markers.
 *
 * Uses an explicit switch with `never` exhaustiveness so adding a new kind
 * fails the build rather than silently being missed.
 */
function collectCoverage(root: ClauseNode): {
  coverage: ExplanationCoverage;
  markers: readonly SimplificationMarker[];
} {
  let clauses = 0;
  let opaqueClauses = 0;
  let codePhrases = 0;
  const markerSet = new Set<SimplificationMarker>();

  function addMarkers(markers: readonly SimplificationMarker[]): void {
    for (const m of markers) {
      markerSet.add(m);
    }
  }

  function visitPhrase(phrase: PhraseNode): void {
    addMarkers(phrase.simplified);
    switch (phrase.kind) {
      case "path":
      case "literal":
      case "itemRef":
        break;
      case "literalList":
        for (const item of phrase.items) {
          visitPhrase(item);
        }
        break;
      case "fallback":
        visitPhrase(phrase.primary);
        visitPhrase(phrase.fallback);
        break;
      case "count":
        visitPhrase(phrase.of);
        break;
      case "code":
        codePhrases++;
        break;
      default: {
        // Exhaustiveness check — TypeScript will error if a PhraseNode kind
        // is not handled above.
        const _exhaustive: never = phrase;
        return _exhaustive;
      }
    }
  }

  function visitClause(clause: ClauseNode): void {
    clauses++;
    addMarkers(clause.simplified);
    switch (clause.kind) {
      case "allOf":
      case "anyOf":
        for (const child of clause.children) {
          visitClause(child);
        }
        break;
      case "not":
        visitClause(clause.child);
        break;
      case "ifThenElse":
        visitClause(clause.condition);
        visitClause(clause.whenTrue);
        visitClause(clause.whenFalse);
        break;
      case "comparison":
        visitPhrase(clause.left);
        visitPhrase(clause.right);
        break;
      case "membership":
        visitPhrase(clause.subject);
        visitPhrase(clause.object);
        break;
      case "predicate":
        visitPhrase(clause.subject);
        if (clause.argument !== undefined) {
          visitPhrase(clause.argument);
        }
        break;
      case "booleanField":
        visitPhrase(clause.field);
        break;
      case "quantifier":
        visitPhrase(clause.list);
        visitClause(clause.body);
        break;
      case "whereBinding":
        for (const binding of clause.bindings) {
          visitPhrase(binding.value);
        }
        visitClause(clause.body);
        break;
      case "opaque":
        opaqueClauses++;
        break;
      default: {
        // Exhaustiveness check — TypeScript will error if a ClauseNode kind
        // is not handled above.
        const _exhaustive: never = clause;
        return _exhaustive;
      }
    }
  }

  visitClause(root);

  // Stable, deduplicated marker order (insertion order of the set).
  const markers: SimplificationMarker[] = [...markerSet];

  return {
    coverage: { clauses, opaqueClauses, codePhrases },
    markers,
  };
}

// ---------------------------------------------------------------------------
// Public: explainZone
// ---------------------------------------------------------------------------

import type { CelZone } from "@mike-north/celscript-compiler";
import type { ExplainOptions } from "./types.js";

/**
 * Produces an ExplanationResult for a single celscript zone.
 *
 * Accepts a zone extracted by the compiler and the companion TypeChecker.
 * Never throws — all unknown constructs produce opaque/code bail-out nodes.
 */
export function explainZone(
  zone: CelZone,
  checker: ts.TypeChecker,
  _options?: ExplainOptions
): ExplanationResult {
  const sourceFile = zone.exportAssignment.getSourceFile();

  // Resolve context param name (identifier form only).
  let contextParamName: string | undefined;
  if (zone.contextParam !== undefined && ts.isIdentifier(zone.contextParam.name)) {
    contextParamName = zone.contextParam.name.text;
  }

  const ctx: WalkContext = {
    checker,
    contextParamName,
    itemBindings: new Map(),
    constBindings: new Map(),
    sourceFile,
    dispatchClause,
    buildPhrase,
  };

  const root = dispatchClause(zone.body, ctx);
  // collectCoverage recursion depth is bounded by source nesting depth — the
  // same bound that dispatch itself observes — so it cannot overflow beyond
  // what dispatch already permits.
  const { coverage, markers } = collectCoverage(root);

  return { root, coverage, markers };
}
