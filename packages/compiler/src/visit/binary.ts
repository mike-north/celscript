import ts from "typescript";
import {
  DIAGNOSTIC_CODES,
  DIVERGENCE_DOCS,
} from "../diagnostics.js";
import {
  type Fragment,
  EMPTY_FRAGMENT,
  compose,
  frag,
  wrap,
} from "../sourcemap.js";
import { chooseEnabler, packRequiredDiagnostic } from "../packs/dispatch.js";
import {
  STRING_DOMAIN_EXITS,
  STRING_RELATIONAL,
  packExitsFor,
} from "../packs/string-capabilities.js";
import {
  expressionAllowsBooleanCondition,
  typeHasKnownListSemantics,
  unwrapParens,
} from "../recognizers.js";
import type {
  BitwiseOperandRole,
  EmitContext,
} from "./types.js";
import {
  INT32_MAX,
  INT32_MIN,
  MAX_JS_SHIFT_COUNT,
} from "./constants.js";
import {
  diag,
  freshBindName,
  isNullLiteralExpression,
  isOptionalChainResultExpression,
  isOutermostOptionalChain,
  isStaticZeroDivisor,
  isValidCelIdentifier,
  locOf,
  staticNumericLiteralValue,
  unwrapTypeOnlySyntax,
} from "./utils.js";
import {
  parenthesizeForContext,
} from "./precedence.js";
import {
  combineArithmeticDomains,
  emitRealDivisionOperand,
  isStaticallyIntegerOperand,
  numericDomain,
} from "./math-numeric.js";
import {
  hasBrandedTypeDisagreement,
  hasStaticField,
  isAllowedBrandedPlus,
  isAllowedBrandedMinus,
  recordStringDomainPrecondition,
  relationalFamiliesForExpression,
  stringDomainOf,
  typeCanBeKnownStringSemanticsType,
  typeHasAnyBrandedCelType,
  typeHasArrayBranchType,
  typeHasKnownStringSemanticsType,
  typeHasNumericOperatorSemanticsType,
  typeHasObjectIdentityBranch,
  typeHasStringValueSemantics,
  typesAreDisjoint,
  typeWithBaseConstraint,
} from "./type-semantics.js";
import { emit } from "./emit.js";
import {
  emitOptionalChainWithFallback,
  validateNullishCoalescingBranches,
} from "./control-flow.js";
import { isTrivialReceiverExpression } from "./blocks-destructuring.js";
import { optionalField, rejectTopLevelOptional, presenceOf, absenceOf, guardedRead } from "./optional-fields.js";

export function requireBooleanCondition(
  expr: ts.Expression,
  diagnosticNode: ts.Node,
  label: string,
  ctx: EmitContext,
): boolean {
  if (expressionAllowsBooleanCondition(ctx.checker, expr)) return true;
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `${label} must be statically boolean. JavaScript truthiness coercion and operand-returning logical semantics cannot be represented by CEL boolean operators or ternary conditions.`,
      diagnosticNode,
    ),
  );
  return false;
}

export function emitBinary(node: ts.BinaryExpression, ctx: EmitContext): Fragment {
  const op = node.operatorToken.kind;
  switch (op) {
    case ts.SyntaxKind.EqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsToken:
      if (op === ts.SyntaxKind.EqualsEqualsToken) {
        const field = optionalField(node.left, ctx) ?? optionalField(node.right, ctx);
        const other = field?.access === unwrapTypeOnlySyntax(node.left) ? node.right : node.left;
        if (field && isNullLiteralExpression(other)) {
          if (rejectTopLevelOptional(field, ctx)) return EMPTY_FRAGMENT;
          return parenthesizeForContext(wrap(compose(absenceOf(field, ctx), " || ", guardedRead(field, ctx), " == null"), locOf(node), { synthetic: true }), node);
        }
      }
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.LOOSE_EQUALITY,
          "`==` / `!=` are not supported. JS loose equality coerces operand types (e.g. `\"5\" == 5` → true), and CEL has no equivalent — the TypeScript source and the compiled CEL would evaluate to different values. Use `===` / `!==`, which compile to CEL `==` / `!=` with matching semantics.",
          node.operatorToken,
          DIVERGENCE_DOCS.looseEquality,
        )
      );
      return EMPTY_FRAGMENT;
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsEqualsToken: {
      // `typeof X === "string"` → CEL `type(X) == string`. The TS source uses
      // JS's runtime-type tags as discriminators; CEL's `type()` builtin
      // returns the matching CEL type value. Pattern detection runs before
      // the standalone `typeof` rejection in emit() so the typeof operand
      // never gets rejected as a "JS-runtime operator".
      const tof = matchTypeOfEquality(node);
      if (tof) {
        const result = emitTypeOfCheck(tof, op === ts.SyntaxKind.EqualsEqualsEqualsToken, node, ctx);
        if (result !== null) return result;
      }

      if (isOptionalChainNullStrictComparison(node)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "Strict `null` comparisons on optional chaining results aren't supported. " +
              "JavaScript optional chaining short-circuits to `undefined`, but celscript's " +
              "portable CEL lowering uses `null` as the short-circuit sentinel, so " +
              "`a?.b === null` or `a?.b !== null` can evaluate differently when `a` is " +
              "nullish. Use `a?.b ?? fallback`, write an explicit receiver ternary with " +
              "supported strict comparisons before reading the property, or compare the " +
              "optional-chain result to a non-null value.",
            node.operatorToken,
          ),
        );
        return EMPTY_FRAGMENT;
      }

      if (
        typesAreDisjoint(ctx.checker, node.left, node.right) ||
        hasBrandedTypeDisagreement(ctx.checker, node.left, node.right)
      ) {
        const opText = node.operatorToken.getText();
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.STATIC_TYPE_MISMATCH,
            `\`${opText}\` between operands whose types share no values: TypeScript proves \`${ctx.checker.typeToString(
              ctx.checker.getTypeAtLocation(node.left)
            )}\` and \`${ctx.checker.typeToString(
              ctx.checker.getTypeAtLocation(node.right)
            )}\` are disjoint. JS would return \`${
              op === ts.SyntaxKind.EqualsEqualsEqualsToken ? "false" : "true"
            }\` and CEL would error at runtime — surface the bug here.`,
            node.operatorToken,
            DIVERGENCE_DOCS.disjointEquality,
          )
        );
        return EMPTY_FRAGMENT;
      }
      // JavaScript `===` on object, array, tuple, or map operands compares
      // reference identity, while CEL `==` compares structural value. The two
      // diverge for any distinct reference, so reject when both operands have
      // a statically possible object-identity branch. Comparisons against a
      // primitive (`obj === null`, `arr.length === 0`) stay valid because the
      // null/primitive branch fixes the JS semantics to the CEL semantics.
      if (
        typeHasObjectIdentityBranch(
          ctx.checker,
          ctx.checker.getTypeAtLocation(node.left),
          new Set(),
        ) &&
        typeHasObjectIdentityBranch(
          ctx.checker,
          ctx.checker.getTypeAtLocation(node.right),
          new Set(),
        )
      ) {
        const opText = node.operatorToken.getText();
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `\`${opText}\` between object, array, tuple, or map operands compares reference identity in JavaScript but structural value in CEL. The TypeScript source and the compiled CEL would evaluate to different values whenever the references differ. Compare specific primitive fields instead (e.g. \`a.id ${opText} b.id\`), or restructure the predicate to avoid whole-value comparisons.`,
            node.operatorToken,
            DIVERGENCE_DOCS.referenceEquality,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      const celOp = op === ts.SyntaxKind.EqualsEqualsEqualsToken ? "==" : "!=";
      const field = optionalField(node.left, ctx) ?? optionalField(node.right, ctx);
      if (field) {
        if (rejectTopLevelOptional(field, ctx)) return EMPTY_FRAGMENT;
        const leftField = optionalField(node.left, ctx) !== null;
        const other = leftField ? node.right : node.left;
        const presence = presenceOf(field, ctx);
        if (ts.isIdentifier(unwrapTypeOnlySyntax(other)) && unwrapTypeOnlySyntax(other).getText() === "undefined") {
          return parenthesizeForContext(wrap(op === ts.SyntaxKind.EqualsEqualsEqualsToken ? absenceOf(field, ctx) : presence, locOf(node), { synthetic: true }), node);
        }
        const comparison = compose(leftField ? guardedRead(field, ctx) : emit(other, ctx), ` ${celOp} `, leftField ? emit(other, ctx) : guardedRead(field, ctx));
        return parenthesizeForContext(wrap(compose(op === ts.SyntaxKind.EqualsEqualsEqualsToken ? presence : absenceOf(field, ctx), op === ts.SyntaxKind.EqualsEqualsEqualsToken ? " && " : " || ", comparison), locOf(node), { synthetic: true }), node);
      }
      return wrap(
        compose(emit(node.left, ctx), ` ${celOp} `, emit(node.right, ctx)),
        locOf(node),
      );
    }
    case ts.SyntaxKind.AmpersandAmpersandToken:
      if (!requireBooleanCondition(node.left, node.left, "`&&` left operand", ctx)) {
        return EMPTY_FRAGMENT;
      }
      if (!requireBooleanCondition(node.right, node.right, "`&&` right operand", ctx)) {
        return EMPTY_FRAGMENT;
      }
      return wrap(
        compose(emit(node.left, ctx), " && ", emit(node.right, ctx)),
        locOf(node),
      );
    case ts.SyntaxKind.BarBarToken:
      if (!requireBooleanCondition(node.left, node.left, "`||` left operand", ctx)) {
        return EMPTY_FRAGMENT;
      }
      if (!requireBooleanCondition(node.right, node.right, "`||` right operand", ctx)) {
        return EMPTY_FRAGMENT;
      }
      return wrap(
        compose(emit(node.left, ctx), " || ", emit(node.right, ctx)),
        locOf(node),
      );
    case ts.SyntaxKind.PlusToken:
      if (!validateBinaryPlus(node, ctx)) return EMPTY_FRAGMENT;
      return wrap(
        compose(
          emit(node.left, ctx),
          ` ${node.operatorToken.getText()} `,
          emit(node.right, ctx),
        ),
        locOf(node),
      );
    case ts.SyntaxKind.MinusToken:
    case ts.SyntaxKind.AsteriskToken:
      if (!validateBinaryNumericOperator(node, ctx)) return EMPTY_FRAGMENT;
      return wrap(
        compose(
          emit(node.left, ctx),
          ` ${node.operatorToken.getText()} `,
          emit(node.right, ctx),
        ),
        locOf(node),
      );
    case ts.SyntaxKind.SlashToken:
      if (!validateBinaryNumericOperator(node, ctx)) return EMPTY_FRAGMENT;
      if (isStaticZeroDivisor(node.right)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `Arithmetic \`${node.operatorToken.getText()}\` with a statically zero divisor isn't supported. JavaScript produces NaN or infinity, while CEL arithmetic errors; guard the divisor or handle the zero case explicitly.`,
            node.operatorToken,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      // Real division: JS `/` always produces a double (real division). CEL `/`
      // on two `int` operands performs integer (truncating) division, which
      // diverges from JavaScript. CEL also has no `divide_int64_double` overload.
      // Fix: wrap any `int()`/`uint()` call operand in `double(...)` so both
      // operands are double-typed and CEL uses the `divide_double` overload.
      return wrap(
        compose(
          emitRealDivisionOperand(node.left, ctx),
          " / ",
          emitRealDivisionOperand(node.right, ctx),
        ),
        locOf(node),
      );
    case ts.SyntaxKind.PercentToken:
      if (
        !isStaticallyIntegerOperand(node.left) ||
        !isStaticallyIntegerOperand(node.right)
      ) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`%` requires statically integer operands. CEL has no double modulo, and JavaScript `%` is float remainder, so `number % number` has no faithful CEL form. Use `int(...)` on both operands for integer modulo (note `int()` rounds the value first), or restructure.",
            node.operatorToken,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      // Preserve the existing static-zero-divisor rejection that `%` shared
      // with `/` before this arm was split out.
      if (isStaticZeroDivisor(node.right)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`%` by a statically zero divisor isn't supported — CEL modulo by zero errors at evaluation time.",
            node.operatorToken,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      return wrap(
        compose(emit(node.left, ctx), " % ", emit(node.right, ctx)),
        locOf(node),
      );
    case ts.SyntaxKind.LessThanToken:
    case ts.SyntaxKind.LessThanEqualsToken:
    case ts.SyntaxKind.GreaterThanToken:
    case ts.SyntaxKind.GreaterThanEqualsToken:
      if (!validateRelationalComparison(node, ctx)) return EMPTY_FRAGMENT;
      return wrap(
        compose(
          emit(node.left, ctx),
          ` ${node.operatorToken.getText()} `,
          emit(node.right, ctx),
        ),
        locOf(node),
      );
    // Bitwise operators — JS-syntactic shorthand for the CEL math extension's
    // bit primitives. The math extension is enabled alongside `strings` and
    // `bindings` on every supported runtime (cel-go, cel-cpp, cel-java).
    case ts.SyntaxKind.AmpersandToken:
      if (!validateStaticBitwiseBinaryOperands(node, ctx, "operand")) {
        return EMPTY_FRAGMENT;
      }
      return wrap(
        compose("math.bitAnd(", emit(node.left, ctx), ", ", emit(node.right, ctx), ")"),
        locOf(node),
      );
    case ts.SyntaxKind.BarToken:
      if (!validateStaticBitwiseBinaryOperands(node, ctx, "operand")) {
        return EMPTY_FRAGMENT;
      }
      return wrap(
        compose("math.bitOr(", emit(node.left, ctx), ", ", emit(node.right, ctx), ")"),
        locOf(node),
      );
    case ts.SyntaxKind.CaretToken:
      if (!validateStaticBitwiseBinaryOperands(node, ctx, "operand")) {
        return EMPTY_FRAGMENT;
      }
      return wrap(
        compose("math.bitXor(", emit(node.left, ctx), ", ", emit(node.right, ctx), ")"),
        locOf(node),
      );
    case ts.SyntaxKind.LessThanLessThanToken:
      if (!validateStaticBitwiseBinaryOperands(node, ctx, "left-shift")) {
        return EMPTY_FRAGMENT;
      }
      return wrap(
        compose("math.bitShiftLeft(", emit(node.left, ctx), ", ", emit(node.right, ctx), ")"),
        locOf(node),
      );
    case ts.SyntaxKind.GreaterThanGreaterThanToken:
      if (!validateStaticBitwiseBinaryOperands(node, ctx, "right-shift")) {
        return EMPTY_FRAGMENT;
      }
      return wrap(
        compose("math.bitShiftRight(", emit(node.left, ctx), ", ", emit(node.right, ctx), ")"),
        locOf(node),
      );
    case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken:
      // JS `>>>` combines uint32 coercion with an unsigned 32-bit result.
      // CEL's right shift operates on CEL ints and cannot preserve that full
      // JavaScript value model, even though supported `>>` inputs shift
      // through an unsigned representation.
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "Unsigned right shift `>>>` isn't supported — JS applies uint32 coercion and returns an unsigned 32-bit result, which celscript cannot preserve in CEL int lowering. Use `>>` only when the operand is already a non-negative signed-32-bit integer.",
          node.operatorToken
        )
      );
      return EMPTY_FRAGMENT;
    case ts.SyntaxKind.EqualsToken:
    case ts.SyntaxKind.PlusEqualsToken:
    case ts.SyntaxKind.MinusEqualsToken:
    case ts.SyntaxKind.AsteriskEqualsToken:
    case ts.SyntaxKind.SlashEqualsToken:
    case ts.SyntaxKind.PercentEqualsToken:
    case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
    case ts.SyntaxKind.BarBarEqualsToken:
    case ts.SyntaxKind.QuestionQuestionEqualsToken:
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `Assignment (\`${node.operatorToken.getText()}\`) mutates state; CEL expressions are side-effect free.`,
          node.operatorToken
        )
      );
      return EMPTY_FRAGMENT;
    case ts.SyntaxKind.InstanceOfKeyword:
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`instanceof` has no CEL equivalent. CEL values don't have prototype chains; compare against the value or use the `type()` builtin if your runtime supports it.",
          node.operatorToken,
          DIVERGENCE_DOCS.runtimeOperators,
        )
      );
      return EMPTY_FRAGMENT;
    case ts.SyntaxKind.QuestionQuestionToken: {
      if (!validateNullishCoalescingBranches(node, ctx)) return EMPTY_FRAGMENT;
      // Batch P seam optimization: when the LHS is an optional chain, fold
      // the `??` fallback directly into each `?.` step's null branch and
      // into a final inline null check. This saves one `cel.bind` over the
      // naive composition (which would bind both the chain result and then
      // null-check it against the fallback).
      const left = unwrapParens(node.left);
      const field = optionalField(left, ctx);
      if (field) {
        if (rejectTopLevelOptional(field, ctx)) return EMPTY_FRAGMENT;
        const presence = presenceOf(field, ctx);
        const read = guardedRead(field, ctx);
        const fallback = emit(node.right, ctx);
        return parenthesizeForContext(wrap(compose(presence, " && ", read, " != null ? ", read, " : ", fallback), locOf(node), { synthetic: true }), node);
      }
      if (
        (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) &&
        isOutermostOptionalChain(left)
      ) {
        const fallback = emit(node.right, ctx);
        return emitOptionalChainWithFallback(left, fallback, node, ctx);
      }
      const leftCel = emit(node.left, ctx);
      const rightCel = emit(node.right, ctx);
      // Trivial LHS: repeat its text in the guard instead of binding —
      // `name == null ? "anon" : name`. CEL is side-effect-free, so the
      // double evaluation is free; the ternary is parenthesized when the
      // surrounding operator binds at least as tightly.
      if (isTrivialReceiverExpression(node.left)) {
        return parenthesizeForContext(
          wrap(
            compose(leftCel, " == null ? ", rightCel, " : ", leftCel),
            locOf(node),
            { synthetic: true },
          ),
          node,
        );
      }
      const name = freshBindName(ctx);
      // Standalone nullish coalescing — the synthesized cel.bind scaffolding
      // is anchored to the `??` BinaryExpression as a synthetic entry.
      return wrap(
        compose(
          "cel.bind(",
          name,
          ", ",
          leftCel,
          ", ",
          name,
          " == null ? ",
          rightCel,
          " : ",
          name,
          ")",
        ),
        locOf(node),
        { synthetic: true },
      );
    }
    case ts.SyntaxKind.AsteriskAsteriskToken:
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "Exponentiation `**` isn't a core CEL operator. Use a math-extension call once it's wired in (`math.pow(base, exp)`).",
          node.operatorToken
        )
      );
      return EMPTY_FRAGMENT;
    case ts.SyntaxKind.InKeyword:
      if (ts.isArrayLiteralExpression(node.right)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.IN_OVER_ARRAY,
            "JS `in` over an array checks index properties (`\"foo\" in [\"foo\"]` is false), but CEL's `in` checks value membership — the TypeScript source and the compiled CEL would evaluate differently. Use `.includes()` for array membership, or keep `in` for object/map key checks.",
            node.operatorToken,
            DIVERGENCE_DOCS.inOverArray,
          )
        );
        return EMPTY_FRAGMENT;
      }
      if (typeHasKnownListSemantics(ctx.checker, node.right)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.IN_OVER_ARRAY,
            "JS `in` over an array checks index properties (`\"0\" in arr`), but CEL's `in` checks value membership. Use `.includes()` for array membership.",
            node.operatorToken,
            DIVERGENCE_DOCS.inOverArray,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      // P1 guard: `in` over a union type that includes an array branch.
      // `typeHasKnownListSemantics` uses `.every()` for union branches, so a
      // union like `string[] | Record<string, T>` returns `false` and slips
      // through. JS `"0" in arr` checks index-property presence (true for
      // a non-empty array), while CEL `"0" in arr` checks value membership
      // (false unless the string "0" is an element). `typeHasArrayBranchType`
      // uses `.some()` so the mixed union is caught here.
      if (typeHasArrayBranchType(ctx.checker, ctx.checker.getTypeAtLocation(node.right))) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.IN_OVER_ARRAY,
            "JS `in` over a type that may be an array checks index-property presence (e.g. `\"0\" in arr` is `true` for any non-empty array), but CEL `in` checks value membership — the TypeScript source and the compiled CEL would evaluate differently. Use `.includes()` for array membership, or narrow the type to a plain `Record<string, …>` before using `in`.",
            node.operatorToken,
            DIVERGENCE_DOCS.inOverArray,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      if (!typeHasStringValueSemantics(ctx.checker, node.left)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "Object/map `in` keys must be statically string-typed or opaque in celscript. JavaScript property-key coercion converts number keys to strings, while CEL map membership tests the key value directly.",
            node.left,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      // Tier 2 lift: `"field" in obj` where the type checker knows `obj` has
      // `field` as a declared (non-index-signature) property → CEL
      // `has(obj.field)`. `has()` is CEL's idiomatic field-presence check
      // and reads better than `"field" in obj` for the "is this optional
      // field set" idiom.
      //
      // Skip when the receiver is an inline object literal — the lift would
      // produce `has({…}.foo)` which is uglier than `"foo" in {…}` and
      // doesn't match the intent (testing membership in a hardcoded set,
      // not field presence on a value).
      //
      // Also skip when the key can't be a CEL `.field` selector — `has()`
      // accepts only field-selection syntax, so `has(obj.loop)` (reserved
      // word) or `has(obj.weird-key)` would fail to parse. Plain map
      // membership (`"k" in obj`) is the value-equivalent spelling for
      // those keys.
      if (
        ts.isStringLiteral(node.left) &&
        !ts.isObjectLiteralExpression(node.right) &&
        isValidCelIdentifier(node.left.text) &&
        hasStaticField(ctx.checker, node.right, node.left.text)
      ) {
        return wrap(
          compose(
            "has(",
            emit(node.right, ctx),
            ".",
            frag(node.left.text, locOf(node.left)),
            ")",
          ),
          locOf(node),
        );
      }
      return wrap(
        compose(emit(node.left, ctx), " in ", emit(node.right, ctx)),
        locOf(node),
      );
    default:
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `Operator \`${node.operatorToken.getText()}\` is not supported in a CEL expression.`,
          node.operatorToken
        )
      );
      return EMPTY_FRAGMENT;
  }
}

/**
 * G3: Reject a binary `+`, `-`, or `*` where one operand is statically
 * int-typed (`int(…)` / `uint(…)` call) and the other is a known non-integer
 * double (a `number`-typed expression that is NOT statically integer-valued).
 *
 * CEL has no `add_int64_double` / `sub_int64_double` / `mul_int64_double`
 * overloads — mixing CEL int and double in arithmetic produces a runtime
 * "no such overload" error, violating P1 (value equivalence).
 *
 * Opaque operands (`any`/`unknown`) are left as best-effort pass-through,
 * consistent with the broader pattern in this file.
 *
 * Returns `true` (diagnostic was emitted; caller should reject) when a mixed
 * pair is detected, `false` otherwise.
 */
export function rejectMixedIntDoubleBinaryOp(
  node: ts.BinaryExpression,
  opText: string,
  ctx: EmitContext,
): boolean {
  // Use the recursive domain model to detect mixed int/double combinations.
  // This handles nested subexpressions: `(int(x)+1) + ctx.y` has left-domain
  // "int" and right-domain "double", so combineArithmeticDomains → "mixed".
  const leftDomain = numericDomain(node.left, ctx);
  const rightDomain = numericDomain(node.right, ctx);
  const combined = combineArithmeticDomains(leftDomain, rightDomain);

  if (combined !== "mixed") return false;

  const opName = opText === "+" ? "add" : opText === "-" ? "sub" : "mul";
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `\`${opText}\` mixes a CEL \`int\`-typed operand (\`int()\`/\`uint()\`) with a \`double\`-typed operand. CEL has no \`${opName}_int64_double\` overload — this would produce a runtime "no such overload" error. To keep int domain: wrap the other operand in \`int(…)\`. To stay in double domain: remove the \`int()\`/\`uint()\` wrapper.`,
      node.operatorToken,
    ),
  );
  return true;
}

export function validateBinaryPlus(node: ts.BinaryExpression, ctx: EmitContext): boolean {
  // Generic operands must be judged by their constraints, because CEL brand
  // safety is about every possible runtime value of the type parameter.
  const leftType = typeWithBaseConstraint(ctx.checker, ctx.checker.getTypeAtLocation(node.left));
  const rightType = typeWithBaseConstraint(ctx.checker, ctx.checker.getTypeAtLocation(node.right));
  if (isAllowedBrandedPlus(leftType, rightType)) return true;

  // G3: reject mixed int-typed + non-integer-double arithmetic. CEL has no
  // `add_int64_double` overload, so emitting int(…) + double_field would
  // produce a CEL runtime "no such overload" error, violating P1.
  // Opaque (`any`/`unknown`) operands pass through as best-effort.
  if (rejectMixedIntDoubleBinaryOp(node, "+", ctx)) return false;

  if (
    typeHasAnyBrandedCelType(ctx.checker, leftType) ||
    typeHasAnyBrandedCelType(ctx.checker, rightType)
  ) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Binary `+` with CEL branded values is only supported for documented CEL arithmetic: `Timestamp + Duration`, `Duration + Duration`, and `Bytes + Bytes`. Other combinations rely on JavaScript string coercion that CEL cannot preserve.",
        node.operatorToken,
      ),
    );
    return false;
  }

  const leftCanBeString = typeCanBeKnownStringSemanticsType(
    ctx.checker,
    leftType,
    new Set(),
  );
  const rightCanBeString = typeCanBeKnownStringSemanticsType(
    ctx.checker,
    rightType,
    new Set(),
  );
  if (!leftCanBeString && !rightCanBeString) {
    if (
      typeHasNumericOperatorSemanticsType(ctx.checker, leftType, new Set()) &&
      typeHasNumericOperatorSemanticsType(ctx.checker, rightType, new Set())
    ) {
      return true;
    }
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Binary `+` requires both operands to be statically numeric or both operands to be statically string in celscript. JavaScript numeric coercion is not preserved by CEL arithmetic operators.",
        node.operatorToken,
      ),
    );
    return false;
  }

  if (
    typeHasKnownStringSemanticsType(ctx.checker, leftType, new Set()) &&
    typeHasKnownStringSemanticsType(ctx.checker, rightType, new Set())
  ) {
    return true;
  }

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "Binary `+` involving a string must have statically string operands on both sides. JavaScript coerces non-string values to strings, but CEL `+` does not.",
      node.operatorToken,
    ),
  );
  return false;
}

export function validateBinaryNumericOperator(node: ts.BinaryExpression, ctx: EmitContext): boolean {
  // JS applies ToNumber for `-`, `*`, `/`, and `%`; CEL does not. Preserve
  // the opaque/untyped fallback, but once the checker proves a non-numeric
  // branch exists we reject rather than emit CEL that will fail or diverge.
  const leftType = typeWithBaseConstraint(ctx.checker, ctx.checker.getTypeAtLocation(node.left));
  const rightType = typeWithBaseConstraint(ctx.checker, ctx.checker.getTypeAtLocation(node.right));
  if (
    node.operatorToken.kind === ts.SyntaxKind.MinusToken &&
    isAllowedBrandedMinus(leftType, rightType)
  ) {
    return true;
  }
  if (
    typeHasAnyBrandedCelType(ctx.checker, leftType) ||
    typeHasAnyBrandedCelType(ctx.checker, rightType)
  ) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Binary numeric operators with CEL branded values are only supported for documented CEL arithmetic: `Timestamp - Timestamp`, `Timestamp - Duration`, and `Duration - Duration`. Other combinations rely on JavaScript coercion that CEL cannot preserve.",
        node.operatorToken,
      ),
    );
    return false;
  }

  // G3: reject mixed int-typed + non-integer-double for `-` and `*`.
  // `/` is real division (stays double-domain regardless of operands) so it
  // is intentionally excluded. Opaque (`any`/`unknown`) operands pass through.
  if (
    node.operatorToken.kind !== ts.SyntaxKind.SlashToken &&
    rejectMixedIntDoubleBinaryOp(node, node.operatorToken.getText(), ctx)
  ) {
    return false;
  }
  if (
    typeHasNumericOperatorSemanticsType(ctx.checker, leftType, new Set()) &&
    typeHasNumericOperatorSemanticsType(ctx.checker, rightType, new Set())
  ) {
    return true;
  }
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `Binary \`${node.operatorToken.getText()}\` requires statically numeric operands in celscript. JavaScript numeric coercion is not preserved by CEL arithmetic operators.`,
      node.operatorToken,
    ),
  );
  return false;
}

export function validateStaticBitwiseBinaryOperands(
  node: ts.BinaryExpression,
  ctx: EmitContext,
  kind: "operand" | "left-shift" | "right-shift",
): boolean {
  if (!validateStaticBitwiseIntegerOperand(node.left, ctx, "operand")) return false;
  if (
    !validateStaticBitwiseIntegerOperand(
      node.right,
      ctx,
      kind === "operand" ? "operand" : "shift-count",
    )
  ) {
    return false;
  }
  if (kind === "left-shift") return validateStaticLeftShiftResult(node, ctx);
  if (kind === "right-shift") return validateStaticRightShiftSign(node, ctx);
  return true;
}

// JavaScript bitwise operators first coerce through ToInt32, and shift counts
// additionally mask to the low five bits. CEL's math bit functions operate on
// the integer values they receive. When the lossy JS coercion is visible from a
// static literal, reject instead of emitting CEL that would parse but evaluate
// differently.
export function validateStaticBitwiseIntegerOperand(
  expr: ts.Expression,
  ctx: EmitContext,
  role: BitwiseOperandRole,
): boolean {
  const value = staticNumericLiteralValue(expr);
  if (value === null) return true;

  const valid =
    role === "shift-count"
      ? Number.isInteger(value) && value >= 0 && value <= MAX_JS_SHIFT_COUNT
      : Number.isInteger(value) && value >= INT32_MIN && value <= INT32_MAX;

  if (valid) return true;

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      role === "shift-count"
        ? "Static bitwise shift counts must be integers from 0 to 31. JavaScript masks shift counts through 32-bit coercion, while CEL math bit shifts use the count directly."
        : "Static bitwise operands must be 32-bit integers. JavaScript bitwise operators coerce numbers through signed 32-bit integers, while CEL math bit functions use the integer value directly.",
      expr,
    ),
  );
  return false;
}

export function validateStaticLeftShiftResult(
  node: ts.BinaryExpression,
  ctx: EmitContext,
): boolean {
  const left = staticNumericLiteralValue(node.left);
  const right = staticNumericLiteralValue(node.right);
  if (left === null || right === null) return true;

  const shifted = left * 2 ** right;
  if (shifted >= INT32_MIN && shifted <= INT32_MAX) return true;

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "Static left shifts must keep their result within signed 32-bit range. JavaScript wraps overflowing left shifts through Int32, while CEL math.bitShiftLeft uses the integer value directly.",
      node,
    ),
  );
  return false;
}

export function validateStaticRightShiftSign(
  node: ts.BinaryExpression,
  ctx: EmitContext,
): boolean {
  const left = staticNumericLiteralValue(node.left);
  if (left === null || left >= 0) return true;

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "Static right-shift operands must be non-negative. JavaScript `>>` sign-extends signed 32-bit values, while CEL math.bitShiftRight shifts through an unsigned representation.",
      node.left,
    ),
  );
  return false;
}

export function validateRelationalComparison(node: ts.BinaryExpression, ctx: EmitContext): boolean {
  const leftFamilies = relationalFamiliesForExpression(node.left, ctx);
  const rightFamilies = relationalFamiliesForExpression(node.right, ctx);
  if (leftFamilies.kind === "opaque" || rightFamilies.kind === "opaque") return true;
  if (
    leftFamilies.kind === "orderable" &&
    rightFamilies.kind === "orderable" &&
    leftFamilies.families.size === 1 &&
    rightFamilies.families.size === 1
  ) {
    const [leftFamily] = leftFamilies.families;
    // `families.size === 1` guarantees `leftFamily` is present; the
    // `!== undefined` guard narrows the set-destructure type for the checker.
    if (
      leftFamily !== undefined &&
      leftFamily !== "boolean" &&
      rightFamilies.families.has(leftFamily)
    ) {
      // JavaScript orders strings by UTF-16 code unit, while CEL's string
      // comparison (Go `strings.Compare`) is byte-wise UTF-8 — i.e. Unicode
      // code-point order. The two diverge for supplementary-plane characters
      // (code points > U+FFFF): JS sorts their lead surrogate (0xD800–0xDBFF)
      // *below* BMP characters in U+E000–U+FFFF, while CEL sorts the whole
      // code point *above* them. So `"\u{10000}" < ""` is `true` in JS
      // but `false` in CEL. Reject statically-string relational comparison —
      // same root cause as the `.length` and `.trim()` rejections. Branded
      // Timestamp / Duration families have native CEL orderings and are
      // unaffected; opaque operands keep the untyped fallback above.
      if (leftFamily === "string") {
        const leftDomain = stringDomainOf(ctx.checker, node.left, ctx);
        const rightDomain = stringDomainOf(ctx.checker, node.right, ctx);
        const enabler = chooseEnabler(STRING_RELATIONAL, {
          domainOk: leftDomain !== undefined && rightDomain !== undefined,
          packs: ctx.enabledPacks,
        });
        // Relational ordering is intentionally domain-assertion-only by prior design
        // decision. A future `strings16.compare` pack capability could lift this; that
        // is explicitly out of scope for Phase 3b. No pack enabler is appended to
        // STRING_RELATIONAL, so withPackEnablers is not called here.
        if (
          enabler?.kind === "domain-assertion" &&
          leftDomain !== undefined &&
          rightDomain !== undefined
        ) {
          recordStringDomainPrecondition(ctx, leftDomain);
          recordStringDomainPrecondition(ctx, rightDomain);
          return true; // downstream emits the relational operator
        }
        ctx.diagnostics.push(
          packRequiredDiagnostic(
            `Relational \`${node.operatorToken.getText()}\` on strings (UTF-16 vs code-point ordering)`,
            [...STRING_DOMAIN_EXITS, ...packExitsFor(STRING_RELATIONAL.id, ctx.enabledPacks)],
            { start: node.operatorToken.getStart(), end: node.operatorToken.getEnd() },
          ),
        );
        return false;
      }
      return true;
    }
  }
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `Relational operator \`${node.operatorToken.getText()}\` requires operands from the same CEL-orderable family. JavaScript may coerce mixed operands before comparing, but CEL will not.`,
      node.operatorToken,
    ),
  );
  return false;
}

/**
 * Detect `typeof X === "T"` / `typeof X !== "T"` and the reversed forms
 * `"T" === typeof X`. Returns the operand and the tag string when the
 * pattern matches, else null.
 */
export function matchTypeOfEquality(
  node: ts.BinaryExpression
): { readonly operand: ts.Expression; readonly tag: string } | null {
  const left = unwrapParens(node.left);
  const right = unwrapParens(node.right);
  if (ts.isTypeOfExpression(left) && ts.isStringLiteralLike(right)) {
    return { operand: left.expression, tag: right.text };
  }
  if (ts.isTypeOfExpression(right) && ts.isStringLiteralLike(left)) {
    return { operand: right.expression, tag: left.text };
  }
  return null;
}

export function isOptionalChainNullStrictComparison(node: ts.BinaryExpression): boolean {
  const left = unwrapTypeOnlySyntax(node.left);
  const right = unwrapTypeOnlySyntax(node.right);
  return (
    (isNullLiteralExpression(left) && isOptionalChainResultExpression(right)) ||
    (isOptionalChainResultExpression(left) && isNullLiteralExpression(right))
  );
}

/**
 * JS `typeof` tag → CEL type-check expression. Returns the CEL source for
 * the comparison (including `==` / `!=`), or `null` when the tag has no
 * faithful CEL equivalent (caller falls through to the disjoint-types
 * check or the default emission).
 *
 * Special case for `"number"`: CEL distinguishes `int` and `double` while
 * JS lumps both under `typeof === "number"`. We emit a disjunction so
 * either CEL numeric type counts as "number" for the JS reader.
 */
export function emitTypeOfCheck(
  m: { readonly operand: ts.Expression; readonly tag: string },
  isStrictEq: boolean,
  node: ts.BinaryExpression,
  ctx: EmitContext
): Fragment | null {
  const operandCel = emit(m.operand, ctx);
  const op = isStrictEq ? "==" : "!=";
  switch (m.tag) {
    case "string":
      return wrap(
        compose("type(", operandCel, `) ${op} string`),
        locOf(node),
      );
    case "boolean":
      return wrap(
        compose("type(", operandCel, `) ${op} bool`),
        locOf(node),
      );
    case "number":
      // JS `typeof === "number"` matches both ints and doubles; CEL's
      // `type()` returns the specific subtype. Union check preserves
      // both semantics.
      return isStrictEq
        ? wrap(
            compose(
              "(type(",
              operandCel,
              ") == int || type(",
              operandCel,
              ") == double)",
            ),
            locOf(node),
          )
        : wrap(
            compose(
              "(type(",
              operandCel,
              ") != int && type(",
              operandCel,
              ") != double)",
            ),
            locOf(node),
          );
    case "object":
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`typeof x === \"object\"` is ambiguous in CEL (matches list, map, *and* null). Test against the value directly (e.g. `x == null`, `type(x) == list`) instead.",
          m.operand
        )
      );
      return EMPTY_FRAGMENT;
    case "undefined":
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`typeof x === \"undefined\"` has no CEL analogue — CEL only models `null`. Use `x == null` instead.",
          m.operand
        )
      );
      return EMPTY_FRAGMENT;
    case "function":
    case "symbol":
    case "bigint":
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `\`typeof x === "${m.tag}"\` has no CEL analogue — values of this kind don't exist in CEL.`,
          m.operand
        )
      );
      return EMPTY_FRAGMENT;
    default:
      // Unknown tag — fall through to the default equality path. TS's own
      // type checker already narrows `typeof x` to the union of the seven
      // primitive tags, so an unknown string is itself a type error.
      return null;
  }
}
