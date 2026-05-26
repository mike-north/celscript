"use client";

/**
 * Inspector panel component.
 *
 * Ported from `~/Downloads/Formula editor/editor.jsx` (lines ~265–353,
 * the `Inspector` component), adapted to TypeScript + the typed chip-AST
 * surface. The diagnostics section from the original is omitted — it
 * contained hard-coded placeholder text. Real diagnostics wire in PR 5.
 *
 * The panel shows:
 *  - Empty state when `selectedId` is `null`.
 *  - When a chip is selected:
 *      • token   — chip text
 *      • role    — EXPLAIN kind string
 *      • semantics — EXPLAIN body
 *      • lowers to — EXPLAIN.cel (if present)
 *      • depth    — render depth
 *      • in groups — groupIds chain
 *      • error    — tok.error if set
 *  - CEL preview for the full AST (using `lowerToCelPreview`) with syntax
 *    highlighting from `highlightCel`.
 *  - The AST tree viewer (via `TreeRow`).
 */

import type { ReactNode } from "react";
import { useMemo } from "react";
import { type ChipNode, lowerToCelPreview } from "@mike-north/celscript-chip-ast";
import type { RenderToken } from "@mike-north/celscript-chip-ast";
import { describeToken } from "./explain";
import { highlightCel } from "./cel-highlight";
import { TreeRow } from "./tree-row";

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface InspectorProps {
  /**
   * The full flattened render-token list from `flattenForRender`. Used to
   * look up the selected token by id.
   */
  tokens: readonly RenderToken[];
  /** Currently selected chip id, or `null` for empty state. */
  selectedId: string | null;
  /** The full chip-AST — used for the CEL preview and the tree view. */
  ast: ChipNode;
  /** Called when the user clicks a row in the AST tree. */
  onSelect: (id: string) => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Two-panel inspector:
 *  - Left panel: token key-value table + CEL lowering preview.
 *  - Right panel: AST tree viewer.
 *
 * The split layout is CSS grid; the `.fb-inspector` container sets
 * `grid-template-columns: 1.2fr 1fr`.
 */
export function Inspector({
  tokens,
  selectedId,
  ast,
  onSelect,
}: InspectorProps): ReactNode {
  // Find the selected token in the flat render list.
  const sel = useMemo(
    () => tokens.find((t) => t.id === selectedId) ?? null,
    [tokens, selectedId],
  );

  // EXPLAIN lookup for the selected token. The derived options mirror
  // `useTooltip`'s show callback (in `tooltip.tsx`) so the inspector and
  // tooltip never diverge:
  //  - `arrayMacro` chips route to the per-macro EXPLAIN entry via
  //    `tok.text` (which `flattenForRender` sets to the macro name).
  //  - `binding` chips with `isLocal: true` (i.e. flattened from a
  //    `LocalBindingNode`) route to the pattern-local explainer instead
  //    of the destructured-ctx-key one.
  // Conditional spreads avoid assigning `undefined` to optional fields
  // under `exactOptionalPropertyTypes`.
  const info = useMemo(() => {
    if (sel === null) return null;
    const opts = {
      ...(sel.opKind !== undefined ? { opKind: sel.opKind } : {}),
      ...(sel.kind === "arrayMacro" ? { macroName: sel.text } : {}),
      ...(sel.kind === "binding" && sel.isLocal === true
        ? { isLocalBinding: true }
        : {}),
    };
    return describeToken(sel.kind, opts);
  }, [sel]);

  // CEL preview for the whole AST.
  const cel = useMemo(() => lowerToCelPreview(ast), [ast]);
  const celParts = useMemo(() => highlightCel(cel), [cel]);

  return (
    <div className="fb-inspector">
      {/* ---- Inspector panel ---- */}
      <div className="fb-panel">
        <div className="fb-panel-head">
          <h3 className="fb-panel-title">Inspector</h3>
          <span className="fb-panel-tag">{sel !== null ? sel.kind : "—"}</span>
        </div>
        <div className="fb-panel-body">
          {sel === null ? (
            <div className="fb-inspector-empty">
              Select a token to see its semantics, type information, and CEL
              lowering.
            </div>
          ) : (
            <div className="fb-kv">
              <div className="fb-kv-k">token</div>
              <div className="fb-kv-v">
                <code>{sel.text}</code>
              </div>

              <div className="fb-kv-k">role</div>
              <div className="fb-kv-v">
                {info !== null ? info.kind : sel.kind}
              </div>

              <div className="fb-kv-k">semantics</div>
              <div className="fb-kv-v">
                {info !== null ? info.body : "—"}
              </div>

              {info?.cel !== undefined ? (
                <>
                  <div className="fb-kv-k">lowers to</div>
                  <div className="fb-kv-v">
                    <code>{info.cel}</code>
                  </div>
                </>
              ) : null}

              <div className="fb-kv-k">depth</div>
              <div className="fb-kv-v">{sel.depth}</div>

              {sel.groupIds.length > 0 ? (
                <>
                  <div className="fb-kv-k">in groups</div>
                  <div className="fb-kv-v fb-kv-groups">
                    {sel.groupIds.map((g) => (
                      <code key={g}>{g}</code>
                    ))}
                  </div>
                </>
              ) : null}

              {sel.error !== undefined ? (
                <>
                  <div className="fb-kv-k">error</div>
                  <div className="fb-kv-v fb-kv-error">{sel.error}</div>
                </>
              ) : null}
            </div>
          )}

          <div className="fb-section-title">CEL lowering</div>
          <div className="fb-lower" aria-label="CEL lowering preview">
            {celParts.map((p, i) => (
              <span key={i} className={p.cls}>{p.txt}</span>
            ))}
          </div>
        </div>
      </div>

      {/* ---- AST tree panel ---- */}
      <div className="fb-panel">
        <div className="fb-panel-head">
          <h3 className="fb-panel-title">AST</h3>
          <span className="fb-panel-tag">TypeScript-shaped</span>
        </div>
        <div className="fb-panel-body">
          <div className="fb-tree" role="tree" aria-label="Chip AST">
            <TreeRow
              node={ast}
              indent={0}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
