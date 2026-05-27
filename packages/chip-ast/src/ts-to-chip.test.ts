/**
 * Tests for `tsToChipAst`.
 *
 * Spec for round-trip text:
 *   - The chip-AST returned by `tsToChipAst(source)` must, when flattened
 *     via `flattenForRender(...)`, produce a sequence of tokens whose
 *     concatenated text (with each token's `connector` glued on the left)
 *     equals the original `source` once whitespace is stripped.
 *   - For every PR 0 Tier-1 template body, the resulting tree contains
 *     NO `unknown` chips — the Tier 1 vocabulary covers those constructs
 *     fully.
 *   - For Tier 3 templates (switch, for-of, for-in), the tree contains a
 *     `tier: 3` placeholder node, NOT an `unknown` (which is reserved for
 *     genuinely unparseable input).
 *   - For genuinely unsupported constructs (`==`, `instanceof`, classic
 *     `for` loop, etc.), an `unknown` node appears at the right position.
 *
 * Per the per-syntax tests below: path collapsing, optional chaining,
 * macro detection, builtin dispatch, the various const-decl patterns,
 * and IIFE all have dedicated coverage.
 */

import { describe, expect, it } from "vitest";

import { flattenForRender, type RenderToken } from "./flatten.js";
import { tsToChipAst } from "./ts-to-chip.js";
import type {
  BinopNode,
  BlockNode,
  BuiltinCallNode,
  ChipNode,
  ConstNode,
  MacroNode,
  MethodNode,
  ObjPatNode,
  ObjectNode,
  ParenNode,
  PathNode,
  ReturnNode,
  TernaryNode,
  TypeofNarrowNode,
  UnaryNode,
} from "./types.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Reconstruct source-equivalent text from a token stream. Member-segment
 * and method tokens carry their connector (`.` / `?.`) separately so the
 * renderer can style it; the source-equivalent reconstruction prepends it.
 */
function joinTokenText(tokens: readonly RenderToken[]): string {
  return tokens.map((t) => `${t.connector ?? ""}${t.text}`).join(" ");
}

function stripWhitespace(s: string): string {
  return s.replace(/\s+/g, "");
}

function expectRoundTrip(source: string): void {
  const ast = tsToChipAst(source);
  const tokens = flattenForRender(ast);
  expect(stripWhitespace(joinTokenText(tokens))).toBe(stripWhitespace(source));
}

/** Pre-order walk that yields every node in the tree, including segments. */
function* walkNodes(node: ChipNode): Generator<ChipNode> {
  yield node;
  switch (node.kind) {
    case "binop":
      yield* walkNodes(node.left);
      yield* walkNodes(node.right);
      return;
    case "unary":
      yield* walkNodes(node.argument);
      return;
    case "ternary":
      yield* walkNodes(node.test);
      yield* walkNodes(node.consequent);
      yield* walkNodes(node.alternate);
      return;
    case "paren":
      yield* walkNodes(node.child);
      return;
    case "arrow":
      yield* walkNodes(node.body);
      return;
    case "call":
      yield* walkNodes(node.callee);
      for (const a of node.args) yield* walkNodes(a);
      return;
    case "method":
      yield* walkNodes(node.receiver);
      for (const a of node.args) yield* walkNodes(a);
      return;
    case "macro":
      yield* walkNodes(node.receiver);
      yield* walkNodes(node.callback);
      return;
    case "builtinCall":
      for (const a of node.args) yield* walkNodes(a);
      return;
    case "array":
      for (const e of node.elements) yield* walkNodes(e);
      return;
    case "object":
      for (const p of node.properties) yield* walkNodes(p.value);
      return;
    case "path":
      yield* walkNodes(node.root);
      for (const seg of node.segments) {
        if (seg.kind === "indexSeg") yield* walkNodes(seg.index);
      }
      return;
    case "const":
      yield* walkNodes(node.initializer);
      return;
    case "return":
      if (node.argument !== undefined) yield* walkNodes(node.argument);
      return;
    case "block":
      for (const s of node.statements) yield* walkNodes(s);
      return;
    case "switch":
      yield* walkNodes(node.discriminant);
      for (const c of node.cases) {
        if (c.test !== undefined) yield* walkNodes(c.test);
        for (const s of c.consequent) yield* walkNodes(s);
      }
      return;
    case "forOf":
      yield* walkNodes(node.iterable);
      yield* walkNodes(node.body);
      return;
    case "forIn":
      yield* walkNodes(node.object);
      yield* walkNodes(node.body);
      return;
    case "iife":
      for (const a of node.args) yield* walkNodes(a);
      return;
    case "typeofNarrow":
      yield* walkNodes(node.operand);
      return;
    default:
      return;
  }
}

function containsKind(ast: ChipNode, kind: ChipNode["kind"]): boolean {
  for (const n of walkNodes(ast)) {
    if (n.kind === kind) return true;
  }
  return false;
}

function findFirstOfKind<K extends ChipNode["kind"]>(
  ast: ChipNode,
  kind: K,
): Extract<ChipNode, { kind: K }> | null {
  for (const n of walkNodes(ast)) {
    if (n.kind === kind) {
      return n as Extract<ChipNode, { kind: K }>;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Tier 1 template-style bodies — corpus-driven round-trip + no-unknown
// ---------------------------------------------------------------------------

/**
 * The expression-mode Tier 1 bodies from `apps/demo/lib/templates.ts`. Each
 * body must round-trip and emit no `unknown` chips.
 */
const TIER1_EXPRESSION_BODIES: readonly (readonly [string, string])[] = [
  ["admin-check", `user.role === "admin"`],
  ["adult-get", `user.age >= 18 && req.method === "GET"`],
  [
    "path-allowlist",
    `req.path === "/public" || req.path === "/docs" ? true : user.role === "admin"`,
  ],
  ["optional-chain-fallback", `(user?.role ?? defaults.role) === "admin"`],
  [
    "universal-quantifier",
    `resources.every((r) => r.visibility === "public" || r.owner === user.id)`,
  ],
  ["object-keys-size", `Object.keys(labels).length > 0`],
  [
    "rbac",
    `user.role === "admin" || (user.age >= 18 && req.method === "GET" && roles.some((r) => r === "reader"))`,
  ],
  [
    "abac-tiered",
    `resource.sensitivity === "public" ? true : user.verified && (user.tier === "admin" || (org.plan === "enterprise" && resource.sensitivity !== "secret"))`,
  ],
  [
    "branded-timestamp",
    `event.at >= timestamp("2025-01-01T00:00:00Z") && event.elapsed <= duration("5m")`,
  ],
  ["branded-bytes", `payload === bytes("AAAA")`],
  [
    "nested-macros",
    `teams.some((t) => required.every((s) => t.permissions.some((p) => p === s)))`,
  ],
];

/**
 * Function-body templates whose every construct is in the Tier 1 chip
 * vocabulary — they must round-trip AND contain no `unknown` chips.
 */
const TIER1_FUNCTION_BODY_BODIES: readonly (readonly [string, string])[] = [
  [
    "bitwise-flags",
    `const mask = 4 | 2;\nreturn (permissions & mask) === mask;`,
  ],
  [
    "iife-shared-subexpression",
    `const avg = sum / count;\nreturn avg >= threshold && avg < 100;`,
  ],
  [
    "obj-destructure-flat",
    `const { tier, verified } = ctx.user;\nreturn verified && tier === "enterprise";`,
  ],
  [
    "obj-destructure-rename-no-default",
    `const { tier: label } = ctx.user;\nreturn label === "enterprise";`,
  ],
  [
    "arr-destructure-flat",
    `const [first, second] = ctx.segments;\nreturn first + "/" + second;`,
  ],
  [
    "arr-destructure-holes-no-default",
    `const [first, , third] = ctx.segments;\nreturn first + "/" + third;`,
  ],
];

/**
 * Function-body templates that use a construct outside Tier 1 (e.g.
 * destructuring defaults). They must STILL round-trip (because Unknown
 * carries the verbatim source), but a Tier 1 `unknown`-free assertion is
 * not appropriate.
 */
const TIER1_PLUS_LIMITED_FUNCTION_BODIES: readonly (readonly [string, string])[] = [
  [
    "obj-destructure-rename-with-default",
    `const { tier: label = "free" } = ctx.user;\nreturn label === "enterprise";`,
  ],
  [
    "arr-destructure-holes-with-default",
    `const [first, , third = "fallback"] = ctx.segments;\nreturn first + "/" + third;`,
  ],
];

describe("tsToChipAst — Tier 1 expression-mode templates", () => {
  it.each(TIER1_EXPRESSION_BODIES)(
    "%s — round-trips to source (whitespace-stripped)",
    (_name, body) => {
      expectRoundTrip(body);
    },
  );

  it.each(TIER1_EXPRESSION_BODIES)("%s — emits no unknown chips", (_name, body) => {
    const ast = tsToChipAst(body);
    expect(containsKind(ast, "unknown")).toBe(false);
  });
});

describe("tsToChipAst — Tier 1 function-body templates", () => {
  it.each(TIER1_FUNCTION_BODY_BODIES)(
    "%s — round-trips to source (whitespace-stripped)",
    (_name, body) => {
      expectRoundTrip(body);
    },
  );

  it.each(TIER1_FUNCTION_BODY_BODIES)(
    "%s — emits no unknown chips",
    (_name, body) => {
      const ast = tsToChipAst(body);
      expect(containsKind(ast, "unknown")).toBe(false);
    },
  );

  it.each(TIER1_FUNCTION_BODY_BODIES)(
    "%s — produces a BlockNode at the root",
    (_name, body) => {
      const ast = tsToChipAst(body);
      expect(ast.kind).toBe("block");
    },
  );
});

describe("tsToChipAst — beyond-Tier-1 function-body templates", () => {
  // These use constructs the chip-AST doesn't model yet (destructuring
  // defaults). The `const` statement becomes an UnknownNode that carries
  // the verbatim source — `chipAstToTs` (PR 7) will round-trip it
  // byte-identically. The chip view shows a placeholder chip until proper
  // support is added.
  it.each(TIER1_PLUS_LIMITED_FUNCTION_BODIES)(
    "%s — round-trips to source even with unknown chips",
    (_name, body) => {
      expectRoundTrip(body);
    },
  );

  it.each(TIER1_PLUS_LIMITED_FUNCTION_BODIES)(
    "%s — emits at least one unknown chip (the unsupported const)",
    (_name, body) => {
      const ast = tsToChipAst(body);
      expect(containsKind(ast, "unknown")).toBe(true);
    },
  );
});

// ---------------------------------------------------------------------------
// Tier 3 templates — placeholder nodes, not unknowns
// ---------------------------------------------------------------------------

describe("tsToChipAst — Tier 3 placeholders", () => {
  it("switch lifts to a SwitchNode with tier:3 and no unknown", () => {
    const body = `switch (role) {
      case "admin":
      case "editor":
        return true;
      case "guest":
        return false;
      default:
        return fallback;
    }`;
    const ast = tsToChipAst(body);
    expect(ast.kind).toBe("block");
    const sw = findFirstOfKind(ast, "switch");
    expect(sw).not.toBeNull();
    expect(sw?.tier).toBe(3);
    expect(sw?.cases).toHaveLength(4); // 2 case, 1 case, 1 default
    expect(containsKind(ast, "unknown")).toBe(false);
  });

  it("switch(true) lifts to a SwitchNode with literal-true discriminant", () => {
    const body = `switch (true) {
      case action.type === "read":
        return user.role === "admin";
      default:
        return false;
    }`;
    const ast = tsToChipAst(body);
    const sw = findFirstOfKind(ast, "switch");
    expect(sw).not.toBeNull();
    expect(sw?.discriminant.kind).toBe("bool");
  });

  it("for-of lifts to a ForOfNode with tier:3", () => {
    const body = `for (const r of roles) {
      if (r === required) return true;
    }
    return false;`;
    const ast = tsToChipAst(body);
    const fo = findFirstOfKind(ast, "forOf");
    expect(fo).not.toBeNull();
    expect(fo?.tier).toBe(3);
    expect(fo?.binding.text).toBe("r");
  });

  it("for-in lifts to a ForInNode with tier:3", () => {
    const body = `for (const k in labels) {
      if (k.startsWith(prefix)) return true;
    }
    return false;`;
    const ast = tsToChipAst(body);
    const fi = findFirstOfKind(ast, "forIn");
    expect(fi).not.toBeNull();
    expect(fi?.tier).toBe(3);
    expect(fi?.binding.text).toBe("k");
  });

  it("IIFE callee lifts to an IifeNode with tier:3", () => {
    const body = `((avg) => avg > 100)((a + b) / 2)`;
    const ast = tsToChipAst(body);
    const iife = findFirstOfKind(ast, "iife");
    expect(iife).not.toBeNull();
    expect(iife?.tier).toBe(3);
    expect(iife?.arrow.params[0]?.text).toBe("avg");
    expect(iife?.args).toHaveLength(1);
  });

  it("typeof x === \"string\" lifts to a TypeofNarrowNode with tier:3", () => {
    const ast = tsToChipAst(`typeof payload === "string"`);
    expect(ast.kind).toBe("typeofNarrow");
    const narrow = ast as TypeofNarrowNode;
    expect(narrow.tier).toBe(3);
    expect(narrow.typeName).toBe("string");
    expect(narrow.equal).toBe(true);
  });

  it("typeof x !== \"number\" sets equal:false", () => {
    const ast = tsToChipAst(`typeof payload !== "number"`);
    expect(ast.kind).toBe("typeofNarrow");
    expect((ast as TypeofNarrowNode).equal).toBe(false);
  });

  it("typeof on the rhs is handled symmetrically", () => {
    const ast = tsToChipAst(`"string" === typeof payload`);
    expect(ast.kind).toBe("typeofNarrow");
    expect((ast as TypeofNarrowNode).typeName).toBe("string");
  });
});

// ---------------------------------------------------------------------------
// Unknown nodes for unsupported constructs
// ---------------------------------------------------------------------------

describe("tsToChipAst — unsupported constructs produce UnknownNode", () => {
  it("`==` becomes an unknown binop (loose equality)", () => {
    const ast = tsToChipAst(`user.role == "admin"`);
    // The outer binary expression has no mapped operator, so the whole
    // expression becomes an unknown.
    expect(ast.kind).toBe("unknown");
    if (ast.kind === "unknown") {
      expect(ast.source).toContain("==");
      expect(ast.reason).toMatch(/unsupported binary operator/i);
    }
  });

  it("`!=` becomes an unknown", () => {
    const ast = tsToChipAst(`x != 0`);
    expect(ast.kind).toBe("unknown");
  });

  it("`instanceof` becomes an unknown", () => {
    const ast = tsToChipAst(`value instanceof Date`);
    expect(ast.kind).toBe("unknown");
    if (ast.kind === "unknown") {
      expect(ast.reason).toMatch(/unsupported binary operator/i);
    }
  });

  it("classic `for(let i = 0; …)` becomes an unknown statement inside a block", () => {
    const body = `for (let i = 0; i < roles.length; i++) {
      if (roles[i] === required) return true;
    }
    return false;`;
    const ast = tsToChipAst(body);
    expect(ast.kind).toBe("block");
    // A classic ForStatement is unsupported — should not become a Tier 3
    // node, but the whole statement should be unknown.
    expect(containsKind(ast, "unknown")).toBe(true);
  });

  it("`let` declarations become unknown (only `const` is supported)", () => {
    const body = `let x = 1;\nreturn x;`;
    const ast = tsToChipAst(body);
    expect(ast.kind).toBe("block");
    expect(containsKind(ast, "unknown")).toBe(true);
  });

  it("empty input produces a small placeholder unknown", () => {
    const ast = tsToChipAst("");
    expect(ast.kind).toBe("unknown");
    if (ast.kind === "unknown") {
      expect(ast.source).toBe("");
      expect(ast.reason).toBe("empty body");
    }
  });

  it("whitespace-only input produces the same placeholder", () => {
    const ast = tsToChipAst("   \n\t  ");
    expect(ast.kind).toBe("unknown");
  });
});

// ---------------------------------------------------------------------------
// Path collapser — flat PathNode, optional chaining
// ---------------------------------------------------------------------------

describe("tsToChipAst — path collapser", () => {
  it("collapses a.b.c into one PathNode with two segments", () => {
    const ast = tsToChipAst(`a.b.c`);
    expect(ast.kind).toBe("path");
    const path = ast as PathNode;
    expect(path.root.kind).toBe("binding"); // `a` is bound to "a"
    expect(path.segments).toHaveLength(2);
    expect(path.segments[0]?.kind).toBe("memberSeg");
    if (path.segments[0]?.kind === "memberSeg") {
      expect(path.segments[0].text).toBe("b");
    }
    expect(path.segments[1]?.kind).toBe("memberSeg");
    if (path.segments[1]?.kind === "memberSeg") {
      expect(path.segments[1].text).toBe("c");
    }
  });

  it("collapses a[i].b into one PathNode with an indexSeg + memberSeg", () => {
    const ast = tsToChipAst(`a[i].b`);
    expect(ast.kind).toBe("path");
    const path = ast as PathNode;
    expect(path.segments).toHaveLength(2);
    expect(path.segments[0]?.kind).toBe("indexSeg");
    expect(path.segments[1]?.kind).toBe("memberSeg");
  });

  it("preserves optional chaining on a member segment", () => {
    const ast = tsToChipAst(`a?.b.c`);
    expect(ast.kind).toBe("path");
    const path = ast as PathNode;
    expect(path.segments[0]?.optional).toBe(true);
    expect(path.segments[1]?.optional).toBe(false);
  });

  it("preserves optional chaining on an index segment", () => {
    const ast = tsToChipAst(`a?.[0]`);
    expect(ast.kind).toBe("path");
    const path = ast as PathNode;
    expect(path.segments[0]?.kind).toBe("indexSeg");
    expect(path.segments[0]?.optional).toBe(true);
  });

  it("preserves optional chaining inside a longer chain a?.b?.c", () => {
    const ast = tsToChipAst(`a?.b?.c`);
    expect(ast.kind).toBe("path");
    const path = ast as PathNode;
    expect(path.segments).toHaveLength(2);
    expect(path.segments[0]?.optional).toBe(true);
    expect(path.segments[1]?.optional).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Identifiers
// ---------------------------------------------------------------------------

describe("tsToChipAst — identifier classification", () => {
  it("the literal `ctx` becomes a CtxNode", () => {
    const ast = tsToChipAst(`ctx`);
    expect(ast.kind).toBe("ctx");
  });

  it("a bare name becomes a BindingNode (without resolution we assume top-level)", () => {
    const ast = tsToChipAst(`user`);
    expect(ast.kind).toBe("binding");
  });

  it("`Math` becomes an IdentNode (known library, not a binding)", () => {
    const ast = tsToChipAst(`Math`);
    expect(ast.kind).toBe("ident");
  });

  it("`Object` becomes an IdentNode", () => {
    const ast = tsToChipAst(`Object`);
    expect(ast.kind).toBe("ident");
  });
});

// ---------------------------------------------------------------------------
// Macros vs methods
// ---------------------------------------------------------------------------

describe("tsToChipAst — macro detection", () => {
  it(".some((x) => …) is a MacroNode", () => {
    const ast = tsToChipAst(`xs.some((x) => x > 0)`);
    expect(ast.kind).toBe("macro");
    const macro = ast as MacroNode;
    expect(macro.name).toBe("some");
    expect(macro.callback.params[0]?.text).toBe("x");
  });

  it(".every((x) => …) is a MacroNode", () => {
    const ast = tsToChipAst(`xs.every((x) => x.ok)`);
    expect(ast.kind).toBe("macro");
    expect((ast as MacroNode).name).toBe("every");
  });

  it(".filter((x) => …) is a MacroNode", () => {
    const ast = tsToChipAst(`xs.filter((x) => x.ok)`);
    expect(ast.kind).toBe("macro");
  });

  it(".map((x) => …) is a MacroNode", () => {
    const ast = tsToChipAst(`xs.map((x) => x.id)`);
    expect(ast.kind).toBe("macro");
  });

  it(".includes(val) (no arrow) is a MethodNode, not a MacroNode", () => {
    const ast = tsToChipAst(`xs.includes("admin")`);
    expect(ast.kind).toBe("method");
    expect((ast as MethodNode).name).toBe("includes");
  });

  it(".some(notAnArrow) falls back to MethodNode", () => {
    const ast = tsToChipAst(`xs.some(predicate)`);
    expect(ast.kind).toBe("method");
    expect((ast as MethodNode).name).toBe("some");
  });

  it(".startsWith(prefix) is a MethodNode", () => {
    const ast = tsToChipAst(`name.startsWith("ok:")`);
    expect(ast.kind).toBe("method");
    expect((ast as MethodNode).name).toBe("startsWith");
  });
});

// ---------------------------------------------------------------------------
// Builtin calls
// ---------------------------------------------------------------------------

describe("tsToChipAst — builtin call dispatch", () => {
  it("Math.abs(x) is a BuiltinCallNode (flavor: math)", () => {
    const ast = tsToChipAst(`Math.abs(x)`);
    expect(ast.kind).toBe("builtinCall");
    const b = ast as BuiltinCallNode;
    expect(b.flavor).toBe("math");
    expect(b.name).toBe("Math.abs");
  });

  it("timestamp(iso) is a BuiltinCallNode (flavor: brand)", () => {
    const ast = tsToChipAst(`timestamp("2025-01-01T00:00:00Z")`);
    expect(ast.kind).toBe("builtinCall");
    const b = ast as BuiltinCallNode;
    expect(b.flavor).toBe("brand");
    expect(b.name).toBe("timestamp");
  });

  it("duration(d) is a BuiltinCallNode (flavor: brand)", () => {
    const ast = tsToChipAst(`duration("5m")`);
    expect(ast.kind).toBe("builtinCall");
    expect((ast as BuiltinCallNode).flavor).toBe("brand");
  });

  it("bytes(b) is a BuiltinCallNode (flavor: brand)", () => {
    const ast = tsToChipAst(`bytes("AAAA")`);
    expect(ast.kind).toBe("builtinCall");
    expect((ast as BuiltinCallNode).flavor).toBe("brand");
  });

  it("String(x) is a BuiltinCallNode (flavor: cast)", () => {
    const ast = tsToChipAst(`String(x)`);
    expect(ast.kind).toBe("builtinCall");
    expect((ast as BuiltinCallNode).flavor).toBe("cast");
  });

  it("Number(x) is a BuiltinCallNode (flavor: cast)", () => {
    const ast = tsToChipAst(`Number(x)`);
    expect((ast as BuiltinCallNode).flavor).toBe("cast");
  });

  it("Boolean(x) is a BuiltinCallNode (flavor: cast)", () => {
    const ast = tsToChipAst(`Boolean(x)`);
    expect((ast as BuiltinCallNode).flavor).toBe("cast");
  });

  it("a user-defined helper f(x) is a plain CallNode", () => {
    const ast = tsToChipAst(`helper(x)`);
    expect(ast.kind).toBe("call");
  });
});

// ---------------------------------------------------------------------------
// Array / object literals
// ---------------------------------------------------------------------------

describe("tsToChipAst — array literals", () => {
  it("[] is an empty ArrayNode", () => {
    const ast = tsToChipAst(`[]`);
    expect(ast.kind).toBe("array");
  });

  it("[1, 2, 3] has three number elements", () => {
    const ast = tsToChipAst(`[1, 2, 3]`);
    expect(ast.kind).toBe("array");
    if (ast.kind === "array") {
      expect(ast.elements).toHaveLength(3);
      expect(ast.elements.every((e) => e.kind === "number")).toBe(true);
    }
  });

  it("nested arrays are preserved", () => {
    const ast = tsToChipAst(`[[1], [2, 3]]`);
    expect(ast.kind).toBe("array");
    if (ast.kind === "array") {
      expect(ast.elements[0]?.kind).toBe("array");
      expect(ast.elements[1]?.kind).toBe("array");
    }
  });
});

describe("tsToChipAst — object literals", () => {
  it("{} is an empty ObjectNode", () => {
    const ast = tsToChipAst(`({})`);
    // Object literals at the start of a statement parse ambiguously as a
    // block. The paren forces expression-statement context.
    expect(ast.kind).toBe("paren");
    expect((ast as ParenNode).child.kind).toBe("object");
  });

  it("{ a: 1, b: 2 } has two properties", () => {
    const ast = tsToChipAst(`({ a: 1, b: 2 })`);
    expect(ast.kind).toBe("paren");
    const obj = (ast as ParenNode).child as ObjectNode;
    expect(obj.kind).toBe("object");
    expect(obj.properties).toHaveLength(2);
    expect(obj.properties[0]?.key).toBe("a");
    expect(obj.properties[1]?.key).toBe("b");
  });

  it("shorthand { x } becomes a property whose value is a binding", () => {
    const ast = tsToChipAst(`({ x })`);
    expect(ast.kind).toBe("paren");
    const obj = (ast as ParenNode).child as ObjectNode;
    expect(obj.properties[0]?.key).toBe("x");
    expect(obj.properties[0]?.value.kind).toBe("binding");
  });
});

// ---------------------------------------------------------------------------
// const declarations
// ---------------------------------------------------------------------------

describe("tsToChipAst — const declarations", () => {
  it("flat const becomes a ConstNode with a BindingNode pattern", () => {
    const ast = tsToChipAst(`const x = 1;\nreturn x;`);
    expect(ast.kind).toBe("block");
    const block = ast as BlockNode;
    expect(block.statements).toHaveLength(2);
    expect(block.statements[0]?.kind).toBe("const");
    const c = block.statements[0] as ConstNode;
    expect(c.binding.kind).toBe("binding");
    expect(c.name).toBe("x");
    expect(c.initializer.kind).toBe("number");
  });

  it("object-destructured const becomes a ConstNode with an ObjPatNode pattern", () => {
    const ast = tsToChipAst(`const { a, b } = obj;\nreturn a + b;`);
    expect(ast.kind).toBe("block");
    const c = (ast as BlockNode).statements[0] as ConstNode;
    expect(c.binding.kind).toBe("objPat");
    const pat = c.binding as ObjPatNode;
    expect(pat.properties).toHaveLength(2);
    expect(pat.properties[0]?.key).toBe("a");
    expect(pat.properties[1]?.key).toBe("b");
  });

  it("renamed object destructure carries alias", () => {
    const ast = tsToChipAst(`const { tier: label } = obj;\nreturn label;`);
    const c = (ast as BlockNode).statements[0] as ConstNode;
    const pat = c.binding as ObjPatNode;
    expect(pat.properties[0]?.key).toBe("tier");
    expect(pat.properties[0]?.alias).toBe("label");
  });

  it("array-destructured const becomes an ArrPatNode preserving holes", () => {
    const ast = tsToChipAst(`const [a, , c] = arr;\nreturn a;`);
    const c = (ast as BlockNode).statements[0] as ConstNode;
    expect(c.binding.kind).toBe("arrPat");
    if (c.binding.kind === "arrPat") {
      expect(c.binding.elements).toHaveLength(3);
      expect(c.binding.elements[0]?.kind).toBe("localBinding");
      expect(c.binding.elements[1]).toBeNull();
      expect(c.binding.elements[2]?.kind).toBe("localBinding");
    }
  });

  it("`let` is rejected as an unknown", () => {
    const ast = tsToChipAst(`let x = 1;\nreturn x;`);
    expect(ast.kind).toBe("block");
    const [stmt] = (ast as BlockNode).statements;
    if (stmt === undefined) throw new Error("expected at least one statement");
    expect(stmt.kind).toBe("unknown");
  });

  it("multi-declarator const is rejected as unknown", () => {
    const ast = tsToChipAst(`const a = 1, b = 2;\nreturn a;`);
    const [stmt] = (ast as BlockNode).statements;
    if (stmt === undefined) throw new Error("expected at least one statement");
    expect(stmt.kind).toBe("unknown");
  });
});

// ---------------------------------------------------------------------------
// return statement
// ---------------------------------------------------------------------------

describe("tsToChipAst — return statement", () => {
  // A `return …;` body parses as a single non-Expression statement, so
  // the top-level node is a BlockNode wrapping the ReturnNode.
  it("return; with no argument produces a Block holding a Return with undefined argument", () => {
    const ast = tsToChipAst(`return;`);
    expect(ast.kind).toBe("block");
    const [stmt] = (ast as BlockNode).statements;
    if (stmt === undefined) throw new Error("expected at least one statement");
    expect(stmt.kind).toBe("return");
    expect((stmt as ReturnNode).argument).toBeUndefined();
  });

  it("return EXPR; produces a Block holding a Return with the expression", () => {
    const ast = tsToChipAst(`return user.role === "admin";`);
    expect(ast.kind).toBe("block");
    const [stmt] = (ast as BlockNode).statements;
    if (stmt === undefined) throw new Error("expected at least one statement");
    expect(stmt.kind).toBe("return");
    expect((stmt as ReturnNode).argument?.kind).toBe("binop");
  });
});

// ---------------------------------------------------------------------------
// Binops, unary, ternary, paren
// ---------------------------------------------------------------------------

describe("tsToChipAst — binops + unary + ternary + paren", () => {
  it("=== produces a BinopNode with op:'==='", () => {
    const ast = tsToChipAst(`a === b`);
    expect(ast.kind).toBe("binop");
    expect((ast as BinopNode).op).toBe("===");
  });

  it("&& produces a BinopNode with op:'&&'", () => {
    const ast = tsToChipAst(`a && b`);
    expect((ast as BinopNode).op).toBe("&&");
  });

  it("?? produces a BinopNode with op:'??'", () => {
    const ast = tsToChipAst(`a ?? b`);
    expect((ast as BinopNode).op).toBe("??");
  });

  it("bitwise & produces a BinopNode with op:'&'", () => {
    const ast = tsToChipAst(`a & b`);
    expect((ast as BinopNode).op).toBe("&");
  });

  it("<<, >>, >>> all map to BinopNode", () => {
    expect((tsToChipAst(`a << 1`) as BinopNode).op).toBe("<<");
    expect((tsToChipAst(`a >> 1`) as BinopNode).op).toBe(">>");
    expect((tsToChipAst(`a >>> 1`) as BinopNode).op).toBe(">>>");
  });

  it("! produces a UnaryNode with op:'!'", () => {
    const ast = tsToChipAst(`!flagged`);
    expect(ast.kind).toBe("unary");
    expect((ast as UnaryNode).op).toBe("!");
  });

  it("~ produces a UnaryNode with op:'~'", () => {
    const ast = tsToChipAst(`~x`);
    expect((ast as UnaryNode).op).toBe("~");
  });

  it("unary minus and plus", () => {
    expect((tsToChipAst(`-x`) as UnaryNode).op).toBe("-");
    expect((tsToChipAst(`+x`) as UnaryNode).op).toBe("+");
  });

  it("ternary produces a TernaryNode", () => {
    const ast = tsToChipAst(`a ? b : c`);
    expect(ast.kind).toBe("ternary");
    const t = ast as TernaryNode;
    expect(t.test.kind).toBe("binding");
    expect(t.consequent.kind).toBe("binding");
    expect(t.alternate.kind).toBe("binding");
  });

  it("(a + b) produces a ParenNode wrapping a BinopNode", () => {
    const ast = tsToChipAst(`(a + b)`);
    expect(ast.kind).toBe("paren");
    expect((ast as ParenNode).child.kind).toBe("binop");
  });
});

// ---------------------------------------------------------------------------
// Stable ids
// ---------------------------------------------------------------------------

describe("tsToChipAst — stable ids", () => {
  it("re-parsing the same source produces identical ids", () => {
    const source = `user.role === "admin" && req.method === "GET"`;
    const a = tsToChipAst(source);
    const b = tsToChipAst(source);
    expect(a.id).toBe(b.id);
    expect(a.id).toBe("$");
    // Walk both trees and check ids match in pre-order.
    const idsA = [...walkNodes(a)].map((n) => n.id);
    const idsB = [...walkNodes(b)].map((n) => n.id);
    expect(idsA).toEqual(idsB);
  });
});

// ---------------------------------------------------------------------------
// Ranges accuracy
// ---------------------------------------------------------------------------

describe("tsToChipAst — ranges", () => {
  it("the top-level node's range spans the entire source", () => {
    const source = `user.role === "admin"`;
    const ast = tsToChipAst(source);
    expect(ast.range.start).toBe(0);
    expect(ast.range.end).toBe(source.length);
  });

  it("a string literal's range matches the quoted text", () => {
    const source = `"admin"`;
    const ast = tsToChipAst(source);
    expect(ast.range.start).toBe(0);
    expect(ast.range.end).toBe(source.length);
  });

  it("leading whitespace doesn't shift node ranges past trivia", () => {
    // The first non-whitespace character is at offset 3. The binding's
    // range should start there, not at 0 (which would include the trivia).
    const source = `   user.role`;
    const ast = tsToChipAst(source);
    expect(ast.kind).toBe("path");
    if (ast.kind === "path") {
      expect(ast.root.range.start).toBe(3);
    }
  });
});

// ---------------------------------------------------------------------------
// Smoke check: complex composition stays unknown-free
// ---------------------------------------------------------------------------

describe("tsToChipAst — complex composition stays unknown-free", () => {
  it("nested macros + optional chaining + builtin + ternary", () => {
    const body = `teams.some((t) => t.permissions?.includes("read") && t.lead === user.id) ? Math.max(a, b) : 0`;
    const ast = tsToChipAst(body);
    expect(containsKind(ast, "unknown")).toBe(false);
    expectRoundTrip(body);
  });
});

// ---------------------------------------------------------------------------
// Regressions from PR #38 review feedback — chip-AST must mirror the
// compiler's actual accept set, not a superset. Each test in this block
// pins a divergence the chip view previously had.
// ---------------------------------------------------------------------------

describe("tsToChipAst — accept-set mirrors the compiler", () => {
  it("only the four macro names route to MacroNode (some/every/filter/map)", () => {
    // Compiler's `ARRAY_MACRO_MAP` in packages/compiler/src/builtins.ts
    // has exactly these four entries. CEL-native spellings like
    // `exists`/`all`/`exists_one` and JS-only spellings like
    // `find`/`reduce` are NOT in that map — calling them as methods
    // compiles to a plain method call that the compiler then rejects.
    // The chip view used to render them as `macro` chips, which made
    // the strip lie about what's supported.
    for (const m of ["some", "every", "filter", "map"]) {
      const ast = tsToChipAst(`xs.${m}((x) => x)`);
      expect(findFirstOfKind(ast, "macro")).not.toBeNull();
    }
    for (const m of ["exists", "all", "exists_one", "find", "reduce"]) {
      const ast = tsToChipAst(`xs.${m}((x) => x)`);
      // No macro chip — the call falls through to `method` so the chip
      // view's affordance matches what the compiler will accept/reject.
      expect(findFirstOfKind(ast, "macro")).toBeNull();
      expect(findFirstOfKind(ast, "method")).not.toBeNull();
    }
  });

  it("only String/Number/Boolean are recognized as capitalized JS-cast builtins", () => {
    // The compiler's `TYPE_CAST_MAP` in packages/compiler/src/visit.ts
    // accepts only these three. `Int`/`Uint` are not in the map — the
    // compiler would report them as unbound identifiers, so the chip
    // view shouldn't visually claim they're supported.
    for (const cast of ["String", "Number", "Boolean"]) {
      const ast = tsToChipAst(`${cast}(x)`);
      const call = findFirstOfKind(ast, "builtinCall");
      expect(call?.flavor).toBe("cast");
    }
    for (const notCast of ["Int", "Uint"]) {
      const ast = tsToChipAst(`${notCast}(x)`);
      // Should NOT be a builtinCall — falls through to a regular call
      // against a (non-whitelisted) identifier.
      expect(findFirstOfKind(ast, "builtinCall")).toBeNull();
    }
  });

  it("lowercase int/double/uint route to cast builtins (compiler whitelists them)", () => {
    // Per `WHITELISTED_BUILTINS` in packages/compiler/src/builtins.ts.
    // These are the explicit CEL cast spellings authors can reach for
    // when they want narrower numeric types.
    for (const cast of ["int", "double", "uint"]) {
      const ast = tsToChipAst(`${cast}(x)`);
      const call = findFirstOfKind(ast, "builtinCall");
      expect(call?.flavor).toBe("cast");
    }
  });

  it("the identifier `undefined` is not styled as a library ident", () => {
    // The compiler treats `undefined` as an unbound identifier (CEL007).
    // Styling it as a known library reference (`ident`) in chip view
    // would mislead authors into thinking it's supported. It should
    // fall through to the default `binding` path so the chip looks like
    // any other unrecognized name and the user gets a clear signal from
    // the compiler diagnostic that follows.
    const ast = tsToChipAst(`x === undefined`);
    // The `undefined` reference is the RHS of the binop.
    if (ast.kind !== "binop") throw new Error("expected binop root");
    expect(ast.right.kind).toBe("binding");
    if (ast.right.kind !== "binding") throw new Error("unreachable");
    expect(ast.right.text).toBe("undefined");
  });
});
