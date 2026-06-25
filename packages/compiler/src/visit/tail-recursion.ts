import ts from "typescript";
import { DIAGNOSTIC_CODES } from "../diagnostics.js";
import {
  type Fragment,
  EMPTY_FRAGMENT,
  compose,
  wrap,
} from "../sourcemap.js";
import { typeAllowsBooleanCondition } from "../recognizers.js";
import type {
  CelFnHelper,
  ConstBinding,
  EmitContext,
  HeadTailDestructure,
  LengthZeroGuard,
  PredicateArm,
  SubstitutedCallable,
  TailCallExtraParam,
  TailCallShape,
} from "./types.js";
import {
  boolLiteralValue,
  diag,
  isCelReservedWord,
  isValidCelIdentifier,
  locOf,
  reserveAuthorBindNames,
  validateCelBindingName,
} from "./utils.js";
import {
  emitWithBindingsAround,
} from "./blocks-destructuring.js";
import { emit } from "./emit.js";
import { resolveCallableArg } from "./celfn-inlining.js";

// ---------------------------------------------------------------------------
// Tail-call recursion fold (spec § Tail-call recursion fold, issue #3)
//
// A celFn helper whose body recurses on a shrinking-list shape can be
// folded into a CEL iteration macro at the call site instead of being
// inlined as a recursive expression (which CEL has no form for). The
// recognizer matches three shapes:
//
//   .exists shape:
//     if (xs.length === 0) return false;
//     const [head, ...tail] = xs;
//     if (P(head)) return true;
//     return SELF(tail);
//   -> xs.exists(head, P(head))
//
//   .all shape (non-negated predicate):
//     if (xs.length === 0) return true;
//     const [head, ...tail] = xs;
//     if (P(head)) return false;
//     return SELF(tail);
//   -> xs.all(head, !P(head))
//
//   .all shape with !-unwrap:
//     if (xs.length === 0) return true;
//     const [head, ...tail] = xs;
//     if (!P(head)) return false;
//     return SELF(tail);
//   -> xs.all(head, P(head))   (! removed for the natural .all idiom)
//
// Supports both single-parameter (iterable-only) helpers and multi-parameter
// helpers with extra params (including function-typed predicate parameters
// that are inlined at the call site).
//
// Helpers that recurse but don't match the shape are rejected with
// CEL020 (recursion not in tail position) or CEL021 (recursion is in
// tail position but the surrounding shape isn't foldable).
// ---------------------------------------------------------------------------


/**
 * Recognize a tail-call shape on a celFn helper. Returns:
 *  - `null` if the helper doesn't recurse at all (the regular inlining
 *    path handles non-recursive helpers).
 *  - `{ kind: "match" }` if the recursion matches a supported pattern.
 *  - `{ kind: "reject" }` if the helper recurses but the shape isn't
 *    foldable — the caller emits the diagnostic at the call site.
 */
export function recognizeTailCallShape(
  helper: CelFnHelper,
):
  | { kind: "match"; shape: TailCallShape }
  | { kind: "reject"; code: "CEL020" | "CEL021"; message: string }
  | null {
  const arrow = helper.arrow;
  if (!ts.isBlock(arrow.body)) return null;

  // Skip helpers that don't recurse — those go through the regular
  // inlining path. We detect recursion structurally by looking for any
  // identifier reference matching the helper's name. False positives
  // are caught by the structural checks below; the call-site recursion
  // guard provides a second line of defense.
  if (!bodyCallsByName(arrow.body, helper.name)) return null;

  // The helper takes at least one parameter (the iterable). Extra
  // parameters are allowed in Phase 2 — they're either function-typed
  // (inlined at the call site) or value-typed (bound via cel.bind).
  if (arrow.parameters.length < 1) {
    return {
      kind: "reject",
      code: "CEL021",
      message: `Helper \`${helper.name}\` recurses but has no parameters; the tail-call fold needs at least one parameter (the iterable being recursed on).`,
    };
  }

  // Each helper parameter MUST be a plain identifier (no rest, default,
  // destructuring). The standard celFn parameter validator runs after the
  // fold, so we enforce the parts the fold itself relies on here.
  const paramNames: string[] = [];
  for (const p of arrow.parameters) {
    if (!ts.isIdentifier(p.name)) {
      return {
        kind: "reject",
        code: "CEL021",
        message: `Helper \`${helper.name}\` recurses but parameter \`${p.name.getText()}\` isn't a plain identifier.`,
      };
    }
    if (p.dotDotDotToken || p.initializer) {
      return {
        kind: "reject",
        code: "CEL021",
        message: `Helper \`${helper.name}\` recurses but parameter \`${p.name.text}\` has a rest or default modifier; helpers must declare plain identifier parameters.`,
      };
    }
    paramNames.push(p.name.text);
  }
  const [iterableName, ...extraNames] = paramNames;
  if (iterableName === undefined) {
    // Unreachable given the length check above; explicit for the
    // type-narrowing path.
    return {
      kind: "reject",
      code: "CEL021",
      message: `Helper \`${helper.name}\` recurses but has no iterable parameter.`,
    };
  }

  // Statement shape: exactly 4 statements (length-zero guard, destructure,
  // predicate arm, recursive return). Anything else is rejected.
  const stmts = arrow.body.statements;
  if (stmts.length !== 4) {
    return {
      kind: "reject",
      code: "CEL021",
      message: `Helper \`${helper.name}\` recurses but doesn't match the tail-call fold shape: expected 4 statements (length-zero guard, destructure, predicate arm, recursive return) but got ${String(stmts.length)}.`,
    };
  }

  // Statement 0: `if (XS.length === 0) return BASE;`
  const baseGuard = matchLengthZeroGuard(stmts[0], iterableName);
  if (!baseGuard) {
    return {
      kind: "reject",
      code: "CEL021",
      message: `Helper \`${helper.name}\` recurses but doesn't start with \`if (${iterableName}.length === 0) return <bool>;\`.`,
    };
  }

  // Statement 1: `const [HEAD, ...TAIL] = XS;`
  const destructure = matchHeadTailDestructure(stmts[1], iterableName);
  if (!destructure) {
    return {
      kind: "reject",
      code: "CEL021",
      message: `Helper \`${helper.name}\` recurses but the second statement isn't \`const [head, ...tail] = ${iterableName};\`.`,
    };
  }

  // Statement 2: `if (P) return EARLY;` (optionally `if (!P) return EARLY;`)
  const predicateArm = matchPredicateArm(stmts[2]);
  if (!predicateArm) {
    return {
      kind: "reject",
      code: "CEL021",
      message: `Helper \`${helper.name}\` recurses but the predicate arm isn't \`if (<predicate>) return <bool>;\`.`,
    };
  }

  // The predicate itself MUST NOT contain a self-call. A predicate like
  // `if (P || SELF(tail)) return true;` has recursion in non-tail
  // position (the OR consumes the result of SELF before the return), so
  // the fold would silently produce wrong CEL — either reintroducing
  // recursion in the macro callback or referencing the unbound `tail`.
  if (bodyCallsByName(predicateArm.predicate, helper.name)) {
    return {
      kind: "reject",
      code: "CEL020",
      message: `Helper \`${helper.name}\` recurses but the recursive call appears in the predicate arm, not in tail position. Move the recursion to the trailing \`return ${helper.name}(${destructure.tailName});\`.`,
    };
  }

  // The predicate MUST NOT reference the iterable parameter or the
  // tail binding by name — both would dangle in the lowered macro
  // callback (the iterable parameter has no CEL representation; the
  // tail binding doesn't exist in the macro's scope). The macro
  // callback's only bound name is `head`; the predicate may reference
  // `head`, any extra helper parameter (those get bound separately or
  // inlined), and surrounding zone bindings.
  const stray = predicateMentionsForbiddenName(predicateArm.predicate, [
    iterableName,
    destructure.tailName,
  ]);
  if (stray !== null) {
    return {
      kind: "reject",
      code: "CEL021",
      message: `Helper \`${helper.name}\`'s predicate references \`${stray}\`, which has no representation inside the lowered macro callback. The predicate may only depend on \`${destructure.headName}\`, the helper's extra parameters, and surrounding zone bindings.`,
    };
  }

  // Statement 3: `return SELF(TAIL, …);` (the tail-position recursive call)
  const tailCall = matchSelfTailCall(
    stmts[3],
    helper.name,
    destructure.tailName,
    extraNames,
  );
  if (tailCall === null) {
    return {
      kind: "reject",
      code: "CEL021",
      message: `Helper \`${helper.name}\` recurses but the trailing return isn't \`return ${helper.name}(${destructure.tailName});\`.`,
    };
  }
  if (tailCall === false) {
    return {
      kind: "reject",
      code: "CEL020",
      message: `Helper \`${helper.name}\` recurses but the recursive call isn't in tail position. Only \`return ${helper.name}(${destructure.tailName})\` is foldable.`,
    };
  }

  // Base + early returns must be opposite booleans so the lift is
  // unambiguous (one direction maps to .exists, the other to .all).
  if (baseGuard.returnValue === predicateArm.returnValue) {
    return {
      kind: "reject",
      code: "CEL021",
      message: `Helper \`${helper.name}\` has a base case and predicate arm that both return ${String(baseGuard.returnValue)}; the lift needs opposite booleans to map cleanly to .exists / .all.`,
    };
  }

  // Classification:
  //   base=false, early=true  -> .exists, predicate is P (no negate)
  //   base=true,  early=false -> .all,    predicate is !P
  //   …with !P early-arm    -> .all,    predicate unwraps to P
  const isExistsShape =
    !baseGuard.returnValue && predicateArm.returnValue;
  const macro: "exists" | "all" = isExistsShape ? "exists" : "all";
  // For .all: the natural form is "every element satisfies the
  // predicate". If the user wrote `if (P) return false;` they meant
  // "if any element fails P, return false", which in .all terms is
  // `!P`. If they wrote `if (!P) return false;` we unwrap the `!`
  // and get the natural P-as-predicate form.
  let predicate = predicateArm.predicate;
  let negatePredicate = false;
  if (macro === "all") {
    const unwrapped = unwrapLeadingNot(predicate);
    if (unwrapped) {
      predicate = unwrapped;
    } else {
      negatePredicate = true;
    }
  }

  // Classify each extra parameter by syntactic use in the predicate:
  // function-typed iff it appears as a CallExpression callee, otherwise
  // value-typed. Callable params will be inlined at call sites; value-
  // typed params are bound via cel.bind around the macro call.
  const extraParams: TailCallExtraParam[] = extraNames.map((name) => ({
    name,
    isCallable: bodyCallsByName(predicateArm.predicate, name),
  }));

  return {
    kind: "match",
    shape: {
      iterableParamName: iterableName,
      headName: destructure.headName,
      predicate,
      macro,
      negatePredicate,
      extraParams,
    },
  };
}

/**
 * True iff `node` syntactically calls a function named `name` anywhere in
 * its subtree. Used to detect helpers that recurse.
 *
 * Only `CallExpression` callees with that text qualify — property names
 * (`obj.foo`), object-literal keys, destructuring property-name nodes,
 * and bare reference uses don't count. A helper named `find` is NOT
 * misclassified as recursive just because the body says `xs.find(...)`.
 */
export function bodyCallsByName(node: ts.Node, name: string): boolean {
  let found = false;
  function walk(n: ts.Node): void {
    if (found) return;
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === name
    ) {
      found = true;
      return;
    }
    ts.forEachChild(n, walk);
  }
  walk(node);
  return found;
}

/**
 * Walk a predicate expression and return the first forbidden name it
 * references in a value position, or `null` if none. Used by the tail-
 * call recognizer to surface predicates that would dangle inside the
 * lowered macro callback (the iterable parameter has no representation
 * once folded; the tail binding doesn't exist in the macro's scope).
 *
 * Property-name positions and object-key positions are skipped — an
 * unrelated `obj.roles` member access doesn't count as "referencing
 * `roles`" if `roles` is the iterable parameter's name.
 */
export function predicateMentionsForbiddenName(
  predicate: ts.Expression,
  forbidden: readonly string[],
): string | null {
  let hit: string | null = null;
  function walk(n: ts.Node, isValuePosition: boolean): void {
    if (hit !== null) return;
    if (isValuePosition && ts.isIdentifier(n)) {
      const matched = forbidden.find((f) => f === n.text);
      if (matched !== undefined) {
        hit = matched;
        return;
      }
    }
    if (ts.isPropertyAccessExpression(n)) {
      walk(n.expression, true);
      // n.name is a property name — skip, never a value reference.
      return;
    }
    if (ts.isPropertyAssignment(n)) {
      // Object literal `{ name: VALUE }` — `name` is a key (skip),
      // VALUE is a value-position reference.
      walk(n.initializer, true);
      return;
    }
    ts.forEachChild(n, (c) => {
      walk(c, isValuePosition);
    });
  }
  walk(predicate, true);
  return hit;
}


/** Match `if (NAME.length === 0) return <bool>;`. */
export function matchLengthZeroGuard(
  stmt: ts.Statement | undefined,
  iterableName: string,
): LengthZeroGuard | null {
  if (!stmt || !ts.isIfStatement(stmt)) return null;
  if (stmt.elseStatement) return null;
  const cond = stmt.expression;
  if (!ts.isBinaryExpression(cond)) return null;
  if (cond.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return null;
  // LHS: NAME.length
  if (!ts.isPropertyAccessExpression(cond.left)) return null;
  if (
    !ts.isIdentifier(cond.left.expression) ||
    cond.left.expression.text !== iterableName
  ) {
    return null;
  }
  if (cond.left.name.text !== "length") return null;
  // RHS: 0
  if (!ts.isNumericLiteral(cond.right) || cond.right.text !== "0") return null;
  // then: return <bool>;
  const ret = unwrapSingleReturn(stmt.thenStatement);
  if (!ret) return null;
  const v = boolLiteralValue(ret);
  if (v === undefined) return null;
  return { returnValue: v };
}


/** Match `const [HEAD, ...TAIL] = NAME;`. */
export function matchHeadTailDestructure(
  stmt: ts.Statement | undefined,
  iterableName: string,
): HeadTailDestructure | null {
  if (!stmt || !ts.isVariableStatement(stmt)) return null;
  const list = stmt.declarationList;
  if (!(list.flags & ts.NodeFlags.Const)) return null;
  if (list.declarations.length !== 1) return null;
  const decl = list.declarations[0];
  if (!decl?.initializer) return null;
  if (
    !ts.isIdentifier(decl.initializer) ||
    decl.initializer.text !== iterableName
  ) {
    return null;
  }
  if (!ts.isArrayBindingPattern(decl.name)) return null;
  if (decl.name.elements.length !== 2) return null;
  const [first, second] = decl.name.elements;
  if (!first || !second) return null;
  if (ts.isOmittedExpression(first) || ts.isOmittedExpression(second)) return null;
  if (first.dotDotDotToken || !second.dotDotDotToken) return null;
  if (!ts.isIdentifier(first.name) || !ts.isIdentifier(second.name)) return null;
  // Reject any non-identity extras on the binding elements: default
  // initializers (`const [head = D, ...tail] = xs`) and property-name
  // renames (`const [{x: head}, ...tail] = xs`). The fold emits the
  // macro callback with `head` as the bound name verbatim, so these
  // extras would change behavior in subtle ways (a default doesn't
  // fire because the macro callback always receives a list element,
  // a property rename doesn't apply because we're array-destructuring).
  if (first.initializer || first.propertyName) return null;
  if (second.initializer || second.propertyName) return null;
  return { headName: first.name.text, tailName: second.name.text };
}


/** Match `if (PRED) return <bool>;`. */
export function matchPredicateArm(stmt: ts.Statement | undefined): PredicateArm | null {
  if (!stmt || !ts.isIfStatement(stmt)) return null;
  if (stmt.elseStatement) return null;
  const ret = unwrapSingleReturn(stmt.thenStatement);
  if (!ret) return null;
  const v = boolLiteralValue(ret);
  if (v === undefined) return null;
  return { predicate: stmt.expression, returnValue: v };
}

/**
 * Match `return SELF(TAIL);` where SELF is the helper's name and TAIL
 * is the destructured tail binding's name.
 *
 * Returns:
 *  - the matched call if the shape is correct
 *  - `false` if the helper's name appears in the returned expression
 *    but NOT in tail position (CEL020 NOT_TAIL_CALL)
 *  - `null` for any other shape (CEL021 SHAPE_UNSUPPORTED)
 */
export function matchSelfTailCall(
  stmt: ts.Statement | undefined,
  selfName: string,
  tailName: string,
  extraParamNames: readonly string[],
): ts.CallExpression | false | null {
  if (!stmt) return null;
  if (!ts.isReturnStatement(stmt) || !stmt.expression) {
    // The trailing statement isn't a return — but recursion appears
    // somewhere in the helper body, so it must live in a non-tail
    // position.
    return false;
  }
  const expr = stmt.expression;
  if (!ts.isCallExpression(expr)) {
    // Trailing return isn't a call — recursion is embedded in the
    // returned expression (e.g. `return 1 + SELF(t);`), not in tail
    // position.
    if (bodyCallsByName(expr, selfName)) return false;
    return null;
  }
  if (!ts.isIdentifier(expr.expression) || expr.expression.text !== selfName) {
    // Tail-position call is to a different function — recursion
    // (if any) lives elsewhere and isn't in tail position.
    if (bodyCallsByName(expr, selfName)) return false;
    return null;
  }
  // Validate arg shape:
  //   position 0: the destructured tail binding
  //   positions 1..N: the helper's extra parameters, passed unchanged
  //
  // Anything else (mutated extras, swapped order, missing args) means
  // the recursion can't be folded — only the iterable position changes
  // across iterations, which is what `.exists` / `.all` model.
  const expected = 1 + extraParamNames.length;
  if (expr.arguments.length !== expected) return null;
  const first = expr.arguments[0];
  if (!first || !ts.isIdentifier(first) || first.text !== tailName) return null;
  for (let i = 0; i < extraParamNames.length; i++) {
    const arg = expr.arguments[i + 1];
    const expectedName = extraParamNames[i];
    if (!arg || !ts.isIdentifier(arg) || arg.text !== expectedName) return null;
  }
  return expr;
}

/** Unwrap a `then`-statement that's either `return X;` or `{ return X; }`. */
export function unwrapSingleReturn(stmt: ts.Statement): ts.Expression | null {
  let cur: ts.Statement = stmt;
  if (ts.isBlock(cur)) {
    if (cur.statements.length !== 1) return null;
    const inner = cur.statements[0];
    if (!inner) return null;
    cur = inner;
  }
  if (!ts.isReturnStatement(cur) || !cur.expression) return null;
  return cur.expression;
}

/** Return the inner expression of `!X`, or null if `node` isn't a `!` prefix. */
export function unwrapLeadingNot(node: ts.Expression): ts.Expression | null {
  if (!ts.isPrefixUnaryExpression(node)) return null;
  if (node.operator !== ts.SyntaxKind.ExclamationToken) return null;
  return node.operand;
}

/**
 * Try to fold a helper call as a tail-call recursion. See
 * `recognizeTailCallShape` for the recognized patterns.
 *
 * Returns:
 *  - the lowered CEL string on a successful fold
 *  - `""` after emitting CEL020/CEL021 when the helper recurses but
 *    the shape isn't foldable
 *  - `null` when the helper doesn't recurse — the caller falls through
 *    to the regular inlining path
 */
export function tryFoldTailRecursion(
  helper: CelFnHelper,
  call: ts.CallExpression,
  ctx: EmitContext,
): Fragment | null {
  const result = recognizeTailCallShape(helper);
  if (result === null) return null;
  if (result.kind === "reject") {
    const code =
      result.code === "CEL020"
        ? DIAGNOSTIC_CODES.RECURSION_NOT_TAIL_CALL
        : DIAGNOSTIC_CODES.RECURSION_SHAPE_UNSUPPORTED;
    ctx.diagnostics.push(diag(code, result.message, call));
    return EMPTY_FRAGMENT;
  }

  const shape = result.shape;
  const expectedArgs = 1 + shape.extraParams.length;

  // Validate the call site has the right argument count. The recognizer
  // already validated that the recursive call inside the helper matches
  // the helper's parameter count; this check catches a different bug:
  // a caller invoking the helper with the wrong arity.
  if (call.arguments.length !== expectedArgs) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
        `Helper \`${helper.name}\` expects ${String(expectedArgs)} argument(s) (the iterable and ${String(shape.extraParams.length)} extra parameter(s)) but the call provides ${String(call.arguments.length)}.`,
        call,
      ),
    );
    return EMPTY_FRAGMENT;
  }
  const iterableArg = call.arguments[0];
  if (!iterableArg) return EMPTY_FRAGMENT;

  // Resolve each extra-parameter argument:
  //   callable param -> must be an inlineable callable (a literal arrow
  //     or a celFn helper resolved via the TypeChecker). Stored in a
  //     per-predicate substitution map and inlined when the emitter
  //     sees a call to this parameter.
  //   value param    -> bound via cel.bind around the macro call so the
  //     name is visible inside the macro callback.
  //
  // The substitution map is keyed by the helper parameter's `ts.Symbol`
  // — `predicate` referenced inside the predicate body resolves to that
  // symbol via the TypeChecker; an inner shadow (e.g. an IIFE param
  // also named `predicate`) gets a different symbol and bypasses the
  // substitution.
  const substitutions = new Map<ts.Symbol, SubstitutedCallable>();
  const valueBindings: ConstBinding[] = [];
  const helperParams = helper.arrow.parameters;
  for (let i = 0; i < shape.extraParams.length; i++) {
    const slot = shape.extraParams[i];
    const arg = call.arguments[i + 1];
    const helperParam = helperParams[i + 1];
    if (!slot || !arg || !helperParam) return EMPTY_FRAGMENT;
    if (slot.isCallable) {
      const callable = resolveCallableArg(arg, ctx.checker);
      if (!callable) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
            `Helper \`${helper.name}\` calls its parameter \`${slot.name}\` as a function. The call-site argument must be an arrow function or a \`celFn(...)\`-marked helper so the compiler can inline its body.`,
            arg,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      const paramSymbol = ctx.checker.getSymbolAtLocation(helperParam.name);
      if (!paramSymbol) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.RECURSION_SHAPE_UNSUPPORTED,
            `Helper \`${helper.name}\` parameter \`${slot.name}\` has no resolvable symbol; the fold can't safely substitute it.`,
            arg,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      substitutions.set(paramSymbol, callable);
    } else {
      // The value slot becomes a cel.bind name wrapped around the folded
      // macro — same identifier rules as every other binding name. The
      // helper's parameter lives in another file, so anchor at the call-
      // site argument.
      if (!validateCelBindingName(slot.name, `helper \`${helper.name}\` parameter`, arg, ctx)) {
        return EMPTY_FRAGMENT;
      }
      valueBindings.push({ name: slot.name, source: arg });
    }
  }

  // Emit the iterable in the OUTER scope (no head bound yet, no
  // substitutions in effect — the iterable expression is a regular
  // celscript sub-expression at the *call site*, so it stays in the
  // current file context, not the helper file).
  const iterableCel = emit(iterableArg, ctx);

  // Build the macro call. Value-typed extra params are bound via
  // cel.bind around the macro call; the predicate runs inside the
  // macro callback with `head` bound and the substitution map active
  // for any callable-param calls. The predicate's helper-file
  // attribution is carried by each node's own `getSourceFile()`; this
  // function only needs to register the helper text for the v3 envelope.
  const helperFile = helper.arrow.getSourceFile();
  ctx.sources.set(helperFile.fileName, helperFile.text);
  reserveAuthorBindNames(helperFile, ctx);
  const resultCel = emitWithBindingsAround(
    valueBindings,
    () => emitTailCallMacro(shape, iterableCel, substitutions, call, ctx),
    ctx,
  );
  return resultCel ?? EMPTY_FRAGMENT;
}

/**
 * Emit the `.exists` / `.all` macro call for a recognized tail-call
 * shape. `iterableCel` is already emitted in the outer scope; this
 * function takes care of binding `head`, activating the function-typed
 * parameter substitution map, and emitting the predicate.
 */
export function emitTailCallMacro(
  shape: TailCallShape,
  iterableCel: Fragment,
  substitutions: Map<ts.Symbol, SubstitutedCallable>,
  call: ts.CallExpression,
  ctx: EmitContext,
): Fragment {
  // The fold's head name becomes the CEL macro iteration variable
  // (`xs.exists(<head>, …)`); a name CEL cannot spell as an identifier
  // (reserved word, or outside the identifier grammar) fails to parse just
  // like a cel.bind name would. Anchor at the call site — the destructure
  // that names the head lives in the helper's file.
  if (isCelReservedWord(shape.headName)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER,
        `The recursive helper's list head is named \`${shape.headName}\`, which is a reserved word in CEL — the folded macro variable would fail to parse. Rename it in the helper's destructuring pattern.`,
        call,
      ),
    );
    return EMPTY_FRAGMENT;
  }
  if (!isValidCelIdentifier(shape.headName)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `The recursive helper's list head is named \`${shape.headName}\`, which is not a valid CEL identifier (CEL identifiers match \`[A-Za-z_][A-Za-z0-9_]*\`) — the folded macro variable would fail to parse. Rename it in the helper's destructuring pattern.`,
        call,
      ),
    );
    return EMPTY_FRAGMENT;
  }
  // Activate the substitution map for the predicate emit. Nesting is
  // supported: if we're already inside a fold's predicate and recurse
  // into another fold, the inner activation pushes its own map and
  // the outer one restores on unwind.
  const prevSubs = ctx.functionParamSubstitutions;
  ctx.functionParamSubstitutions = substitutions;
  ctx.boundIdentifiers.add(shape.headName);
  let predicateCel: Fragment;
  try {
    if (!typeAllowsBooleanCondition(ctx.checker, shape.predicate)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "Folded recursion predicates must be statically boolean in celscript. JavaScript truthiness in helper `if` conditions has no CEL macro equivalent.",
          shape.predicate,
        ),
      );
      return EMPTY_FRAGMENT;
    }
    predicateCel = emit(shape.predicate, ctx);
  } finally {
    ctx.boundIdentifiers.delete(shape.headName);
    // Restore the previous substitution map. Under exactOptionalPropertyTypes
    // an optional property can't be *assigned* `undefined`; delete it when
    // there was no prior map so we restore "absent" rather than "= undefined".
    if (prevSubs === undefined) {
      delete ctx.functionParamSubstitutions;
    } else {
      ctx.functionParamSubstitutions = prevSubs;
    }
  }
  const finalPredicate: Fragment = shape.negatePredicate
    ? compose("!(", predicateCel, ")")
    : predicateCel;
  // Synthesized `.macro(` skeleton anchored at the call site (zone
  // file). The bound head name has no user-typed source — emit it as
  // `lit`. iterable and predicate retain their own attributions.
  return wrap(
    compose(
      iterableCel,
      `.${shape.macro}(`,
      shape.headName,
      ", ",
      finalPredicate,
      ")",
    ),
    locOf(call),
    { synthetic: true },
  );
}
