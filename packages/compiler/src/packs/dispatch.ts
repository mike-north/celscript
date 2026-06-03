/**
 * Ordered-enabler dispatch and the PACK_REQUIRED diagnostic builder.
 *
 * A capability (a governed TS form) lists its enablers in preference order:
 * base-conditional -> domain-assertion -> pack. Dispatch returns the first
 * applicable enabler, or null to reject (the caller then emits PACK_REQUIRED
 * enumerating every exit).
 *
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md §3.2
 */
import {
  DIAGNOSTIC_CODES,
  createDiagnostic,
  type Diagnostic,
  type SourceRange,
} from "../diagnostics.js";

/** Minimal view of the enablement environment an enabler predicate inspects. */
export interface EnablerEnv {
  readonly baseOk?: boolean;
  readonly domainOk?: boolean;
  /** True when the operand's resolved string domain is the stricter `"ascii"`
   *  (required for Unicode-sensitive ops: case mapping, whitespace trim). */
  readonly asciiOk?: boolean;
  readonly packs: ReadonlySet<string>;
}

export type EnablerKind = "base-conditional" | "domain-assertion" | "pack";

export type Enabler =
  | { readonly kind: "base-conditional"; readonly applies: (env: EnablerEnv) => boolean }
  | { readonly kind: "domain-assertion"; readonly applies: (env: EnablerEnv) => boolean }
  | { readonly kind: "pack"; readonly packName: string; readonly applies: (env: EnablerEnv) => boolean };

export interface Capability {
  readonly id: string;
  /** Human-readable label for diagnostics, e.g. "`s.substring` on arbitrary text". */
  readonly label: string;
  /** Enablers in preference order (cheapest/most-portable first). */
  readonly enablers: readonly Enabler[];
}

/** Return the first applicable enabler (preference order), or null to reject. */
export function chooseEnabler(cap: Capability, env: EnablerEnv): Enabler | null {
  for (const enabler of cap.enablers) {
    if (enabler.applies(env)) return enabler;
  }
  return null;
}

/**
 * Build the multi-exit PACK_REQUIRED diagnostic. `exits` are short phrases,
 * each describing one way to make the form compile.
 */
export function packRequiredDiagnostic(
  formLabel: string,
  exits: readonly string[],
  range: SourceRange,
  helpUri?: string,
): Diagnostic {
  const base = `${formLabel} is rejected because no enabled capability makes it value-equivalent.`;
  const message = exits.length === 0 ? base : `${base} To compile it: ${exits.join("; ")}.`;
  return createDiagnostic(
    DIAGNOSTIC_CODES.PACK_REQUIRED,
    message,
    range,
    "error",
    helpUri,
  );
}
