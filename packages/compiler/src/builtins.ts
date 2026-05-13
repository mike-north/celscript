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

const WHITELISTED_BUILTINS = new Set([
  "size",
  "matches",
  "startsWith",
  "endsWith",
  "contains",
  // Explicit CEL casts authors can reach for when they want the narrower
  // numeric types. JS-style `String(x)` / `Number(x)` / `Boolean(x)` are
  // also supported and lower to `string` / `double` / `bool` respectively.
  "int",
  "double",
  "uint",
]);

export function isWhitelistedBuiltin(name: string): boolean {
  return WHITELISTED_BUILTINS.has(name);
}
