import type { Monaco } from "@monaco-editor/react";
// Theme JSONs are vendored under apps/demo/lib/themes/. They originate from
// the `monaco-themes` package, whose `exports` field intentionally hides the
// raw JSON files from bundlers — vendoring decouples us from that surface.
import Cobalt2 from "../lib/themes/cobalt2.json";
import Dracula from "../lib/themes/dracula.json";
import Monokai from "../lib/themes/monokai.json";
import NightOwl from "../lib/themes/night-owl.json";
import Nord from "../lib/themes/nord.json";
import SolarizedDark from "../lib/themes/solarized-dark.json";
import TomorrowNight from "../lib/themes/tomorrow-night.json";

/**
 * Monaco options shared between the source editor and the read-only CEL output.
 *
 * The two editors are stacked vertically in the playground so any difference
 * in gutter width — line number column, folding column, glyph margin, or
 * line-decorations width — visibly misaligns one frame against the other.
 * Pinning those options here keeps the gutters identical regardless of how
 * many lines each editor currently renders.
 */
export const SHARED_GUTTER_OPTIONS = {
  fontSize: 13,
  lineNumbers: "on",
  lineNumbersMinChars: 3,
  lineDecorationsWidth: 10,
  glyphMargin: true,
  folding: false,
} as const;

type DefineThemeArgs = Parameters<Monaco["editor"]["defineTheme"]>;
type ThemeData = DefineThemeArgs[1];

/**
 * Surface colors for the chrome around the editors. These wrap a single theme
 * so the panel border/header/buttons read as part of the editor's world rather
 * than a generic dark UI containing a colorful editor.
 *
 * At runtime the active palette is published as CSS custom properties on
 * `:root`; components read them via `var(--…)` to avoid prop-drilling.
 */
interface ThemeChrome {
  pageBg: string;
  pageText: string;
  panelBg: string;
  panelBorder: string;
  panelHeaderBg: string;
  panelHeaderText: string;
  blockedBg: string;
  blockedBorder: string;
  blockedText: string;
  btnBg: string;
  btnBorder: string;
  btnText: string;
}

interface ThemeEntry {
  /** Identifier registered with Monaco; passed to `<Editor theme={…} />`. */
  monacoName: string;
  data: ThemeData;
  chrome: ThemeChrome;
}

/**
 * Curated set of themes shown in the picker. Each entry bundles the Monaco
 * theme JSON with a hand-tuned chrome palette so the surrounding panels
 * harmonize with the editor's own colors rather than fighting them.
 */
export const THEMES = {
  Cobalt2: {
    monacoName: "celscript-cobalt2",
    data: Cobalt2 as ThemeData,
    chrome: {
      pageBg: "#0e1f2c",
      pageText: "#e1efff",
      panelBg: "#193549",
      panelBorder: "#1f4662",
      panelHeaderBg: "#142b3d",
      panelHeaderText: "#7eb2dd",
      blockedBg: "#3a1a26",
      blockedBorder: "#6b2240",
      blockedText: "#ff9aa5",
      btnBg: "#0d2b3e",
      btnBorder: "#1f4662",
      btnText: "#e1efff",
    },
  },
  Dracula: {
    monacoName: "celscript-dracula",
    data: Dracula as ThemeData,
    chrome: {
      pageBg: "#1a1b23",
      pageText: "#f8f8f2",
      panelBg: "#282a36",
      panelBorder: "#44475a",
      panelHeaderBg: "#21222c",
      panelHeaderText: "#bd93f9",
      blockedBg: "#2e1a26",
      blockedBorder: "#5a2f47",
      blockedText: "#ff79c6",
      btnBg: "#21222c",
      btnBorder: "#44475a",
      btnText: "#f8f8f2",
    },
  },
  Monokai: {
    monacoName: "celscript-monokai",
    data: Monokai as ThemeData,
    chrome: {
      pageBg: "#1a1b16",
      pageText: "#f8f8f2",
      panelBg: "#272822",
      panelBorder: "#3e3d32",
      panelHeaderBg: "#1e1f1c",
      panelHeaderText: "#a6e22e",
      blockedBg: "#2e1d1f",
      blockedBorder: "#5a2f38",
      blockedText: "#f92672",
      btnBg: "#1e1f1c",
      btnBorder: "#3e3d32",
      btnText: "#f8f8f2",
    },
  },
  "Night Owl": {
    monacoName: "celscript-nightowl",
    data: NightOwl as ThemeData,
    chrome: {
      pageBg: "#000c18",
      pageText: "#d6deeb",
      panelBg: "#011627",
      panelBorder: "#1d3b53",
      panelHeaderBg: "#001020",
      panelHeaderText: "#82aaff",
      blockedBg: "#2a1424",
      blockedBorder: "#5a2240",
      blockedText: "#ef5350",
      btnBg: "#001020",
      btnBorder: "#1d3b53",
      btnText: "#d6deeb",
    },
  },
  Nord: {
    monacoName: "celscript-nord",
    data: Nord as ThemeData,
    chrome: {
      pageBg: "#252a33",
      pageText: "#eceff4",
      panelBg: "#2e3440",
      panelBorder: "#3b4252",
      panelHeaderBg: "#272b35",
      panelHeaderText: "#88c0d0",
      blockedBg: "#3b2a30",
      blockedBorder: "#5e3a44",
      blockedText: "#bf616a",
      btnBg: "#272b35",
      btnBorder: "#3b4252",
      btnText: "#eceff4",
    },
  },
  "Solarized Dark": {
    monacoName: "celscript-solarized-dark",
    data: SolarizedDark as ThemeData,
    chrome: {
      pageBg: "#001f27",
      pageText: "#93a1a1",
      panelBg: "#002b36",
      panelBorder: "#073642",
      panelHeaderBg: "#001a22",
      panelHeaderText: "#93a1a1",
      blockedBg: "#2a1418",
      blockedBorder: "#5a2228",
      blockedText: "#dc322f",
      btnBg: "#001a22",
      btnBorder: "#073642",
      btnText: "#93a1a1",
    },
  },
  "Tomorrow Night": {
    monacoName: "celscript-tomorrow-night",
    data: TomorrowNight as ThemeData,
    chrome: {
      pageBg: "#16181a",
      pageText: "#c5c8c6",
      panelBg: "#1d1f21",
      panelBorder: "#373b41",
      panelHeaderBg: "#181a1c",
      panelHeaderText: "#81a2be",
      blockedBg: "#2a1618",
      blockedBorder: "#5a2228",
      blockedText: "#cc6666",
      btnBg: "#181a1c",
      btnBorder: "#373b41",
      btnText: "#c5c8c6",
    },
  },
} as const satisfies Record<string, ThemeEntry>;

export type ThemeKey = keyof typeof THEMES;
export const THEME_KEYS = Object.keys(THEMES) as ThemeKey[];
export const DEFAULT_THEME: ThemeKey = "Cobalt2";

export function isThemeKey(value: string): value is ThemeKey {
  return value in THEMES;
}

export function getMonacoThemeName(themeKey: ThemeKey): string {
  return THEMES[themeKey].monacoName;
}

let themesRegistered = false;

/**
 * Register every curated theme with Monaco. Idempotent — safe to call from
 * every editor's `beforeMount`. Registering all up front means switching
 * themes is a single `setTheme` call with no race against `defineTheme`.
 */
export function registerAllThemes(monaco: Monaco): void {
  if (themesRegistered) return;
  for (const entry of Object.values(THEMES)) {
    monaco.editor.defineTheme(entry.monacoName, entry.data);
  }
  themesRegistered = true;
}

const CHROME_VAR_MAP: Record<keyof ThemeChrome, string> = {
  pageBg: "--page-bg",
  pageText: "--page-text",
  panelBg: "--panel-bg",
  panelBorder: "--panel-border",
  panelHeaderBg: "--panel-header-bg",
  panelHeaderText: "--panel-header-text",
  blockedBg: "--blocked-bg",
  blockedBorder: "--blocked-border",
  blockedText: "--blocked-text",
  btnBg: "--btn-bg",
  btnBorder: "--btn-border",
  btnText: "--btn-text",
};

/**
 * Apply the theme's chrome palette to `:root` as CSS custom properties.
 * Components read these via `var(--…)` (see {@link PANEL_PALETTE}), so a
 * single call here recolors all panels, status bar, and buttons in one paint.
 */
export function applyThemeChrome(themeKey: ThemeKey): void {
  if (typeof document === "undefined") return;
  const { chrome } = THEMES[themeKey];
  const root = document.documentElement;
  for (const [key, varName] of Object.entries(CHROME_VAR_MAP) as [
    keyof ThemeChrome,
    string,
  ][]) {
    root.style.setProperty(varName, chrome[key]);
  }
}

/**
 * CSS-var-backed accessors for panel chrome colors. Components style with
 * these strings; the actual values change whenever {@link applyThemeChrome}
 * runs. Keeping the var names behind a constant avoids typos and keeps a
 * single source of truth for which surfaces use which token.
 */
export const PANEL_PALETTE = {
  page: "var(--page-bg)",
  panelBg: "var(--panel-bg)",
  panelBorder: "var(--panel-border)",
  headerBg: "var(--panel-header-bg)",
  headerText: "var(--panel-header-text)",
  statusBg: "var(--panel-header-bg)",
  statusBorder: "var(--panel-border)",
  blockedBg: "var(--blocked-bg)",
  blockedBorder: "var(--blocked-border)",
  blockedHeaderText: "var(--blocked-text)",
  buttonBg: "var(--btn-bg)",
  buttonBorder: "var(--btn-border)",
  buttonText: "var(--btn-text)",
} as const;
