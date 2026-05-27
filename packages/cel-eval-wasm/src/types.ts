// Public types for @mike-north/celscript-cel-eval-wasm. Kept in a dedicated module so
// downstream packages can import the types without pulling in the worker
// implementation.

declare const __brand: unique symbol;

/**
 * Opaque identifier for a compiled CEL program. Returned by
 * {@link CelEvaluator.compile} and consumed by {@link CelEvaluator.evaluate}
 * and {@link CelEvaluator.release}.
 *
 * Brand prevents callers from accidentally passing arbitrary numbers where a
 * program id is expected.
 */
export type ProgramId = number & { readonly [__brand]: "ProgramId" };

/**
 * Successful evaluation. {@link EvalSuccess.value} is the JSON-decoded result.
 *
 * Custom CEL types are encoded as follows:
 *   - timestamp → RFC-3339 string (e.g. "2024-01-15T10:30:00Z")
 *   - duration  → Go duration string (e.g. "1h0m0s")
 *   - bytes     → object `{ "@type": "bytes", "value": "<base64>" }`
 */
export interface EvalSuccess {
  readonly ok: true;
  readonly value: unknown;
}

/**
 * Failed evaluation. {@link EvalError.celOffset} and {@link EvalError.celEnd}
 * are 0-based character offsets into the original CEL source when cel-go
 * reports a location.
 */
export interface EvalError {
  readonly message: string;
  readonly celOffset?: number;
  readonly celEnd?: number;
}

export interface EvalFailure {
  readonly ok: false;
  readonly error: EvalError;
}

export type EvalResult = EvalSuccess | EvalFailure;

/**
 * Successful compile.
 */
export interface CompileSuccess {
  readonly programId: ProgramId;
}

/**
 * Failed compile. Same error shape as EvalFailure.error.
 */
export interface CompileFailure {
  readonly error: EvalError;
}

export type CompileResult = CompileSuccess | CompileFailure;
