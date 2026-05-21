declare const __celFnBrand: unique symbol;

/**
 * A celscript-subset helper function.
 *
 * `CelFn` is a branded wrapper around a regular arrow function. The brand is
 * an opt-in marker that tells the compiler "this function's body is itself a
 * celscript expression — inline me at every call site." Without the marker,
 * a cross-module function call is rejected with `CEL011 NON_CELFN_HELPER`
 * (and same-file or unresolved callees fall through to the legacy
 * `CEL003 NON_WHITELISTED_CALL`).
 *
 * The brand is a symbol-keyed phantom field with no runtime cost. The runtime
 * value is the wrapped function unchanged, so a `CelFn` is fully callable from
 * regular JS (and the JS evaluator used for local testing of `expr(...)` zones
 * sees the helper invoked with the same semantics it'd have inside a compiled
 * CEL expression).
 *
 * @typeParam Args  The helper's parameter tuple.
 * @typeParam R     The helper's return type.
 */
export type CelFn<Args extends readonly unknown[], R> =
  ((...args: Args) => R) & { readonly [__celFnBrand]: "CelFn" };

/**
 * Mark an arrow function as a celscript-subset helper.
 *
 * The marker tells the compiler that this function's body is a celscript
 * sub-expression — every call site in a `expr(...)` zone (or in another
 * `celFn` helper) is inlined at compile time. The helper's body must satisfy
 * the same restrictions as a zone body (see `spec/10-subset.md`), and its
 * parameters must be plain identifiers with primitive / list / map / record
 * types.
 *
 * @example
 * ```ts
 * // policy-helpers.ts
 * import { celFn } from "@mike-north/celscript-core";
 *
 * export const isAdminOrEditor = celFn(
 *   (user: { role: string }) => user.role === "admin" || user.role === "editor",
 * );
 *
 * // policy.ts
 * import { expr } from "@mike-north/celscript-core";
 * import { isAdminOrEditor } from "./policy-helpers";
 *
 * export default expr<Context>((ctx) =>
 *   isAdminOrEditor(ctx.user) && ctx.req.method === "GET"
 * );
 * ```
 *
 * Compiles to:
 *
 * ```cel
 * cel.bind(user, user, user.role == "admin" || user.role == "editor")
 *   && req.method == "GET"
 * ```
 *
 * The runtime implementation is identity — the brand exists purely as a
 * type-level signal for the compiler.
 */
export function celFn<Args extends readonly unknown[], R>(
  fn: (...args: Args) => R,
): CelFn<Args, R> {
  return fn as CelFn<Args, R>;
}
