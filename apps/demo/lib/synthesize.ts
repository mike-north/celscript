/**
 * Demo-only synthesis layer.
 *
 * The playground splits the source into two Monaco editors:
 *   - the **Context** pane carries the `type Context = { … }` declaration
 *   - the **Body** pane carries a single expression
 *
 * The compiler still expects a full snippet — `import { expr } from
 * "@mike-north/celscript-core"; export type Context = …; export default expr<Context>((ctx)
 * => …);` — so this module rewraps the two panes into that shape on every
 * keystroke. The wrapping also destructures the context's top-level fields
 * (`const { user, req } = ctx;`) so the body can use bare names. That's the
 * apples-to-apples comparison with the compiled CEL: `user?.role` in the body
 * lines up with `user.role` in the lowered CEL.
 *
 * Statement-oriented snippets (a `switch`, a loop, `const` bindings) are
 * authored as a zero-arg IIFE — `(() => { … })()` — which is itself an
 * expression. That keeps the body pane single-form: the IIFE is exactly the
 * expression a user would write to use those statements in an expression slot,
 * not demo scaffolding. The compiler lowers the IIFE identically to the
 * equivalent block body, so the side-by-side CEL is unchanged.
 *
 * This file is **pure logic** — no Monaco, no React. The functions here are
 * unit-tested in `synthesize.test.ts` against the spec's lowering tables.
 */

import { parseContextKeys } from "./context-keys";

export interface ZoneSource {
  /** TS source that defines the Context type. May be the empty string if
   *  the snippet doesn't use a named Context. */
  readonly context: string;
  /** A single expression. The user's literal text — synthesis does not
   *  reformat it. Statement-oriented snippets are authored as a zero-arg
   *  IIFE (`(() => { … })()`), which is itself an expression. */
  readonly body: string;
}

export interface SynthesizedZone {
  /** The full TS snippet the compiler will consume. */
  readonly source: string;
  /** The top-level Context keys the wrapper destructures into bare names.
   *  Empty when the Context type couldn't be parsed (in which case the
   *  wrapper falls back to a bare `(ctx) => …` arrow). */
  readonly destructuredKeys: readonly string[];
  /** Position-mapping metadata so callers can translate diagnostics over
   *  the synthesized source back to the user-authored Body pane. */
  readonly bodyMapping: BodyMapping;
}

/**
 * Locates the user-authored body inside the synthesized source.
 *
 * The body is wrapped with `return <body>;` — so the body text in the
 * synthesized source starts after the `  return ` prefix
 * (`bodyContentStart`) and ends before the trailing `;`.
 *
 * Diagnostics returned by the compiler reference offsets into `source`.
 * Callers can use `mapRangeToBody()` to translate a Diagnostic's
 * range back to the Body editor's coordinate space. Diagnostics outside
 * the body region are unrelated to user-authored text and SHOULD NOT be
 * surfaced as Body-editor markers.
 */
export interface BodyMapping {
  /** Synthesized-source offset of the first character of user-authored
   *  body text — the character after `  return `. */
  readonly bodyContentStart: number;
  /** Synthesized-source offset one past the last character of user-
   *  authored body text. */
  readonly bodyContentEnd: number;
}

const IMPORT_LINE = `import { expr } from "@mike-north/celscript-core";`;

/**
 * Wrap `{context, body}` into a full celscript snippet.
 *
 * The wrapper shape:
 *
 *   import { expr } from "@mike-north/celscript-core";
 *
 *   <context>          (verbatim — caller's Context type lives here)
 *
 *   export default expr<Context>((ctx) => {
 *     const { foo, bar } = ctx;     // only when keys were found
 *     return <expr>;
 *   });
 *
 * When the Context type has no parseable top-level keys (anonymous,
 * generic, or unparseable input) the destructuring line is omitted and the
 * body retains access to `ctx`. The compiler rejects root `ctx` value uses,
 * so authors still get normal compile-time feedback if they try to treat an
 * unparseable context root as a CEL value.
 */
export function synthesizeZone(zone: ZoneSource): SynthesizedZone {
  const trimmedContext = zone.context.trim();
  const keys = trimmedContext === "" ? [] : parseContextKeys(trimmedContext);
  const hasContextType =
    trimmedContext !== "" && /\b(?:type|interface)\s+Context\b/.test(trimmedContext);

  const arrowParam = "ctx";
  const destructureLine =
    keys.length > 0
      ? `  const { ${keys.join(", ")} } = ${arrowParam};\n`
      : "";

  const typeParam = hasContextType ? `<Context>` : "";
  const arrowHeader = `(${arrowParam}) =>`;

  const contextBlock = trimmedContext === "" ? "" : `${trimmedContext}\n\n`;

  // Build the prefix up to the point where the user's body text begins —
  // that lets us record `bodyContentStart` precisely without re-counting.
  const prefix =
    `${IMPORT_LINE}\n\n` +
    contextBlock +
    `export default expr${typeParam}(${arrowHeader} {\n` +
    destructureLine;

  const userBody = ensureTrailingExpression(zone.body);
  const before = "  return ";
  const after = ";\n";
  const bodyBlock = `${before}${userBody}${after}`;
  const bodyContentStart = prefix.length + before.length;
  const bodyContentEnd = bodyContentStart + userBody.length;

  const source = prefix + bodyBlock + `});\n`;

  return {
    source,
    destructuredKeys: keys,
    bodyMapping: { bodyContentStart, bodyContentEnd },
  };
}

/**
 * Translate a diagnostic range over the synthesized source into a range
 * over the user-authored Body pane text, or `null` when the diagnostic
 * lives entirely outside the body region (e.g. an issue with the
 * synthesizer's wrapper — not something the author can fix in the Body
 * editor, so we don't show it as a Body-editor marker).
 */
export function mapRangeToBody(
  range: { readonly start: number; readonly end: number },
  mapping: BodyMapping,
): { start: number; end: number } | null {
  if (
    range.start < mapping.bodyContentStart ||
    range.end > mapping.bodyContentEnd
  ) {
    return null;
  }
  return {
    start: range.start - mapping.bodyContentStart,
    end: range.end - mapping.bodyContentStart,
  };
}

/**
 * Tidy up the body before splicing it after `return `.
 *
 *   "user.role === 'admin'"       → "user.role === 'admin'"
 *   "user.role === 'admin';"      → "user.role === 'admin'"  (trailing ; dropped)
 *   "  user.role === 'admin' \n"  → "user.role === 'admin'"  (whitespace trimmed)
 *
 * Bodies should NOT have a trailing semicolon — the synthesizer adds one as
 * part of the `return …;` template. We accept one defensively for authors
 * who reach for it out of habit.
 */
function ensureTrailingExpression(body: string): string {
  let trimmed = body.trim();
  while (trimmed.endsWith(";")) {
    trimmed = trimmed.slice(0, -1).trimEnd();
  }
  return trimmed === "" ? "true" : trimmed;
}
