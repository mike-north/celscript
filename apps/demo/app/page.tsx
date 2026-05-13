import { Playground } from "../components/playground";

const INITIAL_SOURCE = `import { expr } from "@celscript/core";

export type Context = {
  user: { role: string; age: number };
  req: { method: string; path: string };
  roles: string[];
};

export default expr<Context>((ctx) =>
  ctx.user.role === "admin" ||
  (ctx.user.age >= 18 &&
    ctx.req.method === "GET" &&
    ctx.roles.some((r) => r === "reader"))
);
`;

export default function HomePage() {
  return <Playground initialSource={INITIAL_SOURCE} />;
}
