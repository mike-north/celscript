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

const optionalChainFallback: Template = {
  id: "optional-chain-fallback",
  name: "Optional chaining + nullish fallback",
  complexity: 3,
  description:
    "Null-safe access with a default. Tier 3 fuses `?.` and `??` into one guarded chain.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  user?: { role?: string };
  defaults: { role: string };
};

// Optional chaining short-circuits when the receiver is nullish; \`??\`
// supplies the fallback. The compiler folds them into a single
// \`cel.bind\`-guarded expression (Tier 3/P seam optimization) instead of
// the verbose two-bind composition.
export default expr<Context>((ctx) =>
  (ctx.user?.role ?? ctx.defaults.role) === "admin"
);
`,
};

const forOfExists: Template = {
  id: "for-of-exists",
  name: "for-of → .exists (existence quantifier)",
  complexity: 3,
  description:
    "Imperative loop with `if (cond) return true; return false;` lifts to the existential macro.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  roles: string[];
  required: string;
};

// Tier 3/O detects \`if (cond) return true; …; return false;\` as the
// existence-quantifier idiom and rewrites the whole block to
// \`roles.exists(r, r == required)\`. The CEL output looks exactly like
// what an author who knew \`.some()\` would have written.
export default expr<Context>((ctx) => {
  for (const r of ctx.roles) {
    if (r === ctx.required) return true;
  }
  return false;
});
`,
};

const forOfAll: Template = {
  id: "for-of-all",
  name: "for-of → .all (universal quantifier)",
  complexity: 3,
  description:
    "When the if-body returns `false`, the loop lifts to `.all` and unwraps a leading `!` on the predicate.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  services: { ok: boolean; name: string }[];
};

// \`if (!s.ok) return false;\` is the universal-quantifier idiom — every
// \`s\` must satisfy \`s.ok\`. Tier 3/O emits \`services.all(s, s.ok)\`
// (the \`!\` is unwrapped because the natural CEL spelling is the
// non-negated predicate inside \`.all\`).
export default expr<Context>((ctx) => {
  for (const s of ctx.services) {
    if (!s.ok) return false;
  }
  return true;
});
`,
};

const forInMapKeys: Template = {
  id: "for-in-map-keys",
  name: "for-in over a map → .exists on keys",
  complexity: 3,
  description:
    "for-in over a string-keyed Record iterates the keys; the lift produces `.exists` on the map.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  labels: Record<string, string>;
  prefix: string;
};

// for-in over a \`Record<string, T>\` iterates its keys, which matches
// CEL's \`.exists\` on a map (also key-iterating). Type-aware: when the
// receiver is array- or tuple-typed, the compiler rejects with a
// redirect to for-of so JS index-string semantics don't silently leak.
export default expr<Context>((ctx) => {
  for (const k in ctx.labels) {
    if (k.startsWith(ctx.prefix)) return true;
  }
  return false;
});
`,
};

const iifeSharedSubexpression: Template = {
  id: "iife-shared-subexpression",
  name: "IIFE for a shared subexpression",
  complexity: 3,
  description:
    "Immediately-invoked arrow binds a computed value once; lowers to `cel.bind`.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  sum: number;
  count: number;
  threshold: number;
};

// The IIFE binds \`avg\` to the computed average so both comparisons see
// the same value without recomputing the division. Tier 3/N lowers to
// \`cel.bind(avg, sum / count, avg >= threshold && avg < 100)\`.
export default expr<Context>((ctx) =>
  ((avg) => avg >= ctx.threshold && avg < 100)(ctx.sum / ctx.count)
);
`,
};

const switchOnRole: Template = {
  id: "switch-on-role",
  name: "switch → ternary chain",
  complexity: 3,
  description:
    "Imperative `switch` with literal cases and a required `default` lifts to a chain of CEL ternaries.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  role: "admin" | "editor" | "guest";
  fallback: boolean;
};

// Each case returns. The lift produces
// \`role == "admin" ? true : role == "editor" ? true : role == "guest" ? false : fallback\`,
// which CEL handles as a single chained ternary.
export default expr<Context>((ctx) => {
  switch (ctx.role) {
    case "admin":
      return true;
    case "editor":
      return true;
    case "guest":
      return false;
    default:
      return ctx.fallback;
  }
});
`,
};

const switchOnTrueRules: Template = {
  id: "switch-on-true-rules",
  name: "switch(true) → rule chain (per-operation auth)",
  complexity: 4,
  description:
    "JS idiom where each `case` is a boolean predicate; lifts to `cond ? body : next` without an equality wrap.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  user: { role: string; verified: boolean };
  action: { type: "read" | "write" | "delete"; sensitive: boolean };
};

// switch(true) is the canonical JS "rule chain" pattern: each case is
// an arbitrary boolean predicate, and the first match wins. celscript
// lifts it to nested ternaries without the \`discr == label\` wrap, so
// the case labels can be full predicates (TS-style type guards work too).
export default expr<Context>((ctx) => {
  switch (true) {
    case ctx.action.type === "read":
      return !ctx.action.sensitive || ctx.user.role === "admin";
    case ctx.action.type === "write":
      return ctx.user.role === "admin" && ctx.user.verified;
    case ctx.action.type === "delete":
      return (
        ctx.user.role === "admin" &&
        ctx.user.verified &&
        !ctx.action.sensitive
      );
    default:
      return false;
  }
});
`,
};

const bitwiseFlagsCheck: Template = {
  id: "bitwise-flags",
  name: "Bitwise flag check (math extension)",
  complexity: 3,
  description:
    "`&`, `|`, `^`, `<<`, `>>`, `~` lower to `math.bit*` from the CEL math extension.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  permissions: number;
};

// READ is bit 4, WRITE is bit 2 — both must be set. Lowers to
// math.bitAnd(permissions, math.bitOr(4, 2)) == math.bitOr(4, 2).
// (Bind the mask once with a \`const\` inside the body if you want to
// avoid the duplicated bitOr — celscript's const lowers to cel.bind.)
export default expr<Context>((ctx) => {
  const mask = 4 | 2;
  return (ctx.permissions & mask) === mask;
});
`,
};

const typeofDiscriminator: Template = {
  id: "typeof-discriminator",
  name: "typeof discriminator",
  complexity: 3,
  description:
    "`typeof x === \"T\"` lowers to `type(x) == <celtype>`; the `\"number\"` tag fans out to `(int || double)` because CEL distinguishes the two.",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  payload: string | number | boolean;
};

// Discriminated union narrowing. TS narrows \`ctx.payload\` per branch;
// celscript emits the corresponding CEL \`type()\` check.
export default expr<Context>((ctx) =>
  typeof ctx.payload === "string"
    ? ctx.payload.startsWith("ok:")
    : typeof ctx.payload === "number"
      ? ctx.payload > 0
      : ctx.payload === true
);
`,
};

const objectKeysSize: Template = {
  id: "object-keys-size",
  name: "Object.keys(m).length → size(m)",
  complexity: 2,
  description:
    "Receiver-side rewrite: `Object.keys(m).<METHOD>(…)` flows through map macros (which iterate keys natively).",
  kind: "valid",
  source: `import { expr } from "@celscript/core";

export type Context = {
  labels: Record<string, string>;
};

// \`Object.keys(m).length\` is the number of keys, which CEL spells as
// \`size(m)\` on a map. Other Object.keys idioms (.some / .every /
// .filter / .map / .includes) all lift the same way.
export default expr<Context>((ctx) => Object.keys(ctx.labels).length > 0);
`,
};

const universalQuantifier: Template = {
  id: "universal-quantifier",
  name: "Quantified resource check",
  complexity: 2,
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

const forInArrayMistake: Template = {
  id: "diag-for-in-array",
  name: "Mistake: `for-in` over an array",
  complexity: 3,
  description:
    "JS `for-in` over an array yields index strings, but CEL `.exists` on a list yields values — celscript defends the P1 boundary.",
  kind: "diagnostic",
  source: `import { expr } from "@celscript/core";

export type Context = {
  roles: string[];
  required: string;
};

// In JS, \`for (const k in roles)\` yields the index strings "0", "1", …
// In CEL, \`.exists\` on a list yields the values. The two would compute
// different things. Tier 2 catches the array case via type info and
// points at \`for-of\`, which has matching semantics on both sides.
export default expr<Context>((ctx) => {
  for (const k in ctx.roles) {
    if (k === ctx.required) return true;
  }
  return false;
});
`,
};

const unknownContextField: Template = {
  id: "diag-unknown-field",
  name: "Mistake: field not in Context",
  complexity: 1,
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
  // Working snippets — ordered by ascending complexity (1 → 4), then by the
  // celscript concept each template foregrounds.
  adminCheck, //                       1 — bare member access + ===
  adultGet, //                         2 — multi-clause Tier 1
  pathAllowlist, //                    2 — ternary + ||
  universalQuantifier, //              2 — single .every macro callback
  objectKeysSize, //                   2 — Object.keys receiver-rewrite
  optionalChainFallback, //            3 — Tier 3 ?. + ?? seam fusion
  forOfExists, //                      3 — Tier 3 for-of → .exists lift
  forOfAll, //                         3 — Tier 3 for-of → .all (!-unwrap)
  forInMapKeys, //                     3 — Tier 3 for-in → .exists on keys
  switchOnRole, //                     3 — Tier 3 switch → ternary chain
  bitwiseFlagsCheck, //                3 — CEL math-extension dispatch
  iifeSharedSubexpression, //          3 — Tier 3 IIFE → cel.bind
  typeofDiscriminator, //              3 — Tier 2 typeof narrowing
  rbac, //                             3 — multi-clause policy with macro
  switchOnTrueRules, //                4 — Tier 3 switch(true) + narrowing
  abacTiered, //                       4 — multi-branch ABAC composition
  // Authoring feedback (intentional mistakes) — also ordered by complexity.
  missingExprWrapper, //               1 — structural zone-shape error
  looseEquality, //                    1 — single Tier 1 rejection (==)
  unknownContextField, //              1 — TS type error, surfaces pre-compile
  findNotSupported, //                 2 — Tier 1 unsupported array method
  forInArrayMistake, //                3 — Tier 2 type-aware P1 defense
];

/** The template loaded on first paint. */
export const DEFAULT_TEMPLATE: Template = rbac;
