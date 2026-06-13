/**
 * Tests for renderSentence.
 *
 * All expected values are derived from the spec, not from program output.
 * String flattening convention: code runs → backtick-wrapped; emphasis/text → plain.
 *
 * @see docs/superpowers/specs/2026-06-12-expression-explanations-design.md §Renderers
 */

import { describe, expect, it } from "vitest";
import type {
  AllOfClause,
  AnyOfClause,
  BooleanFieldClause,
  ClauseNode,
  ComparisonClause,
  IfThenElseClause,
  ItemRefPhrase,
  LiteralPhrase,
  MembershipClause,
  NotClause,
  OpaqueClause,
  PathPhrase,
  QuantifierClause,
  TsRange,
  WhereBindingClause,
} from "../types.js";
import { renderOutline } from "./outline.js";
import { renderSentence } from "./sentence.js";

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

function allOf(children: ClauseNode[]): AllOfClause {
  return { kind: "allOf", children, templateId: "allOf", tsRange: R, simplified: [] };
}

function anyOf(children: ClauseNode[]): AnyOfClause {
  return { kind: "anyOf", children, templateId: "anyOf", tsRange: R, simplified: [] };
}

// ---------------------------------------------------------------------------
// Canonical strawman from spec
// ---------------------------------------------------------------------------

describe("renderSentence — canonical strawman", () => {
  it('renders membership.literal-list 2-item as \'`user.role` is either `"admin"` or `"super-admin"`\'', () => {
    // Direct from spec: the canonical strawman test
    const node: MembershipClause = {
      kind: "membership",
      variant: "literal-list",
      negated: false,
      templateId: "membership.literal-list",
      subject: {
        kind: "path",
        path: "user.role",
        templateId: "phrase.path",
        tsRange: R,
        simplified: [],
      },
      object: {
        kind: "literalList",
        templateId: "phrase.literal-list",
        tsRange: R,
        simplified: [],
        items: [
          {
            kind: "literal",
            value: "admin",
            templateId: "phrase.literal",
            tsRange: R,
            simplified: [],
          },
          {
            kind: "literal",
            value: "super-admin",
            templateId: "phrase.literal",
            tsRange: R,
            simplified: [],
          },
        ],
      },
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe('`user.role` is either `"admin"` or `"super-admin"`');
  });
});

// ---------------------------------------------------------------------------
// Leaf clauses
// ---------------------------------------------------------------------------

describe("renderSentence — leaf clauses", () => {
  it("renders comparison.eq leaf", () => {
    expect(renderSentence(eqClause("user.role", "admin"))).toBe('`user.role` is `"admin"`');
  });

  it("renders comparison.eq negated as 'is not'", () => {
    const node: ComparisonClause = { ...eqClause("user.role", "admin"), negated: true };
    expect(renderSentence(node)).toBe('`user.role` is not `"admin"`');
  });

  it("JSON-escapes string literals containing quotes/backslashes (deterministic, not raw interpolation)", () => {
    // A value with an embedded quote must render with the quote escaped, not
    // as an ambiguous `"a"b"`.
    expect(renderSentence(eqClause("user.role", 'a"b'))).toBe('`user.role` is `"a\\"b"`');
    expect(renderSentence(eqClause("user.path", "a\\b"))).toBe('`user.path` is `"a\\\\b"`');
  });

  it("renders comparison.neq positive as 'is not'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "neq",
      left: path("status"),
      right: lit("disabled"),
      flavor: "default",
      negated: false,
      templateId: "comparison.neq",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe('`status` is not `"disabled"`');
  });

  it("renders comparison.neq negated (double negative → 'is')", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "neq",
      left: path("status"),
      right: lit("disabled"),
      flavor: "default",
      negated: true,
      templateId: "comparison.neq",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe('`status` is `"disabled"`');
  });

  it("renders comparison.le as 'is at most'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "le",
      left: path("age"),
      right: lit(65),
      flavor: "default",
      negated: false,
      templateId: "comparison.le",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe("`age` is at most `65`");
  });

  it("renders comparison.le negated as 'is greater than'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "le",
      left: path("age"),
      right: lit(65),
      flavor: "default",
      negated: true,
      templateId: "comparison.le",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe("`age` is greater than `65`");
  });

  it("renders comparison.gt as 'is greater than'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "gt",
      left: path("score"),
      right: lit(0),
      flavor: "default",
      negated: false,
      templateId: "comparison.gt",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe("`score` is greater than `0`");
  });

  it("renders booleanField positive as 'is true'", () => {
    expect(renderSentence(boolField("user.isActive"))).toBe("`user.isActive` is true");
  });

  it("renders booleanField negated as 'is false'", () => {
    expect(renderSentence(boolField("user.isActive", true))).toBe("`user.isActive` is false");
  });

  it("renders membership.literal-list 2-item negated as 'is neither … nor'", () => {
    expect(renderSentence(membershipLitList("user.role", ["admin", "super-admin"], true))).toBe(
      '`user.role` is neither `"admin"` nor `"super-admin"`'
    );
  });

  it("renders membership.literal-list 3-item with Oxford comma", () => {
    expect(renderSentence(membershipLitList("status", ["pending", "active", "archived"]))).toBe(
      '`status` is one of `"pending"`, `"active"`, or `"archived"`'
    );
  });

  it("renders membership.literal-list 3-item negated as 'is none of …'", () => {
    expect(
      renderSentence(membershipLitList("status", ["pending", "active", "archived"], true))
    ).toBe('`status` is none of `"pending"`, `"active"`, or `"archived"`');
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
    expect(renderSentence(node)).toBe('`user.role` (or `defaults.role` if not set) is `"admin"`');
  });

  it("renders count phrase as 'the number of items in `tags`'", () => {
    // Count phrase used inside a non-count-flavor comparison
    const node: ComparisonClause = {
      kind: "comparison",
      op: "gt",
      left: {
        kind: "count",
        of: path("tags"),
        templateId: "phrase.count",
        tsRange: R,
        simplified: [],
      },
      right: lit(0),
      flavor: "count",
      negated: false,
      templateId: "comparison.count.gt",
      tsRange: R,
      simplified: [],
    };
    // count flavor uses "has more than" template
    expect(renderSentence(node)).toBe("`tags` has more than `0` items");
  });

  it("renders opaque clause as null (opaque anywhere → null)", () => {
    expect(renderSentence(opaque("x.complex()"))).toBeNull();
  });

  // Regression: time.lt negated must produce "is not before", not "is before" again
  it("renders comparison.time.lt negated as 'is not before' (regression: both branches passed false)", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "lt",
      left: path("a"),
      right: path("b"),
      flavor: "time",
      negated: true,
      templateId: "comparison.time.lt",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe("`a` is not before `b`");
  });

  it("renders comparison.time.lt positive as 'is before'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "lt",
      left: path("a"),
      right: path("b"),
      flavor: "time",
      negated: false,
      templateId: "comparison.time.lt",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe("`a` is before `b`");
  });

  it("renders comparison.time.ge positive as 'is after' (after-side stays correct)", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "ge",
      left: path("a"),
      right: path("b"),
      flavor: "time",
      negated: false,
      templateId: "comparison.time.ge",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe("`a` is after `b`");
  });

  it("renders comparison.time.ge negated as 'is not after'", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "ge",
      left: path("a"),
      right: path("b"),
      flavor: "time",
      negated: true,
      templateId: "comparison.time.ge",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe("`a` is not after `b`");
  });
});

// ---------------------------------------------------------------------------
// Compound collapse: allOf
// ---------------------------------------------------------------------------

describe("renderSentence — allOf", () => {
  it("allOf(2 leaves) → 'both A and B'", () => {
    const node = allOf([eqClause("a", "x"), eqClause("b", "y")]);
    expect(renderSentence(node)).toBe('both `a` is `"x"` and `b` is `"y"`');
  });

  it("allOf(3 leaves) → 'A, B, and C' (Oxford comma)", () => {
    const node = allOf([eqClause("a", "x"), eqClause("b", "y"), eqClause("c", "z")]);
    expect(renderSentence(node)).toBe('`a` is `"x"`, `b` is `"y"`, and `c` is `"z"`');
  });

  it("allOf(4 leaves) → comma list with 'and' before last", () => {
    const node = allOf([
      eqClause("a", "1"),
      eqClause("b", "2"),
      eqClause("c", "3"),
      eqClause("d", "4"),
    ]);
    expect(renderSentence(node)).toBe('`a` is `"1"`, `b` is `"2"`, `c` is `"3"`, and `d` is `"4"`');
  });

  it("allOf(A, anyOf(B,C)) → 'A, and either B or C'", () => {
    // Spec scope-word example
    const node = allOf([eqClause("a", "x"), anyOf([eqClause("b", "y"), eqClause("c", "z")])]);
    expect(renderSentence(node)).toBe('`a` is `"x"`, and either `b` is `"y"` or `c` is `"z"`');
  });

  it("allOf(A, anyOf(B,C,D)) → 'A, and any of B, C, or D'", () => {
    const node = allOf([
      eqClause("a", "x"),
      anyOf([eqClause("b", "y"), eqClause("c", "z"), eqClause("d", "w")]),
    ]);
    expect(renderSentence(node)).toBe(
      '`a` is `"x"`, and any of `b` is `"y"`, `c` is `"z"`, or `d` is `"w"`'
    );
  });
});

// ---------------------------------------------------------------------------
// Compound collapse: anyOf
// ---------------------------------------------------------------------------

describe("renderSentence — anyOf", () => {
  it("anyOf(2 leaves) → 'either A or B'", () => {
    const node = anyOf([eqClause("a", "x"), eqClause("b", "y")]);
    expect(renderSentence(node)).toBe('either `a` is `"x"` or `b` is `"y"`');
  });

  it("anyOf(3 leaves) → 'A, B, or C'", () => {
    const node = anyOf([eqClause("a", "x"), eqClause("b", "y"), eqClause("c", "z")]);
    expect(renderSentence(node)).toBe('`a` is `"x"`, `b` is `"y"`, or `c` is `"z"`');
  });

  it("anyOf(A, allOf(B,C)) → 'A, or both B and C'", () => {
    // Spec scope-word example
    const node = anyOf([eqClause("a", "x"), allOf([eqClause("b", "y"), eqClause("c", "z")])]);
    expect(renderSentence(node)).toBe('`a` is `"x"`, or both `b` is `"y"` and `c` is `"z"`');
  });

  it("anyOf(A, allOf(B,C,D)) → 'A, or all of B, C, and D'", () => {
    const node = anyOf([
      eqClause("a", "x"),
      allOf([eqClause("b", "y"), eqClause("c", "z"), eqClause("d", "w")]),
    ]);
    expect(renderSentence(node)).toBe(
      '`a` is `"x"`, or all of `b` is `"y"`, `c` is `"z"`, and `d` is `"w"`'
    );
  });
});

// ---------------------------------------------------------------------------
// ifThenElse collapse
// ---------------------------------------------------------------------------

describe("renderSentence — ifThenElse", () => {
  it("ifThenElse all-leaf → 'if C, then T; otherwise F'", () => {
    const node: IfThenElseClause = {
      kind: "ifThenElse",
      condition: eqClause("user.role", "admin"),
      whenTrue: boolField("user.canDelete"),
      whenFalse: boolField("user.canRead"),
      templateId: "ifThenElse",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe(
      'if `user.role` is `"admin"`, then `user.canDelete` is true; otherwise `user.canRead` is true'
    );
  });

  it("ifThenElse with compound condition → null (too deep)", () => {
    const node: IfThenElseClause = {
      kind: "ifThenElse",
      condition: allOf([eqClause("a", "x"), eqClause("b", "y")]),
      whenTrue: boolField("t"),
      whenFalse: boolField("f"),
      templateId: "ifThenElse",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBeNull();
  });

  it("ifThenElse with compound whenTrue → null", () => {
    const node: IfThenElseClause = {
      kind: "ifThenElse",
      condition: eqClause("a", "x"),
      whenTrue: allOf([eqClause("b", "y"), eqClause("c", "z")]),
      whenFalse: boolField("f"),
      templateId: "ifThenElse",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBeNull();
  });

  // Regression: nested ifThenElse in condition must not produce "if if …"
  it("ifThenElse with ifThenElse as condition → null (not garbled 'if if …')", () => {
    const inner: IfThenElseClause = {
      kind: "ifThenElse",
      condition: eqClause("a", "x"),
      whenTrue: boolField("t"),
      whenFalse: boolField("f"),
      templateId: "ifThenElse",
      tsRange: R,
      simplified: [],
    };
    const outer: IfThenElseClause = {
      kind: "ifThenElse",
      condition: inner,
      whenTrue: boolField("u"),
      whenFalse: boolField("v"),
      templateId: "ifThenElse",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(outer)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Null cases
// ---------------------------------------------------------------------------

describe("renderSentence — null cases", () => {
  it("collapses allOf(A, allOf(B,C)) to 'A, and both B and C' (one-level group of leaves)", () => {
    // allOf with a child that is itself an allOf of plain leaves — one level deep, should succeed
    const inner = allOf([eqClause("b", "y"), eqClause("c", "z")]);
    const outer = allOf([eqClause("a", "x"), inner]);
    expect(renderSentence(outer)).toBe('`a` is `"x"`, and both `b` is `"y"` and `c` is `"z"`');
  });

  it("returns null for depth-3 tree (allOf(A, allOf(B, allOf(C, D))))", () => {
    // Three levels: outer allOf → inner allOf → innerMost allOf — too deep, returns null
    const innerMost = allOf([eqClause("c", "z"), eqClause("d", "w")]);
    const inner = allOf([eqClause("b", "y"), innerMost]);
    const outer = allOf([eqClause("a", "x"), inner]);
    expect(renderSentence(outer)).toBeNull();
  });

  it("unknown kind never throws — renderSentence returns null (regression: Fix 3)", () => {
    // A runtime node with an unrecognized kind must never throw — it returns null.
    const bogus = { kind: "bogus" } as unknown as ClauseNode;
    expect(renderSentence(bogus)).toBeNull();
    expect(() => renderOutline(bogus)).not.toThrow();
  });

  it("returns null when opaque appears in anyOf children", () => {
    const node = anyOf([eqClause("a", "x"), opaque("complex()")]);
    expect(renderSentence(node)).toBeNull();
  });

  it("returns null when opaque appears in allOf children", () => {
    const node = allOf([eqClause("a", "x"), opaque("complex()")]);
    expect(renderSentence(node)).toBeNull();
  });

  it("returns null for not-over-compound", () => {
    const node: NotClause = {
      kind: "not",
      child: allOf([eqClause("a", "x"), eqClause("b", "y")]),
      templateId: "not",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBeNull();
  });

  it("returns null for whereBinding", () => {
    const node: WhereBindingClause = {
      kind: "whereBinding",
      bindings: [{ name: "x", value: lit(5), tsRange: R }],
      body: eqClause("a", "b"),
      templateId: "whereBinding",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBeNull();
  });

  it("returns null for opaque leaf directly", () => {
    expect(renderSentence(opaque("something()"))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Quantifier
// ---------------------------------------------------------------------------

describe("renderSentence — quantifier", () => {
  it("renders fusable quantifier.some with bare itemRef subject", () => {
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
          items: [lit("reader"), lit("writer")],
        },
        tsRange: R,
        simplified: [],
      },
      negated: false,
      templateId: "quantifier.some",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe(
      'at least one item in `roles` is either `"reader"` or `"writer"`'
    );
  });

  it("returns null for non-fusable quantifier (body subject is not itemRef)", () => {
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
    expect(renderSentence(node)).toBeNull();
  });

  it("returns null for non-fusable quantifier.every (body subject is path, not itemRef)", () => {
    // Body subject is user.role (a path), not an itemRef — not fusable
    const node: QuantifierClause = {
      kind: "quantifier",
      mode: "every",
      list: path("items"),
      itemName: "x",
      body: eqClause("user.role", "admin"), // subject is path, not itemRef → not fusable
      negated: true,
      templateId: "quantifier.every",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Phrase rendering in sentences
// ---------------------------------------------------------------------------

describe("renderSentence — phrase rendering", () => {
  it("code phrase renders as backtick-wrapped source", () => {
    const node: ComparisonClause = {
      kind: "comparison",
      op: "gt",
      left: {
        kind: "code",
        source: "price * quantity",
        reason: "arithmetic",
        templateId: "phrase.code",
        tsRange: R,
        simplified: [],
      },
      right: lit(100),
      flavor: "default",
      negated: false,
      templateId: "comparison.gt",
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe("`price * quantity` is greater than `100`");
  });

  it("itemRef in a non-fusable context renders as 'it'", () => {
    // Stand-alone membership with itemRef as subject (not in quantifier fuse)
    const node: MembershipClause = {
      kind: "membership",
      variant: "literal-list",
      negated: false,
      templateId: "membership.literal-list",
      subject: itemRef("x"),
      object: {
        kind: "literalList",
        templateId: "phrase.literal-list",
        tsRange: R,
        simplified: [],
        items: [lit("a"), lit("b")],
      },
      tsRange: R,
      simplified: [],
    };
    expect(renderSentence(node)).toBe('it is either `"a"` or `"b"`');
  });
});
