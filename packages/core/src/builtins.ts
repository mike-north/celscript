/**
 * Whitelisted helpers callable inside an `expr()` zone.
 *
 * These are TypeScript stubs whose signatures mirror the corresponding
 * CEL builtin / standard-function. The runtime implementations evaluate
 * the call against the bound context — they're useful for unit-testing
 * a policy without running a real CEL evaluator.
 *
 * @see https://github.com/google/cel-spec/blob/master/doc/langdef.md
 */

export function size(value: string | readonly unknown[] | Readonly<Record<string, unknown>>): number {
  if (typeof value === "string") {
    let count = 0;
    for (const _codePoint of value) {
      count += 1;
    }
    return count;
  }
  if (Array.isArray(value)) {
    return value.length;
  }
  return Object.keys(value).length;
}

export function matches(input: string, pattern: string): boolean {
  return new RegExp(pattern).test(input);
}

export function startsWith(input: string, prefix: string): boolean {
  return input.startsWith(prefix);
}

export function endsWith(input: string, suffix: string): boolean {
  return input.endsWith(suffix);
}

export function contains(input: string, needle: string): boolean {
  return input.includes(needle);
}

/**
 * Explicit CEL type casts. Authors can call these directly from inside an
 * `expr()` zone when they want the narrower CEL numeric types instead of the
 * `String(x)` / `Number(x)` / `Boolean(x)` defaults (which lower to
 * `string` / `double` / `bool` respectively).
 *
 * The JS runtime implementations here exist for `expr.eval(ctx)` — they let
 * authors unit-test their snippets without spinning up a CEL evaluator. They
 * are intentionally minimal: CEL is the source of truth at deploy time.
 */

/**
 * Round to the nearest integer with ties going *away from zero* (HALF_UP),
 * matching CEL's `math.round`. This is deliberately NOT JavaScript's
 * `Math.round`, which breaks ties toward +Infinity (`Math.round(-0.5) === -0`,
 * but CEL `math.round(-0.5) === -1`). Computing via `abs`/`sign` gives the
 * symmetric, away-from-zero behavior CEL uses.
 */
function roundHalfAwayFromZero(n: number): number {
  const rounded = Math.sign(n) * Math.round(Math.abs(n));
  // Normalize -0 to 0 (CEL `int(-0.0)` is `0`).
  return rounded === 0 ? 0 : rounded;
}

/**
 * CEL `int(x)` — signed 64-bit integer.
 *
 * The compiler lowers `int(x)` to CEL `int(math.round(x))`, so this reference
 * rounds half away from zero to preserve value equivalence (P1). `int(2.5)` is
 * `3`, `int(-2.5)` is `-3`.
 */
export function int(value: unknown): number {
  return roundHalfAwayFromZero(Number(value));
}

/** CEL `double(x)` — 64-bit float. */
export function double(value: unknown): number {
  return Number(value);
}

/**
 * CEL `uint(x)` — unsigned 64-bit integer. Rounds half away from zero (matching
 * the compiled `uint(math.round(x))`).
 *
 * **P1 (value equivalence):** CEL `uint(-1)` is a runtime error — the runtime
 * rejects any negative input to the `uint` cast. To match, this JS reference
 * implementation throws a `RangeError` when the rounded result is negative,
 * rather than clamping to 0 (which would silently produce a different value
 * than the deployed CEL evaluator).
 *
 * Exception: `uint(-0.4)` rounds to 0, which is not negative — it returns 0.
 */
export function uint(value: unknown): number {
  const rounded = roundHalfAwayFromZero(Number(value));
  if (rounded < 0) {
    throw new RangeError(
      `uint() of a negative value errors in CEL — got ${String(value)}, which rounds to ${String(rounded)}`,
    );
  }
  return rounded;
}

export const BUILTIN_NAMES = [
  "size",
  "matches",
  "startsWith",
  "endsWith",
  "contains",
  "int",
  "double",
  "uint",
] as const;

export type BuiltinName = (typeof BUILTIN_NAMES)[number];
