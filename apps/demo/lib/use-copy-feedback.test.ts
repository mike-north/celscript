/**
 * Tests for the copy-to-clipboard feedback hook.
 *
 * The whole point of the hook is that clipboard writes can FAIL (unfocused
 * tab, Permissions-Policy, non-secure context) and the prior code swallowed
 * the rejection — so the failure path is the most important case here.
 *
 * Timer note: we drive the revert timer with `vi.useFakeTimers()`, so we must
 * NOT use `waitFor` (it polls on real timers and would hang). The clipboard
 * write resolves as a microtask, which we flush with `await act(async …)`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useCopyFeedback } from "./use-copy-feedback";

function stubClipboard(impl: { writeText: (t: string) => Promise<void> } | undefined): void {
  Object.defineProperty(globalThis, "navigator", {
    value: impl === undefined ? {} : { clipboard: impl },
    configurable: true,
    writable: true,
  });
}

/** A promise plus its resolver, so a test can resolve a write on demand. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Flush pending microtasks (the clipboard `.then`) under fake timers. */
async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("useCopyFeedback", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("starts idle", () => {
    stubClipboard({ writeText: () => Promise.resolve() });
    const { result } = renderHook(() => useCopyFeedback());
    expect(result.current.status).toBe("idle");
  });

  it("flips to copied on a successful write, then reverts after resetMs", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    stubClipboard({ writeText });
    const { result } = renderHook(() => useCopyFeedback(1500));

    act(() => {
      result.current.copy("hello");
    });
    await flushMicrotasks();
    expect(result.current.status).toBe("copied");
    expect(writeText).toHaveBeenCalledWith("hello");

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current.status).toBe("idle");
  });

  it("flips to error when the write REJECTS (the bug this hook fixes)", async () => {
    stubClipboard({ writeText: () => Promise.reject(new Error("NotAllowedError")) });
    const { result } = renderHook(() => useCopyFeedback());

    act(() => {
      result.current.copy("x");
    });
    await flushMicrotasks();
    expect(result.current.status).toBe("error");

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current.status).toBe("idle");
  });

  it("flips to error when the clipboard API is absent", () => {
    stubClipboard(undefined);
    const { result } = renderHook(() => useCopyFeedback());
    act(() => {
      result.current.copy("x");
    });
    expect(result.current.status).toBe("error");
  });

  it("a second click clears the first revert timer (no premature reset)", async () => {
    stubClipboard({ writeText: () => Promise.resolve() });
    const { result } = renderHook(() => useCopyFeedback(1500));

    act(() => {
      result.current.copy("a");
    });
    await flushMicrotasks();
    expect(result.current.status).toBe("copied");
    // 1000ms into the first window, click again — the first timer must not
    // fire at t=1500 and revert while the second feedback is showing.
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    act(() => {
      result.current.copy("b");
    });
    await flushMicrotasks();
    expect(result.current.status).toBe("copied");
    act(() => {
      vi.advanceTimersByTime(1000); // t=2000 overall, 1000 into 2nd
    });
    expect(result.current.status).toBe("copied");
    act(() => {
      vi.advanceTimersByTime(500); // full 1500 of the 2nd window
    });
    expect(result.current.status).toBe("idle");
  });

  it("does not touch state (no revert timer) when a write resolves after unmount", async () => {
    // Regression for the unmount race: `clip.writeText(...)` is async, so its
    // `.then` can run after the component unmounts. Without the mountedRef
    // guard, settle() would call setStatus on an unmounted component AND
    // schedule a 1500ms revert timer. The observable proof the guard works:
    // no timer is left scheduled after the late resolution.
    const write = deferred();
    stubClipboard({ writeText: () => write.promise });
    const { result, unmount } = renderHook(() => useCopyFeedback());

    act(() => {
      result.current.copy("x");
    });
    expect(vi.getTimerCount()).toBe(0); // write still pending — nothing scheduled yet

    unmount();
    write.resolve(); // success arrives only after the hook is gone
    await flushMicrotasks();

    // Guard short-circuited settle(): no revert timer scheduled post-unmount.
    expect(vi.getTimerCount()).toBe(0);
  });
});
