/**
 * Tests for path-derived chip ids.
 *
 * Two properties matter:
 *   1. Building the same AST twice yields identical ids (stability).
 *   2. The root id is `$`; every descendant id starts with `$.` or `$[…]`.
 */

import { describe, expect, it } from "vitest";

import { computeIds } from "./ids.js";
import { sampleAltAst, sampleAst } from "./samples.js";
import type { ChipNode } from "./types.js";

function collectIds(node: ChipNode, out: string[] = []): string[] {
  out.push(node.id);
  switch (node.kind) {
    case "binop":
      collectIds(node.left, out);
      collectIds(node.right, out);
      break;
    case "unary":
      collectIds(node.argument, out);
      break;
    case "ternary":
      collectIds(node.test, out);
      collectIds(node.consequent, out);
      collectIds(node.alternate, out);
      break;
    case "paren":
      collectIds(node.child, out);
      break;
    case "arrow":
      for (const p of node.params) collectIds(p, out);
      collectIds(node.body, out);
      break;
    case "call":
      collectIds(node.callee, out);
      for (const a of node.args) collectIds(a, out);
      break;
    case "method":
      collectIds(node.receiver, out);
      for (const a of node.args) collectIds(a, out);
      break;
    case "macro":
      collectIds(node.receiver, out);
      collectIds(node.callback, out);
      break;
    case "builtinCall":
      for (const a of node.args) collectIds(a, out);
      break;
    case "path":
      collectIds(node.root, out);
      for (const seg of node.segments) {
        out.push(seg.id);
        if (seg.kind === "indexSeg") collectIds(seg.index, out);
      }
      break;
    case "array":
      for (const e of node.elements) collectIds(e, out);
      break;
    case "object":
      for (const p of node.properties) collectIds(p, out);
      break;
    case "objProp":
      collectIds(node.value, out);
      break;
    case "objPat":
      for (const p of node.properties) out.push(p.id);
      break;
    case "arrPat":
      for (const e of node.elements) {
        if (e !== null) collectIds(e, out);
      }
      break;
    case "const":
      collectIds(node.binding, out);
      collectIds(node.initializer, out);
      break;
    case "return":
      if (node.argument !== undefined) collectIds(node.argument, out);
      break;
    case "block":
      for (const s of node.statements) collectIds(s, out);
      break;
    case "switch":
      collectIds(node.discriminant, out);
      for (const c of node.cases) {
        out.push(c.id);
        if (c.test !== undefined) collectIds(c.test, out);
        for (const s of c.consequent) collectIds(s, out);
      }
      break;
    case "forOf":
      collectIds(node.binding, out);
      collectIds(node.iterable, out);
      collectIds(node.body, out);
      break;
    case "forIn":
      collectIds(node.binding, out);
      collectIds(node.object, out);
      collectIds(node.body, out);
      break;
    case "iife":
      collectIds(node.arrow, out);
      for (const a of node.args) collectIds(a, out);
      break;
    case "typeofNarrow":
      collectIds(node.operand, out);
      break;
    // Leaves
    case "ctx":
    case "ident":
    case "binding":
    case "localBinding":
    case "param":
    case "string":
    case "number":
    case "bool":
    case "null":
    case "template":
    case "objPatProp":
    case "unknown":
      break;
  }
  return out;
}

function freshSampleAst(): ChipNode {
  return computeIds({
    id: "",
    kind: "binop",
    op: "===",
    range: { start: 0, end: 21 },
    left: {
      id: "",
      kind: "path",
      range: { start: 0, end: 9 },
      root: {
        id: "",
        kind: "binding",
        text: "user",
        range: { start: 0, end: 4 },
      },
      segments: [
        {
          id: "",
          kind: "memberSeg",
          text: "role",
          optional: false,
          range: { start: 4, end: 9 },
        },
      ],
    },
    right: {
      id: "",
      kind: "string",
      value: "admin",
      range: { start: 14, end: 21 },
    },
  });
}

describe("computeIds", () => {
  it("assigns $ to the root node", () => {
    expect(sampleAst.id).toBe("$");
  });

  it("uses path-derived ids descending into structural fields", () => {
    // For the `user.role === "admin"` AST the root is a binop:
    //   $ — binop
    //   $.left — path
    //   $.left.root — binding "user"
    //   $.left.segments[0] — memberSeg "role"
    //   $.right — string "admin"
    if (sampleAst.kind !== "binop") {
      throw new Error("Expected sampleAst to be a binop");
    }
    expect(sampleAst.left.id).toBe("$.left");
    expect(sampleAst.right.id).toBe("$.right");
    if (sampleAst.left.kind !== "path") {
      throw new Error("Expected left child to be a path");
    }
    expect(sampleAst.left.root.id).toBe("$.left.root");
    expect(sampleAst.left.segments[0]?.id).toBe("$.left.segments[0]");
  });

  it("is stable — building the same AST twice yields identical ids", () => {
    const a = freshSampleAst();
    const b = freshSampleAst();
    expect(collectIds(a)).toEqual(collectIds(b));
  });

  it("produces unique ids across the tree (sample 1)", () => {
    const ids = collectIds(sampleAst);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("produces unique ids across the tree (sample 2)", () => {
    const ids = collectIds(sampleAltAst);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("does not mutate the input tree", () => {
    const input: ChipNode = {
      id: "",
      kind: "bool",
      value: true,
      range: { start: 0, end: 4 },
    };
    computeIds(input);
    expect(input.id).toBe("");
  });

  // Regression: duplicate object-literal keys must produce distinct ids.
  // `{ a: 1, a: 2 }` is legal JS — `assignObject` previously keyed both
  // properties by `properties[a]`, colliding the id (and breaking React's
  // key invariant). First occurrence keeps the bare key; subsequent
  // occurrences get a `~N` suffix.
  it("disambiguates duplicate object-literal keys", () => {
    const input: ChipNode = {
      id: "",
      kind: "object",
      groupId: "g",
      range: { start: 0, end: 0 },
      properties: [
        {
          id: "",
          kind: "objProp",
          key: "a",
          computed: false,
          value: { id: "", kind: "number", value: 1, raw: "1", range: { start: 0, end: 0 } },
          range: { start: 0, end: 0 },
        },
        {
          id: "",
          kind: "objProp",
          key: "a",
          computed: false,
          value: { id: "", kind: "number", value: 2, raw: "2", range: { start: 0, end: 0 } },
          range: { start: 0, end: 0 },
        },
      ],
    };
    const out = computeIds(input);
    if (out.kind !== "object") throw new Error("expected object");
    const ids = out.properties.map((p) => p.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids[0]).toBe("$.properties[a]");
    expect(ids[1]).toBe("$.properties[a~1]");
  });
});
