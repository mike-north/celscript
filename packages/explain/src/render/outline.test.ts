/**
 * Tests for renderOutline.
 *
 * All expected values are derived from the spec, not from program output.
 *
 * @see docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 */

import { describe, expect, it } from "vitest";
import type {
  AllOfClause,
  AnyOfClause,
  BooleanFieldClause,
  ComparisonClause,
  IfThenElseClause,
  ItemRefPhrase,
  LiteralPhrase,
  MembershipClause,
  NotClause,
  OpaqueClause,
  PathPhrase,
  PredicateClause,
  QuantifierClause,
  TsRange,
  WhereBindingClause,
} from "../types.js";
import type { RenderBlock } from "./render-tree.js";
import { renderOutline } from "./outline.js";

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

const R: TsRange = { start: 0, end: 0 };

function path(p: string): PathPhrase {
  return { kind: "path", path: p, templateId: "phrase.path", tsRange: R, simplified: [] };
}

function lit(v: string | number | boolean | null): LiteralPhrase {
  return { kind: "literal", value: v, templateId: "phrase.literal", tsRange: R, simplified: [] };
}

function itemRef(name: string): ItemRefPhrase {
  return { kind: "itemRef", name, templateId: "phrase.itemRef", tsRange: R, simplified: [] };
}

function eqClause(leftPath: string, rightVal: string | number | boolean | null): ComparisonClause {
  return {
    kind: "comparison",
    op: "eq",
    left: path(leftPath),
    right: lit(rightVal),
    flavor: "default",
    negated: false,
    templateId: "comparison.eq",
    tsRange: R,
    simplified: [],
  };
}

function membershipLitList(
  subjectPath: string,
  values: readonly string[],
  negated = false
): MembershipClause {
  return {
    kind: "membership",
    variant: "literal-list",
    negated,
    templateId: "membership.literal-list",
    subject: path(subjectPath),
    object: {
      kind: "literalList",
      templateId: "phrase.literal-list",
      tsRange: R,
      simplified: [],
      items: values.map((v) => lit(v)),
    },
    tsRange: R,
    simplified: [],
  };
}

function boolField(fieldPath: string, negated = false): BooleanFieldClause {
  return {
    kind: "booleanField",
    field: path(fieldPath),
    negated,
    templateId: "booleanField",
    tsRange: R,
    simplified: [],
  };
}

function opaque(source: string): OpaqueClause {
  return {
    kind: "opaque",
    source,
    reason: "test",
    templateId: "opaque",
    tsRange: R,
    simplified: [],
  };
}

// ---------------------------------------------------------------------------
// Helper assertions
// ---------------------------------------------------------------------------

function blockTexts(blocks: RenderBlock[]): string[] {
  return blocks.map((b) =>
    b.runs.map((r) => (r.style === "code" ? `\`${r.text}\`` : r.text)).join("")
  );
}

// ---------------------------------------------------------------------------
// Leaf clause rendering
// ---------------------------------------------------------------------------

describe("renderOutline — leaf clauses", () => {
  it("renders a comparison.eq leaf at indent 0", () => {
    const node = eqClause("user.role", "admin");
    const blocks = renderOutline(node);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.indent).toBe(0);
    // ⟨L⟩ is ⟨R⟩
    expect(blockTexts(blocks)[0]).toBe('`user.role` is `"admin"`');
  });

  it("renders a negated comparison.eq as 'is not'", () => {
    const node: ComparisonClause = {
      ...eqClause("user.role", "admin"),
      negated: true,
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe('`user.role` is not `"admin"`');
  });

  it("renders comparison.lt as 'is less than'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "lt",
      left: path("score"),
      right: lit(100),
      flavor: "default",
      negated: false,
      templateId: "comparison.lt",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`score` is less than `100`");
  });

  it("renders comparison.lt negated as 'is at least'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "lt",
      left: path("score"),
      right: lit(100),
      flavor: "default",
      negated: true,
      templateId: "comparison.lt",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`score` is at least `100`");
  });

  it("renders comparison.ge as 'is at least'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "ge",
      left: path("score"),
      right: lit(10),
      flavor: "default",
      negated: false,
      templateId: "comparison.ge",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`score` is at least `10`");
  });

  it("renders comparison.gt negated as 'is at most'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "gt",
      left: path("score"),
      right: lit(50),
      flavor: "default",
      negated: true,
      templateId: "comparison.gt",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`score` is at most `50`");
  });

  it("renders count flavor comparison.ge correctly", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "ge",
      left: {
        kind: "count",
        of: path("user.tags"),
        templateId: "phrase.count",
        tsRange: R,
        simplified: [],
      },
      right: lit(3),
      flavor: "count",
      negated: false,
      templateId: "comparison.count.ge",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`user.tags` has at least `3` items");
  });

  it("renders count flavor comparison.ge negated as 'fewer than'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "ge",
      left: {
        kind: "count",
        of: path("user.tags"),
        templateId: "phrase.count",
        tsRange: R,
        simplified: [],
      },
      right: lit(3),
      flavor: "count",
      negated: true,
      templateId: "comparison.count.ge",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`user.tags` has fewer than `3` items");
  });

  it("renders time flavor comparison.lt as 'is before'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "lt",
      left: path("request.time"),
      right: path("deadline"),
      flavor: "time",
      negated: false,
      templateId: "comparison.time.lt",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`request.time` is before `deadline`");
  });

  it("renders membership.literal-list 2-item positive as 'is either … or'", () => {
    const node = membershipLitList("user.role", ["admin", "super-admin"]);
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe('`user.role` is either `"admin"` or `"super-admin"`');
  });

  it("renders membership.literal-list 2-item negated as 'is neither … nor'", () => {
    const node = membershipLitList("user.role", ["admin", "super-admin"], true);
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe('`user.role` is neither `"admin"` nor `"super-admin"`');
  });

  it("renders membership.literal-list 3-item positive with Oxford comma", () => {
    const node = membershipLitList("user.role", ["admin", "editor", "viewer"]);
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe(
      '`user.role` is one of `"admin"`, `"editor"`, or `"viewer"`'
    );
  });

  it("renders membership.literal-list 3-item negated as 'is none of'", () => {
    const node = membershipLitList("user.role", ["admin", "editor", "viewer"], true);
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe(
      '`user.role` is none of `"admin"`, `"editor"`, or `"viewer"`'
    );
  });

  it("renders membership.dynamic-list positive as 'is one of the values in'", () => {
    const node: MembershipClause = {
      kind: "membership",
      variant: "dynamic-list",
      negated: false,
      templateId: "membership.dynamic-list",
      subject: path("user.role"),
      object: path("allowed.roles"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`user.role` is one of the values in `allowed.roles`");
  });

  it("renders membership.dynamic-list negated", () => {
    const node: MembershipClause = {
      kind: "membership",
      variant: "dynamic-list",
      negated: true,
      templateId: "membership.dynamic-list",
      subject: path("user.role"),
      object: path("allowed.roles"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`user.role` is not one of the values in `allowed.roles`");
  });

  it("renders membership.string-contains positive as 'contains'", () => {
    const node: MembershipClause = {
      kind: "membership",
      variant: "string-contains",
      negated: false,
      templateId: "membership.string-contains",
      subject: path("user.email"),
      object: lit("@example.com"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe('`user.email` contains `"@example.com"`');
  });

  it("renders membership.has-field positive as 'has a field named'", () => {
    const node: MembershipClause = {
      kind: "membership",
      variant: "has-field",
      negated: false,
      templateId: "membership.has-field",
      subject: path("config"),
      object: lit("admin"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe('`config` has a field named `"admin"`');
  });

  it("renders membership.has-field negated as 'does not have a field named'", () => {
    const node: MembershipClause = {
      kind: "membership",
      variant: "has-field",
      negated: true,
      templateId: "membership.has-field",
      subject: path("config"),
      object: lit("admin"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe('`config` does not have a field named `"admin"`');
  });

  it("renders predicate.starts-with positive", () => {
    const node: PredicateClause = {
      kind: "predicate",
      variant: "starts-with",
      negated: false,
      templateId: "predicate.starts-with",
      subject: path("user.email"),
      argument: lit("admin"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe('`user.email` begins with `"admin"`');
  });

  it("renders predicate.starts-with negated", () => {
    const node: PredicateClause = {
      kind: "predicate",
      variant: "starts-with",
      negated: true,
      templateId: "predicate.starts-with",
      subject: path("user.email"),
      argument: lit("admin"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe('`user.email` does not begin with `"admin"`');
  });

  it("renders predicate.ends-with", () => {
    const node: PredicateClause = {
      kind: "predicate",
      variant: "ends-with",
      negated: false,
      templateId: "predicate.ends-with",
      subject: path("filename"),
      argument: lit(".ts"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe('`filename` ends with `".ts"`');
  });

  it("renders predicate.matches negated", () => {
    const node: PredicateClause = {
      kind: "predicate",
      variant: "matches",
      negated: true,
      templateId: "predicate.matches",
      subject: path("user.name"),
      argument: lit("[A-Z]+"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe('`user.name` does not match the pattern `"[A-Z]+"`');
  });

  it("renders predicate.is-list", () => {
    const node: PredicateClause = {
      kind: "predicate",
      variant: "is-list",
      negated: false,
      templateId: "predicate.is-list",
      subject: path("data"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`data` is a list");
  });

  it("renders predicate.is-text negated", () => {
    const node: PredicateClause = {
      kind: "predicate",
      variant: "is-text",
      negated: true,
      templateId: "predicate.is-text",
      subject: path("input"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`input` is not text");
  });

  it("renders predicate.is-number", () => {
    const node: PredicateClause = {
      kind: "predicate",
      variant: "is-number",
      negated: false,
      templateId: "predicate.is-number",
      subject: path("value"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`value` is a number");
  });

  it("renders predicate.is-boolean negated", () => {
    const node: PredicateClause = {
      kind: "predicate",
      variant: "is-boolean",
      negated: true,
      templateId: "predicate.is-boolean",
      subject: path("flag"),
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`flag` is not a true/false value");
  });

  it("renders booleanField positive as 'is true'", () => {
    const node = boolField("user.isActive");
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`user.isActive` is true");
  });

  it("renders booleanField negated as 'is false'", () => {
    const node = boolField("user.isActive", true);
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`user.isActive` is false");
  });

  it("renders opaque clause as 'an advanced condition (…)'", () => {
    const node = opaque("x => x.doSomethingComplex()");
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("an advanced condition (`x => x.doSomethingComplex()`)");
  });
});

// ---------------------------------------------------------------------------
// Compound nodes
// ---------------------------------------------------------------------------

describe("renderOutline — allOf", () => {
  it("renders allOf header with emphasis 'all' run", () => {
    const node: AllOfClause = {
      kind: "allOf",
      children: [eqClause("a", "x"), eqClause("b", "y")],
      templateId: "allOf",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    // First block: header
    expect(blocks[0]?.indent).toBe(0);
    const headerRuns = blocks[0]?.runs ?? [];
    expect(headerRuns[0]).toEqual({ style: "emphasis", text: "all" });
    expect(headerRuns[1]).toEqual({ style: "text", text: " of these hold:" });
    // Children at indent 1
    expect(blocks[1]?.indent).toBe(1);
    expect(blocks[2]?.indent).toBe(1);
    expect(blocks).toHaveLength(3);
  });

  it("renders allOf text correctly", () => {
    const node: AllOfClause = {
      kind: "allOf",
      children: [eqClause("a", "x"), eqClause("b", "y")],
      templateId: "allOf",
      tsRange: R,
      simplified: [],
    };
    const texts = blockTexts(renderOutline(node));
    expect(texts[0]).toBe("all of these hold:");
    expect(texts[1]).toBe('`a` is `"x"`');
    expect(texts[2]).toBe('`b` is `"y"`');
  });
});

describe("renderOutline — anyOf", () => {
  it("renders anyOf header with emphasis 'any' run", () => {
    const node: AnyOfClause = {
      kind: "anyOf",
      children: [eqClause("a", "x"), eqClause("b", "y")],
      templateId: "anyOf",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    const headerRuns = blocks[0]?.runs ?? [];
    expect(headerRuns[0]).toEqual({ style: "emphasis", text: "any" });
    expect(headerRuns[1]).toEqual({ style: "text", text: " of these hold:" });
  });
});

describe("renderOutline — not", () => {
  it("renders not header with emphasis 'not' run", () => {
    const node: NotClause = {
      kind: "not",
      child: eqClause("a", "x"),
      templateId: "not",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blocks[0]?.indent).toBe(0);
    const runs = blocks[0]?.runs ?? [];
    expect(runs[0]).toEqual({ style: "text", text: "it is " });
    expect(runs[1]).toEqual({ style: "emphasis", text: "not" });
    expect(runs[2]).toEqual({ style: "text", text: " the case that:" });
    expect(blocks[1]?.indent).toBe(1);
  });
});

describe("renderOutline — ifThenElse", () => {
  it("renders ifThenElse with leaf condition inline", () => {
    const condition = eqClause("user.role", "admin");
    const node: IfThenElseClause = {
      kind: "ifThenElse",
      condition,
      whenTrue: boolField("user.canDelete"),
      whenFalse: boolField("user.canRead"),
      templateId: "ifThenElse",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    const texts = blockTexts(blocks);
    // "If `user.role` is `"admin"`:"
    expect(texts[0]).toBe('If `user.role` is `"admin"`:');
    // whenTrue at indent 1
    expect(blocks[1]?.indent).toBe(1);
    expect(texts[1]).toBe("`user.canDelete` is true");
    // "otherwise:" at indent 0
    expect(blocks[2]?.indent).toBe(0);
    expect(texts[2]).toBe("otherwise:");
    // whenFalse at indent 1
    expect(blocks[3]?.indent).toBe(1);
    expect(texts[3]).toBe("`user.canRead` is true");
  });

  it("renders ifThenElse with leaf condition — 'If' run is emphasis", () => {
    const node: IfThenElseClause = {
      kind: "ifThenElse",
      condition: eqClause("x", "y"),
      whenTrue: boolField("a"),
      whenFalse: boolField("b"),
      templateId: "ifThenElse",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    // First run should be emphasis "If"
    expect(blocks[0]?.runs[0]).toEqual({ style: "emphasis", text: "If" });
  });

  it("renders ifThenElse with compound condition in sub-outline", () => {
    const condition: AllOfClause = {
      kind: "allOf",
      children: [eqClause("a", "1"), eqClause("b", "2")],
      templateId: "allOf",
      tsRange: R,
      simplified: [],
    };
    const node: IfThenElseClause = {
      kind: "ifThenElse",
      condition,
      whenTrue: boolField("t"),
      whenFalse: boolField("f"),
      templateId: "ifThenElse",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    const texts = blockTexts(blocks);
    // "If:" header
    expect(texts[0]).toBe("If:");
    // condition sub-outline at indent 1
    expect(blocks[1]?.indent).toBe(1);
    expect(texts[1]).toBe("all of these hold:");
    // inner allOf children at indent 2
    expect(blocks[2]?.indent).toBe(2);
    expect(blocks[3]?.indent).toBe(2);
    // "then:" at indent 0
    expect(texts[4]).toBe("then:");
    expect(blocks[4]?.indent).toBe(0);
    // whenTrue at indent 1
    expect(blocks[5]?.indent).toBe(1);
    // "otherwise:" at indent 0
    expect(texts[6]).toBe("otherwise:");
    // whenFalse at indent 1
    expect(blocks[7]?.indent).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// whereBinding
// ---------------------------------------------------------------------------

describe("renderOutline — whereBinding", () => {
  it("renders body blocks first, then binding blocks with 'where X means …'", () => {
    const node: WhereBindingClause = {
      kind: "whereBinding",
      bindings: [
        { name: "adult", value: lit(18), tsRange: R },
        { name: "isActive", value: path("user.active"), tsRange: R },
      ],
      body: eqClause("user.age", "adult"),
      templateId: "whereBinding",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    const texts = blockTexts(blocks);
    // body first
    expect(texts[0]).toBe('`user.age` is `"adult"`');
    // bindings
    expect(texts[1]).toBe("where `adult` means `18`");
    expect(texts[2]).toBe("where `isActive` means `user.active`");
    // All at same indent as body (0)
    expect(blocks.every((b) => b.indent === 0)).toBe(true);
  });

  it("renderSentence returns null for whereBinding (tested here as integration)", () => {
    // This is tested more fully in sentence.test.ts — just verify the outline works
    const node: WhereBindingClause = {
      kind: "whereBinding",
      bindings: [{ name: "x", value: lit(5), tsRange: R }],
      body: eqClause("a", "b"),
      templateId: "whereBinding",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blocks.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Quantifier
// ---------------------------------------------------------------------------

describe("renderOutline — quantifier", () => {
  it("renders fusable quantifier as single block (bare itemRef subject)", () => {
    const node: QuantifierClause = {
      kind: "quantifier",
      mode: "some",
      list: path("roles"),
      itemName: "r",
      body: {
        kind: "membership",
        variant: "literal-list",
        negated: false,
        templateId: "membership.literal-list",
        subject: itemRef("r"),
        object: {
          kind: "literalList",
          templateId: "phrase.literal-list",
          tsRange: R,
          simplified: [],
          items: [lit("reader")],
        },
        tsRange: R,
        simplified: [],
      },
      negated: false,
      templateId: "quantifier.some",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blocks).toHaveLength(1);
    expect(blockTexts(blocks)[0]).toBe('at least one item in `roles` is one of `"reader"`');
  });

  it("renders non-fusable quantifier with 'satisfies:' header", () => {
    // Body subject is NOT a bare itemRef
    const node: QuantifierClause = {
      kind: "quantifier",
      mode: "some",
      list: path("roles"),
      itemName: "r",
      body: eqClause("user.role", "admin"), // subject is path, not itemRef
      negated: false,
      templateId: "quantifier.some",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    // Header block + body block
    expect(blocks).toHaveLength(2);
    expect(blockTexts(blocks)[0]).toBe("at least one item in `roles` satisfies:");
    expect(blocks[1]?.indent).toBe(1);
  });

  it("renders negative quantifier.some as 'no item in'", () => {
    const node: QuantifierClause = {
      kind: "quantifier",
      mode: "some",
      list: path("roles"),
      itemName: "r",
      body: eqClause("user.role", "admin"),
      negated: true,
      templateId: "quantifier.some",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("no item in `roles` satisfies:");
  });

  it("renders quantifier.every positive as 'every item in'", () => {
    const node: QuantifierClause = {
      kind: "quantifier",
      mode: "every",
      list: path("tags"),
      itemName: "t",
      body: eqClause("user.role", "admin"),
      negated: false,
      templateId: "quantifier.every",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("every item in `tags` satisfies:");
  });

  it("renders keys quantifier with 'field name'", () => {
    const node: QuantifierClause = {
      kind: "quantifier",
      mode: "some",
      list: path("config"),
      itemName: "k",
      body: eqClause("user.role", "admin"),
      negated: false,
      templateId: "quantifier.keys.some",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("at least one field name in `config` satisfies:");
  });
});

// ---------------------------------------------------------------------------
// Nested structures
// ---------------------------------------------------------------------------

describe("renderOutline — nested structures", () => {
  it("renders nested allOf(anyOf, leaf) with correct indents", () => {
    const inner: AnyOfClause = {
      kind: "anyOf",
      children: [eqClause("b", "1"), eqClause("c", "2")],
      templateId: "anyOf",
      tsRange: R,
      simplified: [],
    };
    const outer: AllOfClause = {
      kind: "allOf",
      children: [eqClause("a", "0"), inner],
      templateId: "allOf",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(outer);
    const indents = blocks.map((b) => b.indent);
    // allOf header(0), leaf a(1), anyOf header(1), leaf b(2), leaf c(2)
    expect(indents).toEqual([0, 1, 1, 2, 2]);
  });
});

// ---------------------------------------------------------------------------
// Markers
// ---------------------------------------------------------------------------

describe("renderOutline — markers", () => {
  it("does not add marker runs when showMarkers is false (default)", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "ge",
      left: path("user.age"),
      right: lit(18),
      flavor: "default",
      negated: false,
      templateId: "comparison.ge",
      tsRange: R,
      simplified: ["fallback-collapsed"],
    };
    const blocks = renderOutline(node);
    const markerRuns = blocks.flatMap((b) => b.runs.filter((r) => r.style === "marker"));
    expect(markerRuns).toHaveLength(0);
  });

  it("adds marker runs when showMarkers is true", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "ge",
      left: path("user.age"),
      right: lit(18),
      flavor: "default",
      negated: false,
      templateId: "comparison.ge",
      tsRange: R,
      simplified: ["fallback-collapsed"],
    };
    const blocks = renderOutline(node, { showMarkers: true });
    const markerRuns = blocks.flatMap((b) => b.runs.filter((r) => r.style === "marker"));
    expect(markerRuns).toHaveLength(1);
    expect(markerRuns[0]?.text).toBe(" [fallback-collapsed]");
  });

  it("does not add marker runs for nodes with no markers even with showMarkers: true", () => {
    const node = eqClause("a", "b");
    const blocks = renderOutline(node, { showMarkers: true });
    const markerRuns = blocks.flatMap((b) => b.runs.filter((r) => r.style === "marker"));
    expect(markerRuns).toHaveLength(0);
  });

  it("adds multiple marker runs when node has multiple simplifications", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "ge",
      left: path("score"),
      right: lit(0),
      flavor: "default",
      negated: false,
      templateId: "comparison.ge",
      tsRange: R,
      simplified: ["fallback-collapsed", "rounding"],
    };
    const blocks = renderOutline(node, { showMarkers: true });
    const markerRuns = blocks.flatMap((b) => b.runs.filter((r) => r.style === "marker"));
    expect(markerRuns).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Phrase rendering (via clause)
// ---------------------------------------------------------------------------

describe("renderOutline — phrase rendering", () => {
  it("renders string literal with JSON quoting", () => {
    const blocks = renderOutline(eqClause("x", "hello"));
    expect(blockTexts(blocks)[0]).toBe('`x` is `"hello"`');
  });

  it("renders numeric literal verbatim", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "eq",
      left: path("count"),
      right: lit(42),
      flavor: "default",
      negated: false,
      templateId: "comparison.eq",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`count` is `42`");
  });

  it("renders boolean literal verbatim", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "eq",
      left: path("enabled"),
      right: lit(true),
      flavor: "default",
      negated: false,
      templateId: "comparison.eq",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`enabled` is `true`");
  });

  it("renders null literal verbatim", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "eq",
      left: path("value"),
      right: lit(null),
      flavor: "default",
      negated: false,
      templateId: "comparison.eq",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe("`value` is `null`");
  });

  it("renders count phrase as 'the number of items in …'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "ge",
      left: {
        kind: "count",
        of: path("tags"),
        templateId: "phrase.count",
        tsRange: R,
        simplified: [],
      },
      right: lit(3),
      flavor: "count",
      negated: false,
      templateId: "comparison.count.ge",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    // count flavor renders via the count template, not count phrase directly
    expect(blockTexts(blocks)[0]).toBe("`tags` has at least `3` items");
  });

  it("renders fallback phrase as '⟨primary⟩ (or ⟨fallback⟩ if not set)'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "eq",
      left: {
        kind: "fallback",
        primary: path("user.role"),
        fallback: path("defaults.role"),
        templateId: "phrase.fallback",
        tsRange: R,
        simplified: ["fallback-collapsed"],
      },
      right: lit("admin"),
      flavor: "default",
      negated: false,
      templateId: "comparison.eq",
      tsRange: R,
      simplified: [],
    };
    const blocks = renderOutline(node);
    expect(blockTexts(blocks)[0]).toBe('`user.role` (or `defaults.role` if not set) is `"admin"`');
  });
});
