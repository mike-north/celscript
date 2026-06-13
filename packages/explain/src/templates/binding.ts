/**
 * Template builders for binding constructs: const-decl chains, IIFE lifts,
 * destructuring binds, and the ??/?. fallback phrase builder.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Template catalog — whereBinding
 *
 * Notes on extension points:
 * - `tryBuildBinding` receives both BLOCK bodies (for const-chain unwrapping)
 *   and IIFE call expressions (for IIFE-lift pattern).
 * - `tryBuildBindingPhrase` is the phrase-level builder for `??` / `?.`
 *   seam fusion; it is registered in phrases.ts's phraseBuilders array.
 *
 * @see spec/20-lowering.md § Block-body const-decl chain
 * @see spec/20-lowering.md § IIFE→cel.bind lift
 * @see spec/20-lowering.md § Destructuring bindings
 */
import ts from "typescript";
import type {
  ClauseNode,
  FallbackPhrase,
  PathPhrase,
  PhraseNode,
  WhereBinding,
  WhereBindingClause,
} from "../types.js";
import { deriveContext, type WalkContext } from "../walk-context.js";
import { rangeOf, unwrapParens } from "./ast-helpers.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Checks whether a VariableDeclarationList is a `const` single-declarator
 * (not `let` or `var`, and not multiple declarators).
 */
function isSingleConst(decl: ts.VariableDeclarationList): boolean {
  return (decl.flags & ts.NodeFlags.Const) !== 0 && decl.declarations.length === 1;
}

/**
 * Attempts to process an object binding pattern element and produce
 * one or more WhereBindings.
 *
 * - Simple `{ a }` → name="a", value=buildPhrase(receiver.a)
 * - Renamed `{ a: renamed }` → name="renamed", value=buildPhrase(receiver.a)
 * - Default `{ a = D }` → name="a", value=FallbackPhrase(primary=path receiver.a, fallback=buildPhrase(D))
 * - Rest `{ ...rest }` → return null (bail)
 * - Nested `{ a: { b } }` → return null (bail)
 * - Computed `{ [k]: v }` → return null (bail)
 *
 * Returns `null` if any element cannot be handled (rest/nested/computed).
 * Returns `{ binding, name }` if handled, where `name` is the local binding name.
 */
function tryBuildObjectBindingElement(
  element: ts.BindingElement,
  receiverPath: string | undefined,
  receiverNode: ts.Expression,
  ctx: WalkContext
): { binding: WhereBinding; name: string } | null {
  // Rest element → bail
  if (element.dotDotDotToken !== undefined) return null;

  const propertyName = element.propertyName;
  const nameNode = element.name;

  // Nested destructuring → bail
  if (!ts.isIdentifier(nameNode)) return null;
  // Computed property name → bail
  if (
    propertyName !== undefined &&
    !ts.isIdentifier(propertyName) &&
    !ts.isStringLiteralLike(propertyName)
  ) {
    return null;
  }

  // The original property key on the source object
  let propKey: string;
  if (propertyName === undefined) {
    // Simple shorthand: { a } → prop key is "a"
    propKey = nameNode.text;
  } else if (ts.isIdentifier(propertyName)) {
    propKey = propertyName.text;
  } else if (ts.isStringLiteralLike(propertyName)) {
    propKey = propertyName.text;
  } else {
    return null; // computed
  }

  const localName = nameNode.text;
  const tsRange = rangeOf(element, ctx.sourceFile);

  // Build the primary phrase for the member access on the receiver.
  // If the receiver phrases to a path, synthesize a PathPhrase directly.
  let primaryPhrase: PhraseNode;
  if (receiverPath !== undefined) {
    // We can build a clean PathPhrase without needing to reconstruct a synthetic node.
    const memberPath = `${receiverPath}.${propKey}`;
    const primaryPath: PathPhrase = {
      kind: "path",
      path: memberPath,
      tsRange,
      simplified: [],
      templateId: "phrase.path",
    };
    primaryPhrase = primaryPath;
  } else {
    // Receiver does not phrase as a path — build a phrase for the member access.
    // We still try by creating a property access phrase as code fallback.
    // Use ctx.buildPhrase on the receiver and emit a code phrase for the access.
    primaryPhrase = ctx.buildPhrase(receiverNode, ctx);
    // If receiver itself is a code phrase, leave as-is; otherwise wrap in path notation.
    if (primaryPhrase.kind === "path") {
      const memberPath = `${primaryPhrase.path}.${propKey}`;
      primaryPhrase = {
        kind: "path",
        path: memberPath,
        tsRange,
        simplified: [],
        templateId: "phrase.path",
      };
    }
    // else: code phrase for receiver — leave primaryPhrase as the code phrase
  }

  // Handle default initializer: `{ a = D }` → FallbackPhrase
  let value: PhraseNode;
  if (element.initializer !== undefined) {
    const fallbackValue = ctx.buildPhrase(element.initializer, ctx);
    const fallback: FallbackPhrase = {
      kind: "fallback",
      primary: primaryPhrase,
      fallback: fallbackValue,
      tsRange,
      simplified: ["fallback-collapsed"],
      templateId: "phrase.fallback",
    };
    value = fallback;
  } else {
    value = primaryPhrase;
  }

  const binding: WhereBinding = { name: localName, value, tsRange };
  return { binding, name: localName };
}

// TODO: tryExpandObjectPattern and tryBuildObjectBindingElement share overlapping
// propKey-extraction logic (the propertyName → propKey derivation). A future
// consolidation could extract a shared `extractPropKey` helper. Deferred because
// the two functions differ enough in their surrounding logic that the refactor
// requires design judgment — it is not a mechanical extraction.
/**
 * Attempts to parse an object binding pattern destructuring into WhereBindings.
 *
 * Returns `null` if any element cannot be handled (rest/nested/computed).
 * Returns an array of `{ binding, name }` entries otherwise.
 *
 * Context-param identity bindings are elided: if the receiver IS the context
 * param (i.e., `const { user } = ctx`) the binding is identity and must be
 * omitted from bindings but the local name should still be added to
 * constBindings so the body can reference it as PathPhrase("user").
 *
 * Returns `null` on bail conditions.
 */
function tryExpandObjectPattern(
  pattern: ts.ObjectBindingPattern,
  initializer: ts.Expression,
  ctx: WalkContext
): { binding: WhereBinding | null; name: string }[] | null {
  // Determine if the initializer is the context param itself (identity bind elision).
  const isContextParam =
    ctx.contextParamName !== undefined &&
    ts.isIdentifier(initializer) &&
    initializer.text === ctx.contextParamName;

  // Determine the receiver path for member access synthesis.
  // If the initializer is a const binding already in constBindings, treat as a path.
  let receiverPath: string | undefined;
  if (isContextParam) {
    // e.g. `const { user } = ctx` — receiver path from constBindings names
    // The path of each field IS just the field name.
    receiverPath = ""; // sentinel: empty prefix means just use propKey
  } else {
    // Check if the initializer phrases to a path via buildPhrase
    const initPhrase = ctx.buildPhrase(initializer, ctx);
    if (initPhrase.kind === "path") {
      receiverPath = initPhrase.path;
    } else {
      receiverPath = undefined;
    }
  }

  const result: { binding: WhereBinding | null; name: string }[] = [];

  for (const element of pattern.elements) {
    // Rest element → bail
    if (element.dotDotDotToken !== undefined) return null;

    const nameNode = element.name;
    if (!ts.isIdentifier(nameNode)) return null; // nested pattern → bail

    const propertyName = element.propertyName;
    if (
      propertyName !== undefined &&
      !ts.isIdentifier(propertyName) &&
      !ts.isStringLiteralLike(propertyName)
    ) {
      return null; // computed key → bail
    }

    let propKey: string;
    if (propertyName === undefined) {
      propKey = nameNode.text;
    } else if (ts.isIdentifier(propertyName)) {
      propKey = propertyName.text;
    } else if (ts.isStringLiteralLike(propertyName)) {
      propKey = propertyName.text;
    } else {
      // Computed key — already excluded above, but satisfies exhaustiveness
      return null;
    }

    const localName = nameNode.text;
    const tsRange = rangeOf(element, ctx.sourceFile);

    if (isContextParam) {
      // Identity-bind elision:
      // `const { user } = ctx` → localName binds to ctx.user (path "user")
      // BUT: if there's a default initializer, it's not a pure identity.
      if (element.initializer !== undefined) {
        // `const { user = fallback } = ctx` — not pure identity; produce FallbackPhrase
        const primaryPath: PathPhrase = {
          kind: "path",
          path: propKey,
          tsRange,
          simplified: [],
          templateId: "phrase.path",
        };
        const fallbackValue = ctx.buildPhrase(element.initializer, ctx);
        const fallback: FallbackPhrase = {
          kind: "fallback",
          primary: primaryPath,
          fallback: fallbackValue,
          tsRange,
          simplified: ["fallback-collapsed"],
          templateId: "phrase.fallback",
        };
        const binding: WhereBinding = { name: localName, value: fallback, tsRange };
        result.push({ binding, name: localName });
      } else {
        // Pure identity: { user } = ctx where localName === propKey => elide (no binding)
        // but still register the name (push with binding:null)
        result.push({ binding: null, name: localName });
      }
    } else {
      // Non-context-param receiver
      let memberPath: string | undefined;
      if (receiverPath !== undefined) {
        memberPath = `${receiverPath}.${propKey}`;
      }

      let primaryPhrase: PhraseNode;
      if (memberPath !== undefined) {
        primaryPhrase = {
          kind: "path",
          path: memberPath,
          tsRange,
          simplified: [],
          templateId: "phrase.path",
        };
      } else {
        // Use tryBuildObjectBindingElement for the generic fallback
        const elemResult = tryBuildObjectBindingElement(element, receiverPath, initializer, ctx);
        if (elemResult === null) return null;
        result.push({ binding: elemResult.binding, name: elemResult.name });
        continue;
      }

      // Default initializer
      let value: PhraseNode;
      if (element.initializer !== undefined) {
        const fallbackValue = ctx.buildPhrase(element.initializer, ctx);
        const fallback: FallbackPhrase = {
          kind: "fallback",
          primary: primaryPhrase,
          fallback: fallbackValue,
          tsRange,
          simplified: ["fallback-collapsed"],
          templateId: "phrase.fallback",
        };
        value = fallback;
      } else {
        value = primaryPhrase;
      }

      const binding: WhereBinding = { name: localName, value, tsRange };
      result.push({ binding, name: localName });
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Block const-chain handling
// ---------------------------------------------------------------------------

/**
 * Attempts to parse a Block as a const-decl chain:
 * `{ const A = E1; const B = E2; ...; return EXPR; }`
 *
 * Zero or more leading `const` VariableStatements (each with a single
 * declarator), followed by a single `return EXPR;`.
 *
 * Returns null if the block shape is invalid (let, multiple declarators, etc.)
 */
function tryParseConstChain(block: ts.Block, ctx: WalkContext): ClauseNode | null {
  const stmts = block.statements;

  // Must have at least one statement
  if (stmts.length === 0) return null;

  // The last statement must be a return with an expression
  const lastStmt = stmts[stmts.length - 1];
  if (
    lastStmt === undefined ||
    !ts.isReturnStatement(lastStmt) ||
    lastStmt.expression === undefined
  ) {
    return null;
  }

  const leadingStmts = Array.from(stmts).slice(0, stmts.length - 1);

  // Validate all leading statements are valid const declarations
  for (const stmt of leadingStmts) {
    if (!ts.isVariableStatement(stmt)) return null;
    const decl = stmt.declarationList;
    // Must be const with exactly one declarator
    if (!isSingleConst(decl)) return null;
    const varDecl = decl.declarations[0];
    if (varDecl === undefined) return null;
    // Initializer must exist
    if (varDecl.initializer === undefined) return null;
  }

  // Process: build bindings in order, threading constBindings
  const bindings: WhereBinding[] = [];
  let currentCtx = ctx;
  const allNames: string[] = [];

  for (const stmt of leadingStmts) {
    if (!ts.isVariableStatement(stmt)) return null;
    const varDecl = stmt.declarationList.declarations[0];
    if (varDecl?.initializer === undefined) return null;

    const initializer = varDecl.initializer;
    const nameNode = varDecl.name;

    if (ts.isIdentifier(nameNode)) {
      // Simple identifier binding
      const name = nameNode.text;
      const value = currentCtx.buildPhrase(initializer, currentCtx);
      const tsRange = rangeOf(varDecl, ctx.sourceFile);
      bindings.push({ name, value, tsRange });
      allNames.push(name);
      // Derive context with this name added to constBindings for subsequent bindings
      currentCtx = deriveContext(currentCtx, { addConstBindings: [name] });
    } else if (ts.isObjectBindingPattern(nameNode)) {
      // Object destructuring pattern
      const expanded = tryExpandObjectPattern(nameNode, initializer, currentCtx);
      if (expanded === null) return null;

      const newNames: string[] = [];
      for (const entry of expanded) {
        if (entry.binding !== null) {
          bindings.push(entry.binding);
        }
        newNames.push(entry.name);
        allNames.push(entry.name);
      }
      // Derive context with all new names
      if (newNames.length > 0) {
        currentCtx = deriveContext(currentCtx, { addConstBindings: newNames });
      }
    } else {
      // Array binding pattern or other → bail
      return null;
    }
  }

  // If no bindings after elision (all were context-param identity), return null
  // so the walker can handle it more naturally (avoids empty whereBinding clause).
  if (bindings.length === 0) return null;

  // Build the body context with ALL accumulated names
  const bodyCtx = deriveContext(ctx, { addConstBindings: allNames });
  // lastStmt.expression was already validated as defined in the guard above
  const body = ctx.dispatchClause(lastStmt.expression, bodyCtx);

  const tsRange = rangeOf(block, ctx.sourceFile);
  const result: WhereBindingClause = {
    kind: "whereBinding",
    bindings,
    body,
    tsRange,
    simplified: [],
    templateId: "whereBinding",
  };
  return result;
}

// ---------------------------------------------------------------------------
// IIFE lift handling
// ---------------------------------------------------------------------------

/**
 * Attempts to match an IIFE call expression:
 * `((x) => body)(arg)` or `((x, y) => body)(a, b)` or `(() => body)()`
 *
 * Returns the arrow function and argument list if matched, null otherwise.
 */
function matchIIFE(
  node: ts.Expression
): { arrow: ts.ArrowFunction; args: readonly ts.Expression[] } | null {
  if (!ts.isCallExpression(node)) return null;

  // Callee must be a parenthesized arrow function (or bare arrow)
  const callee = unwrapParens(node.expression);

  if (!ts.isArrowFunction(callee)) return null;

  const args = node.arguments;
  return { arrow: callee, args };
}

/**
 * Processes an IIFE pattern into a WhereBindingClause.
 * ((x) => body)(arg) → whereBinding with x=arg, body dispatched in that context.
 */
function tryBuildIIFE(
  arrow: ts.ArrowFunction,
  args: readonly ts.Expression[],
  ctx: WalkContext
): ClauseNode | null {
  const params = arrow.parameters;

  // Zero-arg IIFE: (() => body)() → dispatch body directly (no bindings)
  if (params.length === 0) {
    // Dispatch the arrow body directly — no bindings to introduce
    return ctx.dispatchClause(arrow.body, ctx);
  }

  // Param count must match arg count
  if (params.length !== args.length) return null;

  const bindings: WhereBinding[] = [];
  const newNames: string[] = [];
  let currentCtx = ctx;

  for (let i = 0; i < params.length; i++) {
    const param = params[i];
    const arg = args[i];
    if (param === undefined || arg === undefined) return null;

    const paramName = param.name;

    if (ts.isIdentifier(paramName)) {
      const name = paramName.text;
      const value = currentCtx.buildPhrase(arg, currentCtx);
      const tsRange = rangeOf(param, ctx.sourceFile);
      bindings.push({ name, value, tsRange });
      newNames.push(name);
      currentCtx = deriveContext(currentCtx, { addConstBindings: [name] });
    } else if (ts.isObjectBindingPattern(paramName)) {
      // Destructuring IIFE param — bail (rare, complex)
      return null;
    } else {
      return null;
    }
  }

  if (bindings.length === 0) return null;

  // If the arrow body is itself a block, recurse into const-chain handling
  // within the bound context (spec: nested const chains inside IIFE body).
  const bodyCtx = deriveContext(ctx, { addConstBindings: newNames });

  let body: ClauseNode;
  if (ts.isBlock(arrow.body)) {
    // Try const-chain inside the IIFE body
    const innerChain = tryParseConstChain(arrow.body, bodyCtx);
    if (innerChain !== null) {
      // Merge the inner bindings into ours
      if (innerChain.kind === "whereBinding" && innerChain.bindings.length > 0) {
        const mergedBindings = [...bindings, ...innerChain.bindings];
        const tsRange = rangeOf(arrow.body, ctx.sourceFile);
        const merged: WhereBindingClause = {
          kind: "whereBinding",
          bindings: mergedBindings,
          body: innerChain.body,
          tsRange,
          simplified: [],
          templateId: "whereBinding",
        };
        return merged;
      }
      body = innerChain;
    } else {
      body = ctx.dispatchClause(arrow.body, bodyCtx);
    }
  } else {
    body = ctx.dispatchClause(arrow.body, bodyCtx);
  }

  const tsRange = rangeOf(arrow, ctx.sourceFile);
  const result: WhereBindingClause = {
    kind: "whereBinding",
    bindings,
    body,
    tsRange,
    simplified: [],
    templateId: "whereBinding",
  };
  return result;
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/**
 * Returns a WhereBindingClause for const-decl chains, IIFE lifts, or
 * destructuring binds, or `null` if the node does not match.
 *
 * Receives both Block nodes (for `{ const x = …; return …; }` patterns)
 * and CallExpression nodes (for `((x) => body)(arg)` IIFE lifts).
 *
 * Cardinal invariant: never throws; unrecognized shapes → `return null`.
 */
export function tryBuildBinding(node: ts.Node, ctx: WalkContext): ClauseNode | null {
  try {
    // Case 1: Block body → const-chain
    if (ts.isBlock(node)) {
      return tryParseConstChain(node, ctx);
    }

    // Case 2: IIFE call expression (unwrap parentheses first)
    if (ts.isExpression(node)) {
      const iife = matchIIFE(unwrapParens(node));
      if (iife !== null) {
        return tryBuildIIFE(iife.arrow, iife.args, ctx);
      }
    }

    return null;
  } catch {
    // Cardinal invariant: never throw
    return null;
  }
}

/**
 * Phrase-level builder for `??` / `?.` seam-fusion patterns.
 * Returns a FallbackPhrase or `null` if the node does not match.
 *
 * Registered in phrases.ts's `phraseBuilders` extension array.
 *
 * Handles:
 *   1. `A ?? D` → FallbackPhrase { primary: buildPhrase(A), fallback: buildPhrase(D) }
 *   2. `a?.b ?? d` → same (A is already the optional-chain; buildPhrase handles it)
 *   3. Bare `a?.b` with no `??` → conservatively return null (→ code phrase fallback)
 */
export function tryBuildBindingPhrase(node: ts.Expression, ctx: WalkContext): PhraseNode | null {
  try {
    // Unwrap parentheses
    const current = unwrapParens(node);

    // Case 1 & 2: BinaryExpression with `??` (QuestionQuestionToken)
    if (
      ts.isBinaryExpression(current) &&
      current.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
    ) {
      const tsRange = rangeOf(current, ctx.sourceFile);
      const primary = ctx.buildPhrase(current.left, ctx);
      const fallback = ctx.buildPhrase(current.right, ctx);

      const result: FallbackPhrase = {
        kind: "fallback",
        primary,
        fallback,
        tsRange,
        simplified: ["fallback-collapsed"],
        templateId: "phrase.fallback",
      };
      return result;
    }

    // Case 3: Bare optional chain without `??` → conservatively return null
    // (let it fall to code phrase — no risk of incorrect output)

    return null;
  } catch {
    // Cardinal invariant: never throw
    return null;
  }
}
