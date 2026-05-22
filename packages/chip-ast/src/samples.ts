/**
 * Hand-authored chip-AST samples used by PR 2's first vertical slice
 * before PR 4 wires `tsToChipAst` to the real compiler.
 *
 * Both samples mirror existing templates in `apps/demo/lib/templates.ts`:
 *
 * 1. `sampleAst` ← `adminCheck` — `user.role === "admin"`.
 *    The simplest access-rule shape: one destructured ctx key, one
 *    member access, one equality against a string literal.
 *
 * 2. `sampleAltAst` ← `adultGet` — `user.age >= 18 && req.method === "GET"`.
 *    Two-conjunct numeric/string comparison across two destructured keys.
 *
 * Pre-`computeIds`, every node's `id` is the empty string (a placeholder).
 * `computeIds` assigns the stable path-derived ids in pre-order. The
 * exported `sampleAst` / `sampleAltAst` are the post-`computeIds` shapes.
 *
 * The TS ranges are byte-accurate for the body text below each sample's
 * `source` constant, derived by hand from the source — they let PR 5's
 * sourcemap bridge map chip clicks back to a Monaco position even though
 * no compiler ran.
 */

import { computeIds } from "./ids.js";
import type { ChipNode } from "./types.js";

// ---------------------------------------------------------------------------
// Sample 1 — access rule: `user.role === "admin"`
// ---------------------------------------------------------------------------

/**
 * Source body the sample AST was authored against. Useful for the chip
 * renderer's "view source" affordance and for the round-trip tests.
 */
export const sampleAstSource = `user.role === "admin"`;

/**
 * Hand-authored chip-AST for `user.role === "admin"`.
 *
 * Shape:
 * ```
 * binop "==="
 *  ├─ path                     [user.role]
 *  │   ├─ binding "user"       [0..4]
 *  │   └─ memberSeg "role"     [4..9]
 *  └─ string "admin"           [14..21]
 * ```
 */
const sampleAstRaw: ChipNode = {
  id: "",
  kind: "binop",
  op: "===",
  range: { start: 0, end: 21 },
  left: {
    id: "",
    kind: "path",
    range: { start: 0, end: 9 },
    root: {
      id: "",
      kind: "binding",
      text: "user",
      range: { start: 0, end: 4 },
    },
    segments: [
      {
        id: "",
        kind: "memberSeg",
        text: "role",
        optional: false,
        range: { start: 4, end: 9 },
      },
    ],
  },
  right: {
    id: "",
    kind: "string",
    value: "admin",
    range: { start: 14, end: 21 },
  },
};

export const sampleAst: ChipNode = computeIds(sampleAstRaw);

// ---------------------------------------------------------------------------
// Sample 2 — numeric comparison: `user.age >= 18 && req.method === "GET"`
// ---------------------------------------------------------------------------

export const sampleAltAstSource = `user.age >= 18 && req.method === "GET"`;

/**
 * Hand-authored chip-AST for `user.age >= 18 && req.method === "GET"`.
 *
 * Shape:
 * ```
 * binop "&&"
 *  ├─ binop ">="
 *  │   ├─ path [user.age]
 *  │   │   ├─ binding "user"     [0..4]
 *  │   │   └─ memberSeg "age"    [4..8]
 *  │   └─ number 18              [12..14]
 *  └─ binop "==="
 *      ├─ path [req.method]
 *      │   ├─ binding "req"      [18..21]
 *      │   └─ memberSeg "method" [21..28]
 *      └─ string "GET"           [33..38]
 * ```
 */
const sampleAltAstRaw: ChipNode = {
  id: "",
  kind: "binop",
  op: "&&",
  range: { start: 0, end: 38 },
  left: {
    id: "",
    kind: "binop",
    op: ">=",
    range: { start: 0, end: 14 },
    left: {
      id: "",
      kind: "path",
      range: { start: 0, end: 8 },
      root: {
        id: "",
        kind: "binding",
        text: "user",
        range: { start: 0, end: 4 },
      },
      segments: [
        {
          id: "",
          kind: "memberSeg",
          text: "age",
          optional: false,
          range: { start: 4, end: 8 },
        },
      ],
    },
    right: {
      id: "",
      kind: "number",
      value: 18,
      raw: "18",
      range: { start: 12, end: 14 },
    },
  },
  right: {
    id: "",
    kind: "binop",
    op: "===",
    range: { start: 18, end: 38 },
    left: {
      id: "",
      kind: "path",
      range: { start: 18, end: 28 },
      root: {
        id: "",
        kind: "binding",
        text: "req",
        range: { start: 18, end: 21 },
      },
      segments: [
        {
          id: "",
          kind: "memberSeg",
          text: "method",
          optional: false,
          range: { start: 21, end: 28 },
        },
      ],
    },
    right: {
      id: "",
      kind: "string",
      value: "GET",
      range: { start: 33, end: 38 },
    },
  },
};

export const sampleAltAst: ChipNode = computeIds(sampleAltAstRaw);
