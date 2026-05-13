"use client";

import { THEME_KEYS, isThemeKey, type ThemeKey } from "./monaco-shared";

interface ThemePickerProps {
  value: ThemeKey;
  onChange: (key: ThemeKey) => void;
}

export function ThemePicker({ value, onChange }: ThemePickerProps) {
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
      <label htmlFor="celscript-theme-picker">Theme:</label>
      <select
        id="celscript-theme-picker"
        value={value}
        onChange={(e) => {
          const next = e.target.value;
          if (isThemeKey(next)) onChange(next);
        }}
        style={{
          background: "var(--btn-bg)",
          color: "var(--btn-text)",
          border: "1px solid var(--btn-border)",
          borderRadius: 6,
          padding: "4px 8px",
          fontSize: 12,
          cursor: "pointer",
          minWidth: 150,
        }}
      >
        {THEME_KEYS.map((k) => (
          <option key={k} value={k}>
            {k}
          </option>
        ))}
      </select>
    </div>
  );
}
