import ts from "typescript";
import {
  DIAGNOSTIC_CODES,
} from "../diagnostics.js";
import {
  type Fragment,
  EMPTY_FRAGMENT,
  compose,
  frag,
  wrap,
} from "../sourcemap.js";
import {
  isOpaqueType,
} from "../recognizers.js";
import type {
  ConstBinding,
  EmitContext,
} from "./types.js";
import {
  diag,
  freshBindName,
  isContextParamReference,
  isValidCelIdentifier,
  locOf,
  validateCelBindingName,
} from "./utils.js";
import {
  commonKnownCelResultFamilies,
  isNullishType,
  typesHaveCompatibleCelFamilies,
} from "./type-semantics.js";
import { emit } from "./emit.js";
import {
  tryLiftLoop,
  tryLiftSwitch,
} from "./control-flow.js";

/**
 * Lower a block-bodied arrow into CEL.
 *
 * Supported block shapes:
 *
 *   1. `{ const A = …; const B = …; return EXPR; }` — the canonical const-
 *      bindings form. Each `const NAME = init;` becomes a `cel.bind(NAME,
 *      init, …)` wrapping the rest.
 *
 *   2. `{ const A = …; for (const X of/in ITER) { if (P) return BOOL_A; }
 *        return BOOL_B; }` — the Tier 3 macro-lift form. When the inner
 *      `if-return-bool` and the trailing `return bool` are opposite
 *      literals, the loop lifts to `.exists` or `.all` on the iterable.
 *
 *   3. `{ const A = …; switch (DISCR) { case L1: return E1; default: return ED; } }`
 *      — the Tier 3 switch lift. Each case (and the default) returns; the
 *      whole switch lowers to a chain of ternaries.
 *
 *   Any other shape is rejected with a hint pointing at the macro
 *   callback form or the supported case shape.
 *
 * Returns null when the block's shape isn't supported (a diagnostic has
 * been emitted in that case).
 */
export function lowerBlock(block: ts.Block, ctx: EmitContext): Fragment | null {
  const statements = block.statements;
  if (statements.length === 0) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.INVALID_ZONE_SHAPE,
        "Block body has no statements. End with `return <expression>;`.",
        block
      )
    );
    return null;
  }

  // Collect leading const declarations until we hit something else (the
  // for-loop, the switch, or the trailing return).
  const bindings: ConstBinding[] = [];
  let i = 0;
  while (i < statements.length - 1) {
    const stmt = statements[i];
    if (!stmt) {
      i++;
      continue;
    }
    if (ts.isVariableStatement(stmt)) {
      const bindingsFromDecl = parseConstDecl(stmt, ctx);
      if (!bindingsFromDecl) return null;
      bindings.push(...bindingsFromDecl);
      i++;
      continue;
    }
    break;
  }

  const last = statements[statements.length - 1];

  // After the const-decl prefix, supported remainders:
  //   (a) a `return <expression>;` — canonical shape
  //   (b) a switch whose every case/default returns — Tier 3 switch lift
  //   (c) a for-of / for-in followed by trailing return — Tier 3 macro lift
  if (i === statements.length - 1) {
    if (last && ts.isReturnStatement(last) && last.expression) {
      return emitWithBindings(bindings, last.expression, ctx);
    }
    if (last && ts.isSwitchStatement(last)) {
      return emitWithBindingsAround(
        bindings,
        () => tryLiftSwitch(last, ctx),
        ctx
      );
    }
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.INVALID_ZONE_SHAPE,
        "Block body must end with `return <expression>;` or a `switch` whose every case/default returns.",
        last ?? block
      )
    );
    return null;
  }
  if (i === statements.length - 2) {
    const loopStmt = statements[i];
    if (
      loopStmt &&
      (ts.isForOfStatement(loopStmt) || ts.isForInStatement(loopStmt)) &&
      last &&
      ts.isReturnStatement(last)
    ) {
      // The const-binding chain must register its names *before* the loop's
      // iterable and predicate are emitted — they may reference them.
      return emitWithBindingsAround(
        bindings,
        () => tryLiftLoop(loopStmt, last, ctx),
        ctx
      );
    }
  }

  const offending = statements[i] ?? block;
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `Only \`const\` declarations, an optional \`for…of\` / \`for…in\` macro-lift loop, and a final \`return\` are allowed in a block body. Got ${ts.SyntaxKind[offending.kind]}.`,
      offending
    )
  );
  return null;
}

function parseConstDecl(
  stmt: ts.Statement,
  ctx: EmitContext
): ConstBinding[] | null {
  if (!ts.isVariableStatement(stmt)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `Only \`const\` declarations and a final \`return\` are allowed in a block body. Got ${ts.SyntaxKind[stmt.kind]}.`,
        stmt
      )
    );
    return null;
  }

  const list = stmt.declarationList;
  const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
  if (!isConst) {
    const kw = (list.flags & ts.NodeFlags.Let) !== 0 ? "let" : "var";
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${kw}\` isn't supported. Use \`const\` — CEL bindings are immutable and the lowering depends on no rebinding.`,
        stmt
      )
    );
    return null;
  }

  if (list.declarations.length !== 1) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Multiple declarations per `const` aren't supported. Split into separate statements.",
        stmt
      )
    );
    return null;
  }

  const decl = list.declarations[0];
  if (!decl) return null;

  if (!decl.initializer) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "`const` declarations must have an initializer.",
        decl
      )
    );
    return null;
  }

  if (ts.isIdentifier(decl.name)) {
    if (!validateCelBindingName(decl.name.text, "`const` binding", decl.name, ctx)) {
      return null;
    }
    return [{ name: decl.name.text, source: decl.initializer }];
  }

  if (ts.isObjectBindingPattern(decl.name) || ts.isArrayBindingPattern(decl.name)) {
    return expandDestructuringBinding(decl.name, decl.initializer, ctx);
  }

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "Unsupported binding form in `const` declaration.",
      decl.name
    )
  );
  return null;
}

/**
 * Expand an object- or array-destructuring `const` declaration into a
 * sequence of single-name `cel.bind` steps.
 *
 *   const { a, b } = OBJ;            → [{a: <OBJ>.a}, {b: <OBJ>.b}]
 *   const { a: foo, b = D } = OBJ;   → [{foo: <OBJ>.a},
 *                                      {b: <OBJ>.b == null ? <D> : <OBJ>.b}]
 *   const [a, , c] = ARR;            → [{a: <ARR>[0]}, {c: <ARR>[2]}]
 *   const [a = D] = ARR;             → [{a: size(<ARR>) > 0 && <ARR>[0] != null
 *                                          ? <ARR>[0] : <D>}]
 *
 * When the initializer is non-trivial (anything other than a plain
 * identifier or a static member chain on one), we introduce a synthetic
 * `__tN` receiver bind so the initializer isn't re-evaluated per
 * destructured field — CEL is side-effect-free so this is purely a code-
 * size cleanup, not a correctness requirement.
 *
 * Rejects (returns null with a diagnostic) when the pattern uses rest
 * (`...`), a nested binding pattern, or a computed object key.
 */
export function expandDestructuringBinding(
  pattern: ts.ObjectBindingPattern | ts.ArrayBindingPattern,
  initializer: ts.Expression,
  ctx: EmitContext
): ConstBinding[] | null {
  // Walk the pattern *first* to surface every CEL01[6-8] diagnostic in
  // source order before we commit to the receiver-bind shape. A pattern
  // with multiple violations should report them all so the author isn't
  // playing whack-a-mole.
  if (!validateBindingPattern(pattern, ctx)) {
    return null;
  }

  const contextReceiver = isContextParamReference(initializer, ctx);
  if (contextReceiver && !validateRootContextDestructuring(pattern, initializer, ctx)) {
    return null;
  }
  if (!contextReceiver && ts.isObjectBindingPattern(pattern) && !validateNestedOptionalDestructuring(pattern, initializer, ctx)) {
    return null;
  }
  const trivialReceiver = contextReceiver
    ? EMPTY_FRAGMENT
    : isTrivialReceiverExpression(initializer)
      ? emit(initializer, ctx)
      : null;

  const bindings: ConstBinding[] = [];
  let receiver: Fragment;
  if (trivialReceiver !== null) {
    receiver = trivialReceiver;
  } else {
    const tempName = freshBindName(ctx);
    bindings.push({ name: tempName, source: initializer, anchor: pattern });
    // The downstream synthetic field-accesses reference the temp by name.
    // Anchor the receiver fragment to the pattern (synthetic) so spans
    // built off it have a sensible default attribution.
    receiver = frag(tempName, locOf(pattern), { synthetic: true });
    // Make the temp visible to subsequent synthetic initializers in the
    // same chain. The block-level emitWithBindingsAround would add this
    // on its own when it processes the binding, but synthetic CEL strings
    // built here don't pass through `emit()` — they reference the temp by
    // name verbatim, so the boundIdentifiers entry isn't strictly needed.
    // We still add it for symmetry with the source-expression path.
    ctx.boundIdentifiers.add(tempName);
  }

  try {
    if (ts.isObjectBindingPattern(pattern)) {
      for (const element of pattern.elements) {
        const expanded = expandObjectBindingElement(element, receiver, initializer, ctx);
        if (!expanded) return null;
        bindings.push(expanded);
      }
    } else {
      pattern.elements.forEach((element, index) => {
        if (ts.isOmittedExpression(element)) return; // hole — skip
        const expanded = expandArrayBindingElement(element, receiver, initializer, index, ctx);
        if (expanded) bindings.push(expanded);
      });
      // If any array element produced a diagnostic, abort the chain. We
      // detect this by counting non-omitted elements vs. successfully
      // expanded ones (excluding the temp receiver bind, if any).
      const expectedBinds =
        pattern.elements.filter((e) => !ts.isOmittedExpression(e)).length +
        (trivialReceiver === null ? 1 : 0);
      if (bindings.length !== expectedBinds) return null;
    }
  } finally {
    if (trivialReceiver === null) {
      // Pop the temp's transient visibility — emitWithBindingsAround will
      // re-add it when the binding is actually processed downstream.
      ctx.boundIdentifiers.delete(bindings[0]?.name ?? "");
    }
  }

  return bindings;
}

/** A destructured optional key would read an omitted map member before any use can guard it. */
function validateNestedOptionalDestructuring(
  pattern: ts.ObjectBindingPattern,
  initializer: ts.Expression,
  ctx: EmitContext,
): boolean {
  const receiverType = ctx.checker.getNonNullableType(ctx.checker.getTypeAtLocation(initializer));
  let valid = true;
  for (const element of pattern.elements) {
    const sourceKey = element.propertyName ?? element.name;
    const key = ts.isIdentifier(sourceKey) || ts.isStringLiteralLike(sourceKey) ? sourceKey.text : null;
    if (key === null || !((ctx.checker.getPropertyOfType(receiverType, key)?.flags ?? 0) & ts.SymbolFlags.Optional)) continue;
    const access = isValidCelIdentifier(key) ? `${initializer.getText()}.${key}` : `${initializer.getText()}[${JSON.stringify(key)}]`;
    ctx.diagnostics.push(diag(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `Optional field \`${key}\` cannot be destructured because an omitted key has no CEL value. Use \`${access} ?? fallback\` at the consuming expression instead.`, element));
    valid = false;
  }
  return valid;
}

function validateRootContextDestructuring(
  pattern: ts.ObjectBindingPattern | ts.ArrayBindingPattern,
  initializer: ts.Expression,
  ctx: EmitContext,
): boolean {
  if (ts.isArrayBindingPattern(pattern)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Array destructuring cannot read from the bound context parameter because the context root has no CEL list value. Destructure a list field instead, such as `const [first] = ctx.items`.",
        pattern,
      ),
    );
    return false;
  }

  let ok = true;
  for (const element of pattern.elements) {
    if (ts.isOmittedExpression(element)) continue;
    const sourceKey = element.propertyName ?? element.name;
    const keyText = ts.isIdentifier(sourceKey) || ts.isStringLiteralLike(sourceKey)
      ? sourceKey.text
      : null;
    if (keyText !== null && (ctx.checker.getPropertyOfType(ctx.checker.getTypeAtLocation(initializer), keyText)?.flags ?? 0) & ts.SymbolFlags.Optional) {
      ctx.diagnostics.push(diag(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `Optional top-level context field \`${keyText}\` cannot be destructured: CEL has no has() test for a bare variable. Put it inside a required record or supply a defined value before evaluation.`, element));
      ok = false;
    }
    if (keyText === null || !isValidCelIdentifier(keyText)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "Destructuring from the bound context parameter only supports fields that can become bare CEL identifiers. Use a valid identifier field name, or access the non-identifier field through a real context field value first.",
          sourceKey,
        ),
      );
      ok = false;
    }
  }
  return ok;
}

/**
 * Walk a destructuring pattern and emit a diagnostic for every disallowed
 * sub-shape. Returns true iff the pattern is acceptable end-to-end.
 *
 * Surfacing every diagnostic up front (rather than aborting on the first)
 * keeps multi-violation patterns reporting all errors at once, matching
 * how `tsc` itself behaves.
 */
function validateBindingPattern(
  pattern: ts.ObjectBindingPattern | ts.ArrayBindingPattern,
  ctx: EmitContext
): boolean {
  let ok = true;
  for (const element of pattern.elements) {
    if (ts.isOmittedExpression(element)) continue;
    if (element.dotDotDotToken) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DESTRUCTURE_REST_UNSUPPORTED,
          ts.isObjectBindingPattern(pattern)
            ? "Object rest (`...name`) isn't supported — CEL has no Object.exclude primitive. List the fields you need explicitly."
            : "Array rest (`...name`) isn't supported — CEL has no portable list-slice primitive.",
          element
        )
      );
      ok = false;
      continue;
    }
    if (ts.isObjectBindingPattern(pattern)) {
      if (element.propertyName && ts.isComputedPropertyName(element.propertyName)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DESTRUCTURE_COMPUTED_KEY,
            "Computed keys (`{ [k]: v } = obj`) aren't supported in destructuring — the key must be a static string. Use `obj[k]` instead.",
            element.propertyName
          )
        );
        ok = false;
        continue;
      }
    }
    if (
      ts.isObjectBindingPattern(element.name) ||
      ts.isArrayBindingPattern(element.name)
    ) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DESTRUCTURE_NESTED_UNSUPPORTED,
          "Nested destructuring isn't supported — use two flat `const` declarations.",
          element.name
        )
      );
      ok = false;
      continue;
    }
    if (
      ts.isIdentifier(element.name) &&
      !validateCelBindingName(element.name.text, "destructured binding", element.name, ctx)
    ) {
      ok = false;
      continue;
    }
  }
  return ok;
}

/**
 * Expand a single object-binding element: `{ a }`, `{ a: foo }`, `{ a = D }`,
 * or `{ a: foo = D }`. The caller has already validated that the element
 * doesn't use rest, nested, or computed-key shapes.
 */
function expandObjectBindingElement(
  element: ts.BindingElement,
  receiver: Fragment,
  receiverExpr: ts.Expression,
  ctx: EmitContext
): ConstBinding | null {
  if (!ts.isIdentifier(element.name)) {
    // Already reported by validateBindingPattern (nested), but defensive.
    return null;
  }
  const bindName = element.name.text;

  // Source key on the receiver: prefer the `propertyName` (rename) when
  // present, otherwise fall back to the bound name itself.
  const sourceKey = element.propertyName ?? element.name;
  if (!ts.isIdentifier(sourceKey) && !ts.isStringLiteralLike(sourceKey)) {
    // Computed and numeric-literal keys go here; the validator caught
    // computed already, so this only fires for numeric literals on
    // objects, which are vanishingly rare in policy code. Reject with
    // the computed-key diagnostic to keep the catalog tight.
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DESTRUCTURE_COMPUTED_KEY,
        "Non-identifier object-destructuring keys aren't supported. Use a plain identifier key.",
        sourceKey
      )
    );
    return null;
  }
  const keyText = sourceKey.text;
  // When destructuring directly from the outer context parameter, its name
  // is stripped to "" (spec § 10.7) — the field becomes bare. Otherwise
  // produce a normal member chain (`.name` for identifier-safe keys,
  // `["..."]` for everything else).
  const sourceAccess = concatMember(receiver, keyText, sourceKey);

  if (element.initializer) {
    if (destructuringDefaultSourceCanBeNull(ctx.checker, receiverExpr, sourceKey)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "This destructuring default isn't supported because the source property can be `null`. JavaScript destructuring defaults only fire for `undefined`, but the portable CEL lowering uses `null` for missing values, so it would replace explicit `null` with the default.",
          element.initializer,
        ),
      );
      return null;
    }
    // `cel.bind(<name>, <src> == null ? <D> : <src>, …)` — `<src>` is
    // duplicated in source form. CEL is side-effect-free so this is a
    // code-size cost only, matching how the optional-chain seam fusion
    // duplicates the chain's final access (`spec/20-lowering.md § 20.5`).
    if (!validateDestructuringDefault(element.initializer, ctx)) return null;
    const defaultCel = emit(element.initializer, ctx);
    return {
      name: bindName,
      synthCel: compose(sourceAccess, " == null ? ", defaultCel, " : ", sourceAccess),
    };
  }
  return { name: bindName, synthCel: sourceAccess };
}

/**
 * Expand a single array-binding element: `[a]`, `[a = D]`. Omitted slots
 * (holes) are filtered out by the caller; rest and nested patterns are
 * rejected by `validateBindingPattern`.
 */
function expandArrayBindingElement(
  element: ts.BindingElement,
  receiver: Fragment,
  receiverExpr: ts.Expression,
  index: number,
  ctx: EmitContext
): ConstBinding | null {
  if (!ts.isIdentifier(element.name)) return null;
  const bindName = element.name.text;
  // Wrap the synthesized access in a `wrap` anchored at the binding
  // element so consumers can map back to the destructuring pattern.
  const indexStr = String(index);
  const sourceAccess = wrap(
    compose(receiver, "[", indexStr, "]"),
    locOf(element),
    { synthetic: true },
  );
  if (
    !element.initializer &&
    tupleIndexCanBeAbsent(
      ctx.checker,
      ctx.checker.getTypeAtLocation(receiverExpr),
      index,
    )
  ) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "This tuple destructuring slot is statically out of range or optional. JavaScript would bind `undefined`, while CEL list indexing would fail at runtime; add a default value or destructure an in-range required slot.",
        element,
      ),
    );
    return null;
  }
  if (element.initializer) {
    if (arrayDestructuringDefaultSourceCanBeNull(ctx.checker, receiverExpr, index)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "This destructuring default isn't supported because the source element can be `null`. JavaScript destructuring defaults only fire for `undefined`, but the portable CEL lowering uses `null` for missing values, so it would replace explicit `null` with the default.",
          element.initializer,
        ),
      );
      return null;
    }
    // The receiver might be shorter than `index`, so we guard with
    // `size()` before reaching for the slot. CEL's `&&` short-circuits,
    // so the bracket-access never fires when the size check fails.
    if (!validateDestructuringDefault(element.initializer, ctx)) return null;
    const defaultCel = emit(element.initializer, ctx);
    return {
      name: bindName,
      synthCel: compose(
        "size(",
        receiver,
        ") > ",
        indexStr,
        " && ",
        sourceAccess,
        " != null ? ",
        sourceAccess,
        " : ",
        defaultCel,
      ),
    };
  }
  return { name: bindName, synthCel: sourceAccess };
}

function destructuringDefaultSourceCanBeNull(
  checker: ts.TypeChecker,
  receiverExpr: ts.Expression,
  sourceKey: ts.PropertyName,
): boolean {
  const receiverType = checker.getTypeAtLocation(receiverExpr);
  if (isOpaqueType(receiverType)) return false;
  const keyText = ts.isIdentifier(sourceKey) || ts.isStringLiteralLike(sourceKey)
    ? sourceKey.text
    : null;
  if (keyText === null) return false;
  const prop = checker.getPropertyOfType(receiverType, keyText);
  if (!prop) return false;
  return typeCanIncludeNull(
    checker.getTypeOfSymbolAtLocation(prop, sourceKey),
    new Set(),
  );
}

function arrayDestructuringDefaultSourceCanBeNull(
  checker: ts.TypeChecker,
  receiverExpr: ts.Expression,
  index: number,
): boolean {
  return arrayElementTypeCanIncludeNull(
    checker,
    checker.getTypeAtLocation(receiverExpr),
    index,
    new Set(),
  );
}

function arrayElementTypeCanIncludeNull(
  checker: ts.TypeChecker,
  t: ts.Type,
  index: number,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.some((part) =>
      arrayElementTypeCanIncludeNull(checker, part, index, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      arrayElementTypeCanIncludeNull(checker, part, index, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return arrayElementTypeCanIncludeNull(checker, constraint, index, seen);
  }
  if (checker.isTupleType(t)) {
    const elementType = checker.getTypeArguments(t as ts.TypeReference)[index];
    return elementType ? typeCanIncludeNull(elementType, new Set(seen)) : false;
  }
  const elementType = checker.getIndexTypeOfType(t, ts.IndexKind.Number);
  return elementType ? typeCanIncludeNull(elementType, new Set(seen)) : false;
}

export function typeCanIncludeNull(t: ts.Type, seen: Set<ts.Type>): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (t.flags & ts.TypeFlags.Null) return true;
  if (t.isUnion()) {
    return t.types.some((part) => typeCanIncludeNull(part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeCanIncludeNull(part, new Set(seen)));
  }
  return false;
}

/**
 * True iff the expression can be referenced multiple times in the emitted
 * CEL without introducing a synthetic `__tN` temp. CEL is side-effect-
 * free so the only cost of duplication is code-size; we still optimize
 * for the common "destructure off a context member" case.
 *
 * Trivial:
 *   - a bare identifier (`obj`)
 *   - a static property/element chain on a trivial base (`ctx.user`,
 *     `users[0].profile`) — no optional chaining, no call expressions
 *
 * Anything else (calls, ternaries, optional chains, nullish coalescing,
 * template literals, arithmetic) gets a temp.
 */
export function isTrivialReceiverExpression(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr)) return true;
  if (ts.isParenthesizedExpression(expr)) {
    return isTrivialReceiverExpression(expr.expression);
  }
  if (ts.isPropertyAccessExpression(expr) && !expr.questionDotToken) {
    return isTrivialReceiverExpression(expr.expression);
  }
  if (ts.isElementAccessExpression(expr) && !expr.questionDotToken) {
    const indexOk =
      ts.isStringLiteralLike(expr.argumentExpression) ||
      ts.isNumericLiteral(expr.argumentExpression) ||
      ts.isIdentifier(expr.argumentExpression);
    return indexOk && isTrivialReceiverExpression(expr.expression);
  }
  return false;
}




/**
 * Join a receiver and a member name, handling the "receiver stripped to
 * empty string" case that arises when destructuring directly from the
 * outer context parameter. Matches `applyStep` for optional chains.
 *
 *   concatMember(<user>, "role")      → "user.role"
 *   concatMember(<""> , "user")       → "user"
 *   concatMember(<obj>, "weird-key")  → 'obj["weird-key"]'
 *   concatMember(<"">,  "weird-key")  → '["weird-key"]'  (rare; preserved as-is)
 *
 * The `nameNode` argument is the AST node that supplied the member name;
 * its source range is used to attribute the emitted name fragment.
 */
export function concatMember(
  receiver: Fragment,
  name: string,
  nameNode: ts.Node,
): Fragment {
  if (isValidCelIdentifier(name)) {
    const nameFrag = frag(name, locOf(nameNode));
    return receiver.cel === "" ? nameFrag : compose(receiver, ".", nameFrag);
  }
  const quoted = JSON.stringify(name);
  const quotedFrag = frag(quoted, locOf(nameNode));
  return compose(receiver, "[", quotedFrag, "]");
}

/**
 * Emit a `cel.bind` chain that brings each binding into scope before the next
 * one's initializer is evaluated. This mirrors JS `const`'s top-to-bottom
 * scoping: each initializer can reference earlier names but not its own.
 */
export function emitWithBindings(
  bindings: readonly ConstBinding[],
  body: ts.Expression,
  ctx: EmitContext
): Fragment {
  // emit() never returns null, so the around-form never returns null either.
  return emitWithBindingsAround(bindings, () => emit(body, ctx), ctx) ?? EMPTY_FRAGMENT;
}

/**
 * Variant of `emitWithBindings` that takes a callback producing the body's
 * CEL fragment (or `null` to signal "body validation failed; abort the chain").
 * Used by the macro-lift path, which emits the body (`<iter>.exists(x, …)`)
 * directly rather than via `emit()` on an AST node. Bound identifiers are
 * registered before the callback runs so the callback's emit() sees them.
 */
export function emitWithBindingsAround(
  bindings: readonly ConstBinding[],
  bodyEmitter: () => Fragment | null,
  ctx: EmitContext
): Fragment | null {
  if (bindings.length === 0) return bodyEmitter();
  const [first, ...rest] = bindings;
  if (!first) return bodyEmitter();
  const init: Fragment =
    "synthCel" in first ? first.synthCel : emit(first.source, ctx);
  ctx.boundIdentifiers.add(first.name);
  try {
    const inner = emitWithBindingsAround(rest, bodyEmitter, ctx);
    if (inner === null) return null;
    // Identity-bind elision: when the initializer's emitted CEL is exactly
    // the bound name, the bind would shadow that name with its own value —
    // the wrapper adds nothing. This is the shape every context destructure
    // produces (`const { user } = ctx` → init strips to `user`), as well as
    // same-name const aliases and same-name IIFE/helper arguments. Body
    // references resolve to the same outer entity either way, so eliding
    // is value-preserving.
    if (init.cel === first.name) {
      return inner;
    }
    // Synthesized cel.bind scaffolding — name `__tN` and the call itself
    // have no user-typed counterpart, so emit as `lit`. The init
    // fragment retains its own attribution, and the whole binding is
    // wrapped synthetically when the binding declares an `anchor`.
    const bindFragment = compose(
      "cel.bind(",
      first.name,
      ", ",
      init,
      ", ",
      inner,
      ")",
    );
    return first.anchor
      ? wrap(bindFragment, locOf(first.anchor), { synthetic: true })
      : bindFragment;
  } finally {
    ctx.boundIdentifiers.delete(first.name);
  }
}

export function validateSwitchReturnBranches(
  node: ts.SwitchStatement,
  bodies: readonly ts.Expression[],
  ctx: EmitContext,
): boolean {
  const compatibleFamilies = commonKnownCelResultFamilies(ctx.checker, bodies);
  if (compatibleFamilies !== false) {
    return true;
  }
  const branchTypes = Array.from(
    new Set(
      bodies.map((body) =>
        ctx.checker.typeToString(ctx.checker.getTypeAtLocation(body)),
      ),
    ),
  );
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `Switch return expressions lower to a CEL ternary chain, so every branch must share the same CEL value family. TypeScript allows the branch result types ${branchTypes.map((t) => `\`${t}\``).join(", ")}, but CEL conditionals type-check as one result type.`,
      node,
    ),
  );
  return false;
}

export function validateDestructuringDefault(
  initializer: ts.Expression,
  ctx: EmitContext,
): boolean {
  // TS contextual-types a binding default from the property/element being
  // read. That gives us the source side of the generated CEL conditional
  // even though the source access itself is a synthetic Fragment.
  const sourceType = ctx.checker.getContextualType(initializer);
  if (!sourceType) return true;

  const defaultType = ctx.checker.getTypeAtLocation(initializer);
  if (typesHaveCompatibleCelFamilies(ctx.checker, sourceType, defaultType)) {
    return true;
  }

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `Destructuring default initializers lower to a CEL conditional, so the source value and default must share the same CEL value family. TypeScript allows \`${ctx.checker.typeToString(sourceType)} | ${ctx.checker.typeToString(defaultType)}\`, but CEL conditionals type-check as one result type.`,
      initializer,
    ),
  );
  return false;
}

export function tupleIndexCanBeAbsent(
  checker: ts.TypeChecker,
  t: ts.Type,
  index: number,
  seen = new Set<ts.Type>(),
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    const nonNullish = t.types.filter((part) => !isNullishType(part));
    return nonNullish.some((part) =>
      tupleIndexCanBeAbsent(checker, part, index, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      tupleIndexCanBeAbsent(checker, part, index, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return tupleIndexCanBeAbsent(checker, constraint, index, seen);
  }
  if (!checker.isTupleType(t)) return false;
  const tuple = (t as ts.TupleTypeReference).target;
  if (index < tuple.minLength) return false;
  if (index < tuple.fixedLength) {
    const elementFlags = tuple.elementFlags[index] ?? 0;
    return (elementFlags & ts.ElementFlags.Optional) !== 0;
  }
  // Rest/variadic tuples behave like arrays past their fixed prefix; celscript
  // currently treats those dynamic indexes like ordinary array indexing.
  if (tuple.combinedFlags & ts.ElementFlags.Variable) return false;
  return true;
}
