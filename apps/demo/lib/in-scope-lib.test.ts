/**
 * Tests for generateInScopeLib.
 *
 * @see ../in-scope-lib.ts
 */

import { describe, expect, it } from "vitest";
import { generateInScopeLib, LIB_PATH } from "./in-scope-lib";

describe("generateInScopeLib", () => {
  it("declares one `const` per top-level Context key", () => {
    const lib = generateInScopeLib(
      `type Context = { user: { role: string }; req: { method: string } };`,
    );

    expect(lib.keys).toEqual(["user", "req"]);
    expect(lib.path).toBe(LIB_PATH);
    expect(lib.text).toContain(`const user: Context["user"];`);
    expect(lib.text).toContain(`const req: Context["req"];`);
    expect(lib.text).toContain(`const ctx: Context;`);
  });

  it("inlines the user's Context type so the indexed-access references resolve", () => {
    // Without inlining, `Context["user"]` would resolve to `any` in the
    // Body editor's scope. Inlining keeps autocomplete sharp.
    const lib = generateInScopeLib(
      `type Context = { user: { role: string } };`,
    );
    expect(lib.text).toContain(`type Context = { user: { role: string } };`);
  });

  it("wraps the declarations in `declare global` so they're not module-scoped", () => {
    // The Body editor is treated as a script file; top-level `const`s
    // would be module-scoped without the wrapper, defeating the in-scope
    // effect.
    const lib = generateInScopeLib(`type Context = { a: number };`);
    expect(lib.text).toContain(`declare global {`);
    expect(lib.text).toContain(`}`);
  });

  it("handles an interface form", () => {
    const lib = generateInScopeLib(`interface Context { a: number; b: string }`);
    expect(lib.keys).toEqual(["a", "b"]);
    expect(lib.text).toContain(`interface Context { a: number; b: string }`);
    expect(lib.text).toContain(`const a: Context["a"];`);
    expect(lib.text).toContain(`const b: Context["b"];`);
  });

  it("returns an empty-context lib when no Context type is found", () => {
    const lib = generateInScopeLib(`type Other = { a: number };`);
    expect(lib.keys).toEqual([]);
    expect(lib.text).toContain(`const ctx: unknown;`);
    expect(lib.text).not.toContain(`const a:`);
  });

  it("returns an empty-context lib for empty input", () => {
    const lib = generateInScopeLib("");
    expect(lib.keys).toEqual([]);
    expect(lib.text).toContain(`const ctx: unknown;`);
  });

  it("returns an empty-context lib for a union top-level shape", () => {
    // parseContextKeys returns [] for unions; the lib still declares
    // `ctx` so the Body editor doesn't underline `ctx.foo` as undefined.
    const lib = generateInScopeLib(
      `type Context = { kind: "a"; a: number } | { kind: "b"; b: string };`,
    );
    expect(lib.keys).toEqual([]);
    // Context type is still spliced — the user's Body editor may still
    // reference `ctx`, which we want typed correctly.
    expect(lib.text).toContain(`const ctx: Context;`);
  });

  it("survives malformed input without throwing", () => {
    expect(() => generateInScopeLib(`type Context = {{{`)).not.toThrow();
  });

  it("uses a stable LIB_PATH so Monaco can replace the lib in place", () => {
    // Mounting a new extra-lib at the same path replaces the previous
    // version atomically. If LIB_PATH varied per call, old declarations
    // would linger and confuse the Body editor's type system.
    const a = generateInScopeLib(`type Context = { a: number };`);
    const b = generateInScopeLib(`type Context = { b: string };`);
    expect(a.path).toBe(b.path);
    expect(a.path).toBe(LIB_PATH);
  });
});
