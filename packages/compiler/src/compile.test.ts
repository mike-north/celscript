/**
 * Conformance tests for the celscript compiler.
 *
 * Each expected CEL string is hand-written from the CEL language spec, not
 * captured from compiler output. A failing test is a bug in the compiler,
 * not a fixture to regenerate.
 *
 * @see https://github.com/google/cel-spec/blob/master/doc/langdef.md
 */
import { describe, expect, it } from "vitest";
import { compile, DIAGNOSTIC_CODES } from "./index.js";

function compileExpr(expr: string) {
  const source = `import { expr } from "@celscript/core";\nexport default expr((ctx) => ${expr});`;
  return compile(source);
}

function celOf(expr: string): string {
  const r = compileExpr(expr);
  if (r.zones[0]?.cel == null) {
    throw new Error(
      `compile failed: ${r.diagnostics.map((d) => `[${d.code}] ${d.message}`).join("; ")}`
    );
  }
  return r.zones[0].cel;
}

describe("compile — literals", () => {
  it("emits integer literal as CEL int", () => {
    expect(celOf("42")).toBe("42");
  });
  it("emits string literal as CEL double-quoted string", () => {
    expect(celOf('"hi"')).toBe('"hi"');
  });
  it("emits boolean and null literals", () => {
    expect(celOf("true")).toBe("true");
    expect(celOf("false")).toBe("false");
    expect(celOf("null")).toBe("null");
  });
  it("emits array literals", () => {
    expect(celOf("[1, 2, 3]")).toBe("[1, 2, 3]");
  });
  it("emits object literals with double-quoted keys", () => {
    expect(celOf('({ a: 1, b: "x" })')).toBe('({"a": 1, "b": "x"})');
  });
});

describe("compile — context access", () => {
  it("strips the bound context parameter from member chains", () => {
    expect(celOf("ctx.user.role")).toBe("user.role");
  });
  it("preserves array indexing", () => {
    expect(celOf("ctx.items[0]")).toBe("items[0]");
  });
});

describe("compile — operators", () => {
  it("rewrites strict equality to CEL ==", () => {
    expect(celOf('ctx.role === "admin"')).toBe('role == "admin"');
  });
  it("rewrites strict inequality to CEL !=", () => {
    expect(celOf('ctx.role !== "admin"')).toBe('role != "admin"');
  });
  it("preserves logical and/or/not", () => {
    expect(celOf("ctx.a && ctx.b")).toBe("a && b");
    expect(celOf("ctx.a || ctx.b")).toBe("a || b");
    expect(celOf("!ctx.a")).toBe("!a");
  });
  it("preserves arithmetic", () => {
    expect(celOf("ctx.a + ctx.b * 2")).toBe("a + b * 2");
  });
  it("preserves comparisons", () => {
    expect(celOf("ctx.age >= 18")).toBe("age >= 18");
  });
});

describe("compile — `in` operator", () => {
  it("accepts `key in objectLiteral` for key-presence check", () => {
    // JS and CEL both check key membership on an object/map → semantics match.
    expect(celOf('"foo" in { foo: 1, bar: 2 }')).toBe('"foo" in {"foo": 1, "bar": 2}');
  });
  it("accepts `key in ctx.someObject` for key-presence check", () => {
    expect(celOf('"foo" in ctx.config')).toBe('"foo" in config');
  });
  it("passes `in` through for context-variable RHS (caller takes responsibility for the operand's shape)", () => {
    expect(celOf('"admin" in ctx.roles')).toBe('"admin" in roles');
  });
  it("rejects `val in [array literal]` and points to .includes()", () => {
    const r = compileExpr('"admin" in ["admin", "user"]');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.IN_OVER_ARRAY)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
});

describe("compile — conditional", () => {
  it("emits ternary in CEL syntax", () => {
    expect(celOf("ctx.a ? 1 : 2")).toBe("a ? 1 : 2");
  });
});

describe("compile — array .includes()", () => {
  it("compiles arr.includes(literal) to `literal in arr`", () => {
    expect(celOf('ctx.roles.includes("admin")')).toBe('"admin" in roles');
  });
  it("supports a context-variable LHS", () => {
    expect(celOf("ctx.allowed.includes(ctx.role)")).toBe("role in allowed");
  });
  it("supports an array-literal receiver", () => {
    expect(celOf('["foo", "bar", "baz"].includes("bar")')).toBe(
      '"bar" in ["foo", "bar", "baz"]'
    );
  });
  it("composes with logical operators", () => {
    expect(celOf('ctx.tags.includes("featured") && ctx.role === "admin"')).toBe(
      '"featured" in tags && role == "admin"'
    );
  });
  it("rejects a zero-argument .includes()", () => {
    const r = compileExpr("ctx.roles.includes()");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
  });
  it("rejects a callback-style .includes()", () => {
    const r = compileExpr('ctx.roles.includes(r => r === "admin")');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
  });
});

describe("compile — array macros", () => {
  it("compiles .some to exists()", () => {
    expect(celOf('ctx.roles.some(r => r === "admin")')).toBe('roles.exists(r, r == "admin")');
  });
  it("compiles .every to all()", () => {
    expect(celOf("ctx.nums.every(n => n > 0)")).toBe("nums.all(n, n > 0)");
  });
  it("compiles .filter to filter()", () => {
    expect(celOf("ctx.nums.filter(n => n > 0)")).toBe("nums.filter(n, n > 0)");
  });
  it("compiles .map to map()", () => {
    expect(celOf("ctx.nums.map(n => n * 2)")).toBe("nums.map(n, n * 2)");
  });
});

describe("compile — builtins", () => {
  it("compiles size()", () => {
    expect(celOf("size(ctx.items)")).toBe("size(items)");
  });
  it("compiles matches()", () => {
    expect(celOf('matches(ctx.s, "^foo")')).toBe('matches(s, "^foo")');
  });
});

describe("compile — negative cases", () => {
  it("rejects == and emits LOOSE_EQUALITY", () => {
    const r = compileExpr('ctx.role == "admin"');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.LOOSE_EQUALITY)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects regex literals", () => {
    const r = compileExpr("/foo/.test(ctx.s)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.REGEX_LITERAL)).toBe(true);
  });
  it("rejects template literals with interpolations", () => {
    const r = compileExpr("`hi ${ctx.name}`");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)).toBe(
      true
    );
  });
  it("rejects unknown identifiers", () => {
    const r = compileExpr("unknownThing");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.UNBOUND_IDENTIFIER)).toBe(true);
  });
  it("rejects .find() with UNSUPPORTED_ARRAY_METHOD", () => {
    const r = compileExpr("ctx.items.find(x => x > 0)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD)).toBe(
      true
    );
  });
  it("rejects arbitrary function calls", () => {
    const r = compileExpr("Math.max(ctx.a, ctx.b)");
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.NON_WHITELISTED_CALL ||
          d.code === DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD ||
          d.code === DIAGNOSTIC_CODES.UNBOUND_IDENTIFIER
      )
    ).toBe(true);
  });
});

describe("compile — entry-point detection", () => {
  it("finds the snippet via `export default expr(...)`", () => {
    const src = `
      import { expr } from "@celscript/core";
      export type Context = { x: number };
      export default expr<Context>((ctx) => ctx.x === 1);
    `;
    const r = compile(src);
    expect(r.zones).toHaveLength(1);
    expect(r.zones[0]?.cel).toBe("x == 1");
  });

  it("ignores a `expr(...)` call that isn't the default export", () => {
    const src = `
      import { expr } from "@celscript/core";
      const unused = expr((ctx) => ctx.x === 1);
    `;
    const r = compile(src);
    expect(r.zones).toHaveLength(0);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.INVALID_ZONE_SHAPE)).toBe(true);
  });

  it("emits INVALID_ZONE_SHAPE when no snippet is found", () => {
    const r = compile(`const x = 1;`);
    expect(r.zones).toHaveLength(0);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.INVALID_ZONE_SHAPE)).toBe(true);
  });
});
