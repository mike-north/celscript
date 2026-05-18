/**
 * Template snippets used to pre-fill the Context and Body panes.
 *
 * Each template carries three pieces:
 *   - `context`: the TS source for the `type Context = { … }` declaration
 *   - `body`:    the expression or function-body the author writes
 *   - `mode`:    "expression" (single expression) or "function-body" (block)
 *
 * The demo's `synthesizeZone()` wraps these three pieces into the full
 * snippet the compiler consumes — adding the `import { expr }` line, the
 * `expr<Context>((ctx: Context) => { const { … } = ctx; … })` shell, and
 * the destructured-in-scope bindings. The body shown in the editor uses
 * bare names (`user.role` instead of `ctx.user.role`) so the side-by-side
 * comparison with the compiled CEL is character-for-character close.
 *
 * Templates are ordered by ascending complexity within each kind (valid /
 * diagnostic). The dropdown groups them by kind and shows the complexity
 * as leading dots.
 */

import type { ZoneMode } from "./synthesize";

export interface Template {
  readonly id: string;
  readonly name: string;
  /** Coarse complexity bucket — drives the leading dots in the dropdown label. */
  readonly complexity: 1 | 2 | 3 | 4;
  readonly description: string;
  readonly context: string;
  readonly body: string;
  readonly mode: ZoneMode;
  /** Working snippet (compiles cleanly) vs. an intentional teaching mistake. */
  readonly kind: "valid" | "diagnostic";
}

// ---------------------------------------------------------------------------
// Working snippets
// ---------------------------------------------------------------------------

const adminCheck: Template = {
  id: "admin-check",
  name: "Admin check",
  complexity: 1,
  description: "Single equality on a nested field. Expression mode.",
  kind: "valid",
  mode: "expression",
  context: `export type Context = {
  user: { role: string };
};`,
  body: `user.role === "admin"`,
};

const adultGet: Template = {
  id: "adult-get",
  name: "Adult GET",
  complexity: 2,
  description: "Two conjuncts on different fields. Both top-level keys destructured.",
  kind: "valid",
  mode: "expression",
  context: `export type Context = {
  user: { age: number };
  req: { method: string };
};`,
  body: `user.age >= 18 && req.method === "GET"`,
};

const pathAllowlist: Template = {
  id: "path-allowlist",
  name: "Path allowlist with fallback",
  complexity: 2,
  description: "Ternary: public paths bypass auth, everything else requires admin.",
  kind: "valid",
  mode: "expression",
  context: `export type Context = {
  user: { role: string };
  req: { path: string };
};`,
  body: `req.path === "/public" || req.path === "/docs"
  ? true
  : user.role === "admin"`,
};

const optionalChainFallback: Template = {
  id: "optional-chain-fallback",
  name: "Optional chaining + nullish fallback",
  complexity: 3,
  description:
    "Null-safe access with a default. The compiler fuses ?. and ?? into one guarded chain — the body and CEL line up.",
  kind: "valid",
  mode: "expression",
  context: `export type Context = {
  user?: { role?: string };
  defaults: { role: string };
};`,
  // The destructured `user` and `defaults` collapse to bare names in the
  // body editor, so the line below looks structurally identical to the
  // CEL it lowers to (modulo the cel.bind wrap from the seam fusion).
  body: `(user?.role ?? defaults.role) === "admin"`,
};

const universalQuantifier: Template = {
  id: "universal-quantifier",
  name: "Quantified resource check",
  complexity: 2,
  description: "Every resource in the request must be public, or owned by the caller.",
  kind: "valid",
  mode: "expression",
  context: `export type Context = {
  user: { id: string };
  resources: { owner: string; visibility: string }[];
};`,
  body: `resources.every(
  (r) => r.visibility === "public" || r.owner === user.id
)`,
};

const objectKeysSize: Template = {
  id: "object-keys-size",
  name: "Object.keys(m).length → size(m)",
  complexity: 2,
  description:
    "Receiver-side rewrite: Object.keys(m).<METHOD>(…) flows through map macros (which iterate keys natively).",
  kind: "valid",
  mode: "expression",
  context: `export type Context = {
  labels: Record<string, string>;
};`,
  body: `Object.keys(labels).length > 0`,
};

const rbac: Template = {
  id: "rbac",
  name: "RBAC policy",
  complexity: 3,
  description:
    "Admins always pass; non-admins need to be adult, issue GET, and hold a reader role. Three destructured keys.",
  kind: "valid",
  mode: "expression",
  context: `export type Context = {
  user: { role: string; age: number };
  req: { method: string; path: string };
  roles: string[];
};`,
  body: `user.role === "admin" ||
(user.age >= 18 &&
  req.method === "GET" &&
  roles.some((r) => r === "reader"))`,
};

const typeofDiscriminator: Template = {
  id: "typeof-discriminator",
  name: "typeof discriminator",
  complexity: 3,
  description:
    'typeof x === "T" lowers to type(x) == <celtype>; the "number" tag fans out to (int || double) because CEL distinguishes the two.',
  kind: "valid",
  mode: "expression",
  context: `export type Context = {
  payload: string | number | boolean;
};`,
  body: `typeof payload === "string"
  ? payload.startsWith("ok:")
  : typeof payload === "number"
    ? payload > 0
    : payload === true`,
};

const bitwiseFlagsCheck: Template = {
  id: "bitwise-flags",
  name: "Bitwise flag check (math extension)",
  complexity: 3,
  description:
    "& | ^ << >> ~ lower to math.bit* from the CEL math extension. Uses a const to share the mask.",
  kind: "valid",
  mode: "function-body",
  context: `export type Context = {
  permissions: number;
};`,
  // READ is bit 4, WRITE is bit 2 — both must be set. The const binds the
  // computed mask once via cel.bind instead of duplicating math.bitOr.
  body: `const mask = 4 | 2;
return (permissions & mask) === mask;`,
};

const iifeSharedSubexpression: Template = {
  id: "iife-shared-subexpression",
  name: "IIFE for a shared subexpression",
  complexity: 3,
  description:
    "Immediately-invoked arrow binds a computed value once; lowers to cel.bind. Function-body mode shows the same intent with a const.",
  kind: "valid",
  mode: "function-body",
  // Function-body mode showcases this idiom more clearly than the IIFE —
  // the const-based form is the same cel.bind chain, just spelled with
  // the construct authors actually reach for.
  context: `export type Context = {
  sum: number;
  count: number;
  threshold: number;
};`,
  body: `const avg = sum / count;
return avg >= threshold && avg < 100;`,
};

const forOfExists: Template = {
  id: "for-of-exists",
  name: "for-of → .exists (existence quantifier)",
  complexity: 3,
  description:
    "Imperative loop with `if (cond) return true; return false;` lifts to the existential macro.",
  kind: "valid",
  mode: "function-body",
  context: `export type Context = {
  roles: string[];
  required: string;
};`,
  body: `for (const r of roles) {
  if (r === required) return true;
}
return false;`,
};

const forOfAll: Template = {
  id: "for-of-all",
  name: "for-of → .all (universal quantifier)",
  complexity: 3,
  description:
    "When the if-body returns false, the loop lifts to .all and unwraps a leading ! on the predicate.",
  kind: "valid",
  mode: "function-body",
  context: `export type Context = {
  services: { ok: boolean; name: string }[];
};`,
  body: `for (const s of services) {
  if (!s.ok) return false;
}
return true;`,
};

const forInMapKeys: Template = {
  id: "for-in-map-keys",
  name: "for-in over a map → .exists on keys",
  complexity: 3,
  description:
    "for-in over a string-keyed Record iterates the keys; the lift produces .exists on the map.",
  kind: "valid",
  mode: "function-body",
  context: `export type Context = {
  labels: Record<string, string>;
  prefix: string;
};`,
  body: `for (const k in labels) {
  if (k.startsWith(prefix)) return true;
}
return false;`,
};

const switchOnRole: Template = {
  id: "switch-on-role",
  name: "switch → ternary chain (with fallthrough)",
  complexity: 3,
  description:
    "Imperative switch with literal cases lifts to a chain of CEL ternaries. Pure fallthrough collapses adjacent labels onto one arm via a single OR of equality tests.",
  kind: "valid",
  mode: "function-body",
  // `case "admin": case "editor":` is pure fallthrough — both labels
  // resolve to the same `return true`. The compiler ORs the equality
  // tests into one ternary condition (spec § 20.5 Switch lift —
  // fallthrough groups).
  context: `export type Context = {
  role: "admin" | "editor" | "guest";
  fallback: boolean;
};`,
  body: `switch (role) {
  case "admin":
  case "editor":
    return true;
  case "guest":
    return false;
  default:
    return fallback;
}`,
};

const switchOnTrueRules: Template = {
  id: "switch-on-true-rules",
  name: "switch(true) → rule chain (per-operation auth)",
  complexity: 4,
  description:
    "JS idiom where each case is a boolean predicate; lifts to cond ? body : next without an equality wrap.",
  kind: "valid",
  mode: "function-body",
  context: `export type Context = {
  user: { role: string; verified: boolean };
  action: { type: "read" | "write" | "delete"; sensitive: boolean };
};`,
  body: `switch (true) {
  case action.type === "read":
    return !action.sensitive || user.role === "admin";
  case action.type === "write":
    return user.role === "admin" && user.verified;
  case action.type === "delete":
    return (
      user.role === "admin" &&
      user.verified &&
      !action.sensitive
    );
  default:
    return false;
}`,
};

const abacTiered: Template = {
  id: "abac-tiered",
  name: "Tiered ABAC",
  complexity: 4,
  description: "Public always; otherwise verified + (admin OR enterprise on non-secret).",
  kind: "valid",
  mode: "expression",
  context: `export type Context = {
  user: { tier: string; verified: boolean };
  org: { plan: string };
  resource: { sensitivity: string };
};`,
  body: `resource.sensitivity === "public"
  ? true
  : user.verified &&
    (user.tier === "admin" ||
      (org.plan === "enterprise" &&
        resource.sensitivity !== "secret"))`,
};

// ---------------------------------------------------------------------------
// Intentional mistakes — compile or lint with diagnostics so visitors can see
// what the authoring feedback looks like.
// ---------------------------------------------------------------------------

const looseEquality: Template = {
  id: "diag-loose-equality",
  name: "Mistake: `==` instead of `===`",
  complexity: 1,
  description:
    "Triggers CEL002 — JS loose equality has no faithful CEL equivalent.",
  kind: "diagnostic",
  mode: "expression",
  context: `export type Context = {
  user: { role: string };
};`,
  body: `user.role == "admin"`,
};

const unknownContextField: Template = {
  id: "diag-unknown-field",
  name: "Mistake: field not in Context",
  complexity: 1,
  description:
    "Monaco's TS service flags the property access before celscript ever runs.",
  kind: "diagnostic",
  mode: "expression",
  context: `export type Context = {
  user: { role: string };
};`,
  // `age` isn't on Context.user — TS underlines it in the body editor.
  body: `user.age >= 18`,
};

const findNotSupported: Template = {
  id: "diag-find-method",
  name: "Mistake: `.find()` has no CEL macro",
  complexity: 2,
  description:
    "Triggers CEL004 — CEL has exists/all/filter/map, but no find.",
  kind: "diagnostic",
  mode: "expression",
  context: `export type Context = {
  items: { id: string; flagged: boolean }[];
};`,
  body: `items.find((i) => i.flagged) !== undefined`,
};

const forInArrayMistake: Template = {
  id: "diag-for-in-array",
  name: "Mistake: `for-in` over an array",
  complexity: 3,
  description:
    "JS for-in over an array yields index strings, but CEL .exists on a list yields values — celscript defends the P1 boundary.",
  kind: "diagnostic",
  mode: "function-body",
  context: `export type Context = {
  roles: string[];
  required: string;
};`,
  body: `for (const k in roles) {
  if (k === required) return true;
}
return false;`,
};

export const TEMPLATES: readonly Template[] = [
  // Working snippets — ordered by ascending complexity, then by the
  // celscript concept each template foregrounds.
  adminCheck, //                       1 — bare member access + ===
  adultGet, //                         2 — two destructured top-level keys
  pathAllowlist, //                    2 — ternary + ||
  universalQuantifier, //              2 — .every macro callback
  objectKeysSize, //                   2 — Object.keys receiver rewrite
  optionalChainFallback, //            3 — ?. + ?? seam fusion (Expression mode)
  forOfExists, //                      3 — for-of → .exists (Function-body)
  forOfAll, //                         3 — for-of → .all (Function-body)
  forInMapKeys, //                     3 — for-in → .exists on map keys (Function-body)
  switchOnRole, //                     3 — switch → ternary chain (Function-body)
  bitwiseFlagsCheck, //                3 — math extension dispatch (Function-body)
  iifeSharedSubexpression, //          3 — shared sub-expression via const (Function-body)
  typeofDiscriminator, //              3 — typeof narrowing (Expression)
  rbac, //                             3 — multi-clause policy with macro
  switchOnTrueRules, //                4 — switch(true) + narrowing (Function-body)
  abacTiered, //                       4 — multi-branch ABAC composition
  // Authoring feedback (intentional mistakes) — also ordered by complexity.
  looseEquality, //                    1 — single Tier 1 rejection (==)
  unknownContextField, //              1 — TS type error, surfaces pre-compile
  findNotSupported, //                 2 — unsupported array method
  forInArrayMistake, //                3 — type-aware P1 defense
];

/** The template loaded on first paint. */
export const DEFAULT_TEMPLATE: Template = rbac;
