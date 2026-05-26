/**
 * Tests for `flattenForRender` and the sample data.
 *
 * Coverage:
 *   - Shape invariants on the samples: every `groupId` referenced by a
 *     `groupIds` chain or by a `pairId` resolves to a defining node, and no
 *     `unknown` chips appear (samples are hand-authored to use Tier 1 only).
 *   - Token count matches a hand-computed expected value.
 *   - Concatenated `.text` round-trips back to the source TS (modulo
 *     whitespace) — verifies the flatten emits exactly the right tokens
 *     in exactly the right order.
 */

import { describe, expect, it } from "vitest";

import { flattenForRender, type RenderToken } from "./flatten.js";
import {
  sampleAltAst,
  sampleAltAstSource,
  sampleAst,
  sampleAstSource,
} from "./samples.js";
import type { ChipNode } from "./types.js";

/**
 * Reconstruct the source-style text from a token stream. Member-segment
 * and method tokens carry their connector (`.` or `?.`) in a separate
 * `connector` field — the renderer paints it adjacent to the segment, so
 * the source-equivalent reconstruction has to prepend it explicitly.
 */
function joinTokenText(tokens: readonly RenderToken[]): string {
  return tokens
    .map((t) => `${t.connector ?? ""}${t.text}`)
    .join(" ");
}

function collectGroupIds(node: ChipNode, into: Set<string>): void {
  // Every node kind that defines a `groupId` field — these are the
  // structural groups (parens, calls, arrows, arrays, objects, macros,
  // builtins, iife). Anywhere a token's `groupIds` chain references one
  // of these, there must be a matching defining node.
  switch (node.kind) {
    case "paren":
    case "arrow":
    case "call":
    case "method":
    case "macro":
    case "builtinCall":
    case "array":
    case "object":
    case "iife":
      into.add(node.groupId);
      break;
    default:
      break;
  }
  // Recurse into structural children.
  switch (node.kind) {
    case "binop":
      collectGroupIds(node.left, into);
      collectGroupIds(node.right, into);
      break;
    case "unary":
      collectGroupIds(node.argument, into);
      break;
    case "ternary":
      collectGroupIds(node.test, into);
      collectGroupIds(node.consequent, into);
      collectGroupIds(node.alternate, into);
      break;
    case "paren":
      collectGroupIds(node.child, into);
      break;
    case "arrow":
      collectGroupIds(node.body, into);
      break;
    case "call":
      collectGroupIds(node.callee, into);
      for (const a of node.args) collectGroupIds(a, into);
      break;
    case "method":
      collectGroupIds(node.receiver, into);
      for (const a of node.args) collectGroupIds(a, into);
      break;
    case "macro":
      collectGroupIds(node.receiver, into);
      collectGroupIds(node.callback, into);
      break;
    case "builtinCall":
      for (const a of node.args) collectGroupIds(a, into);
      break;
    case "array":
      for (const e of node.elements) collectGroupIds(e, into);
      break;
    case "object":
      for (const p of node.properties) collectGroupIds(p.value, into);
      break;
    case "path":
      collectGroupIds(node.root, into);
      for (const seg of node.segments) {
        if (seg.kind === "indexSeg") collectGroupIds(seg.index, into);
      }
      break;
    case "const":
      collectGroupIds(node.initializer, into);
      break;
    case "return":
      if (node.argument !== undefined) collectGroupIds(node.argument, into);
      break;
    case "block":
      for (const s of node.statements) collectGroupIds(s, into);
      break;
    default:
      break;
  }
}

function containsUnknown(node: ChipNode): boolean {
  if (node.kind === "unknown") return true;
  switch (node.kind) {
    case "binop":
      return containsUnknown(node.left) || containsUnknown(node.right);
    case "unary":
      return containsUnknown(node.argument);
    case "ternary":
      return (
        containsUnknown(node.test) ||
        containsUnknown(node.consequent) ||
        containsUnknown(node.alternate)
      );
    case "paren":
      return containsUnknown(node.child);
    case "path":
      return (
        containsUnknown(node.root) ||
        node.segments.some(
          (s) => s.kind === "indexSeg" && containsUnknown(s.index),
        )
      );
    case "arrow":
      return containsUnknown(node.body);
    case "call":
      return (
        containsUnknown(node.callee) || node.args.some(containsUnknown)
      );
    case "method":
      return (
        containsUnknown(node.receiver) || node.args.some(containsUnknown)
      );
    case "macro":
      return (
        containsUnknown(node.receiver) || containsUnknown(node.callback)
      );
    case "builtinCall":
      return node.args.some(containsUnknown);
    case "array":
      return node.elements.some(containsUnknown);
    case "object":
      return node.properties.some((p) => containsUnknown(p.value));
    default:
      return false;
  }
}

describe("flattenForRender — sample shape invariants", () => {
  it.each([
    ["sampleAst", sampleAst],
    ["sampleAltAst", sampleAltAst],
  ])("%s contains no unknown chips", (_name, ast) => {
    expect(containsUnknown(ast)).toBe(false);
  });

  it.each([
    ["sampleAst", sampleAst],
    ["sampleAltAst", sampleAltAst],
  ])(
    "%s — every groupId referenced by a token chain is defined",
    (_name, ast) => {
      const defined = new Set<string>();
      collectGroupIds(ast, defined);
      const tokens = flattenForRender(ast);
      for (const tok of tokens) {
        for (const g of tok.groupIds) {
          expect(defined.has(g)).toBe(true);
        }
        if (tok.groupId !== undefined) {
          expect(defined.has(tok.groupId)).toBe(true);
        }
      }
    },
  );

  it.each([
    ["sampleAst", sampleAst],
    ["sampleAltAst", sampleAltAst],
  ])("%s — every pairId resolves to an existing token", (_name, ast) => {
    const tokens = flattenForRender(ast);
    const tokenIds = new Set(tokens.map((t) => t.id));
    for (const tok of tokens) {
      if (tok.pairId !== undefined) {
        expect(tokenIds.has(tok.pairId)).toBe(true);
      }
    }
  });
});

describe("flattenForRender — token counts and text round-trip", () => {
  it("sampleAst produces the expected token sequence", () => {
    // `user . role === "admin"` →
    // [binding "user", memberSeg "role", op "===", string "\"admin\""]
    const tokens = flattenForRender(sampleAst);
    expect(tokens).toHaveLength(4);
    expect(tokens.map((t) => t.kind)).toEqual([
      "binding",
      "memberSeg",
      "op",
      "string",
    ]);
    expect(tokens.map((t) => t.text)).toEqual([
      "user",
      "role",
      "===",
      '"admin"',
    ]);
  });

  it("sampleAltAst produces the expected token sequence", () => {
    // `user.age >= 18 && req.method === "GET"` →
    // [binding "user", memberSeg "age", op ">=", number "18",
    //  op "&&",
    //  binding "req", memberSeg "method", op "===", string "\"GET\""]
    const tokens = flattenForRender(sampleAltAst);
    expect(tokens).toHaveLength(9);
    expect(tokens.map((t) => t.kind)).toEqual([
      "binding",
      "memberSeg",
      "op",
      "number",
      "op",
      "binding",
      "memberSeg",
      "op",
      "string",
    ]);
  });

  it("concatenated token text round-trips to the source (modulo whitespace) — sample 1", () => {
    // The renderer paints connectors (`.`, `?.`) adjacent to their segment
    // chip, so a whitespace-stripped round-trip is the right invariant —
    // significant whitespace in the source is purely cosmetic.
    const tokens = flattenForRender(sampleAst);
    expect(stripWhitespace(joinTokenText(tokens))).toBe(
      stripWhitespace(sampleAstSource),
    );
  });

  it("concatenated token text round-trips to the source (modulo whitespace) — sample 2", () => {
    const tokens = flattenForRender(sampleAltAst);
    expect(stripWhitespace(joinTokenText(tokens))).toBe(
      stripWhitespace(sampleAltAstSource),
    );
  });

  // Regression: optional index segments must encode the `?.` marker on
  // the `connector` field, not duplicated into `text`. Previously
  // `text: "?.[", connector: "?."` produced double-rendered `?.?.[`
  // when a renderer prepended the connector.
  it("optional index segment carries `?.` once — connector only, not text", () => {
    const ast: ChipNode = {
      id: "",
      kind: "path",
      range: { start: 0, end: 10 },
      root: {
        id: "",
        kind: "binding",
        text: "arr",
        range: { start: 0, end: 3 },
      },
      segments: [
        {
          id: "$.segments[0]",
          kind: "indexSeg",
          optional: true,
          range: { start: 3, end: 6 },
          index: {
            id: "$.segments[0].index",
            kind: "number",
            value: 0,
            raw: "0",
            range: { start: 5, end: 6 },
          },
        },
      ],
    };
    const tokens = flattenForRender(ast);
    const open = tokens.find((t) => t.id.endsWith(":open"));
    expect(open?.text).toBe("[");
    expect(open?.connector).toBe("?.");
    // Joined source (whitespace stripped): `arr?.[0]` — single `?.`.
    expect(stripWhitespace(joinTokenText(tokens))).toBe("arr?.[0]");
  });

  // Regression: `LocalBindingNode` flattens to a `kind: "binding"` token
  // (same chip styling as a destructured ctx key) but must carry an
  // `isLocal: true` flag so the inspector/tooltip can paint the right
  // "pattern local" vs. "destructured ctx key" semantics. A plain
  // `BindingNode` must NOT carry the flag.
  it("emits `isLocal: true` for localBinding tokens and omits it for binding", () => {
    const tokens = flattenForRender({
      id: "$",
      kind: "localBinding",
      text: "label",
      range: { start: 0, end: 5 },
    });
    expect(tokens).toHaveLength(1);
    expect(tokens[0]?.kind).toBe("binding");
    expect(tokens[0]?.isLocal).toBe(true);

    const ctxKey = flattenForRender({
      id: "$",
      kind: "binding",
      text: "user",
      range: { start: 0, end: 4 },
    });
    expect(ctxKey).toHaveLength(1);
    expect(ctxKey[0]?.kind).toBe("binding");
    expect(ctxKey[0]?.isLocal).toBeUndefined();
  });
});

function stripWhitespace(s: string): string {
  return s.replace(/\s+/g, "");
}
