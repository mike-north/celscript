import ts from "typescript";
import { type Diagnostic, type SourceRange, createDiagnostic, DIAGNOSTIC_CODES } from "./diagnostics.js";
import { extractZones, type CelZone } from "./extract.js";
import { emitCel } from "./visit.js";

export interface CompileOptions {
  /** Synthetic filename for the source — only affects diagnostics. */
  readonly fileName?: string;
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
}

export interface CompileResult {
  readonly zones: readonly CompiledZone[];
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * Synthetic path for the ambient module declaration that resolves
 * `import { expr } from "@celscript/core"`. Using a leading slash means the
 * file looks absolute to the TS module resolver and won't collide with any
 * real file on disk.
 */
const AMBIENT_PATH = "/__celscript_ambient__.d.ts";

/**
 * The minimum `@celscript/core` surface the type checker needs to infer
 * `ctx: Ctx` from `expr<Ctx>((ctx) => …)`. Kept independently of the real
 * `@celscript/core` package so the compiler doesn't depend on a built sibling
 * — important for fast tests and for the in-browser story later.
 */
const AMBIENT_DTS = `
declare module "@celscript/core" {
  export interface Expression<Ctx> {
    readonly eval: (ctx: Ctx) => unknown;
    readonly source: string | undefined;
    readonly cel: string | undefined;
  }
  export interface ExprOptions {
    readonly source?: string;
    readonly cel?: string;
  }
  export function expr<Ctx>(
    fn: (ctx: Ctx) => unknown,
    options?: ExprOptions
  ): Expression<Ctx>;
}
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
  const program = buildProgram(source, fileName);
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

  const zones: CelZone[] = extractZones(sourceFile);
  const compiled: CompiledZone[] = [];
  const allDiagnostics: Diagnostic[] = [];

  for (const zone of zones) {
    const { cel, diagnostics } = emitCel(zone, checker);
    const compiledZone: CompiledZone = {
      zoneRange: rangeOf(zone.exportAssignment),
      bodyRange: rangeOf(zone.body),
      cel: diagnostics.some((d) => d.severity === "error") ? null : cel,
      diagnostics,
    };
    compiled.push(compiledZone);
    allDiagnostics.push(...diagnostics);
  }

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

/**
 * Build a typed Program with the user's source plus a synthetic ambient
 * declaration that resolves `@celscript/core`.
 *
 * In **Node**, `ts.sys` is defined and we wrap a real `CompilerHost` so the
 * checker can load the standard `lib.es*.d.ts` files — giving full type info
 * for globals, primitives, and built-in generics.
 *
 * In the **browser**, `ts.sys` is undefined (no filesystem). We provide a
 * fully synthetic host that only knows about our virtual files. The checker
 * still runs, but anything depending on lib types degrades to `any`. That's
 * the graceful-degradation contract: Tier 1 syntactic features keep working,
 * and Tier 2 type-aware features no-op (fall back to current behavior) when
 * the operand's type can't be resolved.
 */
function buildProgram(source: string, fileName: string): ts.Program {
  const virtual = new Map<string, string>([
    [AMBIENT_PATH, AMBIENT_DTS],
    [fileName, source],
  ]);

  // `ts.sys` is typed as a required `ts.System` but is `undefined` at runtime
  // in non-Node environments (browsers, web workers, edge). The typeof check
  // is the only honest cross-environment detection.
  const realHost: ts.CompilerHost | null =
    typeof ts.sys === "undefined" ? null : ts.createCompilerHost(PROGRAM_OPTIONS);

  const host: ts.CompilerHost = {
    getSourceFile(name, langVersion, onError, shouldCreate) {
      const v = virtual.get(name);
      if (v !== undefined) {
        return ts.createSourceFile(name, v, langVersion, /*setParentNodes*/ true);
      }
      return realHost?.getSourceFile(name, langVersion, onError, shouldCreate);
    },
    getDefaultLibFileName: (opts) =>
      realHost?.getDefaultLibFileName(opts) ?? "/lib.d.ts",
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

  return ts.createProgram({
    rootNames: [fileName, AMBIENT_PATH],
    options: PROGRAM_OPTIONS,
    host,
  });
}

function rangeOf(node: ts.Node): SourceRange {
  return { start: node.getStart(), end: node.getEnd() };
}
