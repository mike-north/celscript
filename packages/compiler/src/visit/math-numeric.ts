import ts from "typescript";
import { DIAGNOSTIC_CODES } from "../diagnostics.js";
import {
  type Fragment,
  EMPTY_FRAGMENT,
  compose,
  frag,
  wrap,
} from "../sourcemap.js";
import type { EmitContext, NumericDomain } from "./types.js";
import {
  ADDITIVE_MULTIPLICATIVE_OPS,
  COMPARISON_EQUALITY_OPS,
  INT_OPERAND_BINARY_OPS,
  INT64_MIN_LITERAL_MAGNITUDE,
  INTEGER_PRODUCING_MATH,
  STRING_INT_INDEX_METHODS,
} from "./constants.js";
import {
  diag,
  freshBindName,
  isIntOrUintCallee,
  isNonFiniteNumericLiteral,
  isOutOfRangeCelIntegerLiteral,
  isStaticNegativeZero,
  locOf,
  normalizeNumericLiteral,
  staticNumericLiteralValue,
  unwrapTransparentExpression,
} from "./utils.js";
import {
  isOpaqueType,
  unwrapParens,
} from "../recognizers.js";
import {
  typeHasKnownBooleanCastSemantics,
  typeHasKnownNumberCastSemantics,
  typeHasKnownNumericOperatorSemanticsType,
  typeHasKnownStringCastSemantics,
  typeWithBaseConstraint,
} from "./type-semantics.js";
import { emit } from "./emit.js";

/**
 * Determine the CEL numeric domain of `expr` recursively.
 *
 * The checker is used only to classify non-literal, non-arithmetic expressions
 * (fields, function return values, etc.) as double or opaque.
 */
export function numericDomain(expr: ts.Expression, ctx: EmitContext): NumericDomain {
  // Strip TS-only wrappers (parens, `as`, `satisfies`, non-null `!`).
  let e = expr;
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isTypeAssertionExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e)
  ) {
    e = e.expression;
  }

  // int(…) / uint(…) call → int domain.
  if (ts.isCallExpression(e) && isIntOrUintCallee(e)) return "int";

  // Integer-valued numeric literal → flexible.
  const litVal = staticNumericLiteralValue(e);
  if (litVal !== null) return Number.isInteger(litVal) ? "flexible" : "double";

  // Unary +/- are transparent wrappers — the domain of `-int(x)` is the same
  // as the domain of `int(x)` (i.e. "int"). This mirrors isTransparentNumericParent
  // which lets literals inherit int-form through unary operators.
  if (
    ts.isPrefixUnaryExpression(e) &&
    (e.operator === ts.SyntaxKind.MinusToken || e.operator === ts.SyntaxKind.PlusToken)
  ) {
    return numericDomain(e.operand, ctx);
  }

  // Arithmetic binary expression: recurse and combine.
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (ADDITIVE_MULTIPLICATIVE_OPS.has(op)) {
      return combineArithmeticDomains(numericDomain(e.left, ctx), numericDomain(e.right, ctx));
    }
    // `/` is real division — always yields double regardless of operand domains.
    if (op === ts.SyntaxKind.SlashToken) return "double";
    // Other binary expressions (comparisons, bitwise, etc.) — treat as opaque
    // to avoid false positives from the mixed-domain reject.
    return "opaque";
  }

  // Opaque type (`any`/`unknown`): pass through.
  const t = typeWithBaseConstraint(ctx.checker, ctx.checker.getTypeAtLocation(e));
  if (isOpaqueType(t)) return "opaque";

  // Everything else that the type checker proves is numeric is double (number fields,
  // Math.* calls, etc.). Non-numeric expressions are also treated as opaque so
  // the existing string/branded-type validators handle them without interference.
  if (typeHasKnownNumericOperatorSemanticsType(ctx.checker, t, new Set())) return "double";
  return "opaque";
}

/**
 * Combine two operand domains for a `+`/`-`/`*` binary expression.
 *
 * Rules (symmetric):
 * - opaque + anything      → opaque   (best-effort pass-through)
 * - flexible + flexible    → flexible (no int() anchor; literal context decides)
 * - int + flexible         → int      (literal adopts int domain)
 * - double + flexible      → double   (literal adopts double domain)
 * - int + int              → int
 * - double + double        → double
 * - int + double           → mixed    (no CEL overload; must reject)
 * - mixed + anything       → mixed    (propagate)
 */
export function combineArithmeticDomains(a: NumericDomain, b: NumericDomain): NumericDomain {
  if (a === "mixed" || b === "mixed") return "mixed";
  if (a === "opaque" || b === "opaque") return "opaque";
  if (a === "flexible" && b === "flexible") return "flexible";
  if (a === "flexible") return b; // adopt the concrete domain
  if (b === "flexible") return a;
  if (a === b) return a; // int+int → int, double+double → double
  return "mixed"; // int+double or double+int
}

/**
 * Option B: an integer-valued numeric literal keeps its natural CEL `int`
 * form only where it is consumed in place by a heterogeneous-safe operator
 * (comparison/equality) or is genuinely required to be int (bitwise operand,
 * `~`, list index, `int()`/`uint()` argument, or arithmetic beside an
 * int-domain operand). Everywhere it could flow into double arithmetic — where
 * CEL's missing `int + double` overload would error — it emits as a `double`.
 *
 * Uses `numericDomain` on the sibling for `+`/`-`/`*`, which recurses into
 * nested subexpressions so that `(int(x)+1)+2` correctly keeps `2` as int.
 */
export function numericLiteralKeepsIntForm(node: ts.NumericLiteral, ctx: EmitContext): boolean {
  let child: ts.Node = node;
  // `ts.Node.parent` is typed non-optional, but synthetic/unlinked nodes can
  // have an undefined parent at runtime. The guards below are defensive.
  let parent: ts.Node | undefined = node.parent;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  while (parent && isTransparentNumericParent(parent)) {
    child = parent;
    parent = parent.parent;
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (!parent) return false;
  if (ts.isBinaryExpression(parent)) {
    const kind = parent.operatorToken.kind;
    if (
      (COMPARISON_EQUALITY_OPS.has(kind) || INT_OPERAND_BINARY_OPS.has(kind)) &&
      (parent.left === child || parent.right === child)
    ) {
      return true;
    }
    // G3: for `+`, `-`, `*`, keep int form iff the SIBLING operand resolves to
    // the `"int"` domain (transitively — handles nested subexpressions such as
    // `(int(x)+1)+2`). Sibling domain `"flexible"` keeps the literal as double
    // (preserving `3 * 4 → 3.0 * 4.0`). Sibling `"double"` or `"opaque"` also
    // leaves the literal as double; the mixed-domain validator handles rejections.
    if (ADDITIVE_MULTIPLICATIVE_OPS.has(kind) && (parent.left === child || parent.right === child)) {
      const sibling = parent.left === child ? parent.right : parent.left;
      if (numericDomain(sibling, ctx) === "int") return true;
    }
    return false;
  }
  if (
    ts.isPrefixUnaryExpression(parent) &&
    parent.operator === ts.SyntaxKind.TildeToken &&
    parent.operand === child
  ) {
    return true;
  }
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === child) {
    return true;
  }
  if (ts.isCallExpression(parent)) {
    if (isIntOrUintCallee(parent) && parent.arguments.includes(child as ts.Expression)) {
      return true;
    }
    if (ts.isPropertyAccessExpression(parent.expression)) {
      const method = parent.expression.name.text;
      const argIndex = parent.arguments.indexOf(child as ts.Expression);
      if (argIndex >= 0) {
        if (STRING_INT_INDEX_METHODS.has(method)) return true; // index/offset args are int
        if (method === "split" && argIndex === 1) return true; // split(separator, limit) — limit is int
      }
    }
  }
  return false;
}

/**
 * True iff `expr` is statically an integer in the CEL `int` domain: a
 * (possibly negated) integer-valued numeric literal or an `int(...)` /
 * `uint(...)` call. Used to gate `%`, the only operator with no double form.
 */
export function isStaticallyIntegerOperand(expr: ts.Expression): boolean {
  const e = unwrapParens(expr);
  const v = staticNumericLiteralValue(e);
  if (v !== null) return Number.isInteger(v);
  return ts.isCallExpression(e) && isIntOrUintCallee(e);
}


/**
 * True iff `expr` already yields an integer-valued result, so wrapping it in
 * `math.round` for an `int()` coercion is redundant: an integer-valued numeric
 * literal, an `int()` / `uint()` call, or a `Math.{floor,ceil,round,trunc,sign}(…)`
 * call.
 */
export function producesIntegerValue(expr: ts.Expression): boolean {
  const e = unwrapParens(expr);
  if (isStaticallyIntegerOperand(e)) return true;
  return (
    ts.isCallExpression(e) &&
    ts.isPropertyAccessExpression(e.expression) &&
    ts.isIdentifier(e.expression.expression) &&
    e.expression.expression.text === "Math" &&
    INTEGER_PRODUCING_MATH.has(e.expression.name.text)
  );
}

export function isStaticSignedInt64Minimum(node: ts.Expression | undefined): boolean {
  if (!node) return false;
  const unwrapped = unwrapTransparentExpression(node);
  // `Math.abs()` must reject the one CEL int value whose absolute value cannot
  // be represented as another signed int64, even though JS Number can carry it.
  if (
    !ts.isPrefixUnaryExpression(unwrapped) ||
    unwrapped.operator !== ts.SyntaxKind.MinusToken ||
    !ts.isNumericLiteral(unwrapped.operand)
  ) {
    return false;
  }
  return normalizeNumericLiteral(unwrapped.operand.getText()) === INT64_MIN_LITERAL_MAGNITUDE;
}

export function validateJsStyleCast(
  name: string,
  arg: ts.Expression,
  call: ts.CallExpression,
  ctx: EmitContext,
): boolean {
  const checker = ctx.checker;
  if (name === "String" && typeHasKnownStringCastSemantics(checker, arg)) {
    return true;
  }
  if (name === "Number" && typeHasKnownNumberCastSemantics(checker, arg)) {
    return true;
  }
  if (name === "Boolean" && typeHasKnownBooleanCastSemantics(checker, arg)) {
    return true;
  }

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `\`${name}()\` is only supported when the operand type has the same coercion semantics in JavaScript and CEL. Use an explicit CEL cast builtin if you want CEL runtime casting semantics.`,
      call,
    ),
  );
  return false;
}

export function validateMathCall(
  method: string,
  node: ts.CallExpression,
  ctx: EmitContext,
): boolean {
  // CEL math functions do not model JavaScript's Math arity defaults, ignored
  // extra args, or ToNumber coercion, so each whitelisted call shape is checked
  // before we emit the otherwise simple namespaced lowering.
  if (method === "min" || method === "max") {
    if (node.arguments.length === 0) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `\`Math.${method}()\` requires at least one argument in celscript. JavaScript returns an infinity sentinel for zero arguments, which CEL cannot represent portably.`,
          node,
        ),
      );
      return false;
    }
  } else if (node.arguments.length !== 1) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`Math.${method}()\` requires exactly one argument in celscript. JavaScript ignores extra arguments or supplies coercion defaults that CEL math functions do not preserve.`,
        node,
      ),
    );
    return false;
  }

  for (const arg of node.arguments) {
    if (!typeHasKnownNumberCastSemantics(ctx.checker, arg)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `\`Math.${method}()\` arguments must be statically number-typed. JavaScript coerces non-number values before calling Math functions, but CEL math functions require numeric operands.`,
          arg,
        ),
      );
      return false;
    }
  }
  if (
    (method === "min" || method === "max") &&
    node.arguments.length > 1 &&
    node.arguments.some(isStaticNegativeZero)
  ) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`Math.${method}()\` with a static negative zero and multiple arguments isn't supported. JavaScript has signed-zero tie-breaking rules for Math.min/max that CEL math macros do not preserve.`,
        node,
      ),
    );
    return false;
  }
  if (method === "abs") {
    const firstArg = node.arguments[0];
    if (firstArg && isStaticSignedInt64Minimum(firstArg)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`Math.abs()` on the static signed int64 minimum isn't supported. JavaScript returns a finite Number, but CEL `math.abs()` overflows for that int value.",
          firstArg,
        ),
      );
      return false;
    }
  }
  if (method === "sign") {
    const firstArg = node.arguments[0];
    if (firstArg && isStaticNegativeZero(firstArg)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`Math.sign()` on static negative zero isn't supported. JavaScript preserves `-0`, but CEL `math.sign()` does not distinguish positive and negative zero.",
          firstArg,
        ),
      );
      return false;
    }
  }
  return true;
}

export function emitMathRoundCall(node: ts.CallExpression, ctx: EmitContext): Fragment {
  const arg = node.arguments[0];
  if (!arg) return EMPTY_FRAGMENT;

  const name = freshBindName(ctx);
  const value = isStaticNegativeZero(arg) ? frag("-0.0", locOf(arg)) : emit(arg, ctx);

  // ECMAScript `Math.round` is `floor(x + 0.5)` except for signed-zero
  // results. CEL `math.round` uses a different tie mode, so bind a double
  // once, preserve +/-0 directly, and handle the `[-0.5, 0)` window where
  // JavaScript returns `-0`.
  //
  // Static `-0` must be normalized before the `double(...)` cast: in CEL,
  // `double(-0)` is allowed to become positive zero, while `double(-0.0)`
  // preserves the source's JavaScript signed-zero result.
  return wrap(
    compose(
      "cel.bind(",
      name,
      ", double(",
      value,
      "), ",
      name,
      " == 0.0 ? ",
      name,
      " : (",
      name,
      " < 0.0 && ",
      name,
      " >= -0.5 ? -0.0 : math.floor(",
      name,
      " + 0.5)))",
    ),
    locOf(node),
    { synthetic: true },
  );
}

export function emitMathArgument(method: string, arg: ts.Expression, ctx: EmitContext): Fragment {
  if ((method === "min" || method === "max") && isStaticNegativeZero(arg)) {
    return frag("-0.0", locOf(arg));
  }
  return emit(arg, ctx);
}

export function emitDoubleMathOperand(arg: ts.Expression, ctx: EmitContext): Fragment {
  // Preserve static `-0` as a double literal. Emitting `double(-0)` lets CEL
  // parse `-0` as an integer zero before the cast, losing the sign that
  // JavaScript's Math.floor/ceil/trunc return values preserve.
  if (Object.is(staticNumericLiteralValue(arg), -0)) {
    return frag("-0.0", locOf(arg));
  }
  return compose("double(", emit(arg, ctx), ")");
}

/**
 * Emit a `/` operand for real (double-domain) division.
 *
 * JavaScript `/` is always real division (IEEE 754 double). CEL `/` on two
 * `int` operands is integer (truncating) division, and there is no
 * `divide_int64_double` overload. To preserve P1 (value equivalence), any
 * operand whose `numericDomain` is `"int"` — including nested int-domain
 * subexpressions such as `(int(x)*2)` — must be wrapped in `double(…)` so
 * both sides of the CEL `/` are double-typed and CEL selects `divide_double`.
 *
 * Non-int-typed operands (plain `number` fields, double literals, flexible
 * integer literals) are emitted unchanged — they are already or will be
 * emitted in the double domain.
 */
export function emitRealDivisionOperand(operand: ts.Expression, ctx: EmitContext): Fragment {
  if (numericDomain(operand, ctx) === "int") {
    return compose("double(", emit(operand, ctx), ")");
  }
  return emit(operand, ctx);
}

export function isTransparentNumericParent(node: ts.Node): boolean {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    return true;
  }
  // Unary +/- are identity / negation — they do not change int-vs-double
  // classification. A literal inside `-x` is int iff `-x` is in an int
  // position, so treat them as transparent wrappers.
  return (
    ts.isPrefixUnaryExpression(node) &&
    (node.operator === ts.SyntaxKind.MinusToken ||
      node.operator === ts.SyntaxKind.PlusToken)
  );
}

/** True iff the call target is the `int` builtin (not `uint`). */
export function isIntCallee(call: ts.CallExpression): boolean {
  return ts.isIdentifier(call.expression) && call.expression.text === "int";
}

/** True iff the call target is the `uint` builtin (not `int`). */
export function isUintCallee(call: ts.CallExpression): boolean {
  return ts.isIdentifier(call.expression) && call.expression.text === "uint";
}

export function emitNumericLiteral(node: ts.NumericLiteral, ctx: EmitContext): Fragment {
  const normalized = normalizeNumericLiteral(node.text);
  if (isNonFiniteNumericLiteral(normalized)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "A non-finite numeric literal isn't supported. JavaScript evaluates this literal to `Infinity`, but CEL has no portable infinity or NaN value.",
        node,
      ),
    );
    return EMPTY_FRAGMENT;
  }
  if (isOutOfRangeCelIntegerLiteral(normalized)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "This numeric literal normalizes outside CEL's signed 64-bit integer literal range. Use an explicit CEL cast from a string if the runtime should parse the value, or keep the value within int64 bounds.",
        node,
      ),
    );
    return EMPTY_FRAGMENT;
  }
  // TS `number` is a double. A pure-digit (CEL-int) literal emits as a double
  // unless its position keeps it int (option B). Exponent/decimal normalized
  // forms are already CEL doubles, so only `/^\d+$/` needs the `.0` suffix.
  if (/^\d+$/.test(normalized) && !numericLiteralKeepsIntForm(node, ctx)) {
    return frag(`${normalized}.0`, locOf(node));
  }
  return frag(normalized, locOf(node));
}
