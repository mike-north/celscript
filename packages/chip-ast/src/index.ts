/**
 * Public API of `@mike-north/celscript-chip-ast`.
 *
 * The contract here is consumed by five downstream PRs (chip-bridge,
 * chip-renderer, ts-to-chip, chip-to-ts, demo wiring). Adding or removing
 * exports is a breaking change.
 *
 * Per the campaign plan, the surface is intentionally narrow:
 *
 * - **types** — every `ChipNode` member, the `RenderToken` shape, and the
 *   `TsRange` / `NodeBase` building blocks. Re-exported from `./types.js`
 *   and `./flatten.js`.
 * - **`computeIds`** — assigns stable path-derived ids in pre-order.
 * - **`flattenForRender`** — produces the linear render-token stream.
 * - **`lowerToCelPreview`** — display-only CEL preview (NOT the source of
 *   truth — the compiler owns the real lowering).
 * - **`sampleAst` / `sampleAltAst`** — hand-authored chip-ASTs PR 2 renders
 *   before PR 4 wires the real compiler.
 *
 * Anything not on this list (e.g. internal id helpers, the per-kind
 * emit functions) lives in submodules but is NOT re-exported.
 */

// Public type surface
export type {
  ArrPatNode,
  ArrayNode,
  ArrowNode,
  BinaryOperator,
  BindingNode,
  BinopNode,
  BlockNode,
  BoolNode,
  BuiltinCallNode,
  BuiltinFlavor,
  CallNode,
  ChipNode,
  ConstBindingPattern,
  ConstNode,
  CtxNode,
  ForInNode,
  ForOfNode,
  IdentNode,
  IifeNode,
  IndexSegment,
  MacroNode,
  MemberSegment,
  MethodNode,
  NodeBase,
  NullNode,
  NumberNode,
  ObjPatNode,
  ObjPatPropNode,
  ObjPropNode,
  ObjectNode,
  ParamNode,
  ParenNode,
  PathNode,
  PathSegment,
  ReturnNode,
  StringNode,
  SwitchCase,
  SwitchNode,
  TemplateNode,
  TernaryNode,
  Tier3Marker,
  TsRange,
  TypeofNarrowNode,
  UnaryNode,
  UnaryOperator,
  UnknownNode,
} from "./types.js";

export type {
  ParenOwner,
  ParenSide,
  RenderToken,
  RenderTokenKind,
  TokenRole,
} from "./flatten.js";

// Public function surface
export { computeIds } from "./ids.js";
export { flattenForRender } from "./flatten.js";
export { lowerToCelPreview } from "./lower-preview.js";
export { tsToChipAst } from "./ts-to-chip.js";

// Sample data (used by PR 2 for the first chip-render slice)
export { sampleAst, sampleAltAst } from "./samples.js";
