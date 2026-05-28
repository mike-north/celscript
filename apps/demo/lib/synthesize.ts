/**
 * Demo-only synthesis layer.
 *
 * The playground splits the source into two Monaco editors:
 *   - the **Context** pane carries the `type Context = { … }` declaration
 *   - the **Body** pane carries either a single expression (Expression mode)
 *     or a function body (Function-body mode)
 *
 * The compiler still expects a full snippet — `import { expr } from
 * "@mike-north/celscript-core"; export type Context = …; export default expr<Context>((ctx)
 * => …);` — so this module rewraps the two panes into that shape on every
 * keystroke. The wrapping also destructures the context's top-level fields
 * (`const { user, req } = ctx;`) so the body can use bare names. That's the
 * apples-to-apples comparison with the compiled CEL: `user?.role` in the body
 * lines up with `user.role` in the lowered CEL.
 *
 * This file is **pure logic** — no Monaco, no React. The functions here are
 * unit-tested in `synthesize.test.ts` against the spec's lowering tables.
 */

import { parseContextKeys } from "./context-keys";

export type ZoneMode = "expression" | "function-body";

export interface ZoneSource {
  /** TS source that defines the Context type. May be the empty string if
   *  the snippet doesn't use a named Context. */
  readonly context: string;
  /** Either a single expression (mode = "expression") or one or more
   *  statements ending in `return EXPR;` (mode = "function-body"). The
   *  user's literal text — synthesis does not reformat it. */
  readonly body: string;
  readonly mode: ZoneMode;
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
 * For Function-body mode we splice the body verbatim (with a uniform
 * two-space indent prefix per line). For Expression mode we wrap with
 * `return <body>;` — so the body text in the synthesized source starts
 * after the `  return ` prefix (`bodyContentOffset`) and ends before the
 * trailing `;`.
 *
 * Diagnostics returned by the compiler reference offsets into `source`.
 * Callers can use `mapDiagnosticToBody()` to translate a Diagnostic's
 * range back to the Body editor's coordinate space. Diagnostics outside
 * the body region are unrelated to user-authored text and SHOULD NOT be
 * surfaced as Body-editor markers.
 */
export interface BodyMapping {
  /** Synthesized-source offset of the first character of user-authored
   *  body text. For Function-body mode this is the start of the first
   *  spliced line (after the two-space indent); for Expression mode it
   *  is the character after `  return `. */
  readonly bodyContentStart: number;
  /** Synthesized-source offset one past the last character of user-
   *  authored body text. */
  readonly bodyContentEnd: number;
  /** True when the body was indented two spaces per line during splice
   *  (Function-body mode). Used by `mapDiagnosticToBody()` to subtract
   *  the indent from line-internal offsets. */
  readonly bodyIndented: boolean;
}

const IMPORT_LINE = `import { expr } from "@mike-north/celscript-core";`;

/**
 * Wrap `{context, body, mode}` into a full celscript snippet.
 *
 * The wrapper shape:
 *
 *   import { expr } from "@mike-north/celscript-core";
 *
 *   <context>          (verbatim — caller's Context type lives here)
 *
 *   export default expr<Context>((ctx) => {
 *     const { foo, bar } = ctx;     // only when keys were found
 *     <body>                         // expression mode: `return <expr>;`
 *                                    // function-body mode: literal statements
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
  const ctxTypeAnnotation =
    hasContextType && zone.mode === "function-body" ? ": Context" : "";
  const arrowHeader = `(${arrowParam}${ctxTypeAnnotation}) =>`;

  const contextBlock = trimmedContext === "" ? "" : `${trimmedContext}\n\n`;

  // Build the prefix up to the point where the user's body text begins —
  // that lets us record `bodyContentStart` precisely without re-counting.
  const prefix =
    `${IMPORT_LINE}\n\n` +
    contextBlock +
    `export default expr${typeParam}(${arrowHeader} {\n` +
    destructureLine;

  let bodyBlock: string;
  let bodyContentStart: number;
  let bodyContentEnd: number;
  let bodyIndented: boolean;

  if (zone.mode === "expression") {
    const userBody = ensureTrailingExpression(zone.body);
    const before = "  return ";
    const after = ";\n";
    bodyBlock = `${before}${userBody}${after}`;
    bodyContentStart = prefix.length + before.length;
    bodyContentEnd = bodyContentStart + userBody.length;
    bodyIndented = false;
  } else {
    const indented = indentBody(zone.body);
    bodyBlock = indented;
    bodyContentStart = prefix.length;
    // The trailing "\n" we always append is not part of the user's text.
    bodyContentEnd =
      prefix.length + (indented.endsWith("\n") ? indented.length - 1 : indented.length);
    bodyIndented = true;
  }

  const source = prefix + bodyBlock + `});\n`;

  return {
    source,
    destructuredKeys: keys,
    bodyMapping: { bodyContentStart, bodyContentEnd, bodyIndented },
  };
}

/**
 * Translate a diagnostic range over the synthesized source into a range
 * over the user-authored Body pane text, or `null` when the diagnostic
 * lives entirely outside the body region (e.g. an issue with the
 * synthesizer's wrapper — not something the author can fix in the Body
 * editor, so we don't show it as a Body-editor marker).
 *
 * For Function-body mode we strip the two-space indent prefix from
 * each line so the column lines up with the unindented body text the
 * user sees in their editor.
 */
export function mapRangeToBody(
  range: { readonly start: number; readonly end: number },
  body: string,
  mapping: BodyMapping,
): { start: number; end: number } | null {
  if (
    range.start < mapping.bodyContentStart ||
    range.end > mapping.bodyContentEnd
  ) {
    return null;
  }
  const relStart = range.start - mapping.bodyContentStart;
  const relEnd = range.end - mapping.bodyContentStart;
  if (!mapping.bodyIndented) {
    return { start: relStart, end: relEnd };
  }
  // Function-body mode: remove the two-space indent from every line that
  // begins within `body`. Walk `body` and build an offset map per line.
  return stripIndentRange(relStart, relEnd, body);
}

/**
 * Helper for Function-body indent stripping: given offsets into the
 * indented body text (as it appears in the synthesized source), return
 * the corresponding offsets into the unindented user-facing body text.
 *
 * Walks `body` line-by-line, advancing parallel `indented` and `user`
 * cursors. At the start of each non-empty line the `indented` cursor
 * jumps by 2 (the indent prefix) while `user` stays put. The cursors
 * then advance together character by character through the line's
 * content and the trailing newline. We record the user offset the
 * moment `indented` first reaches `start` and `end`.
 */
function stripIndentRange(
  start: number,
  end: number,
  body: string,
): { start: number; end: number } | null {
  let indented = 0;
  let user = 0;
  // Sentinel `-1` means "not yet captured". Using a number-typed sentinel
  // (rather than `number | null`) keeps the linter from flagging
  // unnecessary null checks downstream.
  let outStart = -1;
  let outEnd = -1;

  const capture = (): { done: boolean; result: { start: number; end: number } | null } => {
    if (outStart < 0 && indented >= start) outStart = user;
    if (outEnd < 0 && indented >= end) outEnd = user;
    if (outStart >= 0 && outEnd >= 0) {
      return { done: true, result: { start: outStart, end: outEnd } };
    }
    return { done: false, result: null };
  };

  let lineStart = 0;
  while (lineStart <= body.length) {
    const newlineIdx = body.indexOf("\n", lineStart);
    const lineEndExclusive = newlineIdx === -1 ? body.length : newlineIdx;
    const lineLen = lineEndExclusive - lineStart;

    // Indent prefix on non-empty lines: 2 chars in `indented` coords,
    // 0 in `user` coords. Capture before and after the jump so a target
    // that falls *inside* the indent prefix maps to the line start.
    if (lineLen > 0) {
      const before = capture();
      if (before.done) return before.result;
      indented += 2;
      const afterIndent = capture();
      if (afterIndent.done) return afterIndent.result;
    } else {
      const empty = capture();
      if (empty.done) return empty.result;
    }

    // Line content + (if not the last line) the trailing newline.
    const stride = lineLen + (newlineIdx === -1 ? 0 : 1);
    for (let step = 0; step < stride; step++) {
      const c = capture();
      if (c.done) return c.result;
      indented += 1;
      user += 1;
    }

    if (newlineIdx === -1) break;
    lineStart = newlineIdx + 1;
  }

  // Final capture for ranges that land at end-of-body.
  const final = capture();
  if (final.done) return final.result;
  return null;
}

/**
 * Tidy up an expression-mode body before splicing it after `return `.
 *
 *   "user.role === 'admin'"       → "user.role === 'admin'"
 *   "user.role === 'admin';"      → "user.role === 'admin'"  (trailing ; dropped)
 *   "  user.role === 'admin' \n"  → "user.role === 'admin'"  (whitespace trimmed)
 *
 * Expression-mode bodies should NOT have a trailing semicolon — the
 * synthesizer adds one as part of the `return …;` template. We accept one
 * defensively for authors who reach for it out of habit.
 */
function ensureTrailingExpression(body: string): string {
  let trimmed = body.trim();
  while (trimmed.endsWith(";")) {
    trimmed = trimmed.slice(0, -1).trimEnd();
  }
  return trimmed === "" ? "true" : trimmed;
}

/**
 * Indent each line of a function-body block by two spaces so it nests
 * cleanly under the arrow. Preserves the user's relative indentation —
 * we add a uniform two-space prefix and let the Monaco model show the
 * authored shape.
 */
function indentBody(body: string): string {
  const trimmedBody = body.replace(/^\s*\n/, "").replace(/\s+$/, "");
  if (trimmedBody === "") return "  return true;\n";
  return (
    trimmedBody
      .split("\n")
      .map((line) => (line === "" ? "" : `  ${line}`))
      .join("\n") + "\n"
  );
}
