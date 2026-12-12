/**
 * Property-based differential test (P1 invariant — value equivalence).
 *
 * The core invariant of celscript: a TypeScript expression and the CEL that the
 * compiler emits for it must evaluate to the SAME value over the SAME context
 * (or both error). The hand-written conformance suites pin specific cases; this
 * suite instead *generates* random typed expressions over a small,
 * known-equivalent grammar, then for each one:
 *
 *   1. renders a TS source string `(ctx) => <expr>`;
 *   2. compiles it through the celscript compiler to CEL;
 *   3. evaluates the CEL in the cel-go-via-WASM runtime over a generated ctx;
 *   4. evaluates the SAME TS source as a JS function (`new Function`) over the
 *      SAME ctx — exactly what `.eval()` would do;
 *   5. asserts the two results are deeply equal.
 *
 * The grammar is deliberately restricted to productions that are *known* to be
 * value-equivalent between TS and CEL, so a discrepancy signals a real compiler
 * regression rather than a grammar false-positive. With this grammar neither
 * side should ever error; an error on either side is itself a failure and is
 * surfaced in the message.
 *
 * Determinism: fast-check runs with a fixed seed and a bounded run count so the
 * suite is reproducible and stays well under the time budget. On failure
 * fast-check shrinks to a minimal counterexample and the reporter prints the
 * failing TS source, the emitted CEL, the context JSON, and both results.
 *
 * Numeric discipline: generated numbers are restricted to integers and halves
 * within an exactly-representable range (|n| ≤ 2^20). This avoids float
 * formatting traps. Division and modulo are excluded (divide-by-zero asymmetry
 * and rounding-domain differences). See the grammar notes below.
 *
 * Known-excluded productions:
 *
 *   (a) Absent required map key (genuine TS↔CEL divergence): a
 *       non-optional `ctx.obj.x` (or even `ctx.obj?.x`) where the map key `x`
 *       is ABSENT raises `no such key: x` in cel-go, whereas JS yields
 *       `undefined`. The nullish production therefore generates `obj` as either
 *       `null` or `{ x: <string> }` — never a present object with an absent `x`
 *       key — so the `?? LIT` fallback only ever fires on a `null` receiver.
 *       The separate declared-optional `opt.f` production deliberately covers
 *       omitted, null, and present keys with presence-aware lowering.
 *
 *   (b) `!ctx.items.includes(LIT)` — a genuine compiler precedence bug this
 *       suite's 2000-run soak found (the `.includes()` → binary `in` rewrite
 *       wasn't parenthesized, so `!"a" in items` parsed as `(!"a") in items`).
 *       Fixed: the lowering now emits `("a" in items)`, and the `arrIncludes`
 *       production below keeps the regression covered.
 *
 * This suite is wasm-gated — it skips when the compiled cel-eval.wasm is absent
 * (i.e. when Go is not installed or `pnpm build:wasm` has not been run), exactly
 * like the other conformance suites.
 *
 * @see https://github.com/google/cel-spec/blob/master/doc/langdef.md
 * @see https://pkg.go.dev/github.com/google/cel-go/cel
 * @see https://github.com/dubzzz/fast-check
 */

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fc from "fast-check";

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
// Fixed context type for every generated expression. `obj` is `{ x: string }`
// OR `null` (never a present object with an absent `x` key) — see the
// module-doc "known-excluded production" note for why.
// ---------------------------------------------------------------------------
const CTX_TYPE =
  "{ a: number; b: number; s: string; t: string; flag: boolean; items: string[]; obj: { x: string } | null; opt: { f?: string | null } }";

interface FuzzCtx {
  a: number;
  b: number;
  s: string;
  t: string;
  flag: boolean;
  items: string[];
  obj: { x: string } | null;
  opt: { f?: string | null };
  // Index signature so a FuzzCtx is assignable to the evaluator's
  // `Record<string, unknown>` context parameter without a cast.
  [key: string]: unknown;
}

// ===========================================================================
// Grammar — AST-as-data. Each node renders to a TS source fragment via
// `render`. The same fragment is evaluated on both sides (JS via new Function,
// CEL via the compiler), so there is a single source of truth per node.
// ===========================================================================

type Expr = BoolExpr;

/** A boolean-valued expression (the top of the grammar). */
type BoolExpr =
  | { kind: "numCmp"; op: NumCmpOp; left: NumExpr; right: NumExpr }
  | { kind: "strSizeCmp"; op: NumCmpOp; name: "s" | "t"; value: number }
  | { kind: "strEq"; op: "===" | "!=="; left: "s" | "t"; right: "s" | "t" }
  | { kind: "and"; left: BoolExpr; right: BoolExpr }
  | { kind: "or"; left: BoolExpr; right: BoolExpr }
  | { kind: "not"; inner: BoolExpr }
  | { kind: "ternary"; cond: BoolExpr; whenTrue: BoolExpr; whenFalse: BoolExpr }
  | { kind: "flag" }
  | { kind: "strMethod"; method: "startsWith" | "endsWith" | "includes"; recv: "s" | "t"; lit: string }
  | { kind: "arrIncludes"; lit: string }
  | { kind: "arrSome"; lit: string }
  | { kind: "arrEvery"; lit: string }
  | { kind: "nullish"; lit: string; lit2: string }
  | { kind: "optionalField"; lit: string; lit2: string };

/** A number-valued expression used only inside numeric comparisons. */
type NumExpr =
  | { kind: "field"; name: "a" | "b" }
  | { kind: "add"; left: NumExpr; right: NumExpr }
  | { kind: "sub"; left: NumExpr; right: NumExpr }
  | { kind: "mulConst"; inner: NumExpr; factor: 2 };

type NumCmpOp = "<" | "<=" | ">" | ">=" | "===" | "!==";

// ---------------------------------------------------------------------------
// Rendering — produce the TS source fragment for a node. Parentheses are added
// generously so precedence is never in question on either side.
// ---------------------------------------------------------------------------
function renderNum(n: NumExpr): string {
  switch (n.kind) {
    case "field":
      return `ctx.${n.name}`;
    case "add":
      return `(${renderNum(n.left)} + ${renderNum(n.right)})`;
    case "sub":
      return `(${renderNum(n.left)} - ${renderNum(n.right)})`;
    case "mulConst":
      return `(${renderNum(n.inner)} * ${String(n.factor)})`;
  }
}

/** Render a short ASCII string literal as a TS/JS/CEL double-quoted literal. */
function quote(lit: string): string {
  // Literals are drawn from a safe ASCII alphabet (see `litArb`) so no escaping
  // beyond the quote/backslash pair is required; we escape defensively anyway.
  return `"${lit.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function renderBool(e: BoolExpr): string {
  switch (e.kind) {
    case "numCmp":
      return `(${renderNum(e.left)} ${e.op} ${renderNum(e.right)})`;
    case "strSizeCmp":
      return `(size(ctx.${e.name}) ${e.op} ${String(e.value)})`;
    case "strEq":
      return `(ctx.${e.left} ${e.op} ctx.${e.right})`;
    case "and":
      return `(${renderBool(e.left)} && ${renderBool(e.right)})`;
    case "or":
      return `(${renderBool(e.left)} || ${renderBool(e.right)})`;
    case "not":
      return `(!${renderBool(e.inner)})`;
    case "ternary":
      return `(${renderBool(e.cond)} ? ${renderBool(e.whenTrue)} : ${renderBool(e.whenFalse)})`;
    case "flag":
      return `ctx.flag`;
    case "strMethod":
      return `ctx.${e.recv}.${e.method}(${quote(e.lit)})`;
    case "arrIncludes":
      return `ctx.items.includes(${quote(e.lit)})`;
    case "arrSome":
      return `ctx.items.some((x) => x === ${quote(e.lit)})`;
    case "arrEvery":
      return `ctx.items.every((x) => x !== ${quote(e.lit)})`;
    case "nullish":
      return `((ctx.obj?.x ?? ${quote(e.lit)}) === ${quote(e.lit2)})`;
    case "optionalField":
      return `((ctx.opt.f ?? ${quote(e.lit)}) === ${quote(e.lit2)})`;
  }
}

// ===========================================================================
// Arbitraries
// ===========================================================================

// Numeric values: integers AND halves, exactly representable (|n| ≤ 2^20).
// Mixing small integers and halves exercises the int/double comparison slots
// (integer-valued literals lower to CEL int in comparison position) and the
// double arithmetic domain without ever hitting a float-formatting boundary.
const MAX_INT = 1 << 20; // 1_048_576
const numberValueArb: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: -MAX_INT, max: MAX_INT }),
  // halves: k + 0.5 for k in a small range, both signs
  fc.integer({ min: -2048, max: 2047 }).map((k) => k + 0.5)
);

// Short ASCII strings/literals — kept tiny so startsWith/endsWith/includes and
// equality have a meaningful chance of both hitting and missing.
const ASCII_ALPHABET = "abcde";
const shortAsciiArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...ASCII_ALPHABET.split("")), { minLength: 0, maxLength: 3 })
  .map((cs) => cs.join(""));

// Literals used in string/array productions: 1-2 chars, non-empty so the
// methods are exercised meaningfully (empty-substring edge is covered by the
// chance that the generated `s`/`t` themselves are empty).
const litArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...ASCII_ALPHABET.split("")), { minLength: 1, maxLength: 2 })
  .map((cs) => cs.join(""));

const fieldArb: fc.Arbitrary<NumExpr> = fc.constantFrom<NumExpr>(
  { kind: "field", name: "a" },
  { kind: "field", name: "b" }
);

// Bounded-depth numeric expression: leaves are fields; internal nodes are
// add/sub/mulConst. Depth is small to keep numbers exactly representable and
// expressions readable on shrink.
const numExprArb: fc.Arbitrary<NumExpr> = fc.letrec<{ num: NumExpr }>((tie) => ({
  num: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    fieldArb,
    fc
      .tuple(tie("num"), tie("num"))
      .map(([left, right]): NumExpr => ({ kind: "add", left, right })),
    fc
      .tuple(tie("num"), tie("num"))
      .map(([left, right]): NumExpr => ({ kind: "sub", left, right })),
    tie("num").map((inner): NumExpr => ({ kind: "mulConst", inner, factor: 2 }))
  ),
})).num;

const numCmpOpArb: fc.Arbitrary<NumCmpOp> = fc.constantFrom<NumCmpOp>(
  "<",
  "<=",
  ">",
  ">=",
  "===",
  "!=="
);

const strFieldArb: fc.Arbitrary<"s" | "t"> = fc.constantFrom<"s" | "t">("s", "t");

const strEqOpArb: fc.Arbitrary<"===" | "!=="> = fc.constantFrom("===" as const, "!==" as const);
const strMethodArb: fc.Arbitrary<"startsWith" | "endsWith" | "includes"> = fc.constantFrom(
  "startsWith" as const,
  "endsWith" as const,
  "includes" as const
);

// Bounded-depth boolean expression tree. Each member is produced via `.map`
// with an explicit `BoolExpr` return annotation so the discriminated-union
// member is concrete (no fields widened to optional, which is what `fc.record`
// inference does inside a `letrec`/`oneof`).
const boolExprArb: fc.Arbitrary<BoolExpr> = fc.letrec<{ bool: BoolExpr }>((tie) => ({
  bool: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    // leaves
    fc
      .tuple(numCmpOpArb, numExprArb, numExprArb)
      .map(([op, left, right]): BoolExpr => ({ kind: "numCmp", op, left, right })),
    fc
      .tuple(numCmpOpArb, strFieldArb, fc.integer({ min: 0, max: 4 }))
      .map(([op, name, value]): BoolExpr => ({ kind: "strSizeCmp", op, name, value })),
    fc
      .tuple(strEqOpArb, strFieldArb, strFieldArb)
      .map(([op, left, right]): BoolExpr => ({ kind: "strEq", op, left, right })),
    fc.constant<BoolExpr>({ kind: "flag" }),
    fc
      .tuple(strMethodArb, strFieldArb, litArb)
      .map(([method, recv, lit]): BoolExpr => ({ kind: "strMethod", method, recv, lit })),
    litArb.map((lit): BoolExpr => ({ kind: "arrIncludes", lit })),
    litArb.map((lit): BoolExpr => ({ kind: "arrSome", lit })),
    litArb.map((lit): BoolExpr => ({ kind: "arrEvery", lit })),
    fc
      .tuple(litArb, litArb)
      .map(([lit, lit2]): BoolExpr => ({ kind: "nullish", lit, lit2 })),
    fc
      .tuple(litArb, litArb)
      .map(([lit, lit2]): BoolExpr => ({ kind: "optionalField", lit, lit2 })),
    // internal nodes
    fc
      .tuple(tie("bool"), tie("bool"))
      .map(([left, right]): BoolExpr => ({ kind: "and", left, right })),
    fc
      .tuple(tie("bool"), tie("bool"))
      .map(([left, right]): BoolExpr => ({ kind: "or", left, right })),
    tie("bool").map((inner): BoolExpr => ({ kind: "not", inner })),
    fc
      .tuple(tie("bool"), tie("bool"), tie("bool"))
      .map(([cond, whenTrue, whenFalse]): BoolExpr => ({
        kind: "ternary",
        cond,
        whenTrue,
        whenFalse,
      }))
  ),
})).bool;

const exprArb: fc.Arbitrary<Expr> = boolExprArb;

// Context arbitrary. `obj` is `null` or `{ x: <short ascii> }` — never a present
// object with an absent `x` key (see module doc). Built via `.map` to a concrete
// `FuzzCtx`: the interface's index signature otherwise makes `fc.record` infer
// all named fields as optional.
const ctxArb: fc.Arbitrary<FuzzCtx> = fc
  .record({
    a: numberValueArb,
    b: numberValueArb,
    s: shortAsciiArb,
    t: shortAsciiArb,
    flag: fc.boolean(),
    items: fc.array(shortAsciiArb, { minLength: 0, maxLength: 4 }),
    obj: fc.option(fc.record({ x: shortAsciiArb }), { nil: null }),
    opt: fc.oneof(fc.constant({}), fc.constant({ f: null }), shortAsciiArb.map((f) => ({ f }))),
  })
  .map(
    ({ a, b, s, t, flag, items, obj, opt }): FuzzCtx => ({ a, b, s, t, flag, items, obj, opt })
  );

// ===========================================================================
// Evaluation plumbing
// ===========================================================================

/** Compile a generated TS expression body to CEL; throws on any compile error. */
function compileToCel(exprSrc: string): string {
  const source =
    `import { expr } from "@mike-north/celscript-core";\n` +
    `type Ctx = ${CTX_TYPE};\n` +
    `export default expr<Ctx>((ctx) => ${exprSrc});`;
  const result = celscriptCompile(source);
  const errors = result.diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0) {
    throw new Error(
      `celscript compile error: ${errors.map((d) => `[${d.code}] ${d.message}`).join("; ")}`
    );
  }
  const cel = result.zones[0]?.cel;
  if (cel == null) {
    throw new Error("celscript produced no CEL output");
  }
  return cel;
}

/** Evaluate the TS expression body as a JS function over the context. */
function evalJs(exprSrc: string, ctx: FuzzCtx): unknown {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const fn = new Function("ctx", "size", `return ${exprSrc};`) as (
    c: FuzzCtx,
    size_: typeof countCodePoints
  ) => unknown;
  return fn(ctx, countCodePoints);
}

function countCodePoints(value: string): number {
  let count = 0;
  for (const _codePoint of value) {
    count += 1;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Worker shim — mirrors the one in the conformance suites to avoid a real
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

// ===========================================================================
// Suite
// ===========================================================================

// Fixed seed + bounded run count → deterministic, reproducible, time-bounded.
// Bump NUM_RUNS locally for a soak; committed value stays modest so the suite
// stays well under the time budget.
const SEED = 0x5ce15c01;
const NUM_RUNS = Number(process.env.FUZZ_RUNS ?? 200);

maybeDescribe("differential property fuzz: TS ≡ CEL (P1 value equivalence, wasm-gated)", () => {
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

  it(
    `generated typed expressions evaluate identically in JS and CEL (${String(NUM_RUNS)} runs, seed ${SEED.toString(16)})`,
    async () => {
      await fc.assert(
        fc.asyncProperty(exprArb, ctxArb, async (ast, ctx) => {
          const exprSrc = renderBool(ast);

          // --- JS side: evaluate the exact source text, like .eval() would. ---
          let jsValue: unknown;
          let jsThrew = false;
          let jsError = "";
          try {
            jsValue = evalJs(exprSrc, ctx);
          } catch (err) {
            jsThrew = true;
            jsError = err instanceof Error ? err.message : String(err);
          }

          // --- CEL side: compile then evaluate over the same context. ---
          const cel = compileToCel(exprSrc);
          const compiled = await evaluator.compile(cel);
          if (!("programId" in compiled)) {
            throw new Error(
              `CEL compile failed.\n` +
                `  TS:  (ctx) => ${exprSrc}\n` +
                `  CEL: ${cel}\n` +
                `  ctx: ${JSON.stringify(ctx)}\n` +
                `  err: ${compiled.error.message}`
            );
          }
          const evalResult = await evaluator.evaluate(compiled.programId, ctx);
          await evaluator.release(compiled.programId);

          // --- Cross-check error parity. With this grammar neither side
          //     should ever error; flag it loudly if one does. ---
          if (jsThrew || !evalResult.ok) {
            throw new Error(
              `unexpected error (grammar should never error on either side).\n` +
                `  TS:  (ctx) => ${exprSrc}\n` +
                `  CEL: ${cel}\n` +
                `  ctx: ${JSON.stringify(ctx)}\n` +
                `  JS:  ${jsThrew ? `threw: ${jsError}` : `ok = ${JSON.stringify(jsValue)}`}\n` +
                `  CEL: ${evalResult.ok ? `ok = ${JSON.stringify(evalResult.value)}` : `error: ${evalResult.error.message}`}`
            );
          }

          // --- The values must be deeply equal (P1). ---
          expect(
            evalResult.value,
            `value mismatch (P1 violation).\n` +
              `  TS:  (ctx) => ${exprSrc}\n` +
              `  CEL: ${cel}\n` +
              `  ctx: ${JSON.stringify(ctx)}\n` +
              `  JS:  ${JSON.stringify(jsValue)}\n` +
              `  CEL: ${JSON.stringify(evalResult.value)}`
          ).toEqual(jsValue);
        }),
        { seed: SEED, numRuns: NUM_RUNS, verbose: true }
      );
    },
    // ~75ms/run observed; scale the timeout with NUM_RUNS (min 30s) so a local
    // soak via `FUZZ_RUNS=2000` works without a manual `--testTimeout` bump.
    // The committed default (NUM_RUNS=200) stays well under 30s.
    Math.max(30_000, NUM_RUNS * 100)
  );
});
