import { expr } from "@mike-north/celscript-core";

export type Context = {
  user: { role: string; age: number };
  req: { method: string; path: string };
};

/** Admins always pass; non-admins need to be adults issuing GETs. */
export default expr<Context>(
  (ctx) =>
    ctx.user.role === "admin" ||
    (ctx.user.age >= 18 && ctx.req.method === "GET")
);
