/**
 * Compiler-resident capability definitions for the string base tier (Phase 2),
 * plus the registry→dispatch assembly bridge added in Phase 3.
 *
 * Capabilities are consulted via the Phase 1 `chooseEnabler` dispatch. The
 * emitter (visit.ts) computes an `EnablerEnv` from the operand's static domain
 * + the enabled packs, picks the first applicable enabler, and acts on its
 * kind. `dispatch.ts` stays pure (no `ts.Node` coupling); lowering lives in
 * the emitter.
 *
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md §5.2
 */
import { PACK_REGISTRY } from "./registry.js";
import type { Capability, Enabler } from "./dispatch.js";

/** `.length` on a string: base CEL `size()` is value-equivalent only when the
 *  operand is statically BMP/ASCII (so UTF-16 units == code points). */
export const STRING_LENGTH: Capability = {
  id: "string.length",
  label: "`.length` on arbitrary text",
  enablers: [{ kind: "domain-assertion", applies: (env) => env.domainOk === true }],
};

/**
 * The slice-returning index methods (`substring` / `slice` / `charAt`): UTF-16-indexed
 * in JS, code-point-indexed in CEL. Value-equivalent only under a BMP/ASCII domain
 * assertion — they **cannot** be pack-enabled.
 *
 * Why the pack wall: JS `substring`/`slice`/`charAt` can cut between a surrogate pair
 * and return a lone-surrogate string (e.g. `"a👋b".substring(0,2)` → `"a\uD83D"`).
 * Lone surrogates are not valid Unicode scalar values and have no valid CEL string
 * representation, so a `strings16.*` host fn that matches JS semantics on such inputs
 * cannot satisfy the P1 value-equivalence contract. This distinguishes them from
 * `indexOf`/`lastIndexOf`, which return an int index (always representable) and are
 * therefore split into `STRING_INDEX_QUERY`.
 *
 * @see docs/superpowers/specs/2026-06-01-extension-packs-framework-design.md §5.3
 * @see docs/superpowers/plans/2026-06-03-advanced-strings-3b.md §"The P1 constraint"
 */
export const STRING_INDEXED_OP: Capability = {
  id: "string.indexed-op",
  label: "UTF-16-indexed slice-returning string method (substring/slice/charAt)",
  enablers: [{ kind: "domain-assertion", applies: (env) => env.domainOk === true }],
};

/**
 * `indexOf` / `lastIndexOf` on arbitrary text: these return a **UTF-16 code-unit
 * index** (an int), not a substring, so the result is always a valid CEL int —
 * there is no lone-surrogate representability problem. This makes them pack-enable-able
 * via `strings16.indexOf` / `strings16.lastIndexOf` host functions that implement
 * JS UTF-16 code-unit indexing semantics.
 *
 * Contrast with `STRING_INDEXED_OP` (`substring`/`slice`/`charAt`): those are
 * slice-returning and remain domain-assertion-only (lone-surrogate wall).
 *
 * @see docs/superpowers/plans/2026-06-03-advanced-strings-3b.md §"The P1 constraint"
 */
export const STRING_INDEX_QUERY: Capability = {
  id: "string.index-query",
  label: "UTF-16 index query (indexOf/lastIndexOf)",
  enablers: [{ kind: "domain-assertion", applies: (env) => env.domainOk === true }],
};

/** String relational ordering (`<`/`<=`/`>`/`>=`): UTF-16-code-unit order in JS,
 *  code-point order in CEL — equal only for BMP/ASCII operands. BMP-sufficient. */
export const STRING_RELATIONAL: Capability = {
  id: "string.relational",
  label: "relational comparison of strings",
  enablers: [{ kind: "domain-assertion", applies: (env) => env.domainOk === true }],
};

/** Exit phrases offered when a string capability is rejected (Phase 2: only the
 *  domain-assertion exit; the `advanced-strings` pack exit arrives in Phase 3). */
export const STRING_DOMAIN_EXITS: readonly string[] = [
  "type the field as `BmpString` / `AsciiString`, or pass the `assumeStringDomain` compile option",
];

/** ASCII-strict exit phrase: these ops need the stricter ASCII domain (not BMP). */
export const STRING_ASCII_EXITS: readonly string[] = [
  "type the field as `AsciiString`, or pass `assumeStringDomain: \"ascii\"`",
];

/** ASCII case mapping (`toLowerCase`/`toUpperCase` → `lowerAscii`/`upperAscii`):
 *  value-equivalent only for ASCII-only strings (no non-A–Z case pairs). */
export const STRING_ASCII_CASE: Capability = {
  id: "string.ascii-case",
  label: "ASCII case conversion",
  enablers: [{ kind: "domain-assertion", applies: (env) => env.asciiOk === true }],
};

/** ASCII whitespace trim (`trim` → CEL `trim`): the JS and CEL whitespace sets
 *  agree only for ASCII whitespace. */
export const STRING_ASCII_TRIM: Capability = {
  id: "string.ascii-trim",
  label: "ASCII whitespace trim",
  enablers: [{ kind: "domain-assertion", applies: (env) => env.asciiOk === true }],
};

/**
 * Return exit phrases for packs (not yet enabled) that could enable
 * `capabilityId`. Derived from `PACK_REGISTRY` at call time so it stays
 * accurate as packs are added in future phases. Only packs NOT already in
 * `enabledPacks` are listed — no point advertising something that's on.
 *
 * Used to augment `packRequiredDiagnostic` exit lists on a per-capability
 * basis so that advanced-strings is only advertised at sites whose capability
 * it enables (`.length` → `string.length`; `indexOf`/`lastIndexOf` →
 * `string.index-query`). It is deliberately NOT advertised at the slice-returning
 * method sites (`STRING_INDEXED_OP` / `string.indexed-op`) because those cannot
 * be pack-enabled due to the lone-surrogate representability wall, nor at the
 * relational site (`STRING_RELATIONAL` / `string.relational`) by prior design
 * decision.
 */
export function packExitsFor(capabilityId: string, enabledPacks: ReadonlySet<string>): string[] {
  const exits: string[] = [];
  for (const descriptor of PACK_REGISTRY.values()) {
    if (descriptor.enables.includes(capabilityId) && !enabledPacks.has(descriptor.name)) {
      exits.push(
        `enable the \`${descriptor.name}\` pack (\`packs: ["${descriptor.name}"]\`) to accept arbitrary text`,
      );
    }
  }
  return exits;
}

/**
 * Return `cap` with a `pack` enabler appended for each enabled pack whose
 * descriptor lists `cap.id` in its `enables` array. This is the
 * registry→dispatch bridge: `PackDescriptor.enables: CapabilityId[]` becomes
 * `pack` Enablers on the capability, consulted by `chooseEnabler` after the
 * base/domain enablers, preserving preference order:
 *   base-conditional → domain-assertion → pack
 *
 * If no enabled pack declares the capability, the original capability object
 * is returned unchanged (zero-allocation fast path).
 */
export function withPackEnablers(cap: Capability, enabledPacks: ReadonlySet<string>): Capability {
  const packEnablers: Enabler[] = [];
  for (const name of enabledPacks) {
    const descriptor = PACK_REGISTRY.get(name);
    if (descriptor?.enables.includes(cap.id) === true) {
      packEnablers.push({ kind: "pack", packName: name, applies: (env) => env.packs.has(name) });
    }
  }
  if (packEnablers.length === 0) return cap;
  return { ...cap, enablers: [...cap.enablers, ...packEnablers] };
}
