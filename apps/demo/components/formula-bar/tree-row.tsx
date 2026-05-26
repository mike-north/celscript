"use client";

/**
 * Recursive AST tree viewer component.
 *
 * Ported from `~/Downloads/Formula editor/editor.jsx` (lines ~188–262,
 * the `TreeRow` component), updated for the full typed `ChipNode` taxonomy
 * from `@mike-north/celscript-chip-ast`.
 *
 * Every `ChipNode` kind from the discriminated union is handled. Tier 3
 * nodes (`switch`, `forOf`, `forIn`, `iife`, `typeofNarrow`) render as
 * collapsed single rows labeled `[tier-3: <construct>]` — clicking them
 * still updates the inspector selection.
 *
 * Click on any row fires `onSelect(node.id)`. The row with
 * `node.id === selectedId` gets `data-selected="true"` (highlighted by CSS).
 */

import type { ReactNode } from "react";
import type { ChipNode } from "@mike-north/celscript-chip-ast";

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface TreeRowProps {
  /** The node to render. */
  node: ChipNode;
  /** Current indentation level (0 = root). */
  indent: number;
  /** The currently-selected chip id. */
  selectedId: string | null;
  /** Called with the node id when the user clicks this row. */
  onSelect: (id: string) => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Render the shared row shell: indent pads, badge, label text, and selection
 * state. Children of composite nodes are rendered below using `<TreeRow>`
 * recursively.
 */
function Row({
  id,
  badge,
  label,
  indent,
  selectedId,
  onSelect,
  children,
}: {
  id: string;
  badge: string;
  label: string;
  indent: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  children?: ReactNode;
}): ReactNode {
  const pads = Array.from({ length: indent }, (_, k) => (
    <span key={k} className="fb-tree-indent" />
  ));
  return (
    <>
      <div
        className="fb-tree-row"
        // `role="treeitem"` matches the parent's `role="tree"` on
        // `<div className="fb-tree">` in `inspector.tsx`. ARIA requires
        // the immediate children of a tree to be treeitems — using
        // `role="button"` here made the tree structure invalid for
        // assistive technology.
        role="treeitem"
        // ARIA tree levels are 1-based; `indent` is 0 for the root.
        aria-level={indent + 1}
        aria-selected={id === selectedId ? true : undefined}
        data-selected={id === selectedId ? "true" : "false"}
        tabIndex={0}
        onClick={() => {
          onSelect(id);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            // Without `preventDefault`, Space on a focused element with
            // `tabIndex={0}` scrolls the page in most browsers — an
            // accessibility/keyboard UX bug that the Copilot review
            // flagged. `Enter` doesn't trigger a default scroll, but
            // preventing both keeps the behavior consistent.
            e.preventDefault();
            onSelect(id);
          }
        }}
      >
        {pads}
        <span className="fb-tree-badge">{badge}</span>
        <span className="fb-tree-lbl">{label}</span>
      </div>
      {children}
    </>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Recursively renders a `ChipNode` as a row (or rows) in the AST tree panel.
 *
 * Architectural decision for Tier 3 nodes: they are rendered as a single
 * collapsed row. The user can click to select them (which reveals the
 * inspector's "Tier 3: switch to Monaco" message). Full chip rendering for
 * these construct kinds is deferred to a later PR.
 */
export function TreeRow({
  node,
  indent,
  selectedId,
  onSelect,
}: TreeRowProps): ReactNode {
  const row = (badge: string, label: string, children?: ReactNode): ReactNode => (
    <Row
      id={node.id}
      badge={badge}
      label={label}
      indent={indent}
      selectedId={selectedId}
      onSelect={onSelect}
    >
      {children}
    </Row>
  );

  const child = (n: ChipNode): ReactNode => (
    <TreeRow
      key={n.id}
      node={n}
      indent={indent + 1}
      selectedId={selectedId}
      onSelect={onSelect}
    />
  );

  switch (node.kind) {
    case "ctx":
      return row("ctx", "ctx");

    case "ident":
      return row("ident", node.text);

    case "binding":
      return row("binding", node.text);

    case "localBinding":
      return row("local", node.text);

    case "param":
      return row("param", node.text);

    case "string":
      return row("string", JSON.stringify(node.value));

    case "number":
      return row("number", node.raw);

    case "bool":
      return row("bool", String(node.value));

    case "null":
      return row("null", "null");

    case "template":
      return row("template", `\`${node.value}\``);

    case "path": {
      // The label summarises the full chain. For an `indexSeg` we don't
      // have a single textual rendering of `seg.index` (it's an arbitrary
      // ChipNode), so we use `[…]` as a placeholder in the label and
      // render the index expression as its own child row below. The
      // `]` is closed here so paths like `arr?.[0]` show as `arr?.[…]`
      // in the badge rather than the previous unmatched `arr?.[`.
      const label = node.segments
        .map((s) =>
          s.kind === "memberSeg"
            ? (s.optional ? "?." : ".") + s.text
            : (s.optional ? "?.[" : "[") + "…]",
        )
        .join("");
      // Children: the root, plus one child row per `indexSeg` so the
      // expression that selects the element is itself a clickable row
      // (previously the index expression was dropped entirely).
      return row(
        "path",
        label,
        <>
          {child(node.root)}
          {node.segments
            .filter((s): s is typeof s & { kind: "indexSeg" } => s.kind === "indexSeg")
            .map((s) => child(s.index))}
        </>,
      );
    }

    case "binop":
      return row("binop", node.op, (
        <>
          {child(node.left)}
          {child(node.right)}
        </>
      ));

    case "unary":
      return row("unary", node.op, child(node.argument));

    case "ternary":
      return row("ternary", "? :", (
        <>
          {child(node.test)}
          {child(node.consequent)}
          {child(node.alternate)}
        </>
      ));

    case "paren":
      return row("paren", "( )", child(node.child));

    case "arrow":
      return row(
        "arrow",
        `(${node.params.map((p) => p.text).join(", ")}) =>`,
        child(node.body),
      );

    case "call":
      return row("call", "callee(args)", (
        <>
          {child(node.callee)}
          {node.args.map((a) => child(a))}
        </>
      ));

    case "method":
      return row("method", `.${node.name}(…)`, (
        <>
          {child(node.receiver)}
          {node.args.map((a) => child(a))}
        </>
      ));

    case "macro":
      return row("macro", `.${node.name}(…)`, (
        <>
          {child(node.receiver)}
          {child(node.callback)}
        </>
      ));

    case "builtinCall":
      return row("builtin", `${node.name}(…)`, node.args.map((a) => child(a)));

    case "array":
      return row("array", `[${String(node.elements.length)}]`, node.elements.map((e) => child(e)));

    case "object":
      return row(
        "object",
        `{${node.properties.map((p) => p.key).join(", ")}}`,
        node.properties.map((p) => child(p)),
      );

    case "objProp":
      return row("prop", node.key, child(node.value));

    case "objPat":
      return row(
        "objPat",
        `{${node.properties.map((p) => p.key).join(", ")}}`,
        node.properties.map((p) => child(p)),
      );

    case "objPatProp":
      return row(
        "patProp",
        node.alias !== undefined && node.alias !== node.key
          ? `${node.key}: ${node.alias}`
          : node.key,
      );

    case "arrPat":
      return row(
        "arrPat",
        `[${String(node.elements.length)}]`,
        node.elements.map((el, i) =>
          el !== null ? (
            <TreeRow
              key={el.id}
              node={el}
              indent={indent + 1}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          ) : (
            <div key={`hole-${String(i)}`} className="fb-tree-row">
              {Array.from({ length: indent + 1 }, (_, k) => (
                <span key={k} className="fb-tree-indent" />
              ))}
              <span className="fb-tree-badge">hole</span>
              <span className="fb-tree-lbl" />
            </div>
          ),
        ),
      );

    case "const":
      return row("const", node.name, (
        <>
          {child(node.binding)}
          {child(node.initializer)}
        </>
      ));

    case "return":
      return row(
        "return",
        "",
        node.argument !== undefined ? child(node.argument) : undefined,
      );

    case "block": {
      const n = node.statements.length;
      return row(
        "block",
        `${String(n)} stmt${n === 1 ? "" : "s"}`,
        node.statements.map((s) => child(s)),
      );
    }

    // Tier 3 — collapsed placeholders
    case "switch":
      return row("tier-3", "[switch: use Monaco]");

    case "forOf":
      return row("tier-3", "[for-of: use Monaco]");

    case "forIn":
      return row("tier-3", "[for-in: use Monaco]");

    case "iife":
      return row("tier-3", "[iife: use Monaco]");

    case "typeofNarrow":
      return row("tier-3", "[typeof narrow: use Monaco]");

    case "unknown":
      return row("?", node.source);
  }
}
