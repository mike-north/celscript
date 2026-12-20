import { expr } from "cel-script";

export type Context = {
  user: { role: string };
  req: { path: string };
};

/** Path under /public is always readable; otherwise admin-only. */
export default expr<Context>((ctx) =>
  ctx.req.path === "/public" ? true : ctx.user.role === "admin"
);
