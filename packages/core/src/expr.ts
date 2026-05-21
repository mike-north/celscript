declare const __exprBrand: unique symbol;

/**
 * A compiled, side-effect-free expression.
 *
 * Produced by wrapping an arrow function in {@link expr}. The wrapper carries
 * the original function (for local evaluation) and optional fields the build
 * tooling fills in (the original source text and the compiled output).
 */
export interface Expression<Ctx> {
  readonly [__exprBrand]: "Expression";
  readonly eval: (ctx: Ctx) => unknown;
  readonly source: string | undefined;
  readonly cel: string | undefined;
}

export interface ExprOptions {
  readonly source?: string;
  readonly cel?: string;
}

/**
 * Tag an arrow function as the snippet's expression entry point.
 *
 * A celscript snippet exports the wrapped expression as its default export.
 * The compiler discovers the snippet by walking to the `export default` and
 * recognising the call to `expr`.
 *
 * @example
 * ```ts
 * import { expr } from "@mike-north/celscript-core";
 *
 * export type Context = { user: { role: string } };
 *
 * export default expr<Context>((ctx) => ctx.user.role === "admin");
 * ```
 */
export function expr<Ctx>(
  fn: (ctx: Ctx) => unknown,
  options: ExprOptions = {}
): Expression<Ctx> {
  const expression = {
    eval: fn,
    source: options.source,
    cel: options.cel,
  };
  return expression as unknown as Expression<Ctx>;
}
