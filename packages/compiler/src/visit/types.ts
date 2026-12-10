import type ts from "typescript";
import type { Diagnostic } from "../diagnostics.js";
import type { Fragment, SourceLocation } from "../sourcemap.js";
import type { PackRequirement, Precondition, StringDomain } from "../packs/types.js";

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
export class BoundIdentifierSet {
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

export interface EmitContext {
  /** Allows a field read only while a surrounding presence branch owns it. */
  optionalReadDepth?: number;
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
export type SubstitutedCallable =
  | { readonly kind: "arrow"; readonly arrow: ts.ArrowFunction }
  | { readonly kind: "helper"; readonly helper: CelFnHelper };

export interface EmitResult {
  readonly cel: string;
  readonly diagnostics: Diagnostic[];
  readonly sourceMap: SourceMap;
  readonly requiredPacks: PackRequirement[];
  readonly assumedPreconditions: Precondition[];
}

export type BrandedConstructorName = "timestamp" | "duration" | "bytes";

export type ConcatReceiverKind = "string" | "list";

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
export type NumericDomain = "int" | "double" | "flexible" | "opaque" | "mixed";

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
export type ConstBinding =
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

export type CelResultFamily =
  | "string"
  | "number"
  | "boolean"
  | "null"
  | "list"
  | "object"
  | "timestamp"
  | "duration"
  | "bytes";

export type ChainStep =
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

export type BitwiseOperandRole = "operand" | "shift-count";

export type RelationalFamily = "number" | "string" | "boolean" | "timestamp" | "duration" | "bytes";
export type RelationalFamilies =
  | { kind: "opaque" }
  | { kind: "unsupported" }
  | { kind: "orderable"; families: Set<RelationalFamily> };

export interface CelFnHelper {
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

/** A successfully recognized tail-call shape, ready for emit. */
export interface TailCallShape {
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
export interface TailCallExtraParam {
  readonly name: string;
  readonly isCallable: boolean;
}

export interface LengthZeroGuard {
  readonly returnValue: boolean;
}

export interface HeadTailDestructure {
  readonly headName: string;
  readonly tailName: string;
}

export interface PredicateArm {
  readonly predicate: ts.Expression;
  readonly returnValue: boolean;
}

// Re-export SourceMap type for EmitResult consumers
import type { SourceMap } from "../sourcemap.js";
export type { SourceMap };
