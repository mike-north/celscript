import { expr } from "@mike-north/celscript-core";

export type Context = {
  roles: readonly string[];
};

/** At least one role tag matches the allowed set. */
export default expr<Context>((ctx) =>
  ctx.roles.some((r) => r === "reader" || r === "admin")
);
