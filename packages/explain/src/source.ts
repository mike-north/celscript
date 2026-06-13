/**
 * Convenience entry point: explain all zones in a source string.
 *
 * Drives the compiler's existing host machinery (createZoneProgram) and
 * calls explainZone for each extracted zone. Passes ExplainOptions fields
 * through to ZoneProgramOptions.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 * § Public API
 */
import { createZoneProgram } from "@mike-north/celscript-compiler";
import type { ExplainOptions, ExplanationResult } from "./types.js";
import { explainZone } from "./walker.js";

/**
 * Parses `source`, extracts all celscript zones, and returns one
 * ExplanationResult per zone (in source order).
 *
 * Returns an empty array when the source contains no zones.
 * Never throws — all unknown constructs produce bail-out nodes.
 */
export function explainSource(source: string, options?: ExplainOptions): ExplanationResult[] {
  // Build ZoneProgramOptions conditionally to satisfy exactOptionalPropertyTypes:
  // undefined values must not be present as keys, only absent.
  const programOptions = {
    ...(options?.fileName !== undefined && { fileName: options.fileName }),
    ...(options?.host !== undefined && { host: options.host }),
    ...(options?.additionalFiles !== undefined && {
      additionalFiles: options.additionalFiles,
    }),
  };
  // Guard against RangeError (stack overflow) from pathologically deep inputs
  // that can escape from the TypeScript binder inside createZoneProgram.
  // Per the "never throws" contract at the package boundary, return [] rather
  // than propagating — no zones are recoverable from a failed parse/bind step.
  let programResult: ReturnType<typeof createZoneProgram>;
  try {
    programResult = createZoneProgram(source, programOptions);
  } catch {
    return [];
  }
  const { checker, zones } = programResult;

  return zones.map((zone) => explainZone(zone, checker, options));
}
