import ts from "typescript";
import { DIAGNOSTIC_CODES } from "../diagnostics.js";
import {
  type Fragment,
  EMPTY_FRAGMENT,
  compose,
} from "../sourcemap.js";
import type {
  CelFnHelper,
  ConstBinding,
  EmitContext,
  SubstitutedCallable,
} from "./types.js";
import {
  diag,
  isValidCelIdentifier,
  isCelReservedWord,
  locOf,
  reserveAuthorBindNames,
  validateCelBindingName,
} from "./utils.js";
import {
  celLoosestTopLevelTier,
  operandContextTier,
} from "./precedence.js";
import {
  emitWithBindingsAround,
  isTrivialReceiverExpression,
  lowerBlock,
} from "./blocks-destructuring.js";
import { emit } from "./emit.js";
import { tryFoldTailRecursion } from "./tail-recursion.js";

/**
 * Resolve a call-site identifier to its celFn helper declaration, if any.
 *
 * Returns `null` when:
 *  - The symbol doesn't resolve (unbound identifier)
 *  - The symbol's declaration isn't a `VariableDeclaration` whose initializer
 *    is `celFn(...)`
 *  - The `celFn` identifier in the initializer cannot be confirmed to be
 *    the `@mike-north/celscript-core` export (defensive — locally-named `celFn` or
 *    unresolved symbols both fail this check)
 */
export function findCelFnHelper(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
): CelFnHelper | null {
  // Aliased imports resolve to a symbol whose declarations are the import
  // specifier; follow the alias to the actual declaration.
  const resolved = (symbol.flags & ts.SymbolFlags.Alias)
    ? checker.getAliasedSymbol(symbol)
    : symbol;
  const decls = resolved.declarations;
  if (!decls) return null;
  for (const decl of decls) {
    if (!ts.isVariableDeclaration(decl) || !decl.initializer) continue;
    const init = decl.initializer;
    if (!ts.isCallExpression(init)) continue;
    if (!ts.isIdentifier(init.expression) || init.expression.text !== "celFn") continue;
    // The `celFn` identifier MUST resolve to the @mike-north/celscript-core export.
    // We reject when the symbol is unresolved OR resolves to anything
    // else — without this, an unresolved `celFn` (e.g. a typo'd import
    // that the checker couldn't bind) would silently slip through.
    const celFnSymbol = checker.getSymbolAtLocation(init.expression);
    if (!celFnSymbol || !isFromCelscriptCore(celFnSymbol, checker)) continue;
    const [arg] = init.arguments;
    if (!arg || !ts.isArrowFunction(arg)) continue;
    if (!ts.isIdentifier(decl.name)) continue;
    return {
      markerCall: init,
      arrow: arg,
      name: decl.name.text,
      // Stable per-declaration identity: file path + declaration start
      // offset. Cannot collide across modules even when two helpers share
      // a name.
      identity: `${decl.getSourceFile().fileName}:${String(decl.getStart())}`,
    };
  }
  return null;
}

/**
 * True iff the symbol's declarations originate from the `@mike-north/celscript-core`
 * ambient module declaration. Used to confirm that the `celFn` identifier
 * a helper module imports is genuinely the marker function from core,
 * not a shadowing local definition.
 */
export function isFromCelscriptCore(symbol: ts.Symbol, checker: ts.TypeChecker): boolean {
  const resolved = (symbol.flags & ts.SymbolFlags.Alias)
    ? checker.getAliasedSymbol(symbol)
    : symbol;
  const decls = resolved.declarations;
  if (!decls) return false;
  for (const decl of decls) {
    const source = decl.getSourceFile();
    // The ambient `.d.ts` we splice via compile.ts has the path
    // `/__celscript_ambient__.d.ts`. Real-world `@mike-north/celscript-core` imports
    // resolve to the package's actual files; both should match by
    // containing `celscript/core` in the path. The first form is the one
    // the compiler synthesizes for tests; the second is for real installs.
    const fileName = source.fileName;
    if (
      fileName.includes("__celscript_ambient__") ||
      fileName.includes("@mike-north/celscript-core") ||
      fileName.includes("celscript/core")
    ) {
      return true;
    }
  }
  return false;
}


/**
 * Attempt to inline a celFn-marked helper at a call site.
 *
 * Returns:
 *  - A CEL string on successful inlining
 *  - `""` on inlining failure with a diagnostic emitted (CEL012/CEL013)
 *  - `null` when the callee doesn't resolve to a celFn helper — the caller
 *    falls through to its existing rejection path
 */
export function tryInlineCelFnCall(
  call: ts.CallExpression,
  ctx: EmitContext,
): Fragment | null {
  if (!ts.isIdentifier(call.expression)) return null;

  const symbol = ctx.checker.getSymbolAtLocation(call.expression);

  // Phase 2 of the tail-call fold (issue #3): if the callee resolves to
  // a function-typed helper parameter that's been substituted by the
  // fold, inline the substituted arrow's body in place of the call.
  // Keyed by `ts.Symbol`, so an inner same-named binding (e.g. an IIFE
  // parameter named `predicate` inside the predicate) doesn't trigger
  // substitution — its symbol differs from the outer helper parameter's.
  if (symbol) {
    const substitution = ctx.functionParamSubstitutions?.get(symbol);
    if (substitution) {
      return inlineSubstitutedFunctionParam(substitution, call, ctx);
    }
  }

  if (!symbol) return null;
  const helper = findCelFnHelper(symbol, ctx.checker);
  if (!helper) return null;

  // Tail-call recursion fold (issue #3, spec § Tail-call recursion fold).
  // A helper whose body recurses MUST either match a recognized
  // shrinking-list shape — in which case the call lowers to `.exists` /
  // `.all` on the iterable arg — or be rejected. The fold runs before
  // the recursion guard below so we don't spuriously reject the
  // self-call as "direct recursion": the fold consumes the recursion
  // entirely.
  ctx.inliningStack ??= new Set();
  const stack = ctx.inliningStack;
  // Skip the fold attempt when we're already inside this helper's
  // body (we got here via a transitive helper call from another
  // celFn). In that case the recursion guard below catches the
  // self-call cleanly and emits CEL012.
  if (!stack.has(helper.identity)) {
    const folded = tryFoldTailRecursion(helper, call, ctx);
    if (folded !== null) return folded;
  }

  // Recursion guard — direct or mutual recursion in helpers isn't
  // supported (CEL has no recursion). Track the inlining stack on the
  // context, keyed by per-declaration identity (file + offset) so that
  // helpers with the same exported name in different modules aren't
  // confused for each other.
  if (stack.has(helper.identity)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.HELPER_BODY_INVALID,
        `Helper \`${helper.name}\` calls itself (directly or via another celFn). Recursion has no CEL form — refactor as iteration via \`.exists\` / \`.all\` macros.`,
        call,
      ),
    );
    return EMPTY_FRAGMENT;
  }

  // Validate parameter shapes (CEL013). Any rejection here aborts before
  // we attempt to emit the body.
  if (!validateHelperParameters(helper, call, ctx)) {
    return EMPTY_FRAGMENT;
  }

  if (helper.arrow.parameters.length !== call.arguments.length) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
        `Helper \`${helper.name}\` expects ${String(helper.arrow.parameters.length)} argument(s) but the call provides ${String(call.arguments.length)}.`,
        call,
      ),
    );
    return EMPTY_FRAGMENT;
  }

  // Build cel.bind bindings: each helper parameter is bound to the
  // corresponding call-site argument. `emitWithBindingsAround` handles the
  // recursive emit of the body with each bound name visible. Trivial
  // arguments are substituted instead of bound (see below); their names
  // are tracked so the alias stack unwinds after the body emit.
  const bindings: ConstBinding[] = [];
  const aliasedParams: string[] = [];
  for (let i = 0; i < helper.arrow.parameters.length; i++) {
    const p = helper.arrow.parameters[i];
    const a = call.arguments[i];
    if (!p || !a || !ts.isIdentifier(p.name)) continue;
    if (isCelReservedWord(p.name.text)) {
      // Anchor at the call site (the helper's parameter lives in another
      // file) and name the helper, matching the other CEL013-family
      // call-site diagnostics for helper parameter problems.
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER,
          `Helper \`${helper.name}\` declares a parameter named \`${p.name.text}\`, which is a reserved word in CEL — the inlined \`cel.bind(${p.name.text}, …)\` would fail to parse. Rename the parameter in the helper.`,
          call,
        ),
      );
      return EMPTY_FRAGMENT;
    }
    if (!isValidCelIdentifier(p.name.text)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `Helper \`${helper.name}\` declares a parameter named \`${p.name.text}\`, which is not a valid CEL identifier (CEL identifiers match \`[A-Za-z_][A-Za-z0-9_]*\`) — the inlined \`cel.bind(${p.name.text}, …)\` would fail to parse. Rename the parameter in the helper.`,
          call,
        ),
      );
      return EMPTY_FRAGMENT;
    }
    // Trivial-argument substitution: when the call-site argument is a
    // trivial expression (identifier / static member chain — re-evaluation
    // is free in side-effect-free CEL), substitute the parameter references
    // for the argument's emitted text instead of binding. Always wrapping
    // in cel.bind is a code-size choice, never a correctness requirement
    // (spec § celFn inlining). The argument is emitted HERE, in the caller
    // scope, before any of this helper's parameters are bound. Parameter
    // names are validated above even when substituted so the authoring
    // rule doesn't depend on the call site.
    if (isTrivialReceiverExpression(a)) {
      const argFrag = emit(a, ctx);
      ctx.bindingAliases ??= new Map();
      const aliasStack = ctx.bindingAliases.get(p.name.text) ?? [];
      aliasStack.push({ cel: argFrag.cel, loc: locOf(a) });
      ctx.bindingAliases.set(p.name.text, aliasStack);
      aliasedParams.push(p.name.text);
      continue;
    }
    bindings.push({ name: p.name.text, source: a });
  }

  // Emit the helper body inside the bindings scope. The helper's body
  // lives in a different SourceFile than the zone, but the TypeChecker
  // works across files, and `emit()`'s identifier resolution keys off
  // `boundIdentifiers` (which the bindings populate). The contextParamName
  // strip applies only to the outer zone's parameter — the helper's
  // parameters get the standard bound-identifier treatment instead.
  const bodySaveLen = ctx.diagnostics.length;
  // Cross-file attribution: register the helper file's source text so the
  // v3 envelope can emit `sourcesContent` for it. Each entry's file path
  // is read from its node's own `getSourceFile()`, so nothing here threads
  // the file through manually.
  const helperFile = helper.arrow.getSourceFile();
  ctx.sources.set(helperFile.fileName, helperFile.text);
  reserveAuthorBindNames(helperFile, ctx);
  stack.add(helper.identity);
  let result: Fragment | null = null;
  try {
    const body = helper.arrow.body;
    result = emitWithBindingsAround(
      bindings,
      () => (ts.isBlock(body) ? lowerBlock(body, ctx) : emit(body, ctx)),
      ctx,
    );
  } finally {
    stack.delete(helper.identity);
    for (const name of aliasedParams) {
      const aliasStack = ctx.bindingAliases?.get(name);
      aliasStack?.pop();
      if (aliasStack?.length === 0) {
        ctx.bindingAliases?.delete(name);
      }
    }
  }

  // Rewrite any body-level diagnostics so they point at the call site and
  // name the helper. Authors compile a zone, not a helper; surfacing diags
  // at the helper's source range (in a different file) leaves them with no
  // useful pointer. Rewriting concentrates the actionable info at the call.
  //
  // Transitive CEL012 diagnostics (from a nested helper call inside this
  // helper's body) are ALSO rewritten so the range bubbles all the way up
  // to the outermost zone call site. We preserve the previously-prefixed
  // message verbatim so the chain of helper names is visible.
  const newDiags = ctx.diagnostics.splice(bodySaveLen);
  for (const d of newDiags) {
    if (d.code === DIAGNOSTIC_CODES.HELPER_BODY_INVALID) {
      ctx.diagnostics.push({
        code: DIAGNOSTIC_CODES.HELPER_BODY_INVALID,
        severity: d.severity,
        // The inner message already names the inner helper; we don't
        // re-wrap to avoid `Helper a body uses … (CEL012): Helper b
        // body uses …`. The outermost rewrite gets the call-site range.
        message: d.message,
        range: { start: call.getStart(), end: call.getEnd() },
      });
      continue;
    }
    ctx.diagnostics.push({
      code: DIAGNOSTIC_CODES.HELPER_BODY_INVALID,
      severity: d.severity,
      message: `Helper \`${helper.name}\` body uses unsupported syntax (${d.code}): ${d.message}`,
      range: { start: call.getStart(), end: call.getEnd() },
    });
  }

  // The TS call was atomic; if the lowering produced a bare non-atomic
  // body (identity-elided binds / substituted parameters) whose loosest
  // top-level operator binds no tighter than the surrounding context,
  // parenthesize to preserve the source's grouping (regression:
  // `isElevated(u) && c` with body `a || b` emitted `a || b && c`).
  if (result !== null) {
    const contextTier = operandContextTier(call);
    if (contextTier !== null) {
      const bodyTier = celLoosestTopLevelTier(result.cel);
      if (bodyTier !== null && bodyTier <= contextTier) {
        result = compose("(", result, ")");
      }
    }
  }
  return result ?? EMPTY_FRAGMENT;
}

/**
 * Validate a helper's parameter shapes. Emits one `CEL013` diagnostic per
 * disallowed parameter and returns `false` if any parameter failed
 * validation. Successful parameters are plain identifiers — rest, default,
 * destructured, and function-typed shapes are all rejected.
 */
export function validateHelperParameters(
  helper: CelFnHelper,
  call: ts.CallExpression,
  ctx: EmitContext,
): boolean {
  let ok = true;
  for (const p of helper.arrow.parameters) {
    if (p.dotDotDotToken) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
          `Helper \`${helper.name}\` uses a rest parameter (\`...\`) — celscript has no variadic call form. List the arguments explicitly.`,
          call,
        ),
      );
      ok = false;
      continue;
    }
    if (p.initializer) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
          `Helper \`${helper.name}\` has a parameter with a default value. Pass the value at the call site instead.`,
          call,
        ),
      );
      ok = false;
      continue;
    }
    if (!ts.isIdentifier(p.name)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
          `Helper \`${helper.name}\` uses a destructured parameter. Helpers must bind each parameter as a single identifier.`,
          call,
        ),
      );
      ok = false;
      continue;
    }
    // Function-typed parameters — match both inline annotations
    // (`(p: () => boolean) => …`) AND type aliases (`type Pred = (n:
    // number) => boolean; (p: Pred) => …`). We consult the TypeChecker
    // for call-signature presence rather than only the inline annotation
    // node, so the alias case isn't a back door around the rejection.
    const paramType = ctx.checker.getTypeAtLocation(p);
    if (paramType.getCallSignatures().length > 0) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
          `Helper \`${helper.name}\` has a function-typed parameter. CEL has no first-class functions; pass the value the helper would compute instead.`,
          call,
        ),
      );
      ok = false;
      continue;
    }
  }
  return ok;
}

/**
 * Inline a function-typed celFn parameter call. The substituted callable
 * lives in `ctx.functionParamSubstitutions` and was resolved earlier by
 * the tail-call fold. Two forms:
 *
 *  - **arrow**: a literal arrow function the caller passed inline. Its
 *    body lives in the zone, so diagnostics emitted while compiling it
 *    already point at a source range the author can see — no rewrite
 *    needed.
 *
 *  - **helper**: an identifier that resolved to a celFn(...)-marked
 *    declaration. The helper's body lives in a different file; we
 *    route through the same diagnostic-rewrite path that
 *    `tryInlineCelFnCall` uses so body-level errors surface at the
 *    *zone* call site (the outer fold rewrites again over that), named
 *    with the helper.
 */
export function inlineSubstitutedFunctionParam(
  callable: SubstitutedCallable,
  call: ts.CallExpression,
  ctx: EmitContext,
): Fragment {
  const arrow = callable.kind === "arrow" ? callable.arrow : callable.helper.arrow;

  // The arrow's parameters must be plain identifiers — the call-site
  // resolver only accepts inlineable arrows, so this is a sanity check.
  const paramBindings: ConstBinding[] = [];
  const aliasedParams: string[] = [];
  if (arrow.parameters.length !== call.arguments.length) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
        `Inlined predicate expects ${String(arrow.parameters.length)} argument(s) but the call site provides ${String(call.arguments.length)}.`,
        call,
      ),
    );
    return EMPTY_FRAGMENT;
  }
  for (let i = 0; i < arrow.parameters.length; i++) {
    const p = arrow.parameters[i];
    const a = call.arguments[i];
    if (!p || !a) return EMPTY_FRAGMENT;
    if (!ts.isIdentifier(p.name)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
          `Inlined predicate has a non-identifier parameter; only plain identifiers are supported.`,
          p,
        ),
      );
      return EMPTY_FRAGMENT;
    }
    // The predicate's parameter becomes a cel.bind name inside the folded
    // macro — same identifier rules as every other binding name. An inline
    // arrow's parameter lives in the zone, so the anchor is directly
    // actionable; a helper-by-name predicate anchors at its parameter and
    // the fold's diagnostic rewrite hoists it to the call site.
    if (!validateCelBindingName(p.name.text, "inlined predicate parameter", p.name, ctx)) {
      return EMPTY_FRAGMENT;
    }
    // Trivial-argument substitution, mirroring tryInlineCelFnCall: the
    // predicate is typically called as `pred(head)`, so the argument is
    // the macro variable — substituting it drops the inner cel.bind
    // entirely (`items.exists(head, head > 2)` instead of
    // `items.exists(head, cel.bind(n, head, n > 2))`).
    if (isTrivialReceiverExpression(a)) {
      const argFrag = emit(a, ctx);
      ctx.bindingAliases ??= new Map();
      const aliasStack = ctx.bindingAliases.get(p.name.text) ?? [];
      aliasStack.push({ cel: argFrag.cel, loc: locOf(a) });
      ctx.bindingAliases.set(p.name.text, aliasStack);
      aliasedParams.push(p.name.text);
      continue;
    }
    paramBindings.push({ name: p.name.text, source: a });
  }

  // Capture the body's diagnostic prefix so the helper-by-name path can
  // rewrite to the call site (matching tryInlineCelFnCall's pattern).
  // Cross-file attribution: register the arrow's source text for the v3
  // envelope. The file attribution on each sourcemap entry is read from
  // its node's own `getSourceFile()` — no explicit threading needed.
  // For an inline arrow at the call site this set is a no-op (the arrow
  // lives in the zone file, same as the call).
  const arrowFile = arrow.getSourceFile();
  const body = arrow.body;
  const bodySaveLen = ctx.diagnostics.length;
  ctx.sources.set(arrowFile.fileName, arrowFile.text);
  reserveAuthorBindNames(arrowFile, ctx);
  let result = emitWithBindingsAround(
    paramBindings,
    () => (ts.isBlock(body) ? lowerBlock(body, ctx) : emit(body, ctx)),
    ctx,
  );

  if (callable.kind === "helper") {
    // Rewrite body-level diagnostics so the range points at the
    // function-typed-param invocation (e.g. `predicate(head)` inside
    // the predicate). The outer fold then re-rewrites this range up
    // to the zone call site when its own diagnostic rewrite runs,
    // matching the rest of the helper-inlining behavior.
    const helperName = callable.helper.name;
    const newDiags = ctx.diagnostics.splice(bodySaveLen);
    for (const d of newDiags) {
      if (d.code === DIAGNOSTIC_CODES.HELPER_BODY_INVALID) {
        ctx.diagnostics.push({
          code: DIAGNOSTIC_CODES.HELPER_BODY_INVALID,
          severity: d.severity,
          message: d.message,
          range: { start: call.getStart(), end: call.getEnd() },
        });
        continue;
      }
      ctx.diagnostics.push({
        code: DIAGNOSTIC_CODES.HELPER_BODY_INVALID,
        severity: d.severity,
        message: `Helper \`${helperName}\` body uses unsupported syntax (${d.code}): ${d.message}`,
        range: { start: call.getStart(), end: call.getEnd() },
      });
    }
  }

  for (const name of aliasedParams) {
    const aliasStack = ctx.bindingAliases?.get(name);
    aliasStack?.pop();
    if (aliasStack?.length === 0) {
      ctx.bindingAliases?.delete(name);
    }
  }

  // The TS call was atomic; if the lowering produced a bare non-atomic
  // body (identity-elided binds / substituted parameters) whose loosest
  // top-level operator binds no tighter than the surrounding context,
  // parenthesize to preserve the source's grouping (regression:
  // `isElevated(u) && c` with body `a || b` emitted `a || b && c`).
  if (result !== null) {
    const contextTier = operandContextTier(call);
    if (contextTier !== null) {
      const bodyTier = celLoosestTopLevelTier(result.cel);
      if (bodyTier !== null && bodyTier <= contextTier) {
        result = compose("(", result, ")");
      }
    }
  }
  return result ?? EMPTY_FRAGMENT;
}

/**
 * Resolve a call-site argument to an arrow function whose body can be
 * inlined for a function-typed helper parameter. Two forms are accepted:
 *
 *  1. A literal arrow function passed inline:
 *       anyNodeMatching(xs, (n) => n.kind === "leaf")
 *
 *  2. An identifier resolving to a `celFn(...)`-marked declaration:
 *       const isLeaf = celFn((n: Node) => n.kind === "leaf");
 *       anyNodeMatching(xs, isLeaf)
 *
 * Anything else (a runtime value, an external function reference) returns
 * null — the caller emits `CEL013 HELPER_PARAMETER_INVALID`.
 */
export function resolveCallableArg(
  arg: ts.Expression,
  checker: ts.TypeChecker,
): SubstitutedCallable | null {
  // Unwrap TS-only wrappers and parentheses so callers can pass
  // `(isLeaf)`, `isLeaf as Pred`, `(n) => … satisfies Pred`, etc.
  // The regular emit() path strips these everywhere else; the fold's
  // call-site resolver should behave consistently.
  let unwrapped: ts.Expression = arg;
  for (;;) {
    if (ts.isParenthesizedExpression(unwrapped)) {
      unwrapped = unwrapped.expression;
    } else if (
      ts.isAsExpression(unwrapped) ||
      ts.isTypeAssertionExpression(unwrapped) ||
      ts.isSatisfiesExpression(unwrapped)
    ) {
      unwrapped = unwrapped.expression;
    } else {
      break;
    }
  }
  if (ts.isArrowFunction(unwrapped)) {
    return { kind: "arrow", arrow: unwrapped };
  }
  if (ts.isIdentifier(unwrapped)) {
    const symbol = checker.getSymbolAtLocation(unwrapped);
    if (!symbol) return null;
    const helper = findCelFnHelper(symbol, checker);
    if (!helper) return null;
    return { kind: "helper", helper };
  }
  return null;
}
