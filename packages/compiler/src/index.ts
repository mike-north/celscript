export {
  DIAGNOSTIC_CODES,
  DIVERGENCE_DOCS,
  createDiagnostic,
} from "./diagnostics.js";
export type {
  Diagnostic,
  DiagnosticCode,
  DiagnosticSeverity,
  SourceRange,
} from "./diagnostics.js";

export { COMPILER_VERSION } from "./version.js";

export { compile, CORE_AMBIENT_DTS } from "./compile.js";
export type { CompileOptions, CompileResult, CompiledZone } from "./compile.js";

export { extractZones } from "./extract.js";
export type { CelZone } from "./extract.js";
export { createZoneProgram } from "./program.js";
export type { ZoneProgram, ZoneProgramOptions } from "./program.js";
export {
  isAssignableToString,
  isBrandedType,
  isOpaqueType,
  isArrayLikeReceiverType,
  typeHasKnownListSemantics,
  typeHasKnownStringValueSemantics,
  typeHasObjectKeysReceiverSemantics,
  typeHasStringLengthSemantics,
  typeAllowsBooleanCondition,
} from "./recognizers.js";
export type {
  SourceMap,
  SourceMapEntry,
  SourceLocation,
  SourceMapV3,
} from "./sourcemap.js";
// Public manifest/option types. `PackDescriptor` is intentionally NOT exported
// yet: it has no public consumer in Phase 1 (the `packs` option takes string
// names), and its shape changes in Phase 2 (the `enables` -> `enablers`
// migration). Exporting it now would commit us to a breaking change later.
export type {
  PackRequirement,
  Precondition,
  StringDomain,
} from "./packs/types.js";
