/**
 * EXPLAIN map — human-readable explanations for each chip token kind.
 *
 * Ported from `~/Downloads/Formula editor/editor.jsx` (the `EXPLAIN` object,
 * lines ~20–62), adapted to the typed `RenderTokenKind` discriminant from
 * `@mike-north/celscript-chip-ast`.
 *
 * The map stays in `apps/demo/components/formula-bar/` — it is intentionally
 * a UI-layer concern. The `chip-ast` package remains UI-agnostic.
 *
 * Design notes:
 * - The `arrayMacro` kind has a per-name sub-map keyed by `macroName`
 *   (the `name` field on the MacroNode). Falls back to the base "array macro"
 *   entry when the name is not recognised.
 * - The `op` kind has a per-opKind sub-map. Falls back to the base
 *   "operator" entry.
 * - `localBinding` is handled separately from `binding`: bindings are
 *   destructured ctx keys; localBindings are pattern-introduced locals.
 *   Both render as `kind: "binding"` tokens (the chip visuals are
 *   identical), but `flattenForRender` sets `tok.isLocal: true` on the
 *   localBinding case. Callers pass `isLocalBinding: tok.isLocal === true`
 *   in `DescribeOptions` and `describeToken` routes to the
 *   `localBinding` EXPLAIN entry. See `useTooltip().show` in `tooltip.tsx`
 *   and `Inspector`'s `info` memo in `inspector.tsx`.
 */

import type { RenderTokenKind } from "@mike-north/celscript-chip-ast";

// ---------------------------------------------------------------------------
// Explanation shape
// ---------------------------------------------------------------------------

/** A human-readable explanation entry for one chip kind. */
export interface Explanation {
  /** Short machine-style category label (used in the tooltip header). */
  readonly kind: string;
  /** Concise human-friendly title (used in the tooltip mono area). */
  readonly title: string;
  /** Full explanation body shown in the tooltip. */
  readonly body: string;
  /** Optional CEL lowering hint shown as "Lowers to …". */
  readonly cel?: string;
}

// ---------------------------------------------------------------------------
// Base map: RenderTokenKind → Explanation
// ---------------------------------------------------------------------------

/**
 * The primary EXPLAIN map. Keys are `RenderTokenKind` values (plus the
 * special `"localBinding"` override that isn't a `RenderTokenKind` but that
 * `describeToken` injects when it knows the underlying node is a local).
 */
const EXPLAIN_BASE: Record<string, Explanation | null> = {
  ctx: {
    kind: "context parameter",
    title: "ctx",
    body: "The runtime-provided context object. Fields are typed at compile time; unknown paths fail validation.",
  },
  binding: {
    kind: "destructured binding",
    title: "binding",
    body: "Local binding destructured from `ctx` at the top of the expression. Equivalent to writing the full `ctx.<name>` path.",
  },
  /**
   * "localBinding" is not a RenderTokenKind — `flattenForRender` renders
   * LocalBindingNode as `kind: "binding"`. This key is looked up by
   * `describeToken` when the caller explicitly signals a local binding.
   */
  localBinding: {
    kind: "local binding",
    title: "local",
    body: "Local binding introduced by a destructuring pattern or loop variable. Does NOT map to `ctx.<name>` — CEL sees the bare identifier.",
  },
  ident: {
    kind: "identifier",
    title: "identifier",
    body: "Resolves to a value in scope — a const declared earlier in the body, a parameter, or a helper import.",
  },
  memberSeg: {
    kind: "member access",
    title: "field",
    body: "Reads a typed field on the value to the left. Lowered to CEL member access.",
  },
  indexSeg: {
    kind: "index access",
    title: "[index]",
    body: "Reads the element at the given index. Lowered to CEL list subscript.",
  },
  param: {
    kind: "binding",
    title: "parameter",
    body: "A name bound by the surrounding arrow function.",
  },
  string: {
    kind: "literal",
    title: "string",
    body: "Constant string. Lowered verbatim to CEL.",
  },
  number: {
    kind: "literal",
    title: "number",
    body: "Constant number — CEL int if integral, else double.",
  },
  bool: {
    kind: "literal",
    title: "boolean",
    body: "Constant boolean.",
  },
  null: {
    kind: "literal",
    title: "null",
    body: "The absent value. Compatible with optional chains and nullish fallback.",
  },
  template: {
    kind: "literal",
    title: "template",
    body: "No-interpolation template literal. Lowered as a constant string to CEL.",
  },
  method: {
    kind: "method call",
    title: "method",
    body: "Invokes a method on the receiver. Resolved against the receiver's declared type.",
  },
  arrayMacro: {
    kind: "array macro",
    title: "array macro",
    body: "Inlined at compile time into a CEL array comprehension.",
  },
  builtin: {
    kind: "builtin call",
    title: "builtin",
    body: "A built-in function: a branded-type constructor, a type coercion, or a Math helper.",
  },
  arrow: {
    kind: "function",
    title: "=>",
    body: "Arrow function. The body becomes the predicate of the enclosing macro.",
  },
  op: {
    kind: "operator",
    title: "operator",
    body: "Combines two values.",
  },
  unary: {
    kind: "unary operator",
    title: "unary",
    body: "Applies a prefix operator to the following value.",
  },
  paren: {
    kind: "grouping",
    title: "( )",
    body: "Parentheses bind tighter than the operators around them.",
  },
  keyword: {
    kind: "keyword",
    title: "keyword",
    body: "A TypeScript keyword (const, return, for, etc.) that structures the expression body.",
  },
  placeholder: {
    kind: "collapsed construct",
    title: "[Tier 3]",
    body: "A multi-step construct (switch, for-of, etc.) not yet rendered as chips. Switch to Monaco view to edit.",
  },
  error: {
    kind: "error",
    title: "unknown token",
    body: "This token does not resolve to a supported expression.",
  },
  // Punctuation has no tooltip — returning null suppresses the tooltip.
  punct: null,
};

// ---------------------------------------------------------------------------
// Per-macroName overrides for arrayMacro chips
// ---------------------------------------------------------------------------

/**
 * Per-macro-name explanations. Keyed by the `MacroNode.name` (i.e. the
 * method name after the `.`). Falls back to `EXPLAIN_BASE.arrayMacro`.
 */
const EXPLAIN_MACRO: Record<string, Explanation> = {
  some: {
    kind: "array macro",
    title: ".some",
    body: "Existential — returns true if the predicate holds for at least one element.",
    cel: "array.exists(x, predicate)",
  },
  every: {
    kind: "array macro",
    title: ".every",
    body: "Universal — true if every element satisfies the predicate.",
    cel: "array.all(x, predicate)",
  },
  map: {
    kind: "array macro",
    title: ".map",
    body: "Transforms each element with the predicate.",
    cel: "array.map(x, expr)",
  },
  filter: {
    kind: "array macro",
    title: ".filter",
    body: "Keeps elements where the predicate is true.",
    cel: "array.filter(x, predicate)",
  },
  includes: {
    kind: "array macro",
    title: ".includes",
    body: "Membership check.",
    cel: "value in array",
  },
  exists: {
    kind: "array macro",
    title: ".exists",
    body: "Existential comprehension (CEL native) — true if at least one element satisfies the predicate.",
    cel: "array.exists(x, predicate)",
  },
  all: {
    kind: "array macro",
    title: ".all",
    body: "Universal comprehension (CEL native) — true if every element satisfies the predicate.",
    cel: "array.all(x, predicate)",
  },
  exists_one: {
    kind: "array macro",
    title: ".exists_one",
    body: "Unique-existence comprehension — true if exactly one element satisfies the predicate.",
    cel: "array.exists_one(x, predicate)",
  },
};

// ---------------------------------------------------------------------------
// Per-opKind overrides for op chips
// ---------------------------------------------------------------------------

/**
 * Per-`opKind` overrides for `op` tokens. Falls back to `EXPLAIN_BASE.op`.
 *
 * `opKind` matches the string produced by `opExplainKey` in `flatten.ts`:
 * "nullish" | "logical" | "equality" | "operator" | "ternary" | "assign".
 * The raw operator text is also used for direct-match lookup.
 */
const EXPLAIN_OP: Record<string, Explanation> = {
  nullish: {
    kind: "operator",
    title: "??",
    body: "Nullish coalescing — returns the right when the left is null or undefined.",
    cel: "left != null ? left : right",
  },
  logical: {
    kind: "operator",
    title: "logical",
    body: "Short-circuits left-to-right at runtime. `&&` requires both true; `||` returns the first truthy value.",
  },
  equality: {
    kind: "operator",
    title: "===",
    body: "Strict equality. No coercion. Lowers to CEL `==`.",
  },
  "!==": {
    kind: "operator",
    title: "!==",
    body: "Strict inequality. No coercion. Lowers to CEL `!=`.",
  },
  ternary: {
    kind: "operator",
    title: "? :",
    body: "Ternary conditional. Lowers to CEL `condition ? true_value : false_value`.",
  },
  assign: {
    kind: "operator",
    title: "=",
    body: "Assignment in a `const` declaration. Not an expression-level operator.",
  },
  operator: {
    kind: "operator",
    title: "operator",
    body: "Arithmetic or bitwise operator. Combines two values.",
  },
};

// ---------------------------------------------------------------------------
// Lookup function
// ---------------------------------------------------------------------------

/**
 * Options for `describeToken`.
 *
 * - `macroName`: the `MacroNode.name` (e.g. `"some"`, `"every"`) — drives
 *   the per-macro override for `arrayMacro` tokens.
 * - `opKind`: the `opKind` field from the RenderToken — drives the per-op
 *   override for `op` tokens.
 * - `isLocalBinding`: when true and `kind === "binding"`, the binding is a
 *   pattern-local (not a ctx destructure).
 */
export interface DescribeOptions {
  readonly macroName?: string;
  readonly opKind?: string;
  readonly isLocalBinding?: boolean;
}

/**
 * Return the EXPLAIN entry for a given render-token kind.
 *
 * Returns `null` for kinds that deliberately have no tooltip (e.g. `punct`).
 *
 * The `options` object carries per-instance refinements (macro name, op kind,
 * local binding flag) so the shared base map stays small.
 */
export function describeToken(
  kind: RenderTokenKind | "localBinding",
  options: DescribeOptions = {},
): Explanation | null {
  // Local binding override — same render kind as "binding" but different semantics.
  if (kind === "binding" && options.isLocalBinding === true) {
    return EXPLAIN_BASE.localBinding ?? null;
  }

  // Per-macro-name lookup for arrayMacro chips.
  if (kind === "arrayMacro") {
    const name = options.macroName;
    if (name !== undefined) {
      return EXPLAIN_MACRO[name] ?? EXPLAIN_BASE.arrayMacro ?? null;
    }
    return EXPLAIN_BASE.arrayMacro ?? null;
  }

  // Per-opKind lookup for op chips.
  if (kind === "op" && options.opKind !== undefined) {
    return EXPLAIN_OP[options.opKind] ?? EXPLAIN_BASE.op ?? null;
  }

  return EXPLAIN_BASE[kind] ?? null;
}

/**
 * Returns all `RenderTokenKind` values that are present in the EXPLAIN map
 * (i.e. have at least a `null` entry — intentional suppression of tooltip).
 * Used by the exhaustiveness test in `explain.test.ts`.
 */
export function explainedKinds(): ReadonlySet<string> {
  return new Set(Object.keys(EXPLAIN_BASE));
}
