"use client";

import { useMemo, useState } from "react";
import { TEMPLATES, type Template } from "../lib/templates";

interface TemplatePickerProps {
  onLoad: (template: Template) => void;
}

export function TemplatePicker({ onLoad }: TemplatePickerProps) {
  const [selected, setSelected] = useState<string>("");

  const { valid, diagnostic } = useMemo(() => {
    const v: Template[] = [];
    const d: Template[] = [];
    for (const t of TEMPLATES) {
      (t.kind === "valid" ? v : d).push(t);
    }
    return { valid: v, diagnostic: d };
  }, []);

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        fontSize: 12,
        color: "#9aa4b2",
      }}
    >
      <label htmlFor="celscript-template-picker">Examples:</label>
      <select
        id="celscript-template-picker"
        value={selected}
        onChange={(e) => {
          const id = e.target.value;
          const template = TEMPLATES.find((t) => t.id === id);
          if (template) onLoad(template);
          // Reset to placeholder so the same option can be re-selected later.
          setSelected("");
        }}
        style={{
          background: "var(--btn-bg)",
          color: "var(--btn-text)",
          border: "1px solid var(--btn-border)",
          borderRadius: 6,
          padding: "4px 8px",
          fontSize: 12,
          cursor: "pointer",
          minWidth: 260,
        }}
      >
        <option value="" disabled>
          Load example…
        </option>
        <optgroup label="Working snippets">
          {valid.map((t) => (
            <option key={t.id} value={t.id} title={t.description}>
              {complexityDots(t.complexity)} {t.name}
            </option>
          ))}
        </optgroup>
        <optgroup label="Authoring feedback (intentional mistakes)">
          {diagnostic.map((t) => (
            <option key={t.id} value={t.id} title={t.description}>
              {complexityDots(t.complexity)} {t.name}
            </option>
          ))}
        </optgroup>
      </select>
    </div>
  );
}

function complexityDots(level: 1 | 2 | 3 | 4): string {
  return "●".repeat(level) + "○".repeat(4 - level);
}
