import ts from "typescript";
import {
  type Diagnostic,
  type SourceRange,
  createDiagnostic,
  DIAGNOSTIC_CODES,
} from "./diagnostics.js";
import { extractZones, type CelZone } from "./extract.js";
import { emitCel } from "./visit/index.js";
import { resultTypeDiagnosticsForZone } from "./result-type.js";
import { type SourceMap, emptySourceMap } from "./sourcemap.js";
import { resolvePacks } from "./packs/registry.js";
import type { PackEnv, PackRequirement, Precondition, StringDomain } from "./packs/types.js";

export interface CompileOptions {
  /** Synthetic filename for the source — only affects diagnostics. */
  readonly fileName?: string;
  /**
   * Which compiler host to build:
   *  - `"auto"` (default) — wraps `ts.createCompilerHost` when `ts.sys` is
   *    available (Node), otherwise uses the synthetic browser host
   *  - `"node"` — force the Node host (only valid in environments where
   *    `ts.sys` is defined)
   *  - `"browser"` — force the synthetic host with the minimal lib (Array,
   *    ReadonlyArray, Record). Use this to exercise the browser code path
   *    from Node tests, or to opt out of host disk access when bundling.
   */
  readonly host?: "auto" | "node" | "browser";
  /**
   * Additional in-memory source files keyed by absolute virtual path.
   *
   * Used for two cases:
   *  - Tests that exercise `celFn` helpers without touching disk
   *  - The in-browser playground, where helper modules live alongside the
   *    zone in a virtual filesystem
   *
   * Each entry becomes an importable module — `import { foo } from
   * "./helpers"` resolves to `additionalFiles["/helpers.ts"]` when the zone
   * lives at `/input.ts`. In Node host mode, real-disk imports still work
   * alongside these; additionalFiles are merged into the virtual map.
   */
  readonly additionalFiles?: Readonly<Record<string, string>>;
  /**
   * Extension packs to enable for this compilation. The integrator declares
   * which packs the target CEL runtime registers. Default: none (base envelope
   * only). Unknown names produce a top-level PACK_REQUIRED diagnostic.
   * See docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md.
   */
  readonly packs?: readonly string[];
  /**
   * Assert the input-data string domain so the compiler may lower UTF-16
   * string APIs to base CEL (value-equivalent for BMP/ASCII text). A
   * trust-boundary assertion; default: no assumption.
   */
  readonly assumeStringDomain?: StringDomain;
}

export interface CompiledZone {
  /** Range of the `export const expression = …` statement in the source. */
  readonly zoneRange: SourceRange;
  /** Range of the arrow-function body that holds the expression. */
  readonly bodyRange: SourceRange;
  /** Compiled CEL string, or `null` if the zone had errors. */
  readonly cel: string | null;
  /** Diagnostics emitted for this zone. */
  readonly diagnostics: readonly Diagnostic[];
  /**
   * Bidirectional sourcemap between the emitted CEL string and the
   * originating TypeScript source ranges (including helper files for
   * inlined `celFn` helpers). For zones with errors this is an empty
   * map — present so consumers don't need to null-check.
   */
  readonly sourceMap: SourceMap;
  /** Packs this zone's compiled CEL requires the host environment to register. */
  readonly requiredPacks: readonly PackRequirement[];
  /** Input-data assumptions under which this zone's CEL is value-equivalent. */
  readonly assumedPreconditions: readonly Precondition[];
}

export interface CompileResult {
  readonly zones: readonly CompiledZone[];
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * Synthetic path for the ambient module declaration that resolves
 * `import { expr } from "@mike-north/celscript-core"`. Using a leading slash means the
 * file looks absolute to the TS module resolver and won't collide with any
 * real file on disk.
 */
const AMBIENT_PATH = "/__celscript_ambient__.d.ts";

/**
 * The minimum `@mike-north/celscript-core` surface the type checker needs to infer
 * `ctx: Ctx` from `expr<Ctx>((ctx) => …)`. Kept independently of the real
 * `@mike-north/celscript-core` package so the compiler doesn't depend on a built sibling
 * — important for fast tests and for the in-browser story later.
 *
 * Exported so authoring surfaces (demo editor, LSP plugin, ESLint plugin) can
 * register the **exact** ambient module text the compiler type-checks against.
 * Registering a different declaration surface causes spurious TS diagnostics
 * in the editor while the compiler accepts the same code.
 *
 * @public
 */
export const CORE_AMBIENT_DTS = `
declare module "@mike-north/celscript-core" {
  export interface Expression<Ctx, Result = unknown> {
    readonly eval: (ctx: Ctx) => Result;
    readonly source: string | undefined;
    readonly cel: string | undefined;
  }
  export interface ExprOptions {
    readonly source?: string;
    readonly cel?: string;
  }
  export function expr<Ctx, Result = unknown>(
    fn: (ctx: Ctx) => Result,
    options?: ExprOptions
  ): Expression<Ctx, Result>;

  // A celscript-subset helper. The brand is type-level only; at runtime the
  // value is the wrapped function unchanged. The compiler recognizes call
  // sites whose callee resolves to a celFn-marked declaration and inlines
  // the helper body via cel.bind. See spec/10-subset.md § celFn helpers
  // and spec/20-lowering.md § celFn inlining for the normative rules.
  export type CelFn<Args extends readonly unknown[], R> =
    ((...args: Args) => R) & { readonly __celFnBrand: "CelFn" };
  export function celFn<Args extends readonly unknown[], R>(
    fn: (...args: Args) => R
  ): CelFn<Args, R>;

  // Branded value types for CEL primitives that have no native TS form
  // (issue #6). The brand fields are type-level only; at runtime each
  // constructor is the identity function on its string argument.
  //
  // The brand keys are 'unique symbol's (mirroring packages/core/src/
  // branded.ts) so they don't appear as real string-keyed properties.
  // The resulting type is structurally assignable to 'string' — the
  // existing 'typesAreDisjoint' check does NOT classify Timestamp and
  // string as disjoint. Cross-brand '===' is rejected separately by
  // 'hasBrandedTypeDisagreement' in visit.ts, which recognizes a
  // brand-vs-non-brand or brand-vs-different-brand pair specifically.
  //
  // Accessor methods are declared on each type so the TypeChecker
  // accepts 't.getFullYear()' etc. inside a zone; the compiler lowers
  // the call to the corresponding CEL method.
  const __celTimestampBrand: unique symbol;
  const __celDurationBrand: unique symbol;
  const __celBytesBrand: unique symbol;
  const __celBmpStringBrand: unique symbol;
  const __celAsciiStringBrand: unique symbol;
  export type BmpString = string & { readonly [__celBmpStringBrand]: "BmpString" };
  export type AsciiString = string & { readonly [__celAsciiStringBrand]: "AsciiString" };
  export type Timestamp = string & {
    readonly [__celTimestampBrand]: "Timestamp";
    getFullYear(): number;
    getMonth(): number;
    getDate(): number;
    getHours(): number;
    getMinutes(): number;
    getSeconds(): number;
    getMilliseconds(): number;
    getDayOfWeek(): number;
    getDayOfYear(): number;
  };
  export type Duration = string & {
    readonly [__celDurationBrand]: "Duration";
    getHours(): number;
    getMinutes(): number;
    getSeconds(): number;
    getMilliseconds(): number;
  };
  export type Bytes = string & { readonly [__celBytesBrand]: "Bytes" };
  export function timestamp(iso: string): Timestamp;
  export function duration(d: string): Duration;
  export function bytes(b: string): Bytes;
}
`;

/**
 * Synthetic lib path served to the program. In Node, the host delegates
 * lib resolution to `ts.createCompilerHost`, which loads the real
 * `lib.es*.d.ts` files. In the browser there's no filesystem, so we supply
 * a *minimal* lib that declares the handful of well-known globals the
 * checker needs to recognize TypeScript shorthand like `T[]` (which
 * desugars to `Array<T>`) and `Record<K, V>`. Without this, Tier 2 features
 * that rely on `checker.isArrayType` — most importantly the `for-in` over
 * a typed array defense — silently no-op.
 */
const SYNTHETIC_LIB_PATH = "/__celscript_minimal_lib__.d.ts";

/**
 * Just enough of `lib.es5.d.ts` for the type checker to resolve every form
 * the celscript subset supports against a typed Context: `T[]`,
 * `readonly T[]`, `Record<K, V>`, the array macro methods, the supported
 * string methods, `Object.keys`, `Array.isArray`, the `Math` namespace, and
 * the `String`/`Number`/`Boolean` cast functions. The declarations are
 * surface-only and deliberately narrower than the real `lib.es5.d.ts` —
 * e.g. macro callbacks take a single parameter and must return `boolean`,
 * matching the subset's own constraints. When running in Node the real
 * host's lib files take precedence over this one.
 *
 * Keep this in sync with the subset surface (spec/10-subset.md): a typed
 * method that compiles under the Node host but produces `CEL022 TS2339`
 * under the browser host means a declaration is missing here. The converse
 * also holds — do NOT declare members the Node host's real lib lacks
 * (e.g. `.contains` / `.matches`, which are CEL method spellings, not JS
 * String methods): both hosts reject them on typed receivers today, and
 * declaring them only here would make the browser *more* permissive than
 * Node. The demo's
 * browser-host template suite (apps/demo/lib/templates.test.ts) guards
 * this end to end.
 */
const SYNTHETIC_LIB_DTS = `
interface SymbolConstructor {
  readonly iterator: unique symbol;
}
declare var Symbol: SymbolConstructor;
interface Symbol {}
interface IteratorResult<T> {
  done: boolean;
  value: T;
}
interface Iterator<T> {
  next(): IteratorResult<T>;
}
interface Iterable<T> {
  [Symbol.iterator](): Iterator<T>;
}
interface IterableIterator<T> extends Iterator<T> {
  [Symbol.iterator](): IterableIterator<T>;
}
interface Array<T> {
  readonly length: number;
  [n: number]: T;
  [Symbol.iterator](): IterableIterator<T>;
  some(predicate: (value: T) => boolean): boolean;
  every(predicate: (value: T) => boolean): boolean;
  filter(predicate: (value: T) => boolean): T[];
  map<U>(callbackfn: (value: T) => U): U[];
  includes(searchElement: T): boolean;
  concat(...items: (T | readonly T[])[]): T[];
}
interface ReadonlyArray<T> {
  readonly length: number;
  readonly [n: number]: T;
  [Symbol.iterator](): IterableIterator<T>;
  some(predicate: (value: T) => boolean): boolean;
  every(predicate: (value: T) => boolean): boolean;
  filter(predicate: (value: T) => boolean): T[];
  map<U>(callbackfn: (value: T) => U): U[];
  includes(searchElement: T): boolean;
  concat(...items: (T | readonly T[])[]): T[];
}
interface String {
  readonly length: number;
  trim(): string;
  split(separator: string, limit?: number): string[];
  replace(searchValue: string, replaceValue: string): string;
  startsWith(searchString: string, position?: number): boolean;
  endsWith(searchString: string, endPosition?: number): boolean;
  includes(searchString: string, position?: number): boolean;
  substring(start: number, end?: number): string;
  slice(start?: number, end?: number): string;
  charAt(pos: number): string;
  indexOf(searchString: string, position?: number): number;
  lastIndexOf(searchString: string, position?: number): number;
  toLowerCase(): string;
  toUpperCase(): string;
  concat(...strings: string[]): string;
}
interface ArrayConstructor {
  isArray(arg: unknown): arg is unknown[];
}
declare var Array: ArrayConstructor;
interface ObjectConstructor {
  keys(o: object): string[];
}
declare var Object: ObjectConstructor;
interface Math {
  min(...values: number[]): number;
  max(...values: number[]): number;
  abs(x: number): number;
  floor(x: number): number;
  ceil(x: number): number;
  round(x: number): number;
  trunc(x: number): number;
  sign(x: number): number;
  sqrt(x: number): number;
}
declare var Math: Math;
interface StringConstructor {
  (value?: unknown): string;
}
declare var String: StringConstructor;
interface NumberConstructor {
  (value?: unknown): number;
}
declare var Number: NumberConstructor;
interface BooleanConstructor {
  <T>(value?: T): boolean;
}
declare var Boolean: BooleanConstructor;
interface Boolean {}
interface Number {}
interface Function {}
interface Object {}
interface RegExp {}
interface IArguments {}
type Record<K extends keyof any, T> = { [P in K]: T };
`;

const PROGRAM_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.Latest,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
};

export function compile(source: string, options: CompileOptions = {}): CompileResult {
  const fileName = options.fileName ?? "/input.ts";
  const program = buildProgram(source, fileName, options.host ?? "auto", options.additionalFiles);
  const sourceFile = program.getSourceFile(fileName);
  if (!sourceFile) {
    // Should be unreachable — the host always returns our source.
    return {
      zones: [],
      diagnostics: [
        createDiagnostic(
          DIAGNOSTIC_CODES.INVALID_ZONE_SHAPE,
          "Internal error: source file unavailable to the type checker.",
          { start: 0, end: source.length },
          "error"
        ),
      ],
    };
  }
  const checker = program.getTypeChecker();

  const resolved = resolvePacks(options.packs ?? []);
  if (!resolved.ok) {
    return {
      zones: [],
      diagnostics: [
        createDiagnostic(
          DIAGNOSTIC_CODES.PACK_REQUIRED,
          `Unknown extension pack(s): ${resolved.unknown.map((n) => `"${n}"`).join(", ")}. ` +
            "Pass only registered pack names to the `packs` compile option.",
          { start: 0, end: source.length },
        ),
      ],
    };
  }
  const packEnv: PackEnv = {
    enabledPacks: resolved.enabled,
    // exactOptionalPropertyTypes: only spread stringDomain when it is defined
    // so the optional property is absent (not undefined) when unset.
    ...(options.assumeStringDomain !== undefined
      ? { stringDomain: options.assumeStringDomain }
      : {}),
  };
  const zones: CelZone[] = extractZones(sourceFile);
  const compiled: CompiledZone[] = [];
  const allDiagnostics: Diagnostic[] = [];
  const semanticDiagnostics = zones.some(zoneHasExplicitTypeInfo)
    ? program
        .getSemanticDiagnostics(sourceFile)
        .filter((d) => d.category === ts.DiagnosticCategory.Error)
        .filter(isReportableTypeScriptDiagnostic)
    : [];

  zones.forEach((zone, zoneIndex) => {
    const typeDiagnostics = zoneHasExplicitTypeInfo(zone)
      ? typeScriptDiagnosticsForZone(semanticDiagnostics, sourceFile, zone)
      : [];
    const resultDiagnostics = resultTypeDiagnosticsForZone(zone, checker);
    const emitted = emitCel(zone, checker, zoneIndex, packEnv);
    const diagnostics = [...typeDiagnostics, ...resultDiagnostics, ...emitted.diagnostics];
    const hasError = diagnostics.some((d) => d.severity === "error");
    const compiledZone: CompiledZone = {
      zoneRange: rangeOf(zone.exportAssignment),
      bodyRange: rangeOf(zone.body),
      cel: hasError ? null : emitted.cel,
      diagnostics,
      sourceMap: hasError ? emptySourceMap(zoneIndex) : emitted.sourceMap,
      requiredPacks: emitted.requiredPacks,
      assumedPreconditions: emitted.assumedPreconditions,
    };
    compiled.push(compiledZone);
    allDiagnostics.push(...diagnostics);
  });

  if (zones.length === 0) {
    allDiagnostics.push(
      createDiagnostic(
        DIAGNOSTIC_CODES.INVALID_ZONE_SHAPE,
        "No snippet found. Expected `export default expr((ctx) => …)`.",
        { start: 0, end: source.length },
        "info"
      )
    );
  }

  return { zones: compiled, diagnostics: allDiagnostics };
}

function zoneHasExplicitTypeInfo(zone: CelZone): boolean {
  return Boolean((zone.markerCall.typeArguments?.length ?? 0) > 0 || zone.contextParam?.type);
}

function typeScriptDiagnosticsForZone(
  semanticDiagnostics: readonly ts.Diagnostic[],
  sourceFile: ts.SourceFile,
  zone: CelZone
): Diagnostic[] {
  const bodyRange = rangeOf(zone.body);
  return semanticDiagnostics
    .filter((d) => diagnosticOverlapsRange(d, sourceFile, bodyRange))
    .map((d) => {
      const start = d.start ?? bodyRange.start;
      const end = Math.max(start + (d.length ?? 0), start + 1);
      const message = ts.flattenDiagnosticMessageText(d.messageText, "\n");
      return createDiagnostic(
        DIAGNOSTIC_CODES.TYPESCRIPT_TYPE_ERROR,
        `TypeScript error TS${String(d.code)}: ${message}`,
        { start, end },
        "error"
      );
    });
}

function isReportableTypeScriptDiagnostic(diagnostic: ts.Diagnostic): boolean {
  // Do not forward every TypeScript diagnostic: celscript deliberately
  // supports a few CEL-native operations that TypeScript cannot model
  // directly, such as branded timestamp/duration arithmetic. These codes are
  // the property/element access errors that prove a typed Context lookup is
  // invalid and would otherwise compile to an unbound CEL field.
  return diagnostic.code === 2339 || diagnostic.code === 2551 || diagnostic.code === 7053;
}

function diagnosticOverlapsRange(
  diagnostic: ts.Diagnostic,
  sourceFile: ts.SourceFile,
  range: SourceRange
): boolean {
  if (diagnostic.file !== sourceFile || diagnostic.start === undefined) return false;
  const start = diagnostic.start;
  const end = Math.max(start + (diagnostic.length ?? 0), start + 1);
  return start < range.end && end > range.start;
}

/**
 * Build a typed Program with the user's source plus a synthetic ambient
 * declaration that resolves `@mike-north/celscript-core`.
 *
 * In **Node**, `ts.sys` is defined and we wrap a real `CompilerHost` so the
 * checker can load the standard `lib.es*.d.ts` files — giving full type info
 * for globals, primitives, and built-in generics.
 *
 * In the **browser**, `ts.sys` is undefined (no filesystem). We provide a
 * fully synthetic host that only knows about our virtual files plus a
 * minimal synthetic lib (Array, ReadonlyArray, Record) — just enough for
 * the checker to recognize `T[]`, `readonly T[]`, and `Record<K, V>` so
 * Tier 2 array-aware defenses fire instead of silently passing typed
 * arrays through. Things still missing from the real lib (Math globals,
 * String prototype, etc.) degrade to `any`; that matches existing
 * graceful-degradation behavior for the in-browser demo.
 */
export function buildProgram(
  source: string,
  fileName: string,
  hostMode: "auto" | "node" | "browser",
  additionalFiles: Readonly<Record<string, string>> | undefined,
): ts.Program {
  const virtual = new Map<string, string>([
    [AMBIENT_PATH, CORE_AMBIENT_DTS],
    [fileName, source],
  ]);
  if (additionalFiles) {
    for (const [path, content] of Object.entries(additionalFiles)) {
      virtual.set(path, content);
    }
  }

  // `ts.sys` is typed as a required `ts.System` but is `undefined` at runtime
  // in non-Node environments (browsers, web workers, edge). For `"auto"`
  // we detect; `"node"` / `"browser"` skip detection (the latter is what
  // tests use to exercise the browser code path from Node).
  const useNodeHost = hostMode === "node" || (hostMode === "auto" && typeof ts.sys !== "undefined");
  const realHost: ts.CompilerHost | null = useNodeHost
    ? ts.createCompilerHost(PROGRAM_OPTIONS)
    : null;
  // Only the browser path adds the synthetic lib — in Node, the real host
  // already loads the full lib.es*.d.ts files and a stub `Array<T>` here
  // would shadow them.
  if (realHost === null) {
    virtual.set(SYNTHETIC_LIB_PATH, SYNTHETIC_LIB_DTS);
  }

  const host: ts.CompilerHost = {
    getSourceFile(name, langVersion, onError, shouldCreate) {
      const v = virtual.get(name);
      if (v !== undefined) {
        return ts.createSourceFile(name, v, langVersion, /*setParentNodes*/ true);
      }
      return realHost?.getSourceFile(name, langVersion, onError, shouldCreate);
    },
    getDefaultLibFileName: (opts) => realHost?.getDefaultLibFileName(opts) ?? SYNTHETIC_LIB_PATH,
    writeFile: () => {
      // noop — we never emit.
    },
    getCurrentDirectory: () => realHost?.getCurrentDirectory() ?? "/",
    getDirectories: (path) => realHost?.getDirectories?.(path) ?? [],
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (name) => virtual.has(name) || (realHost?.fileExists(name) ?? false),
    readFile: (name) => virtual.get(name) ?? realHost?.readFile(name),
  };

  // In the browser, force the synthetic lib into the program as a root file
  // so the checker actually loads it. `getDefaultLibFileName` alone isn't
  // enough — it's only consulted if the program includes a "lib reference."
  const rootNames =
    realHost === null ? [fileName, AMBIENT_PATH, SYNTHETIC_LIB_PATH] : [fileName, AMBIENT_PATH];

  return ts.createProgram({
    rootNames,
    options: PROGRAM_OPTIONS,
    host,
  });
}

function rangeOf(node: ts.Node): SourceRange {
  return { start: node.getStart(), end: node.getEnd() };
}
