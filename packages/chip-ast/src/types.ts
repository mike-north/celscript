/**
 * Chip-AST node taxonomy.
 *
 * The Formula Editor renders an expression as a strip of "chips" — one per
 * meaningful authoring unit. Internally each chip is backed by a node in a
 * discriminated union (`ChipNode`). The taxonomy is curated so that:
 *
 * 1. Each chip kind has a single, obvious rendering shape (leaf token,
 *    fused callee+paren, structural group, etc.).
 * 2. Every TypeScript construct in the celscript subset maps cleanly to one
 *    kind, or — as a deliberate escape hatch — to `UnknownNode` carrying
 *    a verbatim TS slice that round-trips byte-identically.
 * 3. Tier 1 nodes ship in PRs 1–4; Tier 3 nodes carry a `tier: 3` flag so
 *    the renderer can present them as collapsed placeholders until proper
 *    chip rendering ships.
 *
 * This module has zero runtime — only types and the small helpers required
 * to build/walk them. It is consumed by:
 *   - `tsToChipAst` (PR 4): parses real TS bodies into `ChipNode`s.
 *   - `flattenForRender` (this package): produces the linear token sequence
 *     the renderer paints.
 *   - `lowerToCelPreview` (this package): display-only CEL preview used
 *     in tooltips.
 *   - `chipAstToTs` (PR 7): synthesises a TS AST and pretty-prints it.
 *   - `@mike-north/celscript-chip-bridge` (PR 5): joins chip-AST ranges to the
 *     compiler's source map.
 *
 * The public contract (the exact set of node kinds and their field shapes)
 * is consumed by five downstream PRs. Adding or renaming a kind here is a
 * breaking change.
 */

// ---------------------------------------------------------------------------
// Source ranges
// ---------------------------------------------------------------------------

/**
 * A half-open character range `[start, end)` in the originating TypeScript
 * source text. Offsets are absolute file offsets, matching what the
 * TypeScript compiler reports (`ts.Node.pos` / `ts.Node.end` — but with
 * `pos` advanced past trivia, so the range starts at the first real
 * character of the node).
 */
export interface TsRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Fields shared by every chip-AST node.
 *
 * - `id` is path-derived (see `ids.ts`) and stable across edits that do
 *   not restructure the tree above the node. Doubles as the React `key`.
 * - `range` points back at the originating TS span (for sourcemap-driven
 *   cross-highlighting in PR 5).
 */
export interface NodeBase {
  readonly id: string;
  readonly range: TsRange;
}

// ---------------------------------------------------------------------------
// Tier 1 — leaves
// ---------------------------------------------------------------------------

/**
 * The implicit `ctx` parameter chip. The compiler destructures the top-level
 * keys of `Context` into bare names, but the canonical reference is still
 * `ctx`, so this kind exists for any node that survives the destructure
 * collapse with `ctx` as its root.
 */
export interface CtxNode extends NodeBase {
  readonly kind: "ctx";
}

/**
 * A free identifier reference — anything that resolves to a binding the
 * checker recognises but that isn't `ctx`, a destructured context key, or
 * a known macro/builtin. Examples: a const declared earlier in the same
 * function body, or a name from `examples/in-scope-lib`.
 */
export interface IdentNode extends NodeBase {
  readonly kind: "ident";
  readonly text: string;
}

/**
 * A top-level destructured `Context` key (`const { user, req } = ctx;`).
 * Authors see these as bare names in the editor; the chip view labels them
 * `user` / `req` but tags them as `binding` so the inspector can show the
 * "this is a destructured ctx key" explanation.
 */
export interface BindingNode extends NodeBase {
  readonly kind: "binding";
  readonly text: string;
}

/**
 * An arrow-function parameter name. Used inside macro callbacks
 * (`roles.some((r) => …)`) where the parameter is bound by the chip
 * itself rather than by the surrounding scope.
 */
export interface ParamNode extends NodeBase {
  readonly kind: "param";
  readonly text: string;
}

/**
 * A locally-bound name introduced by a destructuring pattern (the elements
 * of `const [a, b] = arr;`) or a `for-of`/`for-in` loop variable.
 *
 * Distinct from `BindingNode` because the lowering rules differ:
 *
 * - `BindingNode` represents a top-level destructured Context key and
 *   lowers to `ctx.<name>` — the synthesizer's destructure is a sugar over
 *   the canonical `ctx.<key>` access.
 * - `LocalBindingNode` represents a fresh local name introduced by a
 *   pattern. It has no `ctx.` prefix; CEL sees the bare identifier.
 *
 * Visually the two are indistinguishable in the chip strip (same color,
 * same shape) — but the inspector and the CEL preview both depend on
 * knowing which is which.
 */
export interface LocalBindingNode extends NodeBase {
  readonly kind: "localBinding";
  readonly text: string;
}

/** A string literal. `value` is the unescaped content. */
export interface StringNode extends NodeBase {
  readonly kind: "string";
  readonly value: string;
}

/**
 * A numeric literal.
 *
 * `value` is the parsed number for evaluation/preview purposes; `raw` is
 * the original textual representation (preserves `0xFF` vs `255`, trailing
 * zeros, exponent form) so PR 7's round-trip can re-emit the source form.
 */
export interface NumberNode extends NodeBase {
  readonly kind: "number";
  readonly value: number;
  readonly raw: string;
}

/** A boolean literal. */
export interface BoolNode extends NodeBase {
  readonly kind: "bool";
  readonly value: boolean;
}

/** A `null` literal. */
export interface NullNode extends NodeBase {
  readonly kind: "null";
}

/**
 * A template literal with no interpolations. The celscript subset only
 * supports no-interpolation templates (interpolations would lower to CEL
 * `+` chains, which we leave to authors to spell explicitly).
 */
export interface TemplateNode extends NodeBase {
  readonly kind: "template";
  readonly value: string;
}

// ---------------------------------------------------------------------------
// Tier 1 — path segments and member access
// ---------------------------------------------------------------------------

/**
 * A `.x` member segment, possibly with optional chaining (`?.x`). Lives
 * inside a `PathNode`'s `segments` list.
 */
export interface MemberSegment {
  readonly id: string;
  readonly kind: "memberSeg";
  readonly text: string;
  readonly optional: boolean;
  readonly range: TsRange;
}

/**
 * A `[e]` element-access segment, possibly with optional chaining
 * (`?.[e]`). Lives inside a `PathNode`'s `segments` list.
 */
export interface IndexSegment {
  readonly id: string;
  readonly kind: "indexSeg";
  readonly index: ChipNode;
  readonly optional: boolean;
  readonly range: TsRange;
}

export type PathSegment = MemberSegment | IndexSegment;

/**
 * A flattened access chain: `root.<segment>.<segment>?.<segment>[idx]…`.
 *
 * TypeScript represents `a.b.c[i]` as a left-leaning tree of
 * `PropertyAccessExpression` / `ElementAccessExpression` nodes. The chip
 * view collapses those into a single `PathNode` so the renderer can paint
 * the chain as a contiguous strip of segment chips. The path collapser
 * (in PR 4) walks bottom-up, collecting segments until it hits a non-member
 * root.
 */
export interface PathNode extends NodeBase {
  readonly kind: "path";
  readonly root: ChipNode;
  readonly segments: readonly PathSegment[];
}

// ---------------------------------------------------------------------------
// Tier 1 — composite expressions
// ---------------------------------------------------------------------------

/**
 * The set of binary operators recognised in chip form. Anything outside
 * this set produces an `UnknownNode` so the renderer can show a placeholder.
 *
 * - Arithmetic: `+ - * / %`
 * - Comparison: `< <= > >= === !==`
 * - Logical: `&& || ??`
 * - Bitwise: `& | ^ << >> >>>`
 *
 * Loose equality (`==` / `!=`) is deliberately NOT in this set — celscript
 * rejects it (CEL002). The compiler produces a diagnostic; if the chip
 * layer encounters one it falls through to `unknown`.
 */
export type BinaryOperator =
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "<"
  | "<="
  | ">"
  | ">="
  | "==="
  | "!=="
  | "&&"
  | "||"
  | "??"
  | "&"
  | "|"
  | "^"
  | "<<"
  | ">>"
  | ">>>";

export interface BinopNode extends NodeBase {
  readonly kind: "binop";
  readonly op: BinaryOperator;
  readonly left: ChipNode;
  readonly right: ChipNode;
}

/**
 * The set of unary operators recognised in chip form: `! + - ~ typeof`.
 *
 * `typeof` is included here because the celscript narrowing form
 * (`typeof x === "string"`) starts with a `typeof` unary; PR 4 may lift
 * the surrounding equality into a `TypeofNarrowNode` (Tier 3) when the
 * shape matches, but the leaf chip is still a unary.
 */
export type UnaryOperator = "!" | "+" | "-" | "~" | "typeof";

export interface UnaryNode extends NodeBase {
  readonly kind: "unary";
  readonly op: UnaryOperator;
  readonly argument: ChipNode;
}

/** A ternary `cond ? then : else`. */
export interface TernaryNode extends NodeBase {
  readonly kind: "ternary";
  readonly test: ChipNode;
  readonly consequent: ChipNode;
  readonly alternate: ChipNode;
}

/**
 * A parenthesised sub-expression. The `groupId` chains through every chip
 * inside the parens so hover highlights the matching pair; it is shared
 * with the open/close paren tokens emitted by `flattenForRender`.
 */
export interface ParenNode extends NodeBase {
  readonly kind: "paren";
  readonly groupId: string;
  readonly child: ChipNode;
}

/**
 * An arrow function used as a macro callback (`(r) => r.flagged`).
 *
 * Arrows show up in chip view only inside macro/method positions —
 * top-level arrows in the same authoring surface are handled by the
 * compiler's zone-detection layer.
 */
export interface ArrowNode extends NodeBase {
  readonly kind: "arrow";
  readonly groupId: string;
  readonly params: readonly ParamNode[];
  readonly body: ChipNode;
}

// ---------------------------------------------------------------------------
// Tier 1 — calls
// ---------------------------------------------------------------------------

/**
 * A free-function call `f(args)` where `f` is not a method receiver.
 *
 * `isCelFn` is set when the callee resolves to a `celFn(...)`-tagged
 * import — the chip view styles those differently (purple "CEL-only"
 * affordance).
 */
export interface CallNode extends NodeBase {
  readonly kind: "call";
  readonly groupId: string;
  readonly callee: ChipNode;
  readonly args: readonly ChipNode[];
  readonly isCelFn?: boolean;
}

/**
 * A method call `receiver.name(args)` whose CEL lowering is a method call
 * with the same receiver shape. Excludes macro callbacks (those use
 * `MacroNode`) — anything with a required arrow callback is a `macro`.
 */
export interface MethodNode extends NodeBase {
  readonly kind: "method";
  readonly groupId: string;
  readonly receiver: ChipNode;
  readonly name: string;
  readonly optional: boolean;
  readonly args: readonly ChipNode[];
}

/**
 * A macro call: a method that takes an arrow-function callback whose body
 * runs once per element. Examples: `.some`, `.every`, `.filter`, `.map`,
 * `.exists`, `.all`, `.exists_one`. Distinguished from a regular method
 * because the callback is part of the chip's surface (the chip renders
 * `receiver.macro((p) => body)` as one fused unit with the arrow embedded).
 */
export interface MacroNode extends NodeBase {
  readonly kind: "macro";
  readonly groupId: string;
  readonly receiver: ChipNode;
  readonly name: string;
  readonly callback: ArrowNode;
}

/**
 * The flavor of a built-in call — drives chip styling and the CEL preview.
 *
 * - `brand`: `timestamp("…")`, `duration("…")`, `bytes("…")` — branded-type
 *   constructors that lower to a CEL cast.
 * - `cast`: `String(x)`, `Number(x)`, `Boolean(x)`, `Int(x)` — type coercions.
 * - `math`: `Math.X(args)` — `Math.abs`, `Math.floor`, etc.
 */
export type BuiltinFlavor = "brand" | "cast" | "math";

/**
 * A built-in call: `Math.X(...)`, `String(...)`, `Number(...)`,
 * `timestamp(...)`, `duration(...)`, `bytes(...)`, etc. Collapsed into one
 * chip kind so the renderer treats them uniformly.
 */
export interface BuiltinCallNode extends NodeBase {
  readonly kind: "builtinCall";
  readonly groupId: string;
  readonly flavor: BuiltinFlavor;
  /** Display name as the author wrote it (`Math.abs`, `timestamp`). */
  readonly name: string;
  readonly args: readonly ChipNode[];
}

// ---------------------------------------------------------------------------
// Tier 1 — array / object literals
// ---------------------------------------------------------------------------

/** An array literal. */
export interface ArrayNode extends NodeBase {
  readonly kind: "array";
  readonly groupId: string;
  readonly elements: readonly ChipNode[];
}

/**
 * One property inside an object literal. `key` is the textual key (always a
 * string at the CEL layer — celscript only supports string-keyed objects).
 * `computed` is true when the source spelled the key as `[expr]`.
 */
export interface ObjPropNode extends NodeBase {
  readonly kind: "objProp";
  readonly key: string;
  readonly computed: boolean;
  readonly value: ChipNode;
}

/** An object literal. */
export interface ObjectNode extends NodeBase {
  readonly kind: "object";
  readonly groupId: string;
  readonly properties: readonly ObjPropNode[];
}

// ---------------------------------------------------------------------------
// Tier 1 — function-body statements
// ---------------------------------------------------------------------------

/** Pattern element inside an object-destructuring pattern. */
export interface ObjPatPropNode extends NodeBase {
  readonly kind: "objPatProp";
  readonly key: string;
  /** When the binding renames the key, the local name; else the key itself. */
  readonly alias: string | undefined;
}

/** An object-destructuring pattern: `const { a, b: c } = expr;`. */
export interface ObjPatNode extends NodeBase {
  readonly kind: "objPat";
  readonly properties: readonly ObjPatPropNode[];
}

/**
 * An array-destructuring pattern: `const [a, b] = expr;`.
 *
 * Elements are `LocalBindingNode` for normal bindings or `null` for holes
 * (`const [a, , c] = arr;` has `[localBinding, null, localBinding]`). The
 * `null` sentinel preserves positional alignment so a hole at index 1
 * does not shift later elements' positions.
 */
export interface ArrPatNode extends NodeBase {
  readonly kind: "arrPat";
  readonly elements: readonly (LocalBindingNode | null)[];
}

/** Pattern position in a `const` declaration. */
export type ConstBindingPattern = BindingNode | ObjPatNode | ArrPatNode;

/**
 * A `const` declaration inside a function body.
 *
 * `name` is the textual key used by the block decl table (so reordering
 * adjacent decls doesn't invalidate selection — see `ids.ts`). When the
 * binding is a destructuring pattern the name is `pattern[i]` for the
 * i-th pattern in the same block.
 */
export interface ConstNode extends NodeBase {
  readonly kind: "const";
  readonly name: string;
  readonly binding: ConstBindingPattern;
  readonly initializer: ChipNode;
}

/** A `return` statement inside a function body. */
export interface ReturnNode extends NodeBase {
  readonly kind: "return";
  readonly argument: ChipNode | undefined;
}

/**
 * A function-body block: an ordered list of statements (currently `const`
 * decls and a terminal `return`, or one of the Tier 3 control-flow nodes).
 */
export interface BlockNode extends NodeBase {
  readonly kind: "block";
  readonly statements: readonly ChipNode[];
}

// ---------------------------------------------------------------------------
// Tier 3 — collapsed placeholders
// ---------------------------------------------------------------------------

/**
 * Tier 3 nodes carry this flag so the renderer can show a collapsed
 * `[multi-line construct: switch to Monaco]` chip until proper chip
 * rendering ships in a later PR. The literal `3` enables exhaustive
 * `tier`-discriminated handling on the renderer side.
 */
export interface Tier3Marker {
  readonly tier: 3;
}

/**
 * A `switch` statement. Tier 3 because the chip layout for the rule-chain
 * shape (each case → ternary arm) needs its own renderer pass.
 */
export interface SwitchCase {
  readonly id: string;
  readonly kind: "switchCase";
  /** `undefined` for the `default` arm. */
  readonly test: ChipNode | undefined;
  readonly consequent: readonly ChipNode[];
  readonly range: TsRange;
}

export interface SwitchNode extends NodeBase, Tier3Marker {
  readonly kind: "switch";
  readonly discriminant: ChipNode;
  readonly cases: readonly SwitchCase[];
}

/**
 * A `for (const x of iter) { body }` statement. The loop variable is a
 * fresh local (`LocalBindingNode`) — `BindingNode` would imply a
 * destructured Context key, which it isn't.
 */
export interface ForOfNode extends NodeBase, Tier3Marker {
  readonly kind: "forOf";
  readonly binding: LocalBindingNode;
  readonly iterable: ChipNode;
  readonly body: BlockNode;
}

/** A `for (const k in obj) { body }` statement. */
export interface ForInNode extends NodeBase, Tier3Marker {
  readonly kind: "forIn";
  readonly binding: LocalBindingNode;
  readonly object: ChipNode;
  readonly body: BlockNode;
}

/** An immediately-invoked arrow expression: `((a) => …)(arg)`. */
export interface IifeNode extends NodeBase, Tier3Marker {
  readonly kind: "iife";
  readonly groupId: string;
  readonly arrow: ArrowNode;
  readonly args: readonly ChipNode[];
}

/**
 * A `typeof x === "T"` narrowing form. Tier 3 because the lift to CEL
 * `type(x) == <celtype>` is best surfaced as a dedicated chip rather than
 * an ad-hoc binop chain.
 */
export interface TypeofNarrowNode extends NodeBase, Tier3Marker {
  readonly kind: "typeofNarrow";
  readonly operand: ChipNode;
  readonly typeName: string;
  /** `true` for `===`, `false` for `!==`. */
  readonly equal: boolean;
}

// ---------------------------------------------------------------------------
// Universal escape hatch
// ---------------------------------------------------------------------------

/**
 * Anything the chip layer can't (yet) parse. Carries the verbatim TS slice
 * so PR 7's `chipAstToTs` can stitch it back unchanged — this is the
 * invariant that lets us ship a partial chip vocabulary without breaking
 * round-trip.
 */
export interface UnknownNode extends NodeBase {
  readonly kind: "unknown";
  readonly source: string;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// The discriminated union
// ---------------------------------------------------------------------------

/**
 * Every chip-AST node. Exhaustive — adding a new construct means adding a
 * kind here AND handling it in every consumer (`flatten`, `lower-preview`,
 * `tsToChipAst` in PR 4, `chipAstToTs` in PR 7). The `assertNever` test in
 * `types.test.ts` ensures the compiler rejects partial coverage.
 */
export type ChipNode =
  // Tier 1 leaves
  | CtxNode
  | IdentNode
  | BindingNode
  | LocalBindingNode
  | ParamNode
  | StringNode
  | NumberNode
  | BoolNode
  | NullNode
  | TemplateNode
  // Tier 1 structural
  | PathNode
  | BinopNode
  | UnaryNode
  | TernaryNode
  | ParenNode
  | ArrowNode
  | CallNode
  | MethodNode
  | MacroNode
  | BuiltinCallNode
  | ArrayNode
  | ObjectNode
  | ObjPropNode
  | ObjPatNode
  | ObjPatPropNode
  | ArrPatNode
  | ConstNode
  | ReturnNode
  | BlockNode
  // Tier 3 placeholders
  | SwitchNode
  | ForOfNode
  | ForInNode
  | IifeNode
  | TypeofNarrowNode
  // Universal escape hatch
  | UnknownNode;

/**
 * Helper used at switch-statement defaults to force exhaustive handling at
 * compile time. Receives a value typed `never` — if a new `ChipNode` kind
 * is added without updating the switch, this argument is no longer `never`
 * and the call fails to typecheck.
 */
export function assertNever(value: never): never {
  throw new Error(
    `Non-exhaustive ChipNode handling: ${JSON.stringify(value)}`,
  );
}
