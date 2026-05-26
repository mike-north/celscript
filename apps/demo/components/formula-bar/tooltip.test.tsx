/**
 * Tests for the Tooltip component and useTooltip hook.
 *
 * Verifies:
 *   - Hovering a chip with a known kind (e.g. `binding`) shows a tooltip
 *     with role="tooltip" and the expected EXPLAIN title.
 *   - Tooltip disappears (is null / not rendered) on mouse-leave.
 *   - Error chips show the error message text in the tooltip.
 *   - `punct` tokens produce no tooltip (describeToken returns null).
 */

import { render, fireEvent, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useState, type ReactNode } from "react";
import type { RenderToken } from "@mike-north/celscript-chip-ast";
import { Tooltip, useTooltip } from "./tooltip";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeToken(overrides: Partial<RenderToken> = {}): RenderToken {
  return {
    id: "test-id",
    kind: "binding",
    text: "user",
    depth: 0,
    groupIds: [],
    ...overrides,
  };
}

/**
 * A minimal test harness that wires `useTooltip` to a mock chip button,
 * then renders the `<Tooltip>` inside the same component so React state
 * flows correctly.
 */
function TooltipHarness({
  tok,
}: {
  tok: RenderToken;
}): ReactNode {
  const { tip, show, hide } = useTooltip();

  return (
    <div>
      <button
        data-testid="chip"
        onMouseEnter={(e) => {
          show(e, tok);
        }}
        onMouseLeave={() => {
          hide();
        }}
      >
        {tok.text}
      </button>
      <Tooltip tip={tip} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Tooltip", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("renders correctly from prop", () => {
    it("renders nothing when tip is null", () => {
      const { container } = render(<Tooltip tip={null} />);
      expect(container.firstChild).toBeNull();
    });

    it("renders with role=tooltip when tip is provided", () => {
      const tok = makeToken({ kind: "binding", text: "user" });
      render(<TooltipHarness tok={tok} />);
      const chip = screen.getByTestId("chip");
      fireEvent.mouseEnter(chip);
      const tooltip = screen.getByRole("tooltip");
      expect(tooltip).toBeTruthy();
    });

    it("shows the EXPLAIN kind label for a binding token", () => {
      const tok = makeToken({ kind: "binding", text: "user" });
      render(<TooltipHarness tok={tok} />);
      fireEvent.mouseEnter(screen.getByTestId("chip"));
      const tooltip = screen.getByRole("tooltip");
      // EXPLAIN binding.kind = "destructured binding"
      expect(tooltip.textContent).toContain("destructured binding");
    });

    it("shows the EXPLAIN title for a binding token", () => {
      const tok = makeToken({ kind: "binding", text: "user" });
      render(<TooltipHarness tok={tok} />);
      fireEvent.mouseEnter(screen.getByTestId("chip"));
      const tooltip = screen.getByRole("tooltip");
      // EXPLAIN binding.title = "binding"
      expect(tooltip.textContent).toContain("binding");
    });

    it("shows the EXPLAIN body for a string token", () => {
      const tok = makeToken({ kind: "string", text: '"admin"' });
      render(<TooltipHarness tok={tok} />);
      fireEvent.mouseEnter(screen.getByTestId("chip"));
      const tooltip = screen.getByRole("tooltip");
      expect(tooltip.textContent).toContain("Constant string");
    });

    it("shows 'Lowers to' hint when EXPLAIN has a cel field", () => {
      // `useTooltip().show` now derives `macroName` from `tok.text` for
      // arrayMacro tokens, so the harness can drive the full path
      // (hover → tooltip with `.some`'s per-macro EXPLAIN entry which
      // carries a CEL lowering hint). Earlier this test was a no-op
      // because the macroName never reached describeToken.
      const tok = makeToken({ kind: "arrayMacro", text: "some" });
      render(<TooltipHarness tok={tok} />);
      fireEvent.mouseEnter(screen.getByTestId("chip"));
      const tooltip = screen.getByRole("tooltip");
      expect(tooltip.textContent).toContain("Lowers to");
      expect(tooltip.textContent).toContain("array.exists");
    });
  });

  describe("tooltip with cel hint", () => {
    it("renders 'Lowers to' text when explanation has a cel field", () => {
      // We drive this via the Tooltip directly with a known tip state.
      const tok = makeToken({ kind: "arrayMacro", text: "some" });
      const tipState = {
        x: 100,
        y: 200,
        tok,
        info: {
          kind: "array macro",
          title: ".some",
          body: "Existential — returns true if the predicate holds for at least one element.",
          cel: "array.exists(x, predicate)",
        },
      };
      render(<Tooltip tip={tipState} />);
      const tooltip = screen.getByRole("tooltip");
      expect(tooltip.textContent).toContain("Lowers to");
      expect(tooltip.textContent).toContain("array.exists(x, predicate)");
    });
  });

  describe("error tokens", () => {
    it("applies err modifier class for error kind tokens", () => {
      const tok = makeToken({ kind: "error", text: "<?>", error: "unsupported expression" });
      render(<TooltipHarness tok={tok} />);
      fireEvent.mouseEnter(screen.getByTestId("chip"));
      const tooltip = screen.getByRole("tooltip");
      expect(tooltip.className).toContain("fb-tooltip-err");
    });

    it("shows the error message text for error tokens", () => {
      const tok = makeToken({ kind: "error", text: "<?>", error: "unsupported expression" });
      const tipState = {
        x: 100,
        y: 200,
        tok,
        info: {
          kind: "error",
          title: "unknown token",
          body: "This token does not resolve to a supported expression.",
        },
      };
      render(<Tooltip tip={tipState} />);
      const tooltip = screen.getByRole("tooltip");
      expect(tooltip.textContent).toContain("unsupported expression");
    });
  });

  describe("mouse leave hides tooltip", () => {
    it("tooltip disappears on mouse leave (useTooltip sets tip to null)", () => {
      const tok = makeToken({ kind: "binding", text: "user" });
      render(<TooltipHarness tok={tok} />);
      const chip = screen.getByTestId("chip");

      // Show
      fireEvent.mouseEnter(chip);
      expect(screen.getByRole("tooltip")).toBeTruthy();

      // Hide
      fireEvent.mouseLeave(chip);
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
  });

  describe("punct tokens have no tooltip", () => {
    it("hovering a punct token does not show a tooltip", () => {
      const tok = makeToken({ kind: "punct", text: "," });
      render(<TooltipHarness tok={tok} />);
      fireEvent.mouseEnter(screen.getByTestId("chip"));
      // describeToken("punct") returns null → no tooltip rendered
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
  });
});

/**
 * Regression: tooltip must not persist when the mouse moves from one chip to
 * a no-tooltip chip (punct). The hide → show sequence must fully clear state.
 */
describe("TooltipHarness multi-chip sequence", () => {
  it("clears tooltip when moving to a punct chip after a binding chip", () => {
    function MultiChipHarness(): ReactNode {
      const { tip, show, hide } = useTooltip();
      const [active, setActive] = useState<RenderToken | null>(null);
      const bindingTok = makeToken({ id: "b", kind: "binding", text: "user" });
      const punctTok = makeToken({ id: "p", kind: "punct", text: "," });

      return (
        <div>
          <button
            data-testid="binding-chip"
            onMouseEnter={(e) => {
              setActive(bindingTok);
              show(e, bindingTok);
            }}
            onMouseLeave={() => {
              hide();
              setActive(null);
            }}
          >
            user
          </button>
          <button
            data-testid="punct-chip"
            onMouseEnter={(e) => {
              setActive(punctTok);
              show(e, punctTok);
            }}
            onMouseLeave={() => {
              hide();
              setActive(null);
            }}
          >
            {","}
          </button>
          <Tooltip tip={tip} />
          {/* Make linter happy: active is read */}
          <span data-testid="active">{active?.id ?? "none"}</span>
        </div>
      );
    }

    render(<MultiChipHarness />);

    // Hover binding → tooltip shows
    fireEvent.mouseEnter(screen.getByTestId("binding-chip"));
    expect(screen.queryByRole("tooltip")).not.toBeNull();

    // Leave binding
    fireEvent.mouseLeave(screen.getByTestId("binding-chip"));
    expect(screen.queryByRole("tooltip")).toBeNull();

    // Hover punct → no tooltip (describeToken returns null)
    fireEvent.mouseEnter(screen.getByTestId("punct-chip"));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
