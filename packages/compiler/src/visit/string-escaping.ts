/**
 * Escape a string for emission inside a CEL double-quoted string literal.
 * CEL string literals follow the same escaping rules as C-style strings;
 * we escape quotes, backslashes, and the standard whitespace controls.
 * Non-printable bytes outside the basic set are emitted via `\xHH` so the
 * CEL parser stays happy regardless of source encoding.
 */
export function escapeCelStringLiteral(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 0x22) out += '\\"';       // "
    else if (ch === 0x5c) out += "\\\\"; // \
    else if (ch === 0x0a) out += "\\n";
    else if (ch === 0x0d) out += "\\r";
    else if (ch === 0x09) out += "\\t";
    else if (ch < 0x20 || ch === 0x7f) {
      out += "\\x" + ch.toString(16).padStart(2, "0");
    } else {
      out += s[i] ?? "";
    }
  }
  return out;
}

/**
 * Escape a string for emission inside a CEL byte-literal (`b"..."`).
 *
 * CEL bytes values are sequences of bytes (each in 0x00–0xFF). The
 * input here is a TypeScript `string` (a sequence of UTF-16 code units
 * representing Unicode codepoints), so we UTF-8 encode each codepoint
 * into its byte sequence and emit each byte as either a printable
 * ASCII character or a `\xHH` escape. This guarantees every emitted
 * escape fits the `\xHH` form regardless of input codepoint, including
 * codepoints >= 0x100 and surrogate-pair-encoded codepoints >= 0x10000
 * (a previous version used `charCodeAt` and emitted invalid `\x100`-
 * style escapes for those).
 *
 * Bytes literals differ from string literals in one important way:
 * non-printable bytes (< 0x20 or >= 0x7f) MUST be escaped as `\xHH`
 * for portability across CEL runtimes (some parsers reject raw
 * non-ASCII bytes inside `b"..."`). String literals treat the same
 * codepoints as valid Unicode content and leave them in place.
 */
export function escapeCelBytesLiteral(s: string): string {
  let out = "";
  // Iterating with `for ... of` over a string yields whole codepoints —
  // surrogate pairs are combined automatically.
  for (const char of s) {
    const cp = char.codePointAt(0);
    if (cp === undefined) continue; // unreachable for non-empty chars
    for (const byte of utf8EncodeCodepoint(cp)) {
      if (byte === 0x22) out += '\\"';       // "
      else if (byte === 0x5c) out += "\\\\"; // \
      else if (byte === 0x0a) out += "\\n";
      else if (byte === 0x0d) out += "\\r";
      else if (byte === 0x09) out += "\\t";
      else if (byte < 0x20 || byte >= 0x7f) {
        // Non-printable byte: escape as \xHH. Two-digit zero-padded hex.
        out += "\\x" + byte.toString(16).padStart(2, "0");
      } else {
        out += String.fromCharCode(byte);
      }
    }
  }
  return out;
}

/**
 * Encode a Unicode codepoint as UTF-8 bytes. Returns 1–4 bytes for any
 * valid Unicode scalar (U+0000–U+10FFFF), each in 0x00–0xFF.
 */
export function utf8EncodeCodepoint(cp: number): readonly number[] {
  if (cp < 0x80) return [cp];
  if (cp < 0x800) {
    return [0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)];
  }
  if (cp < 0x10000) {
    return [
      0xe0 | (cp >> 12),
      0x80 | ((cp >> 6) & 0x3f),
      0x80 | (cp & 0x3f),
    ];
  }
  return [
    0xf0 | (cp >> 18),
    0x80 | ((cp >> 12) & 0x3f),
    0x80 | ((cp >> 6) & 0x3f),
    0x80 | (cp & 0x3f),
  ];
}
