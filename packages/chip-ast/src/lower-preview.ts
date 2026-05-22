/**
 * Display-only CEL preview for a chip-AST node.
 *
 * **This is NOT the source of truth.** The authoritative TS-to-CEL
 * lowering lives in `@mike-north/celscript-compiler`. This module ships a small,
 * best-effort renderer so that:
 *
 * - Chip tooltips can show "lowers to CEL `…`" without round-tripping
 *   through the full compiler.
 * - The Inspector can show a per-chip CEL preview before PR 5 wires the
 *   real sourcemap.
 *
 * The string this function returns is the chip view's local approximation.
 * When the real compiler-produced CEL is available (PR 5+), the renderer
 * prefers it. This module exists to keep PR 2/3 functional without
 * requiring a compiler dependency in `@mike-north/celscript-chip-ast`.
 *
 * Ported from `~/Downloads/Formula editor/flatten.jsx`'s `lowerToCel`,
 * extended for the broader node taxonomy (`unary`, `ternary`,
 * `builtinCall`, `array`, `object`, statements, Tier 3 placeholders).
 */

import {
  type ArrayNode,
  type ArrowNode,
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
  type ParenNode,
  type PathNode,
  type ReturnNode,
  type SwitchNode,
  type TernaryNode,
  type TypeofNarrowNode,
  type UnaryNode,
  assertNever,
} from "./types.js";

/**
 * Render a chip-AST node as approximate CEL.
 *
 * The output is a single-line string suitable for tooltip display. Multi-
 * line constructs (block bodies, switch, for-of) render as collapsed
 * placeholders — full lowering is the compiler's job.
 */
export function lowerToCelPreview(node: ChipNode): string {
  return lower(node);
}

function lower(node: ChipNode): string {
  switch (node.kind) {
    case "ctx":
      return "ctx";
    case "ident":
      return node.text;
    case "binding":
      // Top-level destructured ctx keys read as `ctx.<key>` in CEL.
      return `ctx.${node.text}`;
    case "localBinding":
      // A fresh local introduced by a pattern or loop variable. The name
      // is bound in the surrounding scope; CEL sees the bare identifier
      // without any `ctx.` prefix.
      return node.text;
    case "param":
      return node.text;
    case "string":
      return JSON.stringify(node.value);
    case "number":
      return node.raw;
    case "bool":
      return String(node.value);
    case "null":
      return "null";
    case "template":
      // Templates without interpolation are equivalent to plain strings.
      return JSON.stringify(node.value);
    case "path":
      return lowerPath(node);
    case "binop":
      return lowerBinop(node);
    case "unary":
      return lowerUnary(node);
    case "ternary":
      return lowerTernary(node);
    case "paren":
      return lowerParen(node);
    case "arrow":
      return lowerArrow(node);
    case "call":
      return lowerCall(node);
    case "method":
      return lowerMethod(node);
    case "macro":
      return lowerMacro(node);
    case "builtinCall":
      return lowerBuiltinCall(node);
    case "array":
      return lowerArray(node);
    case "object":
      return lowerObject(node);
    case "objProp":
      return `${node.key}: ${lower(node.value)}`;
    case "objPat":
      return lowerObjPat(node);
    case "objPatProp":
      return node.alias !== undefined && node.alias !== node.key
        ? `${node.key}: ${node.alias}`
        : node.key;
    case "arrPat":
      // Pattern elements bind fresh locals — render as the bare name
      // (matching `LocalBindingNode`'s lowering). Holes show as the empty
      // string between commas, mirroring source spelling: `[a, , c]`.
      return `[${node.elements.map((e) => (e === null ? "" : e.text)).join(", ")}]`;
    case "const":
      return lowerConst(node);
    case "return":
      return lowerReturn(node);
    case "block":
      return lowerBlock(node);
    case "switch":
      return lowerSwitch(node);
    case "forOf":
      return lowerForOf(node);
    case "forIn":
      return lowerForIn(node);
    case "iife":
      return lowerIife(node);
    case "typeofNarrow":
      return lowerTypeofNarrow(node);
    case "unknown":
      return `/* unknown: ${node.reason} */ ${node.source}`;
    default:
      return assertNever(node);
  }
}

// ---------------------------------------------------------------------------
// Composite lowerings
// ---------------------------------------------------------------------------

function lowerPath(node: PathNode): string {
  let acc = lower(node.root);
  for (const seg of node.segments) {
    if (seg.kind === "memberSeg") {
      if (seg.optional) {
        // Approximate the optional-chain seam: `(has(acc.text) ? acc.text : null)`.
        acc = `(has(${acc}.${seg.text}) ? ${acc}.${seg.text} : null)`;
      } else {
        acc = `${acc}.${seg.text}`;
      }
    } else {
      const idx = lower(seg.index);
      acc = seg.optional ? `(${acc}[${idx}])` : `${acc}[${idx}]`;
    }
  }
  return acc;
}

function lowerBinop(node: BinopNode): string {
  const l = lower(node.left);
  const r = lower(node.right);
  switch (node.op) {
    case "===":
      return `${l} == ${r}`;
    case "!==":
      return `${l} != ${r}`;
    case "??":
      // Approximation of the nullish-coalescing lowering; the real
      // compiler uses a `has(...) ? … : …` chain that needs static
      // shape info this module doesn't have.
      return `${l} != null ? ${l} : ${r}`;
    case "&":
      return `math.bitAnd(${l}, ${r})`;
    case "|":
      return `math.bitOr(${l}, ${r})`;
    case "^":
      return `math.bitXor(${l}, ${r})`;
    case "<<":
      return `math.bitShiftLeft(${l}, ${r})`;
    case ">>":
      return `math.bitShiftRight(${l}, ${r})`;
    case ">>>":
      // CEL has no unsigned shift; surface the original operator so the
      // reader sees the gap. The real compiler raises a diagnostic.
      return `${l} >>> ${r}`;
    default:
      return `${l} ${node.op} ${r}`;
  }
}

function lowerUnary(node: UnaryNode): string {
  const arg = lower(node.argument);
  switch (node.op) {
    case "typeof":
      return `type(${arg})`;
    case "~":
      return `math.bitNot(${arg})`;
    case "!":
    case "+":
    case "-":
      return `${node.op}${arg}`;
    default:
      return assertNever(node.op);
  }
}

function lowerTernary(node: TernaryNode): string {
  return `${lower(node.test)} ? ${lower(node.consequent)} : ${lower(node.alternate)}`;
}

function lowerParen(node: ParenNode): string {
  return `(${lower(node.child)})`;
}

function lowerArrow(node: ArrowNode): string {
  const params = node.params.map((p) => p.text).join(", ");
  return `${params} -> ${lower(node.body)}`;
}

function lowerCall(node: CallNode): string {
  const args = node.args.map(lower).join(", ");
  return `${lower(node.callee)}(${args})`;
}

function lowerMethod(node: MethodNode): string {
  const recv = lower(node.receiver);
  const args = node.args.map(lower).join(", ");
  return `${recv}.${node.name}(${args})`;
}

function lowerMacro(node: MacroNode): string {
  const recv = lower(node.receiver);
  const cb = node.callback;
  const param = cb.params[0]?.text ?? "_";
  return `${recv}.${node.name}(${param}, ${lower(cb.body)})`;
}

function lowerBuiltinCall(node: BuiltinCallNode): string {
  const args = node.args.map(lower).join(", ");
  if (node.flavor === "math") {
    // `Math.abs(x)` → `math.abs(x)` (only a structural rename in the preview).
    const renamed = node.name.replace(/^Math\./, "math.");
    return `${renamed}(${args})`;
  }
  return `${node.name}(${args})`;
}

function lowerArray(node: ArrayNode): string {
  return `[${node.elements.map(lower).join(", ")}]`;
}

function lowerObject(node: ObjectNode): string {
  const props = node.properties
    .map((p) => `"${p.key}": ${lower(p.value)}`)
    .join(", ");
  return `{${props}}`;
}

function lowerObjPat(node: ObjPatNode): string {
  return `{${node.properties.map(lower).join(", ")}}`;
}

function lowerConst(node: ConstNode): string {
  const name =
    node.binding.kind === "binding" ? node.binding.text : lower(node.binding);
  // `const x = e` shows the cel.bind seam the compiler will introduce.
  return `cel.bind(${name}, ${lower(node.initializer)}, …)`;
}

function lowerReturn(node: ReturnNode): string {
  if (node.argument === undefined) return "/* return */";
  return lower(node.argument);
}

function lowerBlock(node: BlockNode): string {
  return node.statements.map(lower).join("; ");
}

function lowerSwitch(node: SwitchNode): string {
  return `/* switch(${lower(node.discriminant)}) — ${String(node.cases.length)} case(s) */`;
}

function lowerForOf(node: ForOfNode): string {
  return `/* for (${node.binding.text} of ${lower(node.iterable)}) */`;
}

function lowerForIn(node: ForInNode): string {
  return `/* for (${node.binding.text} in ${lower(node.object)}) */`;
}

function lowerIife(node: IifeNode): string {
  const args = node.args.map(lower).join(", ");
  return `(${lowerArrow(node.arrow)})(${args})`;
}

function lowerTypeofNarrow(node: TypeofNarrowNode): string {
  const op = node.equal ? "==" : "!=";
  return `type(${lower(node.operand)}) ${op} ${node.typeName}`;
}
