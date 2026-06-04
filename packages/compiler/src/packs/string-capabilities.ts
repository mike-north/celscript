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

/** The index-exposing string methods (substring/slice/charAt/indexOf/lastIndexOf):
 *  UTF-16-indexed in JS, code-point-indexed in CEL, so value-equivalent only when
 *  the operand is statically BMP/ASCII. */
export const STRING_INDEXED_OP: Capability = {
  id: "string.indexed-op",
  label: "UTF-16-indexed string method",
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
 * basis so that advanced-strings is only advertised at `.length` (the only
 * capability it enables in Phase 3a), never at index-method or relational
 * sites (which it does not yet enable).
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
