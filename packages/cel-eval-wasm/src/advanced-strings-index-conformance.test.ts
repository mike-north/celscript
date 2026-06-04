/**
 * Wasm-gated conformance UAT: proves that the `advanced-strings` pack lowers
 * `s.indexOf(search[, from])` / `s.lastIndexOf(search[, from])` to
 * `strings16.indexOf(s, search[, from])` / `strings16.lastIndexOf(s, search[, from])`,
 * and that the Go/wasm evaluator returns the SAME value as native JavaScript
 * `String.prototype.indexOf` / `String.prototype.lastIndexOf` (UTF-16 code-unit
 * semantics) for every test case, including supplementary-plane / astral text.
 *
 * The keystone proof:
 *   "a👋b".indexOf("b") → JS returns 3 (UTF-16 code units: a=0, 👋={1,2}, b=3)
 *   Base-CEL code-point indexing would return 2 (runes: a=0, 👋=1, b=2).
 *   strings16.indexOf("a👋b", "b") MUST return 3.
 *
 * Expected values are computed at test time via native JS `s.indexOf(search[, from])`
 * and `s.lastIndexOf(search[, from])` — NOT hardcoded — because JS is the
 * UTF-16 value-equivalence target. The compiler assertion (e.g. `cel ===
 * "strings16.indexOf(s, ...)"`) is derived from the `advanced-strings` pack
 * descriptor (celNamespace "strings16" + enables "string.index-query").
 *
 * Empty-search + offset cases exercise the host function's JS-compatible clamping:
 *   "hello".indexOf("", 10) → 5 (JS clamps to length; strings16.indexOf must agree).
 *
 * This test is wasm-gated — it skips when the compiled `cel-eval.wasm` is absent
 * (i.e. when Go is not installed or `pnpm build:wasm` has not been run).
 *
 * @see docs/superpowers/plans/2026-06-03-advanced-strings-3b.md § T3
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md
 * @see https://tc39.es/ecma262/#sec-string.prototype.indexof
 * @see https://tc39.es/ecma262/#sec-string.prototype.lastindexof
 * @see https://github.com/google/cel-spec/blob/master/doc/langdef.md
 */

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { compile as celscriptCompile } from "@mike-north/celscript-compiler";
import { CelEvaluator, type WorkerLike } from "./index.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "..", "dist");
const wasmPath = join(distDir, "cel-eval.wasm");
const wasmExecPath = join(distDir, "wasm_exec.js");
const wasmAvailable = existsSync(wasmPath) && existsSync(wasmExecPath);

const maybeDescribe = wasmAvailable
  ? describe
  : describe.skip.bind(null, "(skipped — run pnpm build:wasm to enable)");

// ---------------------------------------------------------------------------
// Test cases for indexOf and lastIndexOf.
//
// Each entry provides:
//   s      — the string receiver
//   search — the search string argument (embedded as a literal in the compiled CEL)
//   from   — optional fromIndex (embedded as a literal int; exercised as-is)
//
// Expected values are computed at test time using native JS
// `s.indexOf(search[, from])` / `s.lastIndexOf(search[, from])`.
// This is the UTF-16 value-equivalence target — NEVER hardcoded.
//
// Coverage checklist (per testing rules):
//
// Keystone astral:
//   "a👋b".indexOf("b") → 3 (UTF-16), not 2 (code-point)   ← THE key proof
//   "a👋b".lastIndexOf("b") → 3 (UTF-16), not 2 (code-point)
//
// BMP/ASCII — matches and non-matches (-1):
//   "hello".indexOf("l"), "hello".indexOf("z")
//
// Multiple astral chars — search string that itself is astral:
//   "a👋👋b".indexOf("👋") → code unit offset of first 👋
//   "a👋👋b".lastIndexOf("👋") → code unit offset of last 👋
//   "x👋y👋z".indexOf("👋") / .lastIndexOf("👋")
//
// Empty-search cases including with offset (exercises host fn clamping — the
// review-fixed path):
//   "hello".indexOf("") → 0    (JS: indexOf("") with no from → 0)
//   "hello".indexOf("", 10) → 5   (JS clamps to length=5)
//   "hello".lastIndexOf("") → 5  (JS: lastIndexOf("") with no from → length)
//   "hello".lastIndexOf("", 2) → 2   (JS: clamps to position 2)
//
// fromIndex: mid-string, past end, zero:
//   "hello".indexOf("l", 3) (start from 3, first 'l' before 3 not found)
//   "hello".indexOf("l", 0)
//   "hello".indexOf("l", 10) (past end → -1)
//
// Not-found:
//   "hello".indexOf("z") → -1
//   "a👋b".indexOf("c") → -1
//
// NFC ("é") and NFD ("é") — normalization sensitivity:
//   NFC "é".indexOf("é") and NFD "é".indexOf("é") (with matching search strings)
// ---------------------------------------------------------------------------

interface IndexCase {
  /** The string receiver. */
  s: string;
  /** The search string (embedded as a literal in the compiled source). */
  search: string;
  /** Optional fromIndex (embedded as a literal int in the source). */
  from?: number;
  /** Whether to run lastIndexOf instead of indexOf. */
  method: "indexOf" | "lastIndexOf";
  /** Human-readable description for the test name. */
  label: string;
}

const INDEX_CASES: readonly IndexCase[] = [
  // --- Keystone astral: the divergence between UTF-16 and code-point indexing ---
  {
    method: "indexOf",
    s: "a\u{1F44B}b", // "a👋b" — astral Wave emoji (U+1F44B = two UTF-16 code units)
    search: "b",
    // JS: 3 (code units: a=0, 👋=1,2, b=3)
    // base-CEL would return 2 (rune-indexed: a=0, 👋=1, b=2) — the divergence this pack fixes
    label: '"a👋b".indexOf("b") === 3 (UTF-16, not 2 code-point) — keystone astral',
  },
  {
    method: "lastIndexOf",
    s: "a\u{1F44B}b",
    search: "b",
    // JS: 3
    label: '"a👋b".lastIndexOf("b") === 3 (UTF-16) — keystone astral',
  },

  // --- BMP/ASCII: straightforward matches and non-matches ---
  {
    method: "indexOf",
    s: "hello",
    search: "l",
    label: '"hello".indexOf("l") — BMP match',
  },
  {
    method: "indexOf",
    s: "hello",
    search: "z",
    label: '"hello".indexOf("z") === -1 — BMP not-found',
  },
  {
    method: "lastIndexOf",
    s: "hello",
    search: "l",
    label: '"hello".lastIndexOf("l") — BMP match (last occurrence)',
  },
  {
    method: "lastIndexOf",
    s: "hello",
    search: "z",
    label: '"hello".lastIndexOf("z") === -1 — BMP not-found',
  },

  // --- Multiple astral chars; search string itself is astral ---
  {
    method: "indexOf",
    s: "a\u{1F44B}\u{1F44B}b", // "a👋👋b"
    search: "\u{1F44B}", // "👋"
    // JS: indexOf("👋") → 1 (first code unit of first 👋)
    label: '"a👋👋b".indexOf("👋") — first astral occurrence',
  },
  {
    method: "lastIndexOf",
    s: "a\u{1F44B}\u{1F44B}b", // "a👋👋b"
    search: "\u{1F44B}", // "👋"
    // JS: lastIndexOf("👋") → 3 (first code unit of second 👋)
    label: '"a👋👋b".lastIndexOf("👋") — last astral occurrence',
  },
  {
    method: "indexOf",
    s: "x\u{1F44B}y\u{1F44B}z", // "x👋y👋z"
    search: "\u{1F44B}", // "👋"
    label: '"x👋y👋z".indexOf("👋") — first astral in mixed string',
  },
  {
    method: "lastIndexOf",
    s: "x\u{1F44B}y\u{1F44B}z", // "x👋y👋z"
    search: "\u{1F44B}", // "👋"
    label: '"x👋y👋z".lastIndexOf("👋") — last astral in mixed string',
  },

  // --- Not-found cases with astral content ---
  {
    method: "indexOf",
    s: "a\u{1F44B}b",
    search: "c",
    label: '"a👋b".indexOf("c") === -1 — not found',
  },
  {
    method: "lastIndexOf",
    s: "a\u{1F44B}b",
    search: "c",
    label: '"a👋b".lastIndexOf("c") === -1 — not found',
  },

  // --- Empty-search cases (exercises host fn clamping — the review-fixed path) ---
  {
    method: "indexOf",
    s: "hello",
    search: "",
    // JS: "hello".indexOf("") → 0 (no fromIndex)
    label: '"hello".indexOf("") → 0 — empty search, no offset',
  },
  {
    method: "indexOf",
    s: "hello",
    search: "",
    from: 10,
    // JS: "hello".indexOf("", 10) → 5 (clamped to length)
    label: '"hello".indexOf("", 10) → 5 — empty search, offset past end (clamped)',
  },
  {
    method: "lastIndexOf",
    s: "hello",
    search: "",
    // JS: "hello".lastIndexOf("") → 5 (no fromIndex, returns length)
    label: '"hello".lastIndexOf("") → 5 — empty search, no offset',
  },
  {
    method: "lastIndexOf",
    s: "hello",
    search: "",
    from: 2,
    // JS: "hello".lastIndexOf("", 2) → 2
    label: '"hello".lastIndexOf("", 2) → 2 — empty search, mid-string offset',
  },

  // --- fromIndex: mid-string, past end, zero ---
  {
    method: "indexOf",
    s: "hello",
    search: "l",
    from: 3,
    // JS: "hello".indexOf("l", 3) → 3 (finds the second 'l' at position 3)
    label: '"hello".indexOf("l", 3) — fromIndex mid-string',
  },
  {
    method: "indexOf",
    s: "hello",
    search: "l",
    from: 0,
    // JS: "hello".indexOf("l", 0) → 2 (first 'l')
    label: '"hello".indexOf("l", 0) — fromIndex zero',
  },
  {
    method: "indexOf",
    s: "hello",
    search: "l",
    from: 10,
    // JS: "hello".indexOf("l", 10) → -1 (past end, not found)
    label: '"hello".indexOf("l", 10) → -1 — fromIndex past end',
  },
  {
    method: "lastIndexOf",
    s: "hello",
    search: "l",
    from: 3,
    // JS: "hello".lastIndexOf("l", 3) → 3 (last 'l' at or before position 3)
    label: '"hello".lastIndexOf("l", 3) — fromIndex mid-string',
  },
  {
    method: "lastIndexOf",
    s: "hello",
    search: "l",
    from: 0,
    // JS: "hello".lastIndexOf("l", 0) → -1 (no 'l' at or before position 0)
    label: '"hello".lastIndexOf("l", 0) → -1 — fromIndex zero',
  },

  // --- Astral + fromIndex ---
  {
    method: "indexOf",
    s: "a\u{1F44B}b", // "a👋b" — length 4 in UTF-16
    search: "b",
    from: 2,
    // JS: "a👋b".indexOf("b", 2) → 3
    label: '"a👋b".indexOf("b", 2) — astral with fromIndex',
  },
  {
    method: "lastIndexOf",
    s: "a\u{1F44B}b", // "a👋b"
    search: "a",
    from: 2,
    // JS: "a👋b".lastIndexOf("a", 2) → 0
    label: '"a👋b".lastIndexOf("a", 2) — astral with fromIndex',
  },

  // --- NFC/NFD normalization sensitivity ---
  {
    method: "indexOf",
    s: "é", // NFC precomposed é (one code unit)
    search: "é",
    // JS: "é".indexOf("é") → 0
    label: '"\\u00E9" (NFC é).indexOf("\\u00E9") → 0 — NFC precomposed',
  },
  {
    method: "indexOf",
    s: "é", // NFD decomposed é (two code units: e + combining acute)
    search: "é",
    // JS: "é".indexOf("é") → 0
    label: '"e\\u0301" (NFD é).indexOf("e\\u0301") → 0 — NFD decomposed',
  },
];

// ---------------------------------------------------------------------------
// Worker shim — mirrors the one in advanced-strings-conformance.test.ts.
// Loads the WASM runtime in-process via the test-helpers module.
// ---------------------------------------------------------------------------
function createNodeShimWorker(): WorkerLike {
  const messageListeners: ((event: { data: unknown }) => void)[] = [];
  let runtimePromise: Promise<unknown> | null = null;

  const dispatchResponse = (response: WorkerResponse): void => {
    queueMicrotask(() => {
      for (const listener of messageListeners) {
        listener({ data: response });
      }
    });
  };

  const handleRequest = async (request: WorkerRequest): Promise<void> => {
    const { loadRuntimeFromDisk } = await import("./test-helpers.js");
    if (request.type === "init") {
      runtimePromise = loadRuntimeFromDisk();
      try {
        await runtimePromise;
        dispatchResponse({ type: "init", id: request.id });
      } catch (err) {
        dispatchResponse({
          type: "init",
          id: request.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    if (!runtimePromise) {
      const errMsg = "worker not initialized";
      if (request.type === "compile") {
        dispatchResponse({
          type: "compile",
          id: request.id,
          result: { error: { message: errMsg } },
        });
      } else if (request.type === "evaluate") {
        dispatchResponse({
          type: "evaluate",
          id: request.id,
          result: { ok: false, error: { message: errMsg } },
        });
      } else {
        dispatchResponse({ type: "release", id: request.id });
      }
      return;
    }
    const runtime = (await runtimePromise) as Awaited<
      ReturnType<(typeof import("./runtime.js"))["CelRuntime"]["create"]>
    >;
    switch (request.type) {
      case "compile":
        dispatchResponse({
          type: "compile",
          id: request.id,
          result: runtime.compile(request.source),
        });
        break;
      case "evaluate":
        dispatchResponse({
          type: "evaluate",
          id: request.id,
          result: runtime.evaluate(request.programId, request.context),
        });
        break;
      case "release":
        runtime.release(request.programId);
        dispatchResponse({ type: "release", id: request.id });
        break;
    }
  };

  const shim: WorkerLike = {
    postMessage(message: unknown): void {
      void handleRequest(message as WorkerRequest);
    },
    addEventListener(type, listener): void {
      if (type === "message") {
        messageListeners.push(listener as (event: { data: unknown }) => void);
      }
    },
    terminate(): void {
      messageListeners.length = 0;
    },
  };
  return shim;
}

// ---------------------------------------------------------------------------
// Helper — compile a celscript indexOf/lastIndexOf call with literal search
// and optional fromIndex, returning:
//   cel     — the emitted CEL string (for structure assertion)
//   programId — the wasm-compiled program id (for evaluation)
//
// The source wraps the call in `expr<{ s: string }>((ctx) => ctx.s.<method>(<search>[, <from>]))`.
// The search string and fromIndex are embedded as literals (not context vars)
// so a single compiled program can vary only the receiver `s` from context.
//
// The expected CEL forms (derived from the pack descriptor):
//   strings16.indexOf(s, "<search>")
//   strings16.indexOf(s, "<search>", <from>)
//   strings16.lastIndexOf(s, "<search>")
//   strings16.lastIndexOf(s, "<search>", <from>)
// ---------------------------------------------------------------------------
function buildSource(
  method: "indexOf" | "lastIndexOf",
  search: string,
  from: number | undefined,
): string {
  // Embed search as a JSON string literal so Unicode escapes are handled correctly.
  const searchLiteral = JSON.stringify(search);
  const fromArg = from !== undefined ? `, ${String(from)}` : "";
  return (
    `import { expr } from "@mike-north/celscript-core";\n` +
    `export default expr<{ s: string }>((ctx) => ctx.s.${method}(${searchLiteral}${fromArg}));`
  );
}

function compileCelSource(
  method: "indexOf" | "lastIndexOf",
  search: string,
  from: number | undefined,
): { cel: string } {
  const source = buildSource(method, search, from);
  const result = celscriptCompile(source, { packs: ["advanced-strings"] });
  const errors = result.diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0) {
    throw new Error(
      `celscript compile error for ${method}(${JSON.stringify(search)}${from !== undefined ? `, ${String(from)}` : ""}): ` +
        errors.map((d) => `[${d.code}] ${d.message}`).join("; "),
    );
  }
  const cel = result.zones[0]?.cel;
  if (cel == null) {
    throw new Error(
      `celscript produced no CEL output for ${method}(${JSON.stringify(search)}${from !== undefined ? `, ${String(from)}` : ""})`,
    );
  }
  return { cel };
}

// ---------------------------------------------------------------------------
// Derive expected CEL form from the pack descriptor:
//   celNamespace = "strings16", method preserved → strings16.<method>(s, <args>)
// ---------------------------------------------------------------------------
function expectedCelForm(
  method: "indexOf" | "lastIndexOf",
  search: string,
  from: number | undefined,
): string {
  const searchLiteral = JSON.stringify(search);
  const fromPart = from !== undefined ? `, ${String(from)}` : "";
  return `strings16.${method}(s, ${searchLiteral}${fromPart})`;
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------
maybeDescribe(
  "advanced-strings: strings16.indexOf / strings16.lastIndexOf conformance (wasm-gated)",
  () => {
    let evaluator: CelEvaluator;

    beforeAll(async () => {
      evaluator = await CelEvaluator.create({
        wasmUrl: "ignored",
        wasmExecUrl: "ignored",
        createWorker: () => createNodeShimWorker(),
      });
    });

    afterAll(() => {
      evaluator.terminate();
    });

    // -----------------------------------------------------------------------
    // Per-case tests. Each case:
    //  1. Compiles the celscript source → asserts the CEL form matches the
    //     strings16.* function form (structural compiler assertion).
    //  2. Compiles the CEL via the wasm evaluator (once per case).
    //  3. Evaluates with { s } as context.
    //  4. Asserts the result === native JS expected value (value-equivalence).
    // -----------------------------------------------------------------------
    for (const testCase of INDEX_CASES) {
      const { method, s, search, from, label } = testCase;

      // Compute expected value at test time from native JS — NOT hardcoded.
      const expected =
        from !== undefined ? s[method](search, from) : s[method](search);

      it(label, async () => {
        // Step 1: compile celscript → assert emitted CEL has the strings16 form.
        const { cel } = compileCelSource(method, search, from);
        expect(cel).toBe(expectedCelForm(method, search, from));

        // Step 2: compile CEL via the wasm evaluator.
        const compileResult = await evaluator.compile(cel);
        expect(
          "programId" in compileResult,
          `CEL compile failed for \`${cel}\`: ${
            "error" in compileResult ? compileResult.error.message : "unknown"
          }`,
        ).toBe(true);
        if (!("programId" in compileResult)) {
          return;
        }

        // Step 3 + 4: evaluate with the string receiver and assert value equivalence.
        const evalResult = await evaluator.evaluate(compileResult.programId, {
          s,
        });
        expect(
          evalResult.ok,
          `CEL eval failed for \`${cel}\` with s=${JSON.stringify(s)}: ${
            !evalResult.ok ? evalResult.error.message : ""
          }`,
        ).toBe(true);

        if (evalResult.ok) {
          // The Go runtime returns CEL int as a JSON number.
          expect(evalResult.value).toEqual(expected);
        }

        await evaluator.release(compileResult.programId);
      });
    }
  },
);
