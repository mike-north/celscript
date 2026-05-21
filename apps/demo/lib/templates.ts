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
// New templates — cover the TS subset not shown above.
//
// Ordering follows the same ascending-complexity convention. Each template
// targets one or more celscript features from the campaign's coverage list:
//   A  Object destructuring with rename + default in a const
//   B  Array destructuring with a skipped slot (hole) and a default value
//   C  Branded constructors — timestamp / duration / bytes
//   D  Nested macros — .some whose predicate body contains .every
//   E  True IIFE binding scope — ((arg) => expr)(value) lowering to cel.bind
//   F  IIFE with object-destructured parameter
// ---------------------------------------------------------------------------

// A — Object destructuring with rename and default.
//
// `const { tier: label = "free" } = ctx.user;` shows three features at once:
//   - renaming the property to a different binding name (tier → label)
//   - providing a default that fires when the property is absent / null
//   - composing the result in a downstream comparison
//
// `ctx.user` is used as the initializer (rather than the bare `user` that
// the synthesizer already destructures from ctx) because the compiler
// emits a *destructuring* initializer during the binding-collection phase
// (`expandDestructuringBinding` in `packages/compiler/src/visit.ts`),
// before the surrounding `cel.bind` chain registers prior names in
// `boundIdentifiers`. Flat `const x = user.tier;` works because that path
// doesn't pre-emit the initializer — only destructuring patterns do. The
// `ctx.<key>` form always resolves cleanly (the context parameter is
// always in scope), so we use it as the receiver for destructuring even
// though authors can write the bare form elsewhere.
//
// Lowers to:
//   cel.bind(user, user,
//     cel.bind(label, user.tier == null ? "free" : user.tier,
//       label == "enterprise"))
const objDestructureRename: Template = {
  id: "obj-destructure-rename",
  name: "Object destructuring — rename + default",
  complexity: 3,
  description:
    "`const { tier: label = 'free' } = ctx.user` renames and defaults in one step; lowers to a null-check ternary cel.bind.",
  kind: "valid",
  mode: "function-body",
  context: `export type Context = {
  user: { tier?: string };
};`,
  body: `const { tier: label = "free" } = ctx.user;
return label === "enterprise";`,
};

// B — Array destructuring with a hole and a default.
//
// `const [first, , third = "fallback"] = ctx.segments;` shows:
//   - slot 0 bound to `first`
//   - slot 1 skipped (the hole emits no binding and preserves the index)
//   - slot 2 bound to `third` with a default when the slot is absent or null
//
// `ctx.segments` is the initializer (not the bare `segments` name) for
// the same reason as the object destructuring template above — the
// compiler's destructuring-binding expansion emits the initializer during
// collection, before prior names register in `boundIdentifiers`. `ctx`
// is the function parameter and always resolves.
//
// Lowers to:
//   cel.bind(first, segments[0],
//     cel.bind(third,
//       size(segments) > 2 && segments[2] != null ? segments[2] : "fallback",
//       first + "/" + third))
const arrDestructureHoles: Template = {
  id: "arr-destructure-holes",
  name: "Array destructuring — holes + default",
  complexity: 3,
  description:
    "`const [first, , third = 'fallback'] = ctx.segments` skips slot 1 and defaults slot 2; lowers to indexed cel.binds.",
  kind: "valid",
  mode: "function-body",
  context: `export type Context = {
  segments: string[];
};`,
  body: `const [first, , third = "fallback"] = ctx.segments;
return first + "/" + third;`,
};

// C — Branded constructors: timestamp + duration.
//
// Compares an event timestamp to a fixed epoch and checks the operation
// completed within a duration budget. Both `timestamp(...)` and `duration(...)`
// lower directly to their CEL equivalents.
//
// The extra imports live in the context field so the synthesizer includes them
// in the generated snippet ahead of the zone. The compiler's import scanner
// merges the two `@mike-north/celscript-core` imports, then recognises `timestamp` and
// `duration` as whitelisted constructors.
const brandedTimestampWindow: Template = {
  id: "branded-timestamp-window",
  name: "Branded constructors — timestamp + duration",
  complexity: 3,
  description:
    "timestamp() and duration() lower to their native CEL equivalents; the comparison checks an event falls inside a maintenance window.",
  kind: "valid",
  mode: "expression",
  context: `import { timestamp, duration } from "@mike-north/celscript-core";
import type { Timestamp, Duration } from "@mike-north/celscript-core";

export type Context = {
  event: { at: Timestamp; elapsed: Duration };
};`,
  body: `event.at >= timestamp("2025-01-01T00:00:00Z") &&
  event.elapsed <= duration("5m")`,
};

// C (bytes variant) — bytes branded constructor.
//
// Compares a raw payload field against a known byte sequence. The TS string
// literal is UTF-8 encoded at compile time; the CEL output uses `b"..."` byte
// literal syntax.
const brandedBytesCompare: Template = {
  id: "branded-bytes-compare",
  name: "Branded constructors — bytes comparison",
  complexity: 3,
  description:
    "bytes() UTF-8 encodes the string literal at compile time; the CEL output uses b\"...\" byte-literal syntax.",
  kind: "valid",
  mode: "expression",
  context: `import { bytes } from "@mike-north/celscript-core";
import type { Bytes } from "@mike-north/celscript-core";

export type Context = {
  payload: Bytes;
};`,
  body: `payload === bytes("AAAA")`,
};

// D — Nested macros: .some whose predicate body contains .every.
//
// "Does any team grant a permission that ALL required scopes cover?"
// The outer .some iterates over teams; the inner .every checks that every
// required scope appears in that team's permission list.
//
// Lowers to:
//   teams.exists(t, required.all(s, t.permissions.exists(p, p == s)))
const nestedMacrosSomeEvery: Template = {
  id: "nested-macros-some-every",
  name: "Nested macros — .some(…every(…))",
  complexity: 4,
  description:
    "Outer .some iterates teams; inner .every checks each required scope is covered — demonstrates two levels of CEL macro nesting.",
  kind: "valid",
  mode: "expression",
  context: `export type Context = {
  teams: { permissions: string[] }[];
  required: string[];
};`,
  body: `teams.some(
  (t) => required.every((s) => t.permissions.some((p) => p === s))
)`,
};

// E — True IIFE binding scope: ((arg) => body)(value).
//
// The IIFE form avoids repeating a computed sub-expression:
//   ((avg) => avg > 100 && avg < 200)((a + b + c) / 3)
// Unlike the `const`-based form in `iifeSharedSubexpression`, this uses the
// real immediately-invoked arrow, which the compiler lifts identically to a
// `cel.bind` for the outer parameter.
//
// Lowers to:
//   cel.bind(avg, (a + b + c) / 3, avg > 100 && avg < 200)
const iifeArgBinding: Template = {
  id: "iife-arg-binding",
  name: "IIFE arg binding — compute once, test twice",
  complexity: 3,
  description:
    "((avg) => avg > 100 && avg < 200)((a + b + c) / 3) — true IIFE form; lowers to cel.bind just like the const spelling.",
  kind: "valid",
  mode: "expression",
  context: `export type Context = {
  a: number;
  b: number;
  c: number;
};`,
  body: `((avg) => avg > 100 && avg < 200)((a + b + c) / 3)`,
};

// F — IIFE with an object-destructured parameter.
//
// The compiler lifts IIFE destructuring the same way it lifts object
// destructuring in `const` — each field becomes its own `cel.bind` layer.
//
//   (({ user, req }) => user.role === "admin" || req.method === "GET")(ctx)
//
// Lowers to:
//   cel.bind(user, user, cel.bind(req, req,
//     user.role == "admin" || req.method == "GET"))
const iifeObjDestructure: Template = {
  id: "iife-obj-destructure",
  name: "IIFE destructured param — object pattern",
  complexity: 4,
  description:
    "(({ user, req }) => …)(ctx) — destructuring in an IIFE parameter; each field expands to its own cel.bind layer.",
  kind: "valid",
  mode: "expression",
  context: `export type Context = {
  user: { role: string };
  req: { method: string };
};`,
  // `ctx` is the arrow parameter name that synthesizeZone creates; the body
  // editor exposes it as a bare name so the IIFE argument reads naturally.
  body: `(({ user, req }) => user.role === "admin" || req.method === "GET")(ctx)`,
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

// A classic `for` loop (initializer + condition + incrementor) is not in the
// macro-lift shape (`for-of` / `for-in` with a single-if body). The compiler
// rejects it with CEL001 DISALLOWED_SYNTAX so the author gets an actionable
// message pointing to the allowed `for-of` form.
const classicForLoop: Template = {
  id: "diag-classic-for-loop",
  name: "Mistake: classic `for` loop",
  complexity: 3,
  description:
    "A C-style `for (let i = 0; …)` has no CEL equivalent — triggers CEL001 DISALLOWED_SYNTAX. Use `for-of` or a macro instead.",
  kind: "diagnostic",
  mode: "function-body",
  context: `export type Context = {
  roles: string[];
  required: string;
};`,
  body: `for (let i = 0; i < roles.length; i++) {
  if (roles[i] === required) return true;
}
return false;`,
};

// `instanceof` has no CEL equivalent — CEL's type system uses `type(x)` for
// runtime type checks. The compiler rejects it with CEL001 DISALLOWED_SYNTAX.
const instanceofCheck: Template = {
  id: "diag-instanceof",
  name: "Mistake: `instanceof` check",
  complexity: 2,
  description:
    "instanceof has no CEL equivalent — triggers CEL001 DISALLOWED_SYNTAX. Use `typeof` or a tagged-union discriminant field instead.",
  kind: "diagnostic",
  mode: "expression",
  context: `export type Context = {
  value: unknown;
};`,
  body: `value instanceof Date`,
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
  objDestructureRename, //             3 — object destructure rename + default (Function-body)
  arrDestructureHoles, //              3 — array destructure with hole + default (Function-body)
  brandedTimestampWindow, //           3 — timestamp + duration branded constructors (Expression)
  brandedBytesCompare, //              3 — bytes branded constructor (Expression)
  iifeArgBinding, //                   3 — true IIFE arg binding scope (Expression)
  switchOnTrueRules, //                4 — switch(true) + narrowing (Function-body)
  abacTiered, //                       4 — multi-branch ABAC composition
  nestedMacrosSomeEvery, //            4 — nested .some(…every(…)) macros (Expression)
  iifeObjDestructure, //               4 — IIFE with object-destructured param (Expression)
  // Authoring feedback (intentional mistakes) — also ordered by complexity.
  looseEquality, //                    1 — single Tier 1 rejection (==)
  unknownContextField, //              1 — TS type error, surfaces pre-compile
  findNotSupported, //                 2 — unsupported array method
  instanceofCheck, //                  2 — instanceof → CEL001 DISALLOWED_SYNTAX
  forInArrayMistake, //                3 — type-aware P1 defense
  classicForLoop, //                   3 — classic for loop → CEL001 DISALLOWED_SYNTAX
];

/** The template loaded on first paint. */
export const DEFAULT_TEMPLATE: Template = rbac;
