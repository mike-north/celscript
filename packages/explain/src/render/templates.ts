/**
 * Single source of truth for English template strings.
 *
 * Every template is a pair of (positive, negative) builders that return
 * readonly InlineRun[].  Phrase slots are accepted as pre-rendered run
 * arrays so callers can compose without string concatenation.
 *
 * Template IDs are NORMATIVE — tests assert exact text.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md §Template catalog
 */

import type {
  ClauseNode,
  CodePhrase,
  CountPhrase,
  FallbackPhrase,
  ItemRefPhrase,
  LiteralListPhrase,
  LiteralPhrase,
  PathPhrase,
  PhraseNode,
  QuantifierClause,
} from "../types.js";
import type { InlineRun } from "./render-tree.js";

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function text(t: string): InlineRun {
  return { style: "text", text: t };
}

function code(t: string): InlineRun {
  return { style: "code", text: t };
}

function emphasis(t: string): InlineRun {
  return { style: "emphasis", text: t };
}

function concat(...groups: readonly (readonly InlineRun[])[]): readonly InlineRun[] {
  return groups.flat();
}

// ---------------------------------------------------------------------------
// Phrase rendering
// ---------------------------------------------------------------------------

/**
 * Renders a phrase node to a sequence of inline runs.
 * path → code run of path
 * literal → code run (strings JSON-double-quoted; numbers/booleans/null verbatim)
 * literalList → items joined (for direct rendering; membership templates handle joining themselves)
 * fallback → ⟨primary⟩ (or ⟨fallback⟩ if not set)
 * count → "the number of items in ⟨of⟩"
 * itemRef → text "it"
 * code → code run of source
 */
export function renderPhrase(phrase: PhraseNode): readonly InlineRun[] {
  switch (phrase.kind) {
    case "path":
      return renderPathPhrase(phrase);
    case "literal":
      return renderLiteralPhrase(phrase);
    case "literalList":
      return renderLiteralListPhrase(phrase);
    case "fallback":
      return renderFallbackPhrase(phrase);
    case "count":
      return renderCountPhrase(phrase);
    case "itemRef":
      return renderItemRefPhrase(phrase);
    case "code":
      return renderCodePhrase(phrase);
  }
}

function renderPathPhrase(phrase: PathPhrase): readonly InlineRun[] {
  return [code(phrase.path)];
}

function renderLiteralPhrase(phrase: LiteralPhrase): readonly InlineRun[] {
  const { value } = phrase;
  if (typeof value === "string") {
    // JSON.stringify produces correct, deterministic double-quoted output
    // with embedded quotes / backslashes / control chars escaped.
    return [code(JSON.stringify(value))];
  }
  if (value === null) {
    return [code("null")];
  }
  return [code(String(value))];
}

function renderLiteralListPhrase(phrase: LiteralListPhrase): readonly InlineRun[] {
  // Used for direct phrase rendering (not inside membership templates that handle their own join)
  const { items } = phrase;
  if (items.length === 0) return [];
  const result: InlineRun[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item === undefined) continue;
    result.push(...renderLiteralPhrase(item));
    if (i < items.length - 2) {
      result.push(text(", "));
    } else if (i === items.length - 2) {
      result.push(text(items.length === 2 ? " or " : ", or "));
    }
  }
  return result;
}

function renderFallbackPhrase(phrase: FallbackPhrase): readonly InlineRun[] {
  return concat(renderPhrase(phrase.primary), [text(" (or ")], renderPhrase(phrase.fallback), [
    text(" if not set)"),
  ]);
}

function renderCountPhrase(phrase: CountPhrase): readonly InlineRun[] {
  return concat([text("the number of items in ")], renderPhrase(phrase.of));
}

function renderItemRefPhrase(_phrase: ItemRefPhrase): readonly InlineRun[] {
  return [text("it")];
}

function renderCodePhrase(phrase: CodePhrase): readonly InlineRun[] {
  return [code(phrase.source)];
}

// ---------------------------------------------------------------------------
// Comparison templates
// ---------------------------------------------------------------------------

function comparisonRuns(
  lRuns: readonly InlineRun[],
  rRuns: readonly InlineRun[],
  posVerb: string,
  negVerb: string,
  negated: boolean
): readonly InlineRun[] {
  return concat(lRuns, [text(` ${negated ? negVerb : posVerb} `)], rRuns);
}

function buildComparisonTemplate(node: ClauseNode): readonly InlineRun[] | null {
  if (node.kind !== "comparison") return null;
  const { op, left, right, flavor, negated } = node;

  const lRuns = renderPhrase(left);
  const rRuns = renderPhrase(right);

  if (flavor === "count") {
    // ⟨of⟩ has at least ⟨R⟩ items
    const ofPhrase = (left.kind === "count" ? left : right) as CountPhrase;
    const countRuns = renderPhrase(ofPhrase.of);
    const numRuns = left.kind === "count" ? rRuns : lRuns;
    switch (op) {
      case "eq":
        return negated
          ? concat(countRuns, [text(" does not have exactly ")], numRuns, [text(" items")])
          : concat(countRuns, [text(" has exactly ")], numRuns, [text(" items")]);
      case "ge":
        return negated
          ? concat(countRuns, [text(" has fewer than ")], numRuns, [text(" items")])
          : concat(countRuns, [text(" has at least ")], numRuns, [text(" items")]);
      case "gt":
        return negated
          ? concat(countRuns, [text(" has at most ")], numRuns, [text(" items")])
          : concat(countRuns, [text(" has more than ")], numRuns, [text(" items")]);
      case "le":
        return negated
          ? concat(countRuns, [text(" has more than ")], numRuns, [text(" items")])
          : concat(countRuns, [text(" has at most ")], numRuns, [text(" items")]);
      case "lt":
        return negated
          ? concat(countRuns, [text(" has at least ")], numRuns, [text(" items")])
          : concat(countRuns, [text(" has fewer than ")], numRuns, [text(" items")]);
      case "neq":
        return negated
          ? concat(countRuns, [text(" has exactly ")], numRuns, [text(" items")])
          : concat(countRuns, [text(" does not have exactly ")], numRuns, [text(" items")]);
    }
  }

  if (flavor === "time") {
    switch (op) {
      case "lt":
      case "le":
        return comparisonRuns(lRuns, rRuns, "is before", "is not before", negated);
      case "gt":
      case "ge":
        return comparisonRuns(lRuns, rRuns, "is after", "is not after", negated);
      default:
        break;
    }
  }

  // Default flavor
  switch (op) {
    case "eq":
      return comparisonRuns(lRuns, rRuns, "is", "is not", negated);
    case "neq":
      return comparisonRuns(lRuns, rRuns, "is not", "is", negated);
    case "lt":
      return comparisonRuns(lRuns, rRuns, "is less than", "is at least", negated);
    case "le":
      return comparisonRuns(lRuns, rRuns, "is at most", "is greater than", negated);
    case "gt":
      return comparisonRuns(lRuns, rRuns, "is greater than", "is at most", negated);
    case "ge":
      return comparisonRuns(lRuns, rRuns, "is at least", "is less than", negated);
  }
}

// ---------------------------------------------------------------------------
// Membership templates
// ---------------------------------------------------------------------------

function buildMembershipTemplate(node: ClauseNode): readonly InlineRun[] | null {
  if (node.kind !== "membership") return null;
  const { variant, subject, object, negated } = node;

  const sRuns = renderPhrase(subject);

  switch (variant) {
    case "literal-list": {
      if (object.kind !== "literalList") return null;
      const { items } = object;
      if (items.length === 2) {
        const aRuns = renderLiteralPhrase(
          items[0] ?? {
            kind: "literal",
            value: "",
            templateId: "",
            tsRange: { start: 0, end: 0 },
            simplified: [],
          }
        );
        const bRuns = renderLiteralPhrase(
          items[1] ?? {
            kind: "literal",
            value: "",
            templateId: "",
            tsRange: { start: 0, end: 0 },
            simplified: [],
          }
        );
        if (negated) {
          return concat(sRuns, [text(" is neither ")], aRuns, [text(" nor ")], bRuns);
        }
        return concat(sRuns, [text(" is either ")], aRuns, [text(" or ")], bRuns);
      }
      // 3+ items: Oxford comma
      return buildLiteralListRuns(sRuns, object.items, negated);
    }
    case "dynamic-list": {
      const lRuns = renderPhrase(object);
      return negated
        ? concat(sRuns, [text(" is not one of the values in ")], lRuns)
        : concat(sRuns, [text(" is one of the values in ")], lRuns);
    }
    case "string-contains": {
      const vRuns = renderPhrase(object);
      return negated
        ? concat(sRuns, [text(" does not contain ")], vRuns)
        : concat(sRuns, [text(" contains ")], vRuns);
    }
    case "has-field": {
      const kRuns = renderPhrase(object);
      return negated
        ? concat(sRuns, [text(" does not have a field named ")], kRuns)
        : concat(sRuns, [text(" has a field named ")], kRuns);
    }
  }
}

function buildLiteralListRuns(
  sRuns: readonly InlineRun[],
  items: readonly LiteralPhrase[],
  negated: boolean
): readonly InlineRun[] {
  const itemRunArrays = items.map((item) => renderLiteralPhrase(item));
  const joined: InlineRun[] = [];
  for (let i = 0; i < itemRunArrays.length; i++) {
    const itemRuns = itemRunArrays[i];
    if (itemRuns === undefined) continue;
    joined.push(...itemRuns);
    if (i < itemRunArrays.length - 2) {
      joined.push(text(", "));
    } else if (i === itemRunArrays.length - 2) {
      joined.push(text(", or "));
    }
  }
  return negated
    ? concat(sRuns, [text(" is none of ")], joined)
    : concat(sRuns, [text(" is one of ")], joined);
}

// ---------------------------------------------------------------------------
// Predicate templates
// ---------------------------------------------------------------------------

function buildPredicateTemplate(node: ClauseNode): readonly InlineRun[] | null {
  if (node.kind !== "predicate") return null;
  const { variant, subject, argument, negated } = node;

  const sRuns = renderPhrase(subject);

  switch (variant) {
    case "starts-with": {
      const pRuns = argument !== undefined ? renderPhrase(argument) : [text("")];
      return negated
        ? concat(sRuns, [text(" does not begin with ")], pRuns)
        : concat(sRuns, [text(" begins with ")], pRuns);
    }
    case "ends-with": {
      const pRuns = argument !== undefined ? renderPhrase(argument) : [text("")];
      return negated
        ? concat(sRuns, [text(" does not end with ")], pRuns)
        : concat(sRuns, [text(" ends with ")], pRuns);
    }
    case "contains": {
      const pRuns = argument !== undefined ? renderPhrase(argument) : [text("")];
      return negated
        ? concat(sRuns, [text(" does not contain ")], pRuns)
        : concat(sRuns, [text(" contains ")], pRuns);
    }
    case "matches": {
      const pRuns = argument !== undefined ? renderPhrase(argument) : [text("")];
      return negated
        ? concat(sRuns, [text(" does not match the pattern ")], pRuns)
        : concat(sRuns, [text(" matches the pattern ")], pRuns);
    }
    case "is-list":
      return negated
        ? concat(sRuns, [text(" is not a list")])
        : concat(sRuns, [text(" is a list")]);
    case "is-text":
      return negated ? concat(sRuns, [text(" is not text")]) : concat(sRuns, [text(" is text")]);
    case "is-number":
      return negated
        ? concat(sRuns, [text(" is not a number")])
        : concat(sRuns, [text(" is a number")]);
    case "is-boolean":
      return negated
        ? concat(sRuns, [text(" is not a true/false value")])
        : concat(sRuns, [text(" is a true/false value")]);
  }
}

// ---------------------------------------------------------------------------
// Boolean field template
// ---------------------------------------------------------------------------

function buildBooleanFieldTemplate(node: ClauseNode): readonly InlineRun[] | null {
  if (node.kind !== "booleanField") return null;
  const { field, negated } = node;
  const fRuns = renderPhrase(field);
  return negated ? concat(fRuns, [text(" is false")]) : concat(fRuns, [text(" is true")]);
}

// ---------------------------------------------------------------------------
// Opaque template
// ---------------------------------------------------------------------------

/**
 * Builds the canonical opaque-style runs from a source string.
 * Used by both the opaque clause template and the outline's unknown-leaf fallback.
 */
export function buildOpaqueRuns(source: string): readonly InlineRun[] {
  return [text("an advanced condition ("), code(source), text(")")];
}

function buildOpaqueTemplate(node: ClauseNode): readonly InlineRun[] | null {
  if (node.kind !== "opaque") return null;
  return buildOpaqueRuns(node.source);
}

// ---------------------------------------------------------------------------
// Quantifier header runs (used by outline renderer)
// ---------------------------------------------------------------------------

/**
 * Returns the "header" runs for a quantifier — the part before the body.
 * E.g. "at least one item in `roles`" or "no item in `roles`" for negative some.
 */
export function quantifierHeaderRuns(node: QuantifierClause): readonly InlineRun[] {
  const lRuns = renderPhrase(node.list);
  const { mode, negated } = node;
  // keys variants determined by templateId
  const isKeys =
    node.templateId === "quantifier.keys.some" || node.templateId === "quantifier.keys.every";
  const itemWord = isKeys ? "field name" : "item";

  if (mode === "some") {
    if (negated) {
      return concat([text(`no ${itemWord} in `)], lRuns);
    }
    return concat([text(`at least one ${itemWord} in `)], lRuns);
  }
  // every
  if (negated) {
    return concat([text(`not every ${itemWord} in `)], lRuns);
  }
  return concat([text(`every ${itemWord} in `)], lRuns);
}

/**
 * Returns runs for a fused quantifier+leaf block:
 * "at least one item in `roles` is `"reader"`"
 * (the body leaf's runs with its subject (bare itemRef) elided)
 */
export function quantifierFusedRuns(
  node: QuantifierClause,
  bodyLeafRuns: readonly InlineRun[]
): readonly InlineRun[] {
  return concat(quantifierHeaderRuns(node), [text(" ")], bodyLeafRuns);
}

// ---------------------------------------------------------------------------
// Main dispatch: renderClauseRuns
// ---------------------------------------------------------------------------

/**
 * Renders a leaf clause node to inline runs using the template registry.
 * Returns null for structural (compound) nodes that don't have a single-line template.
 * Unknown templateId on a known kind: falls back by kind+fields.
 * Truly unknown → renders as opaque-style code run (never throws).
 *
 * To add a template: add a build<Kind>Template fn and a case here;
 * dispatch is by node.kind + op/flavor/variant, not by templateId string.
 */
export function renderClauseRuns(node: ClauseNode): readonly InlineRun[] | null {
  switch (node.kind) {
    case "comparison":
      return buildComparisonTemplate(node);
    case "membership":
      return buildMembershipTemplate(node);
    case "predicate":
      return buildPredicateTemplate(node);
    case "booleanField":
      return buildBooleanFieldTemplate(node);
    case "opaque":
      return buildOpaqueTemplate(node);
    case "quantifier":
      // Quantifier leaf rendering handled by outline/sentence renderers directly
      return null;
    case "allOf":
    case "anyOf":
    case "not":
    case "ifThenElse":
    case "whereBinding":
      // Structural nodes don't render as a single line
      return null;
  }
}

// Re-export helpers for use in renderers
export { text, code, emphasis, concat };
