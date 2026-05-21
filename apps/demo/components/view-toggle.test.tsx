/**
 * Integration test for the Code/Chips toggle in Playground.
 *
 * Verifies:
 *   - The toggle exists in the rendered Playground.
 *   - Clicking "Chips" switches the body pane to the chip view.
 *   - Clicking "Code" switches back to the Monaco-backed view.
 *
 * Note: Monaco editor itself is not testable in jsdom — we stub the editor
 * component. The panel title text changes based on view state and is
 * asserted as a proxy for view switching.
 */

import { render, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Playground } from "./playground";

// ---------------------------------------------------------------------------
// Monaco mock — the Monaco editor component requires a DOM environment that
// jsdom doesn't fully provide. We stub the editor module so tests can run
// without a real Monaco setup.
// ---------------------------------------------------------------------------

vi.mock("./editor", () => ({
  Editor: ({ value }: { value: string }) => (
    <div data-testid="monaco-editor">{value}</div>
  ),
}));

vi.mock("./cel-output", () => ({
  CelOutput: ({ cel }: { cel: string | null }) => (
    <div data-testid="cel-output">{cel ?? "(blocked)"}</div>
  ),
}));

vi.mock("./decision-tree", () => ({
  DecisionTree: () => <div data-testid="decision-tree" />,
}));

vi.mock("./template-picker", () => ({
  TemplatePicker: ({ onLoad }: { onLoad: (t: unknown) => void }) => (
    <button
      data-testid="template-picker"
      onClick={() => {
        onLoad({
          context: "",
          body: "true",
          mode: "expression",
        });
      }}
    >
      Pick template
    </button>
  ),
}));

vi.mock("./theme-picker", () => ({
  ThemePicker: () => <div data-testid="theme-picker" />,
}));

vi.mock("./status-bar", () => ({
  StatusBar: () => <div data-testid="status-bar" />,
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const DEFAULT_PROPS = {
  initialContext: "type Context = { user: { role: string } }",
  initialBody: 'user.role === "admin"',
  initialMode: "expression" as const,
};

/** Find the Code/Chips toggle and return its buttons. */
function getToggleButtons(container: HTMLElement): {
  codeBtn: Element | null;
  chipsBtn: Element | null;
} {
  const toggle = container.querySelector('[data-testid="code-chips-toggle"]');
  const buttons = Array.from(toggle?.querySelectorAll("button") ?? []);
  return {
    codeBtn: buttons.find((b) => b.textContent === "Code") ?? null,
    chipsBtn: buttons.find((b) => b.textContent === "Chips") ?? null,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Code/Chips toggle", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the toggle with Code and Chips options", () => {
    const { container } = render(<Playground {...DEFAULT_PROPS} />);
    const toggle = container.querySelector('[data-testid="code-chips-toggle"]');
    expect(toggle).toBeTruthy();
    const { codeBtn, chipsBtn } = getToggleButtons(container);
    expect(codeBtn).toBeTruthy();
    expect(chipsBtn).toBeTruthy();
  });

  it("starts in Code view (Monaco editor is present)", () => {
    const { container } = render(<Playground {...DEFAULT_PROPS} />);
    expect(container.querySelector('[data-testid="monaco-editor"]')).toBeTruthy();
    expect(container.querySelector(".formula-bar-root")).toBeNull();
  });

  it("clicking Chips switches to chip view", () => {
    const { container } = render(<Playground {...DEFAULT_PROPS} />);
    const { chipsBtn } = getToggleButtons(container);
    expect(chipsBtn).not.toBeNull();
    if (chipsBtn === null) return;
    fireEvent.click(chipsBtn);
    // Chip view renders FormulaBar which has formula-bar-root class.
    expect(container.querySelector(".formula-bar-root")).toBeTruthy();
  });

  it("clicking Code after Chips switches back to code view", () => {
    const { container } = render(<Playground {...DEFAULT_PROPS} />);
    const { codeBtn, chipsBtn } = getToggleButtons(container);
    expect(codeBtn).not.toBeNull();
    expect(chipsBtn).not.toBeNull();
    if (codeBtn === null || chipsBtn === null) return;

    fireEvent.click(chipsBtn);
    expect(container.querySelector(".formula-bar-root")).toBeTruthy();

    fireEvent.click(codeBtn);
    expect(container.querySelector(".formula-bar-root")).toBeNull();
    expect(
      container.querySelector('[data-testid="monaco-editor"]'),
    ).toBeTruthy();
  });

  it("chips view panel title changes to reflect chip view", () => {
    const { container } = render(<Playground {...DEFAULT_PROPS} />);
    const { chipsBtn } = getToggleButtons(container);
    if (chipsBtn === null) return;
    fireEvent.click(chipsBtn);

    // The panel title should mention "chip view".
    const allTextNodes = Array.from(container.querySelectorAll("*")).filter(
      (el) => el.textContent.toLowerCase().includes("chip view"),
    );
    expect(allTextNodes.length).toBeGreaterThan(0);
  });

  it("Code is active (aria-checked=true) when in code view", () => {
    const { container } = render(<Playground {...DEFAULT_PROPS} />);
    const { codeBtn } = getToggleButtons(container);
    expect(codeBtn?.getAttribute("aria-checked")).toBe("true");
  });

  it("Chips is active (aria-checked=true) after switching to chips view", () => {
    const { container } = render(<Playground {...DEFAULT_PROPS} />);
    const { chipsBtn } = getToggleButtons(container);
    if (chipsBtn === null) return;
    fireEvent.click(chipsBtn);
    expect(chipsBtn.getAttribute("aria-checked")).toBe("true");
  });
});
