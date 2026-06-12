/**
 * Tests for the compiler's sourcemap output.
 *
 * Each expected source position is derived from the input source shape —
 * the offset of a specific substring inside the test harness's source
 * template — not captured from compiler output. A failing assertion is a
 * bug in the compiler, not a fixture to regenerate.
 *
 * @see https://sourcemaps.info/spec.html — Source Map v3 specification
 * @see spec/20-lowering.md § 20.7 — determinism contract (sourcemap clause)
 */
import { decode } from "@jridgewell/sourcemap-codec";
import { describe, expect, it } from "vitest";
import { compile } from "./index.js";
import type { SourceMap, SourceMapEntry } from "./sourcemap.js";

/** Single-zone harness mirroring compile.test.ts's `compileExpr`. */
function compileExpr(expr: string) {
  const source = `import { expr } from "@mike-north/celscript-core";\nexport default expr((ctx) => ${expr});`;
  return { source, result: compile(source) };
}

/** Typed-context harness mirroring compile.test.ts's `compileTyped`. */
function compileTyped(ctxType: string, body: string) {
  const source =
    `import { expr } from "@mike-north/celscript-core";\n` +
    `type Ctx = ${ctxType};\n` +
    `export default expr<Ctx>((ctx) => ${body});`;
  return { source, result: compile(source) };
}

/** Offset of an exact substring; throws if not unique enough to be useful. */
function offsetOf(source: string, needle: string, occurrence = 0): number {
  let from = 0;
  for (let i = 0; i <= occurrence; i++) {
    const idx = source.indexOf(needle, from);
    if (idx < 0) throw new Error(`needle ${JSON.stringify(needle)} not found (occurrence ${String(occurrence)})`);
    if (i === occurrence) return idx;
    from = idx + 1;
  }
  throw new Error("unreachable");
}

/** {start, end, file} for the substring's first occurrence. */
function rangeOf(
  source: string,
  needle: string,
  opts?: { occurrence?: number; file?: string },
) {
  const start = offsetOf(source, needle, opts?.occurrence ?? 0);
  return {
    start,
    end: start + needle.length,
    file: opts?.file ?? "/input.ts",
  };
}

/** Look up the most-specific entry at a CEL offset. */
function lookup(map: SourceMap, celOffset: number): SourceMapEntry {
  const e = map.lookup(celOffset);
  if (!e) throw new Error(`no entry at cel offset ${String(celOffset)}`);
  return e;
}

describe("sourcemap — identity-mapped tokens", () => {
  it("maps a leaf identifier to its TS range", () => {
    const { source, result } = compileExpr("ctx.a + ctx.b");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");
    expect(zone.cel).toBe("a + b");

    // Leaf "a" in CEL maps to leaf identifier `a` in TS (most-specific
    // entry wins on TS-width tiebreaker over its containing PropertyAccess).
    // Locate `a` via the unique `.a` substring rather than scanning for
    // bare `a` (which occurs inside "default", "expr", etc.).
    const dotA = source.indexOf(".a");
    const eA = lookup(zone.sourceMap, 0); // CEL offset 0 = "a"
    expect(eA.ts.file).toBe("/input.ts");
    expect(eA.ts.start).toBe(dotA + 1);
    expect(eA.ts.end).toBe(dotA + 2);
    expect(eA.synthetic).toBe(false);

    const dotB = source.indexOf(".b");
    const eB = lookup(zone.sourceMap, 4); // CEL offset 4 = "b"
    expect(eB.ts.start).toBe(dotB + 1);
    expect(eB.ts.end).toBe(dotB + 2);
    expect(eB.synthetic).toBe(false);
  });

  it("maps the operator span to the containing BinaryExpression", () => {
    const { source, result } = compileExpr("ctx.a + ctx.b");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");

    // CEL offset 2 is "+" in "a + b". Only the outer BinaryExpression wrap
    // covers it — the leaves cover only the "a" and "b" positions.
    const e = lookup(zone.sourceMap, 2);
    const expected = rangeOf(source, "ctx.a + ctx.b");
    expect(e.ts.start).toBe(expected.start);
    expect(e.ts.end).toBe(expected.end);
    expect(e.synthetic).toBe(false);
  });

  it("maps a numeric literal to its full TS range", () => {
    // `42` is a standalone integer literal (not in a comparison/bitwise/index/int()-arg
    // context) so it emits as `42.0` per option B. The CEL string is therefore
    // "42.0"; all four characters map back to the TS `42` literal range.
    const { source, result } = compileExpr("42");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");
    expect(zone.cel).toBe("42.0");

    const lit = rangeOf(source, "42");
    const e0 = lookup(zone.sourceMap, 0);
    const e1 = lookup(zone.sourceMap, 1);
    expect(e0.ts.start).toBe(lit.start);
    expect(e0.ts.end).toBe(lit.end);
    expect(e1.ts.start).toBe(lit.start);
    expect(e1.ts.end).toBe(lit.end);
  });
});

describe("sourcemap — optional chain (cel.bind lift)", () => {
  it("maps the synthesized guard scaffolding as synthetic anchored to the lifted expression", () => {
    const { source, result } = compileExpr("ctx.a?.b");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");
    expect(zone.cel).toBe("a == null ? null : a.b");

    // The ` == null ? null : ` guard scaffolding has no 1:1 TS character;
    // it is covered only by the synthetic chain wrap, whose widest entry
    // is the lifted expression itself. Look up inside `== null`.
    const eWrap = lookup(zone.sourceMap, zone.cel.indexOf("== null"));
    const lifted = rangeOf(source, "ctx.a?.b");
    expect(eWrap.ts.start).toBe(lifted.start);
    expect(eWrap.ts.end).toBe(lifted.end);
    expect(eWrap.synthetic).toBe(true);
  });

  it("maps the receiver portion to the receiver's TS range", () => {
    const { source, result } = compileExpr("ctx.a?.b");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");
    expect(zone.cel).toBe("a == null ? null : a.b");

    // CEL: "a == null ? null : a.b" — the guard repeats the trivial
    // receiver, so BOTH `a` occurrences (offsets 0 and 19) map to the
    // receiver's TS range.
    const dotA = source.indexOf(".a");
    for (const receiverPos of [0, zone.cel.indexOf("a.b")]) {
      const e = lookup(zone.sourceMap, receiverPos);
      expect(e.ts.start).toBe(dotA + 1);
      expect(e.ts.end).toBe(dotA + 2);
      expect(e.synthetic).toBe(false);
    }
  });

  it("maps the property-name access portion (.b) to the .b TS range", () => {
    const { source, result } = compileExpr("ctx.a?.b");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");

    // CEL ends with "__t1.b)" — the `b` at the second-to-last char.
    const bPos = zone.cel.lastIndexOf("b");
    const e = lookup(zone.sourceMap, bPos);
    const dotB = source.indexOf("?.b") + 2; // position of `b`
    expect(e.ts.start).toBe(dotB);
    expect(e.ts.end).toBe(dotB + 1);
    expect(e.synthetic).toBe(false);
  });

  it("marks the synthesized __t bind name as synthetic (non-trivial root keeps a bind)", () => {
    // Trivial receivers no longer bind; a non-trivial root (here a
    // nullish-coalescing expression) still does, and its __t name remains
    // synthetic.
    const { result } = compileExpr("(ctx.a ?? ctx.b)?.x");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");
    expect(zone.cel).toBe(
      "cel.bind(__t1, (a == null ? b : a), __t1 == null ? null : __t1.x)",
    );

    const tPos = zone.cel.indexOf("__t1 == null");
    const e = lookup(zone.sourceMap, tPos);
    expect(e.synthetic).toBe(true);
  });
});

describe("sourcemap — nullish coalescing fusion", () => {
  it("maps the fused-form fallback to the RHS expression", () => {
    const { source, result } = compileExpr("ctx.a?.b ?? 0");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");

    // The fallback `0` appears twice in the fused CEL (once per null check
    // in the chain). Both should map back to the `0` literal's TS range.
    // Per option B, the standalone integer `0` emits as `0.0` in CEL.
    const fallback = rangeOf(source, " ?? 0");
    const zeroPos = fallback.start + 4; // position of `0` in TS
    const firstFallbackInCel = zone.cel.indexOf("? 0.0 :");
    expect(firstFallbackInCel).toBeGreaterThan(-1);
    const e = lookup(zone.sourceMap, firstFallbackInCel + 2);
    expect(e.ts.start).toBe(zeroPos);
    expect(e.ts.end).toBe(zeroPos + 1);
  });
});

describe("sourcemap — for-of macro lift", () => {
  it("maps iterable, bound name, and predicate to their distinct source tokens", () => {
    const body =
      `{\n` +
      `  for (const x of ctx.xs) {\n` +
      `    if (x > ctx.t) return true;\n` +
      `  }\n` +
      `  return false;\n` +
      `}`;
    const { source, result } = compileTyped("{ xs: number[]; t: number }", body);
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error(`compile failed: ${JSON.stringify(result.diagnostics)}`);
    expect(zone.cel).toBe("xs.exists(x, x > t)");

    // Iterable: `ctx.xs` lowered to `xs` at CEL offset 0. The leaf
    // identifier `xs` (TS range of just `xs`, not `ctx.xs`) wins on
    // TS-width tiebreaker.
    const dotXs = source.indexOf(".xs");
    const eIterable = lookup(zone.sourceMap, 0);
    expect(eIterable.ts.start).toBe(dotXs + 1);
    expect(eIterable.ts.end).toBe(dotXs + 3);
    expect(eIterable.synthetic).toBe(false);

    // Bound name: `x` at CEL offset 10 maps to the loop variable identifier.
    const loopVarPos = source.indexOf("const x of") + "const ".length;
    const eBoundName = lookup(zone.sourceMap, 10);
    expect(eBoundName.ts.start).toBe(loopVarPos);
    expect(eBoundName.ts.end).toBe(loopVarPos + 1);

    // Predicate body: `x > t` at CEL offset 13.
    const predicateRange = rangeOf(source, "x > ctx.t");
    const ePredicate = lookup(zone.sourceMap, 14); // ">" — covered only by the predicate wrap
    expect(ePredicate.ts.start).toBe(predicateRange.start);
    expect(ePredicate.ts.end).toBe(predicateRange.end);
  });

  it("marks the .exists( macro skeleton as synthetic", () => {
    const body =
      `{\n` +
      `  for (const x of ctx.xs) {\n` +
      `    if (x > ctx.t) return true;\n` +
      `  }\n` +
      `  return false;\n` +
      `}`;
    const { result } = compileTyped("{ xs: number[]; t: number }", body);
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");

    // ".exists(" spans CEL offsets 2..10. Punctuation inside (",", " ")
    // is covered by the synthetic-anchor wrap over the whole macro.
    const eMacro = lookup(zone.sourceMap, 5); // inside ".exists("
    expect(eMacro.synthetic).toBe(true);
  });
});

describe("sourcemap — cross-file celFn helper inlining", () => {
  it("preserves helper-file positions in the sourcemap", () => {
    const helperFile = `import { celFn } from "@mike-north/celscript-core";\nexport const isHot = celFn((n: number) => n > 100);\n`;
    const zoneSource =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `import { isHot } from "./helpers";\n` +
      `export default expr<{ x: number }>((ctx) => isHot(ctx.x));\n`;

    const result = compile(zoneSource, {
      additionalFiles: { "/helpers.ts": helperFile },
    });
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error(`compile failed: ${JSON.stringify(result.diagnostics)}`);
    // The trivial argument `ctx.x` is substituted for the parameter, so
    // the helper inlines without a bind.
    expect(zone.cel).toBe("x > 100");

    // The helper body span "x > 100" in CEL must map to the corresponding
    // "n > 100" text in the HELPER file. Pick the ">" offset (CEL body+2)
    // — that's only covered by the BinaryExpression wrap over the whole
    // helper body, not by any leaf.
    const helperBodyOffset = helperFile.indexOf("n > 100");
    const e = lookup(zone.sourceMap, 2); // ">" — only the BinaryExpression wrap covers this
    expect(e.ts.file).toBe("/helpers.ts");
    expect(e.ts.start).toBe(helperBodyOffset);
    expect(e.ts.end).toBe(helperBodyOffset + "n > 100".length);

    // The substituted occurrence `x` (CEL offset 0) maps to the call-site
    // argument `ctx.x` in the ZONE file — sourcemaps serve runtime-error
    // attribution, and the substituted text is the argument's value source.
    const eArg = lookup(zone.sourceMap, 0);
    expect(eArg.ts.file).toBe("/input.ts");
    expect(eArg.ts.start).toBe(zoneSource.indexOf("ctx.x"));
    expect(eArg.ts.end).toBe(zoneSource.indexOf("ctx.x") + "ctx.x".length);

    // Both files appear in `sources`, lexicographically sorted.
    expect(zone.sourceMap.sources).toEqual(["/helpers.ts", "/input.ts"]);
  });
});

describe("sourcemap — zone offset independence", () => {
  // celscript currently extracts the default-exported zone only — additional
  // `export const` calls aren't recognized as zones — so true multi-zone
  // tests can't be authored yet. This block instead verifies that per-zone
  // offsets are zone-local (built fresh from the body), not driven by the
  // broader source file's offsets.
  it("uses zone-local CEL offsets independent of body's offset in the source", () => {
    const source =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `export default expr<{ a: number }>((ctx) => ctx.a + 1);\n` +
      `export const other = expr<{ b: number }>((ctx) => ctx.b * 2);\n`;
    const result = compile(source);
    // celscript currently extracts the default-exported zone only — additional
    // `export const` calls aren't recognized as zones. So this test verifies
    // single-zone behavior with a longer file: per-zone map offsets are
    // independent from the broader source's offsets (CEL is built fresh).
    expect(result.zones).toHaveLength(1);
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");
    // `1` is an arithmetic operand (not comparison/bitwise/index/int()-arg) → 1.0.
    expect(zone.cel).toBe("a + 1.0");
    // CEL offset 4 = first char of "1.0" maps to the `1` literal in the zone's body.
    const e = lookup(zone.sourceMap, 4);
    expect(e.ts.start).toBe(source.indexOf("+ 1") + 2);
    expect(e.ts.end).toBe(e.ts.start + 1);
  });
});

describe("sourcemap — lookup() semantics", () => {
  it("returns the smallest containing entry (TS-width tiebreaker)", () => {
    const { source, result } = compileExpr("ctx.a + ctx.b");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");

    // Offset 0 is covered by three entries:
    //   - outer BinaryExpression wrap  (CEL [0,5), TS [.., 13 wide])
    //   - ctx.a PropertyAccess entry   (CEL [0,1), TS [.., 5 wide])
    //   - `a` Identifier entry         (CEL [0,1), TS [.., 1 wide])
    // The Identifier is most-specific in both spaces and must win.
    const dotA = source.indexOf(".a");
    const e = lookup(zone.sourceMap, 0);
    expect(e.ts.end - e.ts.start).toBe(1);
    expect(e.ts.start).toBe(dotA + 1);
  });

  it("returns undefined for offsets outside the CEL string", () => {
    const { result } = compileExpr("42");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");
    expect(zone.sourceMap.lookup(-1)).toBeUndefined();
    // Exact upper edge: cel.length is the first offset OUTSIDE the
    // half-open interval [celStart, celEnd). Pinned to catch an
    // off-by-one (>=  vs >) regression in lookup.
    expect(zone.sourceMap.lookup(zone.cel.length)).toBeUndefined();
    expect(zone.sourceMap.lookup(99)).toBeUndefined();
  });
});

describe("sourcemap — findCelSpans()", () => {
  it("returns every CEL span derived from a TS range", () => {
    const { source, result } = compileExpr("ctx.a?.b");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");

    // Query for the lifted expression `ctx.a?.b` — should return the outer
    // synthetic wrap (and any nested entries that overlap).
    const spans = zone.sourceMap.findCelSpans(rangeOf(source, "ctx.a?.b"));
    expect(spans.length).toBeGreaterThan(0);
    // At least one span is the synthetic outer wrap covering the whole CEL.
    const outer = spans.find((s) => s.celStart === 0 && s.celEnd === zone.cel?.length);
    expect(outer).toBeDefined();
    expect(outer?.synthetic).toBe(true);
  });

  it("returns no spans for a TS range with no overlap", () => {
    const { result } = compileExpr("ctx.a + ctx.b");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");

    // A TS range way past EOF has no overlap.
    const spans = zone.sourceMap.findCelSpans({
      start: 9999,
      end: 10000,
      file: "/input.ts",
    });
    expect(spans).toEqual([]);
  });

  it("filters by file", () => {
    const helperFile = `import { celFn } from "@mike-north/celscript-core";\nexport const isHot = celFn((n: number) => n > 100);\n`;
    const zoneSource =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `import { isHot } from "./helpers";\n` +
      `export default expr<{ x: number }>((ctx) => isHot(ctx.x));\n`;
    const result = compile(zoneSource, {
      additionalFiles: { "/helpers.ts": helperFile },
    });
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");

    // The helper-body range "n > 100" lives in the helper file.
    const helperRange = {
      start: helperFile.indexOf("n > 100"),
      end: helperFile.indexOf("n > 100") + "n > 100".length,
      file: "/helpers.ts",
    };
    const spansHelper = zone.sourceMap.findCelSpans(helperRange);
    expect(spansHelper.length).toBeGreaterThan(0);
    for (const s of spansHelper) expect(s.ts.file).toBe("/helpers.ts");

    // Same numeric range but wrong file returns nothing.
    const spansWrongFile = zone.sourceMap.findCelSpans({
      ...helperRange,
      file: "/input.ts",
    });
    expect(spansWrongFile).toEqual([]);
  });
});

describe("sourcemap — Source Map v3 serialization", () => {
  it("emits a valid v3 envelope with version, sources, sourcesContent, names, mappings", () => {
    const { source, result } = compileExpr("ctx.a + ctx.b");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");

    const v3 = zone.sourceMap.toV3();
    expect(v3.version).toBe(3);
    expect(v3.file).toBe("zone-0.cel");
    expect(v3.sources).toEqual(["/input.ts"]);
    expect(v3.sourcesContent).toEqual([source]);
    expect(v3.names).toEqual([]);
    expect(typeof v3.mappings).toBe("string");
    expect(v3.mappings.length).toBeGreaterThan(0);
  });

  it("round-trips via @jridgewell/sourcemap-codec decode", () => {
    const { source, result } = compileExpr("ctx.a + ctx.b");
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");

    const v3 = zone.sourceMap.toV3();
    const decoded = decode(v3.mappings);

    // CEL has no newlines, so there's exactly one decoded "line".
    expect(decoded).toHaveLength(1);
    const segments = decoded[0];
    if (!segments) throw new Error("missing decoded line 0");
    // At least three segments: leaf "a" at offset 0, operator span at 1
    // or 2, and leaf "b" at offset 4. (Exact count depends on segment
    // coalescing — we don't pin it.)
    expect(segments.length).toBeGreaterThanOrEqual(3);

    // First segment must map CEL column 0 to source[0] (/input.ts) at
    // line 1 (after the import-line), at the column of the leaf `a`.
    const dotA = source.indexOf(".a");
    const lineBreak = source.indexOf("\n");
    const expectedLine = 1; // body lives on line 1 (0-indexed)
    const expectedCol = dotA + 1 - (lineBreak + 1);
    const first = segments[0];
    if (!first || first.length < 4) throw new Error("first segment missing source mapping");
    expect(first[0]).toBe(0); // generated column
    expect(first[1]).toBe(0); // sources index
    expect(first[2]).toBe(expectedLine);
    expect(first[3]).toBe(expectedCol);
  });

  it("includes both files in sources when celFn helper is inlined", () => {
    const helperFile = `import { celFn } from "@mike-north/celscript-core";\nexport const isHot = celFn((n: number) => n > 100);\n`;
    const zoneSource =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `import { isHot } from "./helpers";\n` +
      `export default expr<{ x: number }>((ctx) => isHot(ctx.x));\n`;
    const result = compile(zoneSource, {
      additionalFiles: { "/helpers.ts": helperFile },
    });
    const zone = result.zones[0];
    if (zone?.cel == null) throw new Error("compile failed");

    const v3 = zone.sourceMap.toV3();
    expect(v3.sources).toEqual(["/helpers.ts", "/input.ts"]);
    expect(v3.sourcesContent).toEqual([helperFile, zoneSource]);
  });
});

function firstZoneMap(result: ReturnType<typeof compile>): SourceMap {
  const zone = result.zones[0];
  if (!zone) throw new Error("no zone");
  return zone.sourceMap;
}

describe("sourcemap — determinism", () => {
  it("produces byte-identical entries on repeated compilation", () => {
    const input = "ctx.a?.b ?? 0";
    const first = firstZoneMap(compileExpr(input).result);
    const second = firstZoneMap(compileExpr(input).result);
    expect(JSON.stringify(first.entries)).toBe(JSON.stringify(second.entries));
    expect(first.toV3().mappings).toBe(second.toV3().mappings);
  });

  it("produces byte-identical entries across cross-file compilations", () => {
    const helperFile = `import { celFn } from "@mike-north/celscript-core";\nexport const isHot = celFn((n: number) => n > 100);\n`;
    const zoneSource =
      `import { expr } from "@mike-north/celscript-core";\n` +
      `import { isHot } from "./helpers";\n` +
      `export default expr<{ x: number }>((ctx) => isHot(ctx.x));\n`;
    const opts = { additionalFiles: { "/helpers.ts": helperFile } };
    const first = firstZoneMap(compile(zoneSource, opts));
    const second = firstZoneMap(compile(zoneSource, opts));
    expect(JSON.stringify(first.entries)).toBe(JSON.stringify(second.entries));
    expect(first.toV3().mappings).toBe(second.toV3().mappings);
  });
});

describe("sourcemap — error zones", () => {
  it("emits an empty sourceMap when the zone has compile errors", () => {
    const { result } = compileExpr("ctx == 1"); // CEL002 LOOSE_EQUALITY
    const zone = result.zones[0];
    expect(zone).toBeDefined();
    if (!zone) return;
    expect(zone.cel).toBeNull();
    expect(zone.sourceMap.entries).toEqual([]);
    expect(zone.sourceMap.sources).toEqual([]);
    expect(zone.sourceMap.toV3().mappings).toBe("");
    // First two probes a consumer is likely to make on an error-zone map
    // before noticing `cel === null`. Both must degrade safely.
    expect(zone.sourceMap.lookup(0)).toBeUndefined();
    expect(
      zone.sourceMap.findCelSpans({ start: 0, end: 100, file: "/input.ts" }),
    ).toEqual([]);
  });
});
