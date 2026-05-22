/**
 * Tests for the chip-AST type surface.
 *
 * The main test of interest here is the exhaustiveness check: a switch over
 * `ChipNode["kind"]` that calls `assertNever` in the default branch. If
 * any kind is added to `ChipNode` without being handled, the switch's
 * `default` reaches an argument that is no longer typed `never` and the
 * compiler rejects the file.
 *
 * This file relies on the test runner type-checking the source — Vitest
 * imports via tsx/Vite, so a type error here surfaces as a compile failure
 * during the test run.
 */

import { describe, expect, it } from "vitest";

import { type ChipNode, assertNever } from "./types.js";

/**
 * Returns `true` for every kind, `false` for none — the value isn't what
 * we care about; the test is that this function typechecks. Adding a new
 * `ChipNode` member without extending this switch will produce a compile
 * error on the `default` branch.
 */
function describeKind(node: ChipNode): string {
  switch (node.kind) {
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
      return "leaf";
    case "path":
    case "binop":
    case "unary":
    case "ternary":
    case "paren":
    case "arrow":
    case "call":
    case "method":
    case "macro":
    case "builtinCall":
    case "array":
    case "object":
    case "objProp":
    case "objPat":
    case "objPatProp":
    case "arrPat":
    case "const":
    case "return":
    case "block":
      return "tier-1-structural";
    case "switch":
    case "forOf":
    case "forIn":
    case "iife":
    case "typeofNarrow":
      return "tier-3";
    case "unknown":
      return "unknown";
    default:
      return assertNever(node);
  }
}

describe("ChipNode taxonomy", () => {
  it("exhaustively classifies every leaf kind", () => {
    expect(
      describeKind({
        id: "$",
        kind: "ctx",
        range: { start: 0, end: 3 },
      }),
    ).toBe("leaf");
    expect(
      describeKind({
        id: "$",
        kind: "string",
        value: "hi",
        range: { start: 0, end: 4 },
      }),
    ).toBe("leaf");
  });

  it("exhaustively classifies tier-1 structural kinds", () => {
    expect(
      describeKind({
        id: "$",
        kind: "paren",
        groupId: "g",
        range: { start: 0, end: 2 },
        child: {
          id: "$.child",
          kind: "bool",
          value: true,
          range: { start: 1, end: 5 },
        },
      }),
    ).toBe("tier-1-structural");
  });

  it("classifies tier-3 placeholders separately", () => {
    expect(
      describeKind({
        id: "$",
        kind: "iife",
        tier: 3,
        groupId: "g",
        range: { start: 0, end: 10 },
        arrow: {
          id: "$.arrow",
          kind: "arrow",
          groupId: "ga",
          params: [],
          range: { start: 0, end: 6 },
          body: {
            id: "$.arrow.body",
            kind: "bool",
            value: true,
            range: { start: 6, end: 10 },
          },
        },
        args: [],
      }),
    ).toBe("tier-3");
  });

  it("classifies unknown as its own bucket", () => {
    expect(
      describeKind({
        id: "$",
        kind: "unknown",
        source: "???",
        reason: "test",
        range: { start: 0, end: 3 },
      }),
    ).toBe("unknown");
  });

  it("assertNever throws when called at runtime with a real value", () => {
    // The function should never reach runtime in well-typed code, but if
    // some consumer bypasses the type system the error message must be
    // informative for debugging.
    // @ts-expect-error — intentionally widening to test runtime behavior.
    expect(() => assertNever({ kind: "synthetic" })).toThrow(
      /Non-exhaustive ChipNode handling/,
    );
  });
});
