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

export function compile(source: string, options: CompileOptions = {}): CompileResult {
  const fileName = options.fileName ?? "input.ts";
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    /*setParentNodes*/ true,
    ts.ScriptKind.TS
  );

  const zones: CelZone[] = extractZones(sourceFile);
  const compiled: CompiledZone[] = [];
  const allDiagnostics: Diagnostic[] = [];

  for (const zone of zones) {
    const { cel, diagnostics } = emitCel(zone, sourceFile);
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

function rangeOf(node: ts.Node): SourceRange {
  return { start: node.getStart(), end: node.getEnd() };
}
