/**
 * Tests for parseContextKeys.
 *
 * @see ../context-keys.ts
 */

import { describe, expect, it } from "vitest";
import { parseContextKeys } from "./context-keys";

describe("parseContextKeys", () => {
  it("returns top-level keys of a `type Context = { … }` declaration", () => {
    expect(
      parseContextKeys(`type Context = { user: { role: string }; req: { method: string } };`),
    ).toEqual(["user", "req"]);
  });

  it("handles a leading `export` modifier", () => {
    expect(
      parseContextKeys(
        `export type Context = { foo: number; bar: string; baz: boolean };`,
      ),
    ).toEqual(["foo", "bar", "baz"]);
  });

  it("handles the interface form", () => {
    expect(
      parseContextKeys(`interface Context { foo: number; bar: string }`),
    ).toEqual(["foo", "bar"]);
  });

  it("handles an exported interface", () => {
    expect(
      parseContextKeys(`export interface Context { a: number; b: string }`),
    ).toEqual(["a", "b"]);
  });

  it("preserves the source order of the fields", () => {
    expect(
      parseContextKeys(
        `type Context = { z: number; a: string; m: boolean };`,
      ),
    ).toEqual(["z", "a", "m"]);
  });

  it("includes optional fields", () => {
    expect(
      parseContextKeys(`type Context = { user?: { role: string }; req: { method: string } };`),
    ).toEqual(["user", "req"]);
  });

  it("includes readonly fields", () => {
    expect(
      parseContextKeys(`type Context = { readonly foo: number; readonly bar: string };`),
    ).toEqual(["foo", "bar"]);
  });

  it("skips index signatures", () => {
    expect(
      parseContextKeys(`type Context = { [key: string]: number; explicit: boolean };`),
    ).toEqual(["explicit"]);
  });

  it("returns [] for a union top-level shape", () => {
    // Union members might have different keys; destructuring isn't safe.
    expect(
      parseContextKeys(`type Context = { kind: "a"; a: number } | { kind: "b"; b: string };`),
    ).toEqual([]);
  });

  it("returns [] for an intersection top-level shape", () => {
    expect(
      parseContextKeys(`type Context = { a: number } & { b: string };`),
    ).toEqual([]);
  });

  it("returns [] when no `Context` type is declared", () => {
    expect(
      parseContextKeys(`type Other = { a: number };`),
    ).toEqual([]);
  });

  it("returns [] for an empty string", () => {
    expect(parseContextKeys("")).toEqual([]);
  });

  it("returns [] for whitespace-only input", () => {
    expect(parseContextKeys("   \n\t  \n")).toEqual([]);
  });

  it("returns [] for malformed input without throwing", () => {
    // TypeScript's parser is permissive — most "malformed" input still
    // parses as something. The contract is: no exception, just `[]`.
    expect(parseContextKeys(`type Context = {{{`)).toEqual([]);
  });

  it("includes quoted keys when they're valid identifiers", () => {
    expect(
      parseContextKeys(`type Context = { "foo": number; "bar_baz": string };`),
    ).toEqual(["foo", "bar_baz"]);
  });

  it("skips quoted keys that aren't valid identifiers", () => {
    // We can't safely destructure `const { "user-name": v } = ctx;` without
    // synthesizing a rename — keep synthesis predictable and skip these.
    expect(
      parseContextKeys(`type Context = { "user-name": string; valid: number };`),
    ).toEqual(["valid"]);
  });

  it("handles a Context type defined alongside unrelated declarations", () => {
    expect(
      parseContextKeys(
        `type Foo = number;\n` +
          `type Context = { a: Foo; b: string };\n` +
          `type Bar = boolean;`,
      ),
    ).toEqual(["a", "b"]);
  });

  it("handles nested type literals as field types", () => {
    expect(
      parseContextKeys(
        `type Context = { user: { name: string; roles: string[] }; flags: Record<string, boolean> };`,
      ),
    ).toEqual(["user", "flags"]);
  });

  it("returns [] for generic Context types (we don't instantiate)", () => {
    // A generic Context type doesn't have concrete members without an
    // instantiation. The parser walks to the body, sees a TypeReference,
    // and bails — destructuring would risk picking up members that don't
    // exist on the eventual concrete type.
    expect(parseContextKeys(`type Context<T> = T;`)).toEqual([]);
  });
});
