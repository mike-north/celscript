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

export const BUILTIN_NAMES = [
  "size",
  "matches",
  "startsWith",
  "endsWith",
  "contains",
] as const;

export type BuiltinName = (typeof BUILTIN_NAMES)[number];
