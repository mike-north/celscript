/**
 * Neutral render-tree types that sit between the clause tree and UI frameworks.
 * A React consumer maps these to JSX; a CLI consumer maps them to ANSI or plain text.
 *
 * Design: docs/superpowers/specs/2026-06-12-expression-explanations-design.md
 */

/** A single styled run of inline text within a block. */
export interface InlineRun {
  readonly style: "text" | "code" | "emphasis" | "marker";
  readonly text: string;
}

/** One "line" in the outline — an indented list of inline runs. */
export interface RenderBlock {
  /** 0-based outline depth. */
  readonly indent: number;
  readonly runs: readonly InlineRun[];
}
