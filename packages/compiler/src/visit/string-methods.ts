import ts from "typescript";
import { DIAGNOSTIC_CODES } from "../diagnostics.js";
import {
  type Fragment,
  compose,
  frag,
  wrap,
} from "../sourcemap.js";
import type { ConcatReceiverKind, EmitContext } from "./types.js";
import {
  diag,
  firstAstralCodeUnitIndex,
  isRegexLiteralExpression,
  locOf,
  staticNumericLiteralValue,
  staticStringLiteralValue,
  unwrapTransparentExpression,
} from "./utils.js";
import {
  isAssignableToString,
  typeHasKnownStringValueSemantics,
} from "../recognizers.js";
import {
  isIntOrUintCallExpr,
  typeHasDoubleBranch,
  typeHasKnownConcatArraySemantics,
  typeHasKnownConcatScalarSemantics,
  typeHasKnownNumberCastSemantics,
  typeHasNullBranch,
  typeHasNumericOperatorSemantics,
  typeHasStringValueSemantics,
  typeIsStaticallyNull,
} from "./type-semantics.js";
import { isIntCallee, isUintCallee } from "./math-numeric.js";
import { emit } from "./emit.js";

export function validateStringMethodBounds(
  method: string,
  node: ts.CallExpression,
  target: ts.Expression,
  ctx: EmitContext,
  /**
   * When `true`, the caller is the index-query **pack** path (strings16.*),
   * not the base-CEL domain-assertion path. The pack's `strings16.indexOf` /
   * `strings16.lastIndexOf` host fns replicate JS clamping semantics exactly
   * (verified: `strings16.indexOf("hello","",10)` → 5), so the G6 rejection
   * (empty-search-plus-offset diverges on base CEL) must NOT fire on the pack
   * path — that form is correctly lowered here. All other checks (arity,
   * validateStringValueArgument, validateStringIndexArgument) still apply
   * because the pack changes indexing semantics, not argument typing.
   */
  indexQueryPackPath = false,
): boolean {
  // `.trim()` is handled by the domain-gated guard in `emitCall` before
  // this preflight runs (see the `method === "trim"` branch alongside the
  // case-mapping guard); no further arity check is needed here.

  if (
    method === "startsWith" ||
    method === "endsWith" ||
    method === "contains" ||
    method === "matches"
  ) {
    if (!validateOneStringArgumentMethod(method, node, ctx)) {
      return false;
    }
  }

  if (method === "split") {
    if (node.arguments.length === 0) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`.split()` without a separator isn't supported. JavaScript returns the whole string as a one-item array, but CEL requires an explicit separator.",
          node,
        ),
      );
      return false;
    }
    if (node.arguments.length > 2) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`.split()` takes one or two arguments in celscript. JavaScript ignores extra arguments, but CEL would not preserve that call shape.",
          node,
        ),
      );
      return false;
    }
    const [separator, limit] = node.arguments;
    // Arity is validated above (length is 1 or 2), so `separator` is always
    // present; the guard narrows `Expression | undefined` for the checker.
    if (!separator) return false;
    const staticSeparator = staticStringLiteralValue(separator);
    if (staticSeparator === null || staticSeparator === "") {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`.split()` separator must be a statically known non-empty string literal. JavaScript's empty-string separator splits UTF-16 code units, while CEL string splitting follows UTF-8/rune boundaries in common runtimes.",
          separator,
        ),
      );
      return false;
    }
    if (limit) {
      const value = staticNumericLiteralValue(limit);
      // CEL's positive split limit keeps the unsplit remainder in the last
      // element; JS truncates the result array. Literal 0 is the portable
      // overlap because both languages return an empty list.
      if (value !== 0) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.split()` limit must be the literal `0` when present. JavaScript truncates positive limits and coerces negative/fractional/dynamic limits, while CEL keeps the unsplit remainder for positive limits and treats negative limits as unlimited.",
            limit,
          ),
        );
        return false;
      }
    }
  }

  if (method === "substring") {
    if (node.arguments.length === 0) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`.substring()` without a start index isn't supported. JavaScript defaults the start to 0, but CEL requires explicit substring bounds; write `.substring(0)`.",
          node,
        ),
      );
      return false;
    }
    if (node.arguments.length > 2) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`.substring()` takes one or two arguments in celscript. JavaScript ignores extra arguments, but CEL would not preserve that call shape.",
          node,
        ),
      );
      return false;
    }
    for (const arg of node.arguments) {
      if (!validateStringIndexArgument("substring", arg, ctx)) {
        return false;
      }
    }
    if (hasStaticallyReversedStringBounds(node.arguments)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`.substring(start, end)` with a statically known `start > end` isn't supported. JavaScript swaps the bounds, but CEL substring requires ordered bounds; write the bounds in ascending order.",
          node,
        ),
      );
      return false;
    }
    if (rejectStaticStringLiteralOutOfRangeBounds(method, node, target, ctx)) {
      return false;
    }
  }

  if (method === "charAt") {
    if (node.arguments.length === 0) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`.charAt()` without an index isn't supported. JavaScript defaults to index 0, but CEL requires an explicit index; write `.charAt(0)`.",
          node,
        ),
      );
      return false;
    }
    if (node.arguments.length > 1) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`.charAt()` takes exactly one argument in celscript. JavaScript ignores extra arguments, but CEL would not preserve that call shape.",
          node,
        ),
      );
      return false;
    }
    const [index] = node.arguments;
    if (index && !validateStringIndexArgument("charAt", index, ctx)) {
      return false;
    }
    if (rejectStaticStringLiteralOutOfRangeBounds(method, node, target, ctx)) {
      return false;
    }
  }

  if (method === "indexOf" || method === "lastIndexOf") {
    if (node.arguments.length === 0) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `\`.${method}()\` without a search string isn't supported. JavaScript searches for the string "undefined", but CEL requires an explicit search string.`,
          node,
        ),
      );
      return false;
    }
    if (node.arguments.length > 2) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `\`.${method}()\` takes one or two arguments in celscript. JavaScript ignores extra arguments, but CEL would not preserve that call shape.`,
          node,
        ),
      );
      return false;
    }
    const [search] = node.arguments;
    if (search && !validateStringValueArgument(`.${method}()`, search, ctx)) {
      return false;
    }
    const [, offset] = node.arguments;
    // G6: when the search string is a static empty-string literal AND an offset is
    // present, the JS and base-CEL behaviors diverge: JavaScript clamps the offset
    // to the string length (`"hello".indexOf("", 10)` → `5`), while CEL (cel-go)
    // returns the offset unchanged (`10`). Reject this form on the base-CEL
    // (domain-assertion) path to preserve value equivalence.
    //
    // On the pack path (`indexQueryPackPath = true`) this check is skipped because
    // `strings16.indexOf`/`strings16.lastIndexOf` replicate JS clamping semantics
    // exactly — the divergence that G6 guards against does not exist there.
    if (!indexQueryPackPath && search && offset && staticStringLiteralValue(search) === "") {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `\`.${method}("", offset)\` isn't supported. JavaScript clamps the offset to the string length when searching for an empty string, but CEL returns the offset unchanged. Use a non-empty search string or drop the offset.`,
          node,
        ),
      );
      return false;
    }
    // These methods take a JS fromIndex-style offset, not a string element index,
    // so keep the diagnostic aligned with the author-facing parameter.
    if (offset && !validateStringIndexArgument(method, offset, ctx, "offset")) {
      return false;
    }
  }

  if (method === "replace") {
    if (node.arguments.length < 2) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`.replace()` requires explicit search and replacement strings in celscript. JavaScript defaults missing arguments through string coercion, but CEL has no equivalent default.",
          node,
        ),
      );
      return false;
    }
    if (node.arguments.length > 2) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`.replace()` takes exactly two arguments in celscript. JavaScript ignores extra arguments, while CEL treats a third argument as a replacement limit.",
          node,
        ),
      );
      return false;
    }
    const [searchArg, replacementArg] = node.arguments;
    if (searchArg && !typeHasStringValueSemantics(ctx.checker, searchArg)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`.replace()` search argument must be statically string-typed or opaque. JavaScript coerces other values to strings, but CEL string replacement requires a string search value.",
          searchArg,
        ),
      );
      return false;
    }
    if (replacementArg) {
      const replacement = staticStringLiteralValue(replacementArg);
      if (replacement === null || replacement.includes("$")) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.replace()` replacement must be a statically known string literal without `$` replacement tokens. JavaScript expands replacement tokens and coerces dynamic values, but CEL treats the replacement literally.",
            replacementArg,
          ),
        );
        return false;
      }
    }
  }

  return true;
}

export function validateOneStringArgumentMethod(
  method: string,
  node: ts.CallExpression,
  ctx: EmitContext,
): boolean {
  return validateOneStringArgument(
    `.${method}()`,
    node,
    node.arguments,
    ctx,
  );
}

export function validateOneStringArgumentBuiltin(
  name: string,
  node: ts.CallExpression,
  ctx: EmitContext,
): boolean {
  if (node.arguments.length !== 2) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${name}()\` requires exactly two string arguments in celscript. JavaScript defaults, overloads, coerces, or ignores arguments in ways CEL cannot preserve.`,
        node,
      ),
    );
    return false;
  }
  for (const arg of node.arguments) {
    if (isRegexLiteralExpression(arg)) {
      // Regex literals have a dedicated spec diagnostic; argument preflight
      // runs before normal emission, so emit the literal before falling back.
      emit(arg, ctx);
      return false;
    }
    if (!typeHasStringValueSemantics(ctx.checker, arg)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `\`${name}()\` arguments must be statically string-typed or opaque. JavaScript coerces other values to strings, but CEL string functions require string arguments.`,
          arg,
        ),
      );
      return false;
    }
  }
  return true;
}

export function validateOneStringArgument(
  displayName: string,
  call: ts.CallExpression,
  args: readonly ts.Expression[],
  ctx: EmitContext,
  invalidArity = args.length !== 1,
): boolean {
  if (invalidArity) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${displayName}\` requires exactly one string argument in celscript. JavaScript defaults, overloads, coerces, or ignores arguments in ways CEL cannot preserve.`,
        call,
      ),
    );
    return false;
  }
  const [arg] = args;
  if (arg && isRegexLiteralExpression(arg)) {
    // Keep the targeted regex diagnostic even though this preflight normally
    // rejects non-string values before the argument emitter runs.
    emit(arg, ctx);
    return false;
  }
  if (arg && !typeHasStringValueSemantics(ctx.checker, arg)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${displayName}\` argument must be statically string-typed or opaque. JavaScript coerces other values to strings, but CEL string functions require a string argument.`,
        arg,
      ),
    );
    return false;
  }
  return true;
}

export function validateStringValueArgument(
  displayName: string,
  arg: ts.Expression,
  ctx: EmitContext,
): boolean {
  if (isRegexLiteralExpression(arg)) {
    // Keep the targeted regex diagnostic even though this preflight normally
    // rejects non-string values before the argument emitter runs.
    emit(arg, ctx);
    return false;
  }
  if (!typeHasStringValueSemantics(ctx.checker, arg)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${displayName}\` search argument must be statically string-typed or opaque. JavaScript coerces other values to strings, but CEL string functions require a string argument.`,
        arg,
      ),
    );
    return false;
  }
  return true;
}


export function validateStringIndexArgument(
  method: string,
  node: ts.Expression,
  ctx: EmitContext,
  parameterKind: "index" | "offset" = "index",
): boolean {
  // JavaScript accepts booleans, strings, nullish values, and other objects
  // here through ToInteger-style coercion. CEL string functions require a
  // numeric bound/offset expression, so reject statically non-numeric inputs
  // before checking literal value ranges.
  if (!typeHasNumericOperatorSemantics(ctx.checker, node)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        parameterKind === "offset"
          ? `\`.${method}()\` fromIndex offsets must be statically numeric or opaque. JavaScript coerces non-numeric offsets, but CEL string functions require numeric offsets.`
          : `\`.${method}()\` indexes must be statically numeric or opaque. JavaScript coerces non-numeric indexes, but CEL string functions require numeric indexes.`,
        node,
      ),
    );
    return false;
  }

  // G2: CEL string functions require `int` for index/offset positions, but a TS
  // `number` lowers to CEL `double`. A dynamic `number` argument (not a static
  // integer literal and not an `int()`-wrapped call) would cause a runtime
  // "no such overload" error. Opaque (`any`/`unknown`) arguments are passed through
  // to runtime.
  //
  // NOTE: unlike list indexing (where `index_list` accepts both `int` and `uint`),
  // CEL string extension functions (charAt, indexOf, lastIndexOf, substring) have
  // ONLY `int` overloads — there is NO `uint` overload. A `uint(...)`-wrapped arg
  // is therefore rejected here; use `int(...)` instead.
  //
  // Use unwrapTransparentExpression so that TS-only wrappers (`as`, `satisfies`,
  // parens) around int()/uint() calls are stripped. Fixes: `(int(ctx.n) as number)`
  // was wrongly rejected because the `as` wrapper was not peeled before the check.
  const unwrapped = unwrapTransparentExpression(node);
  const staticVal = staticNumericLiteralValue(unwrapped);
  const isIntLiteral = staticVal !== null && Number.isInteger(staticVal);
  const isIntCall = ts.isCallExpression(unwrapped) && isIntCallee(unwrapped);
  const isUintCall = ts.isCallExpression(unwrapped) && isUintCallee(unwrapped);
  const isOpaque = !typeHasKnownNumberCastSemantics(ctx.checker, node);

  // Explicitly reject uint()-wrapped args: CEL string functions have no uint overload.
  if (isUintCall) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        parameterKind === "offset"
          ? `\`.${method}()\` fromIndex position requires \`int\`, but \`uint(...)\` was used. CEL string extension functions accept only \`int\` for this parameter — \`uint\` has no matching overload and would cause a CEL runtime error. Use \`int(...)\` instead.`
          : `\`.${method}()\` index position requires \`int\`, but \`uint(...)\` was used. CEL string extension functions accept only \`int\` for this parameter — \`uint\` has no matching overload and would cause a CEL runtime error. Use \`int(...)\` instead.`,
        node,
      ),
    );
    return false;
  }

  if (!isIntLiteral && !isIntCall && !isOpaque) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        parameterKind === "offset"
          ? `\`.${method}()\` fromIndex position requires an integer. \`number\` is a CEL \`double\`, and CEL string functions require \`int\` for this parameter. Wrap in \`int(...)\` (note it rounds), e.g. \`s.${method}("x", int(ctx.n))\`.`
          : `\`.${method}()\` index position requires an integer. \`number\` is a CEL \`double\`, and CEL string functions require \`int\` for this parameter. Wrap in \`int(...)\` (note it rounds), e.g. \`s.${method}(int(ctx.n))\`.`,
        node,
      ),
    );
    return false;
  }

  return !rejectUnsafeStaticStringIndex(method, node, ctx, parameterKind);
}

export function rejectUnsafeStaticStringIndex(
  method: string,
  node: ts.Expression,
  ctx: EmitContext,
  parameterKind: "index" | "offset" = "index",
): boolean {
  const value = staticNumericLiteralValue(node);
  if (value === null || (Number.isInteger(value) && value >= 0)) {
    return false;
  }
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      parameterKind === "offset"
        ? `\`.${method}()\` requires statically known fromIndex offsets to be non-negative integers. JavaScript coerces fractional offsets and handles negative offsets differently, but CEL string functions require integer non-negative offsets.`
        : `\`.${method}()\` requires statically known indexes to be non-negative integers. JavaScript coerces fractional indexes and handles negative indexes differently, but CEL string functions require integer non-negative indexes.`,
      node,
    ),
  );
  return true;
}

export function hasStaticallyReversedStringBounds(args: ts.NodeArray<ts.Expression>): boolean {
  if (args.length < 2) return false;
  const start = staticNumericLiteralValue(args[0]);
  const end = staticNumericLiteralValue(args[1]);
  return start !== null && end !== null && start > end;
}

export function rejectStaticStringLiteralOutOfRangeBounds(
  method: string,
  node: ts.CallExpression,
  target: ts.Expression,
  ctx: EmitContext,
): boolean {
  const literal = staticStringLiteralValue(target);
  if (literal === null) {
    return false;
  }

  const length = literal.length;
  const firstAstralIndex = firstAstralCodeUnitIndex(literal);
  const outOfRangeArg = node.arguments.find((arg) => {
    const value = staticNumericLiteralValue(arg);
    if (value === null) {
      return false;
    }
    // Earlier guards already reject fractional and negative values. This check
    // handles statically known JS clamping / empty-string fallback on literal
    // receivers. CEL string functions index Unicode characters, while JS string
    // methods index UTF-16 code units, so a static bound that crosses an astral
    // code point would refer to a different location even before it is beyond
    // the literal's JS length.
    if (method === "charAt") {
      if (firstAstralIndex !== null && value >= firstAstralIndex) {
        return true;
      }
      return value >= length;
    }
    if (firstAstralIndex !== null && value > firstAstralIndex) {
      return true;
    }
    return value > length;
  });

  if (!outOfRangeArg) {
    return false;
  }

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `\`.${method}()\` on a string literal requires static bounds to align with CEL character indexes and stay within the literal length. JavaScript uses UTF-16 code-unit indexes and clamps out-of-range bounds or returns "", but CEL string functions require valid character bounds.`,
      outOfRangeArg,
    ),
  );
  return true;
}

export function concatReceiverKind(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): ConcatReceiverKind | null {
  if (typeHasKnownStringValueSemantics(checker, expr)) return "string";
  if (typeHasKnownConcatArraySemantics(checker, expr)) return "list";
  return null;
}

export function emitConcatArgument(
  receiverKind: ConcatReceiverKind,
  arg: ts.Expression,
  ctx: EmitContext,
): Fragment | null {
  if (receiverKind === "string") {
    if (!typeHasKnownStringValueSemantics(ctx.checker, arg)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "String `.concat()` arguments must be statically string-typed. JavaScript coerces other values to strings, but CEL string concatenation requires string operands.",
          arg,
        ),
      );
      return null;
    }
    return emit(arg, ctx);
  }

  if (ts.isArrayLiteralExpression(arg) || typeHasKnownConcatArraySemantics(ctx.checker, arg)) {
    return emit(arg, ctx);
  }
  if (!typeHasKnownConcatScalarSemantics(ctx.checker, arg)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Array `.concat()` arguments must be statically array/tuple-typed or statically non-spreadable scalar values. JavaScript flattens arrays but appends scalars, and CEL needs to know which lowering to emit.",
        arg,
      ),
    );
    return null;
  }
  // JS Array#concat appends a non-array argument as one element. CEL list `+`
  // only concatenates lists, so wrap known scalar values in a singleton list.
  return wrap(compose("[", emit(arg, ctx), "]"), locOf(arg));
}

export function staticNumericToStringFragment(
  expr: ts.Expression,
): Fragment | null {
  const value = staticNumericLiteralValue(expr);
  if (value === null) return null;
  // Use JS String() semantics — this is the authoritative JS output.
  const jsString = String(value);
  return frag(JSON.stringify(jsString), locOf(expr));
}

/**
 * Emit the CEL fragment for a `String(x)` call or a template interpolation
 * of `x`, applying the full G4+G5 rules:
 *
 *  - Static numeric literal → emit exact JS `String(value)` as CEL string literal (G5)
 *  - Dynamic number/double (not int/uint wrapped) → reject with DISALLOWED_SYNTAX (G5)
 *  - int()/uint() wrapped → emit `string(int(...))` / `string(uint(...))`
 *  - Pure null type → emit `"null"` literal (G4)
 *  - Union with null + safe non-null (string/bool) → emit `(x == null ? "null" : …)` (G4)
 *  - String type → emit `x` directly (no cast needed)
 *  - Boolean type → emit `string(x)`
 *
 * Returns `null` if a diagnostic was emitted and no fragment can be produced.
 * The `nodeForDiag` param is the call node / span expression used to anchor
 * diagnostics.
 */
export function emitToStringFragment(
  expr: ts.Expression,
  nodeForDiag: ts.Node,
  ctx: EmitContext,
  /**
   * When `true`, a dynamic `number`/`double` operand emits
   * `CEL005 TEMPLATE_INTERPOLATION` (spec §10.1) instead of
   * `CEL001 DISALLOWED_SYNTAX`. Both `String(x)` and template interpolation
   * share this helper; the diagnostic code differs per caller.
   */
  isTemplateContext = false,
): Fragment | null {
  const checker = ctx.checker;
  const t = checker.getTypeAtLocation(expr);

  // ── Static numeric literal (G5) ──────────────────────────────────────────
  // Checked first, before type-based dispatch, so that `String(1e20)` emits
  // the literal "100000000000000000000" even though `1e20` would otherwise
  // hit the out-of-range integer literal check in emitNumericLiteral.
  const staticStrFrag = staticNumericToStringFragment(expr);
  if (staticStrFrag !== null) {
    return staticStrFrag;
  }

  // ── int()/uint() wrapped (G5 escape hatch) ───────────────────────────────
  // CEL string(int) uses decimal — no exponent — which matches JS for integers.
  // Use unwrapTransparentExpression so that TS-only wrappers (parens, `as`,
  // `satisfies`) around the int()/uint() call are peeled before emitting.
  // Without this, `(int(ctx.n) as number)` would emit `string((int(...)))`.
  if (isIntOrUintCallExpr(expr)) {
    const inner = emit(unwrapTransparentExpression(expr), ctx);
    return compose("string(", inner, ")");
  }

  // ── Dynamic number/double (G5 reject) ────────────────────────────────────
  // JS Number::toString and CEL string(double) use different scientific-notation
  // thresholds, different -0 handling, and different Infinity spelling.  We
  // must reject here instead of emitting a broken `string(double)` call.
  //
  // spec §10.1: template-interpolation of a dynamic number/double rejects with
  // CEL005 TEMPLATE_INTERPOLATION; String(x) keeps CEL001 DISALLOWED_SYNTAX.
  if (typeHasDoubleBranch(t)) {
    if (isTemplateContext) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION,
          "Cannot interpolate a `number` into a template literal — JavaScript `Number.prototype.toString` and CEL `string(double)` produce different output for scientific-notation values, `-0`, and `Infinity`. " +
            "If integer semantics are sufficient, wrap with `int(x)` first — `int(x)` in a template lowers to `string(int(math.round(x)))` whose output matches JavaScript's decimal formatting for integers.",
          nodeForDiag,
        ),
      );
    } else {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "Converting a `number` to a string is not supported because JavaScript `Number.prototype.toString` and CEL `string(double)` produce different output for scientific-notation values (e.g. `1000000` vs `\"1e+06\"`), `-0` (`\"0\"` vs `\"-0\"`), and `Infinity` (`\"Infinity\"` vs `\"+Inf\"`). " +
            "If integer semantics are sufficient, wrap with `int(x)` first — `String(int(x))` lowers to `string(int(math.round(x)))` whose output matches JavaScript's decimal formatting for integers.",
          nodeForDiag,
        ),
      );
    }
    return null;
  }

  // ── Purely null-typed (G4) ────────────────────────────────────────────────
  // JS String(null) === "null"; CEL has no string(null) overload.
  if (typeIsStaticallyNull(t)) {
    return frag('"null"', locOf(expr));
  }

  // ── Union containing null (G4) ───────────────────────────────────────────
  // For T | null where T is safe to stringify, emit a null-guard ternary.
  if (typeHasNullBranch(t)) {
    // The non-null branch — we emit it via the same logic (strip null from the
    // union, emit as if T alone). To do this we recurse on the expression but
    // consult only the non-null branches.  The simplest approach: emit the
    // non-null branch as if null were absent. We know the non-null part is
    // string or boolean (number with null is rejected above since number
    // branch → typeHasDoubleBranch would fire).
    const nonNullFrag = emitToStringFragmentNonNull(expr, ctx, t);
    if (nonNullFrag === null) return null;
    const argFrag = emit(expr, ctx);
    return compose(
      "(",
      argFrag,
      ' == null ? "null" : ',
      nonNullFrag,
      ")",
    );
  }

  // ── String-typed ─────────────────────────────────────────────────────────
  // In template context the cast is already pruned via isAssignableToString,
  // but for String(s) calls we still emit string(s) (the CEL identity cast
  // is harmless and keeps the lowering explicit).
  if (isAssignableToString(t)) {
    return compose("string(", emit(expr, ctx), ")");
  }

  // ── Boolean-typed ─────────────────────────────────────────────────────────
  return compose("string(", emit(expr, ctx), ")");
}

/**
 * Emit the non-null portion of a `T | null` expression for the true-branch of
 * a null-guard ternary.  We synthesise the emission based on the non-null
 * branches of the union rather than re-running type inference on a modified
 * AST node.
 */
export function emitToStringFragmentNonNull(
  expr: ts.Expression,
  ctx: EmitContext,
  t: ts.Type,
): Fragment | null {
  // Collect non-null branches.
  const nonNullTypes = t.isUnion()
    ? t.types.filter((branch) => (branch.flags & ts.TypeFlags.Null) === 0)
    : [t];

  // All non-null branches must be safe to stringify without a number check.
  // (Number union with null was already rejected by typeHasDoubleBranch.)
  const allString = nonNullTypes.every((branch) =>
    isAssignableToString(branch),
  );

  const argFrag = emit(expr, ctx);
  if (allString) {
    // Non-null value is already a string — no cast needed.
    return argFrag;
  }
  // Otherwise (e.g. boolean | null) — wrap in string().
  return compose("string(", argFrag, ")");
}
