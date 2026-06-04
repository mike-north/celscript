/**
 * Extension-pack framework data model (Phase 1).
 *
 * See docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md.
 * Phase 1 defines the types and the registry/dispatch machinery with NO real
 * packs; the lowering hooks that consume `ts.Node`s arrive in later phases.
 */

/** A CEL type name as it appears in a pack function signature, e.g. "string", "int", "list<string>". */
export type CelType = string;

/**
 * A function a pack provides; the host must register it, the JS reference impl must match it.
 *
 * TODO: `params` is a flat list and cannot express optional or variadic arities.
 * `strings16.indexOf`/`strings16.lastIndexOf` each have a 3-arg `fromIndex` overload
 * that is only documented in `semantics` prose.  A future revision should add
 * `optionalParams`/`variadicParam` fields (or a discriminated union) so multi-arity
 * host fns are structurally expressible without relying on prose comments.
 */
export interface PackFn {
  /** Dotted name as emitted in CEL, e.g. "strings16.length". */
  readonly celName: string;
  readonly params: readonly CelType[];
  readonly returns: CelType;
  /** Human-readable semantics contract (prose; the normative reference). */
  readonly semantics: string;
}

/** A branded refined type a pack introduces (e.g. decimal's `Decimal`). Phase 1 stores only the name. */
export interface BrandSpec {
  readonly brandName: string;
}

/** Identifier for a governed TypeScript form (a capability), e.g. "string.length". */
export type CapabilityId = string;

/** A row in a pack's documentation matrix: a capability and the TS surface it unlocks. */
export interface DocsMatrixRow {
  readonly capability: CapabilityId;
  readonly unlocks: readonly string[];
}

/** A declarative description of one extension pack. */
export interface PackDescriptor {
  readonly name: string;
  readonly version: string;
  /** CEL namespace all provided fns are emitted under, e.g. "strings16". */
  readonly celNamespace: string;
  readonly summary: string;
  /** Names of packs this pack requires; enabling it auto-enables these. */
  readonly dependsOn: readonly string[];
  readonly providedFns: readonly PackFn[];
  readonly brandedTypes?: readonly BrandSpec[];
  /**
   * Capabilities for which this pack contributes a `pack` enabler.
   *
   * Phase 1 simplification: a flat list of capability ids. Phase 2 replaces
   * this with `enablers: CapabilityEnabler[]` (per design §2.4) carrying the
   * lowering logic for each capability — a deliberate, tracked migration.
   * `PackDescriptor` is not part of the public API yet for this reason.
   */
  readonly enables: readonly CapabilityId[];
  readonly docsMatrix: readonly DocsMatrixRow[];
}

/** Input-data domain assumption an author/integrator can assert. */
export type StringDomain = "ascii" | "bmp";

/** What a compiled zone requires of its host CEL environment. */
export interface PackRequirement {
  readonly name: string;
  readonly version: string;
}

/** What a compiled zone assumes about its input data for value-equivalence to hold. */
export interface Precondition {
  /** Stable kind discriminator, e.g. "string-domain". */
  readonly kind: string;
  /** Human-readable description, e.g. "all strings assumed BMP". */
  readonly detail: string;
}

/** The resolved pack environment threaded through compilation. */
export interface PackEnv {
  readonly enabledPacks: ReadonlySet<string>;
  readonly stringDomain?: StringDomain;
}
