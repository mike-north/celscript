/**
 * A copy-to-clipboard hook that surfaces BOTH success and failure.
 *
 * `navigator.clipboard.writeText` rejects in real situations — an unfocused
 * tab, a Permissions-Policy that disallows clipboard-write (common in
 * embedded iframes), or a non-secure context. The playground's copy buttons
 * previously had no `.catch`, so a rejected write left the user clicking a
 * button that silently did nothing. This hook drives a three-state label so
 * the button can show "Copied ✓" or "Copy failed" and auto-revert.
 */
import { useCallback, useEffect, useRef, useState } from "react";

export type CopyStatus = "idle" | "copied" | "error";

export interface CopyFeedback {
  /** Current feedback state; drive the button label off this. */
  readonly status: CopyStatus;
  /** Copy `text` to the clipboard and flip `status` to copied/error. */
  readonly copy: (text: string) => void;
}

/**
 * @param resetMs how long the "copied"/"error" state lingers before reverting
 *   to "idle". Default 1500ms (matches the prior inline timeout).
 */
export function useCopyFeedback(resetMs = 1500): CopyFeedback {
  const [status, setStatus] = useState<CopyStatus>("idle");
  // Track the pending revert timer so a rapid second click clears the first
  // (otherwise an earlier timer could revert the state mid-feedback), and so
  // we never call setStatus after unmount.
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const settle = useCallback(
    (next: Exclude<CopyStatus, "idle">) => {
      setStatus(next);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setStatus("idle");
        timerRef.current = null;
      }, resetMs);
    },
    [resetMs],
  );

  const copy = useCallback(
    (text: string) => {
      // No clipboard API at all (very old or locked-down environment) is the
      // same user-facing outcome as a rejected write: show the failure. The
      // DOM lib types `navigator.clipboard` as always present, but it is
      // genuinely absent in non-secure contexts — hence the cast.
      const clip = navigator.clipboard as Clipboard | undefined;
      if (!clip || typeof clip.writeText !== "function") {
        settle("error");
        return;
      }
      void clip.writeText(text).then(
        () => {
          settle("copied");
        },
        () => {
          settle("error");
        },
      );
    },
    [settle],
  );

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  return { status, copy };
}
