// Message protocol shared between the main-thread CelEvaluator and the
// Web Worker. Every request from the main thread carries a numeric `id`;
// every response echoes it so the main thread can route results to the
// correct pending promise.
//
// Keep this module isomorphic (no DOM, no Node-only APIs) so both sides
// can import it.

import type { EvalResult, ProgramId } from "./types.js";

export interface InitRequest {
  readonly type: "init";
  readonly id: number;
  readonly wasmUrl: string;
  readonly wasmExecUrl: string;
}

export interface CompileRequest {
  readonly type: "compile";
  readonly id: number;
  readonly source: string;
}

export interface EvaluateRequest {
  readonly type: "evaluate";
  readonly id: number;
  readonly programId: ProgramId;
  readonly context: Record<string, unknown>;
}

export interface ReleaseRequest {
  readonly type: "release";
  readonly id: number;
  readonly programId: ProgramId;
}

export type WorkerRequest = InitRequest | CompileRequest | EvaluateRequest | ReleaseRequest;

export interface InitResponse {
  readonly type: "init";
  readonly id: number;
  readonly error?: string;
}

export interface CompileResponse {
  readonly type: "compile";
  readonly id: number;
  readonly result:
    | { programId: ProgramId }
    | { error: { message: string; celOffset?: number; celEnd?: number } };
}

export interface EvaluateResponse {
  readonly type: "evaluate";
  readonly id: number;
  readonly result: EvalResult;
}

export interface ReleaseResponse {
  readonly type: "release";
  readonly id: number;
}

export type WorkerResponse = InitResponse | CompileResponse | EvaluateResponse | ReleaseResponse;
