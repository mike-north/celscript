// Branded value types for CEL primitives that have no native TS equivalent.
//
// CEL has first-class `timestamp`, `duration`, and `bytes` values; TS has none
// of these (only the mutable `Date` class, regular number/string arithmetic,
// and the `Uint8Array` data view). A direct mapping loses the type-level
// information CEL needs to drive its operator overloads — comparing two
// timestamps is well-defined in CEL but is just string comparison in TS.
//
// The brand-based design tags an otherwise-`string` value with a phantom
// symbol so:
//   - The TS type checker can distinguish `Timestamp` from `string` (and
//     reject `t === "2026-01-01"` with the existing CEL010
//     STATIC_TYPE_MISMATCH diagnostic).
//   - The compiler can recognize the constructors and emit the CEL cast.
//   - At runtime, the brand is invisible — `timestamp(s) === s` (the
//     constructor is identity). The JS evaluator used for local zone
//     testing therefore sees plain strings, matching what the CEL
//     evaluator sees.

declare const __timestampBrand: unique symbol;
declare const __durationBrand: unique symbol;
declare const __bytesBrand: unique symbol;

/**
 * A CEL timestamp value, represented in TS as a branded string.
 *
 * Authors don't construct `Timestamp` values directly outside celscript
 * zones — the brand is meant for fields of a `Context` type that the host
 * fills in with strings the CEL evaluator will treat as timestamps. Inside
 * a zone, the `timestamp(iso)` constructor returns a `Timestamp`.
 *
 * Supported operations inside a zone:
 *   - Comparison: `<`, `<=`, `>`, `>=`, `===`, `!==` between two `Timestamp`s
 *   - Arithmetic at the CEL level: `t + d` and `t - d` (timestamp + duration
 *     → timestamp), `t1 - t2` (two timestamps → duration). TS's `+` and `-`
 *     on `string`-extended types return `string`, NOT a branded type — so
 *     a binding like `const future = t + d;` has TS type `string` in the
 *     zone, even though CEL evaluates the same expression as a timestamp.
 *     This matters for downstream `===`: `(t + d) === otherTimestamp`
 *     trips the brand-disagreement check (CEL010) because the LHS is
 *     `string` and the RHS is `Timestamp`. Workarounds: re-wrap the
 *     result with `timestamp(...)` (no compile-time validation), or
 *     compare via accessors (`(t + d).getFullYear() === t2.getFullYear()`),
 *     or use a type assertion (`(t + d) as Timestamp`).
 *   - Accessors: `.getFullYear()`, `.getMonth()`, `.getDate()`,
 *     `.getHours()`, `.getMinutes()`, `.getSeconds()`,
 *     `.getMilliseconds()`, `.getDayOfWeek()`, `.getDayOfYear()`
 *
 * The accessor methods are type-level declarations only — they exist so
 * the TypeChecker accepts `t.getFullYear()` inside a zone, where the
 * compiler lowers the call to the corresponding CEL method. **Local
 * eval via `expr(...).eval(ctx)` is NOT faithful for these branded
 * types**: at JS runtime the underlying value is a plain string, so
 * `t.getFullYear()` throws (the method doesn't exist) and `t + d` is
 * string concatenation rather than time arithmetic. Local eval is
 * useful for testing the zone's logical structure (predicates,
 * comparisons against other Timestamp values), but tests that exercise
 * time arithmetic or accessors should run against a real CEL runtime.
 *
 * Comparing a `Timestamp` to a `string`, `number`, or `Date` is rejected
 * with `CEL010 STATIC_TYPE_MISMATCH` via the brand-disagreement check.
 */
export type Timestamp = string & {
  readonly [__timestampBrand]: "Timestamp";
  getFullYear(): number;
  getMonth(): number;
  getDate(): number;
  getHours(): number;
  getMinutes(): number;
  getSeconds(): number;
  getMilliseconds(): number;
  getDayOfWeek(): number;
  getDayOfYear(): number;
};

/**
 * A CEL duration value, represented in TS as a branded string.
 *
 * Constructed by `duration(d)` from a CEL duration string (e.g. `"60s"`,
 * `"1h30m"`).
 *
 * Supported operations inside a zone:
 *   - Comparison: `<`, `<=`, `>`, `>=`, `===`, `!==` between two `Duration`s
 *   - Arithmetic at the CEL level: `d1 + d2`, `d1 - d2` (two durations →
 *     duration); composes with `Timestamp` (`t + d`, `t - d`). As with
 *     `Timestamp`, TS's `+` returns `string`, not a branded type — the
 *     same workaround applies: re-wrap with `duration(...)` or use
 *     accessor comparisons. See the `Timestamp` doc for details.
 *   - Accessors: `.getHours()`, `.getMinutes()`, `.getSeconds()`,
 *     `.getMilliseconds()` (CEL-only; not simulated by local eval)
 */
export type Duration = string & {
  readonly [__durationBrand]: "Duration";
  getHours(): number;
  getMinutes(): number;
  getSeconds(): number;
  getMilliseconds(): number;
};

/**
 * A CEL bytes value, represented in TS as a branded string.
 *
 * Constructed by `bytes(b)` from a regular string. CEL bytes values
 * are sequences of bytes (each in 0x00–0xFF); the TS-string input is
 * UTF-8 encoded on emit so each codepoint becomes 1–4 bytes in the
 * `b"..."` literal. Non-printable bytes (< 0x20 or >= 0x7f) are
 * escaped as `\xHH`; printable ASCII bytes pass through verbatim.
 * As a result, `bytes("hi")` emits 2 ASCII bytes and `bytes("é")`
 * emits the two UTF-8 bytes `\xc3\xa9`.
 *
 * Supported operations inside a zone:
 *   - `===`, `!==`, `<`, `<=`, `>`, `>=` between two `Bytes` values
 *   - `+` for concatenation. The CEL value is `bytes`, but TS's `+` on
 *     `string`-extended types returns plain `string` — so `const c =
 *     b1 + b2;` has TS type `string`, NOT `Bytes`. A downstream
 *     `c === bytes("...")` therefore trips the brand-disagreement check
 *     (CEL010); re-wrap with `bytes(...)` if equality is needed.
 *   - `.length` is rejected by the compiler. The local JS value is a string,
 *     so `.length` counts UTF-16 code units, while CEL `size(bytes)` counts
 *     bytes.
 *
 * **Local eval caveat.** Inside `expr(...).eval(ctx)` the value is a
 * plain string, so `+` is string concatenation, not the byte-sequence
 * concat CEL performs. For pure-ASCII inputs the resulting JS string
 * has the same character sequence as the bytes the CEL evaluator
 * sees, so simple equality happens to agree.
 * Anything outside ASCII — multi-byte codepoints, byte-level slicing,
 * `<` ordering — diverges. Exercise byte-level behavior against a
 * real CEL runtime.
 */
export type Bytes = string & { readonly [__bytesBrand]: "Bytes" };

declare const __bmpStringBrand: unique symbol;
declare const __asciiStringBrand: unique symbol;

/** A string the author guarantees contains only BMP code points (≤ U+FFFF),
 *  so UTF-16 code-unit indexing equals Unicode code-point indexing — making
 *  `.length`/`substring`/etc. value-equivalent to CEL's code-point ops. */
export type BmpString = string & { readonly [__bmpStringBrand]: "BmpString" };

/** A string the author guarantees is ASCII (≤ U+007F): a stricter BmpString
 *  that additionally makes ASCII case-mapping unambiguous. */
export type AsciiString = string & { readonly [__asciiStringBrand]: "AsciiString" };

/**
 * Construct a CEL timestamp.
 *
 * The argument SHOULD be an RFC 3339 timestamp literal (e.g. `"2026-01-01T00:00:00Z"`).
 * When the compiler can see the argument as a string literal at compile time,
 * it validates the format and emits `timestamp("<iso>")`. Non-literal
 * arguments pass through to the CEL runtime, which raises an error if the
 * value is malformed.
 *
 * The runtime implementation is identity — the brand exists purely as a
 * type-level signal for the compiler.
 *
 * @example
 * ```ts
 * import { expr, timestamp } from "@mike-north/celscript-core";
 * import type { Timestamp } from "@mike-north/celscript-core";
 *
 * export type Context = { event: { at: Timestamp } };
 *
 * export default expr<Context>((ctx) =>
 *   ctx.event.at >= timestamp("2026-01-01T00:00:00Z") &&
 *   ctx.event.at <= timestamp("2026-12-31T23:59:59Z")
 * );
 * ```
 */
export function timestamp(iso: string): Timestamp {
  return iso as Timestamp;
}

/**
 * Construct a CEL duration.
 *
 * The argument SHOULD be a CEL duration string — a sequence of unit-suffixed
 * numbers, supported units: `h` (hour), `m` (minute), `s` (second), `ms`
 * (millisecond), `us`/`µs` (microsecond), `ns` (nanosecond). Examples:
 * `"60s"`, `"1h30m"`, `"100ms"`.
 *
 * Literal arguments are validated at compile time. Non-literal arguments
 * pass through to the CEL runtime.
 */
export function duration(d: string): Duration {
  return d as Duration;
}

/**
 * Construct a CEL bytes value.
 *
 * The argument is a regular string. The compiler emits CEL's byte-literal
 * syntax (`bytes(b"...")`); raw bytes can be expressed via JS escape
 * sequences (e.g. `bytes("\x12\x34")` for two bytes). Hex literals like
 * `"0xDEADBEEF"` are NOT auto-decoded — pass them as-is and the runtime
 * sees a 10-byte ASCII string.
 *
 * Literal arguments pass through unchanged (no format validation beyond
 * being a string). Non-literal arguments pass through to the runtime.
 */
export function bytes(b: string): Bytes {
  return b as Bytes;
}
