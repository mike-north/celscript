"use client";

/**
 * Client-only loader for the Playground.
 *
 * The Playground runs the TypeScript compiler inside a `useMemo` during
 * render to produce live diagnostics + the compiled CEL. The TS compiler
 * uses `ts.sys` (real Node fs) when available and a synthetic browser
 * host otherwise — so the compile pass produces subtly different output
 * during SSR vs. client hydration, which surfaces as a Recoverable
 * Error hydration mismatch in components whose markup shape varies with
 * diagnostics (e.g. `StatusBar` flipping between the "no problems" row
 * and the "N errors" container).
 *
 * The page itself has no SEO value (it's an interactive developer
 * playground), so skipping SSR is the cleanest fix. The Monaco editor
 * already uses `next/dynamic` with `ssr: false` for the same reason —
 * this just extends that policy to the whole Playground tree.
 */
import dynamic from "next/dynamic";

export const PlaygroundLoader = dynamic(
  () => import("./playground").then((m) => ({ default: m.Playground })),
  { ssr: false },
);
