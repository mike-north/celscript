"use client";

import type { ExplanationResult, InlineRun, RenderBlock } from "@mike-north/celscript-explain";
import { renderOutline, renderSentence } from "@mike-north/celscript-explain";
import { BlockedBanner } from "./cel-output";
import "./explanation.css";

interface ExplanationProps {
  result: ExplanationResult | null;
  blocked?: boolean;
}

/**
 * Presentational component that renders a human-readable explanation of a
 * celscript zone. Accepts a pre-computed ExplanationResult (or null when
 * the explain pass hasn't run yet) and a blocked flag.
 *
 * Render logic:
 *   - blocked        → BlockedBanner (consistent with CelOutput / DecisionTree)
 *   - result is null → quiet "No explanation available." message
 *   - otherwise      → sentence summary (if available) + structured outline blocks
 */
export function Explanation({ result, blocked = false }: ExplanationProps) {
  if (blocked) {
    return <BlockedBanner message="Resolve the source errors to see the explanation." />;
  }

  if (result === null) {
    return <div className="explanation-empty">No explanation available.</div>;
  }

  const sentence = renderSentence(result.root);
  const blocks = renderOutline(result.root);
  const hasPartialCoverage = result.coverage.opaqueClauses + result.coverage.codePhrases > 0;

  // Capitalize the first letter and append a period to the sentence fragment.
  // renderSentence returns lowercase with no trailing period, per the spec.
  const formattedSentence =
    sentence !== null && sentence.length > 0
      ? sentence.charAt(0).toUpperCase() + sentence.slice(1) + "."
      : null;

  return (
    <div className="explanation-root">
      {formattedSentence !== null && <p className="explanation-sentence">{formattedSentence}</p>}
      {blocks.length > 0 && (
        <div className="explanation-outline">
          {blocks.map((block, i) => (
            // Using index as key is fine here — blocks are derived purely from
            // result.root which is replaced wholesale on each render.
            <ExplanationBlock key={i} block={block} />
          ))}
        </div>
      )}
      {hasPartialCoverage && (
        <p className="explanation-coverage-note">
          Parts of this rule are shown as code because they have no plain-language template yet.
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

interface ExplanationBlockProps {
  block: RenderBlock;
}

function ExplanationBlock({ block }: ExplanationBlockProps) {
  return (
    <div className="explanation-block" style={{ paddingLeft: block.indent * 16 }}>
      {block.runs.map((run, i) => (
        <InlineRunSpan key={i} run={run} />
      ))}
    </div>
  );
}

interface InlineRunSpanProps {
  run: InlineRun;
}

function InlineRunSpan({ run }: InlineRunSpanProps): React.ReactElement {
  switch (run.style) {
    case "code":
      return <code>{run.text}</code>;
    case "emphasis":
      return <strong>{run.text}</strong>;
    case "marker":
      return <span className="explain-marker">{run.text}</span>;
    case "text":
      return <>{run.text}</>;
    default:
      // Exhaustiveness guard: if a new InlineRun style is added to the
      // explain package without updating this component, TypeScript will
      // error here rather than silently rendering nothing.
      run.style satisfies never;
      return <>{run.text}</>;
  }
}
