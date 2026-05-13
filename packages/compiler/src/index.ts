export {
  DIAGNOSTIC_CODES,
  createDiagnostic,
} from "./diagnostics.js";
export type {
  Diagnostic,
  DiagnosticCode,
  DiagnosticSeverity,
  SourceRange,
} from "./diagnostics.js";

export { compile } from "./compile.js";
export type { CompileOptions, CompileResult, CompiledZone } from "./compile.js";
