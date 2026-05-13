/**
 * Whitelisted helpers callable inside a `cel()` zone.
 *
 * These are TypeScript stubs whose signatures mirror the corresponding
 * CEL builtin / standard-function. The runtime implementations evaluate
 * the call against the bound context — they're useful for unit-testing
 * a policy without running a real CEL evaluator.
 *
 * @see https://github.com/google/cel-spec/blob/master/doc/langdef.md
 */

export function size(value: string | readonly unknown[] | Readonly<Record<string, unknown>>): number {
  if (typeof value === "string" || Array.isArray(value)) {
    return value.length;
  }
  return Object.keys(value as Record<string, unknown>).length;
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

/** CEL `int(x)` — signed 64-bit integer. Truncates fractional input. */
export function int(value: unknown): number {
  return Math.trunc(Number(value));
}

/** CEL `double(x)` — 64-bit float. */
export function double(value: unknown): number {
  return Number(value);
}

/** CEL `uint(x)` — unsigned 64-bit integer. Clamps negatives to 0 in JS;
 *  a real CEL runtime would reject negative inputs. */
export function uint(value: unknown): number {
  return Math.max(0, Math.trunc(Number(value)));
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
