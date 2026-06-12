import ts from "typescript";
import {
  type Diagnostic,
  type DiagnosticCode,
  createDiagnostic,
  DIAGNOSTIC_CODES,
  DIVERGENCE_DOCS,
} from "./diagnostics.js";
import type { CelZone } from "./extract.js";
import { ARRAY_MACRO_MAP, isWhitelistedBuiltin } from "./builtins.js";
import {
  type Fragment,
  type SourceLocation,
  type SourceMap,
  EMPTY_FRAGMENT,
  buildSourceMap,
  compose,
  frag,
  wrap,
} from "./sourcemap.js";
import { PACK_REGISTRY, resolvePacks } from "./packs/registry.js";
import type { PackEnv, PackRequirement, Precondition, StringDomain } from "./packs/types.js";
import { chooseEnabler, packRequiredDiagnostic } from "./packs/dispatch.js";
import {
  STRING_ASCII_CASE,
  STRING_ASCII_EXITS,
  STRING_ASCII_TRIM,
  STRING_DOMAIN_EXITS,
  STRING_INDEX_QUERY,
  STRING_INDEXED_OP,
  STRING_LENGTH,
  STRING_RELATIONAL,
  packExitsFor,
  withPackEnablers,
} from "./packs/string-capabilities.js";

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

/**
 * JS method names on string/array targets that lower directly to a CEL method
 * on the same target. Source `t.method(args)` → CEL `t.<MAP[method]>(args)`.
 *
 * These mappings are limited to methods whose JavaScript behavior can be
 * preserved by the CEL strings extension.
 */
const STRING_METHOD_MAP: Record<string, string> = {
  startsWith: "startsWith",
  endsWith: "endsWith",
  contains: "contains",
  matches: "matches",
  // `trim` is intentionally excluded from the direct-passthrough map: the JS
  // and CEL whitespace sets disagree for non-ASCII strings. Instead, an
  // explicit guard above handles `trim` with ASCII-domain gating — lowers to
  // CEL `trim()` under an ASCII assertion, rejects with CEL023 otherwise.
  split: "split",
  replace: "replace",
  substring: "substring",
  charAt: "charAt",
  indexOf: "indexOf",
  lastIndexOf: "lastIndexOf",
};

/**
 * `Math.X(args)` → `math.<MATH_METHOD_MAP[X]>(args)` (CEL math extension).
 *
 * Only includes methods that are in the cel-go math extension (i.e. portable
 * across the common CEL runtimes). `Math.pow`, `Math.log`, `Math.exp`, and
 * trig functions are intentionally absent — they're not in the math extension
 * spec, so emitting them would violate the "stay inside CEL's capability
 * envelope" principle. `Math.round` is handled as a special case instead of
 * appearing here because its JavaScript semantics require more than a direct
 * `math.round` call: CEL's `math.round` rounds negative ties away from zero,
 * while JavaScript rounds ties toward +Infinity and preserves signed zero.
 */
const MATH_METHOD_MAP: Record<string, string> = {
  min: "least",
  max: "greatest",
  abs: "abs",
  floor: "floor",
  ceil: "ceil",
  trunc: "trunc",
  sign: "sign",
  sqrt: "sqrt",
};

const DOUBLE_OPERAND_MATH_METHODS = new Set(["floor", "ceil", "trunc"]);

/**
 * JS-style constructor casts → CEL casts.
 *
 * `Number(x)` maps to `double(x)` because JS `Number` is a 64-bit float and
 * `double` is the closest CEL type — choosing `int` here would silently
 * truncate. Authors who specifically want CEL integer narrowing can call
 * `int(x)` directly (it's whitelisted from `@mike-north/celscript-core/builtins`).
 */
const TYPE_CAST_MAP: Record<string, string> = {
  String: "string",
  Number: "double",
  Boolean: "bool",
};

/**
 * Branded-type constructors from `@mike-north/celscript-core` (issue #6).
 *
 * Each constructor lowers to the corresponding CEL cast at the call site:
 *
 *   timestamp(iso) → timestamp("<iso>")
 *   duration(d)    → duration("<d>")
 *   bytes(b)       → bytes(b"<b>")    (CEL byte-literal syntax)
 *
 * Constructor calls are only recognized when the callee's symbol resolves to
 * the `@mike-north/celscript-core` export. A locally-declared `timestamp()` function
 * shadows the core export and falls through to the regular call-handling
 * path (which rejects with CEL003 / CEL011 as appropriate).
 */
const BRANDED_CONSTRUCTOR_NAMES = ["timestamp", "duration", "bytes"] as const;
type BrandedConstructorName = (typeof BRANDED_CONSTRUCTOR_NAMES)[number];

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const MAX_JS_SHIFT_COUNT = 31;
const INT64_MIN_LITERAL_MAGNITUDE = "9223372036854775808";
const INT64_MIN_LITERAL = `-${INT64_MIN_LITERAL_MAGNITUDE}`;

function isBrandedConstructorName(name: string): name is BrandedConstructorName {
  return (BRANDED_CONSTRUCTOR_NAMES as readonly string[]).includes(name);
}

/**
 * Accessor methods exposed on a CEL `Timestamp` receiver (issue #6).
 *
 * Each entry maps the JS method name to the CEL method name; they're
 * identical for the supported accessors, but the indirection keeps the
 * pattern consistent with `STRING_METHOD_MAP` and makes adding renames
 * trivial.
 *
 * The CEL spec defines these as core (no extension needed): every
 * reference runtime (cel-go, cel-cpp, cel-java) exposes them on the
 * timestamp type. The TZ-aware overload `.getX(tz)` is intentionally
 * NOT exposed in v0.1 — the brand declarations don't take a string
 * argument, and supporting it would require a more nuanced dispatch.
 */
const TIMESTAMP_ACCESSOR_MAP: Record<string, string> = {
  getFullYear: "getFullYear",
  getMonth: "getMonth",
  getDate: "getDate",
  getHours: "getHours",
  getMinutes: "getMinutes",
  getSeconds: "getSeconds",
  getMilliseconds: "getMilliseconds",
  getDayOfWeek: "getDayOfWeek",
  getDayOfYear: "getDayOfYear",
};

/**
 * Accessor methods exposed on a CEL `Duration` receiver (issue #6).
 *
 * CEL durations expose only the "absolute total" accessors — there's no
 * `getYears` / `getMonths` (those aren't well-defined for a duration
 * since month length varies). Same renaming convention as
 * `TIMESTAMP_ACCESSOR_MAP`.
 */
const DURATION_ACCESSOR_MAP: Record<string, string> = {
  getHours: "getHours",
  getMinutes: "getMinutes",
  getSeconds: "getSeconds",
  getMilliseconds: "getMilliseconds",
};

/**
 * `Object.keys(m)` is only lowerable when the following method can be mapped
 * onto CEL's native map-key iteration or key membership operations.
 */
const OBJECT_KEYS_RECEIVER_METHODS = new Set(["some", "every", "includes"]);

/**
 * Reference-counted multiset of bound identifier names.
 *
 * Modeled as a `Set<string>` look-alike (the existing callers use `.add`,
 * `.delete`, and `.has` only) but with multiset semantics so nested
 * scopes that introduce the SAME name don't clobber each other's binding.
 * Specifically: when a celFn helper transitively inlines another helper
 * whose parameter name shadows an outer parameter (both named `u`), the
 * inner `delete` after the body emit must decrement, not clear — otherwise
 * the outer scope loses its binding for the rest of its emit.
 */
class BoundIdentifierSet {
  private readonly counts = new Map<string, number>();
  has(name: string): boolean {
    return (this.counts.get(name) ?? 0) > 0;
  }
  add(name: string): void {
    this.counts.set(name, (this.counts.get(name) ?? 0) + 1);
  }
  delete(name: string): void {
    const n = this.counts.get(name) ?? 0;
    if (n <= 1) this.counts.delete(name);
    else this.counts.set(name, n - 1);
  }
}

interface EmitContext {
  readonly contextParamName: string | undefined;
  readonly boundIdentifiers: BoundIdentifierSet;
  readonly diagnostics: Diagnostic[];
  /**
   * The TypeScript program's checker. Used by Tier 2 features to disambiguate
   * JS overloads (e.g. `.includes()` on string vs. array) and to reject
   * constructs the type system can prove nonsensical (e.g. `===` between
   * disjoint types). Tier 1 emitters never consult it, so behavior is
   * unchanged when no `Ctx` type is in scope.
   */
  readonly checker: ts.TypeChecker;
  /**
   * Counter for fresh `cel.bind` names emitted by Tier 3 lowerings (optional
   * chaining, nullish coalescing, IIFE lifts). `__tN` is a perfectly legal
   * TypeScript identifier, so an author CAN declare one — `freshBindName`
   * consults {@link takenBindNames} and skips any `__tN` the author used,
   * otherwise a user `__t1` referenced inside a synthetic bind's body would
   * be silently captured by the synthetic binding (a P1 violation).
   */
  bindCounter: { value: number };
  /**
   * Every `__tN`-shaped identifier that appears in author code: the zone
   * body is scanned up front, and each helper/arrow source file is scanned
   * when it is first registered for inlining (always before any synthetic
   * name is allocated inside that file's body emit). `freshBindName` skips
   * these so synthetic binds can never capture an author binding.
   */
  readonly takenBindNames: Set<string>;
  /**
   * Source text per file path, populated as helper files are visited.
   * Used by the final SourceMap's toV3() to emit sourcesContent. The file
   * an entry attributes to is always read from its `ts.Node.getSourceFile()`;
   * this map exists only to make the helper source text available for the
   * v3 envelope, not to drive attribution.
   */
  readonly sources: Map<string, string>;
  /** Packs enabled for this compilation (resolved transitive closure). Read by pack lowering hooks in Phase 2; unused in Phase 1. */
  readonly enabledPacks: ReadonlySet<string>;
  /** Asserted input string domain, if any. Read by pack lowering hooks in Phase 2; unused in Phase 1. */
  readonly stringDomain?: StringDomain;
  /** Packs whose lowerings actually fired (drives requiredPacks). Phase 1: stays empty. */
  readonly usedPacks: Set<string>;
  /** Preconditions actually relied upon (drives assumedPreconditions). Phase 1: stays empty. */
  readonly usedPreconditions: Precondition[];
  /**
   * Names of celFn helpers currently being inlined. Used to reject direct
   * and mutual recursion (CEL has no recursion). Populated lazily — only
   * allocated when the first helper is encountered.
   */
  inliningStack?: Set<string>;
  /**
   * Trivial-argument substitutions for celFn parameters: param name → the
   * argument's emitted CEL text plus the call-site argument's source
   * location, as a stack per name (nested helpers may reuse a parameter
   * name). Consulted by identifier emission AFTER `boundIdentifiers` — a
   * bound name always wins, so any inner construct that rebinds the name
   * (macro callback, const, nested helper bind) masks the substitution
   * automatically. The stored location attributes every substituted
   * occurrence to the call-site argument: sourcemaps serve runtime-error
   * attribution, and the substituted text IS the argument's value source.
   * Populated lazily.
   */
  bindingAliases?: Map<string, { cel: string; loc: SourceLocation }[]>;
  /**
   * Function-typed celFn parameter substitutions for Phase 2 of the
   * tail-call recursion fold (issue #3). When the macro predicate
   * contains a call to a function-typed helper parameter (`pred(head)`
   * inside `anyNodeMatching(xs, predicate)`), we inline the call-site
   * arrow's body in place of the parameter call.
   *
   * **Keyed by `ts.Symbol`, not by name.** A nested IIFE / macro
   * callback inside the predicate may legally introduce its own
   * parameter named `predicate` — keying by name would inline the
   * wrong arrow when the callee resolves to that inner binding. The
   * checker's symbol-resolution distinguishes the outer helper
   * parameter from any inner shadow.
   *
   * Scoped per predicate emit. Outside the predicate context the map
   * is undefined; nested predicates push and pop their own entries.
   */
  functionParamSubstitutions?: Map<ts.Symbol, SubstitutedCallable>;
}

/**
 * The substituted target for a function-typed helper parameter (Phase 2).
 *
 * Two forms have different diagnostic behavior:
 *
 *  - **`arrow`**: a literal arrow function passed at the call site
 *    (e.g. `anyMatching(xs, (n) => n.kind === "leaf")`). The arrow's
 *    source range lives in the zone, so any diagnostics emitted while
 *    compiling its body already point at a place the author can see.
 *
 *  - **`helper`**: an identifier resolving to a `celFn(...)`-marked
 *    declaration (e.g. `anyMatching(xs, isLeaf)`). The helper's body
 *    lives in a different file; we route through the regular helper-
 *    inlining diagnostic-rewrite path so body-level errors surface at
 *    the zone call site, named with the helper.
 */
type SubstitutedCallable =
  | { readonly kind: "arrow"; readonly arrow: ts.ArrowFunction }
  | { readonly kind: "helper"; readonly helper: CelFnHelper };

export interface EmitResult {
  readonly cel: string;
  readonly diagnostics: Diagnostic[];
  readonly sourceMap: SourceMap;
  readonly requiredPacks: PackRequirement[];
  readonly assumedPreconditions: Precondition[];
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

/**
 * Build a `SourceLocation` for `node`. The node's own `SourceFile` is the
 * authoritative source of the file path — even when we're emitting inside
 * an inlined helper, the node we're attributing knows its own file.
 */
function locOf(node: ts.Node): SourceLocation {
  return {
    start: node.getStart(),
    end: node.getEnd(),
    file: node.getSourceFile().fileName,
  };
}

function emit(node: ts.Expression, ctx: EmitContext): Fragment {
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
    const member = node.name.text;
    if (isContextParamReference(node.expression, ctx)) {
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
    if (isContextParamReference(node.expression, ctx)) {
      const index = unwrapTransparentExpression(node.argumentExpression);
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
    const t = emit(node.whenTrue, ctx);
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

function requireBooleanCondition(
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

function emitBinary(node: ts.BinaryExpression, ctx: EmitContext): Fragment {
  const op = node.operatorToken.kind;
  switch (op) {
    case ts.SyntaxKind.EqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsToken:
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

function macroRequiresBooleanPredicate(method: string): boolean {
  return method === "some" || method === "every" || method === "filter";
}

function validateArrowCallbackBooleanPredicate(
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

function emitCall(node: ts.CallExpression, ctx: EmitContext): Fragment {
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

function validateStringMethodBounds(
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

type ConcatReceiverKind = "string" | "list";

function concatReceiverKind(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): ConcatReceiverKind | null {
  if (typeHasKnownStringValueSemantics(checker, expr)) return "string";
  if (typeHasKnownConcatArraySemantics(checker, expr)) return "list";
  return null;
}

function emitConcatArgument(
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

function validateJsStyleCast(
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

function validateMathCall(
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

function emitMathRoundCall(node: ts.CallExpression, ctx: EmitContext): Fragment {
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

function emitMathArgument(method: string, arg: ts.Expression, ctx: EmitContext): Fragment {
  if ((method === "min" || method === "max") && isStaticNegativeZero(arg)) {
    return frag("-0.0", locOf(arg));
  }
  return emit(arg, ctx);
}

function emitDoubleMathOperand(arg: ts.Expression, ctx: EmitContext): Fragment {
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
function emitRealDivisionOperand(operand: ts.Expression, ctx: EmitContext): Fragment {
  if (numericDomain(operand, ctx) === "int") {
    return compose("double(", emit(operand, ctx), ")");
  }
  return emit(operand, ctx);
}

function isStaticNegativeZero(node: ts.Expression): boolean {
  let unwrapped = node;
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

  if (!ts.isPrefixUnaryExpression(unwrapped)) return false;
  if (unwrapped.operator === ts.SyntaxKind.PlusToken) {
    return isStaticNegativeZero(unwrapped.operand);
  }
  return (
    unwrapped.operator === ts.SyntaxKind.MinusToken &&
    staticNumericLiteralValue(unwrapped.operand) === 0
  );
}

function validateOneStringArgumentMethod(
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

function validateOneStringArgumentBuiltin(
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

function validateOneStringArgument(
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

function validateStringValueArgument(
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

function isRegexLiteralExpression(expr: ts.Expression): boolean {
  let current = expr;
  for (;;) {
    if (ts.isParenthesizedExpression(current)) {
      current = current.expression;
    } else if (
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isSatisfiesExpression(current)
    ) {
      current = current.expression;
    } else {
      break;
    }
  }
  return ts.isRegularExpressionLiteral(current);
}

function validateStringIndexArgument(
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

function rejectUnsafeStaticStringIndex(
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

function hasStaticallyReversedStringBounds(args: ts.NodeArray<ts.Expression>): boolean {
  if (args.length < 2) return false;
  const start = staticNumericLiteralValue(args[0]);
  const end = staticNumericLiteralValue(args[1]);
  return start !== null && end !== null && start > end;
}

function isStaticZeroDivisor(node: ts.Expression): boolean {
  const value = staticNumericLiteralValue(node);
  // `-0`, `+0`, `0.0`, and parenthesized/type-only wrapped zeros all compare
  // equal to zero here. Dynamic divisors are intentionally left to CEL runtime
  // evaluation because the author can guard them with normal expressions.
  return value !== null && value === 0;
}

/**
 * True iff `expr` is statically an integer in the CEL `int` domain: a
 * (possibly negated) integer-valued numeric literal or an `int(...)` /
 * `uint(...)` call. Used to gate `%`, the only operator with no double form.
 */
function isStaticallyIntegerOperand(expr: ts.Expression): boolean {
  const e = unwrapParens(expr);
  const v = staticNumericLiteralValue(e);
  if (v !== null) return Number.isInteger(v);
  return ts.isCallExpression(e) && isIntOrUintCallee(e);
}

// Integer-producing Math functions: rounding family (always integral) + sign
// (-1/0/1). `abs` is intentionally excluded because Math.abs(1.5) is fractional.
const INTEGER_PRODUCING_MATH = new Set(["floor", "ceil", "round", "trunc", "sign"]);

/**
 * True iff `expr` already yields an integer-valued result, so wrapping it in
 * `math.round` for an `int()` coercion is redundant: an integer-valued numeric
 * literal, an `int()` / `uint()` call, or a `Math.{floor,ceil,round,trunc,sign}(…)`
 * call.
 */
function producesIntegerValue(expr: ts.Expression): boolean {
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

function isStaticSignedInt64Minimum(node: ts.Expression | undefined): boolean {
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

function rejectStaticStringLiteralOutOfRangeBounds(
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

function firstAstralCodeUnitIndex(value: string): number | null {
  for (let index = 0; index < value.length - 1; index++) {
    const high = value.charCodeAt(index);
    if (high < 0xd800 || high > 0xdbff) {
      continue;
    }
    const low = value.charCodeAt(index + 1);
    if (low >= 0xdc00 && low <= 0xdfff) {
      return index;
    }
  }
  return null;
}

// String-index guards must see through TS-only wrappers because emit() strips
// them later; otherwise `(-1 as number)` would still lower to a CEL call.
function staticNumericLiteralValue(node: ts.Expression | undefined): number | null {
  if (!node) return null;
  let unwrapped = node;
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

  if (ts.isNumericLiteral(unwrapped)) {
    return staticNumericLiteralTextValue(unwrapped.text);
  }
  if (
    ts.isPrefixUnaryExpression(unwrapped) &&
    (unwrapped.operator === ts.SyntaxKind.MinusToken ||
      unwrapped.operator === ts.SyntaxKind.PlusToken)
  ) {
    const value = staticNumericLiteralValue(unwrapped.operand);
    if (value === null) return null;
    return unwrapped.operator === ts.SyntaxKind.MinusToken ? -value : value;
  }
  return null;
}

function staticNumericLiteralTextValue(text: string): number | null {
  const value = Number(normalizeNumericLiteral(text));
  // Unknown/non-finite literals should not drive static string-bound rejection;
  // emit() remains responsible for preserving the normalized literal text.
  return Number.isFinite(value) ? value : null;
}

const COMPARISON_EQUALITY_OPS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

// Operands of these stay CEL `int`. `%` is included because integer modulo
// is the only `%` CEL offers (see Task 3); its operands are validated to be
// statically integer before emission, so keeping them int is correct.
const INT_OPERAND_BINARY_OPS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.CaretToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.PercentToken,
]);

// String methods whose numeric arguments CEL treats as `int` offsets/indices.
// CEL's strings extension overloads are typed (string, int) → string/int, so
// passing a `double` here would be a no-such-overload runtime error.
const STRING_INT_INDEX_METHODS: ReadonlySet<string> = new Set([
  "substring",
  "slice",
  "charAt",
  "indexOf",
  "lastIndexOf",
]);

// The subset of STRING_INT_INDEX_METHODS that return a UTF-16 code-unit *index*
// (an int — always a valid CEL int, no representability issue). These can be
// pack-enabled via `strings16.indexOf` / `strings16.lastIndexOf`.
// The slice-returning methods (substring/slice/charAt) are NOT here because they
// cannot be pack-enabled: see STRING_INDEXED_OP in string-capabilities.ts and
// the lone-surrogate wall in plan §"The P1 constraint".
const STRING_INDEX_QUERY_METHODS: ReadonlySet<string> = new Set(["indexOf", "lastIndexOf"]);

function isTransparentNumericParent(node: ts.Node): boolean {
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

function isIntOrUintCallee(call: ts.CallExpression): boolean {
  return (
    ts.isIdentifier(call.expression) &&
    (call.expression.text === "int" || call.expression.text === "uint")
  );
}

/** True iff the call target is the `int` builtin (not `uint`). */
function isIntCallee(call: ts.CallExpression): boolean {
  return ts.isIdentifier(call.expression) && call.expression.text === "int";
}

/** True iff the call target is the `uint` builtin (not `int`). */
function isUintCallee(call: ts.CallExpression): boolean {
  return ts.isIdentifier(call.expression) && call.expression.text === "uint";
}

// Arithmetic operators that require matching int/double domains in CEL.
// `+`, `-`, `*` have no mixed `int op double` overload; both operands must be
// in the same numeric family. When one operand is statically int-typed, the
// other must be as well — a numeric literal sibling must stay in int form.
const ADDITIVE_MULTIPLICATIVE_OPS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
]);

/**
 * The CEL numeric domain of an expression:
 * - `"int"`      — statically int-typed: `int()`/`uint()` call, or an
 *                  arithmetic subexpression that only mixes int operands.
 * - `"double"`   — definitively double-typed: a `number`-typed field, a
 *                  non-integer literal, or an arithmetic subexpression that
 *                  only mixes double operands. Real `/` always yields double.
 * - `"flexible"` — an integer-valued numeric literal that can adopt either
 *                  domain depending on its context. When unresolved it emits
 *                  as double (option B); only promoted to int when its sibling
 *                  in a `+`/`-`/`*` is `"int"`.
 * - `"opaque"`   — `any`/`unknown`-typed; callers pass it through unchanged.
 * - `"mixed"`    — a `+`/`-`/`*` expression that combines `"int"` and
 *                  `"double"` operands. CEL has no such overload; callers must
 *                  reject this expression.
 */
type NumericDomain = "int" | "double" | "flexible" | "opaque" | "mixed";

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
function combineArithmeticDomains(a: NumericDomain, b: NumericDomain): NumericDomain {
  if (a === "mixed" || b === "mixed") return "mixed";
  if (a === "opaque" || b === "opaque") return "opaque";
  if (a === "flexible" && b === "flexible") return "flexible";
  if (a === "flexible") return b; // adopt the concrete domain
  if (b === "flexible") return a;
  if (a === b) return a; // int+int → int, double+double → double
  return "mixed"; // int+double or double+int
}

/**
 * Determine the CEL numeric domain of `expr` recursively.
 *
 * The checker is used only to classify non-literal, non-arithmetic expressions
 * (fields, function return values, etc.) as double or opaque.
 */
function numericDomain(expr: ts.Expression, ctx: EmitContext): NumericDomain {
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
function numericLiteralKeepsIntForm(node: ts.NumericLiteral, ctx: EmitContext): boolean {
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

function emitNumericLiteral(node: ts.NumericLiteral, ctx: EmitContext): Fragment {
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

function isNonFiniteNumericLiteral(normalizedText: string): boolean {
  // TS accepts exponent literals like `1e309`, whose runtime value is
  // `Infinity`. Emitting that token would produce invalid CEL, so reject these
  // at the literal site while ordinary finite decimal/exponent forms pass.
  return !Number.isFinite(Number(normalizedText));
}

function isOutOfRangeCelIntegerLiteral(normalizedText: string): boolean {
  if (!/^\d+$/.test(normalizedText)) return false;
  return BigInt(normalizedText) > 9223372036854775807n;
}

function staticStringLiteralValue(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  let unwrapped = node;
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
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.text;
  }
  return null;
}

/**
 * Compose argument fragments separated by `", "` punctuation.
 * Empty arg list returns `EMPTY_FRAGMENT`.
 */
function joinArgs(args: readonly Fragment[]): Fragment {
  return interleaveJoin(args, ", ");
}

/**
 * Interleave a list of fragments with a literal separator. Returns
 * `EMPTY_FRAGMENT` for the empty list; the single-fragment case returns
 * the fragment unchanged.
 */
function interleaveJoin(parts: readonly Fragment[], sep: string): Fragment {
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
 *  - Static numeric literal → exact JS String(value) emitted as CEL string literal
 *  - Dynamic number/double → rejected (JS/CEL formatting diverge)
 *  - null-typed → literal "null" (CEL has no string(null) overload)
 *  - T | null unions → null-guard ternary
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

/**
 * A single `cel.bind(name, init, …)` step in a chain.
 *
 * Most bindings come straight from a source `const NAME = EXPR;` (the
 * `source` variant — we hand the initializer back through `emit()` so the
 * standard lowerings apply). Destructuring expands one source declaration
 * into several bindings; the synthetic field-access initializers we
 * synthesize (`__t1.a`, `__t1[0]`, etc.) are already CEL strings, so we
 * pass them through verbatim via the `synthetic` variant.
 */
type ConstBinding =
  | {
      readonly name: string;
      readonly source: ts.Expression;
      /**
       * Optional outer attribution for the whole `cel.bind(name, init, …)`
       * step. When set, wraps the bind fragment with
       * `wrap(…, anchor, { synthetic: true })`. Used by destructuring to
       * anchor the synthetic `__tN` temp's `cel.bind` to the binding
       * pattern (so consumers can map back from the bind scaffolding to
       * the destructure that introduced it).
       */
      readonly anchor?: ts.Node;
    }
  | {
      readonly name: string;
      readonly synthCel: Fragment;
      /**
       * If present, wraps the whole `cel.bind(name, init, …)` step for this
       * synthetic binding with `wrap(…, anchor, { synthetic: true })`. Used
       * by destructuring expansion to anchor the synthetic temp's
       * `cel.bind` to the binding pattern; for per-element synthetic
       * accesses (`__t.a`) we don't wrap the whole bind — the initializer
       * fragment already carries its own attribution.
       */
      readonly anchor?: ts.Node;
    };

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
function lowerBlock(block: ts.Block, ctx: EmitContext): Fragment | null {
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
function expandDestructuringBinding(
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
  if (contextReceiver && !validateRootContextDestructuring(pattern, ctx)) {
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

function validateRootContextDestructuring(
  pattern: ts.ObjectBindingPattern | ts.ArrayBindingPattern,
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

function typeCanIncludeNull(t: ts.Type, seen: Set<ts.Type>): boolean {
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
function isTrivialReceiverExpression(expr: ts.Expression): boolean {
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
 * CEL reserved words (cel-spec langdef § Syntax). The grammar rejects these
 * both as identifiers and as `.field` selector tokens, so none of them may
 * ever appear verbatim as an emitted CEL identifier. Most are also reserved
 * in TypeScript module (strict) code, but `as`, `loop`, and `namespace` are
 * legal TS binding names — those are the ones authors can actually write.
 *
 * @see https://github.com/google/cel-spec/blob/master/doc/langdef.md#syntax
 */
const CEL_RESERVED_WORDS: ReadonlySet<string> = new Set([
  "as", "break", "const", "continue", "else", "false", "for", "function",
  "if", "import", "in", "let", "loop", "namespace", "null", "package",
  "return", "true", "var", "void", "while",
]);

function isCelReservedWord(name: string): boolean {
  return CEL_RESERVED_WORDS.has(name);
}

/**
 * Validate that author-written string text can be represented as a CEL
 * string literal. JS strings are sequences of UTF-16 code units, so a lone
 * surrogate (`"\uD800"`) is a legal JS value — but CEL strings are
 * sequences of Unicode code points, and cel-go rejects a lone-surrogate
 * escape with "invalid unicode code point" at parse time. Per P4 the
 * compiler rejects the literal instead of emitting CEL that cannot parse.
 *
 * Returns false (after pushing a diagnostic anchored at `node`) when the
 * text contains a lone surrogate. Paired surrogates (full astral code
 * points such as emoji) are fine and return true.
 */
function requireCelRepresentableText(
  text: string,
  node: ts.Node,
  ctx: EmitContext,
): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : -1;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++; // well-formed surrogate pair — a full code point
        continue;
      }
    } else if (c < 0xdc00 || c > 0xdfff) {
      continue;
    }
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `String literal contains a lone UTF-16 surrogate (\\u${c.toString(16).toUpperCase().padStart(4, "0")}). CEL strings are sequences of Unicode code points and cannot represent a lone surrogate — the emitted literal would fail to parse. Remove it, or pair it into a full code point.`,
        node,
      ),
    );
    return false;
  }
  return true;
}

/**
 * True iff `name` can be emitted verbatim as a CEL identifier or `.field`
 * selector: it matches the CEL identifier grammar (ASCII letter or
 * underscore followed by ASCII alphanumerics / underscores) AND is not a
 * CEL reserved word. Used to decide between `.field` and `["field"]` for
 * member access, and to validate context-root field names that must become
 * bare identifiers.
 */
function isValidCelIdentifier(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !isCelReservedWord(name);
}

/**
 * Validate a TypeScript binding name that the lowering will emit as a CEL
 * identifier (a `cel.bind` name or macro iteration variable). Two ways a
 * TS-legal name can make the emitted CEL fail to parse:
 *
 *  - it is a CEL reserved word (`loop`, `namespace`, …) → CEL024 with a
 *    rename suggestion;
 *  - it is outside the CEL identifier grammar `[A-Za-z_][A-Za-z0-9_]*` —
 *    TypeScript additionally allows `$` and non-ASCII letters (`$x`,
 *    `café`) → DISALLOWED_SYNTAX with a rename suggestion.
 *
 * Returns false (after pushing the diagnostic anchored at `node`) when
 * the name cannot be emitted.
 */
function validateCelBindingName(
  name: string,
  kind: string,
  node: ts.Node,
  ctx: EmitContext,
): boolean {
  if (isCelReservedWord(name)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER,
        `\`${name}\` is a reserved word in CEL and cannot be used as a ${kind} name — the emitted \`cel.bind(${name}, …)\` would fail to parse. Rename it.`,
        node,
      ),
    );
    return false;
  }
  if (!isValidCelIdentifier(name)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${name}\` is not a valid CEL identifier — CEL identifiers match \`[A-Za-z_][A-Za-z0-9_]*\` (no \`$\`, no non-ASCII letters), so the emitted \`cel.bind(${name}, …)\` would fail to parse. Rename the ${kind} to ASCII letters, digits, and underscores.`,
        node,
      ),
    );
    return false;
  }
  return true;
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
function concatMember(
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
function emitWithBindings(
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
function emitWithBindingsAround(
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

/**
 * Try to lift a constrained `for…of` / `for…in` loop followed by a trailing
 * `return <bool>;` into a CEL `.exists` or `.all` macro call.
 *
 * Recognized shapes:
 *
 *   for (const X of ITER) { if (COND) return true; }   return false;
 *   for (const X of ITER) { if (COND) return false; }  return true;
 *
 * → `ITER.exists(X, COND)` and `ITER.all(X, !COND)` respectively. If COND
 * is itself a leading `!` negation, the predicate is unwrapped so the
 * common idiom `if (!ok) return false` lowers to `ITER.all(x, ok)`.
 *
 * Returns null and emits a diagnostic when any constraint fails. The hint
 * points authors at the equivalent `.some/.every` macro-callback form,
 * which the existing macro emitter handles directly.
 */
function tryLiftLoop(
  loop: ts.ForOfStatement | ts.ForInStatement,
  trailingReturn: ts.ReturnStatement,
  ctx: EmitContext
): Fragment | null {
  const kind = ts.isForOfStatement(loop) ? "for-of" : "for-in";
  const hint =
    kind === "for-of"
      ? " (or use `.some()` / `.every()` callback form directly)"
      : " (or use `.exists()` / `.all()` callback form directly)";

  if (ts.isForOfStatement(loop)) {
    // P1 guard: JavaScript `for-of` over a string yields code points (one
    // per iteration). CEL `.exists` / `.all` macros are defined for lists
    // and maps only — there is no string-element macro — so lifting the
    // loop would emit `s.exists(c, …)` on a CEL string and error at
    // evaluation time. Reject when the type checker proves the iterable is
    // statically string-like (which also covers branded `Timestamp` /
    // `Duration` / `Bytes`, since those are string-backed). Untyped
    // (`any` / `unknown`) iterables fall through so the existing untyped
    // lift continues to work.
    const iterableType = ctx.checker.getTypeAtLocation(loop.expression);
    if (
      typeHasStringLengthSemanticsType(ctx.checker, iterableType, new Set())
    ) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`for-of` over a string isn't supported because CEL `.exists` / `.all` macros are defined for lists and maps only — there is no string-element macro, so lifting the loop would error at evaluation time. JavaScript iterates strings by Unicode code point; if you need to test characters, split the work into separate string predicates (`.startsWith`, `.contains`, `.matches`, etc.) or precompute the iteration outside the CEL zone.",
          loop.expression,
        ),
      );
      return null;
    }
  }
  if (ts.isForInStatement(loop)) {
    const iterableType = ctx.checker.getTypeAtLocation(loop.expression);
    // P1 guard: `for-in` over a JS array iterates index *strings* ("0",
    // "1", …), while CEL `.exists`/`.all` on a list iterates *values*.
    // Lifting would silently produce different values for the loop
    // variable. When the type checker can prove the iterable is array- or
    // tuple-typed, reject and redirect to `for-of`. Untyped (`any`)
    // receivers fall through so the existing for-in-over-a-map idiom keeps
    // working without a Ctx type.
    if (
      ctx.checker.isArrayType(iterableType) ||
      ctx.checker.isTupleType(iterableType)
    ) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`for-in` over an array iterates index strings (\"0\", \"1\", …) in JS, but CEL `.exists` / `.all` on a list iterates values — the TypeScript source and the compiled CEL would evaluate differently. Use `for (const x of …)` to iterate values, or `.some()` / `.every()` callback form directly.",
          loop.expression
        )
      );
      return null;
    }
    // P1 guard: `for-in` over a union type that includes an array branch.
    // The pure-array guard above uses `checker.isArrayType` / `isTupleType`
    // which returns false for unions, so a union like
    // `string[] | Record<string, T>` would slip through and emit
    // `<expr>.exists(k, …)` — which iterates list *values* in CEL, while
    // JS `for-in` over the array branch would yield index strings ("0",
    // "1", …). `typeHasArrayBranchType` recurses into union branches so the
    // mixed case is caught here. Plain non-array types are not matched.
    if (typeHasArrayBranchType(ctx.checker, iterableType)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`for-in` over a type that may be an array iterates index strings (\"0\", \"1\", …) in JS, but CEL `.exists` / `.all` on a list iterates values — the TypeScript source and the compiled CEL would evaluate differently. Use `for (const x of …)` to iterate values, `Object.keys(arr)` to iterate index strings, or narrow the type to a plain `Record<string, …>` before the loop.",
          loop.expression,
        ),
      );
      return null;
    }
    // P1 guard: `for-in` over a nullable/undefinable receiver.
    // JS `for-in` over `null` or `undefined` is a well-defined no-op —
    // zero iterations, no error. CEL `.exists` / `.all` on `null` throws
    // a runtime error. The two behaviours diverge even though neither
    // produces a non-error value in JS; the CEL side raises an error while
    // JS silently succeeds. Reject and suggest guarding the receiver (e.g.
    // `ctx.m ?? {}`) before the loop.
    if (typeIncludesNullOrUndefined(iterableType)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`for-in` over a receiver that may be `null` or `undefined` is a no-op in JS but CEL `.exists` / `.all` on `null` throws a runtime error — the TypeScript source and the compiled CEL would diverge. Guard the receiver before the loop (e.g. `const safe = ctx.m ?? {}; for (const k in safe) { … }`).",
          loop.expression,
        ),
      );
      return null;
    }
    // P1 guard: `for-in` over a JS string enumerates the index strings
    // ("0", "1", …) of each UTF-16 code unit. CEL has no string-key macro,
    // and `s.exists(k, …)` on a CEL string would error at evaluation time.
    if (
      typeHasStringLengthSemanticsType(ctx.checker, iterableType, new Set())
    ) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`for-in` over a string isn't supported because CEL `.exists` / `.all` macros are defined for lists and maps only — there is no string-element macro, so the lift would error at evaluation time. JavaScript's index-string enumeration over a string has no CEL analogue; restructure as `.some()` / `.every()` over a list or use the string method that captures the intent (`.contains`, `.matches`, etc.).",
          loop.expression,
        ),
      );
      return null;
    }
  }

  const trailingBool = boolLiteralValue(trailingReturn.expression);
  if (trailingBool === undefined) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${kind}\` loops can only be lifted when followed by \`return true;\` or \`return false;\` — the trailing return is what determines whether the loop maps to \`.exists\` or \`.all\`.${hint}`,
        trailingReturn
      )
    );
    return null;
  }

  // `awaitModifier` (`for await … of`) exists only on `ForOfStatement`;
  // `ForInStatement` has no async form.
  if (ts.isForOfStatement(loop) && loop.awaitModifier) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "`for await` isn't supported — CEL has no asynchrony.",
        loop
      )
    );
    return null;
  }

  const loopVarInfo = parseLoopVariable(loop, ctx);
  if (!loopVarInfo) return null;
  const loopVar = loopVarInfo.name;
  const loopVarNode = loopVarInfo.nameNode;
  if (!validateCelBindingName(loopVar, "loop variable", loopVarNode, ctx)) {
    return null;
  }

  if (!ts.isBlock(loop.statement)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${kind}\` body must be a block containing exactly \`if (cond) return <bool>;\`${hint}.`,
        loop.statement
      )
    );
    return null;
  }
  if (loop.statement.statements.length !== 1) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${kind}\` body must contain exactly one statement — an \`if (cond) return <bool>;\`${hint}.`,
        loop.statement
      )
    );
    return null;
  }
  const inner = loop.statement.statements[0];
  if (!inner || !ts.isIfStatement(inner) || inner.elseStatement) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${kind}\` body must be \`if (cond) return <bool>;\` with no \`else\` branch${hint}.`,
        inner ?? loop.statement
      )
    );
    return null;
  }
  const earlyBool = extractIfReturnBool(inner.thenStatement);
  if (earlyBool === undefined) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `The \`if\` body must be exactly \`return true;\` or \`return false;\`${hint}.`,
        inner.thenStatement
      )
    );
    return null;
  }
  if (earlyBool === trailingBool) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `The \`if\` return (\`${String(earlyBool)}\`) and the trailing return (\`${String(
          trailingBool
        )}\`) must be opposite booleans — otherwise the loop is a no-op${hint}.`,
        trailingReturn
      )
    );
    return null;
  }

  // existence: `if (cond) return true; …else return false;` → .exists(x, cond)
  // universal: `if (cond) return false; …else return true;` → .all(x, !cond)
  //   If cond is itself `!P` (with any redundant parens around P stripped),
  //   unwrap so .all(x, P) — the natural idiom for "every x is ok".
  const macro = earlyBool ? "exists" : "all";
  let predicateExpr = inner.expression;
  let negate = macro === "all";
  if (
    negate &&
    ts.isPrefixUnaryExpression(predicateExpr) &&
    predicateExpr.operator === ts.SyntaxKind.ExclamationToken
  ) {
    predicateExpr = unwrapParens(predicateExpr.operand);
    negate = false;
  }
  if (!typeAllowsBooleanCondition(ctx.checker, predicateExpr)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Lifted loop predicates must be statically boolean in celscript. JavaScript truthiness in `if` conditions has no CEL macro equivalent.",
        predicateExpr,
      ),
    );
    return null;
  }

  const iterableCel = emit(loop.expression, ctx);
  ctx.boundIdentifiers.add(loopVar);
  try {
    const predicateCel = emit(predicateExpr, ctx);
    const finalPredicate: Fragment = negate
      ? compose("!(", predicateCel, ")")
      : predicateCel;
    // The `.<macro>(` macro-skeleton scaffolding is synthesized; the
    // outer `wrap` attributes it to the for-loop statement. The bound
    // name retains its own attribution to the loop's variable identifier;
    // iterable and predicate keep their own attributions from their emits.
    return wrap(
      compose(
        iterableCel,
        `.${macro}(`,
        frag(loopVar, locOf(loopVarNode)),
        ", ",
        finalPredicate,
        ")",
      ),
      locOf(loop),
      { synthetic: true },
    );
  } finally {
    ctx.boundIdentifiers.delete(loopVar);
  }
}

/**
 * Lower a `switch (DISCR) { case L1: return E1; …; default: return ED; }`
 * statement to a chain of ternaries on the discriminator:
 *
 *   DISCR == L1 ? E1 :
 *   DISCR == L2 ? E2 :
 *   ED
 *
 * Constraints (anything else → diagnostic with a redirect):
 *  - Each case clause has exactly one statement: `return EXPR;` (a block
 *    `{ return EXPR; }` is accepted as equivalent).
 *  - A `default` clause is required and also returns.
 *  - Case labels are literals (string / number / boolean / null).
 *  - No fallthrough — every case must end with `return` (the constraint
 *    above already enforces this).
 *  - No leading const decls *inside* a case body — kept simple for v0.
 */
function tryLiftSwitch(sw: ts.SwitchStatement, ctx: EmitContext): Fragment | null {
  const clauses = sw.caseBlock.clauses;
  if (clauses.length === 0) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "`switch` must have at least one case (and a `default`).",
        sw
      )
    );
    return null;
  }

  // `switch (true) { case <bool-expr>: … }` is the JS "rule chain" idiom —
  // each case is an arbitrary boolean condition rather than a value to
  // match. Detect it and emit `cond ? body : next` (no `discr == label`
  // equality wrap), which lets the case labels be predicates instead of
  // literal values.
  const boolDispatch = sw.expression.kind === ts.SyntaxKind.TrueKeyword;

  // Group clauses for fallthrough. A leading run of empty `case` clauses
  // collapses onto the next non-empty arm, so `case "a": case "b": return
  // X;` becomes one group `{ labels: [a, b], body: X }`. The lowered CEL
  // then ORs the label tests together: `(discr == a || discr == b) ? X
  // : next`. Pure fallthrough — only empty clauses participate; a clause
  // with a leading statement that isn't `return` is still rejected by
  // `extractCaseReturn`. See `spec/20-lowering.md § Switch lift — fall-
  // through groups`.
  interface CaseGroup {
    readonly labels: readonly Fragment[];
    readonly bodyCel: Fragment;
  }
  const groups: CaseGroup[] = [];
  let defaultCel: Fragment | null = null;
  const returnBodies: ts.Expression[] = [];
  let pendingLabelClauses: ts.CaseClause[] = [];

  for (const clause of clauses) {
    if (ts.isCaseClause(clause) && clause.statements.length === 0) {
      pendingLabelClauses.push(clause);
      continue;
    }

    const body = extractCaseReturn(clause, ctx);
    if (body === null) return null;
    const bodyCel = emit(body, ctx);
    returnBodies.push(body);

    if (ts.isDefaultClause(clause)) {
      if (pendingLabelClauses.length > 0) {
        // Labels that fall through into `default` are unreachable —
        // `default` already matches them. The author almost certainly
        // either forgot a return on the labels or attached them to the
        // wrong arm. Report and bail rather than emit dead CEL.
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.UNREACHABLE_CASE_FALLTHROUGH,
            "Case label(s) fall through into `default`; they would never match because `default` already covers them. Add a `return …;` to make the labels reach a real arm, or remove them.",
            pendingLabelClauses[0] ?? clause
          )
        );
        return null;
      }
      if (defaultCel !== null) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`switch` can have at most one `default` clause.",
            clause
          )
        );
        return null;
      }
      defaultCel = bodyCel;
      continue;
    }

    // CaseClause with a body. Collect this clause's label plus any
    // pending fallthrough labels into a single group.
    const labelClauses = [...pendingLabelClauses, clause];
    pendingLabelClauses = [];

    const labels: Fragment[] = [];
    for (const lc of labelClauses) {
      if (
        boolDispatch &&
        !typeAllowsBooleanCondition(ctx.checker, lc.expression)
      ) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`switch (true)` case labels must be statically boolean in celscript. JavaScript truthiness in case predicates has no CEL equivalent.",
            lc.expression,
          ),
        );
        return null;
      }
      const label = boolDispatch
        ? emit(lc.expression, ctx)
        : caseLabelCel(lc.expression, ctx);
      if (label === null) return null;
      labels.push(label);
    }
    groups.push({ labels, bodyCel });
  }

  if (pendingLabelClauses.length > 0) {
    // Pending fallthrough labels with no terminating arm — the switch
    // ends without a return for these labels. The required-default check
    // below also catches the no-default case, but this gives a more
    // specific message for "you forgot a return on the trailing labels".
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Trailing `case` label(s) have no body — every fallthrough chain must terminate in a `return <expression>;` clause.",
        pendingLabelClauses[0] ?? sw
      )
    );
    return null;
  }

  if (defaultCel === null) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "`switch` must include a `default` clause — the chain of ternaries needs a terminal fallback.",
        sw
      )
    );
    return null;
  }
  if (!validateSwitchReturnBranches(sw, returnBodies, ctx)) {
    return null;
  }

  let out: Fragment = defaultCel;
  const discrCel = boolDispatch ? null : emit(sw.expression, ctx);
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (!g) continue;
    const condition = buildGroupCondition(g.labels, discrCel, boolDispatch);
    out = compose(condition, " ? ", g.bodyCel, " : ", out);
  }
  return wrap(out, locOf(sw));
}

/**
 * Build the boolean condition that fires a switch arm. With a single label
 * the shape is unchanged from the pre-fallthrough emitter (`<discr> == <L>`
 * or just `<C>` in `switch(true)` mode). With multiple labels (a fall-
 * through group) the per-label tests are OR'd together inside parens for
 * readability — the `?:` operator already binds tighter than `||` in CEL,
 * but the parens make the grouping explicit and match what a human author
 * would write.
 */
function buildGroupCondition(
  labels: readonly Fragment[],
  discrCel: Fragment | null,
  boolDispatch: boolean,
): Fragment {
  // Callers MUST pass at least one label — an empty group can't reach
  // this function (the grouping logic in tryLiftSwitch only invokes us
  // for non-empty arms, and the trailing-fallthrough check rejects
  // empty terminal groups). An explicit throw surfaces an unexpected
  // empty group as a real bug instead of silently coercing it to
  // `"false"` and emitting wrong CEL.
  if (labels.length === 1) {
    const only = labels[0];
    if (only === undefined) {
      throw new Error(
        "buildGroupCondition: invariant violation — empty label group",
      );
    }
    return boolDispatch || discrCel === null
      ? only
      : compose(discrCel, " == ", only);
  }
  const tests: Fragment[] = boolDispatch || discrCel === null
    ? labels.slice()
    : labels.map((l) => compose(discrCel, " == ", l));
  return compose("(", interleaveJoin(tests, " || "), ")");
}

/**
 * Pull the return-expression out of a `case` / `default` clause. The clause
 * may have either `return EXPR;` directly or `{ return EXPR; }` as a block.
 * Anything else (multiple statements, a non-return statement, a bare
 * `return;`) gets a diagnostic.
 */
function extractCaseReturn(
  clause: ts.CaseOrDefaultClause,
  ctx: EmitContext
): ts.Expression | null {
  const stmts = clause.statements;
  let stmt: ts.Statement | undefined = stmts[0];
  if (stmts.length === 1 && stmt && ts.isBlock(stmt) && stmt.statements.length === 1) {
    stmt = stmt.statements[0];
  }
  if (stmts.length !== 1 || !stmt || !ts.isReturnStatement(stmt) || !stmt.expression) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Each `case` / `default` must be exactly `return <expression>;` (a `{ return … }` block is fine). Fallthrough, multiple statements, and bare `return;` aren't supported.",
        clause
      )
    );
    return null;
  }
  return stmt.expression;
}

/**
 * Validate a case label is a literal whose CEL emission is well-defined,
 * then return its CEL source. Supported labels: string / number / boolean /
 * null literals. Identifier references and non-literal expressions are
 * rejected — the lift needs `discr == LABEL` to be statically checkable.
 */
function caseLabelCel(label: ts.Expression, ctx: EmitContext): Fragment | null {
  if (ts.isStringLiteralLike(label)) {
    if (!requireCelRepresentableText(label.text, label, ctx)) return null;
    return frag(JSON.stringify(label.text), locOf(label));
  }
  if (ts.isNumericLiteral(label)) return emitNumericLiteral(label, ctx);
  if (label.kind === ts.SyntaxKind.TrueKeyword) return frag("true", locOf(label));
  if (label.kind === ts.SyntaxKind.FalseKeyword) return frag("false", locOf(label));
  if (label.kind === ts.SyntaxKind.NullKeyword) return frag("null", locOf(label));
  // Unary `-NumericLiteral` (e.g. `case -1:`) is also a literal in spirit
  // but TS parses it as a PrefixUnaryExpression; recurse one level.
  if (
    ts.isPrefixUnaryExpression(label) &&
    label.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(label.operand)
  ) {
    const operand = emitNumericLiteral(label.operand, ctx);
    if (operand.cel === "") return EMPTY_FRAGMENT;
    return frag(`-${operand.cel}`, locOf(label));
  }
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "`case` labels must be literal values (string / number / boolean / null). Computed labels can't be checked at compile time.",
      label
    )
  );
  return null;
}

function parseLoopVariable(
  loop: ts.ForOfStatement | ts.ForInStatement,
  ctx: EmitContext
): { readonly name: string; readonly nameNode: ts.Identifier } | null {
  const init = loop.initializer;
  if (!ts.isVariableDeclarationList(init) || !(init.flags & ts.NodeFlags.Const)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Loop variable must be declared with `const` — celscript bindings are immutable.",
        init
      )
    );
    return null;
  }
  if (init.declarations.length !== 1) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Loop must declare exactly one variable.",
        init
      )
    );
    return null;
  }
  const decl = init.declarations[0];
  if (!decl) {
    ctx.diagnostics.push(
      diag(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX, "Empty loop declaration.", init)
    );
    return null;
  }
  if (
    ts.isObjectBindingPattern(decl.name) ||
    ts.isArrayBindingPattern(decl.name)
  ) {
    // CEL macros bind one identifier; destructuring would need to happen
    // inside the lifted predicate, which collides with the lift's
    // structural recognition (`if (cond) return …;`). Reject and redirect
    // to the equivalent in-body destructure.
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DESTRUCTURE_IN_MACRO_CALLBACK,
        "Destructuring isn't supported in the loop variable — CEL macros bind one name. Bind a single identifier and destructure inside the loop body.",
        decl.name
      )
    );
    return null;
  }
  if (!ts.isIdentifier(decl.name)) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Loop variable must be a single identifier.",
        decl.name
      )
    );
    return null;
  }
  return { name: decl.name.text, nameNode: decl.name };
}

/**
 * Lower an IIFE `((P1, …) => body)(A1, …)` into a nested `cel.bind` chain:
 *
 *   cel.bind(P1, A1, cel.bind(P2, A2, … body))
 *
 * Each parameter becomes a binding scoped over the rest of the chain and
 * the body — same semantics as `const P1 = A1; const P2 = A2; …; return body;`
 * inside a block-bodied arrow. Reuses `emitWithBindingsAround` so the body
 * can be either an expression or a block (which itself can contain const
 * declarations or a Tier 3 macro-lift loop).
 *
 * Rejections:
 *  - parameter count ≠ argument count
 *  - destructuring or rest parameters
 *  - parameter default values (would be evaluated lazily in JS but eagerly here)
 */
function emitIIFE(
  arrow: ts.ArrowFunction,
  call: ts.CallExpression,
  ctx: EmitContext
): Fragment {
  // Validate each parameter's shape first. Rest / default / nested all
  // carry their own diagnostic; rest in particular needs to fire before
  // the arg-count check since rest collapses many args into one parameter.
  for (const p of arrow.parameters) {
    if (p.dotDotDotToken) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "Rest parameters (`...args`) aren't supported in IIFEs — CEL has no variadic call form.",
          p
        )
      );
      return EMPTY_FRAGMENT;
    }
    if (p.initializer) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "Default parameter values aren't supported in IIFEs — pass the value explicitly at the call site.",
          p.initializer
        )
      );
      return EMPTY_FRAGMENT;
    }
    // Destructured parameters are accepted; the shape is validated when
    // the parameter is expanded below.
  }

  if (arrow.parameters.length !== call.arguments.length) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `IIFE argument count (${String(call.arguments.length)}) doesn't match parameter count (${String(arrow.parameters.length)}). Each parameter must receive exactly one argument.`,
        call
      )
    );
    return EMPTY_FRAGMENT;
  }

  const bindings: ConstBinding[] = [];
  for (let i = 0; i < arrow.parameters.length; i++) {
    const p = arrow.parameters[i];
    const a = call.arguments[i];
    if (!p || !a) continue;
    if (ts.isIdentifier(p.name)) {
      if (!validateCelBindingName(p.name.text, "IIFE parameter", p.name, ctx)) {
        return EMPTY_FRAGMENT;
      }
      // Anchor the synthetic cel.bind scaffolding to the parameter
      // declaration so consumers can map the bind back to the IIFE's
      // parameter syntax. The init fragment (call-site argument) keeps
      // its own attribution.
      bindings.push({ name: p.name.text, source: a, anchor: p });
      continue;
    }
    if (ts.isObjectBindingPattern(p.name) || ts.isArrayBindingPattern(p.name)) {
      const expanded = expandDestructuringBinding(p.name, a, ctx);
      if (!expanded) return EMPTY_FRAGMENT;
      bindings.push(...expanded);
      continue;
    }
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Unsupported parameter shape in IIFE.",
        p.name
      )
    );
    return EMPTY_FRAGMENT;
  }

  const body = arrow.body;
  let result = emitWithBindingsAround(
    bindings,
    () => (ts.isBlock(body) ? lowerBlock(body, ctx) : emit(body, ctx)),
    ctx
  );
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
 * If `expr` is a call of the form `Object.keys(<map>)` with exactly one
 * argument, return that argument. Otherwise return `null`.
 *
 * Used to rewrite the receiver of method calls / property accesses so the
 * order-insensitive `Object.keys(m).METHOD(...)` idioms flow through existing
 * map-method dispatchers. The caller rejects list-producing key methods.
 */
function objectKeysArgument(expr: ts.Expression): ts.Expression | null {
  if (!ts.isCallExpression(expr)) return null;
  if (!ts.isPropertyAccessExpression(expr.expression)) return null;
  const callee = expr.expression;
  if (!ts.isIdentifier(callee.expression)) return null;
  if (callee.expression.text !== "Object" || callee.name.text !== "keys") return null;
  if (expr.arguments.length !== 1) return null;
  return expr.arguments[0] ?? null;
}

function validateObjectKeysReceiver(
  expr: ts.Expression,
  node: ts.Node,
  ctx: EmitContext,
): boolean {
  if (typeHasObjectKeysReceiverSemantics(ctx.checker, expr)) return true;
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "`Object.keys(...)` lifts require a statically map/object-shaped receiver. JavaScript returns string property names for arrays and strings, but the CEL lowering iterates or tests map keys directly.",
      node,
    ),
  );
  return false;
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
function rejectMixedIntDoubleBinaryOp(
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

function validateBinaryPlus(node: ts.BinaryExpression, ctx: EmitContext): boolean {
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

function validateBinaryNumericOperator(node: ts.BinaryExpression, ctx: EmitContext): boolean {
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

function validateConditionalBranches(node: ts.ConditionalExpression, ctx: EmitContext): boolean {
  if (conditionalBranchesHaveCompatibleCelType(ctx.checker, node.whenTrue, node.whenFalse)) {
    return true;
  }
  const trueType = ctx.checker.typeToString(ctx.checker.getTypeAtLocation(node.whenTrue));
  const falseType = ctx.checker.typeToString(ctx.checker.getTypeAtLocation(node.whenFalse));
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `CEL ternary branches must share a compatible result type. TypeScript allows \`${trueType} | ${falseType}\`, but CEL conditionals type-check as one result type; rewrite the branches to return the same CEL value family.`,
      node,
    ),
  );
  return false;
}

function validateNullishCoalescingBranches(node: ts.BinaryExpression, ctx: EmitContext): boolean {
  if (nullishBranchesHaveCompatibleCelType(ctx.checker, node.left, node.right)) {
    return true;
  }
  const leftType = ctx.checker.typeToString(ctx.checker.getTypeAtLocation(node.left));
  const fallbackType = ctx.checker.typeToString(ctx.checker.getTypeAtLocation(node.right));
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      `CEL nullish coalescing lowers to a conditional, so the non-nullish left value and fallback must share a compatible result type. TypeScript allows \`${leftType} | ${fallbackType}\`, but CEL conditionals type-check as one result type.`,
      node.operatorToken,
    ),
  );
  return false;
}

function isAllowedBrandedPlus(left: ts.Type, right: ts.Type): boolean {
  return (
    (isBrandedType(left, "Timestamp") && isBrandedType(right, "Duration")) ||
    (isBrandedType(left, "Duration") && isBrandedType(right, "Duration")) ||
    (isBrandedType(left, "Bytes") && isBrandedType(right, "Bytes"))
  );
}

function isAllowedBrandedMinus(left: ts.Type, right: ts.Type): boolean {
  return (
    (isBrandedType(left, "Timestamp") && isBrandedType(right, "Timestamp")) ||
    (isBrandedType(left, "Timestamp") && isBrandedType(right, "Duration")) ||
    (isBrandedType(left, "Duration") && isBrandedType(right, "Duration"))
  );
}

function typeWithBaseConstraint(checker: ts.TypeChecker, t: ts.Type): ts.Type {
  return checker.getBaseConstraintOfType(t) ?? t;
}

function typeHasAnyBrandedCelType(checker: ts.TypeChecker, t: ts.Type): boolean {
  return (
    typeCanBeBrandedType(t, "Timestamp", checker) ||
    typeCanBeBrandedType(t, "Duration", checker) ||
    typeCanBeBrandedType(t, "Bytes", checker)
  );
}

function typeCanBeBrandedType(
  t: ts.Type,
  brandName: "Timestamp" | "Duration" | "Bytes",
  checker?: ts.TypeChecker,
): boolean {
  if (isBrandedType(t, brandName)) return true;
  const constraint = checker?.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) return typeCanBeBrandedType(constraint, brandName, checker);
  if (t.isUnion()) return t.types.some((part) => typeCanBeBrandedType(part, brandName, checker));
  if (t.isIntersection()) {
    return t.types.some((part) => typeCanBeBrandedType(part, brandName, checker));
  }
  return false;
}

function validateSwitchReturnBranches(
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

function validateDestructuringDefault(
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

function conditionalBranchesHaveCompatibleCelType(
  checker: ts.TypeChecker,
  whenTrue: ts.Expression,
  whenFalse: ts.Expression,
): boolean {
  const trueType = checker.getTypeAtLocation(whenTrue);
  const falseType = checker.getTypeAtLocation(whenFalse);
  return typesHaveCompatibleCelFamilies(checker, trueType, falseType);
}

function nullishBranchesHaveCompatibleCelType(
  checker: ts.TypeChecker,
  left: ts.Expression,
  fallback: ts.Expression,
): boolean {
  const leftType = checker.getTypeAtLocation(left);
  const fallbackType = checker.getTypeAtLocation(fallback);
  return typesHaveCompatibleCelFamilies(checker, leftType, fallbackType);
}

function typesHaveCompatibleCelFamilies(
  checker: ts.TypeChecker,
  leftType: ts.Type,
  rightType: ts.Type,
): boolean {
  if (isOpaqueType(leftType) || isOpaqueType(rightType)) return true;

  const leftFamilies = celResultFamilies(checker, leftType, new Set());
  const rightFamilies = celResultFamilies(checker, rightType, new Set());
  if (leftFamilies === null || rightFamilies === null) return true;

  const leftNonNull = withoutNullFamily(leftFamilies);
  const rightNonNull = withoutNullFamily(rightFamilies);
  if (leftNonNull.size === 0 || rightNonNull.size === 0) return true;
  return setsEqual(leftNonNull, rightNonNull);
}

function commonKnownCelResultFamilies(
  checker: ts.TypeChecker,
  expressions: readonly ts.Expression[],
): Set<CelResultFamily> | false | null {
  let expected: Set<CelResultFamily> | null = null;
  for (const expression of expressions) {
    const type = checker.getTypeAtLocation(expression);
    if (isOpaqueType(type)) return null;

    const families = celResultFamilies(checker, type, new Set());
    if (families === null) return null;

    const nonNull = withoutNullFamily(families);
    if (nonNull.size === 0) continue;
    if (expected === null) {
      expected = nonNull;
      continue;
    }
    if (!setsEqual(expected, nonNull)) return false;
  }
  return expected;
}

type CelResultFamily =
  | "string"
  | "number"
  | "boolean"
  | "null"
  | "list"
  | "object"
  | "timestamp"
  | "duration"
  | "bytes";

function celResultFamilies(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): Set<CelResultFamily> | null {
  if (seen.has(t)) return null;
  seen.add(t);
  if (isOpaqueType(t)) return null;
  if (t.isUnion()) {
    const result = new Set<CelResultFamily>();
    for (const part of t.types) {
      const partFamilies = celResultFamilies(checker, part, new Set(seen));
      if (partFamilies === null) return null;
      for (const family of partFamilies) result.add(family);
    }
    return result;
  }
  if (isBrandedType(t, "Timestamp")) return new Set(["timestamp"]);
  if (isBrandedType(t, "Duration")) return new Set(["duration"]);
  if (isBrandedType(t, "Bytes")) return new Set(["bytes"]);
  if (t.isIntersection()) {
    const result = new Set<CelResultFamily>();
    for (const part of t.types) {
      const partFamilies = celResultFamilies(checker, part, new Set(seen));
      if (partFamilies === null) continue;
      for (const family of partFamilies) result.add(family);
    }
    return result.size === 0 ? null : result;
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return celResultFamilies(checker, constraint, seen);
  }
  if (t.flags & ts.TypeFlags.StringLike) return new Set(["string"]);
  if (t.flags & ts.TypeFlags.NumberLike) return new Set(["number"]);
  if (t.flags & ts.TypeFlags.BooleanLike) return new Set(["boolean"]);
  if (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) {
    return new Set(["null"]);
  }
  if (typeHasKnownListSemanticsType(checker, t, new Set())) return new Set(["list"]);
  if (t.flags & ts.TypeFlags.Object) return new Set(["object"]);
  return null;
}

function withoutNullFamily(families: Set<CelResultFamily>): Set<CelResultFamily> {
  return new Set([...families].filter((family) => family !== "null"));
}

function setsEqual<T>(left: Set<T>, right: Set<T>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) return false;
  }
  return true;
}

/**
 * Detect `typeof X === "T"` / `typeof X !== "T"` and the reversed forms
 * `"T" === typeof X`. Returns the operand and the tag string when the
 * pattern matches, else null.
 */
function matchTypeOfEquality(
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

function isOptionalChainNullStrictComparison(node: ts.BinaryExpression): boolean {
  const left = unwrapTypeOnlySyntax(node.left);
  const right = unwrapTypeOnlySyntax(node.right);
  return (
    (isNullLiteralExpression(left) && isOptionalChainResultExpression(right)) ||
    (isOptionalChainResultExpression(left) && isNullLiteralExpression(right))
  );
}

function isNullLiteralExpression(expr: ts.Expression): boolean {
  return expr.kind === ts.SyntaxKind.NullKeyword;
}

function isOptionalChainResultExpression(expr: ts.Expression): boolean {
  // Only reject when the optional chain's result is compared directly.
  // Expressions that intentionally normalize the chain first, like
  // `(a?.b ?? null) === null`, keep their authored null-handling semantics.
  return (
    (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) &&
    isOutermostOptionalChain(expr)
  );
}

function unwrapTypeOnlySyntax(expr: ts.Expression): ts.Expression {
  let current = unwrapParens(expr);
  for (;;) {
    if (
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isSatisfiesExpression(current)
    ) {
      current = unwrapParens(current.expression);
    } else {
      return current;
    }
  }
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
function emitTypeOfCheck(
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

function unwrapParens(expr: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expr)) {
    expr = expr.expression;
  }
  return expr;
}

function unwrapTransparentExpression(expr: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isSatisfiesExpression(expr)
  ) {
    expr = expr.expression;
  }
  return expr;
}

function isContextParamReference(expr: ts.Expression, ctx: EmitContext): boolean {
  const unwrapped = unwrapTransparentExpression(expr);
  return (
    ctx.contextParamName !== undefined &&
    ts.isIdentifier(unwrapped) &&
    unwrapped.text === ctx.contextParamName &&
    !ctx.boundIdentifiers.has(unwrapped.text)
  );
}

function contextParamNameForMessage(ctx: EmitContext): string {
  return ctx.contextParamName ?? "ctx";
}

function contextFieldExample(ctx: EmitContext, field: string): string {
  return `${contextParamNameForMessage(ctx)}.${field}`;
}

function rootContextOptionalChainDiagnostic(
  node: ts.Node,
  ctx: EmitContext,
): Diagnostic {
  return diag(
    DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
    `Optional chaining cannot start at the bound context parameter because celscript strips that root from CEL. Reference a field directly, such as \`${contextFieldExample(ctx, "user")}\`, then optional-chain from that field if needed.`,
    node,
  );
}

function boolLiteralValue(expr: ts.Expression | undefined): boolean | undefined {
  if (!expr) return undefined;
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return false;
  return undefined;
}

function extractIfReturnBool(stmt: ts.Statement): boolean | undefined {
  if (ts.isBlock(stmt)) {
    if (stmt.statements.length !== 1) return undefined;
    const only = stmt.statements[0];
    if (!only) return undefined;
    return extractIfReturnBool(only);
  }
  if (!ts.isReturnStatement(stmt)) return undefined;
  return boolLiteralValue(stmt.expression);
}

function diag(
  code: DiagnosticCode,
  message: string,
  node: ts.Node,
  helpUri?: string,
): Diagnostic {
  return createDiagnostic(
    code,
    message,
    { start: node.getStart(), end: node.getEnd() },
    "error",
    helpUri,
  );
}

/**
 * True iff `node` is the outermost element of an optional chain — i.e. it
 * carries the `OptionalChain` node flag and its parent does not. The
 * outermost is the only place where we emit the guarded expression; inner
 * chain nodes are folded into the outermost's lowering via direct AST walk.
 */
function isOutermostOptionalChain(node: ts.Node): boolean {
  if (!(node.flags & ts.NodeFlags.OptionalChain)) return false;
  return !(node.parent.flags & ts.NodeFlags.OptionalChain);
}

type ChainStep =
  | {
      readonly kind: "prop";
      readonly name: string;
      readonly optional: boolean;
      /** The PropertyAccessExpression containing this step — anchors the
       *  optional bind wrapper at the `?.` operator position. */
      readonly accessNode: ts.PropertyAccessExpression;
      /** The identifier carrying the member name (for leaf attribution). */
      readonly nameNode: ts.Node;
    }
  | {
      readonly kind: "index";
      readonly index: Fragment;
      readonly optional: boolean;
      /** The ElementAccessExpression containing this step — anchors the
       *  optional bind wrapper at the `?.` operator position. */
      readonly accessNode: ts.ElementAccessExpression;
    };

/**
 * Lower an optional chain (one or more `?.` accesses) into a `cel.bind`-
 * guarded expression. Walks down from the outermost chain node, collecting
 * each access step with its optionality, until it reaches the receiver (the
 * first node without the `OptionalChain` flag). The output binds each
 * receiver-of-an-optional-step to a fresh name and returns `null` when that
 * name is null, threading the bound name through subsequent steps.
 *
 * Example: `a?.b?.c` lowers to
 *   `cel.bind(__t1, a, __t1 == null ? null :
 *     cel.bind(__t2, __t1.b, __t2 == null ? null : __t2.c))`
 *
 * Example: `a?.b.c` (chain continues without further `?.`) lowers to
 *   `cel.bind(__t1, a, __t1 == null ? null : __t1.b.c)`
 *
 * Steps after a non-optional access fold into the previous step's expression
 * — they don't introduce a new `cel.bind`.
 */
function emitOptionalChain(
  top: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  ctx: EmitContext
): Fragment {
  const steps: ChainStep[] = [];
  let cursor: ts.Node = top;
  while (
    (ts.isPropertyAccessExpression(cursor) || ts.isElementAccessExpression(cursor)) &&
    cursor.flags & ts.NodeFlags.OptionalChain
  ) {
    const optional = cursor.questionDotToken !== undefined;
    if (ts.isPropertyAccessExpression(cursor)) {
      steps.unshift({
        kind: "prop",
        name: cursor.name.text,
        optional,
        accessNode: cursor,
        nameNode: cursor.name,
      });
    } else {
      if (!validateElementAccessIndex(cursor, ctx)) return EMPTY_FRAGMENT;
      steps.unshift({
        kind: "index",
        index: emit(cursor.argumentExpression, ctx),
        optional,
        accessNode: cursor,
      });
    }
    cursor = cursor.expression;
  }
  if (isContextParamReference(cursor as ts.Expression, ctx)) {
    ctx.diagnostics.push(rootContextOptionalChainDiagnostic(top, ctx));
    return EMPTY_FRAGMENT;
  }
  const receiver = emit(cursor as ts.Expression, ctx);
  const cheap = isTrivialReceiverExpression(cursor as ts.Expression);
  return parenthesizeForContext(buildChain(receiver, steps, ctx, cheap), top);
}

/**
 * Variant of `emitOptionalChain` used at the `a?.b ?? d` seam. Substitutes
 * the `??` fallback `d` in place of `null` at every short-circuit point
 * (each `?.` step's null branch and the final value's null check), so the
 * whole `optional-chain ?? d` expression flattens into a single guarded
 * chain instead of two stacked `cel.bind`s.
 *
 * Compared to the naive composition (Batch M behavior):
 *
 *   a?.b ?? d
 *   →  cel.bind(__t1, cel.bind(__t2, a, __t2 == null ? null : __t2.b),
 *        __t1 == null ? d : __t1)
 *
 * vs. Batch P:
 *
 *   →  cel.bind(__t1, a, __t1 == null ? d : (__t1.b == null ? d : __t1.b))
 *
 * Same number of null checks; one fewer `cel.bind` and the structure mirrors
 * the source. The fallback is inlined textually at each substitution point —
 * CEL has no side effects so repeated evaluation is purely a code-size cost.
 */
function emitOptionalChainWithFallback(
  top: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  fallback: Fragment,
  outerNode: ts.BinaryExpression,
  ctx: EmitContext
): Fragment {
  const steps: ChainStep[] = [];
  let cursor: ts.Node = top;
  while (
    (ts.isPropertyAccessExpression(cursor) || ts.isElementAccessExpression(cursor)) &&
    cursor.flags & ts.NodeFlags.OptionalChain
  ) {
    const optional = cursor.questionDotToken !== undefined;
    if (ts.isPropertyAccessExpression(cursor)) {
      steps.unshift({
        kind: "prop",
        name: cursor.name.text,
        optional,
        accessNode: cursor,
        nameNode: cursor.name,
      });
    } else {
      if (!validateElementAccessIndex(cursor, ctx)) return EMPTY_FRAGMENT;
      steps.unshift({
        kind: "index",
        index: emit(cursor.argumentExpression, ctx),
        optional,
        accessNode: cursor,
      });
    }
    cursor = cursor.expression;
  }
  if (isContextParamReference(cursor as ts.Expression, ctx)) {
    ctx.diagnostics.push(rootContextOptionalChainDiagnostic(top, ctx));
    return EMPTY_FRAGMENT;
  }
  const receiver = emit(cursor as ts.Expression, ctx);
  const cheap = isTrivialReceiverExpression(cursor as ts.Expression);
  return parenthesizeForContext(
    wrap(
      buildChainWithFallback(receiver, steps, fallback, ctx, cheap),
      locOf(outerNode),
      { synthetic: true },
    ),
    outerNode,
  );
}

function buildChainWithFallback(
  receiver: Fragment,
  steps: readonly ChainStep[],
  fallback: Fragment,
  ctx: EmitContext,
  cheapReceiver: boolean,
): Fragment {
  if (steps.length === 0) {
    // Final null check on the chain's value — inlined (not bound) so the
    // whole seam stays at one fewer `cel.bind` than the unfused form.
    return compose("(", receiver, " == null ? ", fallback, " : ", receiver, ")");
  }
  const [step, ...rest] = steps;
  if (!step) return receiver;
  if (step.optional) {
    // Cheap receiver: repeat its text in the guard instead of binding —
    // see buildChain.
    if (cheapReceiver) {
      const innerRaw = buildChainWithFallback(
        applyStep(receiver, step),
        rest,
        fallback,
        ctx,
        true,
      );
      const inner =
        celLoosestTopLevelTier(innerRaw.cel) === 0
          ? compose("(", innerRaw, ")")
          : innerRaw;
      return wrap(
        compose(receiver, " == null ? ", fallback, " : ", inner),
        locOf(step.accessNode),
        { synthetic: true },
      );
    }
    const name = freshBindName(ctx);
    const innerRaw = buildChainWithFallback(
      applyStep(frag(name, locOf(step.accessNode), { synthetic: true }), step),
      rest,
      fallback,
      ctx,
      true,
    );
    const inner =
      celLoosestTopLevelTier(innerRaw.cel) === 0
        ? compose("(", innerRaw, ")")
        : innerRaw;
    return wrap(
      compose(
        "cel.bind(",
        name,
        ", ",
        receiver,
        ", ",
        name,
        " == null ? ",
        fallback,
        " : ",
        inner,
        ")",
      ),
      locOf(step.accessNode),
      { synthetic: true },
    );
  }
  return buildChainWithFallback(applyStep(receiver, step), rest, fallback, ctx, cheapReceiver);
}

function buildChain(
  receiver: Fragment,
  steps: readonly ChainStep[],
  ctx: EmitContext,
  cheapReceiver: boolean,
): Fragment {
  if (steps.length === 0) return receiver;
  const [step, ...rest] = steps;
  if (!step) return receiver;
  if (step.optional) {
    // Cheap receiver (trivial root expression, or a previously-bound __tN
    // threaded through earlier steps): CEL is side-effect-free, so the
    // guard can repeat the receiver text instead of binding it —
    // `user == null ? null : user.role`. The inner continuation is
    // parenthesized when it is itself a guarded ternary, mirroring the
    // seam-fused style.
    if (cheapReceiver) {
      const inner = buildChain(applyStep(receiver, step), rest, ctx, true);
      const innerWrapped =
        celLoosestTopLevelTier(inner.cel) === 0
          ? compose("(", inner, ")")
          : inner;
      return wrap(
        compose(receiver, " == null ? null : ", innerWrapped),
        locOf(step.accessNode),
        { synthetic: true },
      );
    }
    // Non-trivial receiver: bind once. The bound name is itself cheap, so
    // the rest of the chain continues bind-free.
    const name = freshBindName(ctx);
    const innerRaw = buildChain(
      applyStep(frag(name, locOf(step.accessNode), { synthetic: true }), step),
      rest,
      ctx,
      true,
    );
    const inner =
      celLoosestTopLevelTier(innerRaw.cel) === 0
        ? compose("(", innerRaw, ")")
        : innerRaw;
    return wrap(
      compose(
        "cel.bind(",
        name,
        ", ",
        receiver,
        ", ",
        name,
        " == null ? null : ",
        inner,
        ")",
      ),
      locOf(step.accessNode),
      { synthetic: true },
    );
  }
  return buildChain(applyStep(receiver, step), rest, ctx, cheapReceiver);
}

function applyStep(
  receiver: Fragment,
  step: ChainStep,
): Fragment {
  if (step.kind === "prop") {
    // Mirror `concatMember`: names that can't be CEL `.field` selectors
    // (reserved words) lower to the equivalent index step instead.
    if (!isValidCelIdentifier(step.name)) {
      const quotedFrag = frag(JSON.stringify(step.name), locOf(step.nameNode));
      return compose(receiver, "[", quotedFrag, "]");
    }
    const nameFrag = frag(step.name, locOf(step.nameNode));
    return receiver.cel === "" ? nameFrag : compose(receiver, ".", nameFrag);
  }
  return receiver.cel === ""
    ? compose("[", step.index, "]")
    : compose(receiver, "[", step.index, "]");
}

/**
 * True iff `t` is a statically known map whose declared keys are strings —
 * a `Record<string, T>`, an inline `{[k: string]: T}` index signature, or
 * any object whose only declared index signature is over strings. List-like
 * types (arrays, tuples, anything with a numeric index signature), string
 * types, branded scalars, and opaque (`any` / `unknown` / `never`) types
 * are excluded so this only fires when we are certain CEL would see a
 * string-keyed map and would not perform JavaScript's `ToPropertyKey`
 * coercion.
 *
 * Used by `validateElementAccessIndex` to reject `record[<non-string>]`
 * before lowering, mirroring the existing `<non-string> in record`
 * rejection.
 */
function typeIsStringKeyMapReceiver(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type> = new Set<ts.Type>(),
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (
    isBrandedType(t, "Timestamp") ||
    isBrandedType(t, "Duration") ||
    isBrandedType(t, "Bytes")
  ) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeIsStringKeyMapReceiver(checker, part, new Set(seen)),
    );
  }
  // Intersections are NOT split per-constituent. A naive `some(...)` would
  // misclassify `Record<string, T> & number[]` (or any intersection that
  // also carries a numeric index signature / array-like behavior) as a
  // string-key map, causing false-positive rejections of valid list-style
  // element access. Instead, let the intersection fall through to the
  // index-signature checks below, which TypeScript computes on the combined
  // intersection type — so a numeric index signature contributed by *any*
  // constituent disqualifies the receiver.
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeIsStringKeyMapReceiver(checker, constraint, seen);
  }
  if (checker.isArrayType(t) || checker.isTupleType(t)) return false;
  if (isAssignableToString(t)) return false;
  // Accept both plain object types (`Object` flag) and intersections
  // (`Intersection` flag). For intersections, TypeScript computes combined
  // index signatures, so the checks below see the merged numeric/string
  // index info from every constituent.
  if (
    (t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) === 0
  ) {
    return false;
  }
  // A numeric index signature on the (possibly combined intersection) type
  // means the receiver is numeric-indexable, so element access by number is
  // valid and must not be rejected.
  if (checker.getIndexTypeOfType(t, ts.IndexKind.Number) !== undefined) {
    return false;
  }
  return checker.getIndexTypeOfType(t, ts.IndexKind.String) !== undefined;
}

// JS accepts `arr[-1]` / `arr[1.5]` as ordinary property lookups that
// typically evaluate to `undefined`; CEL sequence indexes are real list/string
// indexes and must be non-negative integers. Only reject when the bad index is
// static and the receiver is known to be a sequence, preserving map lookups and
// the untyped fallback.
function validateElementAccessIndex(
  node: ts.ElementAccessExpression,
  ctx: EmitContext
): boolean {
  const receiverType = ctx.checker.getTypeAtLocation(node.expression);

  // JavaScript coerces every property key through `ToPropertyKey`, so
  // `record[0]` and `record[true]` look up `record["0"]` and `record["true"]`.
  // CEL map indexing has no such coercion — `map[int]` against a CEL map
  // whose keys are declared as strings errors at evaluation time. Reject
  // when the receiver is statically a string-key map (object/Record with a
  // string index signature, no number index signature) and the index is
  // statically not string-typed.
  if (typeIsStringKeyMapReceiver(ctx.checker, receiverType)) {
    if (!typeHasStringValueSemantics(ctx.checker, node.argumentExpression)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "Element access on a string-key map receiver requires a statically string-typed or opaque index. JavaScript coerces non-string property keys through `ToPropertyKey`, so `record[0]` looks up `record[\"0\"]`, but CEL `map[int]` against a string-keyed map errors at evaluation time. Use a statically string-typed key — a string literal (`record[\"0\"]`), a string-typed field, or `record[String(i)]` when `i` is statically numeric (the `String(...)` cast is only accepted for statically string/number/boolean operands).",
          node.argumentExpression,
          DIVERGENCE_DOCS.mapKeyCoercion,
        ),
      );
      return false;
    }
  }

  const literalIndex = staticNumericLiteralValue(node.argumentExpression);

  // Negative or fractional literal index on a typed sequence (array, tuple,
  // or string): JavaScript treats those as object-property lookups that
  // typically evaluate to `undefined`, while CEL sequence indexes must be
  // non-negative integers. This rejection runs first so the user gets the
  // more specific "non-negative integer" diagnostic before the broader
  // string-receiver rejection below.
  if (
    literalIndex !== null &&
    (!Number.isInteger(literalIndex) || literalIndex < 0) &&
    typeHasSequenceIndexSemantics(ctx.checker, receiverType)
  ) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Negative and fractional indexes on array-like or string receivers aren't supported. JavaScript treats them as object-property lookups, while CEL sequence indexes must be non-negative integers.",
        node.argumentExpression
      )
    );
    return false;
  }

  // Element access on a statically string-like receiver: CEL's `_[_]`
  // operator is defined for lists and maps only — there is no
  // `<string>[<int>]` overload. JavaScript indexes a string by UTF-16 code
  // unit and returns a 1-char string (or `""` for out-of-range indexes),
  // while the lowered CEL expression would error at evaluation time. Reject
  // whenever the receiver has a statically known string-like branch.
  if (typeHasStringLengthSemanticsType(ctx.checker, receiverType, new Set())) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        "Element access on a string receiver isn't supported because CEL's `_[_]` operator is only defined for lists and maps. JavaScript indexes a string by UTF-16 code unit while CEL has no `<string>[<int>]` overload, so emitting `s[i]` would error at evaluation time. Use `.charAt(i)` from the CEL strings extension (CEL indexes by Unicode code point) or pre-compute the access outside the CEL zone.",
        node.argumentExpression,
      ),
    );
    return false;
  }

  // A CEL list index must be `int` (`index_list` is `(list, int)`). An
  // integer-valued literal index is fine (emitted as int); a dynamic numeric
  // index would be a `double` at runtime and error. Require explicit int().
  // Use typeHasKnownListSemantics (not typeHasListMethodSemantics) so opaque
  // receivers (`any`/`unknown`) fall through to runtime instead of being
  // wrongly rejected.
  if (typeHasKnownListSemantics(ctx.checker, node.expression)) {
    const index = unwrapParens(node.argumentExpression);
    const literal = staticNumericLiteralValue(index);
    const isIntLiteral = literal !== null && Number.isInteger(literal);
    const isIntCall = ts.isCallExpression(index) && isIntOrUintCallee(index);
    const isOpaque = !typeHasKnownNumberCastSemantics(ctx.checker, index);
    if (!isIntLiteral && !isIntCall && !isOpaque) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "A dynamic list index must be an integer. `number` is a CEL `double`, and CEL list indexing requires `int`. Wrap the index in `int(...)` (note it rounds), e.g. `arr[int(ctx.i)]`.",
          node.argumentExpression,
        ),
      );
      return false;
    }
  }

  if (literalIndex === null) return true;

  if (Number.isInteger(literalIndex) && literalIndex >= 0) {
    if (tupleIndexCanBeAbsent(ctx.checker, receiverType, literalIndex)) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "This tuple index is statically out of range or optional. JavaScript would read `undefined`, while CEL list indexing would fail at runtime; add a default/guard or use an in-range required tuple slot.",
          node.argumentExpression,
        ),
      );
      return false;
    }
    return true;
  }

  return true;
}

function tupleIndexCanBeAbsent(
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

type BitwiseOperandRole = "operand" | "shift-count";

function validateStaticBitwiseBinaryOperands(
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
function validateStaticBitwiseIntegerOperand(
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

function validateStaticLeftShiftResult(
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

function validateStaticRightShiftSign(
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

/**
 * CEL precedence tier of the loosest top-level operator in `cel`
 * (bracket-depth-0, outside string literals), or null when the text is
 * atomic (identifier, member chain, call, index, literal). Tiers follow
 * the CEL grammar: 0 ternary, 1 `||`, 2 `&&`, 3 relations (`==` `!=` `<`
 * `<=` `>` `>=` `in`), 4 additive, 5 multiplicative. The emitter always
 * spaces binary/ternary operators, so a depth-0 scan over space-delimited
 * tokens is exact for our own output.
 */
function celLoosestTopLevelTier(cel: string): number | null {
  if (isFullyWrapped(cel)) return null;
  let depth = 0;
  let inString = false;
  let loosest: number | null = null;
  const tierOf = (tok: string): number | null => {
    switch (tok) {
      case "?":
      case ":":
        return 0;
      case "||":
        return 1;
      case "&&":
        return 2;
      case "==":
      case "!=":
      case "<":
      case "<=":
      case ">":
      case ">=":
      case "in":
        return 3;
      case "+":
      case "-":
        return 4;
      case "*":
      case "/":
      case "%":
        return 5;
      default:
        return null;
    }
  };
  let token = "";
  let prevWasSpace = true;
  for (let i = 0; i <= cel.length; i++) {
    const c = i < cel.length ? cel[i] : " ";
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      token = "";
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      depth++;
      token = "";
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      depth--;
      token = "";
      continue;
    }
    if (c === " ") {
      if (depth === 0 && !prevWasSpace && token !== "") {
        const t = tierOf(token);
        if (t !== null && (loosest === null || t < loosest)) loosest = t;
      }
      token = "";
      prevWasSpace = true;
      continue;
    }
    prevWasSpace = false;
    if (depth === 0) token += c ?? "";
  }
  return loosest;
}

/**
 * CEL precedence tier the expression's surrounding context imposes, or
 * null when the position is delimited (zone top, call argument, list
 * element, map value, ternary branch, …) and any body is safe bare. Walks
 * up through type-only wrappers; an author-written parenthesized
 * expression emits its own parens, so it also returns null. Used wherever
 * a lowering replaces an atomic TS form (a call, a `?.` chain, a `??`)
 * with a body that may bind looser than its surroundings.
 */
/**
 * Parenthesize `result` when its loosest top-level operator binds no
 * tighter than the operator context surrounding `node`. The lowerings
 * that replace an atomic TS form with a non-atomic CEL body (inlined
 * helper bodies, bind-elided chains and `??` ternaries) all route here.
 */
function parenthesizeForContext(result: Fragment, node: ts.Expression): Fragment {
  const contextTier = operandContextTier(node);
  if (contextTier === null) return result;
  const bodyTier = celLoosestTopLevelTier(result.cel);
  if (bodyTier !== null && bodyTier <= contextTier) {
    return compose("(", result, ")");
  }
  return result;
}

function operandContextTier(expr: ts.Expression): number | null {
  let node: ts.Node = expr;
  let parent = node.parent;
  while (
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent) ||
    ts.isTypeAssertionExpression(parent)
  ) {
    node = parent;
    parent = node.parent;
  }
  if (ts.isParenthesizedExpression(parent)) return null;
  if (ts.isBinaryExpression(parent)) {
    switch (parent.operatorToken.kind) {
      case ts.SyntaxKind.BarBarToken:
        return 1;
      case ts.SyntaxKind.AmpersandAmpersandToken:
        return 2;
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      case ts.SyntaxKind.EqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsToken:
      case ts.SyntaxKind.LessThanToken:
      case ts.SyntaxKind.LessThanEqualsToken:
      case ts.SyntaxKind.GreaterThanToken:
      case ts.SyntaxKind.GreaterThanEqualsToken:
      case ts.SyntaxKind.InKeyword:
        return 3;
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.MinusToken:
        return 4;
      default:
        // Multiplicative, bitwise (lowered to math.* calls), and anything
        // else: treat as the tightest binary tier.
        return 5;
    }
  }
  // Unary operators and member/index receivers bind tighter than any
  // binary operator — any non-atomic body needs parens.
  if (ts.isPrefixUnaryExpression(parent)) return 6;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return 6;
  if (ts.isElementAccessExpression(parent) && parent.expression === node) return 6;
  // Ternary: branches are delimited (`?`/`:` bound the body; the false
  // branch absorbs right-associatively), but a ternary-shaped body in the
  // CONDITION would re-associate.
  if (ts.isConditionalExpression(parent) && parent.condition === node) return 0;
  return null;
}

function freshBindName(ctx: EmitContext): string {
  // Skip any `__tN` the author used themselves (in the zone or an inlined
  // helper file). Reusing one would let the synthetic bind capture author
  // references inside its body — see `takenBindNames`. Still deterministic:
  // the chosen names are a pure function of the source text.
  do {
    ctx.bindCounter.value += 1;
  } while (ctx.takenBindNames.has(`__t${String(ctx.bindCounter.value)}`));
  return `__t${String(ctx.bindCounter.value)}`;
}

/**
 * Record every `__tN`-shaped identifier under `root` in
 * {@link EmitContext.takenBindNames} so `freshBindName` never collides with
 * an author-written name. Called with the zone body before emission starts,
 * and with each helper/arrow source file when it is registered for inlining
 * (which always happens before any synthetic name is allocated within that
 * file's body emit).
 */
function reserveAuthorBindNames(root: ts.Node, ctx: EmitContext): void {
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && /^__t[0-9]+$/.test(node.text)) {
      ctx.takenBindNames.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
}

/**
 * True iff `t` is `string`, a string literal type, or a union whose every
 * branch is one of those — i.e. every value of `t` is a JS string.
 *
 * Used by Tier 2 disambiguation (e.g. `.includes()`) to route a JS-overloaded
 * method to the matching CEL primitive. When the receiver type is `any`,
 * `unknown`, or a union mixing strings with non-strings, this returns false
 * and the caller falls back to its untyped default.
 */
function isAssignableToString(t: ts.Type): boolean {
  if (t.flags & ts.TypeFlags.StringLike) return true;
  if (t.isUnion()) return t.types.every(isAssignableToString);
  return false;
}

function isOpaqueType(t: ts.Type): boolean {
  return (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) !== 0;
}

function typeHasStringValueSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasStringValueSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

function typeHasKnownStringCastSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasKnownStringCastSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

function typeHasKnownNumberCastSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasKnownNumberCastSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

function typeHasKnownBooleanCastSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasKnownBooleanCastSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

function typeHasKnownStringCastSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t) || isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) => typeHasKnownStringCastSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasKnownStringCastSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownStringCastSemanticsType(checker, constraint, seen);
  }
  return hasStringCastPrimitiveSemantics(t);
}

function typeHasKnownNumberCastSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) => typeHasKnownNumberCastSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasKnownNumberCastSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownNumberCastSemanticsType(checker, constraint, seen);
  }
  return (t.flags & ts.TypeFlags.NumberLike) !== 0;
}

function typeHasKnownBooleanCastSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) => typeHasKnownBooleanCastSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasKnownBooleanCastSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownBooleanCastSemanticsType(checker, constraint, seen);
  }
  return (t.flags & ts.TypeFlags.BooleanLike) !== 0;
}

function typeHasObjectKeysReceiverSemantics(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  return typeHasObjectKeysReceiverSemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

function typeHasObjectKeysReceiverSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return true;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeHasObjectKeysReceiverSemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.every((part) =>
      typeHasObjectKeysReceiverSemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasObjectKeysReceiverSemanticsType(checker, constraint, seen);
  }
  // `Object.keys(arrayOrString)` enumerates JS property names such as
  // `"0"`, while the CEL lifts below operate on map keys or map macro
  // bindings. Only map/object-shaped receivers preserve that meaning.
  if (checker.isTypeAssignableTo(t, checker.getStringType()) || isArrayLikeReceiverType(checker, t)) {
    return false;
  }
  return (t.flags & ts.TypeFlags.Object) !== 0;
}

function hasStringCastPrimitiveSemantics(t: ts.Type): boolean {
  // Null is included: JS String(null) === "null". The emitter handles null
  // specially (emitting the literal "null") because CEL has no string(null)
  // overload. Number is included too; dynamic number args are rejected later
  // (G5) once we know whether the expression is a static literal or an int/uint
  // call — the type gate alone is not enough to make that determination.
  const safeFlags =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.Null;
  return (t.flags & safeFlags) !== 0;
}

function typeHasKnownStringValueSemantics(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  return typeHasKnownStringValueSemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

function typeHasKnownStringValueSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeHasKnownStringValueSemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasKnownStringValueSemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownStringValueSemanticsType(checker, constraint, seen);
  }
  return isAssignableToString(t) || checker.isTypeAssignableTo(t, checker.getStringType());
}

function typeHasStringValueSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return true;
  if (isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) => typeHasStringValueSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasStringValueSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasStringValueSemanticsType(checker, constraint, seen);
  }
  return isAssignableToString(t) || checker.isTypeAssignableTo(t, checker.getStringType());
}

/**
 * True iff `expr` can safely appear in a CEL boolean context (`!`, `&&`,
 * `||`, or a ternary condition) without relying on JavaScript truthiness.
 *
 * JavaScript accepts arbitrary values here and coerces or returns them;
 * CEL boolean operators require bool operands. Opaque values keep the
 * untyped/demo fallback, but statically-known non-boolean branches reject.
 */
function typeAllowsBooleanCondition(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return expressionAllowsBooleanCondition(checker, expr);
}

function unwrapBooleanConditionSyntax(expr: ts.Expression): ts.Expression {
  let current = unwrapParens(expr);
  for (;;) {
    if (
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isSatisfiesExpression(current)
    ) {
      current = unwrapParens(current.expression);
    } else {
      return current;
    }
  }
}

function expressionAllowsBooleanCondition(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  const unwrapped = unwrapBooleanConditionSyntax(expr);
  const resultTypeAllowed = typeAllowsBooleanConditionType(
    checker,
    checker.getTypeAtLocation(unwrapped),
    new Set(),
  );
  if (!resultTypeAllowed) return false;

  // CEL boolean slots do not perform JavaScript truthiness conversion. When
  // syntax such as `!`, `&&`, `||`, or `?:` can manufacture a boolean from a
  // non-boolean operand, validate the contributing operands structurally too.
  if (
    ts.isPrefixUnaryExpression(unwrapped) &&
    unwrapped.operator === ts.SyntaxKind.ExclamationToken
  ) {
    return expressionAllowsBooleanCondition(checker, unwrapped.operand);
  }

  if (
    ts.isBinaryExpression(unwrapped) &&
    (unwrapped.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      unwrapped.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  ) {
    return (
      expressionAllowsBooleanCondition(checker, unwrapped.left) &&
      expressionAllowsBooleanCondition(checker, unwrapped.right)
    );
  }

  if (ts.isConditionalExpression(unwrapped)) {
    return (
      expressionAllowsBooleanCondition(checker, unwrapped.condition) &&
      expressionAllowsBooleanCondition(checker, unwrapped.whenTrue) &&
      expressionAllowsBooleanCondition(checker, unwrapped.whenFalse)
    );
  }

  return true;
}

function typeAllowsBooleanConditionType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  // Opaque `any` / `unknown` values are not safe as CEL conditions. JavaScript
  // coerces or returns arbitrary operands; CEL boolean slots require booleans.
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeAllowsBooleanConditionType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeAllowsBooleanConditionType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeAllowsBooleanConditionType(checker, constraint, seen);
  }
  return checker.isTypeAssignableTo(t, checker.getBooleanType());
}

/**
 * Guard JS method lowerings whose names overlap across strings, lists, and
 * user objects. Opaque receivers preserve the untyped/browser fallback, but
 * known non-equivalent receivers are rejected before emitting CEL.
 */
function typeHasStringMethodSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasStringMethodSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

function typeHasKnownStringSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) => typeHasKnownStringSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasKnownStringSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownStringSemanticsType(checker, constraint, seen);
  }
  return isAssignableToString(t) || checker.isTypeAssignableTo(t, checker.getStringType());
}

function typeCanBeKnownStringSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.some((part) => typeCanBeKnownStringSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeCanBeKnownStringSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeCanBeKnownStringSemanticsType(checker, constraint, seen);
  }
  return isAssignableToString(t) || checker.isTypeAssignableTo(t, checker.getStringType());
}

function validateRelationalComparison(node: ts.BinaryExpression, ctx: EmitContext): boolean {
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
      // code point *above* them. So `"\u{10000}" < ""` is `true` in JS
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

type RelationalFamily = "number" | "string" | "boolean" | "timestamp" | "duration" | "bytes";
type RelationalFamilies =
  | { kind: "opaque" }
  | { kind: "unsupported" }
  | { kind: "orderable"; families: Set<RelationalFamily> };

function relationalFamiliesForExpression(
  expr: ts.Expression,
  ctx: EmitContext,
): RelationalFamilies {
  const arithmeticFamily = brandedArithmeticRelationalFamily(expr, ctx);
  if (arithmeticFamily !== null) {
    return { kind: "orderable", families: new Set([arithmeticFamily]) };
  }
  return relationalFamilies(ctx.checker, ctx.checker.getTypeAtLocation(expr));
}

function brandedArithmeticRelationalFamily(
  expr: ts.Expression,
  ctx: EmitContext,
): RelationalFamily | null {
  const unwrapped = unwrapParens(expr);
  if (!ts.isBinaryExpression(unwrapped)) return null;
  const left = ctx.checker.getTypeAtLocation(unwrapped.left);
  const right = ctx.checker.getTypeAtLocation(unwrapped.right);
  const leftBrand = brandedRelationalFamilyFromType(left);
  const rightBrand = brandedRelationalFamilyFromType(right);
  if (unwrapped.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    if (leftBrand === "timestamp" && rightBrand === "duration") {
      return "timestamp";
    }
    if (leftBrand === "duration" && rightBrand === "duration") {
      return "duration";
    }
    if (leftBrand === "bytes" && rightBrand === "bytes") {
      return "bytes";
    }
  }
  if (unwrapped.operatorToken.kind === ts.SyntaxKind.MinusToken) {
    if (leftBrand === "timestamp" && rightBrand === "timestamp") {
      return "duration";
    }
    if (leftBrand === "timestamp" && rightBrand === "duration") {
      return "timestamp";
    }
    if (leftBrand === "duration" && rightBrand === "duration") {
      return "duration";
    }
  }
  return null;
}

function relationalFamilies(checker: ts.TypeChecker, t: ts.Type): RelationalFamilies {
  if (isOpaqueType(t)) return { kind: "opaque" };
  const brandFamily = brandedRelationalFamilyFromType(t);
  if (brandFamily !== null) {
    return { kind: "orderable", families: new Set([brandFamily]) };
  }
  if (t.isUnion()) {
    const families = new Set<RelationalFamily>();
    for (const part of t.types) {
      const partFamilies = relationalFamilies(checker, part);
      if (partFamilies.kind !== "orderable") return partFamilies;
      for (const family of partFamilies.families) families.add(family);
    }
    return { kind: "orderable", families };
  }
  if (t.isIntersection()) {
    const families = new Set<RelationalFamily>();
    for (const part of t.types) {
      const partFamilies = relationalFamilies(checker, part);
      if (partFamilies.kind !== "orderable") continue;
      for (const family of partFamilies.families) families.add(family);
    }
    return families.size > 0 ? { kind: "orderable", families } : { kind: "unsupported" };
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) return relationalFamilies(checker, constraint);
  if (t.flags & ts.TypeFlags.NumberLike) {
    return { kind: "orderable", families: new Set(["number"]) };
  }
  if (t.flags & ts.TypeFlags.StringLike) {
    return { kind: "orderable", families: new Set(["string"]) };
  }
  if (t.flags & ts.TypeFlags.BooleanLike) {
    return { kind: "orderable", families: new Set(["boolean"]) };
  }
  return { kind: "unsupported" };
}

function brandedRelationalFamilyFromType(t: ts.Type): "timestamp" | "duration" | "bytes" | null {
  if (isBrandedType(t, "Timestamp")) {
    return "timestamp";
  }
  if (isBrandedType(t, "Duration")) {
    return "duration";
  }
  if (isBrandedType(t, "Bytes")) {
    return "bytes";
  }
  return null;
}

function typeHasStringMethodSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return true;
  if (isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) => typeHasStringMethodSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasStringMethodSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasStringMethodSemanticsType(checker, constraint, seen);
  }
  return isAssignableToString(t) || checker.isTypeAssignableTo(t, checker.getStringType());
}

function typeHasListMethodSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasListMethodSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

function typeHasKnownListSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasKnownListSemanticsType(checker, checker.getTypeAtLocation(expr), new Set());
}

/**
 * True iff the type, or ANY union/intersection branch of the type
 * (recursively), is an array-like type (mutable or readonly array, tuple).
 *
 * Motivation (P1): JS `for-in` over an array yields index strings ("0",
 * "1", …) while CEL `.exists` on a list iterates *values*. Similarly, JS
 * `in` over an array checks index-property presence while CEL `in` checks
 * value membership. Both diverge if any reachable runtime type is an array.
 * `typeHasKnownListSemanticsType` uses `.every()` for unions, so a union
 * like `string[] | Record<string, T>` returns `false` and slips through.
 * This helper uses `.some()` so the mixed union case is caught.
 *
 * Uses `isArrayLikeReceiverType` at the leaf (which covers mutable arrays,
 * readonly arrays, and tuples via `isArrayType` / `isArrayLikeType` /
 * `isTupleType`) with an explicit string-exclusion guard matching the
 * pattern in `typeHasKnownListSemanticsType` — strings have numeric index
 * signatures so `isArrayLikeType` would otherwise match them.
 *
 * The intersection arm mirrors `typeHasKnownListSemanticsType`: if any
 * constituent of an intersection is array-like, the whole intersection is
 * treated as array-like for the purposes of this P1 guard.
 */
function typeHasArrayBranchType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen = new Set<ts.Type>(),
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (t.isUnion()) {
    return t.types.some((part) => typeHasArrayBranchType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasArrayBranchType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasArrayBranchType(checker, constraint, new Set(seen));
  }
  // Strings have numeric index signatures and would satisfy isArrayLikeType;
  // exclude them explicitly so `for-in` over a string receiver continues to
  // be caught by its own dedicated guard rather than the array guard.
  if (checker.isTypeAssignableTo(t, checker.getStringType())) return false;
  return isArrayLikeReceiverType(checker, t);
}

/**
 * True iff the type includes `null` or `undefined` as a union branch.
 *
 * Motivation (P1): JS `for-in` over `null`/`undefined` is a well-defined
 * no-op (zero iterations). CEL `.exists` on `null` throws a runtime error.
 * The two behaviours diverge, so we must reject when the receiver type
 * admits a null/undefined value.
 *
 * Reuses the `isNullishType` leaf predicate defined elsewhere in this file.
 */
function typeIncludesNullOrUndefined(t: ts.Type, seen = new Set<ts.Type>()): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isNullishType(t)) return true;
  if (t.isUnion()) {
    return t.types.some((part) => typeIncludesNullOrUndefined(part, new Set(seen)));
  }
  return false;
}

function typeHasKnownConcatArraySemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasKnownConcatArraySemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

function typeHasKnownConcatScalarSemantics(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  return typeHasKnownConcatScalarSemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

function typeHasKnownListSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) => typeHasKnownListSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasKnownListSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownListSemanticsType(checker, constraint, seen);
  }
  if (checker.isTypeAssignableTo(t, checker.getStringType())) return false;
  return isArrayLikeReceiverType(checker, t);
}

function typeHasKnownConcatArraySemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (hasNonTrueConcatSpreadableOverride(checker, t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeHasKnownConcatArraySemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasKnownConcatArraySemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownConcatArraySemanticsType(checker, constraint, seen);
  }
  if (checker.isTypeAssignableTo(t, checker.getStringType())) return false;
  return isArrayLikeReceiverType(checker, t);
}

function typeHasKnownConcatScalarSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeHasKnownConcatScalarSemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.every((part) =>
      typeHasKnownConcatScalarSemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownConcatScalarSemanticsType(checker, constraint, seen);
  }
  if (typeLooksConcatSpreadable(t) || hasNonFalseConcatSpreadableOverride(checker, t)) {
    return false;
  }
  return !isArrayLikeReceiverType(checker, t);
}

function typeLooksConcatSpreadable(t: ts.Type): boolean {
  const symbolName = t.getSymbol()?.name ?? t.aliasSymbol?.name;
  return symbolName === "ConcatArray";
}

function hasNonTrueConcatSpreadableOverride(checker: ts.TypeChecker, t: ts.Type): boolean {
  const spreadable = concatSpreadableProperty(t);
  if (!spreadable) return false;
  const spreadableType = checker.getTypeOfSymbol(spreadable);
  return checker.typeToString(spreadableType) !== "true";
}

function hasNonFalseConcatSpreadableOverride(checker: ts.TypeChecker, t: ts.Type): boolean {
  const spreadable = concatSpreadableProperty(t);
  if (!spreadable) return false;
  const spreadableType = checker.getTypeOfSymbol(spreadable);
  return checker.typeToString(spreadableType) !== "false";
}

function concatSpreadableProperty(t: ts.Type): ts.Symbol | undefined {
  return t
    .getProperties()
    .find((prop) => prop.escapedName.toString().includes("isConcatSpreadable"));
}

function typeHasListMethodSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return true;
  if (t.isUnion()) {
    return t.types.every((part) => typeHasListMethodSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasListMethodSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasListMethodSemanticsType(checker, constraint, seen);
  }
  if (checker.isTypeAssignableTo(t, checker.getStringType())) return false;
  return isArrayLikeReceiverType(checker, t);
}

function typeHasSequenceIndexSemantics(checker: ts.TypeChecker, t: ts.Type): boolean {
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    const nonNullish = t.types.filter((part) => !isNullishType(part));
    return (
      nonNullish.length > 0 &&
      nonNullish.every((part) => typeHasSequenceIndexSemantics(checker, part))
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasSequenceIndexSemantics(checker, part));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) return typeHasSequenceIndexSemantics(checker, constraint);
  return isAssignableToString(t) || isArrayLikeReceiverType(checker, t);
}

function isNullishType(t: ts.Type): boolean {
  return (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0;
}

/**
 * True iff unary numeric operators can preserve TypeScript/CEL value
 * equivalence for every statically-known value of `expr`.
 *
 * JavaScript permits coercive forms such as `+"1"` and `-true`; CEL does
 * not. Opaque operands keep the legacy untyped fallback, but once the
 * TypeChecker proves a non-numeric branch exists we reject instead of
 * emitting CEL that will fail or compute a different value.
 */
function typeHasNumericOperatorSemantics(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  return typeHasNumericOperatorSemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

function typeHasKnownNumericOperatorSemantics(
  checker: ts.TypeChecker,
  expr: ts.Expression,
): boolean {
  return typeHasKnownNumericOperatorSemanticsType(
    checker,
    checker.getTypeAtLocation(expr),
    new Set(),
  );
}

function typeHasNumericOperatorSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return true;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeHasNumericOperatorSemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasNumericOperatorSemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasNumericOperatorSemanticsType(checker, constraint, seen);
  }
  return checker.isTypeAssignableTo(t, checker.getNumberType());
}

function typeHasKnownNumericOperatorSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  if (t.isUnion()) {
    return t.types.every((part) =>
      typeHasKnownNumericOperatorSemanticsType(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasKnownNumericOperatorSemanticsType(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasKnownNumericOperatorSemanticsType(checker, constraint, seen);
  }
  return checker.isTypeAssignableTo(t, checker.getNumberType());
}

function isArrayLikeReceiverType(checker: ts.TypeChecker, t: ts.Type): boolean {
  return checker.isArrayType(t) || checker.isTupleType(t) || checker.isArrayLikeType(t);
}

/**
 * True iff every branch of `t` is the named branded type from
 * `@mike-north/celscript-core` (issue #6).
 *
 * Walks both alias resolution (the user wrote `Timestamp` directly) and
 * the structural form (the intersection `string & { __celTimestampBrand
 * }` reached via property access through a Context). For union types,
 * every branch must be the branded type — a single non-branded branch
 * disqualifies the whole expression.
 *
 * Used by the timestamp / duration accessor dispatch in `emitCall` to
 * confirm the receiver is one of our branded types before emitting the
 * CEL method form.
 */
function isBrandedType(
  t: ts.Type,
  brandName: "Timestamp" | "Duration" | "Bytes" | "BmpString" | "AsciiString",
): boolean {
  if (t.isUnion()) return t.types.every((b) => isBrandedType(b, brandName));
  // Direct alias reference: `let t: Timestamp = …`.
  if (t.aliasSymbol?.name === brandName) {
    return declarationsAreFromCelscriptCore(t.aliasSymbol.declarations);
  }
  // Indirect reference via property access — the alias is preserved
  // along the chain, so the apparent symbol's name still matches.
  const sym = t.getSymbol();
  if (sym?.name === brandName) {
    return declarationsAreFromCelscriptCore(sym.declarations);
  }
  return false;
}

function declarationsAreFromCelscriptCore(
  decls: readonly ts.Declaration[] | undefined,
): boolean {
  if (!decls) return false;
  for (const decl of decls) {
    const fileName = decl.getSourceFile().fileName;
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
 * True iff any constituent of `t` is an object, array, tuple, or map type
 * whose JavaScript `===` semantics would diverge from CEL `==`. CEL `==` is
 * structural for maps and lists, while JS `===` is reference identity.
 *
 * Pure-primitive constituents (string, number, boolean, null, undefined,
 * bigint, symbol) and branded string types (`Timestamp`, `Duration`, `Bytes`)
 * are excluded — their `===` semantics already match CEL `==`. Opaque types
 * (`any`/`unknown`/`never`) short-circuit to false so the existing untyped
 * fallback continues to lower unchanged.
 *
 * Used by the strict-equality guard in `emitBinary` to reject expressions
 * where TypeScript and the compiled CEL would evaluate to different values
 * for the same input.
 */
function typeHasObjectIdentityBranch(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return false;
  const primitiveFlags =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.ESSymbolLike |
    ts.TypeFlags.Null |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Void;
  if ((t.flags & primitiveFlags) !== 0) return false;
  if (
    isBrandedType(t, "Timestamp") ||
    isBrandedType(t, "Duration") ||
    isBrandedType(t, "Bytes")
  ) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.some((part) =>
      typeHasObjectIdentityBranch(checker, part, new Set(seen)),
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasObjectIdentityBranch(checker, part, new Set(seen)),
    );
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasObjectIdentityBranch(checker, constraint, seen);
  }
  return (t.flags & ts.TypeFlags.Object) !== 0;
}

/**
 * True iff every possible value of `t` is a primitive that CEL's `string()`
 * cast can render — i.e. a defined primitive, not a list/map and not
 * TypeScript's `undefined`/`void`, which CEL has no value for. Used to reject
 * template interpolations whose operand would otherwise fail or diverge when
 * lowered through `string(...)`.
 *
 * `any`/`unknown`/`never` short-circuit to true so the syntactic emitter
 * (untyped fallback) is unchanged. For unions, every branch must be
 * interpolable — a single object branch poisons the whole template span.
 */
function isInterpolableType(t: ts.Type): boolean {
  const opaque = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  if (t.flags & opaque) return true;
  if (t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return false;
  if (t.isUnion()) return t.types.every(isInterpolableType);
  // Object types include arrays, tuples, maps, class instances — anything
  // CEL `string()` won't accept. Primitives are what's left.
  return (t.flags & ts.TypeFlags.Object) === 0;
}

/**
 * True iff `t` is purely the `null` type (no union branches, no opaque types).
 * Used to detect `val: null` fields for G4 null-interpolation handling.
 */
function typeIsStaticallyNull(t: ts.Type): boolean {
  return (t.flags & ts.TypeFlags.Null) !== 0 && !t.isUnion();
}

/**
 * True iff `t` contains a `null` branch anywhere (union or pure null).
 * Used to detect whether a null-guard ternary is needed.
 */
function typeHasNullBranch(t: ts.Type): boolean {
  if (t.flags & ts.TypeFlags.Null) return true;
  if (t.isUnion()) return t.types.some(typeHasNullBranch);
  return false;
}

/**
 * True iff `t` has a number/double branch that is NOT consumed by a union
 * that only contains safe-for-string(int) cases.
 *
 * Used by the G5 guard to detect dynamic double args that diverge from JS
 * when passed to CEL's `string()`.
 */
function typeHasDoubleBranch(t: ts.Type): boolean {
  if (t.flags & ts.TypeFlags.NumberLike) return true;
  if (t.isUnion()) return t.types.some(typeHasDoubleBranch);
  return false;
}

/**
 * True iff `expr` is an `int(...)` or `uint(...)` call (directly or wrapped in
 * transparent TS-only expressions). These are safe to pass to CEL `string()`:
 * CEL `string(int)` uses decimal formatting, which matches JS `String(int)`.
 */
function isIntOrUintCallExpr(expr: ts.Expression): boolean {
  // Use unwrapTransparentExpression so that TS-only wrappers such as
  // `(int(ctx.n) as number)` or `(int(ctx.n) satisfies number)` are stripped
  // before checking for an int()/uint() call. Fixes: String((int(ctx.n) as number))
  // was wrongly rejected because unwrapParens left the `as` wrapper in place.
  const e = unwrapTransparentExpression(expr);
  return ts.isCallExpression(e) && isIntOrUintCallee(e);
}

/**
 * Compute the JS string representation of a static numeric literal value and
 * return it as a JSON-serialised CEL string literal fragment, or null if the
 * expression is not a static numeric literal.
 *
 * For the fragment position, we use the source node's location so source-map
 * attribution lands on the original literal.
 */
function staticNumericToStringFragment(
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
function emitToStringFragment(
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
function emitToStringFragmentNonNull(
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

/**
 * True iff `.length` on `expr` has the same meaning as CEL `size(expr)`.
 *
 * Untyped (`any`/`unknown`) receivers keep the legacy syntactic fallback so
 * the browser/demo path still lowers `ctx.items.length` without a full `Ctx`.
 * With real type information, only arrays, tuples, list-like types, and unions
 * made entirely of those shapes are safe to rewrite. Strings are rejected
 * separately because JS `.length` counts UTF-16 code units while CEL
 * `size(string)` counts Unicode code points. A plain object can legally have a
 * `length` field whose value is not the map size, so it must stay as normal
 * property access.
 */
function typeHasSizeLength(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  const t = checker.getTypeAtLocation(expr);
  return typeHasSizeLengthType(checker, t, new Set());
}

/**
 * True iff the static type of `expr` is one of the non-text CEL brands:
 * `Timestamp`, `Duration`, or `Bytes`. These types are structurally
 * string-assignable (they're all `string & brand`) but semantically unrelated
 * to text — `.length` on them must never be routed through the string-domain
 * dispatch path.
 *
 * A union is considered a non-text brand only if ALL members are non-text
 * brands (mirror of how `isBrandedType` walks unions).
 */
function isNonTextCelBrand(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  const t = checker.getTypeAtLocation(expr);
  return isNonTextCelBrandType(t, checker);
}

function isNonTextCelBrandType(t: ts.Type, checker: ts.TypeChecker): boolean {
  if (t.isUnion()) return t.types.every((b) => isNonTextCelBrandType(b, checker));
  if (
    isBrandedType(t, "Timestamp") ||
    isBrandedType(t, "Duration") ||
    isBrandedType(t, "Bytes")
  ) {
    return true;
  }
  // Check the constraint for generic types (e.g. T extends Timestamp)
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) return isNonTextCelBrandType(constraint, checker);
  return false;
}

/**
 * The statically-known string domain of an operand, if any: a branded
 * `AsciiString`/`BmpString` type, or the compilation-wide `assumeStringDomain`
 * assertion. `undefined` means the operand may contain arbitrary text and
 * UTF-16 string ops cannot be lowered to base CEL.
 *
 * Returns `undefined` for `Bytes` operands — even when `assumeStringDomain` is
 * set, `Bytes.length` counts bytes, not code points, and cannot be lowered via
 * this path.
 */
function stringDomainOf(
  checker: ts.TypeChecker,
  expr: ts.Expression,
  ctx: EmitContext,
): StringDomain | undefined {
  return domainOfType(checker, checker.getTypeAtLocation(expr), ctx);
}

/**
 * Recursive, union-aware domain resolution. A union resolves to a domain only
 * when EVERY member independently resolves to one; any member that is a
 * non-text CEL brand (`Timestamp`/`Duration`/`Bytes`), nullish, or non-string
 * makes the whole operand domain-unsafe (`undefined`). When all members
 * resolve, the combined domain is the weaker guarantee — `"bmp"` if any member
 * is `"bmp"`, else `"ascii"` (so `AsciiString | BmpString` collapses to
 * `"bmp"`). A bare `string` member resolves to the compile-level
 * `assumeStringDomain` assertion (which may itself be `undefined`).
 */
function domainOfType(
  checker: ts.TypeChecker,
  t: ts.Type,
  ctx: EmitContext,
): StringDomain | undefined {
  if (t.isUnion()) {
    let sawBmp = false;
    let sawAscii = false;
    for (const part of t.types) {
      const d = domainOfType(checker, part, ctx);
      if (d === undefined) return undefined; // any unsafe branch → whole unsafe
      if (d === "bmp") sawBmp = true;
      else sawAscii = true;
    }
    if (sawBmp) return "bmp";
    if (sawAscii) return "ascii";
    return undefined; // empty union — defensive
  }
  // Non-text CEL brands and nullish members are never text-domain-safe,
  // regardless of any compile-level assumption.
  if (
    isBrandedType(t, "Timestamp") ||
    isBrandedType(t, "Duration") ||
    isBrandedType(t, "Bytes")
  ) {
    return undefined;
  }
  if (isNullishType(t)) return undefined;
  if (isBrandedType(t, "AsciiString")) return "ascii";
  if (isBrandedType(t, "BmpString")) return "bmp";
  // Generic type parameter, e.g. `T extends BmpString`.
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return domainOfType(checker, constraint, ctx);
  }
  // A bare string-like member adopts the compile-level assertion (may be
  // undefined); anything non-string is domain-unsafe.
  if (checker.isTypeAssignableTo(t, checker.getStringType())) {
    return ctx.stringDomain;
  }
  return undefined;
}

/** Record a deduped string-domain precondition (idempotent per domain value). */
function recordStringDomainPrecondition(
  ctx: EmitContext,
  domain: StringDomain,
): void {
  const detail = `string operands assumed ${domain.toUpperCase()} (UTF-16 == code points)`;
  if (!ctx.usedPreconditions.some((p) => p.kind === "string-domain" && p.detail === detail)) {
    ctx.usedPreconditions.push({ kind: "string-domain", detail });
  }
}

function typeHasStringLengthSemantics(
  checker: ts.TypeChecker,
  expr: ts.Expression
): boolean {
  const t = checker.getTypeAtLocation(expr);
  return typeHasStringLengthSemanticsType(checker, t, new Set());
}

function typeHasStringLengthSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);

  const opaque = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  if (t.flags & opaque) return false;
  if (t.isUnion()) {
    return t.types.some((part) =>
      typeHasStringLengthSemanticsType(checker, part, new Set(seen))
    );
  }
  if (t.isIntersection()) {
    return t.types.some((part) =>
      typeHasStringLengthSemanticsType(checker, part, new Set(seen))
    );
  }

  const constraint = checker.getBaseConstraintOfType(t);
  if (
    constraint &&
    constraint !== t &&
    typeHasStringLengthSemanticsType(checker, constraint, seen)
  ) {
    return true;
  }

  return (
    (t.flags & ts.TypeFlags.StringLike) !== 0 ||
    isBoxedStringObjectType(checker, t) ||
    checker.isTypeAssignableTo(t, checker.getStringType())
  );
}

function isBoxedStringObjectType(checker: ts.TypeChecker, t: ts.Type): boolean {
  // The boxed `String` interface has a numeric index signature like arrays do,
  // but its `.length` still has JavaScript string semantics.
  return (
    t.getSymbol()?.getName() === "String" ||
    checker.getApparentType(t).getSymbol()?.getName() === "String"
  );
}

function typeHasSizeLengthType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);

  const opaque = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  if (t.flags & opaque) return true;
  if (typeHasStringLengthSemanticsType(checker, t, new Set())) return false;
  if (t.isUnion()) {
    return t.types.every((part) => typeHasSizeLengthType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.some((part) => typeHasSizeLengthType(checker, part, new Set(seen)));
  }

  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t && typeHasSizeLengthType(checker, constraint, seen)) {
    return true;
  }

  if (checker.isArrayType(t) || checker.isTupleType(t)) return true;

  // Readonly arrays, array subclasses, and branded arrays can lose the direct
  // array flag, but they retain a numeric index signature. Plain `{ length }`
  // objects do not, so they still fall through to property access.
  return checker.getIndexTypeOfType(t, ts.IndexKind.Number) !== undefined;
}

/**
 * True iff TypeScript can prove the two operands' types share no values —
 * e.g. `string` vs `number`, or `"admin"` vs `5`. When the type system
 * lacks information (either side is `any`, `unknown`, or `never`), returns
 * false so the syntactic emitter takes over.
 *
 * For unions, each pair of constituents is checked independently. The types
 * overlap if *any* pair is mutually assignable in either direction, so e.g.
 * `string | number` vs `string | boolean` is *not* disjoint (they share
 * `string`). Only when every pair fails both directions of assignability
 * do we conclude there can be no value in common.
 */
/**
 * True iff the type at `expr` has a directly-declared property named `name` —
 * i.e. a member visible in the source rather than synthesized by an index
 * signature. Used by the `has()` lift: emitting `has(obj.field)` is only
 * sound when the field is statically declared (CEL `has` requires this).
 *
 * Index signatures (e.g. `Record<string, T>`) yield a property symbol with
 * no `declarations`, which is how we distinguish them from real fields.
 * Union types where `name` isn't present on every branch also short-circuit
 * because `getPropertyOfType` returns undefined there.
 */
function hasStaticField(
  checker: ts.TypeChecker,
  expr: ts.Expression,
  name: string
): boolean {
  const t = checker.getTypeAtLocation(expr);
  if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return false;
  const prop = checker.getPropertyOfType(t, name);
  if (!prop) return false;
  return (prop.declarations?.length ?? 0) > 0;
}

/**
 * True iff one operand is a branded value type (`Timestamp` / `Duration`
 * / `Bytes` from `@mike-north/celscript-core`) and the other side isn't the same
 * brand (issue #6).
 *
 * The brand types are intersections (`string & { … brand … }`) — so
 * `Timestamp` is structurally assignable to `string`, and the regular
 * `typesAreDisjoint` check correctly says they aren't disjoint (a
 * Timestamp value IS a string). But comparing a Timestamp to a plain
 * string is still a static-type error per P5: the runtime
 * representations diverge (CEL's `timestamp(...)` returns an opaque
 * timestamp object, not a string), so the comparison would always
 * yield `false` in JS and error in CEL.
 *
 * The check fires for `===` / `!==` only — value-typed operators
 * (`<`, `+`, etc.) between Timestamp/Duration ARE meaningful, just
 * not equality against a non-branded peer.
 */
function hasBrandedTypeDisagreement(
  checker: ts.TypeChecker,
  left: ts.Expression,
  right: ts.Expression,
): boolean {
  const lt = checker.getTypeAtLocation(left);
  const rt = checker.getTypeAtLocation(right);
  const opaque = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  if (lt.flags & opaque || rt.flags & opaque) return false;
  for (const brand of ["Timestamp", "Duration", "Bytes"] as const) {
    const lhsBranded = isBrandedType(lt, brand);
    const rhsBranded = isBrandedType(rt, brand);
    // If one side is definitely this brand and the other side isn't
    // assignable to (or itself) this brand, the comparison can't yield
    // a meaningful boolean.
    if (lhsBranded && !rhsBranded) return true;
    if (rhsBranded && !lhsBranded) return true;
  }
  return false;
}

function typesAreDisjoint(
  checker: ts.TypeChecker,
  left: ts.Expression,
  right: ts.Expression
): boolean {
  const opaque = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  const lt = checker.getTypeAtLocation(left);
  const rt = checker.getTypeAtLocation(right);
  if (lt.flags & opaque || rt.flags & opaque) return false;

  const ltParts = lt.isUnion() ? lt.types : [lt];
  const rtParts = rt.isUnion() ? rt.types : [rt];

  for (const a of ltParts) {
    if (a.flags & opaque) return false;
    for (const b of rtParts) {
      if (b.flags & opaque) return false;
      if (checker.isTypeAssignableTo(a, b) || checker.isTypeAssignableTo(b, a)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * True iff `s` is a single balanced-paren expression — i.e., the leading
 * `(` matches the final `)` and nothing else "breaks out" of the wrap.
 *
 * Distinguishes `(a + b)` (fully wrapped) from `(a) + (b)` (not wrapped —
 * the outer parens belong to separate sub-expressions). Lets us collapse
 * author-written parens that would otherwise double up with parens added
 * by the spread emitter for precedence safety.
 */
function isFullyWrapped(s: string): boolean {
  if (s.length < 2 || !s.startsWith("(") || !s.endsWith(")")) return false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")") {
      depth--;
      if (depth === 0 && i < s.length - 1) return false;
    }
  }
  return depth === 0;
}

/**
 * Lower an array literal with optional spread elements.
 *
 * Walks elements and groups them into segments:
 *  - A run of non-spread elements becomes a `lit` segment, emitted as `[…]`
 *  - A spread of an array LITERAL is statically inlined into the surrounding
 *    `lit` segment (recursively, so `[1, ...[2, ...[3]]]` flattens cleanly)
 *  - A spread of a VARIABLE becomes its own `spread` segment, emitted as-is
 *
 * Segments are joined with CEL `+` (which concatenates lists). Multi-segment
 * results are parenthesised so the output composes safely with postfix
 * operators (`[…][0]`, `.method()`, etc.) without precedence surprises.
 */
function emitArrayLiteral(node: ts.ArrayLiteralExpression, ctx: EmitContext): Fragment {
  type Segment = { kind: "lit"; items: Fragment[] } | { kind: "spread"; expr: Fragment };
  const segments: Segment[] = [];
  let litItems: Fragment[] = [];

  const flush = (): void => {
    if (litItems.length > 0) {
      segments.push({ kind: "lit", items: litItems });
      litItems = [];
    }
  };

  const walk = (elements: ts.NodeArray<ts.Expression>): boolean => {
    for (const el of elements) {
      if (ts.isSpreadElement(el)) {
        if (ts.isArrayLiteralExpression(el.expression)) {
          if (!walk(el.expression.elements)) return false;
        } else {
          if (!validateArraySpreadExpression(el, ctx)) return false;
          flush();
          segments.push({ kind: "spread", expr: emit(el.expression, ctx) });
        }
      } else {
        litItems.push(emit(el, ctx));
      }
    }
    return true;
  };

  if (!walk(node.elements)) return EMPTY_FRAGMENT;
  flush();

  if (segments.length === 0) return frag("[]", locOf(node));
  if (segments.length === 1) {
    const only = segments[0];
    if (!only) return frag("[]", locOf(node));
    if (only.kind === "lit") {
      return wrap(
        compose("[", interleaveJoin(only.items, ", "), "]"),
        locOf(node),
      );
    }
    return only.expr;
  }
  const segFrags = segments.map((s): Fragment =>
    s.kind === "lit"
      ? compose("[", interleaveJoin(s.items, ", "), "]")
      : s.expr,
  );
  return wrap(
    compose("(", interleaveJoin(segFrags, " + "), ")"),
    locOf(node),
  );
}

/**
 * Lower an object literal with optional spread (`...obj`) properties.
 *
 * Mirrors the array-literal logic: runs of `key: value` properties become
 * `lit` segments, spread of an object literal recurses, spread of a variable
 * becomes its own segment. CEL `+` merges maps with right-side-wins on
 * conflicting keys — same as JS object-spread semantics. Multi-segment
 * outputs are parenthesised for safe composition.
 */
function emitObjectLiteral(node: ts.ObjectLiteralExpression, ctx: EmitContext): Fragment {
  type Segment = { kind: "lit"; entries: Fragment[] } | { kind: "spread"; expr: Fragment };
  const segments: Segment[] = [];
  let litEntries: Fragment[] = [];

  const flush = (): void => {
    if (litEntries.length > 0) {
      segments.push({ kind: "lit", entries: litEntries });
      litEntries = [];
    }
  };

  const walk = (properties: ts.NodeArray<ts.ObjectLiteralElementLike>): boolean => {
    for (const prop of properties) {
      if (ts.isSpreadAssignment(prop)) {
        if (ts.isObjectLiteralExpression(prop.expression)) {
          if (!walk(prop.expression.properties)) return false;
        } else {
          if (!validateObjectSpreadAssignment(prop, ctx)) return false;
          flush();
          segments.push({ kind: "spread", expr: emit(prop.expression, ctx) });
        }
      } else if (ts.isPropertyAssignment(prop)) {
        const key = emitObjectLiteralKey(prop.name, ctx);
        if (key !== null) {
          litEntries.push(compose(key, ": ", emit(prop.initializer, ctx)));
        }
      } else {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "Only `key: value` properties and `...spread` are allowed in object literals.",
            prop
          )
        );
      }
    }
    return true;
  };

  if (!walk(node.properties)) return EMPTY_FRAGMENT;
  flush();

  if (segments.length === 0) return frag("{}", locOf(node));
  if (segments.length === 1) {
    const only = segments[0];
    if (!only) return frag("{}", locOf(node));
    if (only.kind === "lit") {
      return wrap(
        compose("{", interleaveJoin(only.entries, ", "), "}"),
        locOf(node),
      );
    }
    return only.expr;
  }
  const segFrags = segments.map((s): Fragment =>
    s.kind === "lit"
      ? compose("{", interleaveJoin(s.entries, ", "), "}")
      : s.expr,
  );
  return wrap(
    compose("(", interleaveJoin(segFrags, " + "), ")"),
    locOf(node),
  );
}

function validateArraySpreadExpression(el: ts.SpreadElement, ctx: EmitContext): boolean {
  const t = ctx.checker.getTypeAtLocation(el.expression);
  if (typeHasListMethodSemanticsType(ctx.checker, t, new Set())) return true;
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "Array spread requires a statically list-like receiver in celscript. JavaScript can spread other iterables such as strings, but CEL list concatenation only preserves array/list semantics.",
      el,
    ),
  );
  return false;
}

function validateObjectSpreadAssignment(prop: ts.SpreadAssignment, ctx: EmitContext): boolean {
  const t = ctx.checker.getTypeAtLocation(prop.expression);
  if (typeHasObjectSpreadSemanticsType(ctx.checker, t, new Set())) return true;
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "Object spread requires a statically map/object-shaped receiver in celscript. JavaScript can spread arrays into numeric keys, but CEL map merge only preserves object/map spread semantics.",
      prop,
    ),
  );
  return false;
}

function typeHasObjectSpreadSemanticsType(
  checker: ts.TypeChecker,
  t: ts.Type,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (isOpaqueType(t)) return true;
  // Branded CEL scalars are represented as TS intersections with `string`,
  // but spreading them would use JS string/object-copy semantics rather than
  // CEL map merge semantics.
  if (isBrandedType(t, "Timestamp") || isBrandedType(t, "Duration") || isBrandedType(t, "Bytes")) {
    return false;
  }
  if (t.isUnion()) {
    return t.types.every((part) => typeHasObjectSpreadSemanticsType(checker, part, new Set(seen)));
  }
  if (t.isIntersection()) {
    return t.types.every((part) => typeHasObjectSpreadSemanticsType(checker, part, new Set(seen)));
  }
  const constraint = checker.getBaseConstraintOfType(t);
  if (constraint && constraint !== t) {
    return typeHasObjectSpreadSemanticsType(checker, constraint, seen);
  }
  if (checker.isTypeAssignableTo(t, checker.getStringType()) || isArrayLikeReceiverType(checker, t)) {
    return false;
  }
  return (t.flags & ts.TypeFlags.Object) !== 0;
}

/**
 * Normalize a TS NumericLiteral's source text into a CEL-portable decimal form.
 *
 * - Numeric separators (`_`) are stripped — they're a TS syntax convenience
 *   with no semantic meaning.
 * - `0x…` / `0o…` / `0b…` literals are converted to decimal because CEL parser
 *   support for those bases varies across implementations (cel-go accepts
 *   `0x`, cel-cpp historically didn't). Decimal output works everywhere.
 * - Decimal / exponent forms use TypeScript's normalized literal text, so
 *   exponents are expanded (`1e6` → `1000000`, `0.5e-2` → `0.005`).
 *
 * Precision: values larger than `Number.MAX_SAFE_INTEGER` (2^53 - 1) lose
 * precision through JS `parseInt`. CEL `int` is 2^63 - 1, so very large
 * hex/octal/binary literals would compile with a wrong value. Tier 2 (or a
 * follow-up) can switch to `BigInt` for precision; for typical policy values
 * this isn't worth the cost.
 */
function normalizeNumericLiteral(text: string): string {
  const clean = text.replace(/_/g, "");
  if (/^0[xX]/.test(clean)) {
    return parseInt(clean.slice(2), 16).toString();
  }
  if (/^0[oO]/.test(clean)) {
    return parseInt(clean.slice(2), 8).toString();
  }
  if (/^0[bB]/.test(clean)) {
    return parseInt(clean.slice(2), 2).toString();
  }
  return clean;
}

/**
 * Emit a CEL map key for a JS object-literal property assignment.
 *
 * JavaScript coerces identifier, string, and numeric object-literal property
 * names to strings; CEL map keys are typed values, so `1: v` must become the
 * string key `"1"`, not the int key `1`. Computed property names are rejected
 * because their runtime coercion has no static CEL map-literal equivalent.
 */
function emitObjectLiteralKey(
  name: ts.PropertyName,
  ctx: EmitContext,
): Fragment | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
    if (name.text === "__proto__") {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`__proto__` object-literal keys aren't supported. Non-computed `__proto__: value` has special JavaScript object-literal semantics that can mutate the prototype instead of creating a normal data property, while CEL map literals only create entries.",
          name,
        ),
      );
      return null;
    }
    if (!requireCelRepresentableText(name.text, name, ctx)) return null;
    return frag(JSON.stringify(name.text), locOf(name));
  }
  if (ts.isNumericLiteral(name)) {
    return frag(JSON.stringify(name.text), locOf(name));
  }
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "Computed object-literal keys aren't supported — CEL map literal keys must be static.",
      name
    )
  );
  return null;
}

// ---------------------------------------------------------------------------
// celFn helper inlining (spec § 20.5 celFn inlining, issue #4)
//
// At a CallExpression like `isAdminOrEditor(ctx.user)`, the compiler resolves
// the callee's symbol via the TypeChecker. If the symbol's declaration is a
// `VariableDeclaration` whose initializer is a call to `celFn` (imported from
// `@mike-north/celscript-core`), the call is "inlined" into the calling zone:
//
//   cel.bind(<param1>, <arg1>, … cel.bind(<paramN>, <argN>, <body>))
//
// `<body>` is the helper's arrow-function body, compiled in the *current*
// zone's emit context with the helper's parameters added to scope. CEL is
// side-effect-free, so always binding via `cel.bind` (even for trivial
// arguments) is purely a code-size cost — the chain composes cleanly with
// the rest of the lowerings.
//
// Helpers may transitively call other celFn helpers; recursion (direct or
// mutual) is rejected — `tryInlineCelFnCall` tracks the inlining stack.
// ---------------------------------------------------------------------------

interface CelFnHelper {
  /** The `celFn(...)` call expression at the helper's declaration site. */
  readonly markerCall: ts.CallExpression;
  /** The arrow function passed to celFn (`celFn((p) => …)`). */
  readonly arrow: ts.ArrowFunction;
  /** The helper's exported name — used in diagnostic messages. */
  readonly name: string;
  /**
   * Stable identity for the helper, used to detect recursion across
   * imports. Two helpers in different files that happen to share an
   * exported name MUST get different identities so the recursion guard
   * doesn't false-trigger on a transitive call chain. Encoded as
   * `<fileName>:<declaration-start>` which is unique per-declaration.
   */
  readonly identity: string;
}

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
function findCelFnHelper(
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
function isFromCelscriptCore(symbol: ts.Symbol, checker: ts.TypeChecker): boolean {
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
 * True iff the symbol has a declaration in a *different user source file*
 * than the one the call site lives in. Used to decide whether to emit
 * `CEL011 NON_CELFN_HELPER` (a cross-module function call without the
 * marker) vs. the legacy `CEL003 NON_WHITELISTED_CALL` (a same-file or
 * unresolved identifier — where the author hasn't even reached the point
 * of factoring code into a helper module).
 *
 * Ambient/lib declarations don't count — they're type-only and not
 * something the author can wrap in `celFn`.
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

/**
 * Attempt to inline a celFn-marked helper at a call site.
 *
 * Returns:
 *  - A CEL string on successful inlining
 *  - `""` on inlining failure with a diagnostic emitted (CEL012/CEL013)
 *  - `null` when the callee doesn't resolve to a celFn helper — the caller
 *    falls through to its existing rejection path
 */
function tryInlineCelFnCall(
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
function validateHelperParameters(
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
//   → xs.exists(head, P(head))
//
//   .all shape (non-negated predicate):
//     if (xs.length === 0) return true;
//     const [head, ...tail] = xs;
//     if (P(head)) return false;
//     return SELF(tail);
//   → xs.all(head, !P(head))
//
//   .all shape with !-unwrap:
//     if (xs.length === 0) return true;
//     const [head, ...tail] = xs;
//     if (!P(head)) return false;
//     return SELF(tail);
//   → xs.all(head, P(head))   (! removed for the natural .all idiom)
//
// Phase 1: single-parameter (iterable-only) helpers. The function-typed
// predicate parameter variant (e.g. `anyNodeMatching(xs, predicate)`) is
// a planned follow-up.
//
// Helpers that recurse but don't match the shape are rejected with
// CEL020 (recursion not in tail position) or CEL021 (recursion is in
// tail position but the surrounding shape isn't foldable).
// ---------------------------------------------------------------------------

/** A successfully recognized tail-call shape, ready for emit. */
interface TailCallShape {
  /** The arrow's first parameter — the iterable being recursed on. */
  readonly iterableParamName: string;
  /** The destructured head binding name (the bound name inside the macro callback). */
  readonly headName: string;
  /** The predicate expression. Uses `headName` as a free variable, plus
   *  any of the extra parameters in `extraParams`. */
  readonly predicate: ts.Expression;
  /** Which CEL macro to emit. */
  readonly macro: "exists" | "all";
  /** True iff the predicate must be wrapped in `!` when emitted. */
  readonly negatePredicate: boolean;
  /** Helper parameters after the iterable, in source order. Each entry
   *  is classified by how the predicate body uses it — Phase 2. */
  readonly extraParams: readonly TailCallExtraParam[];
}

/**
 * A non-iterable helper parameter, classified by syntactic use in the
 * predicate body (Phase 2).
 *
 * Function-typed params (parameters whose name appears as a CallExpression
 * callee inside the predicate) MUST be supplied at the call site as an
 * inlinable callable — either a literal arrow function or an identifier
 * resolving to a `celFn(...)`-marked declaration. The fold inlines the
 * arrow's body at every `pred(args)` site inside the predicate.
 *
 * Value-typed params (parameters used only in value positions) are bound
 * via `cel.bind` so the predicate inside the macro callback can reference
 * them by name.
 */
interface TailCallExtraParam {
  readonly name: string;
  readonly isCallable: boolean;
}

/**
 * Recognize a tail-call shape on a celFn helper. Returns:
 *  - `null` if the helper doesn't recurse at all (the regular inlining
 *    path handles non-recursive helpers).
 *  - `{ kind: "match" }` if the recursion matches a supported pattern.
 *  - `{ kind: "reject" }` if the helper recurses but the shape isn't
 *    foldable — the caller emits the diagnostic at the call site.
 */
function recognizeTailCallShape(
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
  //   base=false, early=true  → .exists, predicate is P (no negate)
  //   base=true,  early=false → .all,    predicate is !P
  //   …with !P early-arm    → .all,    predicate unwraps to P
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
function bodyCallsByName(node: ts.Node, name: string): boolean {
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
function predicateMentionsForbiddenName(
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

interface LengthZeroGuard {
  readonly returnValue: boolean;
}

/** Match `if (NAME.length === 0) return <bool>;`. */
function matchLengthZeroGuard(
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

interface HeadTailDestructure {
  readonly headName: string;
  readonly tailName: string;
}

/** Match `const [HEAD, ...TAIL] = NAME;`. */
function matchHeadTailDestructure(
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

interface PredicateArm {
  readonly predicate: ts.Expression;
  readonly returnValue: boolean;
}

/** Match `if (PRED) return <bool>;`. */
function matchPredicateArm(stmt: ts.Statement | undefined): PredicateArm | null {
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
function matchSelfTailCall(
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
function unwrapSingleReturn(stmt: ts.Statement): ts.Expression | null {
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
function unwrapLeadingNot(node: ts.Expression): ts.Expression | null {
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
function tryFoldTailRecursion(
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
  //   callable param → must be an inlineable callable (a literal arrow
  //     or a celFn helper resolved via the TypeChecker). Stored in a
  //     per-predicate substitution map and inlined when the emitter
  //     sees a call to this parameter.
  //   value param    → bound via cel.bind around the macro call so the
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
function emitTailCallMacro(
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
function resolveCallableArg(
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
function inlineSubstitutedFunctionParam(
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
// ---------------------------------------------------------------------------
// Branded-type constructor lowering (spec § Time and bytes, issue #6)
//
// timestamp(iso) / duration(d) / bytes(b) constructors from @mike-north/celscript-core
// lower to the corresponding CEL casts at the call site. Literal string
// arguments are validated at compile time:
//
//   - timestamp("...") → RFC 3339 grammar (a subset that covers what CEL
//     accepts portably: a year/month/day, optional time-of-day, optional
//     fractional seconds, optional timezone offset or 'Z').
//   - duration("...") → CEL duration grammar (sequence of unit-suffixed
//     numbers, units: h / m / s / ms / us / µs / ns).
//   - bytes("...") → emitted as a CEL byte-literal `b"..."`; the inner
//     content is escaped to keep the literal valid (quotes, backslashes,
//     non-printable bytes).
//
// Non-literal arguments pass through unchanged; the CEL runtime raises an
// error if the value at evaluation time can't be parsed.
// ---------------------------------------------------------------------------

/**
 * Lower a recognized branded-type constructor call into its CEL cast.
 * The caller has already confirmed the callee resolves to the
 * `@mike-north/celscript-core` export.
 */
function emitBrandedConstructor(
  kind: BrandedConstructorName,
  call: ts.CallExpression,
  ctx: EmitContext,
): Fragment {
  if (call.arguments.length !== 1) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${kind}()\` must be called with exactly one argument.`,
        call,
      ),
    );
    return EMPTY_FRAGMENT;
  }
  const arg = call.arguments[0];
  if (!arg) return EMPTY_FRAGMENT;

  // Literal-string arguments get format validation at compile time so the
  // author hears about a bad timestamp / duration before the policy hits
  // the runtime. Non-literal arguments (variable references, expressions)
  // pass through to the runtime — CEL parses them on each evaluation.
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
    const literal = arg.text;
    const validationError = validateBrandedLiteral(kind, literal);
    if (validationError !== null) {
      ctx.diagnostics.push(
        diag(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX, validationError, arg),
      );
      return EMPTY_FRAGMENT;
    }
    if (kind === "bytes") {
      // CEL byte-literal syntax: prefix the string literal with `b`. The
      // inner content is the user's literal verbatim — TS already gave us
      // the unescaped string value via `arg.text`, so we re-escape only
      // the characters CEL string lexing requires (quotes, backslashes,
      // and non-printable bytes via `\xHH`).
      return frag(`bytes(b"${escapeCelBytesLiteral(literal)}")`, locOf(call));
    }
    return frag(`${kind}("${escapeCelStringLiteral(literal)}")`, locOf(call));
  }

  // Non-literal: emit the constructor with the compiled argument.
  return wrap(compose(`${kind}(`, emit(arg, ctx), ")"), locOf(call));
}

/**
 * Validate the textual contents of a branded-type literal at compile time.
 * Returns `null` on success, or an error message string explaining the
 * failure. Each validator covers the portable subset that the reference
 * CEL runtimes (cel-go, cel-cpp, cel-java) accept; runtime divergence
 * here would defeat the purpose of compile-time validation.
 */
function validateBrandedLiteral(
  kind: BrandedConstructorName,
  literal: string,
): string | null {
  switch (kind) {
    case "timestamp":
      return validateRfc3339Timestamp(literal);
    case "duration":
      return validateCelDuration(literal);
    case "bytes":
      // Bytes literals accept any string — CEL allows arbitrary byte
      // sequences. The escaper handles non-printable characters at emit
      // time. No further validation is needed.
      return null;
  }
}

/**
 * Validate an RFC 3339 timestamp literal. The grammar is documented at
 * https://datatracker.ietf.org/doc/html/rfc3339#section-5.6, but the
 * portable CEL subset is narrower: it accepts ISO 8601 timestamps with
 * a 'T' time separator (not space), a 4-digit year, and either 'Z' or
 * a `±HH:MM` offset for the timezone.
 *
 * We do a syntactic check via a regex and then a semantic check on the
 * components (month 1–12, day 1–31, etc.) so the diagnostic catches
 * "2026-13-01" before the CEL runtime would.
 */
function validateRfc3339Timestamp(s: string): string | null {
  // CEL spec requires a full date-time-with-timezone — date-only and naive
  // (no-tz) datetimes both error at runtime. We mirror that strictly so
  // the compile-time check actually prevents the runtime error.
  //
  // Form: YYYY-MM-DDTHH:MM:SS(.fraction)?(Z | [+-]HH:MM)
  const re =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/;
  const m = re.exec(s);
  if (!m) {
    return `\`timestamp("...")\` argument is not a valid RFC 3339 timestamp (expected YYYY-MM-DDTHH:MM:SS[.fraction]<Z | ±HH:MM>): ${JSON.stringify(s)}.`;
  }
  const [, yyyy, mm, dd, hh, mi, ss, tz, _sign, tzh, tzm] = m;
  if (
    yyyy === undefined ||
    mm === undefined ||
    dd === undefined ||
    hh === undefined ||
    mi === undefined ||
    ss === undefined ||
    tz === undefined
  ) {
    return `\`timestamp("...")\` internal validation error parsing ${JSON.stringify(s)}.`;
  }
  const year = Number(yyyy);
  const monthN = Number(mm);
  const dayN = Number(dd);
  if (monthN < 1 || monthN > 12) {
    return `\`timestamp("...")\` month out of range (1-12): ${JSON.stringify(s)}.`;
  }
  // Day-of-month must be valid for the given month, including February's
  // 28 / 29 split for leap years. Without this check, "2026-02-31" passes
  // the static check and falls to the CEL runtime as a parse error.
  const maxDay = daysInMonth(year, monthN);
  if (dayN < 1 || dayN > maxDay) {
    return `\`timestamp("...")\` day out of range (1-${String(maxDay)}) for ${yyyy}-${mm}: ${JSON.stringify(s)}.`;
  }
  if (Number(hh) > 23) {
    return `\`timestamp("...")\` hour out of range (0-23): ${JSON.stringify(s)}.`;
  }
  if (Number(mi) > 59) {
    return `\`timestamp("...")\` minute out of range (0-59): ${JSON.stringify(s)}.`;
  }
  // CEL accepts leap-second 60 per the spec; we follow.
  if (Number(ss) > 60) {
    return `\`timestamp("...")\` second out of range (0-60): ${JSON.stringify(s)}.`;
  }
  // Timezone offset (when not 'Z') must have legal HH and MM components.
  // Without this check, "+99:99" would pass the regex but fail at runtime.
  if (tz !== "Z") {
    const tzHour = Number(tzh);
    const tzMin = Number(tzm);
    if (tzHour > 23) {
      return `\`timestamp("...")\` timezone hour out of range (0-23): ${JSON.stringify(s)}.`;
    }
    if (tzMin > 59) {
      return `\`timestamp("...")\` timezone minute out of range (0-59): ${JSON.stringify(s)}.`;
    }
  }
  return null;
}

/**
 * Days-in-month, including leap-year handling for February. Proleptic
 * Gregorian: a year is a leap year iff it's divisible by 4, except
 * century years that aren't divisible by 400.
 */
function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2: {
      const isLeap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      return isLeap ? 29 : 28;
    }
    default:
      return 0;
  }
}

/**
 * Validate a CEL duration literal: a sequence of unit-suffixed numbers.
 * Supported units: `h`, `m`, `s`, `ms`, `us` / `µs`, `ns`. An optional
 * leading sign is accepted. The grammar matches Go's `time.ParseDuration`
 * (which the reference cel-go implementation defers to) modulo Unicode
 * normalization of `µs`.
 */
function validateCelDuration(s: string): string | null {
  if (s === "") {
    return `\`duration("...")\` argument is empty.`;
  }
  // Tokenize: optional leading sign, then one-or-more (number, unit) pairs.
  // The number can be a decimal (with optional fractional part).
  const tokenRe = /(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)/g;
  let pos = 0;
  if (s.startsWith("+") || s.startsWith("-")) pos = 1;
  if (pos === s.length) {
    return `\`duration("...")\` argument has only a sign: ${JSON.stringify(s)}.`;
  }
  tokenRe.lastIndex = pos;
  let consumed = pos;
  let matches = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(s)) !== null) {
    if (m.index !== consumed) break;
    consumed = m.index + m[0].length;
    matches += 1;
  }
  if (matches === 0 || consumed !== s.length) {
    return `\`duration("...")\` argument is not a valid CEL duration: ${JSON.stringify(s)}. Expected unit-suffixed numbers like \`60s\`, \`1h30m\`, or \`100ms\`.`;
  }
  return null;
}

/**
 * Escape a string for emission inside a CEL double-quoted string literal.
 * CEL string literals follow the same escaping rules as C-style strings;
 * we escape quotes, backslashes, and the standard whitespace controls.
 * Non-printable bytes outside the basic set are emitted via `\xHH` so the
 * CEL parser stays happy regardless of source encoding.
 */
function escapeCelStringLiteral(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 0x22) out += '\\"';       // "
    else if (ch === 0x5c) out += "\\\\"; // \
    else if (ch === 0x0a) out += "\\n";
    else if (ch === 0x0d) out += "\\r";
    else if (ch === 0x09) out += "\\t";
    else if (ch < 0x20 || ch === 0x7f) {
      out += "\\x" + ch.toString(16).padStart(2, "0");
    } else {
      out += s[i] ?? "";
    }
  }
  return out;
}

/**
 * Escape a string for emission inside a CEL byte-literal (`b"..."`).
 *
 * CEL bytes values are sequences of bytes (each in 0x00–0xFF). The
 * input here is a TypeScript `string` (a sequence of UTF-16 code units
 * representing Unicode codepoints), so we UTF-8 encode each codepoint
 * into its byte sequence and emit each byte as either a printable
 * ASCII character or a `\xHH` escape. This guarantees every emitted
 * escape fits the `\xHH` form regardless of input codepoint, including
 * codepoints >= 0x100 and surrogate-pair-encoded codepoints >= 0x10000
 * (a previous version used `charCodeAt` and emitted invalid `\x100`-
 * style escapes for those).
 *
 * Bytes literals differ from string literals in one important way:
 * non-printable bytes (< 0x20 or >= 0x7f) MUST be escaped as `\xHH`
 * for portability across CEL runtimes (some parsers reject raw
 * non-ASCII bytes inside `b"..."`). String literals treat the same
 * codepoints as valid Unicode content and leave them in place.
 */
function escapeCelBytesLiteral(s: string): string {
  let out = "";
  // Iterating with `for ... of` over a string yields whole codepoints —
  // surrogate pairs are combined automatically.
  for (const char of s) {
    const cp = char.codePointAt(0);
    if (cp === undefined) continue; // unreachable for non-empty chars
    for (const byte of utf8EncodeCodepoint(cp)) {
      if (byte === 0x22) out += '\\"';       // "
      else if (byte === 0x5c) out += "\\\\"; // \
      else if (byte === 0x0a) out += "\\n";
      else if (byte === 0x0d) out += "\\r";
      else if (byte === 0x09) out += "\\t";
      else if (byte < 0x20 || byte >= 0x7f) {
        // Non-printable byte: escape as \xHH. Two-digit zero-padded hex.
        out += "\\x" + byte.toString(16).padStart(2, "0");
      } else {
        out += String.fromCharCode(byte);
      }
    }
  }
  return out;
}

/**
 * Encode a Unicode codepoint as UTF-8 bytes. Returns 1–4 bytes for any
 * valid Unicode scalar (U+0000–U+10FFFF), each in 0x00–0xFF.
 */
function utf8EncodeCodepoint(cp: number): readonly number[] {
  if (cp < 0x80) return [cp];
  if (cp < 0x800) {
    return [0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)];
  }
  if (cp < 0x10000) {
    return [
      0xe0 | (cp >> 12),
      0x80 | ((cp >> 6) & 0x3f),
      0x80 | (cp & 0x3f),
    ];
  }
  return [
    0xf0 | (cp >> 18),
    0x80 | ((cp >> 12) & 0x3f),
    0x80 | ((cp >> 6) & 0x3f),
    0x80 | (cp & 0x3f),
  ];
}
