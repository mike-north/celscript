# Numeric `int` / `double` discipline — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every TypeScript `number` lower to a CEL `double` so arithmetic is bit-identical to JS (`1/2` = `0.5`), and reach `int64` only through an explicit `int(x)` / `uint(x)` coercion that rounds `HALF_UP`.

**Architecture:** A purely-local literal-emission rule (option B) decides int-vs-double per literal by inspecting its immediate parent; `%` and dynamic list indices require explicit integer operands; `int()`/`uint()` lower to `int(math.round(x))`. A new ESLint rule flags out-of-range `int(literal)`. Docs and a changeset accompany.

**Tech Stack:** TypeScript compiler API (`packages/compiler`), Vitest, `@typescript-eslint/utils` (ESLint plugin), cel-go v0.28.1 semantics, the `cel-eval-wasm` evaluator for runtime UAT.

**Design source:** [`docs/superpowers/specs/2026-05-29-int-double-discipline-design.md`](../specs/2026-05-29-int-double-discipline-design.md). Tracking issues: [#7](https://github.com/mike-north/celscript/issues/7) (this work), [#106](https://github.com/mike-north/celscript/issues/106) (configurable rounding modes, deferred).

---

## File structure

| File | Responsibility | Action |
|---|---|---|
| `packages/compiler/src/visit.ts` | Numeric literal emission, `%` validation, `int`/`uint` lowering, list-index validation | Modify |
| `packages/compiler/src/compile.test.ts` | Conformance tests (literal matrix, operators, coercion, indexing) | Modify |
| `packages/eslint-plugin/src/rules/no-unsafe-int-coercion.ts` | Flag a static literal ≥ 2^63 (or < −2^63) passed to `int()`/`uint()` | Create |
| `packages/eslint-plugin/src/rules/no-unsafe-int-coercion.test.ts` | Rule tests | Create |
| `packages/eslint-plugin/src/index.ts` | Register the new rule | Modify |
| `spec/10-subset.md`, `spec/20-lowering.md`, `spec/90-future-work.md` | Normative numeric rules + the `>2^53`/decimal limitation + escape hatches | Modify |
| `docs/supported-features.md`, `docs/ecma262-coverage.md` | Author-facing numeric behavior | Modify |
| `.changeset/numeric-int-double-discipline.md` | Release note | Create |
| `packages/cel-eval-wasm/src/int-double-equivalence.test.ts` | Runtime-equivalence UAT (Go/wasm-gated) | Create |

All conformance assertions are hand-derived from the design doc and cel-go semantics — never captured from compiler output.

---

## Task 1: Numeric literal emission (option B)

Integer-valued literals emit as CEL `double` unless consumed in place by a comparison/equality operator, a bitwise operator, the `~` operator, a list index, or an `int()`/`uint()` argument.

**Files:**
- Modify: `packages/compiler/src/visit.ts` (`emitNumericLiteral`, ~line 2400s; add helpers near it)
- Test: `packages/compiler/src/compile.test.ts`

- [ ] **Step 1: Write the failing tests** — append near the other numeric `describe` blocks in `packages/compiler/src/compile.test.ts`:

```ts
/**
 * Numeric literal emission — option B (int/double discipline).
 * @see docs/superpowers/specs/2026-05-29-int-double-discipline-design.md
 */
describe("compile — numeric literal emission (int/double)", () => {
  it("integer literal in a comparison stays int", () => {
    expect(celOfTyped("{ age: number }", "ctx.age >= 18")).toBe("age >= 18");
  });
  it("integer literal in an equality stays int", () => {
    expect(celOfTyped("{ n: number }", "ctx.n === 0")).toBe("n == 0");
  });
  it("integer literal as an arithmetic operand becomes double", () => {
    expect(celOfTyped("{ price: number }", "ctx.price + 1")).toBe("price + 1.0");
  });
  it("integer-literal division is real (double) division", () => {
    expect(celOf("1 / 2")).toBe("1.0 / 2.0");
  });
  it("integer literals in a list literal become doubles", () => {
    expect(celOf("[1, 2, 3]")).toBe("[1.0, 2.0, 3.0]");
  });
  it("integer literal as a list index stays int", () => {
    expect(celOfTyped("{ items: number[] }", "ctx.items[0]")).toBe("items[0]");
  });
  it("mixed expression classifies each literal by its own parent", () => {
    expect(celOfTyped("{ x: number }", "ctx.x * 2 >= 10")).toBe("x * 2.0 >= 10");
  });
  it("nested arithmetic inside a comparison", () => {
    expect(celOfTyped("{ a: number }", "(ctx.a + 1) > 5")).toBe("(a + 1.0) > 5");
  });
  it("const-bound integer literal defaults to double (flow safety)", () => {
    expect(
      celOfBlock("  const n = 5;\n  return ctx.price + n;", "{ price: number }"),
    ).toBe("cel.bind(n, 5.0, price + n)");
  });
  it("decimal literal is unchanged", () => {
    expect(celOf("1.5")).toBe("1.5");
  });
});
```

Note: `celOfBlock` currently takes only a body. Extend its signature in this step to accept an optional ctx type — find `function celOfBlock(` / `function compileBlock(` in the test file and add a second `ctxType` parameter threaded into the synthesized `expr<Ctx>` source (mirror `compileTyped`). If a block helper with a ctx-type already exists, use it and drop the signature change.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm --filter @mike-north/celscript-compiler test -- --run -t "numeric literal emission"`
Expected: FAIL (e.g. `price + 1` currently → `price + 1`, not `price + 1.0`).

- [ ] **Step 3: Add the literal-context helpers** — in `packages/compiler/src/visit.ts`, just above `function emitNumericLiteral`:

```ts
const COMPARISON_EQUALITY_OPS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

// Operands of these stay CEL `int`. `%` is included because integer modulo
// is the only `%` CEL offers (see Task 3); its operands are validated to be
// statically integer before emission, so keeping them int is correct.
const INT_OPERAND_BINARY_OPS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.CaretToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.PercentToken,
]);

// Transparent for int-vs-double classification: parens / casts / `!`, AND
// unary +/- (negation/identity does not change whether the inner literal is
// int or double in its enclosing position).
function isTransparentNumericParent(node: ts.Node): boolean {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    return true;
  }
  return (
    ts.isPrefixUnaryExpression(node) &&
    (node.operator === ts.SyntaxKind.MinusToken ||
      node.operator === ts.SyntaxKind.PlusToken)
  );
}

function isIntOrUintCallee(call: ts.CallExpression): boolean {
  return (
    ts.isIdentifier(call.expression) &&
    (call.expression.text === "int" || call.expression.text === "uint")
  );
}

// CEL strings-extension methods whose numeric arguments are int indices /
// offsets. (`.split` is handled separately — only its 2nd arg, the limit,
// is an int.)
const STRING_INT_INDEX_METHODS = new Set([
  "substring",
  "slice",
  "charAt",
  "indexOf",
  "lastIndexOf",
]);

/**
 * Option B: an integer-valued numeric literal keeps its natural CEL `int`
 * form only where it is consumed in place by a heterogeneous-safe operator
 * (comparison/equality) or is genuinely required to be int (bitwise operand,
 * `~`, list index, `int()`/`uint()` argument). Everywhere it could flow into
 * arithmetic — where CEL's missing `int + double` overload would error — it
 * emits as a `double`. Purely local: inspect the immediate parent, skipping
 * transparent wrappers (parens / `as` / `satisfies` / `!`).
 */
function numericLiteralKeepsIntForm(node: ts.NumericLiteral): boolean {
  let child: ts.Node = node;
  let parent: ts.Node | undefined = node.parent;
  while (parent && isTransparentNumericParent(parent)) {
    child = parent;
    parent = parent.parent;
  }
  if (!parent) return false;
  if (ts.isBinaryExpression(parent)) {
    const kind = parent.operatorToken.kind;
    return (
      (COMPARISON_EQUALITY_OPS.has(kind) || INT_OPERAND_BINARY_OPS.has(kind)) &&
      (parent.left === child || parent.right === child)
    );
  }
  if (
    ts.isPrefixUnaryExpression(parent) &&
    parent.operator === ts.SyntaxKind.TildeToken &&
    parent.operand === child
  ) {
    return true;
  }
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === child) {
    return true;
  }
  if (ts.isCallExpression(parent)) {
    // int() / uint() argument
    if (isIntOrUintCallee(parent) && parent.arguments.includes(child as ts.Expression)) {
      return true;
    }
    // strings-extension int index/offset/limit arguments
    if (ts.isPropertyAccessExpression(parent.expression)) {
      const method = parent.expression.name.text;
      const argIndex = parent.arguments.indexOf(child as ts.Expression);
      if (argIndex >= 0) {
        if (STRING_INT_INDEX_METHODS.has(method)) return true; // any numeric arg is an index/offset
        if (method === "split" && argIndex === 1) return true; // split(separator, limit)
      }
    }
  }
  return false;
}
```

- [ ] **Step 4: Apply the rule in `emitNumericLiteral`** — replace its final `return frag(normalized, locOf(node));` with:

```ts
  // TS `number` is a double. A pure-digit (CEL-int) literal emits as a double
  // unless its position keeps it int (option B). Exponent/decimal normalized
  // forms are already CEL doubles, so only `/^\d+$/` needs the `.0` suffix.
  if (/^\d+$/.test(normalized) && !numericLiteralKeepsIntForm(node)) {
    return frag(`${normalized}.0`, locOf(node));
  }
  return frag(normalized, locOf(node));
```

- [ ] **Step 5: Run the new tests**

Run: `pnpm --filter @mike-north/celscript-compiler test -- --run -t "numeric literal emission"`
Expected: PASS.

- [ ] **Step 6: Run the full compiler suite and fix churn**

Run: `pnpm --filter @mike-north/celscript-compiler test -- --run`
Expected: existing tests that asserted integer literals in arithmetic/list/const positions now fail (e.g. `1 / 2` → `0`-era assertions, `ctx.a + ctx.b` is unaffected but `x + 1` cases change). For each failure, update the **expected CEL** to the double form per option B (e.g. `n * 2` → `n * 2.0`), confirming each change matches the rule. Do **not** weaken assertions — only update them to the correct new output. Comparisons/equality stay unchanged.

- [ ] **Step 7: Commit**

```bash
git add packages/compiler/src/visit.ts packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): emit number literals as double except in int-context (option B)"
```

---

## Task 2: Division & arithmetic equivalence assertions

`/` real division now follows from Task 1. Add explicit assertions so the `1/2`=`0.5` fix is regression-guarded, and confirm field arithmetic is unaffected.

**Files:**
- Test: `packages/compiler/src/compile.test.ts`

- [ ] **Step 1: Write the tests**

```ts
describe("compile — arithmetic is double-domain", () => {
  it("field/field division is unchanged (both already double)", () => {
    expect(celOfTyped("{ a: number; b: number }", "ctx.a / ctx.b")).toBe("a / b");
  });
  it("field op integer literal forces a double literal", () => {
    expect(celOfTyped("{ a: number }", "ctx.a - 3")).toBe("a - 3.0");
    expect(celOfTyped("{ a: number }", "ctx.a * 2")).toBe("a * 2.0");
  });
  it("integer-literal division and multiplication are double", () => {
    expect(celOf("7 / 2")).toBe("7.0 / 2.0");
    expect(celOf("3 * 4")).toBe("3.0 * 4.0");
  });
});
```

- [ ] **Step 2: Run**

Run: `pnpm --filter @mike-north/celscript-compiler test -- --run -t "arithmetic is double-domain"`
Expected: PASS (behavior from Task 1).

- [ ] **Step 3: Commit**

```bash
git add packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "test(compiler): assert double-domain arithmetic and real division"
```

---

## Task 3: `%` modulo — reject non-integer operands

`%` is allowed only when **both** operands are statically integer (an integer-valued numeric literal, or an `int()` / `uint()` call). Otherwise reject — CEL has no double modulo and JS `%` is float remainder.

**Files:**
- Modify: `packages/compiler/src/visit.ts` (the `case ts.SyntaxKind.PercentToken:` in `emitBinary`, ~line 821; add a helper)
- Test: `packages/compiler/src/compile.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
describe("compile — modulo requires integer operands", () => {
  it("rejects % on number operands", () => {
    const r = compileTyped("{ a: number; b: number }", "ctx.a % ctx.b");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects % with a field and an integer literal", () => {
    const r = compileTyped("{ a: number }", "ctx.a % 2");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
  });
  it("accepts % between integer literals", () => {
    expect(celOf("5 % 2")).toBe("5 % 2");
  });
  it("accepts % with explicit int() operands", () => {
    expect(celOfTyped("{ a: number }", "int(ctx.a) % 2")).toBe("int(math.round(a)) % 2");
  });
});
```

(The `int(ctx.a)` lowering to `int(math.round(a))` is delivered in Task 4; if running tasks out of order, this assertion fails until Task 4. Mark it `it.skip` until Task 4 lands, then unskip.)

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --filter @mike-north/celscript-compiler test -- --run -t "modulo requires integer"`
Expected: FAIL (today `ctx.a % ctx.b` compiles to `a % b`).

- [ ] **Step 3: Add the statically-integer helper** — near the other numeric helpers in `visit.ts`:

```ts
/**
 * True iff `expr` is statically an integer in the CEL `int` domain: an
 * integer-valued numeric literal or an `int(...)` / `uint(...)` call. Used to
 * gate `%`, the only operator with no double form in CEL.
 */
function isStaticallyIntegerOperand(expr: ts.Expression): boolean {
  const e = unwrapParens(expr);
  if (ts.isNumericLiteral(e)) {
    const v = staticNumericLiteralValue(e);
    return v !== null && Number.isInteger(v);
  }
  return ts.isCallExpression(e) && isIntOrUintCallee(e);
}
```

(`unwrapParens` already exists in `visit.ts`; if its name differs, use the existing paren-unwrap helper.)

- [ ] **Step 4: Gate the `%` case** — replace the `case ts.SyntaxKind.PercentToken:` arm so that `%` is handled before the shared numeric-operator path:

```ts
    case ts.SyntaxKind.PercentToken:
      if (
        !isStaticallyIntegerOperand(node.left) ||
        !isStaticallyIntegerOperand(node.right)
      ) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`%` requires statically integer operands. CEL has no double modulo, and JavaScript `%` is float remainder, so `number % number` has no faithful CEL form. Use `int(...)` on both operands for integer modulo (note `int()` rounds the value first), or restructure.",
            node.operatorToken,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      // Preserve the existing static-zero-divisor rejection that `%` shared
      // with `/` before this arm was split out.
      if (isStaticZeroDivisor(node.right)) {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "`%` by a statically zero divisor isn't supported — CEL modulo by zero errors at evaluation time.",
            node.operatorToken,
          ),
        );
        return EMPTY_FRAGMENT;
      }
      return wrap(
        compose(emit(node.left, ctx), " % ", emit(node.right, ctx)),
        locOf(node),
      );
```

Then remove `ts.SyntaxKind.PercentToken` from the combined `case` list that delegates to `validateBinaryNumericOperator` (so `-`/`*`/`/` keep their existing arm — including its `isStaticZeroDivisor` check for `/` — and `%` no longer falls through to it). `isStaticZeroDivisor` already exists in `visit.ts`. The `INT_OPERAND_BINARY_OPS` set from Task 1 keeps `%`'s integer-literal operands in int form, so `5 % 2` emits `5 % 2`.

- [ ] **Step 5: Run the tests**

Run: `pnpm --filter @mike-north/celscript-compiler test -- --run -t "modulo requires integer"`
Expected: PASS (unskip the `int()` case after Task 4).

- [ ] **Step 6: Update any existing `%` tests** — search the test file for `% ` assertions on number operands and update them to expect rejection or to use `int(...)`. Run the full suite: `pnpm --filter @mike-north/celscript-compiler test -- --run`.

- [ ] **Step 7: Commit**

```bash
git add packages/compiler/src/visit.ts packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): reject % on number operands (integer modulo only)"
```

---

## Task 4: `int()` / `uint()` HALF_UP rounding

`int(x)` / `uint(x)` lower to `int(math.round(x))` / `uint(math.round(x))` for numeric (possibly-fractional) operands; pass through for string-parse and statically-integer operands.

**Files:**
- Modify: `packages/compiler/src/visit.ts` (the `isWhitelistedBuiltin` emit path, ~line 1789)
- Test: `packages/compiler/src/compile.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
describe("compile — int()/uint() round HALF_UP", () => {
  it("rounds a fractional number field HALF_UP", () => {
    expect(celOfTyped("{ x: number }", "int(ctx.x)")).toBe("int(math.round(x))");
    expect(celOfTyped("{ x: number }", "uint(ctx.x)")).toBe("uint(math.round(x))");
  });
  it("integer literal argument stays a bare int", () => {
    expect(celOf("int(5)")).toBe("5");
  });
  it("string argument parses (no rounding)", () => {
    expect(celOfTyped("{ s: string }", "int(ctx.s)")).toBe("int(s)");
  });
  it("opaque argument passes through unchanged", () => {
    expect(celOf("int(ctx.x)")).toBe("int(x)");
  });
  it("already-integer-producing Math result is not re-rounded", () => {
    expect(celOfTyped("{ x: number }", "int(Math.floor(ctx.x))")).toBe(
      "int(math.floor(x))",
    );
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --filter @mike-north/celscript-compiler test -- --run -t "round HALF_UP"`
Expected: FAIL (today `int(ctx.x)` → `int(x)` for all cases).

- [ ] **Step 3: Add an integer-producing-expression detector** — near the numeric helpers:

```ts
const INTEGER_PRODUCING_MATH = new Set(["floor", "ceil", "round", "trunc"]);

/**
 * True iff `expr` already yields an integer-valued result, so wrapping it in
 * `math.round` for an `int()` coercion is redundant: an integer-valued numeric
 * literal, an `int()` / `uint()` call, or a `Math.{floor,ceil,round,trunc}(…)`
 * call.
 */
function producesIntegerValue(expr: ts.Expression): boolean {
  const e = unwrapParens(expr);
  if (isStaticallyIntegerOperand(e)) return true;
  return (
    ts.isCallExpression(e) &&
    ts.isPropertyAccessExpression(e.expression) &&
    ts.isIdentifier(e.expression.expression) &&
    e.expression.expression.text === "Math" &&
    INTEGER_PRODUCING_MATH.has(e.expression.name.text)
  );
}
```

- [ ] **Step 4: Special-case `int`/`uint` in the builtin emit path** — in the `if (isWhitelistedBuiltin(calleeText)) {` block (~line 1789), before the generic `joinArgs` emission, insert:

```ts
      if ((calleeText === "int" || calleeText === "uint") && node.arguments.length === 1) {
        const arg = node.arguments[0];
        if (arg) {
          // String parse, statically-integer, or integer-producing → no rounding.
          // Numeric (possibly fractional) → round HALF_UP via math.round.
          // Opaque/unknown → pass through (best effort; runtime type unknown).
          const roundsNeeded =
            !producesIntegerValue(arg) &&
            typeHasKnownNumberCastSemantics(ctx.checker, arg) &&
            !typeHasStringValueSemantics(ctx.checker, arg);
          const inner = roundsNeeded
            ? compose("math.round(", emit(arg, ctx), ")")
            : emit(arg, ctx);
          return wrap(
            compose(frag(calleeText, locOf(node.expression)), "(", inner, ")"),
            locOf(node),
          );
        }
      }
```

`typeHasKnownNumberCastSemantics` and `typeHasStringValueSemantics` already exist in `visit.ts`. **Important:** use `typeHasStringValueSemantics` (the type *is* a string), NOT `typeHasKnownStringCastSemantics` — the latter returns `true` for `number` too (since `String(5)` is valid), which would make `roundsNeeded` always `false` and skip rounding for number args. `typeHasStringValueSemantics` returns `false` for `number` (so rounding fires) and `true` for `string` (so the string-parse passthrough is preserved). Note: the integer-literal case (`int(5)`) is handled by Task 1 — the literal `5` is in an `int()` argument position, so `numericLiteralKeepsIntForm` returns `true`, the arg emits as `5`, `producesIntegerValue` is `true`, and the result is `int(5)`. To match the spec's `int(5)` → `5`, additionally collapse a redundant `int(<intLiteral>)`:

```ts
          if (
            ts.isNumericLiteral(unwrapParens(arg)) &&
            isStaticallyIntegerOperand(arg) &&
            calleeText === "int"
          ) {
            return emit(arg, ctx); // int(5) → 5
          }
```

Place this collapse check first inside the `if (arg)` block.

- [ ] **Step 5: Run the tests**

Run: `pnpm --filter @mike-north/celscript-compiler test -- --run -t "round HALF_UP"`
Expected: PASS. Then unskip the `int(ctx.a) % 2` case in Task 3 and re-run that block.

- [ ] **Step 6: Update existing `int()`/`uint()` tests** — typed-number `int(field)` cases now expect `int(math.round(field))`; untyped/opaque cases are unchanged. Run `pnpm --filter @mike-north/celscript-compiler test -- --run` and fix.

- [ ] **Step 7: Commit**

```bash
git add packages/compiler/src/visit.ts packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): int()/uint() round HALF_UP via math.round"
```

---

## Task 5: Dynamic list index requires `int(...)`

A list index that is a non-integer-literal `number` is rejected (CEL `index_list` needs `int`). Integer literals (`arr[0]`) and `int(...)` indices are allowed.

**Files:**
- Modify: `packages/compiler/src/visit.ts` (`validateElementAccessIndex`, ~line 5100s)
- Test: `packages/compiler/src/compile.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
describe("compile — dynamic list index requires int()", () => {
  it("rejects a number-typed dynamic list index", () => {
    const r = compileTyped("{ items: string[]; i: number }", "ctx.items[ctx.i]");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("accepts an int()-coerced dynamic index", () => {
    expect(celOfTyped("{ items: string[]; i: number }", "ctx.items[int(ctx.i)]")).toBe(
      "items[int(math.round(i))]",
    );
  });
  it("accepts an integer-literal index", () => {
    expect(celOfTyped("{ items: string[] }", "ctx.items[0]")).toBe("items[0]");
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --filter @mike-north/celscript-compiler test -- --run -t "dynamic list index"`
Expected: FAIL (today `ctx.items[ctx.i]` → `items[i]`).

- [ ] **Step 3: Add the guard in `validateElementAccessIndex`** — after the existing string-key-map and string-receiver checks, before the final `return true;`, add a list-receiver branch:

```ts
  // A CEL list index must be `int` (`index_list` is `(list, int)`). An
  // integer-valued literal index is fine (emitted as int); a dynamic numeric
  // index would be a `double` at runtime and error. Require explicit int().
  if (typeHasListMethodSemantics(ctx.checker, node.expression)) {
    const index = unwrapParens(node.argumentExpression);
    const literal = staticNumericLiteralValue(index);
    const isIntLiteral = literal !== null && Number.isInteger(literal);
    const isIntCall = ts.isCallExpression(index) && isIntOrUintCallee(index);
    const isOpaque = !typeHasKnownNumberCastSemantics(ctx.checker, index);
    if (!isIntLiteral && !isIntCall && !isOpaque) {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "A dynamic list index must be an integer. `number` is a CEL `double`, and CEL list indexing requires `int`. Wrap the index in `int(...)` (note it rounds), e.g. `arr[int(ctx.i)]`.",
          node.argumentExpression,
        ),
      );
      return false;
    }
  }
```

(Ensure this runs only for list receivers, not maps/tuples-with-literal-index already handled. `typeHasListMethodSemantics` is the existing list detector.)

- [ ] **Step 4: Run the tests**

Run: `pnpm --filter @mike-north/celscript-compiler test -- --run -t "dynamic list index"`
Expected: PASS.

- [ ] **Step 5: Update existing dynamic-index tests** — any `arr[ctx.n]` (number) test now expects rejection or `int(...)`. Run `pnpm --filter @mike-north/celscript-compiler test -- --run` and fix.

- [ ] **Step 6: Commit**

```bash
git add packages/compiler/src/visit.ts packages/compiler/src/compile.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(compiler): require int() for dynamic list indices"
```

---

## Task 6: ESLint rule `no-unsafe-int-coercion`

Flag a static integer literal outside `[-2^63, 2^63)` passed directly to `int()` / `uint()` inside a zone — it will throw at CEL runtime.

**Files:**
- Create: `packages/eslint-plugin/src/rules/no-unsafe-int-coercion.ts`
- Create: `packages/eslint-plugin/src/rules/no-unsafe-int-coercion.test.ts`
- Modify: `packages/eslint-plugin/src/index.ts`

- [ ] **Step 1: Write the failing test** — `no-unsafe-int-coercion.test.ts`:

```ts
import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noUnsafeIntCoercion } from "./no-unsafe-int-coercion.js";

RuleTester.afterAll = afterAll;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.describe = describe;

const tester = new RuleTester();

tester.run("no-unsafe-int-coercion", noUnsafeIntCoercion, {
  valid: [
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => int(5));
      `,
    },
    {
      // outside a zone — not our concern
      code: `const x = int(99999999999999999999);`,
    },
  ],
  invalid: [
    {
      code: `
        import { expr } from "@mike-north/celscript-core";
        export default expr((ctx) => int(9223372036854775808));
      `,
      errors: [{ messageId: "intOverflow" }],
    },
  ],
});
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --filter @mike-north/celscript-eslint-plugin test -- --run no-unsafe-int-coercion`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement the rule** — `no-unsafe-int-coercion.ts`:

```ts
import { ESLintUtils, type TSESTree } from "@typescript-eslint/utils";
import { isInsideExprZone } from "../utils/is-cel-zone.js";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/mike-north/celscript/blob/main/packages/eslint-plugin/docs/rules/${name}.md`,
);

const INT64_MAX = 9223372036854775807n; // 2^63 - 1
const INT64_MIN = -9223372036854775808n; // -2^63

/**
 * Inside a celscript zone, `int(N)` / `uint(N)` with a static integer literal
 * outside CEL's int64 range throws at evaluation time. Surface it at lint
 * time. The compiler also throws at runtime; this is the earlier signal.
 */
export const noUnsafeIntCoercion = createRule({
  name: "no-unsafe-int-coercion",
  meta: {
    type: "problem",
    docs: {
      description:
        "Flag int()/uint() of an integer literal outside CEL's int64 range (throws at runtime).",
    },
    schema: [],
    messages: {
      intOverflow:
        "`{{ callee }}({{ value }})` is outside CEL's int64 range [-2^63, 2^63); it throws at evaluation time. Keep the value within int64 bounds.",
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node: TSESTree.CallExpression) {
        if (node.callee.type !== "Identifier") return;
        const callee = node.callee.name;
        if (callee !== "int" && callee !== "uint") return;
        if (node.arguments.length !== 1) return;
        const arg = node.arguments[0];
        if (!arg || arg.type !== "Literal" || typeof arg.value !== "number") return;
        if (!Number.isInteger(arg.value)) return;
        if (!isInsideExprZone(node)) return;
        const value = BigInt(arg.value);
        if (value > INT64_MAX || value < INT64_MIN) {
          context.report({
            node,
            messageId: "intOverflow",
            data: { callee, value: String(arg.value) },
          });
        }
      },
    };
  },
});
```

Note: large literals like `9223372036854775808` are not exactly representable as JS numbers, but `Number.isInteger` is still true and the rounded value is still `> INT64_MAX`, so the check fires. That's the intended catch.

- [ ] **Step 4: Register the rule** — in `packages/eslint-plugin/src/index.ts`, import and add it to `rules`, the `recommended` config, and the re-export, mirroring the existing three rules:

```ts
import { noUnsafeIntCoercion } from "./rules/no-unsafe-int-coercion.js";
// rules: { … , "no-unsafe-int-coercion": noUnsafeIntCoercion }
// recommended.rules: { … , "celscript/no-unsafe-int-coercion": "error" }
// export { … , noUnsafeIntCoercion };
```

- [ ] **Step 5: Run the tests**

Run: `pnpm --filter @mike-north/celscript-eslint-plugin test -- --run`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/eslint-plugin/src
git commit --author="Mike North <michael.l.north@gmail.com>" -m "feat(eslint-plugin): no-unsafe-int-coercion rule for out-of-range int() literals"
```

---

## Task 7: Spec & docs

**Files:**
- Modify: `spec/10-subset.md`, `spec/20-lowering.md`, `spec/90-future-work.md`, `docs/supported-features.md`, `docs/ecma262-coverage.md`

- [ ] **Step 1: `spec/20-lowering.md`** — in the operators table, replace the arithmetic/`%` rows and add an `int()`/`uint()` row to state: arithmetic is double-domain; integer literals emit as double except in comparison/equality/bitwise/index/`int()`-arg positions; `/` is real division; `%` requires statically-integer operands; `int(x)`/`uint(x)` lower to `int(math.round(x))` (HALF_UP) except for string-parse / integer-producing args; dynamic list index requires `int(...)`. Reference the design doc and #106.

- [ ] **Step 2: `spec/10-subset.md`** — in the Operators family table, update the Arithmetic row (double-domain, `%` integer-only) and the Member-access section (dynamic list index requires `int()`); note `int()`/`uint()` round HALF_UP.

- [ ] **Step 3: `spec/90-future-work.md`** — add a numeric section (or extend the existing §90.4 reference) documenting: the `>2^53` exact-integer limitation and the `≥2^63` throw; the tagged-string `bigint`/`decimal` bound-utility escape hatches; and link #106 for configurable rounding modes. (If §90.4 already references #7, append the shipped-model summary + these limitations there.)

- [ ] **Step 4: `docs/supported-features.md`** — update the Operators and Member-access rows: `/` → real division (`1/2` = `0.5`), arithmetic literals shown as doubles, `%` integer-only, `int(x)` rounds HALF_UP, dynamic list index needs `int()`.

- [ ] **Step 5: `docs/ecma262-coverage.md`** — update the arithmetic/`%` and `Number`/coercion rows to reflect double-domain + HALF_UP `int()`.

- [ ] **Step 6: Whitespace + commit**

```bash
git diff --check
git add spec docs
git commit --author="Mike North <michael.l.north@gmail.com>" -m "docs: numeric int/double discipline — spec, lowering, features, coverage"
```

---

## Task 8: Changeset + clean verification

**Files:**
- Create: `.changeset/numeric-int-double-discipline.md`

- [ ] **Step 1: Write the changeset**

```markdown
---
"@mike-north/celscript-compiler": patch
"@mike-north/celscript-eslint-plugin": patch
---

Numeric `int`/`double` discipline: every TypeScript `number` now lowers to a CEL `double`, so arithmetic is double-domain and bit-identical to JavaScript — `1 / 2` is `0.5` (was `0`). Integer literals emit as doubles except where consumed in place by a comparison/equality/bitwise operator or required to be int (list index, `int()`/`uint()` argument). `int(x)` / `uint(x)` now round `HALF_UP` (`int(math.round(x))`) instead of truncating; `%` requires statically integer operands (CEL has no double modulo); and a dynamic list index must be wrapped in `int(...)`. New ESLint rule `no-unsafe-int-coercion` flags `int(literal)` outside CEL's int64 range. Configurable rounding modes are tracked in #106.
```

- [ ] **Step 2: Full clean build/lint/test**

Run: `pnpm --filter @mike-north/celscript-compiler test -- --run && pnpm --filter @mike-north/celscript-compiler lint && pnpm --filter @mike-north/celscript-compiler build && pnpm --filter @mike-north/celscript-eslint-plugin test -- --run && pnpm --filter @mike-north/celscript-eslint-plugin lint && pnpm --filter @mike-north/celscript-eslint-plugin build`
Expected: all PASS. (Run `/clean_blt` if available.)

- [ ] **Step 3: Commit**

```bash
git add .changeset/numeric-int-double-discipline.md
git commit --author="Mike North <michael.l.north@gmail.com>" -m "chore: changeset for numeric int/double discipline"
```

---

## Task 9: Runtime-equivalence UAT (Go/wasm-gated)

Prove the emitted CEL evaluates to the same value as the JS source for the mixed-numeric cases that rely on CEL's heterogeneous comparison/equality. This is a **locally-automatable** test (see `manual-test-design`): it needs the Go-built `cel-eval.wasm` and is skipped when absent, so it is not a CI gate unless Go is in CI.

**Files:**
- Create: `packages/cel-eval-wasm/src/int-double-equivalence.test.ts`

- [ ] **Step 1: Confirm the evaluator API** — read `packages/cel-eval-wasm/src/index.test.ts` to copy the exact `CelEvaluator.create({...})` options, `compile`, `evaluate`, `release`, `terminate` usage and the wasm-path / skip guard it already uses.

- [ ] **Step 2: Write the UAT** — mirror `index.test.ts`'s harness setup and skip guard, then:

```ts
// For each case: compile the celscript source → CEL string, evaluate it with
// `context` via the wasm evaluator, and assert it equals the JS result.
const cases: { src: string; ctx: Record<string, unknown>; expected: unknown }[] = [
  // double-domain division
  { src: "ctx.a / ctx.b", ctx: { a: 1, b: 2 }, expected: 0.5 },
  // double >= int heterogeneous comparison (literal stays int)
  { src: "ctx.age >= 18", ctx: { age: 18 }, expected: true },
  // double == int heterogeneous equality
  { src: "ctx.n === 0", ctx: { n: 0 }, expected: true },
  // field + integer literal (literal forced to double — no mixed-overload error)
  { src: "ctx.x + 1", ctx: { x: 2 }, expected: 3 },
  // HALF_UP coercion
  { src: "int(ctx.x)", ctx: { x: 2.5 }, expected: 3 },
];
```

Compile each `src` with the celscript compiler (import `compile` from `@mike-north/celscript-compiler`, wrap in the `expr<Ctx>` entry shape), evaluate the resulting CEL with the wasm evaluator and `ctx`, and `expect(result).toEqual(expected)`. Assert the compile produced CEL (no diagnostics) first. The key proof: the mixed `double`/`int` cases evaluate without a CEL "no such overload" error.

- [ ] **Step 3: Build wasm and run (local, requires Go)**

Run: `pnpm --filter @mike-north/celscript-cel-eval-wasm build:wasm && pnpm --filter @mike-north/celscript-cel-eval-wasm test -- --run int-double-equivalence`
Expected: PASS. Without Go, the suite skips (guard from Step 1) — note this in the test's `describe.skipIf(...)`.

- [ ] **Step 4: Commit**

```bash
git add packages/cel-eval-wasm/src/int-double-equivalence.test.ts
git commit --author="Mike North <michael.l.north@gmail.com>" -m "test(cel-eval-wasm): runtime int/double equivalence UAT (wasm-gated)"
```

---

## After implementation

- Open a PR per the repo workflow (`prep_pr` / changeset already added), request Copilot review, schedule `/check_pr_later`.
- The configurable `RoundingMode` vocabulary remains tracked in [#106](https://github.com/mike-north/celscript/issues/106) — not part of this plan.
