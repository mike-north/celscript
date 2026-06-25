import ts from "typescript";
import { DIAGNOSTIC_CODES } from "../diagnostics.js";
import {
  type Fragment,
  EMPTY_FRAGMENT,
  frag,
  wrap,
  compose,
} from "../sourcemap.js";
import type {
  BrandedConstructorName,
  EmitContext,
} from "./types.js";
import {
  diag,
  locOf,
} from "./utils.js";
import {
  escapeCelBytesLiteral,
  escapeCelStringLiteral,
} from "./string-escaping.js";
import { emit } from "./emit.js";

// ---------------------------------------------------------------------------
// Branded-type constructor lowering (spec § Time and bytes, issue #6)
//
// timestamp(iso) / duration(d) / bytes(b) constructors from @mike-north/celscript-core
// lower to the corresponding CEL casts at the call site. Literal string
// arguments are validated at compile time:
//
//   - timestamp("...") -> RFC 3339 grammar (a subset that covers what CEL
//     accepts portably: a year/month/day, optional time-of-day, optional
//     fractional seconds, optional timezone offset or 'Z').
//   - duration("...") -> CEL duration grammar (sequence of unit-suffixed
//     numbers, units: h / m / s / ms / us / µs / ns).
//   - bytes("...") -> emitted as a CEL byte-literal `b"..."`; the inner
//     content is escaped to keep the literal valid (quotes, backslashes,
//     non-printable bytes).
//
// Non-literal arguments pass through unchanged; the CEL runtime raises an
// error if the value at evaluation time can't be parsed.
// ---------------------------------------------------------------------------

/**
 * Lower a recognized branded-type constructor call into its CEL cast.
 * The caller has already confirmed the callee resolves to the
 * `@mike-north/celscript-core` export.
 */
export function emitBrandedConstructor(
  kind: BrandedConstructorName,
  call: ts.CallExpression,
  ctx: EmitContext,
): Fragment {
  if (call.arguments.length !== 1) {
    ctx.diagnostics.push(
      diag(
        DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
        `\`${kind}()\` must be called with exactly one argument.`,
        call,
      ),
    );
    return EMPTY_FRAGMENT;
  }
  const arg = call.arguments[0];
  if (!arg) return EMPTY_FRAGMENT;

  // Literal-string arguments get format validation at compile time so the
  // author hears about a bad timestamp / duration before the policy hits
  // the runtime. Non-literal arguments (variable references, expressions)
  // pass through to the runtime — CEL parses them on each evaluation.
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
    const literal = arg.text;
    const validationError = validateBrandedLiteral(kind, literal);
    if (validationError !== null) {
      ctx.diagnostics.push(
        diag(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX, validationError, arg),
      );
      return EMPTY_FRAGMENT;
    }
    if (kind === "bytes") {
      // CEL byte-literal syntax: prefix the string literal with `b`. The
      // inner content is the user's literal verbatim — TS already gave us
      // the unescaped string value via `arg.text`, so we re-escape only
      // the characters CEL string lexing requires (quotes, backslashes,
      // and non-printable bytes via `\xHH`).
      return frag(`bytes(b"${escapeCelBytesLiteral(literal)}")`, locOf(call));
    }
    return frag(`${kind}("${escapeCelStringLiteral(literal)}")`, locOf(call));
  }

  // Non-literal: emit the constructor with the compiled argument.
  return wrap(compose(`${kind}(`, emit(arg, ctx), ")"), locOf(call));
}

/**
 * Validate the textual contents of a branded-type literal at compile time.
 * Returns `null` on success, or an error message string explaining the
 * failure. Each validator covers the portable subset that the reference
 * CEL runtimes (cel-go, cel-cpp, cel-java) accept; runtime divergence
 * here would defeat the purpose of compile-time validation.
 */
export function validateBrandedLiteral(
  kind: BrandedConstructorName,
  literal: string,
): string | null {
  switch (kind) {
    case "timestamp":
      return validateRfc3339Timestamp(literal);
    case "duration":
      return validateCelDuration(literal);
    case "bytes":
      // Bytes literals accept any string — CEL allows arbitrary byte
      // sequences. The escaper handles non-printable characters at emit
      // time. No further validation is needed.
      return null;
  }
}

/**
 * Validate an RFC 3339 timestamp literal. The grammar is documented at
 * https://datatracker.ietf.org/doc/html/rfc3339#section-5.6, but the
 * portable CEL subset is narrower: it accepts ISO 8601 timestamps with
 * a 'T' time separator (not space), a 4-digit year, and either 'Z' or
 * a `±HH:MM` offset for the timezone.
 *
 * We do a syntactic check via a regex and then a semantic check on the
 * components (month 1–12, day 1–31, etc.) so the diagnostic catches
 * "2026-13-01" before the CEL runtime would.
 */
export function validateRfc3339Timestamp(s: string): string | null {
  // CEL spec requires a full date-time-with-timezone — date-only and naive
  // (no-tz) datetimes both error at runtime. We mirror that strictly so
  // the compile-time check actually prevents the runtime error.
  //
  // Form: YYYY-MM-DDTHH:MM:SS(.fraction)?(Z | [+-]HH:MM)
  const re =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/;
  const m = re.exec(s);
  if (!m) {
    return `\`timestamp("...")\` argument is not a valid RFC 3339 timestamp (expected YYYY-MM-DDTHH:MM:SS[.fraction]<Z | ±HH:MM>): ${JSON.stringify(s)}.`;
  }
  const [, yyyy, mm, dd, hh, mi, ss, tz, _sign, tzh, tzm] = m;
  if (
    yyyy === undefined ||
    mm === undefined ||
    dd === undefined ||
    hh === undefined ||
    mi === undefined ||
    ss === undefined ||
    tz === undefined
  ) {
    return `\`timestamp("...")\` internal validation error parsing ${JSON.stringify(s)}.`;
  }
  const year = Number(yyyy);
  const monthN = Number(mm);
  const dayN = Number(dd);
  if (monthN < 1 || monthN > 12) {
    return `\`timestamp("...")\` month out of range (1-12): ${JSON.stringify(s)}.`;
  }
  // Day-of-month must be valid for the given month, including February's
  // 28 / 29 split for leap years. Without this check, "2026-02-31" passes
  // the static check and falls to the CEL runtime as a parse error.
  const maxDay = daysInMonth(year, monthN);
  if (dayN < 1 || dayN > maxDay) {
    return `\`timestamp("...")\` day out of range (1-${String(maxDay)}) for ${yyyy}-${mm}: ${JSON.stringify(s)}.`;
  }
  if (Number(hh) > 23) {
    return `\`timestamp("...")\` hour out of range (0-23): ${JSON.stringify(s)}.`;
  }
  if (Number(mi) > 59) {
    return `\`timestamp("...")\` minute out of range (0-59): ${JSON.stringify(s)}.`;
  }
  // CEL accepts leap-second 60 per the spec; we follow.
  if (Number(ss) > 60) {
    return `\`timestamp("...")\` second out of range (0-60): ${JSON.stringify(s)}.`;
  }
  // Timezone offset (when not 'Z') must have legal HH and MM components.
  // Without this check, "+99:99" would pass the regex but fail at runtime.
  if (tz !== "Z") {
    const tzHour = Number(tzh);
    const tzMin = Number(tzm);
    if (tzHour > 23) {
      return `\`timestamp("...")\` timezone hour out of range (0-23): ${JSON.stringify(s)}.`;
    }
    if (tzMin > 59) {
      return `\`timestamp("...")\` timezone minute out of range (0-59): ${JSON.stringify(s)}.`;
    }
  }
  return null;
}

/**
 * Days-in-month, including leap-year handling for February. Proleptic
 * Gregorian: a year is a leap year iff it's divisible by 4, except
 * century years that aren't divisible by 400.
 */
export function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2: {
      const isLeap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      return isLeap ? 29 : 28;
    }
    default:
      return 0;
  }
}

/**
 * Validate a CEL duration literal: a sequence of unit-suffixed numbers.
 * Supported units: `h`, `m`, `s`, `ms`, `us` / `µs`, `ns`. An optional
 * leading sign is accepted. The grammar matches Go's `time.ParseDuration`
 * (which the reference cel-go implementation defers to) modulo Unicode
 * normalization of `µs`.
 */
export function validateCelDuration(s: string): string | null {
  if (s === "") {
    return `\`duration("...")\` argument is empty.`;
  }
  // Tokenize: optional leading sign, then one-or-more (number, unit) pairs.
  // The number can be a decimal (with optional fractional part).
  const tokenRe = /(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)/g;
  let pos = 0;
  if (s.startsWith("+") || s.startsWith("-")) pos = 1;
  if (pos === s.length) {
    return `\`duration("...")\` argument has only a sign: ${JSON.stringify(s)}.`;
  }
  tokenRe.lastIndex = pos;
  let consumed = pos;
  let matches = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(s)) !== null) {
    if (m.index !== consumed) break;
    consumed = m.index + m[0].length;
    matches += 1;
  }
  if (matches === 0 || consumed !== s.length) {
    return `\`duration("...")\` argument is not a valid CEL duration: ${JSON.stringify(s)}. Expected unit-suffixed numbers like \`60s\`, \`1h30m\`, or \`100ms\`.`;
  }
  return null;
}
