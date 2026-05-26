/**
 * Minimal CEL lexer for syntax-highlighting the CEL preview string.
 *
 * Ported from `~/Downloads/Formula editor/editor.jsx` (lines ~155–185,
 * the `highlightCel` function), adapted to TypeScript.
 *
 * The output is a sequence of `{cls, txt}` parts that the inspector renders
 * as `<span className={cls}>{txt}</span>`. Empty `cls` means unstyled.
 *
 * Recognised categories:
 *   - `cel-str` — double-quoted string literals
 *   - `cel-num` — integer and decimal numbers
 *   - `cel-key` — CEL keywords (`has`, `null`, `true`, `false`, `in`)
 *   - `""` (empty)  — everything else (operators, punctuation, identifiers)
 *
 * Single-quoted strings, byte literals, and escape sequences are left as
 * plain text — a display-only approximation is sufficient here.
 */

export interface CelPart {
  /** CSS class name — empty string means no highlight class. */
  readonly cls: string;
  /** The raw text fragment to render. */
  readonly txt: string;
}

const CEL_KEYWORDS = new Set(["has", "null", "true", "false", "in"]);

/**
 * Split a CEL preview string into styled parts.
 *
 * The function never throws — malformed input (e.g. an unclosed string) is
 * simply included as-is in the output.
 */
export function highlightCel(s: string): CelPart[] {
  const parts: CelPart[] = [];
  let i = 0;

  const push = (cls: string, txt: string): void => {
    parts.push({ cls, txt });
  };

  while (i < s.length) {
    const c = s[i];
    if (c === undefined) break;

    // Double-quoted string literal
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') {
        // Skip escaped quotes
        if (s[j] === "\\") j++;
        j++;
      }
      // Include the closing quote (or end-of-string if unclosed)
      push("cel-str", s.slice(i, j + 1));
      i = j + 1;
      continue;
    }

    // Decimal integer / float literal
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j] ?? "")) j++;
      push("cel-num", s.slice(i, j));
      i = j;
      continue;
    }

    // Identifier-like token (keyword or plain ident)
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < s.length && /[A-Za-z0-9_]/.test(s[j] ?? "")) j++;
      const word = s.slice(i, j);
      push(CEL_KEYWORDS.has(word) ? "cel-key" : "", word);
      i = j;
      continue;
    }

    // Everything else — operator, punctuation, whitespace, etc.
    push("", c);
    i++;
  }

  return parts;
}
