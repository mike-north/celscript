/**
 * Wasm-gated conformance UAT: proves that the `advanced-strings` pack lowers
 * `s.length` to `strings16.length(s)` and that the Go/wasm evaluator's
 * `strings16.length` host function returns the same value as native JS
 * `String.prototype.length` (UTF-16 code-unit count) for every test case,
 * including supplementary-plane / astral text.
 *
 * The key proof: astral characters (emoji, supplementary ideographs) each
 * occupy TWO UTF-16 code units. For example, `"a👋b"` has JS `.length === 4`
 * (a=1, 👋=2, b=1). `strings16.length` in the Go host must agree.
 *
 * Expected values are derived from native JavaScript `s.length` at test time —
 * NOT hardcoded — because JS `.length` is the UTF-16 value-equivalence target.
 * The compiler assertion (`cel === "strings16.length(s)"`) is derived from
 * the `advanced-strings` pack descriptor (celNamespace "strings16" + enables
 * "string.length").
 *
 * This test is wasm-gated — it skips when the compiled `cel-eval.wasm` is
 * absent (i.e. when Go is not installed or `pnpm build:wasm` has not been run).
 *
 * @see docs/superpowers/plans/2026-06-03-advanced-strings-pack-3a.md § Task 3
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md
 * @see https://tc39.es/ecma262/#sec-ecmascript-language-types-string-type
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
// Test cases.
//
// Each entry is an input string. Expected `.length` is NOT hardcoded — it is
// computed at test time using native JS `s.length`, which counts UTF-16 code
// units. This is the authoritative value-equivalence reference.
//
// Representative coverage:
//   ""                 — empty string: 0
//   "hello"            — pure ASCII BMP: 5
//   "Café"             — Latin-1 supplement (BMP): 4
//   "a👋b"             — astral emoji (surrogate pair): 4  ← the KEY proof
//   "👋👋"             — two astral emoji: 4
//   "\u{10000}\u{10FFFF}" — min/max supplementary code points: 4
//   "é"                — LATIN SMALL LETTER E + COMBINING ACUTE (NFC, BMP): 2
//   "é"                — e + COMBINING ACUTE ACCENT (NFD decomposed form): 2
//   "日本語"             — CJK BMP ideographs: 3
//
// The pair "é" / "é" uses the single precomposed U+00E9 vs. the two-code-point
// NFD form (U+0065 + U+0301). Both are BMP-only, so their .length values
// differ (2 vs 2 for the strings chosen — actually NFD é has length 2 as well
// since U+0065 and U+0301 are each one code unit).
// ---------------------------------------------------------------------------
const STRING_CASES: readonly string[] = [
  "",
  "hello",
  "Café",
  "a\u{1F44B}b", // "a👋b" — astral Wave emoji (U+1F44B, two UTF-16 code units)
  "\u{1F44B}\u{1F44B}", // "👋👋"
  "\u{10000}\u{10FFFF}", // min and max supplementary code points
  "é", // NFC precomposed é (one code unit)
  "é", // NFD decomposed é (two code units: e + combining acute)
  "日本語",
];

// ---------------------------------------------------------------------------
// Worker shim — mirrors the one in int-double-equivalence.test.ts.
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
// Helper — compile `ctx.s.length` with `packs: ["advanced-strings"]` and
// return the compiled CEL string. Asserts no diagnostics were emitted.
// ---------------------------------------------------------------------------
function compileStringLength(): { cel: string } {
  const source =
    `import { expr } from "@mike-north/celscript-core";\n` +
    `export default expr<{ s: string }>((ctx) => ctx.s.length);`;
  const result = celscriptCompile(source, { packs: ["advanced-strings"] });
  const errors = result.diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0) {
    throw new Error(
      `celscript compile error: ${errors.map((d) => `[${d.code}] ${d.message}`).join("; ")}`
    );
  }
  const cel = result.zones[0]?.cel;
  if (cel == null) {
    throw new Error("celscript produced no CEL output for ctx.s.length");
  }
  return { cel };
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------
maybeDescribe(
  "advanced-strings: strings16.length conformance (wasm-gated)",
  () => {
    let evaluator: CelEvaluator;

    // Compile once outside the loop — CEL expression and programId are shared
    // across all cases.
    let programId: string;

    beforeAll(async () => {
      evaluator = await CelEvaluator.create({
        wasmUrl: "ignored",
        wasmExecUrl: "ignored",
        createWorker: () => createNodeShimWorker(),
      });

      // Step 1: compile ctx.s.length with the advanced-strings pack.
      const { cel } = compileStringLength();

      // Verify the emitted CEL is exactly the expected strings16.length form.
      // This assertion is derived from the pack descriptor:
      //   celNamespace: "strings16" + enables: ["string.length"]
      //   → lower to strings16.length(s)
      expect(cel).toBe("strings16.length(s)");

      // Step 2: compile the CEL via the wasm evaluator (once, shared).
      const compileResult = await evaluator.compile(cel);
      expect(
        "programId" in compileResult,
        `CEL compile failed for \`${cel}\`: ${"error" in compileResult ? compileResult.error.message : "unknown"}`
      ).toBe(true);
      if (!("programId" in compileResult)) {
        throw new Error("CEL wasm compile failed — cannot run per-case tests");
      }
      programId = compileResult.programId;
    });

    afterAll(async () => {
      if (programId) {
        await evaluator.release(programId);
      }
      evaluator.terminate();
    });

    // One test per string case. Expected value is native JS s.length computed
    // here — NOT hardcoded — so the test directly verifies value equivalence
    // between the Go host function and JS String.prototype.length.
    for (const s of STRING_CASES) {
      // Produce a legible label: escape astral / combining chars for display.
      const label = JSON.stringify(s);
      const expectedLength = s.length; // native JS UTF-16 code-unit count

      it(`strings16.length(${label}) === ${String(expectedLength)} (native JS s.length)`, async () => {
        const evalResult = await evaluator.evaluate(programId, { s });

        expect(
          evalResult.ok,
          `CEL eval failed for strings16.length(${label}): ${!evalResult.ok ? evalResult.error.message : ""}`
        ).toBe(true);

        if (evalResult.ok) {
          // The Go runtime returns CEL int as a JSON number.
          expect(evalResult.value).toEqual(expectedLength);
        }
      });
    }

    // -----------------------------------------------------------------------
    // Structural compile assertions (independent of wasm runtime).
    // -----------------------------------------------------------------------
    it("compile: no diagnostics and cel === strings16.length(s)", () => {
      const source =
        `import { expr } from "@mike-north/celscript-core";\n` +
        `export default expr<{ s: string }>((ctx) => ctx.s.length);`;
      const result = celscriptCompile(source, { packs: ["advanced-strings"] });

      expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual(
        []
      );
      expect(result.zones[0]?.cel).toBe("strings16.length(s)");
    });

    it("compile: zone declares advanced-strings in requiredPacks", () => {
      const source =
        `import { expr } from "@mike-north/celscript-core";\n` +
        `export default expr<{ s: string }>((ctx) => ctx.s.length);`;
      const result = celscriptCompile(source, { packs: ["advanced-strings"] });

      expect(
        result.zones[0]?.requiredPacks.some((p) => p.name === "advanced-strings")
      ).toBe(true);
    });
  }
);
