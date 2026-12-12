import ts from "typescript";
import {
  DIAGNOSTIC_CODES,
  DIVERGENCE_DOCS,
} from "../diagnostics.js";
import type { CelZone } from "../extract.js";
import { isWhitelistedBuiltin } from "../builtins.js";
import {
  type Fragment,
  EMPTY_FRAGMENT,
  buildSourceMap,
  compose,
  frag,
  wrap,
} from "../sourcemap.js";
import { PACK_REGISTRY, resolvePacks } from "../packs/registry.js";
import type { PackEnv, PackRequirement } from "../packs/types.js";
import { chooseEnabler, packRequiredDiagnostic } from "../packs/dispatch.js";
import {
  STRING_DOMAIN_EXITS,
  STRING_LENGTH,
  packExitsFor,
  withPackEnablers,
} from "../packs/string-capabilities.js";
import {
  isAssignableToString,
  isOpaqueType,
  typeHasStringLengthSemantics,
} from "../recognizers.js";
import {
  BoundIdentifierSet,
  type EmitContext,
  type EmitResult,
} from "./types.js";
import {
  concatMember,
  lowerBlock,
} from "./blocks-destructuring.js";
import {
  emitOptionalChain,
  validateConditionalBranches,
  validateElementAccessIndex,
  validateObjectKeysReceiver,
} from "./control-flow.js";
import { optionalField, rejectTopLevelOptional } from "./optional-fields.js";
import { parenthesizeForContext } from "./precedence.js";
import {
  emitArrayLiteral,
  emitObjectLiteral,
} from "./array-object-literals.js";
import {
  INT64_MIN_LITERAL,
  INT64_MIN_LITERAL_MAGNITUDE,
} from "./constants.js";
import {
  contextFieldExample,
  contextParamNameForMessage,
  diag,
  isContextParamReference,
  isCelReservedWord,
  isFullyWrapped,
  isOutermostOptionalChain,
  isValidCelIdentifier,
  locOf,
  normalizeNumericLiteral,
  objectKeysArgument,
  requireCelRepresentableText,
  reserveAuthorBindNames,
  unwrapTransparentExpression,
} from "./utils.js";
import {
  isInterpolableType,
  isNonTextCelBrand,
  recordStringDomainPrecondition,
  stringDomainOf,
  typeHasKnownNumericOperatorSemantics,
  typeHasNumericOperatorSemantics,
  typeHasSizeLength,
} from "./type-semantics.js";
import {
  emitNumericLiteral,
} from "./math-numeric.js";
import {
  emitToStringFragment,
} from "./string-methods.js";
import {
  emitBinary,
  requireBooleanCondition,
  validateStaticBitwiseIntegerOperand,
} from "./binary.js";
import {
  emitCall,
} from "./calls.js";
/** Expand the set of fired packs to its dependency closure and stamp versions. */
function packRequirementsFor(usedPacks: ReadonlySet<string>): PackRequirement[] {
  if (usedPacks.size === 0) return [];
  const resolved = resolvePacks([...usedPacks]);
  // Phase 3b status: `string.index-query` (indexOf/lastIndexOf) is now pack-wired.
  // Remaining intentionally-unwired sites:
  //   - `string.indexed-op` (substring/slice/charAt): slice-returning, cannot be
  //     pack-enabled due to the lone-surrogate representability wall (see plan
  //     §"The P1 constraint" and string-capabilities.ts STRING_INDEXED_OP).
  //   - `string.relational`: intentionally domain-assertion-only by prior design
  //     decision (a future strings16.compare pack capability could lift it; not now).
  // Once truly no site is unreachable, replace the defensive [...usedPacks] fallback
  // with a throw or INTERNAL_UNHANDLED diagnostic. For now leave it as is.
  const names = resolved.ok ? [...resolved.enabled] : [...usedPacks];
  return names
    .map((name) => PACK_REGISTRY.get(name))
    .filter((d): d is NonNullable<typeof d> => d !== undefined)
    .map((d) => ({ name: d.name, version: d.version }));
}


export function emitCel(
  zone: CelZone,
  checker: ts.TypeChecker,
  zoneIndex: number,
  packEnv: PackEnv,
): EmitResult {
  const zoneSourceFile = zone.body.getSourceFile();
  const ctx: EmitContext = {
    contextParamName: zone.contextParam?.name && ts.isIdentifier(zone.contextParam.name)
      ? zone.contextParam.name.text
      : undefined,
    boundIdentifiers: new BoundIdentifierSet(),
    diagnostics: [],
    checker,
    bindCounter: { value: 0 },
    takenBindNames: new Set<string>(),
    sources: new Map([[zoneSourceFile.fileName, zoneSourceFile.text]]),
    enabledPacks: packEnv.enabledPacks,
    // exactOptionalPropertyTypes: only spread the field when it is defined
    // so that an absent packEnv.stringDomain leaves ctx.stringDomain absent too.
    ...(packEnv.stringDomain !== undefined ? { stringDomain: packEnv.stringDomain } : {}),
    usedPacks: new Set<string>(),
    usedPreconditions: [],
  };

  const body = zone.body;
  reserveAuthorBindNames(body, ctx);
  const fragment = ts.isBlock(body)
    ? (lowerBlock(body, ctx) ?? EMPTY_FRAGMENT)
    : emit(body as ts.Expression, ctx);
  const sourceMap = buildSourceMap(fragment, ctx.sources, zoneIndex);
  const requiredPacks = packRequirementsFor(ctx.usedPacks);
  return {
    cel: fragment.cel,
    diagnostics: ctx.diagnostics,
    sourceMap,
    requiredPacks,
    assumedPreconditions: [...ctx.usedPreconditions],
  };
}


export function emit(node: ts.Expression, ctx: EmitContext): Fragment {
  if (ts.isParenthesizedExpression(node)) {
    const inner = emit(node.expression, ctx);
    // Avoid double-wrapping when the inner emission is itself a single
    // balanced-paren expression — happens when an author writes outer parens
    // around a spread expression whose emitter already adds parens for
    // precedence safety.
    if (isFullyWrapped(inner.cel)) return inner;
    return compose("(", inner, ")");
  }

  if (ts.isNumericLiteral(node)) {
    return emitNumericLiteral(node, ctx);
  }
  if (ts.isBigIntLiteral(node)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "BigInt literals (`1n`) aren't supported. CEL's `int` is signed 64-bit; remove the `n` suffix for values that fit, or use the `int(\"value\")` cast for parsing larger numbers from a string.",
        node
      )
    );
    return EMPTY_FRAGMENT;
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    if (!requireCelRepresentableText(node.text, node, ctx)) return EMPTY_FRAGMENT;
    return frag(JSON.stringify(node.text), locOf(node));
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return frag("true", locOf(node));
  if (node.kind === ts.SyntaxKind.FalseKeyword) return frag("false", locOf(node));
  if (node.kind === ts.SyntaxKind.NullKeyword) return frag("null", locOf(node));

  if (ts.isTemplateExpression(node)) {
    return emitTemplate(node, ctx);
  }

  if (ts.isRegularExpressionLiteral(node)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.REGEX_LITERAL,
        "Regex literals are not supported. Use the `matches(s, \"pattern\")` builtin instead.",
        node
      )
    );
    return EMPTY_FRAGMENT;
  }

  if (ts.isIdentifier(node)) {
    if (ctx.boundIdentifiers.has(node.text)) {
      return frag(node.text, locOf(node));
    }
    // Trivial-argument substitution for celFn parameters. Checked AFTER
    // boundIdentifiers so any rebinding of the name masks the alias.
    const aliasStack = ctx.bindingAliases?.get(node.text);
    const aliasTarget = aliasStack?.[aliasStack.length - 1];
    if (aliasTarget !== undefined) {
      return frag(aliasTarget.cel, aliasTarget.loc);
    }
    if (node.text === ctx.contextParamName) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `The bound context parameter cannot be emitted as a CEL value. Reference a field such as \`${contextFieldExample(ctx, "user")}\`, or destructure fields before using them.`,
          node,
        ),
      );
      return EMPTY_FRAGMENT;
    }
    if (isWhitelistedBuiltin(node.text)) {
      return frag(node.text, locOf(node));
    }
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.UNBOUND_IDENTIFIER,
        `Unknown identifier \`${node.text}\`. Only the bound context parameter, macro-bound variables, and whitelisted builtins are allowed.`,
        node
      )
    );
    return frag(node.text, locOf(node));
  }

  if (ts.isPropertyAccessExpression(node)) {
    if (node.questionDotToken && isContextParamReference(node.expression, ctx)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `Optional chaining cannot start at the bound context parameter because celscript strips that root from CEL. Reference a field directly, such as \`${contextFieldExample(ctx, "user")}\`, then optional-chain from that field if needed.`,
          node.questionDotToken,
        ),
      );
      return EMPTY_FRAGMENT;
    }
    if (isOutermostOptionalChain(node)) {
      return emitOptionalChain(node, ctx);
    }
    const optionalProperty = optionalField(node, ctx);
    if (optionalProperty && !ctx.optionalReadDepth) {
      if (rejectTopLevelOptional(optionalProperty, ctx)) return EMPTY_FRAGMENT;
      ctx.diagnostics.push(diag(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `A bare optional field read can throw in CEL when the field is absent. Use \`${node.getText()} ?? fallback\` or narrow with \`${node.getText()} !== undefined\` before reading it.`, node));
      return EMPTY_FRAGMENT;
    }
    const member = node.name.text;
    if (isContextParamReference(node.expression, ctx)) {
      if ((ctx.checker.getPropertyOfType(ctx.checker.getTypeAtLocation(node.expression), member)?.flags ?? 0) & ts.SymbolFlags.Optional) {
        ctx.diagnostics.push(diag(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `Optional top-level context field \`${member}\` cannot be read safely: CEL has no has() test for a bare variable. Put it inside a required record or supply a defined value before evaluation.`, node));
        return EMPTY_FRAGMENT;
      }
      // A context field becomes a *top-level* CEL identifier — there is no
      // index-access spelling for top-level variables, so a name CEL cannot
      // spell as an identifier (a reserved word, or a TS-legal name outside
      // the CEL identifier grammar such as `$foo` or `café`) is
      // unreferenceable from CEL entirely. Reject rather than emit CEL that
      // cannot parse.
      if (isCelReservedWord(member)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER,
            `Context field \`${member}\` is a reserved word in CEL. Top-level CEL variables are referenced as bare identifiers, so a reserved-word field cannot be referenced at all — rename the field in the Context type (and the host environment).`,
            node.name,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      if (!isValidCelIdentifier(member)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            `Context field \`${member}\` is not a valid CEL identifier — CEL identifiers match \`[A-Za-z_][A-Za-z0-9_]*\` (no \`$\`, no non-ASCII letters). Top-level CEL variables have no index-access spelling, so this field cannot be referenced from CEL — rename it in the Context type (and the host environment).`,
            node.name,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      return wrap(frag(member, locOf(node.name)), locOf(node));
    }
    // `x.length` on list-like values → CEL `size(x)`.
    // String length is intentionally excluded: JS counts UTF-16 code units,
    // while CEL `size(string)` counts Unicode code points.
    // `Object.keys(m).length` → `size(m)` (number of keys == size of map).
    if (member === "length") {
      const objKeysArg = objectKeysArgument(node.expression);
      if (objKeysArg) {
        if (!validateObjectKeysReceiver(objKeysArg, node, ctx)) {
          return EMPTY_FRAGMENT;
        }
        const target = emit(objKeysArg, ctx);
        return wrap(compose("size(", target, ")"), locOf(node));
      }
      const target = emit(node.expression, ctx);
      if (typeHasSizeLength(ctx.checker, node.expression)) {
        return wrap(compose("size(", target, ")"), locOf(node));
      }
      if (typeHasStringLengthSemantics(ctx.checker, node.expression)) {
        if (isNonTextCelBrand(ctx.checker, node.expression)) {
          // Timestamp / Duration / Bytes — branded CEL types, not text strings.
          // The string-domain assertion has no meaning here; don't suggest it.
          ctx.diagnostics.push(
            diag(
              DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
              "`.length` is not supported on a `Timestamp`, `Duration`, or `Bytes` value — these are branded CEL types, not text strings.",
              node.name,
            ),
          );
          return EMPTY_FRAGMENT;
        }
        // Plain string / String / BmpString / AsciiString / generic-string — domain-dispatch path.
        const domain = stringDomainOf(ctx.checker, node.expression, ctx);
        const enabler = chooseEnabler(withPackEnablers(STRING_LENGTH, ctx.enabledPacks), {
          domainOk: domain !== undefined,
          packs: ctx.enabledPacks,
        });
        if (enabler?.kind === "domain-assertion" && domain !== undefined) {
          recordStringDomainPrecondition(ctx, domain);
          return wrap(compose("size(", target, ")"), locOf(node));
        }
        if (enabler?.kind === "pack") {
          ctx.usedPacks.add(enabler.packName);
          const celNamespace = PACK_REGISTRY.get(enabler.packName)?.celNamespace ?? enabler.packName;
          return wrap(compose(celNamespace, ".length(", target, ")"), locOf(node));
        }
        ctx.diagnostics.push(
          packRequiredDiagnostic(
            "`s.length` on arbitrary text",
            [...STRING_DOMAIN_EXITS, ...packExitsFor(STRING_LENGTH.id, ctx.enabledPacks)],
            { start: node.name.getStart(), end: node.name.getEnd() },
          ),
        );
        return EMPTY_FRAGMENT;
      }
      return wrap(concatMember(target, member, node.name), locOf(node));
    }
    const target = emit(node.expression, ctx);
    // `concatMember` lowers names that can't be CEL `.field` selectors
    // (reserved words like `loop`) to the equivalent index form
    // (`target["loop"]`) instead of emitting CEL that fails to parse.
    return wrap(concatMember(target, member, node.name), locOf(node));
  }

  if (ts.isElementAccessExpression(node)) {
    if (node.questionDotToken && isContextParamReference(node.expression, ctx)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `Optional chaining cannot start at the bound context parameter because celscript strips that root from CEL. Reference a field directly, such as \`${contextFieldExample(ctx, "items")}\`, then optional-chain from that field if needed.`,
          node.questionDotToken,
        ),
      );
      return EMPTY_FRAGMENT;
    }
    if (isOutermostOptionalChain(node)) {
      return emitOptionalChain(node, ctx);
    }
    const optionalElement = optionalField(node, ctx);
    if (optionalElement && !ctx.optionalReadDepth) {
      if (rejectTopLevelOptional(optionalElement, ctx)) return EMPTY_FRAGMENT;
      ctx.diagnostics.push(diag(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `A bare optional field read can throw in CEL when the field is absent. Use \`${node.getText()} ?? fallback\` or narrow with \`${node.getText()} !== undefined\` before reading it.`, node));
      return EMPTY_FRAGMENT;
    }
    if (isContextParamReference(node.expression, ctx)) {
      const index = unwrapTransparentExpression(node.argumentExpression);
      if (ts.isStringLiteralLike(index) && ((ctx.checker.getPropertyOfType(ctx.checker.getTypeAtLocation(node.expression), index.text)?.flags ?? 0) & ts.SymbolFlags.Optional)) {
        ctx.diagnostics.push(diag(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `Optional top-level context field \`${index.text}\` cannot be read safely: CEL has no has() test for a bare variable. Put it inside a required record or supply a defined value before evaluation.`, node));
        return EMPTY_FRAGMENT;
      }
      if (ts.isStringLiteralLike(index) && isValidCelIdentifier(index.text)) {
        return wrap(frag(index.text, locOf(index)), locOf(node));
      }
      if (ts.isStringLiteralLike(index) && isCelReservedWord(index.text)) {
        // Same situation as `ctx.<reserved>` dot access: top-level CEL
        // variables have no index-access spelling, so the field is
        // unreferenceable from CEL.
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER,
            `Context field \`${index.text}\` is a reserved word in CEL. Top-level CEL variables are referenced as bare identifiers, so a reserved-word field cannot be referenced at all — rename the field in the Context type (and the host environment).`,
            index,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `Bracket access on the bound context parameter must use a statically known CEL identifier field, such as \`${contextParamNameForMessage(ctx)}["user"]\`. Dynamic root context access has no CEL root object to emit.`,
          node.argumentExpression,
        ),
      );
      return EMPTY_FRAGMENT;
    }
    if (!validateElementAccessIndex(node, ctx)) return EMPTY_FRAGMENT;
    const target = emit(node.expression, ctx);
    const idx = emit(node.argumentExpression, ctx);
    return wrap(
      target.cel === ""
        ? compose("[", idx, "]")
        : compose(target, "[", idx, "]"),
      locOf(node),
    );
  }

  if (ts.isPrefixUnaryExpression(node)) {
    if (node.operator === ts.SyntaxKind.ExclamationToken) {
      if (!requireBooleanCondition(node.operand, node, "`!` operand", ctx)) {
        return EMPTY_FRAGMENT;
      }
      return wrap(compose("!", emit(node.operand, ctx)), locOf(node));
    }
    if (node.operator === ts.SyntaxKind.MinusToken) {
      if (ts.isNumericLiteral(node.operand)) {
        const normalized = normalizeNumericLiteral(node.operand.getText());
        if (normalized === INT64_MIN_LITERAL_MAGNITUDE) {
          return wrap(frag(INT64_MIN_LITERAL, locOf(node)), locOf(node));
        }
      }
      if (!typeHasNumericOperatorSemantics(ctx.checker, node.operand)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "Unary `-` on this operand would rely on JavaScript numeric coercion. CEL unary arithmetic only accepts numeric operands, so use an explicit numeric field or cast.",
            node,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      return wrap(compose("-", emit(node.operand, ctx)), locOf(node));
    }
    if (node.operator === ts.SyntaxKind.PlusToken) {
      if (!typeHasKnownNumericOperatorSemantics(ctx.checker, node.operand)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "Unary `+` on this operand would rely on JavaScript numeric coercion. CEL has no unary `+` operator, so celscript only accepts it when TypeScript proves the operand is numeric and can be emitted as a no-op.",
            node,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      return wrap(emit(node.operand, ctx), locOf(node));
    }
    if (node.operator === ts.SyntaxKind.TildeToken) {
      if (!validateStaticBitwiseIntegerOperand(node.operand, ctx, "operand")) {
        return EMPTY_FRAGMENT;
      }
      // Bitwise NOT via the CEL math extension.
      return wrap(
        compose("math.bitNot(", emit(node.operand, ctx), ")"),
        locOf(node),
      );
    }
    // Remaining prefix unary operators in PrefixUnaryOperator are `++` and `--`;
    // both mutate the operand and have no CEL analogue.
    const op = node.operator === ts.SyntaxKind.PlusPlusToken ? "++" : "--";
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${op}\` mutates state; CEL expressions are side-effect free.`,
        node
      )
    );
    return EMPTY_FRAGMENT;
  }

  if (ts.isBinaryExpression(node)) {
    return emitBinary(node, ctx);
  }

  if (ts.isConditionalExpression(node)) {
    if (!requireBooleanCondition(node.condition, node.condition, "Ternary condition", ctx)) {
      return EMPTY_FRAGMENT;
    }
    if (!validateConditionalBranches(node, ctx)) return EMPTY_FRAGMENT;
    const cond = emit(node.condition, ctx);
    const t = parenthesizeForContext(emit(node.whenTrue, ctx), node.whenTrue);
    const f = emit(node.whenFalse, ctx);
    return wrap(compose(cond, " ? ", t, " : ", f), locOf(node));
  }

  if (ts.isArrayLiteralExpression(node)) {
    return emitArrayLiteral(node, ctx);
  }

  if (ts.isObjectLiteralExpression(node)) {
    return emitObjectLiteral(node, ctx);
  }

  if (ts.isCallExpression(node)) {
    return emitCall(node, ctx);
  }

  // Type-only annotations — strip and emit the inner expression. These are
  // TS-only and have no runtime effect, so removing them preserves equivalence.
  if (
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return emit(node.expression, ctx);
  }
  if (ts.isNonNullExpression(node)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Non-null assertion `x!` carries a runtime claim that CEL has no way to enforce (no `throw`). Stripping the `!` would silently turn the claim into a lie. Use optional chaining (`a?.b`) with nullish coalescing (`?? fallback`) for a null-safe access, or write an explicit receiver ternary with supported strict comparisons before reading the property.",
        node
      )
    );
    return EMPTY_FRAGMENT;
  }

  // JS-only constructs with no CEL equivalent — reject with a targeted message
  // so the author knows what to write instead.
  if (ts.isTypeOfExpression(node)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "`typeof` is a JS-runtime operator with no CEL equivalent. Compare against the value you expect (`x === \"…\"`) instead.",
        node,
        DIVERGENCE_DOCS.runtimeOperators,
      )
    );
    return EMPTY_FRAGMENT;
  }
  if (ts.isDeleteExpression(node)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "`delete` mutates an object; CEL expressions are side-effect free.",
        node,
        DIVERGENCE_DOCS.runtimeOperators,
      )
    );
    return EMPTY_FRAGMENT;
  }
  if (ts.isVoidExpression(node)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "`void` evaluates its operand and discards the result. CEL has no equivalent — return the value you actually want.",
        node,
        DIVERGENCE_DOCS.runtimeOperators,
      )
    );
    return EMPTY_FRAGMENT;
  }
  if (ts.isNewExpression(node)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Constructor calls (`new X(...)`) aren't supported. CEL has no object construction.",
        node,
        DIVERGENCE_DOCS.runtimeOperators,
      )
    );
    return EMPTY_FRAGMENT;
  }
  if (ts.isPostfixUnaryExpression(node)) {
    const op = node.operator === ts.SyntaxKind.PlusPlusToken ? "++" : "--";
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${op}\` mutates state; CEL expressions are side-effect free.`,
        node
      )
    );
    return EMPTY_FRAGMENT;
  }

  // SpreadElement reaching this point means it's in a position other than an
  // array/object literal — i.e. function-call arguments (`f(...args)`). CEL
  // has no variadic-call analogue, so reject. The array/object handlers
  // never call `emit` on a SpreadElement, so this case only catches misuse.
  if (ts.isSpreadElement(node)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Spread in function-call arguments (`f(...args)`) isn't supported — CEL has no variadic-call analogue. Use spread inside array/object literals instead.",
        node
      )
    );
    return EMPTY_FRAGMENT;
  }

  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `Unsupported syntax: ${ts.SyntaxKind[node.kind]}.`,
      node
    )
  );
  return EMPTY_FRAGMENT;
}




/**
 * Compose argument fragments separated by `", "` punctuation.
 * Empty arg list returns `EMPTY_FRAGMENT`.
 */
export function joinArgs(args: readonly Fragment[]): Fragment {
  return interleaveJoin(args, ", ");
}

/**
 * Interleave a list of fragments with a literal separator. Returns
 * `EMPTY_FRAGMENT` for the empty list; the single-fragment case returns
 * the fragment unchanged.
 */
export function interleaveJoin(parts: readonly Fragment[], sep: string): Fragment {
  if (parts.length === 0) return EMPTY_FRAGMENT;
  if (parts.length === 1) return parts[0] ?? EMPTY_FRAGMENT;
  const interleaved: (Fragment | string)[] = [];
  parts.forEach((p, i) => {
    if (i > 0) interleaved.push(sep);
    interleaved.push(p);
  });
  return compose(...interleaved);
}

/**
 * Lower a template literal with interpolations to CEL string concatenation.
 *
 * `` `head${a}mid${b}tail` `` becomes `"head" + string(a) + "mid" + string(b) + "tail"`.
 * Empty literal chunks are dropped so the output stays tight.
 *
 * Interpolations are wrapped in `string(...)` because CEL's `+` is strictly
 * typed (`"x" + 1` is a type error). For primitive operands — string, int,
 * double, bool, null — CEL's `string()` and JS's `String()` produce the same
 * character sequence, so the principle holds. For values outside CEL's value
 * model (undefined/void) or aggregate operands (list/map), we reject before
 * emitting a `string(...)` cast that cannot preserve JavaScript output.
 *
 * Tier 2: when the TypeChecker proves the operand is already typed string,
 * the `string(...)` wrap is dropped — `+` on two strings is unambiguous in
 * CEL, and the cast adds noise. Untyped operands (`any`) keep the wrap.
 *
 * G4/G5: null-typed and number-typed interpolations get special treatment via
 * `emitToStringFragment` to preserve P1 value equivalence:
 *  - Static numeric literal -> exact JS String(value) emitted as CEL string literal
 *  - Dynamic number/double -> rejected (JS/CEL formatting diverge)
 *  - null-typed -> literal "null" (CEL has no string(null) overload)
 *  - T | null unions -> null-guard ternary
 */
function emitTemplate(node: ts.TemplateExpression, ctx: EmitContext): Fragment {
  const parts: Fragment[] = [];
  if (node.head.text !== "") {
    if (!requireCelRepresentableText(node.head.text, node.head, ctx)) return EMPTY_FRAGMENT;
    parts.push(frag(JSON.stringify(node.head.text), locOf(node.head)));
  }
  for (const span of node.templateSpans) {
    if (isContextParamReference(span.expression, ctx)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          `The bound context parameter cannot be interpolated because it has no CEL value. Interpolate a specific field such as \`${contextFieldExample(ctx, "user.id")}\` instead.`,
          span.expression,
        ),
      );
      continue;
    }
    const operandType = ctx.checker.getTypeAtLocation(span.expression);
    if (!isInterpolableType(operandType)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION,
          `Cannot interpolate \`${ctx.checker.typeToString(
            operandType
          )}\` into a template literal — CEL's \`string()\` cast accepts defined primitives only, not undefined values, lists, or maps. Convert the operand to a string explicitly (e.g. join the list) or restructure the expression.`,
          span.expression
        )
      );
      continue;
    }

    // ── Typed path: apply G4/G5 rules via emitToStringFragment ───────────────
    // For opaque types (any/unknown), we fall through to the legacy cast wrap
    // below so the untyped demo path is unchanged.
    const isOpaque = isOpaqueType(operandType);
    if (!isOpaque) {
      // String-typed operands: Tier 2 pruning — no cast needed.
      if (isAssignableToString(operandType)) {
        parts.push(emit(span.expression, ctx));
      } else {
        // G4/G5: null, number, bool, and nullable-union types.
        // Pass isTemplateContext=true so dynamic-number rejection uses CEL005.
        const exprFrag = emitToStringFragment(span.expression, span.expression, ctx, true);
        if (exprFrag === null) {
          // A diagnostic was emitted; skip adding a (broken) fragment.
          continue;
        }
        parts.push(exprFrag);
      }
      if (span.literal.text !== "") {
        if (!requireCelRepresentableText(span.literal.text, span.literal, ctx)) return EMPTY_FRAGMENT;
        parts.push(frag(JSON.stringify(span.literal.text), locOf(span.literal)));
      }
      continue;
    }

    // ── Untyped fallback (opaque / any) ────────────────────────────────────
    const inner = emit(span.expression, ctx);
    parts.push(compose("string(", inner, ")"));
    if (span.literal.text !== "") {
      if (!requireCelRepresentableText(span.literal.text, span.literal, ctx)) return EMPTY_FRAGMENT;
      parts.push(frag(JSON.stringify(span.literal.text), locOf(span.literal)));
    }
  }
  if (parts.length === 0) return frag('""', locOf(node));
  return wrap(interleaveJoin(parts, " + "), locOf(node));
}
