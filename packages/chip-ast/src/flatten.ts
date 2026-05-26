/**
 * Flatten a chip AST to a linear sequence of render tokens.
 *
 * The Formula Editor renderer paints tokens in order, left-to-right, with no
 * nested DOM structure for the AST itself — every nesting cue is expressed
 * via three token fields:
 *
 * - `depth`: nesting level (used for indentation in multi-line layouts).
 * - `groupIds`: the chain of enclosing structural groups (parens, calls,
 *   arrows). Hovering any chip with `groupId === G` highlights every other
 *   chip whose `groupIds` array contains `G`.
 * - `pairId`: cross-reference between matched open/close tokens (paren
 *   pairs, callee↔close-paren), so a hover on `)` highlights the matching
 *   `(` AND the callee chip in front of it.
 *
 * Ported from `~/Downloads/Formula editor/flatten.jsx`. Adapted to the
 * typed `ChipNode` taxonomy and extended with the new node kinds
 * (`unary`, `ternary`, `builtinCall`, `array`, `object`, statements, Tier 3
 * placeholders). The original's group-id chaining and callee+paren fusion
 * are preserved.
 *
 * This module has no React, no DOM, no global state. The output array is
 * a value the renderer reads with `.map()`.
 */

import {
  type ArrayNode,
  type ArrowNode,
  type BinaryOperator,
  type BinopNode,
  type BlockNode,
  type BuiltinCallNode,
  type CallNode,
  type ChipNode,
  type ConstNode,
  type ForInNode,
  type ForOfNode,
  type IifeNode,
  type MacroNode,
  type MethodNode,
  type ObjPatNode,
  type ObjectNode,
  type ParamNode,
  type ParenNode,
  type PathNode,
  type ReturnNode,
  type SwitchNode,
  type TernaryNode,
  type TypeofNarrowNode,
  type UnaryNode,
  assertNever,
} from "./types.js";

// ---------------------------------------------------------------------------
// Render-token surface
// ---------------------------------------------------------------------------

/**
 * The visual category of a render token. Drives chip styling in the
 * renderer; kept narrow so the CSS theme has a small, complete enum to
 * pattern-match against.
 *
 * Mostly follows the source `flatten.jsx`'s `kind` strings, with a few
 * additions:
 * - `unary` for the `!`/`-`/`typeof` prefix chips
 * - `keyword` for `const`, `return`, `for`, `switch`, etc.
 * - `placeholder` for Tier 3 collapsed nodes
 */
export type RenderTokenKind =
  | "ctx"
  | "ident"
  | "binding"
  | "param"
  | "string"
  | "number"
  | "bool"
  | "null"
  | "template"
  | "memberSeg"
  | "indexSeg"
  | "op"
  | "unary"
  | "paren"
  | "punct"
  | "method"
  | "arrayMacro"
  | "builtin"
  | "arrow"
  | "keyword"
  | "placeholder"
  | "error";

/** Which side of a paired token this is (`"open"` or `"close"`). */
export type ParenSide = "open" | "close";

/** The "owner" of a paren — drives which highlight class the paren picks up. */
export type ParenOwner =
  | "paren"
  | "call"
  | "method"
  | "macro"
  | "builtin"
  | "arrow"
  | "iife"
  | "array"
  | "object"
  | "index"
  | "ternary";

/** Marks a token as the callee chip in a call/method/macro/builtin. */
export type TokenRole = "callee";

/**
 * One token in the flattened render stream.
 *
 * Every field except `id`, `kind`, `text`, `depth`, `groupIds` is optional —
 * the renderer reads only the fields relevant to a given token kind. Read
 * `RenderToken` like a tagged union keyed by `kind`, but with structural
 * (not nominal) discrimination.
 */
export interface RenderToken {
  readonly id: string;
  readonly kind: RenderTokenKind;
  readonly text: string;
  readonly depth: number;
  /** Ancestor group chain — outermost first, innermost last. */
  readonly groupIds: readonly string[];
  /** When this token is itself a group's defining boundary (paren, callee). */
  readonly groupId?: string;
  /** Pair partner for matched tokens (open/close parens, callee/close). */
  readonly pairId?: string;
  /** Which side of the pair this token is on, when applicable. */
  readonly paren?: ParenSide;
  /** Owner kind for parens — drives styling. */
  readonly ownerKind?: ParenOwner;
  /** Role within a call (e.g. `"callee"`). */
  readonly role?: TokenRole;
  /** True for `?.x` / `?.[e]` / `?.(args)` segments. */
  readonly optional?: boolean;
  /** Connector text (e.g. `"."` or `"?."`) for member/method tokens. */
  readonly connector?: string;
  /** Operator spelling for `op` and `unary` tokens. */
  readonly opKind?: string;
  /** For string tokens — the raw unescaped value (drives tooltip display). */
  readonly value?: string;
  /** For builtin tokens — the flavor (`"brand" | "cast" | "math"`). */
  readonly flavor?: string;
  /** For unknown/error tokens — a human reason string. */
  readonly error?: string;
  /**
   * For `binding` tokens — true when the source AST node was a
   * `LocalBindingNode` (a pattern-local introduced by `const { … } = …`
   * or a `for (const x of …)` loop variable), as opposed to a
   * `BindingNode` (a top-level destructured Context key). Both kinds
   * paint identical chips, but the inspector and tooltip use this flag
   * to surface the right "destructured ctx key" vs. "pattern local"
   * explainer.
   */
  readonly isLocal?: boolean;
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

interface FlattenCtx {
  readonly depth: number;
  readonly groupIds: readonly string[];
  readonly out: RenderToken[];
}

/**
 * Flatten an AST to a render-token list.
 *
 * The renderer iterates the list once; nothing about the chip layout
 * requires a second pass. Layout decisions (line breaks, indentation) are
 * a function of `depth` + token sequence, both of which the renderer
 * already has after one walk.
 */
export function flattenForRender(node: ChipNode): RenderToken[] {
  const out: RenderToken[] = [];
  emit(node, { depth: 0, groupIds: [], out });
  return out;
}

function emit(node: ChipNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  switch (node.kind) {
    case "ctx":
      out.push({ id: node.id, kind: "ctx", text: "ctx", depth, groupIds });
      return;

    case "ident":
      out.push({ id: node.id, kind: "ident", text: node.text, depth, groupIds });
      return;

    case "localBinding":
      // Pattern-local bindings render with the same chip styling as
      // destructured-ctx bindings — authors don't visually distinguish
      // "ctx key" from "pattern local" while skimming the strip. The
      // semantic difference shows up only in the inspector tooltip and
      // in the CEL lowering preview (which omits the `ctx.` prefix).
      // The `isLocal: true` flag carries that semantic distinction onto
      // the render token so consumers can resolve it without walking
      // back to the source AST node.
      out.push({
        id: node.id,
        kind: "binding",
        text: node.text,
        depth,
        groupIds,
        isLocal: true,
      });
      return;

    case "binding":
      out.push({
        id: node.id,
        kind: "binding",
        text: node.text,
        depth,
        groupIds,
      });
      return;

    case "param":
      out.push({ id: node.id, kind: "param", text: node.text, depth, groupIds });
      return;

    case "string":
      out.push({
        id: node.id,
        kind: "string",
        text: JSON.stringify(node.value),
        depth,
        groupIds,
        value: node.value,
      });
      return;

    case "number":
      out.push({
        id: node.id,
        kind: "number",
        text: node.raw,
        depth,
        groupIds,
      });
      return;

    case "bool":
      out.push({
        id: node.id,
        kind: "bool",
        text: String(node.value),
        depth,
        groupIds,
      });
      return;

    case "null":
      out.push({ id: node.id, kind: "null", text: "null", depth, groupIds });
      return;

    case "template":
      out.push({
        id: node.id,
        kind: "template",
        text: "`" + node.value + "`",
        depth,
        groupIds,
        value: node.value,
      });
      return;

    case "path":
      emitPath(node, ctx);
      return;

    case "binop":
      emitBinop(node, ctx);
      return;

    case "unary":
      emitUnary(node, ctx);
      return;

    case "ternary":
      emitTernary(node, ctx);
      return;

    case "paren":
      emitParen(node, ctx);
      return;

    case "arrow":
      emitArrow(node, ctx);
      return;

    case "call":
      emitCall(node, ctx);
      return;

    case "method":
      emitMethod(node, ctx);
      return;

    case "macro":
      emitMacro(node, ctx);
      return;

    case "builtinCall":
      emitBuiltinCall(node, ctx);
      return;

    case "array":
      emitArray(node, ctx);
      return;

    case "object":
      emitObject(node, ctx);
      return;

    case "objProp":
      // objProp is normally entered via `emitObject`, but defensively
      // handle a bare prop in case a consumer flattens one directly.
      out.push({
        id: node.id + ":key",
        kind: "ident",
        text: node.computed ? `[${node.key}]` : node.key,
        depth,
        groupIds,
      });
      out.push({
        id: node.id + ":colon",
        kind: "punct",
        text: ":",
        depth,
        groupIds,
      });
      emit(node.value, ctx);
      return;

    case "objPat":
      emitObjPat(node, ctx);
      return;

    case "objPatProp":
      out.push({
        id: node.id,
        kind: "binding",
        text:
          node.alias !== undefined && node.alias !== node.key
            ? `${node.key}: ${node.alias}`
            : node.key,
        depth,
        groupIds,
      });
      return;

    case "arrPat":
      // Emit a bracketed list. Holes (null entries) emit nothing between
      // their flanking commas, matching the source spelling
      // `const [a, , c] = arr`.
      out.push({
        id: node.id + ":open",
        kind: "paren",
        text: "[",
        depth,
        groupIds,
        ownerKind: "array",
        paren: "open",
      });
      for (const [i, el] of node.elements.entries()) {
        if (i > 0) {
          out.push({
            id: node.id + ":comma" + String(i),
            kind: "punct",
            text: ",",
            depth,
            groupIds,
          });
        }
        if (el !== null) emit(el, ctx);
      }
      out.push({
        id: node.id + ":close",
        kind: "paren",
        text: "]",
        depth,
        groupIds,
        ownerKind: "array",
        paren: "close",
      });
      return;

    case "const":
      emitConst(node, ctx);
      return;

    case "return":
      emitReturn(node, ctx);
      return;

    case "block":
      emitBlock(node, ctx);
      return;

    case "switch":
      emitTier3Placeholder(node, "switch", ctx);
      return;

    case "forOf":
      emitTier3Placeholder(node, "for-of", ctx);
      return;

    case "forIn":
      emitTier3Placeholder(node, "for-in", ctx);
      return;

    case "iife":
      emitTier3Placeholder(node, "iife", ctx);
      return;

    case "typeofNarrow":
      emitTier3Placeholder(node, "typeof narrow", ctx);
      return;

    case "unknown":
      out.push({
        id: node.id,
        kind: "error",
        text: node.source,
        depth,
        groupIds,
        error: node.reason,
      });
      return;

    default:
      return assertNever(node);
  }
}

// ---------------------------------------------------------------------------
// Per-kind emitters
// ---------------------------------------------------------------------------

function emitPath(node: PathNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  emit(node.root, ctx);
  for (const seg of node.segments) {
    if (seg.kind === "memberSeg") {
      out.push({
        id: seg.id,
        kind: "memberSeg",
        text: seg.text,
        depth,
        groupIds,
        optional: seg.optional,
        connector: seg.optional ? "?." : ".",
      });
    } else {
      const openId = seg.id + ":open";
      const closeId = seg.id + ":close";
      // The optional-chain marker is carried by `connector` so renderers can
      // paint it with the same affordance as `?.member` segments. `text`
      // stays as the literal opening bracket — emitting `?.[` here would
      // collide with a `connector` prefix and double-render the marker.
      // `connector` is conditionally spread because `exactOptionalPropertyTypes`
      // forbids assigning `undefined` to an optional property; omitting the
      // key when there's no connector keeps the token shape clean.
      out.push({
        id: openId,
        kind: "paren",
        text: "[",
        depth,
        groupIds,
        paren: "open",
        pairId: closeId,
        ownerKind: "index",
        optional: seg.optional,
        ...(seg.optional ? { connector: "?." } : {}),
      });
      emit(seg.index, { ...ctx, depth: depth + 1 });
      out.push({
        id: closeId,
        kind: "paren",
        text: "]",
        depth,
        groupIds,
        paren: "close",
        pairId: openId,
        ownerKind: "index",
      });
    }
  }
}

function emitBinop(node: BinopNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  emit(node.left, ctx);
  out.push({
    id: node.id + ":op",
    kind: "op",
    text: node.op,
    depth,
    groupIds,
    opKind: opExplainKey(node.op),
  });
  emit(node.right, ctx);
}

function emitUnary(node: UnaryNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  out.push({
    id: node.id + ":op",
    kind: "unary",
    text: node.op === "typeof" ? "typeof" : node.op,
    depth,
    groupIds,
    opKind: node.op,
  });
  emit(node.argument, ctx);
}

function emitTernary(node: TernaryNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  emit(node.test, ctx);
  out.push({
    id: node.id + ":qmark",
    kind: "op",
    text: "?",
    depth,
    groupIds,
    opKind: "ternary",
  });
  emit(node.consequent, ctx);
  out.push({
    id: node.id + ":colon",
    kind: "op",
    text: ":",
    depth,
    groupIds,
    opKind: "ternary",
  });
  emit(node.alternate, ctx);
}

function emitParen(node: ParenNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  const innerGroups = [...groupIds, node.groupId];
  const openId = node.id + ":open";
  const closeId = node.id + ":close";
  out.push({
    id: openId,
    kind: "paren",
    text: "(",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "open",
    pairId: closeId,
    ownerKind: "paren",
  });
  emit(node.child, { ...ctx, depth: depth + 1, groupIds: innerGroups });
  out.push({
    id: closeId,
    kind: "paren",
    text: ")",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "close",
    pairId: openId,
    ownerKind: "paren",
  });
}

function emitArrow(node: ArrowNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  const innerGroups = [...groupIds, node.groupId];
  const openId = node.id + ":pOpen";
  const closeId = node.id + ":pClose";
  out.push({
    id: openId,
    kind: "paren",
    text: "(",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "open",
    pairId: closeId,
    ownerKind: "arrow",
  });
  for (const [i, p] of node.params.entries()) {
    if (i > 0) {
      out.push({
        id: node.id + ":pcomma" + String(i),
        kind: "punct",
        text: ",",
        depth: depth + 1,
        groupIds: innerGroups,
      });
    }
    emitParam(p, depth + 1, innerGroups, out);
  }
  out.push({
    id: closeId,
    kind: "paren",
    text: ")",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "close",
    pairId: openId,
    ownerKind: "arrow",
  });
  out.push({
    id: node.id + ":arrow",
    kind: "arrow",
    text: "=>",
    depth,
    groupIds,
  });
  emit(node.body, { ...ctx, depth: depth + 1, groupIds: innerGroups });
}

function emitParam(
  p: ParamNode,
  depth: number,
  groupIds: readonly string[],
  out: RenderToken[],
): void {
  out.push({ id: p.id, kind: "param", text: p.text, depth, groupIds });
}

function emitCall(node: CallNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  const innerGroups = [...groupIds, node.groupId];
  const openId = node.id + ":open";
  const closeId = node.id + ":close";
  emit(node.callee, ctx);
  // Tag the last-emitted callee leaf — preserves the original
  // flatten.jsx behavior where the callee chip pairs with the close
  // paren so hover highlights the full call.
  const last = out[out.length - 1];
  if (last !== undefined) {
    out[out.length - 1] = {
      ...last,
      role: "callee",
      pairId: closeId,
      groupId: node.groupId,
    };
  }
  out.push({
    id: openId,
    kind: "paren",
    text: "(",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "open",
    pairId: closeId,
    ownerKind: "call",
  });
  emitCommaSeparated(node.id, node.args, depth + 1, innerGroups, out);
  out.push({
    id: closeId,
    kind: "paren",
    text: ")",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "close",
    pairId: openId,
    ownerKind: "call",
  });
}

function emitMethod(node: MethodNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  const innerGroups = [...groupIds, node.groupId];
  const openId = node.id + ":open";
  const closeId = node.id + ":close";
  emit(node.receiver, ctx);
  out.push({
    id: node.id + ":name",
    kind: "method",
    text: node.name,
    depth,
    groupIds,
    groupId: node.groupId,
    role: "callee",
    pairId: closeId,
    optional: node.optional,
    connector: node.optional ? "?." : ".",
  });
  out.push({
    id: openId,
    kind: "paren",
    text: "(",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "open",
    pairId: closeId,
    ownerKind: "method",
  });
  emitCommaSeparated(node.id, node.args, depth + 1, innerGroups, out);
  out.push({
    id: closeId,
    kind: "paren",
    text: ")",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "close",
    pairId: openId,
    ownerKind: "method",
  });
}

function emitMacro(node: MacroNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  const innerGroups = [...groupIds, node.groupId];
  const openId = node.id + ":open";
  const closeId = node.id + ":close";
  emit(node.receiver, ctx);
  out.push({
    id: node.id + ":name",
    kind: "arrayMacro",
    text: node.name,
    depth,
    groupIds,
    groupId: node.groupId,
    role: "callee",
    pairId: closeId,
    connector: ".",
  });
  out.push({
    id: openId,
    kind: "paren",
    text: "(",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "open",
    pairId: closeId,
    ownerKind: "macro",
  });
  emit(node.callback, { ...ctx, depth: depth + 1, groupIds: innerGroups });
  out.push({
    id: closeId,
    kind: "paren",
    text: ")",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "close",
    pairId: openId,
    ownerKind: "macro",
  });
}

function emitBuiltinCall(node: BuiltinCallNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  const innerGroups = [...groupIds, node.groupId];
  const openId = node.id + ":open";
  const closeId = node.id + ":close";
  out.push({
    id: node.id + ":name",
    kind: "builtin",
    text: node.name,
    depth,
    groupIds,
    groupId: node.groupId,
    role: "callee",
    pairId: closeId,
    flavor: node.flavor,
  });
  out.push({
    id: openId,
    kind: "paren",
    text: "(",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "open",
    pairId: closeId,
    ownerKind: "builtin",
  });
  emitCommaSeparated(node.id, node.args, depth + 1, innerGroups, out);
  out.push({
    id: closeId,
    kind: "paren",
    text: ")",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "close",
    pairId: openId,
    ownerKind: "builtin",
  });
}

function emitArray(node: ArrayNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  const innerGroups = [...groupIds, node.groupId];
  const openId = node.id + ":open";
  const closeId = node.id + ":close";
  out.push({
    id: openId,
    kind: "paren",
    text: "[",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "open",
    pairId: closeId,
    ownerKind: "array",
  });
  emitCommaSeparated(node.id, node.elements, depth + 1, innerGroups, out);
  out.push({
    id: closeId,
    kind: "paren",
    text: "]",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "close",
    pairId: openId,
    ownerKind: "array",
  });
}

function emitObject(node: ObjectNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  const innerGroups = [...groupIds, node.groupId];
  const openId = node.id + ":open";
  const closeId = node.id + ":close";
  out.push({
    id: openId,
    kind: "paren",
    text: "{",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "open",
    pairId: closeId,
    ownerKind: "object",
  });
  for (const [i, prop] of node.properties.entries()) {
    if (i > 0) {
      out.push({
        id: node.id + ":comma" + String(i),
        kind: "punct",
        text: ",",
        depth: depth + 1,
        groupIds: innerGroups,
      });
    }
    out.push({
      id: prop.id + ":key",
      kind: "ident",
      text: prop.computed ? `[${prop.key}]` : prop.key,
      depth: depth + 1,
      groupIds: innerGroups,
    });
    out.push({
      id: prop.id + ":colon",
      kind: "punct",
      text: ":",
      depth: depth + 1,
      groupIds: innerGroups,
    });
    emit(prop.value, { ...ctx, depth: depth + 1, groupIds: innerGroups });
  }
  out.push({
    id: closeId,
    kind: "paren",
    text: "}",
    depth,
    groupIds: innerGroups,
    groupId: node.groupId,
    paren: "close",
    pairId: openId,
    ownerKind: "object",
  });
}

function emitObjPat(node: ObjPatNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  out.push({
    id: node.id + ":open",
    kind: "paren",
    text: "{",
    depth,
    groupIds,
    paren: "open",
    ownerKind: "object",
  });
  for (const [i, prop] of node.properties.entries()) {
    if (i > 0) {
      out.push({
        id: node.id + ":comma" + String(i),
        kind: "punct",
        text: ",",
        depth,
        groupIds,
      });
    }
    emit(prop, ctx);
  }
  out.push({
    id: node.id + ":close",
    kind: "paren",
    text: "}",
    depth,
    groupIds,
    paren: "close",
    ownerKind: "object",
  });
}

function emitConst(node: ConstNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  out.push({
    id: node.id + ":kw",
    kind: "keyword",
    text: "const",
    depth,
    groupIds,
  });
  emit(node.binding, ctx);
  out.push({
    id: node.id + ":eq",
    kind: "op",
    text: "=",
    depth,
    groupIds,
    opKind: "assign",
  });
  emit(node.initializer, ctx);
  out.push({
    id: node.id + ":semi",
    kind: "punct",
    text: ";",
    depth,
    groupIds,
  });
}

function emitReturn(node: ReturnNode, ctx: FlattenCtx): void {
  const { depth, groupIds, out } = ctx;
  out.push({
    id: node.id + ":kw",
    kind: "keyword",
    text: "return",
    depth,
    groupIds,
  });
  if (node.argument !== undefined) {
    emit(node.argument, ctx);
  }
  out.push({
    id: node.id + ":semi",
    kind: "punct",
    text: ";",
    depth,
    groupIds,
  });
}

function emitBlock(node: BlockNode, ctx: FlattenCtx): void {
  for (const [i, stmt] of node.statements.entries()) {
    if (i > 0) {
      // A statement boundary marker the renderer uses to insert a hard
      // line break between consecutive statements. Emit as `punct` so it
      // doesn't get styled as a chip.
      ctx.out.push({
        id: node.id + ":sep" + String(i),
        kind: "punct",
        text: "\n",
        depth: ctx.depth,
        groupIds: ctx.groupIds,
      });
    }
    emit(stmt, ctx);
  }
}

function emitTier3Placeholder(
  node:
    | SwitchNode
    | ForOfNode
    | ForInNode
    | IifeNode
    | TypeofNarrowNode,
  label: string,
  ctx: FlattenCtx,
): void {
  ctx.out.push({
    id: node.id,
    kind: "placeholder",
    text: `[${label}: switch to Monaco]`,
    depth: ctx.depth,
    groupIds: ctx.groupIds,
  });
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function emitCommaSeparated(
  parentId: string,
  items: readonly ChipNode[],
  depth: number,
  groupIds: readonly string[],
  out: RenderToken[],
): void {
  for (const [i, item] of items.entries()) {
    if (i > 0) {
      out.push({
        id: parentId + ":comma" + String(i),
        kind: "punct",
        text: ",",
        depth,
        groupIds,
      });
    }
    emit(item, { depth, groupIds, out });
  }
}

function opExplainKey(op: BinaryOperator): string {
  if (op === "??") return "nullish";
  if (op === "&&" || op === "||") return "logical";
  if (op === "===" || op === "!==") return "equality";
  return "operator";
}
