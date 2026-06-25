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
import { PACK_REGISTRY } from "../packs/registry.js";
import { chooseEnabler, packRequiredDiagnostic } from "../packs/dispatch.js";
import {
  STRING_ASCII_CASE,
  STRING_ASCII_EXITS,
  STRING_ASCII_TRIM,
  STRING_DOMAIN_EXITS,
  STRING_INDEX_QUERY,
  STRING_INDEXED_OP,
  packExitsFor,
  withPackEnablers,
} from "../packs/string-capabilities.js";
import { ARRAY_MACRO_MAP, isWhitelistedBuiltin } from "../builtins.js";
import {
  DURATION_ACCESSOR_MAP,
  OBJECT_KEYS_RECEIVER_METHODS,
  TIMESTAMP_ACCESSOR_MAP,
  isAssignableToString,
  isBrandedType,
  typeAllowsBooleanConditionType,
  typeHasKnownListSemantics,
  unwrapParens,
} from "../recognizers.js";
import type {
  EmitContext,
} from "./types.js";
import {
  DOUBLE_OPERAND_MATH_METHODS,
  MATH_METHOD_MAP,
  STRING_INDEX_QUERY_METHODS,
  STRING_INT_INDEX_METHODS,
  STRING_METHOD_MAP,
  TYPE_CAST_MAP,
  isBrandedConstructorName,
} from "./constants.js";
import {
  diag,
  locOf,
  objectKeysArgument,
  staticNumericLiteralValue,
  unwrapTransparentExpression,
  validateCelBindingName,
} from "./utils.js";
import {
  concatReceiverKind,
  emitConcatArgument,
  emitToStringFragment,
  hasStaticallyReversedStringBounds,
  rejectStaticStringLiteralOutOfRangeBounds,
  validateOneStringArgumentBuiltin,
  validateStringIndexArgument,
  validateStringMethodBounds,
} from "./string-methods.js";
import {
  emitDoubleMathOperand,
  emitMathArgument,
  emitMathRoundCall,
  isStaticallyIntegerOperand,
  producesIntegerValue,
  validateJsStyleCast,
  validateMathCall,
} from "./math-numeric.js";
import {
  isIntOrUintCallExpr,
  recordStringDomainPrecondition,
  stringDomainOf,
  typeHasKnownNumberCastSemantics,
  typeHasKnownStringCastSemantics,
  typeHasListMethodSemantics,
  typeHasObjectIdentityBranch,
  typeHasStringMethodSemantics,
  typeHasStringValueSemantics,
} from "./type-semantics.js";
import {
  emit,
  interleaveJoin,
  joinArgs,
} from "./emit.js";
import {
  emitIIFE,
  validateObjectKeysReceiver,
} from "./control-flow.js";
import { lowerBlock } from "./blocks-destructuring.js";
import {
  isFromCelscriptCore,
  tryInlineCelFnCall,
} from "./celfn-inlining.js";
import {
  emitBrandedConstructor,
} from "./branded-constructors.js";

export function macroRequiresBooleanPredicate(method: string): boolean {
  return method === "some" || method === "every" || method === "filter";
}

export function validateArrowCallbackBooleanPredicate(
  method: string,
  callback: ts.ArrowFunction,
  ctx: EmitContext,
): boolean {
  const signature = ctx.checker.getSignatureFromDeclaration(callback);
  if (!signature) return true;
  const returnType = ctx.checker.getReturnTypeOfSignature(signature);
  if (typeAllowsBooleanConditionType(ctx.checker, returnType, new Set())) {
    return true;
  }

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `\`.${method}()\` callback results must be statically boolean in celscript. JavaScript truthiness in predicate callbacks has no CEL equivalent.`,
      callback.body,
    ),
  );
  return false;
}

export function emitCall(node: ts.CallExpression, ctx: EmitContext): Fragment {
  // Tier 3 IIFE lift: `((x, y) => body)(a, b)` → `cel.bind(x, a, cel.bind(y, b, body))`.
  // Pattern detection: a CallExpression whose callee (after stripping any
  // surrounding parens) is an ArrowFunction.
  const callee = unwrapParens(node.expression);
  if (ts.isArrowFunction(callee)) {
    return emitIIFE(callee, node, ctx);
  }

  if (ts.isPropertyAccessExpression(node.expression)) {
    const method = node.expression.name.text;
    // `Object.keys(m).<method>(…)` — rewrite supported order-insensitive
    // idioms from `Object.keys(m)` to `m`. CEL map macros can test keys
    // with `.exists` / `.all`, and `v in m` checks key membership, but
    // list-producing `.filter` / `.map` are rejected because map-key order
    // is not stable enough to preserve JavaScript's ordered key array.
    const objectKeysTarget = objectKeysArgument(node.expression.expression);
    if (objectKeysTarget && !OBJECT_KEYS_RECEIVER_METHODS.has(method)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.NON_WHITELISTED_CALL,
          `\`Object.keys(m).${method}()\` isn't supported. CEL map-key iteration has no stable order for list-producing operations, so celscript only supports order-insensitive Object.keys idioms: \`.length\`, \`.some(p)\`, \`.every(p)\`, or \`.includes(k)\`.`,
          node
        )
      );
      return EMPTY_FRAGMENT;
    }
    if (
      objectKeysTarget &&
      OBJECT_KEYS_RECEIVER_METHODS.has(method) &&
      !validateObjectKeysReceiver(objectKeysTarget, node, ctx)
    ) {
      return EMPTY_FRAGMENT;
    }
    const target = objectKeysTarget ?? node.expression.expression;

    // `Math.X(...)` → `math.<MATH_METHOD_MAP[X]>(...)` (CEL math extension).
    if (ts.isIdentifier(target) && target.text === "Math") {
      if (method === "round") {
        if (!validateMathCall(method, node, ctx)) {
          return EMPTY_FRAGMENT;
        }
        return emitMathRoundCall(node, ctx);
      }
      const celName = MATH_METHOD_MAP[method];
      if (!celName) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.NON_WHITELISTED_CALL,
            `\`Math.${method}()\` isn't mapped to a CEL function. Supported: ${Object.keys(
              { ...MATH_METHOD_MAP, round: "round" }
            )
              .map((k) => `Math.${k}`)
              .join(", ")}.`,
            node
          )
        );
        return EMPTY_FRAGMENT;
      }
      if (!validateMathCall(method, node, ctx)) {
        return EMPTY_FRAGMENT;
      }
      // cel-go declares floor/ceil/trunc only for double operands. The
      // TypeScript `number` surface can represent CEL int or double inputs,
      // so cast here to keep the emitted expression valid for both. For
      // min/max, emitMathArgument handles the static `-0` carve-out.
      const args = joinArgs(
        node.arguments.map((a) =>
          DOUBLE_OPERAND_MATH_METHODS.has(method)
            ? emitDoubleMathOperand(a, ctx)
            : emitMathArgument(method, a, ctx),
        ),
      );
      return wrap(compose(`math.${celName}(`, args, ")"), locOf(node));
    }

    // `.slice(start, end?)` — JS slice with non-negative indices is
    // semantically identical to `.substring(start, end?)`, which IS in the
    // CEL strings extension. Reject literal negative indices (the property
    // CEL can't carry) and rewrite the rest.
    if (method === "slice") {
      if (!typeHasStringMethodSemantics(ctx.checker, target)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD,
            "`.slice()` is only supported on string receivers. Array slicing has no portable CEL primitive; use a CEL-supported predicate or map/filter shape instead.",
            node.expression.name,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      {
        // Domain gate: `.slice()` is UTF-16-indexed in JS but code-point-indexed
        // in CEL — value-equivalent only under a BMP/ASCII domain assertion.
        const sliceDomain = stringDomainOf(ctx.checker, target, ctx);
        const sliceEnabler = chooseEnabler(STRING_INDEXED_OP, {
          domainOk: sliceDomain !== undefined,
          packs: ctx.enabledPacks,
        });
        // `.slice()` is slice-returning and cannot be pack-enabled. JS
        // `slice`/`substring`/`charAt` can cut between a surrogate pair and return
        // a lone-surrogate string (e.g. `"a👋b".slice(0,2)` → `"a\uD83D"`). Lone
        // surrogates have no valid CEL string representation, so no pack host fn can
        // be value-equivalent to JS on such inputs — a permanent domain-only wall.
        // `indexOf`/`lastIndexOf` (return an int, always representable) are wired to
        // the pack via `STRING_INDEX_QUERY`; this site is intentionally not.
        // See plan §"The P1 constraint" and string-capabilities.ts STRING_INDEXED_OP.
        if (!(sliceEnabler?.kind === "domain-assertion" && sliceDomain !== undefined)) {
          ctx.diagnostics.push(
            packRequiredDiagnostic(
              `\`.slice()\` on arbitrary text (UTF-16 indexing diverges from CEL code points)`,
              [...STRING_DOMAIN_EXITS, ...packExitsFor(STRING_INDEXED_OP.id, ctx.enabledPacks)],
              { start: node.expression.name.getStart(), end: node.expression.name.getEnd() },
            ),
          );
          return EMPTY_FRAGMENT;
        }
        recordStringDomainPrecondition(ctx, sliceDomain);
      }
      if (node.arguments.length === 0) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.slice()` without a start index isn't supported. JavaScript defaults the start to 0, but CEL requires explicit substring bounds; write `.slice(0)`.",
            node,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      if (node.arguments.length > 2) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.slice()` takes one or two arguments in celscript. JavaScript ignores extra arguments, but CEL would not preserve that call shape.",
            node,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      for (const arg of node.arguments) {
        if (!validateStringIndexArgument("slice", arg, ctx)) {
          return EMPTY_FRAGMENT;
        }
      }
      if (hasStaticallyReversedStringBounds(node.arguments)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.slice(start, end)` with a statically known `start > end` isn't supported. JavaScript returns an empty string, but CEL substring requires ordered bounds; write the intended expression explicitly.",
            node,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      if (rejectStaticStringLiteralOutOfRangeBounds("slice", node, target, ctx)) {
        return EMPTY_FRAGMENT;
      }
      const targetCel = emit(target, ctx);
      // Strip transparent wrappers from int()-wrapped slice args so that
      // `(int(ctx.n) as number)` emits `int(math.round(n))` not `(int(math.round(n)))`.
      const args = joinArgs(
        node.arguments.map((a) =>
          isIntOrUintCallExpr(a) ? emit(unwrapTransparentExpression(a), ctx) : emit(a, ctx),
        ),
      );
      return wrap(
        compose(targetCel, ".substring(", args, ")"),
        locOf(node),
      );
    }

    // `.substr(start, length)` — deprecated in JS and not in CEL.
    if (method === "substr") {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`.substr()` is deprecated in JavaScript and not supported. Use `.substring(start, end)` — note the second argument is an end *index*, not a length.",
          node
        )
      );
      return EMPTY_FRAGMENT;
    }

    // `Object.assign` — rejected wholesale. The signature is
    // `Object.assign(target, …sources)` and the operation's defining property
    // is "mutate target and return it". CEL has no mutation primitive, so
    // accepting any form (even `Object.assign({}, a, b)` with a throwaway
    // target) would silently strip the keyword's identity (P4). The form
    // whose identity survives is object spread `{...a, ...b}`.
    if (ts.isIdentifier(target) && target.text === "Object") {
      if (method === "assign") {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`Object.assign()` mutates its first argument — that property has no equivalent in CEL. Use object spread instead: `{ ...a, ...b }` creates a new merged map without mutation.",
            node
          )
        );
        return EMPTY_FRAGMENT;
      }
      if (method === "keys") {
        // `Object.keys(m)` in isolation returns a list of map keys; CEL
        // doesn't have a primitive for "keys of a map as an ordered list,"
        // so the bare call has no faithful lowering. The supported idioms
        // (`.length`, `.some`/`.every`, `.includes`) are order-insensitive
        // and get rewritten ahead of this point in emit() / emitCall().
        // List-producing `.filter` / `.map` are intentionally rejected
        // because CEL map-key iteration order is not stable.
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.NON_WHITELISTED_CALL,
            "`Object.keys(m)` standalone has no CEL primitive — CEL doesn't model JavaScript's ordered list of object keys separately from the map. Use one of the supported order-insensitive idioms: `Object.keys(m).length` → `size(m)`, `.some(p)` → `m.exists(k, p)`, `.every(p)` → `m.all(k, p)`, or `.includes(k)` → `k in m`.",
            node
          )
        );
        return EMPTY_FRAGMENT;
      }
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.NON_WHITELISTED_CALL,
          `\`Object.${method}()\` isn't supported.`,
          node
        )
      );
      return EMPTY_FRAGMENT;
    }

    // `Array.isArray(x)` → `type(x) == list` (CEL's type-of check).
    if (ts.isIdentifier(target) && target.text === "Array") {
      if (method === "isArray") {
        if (node.arguments.length !== 1) {
          ctx.diagnostics.push(
            diag(
              DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
              "`Array.isArray()` takes exactly one argument.",
              node
            )
          );
          return EMPTY_FRAGMENT;
        }
        const [arg] = node.arguments;
        if (!arg) return EMPTY_FRAGMENT;
        return wrap(
          compose("type(", emit(arg, ctx), ") == list"),
          locOf(node),
        );
      }
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.NON_WHITELISTED_CALL,
          `\`Array.${method}()\` isn't supported. Only \`Array.isArray(x)\` is recognized.`,
          node
        )
      );
      return EMPTY_FRAGMENT;
    }

    // `concat` has two JS families with different coercion/flattening rules.
    // CEL has separate string `+` and list `+`, so the receiver and every
    // argument must be classified before we can preserve JavaScript behavior.
    if (method === "concat") {
      const receiverKind = concatReceiverKind(ctx.checker, target);
      if (receiverKind === null) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.concat()` requires a statically string or list receiver in celscript. `any` and `unknown` receivers are rejected because CEL needs different lowerings for string concatenation and list concatenation.",
            node.expression.name,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      if (node.arguments.length === 0) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.concat()` with no arguments is a no-op; drop the call.",
            node
          )
        );
        return EMPTY_FRAGMENT;
      }
      const parts: Fragment[] = [emit(target, ctx)];
      for (const arg of node.arguments) {
        const argFragment = emitConcatArgument(receiverKind, arg, ctx);
        if (argFragment === null) return EMPTY_FRAGMENT;
        parts.push(argFragment);
      }
      const joined = interleaveJoin(parts, " + ");
      return wrap(joined, locOf(node));
    }

    // `.includes(val)` — JS overloads this method across `Array` and `String`,
    // but CEL splits the operation into two distinct primitives:
    //   - list membership: `val in arr`
    //   - substring search: `s.contains(sub)` (strings extension)
    //
    // When the type checker knows the receiver is a `string`, emit the
    // substring form. Otherwise (array, or untyped/`any`) fall through to the
    // membership form — which is the syntactic default and what bare CEL
    // would expect for arrays.
    if (method === "includes") {
      if (node.arguments.length === 0) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.includes()` must be called with exactly one argument.",
            node
          )
        );
        return EMPTY_FRAGMENT;
      }
      if (node.arguments.length > 1) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.includes()` takes exactly one value argument in celscript. JavaScript's optional `fromIndex` / position argument has no CEL equivalent.",
            node
          )
        );
        return EMPTY_FRAGMENT;
      }
      const [val] = node.arguments;
      if (!val) return EMPTY_FRAGMENT;
      if (ts.isArrowFunction(val)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.includes()` takes a value, not a callback. Use `.some(x => …)` for predicate membership.",
            val
          )
        );
        return EMPTY_FRAGMENT;
      }
      if (objectKeysTarget && !typeHasStringValueSemantics(ctx.checker, val)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`Object.keys(m).includes(k)` requires `k` to be statically string-typed or opaque. JavaScript's `Object.keys()` returns string keys, but CEL map membership tests the key value without string coercion.",
            val,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      const receiverType = ctx.checker.getTypeAtLocation(target);
      if (isAssignableToString(receiverType)) {
        // JavaScript `String.prototype.includes` performs `ToString` on the
        // search value, while CEL strings `.contains()` requires an actual
        // string argument. Keep opaque values for the untyped path, but reject
        // statically known non-strings before emitting non-equivalent CEL.
        if (!typeHasStringValueSemantics(ctx.checker, val)) {
          ctx.diagnostics.push(
            diag(
              DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
              "`.includes()` on a string receiver requires a statically string-typed or opaque string search argument. JavaScript would coerce non-string search values, but CEL `.contains()` would not preserve that result.",
              val,
            ),
          );
          return EMPTY_FRAGMENT;
        }
        return wrap(
          compose(emit(target, ctx), ".contains(", emit(val, ctx), ")"),
          locOf(node),
        );
      }
      if (!objectKeysTarget && !typeHasListMethodSemantics(ctx.checker, target)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD,
            "`.includes()` is only supported on string or array receivers. Use `key in obj` or `Object.keys(obj).includes(key)` for object key membership.",
            node.expression.name,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      // Array `.includes(value)` lowers to `value in arr`, which CEL evaluates
      // by structural equality on each list element. JavaScript's
      // `Array.prototype.includes` uses SameValueZero, which on object,
      // array, tuple, or map values is reference identity. The two diverge
      // for any distinct reference — `[[1,2]].includes([1,2])` is `false` in
      // JS but `true` in CEL after lowering. Reject when the value has a
      // statically possible object/array/tuple/map branch so the divergence
      // surfaces at compile time; authors should compare primitive
      // projections (e.g. an `id` field) or use
      // `.some(x => x.id === value.id)`.
      //
      // Only fire when the receiver has *known* list semantics (typed
      // arrays/tuples/lists, not opaque `any` / `unknown`). For opaque
      // receivers we cannot prove the receiver is array-shaped at all, so
      // the existing untyped fallback continues to lower unchanged — same
      // contract as the rest of the .includes() pipeline.
      if (
        !objectKeysTarget &&
        typeHasKnownListSemantics(ctx.checker, target)
      ) {
        const valueType = ctx.checker.getTypeAtLocation(val);
        if (typeHasObjectIdentityBranch(ctx.checker, valueType, new Set())) {
          ctx.diagnostics.push(
            diag(
              DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
              "`.includes(value)` on an array where `value` is an object, array, tuple, or map compares reference identity in JavaScript but structural value in CEL. The TypeScript source and the compiled CEL would evaluate to different values whenever a structurally equal element exists at a distinct reference. Use `.some(x => x.id === value.id)` over a primitive projection, or compare specific primitive fields instead.",
              val,
              DIVERGENCE_DOCS.referenceEquality,
            ),
          );
          return EMPTY_FRAGMENT;
        }
      }
      // Parenthesize: `.includes()` rewrites a CALL (atomic in TS
      // precedence) into a binary `in`, so without parens the grouping
      // changes under tighter-binding parents — `!x.includes(a)` would
      // emit `!a in x`, which CEL parses as `(!a) in x` and errors at
      // runtime. (The TS `in` operator path needs no parens because TS
      // source precedence already forces them.)
      return wrap(
        compose("(", emit(val, ctx), " in ", emit(target, ctx), ")"),
        locOf(node),
      );
    }

    const macro = (ARRAY_MACRO_MAP as Record<string, string | undefined>)[method];
    if (macro !== undefined) {
      // JavaScript array methods accept an optional `thisArg`, but CEL macros
      // bind only the element/key and callback body. Reject extra method
      // arguments before lowering so we never pretend the `this` binding exists.
      if (node.arguments.length > 1) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `\`.${method}()\` takes exactly one arrow-function callback in celscript. JavaScript's optional \`thisArg\` has no CEL equivalent.`,
            node
          )
        );
        return EMPTY_FRAGMENT;
      }
      if (!objectKeysTarget && !typeHasListMethodSemantics(ctx.checker, target)) {
        const mapKeyHint =
          method === "some" || method === "every"
            ? ` Use \`Object.keys(obj).${method}(...)\` for order-insensitive map-key iteration.`
            : " `Object.keys(obj).filter(...)` and `.map(...)` are not supported for map-key iteration because CEL map-key order is not stable for list-valued outputs.";
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD,
            `\`.${method}()\` is only supported on array receivers.${mapKeyHint}`,
            node.expression.name,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      const [callback] = node.arguments;
      if (!callback || !ts.isArrowFunction(callback)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `\`.${method}()\` requires an arrow-function callback.`,
            node
          )
        );
        return EMPTY_FRAGMENT;
      }
      if (callback.parameters.length !== 1) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `\`.${method}()\` callback must bind exactly one identifier parameter. CEL macros do not expose JavaScript's index or array callback parameters.`,
            callback,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      const [param] = callback.parameters;
      if (!param) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `\`.${method}()\` callback must take a single identifier parameter.`,
            callback
          )
        );
        return EMPTY_FRAGMENT;
      }
      if (
        ts.isObjectBindingPattern(param.name) ||
        ts.isArrayBindingPattern(param.name)
      ) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DESTRUCTURE_IN_MACRO_CALLBACK,
            `\`.${method}()\` callbacks must bind a single name — CEL macros take one identifier. Destructure inside the callback body: \`(x) => { const { … } = x; … }\`.`,
            param.name
          )
        );
        return EMPTY_FRAGMENT;
      }
      if (param.dotDotDotToken || param.initializer) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `\`.${method}()\` callback parameters cannot use rest or default syntax. CEL macros bind exactly one element value.`,
            param,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      if (!ts.isIdentifier(param.name)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `\`.${method}()\` callback must take a single identifier parameter.`,
            callback
          )
        );
        return EMPTY_FRAGMENT;
      }
      const boundName = param.name.text;
      const boundIdent = param.name;
      if (!validateCelBindingName(boundName, "macro callback parameter", boundIdent, ctx)) {
        return EMPTY_FRAGMENT;
      }
      // Emit the receiver before the macro parameter enters scope. A callback
      // parameter may shadow the outer context parameter (`ctx.items.map(ctx => …)`),
      // but that shadowing applies only inside the callback body, not to the
      // receiver expression being iterated.
      const targetCel = emit(target, ctx);
      ctx.boundIdentifiers.add(boundName);
      try {
        if (
          macroRequiresBooleanPredicate(method) &&
          !validateArrowCallbackBooleanPredicate(method, callback, ctx)
        ) {
          return EMPTY_FRAGMENT;
        }
        const inner = ts.isBlock(callback.body)
          ? (lowerBlock(callback.body, ctx) ?? EMPTY_FRAGMENT)
          : emit(callback.body, ctx);
        return wrap(
          compose(
            targetCel,
            `.${macro}(`,
            frag(boundName, locOf(boundIdent)),
            ", ",
            inner,
            ")",
          ),
          locOf(node),
        );
      } finally {
        ctx.boundIdentifiers.delete(boundName);
      }
    }
    // Timestamp / Duration accessor methods (issue #6). The receiver type
    // drives the routing: a `Timestamp` receiver may call any timestamp
    // accessor, a `Duration` receiver may call any duration accessor, and
    // a call to a method that exists on the OTHER brand is rejected so
    // the author hears about it at compile time. Each accessor takes
    // zero arguments and lowers as `<t>.method()`.
    {
      const timestampAccessor = TIMESTAMP_ACCESSOR_MAP[method];
      const durationAccessor = DURATION_ACCESSOR_MAP[method];
      if (timestampAccessor !== undefined || durationAccessor !== undefined) {
        const receiverType = ctx.checker.getTypeAtLocation(target);
        const isTimestamp = isBrandedType(receiverType, "Timestamp");
        const isDuration = isBrandedType(receiverType, "Duration");
        if (isTimestamp || isDuration) {
          const accessor = isTimestamp ? timestampAccessor : durationAccessor;
          if (accessor === undefined) {
            ctx.diagnostics.push(
              diag(
                DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
                `\`.${method}()\` isn't a valid accessor for a \`${isTimestamp ? "Timestamp" : "Duration"}\`. Timestamp accessors: ${Object.keys(TIMESTAMP_ACCESSOR_MAP).join(", ")}. Duration accessors: ${Object.keys(DURATION_ACCESSOR_MAP).join(", ")}.`,
                node,
              ),
            );
            return EMPTY_FRAGMENT;
          }
          if (node.arguments.length !== 0) {
            ctx.diagnostics.push(
              diag(
                DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
                `\`.${method}()\` on a CEL ${isTimestamp ? "Timestamp" : "Duration"} takes no arguments.`,
                node,
              ),
            );
            return EMPTY_FRAGMENT;
          }
          return wrap(compose(emit(target, ctx), `.${accessor}()`), locOf(node));
        }
      }
    }

    if (method === "toLowerCase" || method === "toUpperCase") {
      if (!typeHasStringMethodSemantics(ctx.checker, target)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD,
            `\`.${method}()\` isn't supported in CEL zones: JavaScript applies Unicode case mapping, but CEL only exposes ASCII case conversion. This receiver is also not statically string-like, so celscript cannot model any custom JavaScript method with that name.`,
            node.expression.name,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      // Arity guard: extra arguments are a structural error regardless of domain.
      // Must run before the ASCII domain dispatch so AsciiString callers with
      // spurious locale args (e.g. `toLowerCase("en")`) don't silently lower.
      if (node.arguments.length !== 0) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `\`.${method}()\` takes no arguments in celscript.`,
            node,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      const domain = stringDomainOf(ctx.checker, target, ctx);
      const enabler = chooseEnabler(STRING_ASCII_CASE, {
        ...(domain === "ascii" ? { asciiOk: true } : {}),
        packs: ctx.enabledPacks,
      });
      // Note: case mapping has no `advanced-strings` enabler — Unicode case
      // mapping is deferred to a future Unicode-case pack (spec §90 future work).
      if (enabler?.kind === "domain-assertion" && domain === "ascii") {
        recordStringDomainPrecondition(ctx, domain);
        const celMethod = method === "toLowerCase" ? "lowerAscii" : "upperAscii";
        return wrap(compose(emit(target, ctx), `.${celMethod}()`), locOf(node));
      }
      ctx.diagnostics.push(
        packRequiredDiagnostic(
          `\`.${method}()\` (JS Unicode case mapping; CEL has ASCII-only \`lowerAscii\`/\`upperAscii\`)`,
          STRING_ASCII_EXITS,
          { start: node.expression.name.getStart(), end: node.expression.name.getEnd() },
        ),
      );
      return EMPTY_FRAGMENT;
    }

    // `.trim()` — JavaScript trims the ECMA-262 WhiteSpace + LineTerminator
    // set, which includes U+FEFF (ZWNBSP/BOM) and excludes U+0085 (NEL). The
    // CEL strings extension's `trim()` delegates to Go `strings.TrimSpace` →
    // `unicode.IsSpace`, which excludes U+FEFF and includes U+0085. The two
    // whitespace sets disagree at those boundary code points, so any string
    // that ends with a BOM or starts with a NEL (and similar) would be
    // trimmed differently. Under an ASCII domain assertion the string cannot
    // contain those non-ASCII boundary code points, so JS and CEL trim are
    // value-equivalent. BMP is insufficient: BMP strings can contain NBSP,
    // NEL, and other non-ASCII whitespace where the two sets diverge.
    if (method === "trim") {
      if (!typeHasStringMethodSemantics(ctx.checker, target)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD,
            `\`.trim()\` isn't supported in CEL zones: JavaScript and CEL define different Unicode whitespace sets, so the trim result is not portable. This receiver is also not statically string-like, so celscript cannot model any custom JavaScript method with that name.`,
            node.expression.name,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      // Arity guard: extra arguments are a structural error regardless of domain.
      // Must run before the ASCII domain dispatch so AsciiString callers with
      // spurious arguments (e.g. `trim("x")`) don't silently lower.
      if (node.arguments.length !== 0) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`.trim()` takes no arguments in celscript.",
            node,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      const trimDomain = stringDomainOf(ctx.checker, target, ctx);
      const trimEnabler = chooseEnabler(STRING_ASCII_TRIM, {
        ...(trimDomain === "ascii" ? { asciiOk: true } : {}),
        packs: ctx.enabledPacks,
      });
      // Note: `.trim()` has no `advanced-strings` enabler — Unicode whitespace
      // trimming is deferred to a future Unicode-case pack (spec §90 future work).
      if (trimEnabler?.kind === "domain-assertion" && trimDomain === "ascii") {
        recordStringDomainPrecondition(ctx, trimDomain);
        return wrap(compose(emit(target, ctx), ".trim()"), locOf(node));
      }
      ctx.diagnostics.push(
        packRequiredDiagnostic(
          "`.trim()` (JS and CEL whitespace sets agree only for ASCII content)",
          STRING_ASCII_EXITS,
          { start: node.expression.name.getStart(), end: node.expression.name.getEnd() },
        ),
      );
      return EMPTY_FRAGMENT;
    }

    // String / scalar method calls that map to a CEL method with equivalent
    // semantics. CEL accepts both function and method syntax for these, but
    // the method form reads identically to the JS source.
    const stringMethodCel = STRING_METHOD_MAP[method];
    if (stringMethodCel !== undefined) {
      if (!typeHasStringMethodSemantics(ctx.checker, target)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD,
            `\`.${method}()\` is only supported on string receivers. Other receiver types may have custom JavaScript methods that CEL cannot model.`,
            node.expression.name,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      // Domain gate: index-exposing methods are UTF-16-indexed in JS but
      // code-point-indexed in CEL — value-equivalent only under a BMP/ASCII
      // domain assertion. Boolean methods and split are not in this set.
      if (STRING_INT_INDEX_METHODS.has(method)) {
        const indexedDomain = stringDomainOf(ctx.checker, target, ctx);

        if (STRING_INDEX_QUERY_METHODS.has(method)) {
          // `indexOf` / `lastIndexOf`: return an int index (always a valid CEL int —
          // no lone-surrogate representability issue), so they CAN be pack-enabled.
          // Use STRING_INDEX_QUERY which carries both domain-assertion and pack enablers.
          const indexQueryEnabler = chooseEnabler(
            withPackEnablers(STRING_INDEX_QUERY, ctx.enabledPacks),
            { domainOk: indexedDomain !== undefined, packs: ctx.enabledPacks },
          );
          if (indexQueryEnabler?.kind === "domain-assertion" && indexedDomain !== undefined) {
            // Domain path: base-CEL method form, record the precondition. Falls through
            // to the shared validateStringMethodBounds + arg-emit code below.
            recordStringDomainPrecondition(ctx, indexedDomain);
          } else if (indexQueryEnabler?.kind === "pack") {
            // Pack path: emit function form `strings16.<method>(target, args…)`,
            // mirroring the strings16.length lowering at the .length site.
            // Arg validation (validateStringMethodBounds) and int-coercion still apply —
            // the pack changes indexing semantics, NOT argument typing. Pass
            // indexQueryPackPath=true so the G6 empty-search-plus-offset rejection is
            // suppressed: strings16.* clamp the offset just as JS does (no divergence here).
            if (!validateStringMethodBounds(method, node, target, ctx, true)) {
              return EMPTY_FRAGMENT;
            }
            const argFrags: Fragment[] = [];
            for (const arg of node.arguments) {
              if (ts.isArrowFunction(arg)) {
                ctx.diagnostics.push(
                  diag(
                    DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
                    `\`.${method}()\` takes value arguments, not a callback.`,
                    arg,
                  ),
                );
                return EMPTY_FRAGMENT;
              }
              // Mirror the shared-path int-unwrap gate (~2046): method-gated so
              // only indexOf/lastIndexOf arguments are unwrapped (not search strings).
              const isIntIndexArg =
                STRING_INT_INDEX_METHODS.has(method) && isIntOrUintCallExpr(arg);
              const emitArg = isIntIndexArg ? unwrapTransparentExpression(arg) : arg;
              argFrags.push(emit(emitArg, ctx));
            }
            ctx.usedPacks.add(indexQueryEnabler.packName);
            const celNamespace =
              PACK_REGISTRY.get(indexQueryEnabler.packName)?.celNamespace ??
              indexQueryEnabler.packName;
            const targetCel = emit(target, ctx);
            // Function form: receiver becomes the first argument, matching how
            // strings16.length(s) is emitted rather than s.length().
            return wrap(
              compose(
                celNamespace,
                `.${method}(`,
                joinArgs([targetCel, ...argFrags]),
                ")",
              ),
              locOf(node),
            );
          } else {
            ctx.diagnostics.push(
              packRequiredDiagnostic(
                `\`.${method}()\` on arbitrary text (UTF-16 indexing diverges from CEL code points)`,
                [
                  ...STRING_DOMAIN_EXITS,
                  ...packExitsFor(STRING_INDEX_QUERY.id, ctx.enabledPacks),
                ],
                { start: node.expression.name.getStart(), end: node.expression.name.getEnd() },
              ),
            );
            return EMPTY_FRAGMENT;
          }
        } else {
          // `substring` / `charAt`: slice-returning, cannot be pack-enabled.
          // JS `substring`/`charAt` can produce lone-surrogate strings when the input
          // contains astral characters (e.g. `"a👋b".substring(0,2)` → `"a\uD83D"`).
          // Lone surrogates have no valid CEL string representation, so no pack host fn
          // can be value-equivalent to JS on such inputs — a permanent domain-only wall.
          // `packExitsFor(STRING_INDEXED_OP.id, …)` returns [] because no pack enables
          // this capability, so the diagnostic will not advertise advanced-strings.
          // See STRING_INDEXED_OP in string-capabilities.ts and plan §"The P1 constraint".
          const indexedEnabler = chooseEnabler(STRING_INDEXED_OP, {
            domainOk: indexedDomain !== undefined,
            packs: ctx.enabledPacks,
          });
          if (!(indexedEnabler?.kind === "domain-assertion" && indexedDomain !== undefined)) {
            ctx.diagnostics.push(
              packRequiredDiagnostic(
                `\`.${method}()\` on arbitrary text (UTF-16 indexing diverges from CEL code points)`,
                [...STRING_DOMAIN_EXITS, ...packExitsFor(STRING_INDEXED_OP.id, ctx.enabledPacks)],
                { start: node.expression.name.getStart(), end: node.expression.name.getEnd() },
              ),
            );
            return EMPTY_FRAGMENT;
          }
          recordStringDomainPrecondition(ctx, indexedDomain);
        }
      }
      if (!validateStringMethodBounds(method, node, target, ctx)) {
        return EMPTY_FRAGMENT;
      }
      const argFrags: Fragment[] = [];
      for (const arg of node.arguments) {
        if (ts.isArrowFunction(arg)) {
          ctx.diagnostics.push(
            diag(
              DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
              `\`.${method}()\` takes value arguments, not a callback.`,
              arg
            )
          );
          return EMPTY_FRAGMENT;
        }
        // For string methods whose numeric arguments must be CEL `int`, strip
        // transparent TS-only wrappers (parens, `as`, `satisfies`) around the
        // argument before emitting. Without this, `(int(ctx.n) as number)` emits
        // as `(int(math.round(n)))` — the outer paren is the ParenthesizedExpression
        // wrapping the AsExpression, and emit() preserves parens for precedence.
        // The unwrap here is purely cosmetic/correctness: the underlying int() call
        // is already validated by validateStringIndexArgument.
        const isIntIndexArg =
          STRING_INT_INDEX_METHODS.has(method) && isIntOrUintCallExpr(arg);
        const emitArg = isIntIndexArg ? unwrapTransparentExpression(arg) : arg;
        argFrags.push(emit(emitArg, ctx));
      }
      if (method === "replace") {
        // CEL's two-arg `replace` replaces all occurrences, while JS
        // `String.prototype.replace` with a string pattern replaces only
        // the first. Add CEL's explicit replacement limit to preserve JS.
        argFrags.push(compose("1"));
      }
      const targetCel = emit(target, ctx);
      return wrap(
        compose(targetCel, `.${stringMethodCel}(`, joinArgs(argFrags), ")"),
        locOf(node),
      );
    }

    // Visit the receiver so we surface any nested issues (e.g. a regex literal).
    emit(target, ctx);
    for (const arg of node.arguments) {
      // Arrow callbacks are meaningless outside a macro context — skip them
      // to avoid noisy "unsupported syntax: ArrowFunction" diagnostics.
      if (ts.isArrowFunction(arg)) continue;
      emit(arg, ctx);
    }
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD,
        `Method \`.${method}()\` has no CEL equivalent.`,
        node
      )
    );
    return EMPTY_FRAGMENT;
  }

  if (ts.isIdentifier(node.expression)) {
    const calleeText = node.expression.text;

    // JS-style constructor casts: `String(x)` / `Number(x)` / `Boolean(x)`
    // → CEL `string(x)` / `double(x)` / `bool(x)`.
    const celCast = TYPE_CAST_MAP[calleeText];
    if (celCast !== undefined) {
      if (node.arguments.length !== 1) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `\`${calleeText}()\` must be called with exactly one argument.`,
            node
          )
        );
        return EMPTY_FRAGMENT;
      }
      const arg = node.arguments[0];
      if (!arg) return EMPTY_FRAGMENT;

      // String() needs specialised emission for G4 (null) and G5 (number
      // formatting divergence). Route it through emitToStringFragment which
      // applies the full rule set and emits the appropriate CEL fragment.
      if (calleeText === "String") {
        // int()/uint() calls are always accepted: the callee resolves to `any`
        // in the synthetic ambient (not declared there), so the type gate below
        // would wrongly reject it.  Check expression shape first.
        if (isIntOrUintCallExpr(arg)) {
          const strFrag = emitToStringFragment(arg, node, ctx);
          if (strFrag === null) return EMPTY_FRAGMENT;
          return wrap(strFrag, locOf(node));
        }
        // Static numeric literals are always accepted — we emit the JS
        // String(value) result as a CEL string literal regardless of type.
        if (staticNumericLiteralValue(arg) !== null) {
          const strFrag = emitToStringFragment(arg, node, ctx);
          if (strFrag === null) return EMPTY_FRAGMENT;
          return wrap(strFrag, locOf(node));
        }
        if (!typeHasKnownStringCastSemantics(ctx.checker, arg)) {
          ctx.diagnostics.push(
            diag(
              DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
              `\`String()\` is only supported when the operand type has the same coercion semantics in JavaScript and CEL. Use an explicit CEL cast builtin if you want CEL runtime casting semantics.`,
              node,
            ),
          );
          return EMPTY_FRAGMENT;
        }
        const strFrag = emitToStringFragment(arg, node, ctx);
        if (strFrag === null) return EMPTY_FRAGMENT;
        return wrap(strFrag, locOf(node));
      }

      if (!validateJsStyleCast(calleeText, arg, node, ctx)) {
        return EMPTY_FRAGMENT;
      }
      if (calleeText === "Number" && Object.is(staticNumericLiteralValue(arg), -0)) {
        return wrap(frag("-0.0", locOf(arg)), locOf(node));
      }
      return wrap(compose(`${celCast}(`, emit(arg, ctx), ")"), locOf(node));
    }

    // Branded-type constructors from @mike-north/celscript-core: `timestamp(iso)` /
    // `duration(d)` / `bytes(b)` → CEL `timestamp("...")` / `duration("...")`
    // / `bytes(b"...")`. The callee MUST resolve to the @mike-north/celscript-core
    // export — a locally-named `timestamp` function falls through.
    if (isBrandedConstructorName(calleeText)) {
      const symbol = ctx.checker.getSymbolAtLocation(node.expression);
      if (symbol && isFromCelscriptCore(symbol, ctx.checker)) {
        return emitBrandedConstructor(calleeText, node, ctx);
      }
    }

    if (isWhitelistedBuiltin(calleeText)) {
      if (
        (calleeText === "startsWith" ||
          calleeText === "endsWith" ||
          calleeText === "contains" ||
          calleeText === "matches") &&
        !validateOneStringArgumentBuiltin(calleeText, node, ctx)
      ) {
        return EMPTY_FRAGMENT;
      }

      // `int(x)` / `uint(x)` need special lowering: for a possibly-fractional
      // number arg, insert `math.round` (HALF_UP); string-parse, statically-
      // integer, and opaque args pass through unchanged. `int(<intLiteral>)`
      // collapses to just the literal (e.g. `int(5)` → `5`).
      if ((calleeText === "int" || calleeText === "uint") && node.arguments.length === 1) {
        const arg = node.arguments[0];
        if (arg) {
          // Collapse int(<integerLiteral>) → the literal itself.
          if (
            ts.isNumericLiteral(unwrapParens(arg)) &&
            isStaticallyIntegerOperand(arg) &&
            calleeText === "int"
          ) {
            return emit(arg, ctx); // int(5) → 5
          }
          // String parse, statically-integer, or integer-producing → no rounding.
          // Numeric (possibly fractional) → round HALF_UP via math.round.
          // Opaque/unknown → pass through (best effort; runtime type unknown).
          // Note: typeHasKnownStringCastSemantics returns true for number types
          // (numbers are castable to string), so we detect "string arg" via
          // typeHasStringValueSemantics (the arg IS a string, not just castable).
          const roundsNeeded =
            !producesIntegerValue(arg) &&
            typeHasKnownNumberCastSemantics(ctx.checker, arg) &&
            !typeHasStringValueSemantics(ctx.checker, arg);
          const inner = roundsNeeded
            ? compose("math.round(", emit(arg, ctx), ")")
            : emit(arg, ctx);
          return wrap(
            compose(frag(calleeText, locOf(node.expression)), "(", inner, ")"),
            locOf(node),
          );
        }
      }

      const args = joinArgs(node.arguments.map((a) => emit(a, ctx)));
      return wrap(
        compose(frag(calleeText, locOf(node.expression)), "(", args, ")"),
        locOf(node),
      );
    }

    // A user-defined celFn helper. The callee resolves to a `celFn(...)`-
    // marked declaration somewhere in the program; we inline its body via
    // cel.bind, with the helper's parameters bound to the call-site
    // arguments. See spec/20-lowering.md § celFn inlining.
    const inlined = tryInlineCelFnCall(node, ctx);
    if (inlined !== null) return inlined;
  }

  // Fall through to the non-whitelisted-call rejection. When the callee is
  // an Identifier whose symbol's declaration lives in a *different* user
  // source file, we surface CEL011 (NON_CELFN_HELPER) with a pointer at
  // celFn; same-file or unresolved identifiers fall through to the legacy
  // CEL003 message.
  if (ts.isIdentifier(node.expression)) {
    const symbol = ctx.checker.getSymbolAtLocation(node.expression);
    const currentFileName = node.getSourceFile().fileName;
    if (symbol && symbolHasExternalDeclaration(symbol, currentFileName, ctx.checker)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.NON_CELFN_HELPER,
          `\`${node.expression.text}()\` isn't a celscript helper. To call it from a zone, wrap its definition in \`celFn(...)\` from \`@mike-north/celscript-core\` so the compiler can inline it.`,
          node,
        ),
      );
      return EMPTY_FRAGMENT;
    }
  }

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.NON_WHITELISTED_CALL,
      "Only whitelisted builtins and array-macro callbacks are callable in a CEL zone.",
      node
    )
  );
  return EMPTY_FRAGMENT;
}

/**
 * Check if a symbol has a declaration that lives in a different source file
 * than the current file. Used to distinguish cross-file function calls from
 * same-file ones for the CEL011 (NON_CELFN_HELPER) diagnostic.
 */
function symbolHasExternalDeclaration(
  symbol: ts.Symbol,
  currentFileName: string,
  checker: ts.TypeChecker,
): boolean {
  // Imported symbols have their `declarations` pointing at the local
  // ImportSpecifier — we need to follow the alias to the real value
  // declaration before checking file paths.
  const resolved = (symbol.flags & ts.SymbolFlags.Alias)
    ? checker.getAliasedSymbol(symbol)
    : symbol;
  if (!resolved.declarations) return false;
  return resolved.declarations.some((d) => {
    const fileName = d.getSourceFile().fileName;
    if (fileName === currentFileName) return false;
    // Ambient and lib files are not user-defined helpers — they're
    // type-only declarations the resolver provides. Don't surface
    // NON_CELFN_HELPER for those.
    if (fileName.includes("__celscript_")) return false;
    if (fileName.endsWith(".d.ts")) return false;
    return true;
  });
}
