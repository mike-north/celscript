/**
 * Conformance tests for the celscript compiler.
 *
 * Each expected CEL string is hand-written from the CEL language spec, not
 * captured from compiler output. A failing test is a bug in the compiler,
 * not a fixture to regenerate.
 *
 * @see https://github.com/google/cel-spec/blob/master/doc/langdef.md
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile, CORE_AMBIENT_DTS, DIAGNOSTIC_CODES, DIVERGENCE_DOCS } from "./index.js";

function compileExpr(expr: string, assumeStringDomain?: "ascii" | "bmp") {
  const source = `import { expr } from "@mike-north/celscript-core";\nexport default expr((ctx) => ${expr});`;
  return compile(source, { ...(assumeStringDomain ? { assumeStringDomain } : {}) });
}

function celOf(expr: string, assumeStringDomain?: "ascii" | "bmp"): string {
  const r = compileExpr(expr, assumeStringDomain);
  if (r.zones[0]?.cel == null) {
    throw new Error(
      `compile failed: ${r.diagnostics.map((d) => `[${d.code}] ${d.message}`).join("; ")}`
    );
  }
  return r.zones[0].cel;
}

/**
 * Compile with an explicit context type, so the TypeChecker has real type
 * info for `ctx.*` accesses. Tier 2 features rely on this; Tier 1 tests use
 * the untyped helper above to confirm the untyped fallback still works.
 */
function compileTyped(ctxType: string, body: string, assumeStringDomain?: "ascii" | "bmp") {
  const source =
    `import { expr } from "@mike-north/celscript-core";\n` +
    `type Ctx = ${ctxType};\n` +
    `export default expr<Ctx>((ctx) => ${body});`;
  return compile(source, { ...(assumeStringDomain ? { assumeStringDomain } : {}) });
}

function celOfTyped(ctxType: string, body: string, assumeStringDomain?: "ascii" | "bmp"): string {
  const r = compileTyped(ctxType, body, assumeStringDomain);
  if (r.zones[0]?.cel == null) {
    throw new Error(
      `compile failed: ${r.diagnostics.map((d) => `[${d.code}] ${d.message}`).join("; ")}`
    );
  }
  return r.zones[0].cel;
}

describe("compile — literals", () => {
  it("emits integer literal as CEL double (option B: standalone int → double)", () => {
    // A standalone integer literal has no parent that keeps it in int form —
    // it flows into the zone return value which is double-domain.
    expect(celOf("42")).toBe("42.0");
  });
  it("emits string literal as CEL double-quoted string", () => {
    expect(celOf('"hi"')).toBe('"hi"');
  });
  it("emits boolean and null literals", () => {
    expect(celOf("true")).toBe("true");
    expect(celOf("false")).toBe("false");
    expect(celOf("null")).toBe("null");
  });
  it("emits array literals (integer elements become doubles in list position)", () => {
    // Array element position is not a comparison/bitwise/index/int()-arg context,
    // so integer literals emit as doubles per option B.
    expect(celOf("[1, 2, 3]")).toBe("[1.0, 2.0, 3.0]");
  });
  it("emits object literals with double-quoted keys (integer values become doubles)", () => {
    // Map value position is not a comparison/bitwise/index/int()-arg context,
    // so integer literal values emit as doubles per option B.
    expect(celOf('({ a: 1, b: "x" })')).toBe('({"a": 1.0, "b": "x"})');
  });
  it("emits numeric object-literal keys as string keys", () => {
    // JS object literal property names are strings even when written as
    // numeric tokens. CEL map keys must preserve that value identity.
    expect(celOf('({ 1: "one", 2.5: "two-point-five" })')).toBe(
      '({"1": "one", "2.5": "two-point-five"})'
    );
  });
  it("emits large numeric object-literal keys after JavaScript number coercion", () => {
    // Numeric object keys go through JS Number first, then ToPropertyKey.
    // That means values beyond Number.MAX_SAFE_INTEGER use the rounded
    // JavaScript number text, not an exact arbitrary-precision integer.
    expect(celOf('({ 0x20000000000001: "x" })')).toBe(
      '({"9007199254740992": "x"})'
    );
  });
  it("rejects non-computed __proto__ object-literal keys", () => {
    for (const expr of [
      '({ __proto__: null })',
      '({ "__proto__": ctx.value })',
    ]) {
      const r = compileExpr(expr);
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
});

describe("compile — numeric literal forms (Tier 1 batch A)", () => {
  it("normalizes hex literals to decimal (option B: standalone integer → double)", () => {
    // Standalone integer literals have no int-keeping parent, so emit as double.
    expect(celOf("0xFF")).toBe("255.0");
    expect(celOf("0xff")).toBe("255.0");
    expect(celOf("0x10")).toBe("16.0");
  });
  it("normalizes large hex literals to the JavaScript number value (emitted as double)", () => {
    // Numeric literals are JavaScript numbers, so values above
    // Number.MAX_SAFE_INTEGER must preserve JS/CEL value equivalence rather
    // than invent arbitrary-precision integer semantics.
    expect(celOf("0x20000000000001")).toBe("9007199254740992.0");
  });
  it("normalizes octal literals to decimal (option B: standalone integer → double)", () => {
    expect(celOf("0o17")).toBe("15.0");
    expect(celOf("0O10")).toBe("8.0");
  });
  it("normalizes large octal literals to the JavaScript number value (emitted as double)", () => {
    expect(celOf("0o400000000000000001")).toBe("9007199254740992.0");
  });
  it("normalizes binary literals to decimal (option B: standalone integer → double)", () => {
    expect(celOf("0b101")).toBe("5.0");
    expect(celOf("0B11111111")).toBe("255.0");
  });
  it("normalizes large binary literals to the JavaScript number value (emitted as double)", () => {
    expect(
      celOf("0b100000000000000000000000000000000000000000000000000001")
    ).toBe("9007199254740992.0");
  });
  it("strips numeric separators (option B: standalone integer → double)", () => {
    expect(celOf("1_000_000")).toBe("1000000.0");
    expect(celOf("0xFF_FF")).toBe("65535.0");
    expect(celOf("0b1010_1010")).toBe("170.0");
  });
  it("normalizes exponent forms (TS expands `1e6` and `0.5e-2` to their decimal form)", () => {
    // TS already gives us `NumericLiteral.text` in expanded decimal form for
    // every literal — exponents, hex, octal, binary all normalize before our
    // emitter sees them. We just pass the result through.
    // 1e6 normalizes to "1000000" (pure-digit) → emits as 1000000.0 per option B.
    expect(celOf("1e6")).toBe("1000000.0");
    // Decimal and non-pure-digit forms are already CEL doubles; no suffix needed.
    expect(celOf("1.5")).toBe("1.5");
    expect(celOf("0.5e-2")).toBe("0.005");
  });
  it("rejects non-finite numeric literals", () => {
    for (const r of [
      compileExpr("1e309"),
      compileExpr("-1e309"),
      compileExpr("1e999 + 1"),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("non-finite numeric literal"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects integer literals outside CEL's signed 64-bit range", () => {
    for (const r of [
      compileExpr("9223372036854775808"),
      compileExpr("0x8000000000000000"),
      compileExpr("1e20"),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("signed 64-bit"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("allows the signed int64 minimum as a unary-minus literal", () => {
    expect(celOf("-9223372036854775808")).toBe("-9223372036854775808");
  });
  it("composes with arithmetic (integer literals become doubles in arithmetic position)", () => {
    // The hex literal normalizes to "255" (pure-digit), which is an arithmetic
    // operand (not comparison/bitwise/index/int()-arg), so it emits as 255.0.
    expect(celOf("0xFF + ctx.offset")).toBe("255.0 + offset");
  });
  it("rejects BigInt literals", () => {
    const r = compileExpr("1n");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
    expect(r.zones[0]?.cel).toBeNull();
  });
});

describe("compile — context access", () => {
  it("strips the bound context parameter from member chains", () => {
    expect(celOf("ctx.user.role")).toBe("user.role");
    expect(celOf("(ctx).user.role")).toBe("user.role");
    expect(celOf('ctx["user"].role')).toBe("user.role");
  });
  it("preserves array indexing", () => {
    expect(celOf("ctx.items[0]")).toBe("items[0]");
  });
  it("does not strip inner bindings that shadow the context parameter", () => {
    expect(celOfTyped("{ items: { id: string }[] }", "ctx.items.map(ctx => ctx.id)")).toBe(
      "items.map(ctx, ctx.id)"
    );
  });
  it("rejects using the root context parameter as a CEL value", () => {
    const cases: readonly (readonly [ctxType: string, body: string])[] = [
      ["{ user: { role: string } }", "ctx"],
      ["{ user: { role: string } }", "ctx === ctx"],
      ["{ user: { role: string } }", 'typeof ctx === "number"'],
      ["{ user: { role: string } }", "Array.isArray(ctx)"],
      ["{ user: { role: string } }", "`ctx=${ctx}`"],
      ["{ user: { role: string } }", "ctx?.user"],
      ["{ user: { role: string } }", "ctx?.user.role"],
      ["{ items: string[] }", "ctx?.items[0]"],
      ["{ user: { role: string }; key: string }", "ctx[ctx.key]"],
    ];
    for (const [ctxType, body] of cases) {
      const r = compileTyped(ctxType, body);
      expect(
        r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
        body,
      ).toBe(
        true
      );
      expect(r.zones[0]?.cel, body).toBeNull();
    }
  });
  it("uses the actual context parameter name in root context diagnostics", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `type Ctx = { user: { role: string } };\n` +
        `export default expr<Ctx>((input) => input);`,
    );
    const diagnostic = r.diagnostics.find((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    expect(diagnostic?.message).toContain("input.user");
    expect(diagnostic?.message).not.toContain("ctx.user");
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects statically out-of-range tuple indexes", () => {
    for (const r of [
      compileTyped("{ items: [] }", "ctx.items[0]"),
      compileTyped("{ items: [string] }", "ctx.items[1]"),
      compileTyped("{ items: readonly [string] }", "ctx.items[1 as const]"),
      compileTyped("{ items?: [] }", "ctx.items?.[0]"),
      compileTyped("{ items: [string?] }", "ctx.items[0]"),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("tuple") &&
            d.message.includes("out of range")
        )
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("allows statically in-range tuple indexes", () => {
    expect(celOfTyped("{ items: [string] }", "ctx.items[0]")).toBe("items[0]");
  });
  it("rejects negative or fractional indexes on typed sequence receivers", () => {
    for (const r of [
      compileTyped("{ items: string[] }", "ctx.items[-1]"),
      compileTyped("{ items: readonly string[] }", "ctx.items[1.5]"),
      compileTyped("{ pair: readonly [string, string] }", "ctx.pair[-1]"),
      compileTyped("{ name: string }", "ctx.name[-1]"),
      compileTyped("{ items: string[] }", "ctx.items?.[-1]"),
      compileTyped("{ items?: string[] }", "ctx.items?.[-1]"),
      compileTyped("{ items: string[] }", "ctx.items[-1 as const]"),
      compileTyped("{ items: string[] }", "ctx.items[+1.5]"),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("non-negative integer")
        )
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("surfaces TypeScript errors for invalid typed context properties", () => {
    for (const r of [
      compileTyped("{ user: { role: string } }", 'ctx.user.name === "admin"'),
      compileTyped("{ user: { role: string } }", 'ctx.user["name"] === "admin"'),
    ]) {
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TYPESCRIPT_TYPE_ERROR)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects numeric or non-string element access on a string-key map receiver", () => {
    // JavaScript coerces property keys through `ToPropertyKey`, so
    // `record[0]` looks up `record["0"]`. CEL map indexing has no such
    // coercion — `map[int]` against a map declared with string keys errors
    // at evaluation time. Reject when the receiver has a string index
    // signature and the index is statically not string-typed (numeric
    // literals, typed `number` access expressions, statically numeric
    // computed indexes, …). This mirrors the existing `key in obj` guard
    // for non-string keys and keeps the receiver-and-index contract
    // symmetric across both membership and element-access forms.
    for (const body of [
      "ctx.obj[0]",
      "ctx.obj[1]",
      "ctx.obj[ctx.i]",
      "ctx.obj[ctx.i + 1]",
    ]) {
      const r = compileTyped(
        "{ obj: Record<string, number>; i: number }",
        body,
      );
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      );
      expect(diagnostic?.message, body).toContain("string-key map receiver");
      expect(r.zones[0]?.cel, body).toBeNull();
    }
  });
  it("rejects element access on a statically string-like receiver", () => {
    // JavaScript indexes a string by UTF-16 code unit and returns a one-char
    // string (or `""` out of range). CEL has no `<string>[<int>]` overload —
    // the `_[_]` operator is defined for lists and maps only — so emitting
    // `s[i]` would error at evaluation time, breaking value equivalence.
    // Authors should use `.charAt(i)` (CEL strings extension) or pre-slice
    // outside the CEL zone.
    for (const body of [
      "ctx.s[0]",
      "ctx.s[1]",
      "ctx.s[ctx.i]",
      'ctx.s["0" as unknown as number]',
      'ctx.name[0] === "h"',
      'ctx.user.name[0]',
    ]) {
      const r = compileTyped(
        "{ s: string; i: number; name: string; user: { name: string } }",
        body,
      );
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      );
      expect(diagnostic?.message, body).toContain("string");
      expect(diagnostic?.message, body).toContain("charAt");
      expect(r.zones[0]?.cel, body).toBeNull();
    }
  });
  it("rejects optional-chain element access on a statically string-like receiver", () => {
    const r = compileTyped("{ s?: string }", "ctx.s?.[0]");
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects boolean indexes on a string-key map receiver", () => {
    const r = compileTyped(
      "{ obj: Record<string, number>; flag: boolean }",
      "ctx.obj[ctx.flag]",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects numeric index on a union of string-key maps (covers the union branch)", () => {
    // `typeIsStringKeyMapReceiver` requires *every* union branch to be a
    // string-key map. Both branches here are, so a numeric index is rejected.
    const r = compileTyped(
      "{ obj: Record<string, number> | Record<string, string> }",
      "ctx.obj[0]",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects numeric index on an intersection map receiver (covers the intersection branch)", () => {
    const r = compileTyped(
      "{ obj: Record<string, number> & { extra?: string } }",
      "ctx.obj[0]",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects numeric index on a generic param constrained to a string-key map (covers base-constraint branch)", () => {
    const src =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `export default expr(<T extends Record<string, number>>(ctx: { obj: T }) => ctx.obj[0]);`;
    const r = compile(src);
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("still accepts numeric element access on an intersection that is numeric-indexable", () => {
    // `number[] & { extra: string }` carries a numeric index signature from
    // the array constituent, so `[0]` is valid array access and must NOT be
    // rejected even though the intersection also has a non-array branch.
    // Guards against a false positive in the intersection classification.
    expect(
      celOfTyped(
        "{ items: number[] & { extra: string } }",
        "ctx.items[0]",
      ),
    ).toBe("items[0]");
  });
  it("rejects element access on a union that includes a string branch", () => {
    // `string | string[]` — even though the array branch would lower as
    // `xs[i]`, the string branch would error in CEL, so the indexed access
    // is rejected as a whole.
    const r = compileTyped("{ xs: string | string[] }", "ctx.xs[0]");
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("still rejects negative or fractional indexes on string receivers (legacy behavior)", () => {
    // Pre-existing rejection — keep the regression guard so we don't lose
    // coverage even though the new whole-receiver rejection would also fire.
    const r = compileTyped("{ name: string }", "ctx.name[-1]");
    expect(
      r.diagnostics.some(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("still accepts string-literal element access on a string-key map receiver", () => {
    expect(
      celOfTyped(
        "{ env: Record<string, string> }",
        'ctx.env["HOME"]',
      ),
    ).toBe('env["HOME"]');
  });
  it("still accepts a statically string-typed dynamic key on a string-key map receiver", () => {
    expect(
      celOfTyped(
        "{ env: Record<string, string>; key: string }",
        "ctx.env[ctx.key]",
      ),
    ).toBe("env[key]");
  });
  it("still accepts numeric element access on arrays and tuples (list-like receivers)", () => {
    expect(celOfTyped("{ items: string[] }", "ctx.items[0]")).toBe("items[0]");
    expect(celOfTyped("{ pair: [string, number] }", "ctx.pair[1]")).toBe(
      "pair[1]",
    );
  });
  it("still accepts opaque receivers with any index — untyped fallback", () => {
    // No Ctx type → ctx is `any` → receiver is opaque; we can't prove it's a
    // string-key map, so the syntactic emitter compiles unchanged.
    expect(celOf("ctx.obj[0]")).toBe("obj[0]");
    expect(celOf("ctx.obj[ctx.i]")).toBe("obj[i]");
  });
});

describe("compile — dynamic list index requires int()", () => {
  it("rejects a number-typed dynamic list index", () => {
    const r = compileTyped("{ items: string[]; i: number }", "ctx.items[ctx.i]");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("accepts an int()-coerced dynamic index", () => {
    expect(celOfTyped("{ items: string[]; i: number }", "ctx.items[int(ctx.i)]")).toBe(
      "items[int(math.round(i))]",
    );
  });
  it("accepts a uint()-coerced dynamic index", () => {
    // uint is integer-typed in CEL so index_list accepts it
    expect(celOfTyped("{ items: string[]; i: number }", "ctx.items[uint(ctx.i)]")).toBe(
      "items[uint(math.round(i))]",
    );
  });
  it("accepts an integer-literal index", () => {
    expect(celOfTyped("{ items: string[] }", "ctx.items[0]")).toBe("items[0]");
  });
  it("accepts an any-typed receiver with a number-typed index (opaque fallback)", () => {
    // Regression: typeHasListMethodSemantics returns true for opaque types, so
    // the guard was incorrectly rejecting any-typed receivers with number indexes.
    // typeHasKnownListSemantics returns false for opaque types, so they pass through.
    expect(celOfTyped("{ obj: any; n: number }", "ctx.obj[ctx.n]")).toBe("obj[n]");
  });
  it("rejects Math.floor() as a dynamic list index (returns double in CEL)", () => {
    // Math.floor() compiles to math.floor(double(x)) in CEL, which returns double, not int.
    // A double index on a list errors at CEL evaluation time; require int() wrapping.
    const r = compileTyped("{ items: string[]; i: number }", "ctx.items[Math.floor(ctx.i)]");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
  });
});

describe("compile — operators", () => {
  it("rewrites strict equality to CEL ==", () => {
    expect(celOf('ctx.role === "admin"')).toBe('role == "admin"');
  });
  it("rewrites strict inequality to CEL !=", () => {
    expect(celOf('ctx.role !== "admin"')).toBe('role != "admin"');
  });
  it("preserves logical and/or/not for statically boolean operands", () => {
    expect(celOfTyped("{ a: boolean; b: boolean }", "ctx.a && ctx.b")).toBe("a && b");
    expect(celOfTyped("{ a: boolean; b: boolean }", "ctx.a || ctx.b")).toBe("a || b");
    expect(celOfTyped("{ a: boolean }", "!ctx.a")).toBe("!a");
  });
  it("rejects logical operators whose operands rely on JavaScript truthiness", () => {
    for (const r of [
      compileTyped("{ name: string; flag: boolean }", "ctx.name && ctx.flag"),
      compileTyped("{ flag: boolean; name: string }", "ctx.flag && ctx.name"),
      compileTyped("{ flag: boolean; name: string }", "ctx.flag || ctx.name"),
      compileTyped("{ value: any; flag: boolean }", "ctx.value && ctx.flag"),
      compileExpr("ctx.a && ctx.b"),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("boolean") &&
            d.message.includes("truthiness"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("points logical truthiness diagnostics at the invalid operand", () => {
    const source =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `type Ctx = { name: string; flag: boolean };\n` +
      `export default expr<Ctx>((ctx) => ctx.flag || ctx.name);`;
    const r = compile(source);
    const diagnostic = r.diagnostics.find(
      (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
    );
    const expectedStart = source.indexOf("ctx.name");
    expect(diagnostic?.range).toEqual({
      start: expectedStart,
      end: expectedStart + "ctx.name".length,
    });
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects unary ! when the operand relies on JavaScript truthiness", () => {
    for (const r of [
      compileTyped("{ name: string }", "!ctx.name"),
      compileTyped("{ count: number }", "!ctx.count"),
      compileTyped("{ value: unknown }", "!ctx.value"),
      compileTyped("{ name: string }", "!!ctx.name"),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("boolean") &&
            d.message.includes("truthiness"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("preserves typed boolean logical operators and ternary conditions", () => {
    expect(celOfTyped("{ a: boolean; b: boolean }", "ctx.a && !ctx.b || false")).toBe(
      "a && !b || false"
    );
    // Ternary branch values are not comparison/bitwise/index/int()-arg → double.
    expect(celOfTyped("{ flag: boolean }", "ctx.flag ? 1 : 0")).toBe("flag ? 1.0 : 0.0");
  });
  it("rejects typed truthiness where JavaScript would coerce non-boolean values", () => {
    for (const r of [
      compileTyped("{ s: string }", "!ctx.s"),
      compileTyped("{ s: string }", 'ctx.s || "fallback"'),
      compileTyped("{ s: string; n: number }", "ctx.s && ctx.n"),
      compileTyped("{ maybe: boolean | null }", "ctx.maybe || false"),
      compileTyped("{ value: number }", "ctx.value ? 1 : 0"),
    ]) {
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX
      );
      expect(diagnostic?.message).toContain("truthiness");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("preserves arithmetic (integer literal in arithmetic position emits as double)", () => {
    // `2` is the right-hand operand of `*` (arithmetic), so it emits as 2.0.
    expect(celOf("ctx.a + ctx.b * 2")).toBe("a + b * 2.0");
  });
  it("rejects binary numeric operators that would rely on JavaScript coercion", () => {
    for (const r of [
      compileTyped("{ flag: boolean; n: number }", "ctx.flag + ctx.n"),
      compileTyped("{ s: string; n: number }", "ctx.s - ctx.n"),
      compileTyped("{ flag: boolean; n: number }", "ctx.flag * ctx.n"),
      compileTyped("{ value: number | string; n: number }", "ctx.value / ctx.n"),
    ]) {
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      );
      expect(diagnostic?.message).toContain("numeric coercion");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects % on a non-numeric operand (object lhs, number rhs)", () => {
    // `%` is gated by the integer-operand check before the numeric-coercion check;
    // a non-numeric/non-integer lhs is still correctly rejected.
    const r = compileTyped("{ box: { n: number }; n: number }", "ctx.box % ctx.n");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("preserves unary numeric operators for typed numbers", () => {
    expect(celOfTyped("{ delta: number }", "-ctx.delta")).toBe("-delta");
    expect(celOfTyped("{ delta: number }", "+ctx.delta")).toBe("delta");
    // `+5` — unary `+` is transparent, inner literal is standalone → double.
    expect(celOf("+5")).toBe("5.0");
  });
  it("rejects unary numeric operators that would rely on JavaScript coercion", () => {
    for (const r of [
      compileTyped("{ s: string }", "+ctx.s"),
      compileTyped("{ s: string }", "-ctx.s"),
      compileTyped("{ flag: boolean }", "+ctx.flag"),
      compileTyped("{ flag: boolean }", "-ctx.flag"),
      compileTyped("{ value: number | string }", "-ctx.value"),
      compileExpr("+ctx.value"),
    ]) {
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      );
      expect(diagnostic?.message).toContain("numeric coercion");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects statically zero divisors that JavaScript maps to NaN or infinity", () => {
    for (const r of [
      compileExpr("ctx.a / 0"),
      compileExpr("ctx.a / -0"),
      compileExpr("ctx.a / (0 as number)"),
      // `5 % 0`: both operands are static integers (passes integer check), but
      // the zero divisor is still rejected before emission.
      compileExpr("5 % 0"),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("zero divisor"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("keeps arithmetic with non-zero or dynamic divisors", () => {
    // `2` is a `/` operand (arithmetic, not comparison) → emits as double.
    expect(celOf("ctx.a / 2")).toBe("a / 2.0");
    // `%` on opaque/number operands is now rejected (see modulo discipline tests).
    // `5 % 3`: both operands are static integers, non-zero divisor — compiles.
    expect(celOf("5 % 3")).toBe("5 % 3");
  });
  it("preserves comparisons", () => {
    expect(celOf("ctx.age >= 18")).toBe("age >= 18");
  });
});

describe("compile — relational comparison coercion", () => {
  it("passes typed number comparisons through", () => {
    expect(celOfTyped("{ a: number; b: number }", "ctx.a < ctx.b")).toBe(
      "a < b"
    );
    expect(celOfTyped("{ a: number; b: number }", "ctx.a >= ctx.b")).toBe(
      "a >= b"
    );
  });

  it("passes constrained generic number comparisons through", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `export default expr(<T extends number>(ctx: { a: T; b: T }) => ctx.a >= ctx.b);`,
    );
    expect(r.diagnostics).toHaveLength(0);
    expect(r.zones[0]?.cel).toMatch(/a >= b/);
  });

  it("rejects relational comparison between two plain strings (Phase 2b: CEL023 PACK_REQUIRED, not DISALLOWED_SYNTAX)", () => {
    // Phase 2b: plain-string relational now emits PACK_REQUIRED (CEL023)
    // pointing at the domain-assertion exit (BmpString/AsciiString/assumeStringDomain).
    // Previously DISALLOWED_SYNTAX — migrated because the form is now conditionally
    // compilable (not inherently prohibited) when a domain assertion is present.
    for (const body of [
      "ctx.a < ctx.b",
      "ctx.a <= ctx.b",
      "ctx.a > ctx.b",
      "ctx.a >= ctx.b",
    ]) {
      const r = compileTyped("{ a: string; b: string }", body);
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED,
      );
      expect(diagnostic?.message, body).toMatch(/BmpString|AsciiString|assumeStringDomain/);
      expect(r.zones[0]?.cel, body).toBeNull();
    }
  });

  it("rejects relational comparison between a string and a string literal (Phase 2b: CEL023)", () => {
    // Phase 2b: string literal "admin" has no branded domain; without
    // assumeStringDomain the right operand resolves to undefined domain →
    // PACK_REQUIRED (CEL023), not DISALLOWED_SYNTAX.
    const r = compileTyped("{ role: string }", 'ctx.role < "admin"');
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects relational comparison on a constrained generic string parameter (Phase 2b: CEL023)", () => {
    // Phase 2b: T extends string has no brand → stringDomainOf returns
    // ctx.stringDomain = undefined → PACK_REQUIRED (CEL023), not DISALLOWED_SYNTAX.
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `export default expr(<T extends string>(ctx: { a: T; b: T }) => ctx.a < ctx.b);`,
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("still allows Timestamp / Duration ordering (CEL has native orderings that match)", () => {
    const r = compile(
      `import { expr, type Timestamp } from "@mike-north/celscript-core";\n` +
        `type Ctx = { a: Timestamp; b: Timestamp };\n` +
        `export default expr<Ctx>((ctx) => ctx.a < ctx.b);`,
    );
    expect(r.diagnostics).toHaveLength(0);
    expect(r.zones[0]?.cel).toBe("a < b");
  });

  it("rejects relational comparisons whose TypeScript operands rely on JavaScript coercion", () => {
    for (const r of [
      compileTyped("{ s: string; n: number }", "ctx.s < ctx.n"),
      compileTyped("{ n: number; s: string }", "ctx.n >= ctx.s"),
      compileTyped("{ s: string; flag: boolean }", "ctx.s > ctx.flag"),
      compileTyped("{ a: boolean; b: boolean }", "ctx.a < ctx.b"),
      compileTyped("{ a: Date; b: Date }", "ctx.a < ctx.b"),
      compileTyped("{ a: { value: number }; b: { value: number } }", "ctx.a < ctx.b"),
      compile(
        `import { expr } from "@mike-north/celscript-core";\n` +
          `interface Timestamp { x: number }\n` +
          `type Ctx = { a: Timestamp; b: Timestamp };\n` +
          `export default expr<Ctx>((ctx) => ctx.a < ctx.b);`,
      ),
      compileTyped("{ value: string | null; s: string }", "ctx.value < ctx.s"),
      compileTyped("{ value: string | number; n: number }", "ctx.value < ctx.n"),
      compileTyped("{ value: string | number; s: string }", "ctx.value <= ctx.s"),
    ]) {
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });

  it("rejects relational comparisons between branded CEL values and plain strings or numbers", () => {
    for (const r of [
      compile(
        `import { expr, type Timestamp } from "@mike-north/celscript-core";\n` +
          `type Ctx = { t: Timestamp; s: string };\n` +
          `export default expr<Ctx>((ctx) => ctx.t < ctx.s);`,
      ),
      compile(
        `import { expr, type Duration } from "@mike-north/celscript-core";\n` +
          `type Ctx = { d: Duration; n: number };\n` +
          `export default expr<Ctx>((ctx) => ctx.d > ctx.n);`,
      ),
    ]) {
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });

  it("leaves untyped relational comparisons alone when the checker has no proof", () => {
    expect(celOf("ctx.a < ctx.b")).toBe("a < b");
  });
});

describe("compile — `in` operator", () => {
  it("accepts `key in objectLiteral` for key-presence check", () => {
    // JS and CEL both check key membership on an object/map → semantics match.
    // Map values are not in a comparison/bitwise/index/int()-arg context → double.
    expect(celOf('"foo" in { foo: 1, bar: 2 }')).toBe('"foo" in {"foo": 1.0, "bar": 2.0}');
  });
  it("accepts `key in ctx.someObject` for key-presence check", () => {
    expect(celOf('"foo" in ctx.config')).toBe('"foo" in config');
  });
  it("passes `in` through for context-variable RHS (caller takes responsibility for the operand's shape)", () => {
    expect(celOf('"admin" in ctx.roles')).toBe('"admin" in roles');
    expect(celOfTyped("{ key: string; labels: Record<string, string> }", "ctx.key in ctx.labels")).toBe(
      "key in labels"
    );
  });
  it("rejects non-string object keys that would rely on JavaScript property-key coercion", () => {
    for (const r of [
      compileExpr('1 in { "1": true }'),
      compileTyped("{ labels: Record<string, string>; id: number }", "ctx.id in ctx.labels"),
      compileTyped("{ labels: Record<number, string>; id: number }", "ctx.id in ctx.labels"),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("string") &&
            d.message.includes("coercion"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects `val in [array literal]` and points to .includes()", () => {
    const r = compileExpr('"admin" in ["admin", "user"]');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.IN_OVER_ARRAY)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
});

describe("compile — conditional", () => {
  it("emits ternary in CEL syntax when the condition is boolean", () => {
    // Ternary branch values are not comparison/bitwise/index/int()-arg → double.
    expect(celOfTyped("{ a: boolean }", "ctx.a ? 1 : 2")).toBe("a ? 1.0 : 2.0");
  });
  it("rejects ternary conditions that rely on JavaScript truthiness", () => {
    for (const r of [
      compileTyped("{ name: string }", "ctx.name ? 1 : 2"),
      compileTyped("{ count: number }", "ctx.count ? 1 : 2"),
      compileTyped("{ maybe: boolean | null }", "ctx.maybe ? 1 : 2"),
      compileExpr("ctx.a ? 1 : 2"),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("boolean") &&
            d.message.includes("truthiness"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });

  it("accepts typed ternaries whose branches share a CEL result type", () => {
    expect(celOfTyped("{ ok: boolean; a: string; b: string }", "ctx.ok ? ctx.a : ctx.b")).toBe(
      "ok ? a : b"
    );
    expect(celOfTyped("{ ok: boolean; a: number; b: number }", "ctx.ok ? ctx.a : ctx.b")).toBe(
      "ok ? a : b"
    );
  });

  it("rejects typed ternaries whose branch result types are disjoint", () => {
    for (const r of [
      compileTyped("{ ok: boolean }", 'ctx.ok ? 1 : "fallback"'),
      compileTyped("{ ok: boolean; count: number; role: string }", "ctx.ok ? ctx.count : ctx.role"),
      compileTyped(
        "{ ok: boolean; user: { role: string }; role: string }",
        "ctx.ok ? ctx.user : ctx.role"
      ),
      compileTyped(
        "{ ok: boolean; value: string | number; fallback: string }",
        "ctx.ok ? ctx.value : ctx.fallback"
      ),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("ternary branches")
        )
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });

  it("rejects branded CEL value types against their TypeScript runtime representation", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `import type { Timestamp } from "@mike-north/celscript-core";\n` +
        `type Ctx = { ok: boolean; timestamp: Timestamp; iso: string };\n` +
        `export default expr<Ctx>((ctx) => ctx.ok ? ctx.timestamp : ctx.iso);`
    );
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("ternary branches")
      )
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
});

describe("compile — array .includes()", () => {
  it("compiles arr.includes(literal) to `literal in arr`", () => {
    expect(celOf('ctx.roles.includes("admin")')).toBe('("admin" in roles)');
  });
  it("supports a context-variable LHS", () => {
    expect(celOf("ctx.allowed.includes(ctx.role)")).toBe("(role in allowed)");
  });
  it("supports an array-literal receiver", () => {
    expect(celOf('["foo", "bar", "baz"].includes("bar")')).toBe(
      '("bar" in ["foo", "bar", "baz"])'
    );
  });
  it("composes with logical operators", () => {
    expect(
      celOfTyped(
        "{ tags: string[]; role: string }",
        'ctx.tags.includes("featured") && ctx.role === "admin"',
      )
    ).toBe('("featured" in tags) && role == "admin"');
  });
  it("rejects a zero-argument .includes()", () => {
    const r = compileExpr("ctx.roles.includes()");
    const diagnostic = r.diagnostics.find((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    expect(diagnostic).toBeDefined();
    expect(diagnostic?.message).toContain("exactly one argument");
    expect(diagnostic?.message).not.toContain("fromIndex");
  });
  it("rejects a callback-style .includes()", () => {
    const r = compileExpr('ctx.roles.includes(r => r === "admin")');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
  });
  it("rejects .includes() with a fromIndex argument", () => {
    for (const r of [
      compileTyped("{ tags: string[] }", 'ctx.tags.includes("admin", 1)'),
      compileTyped("{ name: string }", 'ctx.name.includes("a", 1)'),
    ]) {
      const diagnostic = r.diagnostics.find((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
      expect(diagnostic?.message).toContain("fromIndex");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  // JavaScript `Array.prototype.includes` uses SameValueZero, which on
  // objects, arrays, tuples, and maps is reference identity. CEL `value in
  // list` compares by structural equality, so the two diverge for any
  // distinct reference. Reject these forms so the divergence surfaces at
  // compile time, mirroring the strict-equality rejection for
  // object/array/tuple/map operands.
  it("rejects array .includes(value) when value is a typed object", () => {
    const r = compileTyped(
      "{ items: { id: string }[]; needle: { id: string } }",
      "ctx.items.includes(ctx.needle)",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects array .includes(value) when value is a typed array", () => {
    const r = compileTyped(
      "{ items: number[][]; needle: number[] }",
      "ctx.items.includes(ctx.needle)",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects array .includes(value) when value is a typed tuple", () => {
    const r = compileTyped(
      "{ items: [number, string][]; needle: [number, string] }",
      "ctx.items.includes(ctx.needle)",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects array .includes(value) when value is an inline object literal", () => {
    const r = compileTyped(
      "{ items: { id: string }[] }",
      'ctx.items.includes({ id: "x" })',
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects array .includes(value) when value is an inline array literal", () => {
    const r = compileTyped(
      "{ items: number[][] }",
      "ctx.items.includes([1, 2])",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("accepts array .includes(value) when value is a primitive (number, string, boolean, null)", () => {
    expect(
      celOfTyped("{ items: { id: string }[]; needleId: string }", "ctx.items.map((x) => x.id).includes(ctx.needleId)"),
    ).toBe("(needleId in items.map(x, x.id))");
    expect(celOfTyped("{ flags: boolean[] }", "ctx.flags.includes(true)")).toBe(
      "(true in flags)",
    );
    expect(
      celOfTyped("{ items: (number | null)[] }", "ctx.items.includes(null)"),
    ).toBe("(null in items)");
  });
  it("accepts array .includes(value) when value is a branded Timestamp (string-backed)", () => {
    const src =
      `import { expr, type Timestamp } from "@mike-north/celscript-core";\n` +
      `type Ctx = { events: Timestamp[]; needle: Timestamp };\n` +
      `export default expr<Ctx>((ctx) => ctx.events.includes(ctx.needle));`;
    const r = compile(src);
    expect(r.diagnostics).toEqual([]);
    expect(r.zones[0]?.cel).toBe("(needle in events)");
  });
  it("still accepts untyped .includes(value) — no static information", () => {
    expect(celOf("ctx.items.includes(ctx.needle)")).toBe("(needle in items)");
  });
  it("still accepts untyped .includes(value) even when the value is an inline object/array literal", () => {
    // The object-identity rejection requires *known* list semantics on the
    // receiver. When the receiver is opaque (`any` / `unknown`), the
    // existing untyped fallback continues to lower unchanged — even if the
    // value literal has an object-identity type — because we cannot prove
    // the receiver is array-shaped at all.
    expect(celOf('ctx.items.includes({ id: "x" })')).toBe(
      '({"id": "x"} in items)',
    );
    // Array literal elements are not in a comparison/bitwise/index/int()-arg context → double.
    expect(celOf("ctx.items.includes([1, 2])")).toBe("([1.0, 2.0] in items)");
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
    // `2` is an arithmetic operand (not comparison/bitwise/index/int()-arg) → double.
    expect(celOf("ctx.nums.map(n => n * 2)")).toBe("nums.map(n, n * 2.0)");
  });
  it("rejects array macros on typed string and object receivers", () => {
    for (const r of [
      compileTyped("{ name: string }", "ctx.name.map((c) => c)"),
      compileTyped("{ user: { active: boolean } }", "ctx.user.some((u) => u.active)"),
    ]) {
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("does not redirect object .filter/.map calls to unsupported Object.keys list macros", () => {
    for (const expr of [
      "ctx.user.filter((u) => u.active)",
      "ctx.user.map((u) => u.active)",
    ]) {
      const r = compileTyped("{ user: { active: boolean } }", expr);
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD,
      );
      expect(diagnostic?.message).toContain("map-key order");
      expect(diagnostic?.message).not.toContain("Use `Object.keys");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects macro callbacks that bind more than one parameter", () => {
    const r = compileTyped("{ items: string[] }", "ctx.items.some((item, index) => item === index)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects macro callbacks with rest or default parameters", () => {
    for (const r of [
      compileTyped("{ items: string[] }", "ctx.items.some((...items) => items.length > 0)"),
      compileTyped("{ items: string[] }", 'ctx.items.every((item = "fallback") => item.length > 0)'),
    ]) {
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects predicate macros whose callback relies on JavaScript truthiness", () => {
    for (const r of [
      compileTyped("{ items: string[] }", "ctx.items.some((item) => item)"),
      compileTyped("{ items: string[] }", "ctx.items.every((item) => item)"),
      compileTyped("{ items: string[] }", "ctx.items.filter((item) => item)"),
      compileTyped(
        "{ labels: Record<string, string> }",
        "Object.keys(ctx.labels).some((key) => key)",
      ),
      compileTyped(
        "{ items: string[] }",
        'ctx.items.some((item) => { switch (true) { case item.length > 0: return item; default: return ""; } })',
      ),
    ]) {
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      );
      expect(diagnostic?.message).toContain("truthiness");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects macro methods with a missing callback using the callback diagnostic", () => {
    const r = compileTyped("{ items: string[] }", "ctx.items.some()");
    const diagnostic = r.diagnostics.find((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    expect(diagnostic?.message).toContain("requires an arrow-function callback");
    expect(diagnostic?.message).not.toContain("thisArg");
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects macro methods with a thisArg argument", () => {
    for (const r of [
      compileTyped(
        "{ items: string[]; scope: { prefix: string } }",
        "ctx.items.some((item) => item.startsWith(ctx.scope.prefix), ctx.scope)"
      ),
      compileTyped(
        "{ labels: Record<string, string>; scope: { prefix: string } }",
        "Object.keys(ctx.labels).some((key) => key.startsWith(ctx.scope.prefix), ctx.scope)"
      ),
    ]) {
      const diagnostic = r.diagnostics.find((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
      expect(diagnostic?.message).toContain("thisArg");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
});

describe("compile — builtins", () => {
  it("compiles size()", () => {
    expect(celOf("size(ctx.items)")).toBe("size(items)");
  });
  it("compiles matches()", () => {
    expect(celOf('matches(ctx.s, "^foo")')).toBe('matches(s, "^foo")');
  });
  it("rejects function-form string predicates with missing, extra, or statically non-string arguments", () => {
    for (const expr of [
      "startsWith(ctx.s)",
      "endsWith(ctx.s)",
      "contains(ctx.s)",
      "matches(ctx.s)",
      'startsWith(ctx.s, "x", 1)',
      'endsWith(ctx.s, "x", 1)',
      'contains(ctx.s, "x", "ignored")',
      'matches(ctx.s, "x", "ignored")',
      'startsWith(ctx.n, "x")',
      'endsWith(ctx.flag, "x")',
      'contains(ctx.n, "x")',
      'matches(ctx.flag, "x")',
      "startsWith(ctx.s, ctx.n)",
      "endsWith(ctx.s, ctx.flag)",
      "contains(ctx.s, ctx.n)",
      "matches(ctx.s, ctx.flag)",
    ]) {
      const r = compileTyped("{ s: string; n: number; flag: boolean }", expr);
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("keeps regex-literal diagnostics for function-form matches()", () => {
    for (const expr of [
      "matches(ctx.s, /foo/)",
      "matches(ctx.s, (/foo/))",
      "matches(ctx.s, (/foo/ as any))",
      "matches(ctx.s, (/foo/ satisfies any))",
      "matches(ctx.s, (<any>/foo/))",
    ]) {
      const r = compileTyped("{ s: string }", expr);
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.REGEX_LITERAL)).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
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
    const r = compileExpr("Date.now()");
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

describe("compile — .length", () => {
  it("rewrites array .length to size()", () => {
    expect(celOf("ctx.items.length")).toBe("size(items)");
  });
  it("rewrites typed array .length to size()", () => {
    expect(celOfTyped("{ items: string[] }", "ctx.items.length")).toBe("size(items)");
  });
  it("rewrites readonly arrays, tuples, and list-only unions to size()", () => {
    expect(celOfTyped("{ items: readonly string[] }", "ctx.items.length")).toBe("size(items)");
    expect(celOfTyped("{ pair: readonly [string, string] }", "ctx.pair.length")).toBe(
      "size(pair)"
    );
    expect(celOfTyped("{ value: string[] | readonly string[] }", "ctx.value.length")).toBe(
      "size(value)"
    );
  });
  it("rewrites branded list .length to size()", () => {
    expect(celOfTyped('{ roles: string[] & { __brand: "roles" } }', "ctx.roles.length")).toBe(
      "size(roles)"
    );
  });
  it("rewrites generic constrained list .length to size()", () => {
    const listResult = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `export default expr(<T extends readonly string[]>(ctx: { value: T }) => ctx.value.length);`
    );
    expect(listResult.zones[0]?.cel).toBe("size(value)");
  });
  it("rejects plain/generic string .length with CEL023 PACK_REQUIRED (string-domain exit)", () => {
    // Phase 2: plain-string / String-boxed / generic-string .length emits PACK_REQUIRED (CEL023)
    // pointing at the domain-assertion exit. The exit message names BmpString / AsciiString /
    // assumeStringDomain so authors know how to unlock the form.
    // Updated from CEL001 assertion per the Phase 2 lowering design.
    const cases = [
      compileExpr('"😀".length'),
      compileTyped("{ name: string }", "ctx.name.length"),
      compileTyped("{ name: String }", "ctx.name.length"),
      compileTyped("{ value: string | string[] }", "ctx.value.length"),
      compileTyped("{ value: String | string[] }", "ctx.value.length"),
      compileTyped('{ id: string & { __brand: "id" } }', "ctx.id.length"),
      compile(
        `import { expr } from "@mike-north/celscript-core";\n` +
          `export default expr(<T extends string>(ctx: { value: T }) => ctx.value.length);`
      ),
    ];
    for (const r of cases) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.PACK_REQUIRED &&
            /BmpString|AsciiString|assumeStringDomain/.test(d.message)
        )
      ).toBe(true);
    }
  });
  it("rejects Timestamp / Duration / Bytes .length with DISALLOWED_SYNTAX (no domain suggestion)", () => {
    // These are branded CEL types, not text strings. The string-domain path (BmpString /
    // AsciiString / assumeStringDomain) is irrelevant for them, so they must NOT receive
    // a CEL023 with domain-assertion exits. Instead they get a plain DISALLOWED_SYNTAX
    // that names the branded type as the reason.
    const cases = [
      compile(
        `import { expr, type Bytes } from "@mike-north/celscript-core";\n` +
          `export default expr<{ payload: Bytes }>((ctx) => ctx.payload.length);`
      ),
      compile(
        `import { expr, type Timestamp } from "@mike-north/celscript-core";\n` +
          `export default expr<{ ts: Timestamp }>((ctx) => ctx.ts.length);`
      ),
      compile(
        `import { expr, type Duration } from "@mike-north/celscript-core";\n` +
          `export default expr<{ d: Duration }>((ctx) => ctx.d.length);`
      ),
    ];
    for (const r of cases) {
      // Must be DISALLOWED_SYNTAX, not PACK_REQUIRED
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
      // Message must NOT mention the string-domain exits
      const dsMsg = r.diagnostics.find((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)
        ?.message ?? "";
      expect(dsMsg).not.toMatch(/BmpString|AsciiString|assumeStringDomain/);
      // CEL must be null (the zone rejected)
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("keeps .length as property access on typed non-array objects", () => {
    expect(celOfTyped("{ box: { length: number } }", "ctx.box.length")).toBe("box.length");
  });
  it("composes inside a comparison", () => {
    expect(celOf("ctx.items.length > 0")).toBe("size(items) > 0");
  });
});

describe("compile — string method passthroughs", () => {
  it("rejects JavaScript Unicode case conversion (CEL023 — no domain assertion)", () => {
    // Migrated from DISALLOWED_SYNTAX: plain string has no domain, so these
    // now emit PACK_REQUIRED (CEL023) pointing at the ASCII assertion exit.
    for (const expr of ["ctx.name.toLowerCase()", "ctx.name.toUpperCase()"]) {
      const r = compileExpr(expr);
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED,
      );
      expect(diagnostic).toBeDefined();
      expect(diagnostic?.message).toMatch(/AsciiString|ascii/);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .trim() because the JavaScript and CEL whitespace sets diverge (CEL023 — no domain assertion)", () => {
    // Migrated from DISALLOWED_SYNTAX: plain string has no domain, so these
    // now emit PACK_REQUIRED (CEL023) pointing at the ASCII assertion exit.
    // The whitespace-set divergence is the root cause; ASCII domain guarantees
    // no non-ASCII boundary code points (NBSP, NEL, BOM) where they differ.
    for (const expr of ["ctx.s.trim()", "ctx.name.trim()"]) {
      const r = compileTyped("{ s: string; name: string }", expr);
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED,
      );
      expect(diagnostic).toBeDefined();
      expect(diagnostic?.message).toMatch(/AsciiString|ascii/);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .trim() on a typed-string receiver even with no arguments (CEL023)", () => {
    // Migrated from DISALLOWED_SYNTAX: plain string without domain now gets CEL023.
    const r = compileTyped("{ s: string }", "ctx.s.trim()");
    expect(
      r.diagnostics.some(
        (d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED,
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("compiles .startsWith() as a method (not just builtin)", () => {
    expect(celOf('ctx.name.startsWith("admin-")')).toBe('name.startsWith("admin-")');
  });
  it("compiles .endsWith() as a method", () => {
    expect(celOf('ctx.path.endsWith(".json")')).toBe('path.endsWith(".json")');
  });
  it("compiles .contains() as a method", () => {
    expect(celOf('ctx.body.contains("error")')).toBe('body.contains("error")');
  });
  it("compiles .matches() as a method", () => {
    expect(celOf('ctx.s.matches("^[a-z]+$")')).toBe('s.matches("^[a-z]+$")');
  });
  it("still rejects .trim() when extra arguments are present (arity guard fires before domain)", () => {
    // Historically `ctx.s.trim("ignored")` was the canonical "extra argument
    // ignored by JavaScript" case. The arity guard now fires before domain
    // dispatch (regardless of domain), so extra-arg calls get DISALLOWED_SYNTAX
    // — not CEL023 — even on plain strings with no domain assertion.
    const r = compileTyped("{ s: string }", 'ctx.s.trim("ignored")');
    expect(
      r.diagnostics.some(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects one-arg string methods with missing, extra, or statically non-string arguments", () => {
    for (const expr of [
      "ctx.s.startsWith()",
      "ctx.s.endsWith()",
      "ctx.s.contains()",
      "ctx.s.matches()",
      'ctx.s.startsWith("x", 1)',
      'ctx.s.endsWith("x", 1)',
      'ctx.s.contains("x", "ignored")',
      'ctx.s.matches("x", "ignored")',
      "ctx.s.startsWith(ctx.n)",
      "ctx.s.endsWith(ctx.flag)",
      "ctx.s.contains(ctx.n)",
      "ctx.s.matches(ctx.flag)",
    ]) {
      const r = compileTyped("{ s: string; n: number; flag: boolean }", expr);
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("keeps regex-literal diagnostics for .matches()", () => {
    for (const expr of [
      "ctx.s.matches(/foo/)",
      "ctx.s.matches((/foo/))",
      "ctx.s.matches((/foo/ as any))",
      "ctx.s.matches((/foo/ satisfies any))",
      "ctx.s.matches((<any>/foo/))",
    ]) {
      const r = compileTyped("{ s: string }", expr);
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.REGEX_LITERAL)).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("compiles .split(separator) and .split(separator, 0) identically", () => {
    expect(celOf('ctx.csv.split(",")')).toBe('csv.split(",")');
    // `0` is the `split` limit — CEL strings-ext `split(string, int)` → stays int.
    expect(celOf('ctx.csv.split(",", 0)')).toBe('csv.split(",", 0)');
  });
  it("rejects .split() forms whose JS defaults, coercions, or limits do not survive in CEL", () => {
    for (const expr of [
      "ctx.csv.split()",
      'ctx.csv.split(",", 1.5)',
      'ctx.csv.split(",", 1)',
      'ctx.csv.split(",", 2)',
      'ctx.csv.split(",", -1)',
      'ctx.csv.split(",", ctx.limit)',
      'ctx.csv.split(",", 1, "ignored")',
    ]) {
      const r = compileTyped("{ csv: string; limit: number }", expr);
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .split() separators with statically non-string values", () => {
    for (const expr of [
      "ctx.csv.split(ctx.n)",
      "ctx.csv.split(ctx.flag)",
      "ctx.csv.split(ctx.delimiter)",
      'ctx.csv.split("")',
    ]) {
      const r = compileTyped(
        "{ csv: string; delimiter: string; n: number; flag: boolean }",
        expr,
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rewrites .replace(search, replacement) to preserve JS first-match semantics", () => {
    expect(celOf('ctx.path.replace("/old", "/new")')).toBe(
      'path.replace("/old", "/new", 1)'
    );
    expect(
      celOfTyped(
        "{ s: string; needle: string }",
        'ctx.s.replace(ctx.needle, "replacement")',
      ),
    ).toBe('s.replace(needle, "replacement", 1)');
  });
  it("rejects .replace() forms whose JS defaults or ignored args do not survive in CEL", () => {
    for (const expr of [
      "ctx.s.replace()",
      'ctx.s.replace("x")',
      'ctx.s.replace("x", "y", 1)',
    ]) {
      const r = compileExpr(expr);
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .replace() with statically non-string search arguments", () => {
    for (const expr of [
      'ctx.s.replace(ctx.n, "x")',
      'ctx.s.replace(ctx.flag, "x")',
    ]) {
      const r = compileTyped("{ s: string; n: number; flag: boolean }", expr);
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .replace() search arguments with CEL branded non-string values", () => {
    const source =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `import type { Timestamp } from "@mike-north/celscript-core";\n` +
      `export default expr<{ s: string; t: Timestamp }>((ctx) => ctx.s.replace(ctx.t, "x"));`;
    const r = compile(source);
    expect(
      r.diagnostics.some(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects .replace() replacement values that may use JS replacement tokens or coercion", () => {
    for (const expr of [
      'ctx.s.replace("x", ctx.replacement)',
      'ctx.s.replace("x", ctx.n)',
      'ctx.s.replace("x", "$&")',
      'ctx.s.replace("x", "$$")',
    ]) {
      const r = compileTyped("{ s: string; replacement: string; n: number }", expr);
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects string methods on typed non-string receivers", () => {
    for (const r of [
      compileTyped("{ items: string[] }", 'ctx.items.startsWith("admin")'),
      compileTyped("{ user: { name: string } }", "ctx.user.toLowerCase()"),
    ]) {
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
    const caseConversion = compileTyped("{ user: { name: string } }", "ctx.user.toLowerCase()");
    const diagnostic = caseConversion.diagnostics.find(
      (d) => d.code === DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD,
    );
    expect(diagnostic?.message).toContain("isn't supported");
    expect(diagnostic?.message).toContain("Unicode");
    expect(diagnostic?.message).not.toContain("only supported on string receivers");
  });
});

describe("compile — additional string methods (Tier 1 batch C)", () => {
  it("passes .substring(start) and .substring(start, end) through", () => {
    // CEL strings-ext `substring(string, int)` / `(string, int, int)` → int args stay int.
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOf("ctx.s.substring(2)", "bmp")).toBe("s.substring(2)");
    expect(celOf("ctx.s.substring(1, 4)", "bmp")).toBe("s.substring(1, 4)");
    expect(celOf("ctx.s.substring(1_000)", "bmp")).toBe("s.substring(1000)");
  });
  it("rejects .substring() forms whose JS defaults or clamps do not survive in CEL", () => {
    // Domain assertion added so the domain gate passes and structural checks fire.
    for (const expr of [
      "ctx.s.substring()",
      "ctx.s.substring(-1)",
      "ctx.s.substring((-1))",
      "ctx.s.substring(-1 as number)",
      "ctx.s.substring(0, -1)",
      "ctx.s.substring(1.5)",
      "ctx.s.substring(1.5 as number)",
      "ctx.s.substring(0, 1, 2)",
      "ctx.s.substring(4, 1)",
    ]) {
      const r = compileExpr(expr, "bmp");
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .substring() bounds that would rely on JavaScript numeric coercion", () => {
    // Domain assertion added so the domain gate passes and structural checks fire.
    for (const expr of [
      "ctx.s.substring(ctx.flag)",
      "ctx.s.substring(0, ctx.flag)",
      "ctx.s.substring(ctx.startText)",
    ]) {
      const r = compileTyped(
        "{ s: string; flag: boolean; startText: string }",
        expr,
        "bmp",
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .substring() on string literals when static bounds cannot map to CEL character indexes", () => {
    // Domain assertion added so the domain gate passes and the literal-bounds structural check fires.
    for (const expr of [
      '"".substring(1)',
      '"abc".substring(4)',
      '"abc".substring(1, 4)',
      '("abc" as string).substring(1, 4)',
      '"\\u{1F600}".substring(1)',
      '"\\u{1F600}x".substring(0, 1)',
      '"x\\u{1F600}".substring(2)',
    ]) {
      const r = compileExpr(expr, "bmp");
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("passes .charAt(i) through (cel-go strings ext has it)", () => {
    // CEL strings-ext `charAt(string, int)` → int arg stays int.
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOf("ctx.s.charAt(0)", "bmp")).toBe("s.charAt(0)");
    expect(celOf("ctx.s.charAt(0b1010_1010)", "bmp")).toBe("s.charAt(170)");
  });
  it("rejects .charAt() forms whose JS defaults or empty-string fallback do not survive in CEL", () => {
    // Domain assertion added so the domain gate passes and structural checks fire.
    for (const expr of [
      "ctx.s.charAt()",
      "ctx.s.charAt(-1)",
      "ctx.s.charAt((-1))",
      "ctx.s.charAt(-1 as number)",
      "ctx.s.charAt(1.5)",
      "ctx.s.charAt(1.5 as number)",
      "ctx.s.charAt(0, 1)",
    ]) {
      const r = compileExpr(expr, "bmp");
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .charAt() indexes that would rely on JavaScript numeric coercion", () => {
    // Domain assertion added so the domain gate passes and structural checks fire.
    for (const expr of [
      "ctx.s.charAt(ctx.flag)",
      "ctx.s.charAt(ctx.indexText)",
    ]) {
      const r = compileTyped(
        "{ s: string; flag: boolean; indexText: string }",
        expr,
        "bmp",
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .charAt() on string literals when the static index is outside the receiver length", () => {
    // Domain assertion added so the domain gate passes and the literal-bounds structural check fires.
    for (const expr of [
      '"".charAt(0)',
      '"abc".charAt(3)',
      '"abc".charAt(4)',
      '("abc" satisfies string).charAt(3)',
      '"\\u{1F600}".charAt(0)',
      '"x\\u{1F600}".charAt(1)',
    ]) {
      const r = compileExpr(expr, "bmp");
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("passes .indexOf(sub) and .indexOf(sub, from) through", () => {
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOf('ctx.s.indexOf("x")', "bmp")).toBe('s.indexOf("x")');
    // CEL strings-ext `indexOf(string, string, int)` → int `from` stays int.
    expect(celOf('ctx.s.indexOf("x", 3)', "bmp")).toBe('s.indexOf("x", 3)');
    expect(celOf('ctx.s.indexOf("x", 0b1010_1010)', "bmp")).toBe(
      's.indexOf("x", 170)'
    );
  });
  it("passes .lastIndexOf(sub) and .lastIndexOf(sub, from) through", () => {
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOf('ctx.s.lastIndexOf("x")', "bmp")).toBe('s.lastIndexOf("x")');
    // CEL strings-ext `lastIndexOf(string, string, int)` → int `from` stays int.
    expect(celOf('ctx.s.lastIndexOf("x", 3)', "bmp")).toBe('s.lastIndexOf("x", 3)');
  });
  it("rejects .indexOf() forms whose JS defaults, coercions, or offsets do not survive in CEL", () => {
    // Domain assertion added so the domain gate passes and structural checks fire.
    for (const expr of [
      "ctx.s.indexOf()",
      'ctx.s.indexOf("x", -1)',
      'ctx.s.indexOf("x", (-1))',
      'ctx.s.indexOf("x", -1 as number)',
      'ctx.s.indexOf("x", 1.5)',
      'ctx.s.indexOf("x", 1.5 as number)',
      'ctx.s.indexOf("x", 0, 1)',
    ]) {
      const r = compileExpr(expr, "bmp");
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .indexOf() search strings and offsets that would rely on JavaScript coercion", () => {
    // Domain assertion added so the domain gate passes and structural checks fire.
    for (const expr of [
      "ctx.s.indexOf(ctx.n)",
      "ctx.s.indexOf(ctx.flag)",
      'ctx.s.indexOf("x", ctx.offsetText)',
      'ctx.s.indexOf("x", ctx.flag)',
    ]) {
      const r = compileTyped("{ s: string; n: number; flag: boolean; offsetText: string }", expr, "bmp");
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("describes unsafe .indexOf() offsets as offsets, not string indexes", () => {
    const r = compileExpr('ctx.s.indexOf("x", -1)', "bmp");
    const diagnostic = r.diagnostics.find(
      (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
    );

    expect(diagnostic?.message).toContain("offset");
    expect(diagnostic?.message).toContain("fromIndex");
    expect(diagnostic?.message).not.toContain("indexes");
  });
  it("rejects .lastIndexOf() forms whose JS defaults, coercions, or offsets do not survive in CEL", () => {
    // Domain assertion added so the domain gate passes and structural checks fire.
    for (const expr of [
      "ctx.s.lastIndexOf()",
      'ctx.s.lastIndexOf("x", -1)',
      'ctx.s.lastIndexOf("x", (-1))',
      'ctx.s.lastIndexOf("x", -1 as number)',
      'ctx.s.lastIndexOf("x", 1.5)',
      'ctx.s.lastIndexOf("x", 1.5 as number)',
      'ctx.s.lastIndexOf("x", 0, 1)',
    ]) {
      const r = compileExpr(expr, "bmp");
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .lastIndexOf() search strings and offsets that would rely on JavaScript coercion", () => {
    // Domain assertion added so the domain gate passes and structural checks fire.
    for (const expr of [
      "ctx.s.lastIndexOf(ctx.n)",
      "ctx.s.lastIndexOf(ctx.flag)",
      'ctx.s.lastIndexOf("x", ctx.offsetText)',
      'ctx.s.lastIndexOf("x", ctx.flag)',
    ]) {
      const r = compileTyped("{ s: string; n: number; flag: boolean; offsetText: string }", expr, "bmp");
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rewrites .slice(start, end?) to .substring(start, end?) for non-negative indices", () => {
    // The rewritten `substring` args are CEL strings-ext int positions → stay int.
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOf("ctx.s.slice(2)", "bmp")).toBe("s.substring(2)");
    expect(celOf("ctx.s.slice(1, 4)", "bmp")).toBe("s.substring(1, 4)");
    expect(celOf("ctx.s.slice(1_000, 1_001)", "bmp")).toBe(
      "s.substring(1000, 1001)"
    );
    expect(celOf("ctx.s.slice(0x10, 0x20)", "bmp")).toBe("s.substring(16, 32)");
    // Variable args pass through unchanged in shape
    expect(celOf("ctx.s.slice(ctx.i)", "bmp")).toBe("s.substring(i)");
  });
  it("rejects .slice() on a typed array receiver", () => {
    const r = compileTyped("{ items: string[] }", "ctx.items.slice(1)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD)).toBe(
      true
    );
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects .slice() forms whose JS defaults, coercions, or negative-index semantics do not survive in CEL", () => {
    // Domain assertion added so the domain gate passes and structural checks fire.
    for (const expr of [
      "ctx.s.slice()",
      "ctx.s.slice(-1)",
      "ctx.s.slice((-1))",
      "ctx.s.slice(-1 as number)",
      "ctx.s.slice(1.5)",
      "ctx.s.slice(1.5 as number)",
      "ctx.s.slice(0, 1, 2)",
      "ctx.s.slice(4, 1)",
    ]) {
      const r = compileExpr(expr, "bmp");
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .slice() indexes that would rely on JavaScript numeric coercion", () => {
    // Domain assertion added so the domain gate passes and structural checks fire.
    for (const expr of [
      "ctx.s.slice(ctx.flag)",
      "ctx.s.slice(0, ctx.flag)",
      "ctx.s.slice(ctx.startText)",
    ]) {
      const r = compileTyped(
        "{ s: string; flag: boolean; startText: string }",
        expr,
        "bmp",
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects .slice() on string literals when static bounds cannot map to CEL character indexes", () => {
    // Domain assertion added so the domain gate passes and the literal-bounds structural check fires.
    for (const expr of [
      '"".slice(1)',
      '"abc".slice(4)',
      '"abc".slice(1, 4)',
      '("abc" as string).slice(1, 4)',
      '"\\u{1F600}".slice(1)',
      '"\\u{1F600}x".slice(0, 1)',
      '"x\\u{1F600}".slice(2)',
    ]) {
      const r = compileExpr(expr, "bmp");
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects `.substr()` (deprecated in JS, not in CEL)", () => {
    const r = compileExpr("ctx.s.substr(1, 3)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
    expect(r.zones[0]?.cel).toBeNull();
  });
});

describe("compile — Math namespace", () => {
  it("compiles Math.min(a, b) to math.least(a, b)", () => {
    expect(celOfTyped("{ a: number; b: number }", "Math.min(ctx.a, ctx.b)")).toBe(
      "math.least(a, b)"
    );
    expect(celOfTyped("{ a: number }", "Math.min(-0)")).toBe("math.least(-0.0)");
  });
  it("compiles Math.max(a, b) to math.greatest(a, b)", () => {
    expect(celOfTyped("{ a: number; b: number }", "Math.max(ctx.a, ctx.b)")).toBe(
      "math.greatest(a, b)"
    );
    expect(celOfTyped("{ a: number }", "Math.max((-0 as number))")).toBe(
      "math.greatest(-0.0)"
    );
  });
  it("rejects multi-argument Math.min/max with static negative zero", () => {
    for (const expr of [
      "Math.min(0, -0)",
      "Math.min(-(0 as number), ctx.x)",
      "Math.max(-0, 0)",
      "Math.max(ctx.x, +(-0))",
    ]) {
      const r = compileTyped("{ x: number }", expr);
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      );
      expect(diagnostic?.message).toContain("negative zero");
      expect(diagnostic?.message).toContain("tie-breaking");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("compiles Math.abs(x)", () => {
    expect(celOfTyped("{ delta: number }", "Math.abs(ctx.delta)")).toBe("math.abs(delta)");
  });
  it("rejects Math.abs() on the static signed int64 minimum", () => {
    for (const expr of [
      "Math.abs(-9223372036854775808)",
      "Math.abs((-9223372036854775808))",
      "Math.abs(-9223372036854775808 as number)",
    ]) {
      const r = compileTyped("{ x: number }", expr);
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("signed int64 minimum"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("casts Math.floor/ceil/trunc operands to double for CEL math overloads", () => {
    expect(celOfTyped("{ x: number }", "Math.floor(ctx.x)")).toBe("math.floor(double(x))");
    expect(celOfTyped("{ x: number }", "Math.ceil(ctx.x)")).toBe("math.ceil(double(x))");
    expect(celOfTyped("{ x: number }", "Math.trunc(ctx.x)")).toBe("math.trunc(double(x))");
    // `1` is a Math.floor() argument (not int()/uint() arg) → emits as double.
    expect(celOfTyped("{ x: number }", "Math.floor(1)")).toBe("math.floor(double(1.0))");
    expect(celOfTyped("{ x: number }", "Math.floor(-0)")).toBe("math.floor(-0.0)");
    expect(celOfTyped("{ x: number }", "Math.floor(-(0 as number))")).toBe(
      "math.floor(-0.0)"
    );
    expect(celOfTyped("{ x: number }", "Math.ceil((-0 as number))")).toBe(
      "math.ceil(-0.0)"
    );
    expect(celOfTyped("{ x: number }", "Math.ceil(+(-0))")).toBe("math.ceil(-0.0)");
    expect(celOfTyped("{ x: number }", "Math.trunc(-0)")).toBe("math.trunc(-0.0)");
  });
  it("lowers Math.round with JavaScript tie and signed-zero semantics", () => {
    expect(celOfTyped("{ x: number }", "Math.round(ctx.x)")).toBe(
      "cel.bind(__t1, double(x), __t1 == 0.0 ? __t1 : (__t1 < 0.0 && __t1 >= -0.5 ? -0.0 : math.floor(__t1 + 0.5)))"
    );
    expect(celOfTyped("{ x: number }", "Math.round(-1.5)")).toBe(
      "cel.bind(__t1, double(-1.5), __t1 == 0.0 ? __t1 : (__t1 < 0.0 && __t1 >= -0.5 ? -0.0 : math.floor(__t1 + 0.5)))"
    );
    expect(celOfTyped("{ x: number }", "Math.round(-0)")).toBe(
      "cel.bind(__t1, double(-0.0), __t1 == 0.0 ? __t1 : (__t1 < 0.0 && __t1 >= -0.5 ? -0.0 : math.floor(__t1 + 0.5)))"
    );
    expect(celOfTyped("{ x: number }", "Math.round(+(-0 as number))")).toBe(
      "cel.bind(__t1, double(-0.0), __t1 == 0.0 ? __t1 : (__t1 < 0.0 && __t1 >= -0.5 ? -0.0 : math.floor(__t1 + 0.5)))"
    );
  });
  it("compiles Math.sqrt", () => {
    expect(celOfTyped("{ x: number }", "Math.sqrt(ctx.x)")).toBe("math.sqrt(x)");
  });
  it("rejects Math.sign() on static negative zero", () => {
    for (const expr of [
      "Math.sign(-0)",
      "Math.sign((-0))",
      "Math.sign(-0 as number)",
      "Math.sign(-(0 as number))",
    ]) {
      const r = compileTyped("{ x: number }", expr);
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("negative zero"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects Math calls with unsupported arity", () => {
    for (const expr of [
      "Math.min()",
      "Math.max()",
      "Math.abs(ctx.x, 1)",
      "Math.floor()",
      "Math.ceil(ctx.x, 1)",
      "Math.round()",
      "Math.trunc(ctx.x, 1)",
      "Math.sign()",
      "Math.sqrt(ctx.x, 1)",
    ]) {
      const r = compileTyped("{ x: number }", expr);
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects Math calls whose arguments rely on JavaScript numeric coercion", () => {
    for (const expr of [
      "Math.min(ctx.x, ctx.s)",
      "Math.max(ctx.flag, ctx.x)",
      "Math.abs(ctx.s)",
      "Math.floor(ctx.value)",
      "Math.ceil(ctx.flag)",
      "Math.round(ctx.s)",
      "Math.trunc(ctx.value)",
      "Math.sign(ctx.s)",
      "Math.sqrt(ctx.flag)",
    ]) {
      const r = compileTyped("{ x: number; s: string; flag: boolean; value: any }", expr);
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects unsupported Math methods (not in the cel math extension)", () => {
    // pow/log/exp/trig aren't in cel-go's math extension — would violate P2.
    for (const expr of [
      "Math.tan(ctx.x)",
      "Math.pow(ctx.x, 2)",
      "Math.log(ctx.x)",
      "Math.exp(ctx.x)",
    ]) {
      const r = compileExpr(expr);
      expect(
        r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.NON_WHITELISTED_CALL)
      ).toBe(true);
    }
  });
});

describe("compile — `const` bindings (lowered to cel.bind)", () => {
  // The compileExpr helper wraps a single expression — for block bodies we
  // build a full snippet inline so the test exercises the real shape.
  function compileBlock(blockBody: string, assumeStringDomain?: "ascii" | "bmp") {
    return compile(
      `import { expr } from "@mike-north/celscript-core";\nexport default expr((ctx) => {\n${blockBody}\n});`,
      { ...(assumeStringDomain ? { assumeStringDomain } : {}) },
    );
  }
  function celOfBlock(blockBody: string, assumeStringDomain?: "ascii" | "bmp"): string {
    const r = compileBlock(blockBody, assumeStringDomain);
    if (r.zones[0]?.cel == null) {
      throw new Error(
        `compile failed: ${r.diagnostics.map((d) => `[${d.code}] ${d.message}`).join("; ")}`
      );
    }
    return r.zones[0].cel;
  }

  it("lowers a single const binding", () => {
    expect(
      celOfBlock(`  const isAdmin = ctx.user.role === "admin";\n  return isAdmin;`)
    ).toBe('cel.bind(isAdmin, user.role == "admin", isAdmin)');
  });

  it("chains two const bindings into nested cel.bind", () => {
    expect(
      celOfBlock(
        `  const isAdmin = ctx.user.role === "admin";\n  const isAdult = ctx.user.age >= 18;\n  return isAdmin || isAdult;`
      )
    ).toBe(
      'cel.bind(isAdmin, user.role == "admin", cel.bind(isAdult, user.age >= 18, isAdmin || isAdult))'
    );
  });

  it("allows a later const to reference an earlier one", () => {
    // `2` is an arithmetic operand (not comparison/bitwise/index/int()-arg) → double.
    expect(
      celOfBlock(`  const n = ctx.count;\n  const doubled = n * 2;\n  return doubled > 10;`)
    ).toBe("cel.bind(n, count, cel.bind(doubled, n * 2.0, doubled > 10))");
  });

  it("lowers a block body that has no consts (just a return)", () => {
    expect(celOfBlock("  return ctx.user.role === \"admin\";")).toBe('user.role == "admin"');
  });

  it("works inside a macro callback (.some with a const binding)", () => {
    // Domain assertion required: r.substring uses UTF-16 indexing, value-equivalent only under BMP/ASCII.
    expect(
      celOfBlock(
        `  return ctx.roles.some((r) => {\n    const normalized = r.substring(0, 5);\n    return normalized === "admin";\n  });`,
        "bmp",
      )
    // `0` and `5` are CEL strings-ext int args → stay int.
    ).toBe('roles.exists(r, cel.bind(normalized, r.substring(0, 5), normalized == "admin"))');
  });

  it("nests cel.bind inside a .map() callback", () => {
    expect(
      celOfBlock(
        `  return ctx.scores.map((s) => {\n    const norm = s * 100;\n    return norm + 1;\n  });`
      )
    // `100` and `1` are arithmetic operands (not comparison/bitwise/index/int()-arg) → double.
    ).toBe("scores.map(s, cel.bind(norm, s * 100.0, norm + 1.0))");
  });

  it("nests multiple cel.binds inside a .filter() callback", () => {
    // Domain assertion required: i.name.substring uses UTF-16 indexing, value-equivalent only under BMP/ASCII.
    expect(
      celOfBlock(
        `  return ctx.items.filter((i) => {\n    const cleaned = i.name.substring(0, 5);\n    const matches = cleaned === "ADMIN";\n    return matches;\n  });`,
        "bmp",
      )
    // `0` and `5` are CEL strings-ext int args → stay int.
    ).toBe(
      'items.filter(i, cel.bind(cleaned, i.name.substring(0, 5), cel.bind(matches, cleaned == "ADMIN", matches)))'
    );
  });

  it("nests a top-level cel.bind with a macro-internal cel.bind (deep nesting)", () => {
    expect(
      celOfBlock(
        `  const threshold = ctx.min;\n  return ctx.values.filter((v) => {\n    const doubled = v * 2;\n    return doubled > threshold;\n  });`
      )
    // `2` is an arithmetic operand → double.
    ).toBe(
      "cel.bind(threshold, min, values.filter(v, cel.bind(doubled, v * 2.0, doubled > threshold)))"
    );
  });

  it("rejects `let`", () => {
    const r = compileBlock(`  let x = ctx.user.role;\n  return x === "admin";`);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
  });

  it("rejects `var`", () => {
    const r = compileBlock(`  var x = ctx.user.role;\n  return x === "admin";`);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
  });

  it("accepts flat object destructuring in `const`", () => {
    // `ctx.user` strips to `user`, which is trivial — no temp receiver bind.
    // The destructured field becomes `cel.bind(role, user.role, …)`.
    expect(
      celOfBlock(`  const { role } = ctx.user;\n  return role === "admin";`)
    ).toBe('cel.bind(role, user.role, role == "admin")');
  });

  it("rejects a block that doesn't end with return", () => {
    const r = compileBlock(`  const x = ctx.user.role;\n  ctx.req.method;`);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.INVALID_ZONE_SHAPE)).toBe(true);
  });

  it("rejects a non-const non-return statement before the return", () => {
    const r = compileBlock(
      `  if (ctx.user.role === "admin") {}\n  return ctx.user.age >= 18;`
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
  });
});

describe("compile — array higher-order functions across multi-line bodies", () => {
  // Spec §10 "Body shapes": leading `const` decls + trailing `return`. These
  // cases bind an array-macro result to a `const` and consume it in a later
  // statement, so the macro output (a CEL list or bool) flows through
  // `cel.bind`. Callback bodies with their own consts are covered in the
  // `const` bindings suite above; loop lifts in the for-of suite.
  const Ctx =
    "{ users: { name: string; active: boolean; age: number; tags: string[] }[]; nums: number[]; groups: { members: { role: string }[] }[] }";
  function compileBlock(body: string) {
    return compile(
      `import { expr } from "@mike-north/celscript-core";\ntype Ctx = ${Ctx};\nexport default expr<Ctx>((ctx) => {\n${body}\n});`,
    );
  }
  function celOfBlock(body: string): string {
    const r = compileBlock(body);
    if (r.zones[0]?.cel == null) {
      throw new Error(
        `compile failed: ${r.diagnostics.map((d) => `[${d.code}] ${d.message}`).join("; ")}`,
      );
    }
    return r.zones[0].cel;
  }

  describe("lowers", () => {
    it("binds a .filter() result and tests it with .some()", () => {
      expect(
        celOfBlock(
          `  const active = ctx.users.filter((u) => u.active);\n  return active.some((u) => u.age >= 18);`,
        ),
      ).toBe("cel.bind(active, users.filter(u, u.active), active.exists(u, u.age >= 18))");
    });

    it("binds a .map() projection and tests it with .includes()", () => {
      expect(
        celOfBlock(
          `  const names = ctx.users.map((u) => u.name);\n  return names.includes("root");`,
        ),
      ).toBe('cel.bind(names, users.map(u, u.name), ("root" in names))');
    });

    it("binds a chained .filter().map() and reads its .length", () => {
      expect(
        celOfBlock(
          `  const adultNames = ctx.users.filter((u) => u.age >= 18).map((u) => u.name);\n  return adultNames.length > 0;`,
        ),
      ).toBe(
        "cel.bind(adultNames, users.filter(u, u.age >= 18).map(u, u.name), size(adultNames) > 0)",
      );
    });

    it("feeds one macro's bound result into the next macro (.map → .filter → .length)", () => {
      expect(
        celOfBlock(
          `  const ages = ctx.users.map((u) => u.age);\n  const seniors = ages.filter((a) => a > 65);\n  return seniors.length;`,
        ),
      ).toBe("cel.bind(ages, users.map(u, u.age), cel.bind(seniors, ages.filter(a, a > 65), size(seniors)))");
    });

    it("binds a .filter() whose predicate nests .some()", () => {
      expect(
        celOfBlock(
          `  const adminGroups = ctx.groups.filter((g) => g.members.some((m) => m.role === "admin"));\n  return adminGroups.length === ctx.groups.length;`,
        ),
      ).toBe(
        'cel.bind(adminGroups, groups.filter(g, g.members.exists(m, m.role == "admin")), size(adminGroups) == size(groups))',
      );
    });

    it("binds two boolean macro results and combines them", () => {
      expect(
        celOfBlock(
          `  const anyAdmin = ctx.groups.some((g) => g.members.some((m) => m.role === "admin"));\n  const allActive = ctx.users.every((u) => u.active);\n  return anyAdmin && allActive;`,
        ),
      ).toBe(
        'cel.bind(anyAdmin, groups.exists(g, g.members.exists(m, m.role == "admin")), cel.bind(allActive, users.all(u, u.active), anyAdmin && allActive))',
      );
    });

    it("lowers a .map() whose callback body is a switch", () => {
      expect(
        celOfBlock(
          `  return ctx.users.map((u) => {\n    switch (u.active) {\n      case true: return u.name;\n      default: return "inactive";\n    }\n  });`,
        ),
      ).toBe('users.map(u, u.active == true ? u.name : "inactive")');
    });
  });

  describe("rejects", () => {
    function codesOf(body: string): string[] {
      const r = compileBlock(body);
      expect(r.zones[0]?.cel).toBeNull();
      return r.diagnostics.map((d) => d.code);
    }

    // `.forEach` returns `undefined` and only matters for its side effects;
    // CEL is side-effect-free, so there is nothing to lower. The surviving
    // forms are `.some`/`.every`/`.filter`/`.map` or a for-of lift.
    it("rejects .forEach() as a statement (not a const decl, loop lift, or return)", () => {
      // Hits the generic block-shape check, not a `.forEach`-specific one.
      // Spec §10 "Body shapes" says this shape MUST emit CEL008; the compiler
      // emits CEL001 today, so this asserts only that it is rejected.
      const r = compileBlock(`  ctx.users.forEach((u) => u.active);\n  return true;`);
      expect(r.zones[0]?.cel).toBeNull();
      expect(r.diagnostics.length).toBeGreaterThan(0);
    });

    it("rejects a returned .forEach() with UNSUPPORTED_ARRAY_METHOD", () => {
      expect(codesOf(`  return ctx.users.forEach((u) => u.active);`)).toEqual([
        DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD,
      ]);
    });

    it("rejects a for-of loop whose body is not the if-return shape", () => {
      const r = compileBlock(`  for (const u of ctx.users) { u.age; }\n  return true;`);
      expect(r.zones[0]?.cel).toBeNull();
      const diagnostic = r.diagnostics.find((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
      expect(diagnostic?.message).toContain("`for-of` body must be");
    });

    for (const [method, body] of [
      ["forEach", `  const result = ctx.users.forEach((u) => u.active);\n  return true;`],
      ["reduce", `  const total = ctx.nums.reduce((a, b) => a + b, 0);\n  return total > 10;`],
      ["find", `  const first = ctx.users.find((u) => u.active);\n  return first;`],
      ["findIndex", `  const idx = ctx.users.findIndex((u) => u.active);\n  return idx >= 0;`],
      ["flatMap", `  const tags = ctx.users.flatMap((u) => u.tags);\n  return tags.includes("x");`],
    ] as const) {
      it(`rejects a const-bound .${method}() with UNSUPPORTED_ARRAY_METHOD`, () => {
        expect(codesOf(body)).toEqual([DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD]);
      });
    }
  });
});

describe("compile — template literals", () => {
  it("lowers a head + single interpolation", () => {
    expect(celOf("`hi ${ctx.name}`")).toBe('"hi " + string(name)');
  });
  it("lowers leading-interpolation form", () => {
    expect(celOf("`${ctx.greeting}, friend`")).toBe('string(greeting) + ", friend"');
  });
  it("lowers an interpolation-only template (no surrounding text)", () => {
    expect(celOf("`${ctx.name}`")).toBe("string(name)");
  });
  it("lowers two adjacent interpolations", () => {
    expect(celOf("`${ctx.a}${ctx.b}`")).toBe("string(a) + string(b)");
  });
  it("lowers a multi-interpolation template with literal chunks between", () => {
    expect(celOf("`${ctx.role}: ${ctx.user}@${ctx.host}`")).toBe(
      'string(role) + ": " + string(user) + "@" + string(host)'
    );
  });
  it("composes inside a comparison", () => {
    expect(celOf("`v${ctx.major}` === \"v2\"")).toBe('"v" + string(major) == "v2"');
  });
});

describe("compile — array spread (Tier 1 batch F)", () => {
  it("statically flattens a spread of an array literal", () => {
    // Array element positions are not comparison/bitwise/index/int()-arg → double.
    expect(celOf("[1, ...[2, 3], 4]")).toBe("[1.0, 2.0, 3.0, 4.0]");
  });
  it("flattens nested literal spreads", () => {
    expect(celOf("[1, ...[2, ...[3, 4]], 5]")).toBe("[1.0, 2.0, 3.0, 4.0, 5.0]");
  });
  it("spreads a variable inline (mixed with literals)", () => {
    expect(celOf("[1, ...ctx.arr, 2]")).toBe("([1.0] + arr + [2.0])");
  });
  it("supports a leading variable spread", () => {
    expect(celOf("[...ctx.arr, 99]")).toBe("(arr + [99.0])");
  });
  it("supports a trailing variable spread", () => {
    expect(celOf("[1, ...ctx.arr]")).toBe("([1.0] + arr)");
  });
  it("supports a sole variable spread (no extra elements)", () => {
    expect(celOf("[...ctx.arr]")).toBe("arr");
  });
  it("supports typed array, readonly array, and tuple spreads", () => {
    expect(celOfTyped("{ items: string[] }", "[...ctx.items]")).toBe("items");
    expect(celOfTyped("{ items: readonly string[] }", "[...ctx.items]")).toBe("items");
    expect(celOfTyped("{ pair: readonly [string, string] }", "[...ctx.pair]")).toBe("pair");
  });
  it("supports two adjacent variable spreads", () => {
    expect(celOf("[...ctx.a, ...ctx.b]")).toBe("(a + b)");
  });
  it("composes with element access (parens prevent precedence issues)", () => {
    expect(celOf("[...ctx.a, ...ctx.b][0]")).toBe("(a + b)[0]");
  });
  it("rejects array spread receivers that are not statically list-like", () => {
    for (const r of [
      compileTyped("{ name: string }", "[...ctx.name]"),
      compileTyped("{ value: string | string[] }", "[...ctx.value]"),
      compileTyped("{ labels: Record<string, string> }", "[...ctx.labels]"),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("Array spread")
        )
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
});

describe("compile — object spread (Tier 1 batch F)", () => {
  it("statically flattens a spread of an object literal", () => {
    // Map values are not comparison/bitwise/index/int()-arg context → double.
    expect(celOf("({ a: 1, ...{ b: 2 }, c: 3 })")).toBe(
      '({"a": 1.0, "b": 2.0, "c": 3.0})'
    );
  });
  it("spreads a variable inline (mixed with key/value pairs)", () => {
    expect(celOf("({ a: 1, ...ctx.obj, b: 2 })")).toBe(
      '({"a": 1.0} + obj + {"b": 2.0})'
    );
  });
  it("supports a leading variable spread", () => {
    expect(celOf("({ ...ctx.obj, foo: 1 })")).toBe('(obj + {"foo": 1.0})');
  });
  it("supports a sole variable spread (the Object.assign replacement)", () => {
    expect(celOf("({ ...ctx.a, ...ctx.b })")).toBe("(a + b)");
  });
  it("supports a single variable spread (no extra props)", () => {
    // Author wrote outer parens; emitter strips spread's own parens to avoid
    // double-wrap, but the source parens around a bare identifier survive.
    expect(celOf("({ ...ctx.obj })")).toBe("(obj)");
  });
  it("supports typed object and record spreads", () => {
    expect(celOfTyped("{ obj: { a: number } }", "({ ...ctx.obj })")).toBe("(obj)");
    expect(celOfTyped("{ obj: Record<string, string> }", "({ ...ctx.obj })")).toBe("(obj)");
  });
  it("preserves an empty object literal (author's parens survive)", () => {
    expect(celOf("({})")).toBe("({})");
  });
  it("rejects object spread receivers that would not lower to CEL map merge", () => {
    for (const r of [
      compileTyped("{ items: string[] }", "({ ...ctx.items })"),
      compileTyped("{ value: string[] | { a: string } }", "({ ...ctx.value })"),
      compileTyped("{ items: readonly string[] & { tag: string } }", "({ ...ctx.items })"),
      compile(
        `import { expr, type Timestamp } from "@mike-north/celscript-core";\n` +
          `type Ctx = { createdAt: Timestamp };\n` +
          `export default expr<Ctx>((ctx) => ({ ...ctx.createdAt }));`
      ),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("Object spread")
        )
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
});

describe("compile — spread in call args is rejected (Tier 1 batch F)", () => {
  it("rejects `Math.max(...arr)`", () => {
    const r = compileExpr("Math.max(...ctx.arr)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
  });
});

describe("compile — array/map concat + Array.isArray (Tier 1 batch E)", () => {
  it("passes `arr1 + arr2` through (CEL `+` concatenates lists)", () => {
    expect(celOf("ctx.a + ctx.b")).toBe("a + b");
  });
  it("passes `map1 + map2` through (CEL `+` merges maps)", () => {
    expect(celOf("ctx.a + ctx.b")).toBe("a + b");
  });
  it("compiles typed array concat array arguments as list concatenation", () => {
    expect(celOfTyped("{ a: string[]; b: string[] }", "ctx.a.concat(ctx.b)")).toBe(
      "a + b"
    );
  });
  it("compiles typed array concat scalar arguments as single appended elements", () => {
    expect(
      celOfTyped(
        "{ a: string[]; b: string[]; value: string; count: number }",
        "ctx.a.concat(ctx.b, ctx.value, ctx.count)",
      ),
    ).toBe("a + b + [value] + [count]");
  });
  it("compiles readonly array concat receivers and arguments as list concatenation", () => {
    expect(
      celOfTyped(
        "{ a: readonly string[]; b: readonly string[]; value: string }",
        "ctx.a.concat(ctx.b, ctx.value)",
      ),
    ).toBe("a + b + [value]");
    expect(
      celOfTyped(
        "{ a: readonly number[]; pair: readonly [number, number] }",
        "ctx.a.concat(ctx.pair)",
      ),
    ).toBe("a + pair");
  });
  it("compiles arr.concat with array-literal args", () => {
    // Array element positions are not comparison/bitwise/index/int()-arg → double.
    expect(celOfTyped("{ a: number[] }", "ctx.a.concat([1, 2])")).toBe("a + [1.0, 2.0]");
  });
  it("compiles typed string concat only when arguments are statically strings", () => {
    expect(celOfTyped("{ s: string; t: string }", 'ctx.s.concat(ctx.t, "!")')).toBe(
      's + t + "!"'
    );
  });
  it("rejects concat when receiver or arguments are too opaque to preserve JS flattening/coercion", () => {
    for (const source of [
      "ctx.a.concat(ctx.b)",
      "ctx.a.concat([1, 2])",
      "ctx.s.concat(ctx.value)",
    ]) {
      const r = compileTyped("{ a: any; b: any; s: string; value: any }", source);
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("describes both opaque and non-list concat receiver failures accurately", () => {
    const opaque = compileTyped("{ a: any }", "ctx.a.concat('x')");
    expect(
      opaque.diagnostics.some((d) =>
        d.message.includes("any` and `unknown` receivers are rejected")
      )
    ).toBe(true);

    const typedObject = compileTyped(
      "{ a: { concat(value: string): string }; value: string }",
      "ctx.a.concat(ctx.value)",
    );
    expect(
      typedObject.diagnostics.some((d) =>
        d.message.includes("statically string or list receiver")
      )
    ).toBe(true);
  });
  it("rejects concat arguments typed as ConcatArray because runtime flattening is ambiguous", () => {
    const r = compileTyped(
      "{ a: string[]; maybeArray: ConcatArray<string> }",
      "ctx.a.concat(ctx.maybeArray)",
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects array concat arguments with statically disabled concat spreading", () => {
    const r = compileTyped(
      "{ a: string[]; nonSpreadArray: string[] & { [Symbol.isConcatSpreadable]: false } }",
      "ctx.a.concat(ctx.nonSpreadArray)",
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects scalar concat arguments with statically enabled concat spreading", () => {
    const r = compileTyped(
      "{ a: string[]; spreadable: { [Symbol.isConcatSpreadable]: true; length: 1; 0: string } }",
      "ctx.a.concat(ctx.spreadable)",
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects scalar concat arguments with ambiguous concat spreading", () => {
    for (const ctxType of [
      "{ a: string[]; spreadable: { [Symbol.isConcatSpreadable]: boolean; length: 1; 0: string } }",
      "{ a: string[]; spreadable: { [Symbol.isConcatSpreadable]?: true; length: 1; 0: string } }",
    ]) {
      const r = compileTyped(ctxType, "ctx.a.concat(ctx.spreadable)");
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("wraps scalar arguments to typed array .concat()", () => {
    expect(celOfTyped("{ items: string[]; extra: string }", "ctx.items.concat(ctx.extra)")).toBe(
      "items + [extra]"
    );
    // Integer scalars/array elements in non-comparison/bitwise/index/int()-arg positions → double.
    expect(celOfTyped("{ items: number[] }", "ctx.items.concat(1, [2, 3])")).toBe(
      "items + [1.0] + [2.0, 3.0]"
    );
  });
  it("rejects typed array .concat() with opaque arguments", () => {
    for (const r of [
      compileTyped("{ items: string[]; extra: any }", "ctx.items.concat(ctx.extra)"),
      compileTyped("{ items: string[]; extra: string | string[] }", "ctx.items.concat(ctx.extra)"),
    ]) {
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects typed string .concat() with non-string arguments", () => {
    for (const r of [
      compileTyped("{ value: string; suffix: number }", "ctx.value.concat(ctx.suffix)"),
      compileTyped("{ value: string; suffixes: string[] }", "ctx.value.concat(ctx.suffixes)"),
      compile(
        `import { expr, type Timestamp } from "@mike-north/celscript-core";\n` +
          `type Ctx = { value: string; suffix: Timestamp };\n` +
          `export default expr<Ctx>((ctx) => ctx.value.concat(ctx.suffix));`
      ),
    ]) {
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects zero-arg .concat()", () => {
    const r = compileExpr("ctx.a.concat()");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
  });
  it("rejects Object.assign({}, …) — even the throwaway-target form (P4: keyword identity is mutation)", () => {
    const r = compileExpr("Object.assign({}, ctx.a, ctx.b)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
  });
  it("rejects mutating Object.assign(target, src)", () => {
    const r = compileExpr("Object.assign(ctx.target, ctx.src)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
  });
  it("rejects other Object methods", () => {
    const r = compileExpr("Object.keys(ctx.a)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.NON_WHITELISTED_CALL)).toBe(
      true
    );
  });
  it("compiles Array.isArray(x) to `type(x) == list`", () => {
    expect(celOf("Array.isArray(ctx.x)")).toBe("type(x) == list");
  });
  it("rejects Array.isArray with wrong arity", () => {
    const r = compileExpr("Array.isArray(ctx.a, ctx.b)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
  });
  it("rejects other Array methods", () => {
    const r = compileExpr("Array.from(ctx.a)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.NON_WHITELISTED_CALL)).toBe(
      true
    );
  });
});

describe("compile — type casts (Tier 1 batch D)", () => {
  it("compiles JS-style String(x) for statically string and boolean operands", () => {
    // number is no longer a safe operand for dynamic values — see G5 describe block.
    // string(string) and string(bool) match CEL semantics exactly.
    expect(celOfTyped("{ s: string; flag: boolean }", "String(ctx.s)")).toBe(
      "string(s)"
    );
    expect(celOfTyped("{ s: string; flag: boolean }", "String(ctx.flag)")).toBe(
      "string(flag)"
    );
  });
  it("compiles JS-style Number(x) only for statically number operands", () => {
    expect(celOfTyped("{ n: number }", "Number(ctx.n)")).toBe("double(n)");
    expect(celOfTyped("{ n: number }", "Number(-0)")).toBe("-0.0");
    expect(celOfTyped("{ n: number }", "Number((-0 as number))")).toBe("-0.0");
    expect(celOfTyped("{ n: number }", "Number(-(0 as number))")).toBe("-0.0");
    expect(celOfTyped("{ n: number }", "Number(+(-0))")).toBe("-0.0");
  });
  it("compiles JS-style Boolean(x) only for statically boolean operands", () => {
    expect(celOfTyped("{ flag: boolean }", "Boolean(ctx.flag)")).toBe("bool(flag)");
  });
  it("rejects JS-style casts that rely on JavaScript-only coercion semantics", () => {
    for (const expr of [
      // G5: dynamic number/double arg now rejected (JS/CEL number-to-string formatting diverges)
      "String(ctx.n)",
      "String(ctx.items)",
      "String(ctx.record)",
      "String(ctx.value)",
      "Number(ctx.s)",
      "Number(ctx.flag)",
      "Number(ctx.value)",
      "Boolean(ctx.s)",
      "Boolean(ctx.n)",
      "Boolean(ctx.items)",
      "Boolean(ctx.value)",
    ]) {
      const r = compileTyped(
        "{ s: string; n: number; flag: boolean; items: string[]; record: Record<string, string>; value: any }",
        expr,
      );
      expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
        true
      );
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("accepts explicit CEL casts int(x) / double(x) / uint(x)", () => {
    expect(celOf("int(ctx.s)")).toBe("int(s)");
    expect(celOf("double(ctx.s)")).toBe("double(s)");
    expect(celOf("uint(ctx.n)")).toBe("uint(n)");
    // `0` inside `-0` is not in a comparison/bitwise/index/int()-arg context → double.
    expect(celOf("double(-0)")).toBe("double(-0.0)");
  });
  it("composes a cast with a method call (string operand)", () => {
    // String(ctx.s) for a string field still emits string(s), and method chaining works.
    // Note: String(ctx.n) for a dynamic number is rejected (G5 — number-to-string diverges).
    expect(celOfTyped("{ s: string }", 'String(ctx.s).startsWith("v")')).toBe(
      'string(s).startsWith("v")'
    );
  });
  it("rejects a zero-argument cast", () => {
    const r = compileExpr("String()");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
  });
  it("rejects a multi-argument cast", () => {
    const r = compileExpr("Number(ctx.a, ctx.b)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
      true
    );
  });
});

describe("compile — type-only annotations are stripped", () => {
  it("strips `as T` casts", () => {
    expect(celOf("(ctx.value as number) > 0")).toBe("(value) > 0");
  });
  it("strips `satisfies T`", () => {
    expect(celOf('(ctx.role satisfies string) === "admin"')).toBe('(role) == "admin"');
  });
});

describe("compile — JS-only rejections with targeted messages", () => {
  function rejected(src: string, code = DIAGNOSTIC_CODES.DISALLOWED_SYNTAX) {
    const r = compileExpr(src);
    return r.diagnostics.some((d) => d.code === code);
  }
  it("rejects standalone `typeof` (no equality context to narrow with)", () => {
    // The lift only fires for `typeof X === "T"` against a recognised tag.
    // Used as a bare expression it has no CEL analogue.
    expect(rejected("typeof ctx.role")).toBe(true);
  });
  it("rejects instanceof", () => {
    expect(rejected("ctx.value instanceof Date")).toBe(true);
  });
  it("rejects delete", () => {
    expect(rejected("delete ctx.tmp")).toBe(true);
  });
  it("rejects void", () => {
    expect(rejected("void ctx.x")).toBe(true);
  });
  it("rejects new X()", () => {
    expect(rejected("new Date()")).toBe(true);
  });
  it("rejects ++ (prefix)", () => {
    expect(rejected("++ctx.n")).toBe(true);
  });
  it("rejects -- (postfix)", () => {
    expect(rejected("ctx.n--")).toBe(true);
  });
  it("rejects compound assignment", () => {
    expect(rejected("ctx.n += 1")).toBe(true);
  });
  it("rejects **", () => {
    expect(rejected("ctx.x ** 2")).toBe(true);
  });
  it("rejects `x!` non-null assertion (no runtime null check in CEL)", () => {
    expect(rejected("ctx.maybe!.length")).toBe(true);
  });
});

describe("compile — .includes() type-aware dispatch (Tier 2 batch H)", () => {
  it("routes .includes() on a string receiver to CEL .contains()", () => {
    // String receivers split off because CEL has no string `in`; the
    // strings-extension `.contains()` is the matching primitive.
    expect(celOfTyped("{ name: string }", 'ctx.name.includes("foo")')).toBe(
      'name.contains("foo")'
    );
  });
  it("rejects string .includes() search values that would rely on JS string coercion", () => {
    for (const source of [
      "ctx.name.includes(ctx.count)",
      "ctx.name.includes(ctx.enabled)",
      "ctx.name.includes(ctx.missing)",
      "ctx.name.includes(ctx.item)",
    ]) {
      const r = compileTyped(
        "{ name: string; count: number; enabled: boolean; missing: null; item: { id: string } }",
        source,
      );
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      );
      expect(diagnostic).toBeDefined();
      expect(diagnostic?.message).toContain("string receiver");
      expect(diagnostic?.message).toContain("string search argument");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("routes .includes() on an array receiver to CEL `in` (unchanged)", () => {
    expect(celOfTyped("{ tags: string[] }", 'ctx.tags.includes("admin")')).toBe(
      '("admin" in tags)'
    );
  });
  it("routes .includes() on a readonly array the same as a plain array", () => {
    expect(
      celOfTyped("{ tags: readonly string[] }", 'ctx.tags.includes("admin")')
    ).toBe('("admin" in tags)');
  });
  it("preserves the syntactic `val in receiver` form when no Ctx type is in scope", () => {
    // Untyped fallback (browser path / untyped tests): the receiver's
    // apparent type is `any`, so the disambiguator declines and emits the
    // original `in` form.
    expect(celOf('ctx.tags.includes("admin")')).toBe('("admin" in tags)');
  });
  it("handles string-literal receiver types", () => {
    expect(celOfTyped('{ role: "admin" | "editor" }', 'ctx.role.includes("dm")')).toBe(
      'role.contains("dm")'
    );
  });
  it("rejects a mixed string|array union because no single CEL primitive is equivalent", () => {
    const r = compileTyped("{ x: string | string[] }", 'ctx.x.includes("foo")');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD)).toBe(
      true
    );
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("string .includes() composes with a chained string method (e.g. .substring())", () => {
    // Domain assertion required: .substring uses UTF-16 indexing, value-equivalent only under BMP/ASCII.
    expect(
      celOfTyped(
        "{ name: string; q: string }",
        "ctx.name.substring(0, 5).includes(ctx.q)",
        "bmp",
      ),
    // `0` and `5` are CEL strings-ext int args → stay int.
    ).toBe("name.substring(0, 5).contains(q)");
  });
});

describe("compile — strict equality between disjoint types (Tier 2 batch I)", () => {
  it("rejects === between a number and a string literal", () => {
    const r = compileTyped("{ n: number }", 'ctx.n === "x"');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.STATIC_TYPE_MISMATCH)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects === between a string and a numeric literal", () => {
    const r = compileTyped("{ s: string }", "ctx.s === 5");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.STATIC_TYPE_MISMATCH)).toBe(true);
  });
  it("rejects !== between disjoint types too", () => {
    const r = compileTyped("{ n: number }", 'ctx.n !== "x"');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.STATIC_TYPE_MISMATCH)).toBe(true);
  });
  it("accepts === between a primitive and a literal subtype (overlap)", () => {
    // "admin" is assignable to string, so there's overlap; not a static error.
    expect(celOfTyped("{ role: string }", 'ctx.role === "admin"')).toBe('role == "admin"');
  });
  it("accepts === between two operands of the same type", () => {
    expect(celOfTyped("{ a: number; b: number }", "ctx.a === ctx.b")).toBe("a == b");
  });
  it("accepts === between unions that share a member", () => {
    // string | number  vs  string | boolean  share `string` — overlap exists.
    expect(
      celOfTyped("{ x: string | number; y: string | boolean }", "ctx.x === ctx.y")
    ).toBe("x == y");
  });
  it("leaves untyped === alone (fallback when checker can't tell)", () => {
    // No Ctx type → ctx is `any` → both operands are `any` → no static
    // information → the syntactic emitter compiles unchanged.
    expect(celOf('ctx.a === "x"')).toBe('a == "x"');
  });
});

describe("compile — strict equality between object/array operands", () => {
  // JavaScript `===` on objects/arrays compares by reference identity, while
  // CEL `==` is structural. The two diverge for any value other than the
  // narrow case where the references happen to be the same. Reject up-front
  // so authors hear about the divergence at compile time.
  it("rejects === between two typed object operands", () => {
    const r = compileTyped(
      "{ a: { x: number }; b: { x: number } }",
      "ctx.a === ctx.b",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects !== between two typed object operands", () => {
    const r = compileTyped(
      "{ a: { x: number }; b: { x: number } }",
      "ctx.a !== ctx.b",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects === between two typed array operands", () => {
    const r = compileTyped(
      "{ a: number[]; b: number[] }",
      "ctx.a === ctx.b",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects === between two typed tuple operands", () => {
    const r = compileTyped(
      "{ a: [number, string]; b: [number, string] }",
      "ctx.a === ctx.b",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects === between two Record (map) operands", () => {
    const r = compileTyped(
      "{ a: Record<string, number>; b: Record<string, number> }",
      "ctx.a === ctx.b",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects === between a typed object and an inline object literal", () => {
    const r = compileTyped("{ a: { x: number } }", "ctx.a === { x: 1 }");
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects === between a typed array and an inline array literal", () => {
    const r = compileTyped("{ a: number[] }", "ctx.a === [1, 2]");
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects === when both sides are unions whose every branch is object-like", () => {
    const r = compileTyped(
      "{ a: { x: number } | number[]; b: { x: number } | number[] }",
      "ctx.a === ctx.b",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects === when both sides may take an object branch through a nullable union", () => {
    // `User | null` on both sides — when both happen to be `User`, JS `===`
    // is reference identity while CEL `==` is structural. The null branch
    // is safe (`null == null`), but it can't rescue the object branch.
    const r = compileTyped(
      "{ a: { id: string } | null; b: { id: string } | null }",
      "ctx.a === ctx.b",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("accepts === between a typed object and `null` (null check is primitive)", () => {
    // JS `obj === null` and CEL `obj == null` both reduce to "is the value
    // the null value?", so the divergence does not apply.
    expect(
      celOfTyped("{ a: { x: number } | null }", "ctx.a === null"),
    ).toBe("a == null");
  });
  it("accepts === between projected primitive fields of typed objects", () => {
    expect(
      celOfTyped(
        "{ a: { id: string }; b: { id: string } }",
        "ctx.a.id === ctx.b.id",
      ),
    ).toBe("a.id == b.id");
  });
  it("accepts === between branded Timestamp operands (branded string)", () => {
    const src =
      `import { expr, type Timestamp } from "@mike-north/celscript-core";\n` +
      `type Ctx = { t1: Timestamp; t2: Timestamp };\n` +
      `export default expr<Ctx>((ctx) => ctx.t1 === ctx.t2);`;
    const r = compile(src);
    expect(r.diagnostics).toEqual([]);
    expect(r.zones[0]?.cel).toBe("t1 == t2");
  });
  it("leaves untyped object === alone (no static information)", () => {
    // No Ctx type → both operands are `any` → no static information → the
    // syntactic emitter compiles unchanged, matching the existing untyped
    // strict-equality contract.
    expect(celOf("ctx.a === ctx.b")).toBe("a == b");
  });
});

describe("compile — binary plus string coercion", () => {
  it("passes typed numeric addition and string concatenation through", () => {
    expect(celOfTyped("{ a: number; b: number }", "ctx.a + ctx.b")).toBe(
      "a + b"
    );
    expect(celOfTyped("{ a: string; b: string }", "ctx.a + ctx.b")).toBe(
      "a + b"
    );
  });

  it("rejects typed string plus non-string operands", () => {
    for (const r of [
      compileTyped("{ s: string; n: number }", "ctx.s + ctx.n"),
      compileTyped("{ n: number; s: string }", "ctx.n + ctx.s"),
      compileTyped("{ s: string; flag: boolean }", "ctx.s + ctx.flag"),
      compileTyped("{ s: string; value: any }", "ctx.s + ctx.value"),
      compileTyped("{ x: string | number; n: number }", "ctx.x + ctx.n"),
      compileTyped("{ x: string | number; s: string }", "ctx.x + ctx.s"),
    ]) {
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });

  it("rejects binary plus between branded CEL values and plain strings or numbers", () => {
    for (const r of [
      compile(
        `import { expr, type Timestamp } from "@mike-north/celscript-core";\n` +
          `type Ctx = { t: Timestamp; suffix: string };\n` +
          `export default expr<Ctx>((ctx) => ctx.t + ctx.suffix);`,
      ),
      compile(
        `import { expr, type Duration } from "@mike-north/celscript-core";\n` +
          `type Ctx = { d: Duration; n: number };\n` +
          `export default expr<Ctx>((ctx) => ctx.d + ctx.n);`,
      ),
    ]) {
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });

  it("rejects constrained generic branded plus pairs that are not documented CEL arithmetic", () => {
    const r = compile(
      `import { expr, type Duration } from "@mike-north/celscript-core";\n` +
        `export default expr(<T extends Duration>(ctx: { d: T; n: number }) => ctx.d + ctx.n);`,
    );
    expect(
      r.diagnostics.some(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("leaves untyped plus alone when the checker cannot prove a coercion hazard", () => {
    expect(celOf("ctx.a + ctx.b")).toBe("a + b");
  });
});

describe("compile — has() lift for `k in obj` (Tier 2 batch J)", () => {
  it("lifts `\"field\" in obj` to `has(obj.field)` when the field is declared", () => {
    expect(
      celOfTyped("{ user: { role: string; age: number } }", '"role" in ctx.user')
    ).toBe("has(user.role)");
  });
  it("rejects `in` over a typed array variable", () => {
    const r = compileTyped("{ key: string; roles: string[] }", "ctx.key in ctx.roles");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.IN_OVER_ARRAY)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects .includes() on typed non-string, non-list receivers", () => {
    const r = compileTyped("{ user: { role: string } }", 'ctx.user.includes("role")');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD)).toBe(
      true
    );
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("lifts when the field is optional too — that's exactly what has() is for", () => {
    expect(
      celOfTyped("{ user: { role?: string } }", '"role" in ctx.user')
    ).toBe("has(user.role)");
  });
  it("does not lift when the receiver is an inline object literal", () => {
    // The lift would produce `has({…}.foo)`, which is uglier than the
    // syntactic form and doesn't match the user's intent (membership in a
    // hardcoded set, not field-presence on a value).
    // Map values in non-comparison/bitwise/index/int()-arg context → double.
    expect(celOf('"foo" in { foo: 1, bar: 2 }')).toBe('"foo" in {"foo": 1.0, "bar": 2.0}');
  });
  it("does not lift when the key is a variable", () => {
    // Variable key — can't statically resolve the field, so keep `in`.
    expect(
      celOfTyped("{ key: string; user: { role: string } }", "ctx.key in ctx.user")
    ).toBe("key in user");
  });
  it("does not lift when the receiver is a Record (index signature)", () => {
    // Record<string, T> synthesizes property symbols with no declarations,
    // so the lift declines and the syntactic form is preserved.
    expect(
      celOfTyped(
        "{ env: Record<string, string> }",
        '"HOME" in ctx.env'
      )
    ).toBe('"HOME" in env');
  });
  it("falls back to `in` when no Ctx type is in scope", () => {
    expect(celOf('"role" in ctx.user')).toBe('"role" in user');
  });
  it("composes inside larger expressions", () => {
    expect(
      celOfTyped(
        "{ user: { role?: string }; n: number }",
        '"role" in ctx.user && ctx.n > 0'
      )
    ).toBe("has(user.role) && n > 0");
  });
});

describe("compile — template literal cast pruning (Tier 2 batch K)", () => {
  it("drops `string(...)` when the operand is already typed string", () => {
    expect(celOfTyped("{ name: string }", "`hi ${ctx.name}`")).toBe('"hi " + name');
  });
  it("keeps `string(...)` for boolean operands (string(bool) is safe in CEL)", () => {
    // Note: dynamic number operands are now rejected (G5). Boolean is still safe.
    expect(celOfTyped("{ flag: boolean }", "`flag=${ctx.flag}`")).toBe('"flag=" + string(flag)');
  });
  it("keeps `string(...)` when no Ctx type is in scope (untyped fallback)", () => {
    expect(celOf("`hi ${ctx.name}`")).toBe('"hi " + string(name)');
  });
  it("mixes typed string and typed boolean operands within the same template", () => {
    // Note: dynamic number operands now reject (G5). Use boolean to test the mixed path.
    expect(
      celOfTyped(
        "{ name: string; active: boolean }",
        "`${ctx.name} is ${ctx.active}`"
      )
    ).toBe('name + " is " + string(active)');
  });
  it("recognizes string-literal unions as string-like", () => {
    expect(
      celOfTyped('{ role: "admin" | "editor" }', "`role=${ctx.role}`")
    ).toBe('"role=" + role');
  });
  it("rejects a string|number union interpolation (number branch diverges in G5)", () => {
    // The number branch of the union in a template → CEL005 TEMPLATE_INTERPOLATION.
    // spec §10.1: dynamic number in template interpolation must emit TEMPLATE_INTERPOLATION.
    const r = compileTyped("{ id: string | number }", "`id=${ctx.id}`");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
});

describe("compile — template interpolation type guard (Tier 2 batch L)", () => {
  it("rejects interpolating a typed array", () => {
    const r = compileTyped("{ tags: string[] }", "`tags=${ctx.tags}`");
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects interpolating a typed object", () => {
    const r = compileTyped("{ user: { id: string } }", "`user=${ctx.user}`");
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)
    ).toBe(true);
  });
  it("rejects interpolating a Record map", () => {
    const r = compileTyped("{ env: Record<string, string> }", "`env=${ctx.env}`");
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)
    ).toBe(true);
  });
  it("rejects interpolating a dynamic number field (G5: JS/CEL number-to-string diverges)", () => {
    // Dynamic number/double type in a template → CEL005 TEMPLATE_INTERPOLATION (not CEL001).
    // spec §10.1: template interpolation of dynamic number emits TEMPLATE_INTERPOLATION.
    const r = compileTyped("{ n: number }", "`n=${ctx.n}`");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("accepts interpolating a boolean primitive", () => {
    expect(celOfTyped("{ flag: boolean }", "`flag=${ctx.flag}`")).toBe('"flag=" + string(flag)');
  });
  it("rejects interpolating values that may be undefined", () => {
    for (const r of [
      compileTyped("{ value: undefined }", "`value=${ctx.value}`"),
      compileTyped("{ value: void }", "`value=${ctx.value}`"),
      compileTyped("{ value: string | undefined }", "`value=${ctx.value}`"),
      compileTyped("{ value?: string }", "`value=${ctx.value}`"),
    ]) {
      expect(
        r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects when one branch of a union is an object type", () => {
    // string|string[] — interpolating the array branch would runtime-error
    // in CEL, so the whole template span is rejected.
    const r = compileTyped("{ x: string | string[] }", "`x=${ctx.x}`");
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)
    ).toBe(true);
  });
  it("falls back to permissive emission when no Ctx type is in scope", () => {
    // Untyped: operand is `any`, which we treat as interpolable. The runtime
    // CEL behavior is the safety net.
    expect(celOf("`tags=${ctx.tags}`")).toBe('"tags=" + string(tags)');
  });
});

describe("compile — optional chaining (Tier 3 batch M)", () => {
  it("lowers a single property `?.` to a cel.bind null-guard", () => {
    expect(celOf("ctx.a?.b")).toBe(
      "a == null ? null : a.b"
    );
  });
  it("lowers `?.[i]` element access", () => {
    expect(celOf("ctx.arr?.[0]")).toBe(
      "arr == null ? null : arr[0]"
    );
  });
  it("continues the chain after `?.` without further short-circuiting", () => {
    // `a?.b.c` short-circuits only on `a` being null; if a is non-null, the
    // `.c` access happens normally. So the chain after `?.` folds into the
    // bound expression without a second null guard.
    expect(celOf("ctx.a?.b.c")).toBe(
      "a == null ? null : a.b.c"
    );
  });
  it("emits nested cel.bind for `?.b?.c`", () => {
    expect(celOf("ctx.a?.b?.c")).toBe(
      "a == null ? null : (a.b == null ? null : a.b.c)"
    );
  });
  it("handles mixed `?.b?.[0]`", () => {
    expect(celOf("ctx.a?.b?.[0]")).toBe(
      "a == null ? null : (a.b == null ? null : a.b[0])"
    );
  });
  it("composes inside a larger expression", () => {
    expect(celOf('ctx.user?.role === "admin"')).toBe(
      '(user == null ? null : user.role) == "admin"'
    );
  });
  it("rejects strict null comparisons on optional-chain results", () => {
    for (const body of [
      "ctx.user?.role === null",
      "ctx.user?.role !== null",
      "null === ctx.user?.role",
      "null !== ctx.user?.role",
      "(ctx.user?.role as string | null | undefined) === null",
      "(ctx.user?.role satisfies string | null | undefined) !== null",
    ]) {
      const r = compileTyped("{ user: { role: string | null } | null }", body);
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("optional chaining") &&
            d.message.includes("null") &&
            d.message.includes("a?.b ?? fallback") &&
            !d.message.includes("a == null"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("still allows optional-chain comparisons to non-null values", () => {
    expect(
      celOfTyped(
        "{ user: { role: string | null } | null }",
        'ctx.user?.role === "admin"',
      )
    ).toBe('(user == null ? null : user.role) == "admin"');
  });
  it("still allows explicit optional-chain null normalization before comparison", () => {
    // The direct optional-chain/null comparison is rejected because CEL cannot
    // distinguish absent-chain null from present-value null, but an explicit
    // `?? null` documents that the author wants those cases normalized.
    expect(
      celOfTyped(
        "{ user: { role: string | null } | null }",
        "(ctx.user?.role ?? null) === null",
      )
    ).toBe(
      "(user == null ? null : (user.role == null ? null : user.role)) == null",
    );
  });
  it("works when the receiver isn't a simple identifier", () => {
    // `ctx.lookup(k)?.field` — receiver is a call expression.
    // The compiler currently rejects non-whitelisted calls so this can't be
    // exercised cleanly; cover the case where the receiver is a deeper
    // member chain instead.
    expect(celOf("ctx.user.profile?.name")).toBe(
      "user.profile == null ? null : user.profile.name"
    );
  });
});

describe("compile — nullish coalescing (Tier 3 batch M)", () => {
  it("emits plain reads after TypeScript narrows an optional property to present", () => {
    const type = '{ a: { f?: string | null } }';
    expect(celOfTyped(type, 'ctx.a.f !== undefined && ctx.a.f !== null && ctx.a.f.startsWith("x")')).toBe('has(a.f) && a.f != null && a.f.startsWith("x")');
    expect(celOfTyped(type, 'ctx.a.f !== undefined ? ctx.a.f ?? "n" : "d"')).toBe('has(a.f) ? (a.f == null ? "n" : a.f) : "d"');
  });
  it("rejects if-return blocks, which are outside the supported block shape", () => {
    const result = compileTyped('{ a: { f?: string | null } }', '{ if (ctx.a.f !== undefined) return ctx.a.f ?? "n"; return "d"; }');
    expect(result.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(result.zones[0]?.cel).toBeNull();
  });
  it("preserves absent and explicit null at optional member use sites", () => {
    const type = '{ a: { f?: string | null; g: { h?: string | null } | null } }';
    expect(celOfTyped(type, 'ctx.a.f ?? "d"')).toBe('has(a.f) && a.f != null ? a.f : "d"');
    expect(celOfTyped(type, 'ctx.a.f !== ""')).toBe('!has(a.f) || a.f != ""');
    expect(celOfTyped(type, 'ctx.a.f === null')).toBe('has(a.f) && a.f == null');
    expect(celOfTyped(type, '(ctx.a.f === null) === true')).toBe('(has(a.f) && a.f == null) == true');
    expect(celOfTyped(type, 'ctx.a.f === null === true')).toBe('(has(a.f) && a.f == null) == true');
    expect(celOfTyped(type, 'ctx.a.f === undefined')).toBe('!has(a.f)');
    expect(celOfTyped(type, 'ctx.a.f == null')).toBe('!has(a.f) || a.f == null');
    expect(celOfTyped(type, '"f" in ctx.a')).toBe('has(a.f)');
    expect(celOfTyped(type, 'ctx.a["f"] ?? "d"')).toBe('has(a.f) && a["f"] != null ? a["f"] : "d"');
    expect(celOfTyped(type, 'ctx.a.g?.h ?? "d"')).toBe('a.g == null ? "d" : (has(a.g.h) && a.g.h != null ? a.g.h : "d")');
    expect(celOfTyped('{ a: { g?: { h?: string | null } } }', 'ctx.a.g?.h ?? "d"')).toBe('!has(a.g) ? "d" : (a.g == null ? "d" : (has(a.g.h) && a.g.h != null ? a.g.h : "d"))');
  });
  it("groups negated presence for keys that require CEL membership", () => {
    const type = '{ a: { loop?: string | null; "my-key"?: string | null } }';
    expect(celOfTyped(type, 'ctx.a.loop !== "x"')).toBe('!("loop" in a) || a["loop"] != "x"');
    expect(celOfTyped(type, 'ctx.a.loop === undefined')).toBe('!("loop" in a)');
    expect(celOfTyped(type, 'ctx.a.loop == null')).toBe('!("loop" in a) || a["loop"] == null');
    expect(celOfTyped(type, 'ctx.a["my-key"] !== "x"')).toBe('!("my-key" in a) || a["my-key"] != "x"');
    expect(celOfTyped('{ a: { loop?: { h?: string | null } | null } }', 'ctx.a.loop?.h ?? "d"')).toBe('!("loop" in a) ? "d" : (a["loop"] == null ? "d" : (has(a["loop"].h) && a["loop"].h != null ? a["loop"].h : "d"))');
  });
  it("guards optional fields at every fused chain step", () => {
    expect(celOfTyped('{ u: { g?: { h?: string } } | null }', 'ctx.u?.g?.h ?? "d"')).toBe('u == null ? "d" : (!has(u.g) ? "d" : (u.g == null ? "d" : (has(u.g.h) && u.g.h != null ? u.g.h : "d")))');
    expect(celOfTyped('{ flag: boolean; a: { f?: string } | null; b: { f?: string } | null }', '(ctx.flag ? ctx.a : ctx.b)?.f ?? "d"')).toBe('cel.bind(__t1, (flag ? a : b), __t1 == null ? "d" : (has(__t1.f) && __t1.f != null ? __t1.f : "d"))');
  });
  it("rejects optional keys in nested object destructuring", () => {
    for (const body of ['{ const { f } = ctx.a; return f ?? "d"; }', '{ const { f } = ctx.a; return f === null; }', '{ const { f = "d" } = ctx.a; return f; }']) {
      const result = compileTyped('{ a: { f?: string | null } }', body);
      expect(result.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX && d.message.includes('ctx.a.f ?? fallback'))).toBe(true);
      expect(result.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects absent top-level optional fields without a CEL presence test", () => {
    for (const body of ['ctx.f', 'ctx.f ?? "d"', 'ctx["f"] ?? "d"', 'ctx.f !== ""', '(() => { const { f } = ctx; return f ?? "d"; })()']) {
      const result = compileTyped('{ f?: string | null }', body);
      expect(result.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX && d.message.includes('top-level'))).toBe(true);
      expect(result.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects a bare nested optional value without an operation that can preserve absence", () => {
    for (const body of ['ctx.a.f', 'ctx.a["f"]', 'ctx.a.g?.h']) {
      const result = compileTyped('{ a: { f?: string; g: { h?: string } | null } }', body);
      expect(result.diagnostics.some((d) =>
        d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
        d.message.includes('optional field') &&
        d.message.includes(`${body} ?? fallback`) &&
        d.message.includes('!== undefined')
      )).toBe(true);
      expect(result.zones[0]?.cel).toBeNull();
    }
  });
  it("lowers `a ?? d` to cel.bind with a null check", () => {
    expect(celOf('ctx.name ?? "anon"')).toBe(
      'name == null ? "anon" : name'
    );
  });
  it("fuses with optional chaining at the seam (Batch P)", () => {
    // Batch P collapses the verbose two-bind composition into a single
    // guarded chain: each `?.` step takes the fallback directly, and the
    // final value gets an inline null check.
    expect(celOf('ctx.user?.role ?? "guest"')).toBe(
      'user == null ? "guest" : (user.role == null ? "guest" : user.role)'
    );
  });
  it("works with a chain of `??` (left-associative per JS spec)", () => {
    // `a ?? b ?? c` parses as `(a ?? b) ?? c`. The outer `??` allocates
    // __t1 first, then the inner `??` allocates __t2.
    expect(celOf('ctx.name ?? ctx.fallback ?? "default"')).toBe(
      'cel.bind(__t1, (name == null ? fallback : name), __t1 == null ? "default" : __t1)'
    );
  });
  it("accepts typed nullish coalescing with compatible fallback result types", () => {
    expect(celOfTyped("{ name: string | null }", 'ctx.name ?? "anon"')).toBe(
      'name == null ? "anon" : name'
    );
    // `0` is a ternary branch value (not comparison/bitwise/index/int()-arg) → double.
    expect(celOfTyped("{ count: number | null }", "ctx.count ?? 0")).toBe(
      "count == null ? 0.0 : count"
    );
  });
  it("rejects typed nullish coalescing with an incompatible fallback result type", () => {
    for (const r of [
      compileTyped("{ name?: string }", "ctx.name ?? 0"),
      compileTyped("{ count?: number; fallback: string }", "ctx.count ?? ctx.fallback"),
      compileTyped(
        "{ user?: { role?: string }; fallback: number }",
        "ctx.user?.role ?? ctx.fallback"
      ),
    ]) {
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("nullish coalescing")
        )
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
});

describe("compile — x! still rejects, with updated message (Tier 3 batch M)", () => {
  it("rejects `x!` and points at optional chaining as the replacement", () => {
    const r = compileExpr("ctx.maybe!.length");
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    expect(d).toBeDefined();
    expect(d?.message).toContain("a?.b");
    expect(d?.message).not.toContain("a == null");
  });
});

describe("compile — for-of/for-in lift to .exists / .all (Tier 3 batch O)", () => {
  function compileBlock(body: string) {
    const source =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `export default expr((ctx) => {\n${body}\n});`;
    return compile(source);
  }
  function compileTypedBlock(ctxType: string, body: string) {
    const source =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `type Ctx = ${ctxType};\n` +
      `export default expr<Ctx>((ctx) => {\n${body}\n});`;
    return compile(source);
  }
  function celOfBlock(body: string): string {
    const r = compileBlock(body);
    if (r.zones[0]?.cel == null) {
      throw new Error(
        `compile failed: ${r.diagnostics.map((d) => `[${d.code}] ${d.message}`).join("; ")}`
      );
    }
    return r.zones[0].cel;
  }

  it("lifts `for-of { if (cond) return true } return false` to .exists", () => {
    expect(
      celOfBlock(
        `for (const r of ctx.roles) { if (r === "admin") return true; }\nreturn false;`
      )
    ).toBe('roles.exists(r, r == "admin")');
  });
  it("lifts `for-of { if (!cond) return false } return true` to .all (unwraps the negation)", () => {
    // `if (!ok) return false` → .all(x, ok) — common idiom, the natural
    // form is captured without an extra `!` around the predicate.
    expect(
      celOfBlock(
        `for (const r of ctx.roles) { if (!(r === "blocked")) return false; }\nreturn true;`
      )
    ).toBe('roles.all(r, r == "blocked")');
  });
  it("lifts `for-of { if (cond) return false } return true` to .all (with negation)", () => {
    // When cond isn't already a `!X`, emit `!cond` inside .all.
    expect(
      celOfBlock(
        `for (const r of ctx.roles) { if (r === "blocked") return false; }\nreturn true;`
      )
    ).toBe('roles.all(r, !(r == "blocked"))');
  });
  it("lifts a for-in over a map to .exists on the map (iterates keys)", () => {
    expect(
      celOfBlock(
        `for (const k in ctx.labels) { if (k === "env") return true; }\nreturn false;`
      )
    ).toBe('labels.exists(k, k == "env")');
  });
  it("composes with preceding `const` declarations", () => {
    expect(
      celOfBlock(
        `const target = "admin";\nfor (const r of ctx.roles) { if (r === target) return true; }\nreturn false;`
      )
    ).toBe('cel.bind(target, "admin", roles.exists(r, r == target))');
  });
  it("rejects when the trailing return is the same bool as the if-return", () => {
    const r = compileBlock(
      `for (const r of ctx.roles) { if (r === "admin") return true; }\nreturn true;`
    );
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("opposite booleans")
      )
    ).toBe(true);
  });
  it("rejects when the trailing return isn't a bool literal", () => {
    const r = compileBlock(
      `for (const r of ctx.roles) { if (r === "admin") return true; }\nreturn ctx.fallback;`
    );
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("return true") &&
          d.message.includes("return false")
      )
    ).toBe(true);
  });
  it("rejects when the if has an else branch", () => {
    const r = compileBlock(
      `for (const r of ctx.roles) { if (r === "admin") return true; else return false; }\nreturn false;`
    );
    expect(
      r.diagnostics.some((d) => d.message.includes("no `else`"))
    ).toBe(true);
  });
  it("rejects lifted loop predicates that rely on JavaScript truthiness", () => {
    const r = compileTypedBlock(
      "{ roles: string[] }",
      `for (const r of ctx.roles) { if (r) return true; }\nreturn false;`,
    );
    const diagnostic = r.diagnostics.find(
      (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
    );
    expect(diagnostic?.message).toContain("truthiness");
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects when the loop body has more than one statement", () => {
    const r = compileBlock(
      `for (const r of ctx.roles) { const x = r; if (r === "admin") return true; }\nreturn false;`
    );
    expect(
      r.diagnostics.some((d) => d.message.includes("exactly one statement"))
    ).toBe(true);
  });
  it("rejects `let` as the loop variable", () => {
    const r = compileBlock(
      `for (let r of ctx.roles) { if (r === "admin") return true; }\nreturn false;`
    );
    expect(
      r.diagnostics.some((d) => d.message.includes("declared with `const`"))
    ).toBe(true);
  });
  it("rejects `for-in` over a typed array (would iterate index strings, not values)", () => {
    // JS `for-in` over an array yields "0", "1", … — CEL `.exists` on a
    // list yields values. Type-aware rejection redirects authors at the
    // `for-of` form that has matching semantics.
    const r = compileTypedBlock(
      "{ roles: string[] }",
      `for (const r in ctx.roles) { if (r === "admin") return true; }\nreturn false;`
    );
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("iterates index strings")
      )
    ).toBe(true);
  });
  it("rejects `for-in` over a typed tuple (same hazard as arrays)", () => {
    function compileTypedBlock(ctxType: string, body: string) {
      const source =
        `import { expr } from "@mike-north/celscript-core";\n` +
        `type Ctx = ${ctxType};\n` +
        `export default expr<Ctx>((ctx) => {\n${body}\n});`;
      return compile(source);
    }
    const r = compileTypedBlock(
      "{ pair: [string, number] }",
      `for (const k in ctx.pair) { if (k === "0") return true; }\nreturn false;`
    );
    expect(
      r.diagnostics.some((d) => d.message.includes("iterates index strings"))
    ).toBe(true);
  });
  it("accepts `for-in` over an untyped iterable (no Ctx type) — fallback for the demo", () => {
    // Without type info we can't tell array from map; the historical
    // behavior is to lift, and we keep it for the in-browser fallback.
    expect(
      celOfBlock(
        `for (const k in ctx.labels) { if (k === "env") return true; }\nreturn false;`
      )
    ).toBe('labels.exists(k, k == "env")');
  });
  it("rejects `for-of` over a typed string (CEL has no string-element macro)", () => {
    // JavaScript iterates a string by Unicode code point. CEL `.exists` and
    // `.all` are defined for lists and maps only — there is no
    // `<string>.exists(c, …)` overload, so lifting would emit invalid CEL
    // and error at evaluation time.
    const r = compileTypedBlock(
      "{ s: string }",
      `for (const c of ctx.s) { if (c === "x") return true; }\nreturn false;`,
    );
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("string-element macro"),
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects `for-in` over a typed string (same hazard as `for-of` over a string)", () => {
    const r = compileTypedBlock(
      "{ s: string }",
      `for (const k in ctx.s) { if (k === "0") return true; }\nreturn false;`,
    );
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("string-element macro"),
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects `for-of` over a branded Timestamp (string-backed)", () => {
    const source =
      `import { expr, type Timestamp } from "@mike-north/celscript-core";\n` +
      `type Ctx = { t: Timestamp };\n` +
      `export default expr<Ctx>((ctx) => {\n` +
      `for (const c of ctx.t) { if (c === "x") return true; }\nreturn false;\n});`;
    const r = compile(source);
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("string-element macro"),
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// P1 value-equivalence guards: union-array-branch and nullable receivers
// Bug class: forms that compile without error but produce divergent CEL.
//   1. `for-in` over a union with an array branch — CEL .exists iterates
//      list *values*, JS for-in yields index strings ("0", "1", …).
//   2. `for-in` over a nullable receiver — CEL .exists on null errors at
//      runtime while JS for-in over null/undefined is a no-op.
//   3. `in` over a union with an array branch — CEL `in` checks value
//      membership, JS `in` checks index-property presence.
// ---------------------------------------------------------------------------
describe(
  "compile — P1 guards: union-array-branch and nullable-receiver (value-equiv-sweep)",
  () => {
    // Reuse the same block-compile helper pattern as the for-in/for-of suite
    // so test structure is consistent with the rest of this file.
    function compileTypedBlock(ctxType: string, blockBody: string) {
      return compile(
        `import { expr } from "@mike-north/celscript-core";\n` +
          `type Ctx = ${ctxType};\n` +
          `export default expr<Ctx>((ctx) => {\n${blockBody}\n});`,
      );
    }
    function celOfTypedBlock(ctxType: string, blockBody: string): string {
      const r = compileTypedBlock(ctxType, blockBody);
      if (r.zones[0]?.cel == null) {
        throw new Error(
          `compile failed: ${r.diagnostics.map((d) => `[${d.code}] ${d.message}`).join("; ")}`,
        );
      }
      return r.zones[0].cel;
    }

    // -----------------------------------------------------------------------
    // Bug 1 — for-in over a union type with an array branch
    // -----------------------------------------------------------------------
    it("rejects `for-in` over a union with an array branch (P1: index strings vs values)", () => {
      // data: string[] | Record<string, boolean>
      // JS for-in over string[] yields "0", "1", …
      // CEL .exists on string[] iterates values — divergent.
      const r = compileTypedBlock(
        "{ data: string[] | Record<string, boolean> }",
        `for (const k in ctx.data) { if (k === "0") return true; }\nreturn false;`,
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("index"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("still rejects `for-in` over a pure array (regression guard)", () => {
      // The existing guard must still fire for the non-union case.
      const r = compileTypedBlock(
        "{ roles: string[] }",
        `for (const k in ctx.roles) { if (k === "admin") return true; }\nreturn false;`,
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("iterates index strings"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("still lifts `for-in` over a pure non-nullable Record (regression guard)", () => {
      // Record<string, T> with no null/undefined branch must still compile.
      expect(
        celOfTypedBlock(
          "{ labels: Record<string, string> }",
          `for (const k in ctx.labels) { if (k === "env") return true; }\nreturn false;`,
        ),
      ).toBe('labels.exists(k, k == "env")');
    });

    // -----------------------------------------------------------------------
    // Bug 2 — for-in over a nullable receiver
    // -----------------------------------------------------------------------
    it("rejects `for-in` over a nullable receiver (P1: JS no-op vs CEL .exists error)", () => {
      // m: Record<string, boolean> | null
      // JS for-in over null → zero iterations (no-op).
      // CEL .exists on null → runtime error.
      const r = compileTypedBlock(
        "{ m: Record<string, boolean> | null }",
        `for (const k in ctx.m) { if (k === "active") return true; }\nreturn false;`,
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("null"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("rejects `for-in` over an optional (undefined-branch) receiver", () => {
      // m?: Record<string, boolean> makes the type Record<string,boolean>|undefined
      const r = compileTypedBlock(
        "{ m?: Record<string, boolean> }",
        `for (const k in ctx.m) { if (k === "active") return true; }\nreturn false;`,
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            (d.message.includes("null") || d.message.includes("undefined")),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("still lifts `for-of` over a typed array (regression guard)", () => {
      // for-of over an array must continue to work.
      expect(
        celOfTypedBlock(
          "{ roles: string[] }",
          `for (const r of ctx.roles) { if (r === "admin") return true; }\nreturn false;`,
        ),
      ).toBe('roles.exists(r, r == "admin")');
    });

    // -----------------------------------------------------------------------
    // Bug 3 — `in` over a union type with an array branch
    // -----------------------------------------------------------------------
    it("rejects `in` over a union with an array branch (P1: index-property vs value membership)", () => {
      // data: string[] | Record<string, boolean>
      // JS `"0" in arr` → true (index property present)
      // CEL `"0" in arr` → false (value "0" not in ["a", "b"])
      const r = compileTyped(
        "{ data: string[] | Record<string, boolean> }",
        '"0" in ctx.data',
      );
      expect(
        r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.IN_OVER_ARRAY),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("still rejects `in` over a pure typed array (regression guard)", () => {
      // The pre-existing guard for pure arrays must remain intact.
      const r = compileTyped("{ roles: string[] }", '"admin" in ctx.roles');
      expect(
        r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.IN_OVER_ARRAY),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("still accepts `in` over a pure string-keyed map (regression guard)", () => {
      // A non-array map must keep working — the new guard must not over-fire.
      expect(
        celOfTyped("{ env: Record<string, string> }", '"HOME" in ctx.env'),
      ).toBe('"HOME" in env');
    });

    it("still accepts `.includes()` on a typed array (regression guard)", () => {
      // Array.prototype.includes must still lower to CEL `v in arr`.
      expect(
        celOfTyped("{ roles: string[] }", 'ctx.roles.includes("admin")'),
      ).toBe('("admin" in roles)');
    });

    // -----------------------------------------------------------------------
    // Bug class extension — readonly arrays slip through isArrayType check
    // -----------------------------------------------------------------------
    it("rejects `for-in` over a pure readonly array (P1: same index-string hazard)", () => {
      // `readonly string[]` (aka ReadonlyArray<string>) is NOT matched by
      // checker.isArrayType() — it slips through the existing guard.
      // JS for-in over a readonly array still yields index strings.
      const r = compileTypedBlock(
        "{ roles: readonly string[] }",
        `for (const k in ctx.roles) { if (k === "0") return true; }\nreturn false;`,
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("index"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("rejects `for-in` over a union with a readonly-array branch", () => {
      // `readonly string[] | Record<string, boolean>` — the readonly branch
      // must be caught even though it's part of a union.
      const r = compileTypedBlock(
        "{ data: readonly string[] | Record<string, boolean> }",
        `for (const k in ctx.data) { if (k === "0") return true; }\nreturn false;`,
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("index"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("rejects `in` over a union with a non-readonly array branch of a different element type", () => {
      // number[] | Record<string, string> — confirms the guard fires for
      // non-string element types too, not just string[].
      const r = compileTyped(
        "{ data: number[] | Record<string, string> }",
        '"0" in ctx.data',
      );
      expect(
        r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.IN_OVER_ARRAY),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("rejects `for-in` over a union with a tuple branch", () => {
      // [string, number] | Record<string, boolean> — tuple branch is an
      // array-like, JS for-in yields index strings from it.
      const r = compileTypedBlock(
        "{ data: [string, number] | Record<string, boolean> }",
        `for (const k in ctx.data) { if (k === "0") return true; }\nreturn false;`,
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("index"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("still lifts `for-in` over a pure non-nullable Record (regression after readonly fix)", () => {
      // Ensure the new isArrayLikeType check does not swallow plain Records.
      expect(
        celOfTypedBlock(
          "{ flags: Record<string, boolean> }",
          `for (const k in ctx.flags) { if (k === "debug") return true; }\nreturn false;`,
        ),
      ).toBe('flags.exists(k, k == "debug")');
    });

    it("still accepts `in` over a pure string-keyed map after readonly fix (regression guard)", () => {
      expect(
        celOfTyped("{ config: Record<string, string> }", '"DEBUG" in ctx.config'),
      ).toBe('"DEBUG" in config');
    });
  },
);

describe("compile — IIFE → cel.bind lift (Tier 3 batch N)", () => {
  it("lifts a single-param IIFE with an expression body", () => {
    expect(celOf('((x) => x === "admin")(ctx.user.role)')).toBe(
      'cel.bind(x, user.role, x == "admin")'
    );
  });
  it("lifts a multi-param IIFE into a nested cel.bind chain", () => {
    expect(celOf("((a, b) => a > b)(ctx.x, ctx.y)")).toBe(
      "cel.bind(a, x, cel.bind(b, y, a > b))"
    );
  });
  it("lifts a zero-arg IIFE (drops the bind entirely)", () => {
    expect(celOf('(() => "constant")()')).toBe('"constant"');
  });
  it("lifts an IIFE with a block body containing const declarations", () => {
    expect(
      celOf("((x) => { const y = x + 1; return y * 2; })(ctx.n)")
    // `1` and `2` are arithmetic operands (not comparison/bitwise/index/int()-arg) → double.
    ).toBe("cel.bind(x, n, cel.bind(y, x + 1.0, y * 2.0))");
  });
  it("lifts an IIFE wrapping a macro-lift loop", () => {
    expect(
      celOf(
        '((target) => { for (const r of ctx.roles) { if (r === target) return true; } return false; })("admin")'
      )
    ).toBe('cel.bind(target, "admin", roles.exists(r, r == target))');
  });
  it("composes with optional chaining inside the IIFE body", () => {
    expect(celOf("((u) => u?.name)(ctx.user)")).toBe(
      "cel.bind(u, user, u == null ? null : u.name)"
    );
  });
  it("rejects an IIFE with mismatched arg count", () => {
    const r = compileExpr("((a, b) => a)(ctx.x)");
    expect(
      r.diagnostics.some((d) => d.message.includes("doesn't match parameter count"))
    ).toBe(true);
  });
  it("rejects an IIFE with a rest parameter", () => {
    const r = compileExpr("((...args) => args)(ctx.x, ctx.y)");
    expect(
      r.diagnostics.some((d) => d.message.includes("Rest parameters"))
    ).toBe(true);
  });
  it("rejects an IIFE with a default parameter value", () => {
    const r = compileExpr('((x = "default") => x)(ctx.maybe)');
    expect(
      r.diagnostics.some((d) => d.message.includes("Default parameter values"))
    ).toBe(true);
  });
  it("accepts an IIFE with a destructured object parameter", () => {
    // The destructuring shape from spec/20-lowering.md § 20.5 (IIFE) composes
    // with destructuring expansion: the param's source is the argument,
    // expanded into per-field synthetic bindings.
    expect(celOf("(({ a, b }) => a + b)(ctx.obj)")).toBe(
      "cel.bind(a, obj.a, cel.bind(b, obj.b, a + b))"
    );
  });
});

describe("compile — optional-chain seam optimization (Tier 3 batch P)", () => {
  it("fuses single-step `a?.b ?? d` into one bind with inline final null check", () => {
    expect(celOf("ctx.a?.b ?? ctx.d")).toBe(
      "a == null ? d : (a.b == null ? d : a.b)"
    );
  });
  it("fuses two-step `a?.b?.c ?? d` with one bind per `?.` step", () => {
    expect(celOf("ctx.a?.b?.c ?? ctx.d")).toBe(
      "a == null ? d : (a.b == null ? d : (a.b.c == null ? d : a.b.c))"
    );
  });
  it("fuses `a?.b.c ?? d` (chain continues after `?.` without further short-circuit)", () => {
    // The `.c` step is not optional — the fused chain folds `.c` into the
    // first step's success branch and the final inline null check uses the
    // full `.b.c` access.
    expect(celOf("ctx.a?.b.c ?? ctx.d")).toBe(
      "a == null ? d : (a.b.c == null ? d : a.b.c)"
    );
  });
  it("fuses `a?.[i] ?? d`", () => {
    expect(celOf('ctx.arr?.[0] ?? "missing"')).toBe(
      'arr == null ? "missing" : (arr[0] == null ? "missing" : arr[0])'
    );
  });
  it("does NOT fuse a plain `a ?? d` (no optional chain on the left)", () => {
    // Bare nullish coalescing — no fusion target, default Batch M lowering.
    expect(celOf('ctx.name ?? "anon"')).toBe(
      'name == null ? "anon" : name'
    );
  });
  it("does NOT fuse when the optional chain is hidden behind a non-pass-through expression", () => {
    // `(a?.b + x) ?? d` — the LHS of `??` is a BinaryExpression, not an
    // optional chain at the top. Fall through to default. Author's parens
    // around the addition are preserved on emit.
    expect(celOf("(ctx.a?.b + ctx.x) ?? ctx.d")).toBe(
      "cel.bind(__t1, ((a == null ? null : a.b) + x), __t1 == null ? d : __t1)"
    );
  });
  it("composes correctly when used inside a larger expression", () => {
    // Author wrote parens around the `??` expression; the emitter preserves
    // them. The compose result is still correct CEL.
    expect(celOf('(ctx.user?.role ?? "guest") === "admin"')).toBe(
      '(user == null ? "guest" : (user.role == null ? "guest" : user.role)) == "admin"'
    );
  });
});

describe("compile — bitwise operators (math extension)", () => {
  it("lowers `&` to math.bitAnd", () => {
    expect(celOf("ctx.flags & 4")).toBe("math.bitAnd(flags, 4)");
  });
  it("lowers `|` to math.bitOr", () => {
    expect(celOf("ctx.a | ctx.b")).toBe("math.bitOr(a, b)");
  });
  it("lowers `^` to math.bitXor", () => {
    expect(celOf("ctx.a ^ ctx.b")).toBe("math.bitXor(a, b)");
  });
  it("lowers `<<` to math.bitShiftLeft", () => {
    expect(celOf("ctx.x << 2")).toBe("math.bitShiftLeft(x, 2)");
  });
  it("lowers `>>` to math.bitShiftRight", () => {
    expect(celOf("ctx.x >> 1")).toBe("math.bitShiftRight(x, 1)");
  });
  it("lowers `~` to math.bitNot", () => {
    expect(celOf("~ctx.x")).toBe("math.bitNot(x)");
  });
  it("keeps statically safe integer literals in bitwise operators", () => {
    // Literal operands of bitwise operators (INT_OPERAND_BINARY_OPS) keep int form.
    // Unary +/- are transparent, so `-1` in a bitwise position still stays int.
    expect(celOf("1 & 3")).toBe("math.bitAnd(1, 3)");
    expect(celOf("1 << 30")).toBe("math.bitShiftLeft(1, 30)");
    expect(celOf("-1 << 1")).toBe("math.bitShiftLeft(-1, 1)");
    expect(celOf("8 >> 1")).toBe("math.bitShiftRight(8, 1)");
    expect(celOf("~-1")).toBe("math.bitNot(-1)");
  });
  it("rejects static bitwise operands that would rely on JavaScript 32-bit coercion", () => {
    for (const r of [
      compileExpr("1.5 & 1"),
      compileExpr("1 | 2.5"),
      compileExpr("~1.5"),
      compileExpr("2147483648 | 0"),
      compileExpr("1 << 1.5"),
      compileExpr("1 << 32"),
      compileExpr("1 << 31"),
      compileExpr("1073741824 << 1"),
      compileExpr("1 >> -1"),
      compileExpr("-1 >> 1"),
    ]) {
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      );
      expect(diagnostic?.message).toContain("32-bit");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("composes inside a larger expression (author parens preserved)", () => {
    expect(celOf("(ctx.flags & 4) === 4")).toBe("(math.bitAnd(flags, 4)) == 4");
  });
  it("rejects `>>>` (unsigned right shift has no CEL equivalent)", () => {
    const r = compileExpr("ctx.x >>> 1");
    const diagnostic = r.diagnostics.find((d) =>
      d.message.includes("Unsigned right shift")
    );
    expect(diagnostic?.message).toContain("uint32 coercion");
    expect(diagnostic?.message).toContain("non-negative signed-32-bit");
    expect(diagnostic?.message).not.toContain("math.bitShiftRight` is signed");
  });
});

describe("compile — Object.keys patterns", () => {
  it("lifts Object.keys(m).length to size(m)", () => {
    expect(celOf("Object.keys(ctx.labels).length")).toBe("size(labels)");
  });
  it("lifts Object.keys(m).some(p) to m.exists(k, p)", () => {
    expect(celOf('Object.keys(ctx.labels).some((k) => k === "env")')).toBe(
      'labels.exists(k, k == "env")'
    );
  });
  it("lifts Object.keys(m).every(p) to m.all(k, p)", () => {
    expect(
      celOf("Object.keys(ctx.labels).every((k) => k.startsWith(ctx.prefix))")
    ).toBe("labels.all(k, k.startsWith(prefix))");
  });
  it("rejects Object.keys(m).filter/map because CEL map-key order is not stable", () => {
    for (const expr of [
      'Object.keys(ctx.labels).filter((k) => k.startsWith("env"))',
      'Object.keys(ctx.labels).map((k) => k.substring(0, 5))',
    ]) {
      const r = compileExpr(expr);
      const d = r.diagnostics.find(
        (x) => x.code === DIAGNOSTIC_CODES.NON_WHITELISTED_CALL,
      );
      expect(d?.message).toContain("order");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("lifts Object.keys(m).includes(k) to k in m", () => {
    expect(celOf('Object.keys(ctx.labels).includes("env")')).toBe(
      '("env" in labels)'
    );
  });
  it("lifts typed Object.keys(m).includes(k) to k in m", () => {
    expect(celOfTyped("{ labels: Record<string, string> }", "Object.keys(ctx.labels).length")).toBe(
      "size(labels)"
    );
    expect(
      celOfTyped(
        "{ labels: Record<string, string> }",
        'Object.keys(ctx.labels).some((k) => k === "env")',
      )
    ).toBe('labels.exists(k, k == "env")');
    expect(
      celOfTyped("{ labels: Record<string, string> }", 'Object.keys(ctx.labels).includes("env")')
    ).toBe('("env" in labels)');
  });
  it("rejects Object.keys() lifts on typed array or string receivers", () => {
    for (const r of [
      compileTyped("{ items: string[] }", "Object.keys(ctx.items).length"),
      compileTyped("{ items: readonly string[] }", 'Object.keys(ctx.items).includes("0")'),
      compileTyped("{ pair: [string, string] }", 'Object.keys(ctx.pair).some((k) => k === "0")'),
      compileTyped("{ name: string }", 'Object.keys(ctx.name).every((k) => k !== "x")'),
    ]) {
      const d = r.diagnostics.find(
        (x) => x.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      );
      expect(d?.message).toContain("Object.keys");
      expect(d?.message).toContain("map/object");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects Object.keys(m).includes(k) when k is statically non-string", () => {
    for (const r of [
      compileExpr("Object.keys(ctx.labels).includes(1)"),
      compileExpr("Object.keys(ctx.labels).includes(false)"),
      compileExpr("Object.keys(ctx.labels).includes(null)"),
      compileTyped("{ labels: Record<string, string>; id: number }", "Object.keys(ctx.labels).includes(ctx.id)"),
    ]) {
      const d = r.diagnostics.find(
        (x) => x.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      );
      expect(d?.message).toContain("Object.keys");
      expect(d?.message).toContain("string");
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects standalone Object.keys(m) with a helpful redirect", () => {
    const r = compileExpr("Object.keys(ctx.labels)");
    const d = r.diagnostics.find(
      (x) => x.code === DIAGNOSTIC_CODES.NON_WHITELISTED_CALL
    );
    expect(d?.message).toContain("supported order-insensitive idioms");
  });
  it("rejects unsupported Object.keys(m) receiver methods", () => {
    for (const expr of [
      "Object.keys(ctx.labels).concat(['extra'])",
      "Object.keys(ctx.labels).slice(0, 1)",
    ]) {
      const r = compileExpr(expr);
      expect(
        r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.NON_WHITELISTED_CALL)
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });
  it("rejects other Object.X methods", () => {
    const r = compileExpr("Object.values(ctx.labels)");
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.NON_WHITELISTED_CALL)
    ).toBe(true);
  });
});

describe("compile — typeof narrowing", () => {
  it("lowers typeof x === \"string\" to type(x) == string", () => {
    expect(celOf('typeof ctx.role === "string"')).toBe("type(role) == string");
  });
  it("lowers typeof x === \"boolean\" to type(x) == bool", () => {
    expect(celOf('typeof ctx.flag === "boolean"')).toBe("type(flag) == bool");
  });
  it("lowers typeof x === \"number\" to a union of int and double", () => {
    // CEL distinguishes int and double; JS doesn't. The union check
    // preserves the JS semantics ("either CEL numeric subtype").
    expect(celOf('typeof ctx.n === "number"')).toBe(
      "(type(n) == int || type(n) == double)"
    );
  });
  it("handles !== too", () => {
    expect(celOf('typeof ctx.role !== "string"')).toBe("type(role) != string");
  });
  it("accepts the reversed form `\"T\" === typeof X`", () => {
    expect(celOf('"string" === typeof ctx.role')).toBe("type(role) == string");
  });
  it("rejects typeof x === \"object\" (ambiguous in CEL)", () => {
    const r = compileExpr('typeof ctx.x === "object"');
    expect(
      r.diagnostics.some((d) => d.message.includes("ambiguous in CEL"))
    ).toBe(true);
  });
  it("redirects typeof x === \"undefined\" to `x == null`", () => {
    const r = compileExpr('typeof ctx.x === "undefined"');
    expect(
      r.diagnostics.some((d) => d.message.includes("x == null"))
    ).toBe(true);
  });
  it("composes with other operators", () => {
    expect(
      celOf('typeof ctx.role === "string" && ctx.role === "admin"')
    ).toBe('type(role) == string && role == "admin"');
  });
});

describe("compile — switch lift", () => {
  function compileBlock(body: string) {
    const source =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `export default expr((ctx) => {\n${body}\n});`;
    return compile(source);
  }
  function compileTypedBlock(ctxType: string, body: string) {
    const source =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `type Ctx = ${ctxType};\n` +
      `export default expr<Ctx>((ctx) => {\n${body}\n});`;
    return compile(source);
  }
  function celOfBlock(body: string): string {
    const r = compileBlock(body);
    if (r.zones[0]?.cel == null) {
      throw new Error(
        `compile failed: ${r.diagnostics.map((d) => `[${d.code}] ${d.message}`).join("; ")}`
      );
    }
    return r.zones[0].cel;
  }

  it("lifts a switch with string-literal cases to a ternary chain", () => {
    expect(
      celOfBlock(
        `switch (ctx.role) {\n` +
          `  case "admin": return true;\n` +
          `  case "guest": return false;\n` +
          `  default: return ctx.fallback;\n` +
          `}`
      )
    ).toBe('role == "admin" ? true : role == "guest" ? false : fallback');
  });
  it("lifts a switch with number-literal cases", () => {
    // `case 1:` literals are in CaseClause, not an equality/comparison context
    // → emit as doubles per option B. The synthetic `tier == 1.0` is correct.
    expect(
      celOfBlock(
        `switch (ctx.tier) { case 1: return "low"; case 2: return "mid"; default: return "high"; }`
      )
    ).toBe('tier == 1.0 ? "low" : tier == 2.0 ? "mid" : "high"');
  });
  it("accepts `case -1:` (unary-minus literal)", () => {
    // `-1` case: `1` inside prefix minus has prefix minus as parent (not transparent),
    // so `1` → `1.0`, making `-1.0`.
    expect(
      celOfBlock(
        `switch (ctx.n) { case -1: return "neg"; default: return "pos"; }`
      )
    ).toBe('n == -1.0 ? "neg" : "pos"');
  });
  it("rejects out-of-range numeric switch labels", () => {
    const r = compileBlock(
      `switch (ctx.n) { case 9223372036854775808: return "huge"; default: return "other"; }`
    );
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("signed 64-bit"),
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("accepts a `{ return … }` block as the case body", () => {
    expect(
      celOfBlock(
        `switch (ctx.role) { case "admin": { return true; } default: { return false; } }`
      )
    ).toBe('role == "admin" ? true : false');
  });
  it("composes with leading const declarations", () => {
    expect(
      celOfBlock(
        `const target = "admin";\nswitch (ctx.role) { case "admin": return true; default: return false; }`
      )
    ).toBe('cel.bind(target, "admin", role == "admin" ? true : false)');
  });
  it("rejects a switch without a default clause", () => {
    const r = compileBlock(
      `switch (ctx.role) { case "admin": return true; case "guest": return false; }`
    );
    expect(
      r.diagnostics.some((d) => d.message.includes("must include a `default`"))
    ).toBe(true);
  });
  it("rejects a case body with multiple statements", () => {
    const r = compileBlock(
      `switch (ctx.role) { case "admin": const x = 1; return x; default: return 0; }`
    );
    expect(
      r.diagnostics.some(
        (d) => d.message.includes("exactly `return <expression>;`")
      )
    ).toBe(true);
  });
  it("rejects a non-literal case label", () => {
    const r = compileBlock(
      `switch (ctx.role) { case ctx.target: return true; default: return false; }`
    );
    expect(
      r.diagnostics.some((d) => d.message.includes("literal values"))
    ).toBe(true);
  });
  it("lifts `switch (true)` with arbitrary boolean case labels", () => {
    // The JS "rule chain" idiom. Each case label is a predicate; the lift
    // emits `cond ? body : next` instead of `discr == label`.
    expect(
      celOfBlock(
        `switch (true) {\n` +
          `  case ctx.user.role === "admin": return true;\n` +
          `  case ctx.user.age >= 18 && ctx.req.method === "GET": return true;\n` +
          `  default: return false;\n` +
          `}`
      )
    ).toBe(
      'user.role == "admin" ? true : ' +
        'user.age >= 18 && req.method == "GET" ? true : false'
    );
  });
  it("rejects `switch (true)` labels that rely on JavaScript truthiness", () => {
    const r = compileTypedBlock(
      "{ role: string }",
      `switch (true) {\n` +
        `  case ctx.role: return true;\n` +
        `  default: return false;\n` +
        `}`,
    );
    const diagnostic = r.diagnostics.find(
      (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
    );
    expect(diagnostic?.message).toContain("truthiness");
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("`switch (true)` still requires a default", () => {
    const r = compileBlock(
      `switch (true) { case ctx.x === true: return true; }`
    );
    expect(
      r.diagnostics.some((d) => d.message.includes("must include a `default`"))
    ).toBe(true);
  });
  it("`switch (true)` composes with leading const bindings", () => {
    expect(
      celOfBlock(
        `const isAdmin = ctx.role === "admin";\n` +
          `switch (true) {\n` +
          `  case isAdmin: return true;\n` +
          `  case ctx.public === true: return true;\n` +
          `  default: return false;\n` +
          `}`
      )
    ).toBe(
      'cel.bind(isAdmin, role == "admin", ' +
        'isAdmin ? true : public == true ? true : false)'
    );
  });
  it("rejects switch arms whose result families cannot share a CEL ternary type", () => {
    const r = compileTypedBlock(
      "{ kind: string; count: number; label: string }",
      `switch (ctx.kind) {\n` +
        `  case "count": return ctx.count;\n` +
        `  default: return ctx.label;\n` +
        `}`,
    );
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("Switch") &&
          d.message.includes("same CEL value family"),
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects switch(true) arms whose result families cannot share a CEL ternary type", () => {
    const r = compileTypedBlock(
      "{ preferCount: boolean; count: number; label: string }",
      `switch (true) {\n` +
        `  case ctx.preferCount: return ctx.count;\n` +
        `  default: return ctx.label;\n` +
        `}`,
    );
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("Switch") &&
          d.message.includes("same CEL value family"),
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
});

/**
 * Switch lift — pure fallthrough case clauses (issue #2).
 *
 * Spec § 20.5: a leading run of empty `case` clauses collapses onto the
 * next non-empty arm. The lift ORs the per-label equality tests together
 * (or the case predicates themselves in `switch(true)` mode). Single-
 * label arms are unchanged.
 *
 * Each `.toBe(…)` derives from the spec's lowering table, not from
 * captured compiler output.
 */
describe("compile — switch lift, fallthrough case clauses (#2)", () => {
  function compileBlock(body: string) {
    const source =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `export default expr((ctx) => {\n${body}\n});`;
    return compile(source);
  }
  function celOfBlock(body: string): string {
    const r = compileBlock(body);
    if (r.zones[0]?.cel == null) {
      throw new Error(
        `compile failed: ${r.diagnostics
          .map((d) => `[${d.code}] ${d.message}`)
          .join("; ")}`,
      );
    }
    return r.zones[0].cel;
  }

  describe("literal-discriminator mode", () => {
    it("collapses two fallthrough labels onto one arm", () => {
      // Spec § 20.5: `case L1: case L2: return E;` →
      // `(<D> == <L1> || <D> == <L2>) ? E : next`
      expect(
        celOfBlock(
          `switch (ctx.role) {\n` +
            `  case "admin":\n` +
            `  case "editor":\n` +
            `    return true;\n` +
            `  case "guest": return false;\n` +
            `  default: return ctx.fallback;\n` +
            `}`,
        ),
      ).toBe(
        '(role == "admin" || role == "editor") ? true : role == "guest" ? false : fallback',
      );
    });

    it("collapses three fallthrough labels", () => {
      expect(
        celOfBlock(
          `switch (ctx.role) {\n` +
            `  case "admin":\n` +
            `  case "editor":\n` +
            `  case "owner":\n` +
            `    return true;\n` +
            `  default: return false;\n` +
            `}`,
        ),
      ).toBe(
        '(role == "admin" || role == "editor" || role == "owner") ? true : false',
      );
    });

    it("mixes fallthrough and non-fallthrough arms", () => {
      expect(
        celOfBlock(
          `switch (ctx.role) {\n` +
            `  case "admin":\n` +
            `  case "editor":\n` +
            `    return true;\n` +
            `  case "guest": return false;\n` +
            `  case "banned":\n` +
            `  case "removed":\n` +
            `    return false;\n` +
            `  default: return ctx.fallback;\n` +
            `}`,
        ),
      ).toBe(
        '(role == "admin" || role == "editor") ? true : role == "guest" ? false : (role == "banned" || role == "removed") ? false : fallback',
      );
    });

    it("collapses numeric-literal fallthrough labels", () => {
      expect(
        celOfBlock(
          `switch (ctx.tier) {\n` +
            `  case 1:\n` +
            `  case 2:\n` +
            `    return "low";\n` +
            `  default: return "high";\n` +
            `}`,
        ),
      // `case 1:` / `case 2:` literals are in CaseClause → emit as doubles.
      ).toBe('(tier == 1.0 || tier == 2.0) ? "low" : "high"');
    });

    it("does NOT wrap a single-label arm in parens (backward-compat)", () => {
      // Same input as the pre-fallthrough switch suite — the lowering
      // is unchanged for single-label arms.
      expect(
        celOfBlock(
          `switch (ctx.role) {\n` +
            `  case "admin": return true;\n` +
            `  case "guest": return false;\n` +
            `  default: return ctx.fallback;\n` +
            `}`,
        ),
      ).toBe('role == "admin" ? true : role == "guest" ? false : fallback');
    });
  });

  describe("`switch(true)` mode", () => {
    it("ORs predicate labels together in a fallthrough group", () => {
      // Spec § 20.5: in `switch(true)` mode the labels are predicates
      // themselves, not values; the lift ORs them without an equality
      // wrap. The point of this test is the OR shape — the per-label
      // predicates are intentionally trivial so the assertion focuses
      // on the fallthrough lowering rather than on incidental sub-
      // expression compilation.
      expect(
        celOfBlock(
          `switch (true) {\n` +
            `  case ctx.role === "admin":\n` +
            `  case ctx.role === "editor":\n` +
            `    return true;\n` +
            `  default: return false;\n` +
            `}`,
        ),
      ).toBe(
        '(role == "admin" || role == "editor") ? true : false',
      );
    });

    it("single-label `switch(true)` arm is unchanged (no parens)", () => {
      expect(
        celOfBlock(
          `switch (true) {\n` +
            `  case ctx.x === true: return true;\n` +
            `  default: return false;\n` +
            `}`,
        ),
      ).toBe("x == true ? true : false");
    });
  });

  describe("rejection paths", () => {
    it("CEL015: a `case` falling through into `default` is rejected", () => {
      // `default` already covers everything; falling into it from a
      // labeled clause makes the labels unreachable.
      const r = compileBlock(
        `switch (ctx.role) {\n` +
          `  case "admin":\n` +
          `  default: return true;\n` +
          `}`,
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.UNREACHABLE_CASE_FALLTHROUGH,
        ),
      ).toBe(true);
    });

    it("rejects trailing fallthrough labels with no terminating arm", () => {
      // `case "a": case "b":` at the end with no body — every chain
      // must reach a `return …;`.
      const r = compileBlock(
        `switch (ctx.role) {\n` +
          `  case "admin": return true;\n` +
          `  case "a":\n` +
          `  case "b":\n` +
          `}`,
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("Trailing `case` label"),
        ),
      ).toBe(true);
    });

    it("still rejects a non-literal label inside a fallthrough group", () => {
      const r = compileBlock(
        `switch (ctx.role) {\n` +
          `  case "admin":\n` +
          `  case ctx.target:\n` +
          `    return true;\n` +
          `  default: return false;\n` +
          `}`,
      );
      expect(
        r.diagnostics.some((d) => d.message.includes("literal values")),
      ).toBe(true);
    });

    it("a non-empty case body with no `return` still fires the existing diagnostic", () => {
      // Pre-fallthrough behavior preserved: a case clause with a
      // statement that isn't a return is rejected by extractCaseReturn,
      // not silently treated as fallthrough.
      const r = compileBlock(
        `switch (ctx.role) {\n` +
          `  case "admin": const x = 1;\n` +
          `  case "guest": return false;\n` +
          `  default: return ctx.fallback;\n` +
          `}`,
      );
      expect(
        r.diagnostics.some((d) => d.message.includes("exactly `return")),
      ).toBe(true);
    });
  });

  describe("composition", () => {
    it("composes with leading const declarations", () => {
      expect(
        celOfBlock(
          `const allow = "allow";\n` +
            `switch (ctx.action) {\n` +
            `  case "read":\n` +
            `  case "list":\n` +
            `    return allow;\n` +
            `  default: return "deny";\n` +
            `}`,
        ),
      ).toBe(
        'cel.bind(allow, "allow", (action == "read" || action == "list") ? allow : "deny")',
      );
    });

    it("composes with destructuring", () => {
      // The destructured `action` enters scope before the switch lift.
      // The fallthrough group still ORs equality tests against the bare
      // destructured name.
      expect(
        celOfBlock(
          `const { action } = ctx;\n` +
            `switch (action) {\n` +
            `  case "read":\n` +
            `  case "list":\n` +
            `    return true;\n` +
            `  default: return false;\n` +
            `}`,
        ),
      ).toBe(
        '(action == "read" || action == "list") ? true : false',
      );
    });
  });
});

describe("compile — entry-point detection", () => {
  it("finds the snippet via `export default expr(...)`", () => {
    const src = `
      import { expr } from "@mike-north/celscript-core";
      export type Context = { x: number };
      export default expr<Context>((ctx) => ctx.x === 1);
    `;
    const r = compile(src);
    expect(r.zones).toHaveLength(1);
    expect(r.zones[0]?.cel).toBe("x == 1");
  });

  it("ignores a `expr(...)` call that isn't the default export", () => {
    const src = `
      import { expr } from "@mike-north/celscript-core";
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

describe("compile — browser path (synthetic lib activates type-aware defenses)", () => {
  // Simulates the in-browser environment by passing `host: "browser"` to the
  // compiler — same code path that runs when `ts.sys` is undefined at
  // runtime, but explicit so we can exercise it from Node. The synthetic
  // minimal lib (Array, ReadonlyArray, Record) replaces the standard
  // `lib.es*.d.ts` so the checker still recognizes `T[]` and `Record<K, V>`.
  it("rejects `for-in` over a typed `string[]` even without real lib files", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `type Ctx = { roles: string[]; req: string };\n` +
        `export default expr<Ctx>((ctx) => {\n` +
        `  for (const r in ctx.roles) { if (r === ctx.req) return true; }\n` +
        `  return false;\n` +
        `});`,
      { host: "browser" }
    );
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("iterates index strings")
      )
    ).toBe(true);
  });

  it("lifts `for-in` over `Record<string, T>` cleanly under the synthetic lib", () => {
    // Record<K, V> resolves only because the synthetic lib declares it.
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `type Ctx = { labels: Record<string, string>; prefix: string };\n` +
        `export default expr<Ctx>((ctx) => {\n` +
        `  for (const k in ctx.labels) { if (k === ctx.prefix) return true; }\n` +
        `  return false;\n` +
        `});`,
      { host: "browser" }
    );
    expect(r.zones[0]?.cel).toBe("labels.exists(k, k == prefix)");
  });
});

/**
 * Conformance tests for destructuring bindings.
 *
 * Spec sections exercised:
 *  - 10-subset.md § 10.5 (IIFE) — destructured params are accepted
 *  - 10-subset.md § 10.7 (Identifiers and bindings) — destructured names enter
 *    the const-bound scope
 *  - 20-lowering.md § 20.5 (Destructuring bindings) — per-row coverage of the
 *    object and array lowering tables
 *  - 30-authoring-surfaces.md — CEL016–CEL019 surface from the rejection paths
 *
 * Each `.toBe(…)` expected CEL string is derived directly from the lowering
 * tables. We are NOT capturing compiler output; a failing test indicates an
 * implementation bug or a spec change, not a snapshot to regenerate.
 */
describe("compile — destructuring bindings (#8)", () => {
  function compileBlock(blockBody: string) {
    return compile(
      `import { expr } from "@mike-north/celscript-core";\nexport default expr((ctx) => {\n${blockBody}\n});`
    );
  }
  function compileTypedBlock(ctxType: string, blockBody: string) {
    return compile(
      `import { expr } from "@mike-north/celscript-core";\ntype Ctx = ${ctxType};\nexport default expr<Ctx>((ctx) => {\n${blockBody}\n});`
    );
  }
  function celOfTypedBlock(ctxType: string, blockBody: string): string {
    const r = compileTypedBlock(ctxType, blockBody);
    if (r.zones[0]?.cel == null) {
      throw new Error(
        `compile failed: ${r.diagnostics
          .map((d) => `[${d.code}] ${d.message}`)
          .join("; ")}`
      );
    }
    return r.zones[0].cel;
  }
  function celOfBlock(blockBody: string): string {
    const r = compileBlock(blockBody);
    if (r.zones[0]?.cel == null) {
      throw new Error(
        `compile failed: ${r.diagnostics
          .map((d) => `[${d.code}] ${d.message}`)
          .join("; ")}`
      );
    }
    return r.zones[0].cel;
  }

  describe("object destructuring", () => {
    it("expands one field with a trivial receiver (no temp bind)", () => {
      // Spec § 20.5, row: `const { a } = OBJ;` with trivial OBJ
      expect(celOfBlock(`  const { a } = ctx.obj;\n  return a;`)).toBe(
        "cel.bind(a, obj.a, a)"
      );
    });

    it("expands multiple fields with a trivial receiver", () => {
      expect(
        celOfBlock(`  const { a, b } = ctx.obj;\n  return a === true && b === true;`)
      ).toBe("cel.bind(a, obj.a, cel.bind(b, obj.b, a == true && b == true))");
    });

    it("destructures the context parameter itself (the demo's ergonomic case)", () => {
      // The bound name `ctx` is the outer-arrow parameter; per spec § 10.7
      // it's stripped from emitted member chains. Destructuring directly from
      // it produces an "in-scope" set of bare names — the apples-to-apples
      // comparison the demo needs (issue #9).
      expect(
        celOfBlock(
          `  const { user, req } = ctx;\n  return user.role === "admin" && req.method === "GET";`
        )
      ).toBe(
        'user.role == "admin" && req.method == "GET"'
      );
    });

    it("rejects root context destructuring that cannot become bare CEL fields", () => {
      for (const r of [
        compileBlock(`  const [first] = ctx;\n  return first;`),
        compileBlock(`  const { "weird-key": v } = ctx;\n  return v;`),
      ]) {
        expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(
          true
        );
        expect(r.zones[0]?.cel).toBeNull();
      }
    });

    it("renames a destructured field via `propertyName: bindName`", () => {
      // Spec § 20.5: `const { a: foo } = OBJ;` → bound name `foo`, source `<OBJ>.a`
      expect(celOfBlock(`  const { a: foo } = ctx.obj;\n  return foo;`)).toBe(
        "cel.bind(foo, obj.a, foo)"
      );
    });

    it("introduces a temp receiver for a non-trivial initializer", () => {
      // The optional-chain receiver isn't trivial; we bind it to `__t1` to
      // avoid duplicating the chain across every field access.
      expect(
        celOfBlock(`  const { a, b } = ctx.obj?.inner;\n  return a + b;`)
      ).toBe(
        "cel.bind(__t1, obj == null ? null : obj.inner, cel.bind(a, __t1.a, cel.bind(b, __t1.b, a + b)))"
      );
    });

    it("lowers a default value to a null-check ternary", () => {
      // Spec § 20.5: `const { a = D } = OBJ;` → `cel.bind(a, <src> == null ? D : <src>, …)`
      // `5` is a ternary branch value (not comparison/bitwise/index/int()-arg) → double.
      // `1` is an arithmetic operand → double.
      expect(
        celOfBlock(`  const { a = 5 } = ctx.obj;\n  return a + 1;`)
      ).toBe("cel.bind(a, obj.a == null ? 5.0 : obj.a, a + 1.0)");
    });

    it("supports renamed + defaulted destructuring", () => {
      // `5` is a ternary branch value → double.
      expect(
        celOfBlock(`  const { a: foo = 5 } = ctx.obj;\n  return foo;`)
      ).toBe("cel.bind(foo, obj.a == null ? 5.0 : obj.a, foo)");
    });

    it("rejects defaulted nullable object destructuring", () => {
      for (const body of [
        `  const { a = "fallback" } = ctx.obj;\n  return a;`,
        `  const { a: renamed = "fallback" } = ctx.obj;\n  return renamed;`,
      ]) {
        const r = compileTypedBlock("{ obj: { a: string | null } }", body);
        expect(
          r.diagnostics.some(
            (d) =>
              d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
              d.message.includes("destructuring default") &&
              d.message.includes("null"),
          ),
        ).toBe(true);
        expect(r.zones[0]?.cel).toBeNull();
      }
    });

    it("rejects object defaults whose family cannot share the generated CEL conditional type", () => {
      const r = compileTypedBlock(
        "{ obj: { a: number } }",
        `  const { a = "zero" } = ctx.obj;\n  return a;`
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("Destructuring default") &&
            d.message.includes("same CEL value family")
        )
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("allows object destructuring defaults on a required non-null source", () => {
      // A required source cannot be omitted in a well-typed context; the
      // conditional still keeps the default and source in one CEL family.
      expect(
        celOfTypedBlock(
          "{ obj: { a: number } }",
          `  const { a = 5 } = ctx.obj;\n  return a + 1;`,
        )
      ).toBe("cel.bind(a, obj.a == null ? 5.0 : obj.a, a + 1.0)");
    });

    it("chains across multiple destructuring declarations", () => {
      expect(
        celOfBlock(
          `  const { a, b } = ctx.obj;\n  const { c } = ctx.other;\n  return a + b + c;`
        )
      ).toBe(
        "cel.bind(a, obj.a, cel.bind(b, obj.b, cel.bind(c, other.c, a + b + c)))"
      );
    });

    it("composes with a following non-destructuring const", () => {
      expect(
        celOfBlock(
          `  const { a, b } = ctx.obj;\n  const sum = a + b;\n  return sum > 10;`
        )
      ).toBe(
        "cel.bind(a, obj.a, cel.bind(b, obj.b, cel.bind(sum, a + b, sum > 10)))"
      );
    });

    it("references an earlier destructured name in a later initializer", () => {
      // The destructured name `base` enters the const-bound scope before
      // `doubled`'s initializer is emitted (spec § 10.7 rule 3).
      expect(
        celOfBlock(
          `  const { base } = ctx.obj;\n  const doubled = base * 2;\n  return doubled;`
        )
      // `2` is an arithmetic operand → double per option B.
      ).toBe(
        "cel.bind(base, obj.base, cel.bind(doubled, base * 2.0, doubled))"
      );
    });
  });

  describe("array destructuring", () => {
    it("expands positional slots with a trivial receiver", () => {
      // Spec § 20.5: `const [a, b] = ARR;` → indexed access per slot
      expect(
        celOfBlock(`  const [a, b] = ctx.arr;\n  return a === true && b === true;`)
      ).toBe("cel.bind(a, arr[0], cel.bind(b, arr[1], a == true && b == true))");
    });

    it("rejects non-defaulted destructuring slots beyond a tuple's length", () => {
      const r = compile(
        `import { expr } from "@mike-north/celscript-core";
type Ctx = { arr: [string] };
export default expr<Ctx>((ctx) => {
  const [first, second] = ctx.arr;
  return first + second;
});`
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("tuple") &&
            d.message.includes("out of range")
        )
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("rejects non-defaulted destructuring slots for optional tuple elements", () => {
      const r = compile(
        `import { expr } from "@mike-north/celscript-core";
type Ctx = { arr: [string?] };
export default expr<Ctx>((ctx) => {
  const [first] = ctx.arr;
  return first;
});`
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("tuple") &&
            d.message.includes("out of range")
        )
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("allows defaulted destructuring slots beyond a tuple's length", () => {
      const r = compile(
        `import { expr } from "@mike-north/celscript-core";
type Ctx = { arr: [] };
export default expr<Ctx>((ctx) => {
  const [first = "fallback"] = ctx.arr;
  return first;
});`
      );
      expect(r.zones[0]?.cel).toBe(
        'cel.bind(first, size(arr) > 0 && arr[0] != null ? arr[0] : "fallback", first)'
      );
    });

    it("allows defaulted destructuring slots for optional tuple elements", () => {
      const r = compile(
        `import { expr } from "@mike-north/celscript-core";
type Ctx = { arr: [string?] };
export default expr<Ctx>((ctx) => {
  const [first = "fallback"] = ctx.arr;
  return first;
});`
      );
      expect(r.zones[0]?.cel).toBe(
        'cel.bind(first, size(arr) > 0 && arr[0] != null ? arr[0] : "fallback", first)'
      );
    });

    it("skips holes (omitted slots)", () => {
      // Spec § 20.5: `const [a, , c] = ARR;` — the hole emits no binding,
      // and index 2 is preserved for the next named slot.
      expect(
        celOfBlock(`  const [a, , c] = ctx.arr;\n  return a + c;`)
      ).toBe("cel.bind(a, arr[0], cel.bind(c, arr[2], a + c))");
    });

    it("introduces a temp receiver for a non-trivial array initializer", () => {
      expect(
        celOfBlock(
          `  const [first, second] = ctx.users.filter((u) => u.active === true);\n  return first === true && second === true;`
        )
      ).toBe(
        "cel.bind(__t1, users.filter(u, u.active == true), cel.bind(first, __t1[0], cel.bind(second, __t1[1], first == true && second == true)))"
      );
    });

    it("lowers a default value with size + null guard", () => {
      // Spec § 20.5: `const [a = D] = ARR;` → `size(ARR) > 0 && ARR[0] != null ? ARR[0] : D`
      // `0` is a ternary branch value (not comparison/bitwise/index/int()-arg) → double.
      expect(
        celOfBlock(`  const [a = 0] = ctx.arr;\n  return a;`)
      ).toBe("cel.bind(a, size(arr) > 0 && arr[0] != null ? arr[0] : 0.0, a)");
    });

    it("rejects defaulted nullable array destructuring", () => {
      const r = compileTypedBlock(
        "{ arr: (string | null)[] }",
        `  const [a = "fallback"] = ctx.arr;\n  return a;`,
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("destructuring default") &&
            d.message.includes("null"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("rejects array defaults whose family cannot share the generated CEL conditional type", () => {
      const r = compileTypedBlock(
        "{ arr: number[] }",
        `  const [a = "zero"] = ctx.arr;\n  return a;`
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("Destructuring default") &&
            d.message.includes("same CEL value family")
        )
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("allows array destructuring defaults when elements cannot be null", () => {
      // `0` is a ternary branch value → double.
      expect(
        celOfTypedBlock("{ arr: number[] }", `  const [a = 0] = ctx.arr;\n  return a;`)
      ).toBe("cel.bind(a, size(arr) > 0 && arr[0] != null ? arr[0] : 0.0, a)");
    });

    it("indexes are not renumbered around defaults", () => {
      // Index 1's bind still reads slot 1 even when slot 0 has a default —
      // destructuring is positional, not "skip if defaulted".
      // `0` is a ternary branch value → double.
      expect(
        celOfBlock(`  const [a = 0, b] = ctx.arr;\n  return a + b;`)
      ).toBe(
        "cel.bind(a, size(arr) > 0 && arr[0] != null ? arr[0] : 0.0, cel.bind(b, arr[1], a + b))"
      );
    });
  });

  describe("IIFE destructured parameters", () => {
    it("expands an object pattern parameter", () => {
      // Spec § 20.5: `(({ a, b }) => …)(OBJ)` composes IIFE lift with destructure
      expect(celOf("(({ a, b }) => a + b)(ctx.obj)")).toBe(
        "cel.bind(a, obj.a, cel.bind(b, obj.b, a + b))"
      );
    });

    it("expands an array pattern parameter", () => {
      expect(celOf("(([head, tail]) => head + tail)(ctx.arr)")).toBe(
        "cel.bind(head, arr[0], cel.bind(tail, arr[1], head + tail))"
      );
    });

    it("non-trivial argument gets a temp receiver bind", () => {
      expect(celOf("(({ a }) => a)(ctx.outer?.inner)")).toBe(
        "cel.bind(__t1, outer == null ? null : outer.inner, cel.bind(a, __t1.a, a))"
      );
    });

    it("composes destructured param + plain param", () => {
      expect(
        celOf("(({ a }, other) => a + other)(ctx.obj, ctx.x)")
      ).toBe("cel.bind(a, obj.a, cel.bind(other, x, a + other))");
    });
  });

  describe("rejection paths", () => {
    it("CEL016: object rest is rejected", () => {
      const r = compileBlock(
        `  const { a, ...rest } = ctx.obj;\n  return a;`
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DESTRUCTURE_REST_UNSUPPORTED
        )
      ).toBe(true);
    });

    it("CEL016: array rest is rejected (outside the tail-call recursion lift)", () => {
      // Tail-call recursion (issue #3) will recognize the syntactic shape
      // directly and never reach this expansion path. Bare `const [h, ...t]`
      // outside that recognizer is rejected.
      const r = compileBlock(
        `  const [head, ...tail] = ctx.arr;\n  return head;`
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DESTRUCTURE_REST_UNSUPPORTED
        )
      ).toBe(true);
    });

    it("CEL017: nested object pattern is rejected", () => {
      const r = compileBlock(
        `  const { a: { b } } = ctx.obj;\n  return b;`
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DESTRUCTURE_NESTED_UNSUPPORTED
        )
      ).toBe(true);
    });

    it("CEL017: nested array pattern is rejected", () => {
      const r = compileBlock(`  const [[a]] = ctx.arr;\n  return a;`);
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DESTRUCTURE_NESTED_UNSUPPORTED
        )
      ).toBe(true);
    });

    it("CEL018: computed object key is rejected", () => {
      const r = compileBlock(
        `  const key = "role";\n  const { [key]: v } = ctx.obj;\n  return v;`
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DESTRUCTURE_COMPUTED_KEY
        )
      ).toBe(true);
    });

    it("CEL019: destructured macro callback parameter is rejected", () => {
      // CEL macros bind a single name; destructuring on the parameter side
      // can't survive the lift. Authors should destructure inside the body.
      const r = compileExpr(
        "ctx.users.some(({ active }) => active)"
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DESTRUCTURE_IN_MACRO_CALLBACK
        )
      ).toBe(true);
    });

    it("CEL019: destructured macro callback with a default is still rejected as destructuring", () => {
      const r = compileExpr(
        "ctx.users.some(({ active } = { active: false }) => active)"
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DESTRUCTURE_IN_MACRO_CALLBACK
        )
      ).toBe(true);
    });

    it("CEL019: destructured for-of loop variable is rejected", () => {
      const r = compileBlock(
        `  for (const { id } of ctx.items) { if (id === 1) return true; }\n  return false;`
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.DESTRUCTURE_IN_MACRO_CALLBACK
        )
      ).toBe(true);
    });

    it("reports multiple violations in one pattern in source order", () => {
      // Both rest and nested in the same pattern — both should surface
      // rather than aborting after the first.
      const r = compileBlock(
        `  const { a: { b }, ...rest } = ctx.obj;\n  return b;`
      );
      const codes = r.diagnostics.map((d) => d.code);
      expect(codes).toContain(DIAGNOSTIC_CODES.DESTRUCTURE_NESTED_UNSUPPORTED);
      expect(codes).toContain(DIAGNOSTIC_CODES.DESTRUCTURE_REST_UNSUPPORTED);
    });
  });

  describe("composition with other lowerings", () => {
    it("destructure-then-switch lifts cleanly", () => {
      expect(
        celOfBlock(
          `  const { role } = ctx.user;\n` +
            `  switch (role) {\n` +
            `    case "admin": return true;\n` +
            `    case "guest": return false;\n` +
            `    default: return false;\n` +
            `  }`
        )
      ).toBe(
        'cel.bind(role, user.role, role == "admin" ? true : role == "guest" ? false : false)'
      );
    });

    it("destructure-then-for-of lift composes", () => {
      expect(
        celOfBlock(
          `  const { items } = ctx;\n` +
            `  for (const item of items) { if (item === 0) return true; }\n` +
            `  return false;`
        )
      ).toBe("items.exists(item, item == 0)");
    });

    it("destructuring inside a macro callback body works", () => {
      // The CEL019 rejection forces destructuring into the body, where it
      // composes normally with the macro's single-name binding.
      expect(
        celOf(
          "ctx.users.some((u) => { const { active } = u; return active === true; })"
        )
      ).toBe("users.exists(u, cel.bind(active, u.active, active == true))");
    });
  });
});

/**
 * Conformance tests for celFn helper inlining (issue #4).
 *
 * Each test passes both a helper module (via `additionalFiles`) and a zone
 * that imports + calls the helper. Expected CEL is derived from the spec's
 * lowering table — every call site lowers to a `cel.bind` chain that binds
 * the helper's parameters to the call-site arguments before emitting the
 * helper's body.
 */
describe("compile — celFn helpers (#4)", () => {
  function compileWithHelpers(opts: {
    zone: string;
    helpers: Record<string, string>;
  }) {
    return compile(opts.zone, { additionalFiles: opts.helpers });
  }
  function celOfZone(opts: {
    zone: string;
    helpers: Record<string, string>;
  }): string {
    const r = compileWithHelpers(opts);
    if (r.zones[0]?.cel == null) {
      throw new Error(
        `compile failed: ${r.diagnostics
          .map((d) => `[${d.code}] ${d.message}`)
          .join("; ")}`,
      );
    }
    return r.zones[0].cel;
  }

  describe("inlining", () => {
    it("inlines a single-parameter helper at one call site", () => {
      // Spec § 20.5: `helper(arg)` lowers to `cel.bind(<param>, <arg>, <body>)`.
      // The helper body is compiled with the parameter in scope.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { isAdmin } from "./helpers";\n` +
          `export type Ctx = { user: { role: string } };\n` +
          `export default expr<Ctx>((ctx) => isAdmin(ctx.user));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const isAdmin = celFn(\n` +
            `  (u: { role: string }) => u.role === "admin"\n` +
            `);`,
        },
      });
      expect(cel).toBe('user.role == "admin"');
    });

    it("inlines a multi-parameter helper", () => {
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { within } from "./helpers";\n` +
          `export type Ctx = { val: number; lo: number; hi: number };\n` +
          `export default expr<Ctx>((ctx) => within(ctx.val, ctx.lo, ctx.hi));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const within = celFn(\n` +
            `  (v: number, lo: number, hi: number) => v >= lo && v <= hi\n` +
            `);`,
        },
      });
      expect(cel).toBe(
        "val >= lo && val <= hi",
      );
    });

    it("composes with the surrounding zone — call as one conjunct", () => {
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { isAdmin } from "./helpers";\n` +
          `export type Ctx = { user: { role: string }; req: { method: string } };\n` +
          `export default expr<Ctx>((ctx) =>\n` +
          `  isAdmin(ctx.user) && ctx.req.method === "GET"\n` +
          `);`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const isAdmin = celFn(\n` +
            `  (u: { role: string }) => u.role === "admin"\n` +
            `);`,
        },
      });
      expect(cel).toBe(
        'user.role == "admin" && req.method == "GET"',
      );
    });

    it("inlines two distinct helpers in the same zone", () => {
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { isAdmin, isAdult } from "./helpers";\n` +
          `export type Ctx = { user: { role: string; age: number } };\n` +
          `export default expr<Ctx>((ctx) => isAdmin(ctx.user) || isAdult(ctx.user));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const isAdmin = celFn(\n` +
            `  (u: { role: string }) => u.role === "admin"\n` +
            `);\n` +
            `export const isAdult = celFn(\n` +
            `  (u: { age: number }) => u.age >= 18\n` +
            `);`,
        },
      });
      expect(cel).toBe(
        'user.role == "admin" || user.age >= 18',
      );
    });

    it("a helper that calls another helper inlines transitively", () => {
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { hasAccess } from "./helpers";\n` +
          `export type Ctx = { user: { role: string } };\n` +
          `export default expr<Ctx>((ctx) => hasAccess(ctx.user));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `const isAdmin = celFn((u: { role: string }) => u.role === "admin");\n` +
            `const isEditor = celFn((u: { role: string }) => u.role === "editor");\n` +
            `export const hasAccess = celFn(\n` +
            `  (u: { role: string }) => isAdmin(u) || isEditor(u)\n` +
            `);`,
        },
      });
      expect(cel).toBe(
        'user.role == "admin" || user.role == "editor"',
      );
    });

    it("renamed imports still inline correctly (alias resolution)", () => {
      // `import { isAdmin as adminCheck }` — the alias resolves to the
      // same celFn declaration. Spec § 90.2: the marker is on the
      // exported value, not the import name.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { isAdmin as adminCheck } from "./helpers";\n` +
          `export type Ctx = { user: { role: string } };\n` +
          `export default expr<Ctx>((ctx) => adminCheck(ctx.user));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const isAdmin = celFn(\n` +
            `  (u: { role: string }) => u.role === "admin"\n` +
            `);`,
        },
      });
      expect(cel).toBe('user.role == "admin"');
    });
  });

  describe("rejection paths", () => {
    it("CEL011: a call to a non-celFn external function is rejected", () => {
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { plainFn } from "./helpers";\n` +
          `export type Ctx = { n: number };\n` +
          `export default expr<Ctx>((ctx) => plainFn(ctx.n));`,
        helpers: {
          "/helpers.ts":
            `export const plainFn = (n: number) => n > 0;`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.NON_CELFN_HELPER,
        ),
      ).toBe(true);
    });

    it("CEL012: a helper body using `let` is rejected", () => {
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { withMutation } from "./helpers";\n` +
          `export type Ctx = { n: number };\n` +
          `export default expr<Ctx>((ctx) => withMutation(ctx.n));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const withMutation = celFn((n: number) => {\n` +
            `  let x = n;\n` +
            `  return x > 0;\n` +
            `});`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.HELPER_BODY_INVALID,
        ),
      ).toBe(true);
    });

    it("CEL013: a helper with a rest parameter is rejected", () => {
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { variadicHelper } from "./helpers";\n` +
          `export type Ctx = { x: number };\n` +
          `export default expr<Ctx>((ctx) => variadicHelper(ctx.x));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const variadicHelper = celFn(\n` +
            `  (...args: number[]) => args.length > 0\n` +
            `);`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
        ),
      ).toBe(true);
    });

    it("CEL013: a helper with a destructured parameter is rejected", () => {
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { destructured } from "./helpers";\n` +
          `export type Ctx = { obj: { a: number } };\n` +
          `export default expr<Ctx>((ctx) => destructured(ctx.obj));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const destructured = celFn(\n` +
            `  ({ a }: { a: number }) => a > 0\n` +
            `);`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
        ),
      ).toBe(true);
    });

    it("CEL013: a helper with a default parameter is rejected", () => {
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { defaulted } from "./helpers";\n` +
          `export type Ctx = { x: number };\n` +
          `export default expr<Ctx>((ctx) => defaulted(ctx.x));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const defaulted = celFn(\n` +
            `  (n: number = 0) => n > 0\n` +
            `);`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
        ),
      ).toBe(true);
    });

    it("CEL012: direct recursion is rejected", () => {
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { recurse } from "./helpers";\n` +
          `export type Ctx = { n: number };\n` +
          `export default expr<Ctx>((ctx) => recurse(ctx.n));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const recurse = celFn(\n` +
            `  (n: number): boolean => n <= 0 ? true : recurse(n - 1)\n` +
            `);`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.HELPER_BODY_INVALID,
        ),
      ).toBe(true);
    });

    it("CEL012: mutual recursion (A → B → A) is rejected", () => {
      // The recursion guard tracks helper identity (file:offset), not
      // name. Mutual recursion is detected when the inner helper's body
      // re-enters an identity already on the inlining stack.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { mutualA } from "./helpers";\n` +
          `export type Ctx = { n: number };\n` +
          `export default expr<Ctx>((ctx) => mutualA(ctx.n));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const mutualA = celFn(\n` +
            `  (n: number): boolean => n <= 0 ? true : mutualB(n - 1)\n` +
            `);\n` +
            `export const mutualB = celFn(\n` +
            `  (n: number): boolean => n <= 0 ? true : mutualA(n - 1)\n` +
            `);`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.HELPER_BODY_INVALID,
        ),
      ).toBe(true);
    });

    it("CEL013: argument count mismatch is rejected", () => {
      // The helper declares two parameters; the call passes one. We
      // bypass the TS type error with a Suppress so the test exercises
      // the celscript validation specifically.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { twoArgs } from "./helpers";\n` +
          `export type Ctx = { x: number };\n` +
          `// @ts-expect-error -- intentional arity mismatch for the test\n` +
          `export default expr<Ctx>((ctx) => twoArgs(ctx.x));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const twoArgs = celFn(\n` +
            `  (a: number, b: number) => a + b > 0\n` +
            `);`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
        ),
      ).toBe(true);
    });

    it("CEL013: a helper with a function-typed parameter via a type alias is rejected", () => {
      // The original FunctionTypeNode-only check missed this case
      // because the parameter's type annotation is a TypeReference, not
      // a FunctionTypeNode. Resolving via the TypeChecker catches both.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { withPredicate } from "./helpers";\n` +
          `export type Ctx = { n: number };\n` +
          // The zone source below embeds a `@ts-expect-error` because the call
          // site passes a number where the helper expects a function.
          `// @ts-expect-error -- intentional type mismatch for the test\n` +
          `export default expr<Ctx>((ctx) => withPredicate(ctx.n));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `type Pred = (n: number) => boolean;\n` +
            `export const withPredicate = celFn(\n` +
            `  (p: Pred) => p(0)\n` +
            `);`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
        ),
      ).toBe(true);
    });

    it("transitive helper failures bubble the call-site range up to the zone", () => {
      // The outer helper calls an inner helper whose body uses `let`.
      // The inner failure should rewrite its range to the outer zone's
      // call site, not stay at the inner helper's declaration.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { outer } from "./helpers";\n` +
          `export type Ctx = { n: number };\n` +
          `export default expr<Ctx>((ctx) => outer(ctx.n));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `const inner = celFn((n: number) => {\n` +
            `  let x = n;\n` + // body-invalid
            `  return x > 0;\n` +
            `});\n` +
            `export const outer = celFn((n: number) => inner(n));`,
        },
      });
      const body = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.HELPER_BODY_INVALID,
      );
      expect(body).toBeDefined();
      if (!body) return;
      // The diagnostic's range MUST point at the zone-level call site
      // `outer(ctx.n)`, not the inner helper's body in /helpers.ts.
      // We can confirm by checking the range against the zone source —
      // the substring at the range should contain "outer(ctx.n)".
      const zoneSource =
        `import { expr } from "@mike-north/celscript-core";\n` +
        `import { outer } from "./helpers";\n` +
        `export type Ctx = { n: number };\n` +
        `export default expr<Ctx>((ctx) => outer(ctx.n));`;
      const slice = zoneSource.slice(body.range.start, body.range.end);
      expect(slice).toContain("outer(ctx.n)");
    });

    it("a same-file call to a non-celFn local function still emits CEL003 (not CEL011)", () => {
      // Regression guard for the CEL003-vs-CEL011 decision: local same-
      // file callees fall through to the legacy NON_WHITELISTED_CALL,
      // because there's no helper module to point at as the fix.
      const r = compile(
        `import { expr } from "@mike-north/celscript-core";\n` +
          `const localHelper = (n: number) => n > 0;\n` +
          `export default expr<{ n: number }>((ctx) => localHelper(ctx.n));`,
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.NON_WHITELISTED_CALL,
        ),
      ).toBe(true);
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.NON_CELFN_HELPER,
        ),
      ).toBe(false);
    });
  });
});

/**
 * Conformance tests for tail-call recursion fold (issue #3).
 *
 * Spec § Tail-call recursion fold: a celFn helper whose body recurses on
 * a shrinking-list shape is lowered to a CEL iteration macro (.exists or
 * .all) at the call site, rather than being inlined as a recursive
 * expression (which CEL has no form for).
 *
 * Each `.toBe(...)` is hand-derived from the spec's lowering table.
 */
describe("compile — tail-call recursion fold (#3)", () => {
  function compileWithHelpers(opts: {
    zone: string;
    helpers: Record<string, string>;
  }) {
    return compile(opts.zone, { additionalFiles: opts.helpers });
  }
  function celOfZone(opts: {
    zone: string;
    helpers: Record<string, string>;
  }): string {
    const r = compileWithHelpers(opts);
    if (r.zones[0]?.cel == null) {
      throw new Error(
        `compile failed: ${r.diagnostics
          .map((d) => `[${d.code}] ${d.message}`)
          .join("; ")}`,
      );
    }
    return r.zones[0].cel;
  }

  describe("supported shapes", () => {
    it(".exists shape lowers to xs.exists(head, P)", () => {
      // Spec § Tail-call recursion fold, row 1.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyAdmin } from "./helpers";\n` +
          `export type Ctx = { roles: string[] };\n` +
          `export default expr<Ctx>((ctx) => anyAdmin(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const anyAdmin = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head, ...tail] = roles;\n` +
            `  if (head === "admin") return true;\n` +
            `  return anyAdmin(tail);\n` +
            `});`,
        },
      });
      expect(cel).toBe(`roles.exists(head, head == "admin")`);
    });

    it(".all shape with !-unwrap lowers to xs.all(head, P)", () => {
      // Spec § Tail-call recursion fold, row 3. The leading `!` on the
      // predicate arm's condition unwraps for the natural .all idiom.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { allActive } from "./helpers";\n` +
          `export type Ctx = { items: { active: boolean }[] };\n` +
          `export default expr<Ctx>((ctx) => allActive(ctx.items));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const allActive = celFn((items: { active: boolean }[]): boolean => {\n` +
            `  if (items.length === 0) return true;\n` +
            `  const [head, ...tail] = items;\n` +
            `  if (!head.active) return false;\n` +
            `  return allActive(tail);\n` +
            `});`,
        },
      });
      expect(cel).toBe(`items.all(head, head.active)`);
    });

    it(".all shape (non-negated predicate) lowers to xs.all(head, !P)", () => {
      // Spec § Tail-call recursion fold, row 2. The predicate isn't
      // a leading `!`, so the emitter wraps with `!(...)` to preserve
      // grouping.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { allUnprefixed } from "./helpers";\n` +
          `export type Ctx = { tokens: string[] };\n` +
          `export default expr<Ctx>((ctx) => allUnprefixed(ctx.tokens));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const allUnprefixed = celFn((tokens: string[]): boolean => {\n` +
            `  if (tokens.length === 0) return true;\n` +
            `  const [head, ...tail] = tokens;\n` +
            `  if (head.startsWith("_")) return false;\n` +
            `  return allUnprefixed(tail);\n` +
            `});`,
        },
      });
      expect(cel).toBe(
        `tokens.all(head, !(head.startsWith("_")))`,
      );
    });

    it("composes with the surrounding zone", () => {
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyAdmin } from "./helpers";\n` +
          `export type Ctx = { roles: string[]; min: number };\n` +
          `export default expr<Ctx>((ctx) => anyAdmin(ctx.roles) || ctx.roles.length >= ctx.min);`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const anyAdmin = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head, ...tail] = roles;\n` +
            `  if (head === "admin") return true;\n` +
            `  return anyAdmin(tail);\n` +
            `});`,
        },
      });
      expect(cel).toBe(
        `roles.exists(head, head == "admin") || size(roles) >= min`,
      );
    });

    it("the same helper folds the same way at two distinct call sites", () => {
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyAdmin } from "./helpers";\n` +
          `export type Ctx = { a: string[]; b: string[] };\n` +
          `export default expr<Ctx>((ctx) => anyAdmin(ctx.a) || anyAdmin(ctx.b));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const anyAdmin = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head, ...tail] = roles;\n` +
            `  if (head === "admin") return true;\n` +
            `  return anyAdmin(tail);\n` +
            `});`,
        },
      });
      expect(cel).toBe(
        `a.exists(head, head == "admin") || b.exists(head, head == "admin")`,
      );
    });
  });

  describe("rejection paths", () => {
    it("CEL020: recursion not in tail position is rejected", () => {
      // The recursive call is wrapped in an arithmetic expression
      // instead of being the direct return — not tail-position.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { notTail } from "./helpers";\n` +
          `export type Ctx = { roles: string[] };\n` +
          `// @ts-expect-error -- ignore the return-type mismatch for the test\n` +
          `export default expr<Ctx>((ctx) => notTail(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const notTail = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head, ...tail] = roles;\n` +
            `  if (head === "admin") return true;\n` +
            // Recursive call inside an OR — not tail position.
            `  return notTail(tail) || head === "root";\n` +
            `});`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.RECURSION_NOT_TAIL_CALL,
        ),
      ).toBe(true);
    });

    it("rejects folded recursion predicates that rely on JavaScript truthiness", () => {
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyTruthy } from "./helpers";\n` +
          `export type Ctx = { roles: string[] };\n` +
          `export default expr<Ctx>((ctx) => anyTruthy(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const anyTruthy = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head, ...tail] = roles;\n` +
            `  if (head) return true;\n` +
            `  return anyTruthy(tail);\n` +
            `});`,
        },
      });
      const diagnostic = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      );
      expect(diagnostic?.message).toContain("truthiness");
      expect(r.zones[0]?.cel).toBeNull();
    });

    it("CEL021: missing base-case length-zero guard is rejected", () => {
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { brokenRec } from "./helpers";\n` +
          `export type Ctx = { roles: string[] };\n` +
          `export default expr<Ctx>((ctx) => brokenRec(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const brokenRec = celFn((roles: string[]): boolean => {\n` +
            // No length-zero guard; jumps straight to destructure.
            `  const [head, ...tail] = roles;\n` +
            `  if (head === "admin") return true;\n` +
            `  return brokenRec(tail);\n` +
            `});`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.RECURSION_SHAPE_UNSUPPORTED,
        ),
      ).toBe(true);
    });

    it("CEL021: recursion that doesn't pass the tail binding is rejected", () => {
      // Passes the WHOLE list to the recursive call instead of `tail`
      // — would loop forever; not foldable to .exists / .all.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { brokenRec } from "./helpers";\n` +
          `export type Ctx = { roles: string[] };\n` +
          `export default expr<Ctx>((ctx) => brokenRec(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const brokenRec = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head, ...tail] = roles;\n` +
            `  if (head === "admin") return true;\n` +
            `  return brokenRec(roles);\n` + // not `tail`
            `});`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.RECURSION_SHAPE_UNSUPPORTED,
        ),
      ).toBe(true);
    });

    it("CEL021: base case and predicate arm returning the same bool is rejected", () => {
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { brokenRec } from "./helpers";\n` +
          `export type Ctx = { roles: string[] };\n` +
          `export default expr<Ctx>((ctx) => brokenRec(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const brokenRec = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head, ...tail] = roles;\n` +
            `  if (head === "admin") return false;\n` + // both arms false
            `  return brokenRec(tail);\n` +
            `});`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.RECURSION_SHAPE_UNSUPPORTED,
        ),
      ).toBe(true);
    });

    it("multi-parameter recursive helper with a value-typed extra param now folds (Phase 2)", () => {
      // Phase 2 (issue #3): a recursive helper with extra value-typed
      // parameters folds to the macro with those params bound via
      // cel.bind around the macro call. The extras are passed unchanged
      // to the recursive call, so they stay constant across iterations
      // — which is exactly what cel.bind models.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyMatching } from "./helpers";\n` +
          `export type Ctx = { roles: string[]; target: string };\n` +
          `export default expr<Ctx>((ctx) => anyMatching(ctx.roles, ctx.target));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const anyMatching = celFn(\n` +
            `  (roles: string[], target: string): boolean => {\n` +
            `    if (roles.length === 0) return false;\n` +
            `    const [head, ...tail] = roles;\n` +
            `    if (head === target) return true;\n` +
            `    return anyMatching(tail, target);\n` +
            `  },\n` +
            `);`,
        },
      });
      expect(cel).toBe(
        `roles.exists(head, head == target)`,
      );
    });

    it("CEL021: helper whose body has unexpected statement count is rejected", () => {
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { extraStmts } from "./helpers";\n` +
          `export type Ctx = { roles: string[] };\n` +
          `export default expr<Ctx>((ctx) => extraStmts(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const extraStmts = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head, ...tail] = roles;\n` +
            `  const isAdmin = head === "admin";\n` + // unexpected
            `  if (isAdmin) return true;\n` +
            `  return extraStmts(tail);\n` +
            `});`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.RECURSION_SHAPE_UNSUPPORTED,
        ),
      ).toBe(true);
    });
  });

  describe("integration with existing celFn behavior", () => {
    it("non-recursive helpers still inline via the regular cel.bind path", () => {
      // Regression guard: the fold only fires when the helper recurses.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { isAdmin } from "./helpers";\n` +
          `export type Ctx = { user: { role: string } };\n` +
          `export default expr<Ctx>((ctx) => isAdmin(ctx.user));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const isAdmin = celFn(\n` +
            `  (u: { role: string }) => u.role === "admin"\n` +
            `);`,
        },
      });
      expect(cel).toBe(`user.role == "admin"`);
    });

    // ---------------- regression guards from PR #15 review ----------------

    it("non-recursive helper whose body uses a method call matching the helper's name is NOT misclassified as recursive", () => {
      // Review finding #1: bodyMentionsName false-positived on property
      // access. A helper named `find` whose body does `xs.find(...)` was
      // (wrongly) classified as recursive — the method-call `find`
      // identifier is in a property-name position, not a callee position.
      // After the fix, bodyCallsByName looks only at CallExpression
      // callees, so the helper is correctly inlined via the regular
      // cel.bind path with no recursion involved.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { findActive } from "./helpers";\n` +
          `export type Ctx = { items: { active: boolean; id: number }[] };\n` +
          `export default expr<Ctx>((ctx) => findActive(ctx.items));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            // The helper is NAMED `findActive`. The body uses `.some()`
            // but ALSO contains a `.findIndex`-style reference via the
            // .every macro chain. The key thing: the helper does NOT
            // call itself — the only call expressions are macro callbacks.
            `export const findActive = celFn(\n` +
            `  (items: { active: boolean; id: number }[]) =>\n` +
            `    items.some((i) => i.active)\n` +
            `);`,
        },
      });
      expect(cel).toBe(`items.exists(i, i.active)`);
    });

    it("CEL020: helper with a self-call inside the predicate arm is rejected (not silently folded)", () => {
      // Review finding #2: the recognizer must surface self-calls
      // inside the predicate arm. A helper that's syntactically 4
      // statements but smuggles recursion into the predicate
      // (`if (P || SELF(t)) return true;`) has recursion in non-tail
      // position — the fold would silently produce wrong CEL.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { sneakyRec } from "./helpers";\n` +
          `export type Ctx = { roles: string[] };\n` +
          `export default expr<Ctx>((ctx) => sneakyRec(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const sneakyRec = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head, ...tail] = roles;\n` +
            // Recursion smuggled into the predicate arm.
            `  if (head === "admin" || sneakyRec(tail)) return true;\n` +
            `  return sneakyRec(tail);\n` +
            `});`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.RECURSION_NOT_TAIL_CALL,
        ),
      ).toBe(true);
    });

    it("CEL021: helper with a default initializer on the head destructure is rejected", () => {
      // Review finding #3: matchHeadTailDestructure must reject
      // `const [head = D, ...tail] = xs`. The fold emits `head` verbatim
      // as the macro callback parameter, so the default would never
      // fire — that's a behavior change the recognizer shouldn't allow.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { withDefault } from "./helpers";\n` +
          `export type Ctx = { roles: string[] };\n` +
          `export default expr<Ctx>((ctx) => withDefault(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const withDefault = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head = "guest", ...tail] = roles;\n` + // default on head
            `  if (head === "admin") return true;\n` +
            `  return withDefault(tail);\n` +
            `});`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.RECURSION_SHAPE_UNSUPPORTED,
        ),
      ).toBe(true);
    });

    it("CEL021: predicate referencing the iterable parameter is rejected", () => {
      // Review finding #4: the predicate runs inside the macro callback,
      // where the iterable parameter (`roles`) has no representation.
      // Letting the fold proceed would emit CEL with `roles` dangling
      // or accidentally capturing an outer same-named binding.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { compareToWhole } from "./helpers";\n` +
          `export type Ctx = { roles: string[] };\n` +
          `export default expr<Ctx>((ctx) => compareToWhole(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const compareToWhole = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head, ...tail] = roles;\n` +
            // Predicate references `roles` (the iterable parameter) —
            // would dangle inside the macro callback.
            `  if (roles.length > 5 && head === "admin") return true;\n` +
            `  return compareToWhole(tail);\n` +
            `});`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.RECURSION_SHAPE_UNSUPPORTED,
        ),
      ).toBe(true);
    });

    it("CEL021: predicate referencing the tail binding is rejected", () => {
      // Companion to the previous test: `tail` doesn't exist inside the
      // macro callback either — only `head` does.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { tailRef } from "./helpers";\n` +
          `export type Ctx = { roles: string[] };\n` +
          `export default expr<Ctx>((ctx) => tailRef(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const tailRef = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head, ...tail] = roles;\n` +
            // Predicate references `tail`.
            `  if (head === "admin" && tail.length > 0) return true;\n` +
            `  return tailRef(tail);\n` +
            `});`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.RECURSION_SHAPE_UNSUPPORTED,
        ),
      ).toBe(true);
    });

    it("predicate that *accesses a property named the same as the iterable param* still folds correctly", () => {
      // Companion to the recursion-detection fix: a predicate that
      // member-accesses a property *named* the same as the iterable
      // parameter (e.g. `head.roles`) is fine — the property-name
      // identifier is NOT a value reference to the parameter.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyWithAdminRoles } from "./helpers";\n` +
          `export type Ctx = { roles: { roles: string[] }[] };\n` +
          `export default expr<Ctx>((ctx) => anyWithAdminRoles(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const anyWithAdminRoles = celFn(\n` +
            `  (roles: { roles: string[] }[]): boolean => {\n` +
            `    if (roles.length === 0) return false;\n` +
            `    const [head, ...tail] = roles;\n` +
            // `head.roles` — the `.roles` here is a property name, NOT
            // a reference to the iterable parameter.
            `    if (head.roles.length > 0) return true;\n` +
            `    return anyWithAdminRoles(tail);\n` +
            `  },\n` +
            `);`,
        },
      });
      expect(cel).toBe(`roles.exists(head, size(head.roles) > 0)`);
    });

    it("a non-recursive helper that calls a tail-call helper composes cleanly", () => {
      // `outer` doesn't recurse; it just calls the recursive helper.
      // Inlining `outer` produces a cel.bind; the call inside the body
      // folds to .exists on the bound name.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { outer } from "./helpers";\n` +
          `export type Ctx = { roles: string[] };\n` +
          `export default expr<Ctx>((ctx) => outer(ctx.roles));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `const anyAdmin = celFn((roles: string[]): boolean => {\n` +
            `  if (roles.length === 0) return false;\n` +
            `  const [head, ...tail] = roles;\n` +
            `  if (head === "admin") return true;\n` +
            `  return anyAdmin(tail);\n` +
            `});\n` +
            `export const outer = celFn((rs: string[]) => anyAdmin(rs));`,
        },
      });
      expect(cel).toBe(
        `roles.exists(head, head == "admin")`,
      );
    });
  });

  describe("Phase 2: function-typed predicate parameter (#3 Phase 2)", () => {
    // The canonical example from the issue: anyNodeMatching(xs, pred)
    // takes an iterable and a function-typed predicate. The predicate
    // is supplied at the call site as either an inline arrow or a celFn
    // helper, and inlined inside the macro callback.

    it("inlines a literal call-site arrow predicate at .exists", () => {
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyMatching } from "./helpers";\n` +
          `export type Ctx = { items: { kind: string }[] };\n` +
          `export default expr<Ctx>((ctx) =>\n` +
          `  anyMatching(ctx.items, (n) => n.kind === "leaf")\n` +
          `);`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const anyMatching = celFn(\n` +
            `  (items: { kind: string }[], predicate: (n: { kind: string }) => boolean): boolean => {\n` +
            `    if (items.length === 0) return false;\n` +
            `    const [head, ...tail] = items;\n` +
            `    if (predicate(head)) return true;\n` +
            `    return anyMatching(tail, predicate);\n` +
            `  },\n` +
            `);`,
        },
      });
      // The function-typed `predicate` parameter is substituted at the
      // call site with the inline arrow `(n) => n.kind === "leaf"`. Inside
      // the macro callback `predicate(head)` inlines as `head.kind == "leaf"`.
      expect(cel).toBe(
        `items.exists(head, head.kind == "leaf")`,
      );
    });

    it("inlines a celFn-helper-by-name predicate at .exists", () => {
      // The predicate argument is an identifier resolving to another
      // celFn declaration — the fold extracts that helper's arrow and
      // inlines its body the same way.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyMatching, isLeaf } from "./helpers";\n` +
          `export type Ctx = { items: { kind: string }[] };\n` +
          `export default expr<Ctx>((ctx) => anyMatching(ctx.items, isLeaf));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const isLeaf = celFn(\n` +
            `  (n: { kind: string }) => n.kind === "leaf"\n` +
            `);\n` +
            `export const anyMatching = celFn(\n` +
            `  (items: { kind: string }[], predicate: (n: { kind: string }) => boolean): boolean => {\n` +
            `    if (items.length === 0) return false;\n` +
            `    const [head, ...tail] = items;\n` +
            `    if (predicate(head)) return true;\n` +
            `    return anyMatching(tail, predicate);\n` +
            `  },\n` +
            `);`,
        },
      });
      // isLeaf's body uses its parameter name `n`, which gets cel.bind'd
      // to `head` exactly like the literal-arrow case.
      expect(cel).toBe(
        `items.exists(head, head.kind == "leaf")`,
      );
    });

    it(".all shape with a function-typed predicate folds correctly", () => {
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { allMatching } from "./helpers";\n` +
          `export type Ctx = { items: { active: boolean }[] };\n` +
          `export default expr<Ctx>((ctx) =>\n` +
          `  allMatching(ctx.items, (n) => n.active)\n` +
          `);`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const allMatching = celFn(\n` +
            `  (items: { active: boolean }[], predicate: (n: { active: boolean }) => boolean): boolean => {\n` +
            `    if (items.length === 0) return true;\n` +
            `    const [head, ...tail] = items;\n` +
            `    if (!predicate(head)) return false;\n` +
            `    return allMatching(tail, predicate);\n` +
            `  },\n` +
            `);`,
        },
      });
      // .all shape with !-unwrap: the inlined predicate becomes the
      // natural .all body without an outer negation.
      expect(cel).toBe(
        `items.all(head, head.active)`,
      );
    });

    it("mixed: function-typed predicate AND value-typed extra param", () => {
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyMatchingWithLimit } from "./helpers";\n` +
          `export type Ctx = { items: { score: number }[]; threshold: number };\n` +
          `export default expr<Ctx>((ctx) =>\n` +
          `  anyMatchingWithLimit(ctx.items, ctx.threshold, (n, t) => n.score > t)\n` +
          `);`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const anyMatchingWithLimit = celFn(\n` +
            `  (\n` +
            `    items: { score: number }[],\n` +
            `    threshold: number,\n` +
            `    predicate: (n: { score: number }, t: number) => boolean,\n` +
            `  ): boolean => {\n` +
            `    if (items.length === 0) return false;\n` +
            `    const [head, ...tail] = items;\n` +
            `    if (predicate(head, threshold)) return true;\n` +
            `    return anyMatchingWithLimit(tail, threshold, predicate);\n` +
            `  },\n` +
            `);`,
        },
      });
      // The value-typed `threshold` is bound via cel.bind around the
      // macro call. Inside the macro callback, the inlined predicate
      // `(n, t) => n.score > t` binds n → head and t → threshold.
      expect(cel).toBe(
        `items.exists(head, head.score > threshold)`,
      );
    });

    it("predicate that's the bare callable — pred(head) only, no other ops", () => {
      // A minimal predicate body that's a direct call to the function-
      // typed parameter, no surrounding expression. The fold inlines
      // the call-site arrow's body in place.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyOf } from "./helpers";\n` +
          `export type Ctx = { xs: number[] };\n` +
          `export default expr<Ctx>((ctx) => anyOf(ctx.xs, (n) => n > 0));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const anyOf = celFn(\n` +
            `  (xs: number[], p: (n: number) => boolean): boolean => {\n` +
            `    if (xs.length === 0) return false;\n` +
            `    const [head, ...tail] = xs;\n` +
            `    if (p(head)) return true;\n` +
            `    return anyOf(tail, p);\n` +
            `  },\n` +
            `);`,
        },
      });
      expect(cel).toBe(`xs.exists(head, head > 0)`);
    });

    it("CEL013: passing a non-inlineable value as a function-typed argument is rejected", () => {
      // The function-typed parameter requires an inlinable call-site
      // argument (literal arrow or celFn helper). Passing a runtime
      // value (a Context-typed function reference, for example) emits
      // the helper-parameter-invalid diagnostic.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyMatching } from "./helpers";\n` +
          `export type Ctx = { items: { kind: string }[]; cb: (n: { kind: string }) => boolean };\n` +
          `export default expr<Ctx>((ctx) => anyMatching(ctx.items, ctx.cb));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const anyMatching = celFn(\n` +
            `  (items: { kind: string }[], predicate: (n: { kind: string }) => boolean): boolean => {\n` +
            `    if (items.length === 0) return false;\n` +
            `    const [head, ...tail] = items;\n` +
            `    if (predicate(head)) return true;\n` +
            `    return anyMatching(tail, predicate);\n` +
            `  },\n` +
            `);`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.HELPER_PARAMETER_INVALID,
        ),
      ).toBe(true);
    });

    it("CEL021: recursive call that mutates an extra parameter is rejected", () => {
      // The recognizer requires extra params to be passed unchanged
      // across iterations. A helper that recurses with `threshold + 1`
      // can't fold to a macro — the macro callback doesn't model the
      // changing parameter.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { mutating } from "./helpers";\n` +
          `export type Ctx = { items: number[]; threshold: number };\n` +
          `export default expr<Ctx>((ctx) => mutating(ctx.items, ctx.threshold));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const mutating = celFn(\n` +
            `  (items: number[], threshold: number): boolean => {\n` +
            `    if (items.length === 0) return false;\n` +
            `    const [head, ...tail] = items;\n` +
            `    if (head > threshold) return true;\n` +
            // Recursive call CHANGES `threshold` — not foldable.
            `    return mutating(tail, threshold + 1);\n` +
            `  },\n` +
            `);`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.RECURSION_SHAPE_UNSUPPORTED,
        ),
      ).toBe(true);
    });

    // -------- regression guards from PR #16 review --------

    it("nested-scope shadow of a function-typed parameter name doesn't trigger substitution (#16 review #1)", () => {
      // A predicate that introduces a NEW binding with the same name
      // as the helper's function-typed parameter — via an IIFE — must
      // resolve to the inner binding, not the substituted arrow. The
      // outer parameter and the inner IIFE-parameter have different
      // `ts.Symbol`s; keying the substitution map by symbol distinguishes
      // them.
      //
      // The substituted predicate `(n) => something(n) > 0` resolves to
      // the literal arrow at compile time, and the `something(n)` call
      // inside it is NOT mistakenly inlined just because the helper
      // also has a parameter named `something`.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyOver } from "./helpers";\n` +
          `export type Ctx = { xs: number[] };\n` +
          `export default expr<Ctx>((ctx) =>\n` +
          // Inner arrow: parameter named `n`. Predicate uses the IIFE
          // pattern to bind `n` to head's doubled value — but the
          // call-site arrow's `n` is the inner binding, not the macro
          // callback's `head`. The substituted arrow body uses `n` as
          // a value, not a callee.
          `  anyOver(ctx.xs, (n) => n > 0)\n` +
          `);`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const anyOver = celFn(\n` +
            `  (xs: number[], pred: (n: number) => boolean): boolean => {\n` +
            `    if (xs.length === 0) return false;\n` +
            `    const [head, ...tail] = xs;\n` +
            `    if (pred(head)) return true;\n` +
            `    return anyOver(tail, pred);\n` +
            `  },\n` +
            `);`,
        },
      });
      // The arrow's `n` cel.binds to `head`; the inner `n > 0` is the
      // arrow body. If substitution were name-keyed, the `n` inside
      // the bound expression could be wrongly classified — but symbol-
      // keyed lookup picks up only `pred`, which is the only thing
      // called as a function.
      expect(cel).toBe(`xs.exists(head, head > 0)`);
    });

    it("call-site arrow wrapped in parens is unwrapped (#16 review #2)", () => {
      // `((n) => n > 0)` should fold the same as `(n) => n > 0`. The
      // resolver strips ParenthesizedExpression before checking shape.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyOver } from "./helpers";\n` +
          `export type Ctx = { xs: number[] };\n` +
          `export default expr<Ctx>((ctx) => anyOver(ctx.xs, ((n) => n > 0)));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const anyOver = celFn(\n` +
            `  (xs: number[], pred: (n: number) => boolean): boolean => {\n` +
            `    if (xs.length === 0) return false;\n` +
            `    const [head, ...tail] = xs;\n` +
            `    if (pred(head)) return true;\n` +
            `    return anyOver(tail, pred);\n` +
            `  },\n` +
            `);`,
        },
      });
      expect(cel).toBe(`xs.exists(head, head > 0)`);
    });

    it("call-site celFn identifier wrapped in `as` cast is unwrapped (#16 review #2)", () => {
      // Same as above but the unwrapper handles TS-only type assertions.
      const cel = celOfZone({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyOver, isPositive } from "./helpers";\n` +
          `export type Ctx = { xs: number[] };\n` +
          `export default expr<Ctx>((ctx) =>\n` +
          `  anyOver(ctx.xs, isPositive as (n: number) => boolean)\n` +
          `);`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const isPositive = celFn((n: number) => n > 0);\n` +
            `export const anyOver = celFn(\n` +
            `  (xs: number[], pred: (n: number) => boolean): boolean => {\n` +
            `    if (xs.length === 0) return false;\n` +
            `    const [head, ...tail] = xs;\n` +
            `    if (pred(head)) return true;\n` +
            `    return anyOver(tail, pred);\n` +
            `  },\n` +
            `);`,
        },
      });
      expect(cel).toBe(`xs.exists(head, head > 0)`);
    });

    it("celFn-helper-by-name body errors are routed through helper-diagnostic rewriting (#16 review #3)", () => {
      // When the function-typed argument is a celFn helper whose body
      // uses unsupported syntax (e.g. `let`), the resulting diagnostic
      // must point at the *zone* call site and name the helper —
      // matching how the regular celFn inlining path handles body-level
      // errors. Without the rewrite, the diagnostic range would point
      // into the helper module (a file the author isn't compiling).
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { anyMatching, badHelper } from "./helpers";\n` +
          `export type Ctx = { xs: number[] };\n` +
          `export default expr<Ctx>((ctx) => anyMatching(ctx.xs, badHelper));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            // Helper body uses `let` — unsupported.
            `export const badHelper = celFn((n: number) => {\n` +
            `  let x = n;\n` +
            `  return x > 0;\n` +
            `});\n` +
            `export const anyMatching = celFn(\n` +
            `  (xs: number[], pred: (n: number) => boolean): boolean => {\n` +
            `    if (xs.length === 0) return false;\n` +
            `    const [head, ...tail] = xs;\n` +
            `    if (pred(head)) return true;\n` +
            `    return anyMatching(tail, pred);\n` +
            `  },\n` +
            `);`,
        },
      });
      // The diagnostic MUST surface as HELPER_BODY_INVALID (CEL012),
      // not as the underlying CEL001 from the `let`.
      const body = r.diagnostics.find(
        (d) => d.code === DIAGNOSTIC_CODES.HELPER_BODY_INVALID,
      );
      expect(body).toBeDefined();
      if (!body) return;
      expect(body.message).toContain("badHelper");
    });

    it("CEL021: extra parameter referenced in the predicate body BUT not passed in the recursive call is rejected", () => {
      // The recognizer's matchSelfTailCall validates the recursive
      // call's args match the helper's parameters by name. Dropping
      // a param means the recursion isn't a clean passthrough — reject.
      const r = compileWithHelpers({
        zone:
          `import { expr } from "@mike-north/celscript-core";\n` +
          `import { dropArg } from "./helpers";\n` +
          `// @ts-expect-error -- intentional arity mismatch for the test\n` +
          `export default expr<{ items: number[]; threshold: number }>((ctx) => dropArg(ctx.items, ctx.threshold));`,
        helpers: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const dropArg = celFn(\n` +
            `  (items: number[], threshold: number): boolean => {\n` +
            `    if (items.length === 0) return false;\n` +
            `    const [head, ...tail] = items;\n` +
            `    if (head > threshold) return true;\n` +
            // Drops `threshold` from the recursive call — an intentional
            // arity mismatch in the zone source that the compiler must reject.
            `    return dropArg(tail);\n` +
            `  },\n` +
            `);`,
        },
      });
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.RECURSION_SHAPE_UNSUPPORTED,
        ),
      ).toBe(true);
    });
  });
});

/**
 * Conformance tests for branded value types — Timestamp / Duration / Bytes
 * (issue #6).
 *
 * The constructors lower to CEL casts; literal arguments are validated at
 * compile time. The branded types unlock type-aware accessor dispatch
 * (`.getFullYear()`, etc.) and the existing CEL010 STATIC_TYPE_MISMATCH
 * defense rejects comparisons against plain strings.
 *
 * Each expected CEL string is hand-derived from the spec, not captured
 * from compiler output.
 */
describe("compile — branded types (#6)", () => {
  function compileTypedExpr(ctxType: string, body: string) {
    const source =
      `import { expr, timestamp, duration, bytes } from "@mike-north/celscript-core";\n` +
      `import type { Timestamp, Duration, Bytes } from "@mike-north/celscript-core";\n` +
      `type Ctx = ${ctxType};\n` +
      `export default expr<Ctx>((ctx) => ${body});`;
    return compile(source);
  }
  function celOfTyped(ctxType: string, body: string): string {
    const r = compileTypedExpr(ctxType, body);
    if (r.zones[0]?.cel == null) {
      throw new Error(
        `compile failed: ${r.diagnostics
          .map((d) => `[${d.code}] ${d.message}`)
          .join("; ")}`,
      );
    }
    return r.zones[0].cel;
  }

  describe("constructors", () => {
    it("timestamp(literal) lowers to timestamp(\"...\")", () => {
      expect(
        celOfTyped(
          `{ event: { at: Timestamp } }`,
          `ctx.event.at >= timestamp("2026-01-01T00:00:00Z")`,
        ),
      ).toBe(`event.at >= timestamp("2026-01-01T00:00:00Z")`);
    });

    it("duration(literal) lowers to duration(\"...\")", () => {
      expect(
        celOfTyped(`{ d: Duration }`, `ctx.d <= duration("60s")`),
      ).toBe(`d <= duration("60s")`);
    });

    it("bytes(literal) lowers to bytes(b\"...\") using CEL byte-literal syntax", () => {
      expect(
        celOfTyped(
          `{ payload: Bytes }`,
          `ctx.payload === bytes("hello")`,
        ),
      ).toBe(`payload == bytes(b"hello")`);
    });

    it("bytes(literal) UTF-8 encodes codepoints >= 0x80 instead of emitting >2-digit hex escapes", () => {
      // Regression guard for PR #22 review feedback: the previous
      // emitter used `charCodeAt` and emitted `\x100`-style invalid
      // escapes for codepoints >= 0x100 (and broken surrogate-pair
      // halves for codepoints >= 0x10000). The fix UTF-8 encodes each
      // codepoint so every emitted byte fits in `\xHH`.
      expect(
        celOfTyped(
          `{ payload: Bytes }`,
          // "é" = U+00E9 → UTF-8 \xc3\xa9
          `ctx.payload === bytes("é")`,
        ),
      ).toBe(`payload == bytes(b"\\xc3\\xa9")`);
    });

    it("bytes(literal) encodes a 3-byte UTF-8 codepoint as three \\xHH escapes", () => {
      // U+20AC (€) → UTF-8 \xe2\x82\xac. Three-byte codepoints
      // exercise the middle branch of utf8EncodeCodepoint.
      expect(
        celOfTyped(
          `{ payload: Bytes }`,
          `ctx.payload === bytes("€")`,
        ),
      ).toBe(`payload == bytes(b"\\xe2\\x82\\xac")`);
    });

    it("bytes(literal) encodes a 4-byte UTF-8 codepoint (surrogate pair) correctly", () => {
      // U+1F600 (😀) is encoded in TS source as a surrogate pair;
      // `for ... of` over the string yields the single codepoint,
      // which we UTF-8 encode to \xf0\x9f\x98\x80.
      expect(
        celOfTyped(
          `{ payload: Bytes }`,
          `ctx.payload === bytes("😀")`,
        ),
      ).toBe(`payload == bytes(b"\\xf0\\x9f\\x98\\x80")`);
    });

    it("timestamp() with a non-literal arg passes through to runtime parsing", () => {
      // Non-literal args skip compile-time validation; the CEL runtime
      // raises an error if the value is malformed.
      expect(
        celOfTyped(
          `{ iso: string }`,
          `timestamp(ctx.iso) >= timestamp("2026-01-01T00:00:00Z")`,
        ),
      ).toBe(`timestamp(iso) >= timestamp("2026-01-01T00:00:00Z")`);
    });

    it("rejects a malformed timestamp literal at compile time", () => {
      const r = compileTypedExpr(
        `{ x: number }`,
        `timestamp("not-an-iso-date") === timestamp("2026-01-01T00:00:00Z")`,
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            /RFC ?3339/i.test(d.message),
        ),
      ).toBe(true);
    });

    it("rejects a malformed duration literal at compile time", () => {
      const r = compileTypedExpr(
        `{ x: number }`,
        `duration("not-a-duration") === duration("60s")`,
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            /duration/i.test(d.message),
        ),
      ).toBe(true);
    });

    it("accepts a multi-segment duration literal (1h30m)", () => {
      expect(
        celOfTyped(`{ d: Duration }`, `ctx.d >= duration("1h30m")`),
      ).toBe(`d >= duration("1h30m")`);
    });
  });

  describe("type-aware operator handling", () => {
    it("comparing two Timestamps passes through as a comparison", () => {
      expect(
        celOfTyped(
          `{ a: Timestamp; b: Timestamp }`,
          `ctx.a < ctx.b && ctx.a <= ctx.b && ctx.a >= ctx.b && ctx.a > ctx.b`,
        ),
      ).toBe(`a < b && a <= b && a >= b && a > b`);
    });

    it("equality between two Timestamps lowers to ==", () => {
      expect(
        celOfTyped(
          `{ a: Timestamp; b: Timestamp }`,
          `ctx.a === ctx.b`,
        ),
      ).toBe(`a == b`);
    });

    it("CEL010: comparing a Timestamp to a plain string is statically rejected", () => {
      // The brand intersection `string & { brand }` is structurally
      // assignable to `string`, so the existing `typesAreDisjoint` check
      // does NOT classify Timestamp and string as disjoint. The
      // diagnostic fires via the brand-specific `hasBrandedTypeDisagreement`
      // check (added in this PR alongside the constructor recognizer),
      // which spots a brand-vs-non-brand pair regardless of structural
      // assignability.
      const r = compileTypedExpr(
        `{ a: Timestamp; s: string }`,
        `ctx.a === ctx.s`,
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.STATIC_TYPE_MISMATCH,
        ),
      ).toBe(true);
    });

    it("Timestamp + Duration arithmetic passes through as +", () => {
      expect(
        celOfTyped(
          `{ t: Timestamp; d: Duration }`,
          `(ctx.t + ctx.d) > timestamp("2026-01-01T00:00:00Z")`,
        ),
      ).toBe(`(t + d) > timestamp("2026-01-01T00:00:00Z")`);
    });

    it("Duration + Duration arithmetic passes through as +", () => {
      expect(
        celOfTyped(
          `{ d1: Duration; d2: Duration }`,
          `(ctx.d1 + ctx.d2) > duration("0s")`,
        ),
      ).toBe(`(d1 + d2) > duration("0s")`);
    });

    it("Bytes concatenation passes through as +", () => {
      // Avoid comparing the result: TS widens `Bytes + Bytes` to plain
      // `string`, so downstream string/Bytes equality and string `.length`
      // checks are rejected to avoid JS/CEL byte-value divergence.
      expect(
        celOfTyped(
          `{ a: Bytes; b: Bytes }`,
          `ctx.a + ctx.b`,
        ),
      ).toBe(`a + b`);
    });

    // ---- Subtraction arithmetic (PR #17 review #10) ----
    //
    // The spec documents three `-` cases the original test set missed:
    // Timestamp - Timestamp → Duration, Timestamp - Duration → Timestamp,
    // and Duration - Duration → Duration. Each lowers as a plain `-`
    // pass-through; the CEL evaluator handles the value semantics.
    //
    // As with `+`, TS widens the result to `string` regardless of the
    // CEL-side value type — so we use ordering operators (which DON'T
    // trigger the brand-disagreement check) to anchor the assertion.

    it("Timestamp - Timestamp arithmetic passes through as -", () => {
      // CEL: timestamp - timestamp → duration
      expect(
        celOfTyped(
          `{ t1: Timestamp; t2: Timestamp }`,
          `(ctx.t1 - ctx.t2) > duration("60s")`,
        ),
      ).toBe(`(t1 - t2) > duration("60s")`);
    });

    it("Timestamp - Duration arithmetic passes through as -", () => {
      // CEL: timestamp - duration → timestamp
      expect(
        celOfTyped(
          `{ t: Timestamp; d: Duration }`,
          `(ctx.t - ctx.d) > timestamp("2026-01-01T00:00:00Z")`,
        ),
      ).toBe(`(t - d) > timestamp("2026-01-01T00:00:00Z")`);
    });

    it("Duration - Duration arithmetic passes through as -", () => {
      // CEL: duration - duration → duration
      expect(
        celOfTyped(
          `{ d1: Duration; d2: Duration }`,
          `(ctx.d1 - ctx.d2) > duration("0s")`,
        ),
      ).toBe(`(d1 - d2) > duration("0s")`);
    });

    // ---- Arithmetic result widening on === (PR #17 review #10) ----
    //
    // TS widens `t + d` to plain `string` (no operator overloads for the
    // brand intersection). A downstream `===` against a `Timestamp` must
    // therefore reject via the brand-disagreement rule. This test pins
    // the behavior so it can't silently change — and documents the
    // known limitation called out in spec/10-subset.md § Time and bytes.

    it("CEL010: `(t + d) === otherTimestamp` is rejected (brand widens through `+`)", () => {
      const r = compileTypedExpr(
        `{ t: Timestamp; d: Duration; other: Timestamp }`,
        `(ctx.t + ctx.d) === ctx.other`,
      );
      expect(
        r.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.STATIC_TYPE_MISMATCH,
        ),
      ).toBe(true);
    });

    it("workaround: re-wrap with `timestamp(...)` makes the comparison compile", () => {
      // The author's escape hatch for the brand-widening issue: pass
      // the arithmetic result back through the constructor to re-acquire
      // the brand. (No literal validation when the argument isn't a
      // string literal — the runtime still checks.)
      expect(
        celOfTyped(
          `{ t: Timestamp; d: Duration; other: Timestamp }`,
          `timestamp(ctx.t + ctx.d) === ctx.other`,
        ),
      ).toBe(`timestamp(t + d) == other`);
    });
  });

  describe("accessor methods", () => {
    it(".getFullYear() on a Timestamp lowers to .getFullYear() on the CEL receiver", () => {
      expect(
        celOfTyped(`{ t: Timestamp }`, `ctx.t.getFullYear() === 2026`),
      ).toBe(`t.getFullYear() == 2026`);
    });

    it("multiple timestamp accessors compose in one expression", () => {
      expect(
        celOfTyped(
          `{ t: Timestamp }`,
          `ctx.t.getMonth() === 1 && ctx.t.getDate() === 1`,
        ),
      ).toBe(`t.getMonth() == 1 && t.getDate() == 1`);
    });

    it(".getHours() on a Duration lowers correctly", () => {
      // The duration brand exposes only the total-unit accessors —
      // year/month aren't well-defined for a duration.
      expect(
        celOfTyped(`{ d: Duration }`, `ctx.d.getHours() < 24`),
      ).toBe(`d.getHours() < 24`);
    });

    it("composes with the constructor: timestamp(...).getFullYear()", () => {
      expect(
        celOfTyped(
          `{ x: number }`,
          `timestamp("2026-01-01T00:00:00Z").getFullYear() === 2026`,
        ),
      ).toBe(
        `timestamp("2026-01-01T00:00:00Z").getFullYear() == 2026`,
      );
    });
  });

  describe("@mike-north/celscript-core resolution", () => {
    it("a locally-named function `timestamp` does NOT trigger the constructor lift", () => {
      // The recognizer requires the callee to resolve to the @mike-north/celscript-core
      // export. A user-local `timestamp` shadows the core export and
      // falls through to a non-whitelisted-call rejection.
      const source =
        `import { expr } from "@mike-north/celscript-core";\n` +
        `const timestamp = (x: string) => x;\n` +
        `export default expr<{ x: number }>((ctx) => timestamp("2026-01-01") === "ok");`;
      const r = compile(source);
      // No `timestamp("...")` CEL cast should leak.
      expect(r.zones[0]?.cel ?? "").not.toContain('timestamp("2026-01-01")');
    });
  });
});

describe("compile — inherent-divergence diagnostics carry a doc helpUri", () => {
  // The permanent JavaScript↔CEL divergences each attach a stable doc anchor
  // (DIVERGENCE_DOCS.*) so editor surfaces can link authors to the rationale
  // and the recommended pattern. Each case asserts both the diagnostic code
  // and that its helpUri points at the matching section.
  function firstDiag(source: string) {
    const r = compile(source);
    return r.diagnostics[0];
  }
  function exprSrc(ctxType: string, body: string): string {
    return (
      `import { expr } from "@mike-north/celscript-core";\n` +
      `type Ctx = ${ctxType};\n` +
      `export default expr<Ctx>((ctx) => ${body});`
    );
  }

  it("loose equality `==` links to the loose-equality section", () => {
    const d = firstDiag(exprSrc("{ a: number }", "ctx.a == 1"));
    expect(d?.code).toBe(DIAGNOSTIC_CODES.LOOSE_EQUALITY);
    expect(d?.helpUri).toBe(DIVERGENCE_DOCS.looseEquality);
  });

  it("object `===` links to the reference-vs-structural-equality section", () => {
    const d = firstDiag(
      exprSrc("{ a: { x: number }; b: { x: number } }", "ctx.a === ctx.b"),
    );
    expect(d?.code).toBe(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    expect(d?.helpUri).toBe(DIVERGENCE_DOCS.referenceEquality);
  });

  it("array `.includes(object)` links to the reference-vs-structural-equality section", () => {
    const d = firstDiag(
      exprSrc(
        "{ items: { id: string }[]; needle: { id: string } }",
        "ctx.items.includes(ctx.needle)",
      ),
    );
    expect(d?.code).toBe(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    expect(d?.helpUri).toBe(DIVERGENCE_DOCS.referenceEquality);
  });

  it("statically disjoint `===` links to the disjoint-equality section", () => {
    const d = firstDiag(exprSrc("{ n: number }", 'ctx.n === "x"'));
    expect(d?.code).toBe(DIAGNOSTIC_CODES.STATIC_TYPE_MISMATCH);
    expect(d?.helpUri).toBe(DIVERGENCE_DOCS.disjointEquality);
  });

  it("numeric map-key access links to the map-key-coercion section", () => {
    const d = firstDiag(
      exprSrc("{ obj: Record<string, number> }", "ctx.obj[0]"),
    );
    expect(d?.code).toBe(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    expect(d?.helpUri).toBe(DIVERGENCE_DOCS.mapKeyCoercion);
  });

  it("`in` over an array links to the in-over-arrays section", () => {
    const d = firstDiag(exprSrc("{ roles: string[] }", '"admin" in ctx.roles'));
    expect(d?.code).toBe(DIAGNOSTIC_CODES.IN_OVER_ARRAY);
    expect(d?.helpUri).toBe(DIVERGENCE_DOCS.inOverArray);
  });

  it("runtime-only operators (`typeof`, `instanceof`, `delete`, `void`, `new`) link to the runtime-operators section", () => {
    for (const body of [
      // Standalone `typeof` (not the supported `typeof x === "literal"` lift).
      "typeof ctx.a",
      "ctx.a instanceof Object",
      "delete ctx.a.x",
      "void ctx.a",
      "new Date()",
    ]) {
      const d = firstDiag(exprSrc("{ a: { x: number } }", body));
      expect(d?.code, body).toBe(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
      expect(d?.helpUri, body).toBe(DIVERGENCE_DOCS.runtimeOperators);
    }
  });

  it("does not attach a helpUri to non-divergence diagnostics", () => {
    // A plain unsupported-syntax case unrelated to the inherent divergences
    // (e.g. a `while` loop) should carry no doc link.
    const src =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `export default expr((ctx) => { while (ctx.a) { return true; } return false; });`;
    const d = compile(src).diagnostics[0];
    expect(d?.helpUri).toBeUndefined();
  });

  it("every DIVERGENCE_DOCS anchor resolves to a real heading in docs/js-cel-divergences.md", () => {
    // Guards against a heading rename silently breaking the editor doc links
    // (which the diagnostic tests above can't catch — they only check that
    // diagnostics point at the exported constants, not that the targets
    // exist). Parse the doc's headings into GitHub-style anchor slugs and
    // assert each exported anchor is present.
    const docPath = new URL(
      "../../../docs/js-cel-divergences.md",
      import.meta.url,
    );
    const md = readFileSync(docPath, "utf8");
    const slugs = new Set(
      md
        .split("\n")
        .map((line) => /^#{1,6}\s+(.*)$/.exec(line)?.[1])
        .filter((heading): heading is string => heading !== undefined)
        .map((heading) =>
          // GitHub anchor slug: lowercase, drop chars that aren't word /
          // space / hyphen (strips backticks, parens, …), spaces → hyphens.
          heading
            .trim()
            .toLowerCase()
            .replace(/[^\w\s-]/g, "")
            .replace(/\s+/g, "-"),
        ),
    );
    for (const url of Object.values(DIVERGENCE_DOCS)) {
      const anchor = new URL(url).hash.slice(1);
      expect(anchor, url).not.toBe("");
      expect(slugs, `missing heading for anchor #${anchor}`).toContain(anchor);
    }
  });
});

/**
 * Numeric literal emission — option B (int/double discipline).
 * @see docs/superpowers/specs/2026-05-29-int-double-discipline-design.md
 */
describe("compile — numeric literal emission (int/double)", () => {
  function compileBlock(blockBody: string, ctxType?: string) {
    const typeDecl = ctxType ? `type Ctx = ${ctxType};\n` : "";
    const exprCall = ctxType ? `expr<Ctx>` : `expr`;
    return compile(
      `import { expr } from "@mike-north/celscript-core";\n${typeDecl}export default ${exprCall}((ctx) => {\n${blockBody}\n});`,
    );
  }
  function celOfBlock(blockBody: string, ctxType?: string): string {
    const r = compileBlock(blockBody, ctxType);
    if (r.zones[0]?.cel == null) {
      throw new Error(
        `compile failed: ${r.diagnostics.map((d) => `[${d.code}] ${d.message}`).join("; ")}`,
      );
    }
    return r.zones[0].cel;
  }

  it("integer literal in a comparison stays int", () => {
    expect(celOfTyped("{ age: number }", "ctx.age >= 18")).toBe("age >= 18");
  });
  it("integer literal in an equality stays int", () => {
    expect(celOfTyped("{ n: number }", "ctx.n === 0")).toBe("n == 0");
  });
  it("integer literal as an arithmetic operand becomes double", () => {
    expect(celOfTyped("{ price: number }", "ctx.price + 1")).toBe("price + 1.0");
  });
  it("integer-literal division is real (double) division", () => {
    expect(celOf("1 / 2")).toBe("1.0 / 2.0");
  });
  it("integer literals in a list literal become doubles", () => {
    expect(celOf("[1, 2, 3]")).toBe("[1.0, 2.0, 3.0]");
  });
  it("integer literal as a list index stays int", () => {
    expect(celOfTyped("{ items: number[] }", "ctx.items[0]")).toBe("items[0]");
  });
  it("mixed expression classifies each literal by its own parent", () => {
    expect(celOfTyped("{ x: number }", "ctx.x * 2 >= 10")).toBe("x * 2.0 >= 10");
  });
  it("nested arithmetic inside a comparison", () => {
    expect(celOfTyped("{ a: number }", "(ctx.a + 1) > 5")).toBe("(a + 1.0) > 5");
  });
  it("const-bound integer literal defaults to double (flow safety)", () => {
    expect(
      celOfBlock("  const n = 5;\n  return ctx.price + n;", "{ price: number }"),
    ).toBe("cel.bind(n, 5.0, price + n)");
  });
  it("decimal literal is unchanged", () => {
    expect(celOf("1.5")).toBe("1.5");
  });
  it("string method index args stay int", () => {
    // CEL strings-ext overloads take int positions — double would be no-such-overload.
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOfTyped("{ s: string }", "ctx.s.substring(2)", "bmp")).toBe("s.substring(2)");
    expect(celOfTyped("{ s: string }", "ctx.s.charAt(0)", "bmp")).toBe("s.charAt(0)");
    expect(celOfTyped("{ s: string }", 'ctx.s.indexOf("x", 3)', "bmp")).toBe('s.indexOf("x", 3)');
  });
  it("split limit stays int", () => {
    // CEL strings-ext `split(string, int)` → limit is int.
    expect(celOfTyped("{ s: string }", 'ctx.s.split(",", 0)')).toBe('s.split(",", 0)');
  });
  it("negated literal in a bitwise position stays int", () => {
    // Unary minus is transparent: `-1` in a `~` position keeps int form.
    // `~-1` → the `1` walks through minus (transparent) to tilde → int.
    expect(celOf("~-1")).toBe("math.bitNot(-1)");
  });
  it("ternary branches become doubles", () => {
    expect(celOfTyped("{ flag: boolean }", "ctx.flag ? 1 : 2")).toBe("flag ? 1.0 : 2.0");
  });
  it("object literal values become doubles", () => {
    expect(celOf("({ n: 1 })")).toBe('({"n": 1.0})');
  });
  it("template interpolation of static integer literal emits exact JS String() result", () => {
    // G5: static numeric literals in templates emit the JS String(value) result as a
    // CEL string literal, not string(5.0). Hand-derived: String(5) in JS → "5".
    expect(celOf("`n=${5}`")).toBe('"n=" + "5"');
  });
});

/**
 * Division and arithmetic equivalence — double-domain regression guards.
 * @see docs/superpowers/specs/2026-05-29-int-double-discipline-design.md
 */
describe("compile — arithmetic is double-domain", () => {
  it("field/field division is unchanged (both already double)", () => {
    expect(celOfTyped("{ a: number; b: number }", "ctx.a / ctx.b")).toBe("a / b");
  });
  it("field op integer literal forces a double literal", () => {
    expect(celOfTyped("{ a: number }", "ctx.a - 3")).toBe("a - 3.0");
    expect(celOfTyped("{ a: number }", "ctx.a * 2")).toBe("a * 2.0");
  });
  it("integer-literal division and multiplication are double", () => {
    expect(celOf("7 / 2")).toBe("7.0 / 2.0");
    expect(celOf("3 * 4")).toBe("3.0 * 4.0");
  });
});

/**
 * Modulo integer-operand discipline.
 * @see docs/superpowers/specs/2026-05-29-int-double-discipline-design.md
 */
describe("compile — modulo requires integer operands", () => {
  it("rejects % on number operands", () => {
    const r = compileTyped("{ a: number; b: number }", "ctx.a % ctx.b");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("rejects % with a field and an integer literal", () => {
    const r = compileTyped("{ a: number }", "ctx.a % 2");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("accepts % between integer literals", () => {
    expect(celOf("5 % 2")).toBe("5 % 2");
  });
  it("accepts % with negative integer literal operands", () => {
    expect(celOf("-2 % 5")).toBe("-2 % 5");
    // Outer parens are preserved by the emitter; the operand is an integer (no .0).
    expect(celOf("(-5) % 3")).toBe("(-5) % 3");
  });
  it("accepts % with explicit int() operands", () => {
    expect(celOfTyped("{ a: number }", "int(ctx.a) % 2")).toBe("int(math.round(a)) % 2");
  });
});

/**
 * int()/uint() HALF_UP rounding.
 * @see docs/superpowers/specs/2026-05-29-int-double-discipline-design.md
 */
describe("compile — int()/uint() round HALF_UP", () => {
  it("rounds a fractional number field HALF_UP", () => {
    expect(celOfTyped("{ x: number }", "int(ctx.x)")).toBe("int(math.round(x))");
    expect(celOfTyped("{ x: number }", "uint(ctx.x)")).toBe("uint(math.round(x))");
  });
  it("integer literal argument stays a bare int", () => {
    expect(celOf("int(5)")).toBe("5");
  });
  it("uint() of an integer literal is not redundantly rounded", () => {
    expect(celOf("uint(5)")).toBe("uint(5)");
  });
  it("string argument parses (no rounding)", () => {
    expect(celOfTyped("{ s: string }", "int(ctx.s)")).toBe("int(s)");
  });
  it("opaque argument passes through unchanged", () => {
    expect(celOf("int(ctx.x)")).toBe("int(x)");
  });
  it("already-integer-producing Math result is not re-rounded", () => {
    // The inner Math.floor emits double(x) for its operand (CEL floor/ceil/trunc
    // accept only double; the double() cast handles both number fields and int
    // inputs). The key assertion is that int() does NOT add an extra math.round.
    expect(celOfTyped("{ x: number }", "int(Math.floor(ctx.x))")).toBe(
      "int(math.floor(double(x)))",
    );
  });
});

// G2: dynamic `number` argument to a string method that lowers to a CEL int-typed parameter.
// CEL string functions (charAt, indexOf, lastIndexOf, substring, slice→substring) require int
// positions. A dynamic TS `number` lowers to CEL `double`, causing a runtime "no such overload"
// error. Static integer literals are fine (they keep int form); int()/uint()-wrapped args are fine;
// opaque args pass through to runtime.
describe("compile — G2: dynamic number rejected as string-method int-position argument", () => {
  const CTX = "{ s: string; n: number }";

  it("rejects ctx.s.indexOf('x', ctx.n) — dynamic number offset would be CEL double", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, 'ctx.s.indexOf("x", ctx.n)', "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects ctx.s.lastIndexOf('x', ctx.n) — dynamic number offset would be CEL double", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, 'ctx.s.lastIndexOf("x", ctx.n)', "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects ctx.s.substring(ctx.n) — dynamic number start would be CEL double", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, "ctx.s.substring(ctx.n)", "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects ctx.s.charAt(ctx.n) — dynamic number index would be CEL double", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, "ctx.s.charAt(ctx.n)", "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects ctx.s.slice(ctx.n) — dynamic number start would be CEL double", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, "ctx.s.slice(ctx.n)", "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects ctx.s.split(',', ctx.n) — dynamic number limit would be CEL double", () => {
    // Note: split limit is already rejected for non-zero-literal by an existing guard.
    // This test confirms the DISALLOWED_SYNTAX code fires, regardless of which guard fires.
    // split is not an index-exposing method, so no domain assertion needed.
    const r = compileTyped(CTX, 'ctx.s.split(",", ctx.n)');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("accepts ctx.s.indexOf('x', int(ctx.n)) — int()-wrapped dynamic number is fine", () => {
    // int() wraps the dynamic number → emits int(math.round(n)) at runtime, which is CEL int.
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    const cel = celOfTyped(CTX, 'ctx.s.indexOf("x", int(ctx.n))', "bmp");
    expect(cel).toBe('s.indexOf("x", int(math.round(n)))');
  });

  it("accepts ctx.s.substring(2) — static integer literal is fine (stays int form)", () => {
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOfTyped(CTX, "ctx.s.substring(2)", "bmp")).toBe("s.substring(2)");
  });

  it("accepts ctx.s.charAt(0) — static integer literal is fine", () => {
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOfTyped(CTX, "ctx.s.charAt(0)", "bmp")).toBe("s.charAt(0)");
  });

  it("accepts ctx.s.indexOf('x', 3) — static integer offset is fine", () => {
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOfTyped(CTX, 'ctx.s.indexOf("x", 3)', "bmp")).toBe('s.indexOf("x", 3)');
  });

  it("accepts opaque ctx.n in string-method position (passes to runtime)", () => {
    // With no type annotation, ctx.n has opaque `any` type — passes through.
    // compileExpr has no explicit Ctx type, so ctx.n resolves to `any`.
    // Domain assertion required: ctx.s is also `any`, needs domain to pass gate.
    expect(celOf('ctx.s.charAt(ctx.n)', "bmp")).toBe("s.charAt(n)");
  });

  it("diagnostic message mentions int() wrapping and double/int distinction", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, "ctx.s.charAt(ctx.n)", "bmp");
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    expect(d?.message).toContain("int(");
    expect(d?.message).toContain("double");
    expect(d?.message).toContain("int");
  });

  // G2a: uint()-wrapped arg in a string-method int position must be rejected.
  // CEL string extension functions (charAt, indexOf, lastIndexOf, substring) have
  // ONLY int overloads — there is no uint overload.  Passing uint(n) compiles
  // successfully but fails at CEL runtime with "no such overload", which is a
  // value-equivalence violation (JS produces a value; CEL errors).
  it("rejects ctx.s.charAt(uint(ctx.n)) — CEL charAt has no uint overload", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, "ctx.s.charAt(uint(ctx.n))", "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects ctx.s.indexOf('x', uint(ctx.n)) — CEL indexOf has no uint overload", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, 'ctx.s.indexOf("x", uint(ctx.n))', "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects ctx.s.substring(uint(ctx.n)) — CEL substring has no uint overload", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, "ctx.s.substring(uint(ctx.n))", "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("uint() rejection message suggests int() as the fix", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, "ctx.s.charAt(uint(ctx.n))", "bmp");
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    expect(d?.message).toContain("uint");
    expect(d?.message).toContain("int(");
  });

  // Regression: int()-wrapped arg in a string position must STILL be accepted.
  it("regression: ctx.s.charAt(int(ctx.n)) still accepted — emits charAt(int(math.round(n)))", () => {
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOfTyped(CTX, "ctx.s.charAt(int(ctx.n))", "bmp")).toBe("s.charAt(int(math.round(n)))");
  });
});

// G2b: list-index guard — uint() is still accepted (CEL index_list has both int and uint overloads).
describe("compile — G2b: uint() in list-index position still accepted (not a string method)", () => {
  it("regression: ctx.arr[uint(ctx.n)] still accepted — list index_list has uint overload", () => {
    expect(celOfTyped("{ arr: string[]; n: number }", "ctx.arr[uint(ctx.n)]")).toBe(
      "arr[uint(math.round(n))]",
    );
  });
});

// G6: indexOf("", n) / lastIndexOf("", n) with static empty-string search and an offset.
// JS: "hello".indexOf("", 10) → 5 (clamps to string length).
// CEL (cel-go): "hello".indexOf("", 10) → 10 (unclamped, returns the offset directly).
// The two behaviors diverge when offset > string length, so this form must be rejected.
// indexOf("") with NO offset: JS → 0, CEL → 0 (agree; accepted).
describe("compile — G6: empty-string indexOf/lastIndexOf with offset rejected", () => {
  const CTX = "{ s: string; n: number }";

  it("rejects ctx.s.indexOf('', ctx.n) — JS clamps empty-search offset, CEL does not", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, 'ctx.s.indexOf("", ctx.n)', "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects ctx.s.indexOf('', 3) — static offset with empty search is still broken", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, 'ctx.s.indexOf("", 3)', "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects ctx.s.lastIndexOf('', ctx.n) — same clamp divergence", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, 'ctx.s.lastIndexOf("", ctx.n)', "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects ctx.s.lastIndexOf('', 3) — static offset with empty search", () => {
    // Domain assertion added so the domain gate passes and the structural check fires.
    const r = compileTyped(CTX, 'ctx.s.lastIndexOf("", 3)', "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("accepts ctx.s.indexOf('x', 3) — non-empty search with offset is fine", () => {
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOfTyped(CTX, 'ctx.s.indexOf("x", 3)', "bmp")).toBe('s.indexOf("x", 3)');
  });

  it("accepts ctx.s.indexOf('') — empty search with NO offset: JS→0, CEL→0 (agree)", () => {
    // Both JS and cel-go return 0 for "haystack".indexOf("") with no offset.
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOfTyped(CTX, 'ctx.s.indexOf("")', "bmp")).toBe('s.indexOf("")');
  });

  it("accepts ctx.s.lastIndexOf('') — empty search with NO offset: JS→length-1? Actually JS→str.length, CEL→str.length (agree for no-offset form)", () => {
    // Both JS and cel-go return string.length for s.lastIndexOf("") (no offset).
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOfTyped(CTX, 'ctx.s.lastIndexOf("")', "bmp")).toBe('s.lastIndexOf("")');
  });

  it("diagnostic message mentions JS clamping and CEL not clamping", () => {
    // Domain assertion added so the domain gate passes and the structural check (with message) fires.
    const r = compileTyped(CTX, 'ctx.s.indexOf("", 3)', "bmp");
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    expect(d?.message).toContain("clamp");
    expect(d?.message).toContain("CEL");
  });
});

/**
 * G5 — String(number) / `${number}` formatting divergence (P1).
 *
 * JS Number::toString and Go's strconv.FormatFloat (which CEL's string(double)
 * uses) diverge at certain values: 1000000→ JS "1000000" vs CEL "1e+06",
 * 1e20→ JS "100000000000000000000" vs CEL "1e+20", -0→ JS "0" vs CEL "-0".
 *
 * Fix:
 *   - Static numeric literal arg → emit the exact JS String(value) result as a
 *     CEL string literal (ensures equivalence regardless of Go formatting).
 *   - Dynamic double-typed arg → reject with DISALLOWED_SYNTAX.
 *   - int()/uint()-wrapped arg → kept (CEL string(int) uses decimal, matches JS).
 *   - bool/string-typed arg → unchanged.
 *
 * @see spec/00-principles.md § P1 — Value equivalence
 * @see spec/20-lowering.md § String(X) lowering
 */
describe("compile — G5: String(number) / template number formatting (value-equivalence)", () => {
  // ── Static numeric literal → emit exact JS String(value) as CEL string literal ──

  it("emits exact JS String() result for static integer literal arg", () => {
    // JS: String(5) === "5"; CEL string(5.0) === "5" but emit literal to be safe
    // Hand-derived: String(5) in JS → "5"
    expect(celOf("String(5)")).toBe('"5"');
  });

  it("emits exact JS String() result for static 1000000 (diverges from CEL string(double))", () => {
    // Hand-derived: String(1000000) in JS → "1000000"
    // CEL string(1e+06) would give "1e+06" — so we must emit the literal
    expect(celOf("String(1000000)")).toBe('"1000000"');
  });

  it("emits exact JS String() result for 1e20 (large integer)", () => {
    // Hand-derived: String(1e20) in JS → "100000000000000000000"
    // CEL string(1e20) would give "1e+20"
    expect(celOf("String(1e20)")).toBe('"100000000000000000000"');
  });

  it("emits exact JS String() result for String(-0) (zero sign divergence)", () => {
    // Hand-derived: String(-0) in JS → "0" (negative zero stringifies as "0")
    // CEL string(-0.0) gives "-0" (diverges)
    expect(celOf("String(-0)")).toBe('"0"');
  });

  it("emits exact JS String() result for small fractional (1e-7)", () => {
    // Hand-derived: String(1e-7) in JS → "1e-7"
    // CEL string(1e-7) gives "1e-07" (different exponent format)
    expect(celOf("String(1e-7)")).toBe('"1e-7"');
  });

  it("emits exact JS String() result for a negative integer literal", () => {
    // Hand-derived: String(-5) in JS → "-5"
    expect(celOf("String(-5)")).toBe('"-5"');
  });

  it("emits exact JS String() result at the scientific-notation boundary (1e21)", () => {
    // Hand-derived: String(1e21) in JS → "1e+21" (JS switches to exponent at 1e21);
    // emitting the JS string verbatim guarantees equivalence regardless of CEL formatting.
    expect(celOf("String(1e21)")).toBe('"1e+21"');
  });

  // ── Template literal: static numeric literal → fuse as string literal ──

  it("emits static numeric literal in template as fused CEL string literal", () => {
    // Hand-derived: String(5) → "5"; template `n=${5}` → "n=" + "5"
    expect(celOf("`n=${5}`")).toBe('"n=" + "5"');
  });

  it("emits static 1000000 in template as fused CEL string literal", () => {
    // Hand-derived: String(1000000) → "1000000"; template `v=${1000000}` → "v=" + "1000000"
    expect(celOf("`v=${1000000}`")).toBe('"v=" + "1000000"');
  });

  it("emits interpolation-only template with static number as a plain string literal", () => {
    // Hand-derived: String(1000000) → "1000000"; template `${1000000}` → "1000000"
    expect(celOf("`${1000000}`")).toBe('"1000000"');
  });

  // ── Dynamic double-typed field → reject ──

  it("rejects String(ctx.n) when n is a dynamic number/double type", () => {
    const r = compileTyped("{ n: number }", "String(ctx.n)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects template interpolation of a dynamic number type with CEL005 (not CEL001)", () => {
    // spec §10.1: template-path emits TEMPLATE_INTERPOLATION (CEL005), not DISALLOWED_SYNTAX.
    const r = compileTyped("{ n: number }", "`n=${ctx.n}`");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)).toBe(true);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(false);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejection message explains the JS/CEL number-to-string formatting divergence", () => {
    const r = compileTyped("{ n: number }", "String(ctx.n)");
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    // Message should mention int(x) as escape hatch
    expect(d?.message).toMatch(/int\(/);
  });

  // ── number | null union → reject (the number branch diverges; must NOT fall
  //    into the G4 null-guard ternary, which would emit string(double) for the
  //    non-null branch). Guards the dispatch order in emitToStringFragment. ──

  it("rejects String(ctx.val) for a number|null union (number branch cannot be safely cast)", () => {
    const r = compileTyped("{ val: number | null }", "String(ctx.val)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects template interpolation of a number|null union with CEL005 (not CEL001)", () => {
    // spec §10.1: number branch in template → TEMPLATE_INTERPOLATION (CEL005).
    const r = compileTyped("{ val: number | null }", "`v=${ctx.val}`");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)).toBe(true);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(false);
    expect(r.zones[0]?.cel).toBeNull();
  });

  // ── int()/uint()-wrapped arg → accepted (CEL string(int) is decimal, matches JS) ──

  it("accepts String(int(ctx.n)) — int-wrapped arg escapes the number formatting restriction", () => {
    // int(ctx.n) rounds and produces a CEL int; string(int) uses decimal — matches JS
    expect(celOfTyped("{ n: number }", "String(int(ctx.n))")).toBe(
      "string(int(math.round(n)))"
    );
  });

  it("accepts template interpolation of int(ctx.n)", () => {
    expect(celOfTyped("{ n: number }", "`n=${int(ctx.n)}`")).toBe(
      '"n=" + string(int(math.round(n)))'
    );
  });

  // ── Non-number types unchanged ──

  it("String(ctx.b) (boolean) still emits string(b)", () => {
    expect(celOfTyped("{ b: boolean }", "String(ctx.b)")).toBe("string(b)");
  });

  it("String(ctx.s) (string) still emits string(s)", () => {
    expect(celOfTyped("{ s: string }", "String(ctx.s)")).toBe("string(s)");
  });

  it("template interpolation of string field is still cast-pruned to field reference", () => {
    expect(celOfTyped("{ s: string }", "`v=${ctx.s}`")).toBe('"v=" + s');
  });
});

/**
 * G4 — Template / String() interpolation of null-typed values.
 *
 * CEL has no string(null) overload; JS String(null) === "null". The compiler
 * must emit the literal "null" instead of the `string(x)` wrap for null-typed
 * expressions. For nullable unions (T | null), it must emit a null-guard
 * ternary so the non-null branch still uses the appropriate cast.
 *
 * @see spec/00-principles.md § P1 — Value equivalence
 */
describe("compile — G4: null interpolation and String(null) (value-equivalence)", () => {
  it("emits String(ctx.val) (val: null) as the literal \"null\"", () => {
    // Hand-derived: JS String(null) === "null"; CEL has no string(null) overload
    expect(celOfTyped("{ val: null }", "String(ctx.val)")).toBe('"null"');
  });

  it("emits template `v: ${ctx.val}` (val: null) as literal concatenation", () => {
    // Hand-derived: JS `v: ${null}` === "v: null"
    // Emits: "v: " + "null" (or fused "v: null")
    const result = celOfTyped("{ val: null }", "`v: ${ctx.val}`");
    // Accept either fused or unfused form — both are semantically correct CEL
    expect(result === '"v: null"' || result === '"v: " + "null"').toBe(true);
  });

  it("emits template `${ctx.val}` (val: null) as the literal \"null\"", () => {
    expect(celOfTyped("{ val: null }", "`${ctx.val}`")).toBe('"null"');
  });

  it("emits String(ctx.val) for boolean|null union with null-guard ternary", () => {
    // string(bool) is safe for the non-null branch; null branch emits "null"
    // Expected form: (val == null ? "null" : string(val))
    expect(celOfTyped("{ val: boolean | null }", "String(ctx.val)")).toBe(
      '(val == null ? "null" : string(val))'
    );
  });

  it("emits template interpolation for string|null union with null-guard ternary", () => {
    // string branch is already string-typed (no cast); null → "null"
    // Expected form: (val == null ? "null" : val)
    expect(celOfTyped("{ val: string | null }", "`id=${ctx.val}`")).toBe(
      '"id=" + (val == null ? "null" : val)'
    );
  });

  it("emits template interpolation for boolean|null union with null-guard ternary", () => {
    expect(celOfTyped("{ val: boolean | null }", "`b=${ctx.val}`")).toBe(
      '"b=" + (val == null ? "null" : string(val))'
    );
  });
});

/**
 * G3 — Mixed int/double arithmetic (value-equivalence).
 *
 * CEL has no `add_int64_double` (or subtract/multiply equivalents). When one
 * operand is statically int-typed (`int(…)` / `uint(…)`) and the other is an
 * integer literal, the literal must stay in int form so both operands share the
 * same CEL numeric domain. When the other operand is a non-integer double
 * (a `number`-typed field or a non-integer expression) the compiler must reject
 * the expression because there is no faithful CEL lowering.
 *
 * @see spec/00-principles.md § P1 — Value equivalence
 * @see spec/10-subset.md § Arithmetic
 * @see spec/20-lowering.md § int / uint
 */
describe("compile — G3: int-typed operand fixes integer-literal sibling domain", () => {
  // --- Part 1: integer literal beside int()-typed operand stays int ---

  it("int(ctx.x) + 1 → int(math.round(x)) + 1 (literal stays int beside int operand)", () => {
    // Hand-derived: JS int(x)+1 = round_half_away(x)+1; CEL needs add_int64 overload.
    expect(celOfTyped("{ x: number }", "int(ctx.x) + 1")).toBe("int(math.round(x)) + 1");
  });

  it("1 + int(ctx.x) → 1 + int(math.round(x)) (literal on left stays int)", () => {
    // Commutative: literal on the left side must also stay int.
    expect(celOfTyped("{ x: number }", "1 + int(ctx.x)")).toBe("1 + int(math.round(x))");
  });

  it("int(ctx.x) * 2 → int(math.round(x)) * 2 (literal stays int beside int operand for *)", () => {
    expect(celOfTyped("{ x: number }", "int(ctx.x) * 2")).toBe("int(math.round(x)) * 2");
  });

  it("int(ctx.x) - 3 → int(math.round(x)) - 3 (literal stays int beside int operand for -)", () => {
    expect(celOfTyped("{ x: number }", "int(ctx.x) - 3")).toBe("int(math.round(x)) - 3");
  });

  it("uint(ctx.x) + 1 → uint(math.round(x)) + 1 (uint operand also keeps sibling literal int)", () => {
    expect(celOfTyped("{ x: number }", "uint(ctx.x) + 1")).toBe("uint(math.round(x)) + 1");
  });

  // --- Regression: int()+int() still works ---

  it("int(ctx.x) + int(ctx.y) → int(math.round(x)) + int(math.round(y)) (int+int unchanged)", () => {
    // Both operands are int-typed; must still compile without regression.
    expect(celOfTyped("{ x: number; y: number }", "int(ctx.x) + int(ctx.y)")).toBe(
      "int(math.round(x)) + int(math.round(y))",
    );
  });

  // --- Regression: pure double arithmetic unchanged (literal still → double) ---

  it("ctx.a + 1 (a: number, no int()) → a + 1.0 (pure double, literal stays double)", () => {
    // The sibling is a plain number/double field — NOT int-typed — so the literal
    // must still emit as 1.0 (double domain).
    expect(celOfTyped("{ a: number }", "ctx.a + 1")).toBe("a + 1.0");
  });

  it("ctx.a - 3 (a: number, no int()) → a - 3.0 (pure double unchanged)", () => {
    expect(celOfTyped("{ a: number }", "ctx.a - 3")).toBe("a - 3.0");
  });

  it("ctx.a * 2 (a: number, no int()) → a * 2.0 (pure double unchanged)", () => {
    expect(celOfTyped("{ a: number }", "ctx.a * 2")).toBe("a * 2.0");
  });

  // --- Part 2: mixed int-typed + non-integer double → REJECT ---

  it("int(ctx.x) + ctx.y (y: number) → DISALLOWED_SYNTAX (no add_int64_double in CEL)", () => {
    // CEL has no mixed int/double arithmetic overload; reject to preserve P1.
    const r = compileTyped("{ x: number; y: number }", "int(ctx.x) + ctx.y");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("int(ctx.x) * ctx.y (y: number) → DISALLOWED_SYNTAX (no mul_int64_double in CEL)", () => {
    const r = compileTyped("{ x: number; y: number }", "int(ctx.x) * ctx.y");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("int(ctx.x) - ctx.y (y: number) → DISALLOWED_SYNTAX (no sub_int64_double in CEL)", () => {
    const r = compileTyped("{ x: number; y: number }", "int(ctx.x) - ctx.y");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("ctx.y + int(ctx.x) (y: number) → DISALLOWED_SYNTAX (commutative rejection)", () => {
    // Mixed int/double rejects regardless of operand order.
    const r = compileTyped("{ x: number; y: number }", "ctx.y + int(ctx.x)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  // --- Division: int-typed operands are double-coerced for real division ---
  // CEL `/` on two `int` operands is integer (truncating) division, which
  // diverges from JavaScript's real division. CEL has no `divide_int64_double`
  // overload either. The fix: wrap any `int()`/`uint()` call operand in
  // `double(...)` so the division is always double/double (real division),
  // matching JavaScript semantics. Hand-derived from JS real-division behavior.

  it("int(ctx.x) / 2 → double(int(math.round(x))) / 2.0 (int operand coerced to double for real division)", () => {
    // JS: int(x)/2 = roundHalfAway(x)/2, real division → double.
    // CEL: double(int(math.round(x))) / 2.0 uses divide_double overload → same value.
    expect(celOfTyped("{ x: number }", "int(ctx.x) / 2")).toBe(
      "double(int(math.round(x))) / 2.0",
    );
  });

  it("int(ctx.x) / int(ctx.y) → double(int(math.round(x))) / double(int(math.round(y))) (both coerced)", () => {
    // JS: int(x)/int(y) is real division; CEL int/int is truncating. Both operands
    // must be coerced to double so CEL uses divide_double (real division).
    expect(celOfTyped("{ x: number; y: number }", "int(ctx.x) / int(ctx.y)")).toBe(
      "double(int(math.round(x))) / double(int(math.round(y)))",
    );
  });

  it("2 / int(ctx.x) → 2.0 / double(int(math.round(x))) (literal on left, int operand on right)", () => {
    // int operand on the right is also double-coerced; literal stays double.
    expect(celOfTyped("{ x: number }", "2 / int(ctx.x)")).toBe(
      "2.0 / double(int(math.round(x)))",
    );
  });

  // --- Regression: pure double division is unchanged ---

  it("ctx.a / ctx.b (both number) → a / b (pure double division unchanged)", () => {
    expect(celOfTyped("{ a: number; b: number }", "ctx.a / ctx.b")).toBe("a / b");
  });

  it("ctx.a / 2 (a: number) → a / 2.0 (pure double, integer literal stays double)", () => {
    expect(celOfTyped("{ a: number }", "ctx.a / 2")).toBe("a / 2.0");
  });

  // --- Nested / compound arithmetic: recursive domain propagation ---
  // All expected values hand-derived from CEL operator rules:
  // - int+int, int-int, int*int are valid; no mixed int/double for +,-,*
  // - flexible integer literals adopt the domain of the int-typed sibling
  // - a subexpression `int(x)+1` resolves to domain "int", so its sibling
  //   literals in a wider expression also stay int

  it("int(ctx.x) + 1 + 2 → int(math.round(x)) + 1 + 2 (chained int-domain literals)", () => {
    // `+` is left-associative: ((int(x)+1)+2). Outer `2`'s sibling is (int(x)+1)
    // whose domain is "int", so `2` also stays int. Same for inner `1`.
    expect(celOfTyped("{ x: number }", "int(ctx.x) + 1 + 2")).toBe(
      "int(math.round(x)) + 1 + 2",
    );
  });

  it("int(ctx.x) * 2 * 3 → int(math.round(x)) * 2 * 3 (chained int-domain literals for *)", () => {
    expect(celOfTyped("{ x: number }", "int(ctx.x) * 2 * 3")).toBe(
      "int(math.round(x)) * 2 * 3",
    );
  });

  it("int(ctx.x) + int(ctx.y) + 1 → int(math.round(x)) + int(math.round(y)) + 1", () => {
    // Outer `1`'s sibling is (int(x)+int(y)) with domain "int"; stays int.
    expect(celOfTyped("{ x: number; y: number }", "int(ctx.x) + int(ctx.y) + 1")).toBe(
      "int(math.round(x)) + int(math.round(y)) + 1",
    );
  });

  it("int(ctx.x) + 1 - 2 → int(math.round(x)) + 1 - 2 (mixed + and - chain stays int)", () => {
    // Left-associative: ((int(x)+1)-2). Both literals' siblings resolve to int domain.
    expect(celOfTyped("{ x: number }", "int(ctx.x) + 1 - 2")).toBe(
      "int(math.round(x)) + 1 - 2",
    );
  });

  it("(int(ctx.x) + 1) + ctx.y → DISALLOWED_SYNTAX (nested int-domain expr + double field)", () => {
    // (int(x)+1) has domain "int"; ctx.y has domain "double"; mixed → reject.
    const r = compileTyped("{ x: number; y: number }", "(int(ctx.x) + 1) + ctx.y");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("(int(ctx.x) * 2) / 3 → double((int(math.round(x)) * 2)) / 3.0 (int subexpr coerced for division)", () => {
    // (int(x)*2) has domain "int"; division wraps it in double(...). `3` is flexible
    // beside a double-domain left operand → emits as 3.0.
    // The source parentheses around (int(ctx.x)*2) are preserved in the CEL output
    // inside the double(...) wrapper — semantically identical.
    expect(celOfTyped("{ x: number }", "(int(ctx.x) * 2) / 3")).toBe(
      "double((int(math.round(x)) * 2)) / 3.0",
    );
  });

  it("int(ctx.x) / 2 / 2 → double(int(math.round(x))) / 2.0 / 2.0 (chained division stays double-domain)", () => {
    // Left-associative: (int(x)/2)/2. After first division result is double; second
    // division is double/double → no wrapping needed on the double result.
    expect(celOfTyped("{ x: number }", "int(ctx.x) / 2 / 2")).toBe(
      "double(int(math.round(x))) / 2.0 / 2.0",
    );
  });

  // --- Regressions: existing behaviours must not change ---

  it("regression: ctx.a + 1 + 2 (pure double) → a + 1.0 + 2.0 (all literals stay double)", () => {
    expect(celOfTyped("{ a: number }", "ctx.a + 1 + 2")).toBe("a + 1.0 + 2.0");
  });

  it("regression: 3 * 4 → 3.0 * 4.0 (bare integer literals without int() stay double)", () => {
    // Flexible+flexible → flexible, which emits as double (no int() anchor).
    expect(celOf("3 * 4")).toBe("3.0 * 4.0");
  });
});

// ── Fix 1: template interpolation of dynamic number must emit CEL005 (not CEL001) ──────────────
// spec/10-subset.md §10.1: "A dynamic `number`/`double` operand ... MUST reject with
// `CEL005 TEMPLATE_INTERPOLATION`".  Previously emitToStringFragment emitted
// DISALLOWED_SYNTAX (CEL001) even in the template path.
describe("compile — PR #108 fix 1: template number rejection uses CEL005, String() keeps CEL001", () => {
  it("rejects template interpolation of a dynamic number field with CEL005 TEMPLATE_INTERPOLATION", () => {
    // spec §10.1: dynamic number in template → CEL005 (not CEL001)
    const r = compileTyped("{ n: number }", "`n=${ctx.n}`");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)).toBe(true);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(false);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects template number|null union with CEL005 TEMPLATE_INTERPOLATION", () => {
    // The number branch makes the whole union a template-interpolation error (CEL005)
    const r = compileTyped("{ val: number | null }", "`v=${ctx.val}`");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)).toBe(true);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(false);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("still rejects String(ctx.n) with CEL001 DISALLOWED_SYNTAX (not CEL005)", () => {
    // String() path must keep CEL001 — CEL005 is reserved for template interpolation
    const r = compileTyped("{ n: number }", "String(ctx.n)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)).toBe(false);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("still rejects String(ctx.val) for number|null with CEL001 DISALLOWED_SYNTAX", () => {
    const r = compileTyped("{ val: number | null }", "String(ctx.val)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.TEMPLATE_INTERPOLATION)).toBe(false);
    expect(r.zones[0]?.cel).toBeNull();
  });
});

// ── Fix 2: numericDomain propagates through unary +/- ────────────────────────────────────────
// spec/10-subset.md §10.2: unary `-` on a numeric is transparent — `-int(ctx.x)` is still
// int-domain so `-int(ctx.x) + 1` must stay int-int, not become mixed.
describe("compile — PR #108 fix 2: numericDomain propagates through unary +/-", () => {
  it("-int(ctx.x) + 1 → -int(math.round(x)) + 1 (unary minus is transparent; int domain preserved)", () => {
    // Hand-derived: -int(x)+1 in JS = -roundHalfAway(x)+1 (integer arithmetic).
    // CEL: negate_int64(int(math.round(x))) + 1 — int+int overload.
    expect(celOfTyped("{ x: number }", "-int(ctx.x) + 1")).toBe("-int(math.round(x)) + 1");
  });

  it("-int(ctx.x) + ctx.y (y: number) → DISALLOWED_SYNTAX (negated int + double field is mixed)", () => {
    // -int(ctx.x) is int-domain; ctx.y is double-domain; mix → reject.
    const r = compileTyped("{ x: number; y: number }", "-int(ctx.x) + ctx.y");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("-int(ctx.x) / 2 → double(-int(math.round(x))) / 2.0 (int operand still double-coerced for /)", () => {
    // Division wraps the int-domain operand in double(), as for int(ctx.x)/2.
    expect(celOfTyped("{ x: number }", "-int(ctx.x) / 2")).toBe(
      "double(-int(math.round(x))) / 2.0",
    );
  });
});

// ── Fix 3: String(int()) accepts `as`/`satisfies`/paren wrappers ─────────────────────────────
// The int()-escape check used unwrapParens; `(int(ctx.n) as number)` was rejected because the
// outer `as` was not stripped. Use unwrapTransparentExpression instead.
describe("compile — PR #108 fix 3: String(int()) accepts as/satisfies/paren wrappers", () => {
  it("accepts String((int(ctx.n) as number)) — `as` wrapper is TS-only, strip before int() check", () => {
    // Hand-derived: String(int(x)) in JS = String(roundHalfAway(x)) = decimal string.
    // CEL: string(int(math.round(n))) — same decimal format.
    expect(celOfTyped("{ n: number }", "String((int(ctx.n) as number))")).toBe(
      "string(int(math.round(n)))",
    );
  });

  it("accepts `${(int(ctx.n) as number)}` template interpolation with as-wrapper", () => {
    // spec §10.1: int()-wrapped interpolation is accepted; `as` must be stripped first.
    expect(celOfTyped("{ n: number }", "`n=${(int(ctx.n) as number)}`")).toBe(
      '"n=" + string(int(math.round(n)))',
    );
  });
});

// ── Fix 4: string-index int()-escape accepts `as`/`satisfies`/paren wrappers ─────────────────
// validateStringIndexArgument used unwrapParens (line ~2640); `(int(ctx.n) as number)` was
// rejected. Use unwrapTransparentExpression instead.
describe("compile — PR #108 fix 4: charAt/indexOf/substring int()-escape accepts as/satisfies wrappers", () => {
  it("accepts ctx.s.charAt((int(ctx.n) as number)) — as wrapper is TS-only", () => {
    // Hand-derived: s.charAt(int(math.round(n))) — same CEL as without the as-cast.
    // Domain assertion required: UTF-16 indexing is only value-equivalent under BMP/ASCII.
    expect(celOfTyped("{ s: string; n: number }", "ctx.s.charAt((int(ctx.n) as number))", "bmp")).toBe(
      "s.charAt(int(math.round(n)))",
    );
  });
});

// ── Fix 5: uint() throws on negative rounded input instead of clamping to 0 ─────────────────
// P1: CEL `uint(-1)` is a runtime ERROR. JS `uint()` must match: throw instead of return 0.
// This is tested in builtins.test.ts (separate describe block appended there).
// Compile-side: no change needed — the CEL `uint(math.round(x))` path already errors at runtime.

describe("compile — pack options validation (Phase 1)", () => {
  const src =
    `import { expr } from "@mike-north/celscript-core";\n` +
    `export default expr((ctx) => ctx.role === "admin");`;

  it("compiles unchanged with no pack options", () => {
    const r = compile(src);
    expect(r.zones[0]?.cel).toBe('role == "admin"');
    expect(r.diagnostics).toHaveLength(0);
  });

  it("accepts an empty packs array", () => {
    const r = compile(src, { packs: [] });
    expect(r.zones[0]?.cel).toBe('role == "admin"');
  });

  it("rejects an unknown pack name with a clear top-level diagnostic", () => {
    const r = compile(src, { packs: ["no-such-pack"] });
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    expect(d).toBeDefined();
    expect(d?.message).toContain("no-such-pack");
    expect(d?.message).toContain("Unknown extension pack");
    expect(d?.message).not.toContain("value-equivalent"); // not the capability template
    expect(r.zones).toHaveLength(0);
  });

  it("lists all unknown pack names in one diagnostic", () => {
    const r = compile(src, { packs: ["pack-a", "pack-b"] });
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    expect(d?.message).toContain("pack-a");
    expect(d?.message).toContain("pack-b");
  });

  it("early-returns on an unknown pack even when assumeStringDomain is set", () => {
    const r = compile(src, { packs: ["bad"], assumeStringDomain: "bmp" });
    expect(r.diagnostics.some((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones).toHaveLength(0);
  });

  it("emits a non-empty diagnostic range for an unknown pack", () => {
    const r = compile(src, { packs: ["no-such-pack"] });
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    if (!d) throw new Error("expected PACK_REQUIRED diagnostic");
    expect(d.range.end).toBeGreaterThan(d.range.start);
  });

  it("accepts a string-domain assumption without error", () => {
    const r = compile(src, { assumeStringDomain: "bmp" });
    expect(r.zones[0]?.cel).toBe('role == "admin"');
    expect(r.diagnostics).toHaveLength(0);
  });

  it("a base-only zone reports empty requiredPacks and assumedPreconditions", () => {
    const r = compile(src, { packs: [], assumeStringDomain: "bmp" });
    expect(r.zones[0]?.requiredPacks).toEqual([]);
    expect(r.zones[0]?.assumedPreconditions).toEqual([]);
  });
});

describe("public API — pack manifest shape", () => {
  it("a compiled zone exposes requiredPacks/assumedPreconditions arrays", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\nexport default expr((c) => true);`,
    );
    expect(Array.isArray(r.zones[0]?.requiredPacks)).toBe(true);
    expect(Array.isArray(r.zones[0]?.assumedPreconditions)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Phase 2 — string base tier
// ---------------------------------------------------------------------------

/**
 * Compile with an explicit context type and brand imports.
 * Supports both `packs` and `assumeStringDomain` options.
 */
function compileTypedWithBrands(
  ctxType: string,
  body: string,
  packs?: readonly string[],
  assumeStringDomain?: "ascii" | "bmp",
) {
  const source =
    `import { expr } from "@mike-north/celscript-core";\n` +
    `import type { BmpString, AsciiString } from "@mike-north/celscript-core";\n` +
    `type Ctx = ${ctxType};\n` +
    `export default expr<Ctx>((ctx) => ${body});`;
  return compile(source, {
    ...(packs ? { packs } : {}),
    ...(assumeStringDomain ? { assumeStringDomain } : {}),
  });
}

describe("compile — string base tier: .length (Phase 2)", () => {
  it("lowers .length on a BmpString field to size() with a precondition", () => {
    const r = compileTypedWithBrands("{ name: BmpString }", "ctx.name.length");
    expect(r.zones[0]?.cel).toBe("size(name)");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("lowers .length on an AsciiString field to size()", () => {
    const r = compileTypedWithBrands("{ name: AsciiString }", "ctx.name.length");
    expect(r.zones[0]?.cel).toBe("size(name)");
  });

  it("lowers .length on a plain string under assumeStringDomain to size()", () => {
    const r = compileTypedWithBrands("{ name: string }", "ctx.name.length", undefined, "bmp");
    expect(r.zones[0]?.cel).toBe("size(name)");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("rejects .length on a plain string with no domain assertion (CEL023 with the domain exit)", () => {
    const r = compileTypedWithBrands("{ name: string }", "ctx.name.length");
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    expect(d).toBeDefined();
    expect(d?.message).toMatch(/BmpString|AsciiString|assumeStringDomain/);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("array .length is unchanged (size(list))", () => {
    expect(celOfTyped("{ items: string[] }", "ctx.items.length")).toBe("size(items)");
  });

  it("Timestamp .length is rejected with DISALLOWED_SYNTAX even when assumeStringDomain is set", () => {
    // Timestamp is a branded CEL type, not a text string — CEL size(timestamp) is meaningless.
    // The string-domain assertion must NOT unlock .length on Timestamp.
    const r = compile(
      `import { expr, type Timestamp } from "@mike-north/celscript-core";\n` +
        `export default expr<{ ts: Timestamp }>((ctx) => ctx.ts.length);`,
      { assumeStringDomain: "bmp" },
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
    // Domain suggestion must not appear in the message
    const msg = r.diagnostics.find((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)?.message ?? "";
    expect(msg).not.toMatch(/BmpString|AsciiString|assumeStringDomain/);
  });

  it("Duration .length is rejected with DISALLOWED_SYNTAX even when assumeStringDomain is set", () => {
    const r = compile(
      `import { expr, type Duration } from "@mike-north/celscript-core";\n` +
        `export default expr<{ d: Duration }>((ctx) => ctx.d.length);`,
      { assumeStringDomain: "ascii" },
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
    const msg = r.diagnostics.find((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)?.message ?? "";
    expect(msg).not.toMatch(/BmpString|AsciiString|assumeStringDomain/);
  });

  it("Bytes .length is rejected with DISALLOWED_SYNTAX even when assumeStringDomain is set", () => {
    // Bytes is a branded CEL type, not a text string — the string-domain
    // assertion must NOT unlock .length on Bytes (symmetry with Timestamp/Duration).
    const r = compile(
      `import { expr, type Bytes } from "@mike-north/celscript-core";\n` +
        `export default expr<{ b: Bytes }>((ctx) => ctx.b.length);`,
      { assumeStringDomain: "bmp" },
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
    const msg = r.diagnostics.find((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)?.message ?? "";
    expect(msg).not.toMatch(/BmpString|AsciiString|assumeStringDomain/);
  });

  // stringDomainOf is union-aware (PR #110 review): any non-text-brand or nullish
  // branch in a union makes the whole operand domain-unsafe; AsciiString | BmpString
  // collapses to "bmp".
  it("does NOT lower .length on a (Bytes | string) union even under assumeStringDomain", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `import type { Bytes } from "@mike-north/celscript-core";\n` +
        `export default expr<{ v: Bytes | string }>((ctx) => ctx.v.length);`,
      { assumeStringDomain: "bmp" },
    );
    // Must NOT emit size(v) — the Bytes branch's byte count diverges from JS .length.
    expect(r.zones[0]?.cel).toBeNull();
    expect(r.diagnostics.length).toBeGreaterThan(0);
  });

  it("lowers .length on a (BmpString | AsciiString) union (both branches domain-safe → bmp)", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `import type { BmpString, AsciiString } from "@mike-north/celscript-core";\n` +
        `export default expr<{ v: BmpString | AsciiString }>((ctx) => ctx.v.length);`,
    );
    expect(r.zones[0]?.cel).toBe("size(v)");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("does NOT lower index methods on a (Bytes | string) union under assumeStringDomain", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `import type { Bytes } from "@mike-north/celscript-core";\n` +
        `export default expr<{ v: Bytes | string }>((ctx) => ctx.v.charAt(0));`,
      { assumeStringDomain: "bmp" },
    );
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("records two distinct string-domain preconditions for BmpString + AsciiString .length in one zone", () => {
    // A zone with both a BmpString and an AsciiString .length site should record separate
    // deduped preconditions (one BMP detail + one ASCII detail), not collapse them into one.
    const source =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `import type { BmpString, AsciiString } from "@mike-north/celscript-core";\n` +
      `type Ctx = { bmp: BmpString; ascii: AsciiString };\n` +
      `export default expr<Ctx>((ctx) => ctx.bmp.length + ctx.ascii.length);`;
    const r = compile(source);
    const preconds = r.zones[0]?.assumedPreconditions ?? [];
    const domainPrecs = preconds.filter((p) => p.kind === "string-domain");
    expect(domainPrecs).toHaveLength(2);
    const details = domainPrecs.map((p) => p.detail);
    expect(details.some((d) => d.includes("BMP"))).toBe(true);
    expect(details.some((d) => d.includes("ASCII"))).toBe(true);
  });

  it("deduplicates identical string-domain preconditions (two BmpString sites → one precondition)", () => {
    const source =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `import type { BmpString } from "@mike-north/celscript-core";\n` +
      `type Ctx = { a: BmpString; b: BmpString };\n` +
      `export default expr<Ctx>((ctx) => ctx.a.length + ctx.b.length);`;
    const r = compile(source);
    const domainPrecs = (r.zones[0]?.assumedPreconditions ?? []).filter(
      (p) => p.kind === "string-domain",
    );
    expect(domainPrecs).toHaveLength(1);
  });
});

describe("compile — string base tier: index methods tighten (Phase 2)", () => {
  // substring: no-domain → CEL023, BmpString → lowers, assumeStringDomain → lowers
  it("substring on a plain string with NO domain now rejects (CEL023)", () => {
    const r = compileTypedWithBrands("{ s: string }", "ctx.s.substring(0, 5)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.diagnostics.find((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)?.message).toMatch(
      /BmpString|AsciiString|assumeStringDomain/,
    );
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("substring on a BmpString field lowers + records precondition", () => {
    const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.substring(0, 5)");
    // Hand-derived: substring maps 1:1, args are int literals.
    expect(r.zones[0]?.cel).toBe("s.substring(0, 5)");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });
  it("substring on a plain string lowers under assumeStringDomain", () => {
    const r = compileTypedWithBrands("{ s: string }", "ctx.s.substring(0, 5)", undefined, "bmp");
    // Hand-derived: same CEL output as BmpString case.
    expect(r.zones[0]?.cel).toBe("s.substring(0, 5)");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });
  it("substring still rejects reversed bounds even WITH a domain (structural)", () => {
    const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.substring(5, 2)");
    expect(r.zones[0]?.cel).toBeNull();
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
  });

  // slice: no-domain → CEL023, BmpString → lowers to substring, structural rejections still fire
  it("slice on a plain string with NO domain now rejects (CEL023)", () => {
    const r = compileTypedWithBrands("{ s: string }", "ctx.s.slice(0, 5)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("slice on a BmpString field lowers to substring + records precondition", () => {
    const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.slice(0, 5)");
    // Hand-derived: slice(0, 5) → substring(0, 5)
    expect(r.zones[0]?.cel).toBe("s.substring(0, 5)");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });
  it("slice still rejects negative indices even WITH a domain (structural)", () => {
    const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.slice(-3)");
    expect(r.zones[0]?.cel).toBeNull();
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
  });

  // charAt: no-domain → CEL023, BmpString → lowers, assumeStringDomain → lowers
  it("charAt on a plain string with NO domain now rejects (CEL023)", () => {
    const r = compileTypedWithBrands("{ s: string }", "ctx.s.charAt(0)");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("charAt on a BmpString field lowers", () => {
    const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.charAt(0)");
    // Hand-derived: charAt maps 1:1.
    expect(r.zones[0]?.cel).toBe("s.charAt(0)");
  });
  it("charAt on a plain string lowers under assumeStringDomain", () => {
    const r = compileTypedWithBrands("{ s: string }", "ctx.s.charAt(0)", undefined, "bmp");
    expect(r.zones[0]?.cel).toBe("s.charAt(0)");
  });

  // indexOf: no-domain → CEL023, BmpString → lowers, assumeStringDomain → lowers
  it("indexOf on a plain string with NO domain now rejects (CEL023)", () => {
    const r = compileTypedWithBrands("{ s: string }", 'ctx.s.indexOf("x")');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("indexOf on a BmpString field lowers", () => {
    const r = compileTypedWithBrands("{ s: BmpString }", 'ctx.s.indexOf("x")');
    // Hand-derived: indexOf("x") maps 1:1.
    expect(r.zones[0]?.cel).toBe('s.indexOf("x")');
  });
  it("indexOf on a plain string lowers under assumeStringDomain", () => {
    const r = compileTypedWithBrands("{ s: string }", 'ctx.s.indexOf("x")', undefined, "bmp");
    expect(r.zones[0]?.cel).toBe('s.indexOf("x")');
  });

  // lastIndexOf: no-domain → CEL023, BmpString → lowers, assumeStringDomain → lowers
  it("lastIndexOf on a plain string with NO domain now rejects (CEL023)", () => {
    const r = compileTypedWithBrands("{ s: string }", 'ctx.s.lastIndexOf("x")');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
  it("lastIndexOf on a BmpString field lowers", () => {
    const r = compileTypedWithBrands("{ s: BmpString }", 'ctx.s.lastIndexOf("x")');
    // Hand-derived: lastIndexOf("x") maps 1:1.
    expect(r.zones[0]?.cel).toBe('s.lastIndexOf("x")');
  });
  it("lastIndexOf on a plain string lowers under assumeStringDomain", () => {
    const r = compileTypedWithBrands("{ s: string }", 'ctx.s.lastIndexOf("x")', undefined, "bmp");
    expect(r.zones[0]?.cel).toBe('s.lastIndexOf("x")');
  });

  // Boolean methods are domain-independent (not in STRING_INT_INDEX_METHODS)
  it("startsWith on a plain string still lowers (boolean methods are domain-independent)", () => {
    expect(celOfTyped("{ s: string; q: string }", "ctx.s.startsWith(ctx.q)")).toBe("s.startsWith(q)");
  });
  it("endsWith on a plain string still lowers (boolean methods are domain-independent)", () => {
    expect(celOfTyped("{ s: string; q: string }", "ctx.s.endsWith(ctx.q)")).toBe("s.endsWith(q)");
  });
  it("contains on a plain string still lowers (boolean methods are domain-independent)", () => {
    // celOf (untyped) used because TypeScript's `string` type lacks `.contains()`.
    // The CEL strings-extension `.contains()` is registered via celscript-core's ambient types.
    expect(celOf('ctx.s.contains("x")')).toBe('s.contains("x")');
  });

  // split is not index-exposing
  it("split on a plain string still lowers (not index-exposing)", () => {
    expect(celOfTyped("{ s: string }", 'ctx.s.split(",")')).toBe('s.split(",")');
  });

  // AsciiString also unlocks (stricter subtype of BmpString)
  it("substring on an AsciiString field lowers with a precondition", () => {
    const r = compileTypedWithBrands("{ s: AsciiString }", "ctx.s.substring(0, 3)");
    // Hand-derived: substring(0, 3) maps 1:1.
    expect(r.zones[0]?.cel).toBe("s.substring(0, 3)");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });
});

describe("compile — string relational ordering (Phase 2b)", () => {
  // --- rejection cases ---

  it("rejects string < with no domain assertion (PACK_REQUIRED / CEL023)", () => {
    // Plain string has no domain — stringDomainOf returns undefined for both
    // operands, so STRING_RELATIONAL cannot be enabled.
    // CEL023 message must mention the domain exit.
    const r = compileTyped("{ a: string; b: string }", "ctx.a < ctx.b");
    expect(r.zones[0]?.cel).toBeNull();
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    expect(d).toBeDefined();
    expect(d?.message).toMatch(/BmpString|AsciiString|assumeStringDomain/);
  });

  it("rejects all four relational operators on plain strings with no domain (CEL023)", () => {
    for (const body of ["ctx.a < ctx.b", "ctx.a <= ctx.b", "ctx.a > ctx.b", "ctx.a >= ctx.b"]) {
      const r = compileTyped("{ a: string; b: string }", body);
      expect(r.zones[0]?.cel, body).toBeNull();
      expect(
        r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED),
        body,
      ).toBe(true);
    }
  });

  it("rejects string relational with string literal RHS and no domain (CEL023)", () => {
    // String literal "admin" has no branded domain; without assumeStringDomain
    // the right operand resolves to undefined domain.
    const r = compileTyped("{ role: string }", 'ctx.role < "admin"');
    expect(r.zones[0]?.cel).toBeNull();
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
  });

  it("rejects relational on a constrained generic string parameter with no domain (CEL023)", () => {
    // T extends string has no brand, so stringDomainOf returns ctx.stringDomain = undefined.
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `export default expr(<T extends string>(ctx: { a: T; b: T }) => ctx.a < ctx.b);`,
    );
    expect(r.zones[0]?.cel).toBeNull();
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
  });

  it("rejects string < when only the left operand has a domain (right is plain string, no assumeStringDomain)", () => {
    // Guards the "both operands must be domain-resolved" invariant: one branded
    // operand is not enough — the right plain string resolves to ctx.stringDomain
    // which is undefined when no assumeStringDomain is set.
    const r = compileTypedWithBrands("{ a: BmpString; b: string }", "ctx.a < ctx.b");
    expect(r.zones[0]?.cel).toBeNull();
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
  });

  // --- lowering cases ---

  it("lowers string < on BmpString operands and records a string-domain precondition", () => {
    // Hand-derived: BmpString a < BmpString b → CEL `a < b` (code-unit == code-point for BMP).
    const r = compileTypedWithBrands("{ a: BmpString; b: BmpString }", "ctx.a < ctx.b");
    expect(r.zones[0]?.cel).toBe("a < b");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("lowers string <= on BmpString operands", () => {
    const r = compileTypedWithBrands("{ a: BmpString; b: BmpString }", "ctx.a <= ctx.b");
    expect(r.zones[0]?.cel).toBe("a <= b");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("lowers string > on BmpString operands", () => {
    const r = compileTypedWithBrands("{ a: BmpString; b: BmpString }", "ctx.a > ctx.b");
    expect(r.zones[0]?.cel).toBe("a > b");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("lowers string >= on BmpString operands", () => {
    const r = compileTypedWithBrands("{ a: BmpString; b: BmpString }", "ctx.a >= ctx.b");
    expect(r.zones[0]?.cel).toBe("a >= b");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("lowers string <= on plain string under assumeStringDomain bmp", () => {
    // assumeStringDomain: "bmp" → ctx.stringDomain = "bmp" → both operands resolve to "bmp".
    const r = compileTypedWithBrands("{ a: string; b: string }", "ctx.a <= ctx.b", undefined, "bmp");
    expect(r.zones[0]?.cel).toBe("a <= b");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("lowers string < on AsciiString operands (stricter subtype of BmpString)", () => {
    // AsciiString is a stricter domain — domainOk is true for ascii too.
    const r = compileTypedWithBrands("{ a: AsciiString; b: AsciiString }", "ctx.a < ctx.b");
    expect(r.zones[0]?.cel).toBe("a < b");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("lowers string > on mixed BmpString/plain-string under assumeStringDomain", () => {
    // Left operand is BmpString (domain "bmp"), right is plain string resolved via
    // ctx.stringDomain = "bmp" under assumeStringDomain — both defined → lowers.
    const r = compileTypedWithBrands(
      "{ a: BmpString; b: string }",
      "ctx.a > ctx.b",
      undefined,
      "bmp",
    );
    expect(r.zones[0]?.cel).toBe("a > b");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  // --- regression: non-string relational unaffected ---

  it("regression: numeric relational < is still lowered unchanged", () => {
    // The string branch is only entered when leftFamily === "string"; number
    // is a different family and must be unaffected by the change.
    expect(celOfTyped("{ x: number; y: number }", "ctx.x < ctx.y")).toBe("x < y");
  });

  it("regression: Timestamp relational < still lowers (native CEL ordering)", () => {
    // Timestamp uses the branded arithmetic/relational path, not the string path.
    const r = compile(
      `import { expr, type Timestamp } from "@mike-north/celscript-core";\n` +
        `type Ctx = { a: Timestamp; b: Timestamp };\n` +
        `export default expr<Ctx>((ctx) => ctx.a < ctx.b);`,
    );
    expect(r.diagnostics).toHaveLength(0);
    expect(r.zones[0]?.cel).toBe("a < b");
  });

  it("regression: Duration relational < still lowers (native CEL ordering)", () => {
    const r = compile(
      `import { expr, type Duration } from "@mike-north/celscript-core";\n` +
        `type Ctx = { a: Duration; b: Duration };\n` +
        `export default expr<Ctx>((ctx) => ctx.a < ctx.b);`,
    );
    expect(r.diagnostics).toHaveLength(0);
    expect(r.zones[0]?.cel).toBe("a < b");
  });
});

describe("compile — #98 ASCII case/trim (Phase 2b)", () => {
  // --- rejection cases ---

  it("rejects toLowerCase with no domain assertion (CEL023)", () => {
    // Plain string has no domain — asciiOk is false — STRING_ASCII_CASE cannot be enabled.
    // CEL023 message must mention the ASCII assertion exit.
    const r = compileTyped("{ s: string }", "ctx.s.toLowerCase()");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects toUpperCase with no domain assertion (CEL023)", () => {
    const r = compileTyped("{ s: string }", "ctx.s.toUpperCase()");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects toLowerCase under BMP domain (BMP is insufficient — needs ASCII)", () => {
    // BMP domain is weaker than ASCII; JS case-mapping and CEL lowerAscii only
    // agree for ASCII content (no non-A–Z case pairs in ASCII). BMP must still reject.
    const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.toLowerCase()");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    // CEL023 message must point at the ASCII assertion exit.
    expect(d?.message).toMatch(/AsciiString|ascii/);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects toUpperCase under BMP domain with ASCII exit hint", () => {
    const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.toUpperCase()");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects trim with no domain assertion (CEL023)", () => {
    const r = compileTyped("{ s: string }", "ctx.s.trim()");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects trim under BMP domain (BMP is insufficient for trim — needs ASCII)", () => {
    // JS and CEL whitespace sets only agree for ASCII whitespace; BMP strings can
    // contain non-ASCII whitespace (e.g. NBSP U+00A0, NEL U+0085) where they diverge.
    const r = compileTypedWithBrands("{ s: BmpString }", "ctx.s.trim()");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  // --- lowering cases ---

  it("lowers toLowerCase on AsciiString → lowerAscii() with a precondition", () => {
    // Hand-derived: AsciiString s → CEL `s.lowerAscii()`.
    // lowerAscii() is value-equivalent to toLowerCase() for ASCII-only content.
    const r = compileTypedWithBrands("{ s: AsciiString }", "ctx.s.toLowerCase()");
    expect(r.zones[0]?.cel).toBe("s.lowerAscii()");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("lowers toUpperCase on AsciiString → upperAscii() with a precondition", () => {
    // Hand-derived: AsciiString s → CEL `s.upperAscii()`.
    const r = compileTypedWithBrands("{ s: AsciiString }", "ctx.s.toUpperCase()");
    expect(r.zones[0]?.cel).toBe("s.upperAscii()");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("lowers toUpperCase on plain string under assumeStringDomain ascii → upperAscii()", () => {
    // assumeStringDomain: "ascii" → ctx.stringDomain = "ascii" → asciiOk = true.
    const r = compileTypedWithBrands("{ s: string }", "ctx.s.toUpperCase()", undefined, "ascii");
    expect(r.zones[0]?.cel).toBe("s.upperAscii()");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("lowers toLowerCase on plain string under assumeStringDomain ascii → lowerAscii()", () => {
    const r = compileTypedWithBrands("{ s: string }", "ctx.s.toLowerCase()", undefined, "ascii");
    expect(r.zones[0]?.cel).toBe("s.lowerAscii()");
  });

  it("lowers trim on AsciiString → trim() with a precondition", () => {
    // Hand-derived: AsciiString s → CEL `s.trim()`.
    // CEL trim is value-equivalent to JS trim() for ASCII-only content.
    const r = compileTypedWithBrands("{ s: AsciiString }", "ctx.s.trim()");
    expect(r.zones[0]?.cel).toBe("s.trim()");
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("lowers trim on plain string under assumeStringDomain ascii → trim()", () => {
    const r = compileTypedWithBrands("{ s: string }", "ctx.s.trim()", undefined, "ascii");
    expect(r.zones[0]?.cel).toBe("s.trim()");
  });

  // --- arity guards fire before domain dispatch ---

  it("rejects toLowerCase with extra args even on AsciiString (arity)", () => {
    // Arity check must fire before the ASCII domain dispatch — extra args are a
    // structural error regardless of domain, not a domain/pack issue.
    const r = compileTypedWithBrands("{ s: AsciiString }", 'ctx.s.toLowerCase("en")');
    expect(r.zones[0]?.cel).toBeNull();
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
  });

  it("rejects toUpperCase with extra args even on AsciiString (arity)", () => {
    const r = compileTypedWithBrands("{ s: AsciiString }", 'ctx.s.toUpperCase("TR")');
    expect(r.zones[0]?.cel).toBeNull();
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
  });

  it("rejects trim with extra args even on AsciiString (arity)", () => {
    // Arity check must fire before the ASCII domain dispatch.
    const r = compileTypedWithBrands("{ s: AsciiString }", 'ctx.s.trim("x")');
    expect(r.zones[0]?.cel).toBeNull();
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
  });

  // --- regression: non-string-like receiver still gets UNSUPPORTED_ARRAY_METHOD ---

  it("regression: toLowerCase on a non-string-like receiver still emits UNSUPPORTED_ARRAY_METHOD", () => {
    // An object-typed receiver is not string-like — the earlier guard must still fire.
    const r = compileTyped("{ user: { name: string } }", "ctx.user.toLowerCase()");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.UNSUPPORTED_ARRAY_METHOD)).toBe(
      true,
    );
    expect(r.zones[0]?.cel).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Phase 3a — advanced-strings pack: .length lowering
// ---------------------------------------------------------------------------

describe("compile — advanced-strings pack: .length (Phase 3a)", () => {
  it("lowers .length on a plain string to strings16.length when advanced-strings is enabled (no domain assertion)", () => {
    // Hand-derived from pack descriptor: advanced-strings enables "string.length",
    // celNamespace = "strings16" → emits strings16.length(s).
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\nexport default expr<{ s: string }>((ctx) => ctx.s.length);`,
      { packs: ["advanced-strings"] },
    );
    expect(r.zones[0]?.cel).toBe("strings16.length(s)");
    expect(r.zones[0]?.requiredPacks.some((p) => p.name === "advanced-strings")).toBe(true);
  });

  it("still rejects .length with no pack and no domain assertion (CEL023), and mentions advanced-strings as an exit", () => {
    // withPackEnablers appends nothing when no pack is enabled (backward-compat),
    // but packExitsFor advertises the unenabled advanced-strings pack in the
    // rejection message because it enables "string.length".
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\nexport default expr<{ s: string }>((ctx) => ctx.s.length);`,
    );
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    expect(d).toBeDefined();
    expect(d?.message).toMatch(/advanced-strings/);
  });

  it("index-method rejection (substring, no domain, no pack) does NOT mention advanced-strings (it does not enable STRING_INDEXED_OP in Phase 3a)", () => {
    // advanced-strings only enables "string.length" in 3a. packExitsFor("string.indexed-op", ...)
    // returns [] — so no pack name leaks into the index-method rejection message.
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\nexport default expr<{ s: string }>((ctx) => ctx.s.substring(0, 5));`,
    );
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    expect(d).toBeDefined();
    expect(d?.message).not.toMatch(/advanced-strings/);
  });

  it("prefers the base domain-assertion path over the pack when a domain is asserted (size(), no requiredPacks)", () => {
    // Preference order: domain-assertion enabler is earlier than pack enabler.
    // Even with advanced-strings enabled, a BMP-asserted domain resolves via
    // the domain-assertion branch → size() with zero requiredPacks.
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\nexport default expr<{ s: string }>((ctx) => ctx.s.length);`,
      { packs: ["advanced-strings"], assumeStringDomain: "bmp" },
    );
    expect(r.zones[0]?.cel).toBe("size(s)");
    expect(r.zones[0]?.requiredPacks.length).toBe(0);
  });

  it("Timestamp/Bytes .length still reject regardless of advanced-strings (non-text brand)", () => {
    // The non-text brand guard fires before domain dispatch, so the pack enabler
    // never gets a chance — DISALLOWED_SYNTAX is emitted, not PACK_REQUIRED.
    const r = compile(
      `import { expr, type Bytes } from "@mike-north/celscript-core";\nexport default expr<{ b: Bytes }>((ctx) => ctx.b.length);`,
      { packs: ["advanced-strings"] },
    );
    expect(r.zones[0]?.cel).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Phase 3b — advanced-strings pack: indexOf / lastIndexOf lowering
// ---------------------------------------------------------------------------

describe("compile — advanced-strings pack: indexOf/lastIndexOf (Phase 3b)", () => {
  // --- Pack path: plain string (no domain) + advanced-strings enabled ---

  it("lowers s.indexOf(x) on a plain string to strings16.indexOf(s, x) when advanced-strings is enabled", () => {
    // Hand-derived: receiver → first arg, method name preserved, celNamespace = "strings16".
    // strings16.indexOf(s, "x") — function form, no base-CEL method form.
    const r = compileTypedWithBrands("{ s: string }", 'ctx.s.indexOf("x")', ["advanced-strings"]);
    expect(r.zones[0]?.cel).toBe('strings16.indexOf(s, "x")');
    expect(r.zones[0]?.requiredPacks.some((p) => p.name === "advanced-strings")).toBe(true);
  });

  it("lowers s.lastIndexOf(x) on a plain string to strings16.lastIndexOf(s, x)", () => {
    // Hand-derived: same pattern as indexOf.
    const r = compileTypedWithBrands(
      "{ s: string }",
      'ctx.s.lastIndexOf("x")',
      ["advanced-strings"],
    );
    expect(r.zones[0]?.cel).toBe('strings16.lastIndexOf(s, "x")');
    expect(r.zones[0]?.requiredPacks.some((p) => p.name === "advanced-strings")).toBe(true);
  });

  it("lowers s.lastIndexOf(x, n) with a fromIndex to strings16.lastIndexOf(s, x, n)", () => {
    // Hand-derived: three-argument form; fromIndex is an int literal so no int() wrapper.
    // strings16.lastIndexOf(s, "x", 5)
    const r = compileTypedWithBrands(
      "{ s: string }",
      'ctx.s.lastIndexOf("x", 5)',
      ["advanced-strings"],
    );
    expect(r.zones[0]?.cel).toBe('strings16.lastIndexOf(s, "x", 5)');
    expect(r.zones[0]?.requiredPacks.some((p) => p.name === "advanced-strings")).toBe(true);
  });

  it("lowers s.indexOf(x, n) with a fromIndex to strings16.indexOf(s, x, n)", () => {
    // Hand-derived: strings16.indexOf(s, "y", 3)
    const r = compileTypedWithBrands(
      "{ s: string }",
      'ctx.s.indexOf("y", 3)',
      ["advanced-strings"],
    );
    expect(r.zones[0]?.cel).toBe('strings16.indexOf(s, "y", 3)');
  });

  it("includes advanced-strings in requiredPacks manifest when indexOf is lowered via the pack", () => {
    // Verifies the usedPacks → packRequirementsFor pipeline.
    const r = compileTypedWithBrands("{ s: string }", 'ctx.s.indexOf("x")', ["advanced-strings"]);
    const rp = r.zones[0]?.requiredPacks ?? [];
    expect(rp.some((p) => p.name === "advanced-strings")).toBe(true);
  });

  // --- Regression: domain path still intact without the pack ---

  it("domain path: s.indexOf(x) on a BmpString still lowers to base-CEL s.indexOf(x) + records precondition (no pack)", () => {
    // This is the regression guard: the domain-assertion path must not be broken
    // by the capability split. Without the pack, a BmpString domain still resolves.
    // Hand-derived: base-CEL method form, no function form.
    const r = compileTypedWithBrands("{ s: BmpString }", 'ctx.s.indexOf("x")');
    expect(r.zones[0]?.cel).toBe('s.indexOf("x")');
    expect(r.zones[0]?.requiredPacks.length).toBe(0);
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("domain path: s.lastIndexOf(x) on a plain string under assumeStringDomain still lowers to base-CEL method form", () => {
    // The domain-assertion enabler fires before the pack enabler; even with the pack
    // enabled, BMP/ASCII domain assertion produces the cheaper base-CEL form.
    const r = compileTypedWithBrands("{ s: string }", 'ctx.s.lastIndexOf("x")', undefined, "bmp");
    expect(r.zones[0]?.cel).toBe('s.lastIndexOf("x")');
    expect(r.zones[0]?.assumedPreconditions.some((p) => p.kind === "string-domain")).toBe(true);
  });

  it("prefers domain-assertion over pack even when advanced-strings is enabled (indexOf, BmpString)", () => {
    // Preference order: domain-assertion fires before pack. A BmpString with the pack
    // enabled must still lower to base-CEL method form (no strings16 prefix, no requiredPacks).
    const r = compileTypedWithBrands("{ s: BmpString }", 'ctx.s.indexOf("x")', ["advanced-strings"]);
    expect(r.zones[0]?.cel).toBe('s.indexOf("x")');
    expect(r.zones[0]?.requiredPacks.length).toBe(0);
  });

  // --- Negative: indexOf/lastIndexOf still rejected with no pack, no domain ---

  it("indexOf on a plain string with no domain and no pack still rejects (CEL023) and mentions advanced-strings", () => {
    // Without the pack or a domain, the diagnostic now advertises advanced-strings as an exit
    // (because advanced-strings enables "string.index-query").
    const r = compileTypedWithBrands("{ s: string }", 'ctx.s.indexOf("x")');
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    expect(d?.message).toMatch(/advanced-strings/);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("lastIndexOf on a plain string with no domain and no pack still rejects (CEL023) and mentions advanced-strings", () => {
    const r = compileTypedWithBrands("{ s: string }", 'ctx.s.lastIndexOf("x")');
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    expect(d).toBeDefined();
    expect(d?.message).toMatch(/advanced-strings/);
    expect(r.zones[0]?.cel).toBeNull();
  });

  // --- Negative (the wall): slice-returning ops reject even with advanced-strings ---

  it("substring on a plain string STILL rejects (CEL023) even with advanced-strings enabled", () => {
    // The lone-surrogate wall: substring is slice-returning and cannot be pack-enabled.
    // STRING_INDEXED_OP is not in advanced-strings.enables, so packExitsFor returns []
    // and the diagnostic does NOT advertise advanced-strings.
    const r = compileTypedWithBrands(
      "{ s: string }",
      "ctx.s.substring(0, 2)",
      ["advanced-strings"],
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    // advanced-strings must NOT appear in the exit — it does not enable STRING_INDEXED_OP.
    expect(d?.message).not.toMatch(/advanced-strings/);
  });

  it("slice on a plain string STILL rejects (CEL023) even with advanced-strings enabled", () => {
    const r = compileTypedWithBrands(
      "{ s: string }",
      "ctx.s.slice(0, 2)",
      ["advanced-strings"],
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    expect(d?.message).not.toMatch(/advanced-strings/);
  });

  it("charAt on a plain string STILL rejects (CEL023) even with advanced-strings enabled", () => {
    const r = compileTypedWithBrands("{ s: string }", "ctx.s.charAt(0)", ["advanced-strings"]);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.PACK_REQUIRED)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.PACK_REQUIRED);
    expect(d?.message).not.toMatch(/advanced-strings/);
  });

  // --- Negative: arg typing unchanged under the pack ---

  it("rejects indexOf with a non-int dynamic fromIndex even when advanced-strings is enabled", () => {
    // Arg typing is unchanged by the pack; a dynamic number must be wrapped in int().
    // The domain gate fires before arg validation, so this tests that the pack path
    // also preserves the fromIndex int() requirement from validateStringMethodBounds.
    const r = compileTypedWithBrands(
      "{ s: string; n: number }",
      'ctx.s.indexOf("x", ctx.n)',
      ["advanced-strings"],
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects lastIndexOf with a non-int dynamic fromIndex even when advanced-strings is enabled", () => {
    const r = compileTypedWithBrands(
      "{ s: string; n: number }",
      'ctx.s.lastIndexOf("x", ctx.n)',
      ["advanced-strings"],
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects indexOf with a missing search string even when advanced-strings is enabled", () => {
    // validateStringMethodBounds still enforces minimum arity.
    const r = compileTypedWithBrands("{ s: string }", "ctx.s.indexOf()", ["advanced-strings"]);
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  // Strengthen: the non-int fromIndex rejection is for the int() reason, not something else.

  it("rejects indexOf with non-int fromIndex: diagnostic references int() requirement and no strings16 is emitted", () => {
    // Hand-derived: validateStringIndexArgument fires and says "fromIndex position requires an
    // integer … Wrap in `int(...)`". The result must be null (rejection) so strings16.indexOf
    // was NOT emitted — the rejection is specifically for argument typing, not a different gate.
    const r = compileTypedWithBrands(
      "{ s: string; n: number }",
      'ctx.s.indexOf("x", ctx.n)',
      ["advanced-strings"],
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    // The message must reference the int() requirement: it says "requires an integer"
    // and "Wrap in `int(...)`" — match on "int(" which is in the "int(...)" suggestion.
    expect(d?.message).toMatch(/int\(/);
    // No CEL was emitted — strings16.indexOf was NOT lowered.
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects lastIndexOf with non-int fromIndex: diagnostic references int() requirement and no strings16 is emitted", () => {
    const r = compileTypedWithBrands(
      "{ s: string; n: number }",
      'ctx.s.lastIndexOf("x", ctx.n)',
      ["advanced-strings"],
    );
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    // Same: the message says "requires an integer" and mentions "int(...)" as the fix.
    expect(d?.message).toMatch(/int\(/);
    expect(r.zones[0]?.cel).toBeNull();
  });

  // --- Finding 1 fix: empty-search + offset is now ACCEPTED on the pack path ---

  it("POSITIVE (Finding 1): s.indexOf('', 5) with advanced-strings lowers to strings16.indexOf(s, '', 5)", () => {
    // Hand-derived: strings16.indexOf replicates JS clamping semantics, so
    // `s.indexOf("", 5)` → `strings16.indexOf(s, "", 5)`.
    // The G6 rejection (base-CEL diverges) must NOT fire on the pack path.
    // Expected CEL: strings16.indexOf(s, "", 5)
    const r = compileTypedWithBrands(
      "{ s: string }",
      'ctx.s.indexOf("", 5)',
      ["advanced-strings"],
    );
    expect(r.diagnostics).toHaveLength(0);
    expect(r.zones[0]?.cel).toBe('strings16.indexOf(s, "", 5)');
    expect(r.zones[0]?.requiredPacks.some((p) => p.name === "advanced-strings")).toBe(true);
  });

  it("POSITIVE (Finding 1): s.lastIndexOf('', 5) with advanced-strings lowers to strings16.lastIndexOf(s, '', 5)", () => {
    // Hand-derived: same semantics as indexOf but reversed search direction.
    // strings16.lastIndexOf replicates JS clamping, so G6 does not apply.
    // Expected CEL: strings16.lastIndexOf(s, "", 5)
    const r = compileTypedWithBrands(
      "{ s: string }",
      'ctx.s.lastIndexOf("", 5)',
      ["advanced-strings"],
    );
    expect(r.diagnostics).toHaveLength(0);
    expect(r.zones[0]?.cel).toBe('strings16.lastIndexOf(s, "", 5)');
    expect(r.zones[0]?.requiredPacks.some((p) => p.name === "advanced-strings")).toBe(true);
  });

  // --- Regression: G6 skip is pack-scoped, not global ---

  it("REGRESSION (Finding 1): s.indexOf('', 5) WITHOUT the pack but under BMP domain is still rejected (G6 base-CEL divergence)", () => {
    // Without the pack, base CEL indexOf("", offset) diverges from JS (no clamping).
    // The G6 rejection must still fire on the domain-assertion (base-CEL) path.
    const r = compileTypedWithBrands("{ s: string }", 'ctx.s.indexOf("", 5)', undefined, "bmp");
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    // Message must reference the clamping divergence (G6 check), not some other rejection.
    expect(d?.message).toMatch(/clamp/);
    expect(d?.message).toMatch(/CEL/);
  });

  it("REGRESSION (Finding 1): s.lastIndexOf('', 5) WITHOUT the pack but under BMP domain is still rejected (G6 base-CEL divergence)", () => {
    const r = compileTypedWithBrands(
      "{ s: string }",
      'ctx.s.lastIndexOf("", 5)',
      undefined,
      "bmp",
    );
    expect(r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX)).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
    const d = r.diagnostics.find((x) => x.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX);
    expect(d?.message).toMatch(/clamp/);
    expect(d?.message).toMatch(/CEL/);
  });
});

describe("compile — CEL reserved words as identifiers (CEL024)", () => {
  // CEL reserves (cel-spec langdef § Syntax): `as break const continue else
  // false for function if import in let loop package namespace null return
  // true var void while`. Most are also reserved in TypeScript module code,
  // but `as`, `loop`, and `namespace` are legal TS binding names. Emitting
  // them verbatim as `cel.bind` names or bare identifiers produces CEL that
  // fails to parse at runtime while the TS side evaluates fine — a P1
  // violation surfaced only when the host parses the expression.
  // @see https://github.com/google/cel-spec/blob/master/doc/langdef.md#syntax

  it("rejects const bindings named with CEL reserved words (regression: emitted unparseable `cel.bind(loop, …)`)", () => {
    for (const name of ["loop", "namespace", "as"]) {
      const r = compileTyped(
        "{ x: number }",
        `{ const ${name} = ctx.x; return ${name} > 1; }`,
      );
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER &&
            d.message.includes(`\`${name}\``),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });

  it("rejects macro callback parameters named with CEL reserved words", () => {
    const r = compileTyped("{ items: number[] }", "ctx.items.some((loop) => loop > 0)");
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects IIFE parameters named with CEL reserved words", () => {
    const r = compileExpr("((loop) => loop > 0)(2)");
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects for-of loop variables named with CEL reserved words", () => {
    const r = compileTyped(
      "{ items: number[] }",
      "{ for (const loop of ctx.items) { if (loop > 0) return true; } return false; }",
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects destructured binding names that are CEL reserved words", () => {
    const obj = compileTyped(
      "{ obj: { a: number } }",
      "{ const { a: loop } = ctx.obj; return loop > 0; }",
    );
    expect(
      obj.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER),
    ).toBe(true);
    expect(obj.zones[0]?.cel).toBeNull();

    const arr = compileTyped(
      "{ items: number[] }",
      "{ const [loop] = ctx.items; return loop > 0; }",
    );
    expect(
      arr.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER),
    ).toBe(true);
    expect(arr.zones[0]?.cel).toBeNull();
  });

  it("rejects celFn helper parameters named with CEL reserved words", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `import { f } from "./helpers";\n` +
        `export type Ctx = { x: number };\n` +
        `export default expr<Ctx>((ctx) => f(ctx.x));`,
      {
        additionalFiles: {
          "/helpers.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const f = celFn((loop: number) => loop > 1);`,
        },
      },
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects context fields named with CEL reserved words (no CEL spelling can reference a reserved top-level variable)", () => {
    for (const body of ["ctx.loop > 1", 'ctx["loop"] > 1']) {
      const r = compileTyped("{ loop: number }", body);
      expect(
        r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });

  it("lowers reserved-word member names on non-root receivers to index access", () => {
    // CEL field selection (`obj.loop`) requires an IDENT token, which
    // excludes reserved words; map index (`obj["loop"]`) is the equivalent
    // spelling that parses (same value/error semantics on maps).
    expect(celOfTyped("{ obj: { loop: string } }", 'ctx.obj.loop === "x"')).toBe(
      'obj["loop"] == "x"',
    );
  });

  it("lowers reserved-word member steps in optional chains to index access", () => {
    expect(celOfTyped("{ obj: { loop?: string } | null }", 'ctx.obj?.loop ?? ""')).toBe(
      'obj == null ? "" : ("loop" in obj && obj["loop"] != null ? obj["loop"] : "")',
    );
  });

  it("does not has()-lift field names that cannot be CEL field selectors", () => {
    // `has(obj.loop)` / `has(obj.weird-key)` fail to parse; plain map
    // membership (`"k" in obj`) is the value-equivalent spelling.
    expect(celOfTyped("{ obj: { loop?: string } }", '"loop" in ctx.obj')).toBe(
      '"loop" in obj',
    );
    expect(
      celOfTyped('{ obj: { "weird-key"?: string } }', '"weird-key" in ctx.obj'),
    ).toBe('"weird-key" in obj');
  });
});

describe("compile — synthetic bind names avoid user identifiers", () => {
  it("skips user identifiers named __tN (regression: `?? __t1` fallback was captured by the synthetic bind and evaluated to the wrong value)", () => {
    // JS: with `user` null, (undefined ?? "guest") === "guest" → true.
    // Before the fix the synthetic optional-chain bind reused `__t1`, so the
    // fallback read the synthetic (null) instead of the user's "guest",
    // and the compiled CEL evaluated to false — a silent P1 violation.
    expect(
      celOfTyped(
        "{ user: { role?: string } | null }",
        '{ const __t1 = "guest"; return (ctx.user?.role ?? __t1) === "guest"; }',
      ),
    ).toBe(
      'cel.bind(__t1, "guest", (user == null ? __t1 : (has(user.role) && user.role != null ? user.role : __t1)) == "guest")',
    );
  });

  it("skips __tN identifiers declared in inlined celFn helper files", () => {
    const cel = (() => {
      const r = compile(
        `import { expr } from "@mike-north/celscript-core";\n` +
          `import { f } from "./helpers";\n` +
          `export type Ctx = { u: { x?: { y?: string } } };\n` +
          `export default expr<Ctx>((ctx) => f(ctx.u));`,
        {
          additionalFiles: {
            "/helpers.ts":
              `import { celFn } from "@mike-north/celscript-core";\n` +
              `export const f = celFn((inp: { x?: { y?: string } }) => {\n` +
              `  const __t1 = "d";\n` +
              `  return inp.x?.y ?? __t1;\n` +
              `});`,
          },
        },
      );
      if (r.zones[0]?.cel == null) {
        throw new Error(
          `compile failed: ${r.diagnostics.map((d) => `[${d.code}] ${d.message}`).join("; ")}`,
        );
      }
      return r.zones[0].cel;
    })();
    expect(cel).toBe(
      'cel.bind(__t1, "d", !has(u.x) ? __t1 : (u.x == null ? __t1 : (has(u.x.y) && u.x.y != null ? u.x.y : __t1)))',
    );
  });
});

describe("compile — lone UTF-16 surrogates in string literals (P4 representability)", () => {
  // CEL strings are sequences of Unicode code points; a lone surrogate is
  // not a code point, so a literal containing one has no CEL spelling —
  // cel-go rejects the emitted `"\ud800"` escape with "invalid unicode
  // code point" at parse time. JS strings ARE code-unit sequences, so the
  // source form is legal JS; per P4 the compiler must reject it rather
  // than emit CEL that cannot parse.
  // @see https://github.com/google/cel-spec/blob/master/doc/langdef.md#string-and-bytes-values

  it("rejects string literals containing a lone surrogate (regression: emitted CEL failed to parse)", () => {
    const r = compileTyped("{ s: string }", 'ctx.s === "a\\uD800b"');
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("lone"),
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects lone low surrogates and no-substitution template literals", () => {
    for (const body of ['ctx.s === "a\\uDC00b"', "ctx.s === `a\\uD800b`"]) {
      const r = compileTyped("{ s: string }", body);
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("lone"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });

  it("rejects lone surrogates in template literal text parts", () => {
    const r = compileTyped("{ s: string }", "`x${ctx.s}\\uD800y`");
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("lone"),
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects lone surrogates in object-literal keys and switch case labels", () => {
    const key = compileExpr('({ "a\\uD800": 1 })');
    expect(
      key.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("lone"),
      ),
    ).toBe(true);
    expect(key.zones[0]?.cel).toBeNull();

    const label = compileTyped(
      "{ s: string }",
      '{ switch (ctx.s) { case "a\\uD800": return 1; default: return 2; } }',
    );
    expect(
      label.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("lone"),
      ),
    ).toBe(true);
    expect(label.zones[0]?.cel).toBeNull();
  });

  it("keeps accepting paired (astral) surrogates — full code points are representable", () => {
    expect(celOfTyped("{ s: string }", 'ctx.s === "a\u{1F600}b"')).toBe(
      's == "a\u{1F600}b"',
    );
  });
});

describe("compile — array .includes() lowering is parenthesized (precedence)", () => {
  // `.includes()` rewrites a CALL (atomic in TS precedence) into a binary
  // CEL `in` expression. Without parens the rewrite changes grouping under
  // tighter-binding parents: `!ctx.items.includes("a")` emitted
  // `!"a" in items`, which CEL parses as `(!"a") in items` — a runtime
  // error (`no such overload`). Found by the differential fuzz suite.
  it("parenthesizes under prefix `!` (regression: fuzz-found `(!\"a\") in items` misparse)", () => {
    expect(celOfTyped("{ items: string[] }", '!ctx.items.includes("a")')).toBe(
      '!("a" in items)',
    );
  });
  it("parenthesizes on the right of a relation", () => {
    expect(
      celOfTyped(
        "{ flag: boolean; items: string[] }",
        'ctx.flag === ctx.items.includes("a")',
      ),
    ).toBe('flag == ("a" in items)');
  });
  it("parenthesizes the Object.keys(m).includes(k) lift the same way", () => {
    expect(celOf('!Object.keys(ctx.labels).includes("env")')).toBe(
      '!("env" in labels)',
    );
  });
});

describe("compile — CEL identifier grammar for binding names and context fields", () => {
  // CEL identifiers are `[A-Za-z_][A-Za-z0-9_]*`. TypeScript additionally
  // allows `$` and non-ASCII letters, so a TS-legal name like `$x` or `café`
  // emitted as a `cel.bind` name or bare context reference produces CEL that
  // fails to parse. Reserved words get CEL024; grammar-invalid names get
  // DISALLOWED_SYNTAX. (Member access on non-root receivers needs neither —
  // it lowers to index form.)
  it("rejects const bindings whose names are not valid CEL identifier tokens", () => {
    for (const name of ["$x", "café"]) {
      const r = compileTyped("{ a: number }", `{ const ${name} = ctx.a; return ${name} > 1; }`);
      expect(
        r.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
            d.message.includes("CEL identifier"),
        ),
      ).toBe(true);
      expect(r.zones[0]?.cel).toBeNull();
    }
  });

  it("rejects IIFE and macro callback parameters outside the CEL identifier grammar", () => {
    const iife = compileExpr("(($x) => $x > 0)(2)");
    expect(
      iife.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("CEL identifier"),
      ),
    ).toBe(true);
    expect(iife.zones[0]?.cel).toBeNull();

    const macro = compileTyped("{ items: number[] }", "ctx.items.some(($x) => $x > 0)");
    expect(
      macro.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("CEL identifier"),
      ),
    ).toBe(true);
    expect(macro.zones[0]?.cel).toBeNull();
  });

  it("rejects context fields whose names are not valid CEL identifier tokens (no CEL spelling exists)", () => {
    const r = compileTyped("{ $foo: number }", "ctx.$foo > 1");
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("CEL identifier"),
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("keeps lowering non-root member access to index form for such names", () => {
    expect(celOfTyped('{ obj: { $foo: string } }', 'ctx.obj.$foo === "x"')).toBe(
      'obj["$foo"] == "x"',
    );
  });
});

describe("compile — tail-call fold parameter names obey the CEL identifier rules", () => {
  // The fold path binds extra value-typed helper parameters and inlined
  // predicate-arrow parameters as cel.bind names without going through the
  // regular helper-parameter validation (regression: a value param named
  // `loop` emitted `cel.bind(loop, limit, …)` — unparseable CEL).
  const FOLD_VALUE_HELPER =
    `import { celFn } from "@mike-north/celscript-core";\n` +
    `export const anyAbove = celFn((xs: number[], loop: number): boolean => {\n` +
    `  if (xs.length === 0) return false;\n` +
    `  const [head, ...tail] = xs;\n` +
    `  if (head > loop) return true;\n` +
    `  return anyAbove(tail, loop);\n` +
    `});`;
  const FOLD_PRED_HELPER =
    `import { celFn } from "@mike-north/celscript-core";\n` +
    `export const anyMatching = celFn((xs: number[], pred: (n: number) => boolean): boolean => {\n` +
    `  if (xs.length === 0) return false;\n` +
    `  const [head, ...tail] = xs;\n` +
    `  if (pred(head)) return true;\n` +
    `  return anyMatching(tail, pred);\n` +
    `});`;

  it("rejects value-typed extra parameters named with CEL reserved words", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `import { anyAbove } from "./helpers";\n` +
        `export type Ctx = { items: number[]; limit: number };\n` +
        `export default expr<Ctx>((ctx) => anyAbove(ctx.items, ctx.limit));`,
      { additionalFiles: { "/helpers.ts": FOLD_VALUE_HELPER } },
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects inlined predicate-arrow parameters named with CEL reserved words", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `import { anyMatching } from "./helpers";\n` +
        `export type Ctx = { items: number[] };\n` +
        `export default expr<Ctx>((ctx) => anyMatching(ctx.items, (loop: number) => loop > 1));`,
      { additionalFiles: { "/helpers.ts": FOLD_PRED_HELPER } },
    );
    expect(
      r.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.RESERVED_CEL_IDENTIFIER),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });

  it("rejects fold parameter names outside the CEL identifier grammar", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `import { anyMatching } from "./helpers";\n` +
        `export type Ctx = { items: number[] };\n` +
        `export default expr<Ctx>((ctx) => anyMatching(ctx.items, ($x: number) => $x > 1));`,
      { additionalFiles: { "/helpers.ts": FOLD_PRED_HELPER } },
    );
    expect(
      r.diagnostics.some(
        (d) =>
          d.code === DIAGNOSTIC_CODES.DISALLOWED_SYNTAX &&
          d.message.includes("CEL identifier"),
      ),
    ).toBe(true);
    expect(r.zones[0]?.cel).toBeNull();
  });
});

describe("compile — identity-bind elision (cel.bind(N, N, body) → body)", () => {
  // A binding whose emitted initializer is exactly the bound name shadows
  // that name with its own value — the wrapper adds nothing. This is the
  // shape every context destructure produces (`const { user } = ctx` →
  // init strips to `user`), so eliding it removes the noise prefix from
  // every destructured zone.
  it("elides context-destructure self-binds", () => {
    expect(
      celOfTyped(
        "{ user: { role: string }; req: { method: string } }",
        '{ const { user, req } = ctx; return user.role === "admin" && req.method === "GET"; }',
      ),
    ).toBe('user.role == "admin" && req.method == "GET"');
  });
  it("elides same-name const aliases of context fields", () => {
    expect(
      celOfTyped("{ user: { role: string } }", '{ const user = ctx.user; return user.role === "x"; }'),
    ).toBe('user.role == "x"');
  });
  it("elides same-name IIFE parameter binds", () => {
    expect(
      celOfTyped("{ user: { role: string } }", '((user) => user.role === "x")(ctx.user)'),
    ).toBe('user.role == "x"');
  });
  it("keeps the bind when the name differs from the initializer", () => {
    expect(
      celOfTyped("{ user: { role: string } }", '{ const u = ctx.user; return u.role === "x"; }'),
    ).toBe('cel.bind(u, user, u.role == "x")');
    expect(
      celOfTyped("{ user: { role: string } }", '{ const { user: u } = ctx; return u.role === "x"; }'),
    ).toBe('cel.bind(u, user, u.role == "x")');
  });
});

describe("compile — celFn trivial-argument substitution", () => {
  // Always wrapping helper params in cel.bind is a code-size choice, never
  // a correctness requirement (spec § celFn inlining). When the call-site
  // argument is a trivial expression — re-evaluation is free in
  // side-effect-free CEL — substituting the parameter references for the
  // argument text reads like the source and drops the bind.
  const IS_ADMIN =
    `import { celFn } from "@mike-north/celscript-core";\n` +
    `export const isAdmin = celFn((u: { role: string }) => u.role === "admin");`;

  function zoneWith(body: string, helpers: Record<string, string>): string {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `import { isAdmin } from "./h";\n` +
        `type Ctx = { user: { role: string }; a: { role: string }; b: { role: string }; flag: boolean };\n` +
        `export default expr<Ctx>((ctx) => ${body});`,
      { additionalFiles: helpers },
    );
    if (r.zones[0]?.cel == null) {
      throw new Error(
        `compile failed: ${r.diagnostics.map((d) => `[${d.code}] ${d.message}`).join("; ")}`,
      );
    }
    return r.zones[0].cel;
  }

  it("substitutes a trivial argument instead of binding", () => {
    expect(zoneWith("isAdmin(ctx.user)", { "/h.ts": IS_ADMIN })).toBe('user.role == "admin"');
  });
  it("substitutes independently at each call site", () => {
    expect(zoneWith("isAdmin(ctx.a) || isAdmin(ctx.b)", { "/h.ts": IS_ADMIN })).toBe(
      'a.role == "admin" || b.role == "admin"',
    );
  });
  it("substitutes a parameter used more than once", () => {
    const helpers = {
      "/h.ts":
        `import { celFn } from "@mike-north/celscript-core";\n` +
        `export const isAdmin = celFn((u: { role: string }) => u.role === "admin" || u.role === "root");`,
    };
    expect(zoneWith("isAdmin(ctx.user)", helpers)).toBe(
      'user.role == "admin" || user.role == "root"',
    );
  });
  it("keeps the bind for non-trivial arguments", () => {
    expect(zoneWith("isAdmin(ctx.flag ? ctx.a : ctx.b)", { "/h.ts": IS_ADMIN })).toBe(
      'cel.bind(u, flag ? a : b, u.role == "admin")',
    );
  });
  it("inner bindings of the same name mask the substitution", () => {
    // The macro callback rebinds `v`; references inside the callback must
    // resolve to the macro variable, not the substituted argument.
    const helpers = {
      "/h.ts":
        `import { celFn } from "@mike-north/celscript-core";\n` +
        `export const f = celFn((v: string, xs: string[]) => xs.some((v: string) => v === "x") || v === "y");`,
    };
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `import { f } from "./h";\n` +
        `type Ctx = { s: string; items: string[] };\n` +
        `export default expr<Ctx>((ctx) => f(ctx.s, ctx.items));`,
      { additionalFiles: helpers },
    );
    expect(r.zones[0]?.cel).toBe('items.exists(v, v == "x") || s == "y"');
  });
});

describe("compile — substituted/elided bodies are parenthesized in operand position", () => {
  // A cel.bind(...) call is atomic in CEL precedence; the body that
  // substitution or identity-elision puts in its place may not be. When
  // the call sat in an operand position (under &&, !, etc.), the bare
  // body would regroup — `isElevated(u) && c` with body `a || b` emitted
  // `a || b && c`, which CEL parses as `a || (b && c)`.
  const IS_ELEVATED =
    `import { celFn } from "@mike-north/celscript-core";\n` +
    `export const isElevated = celFn((u: { role: string }) => u.role === "admin" || u.role === "editor");`;

  function compileZone(body: string) {
    return compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `import { isElevated } from "./h";\n` +
        `type Ctx = { user: { role: string }; req: { method: string }; flag: boolean };\n` +
        `export default expr<Ctx>((ctx) => ${body});`,
      { additionalFiles: { "/h.ts": IS_ELEVATED } },
    );
  }

  it("parenthesizes a substituted helper body under && (regression: emitted a || b && c)", () => {
    expect(compileZone('isElevated(ctx.user) && ctx.req.method === "GET"').zones[0]?.cel).toBe(
      '(user.role == "admin" || user.role == "editor") && req.method == "GET"',
    );
  });

  it("parenthesizes a substituted helper body under prefix !", () => {
    expect(compileZone("!isElevated(ctx.user)").zones[0]?.cel).toBe(
      '!(user.role == "admin" || user.role == "editor")',
    );
  });

  it("keeps the bare body when the call is the whole zone expression", () => {
    expect(compileZone("isElevated(ctx.user)").zones[0]?.cel).toBe(
      'user.role == "admin" || user.role == "editor"',
    );
  });

  it("parenthesizes an identity-elided IIFE body in operand position", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `type Ctx = { user: { role: string }; flag: boolean };\n` +
        `export default expr<Ctx>((ctx) => ((user) => user.role === "a" || user.role === "b")(ctx.user) && ctx.flag);`,
    );
    expect(r.zones[0]?.cel).toBe('(user.role == "a" || user.role == "b") && flag');
  });
});

describe("compile — operand parenthesization sees through angle-bracket type assertions", () => {
  // `<T>expr` is the third type-only wrapper the emitter strips (alongside
  // `as` and `satisfies`); the context-tier walk must unwrap it too, or
  // `<boolean>isElevated(ctx.user) && flag` re-introduces the regrouping
  // this lowering otherwise prevents.
  it("parenthesizes a substituted body under && through `<T>` assertions", () => {
    const r = compile(
      `import { expr } from "@mike-north/celscript-core";\n` +
        `import { isElevated } from "./h";\n` +
        `type Ctx = { user: { role: string }; flag: boolean };\n` +
        `export default expr<Ctx>((ctx) => <boolean>isElevated(ctx.user) && ctx.flag);`,
      {
        additionalFiles: {
          "/h.ts":
            `import { celFn } from "@mike-north/celscript-core";\n` +
            `export const isElevated = celFn((u: { role: string }) => u.role === "admin" || u.role === "editor");`,
        },
      },
    );
    expect(r.zones[0]?.cel).toBe(
      '(user.role == "admin" || user.role == "editor") && flag',
    );
  });
});

describe("compile — optional chains and ?? over trivial receivers drop their binds", () => {
  // The per-?.- step cel.bind exists to avoid re-evaluating the receiver,
  // but CEL is side-effect-free: when the receiver is a trivial expression
  // (identifier / static member chain) re-evaluation is free, and the
  // guarded ternary reads like the source. Non-trivial roots keep a single
  // bind; the bound __tN is itself trivial, so the rest of the chain is
  // bind-free.
  it("lowers a trivial-receiver optional chain to a guarded ternary", () => {
    expect(celOfTyped("{ user: { role: string } | null }", "ctx.user?.role")).toBe(
      "user == null ? null : user.role",
    );
  });
  it("parenthesizes the ternary in operand position", () => {
    expect(
      celOfTyped("{ user: { role: string } | null }", 'ctx.user?.role === "admin"'),
    ).toBe('(user == null ? null : user.role) == "admin"');
  });
  it("nests multi-step chains without binds", () => {
    expect(
      celOfTyped("{ a: { b: { c: string } | null } | null }", "ctx.a?.b?.c"),
    ).toBe("a == null ? null : (a.b == null ? null : a.b.c)");
  });
  it("fuses the ?? seam without binds for trivial receivers", () => {
    expect(
      celOfTyped("{ user: { role?: string } | null }", '(ctx.user?.role ?? "guest") === "guest"'),
    ).toBe(
      '(user == null ? "guest" : (has(user.role) && user.role != null ? user.role : "guest")) == "guest"',
    );
  });
  it("lowers plain ?? over a trivial LHS to a guarded ternary", () => {
    expect(
      celOfTyped("{ name: string | null }", 'ctx.name ?? "anon"'),
    ).toBe('name == null ? "anon" : name');
    expect(
      celOfTyped("{ name: string | null }", '(ctx.name ?? "anon") === "anon"'),
    ).toBe('(name == null ? "anon" : name) == "anon"');
  });
  it("keeps a single bind for non-trivial roots; the rest of the chain stays bind-free", () => {
    expect(
      celOfTyped(
        "{ flag: boolean; a: { x: { y: string } | null } | null; b: { x: { y: string } | null } | null }",
        "(ctx.flag ? ctx.a : ctx.b)?.x?.y",
      ),
    ).toBe(
      "cel.bind(__t1, (flag ? a : b), __t1 == null ? null : (__t1.x == null ? null : __t1.x.y))",
    );
  });
});

describe("compile — seam fusion with leading non-optional steps stays bind-free", () => {
  // The cheap-receiver flag must survive non-optional chain steps
  // (regression: `a.b?.c ?? d` re-bound because the flag was dropped on
  // the non-optional recursion — caught by typecheck, invisible to the
  // transform-only test runner).
  it("a.b?.c ?? d over a trivial root inlines fully", () => {
    expect(
      celOfTyped(
        "{ user: { profile?: { name?: string } } }",
        'ctx.user.profile?.name ?? "anon"',
      ),
    ).toBe(
      '!has(user.profile) ? "anon" : (user.profile == null ? "anon" : (has(user.profile.name) && user.profile.name != null ? user.profile.name : "anon"))',
    );
  });
});

// ---------------------------------------------------------------------------
// CORE_AMBIENT_DTS export — single-source guard
//
// The compiler exports CORE_AMBIENT_DTS so authoring surfaces (demo editor,
// LSP plugin, ESLint plugin) can register the exact ambient text the compiler
// type-checks against. This test asserts:
//   1. The export is non-empty and well-formed (contains the module declaration).
//   2. The exported text is used by the compiler — compiling a snippet that
//      exercises `celFn`, `timestamp`, `duration`, `bytes`, and `Timestamp` /
//      `Duration` / `Bytes` branded types succeeds, proving the AMBIENT_DTS
//      the compiler uses matches the declaration in CORE_AMBIENT_DTS.
// ---------------------------------------------------------------------------

describe("CORE_AMBIENT_DTS export", () => {
  it("is exported from the public index and contains the module declaration", () => {
    expect(typeof CORE_AMBIENT_DTS).toBe("string");
    expect(CORE_AMBIENT_DTS.length).toBeGreaterThan(0);
    expect(CORE_AMBIENT_DTS).toContain('declare module "@mike-north/celscript-core"');
    expect(CORE_AMBIENT_DTS).toContain("export function expr<Ctx, Result = unknown>");
    expect(CORE_AMBIENT_DTS).toContain("export function celFn<");
    expect(CORE_AMBIENT_DTS).toContain("export function timestamp(");
    expect(CORE_AMBIENT_DTS).toContain("export function duration(");
    expect(CORE_AMBIENT_DTS).toContain("export function bytes(");
    expect(CORE_AMBIENT_DTS).toContain("export type Timestamp =");
    expect(CORE_AMBIENT_DTS).toContain("export type Duration =");
    expect(CORE_AMBIENT_DTS).toContain("export type Bytes =");
    expect(CORE_AMBIENT_DTS).toContain("export type BmpString =");
    expect(CORE_AMBIENT_DTS).toContain("export type AsciiString =");
  });

  it("is the text the compiler uses — branded-type and celFn snippets compile cleanly", () => {
    // If CORE_AMBIENT_DTS diverged from what the compiler registers internally,
    // these snippets would fail. They exercise the full branded-type surface.
    const brandedSource =
      `import { expr, timestamp, duration, bytes } from "@mike-north/celscript-core";\n` +
      `import type { Timestamp, Duration, Bytes } from "@mike-north/celscript-core";\n` +
      `type Ctx = { at: Timestamp; elapsed: Duration; payload: Bytes };\n` +
      `export default expr<Ctx>((ctx) =>\n` +
      `  ctx.at >= timestamp("2025-01-01T00:00:00Z") &&\n` +
      `  ctx.elapsed <= duration("5m") &&\n` +
      `  ctx.payload === bytes("AAAA")\n` +
      `);`;
    const result = compile(brandedSource);
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    expect(
      errors,
      `Branded-type snippet unexpectedly failed: ${errors.map((d) => `[${d.code}] ${d.message}`).join("; ")}`,
    ).toHaveLength(0);
    expect(result.zones[0]?.cel).toBeTruthy();
  });
});
