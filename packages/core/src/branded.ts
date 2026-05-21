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
 *   - Arithmetic: `t + d`, `t - d` (`Timestamp + Duration` → `Timestamp`);
 *     `t1 - t2` (two `Timestamp`s → `Duration`)
 *   - Accessors: `.getFullYear()`, `.getMonth()`, `.getDate()`,
 *     `.getHours()`, `.getMinutes()`, `.getSeconds()`,
 *     `.getMilliseconds()`, `.getDayOfWeek()`, `.getDayOfYear()`
 *
 * The accessor methods are type-level declarations only — they exist so
 * the TypeChecker accepts `t.getFullYear()` inside a zone, where the
 * compiler lowers the call to the corresponding CEL method. At JS
 * runtime, the underlying value is a plain string and these methods
 * don't exist, so `expr(...).eval(ctx)` won't simulate them faithfully
 * for time accessors. (Plain comparison and arithmetic on `Timestamp`
 * DO behave correctly at runtime because the underlying strings sort
 * lexicographically the same as their RFC 3339 dates would.)
 *
 * Comparing a `Timestamp` to a `string`, `number`, or `Date` is rejected
 * with `CEL010 STATIC_TYPE_MISMATCH`.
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
 *   - Arithmetic: `d1 + d2`, `d1 - d2` → `Duration`; `t + d`, `t - d`
 *     compose with `Timestamp`
 *   - Accessors: `.getHours()`, `.getMinutes()`, `.getSeconds()`,
 *     `.getMilliseconds()`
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
 * Constructed by `bytes(b)` from a regular string. The compiler emits
 * `bytes(b"...")` using CEL's byte-literal syntax.
 *
 * Supported operations inside a zone:
 *   - `===`, `!==`, `<`, `<=`, `>`, `>=` between two `Bytes` values
 *   - `+` for concatenation (`Bytes + Bytes` → `Bytes`)
 *   - `.length` → CEL `size(b)`
 */
export type Bytes = string & { readonly [__bytesBrand]: "Bytes" };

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
 * import { expr, timestamp } from "@celscript/core";
 * import type { Timestamp } from "@celscript/core";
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
