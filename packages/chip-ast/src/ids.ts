/**
 * Path-derived chip ids.
 *
 * Ids are structural paths through the AST: `"$.binop.right.macro.args[0]"`.
 * Two properties matter:
 *
 * 1. **Stability under non-restructuring edits.** Re-running `tsToChipAst`
 *    on a body whose tree shape did not change yields identical ids — the
 *    React renderer's `key` lookups stay consistent and chip selection
 *    survives the rebuild.
 * 2. **Block-body decls keyed by name.** Inside a `BlockNode`, `const`
 *    decls are addressed by their local name (`decls[user]`) rather than
 *    by positional index. Adding or reordering a decl above another decl
 *    in the same block does not invalidate the lower one's id.
 *
 * Both `pathId` (string-level helper) and `computeIds` (tree walker) live
 * here. `computeIds` returns a deep-cloned tree with every node's `id`
 * field assigned; the input tree is not mutated. This matches the
 * immutable-AST contract the renderer expects.
 */

import {
  type ArrPatNode,
  type ArrayNode,
  type ArrowNode,
  type BindingNode,
  type LocalBindingNode,
  type BlockNode,
  type BoolNode,
  type BuiltinCallNode,
  type CallNode,
  type ChipNode,
  type ConstNode,
  type CtxNode,
  type ForInNode,
  type ForOfNode,
  type IdentNode,
  type IifeNode,
  type IndexSegment,
  type MacroNode,
  type MemberSegment,
  type MethodNode,
  type NullNode,
  type NumberNode,
  type ObjPatNode,
  type ObjPatPropNode,
  type ObjPropNode,
  type ObjectNode,
  type ParamNode,
  type ParenNode,
  type PathNode,
  type PathSegment,
  type ReturnNode,
  type StringNode,
  type SwitchCase,
  type SwitchNode,
  type TemplateNode,
  type TypeofNarrowNode,
  type UnknownNode,
  assertNever,
} from "./types.js";

/**
 * The root id for every chip-AST. All other ids are descendants of this
 * value. The choice of `$` mirrors JSONPath — a familiar shorthand for
 * "the root of a structured value".
 */
export const ROOT_ID = "$";

/**
 * Compose a child id from its parent and a descent step.
 *
 * The step is either a structural field name (`"left"`, `"args"`) or a
 * concrete segment within a list (`0`, `1`, `"user"` for block decls).
 * Numeric steps render as `[N]`; string steps render as `.N` for field
 * descent or `[N]` for keyed list elements (use the `keyed` form
 * explicitly when the step is an array index or a block-decl name).
 */
export function pathId(parent: string, segment: string | number): string {
  if (typeof segment === "number") {
    return `${parent}[${String(segment)}]`;
  }
  return `${parent}.${segment}`;
}

/**
 * Variant of {@link pathId} for keyed list elements: array indices and
 * block-decl names. Renders as `parent[key]` regardless of whether the
 * key is a number or a string, so call sites that want index-like
 * addressing get consistent output.
 */
export function keyedId(parent: string, key: string | number): string {
  return `${parent}[${String(key)}]`;
}

/**
 * Walk an AST in pre-order, assigning a path-derived id to every node and
 * to every sub-structural item (path segments, switch cases). Returns a
 * deep-cloned tree — the input is untouched. The root receives `ROOT_ID`;
 * all descendants are derived from it via {@link pathId} / {@link keyedId}.
 */
export function computeIds(ast: ChipNode): ChipNode {
  return assignNode(ast, ROOT_ID);
}

function assignNode(node: ChipNode, id: string): ChipNode {
  switch (node.kind) {
    case "ctx":
      return cloneLeaf(node, id) satisfies CtxNode;
    case "ident":
      return cloneLeaf(node, id) satisfies IdentNode;
    case "binding":
      return cloneLeaf(node, id) satisfies BindingNode;
    case "localBinding":
      return cloneLeaf(node, id) satisfies LocalBindingNode;
    case "param":
      return cloneLeaf(node, id) satisfies ParamNode;
    case "string":
      return cloneLeaf(node, id) satisfies StringNode;
    case "number":
      return cloneLeaf(node, id) satisfies NumberNode;
    case "bool":
      return cloneLeaf(node, id) satisfies BoolNode;
    case "null":
      return cloneLeaf(node, id) satisfies NullNode;
    case "template":
      return cloneLeaf(node, id) satisfies TemplateNode;
    case "path":
      return assignPath(node, id);
    case "binop":
      return {
        ...node,
        id,
        left: assignNode(node.left, pathId(id, "left")),
        right: assignNode(node.right, pathId(id, "right")),
      };
    case "unary":
      return {
        ...node,
        id,
        argument: assignNode(node.argument, pathId(id, "argument")),
      };
    case "ternary":
      return {
        ...node,
        id,
        test: assignNode(node.test, pathId(id, "test")),
        consequent: assignNode(node.consequent, pathId(id, "consequent")),
        alternate: assignNode(node.alternate, pathId(id, "alternate")),
      };
    case "paren":
      return {
        ...node,
        id,
        child: assignNode(node.child, pathId(id, "child")),
      } satisfies ParenNode;
    case "arrow":
      return assignArrow(node, id);
    case "call":
      return assignCall(node, id);
    case "method":
      return assignMethod(node, id);
    case "macro":
      return assignMacro(node, id);
    case "builtinCall":
      return assignBuiltinCall(node, id);
    case "array":
      return assignArray(node, id);
    case "object":
      return assignObject(node, id);
    case "objProp":
      return assignObjProp(node, id);
    case "objPat":
      return assignObjPat(node, id);
    case "objPatProp":
      return cloneLeaf(node, id) satisfies ObjPatPropNode;
    case "arrPat":
      return assignArrPat(node, id);
    case "const":
      return assignConst(node, id);
    case "return":
      return {
        ...node,
        id,
        argument:
          node.argument === undefined
            ? undefined
            : assignNode(node.argument, pathId(id, "argument")),
      } satisfies ReturnNode;
    case "block":
      return assignBlock(node, id);
    case "switch":
      return assignSwitch(node, id);
    case "forOf":
      return assignForOf(node, id);
    case "forIn":
      return assignForIn(node, id);
    case "iife":
      return assignIife(node, id);
    case "typeofNarrow":
      return assignTypeofNarrow(node, id);
    case "unknown":
      return cloneLeaf(node, id) satisfies UnknownNode;
    default:
      return assertNever(node);
  }
}

// ---------------------------------------------------------------------------
// Per-kind assigners
// ---------------------------------------------------------------------------

function cloneLeaf<T extends { readonly id: string }>(node: T, id: string): T {
  return { ...node, id };
}

function assignPath(node: PathNode, id: string): PathNode {
  const segmentsRoot = pathId(id, "segments");
  const segments: PathSegment[] = node.segments.map((seg, i) =>
    assignSegment(seg, keyedId(segmentsRoot, i)),
  );
  return {
    ...node,
    id,
    root: assignNode(node.root, pathId(id, "root")),
    segments,
  };
}

function assignSegment(segment: PathSegment, id: string): PathSegment {
  if (segment.kind === "memberSeg") {
    return { ...segment, id } satisfies MemberSegment;
  }
  return {
    ...segment,
    id,
    index: assignNode(segment.index, pathId(id, "index")),
  } satisfies IndexSegment;
}

function assignArrow(node: ArrowNode, id: string): ArrowNode {
  const paramsRoot = pathId(id, "params");
  return {
    ...node,
    id,
    params: node.params.map(
      (p, i) => assignNode(p, keyedId(paramsRoot, i)) as ParamNode,
    ),
    body: assignNode(node.body, pathId(id, "body")),
  };
}

function assignCall(node: CallNode, id: string): CallNode {
  const argsRoot = pathId(id, "args");
  return {
    ...node,
    id,
    callee: assignNode(node.callee, pathId(id, "callee")),
    args: node.args.map((a, i) => assignNode(a, keyedId(argsRoot, i))),
  };
}

function assignMethod(node: MethodNode, id: string): MethodNode {
  const argsRoot = pathId(id, "args");
  return {
    ...node,
    id,
    receiver: assignNode(node.receiver, pathId(id, "receiver")),
    args: node.args.map((a, i) => assignNode(a, keyedId(argsRoot, i))),
  };
}

function assignMacro(node: MacroNode, id: string): MacroNode {
  return {
    ...node,
    id,
    receiver: assignNode(node.receiver, pathId(id, "receiver")),
    callback: assignNode(node.callback, pathId(id, "callback")) as ArrowNode,
  };
}

function assignBuiltinCall(
  node: BuiltinCallNode,
  id: string,
): BuiltinCallNode {
  const argsRoot = pathId(id, "args");
  return {
    ...node,
    id,
    args: node.args.map((a, i) => assignNode(a, keyedId(argsRoot, i))),
  };
}

function assignArray(node: ArrayNode, id: string): ArrayNode {
  const elementsRoot = pathId(id, "elements");
  return {
    ...node,
    id,
    elements: node.elements.map((e, i) =>
      assignNode(e, keyedId(elementsRoot, i)),
    ),
  };
}

function assignObject(node: ObjectNode, id: string): ObjectNode {
  // Object properties are addressed by key, not index — that gives PR 8's
  // chip editor a stable id when the user reorders or inserts a property.
  //
  // Duplicate keys are valid JS/TS (`{ a: 1, a: 2 }` evaluates to `{a: 2}`)
  // but would collide on the same id. Disambiguate by appending `~N` to
  // subsequent occurrences (`a`, `a~1`, `a~2`, …) — the first occurrence
  // keeps the bare key so the common case stays readable.
  const propsRoot = pathId(id, "properties");
  return {
    ...node,
    id,
    properties: assignKeyedList(node.properties, propsRoot, (p) => p.key) as ObjPropNode[],
  };
}

function assignObjProp(node: ObjPropNode, id: string): ObjPropNode {
  return {
    ...node,
    id,
    value: assignNode(node.value, pathId(id, "value")),
  };
}

function assignObjPat(node: ObjPatNode, id: string): ObjPatNode {
  // Same duplicate-key story as `assignObject`. A pattern like
  // `const { a, a: b } = obj;` is unusual but legal in TS — the renamed
  // second occurrence must not collide with the first.
  const propsRoot = pathId(id, "properties");
  return {
    ...node,
    id,
    properties: assignKeyedList(node.properties, propsRoot, (p) => p.key) as ObjPatPropNode[],
  };
}

/**
 * Assign ids to a list of items keyed by some `key(item)` projection,
 * disambiguating duplicate keys with a `~N` suffix on subsequent
 * occurrences. The first occurrence of any key is left bare so the common
 * (unique) case produces tidy ids.
 */
function assignKeyedList<T extends ChipNode>(
  items: readonly T[],
  root: string,
  key: (item: T) => string,
): readonly ChipNode[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const k = key(item);
    const count = seen.get(k) ?? 0;
    seen.set(k, count + 1);
    const segment = count === 0 ? k : `${k}~${String(count)}`;
    return assignNode(item, keyedId(root, segment));
  });
}

function assignArrPat(node: ArrPatNode, id: string): ArrPatNode {
  const elementsRoot = pathId(id, "elements");
  return {
    ...node,
    id,
    elements: node.elements.map((e, i) =>
      e === null ? null : (assignNode(e, keyedId(elementsRoot, i)) as LocalBindingNode),
    ),
  };
}

function assignConst(node: ConstNode, id: string): ConstNode {
  return {
    ...node,
    id,
    binding: assignNode(node.binding, pathId(id, "binding")) as
      | BindingNode
      | ObjPatNode
      | ArrPatNode,
    initializer: assignNode(node.initializer, pathId(id, "initializer")),
  };
}

function assignBlock(node: BlockNode, id: string): BlockNode {
  // Block decls are addressed by their `name` field rather than by index;
  // every other statement falls back to the index. The renderer never has
  // to care which form was used — it just sees a stable id.
  const stmtsRoot = pathId(id, "statements");
  const statements = node.statements.map((stmt, i) => {
    const childId =
      stmt.kind === "const"
        ? keyedId(stmtsRoot, stmt.name)
        : keyedId(stmtsRoot, i);
    return assignNode(stmt, childId);
  });
  return { ...node, id, statements };
}

function assignSwitch(node: SwitchNode, id: string): SwitchNode {
  const casesRoot = pathId(id, "cases");
  const cases: SwitchCase[] = node.cases.map((c, i) => {
    const caseId = keyedId(casesRoot, i);
    const consequentRoot = pathId(caseId, "consequent");
    return {
      ...c,
      id: caseId,
      test:
        c.test === undefined
          ? undefined
          : assignNode(c.test, pathId(caseId, "test")),
      consequent: c.consequent.map((s, j) =>
        assignNode(s, keyedId(consequentRoot, j)),
      ),
    };
  });
  return {
    ...node,
    id,
    discriminant: assignNode(node.discriminant, pathId(id, "discriminant")),
    cases,
  };
}

function assignForOf(node: ForOfNode, id: string): ForOfNode {
  return {
    ...node,
    id,
    binding: assignNode(node.binding, pathId(id, "binding")) as LocalBindingNode,
    iterable: assignNode(node.iterable, pathId(id, "iterable")),
    body: assignNode(node.body, pathId(id, "body")) as BlockNode,
  };
}

function assignForIn(node: ForInNode, id: string): ForInNode {
  return {
    ...node,
    id,
    binding: assignNode(node.binding, pathId(id, "binding")) as LocalBindingNode,
    object: assignNode(node.object, pathId(id, "object")),
    body: assignNode(node.body, pathId(id, "body")) as BlockNode,
  };
}

function assignIife(node: IifeNode, id: string): IifeNode {
  const argsRoot = pathId(id, "args");
  return {
    ...node,
    id,
    arrow: assignNode(node.arrow, pathId(id, "arrow")) as ArrowNode,
    args: node.args.map((a, i) => assignNode(a, keyedId(argsRoot, i))),
  };
}

function assignTypeofNarrow(
  node: TypeofNarrowNode,
  id: string,
): TypeofNarrowNode {
  return {
    ...node,
    id,
    operand: assignNode(node.operand, pathId(id, "operand")),
  };
}
