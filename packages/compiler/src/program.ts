import ts from "typescript";
import { extractZones, type CelZone } from "./extract.js";
import { buildProgram } from "./compile.js";

export interface ZoneProgramOptions {
  readonly fileName?: string;
  readonly host?: "auto" | "node" | "browser";
  readonly additionalFiles?: Readonly<Record<string, string>>;
}

export interface ZoneProgram {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly sourceFile: ts.SourceFile;
  readonly zones: readonly CelZone[];
}

/**
 * Builds the same in-memory ts.Program the compiler uses (same host
 * machinery, same ambient dts) and extracts zones — without compiling.
 * Used by tooling (e.g. @mike-north/celscript-explain) that needs the
 * checker but not CEL output. Does not change the compile path.
 */
export function createZoneProgram(
  source: string,
  options: ZoneProgramOptions = {},
): ZoneProgram {
  const fileName = options.fileName ?? "/input.ts";
  const program = buildProgram(
    source,
    fileName,
    options.host ?? "auto",
    options.additionalFiles,
  );
  const sourceFile = program.getSourceFile(fileName);
  if (!sourceFile) throw new Error(`source file not found: ${fileName}`);
  return {
    program,
    checker: program.getTypeChecker(),
    sourceFile,
    zones: extractZones(sourceFile),
  };
}
