/**
 * Demo-only authoring checks.
 *
 * The general-purpose celscript compiler is the source of truth for whether
 * a snippet has a valid entry point. This module piggybacks on that result
 * to surface a friendly warning in the playground when the convention isn't
 * followed.
 *
 * Currently a single check:
 *   - DEMO001 — the file must `export default expr(...)` so the value of the
 *     default export is the branded `Expression<Ctx>` type returned by
 *     `@mike-north/celscript-core`'s `expr`.
 *
 * We intentionally do **not** require a named `Context` type — an inline
 * parameter type like `(ctx: { foo: string }) => …` is just as good.
 */

export type DemoSeverity = "error" | "warning" | "info";

export interface DemoLintFinding {
  readonly code: string;
  readonly severity: DemoSeverity;
  readonly message: string;
  readonly range: { start: number; end: number };
}

interface LintInput {
  readonly source: string;
  /** Did the compiler find at least one valid `export default expr(...)` zone? */
  readonly hasZone: boolean;
}

export function lintDemoSnippet({ source, hasZone }: LintInput): DemoLintFinding[] {
  if (hasZone) return [];
  const firstLineEnd = source.indexOf("\n");
  const range = { start: 0, end: firstLineEnd === -1 ? source.length : firstLineEnd };
  return [
    {
      code: "DEMO001",
      severity: "warning",
      message:
        "Snippet has no valid entry point. Use `export default expr((ctx) => …)` so the default export is the branded `Expression<Ctx>` type returned by `@mike-north/celscript-core`.",
      range,
    },
  ];
}
