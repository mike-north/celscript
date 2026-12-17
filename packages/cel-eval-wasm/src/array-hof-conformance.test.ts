/**
 * Runtime-equivalence UAT: array higher-order functions in multi-line
 * (const-decl + return) bodies. Each case binds a `.filter`/`.map`/`.some`/
 * `.every` result to a `const` and consumes it in a later statement (plus a
 * `.map` callback with a switch body and a const-prelude for-of lift), proving
 * the emitted CEL evaluates in cel-go to the same value as the
 * TypeScript body.
 *
 * Expected values are derived by hand from JS semantics on the given context.
 *
 * This test is wasm-gated — it skips when the compiled cel-eval.wasm is absent
 * (i.e. when Go is not installed or `pnpm build:wasm` has not been run).
 *
 * @see spec/10-subset.md § Body shapes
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

const CTX_TYPE =
  "{ users: { name: string; active: boolean; age: number }[]; groups: { members: { role: string }[] }[] }";

const USERS = [
  { name: "ana", active: true, age: 34 },
  { name: "bo", active: false, age: 70 },
  { name: "cy", active: true, age: 16 },
  { name: "di", active: true, age: 81 },
];
const GROUPS = [
  { members: [{ role: "admin" }, { role: "dev" }] },
  { members: [{ role: "dev" }] },
];

interface EquivCase {
  label: string;
  /** Block body (the part inside `(ctx) => { <here> }`). */
  body: string;
  ctx: Record<string, unknown>;
  expected: unknown;
}

const cases: EquivCase[] = [
  {
    label: "const .filter() then .some(): an active adult exists",
    body: `const active = ctx.users.filter((u) => u.active);\nreturn active.some((u) => u.age >= 18);`,
    ctx: { users: USERS, groups: GROUPS },
    expected: true,
  },
  {
    label: "const .filter() then .some(): no active user, so false",
    body: `const active = ctx.users.filter((u) => u.active);\nreturn active.some((u) => u.age >= 18);`,
    ctx: { users: [{ name: "bo", active: false, age: 70 }], groups: [] },
    expected: false,
  },
  {
    label: "const .map() projection then .includes()",
    body: `const names = ctx.users.map((u) => u.name);\nreturn names.includes("cy");`,
    ctx: { users: USERS, groups: GROUPS },
    expected: true,
  },
  {
    label: "const chained .filter().map() returned as a list",
    body: `const activeNames = ctx.users.filter((u) => u.active).map((u) => u.name);\nreturn activeNames;`,
    ctx: { users: USERS, groups: GROUPS },
    expected: ["ana", "cy", "di"],
  },
  {
    label: "const .map() → const .filter() → .length",
    body: `const ages = ctx.users.map((u) => u.age);\nconst seniors = ages.filter((a) => a > 65);\nreturn seniors.length;`,
    ctx: { users: USERS, groups: GROUPS },
    expected: 2,
  },
  {
    label: "const .filter() with a nested .some() predicate, compared by length",
    body: `const adminGroups = ctx.groups.filter((g) => g.members.some((m) => m.role === "admin"));\nreturn adminGroups.length === ctx.groups.length;`,
    ctx: { users: USERS, groups: GROUPS },
    expected: false,
  },
  {
    label: "two const boolean macros combined",
    body: `const anyAdmin = ctx.groups.some((g) => g.members.some((m) => m.role === "admin"));\nconst allActive = ctx.users.every((u) => u.active);\nreturn anyAdmin && !allActive;`,
    ctx: { users: USERS, groups: GROUPS },
    expected: true,
  },
  {
    label: ".every() over an empty .filter() result is true (vacuous)",
    body: `const minors = ctx.users.filter((u) => u.age < 18);\nreturn minors.every((u) => u.active);`,
    ctx: { users: [{ name: "ana", active: true, age: 34 }], groups: [] },
    expected: true,
  },
  {
    label: ".map() callback with a const and a switch body",
    body: `return ctx.users.map((u) => {\n  const label = u.age >= 65 ? "senior" : "adult";\n  switch (u.active) {\n    case true: return label;\n    default: return "inactive";\n  }\n});`,
    ctx: { users: USERS, groups: GROUPS },
    expected: ["adult", "inactive", "adult", "senior"],
  },
  {
    label: "const prelude + for-of lift to .all",
    body: `const minAge = 18;\nfor (const u of ctx.users) { if (u.active && u.age < minAge) return false; }\nreturn true;`,
    ctx: { users: USERS, groups: GROUPS },
    expected: false,
  },
];

function compileToCel(body: string): string {
  const source =
    `import { expr } from "@mike-north/celscript-core";\n` +
    `type Ctx = ${CTX_TYPE};\n` +
    `export default expr<Ctx>((ctx) => {\n${body}\n});`;
  const result = celscriptCompile(source);
  const errors = result.diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0) {
    throw new Error(
      `celscript compile error for \`${body}\`: ${errors.map((d) => `[${d.code}] ${d.message}`).join("; ")}`
    );
  }
  const cel = result.zones[0]?.cel;
  if (cel == null) {
    throw new Error(`celscript produced no CEL output for \`${body}\``);
  }
  return cel;
}

// ---------------------------------------------------------------------------
// Worker shim — mirrors the one in index.test.ts to avoid a real
// worker_threads boundary. Loads the WASM runtime in-process.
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
// Suite
// ---------------------------------------------------------------------------
maybeDescribe("array higher-order functions in multi-line bodies (wasm-gated)", () => {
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

  for (const { label, body, ctx, expected } of cases) {
    it(label, async () => {
      const cel = compileToCel(body);

      const compileResult = await evaluator.compile(cel);
      expect(
        "programId" in compileResult,
        `CEL compile failed for \`${cel}\`: ${"error" in compileResult ? compileResult.error.message : "unknown"}`
      ).toBe(true);
      if (!("programId" in compileResult)) return;

      const evalResult = await evaluator.evaluate(compileResult.programId, ctx);
      expect(
        evalResult.ok,
        `CEL eval failed for \`${cel}\` with ctx ${JSON.stringify(ctx)}: ${!evalResult.ok ? evalResult.error.message : ""}`
      ).toBe(true);

      if (evalResult.ok) {
        expect(evalResult.value).toEqual(expected);
      }
    });
  }
});
