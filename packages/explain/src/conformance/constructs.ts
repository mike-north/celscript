/**
 * Conformance fixtures — one per v1-explained lowering construct.
 *
 * Each fixture witnesses one spec/20-lowering.md heading, providing:
 *   - A minimal celscript zone source (contextType + body)
 *   - Hand-written expected outline lines derived from the render registry in
 *     src/render/templates.ts (NEVER from program output)
 *
 * Flatten convention for expectedOutline:
 *   "  ".repeat(block.indent) + runs.map(r => r.style === "code" ? `\`${r.text}\`` : r.text).join("")
 * Marker runs are omitted (showMarkers defaults to false).
 *
 * @see spec/20-lowering.md — the normative lowering catalog
 * @see docs/superpowers/specs/2026-06-12-expression-explanations-design.md §Template catalog
 */

export interface ConformanceFixture {
  /** Stable id: "<spec-section-slug>/<case>" e.g. "comparison/ge". */
  readonly id: string;
  /**
   * EXACT heading text from spec/20-lowering.md (##/###/#### level).
   * The conformance test verifies this is present in the spec.
   */
  readonly specSection: string;
  /** TypeScript body of the Context type, e.g. "{ score: number }". */
  readonly contextType: string;
  /** Zone body expression (or block body) that exercises this construct. */
  readonly body: string;
  /**
   * Hand-written expected outline lines, one element per RenderBlock,
   * flattened per the convention above. Derived from the render registry,
   * never captured from program output.
   */
  readonly expectedOutline: readonly string[];
}

export const FIXTURES: readonly ConformanceFixture[] = [
  // -------------------------------------------------------------------------
  // ## 20.2 Operators — comparison default (ge)
  // Registry: comparison.ge → "⟨L⟩ is at least ⟨R⟩"
  // -------------------------------------------------------------------------
  {
    id: "comparison/ge",
    specSection: "## 20.2 Operators",
    contextType: "{ score: number }",
    body: "ctx.score >= 18",
    // comparison.ge positive: ⟨L⟩ is at least ⟨R⟩
    expectedOutline: ["`score` is at least `18`"],
  },

  // -------------------------------------------------------------------------
  // ## 20.3 Member access and structures — comparison count (ARR.length >= N)
  // Registry: comparison.count.ge → "⟨of⟩ has at least ⟨R⟩ items"
  // -------------------------------------------------------------------------
  {
    id: "comparison/count",
    specSection: "## 20.3 Member access and structures",
    contextType: "{ tags: readonly string[] }",
    body: "ctx.tags.length >= 3",
    // comparison.count.ge positive: ⟨of⟩ has at least ⟨R⟩ items
    expectedOutline: ["`tags` has at least `3` items"],
  },

  // -------------------------------------------------------------------------
  // ### Time and bytes — comparison time (Timestamp lt)
  // Registry: comparison.time.lt → "⟨L⟩ is before ⟨R⟩"
  // -------------------------------------------------------------------------
  {
    id: "comparison/time",
    specSection: "### Time and bytes",
    contextType:
      "{ when: import('@mike-north/celscript-core').Timestamp; deadline: import('@mike-north/celscript-core').Timestamp }",
    body: "ctx.when < ctx.deadline",
    // comparison.time.lt positive: ⟨L⟩ is before ⟨R⟩
    expectedOutline: ["`when` is before `deadline`"],
  },

  // -------------------------------------------------------------------------
  // ### Array macros — membership literal-list (2 items)
  // Registry: membership.literal-list (2 items) → "⟨S⟩ is either ⟨a⟩ or ⟨b⟩"
  // -------------------------------------------------------------------------
  {
    id: "membership/literal-list-2",
    specSection: "### Array macros",
    contextType: "{ role: string }",
    body: '["admin", "super-admin"].includes(ctx.role)',
    // membership.literal-list positive (2 items): ⟨S⟩ is either ⟨a⟩ or ⟨b⟩
    expectedOutline: ['`role` is either `"admin"` or `"super-admin"`'],
  },

  // -------------------------------------------------------------------------
  // ### Array macros — membership literal-list (3+ items)
  // Registry: membership.literal-list (3+) → "⟨S⟩ is one of ⟨a⟩, ⟨b⟩, or ⟨c⟩"
  // -------------------------------------------------------------------------
  {
    id: "membership/literal-list-3plus",
    specSection: "### Array macros",
    contextType: "{ tier: string }",
    body: '["bronze", "silver", "gold"].includes(ctx.tier)',
    // membership.literal-list positive (3+ items): ⟨S⟩ is one of ⟨a⟩, ⟨b⟩, or ⟨c⟩
    expectedOutline: ['`tier` is one of `"bronze"`, `"silver"`, or `"gold"`'],
  },

  // -------------------------------------------------------------------------
  // ### Array macros — membership dynamic-list
  // Registry: membership.dynamic-list → "⟨S⟩ is one of the values in ⟨L⟩"
  // -------------------------------------------------------------------------
  {
    id: "membership/dynamic-list",
    specSection: "### Array macros",
    contextType: "{ role: string; allowedRoles: readonly string[] }",
    body: "ctx.allowedRoles.includes(ctx.role)",
    // membership.dynamic-list positive: ⟨S⟩ is one of the values in ⟨L⟩
    expectedOutline: ["`role` is one of the values in `allowedRoles`"],
  },

  // -------------------------------------------------------------------------
  // ### String methods — membership string-contains (S.includes(P))
  // Registry: membership.string-contains → "⟨S⟩ contains ⟨V⟩"
  // -------------------------------------------------------------------------
  {
    id: "membership/string-contains",
    specSection: "### String methods",
    contextType: "{ path: string }",
    body: 'ctx.path.includes("/admin")',
    // membership.string-contains positive: ⟨S⟩ contains ⟨V⟩
    expectedOutline: ['`path` contains `"/admin"`'],
  },

  // -------------------------------------------------------------------------
  // ### `has()` lift for `'k' in obj` — membership has-field (in / has() forms)
  // Registry: membership.has-field → "⟨M⟩ has a field named ⟨K⟩"
  // -------------------------------------------------------------------------
  {
    id: "membership/has-field-in",
    specSection: "### `has()` lift for `'k' in obj`",
    contextType: "{ user: { role?: string } }",
    body: '"role" in ctx.user',
    // membership.has-field positive: ⟨M⟩ has a field named ⟨K⟩
    expectedOutline: ['`user` has a field named `"role"`'],
  },

  // -------------------------------------------------------------------------
  // ## 20.3 Member access and structures — membership has-field (Object.keys form)
  // Registry: membership.has-field → "⟨M⟩ has a field named ⟨K⟩"
  // -------------------------------------------------------------------------
  {
    id: "membership/has-field-objkeys",
    specSection: "## 20.3 Member access and structures",
    contextType: "{ flags: Record<string, boolean> }",
    body: 'Object.keys(ctx.flags).includes("debug")',
    // membership.has-field positive: ⟨M⟩ has a field named ⟨K⟩
    expectedOutline: ['`flags` has a field named `"debug"`'],
  },

  // -------------------------------------------------------------------------
  // ### String methods — predicate startsWith
  // Registry: predicate.starts-with → "⟨S⟩ begins with ⟨P⟩"
  // -------------------------------------------------------------------------
  {
    id: "predicate/starts-with",
    specSection: "### String methods",
    contextType: "{ path: string }",
    body: 'ctx.path.startsWith("/api")',
    // predicate.starts-with positive: ⟨S⟩ begins with ⟨P⟩
    expectedOutline: ['`path` begins with `"/api"`'],
  },

  // -------------------------------------------------------------------------
  // ### String methods — predicate endsWith
  // Registry: predicate.ends-with → "⟨S⟩ ends with ⟨P⟩"
  // -------------------------------------------------------------------------
  {
    id: "predicate/ends-with",
    specSection: "### String methods",
    contextType: "{ filename: string }",
    body: 'ctx.filename.endsWith(".pdf")',
    // predicate.ends-with positive: ⟨S⟩ ends with ⟨P⟩
    expectedOutline: ['`filename` ends with `".pdf"`'],
  },

  // -------------------------------------------------------------------------
  // ### String methods — predicate contains (S.contains(P) method)
  // Registry: predicate.contains → "⟨S⟩ contains ⟨P⟩"
  // Note: S.contains(P) is the native CEL method form; S.includes(P) on string
  // → membership.string-contains. Both map to the same semantic.
  // The predicate template handles the .contains() method name directly.
  // -------------------------------------------------------------------------
  {
    id: "predicate/contains",
    specSection: "### String methods",
    contextType: "{ text: string }",
    body: 'ctx.text.contains("hello")',
    // predicate.contains positive: ⟨S⟩ contains ⟨P⟩
    expectedOutline: ['`text` contains `"hello"`'],
  },

  // -------------------------------------------------------------------------
  // ### String methods — predicate matches
  // Registry: predicate.matches → "⟨S⟩ matches the pattern ⟨P⟩"
  // -------------------------------------------------------------------------
  {
    id: "predicate/matches",
    specSection: "### String methods",
    contextType: "{ email: string }",
    body: 'ctx.email.matches("^[a-z]+")',
    // predicate.matches positive: ⟨S⟩ matches the pattern ⟨P⟩
    expectedOutline: ['`email` matches the pattern `"^[a-z]+"`'],
  },

  // -------------------------------------------------------------------------
  // ## 20.3 Member access and structures — predicate is-list (Array.isArray)
  // Registry: predicate.is-list → "⟨S⟩ is a list"
  // -------------------------------------------------------------------------
  {
    id: "predicate/is-list",
    specSection: "## 20.3 Member access and structures",
    contextType: "{ value: unknown }",
    body: "Array.isArray(ctx.value)",
    // predicate.is-list positive: ⟨S⟩ is a list
    expectedOutline: ["`value` is a list"],
  },

  // -------------------------------------------------------------------------
  // ### `typeof` narrowing in equality context — predicate is-text
  // Registry: predicate.is-text → "⟨S⟩ is text"
  // -------------------------------------------------------------------------
  {
    id: "predicate/is-text",
    specSection: "### `typeof` narrowing in equality context",
    contextType: "{ value: unknown }",
    body: 'typeof ctx.value === "string"',
    // predicate.is-text positive: ⟨S⟩ is text
    expectedOutline: ["`value` is text"],
  },

  // -------------------------------------------------------------------------
  // ### `typeof` narrowing in equality context — predicate is-number
  // Registry: predicate.is-number → "⟨S⟩ is a number"
  // -------------------------------------------------------------------------
  {
    id: "predicate/is-number",
    specSection: "### `typeof` narrowing in equality context",
    contextType: "{ value: unknown }",
    body: 'typeof ctx.value === "number"',
    // predicate.is-number positive: ⟨S⟩ is a number
    expectedOutline: ["`value` is a number"],
  },

  // -------------------------------------------------------------------------
  // ## 20.2 Operators — booleanField (bare boolean context field reference)
  // Registry: booleanField → "⟨F⟩ is true"
  // -------------------------------------------------------------------------
  {
    id: "booleanField/default",
    specSection: "## 20.2 Operators",
    contextType: "{ isActive: boolean }",
    body: "ctx.isActive",
    // booleanField positive: ⟨F⟩ is true
    expectedOutline: ["`isActive` is true"],
  },

  // -------------------------------------------------------------------------
  // ### Array macros — quantifier some (.some)
  // Registry: quantifier.some → "at least one item in ⟨L⟩ ⟨body⟩"
  // Fused form: body is a leaf with bare itemRef subject → elide "it", render
  // the body's predicate text directly after the header.
  // quantifier.some + comparison.eq fused: "at least one item in `roles` is `"reader"`"
  // -------------------------------------------------------------------------
  {
    id: "quantifier/some",
    specSection: "### Array macros",
    contextType: "{ roles: readonly string[] }",
    body: 'ctx.roles.some((r) => r === "reader")',
    // quantifier.some fused (itemRef subject) → header + body leaf body (subject elided)
    // "at least one item in `roles` is `"reader"`"
    expectedOutline: ['at least one item in `roles` is `"reader"`'],
  },

  // -------------------------------------------------------------------------
  // ### Array macros — quantifier every (.every)
  // Registry: quantifier.every → "every item in ⟨L⟩ ⟨body⟩"
  // .every always carries vacuously-true-when-empty marker (not shown by default)
  // Fused form when body is leaf with itemRef subject.
  // -------------------------------------------------------------------------
  {
    id: "quantifier/every",
    specSection: "### Array macros",
    contextType: "{ scores: readonly number[] }",
    body: "ctx.scores.every((s) => s >= 0)",
    // quantifier.every fused: "every item in `scores` is at least `0`"
    expectedOutline: ["every item in `scores` is at least `0`"],
  },

  // -------------------------------------------------------------------------
  // ## 20.3 Member access and structures — quantifier keys.some
  // Registry: quantifier.keys.some → "at least one field name in ⟨L⟩ ⟨body⟩"
  // -------------------------------------------------------------------------
  {
    id: "quantifier/keys-some",
    specSection: "## 20.3 Member access and structures",
    contextType: "{ perms: Record<string, boolean> }",
    body: 'Object.keys(ctx.perms).some((k) => k === "write")',
    // quantifier.keys.some fused: "at least one field name in `perms` is `"write"`"
    expectedOutline: ['at least one field name in `perms` is `"write"`'],
  },

  // -------------------------------------------------------------------------
  // ## 20.2 Operators — connective allOf (&&)
  // Registry: allOf → header "all of these hold:" + children
  // -------------------------------------------------------------------------
  {
    id: "connective/allOf",
    specSection: "## 20.2 Operators",
    contextType: "{ role: string; age: number }",
    body: 'ctx.role === "admin" && ctx.age >= 18',
    // allOf header + 2 leaf children
    expectedOutline: [
      // allOf header (emphasis run "all" + text " of these hold:")
      "all of these hold:",
      // child 0: comparison.eq
      '  `role` is `"admin"`',
      // child 1: comparison.ge
      "  `age` is at least `18`",
    ],
  },

  // -------------------------------------------------------------------------
  // ## 20.2 Operators — connective anyOf (||)
  // Registry: anyOf → header "any of these hold:" + children
  // -------------------------------------------------------------------------
  {
    id: "connective/anyOf",
    specSection: "## 20.2 Operators",
    contextType: "{ role: string; isOwner: boolean }",
    body: 'ctx.role === "admin" || ctx.isOwner',
    // anyOf header + 2 leaf children
    expectedOutline: ["any of these hold:", '  `role` is `"admin"`', "  `isOwner` is true"],
  },

  // -------------------------------------------------------------------------
  // ## 20.2 Operators — connective not-over-compound (!allOf/anyOf)
  // Registry: not (compound child) → header "it is not the case that:" + child
  // -------------------------------------------------------------------------
  {
    id: "connective/not-compound",
    specSection: "## 20.2 Operators",
    contextType: "{ role: string; flag: boolean }",
    body: '!(ctx.role === "admin" && ctx.flag)',
    // not → header + allOf sub-outline
    expectedOutline: [
      "it is not the case that:",
      "  all of these hold:",
      '    `role` is `"admin"`',
      "    `flag` is true",
    ],
  },

  // -------------------------------------------------------------------------
  // ## 20.2 Operators — ternary ifThenElse
  // Registry: ifThenElse → "If ⟨condition⟩:" + whenTrue + "otherwise:" + whenFalse
  // Leaf condition: inline in "If" block
  // -------------------------------------------------------------------------
  {
    id: "connective/ifThenElse",
    specSection: "## 20.2 Operators",
    contextType: "{ path: string; role: string }",
    body: 'ctx.path === "/public" ? true : ctx.role === "admin"',
    // ifThenElse with leaf condition → "If `path` is `"/public"`:" + true + "otherwise:" + leaf
    // The "true" branch is a booleanField where `true` is a literal boolean field...
    // Actually: `true` is a literal boolean → it will be an opaque clause
    // (no booleanField template for literal `true` — that's not a context field).
    // The walker hits `true` → opaque with source "true" and reason "unrecognized-construct".
    // So: If `path` is `"/public"`: + opaque("true") + otherwise: + comparison.eq
    expectedOutline: [
      'If `path` is `"/public"`:',
      "  an advanced condition (`true`)",
      "otherwise:",
      '  `role` is `"admin"`',
    ],
  },

  // -------------------------------------------------------------------------
  // ### Block-body const-decl chain — whereBinding (const chain)
  // Registry: whereBinding → body blocks + "where `name` means ⟨value⟩"
  // -------------------------------------------------------------------------
  {
    id: "whereBinding/const-chain",
    specSection: "### Block-body const-decl chain",
    contextType: "{ user: { role: string } }",
    body: '{ const role = ctx.user.role; return role === "admin"; }',
    // whereBinding: body first ("role is "admin""), then "where `role` means `user.role`"
    expectedOutline: ['`role` is `"admin"`', "where `role` means `user.role`"],
  },

  // -------------------------------------------------------------------------
  // ### IIFE → `cel.bind` lift — whereBinding (IIFE)
  // Registry: whereBinding → body + "where `name` means ⟨value⟩"
  // -------------------------------------------------------------------------
  {
    id: "whereBinding/iife",
    specSection: "### IIFE → `cel.bind` lift",
    contextType: "{ user: { role: string } }",
    body: '((role) => role === "admin")(ctx.user.role)',
    // whereBinding IIFE: body first, then binding definition
    expectedOutline: ['`role` is `"admin"`', "where `role` means `user.role`"],
  },

  // -------------------------------------------------------------------------
  // #### Object destructuring — whereBinding with default (FallbackPhrase)
  // Registry: whereBinding → body + "where `name` means ⟨value⟩ (or ⟨fallback⟩ if not set)"
  // -------------------------------------------------------------------------
  {
    id: "whereBinding/destructure-default",
    specSection: "#### Object destructuring",
    contextType: "{ config: { timeout: number } }",
    body: "{ const { timeout = 30 } = ctx.config; return timeout >= 10; }",
    // whereBinding: body first, then "where `timeout` means `config.timeout` (or `30` if not set)"
    expectedOutline: [
      "`timeout` is at least `10`",
      "where `timeout` means `config.timeout` (or `30` if not set)",
    ],
  },

  // -------------------------------------------------------------------------
  // ### Nullish coalescing — fallback phrase (??)
  // Registry: fallback phrase → "⟨primary⟩ (or ⟨fallback⟩ if not set)"
  // Used inside a comparison clause.
  // -------------------------------------------------------------------------
  {
    id: "nullish/fallback",
    specSection: "### Nullish coalescing",
    contextType: "{ role: string | null }",
    body: '(ctx.role ?? "guest") === "admin"',
    // comparison.eq with left=FallbackPhrase: "`role` (or `"guest"` if not set) is `"admin"`"
    expectedOutline: ['`role` (or `"guest"` if not set) is `"admin"`'],
  },

  // -------------------------------------------------------------------------
  // ### Optional chain seam fusion — fallback phrase (a?.b ?? d)
  // Registry: fallback phrase (seam fusion) → "⟨path⟩ (or ⟨fallback⟩ if not set)"
  // Used inside a comparison clause.
  // -------------------------------------------------------------------------
  {
    id: "nullish/seam-fusion",
    specSection: "### Optional chain seam fusion",
    contextType: "{ user: { role: string } | null }",
    body: '(ctx.user?.role ?? "guest") === "admin"',
    // comparison.eq with left=FallbackPhrase (seam fusion): "⟨path/code⟩ (or `"guest"` if not set) is `"admin"`"
    expectedOutline: ['`user.role` (or `"guest"` if not set) is `"admin"`'],
  },
];
