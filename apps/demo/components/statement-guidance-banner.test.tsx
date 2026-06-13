/**
 * Integration test for the statement-guidance banner in Playground.
 *
 * Verifies:
 *   - A statement-shaped initial body surfaces the guidance banner (after the
 *     200ms compile debounce) with a "Wrap in IIFE" action.
 *   - Clicking "Wrap in IIFE" rewrites the body to a zero-arg IIFE, which is
 *     an expression — so the banner disappears.
 *   - An expression-shaped body never shows the banner.
 *
 * Monaco isn't testable in jsdom, so the editor is stubbed with a textarea so
 * the test can observe the body value the playground holds.
 */

import { render, fireEvent, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Playground } from "./playground";

// Stub the Monaco editor with a textarea: it surfaces the current body value
// and forwards edits through onChange exactly as the real editor does.
vi.mock("./editor", () => ({
  Editor: ({
    value,
    onChange,
    modelPath,
  }: {
    value: string;
    onChange: (next: string) => void;
    modelPath?: string;
  }) => (
    <textarea
      // The playground renders two editors (context + body); key the stub off
      // the body model path so the test targets the right one.
      data-testid={
        modelPath?.includes("playground-body") ? "body-editor" : "context-editor"
      }
      value={value}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    />
  ),
}));

vi.mock("./cel-output", () => ({
  CelOutput: ({ cel }: { cel: string | null }) => (
    <div data-testid="cel-output">{cel ?? "(blocked)"}</div>
  ),
  // The Explanation pane (rendered by the playground) reuses BlockedBanner
  // from this module, so the mock must provide it.
  BlockedBanner: ({ message }: { message: string }) => (
    <div data-testid="blocked-banner">{message}</div>
  ),
}));

vi.mock("./decision-tree", () => ({
  DecisionTree: () => <div data-testid="decision-tree" />,
}));

vi.mock("./template-picker", () => ({
  TemplatePicker: () => <div data-testid="template-picker" />,
}));

vi.mock("./theme-picker", () => ({
  ThemePicker: () => <div data-testid="theme-picker" />,
}));

vi.mock("./status-bar", () => ({
  StatusBar: () => <div data-testid="status-bar" />,
}));

const SWITCH_BODY = `switch (role) {\n  case "admin":\n    return true;\n  default:\n    return false;\n}`;

describe("statement-guidance banner", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the banner for a statement-shaped body and hides it after Wrap in IIFE", () => {
    const { container, getByTestId, queryByTestId } = render(
      <Playground
        initialContext="type Context = { role: string }"
        initialBody={SWITCH_BODY}
      />,
    );

    // The banner derives from the debounced body — advance past the 200ms timer.
    act(() => {
      vi.advanceTimersByTime(250);
    });

    const banner = getByTestId("statement-guidance");
    expect(banner.textContent).toContain("`switch` is a statement");

    const wrapBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "Wrap in IIFE",
    );
    expect(wrapBtn).toBeTruthy();
    if (!wrapBtn) return;

    fireEvent.click(wrapBtn);

    // The body is now an IIFE expression. The editor reflects the new value.
    const editor = getByTestId("body-editor");
    if (!(editor instanceof HTMLTextAreaElement)) {
      throw new Error("body editor stub is not a textarea");
    }
    expect(editor.value.startsWith("(() => {")).toBe(true);
    expect(editor.value.trimEnd().endsWith("})()")).toBe(true);

    // After the debounce re-settles, the banner is gone (IIFE is an expression).
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(queryByTestId("statement-guidance")).toBeNull();
  });

  it("never shows the banner for an expression-shaped body", () => {
    const { queryByTestId } = render(
      <Playground
        initialContext="type Context = { user: { role: string } }"
        initialBody='user.role === "admin"'
      />,
    );
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(queryByTestId("statement-guidance")).toBeNull();
  });
});
