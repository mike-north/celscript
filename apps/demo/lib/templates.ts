/**
 * Template snippets used to pre-fill the source pane.
 *
 * Ordered by complexity (low → high). Each template is a complete celscript
 * snippet — both a `Context` type and a default-exported `expr(...)`.
 */

export interface Template {
  readonly id: string;
  readonly name: string;
  /** Coarse complexity bucket — drives the leading dots in the dropdown label. */
  readonly complexity: 1 | 2 | 3 | 4;
  readonly description: string;
  readonly source: string;
  /** Working snippet (compiles cleanly) vs. an intentional teaching mistake. */
  readonly kind: "valid" | "diagnostic";
}

const adminCheck: Template = {
  id: "admin-check",
  name: "Admin check",
  complexity: 1,
  description: "Single equality on a nested field.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  user: { role: string };
};

export default expr<Context>((ctx) => ctx.user.role === "admin");
`,
};

const adultGet: Template = {
  id: "adult-get",
  name: "Adult GET",
  complexity: 2,
  description: "Two conjuncts on different fields.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  user: { age: number };
  req: { method: string };
};

export default expr<Context>(
  (ctx) => ctx.user.age >= 18 && ctx.req.method === "GET"
);
`,
};

const pathAllowlist: Template = {
  id: "path-allowlist",
  name: "Path allowlist with fallback",
  complexity: 2,
  description: "Ternary: public paths bypass auth, everything else requires admin.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  user: { role: string };
  req: { path: string };
};

export default expr<Context>((ctx) =>
  ctx.req.path === "/public" || ctx.req.path === "/docs"
    ? true
    : ctx.user.role === "admin"
);
`,
};

const rbac: Template = {
  id: "rbac",
  name: "RBAC policy",
  complexity: 3,
  description: "Admins always pass; non-admins need to be adult, issue GET, and hold a reader role.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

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
`,
};

const universalQuantifier: Template = {
  id: "universal-quantifier",
  name: "Quantified resource check",
  complexity: 3,
  description: "Every resource in the request must be public, or owned by the caller.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  user: { id: string };
  resources: { owner: string; visibility: string }[];
};

export default expr<Context>((ctx) =>
  ctx.resources.every(
    (r) => r.visibility === "public" || r.owner === ctx.user.id
  )
);
`,
};

const abacTiered: Template = {
  id: "abac-tiered",
  name: "Tiered ABAC",
  complexity: 4,
  description: "Public always; otherwise verified + (admin OR enterprise on non-secret).",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  user: { tier: string; verified: boolean };
  org: { plan: string };
  resource: { sensitivity: string };
};

export default expr<Context>((ctx) =>
  ctx.resource.sensitivity === "public"
    ? true
    : ctx.user.verified &&
      (ctx.user.tier === "admin" ||
        (ctx.org.plan === "enterprise" &&
          ctx.resource.sensitivity !== "secret"))
);
`,
};

// ---------------------------------------------------------------------------
// Intentional "mistake" templates — these compile/lint with diagnostics so
// visitors can see what the authoring feedback looks like.
// ---------------------------------------------------------------------------

const looseEquality: Template = {
  id: "diag-loose-equality",
  name: "Mistake: `==` instead of `===`",
  complexity: 1,
  description:
    "Triggers CEL002 — JS loose equality has no faithful CEL equivalent.",
  kind: "diagnostic",
  source: `import { expr } from "@celscript/core";

export type Context = {
  user: { role: string };
};

// \`==\` does JS coercion; CEL has no equivalent, so the compiler rejects it.
// Switch to \`===\` to fix.
export default expr<Context>((ctx) => ctx.user.role == "admin");
`,
};

const findNotSupported: Template = {
  id: "diag-find-method",
  name: "Mistake: `.find()` has no CEL macro",
  complexity: 2,
  description:
    "Triggers CEL004 — CEL has `exists`/`all`/`filter`/`map`, but no `find`.",
  kind: "diagnostic",
  source: `import { expr } from "@celscript/core";

export type Context = {
  items: { id: string; flagged: boolean }[];
};

// Use \`.some()\` instead — CEL only knows the macro-shaped iterators.
export default expr<Context>((ctx) =>
  ctx.items.find((i) => i.flagged) !== undefined
);
`,
};

const unknownContextField: Template = {
  id: "diag-unknown-field",
  name: "Mistake: field not in Context",
  complexity: 2,
  description:
    "Monaco's TS service flags the property access before celscript ever runs.",
  kind: "diagnostic",
  source: `import { expr } from "@celscript/core";

export type Context = {
  user: { role: string };
};

// \`age\` isn't on Context — the TS server underlines the property access.
export default expr<Context>((ctx) => ctx.user.age >= 18);
`,
};

const missingExprWrapper: Template = {
  id: "diag-missing-expr-wrapper",
  name: "Mistake: default export isn't `expr(...)`",
  complexity: 1,
  description:
    "Triggers DEMO001 — the default export must be the `Expression<Ctx>` value returned by `expr(...)`, not a bare function.",
  kind: "diagnostic",
  source: `import { expr } from "@celscript/core";

// The default export must be wrapped in \`expr(...)\` so the compiler can
// find the entry point. A bare arrow function isn't recognized.
//
// Inline context types like \`(ctx: { count: number }) => …\` are fine —
// you don't need a named \`Context\` export.
export default (ctx: { count: number }) => ctx.count > 0;
`,
};

export const TEMPLATES: readonly Template[] = [
  adminCheck,
  adultGet,
  pathAllowlist,
  rbac,
  universalQuantifier,
  abacTiered,
  looseEquality,
  findNotSupported,
  unknownContextField,
  missingExprWrapper,
];

/** The template loaded on first paint. */
export const DEFAULT_TEMPLATE: Template = rbac;
