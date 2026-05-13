/**
 * Method names on array-like targets that compile to a CEL macro.
 *
 * @see https://github.com/google/cel-spec/blob/master/doc/langdef.md#macros
 */
export const ARRAY_MACRO_MAP = {
  some: "exists",
  every: "all",
  filter: "filter",
  map: "map",
} as const;

const WHITELISTED_BUILTINS = new Set(["size", "matches", "startsWith", "endsWith", "contains"]);

export function isWhitelistedBuiltin(name: string): boolean {
  return WHITELISTED_BUILTINS.has(name);
}
