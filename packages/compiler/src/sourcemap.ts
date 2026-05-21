/**
 * Bidirectional sourcemap support for compiled CEL.
 *
 * Every character of the emitted CEL string carries provenance back to a TS
 * source range (possibly in a different file when celFn helpers are inlined
 * across module boundaries). The map is built compositionally during emit:
 * each `emit()` call returns a `Fragment` that pairs a CEL substring with
 * the entries produced for it. `compose(...)` glues fragments together,
 * shifting child offsets into the parent's coordinate space, and `wrap(...)`
 * attributes an entire composed fragment to a parent TS node so `lookup()`
 * can return the most-specific containing entry.
 *
 * The wire-format serializer (`toV3`) emits Source Map v3 JSON suitable for
 * browser devtools and IDE consumers, using the well-vetted
 * `@jridgewell/sourcemap-codec` for VLQ encoding.
 *
 * @see https://sourcemaps.info/spec.html
 * @see spec/20-lowering.md § 20.7
 */
import { encode, type SourceMapSegment } from "@jridgewell/sourcemap-codec";

/**
 * A TS source range with file attribution. Distinct from `SourceRange` in
 * diagnostics.ts: diagnostics live in a single zone source file and don't
 * need to name it; sourcemap entries can cross into helper files via celFn
 * inlining, so the file path is mandatory here.
 */
export interface SourceLocation {
  /** 0-based offset into the source string, inclusive. */
  readonly start: number;
  /** 0-based offset into the source string, exclusive. */
  readonly end: number;
  /** Absolute virtual or on-disk path of the .ts file containing the range. */
  readonly file: string;
}

/**
 * One mapping from a CEL output span to its originating TS range. Entries
 * may nest: a `wrap()` over an `emit()` result adds an outer entry that
 * covers the whole inner expression, on top of the leaf entries the inner
 * emit recorded. `SourceMap.lookup()` honors that nesting — it returns the
 * smallest containing entry, so callers get the most-specific attribution.
 */
export interface SourceMapEntry {
  /** Start offset into the CEL output string, inclusive. */
  readonly celStart: number;
  /** End offset into the CEL output string, exclusive. */
  readonly celEnd: number;
  /** Originating TS range. */
  readonly ts: SourceLocation;
  /**
   * True iff the CEL span is synthesized (no 1:1 TS character correspondence)
   * and the TS range is the best anchor we could pick — e.g. the synthesized
   * `cel.bind(__t1, …)` wrapper for an optional chain, or the `.exists(`
   * macro skeleton around a lifted predicate. Consumers may render these
   * differently (dimmed hover, no jump-to-source on click).
   */
  readonly synthetic: boolean;
}

/**
 * Bidirectional sourcemap for one compiled zone. Per-zone is the natural
 * granularity in celscript — each zone compiles independently — and matches
 * the zone-keyed layout of `CompiledZone[]` on `CompileResult`.
 */
export interface SourceMap {
  /** Distinct .ts files referenced by entries, sorted lexicographically. */
  readonly sources: readonly string[];
  /**
   * All entries, in emission order. Multiple entries may cover the same CEL
   * offset (the nested-`wrap` parent and its inner leaves). Use `lookup` to
   * resolve a CEL offset to its most-specific entry, or iterate directly
   * for whole-map analyses.
   */
  readonly entries: readonly SourceMapEntry[];
  /**
   * Smallest-span entry whose `[celStart, celEnd)` contains `celOffset`,
   * or `undefined` if no entry covers the offset (only happens for
   * positions outside the emitted CEL string's range).
   *
   * Time: O(n) for n entries. We don't build an interval tree because
   * typical zones produce <500 entries and lookups are uncommon on the hot
   * path; a linear scan is simpler and deterministic.
   */
  lookup(celOffset: number): SourceMapEntry | undefined;
  /**
   * All entries whose TS range overlaps `loc` (same file, overlapping
   * `[start, end)`). Useful for "show me every CEL fragment derived from
   * this expression" tooling such as the ts-plugin hover affordance.
   */
  findCelSpans(loc: SourceLocation): readonly SourceMapEntry[];
  /**
   * Serialize to canonical Source Map v3 JSON. The returned object can be
   * `JSON.stringify`d for storage or transmission; browser devtools, IDE
   * consumers, and the `@jridgewell/trace-mapping` library all read v3.
   */
  toV3(): SourceMapV3;
}

/**
 * Source Map v3 wire format. JSON-serializable.
 *
 * @see https://sourcemaps.info/spec.html § "Proposal" for field semantics
 */
export interface SourceMapV3 {
  readonly version: 3;
  /**
   * Name of the generated artifact. celscript emits CEL as plain strings
   * with no surrounding filename, so we synthesize `"<zone-N>.cel"` for v3
   * consumers that key on it.
   */
  readonly file: string;
  readonly sources: readonly string[];
  /**
   * Source text per `sources[i]`, or `null` when the compiler has no
   * access to the text (currently never the case in practice — the TS
   * program always has source contents for both the zone file and any
   * inlined helper files — but `null` is permitted by the spec).
   */
  readonly sourcesContent: readonly (string | null)[];
  /**
   * Always empty: celscript's lowerings don't rename identifiers, so no
   * v3 "name" mappings are produced. Reserved for future work.
   */
  readonly names: readonly string[];
  /**
   * VLQ-encoded mappings. Single line (CEL is emitted without newlines)
   * with one segment per leaf entry, ordered by `celStart`.
   */
  readonly mappings: string;
}

/**
 * A piece of CEL output with offset-relative entries. The internal
 * data structure that flows through `emit()` in visit.ts in place of the
 * bare `string` it used to return. `compose` and `wrap` are the only
 * supported ways to combine fragments.
 *
 * Exposed but not re-exported from `index.ts` — it's an internal contract
 * between visit.ts and this module, not part of the public API.
 *
 * @internal
 */
export interface Fragment {
  /** The CEL substring this fragment contributes. */
  readonly cel: string;
  /**
   * Entries with `celStart`/`celEnd` offsets relative to **this fragment's
   * own `cel` string** (not the final CEL output). `compose` shifts these
   * into the parent's coordinate space when concatenating.
   */
  readonly entries: readonly SourceMapEntry[];
}

/**
 * Empty fragment — frozen so the shared singleton can't be mutated by an
 * accidental cast through `readonly`. Used by emit paths that produce no
 * CEL (e.g. the stripped context-parameter identifier in `ctx.foo`).
 *
 * @internal
 */
export const EMPTY_FRAGMENT: Fragment = Object.freeze({
  cel: "",
  entries: Object.freeze<SourceMapEntry[]>([]),
});

/**
 * Atomic fragment of CEL text attributed to a single TS source range.
 * Use for leaf emits (identifiers, literals, member-name segments) where
 * the entire emitted CEL maps to one TS node.
 *
 * @internal
 */
export function frag(
  cel: string,
  location: SourceLocation,
  opts?: { readonly synthetic?: boolean },
): Fragment {
  if (cel === "") return EMPTY_FRAGMENT;
  return {
    cel,
    entries: [
      {
        celStart: 0,
        celEnd: cel.length,
        ts: location,
        synthetic: opts?.synthetic ?? false,
      },
    ],
  };
}

/**
 * Concatenate fragments and bare strings, shifting child entries into the
 * resulting fragment's coordinate space. Bare strings contribute CEL text
 * but no entries — use them for punctuation, fixed CEL keywords, and
 * synthesized scaffolding like `cel.bind(`, `, `, `.exists(`. The
 * surrounding `wrap` provides coarse attribution for these spans.
 *
 * @internal
 */
export function compose(...parts: readonly (Fragment | string)[]): Fragment {
  let cel = "";
  const entries: SourceMapEntry[] = [];
  for (const p of parts) {
    if (typeof p === "string") {
      cel += p;
      continue;
    }
    const offset = cel.length;
    for (const e of p.entries) {
      entries.push({
        celStart: e.celStart + offset,
        celEnd: e.celEnd + offset,
        ts: e.ts,
        synthetic: e.synthetic,
      });
    }
    cel += p.cel;
  }
  return { cel, entries };
}

/**
 * Add one outer entry over an existing fragment, attributing the entire
 * composed CEL to `location`. Use to mark composed expressions with their
 * root TS node — e.g. a `BinaryExpression`, `CallExpression`, or the
 * `?.` token of a lifted optional chain. The outer entry has a wider
 * span than the inner leaves; `lookup` returns the smallest containing
 * entry, so leaves still win for offsets inside their spans.
 *
 * @internal
 */
export function wrap(
  inner: Fragment,
  location: SourceLocation,
  opts?: { readonly synthetic?: boolean },
): Fragment {
  if (inner.cel === "") return inner;
  return {
    cel: inner.cel,
    entries: [
      {
        celStart: 0,
        celEnd: inner.cel.length,
        ts: location,
        synthetic: opts?.synthetic ?? false,
      },
      ...inner.entries,
    ],
  };
}

/**
 * Finalize a top-level emit fragment into a `SourceMap`. `sources` is the
 * mapping from file path to source text for v3 `sourcesContent`. Files
 * referenced by entries but missing from `sources` get `null` content.
 *
 * @internal
 */
export function buildSourceMap(
  fragment: Fragment,
  sources: ReadonlyMap<string, string>,
  zoneIndex: number,
): SourceMap {
  return new SourceMapImpl(fragment.entries, sources, zoneIndex);
}

/**
 * Empty sourcemap for error zones (where `cel` is `null`). Each error
 * zone gets its own (cheap) instance — sharing a singleton is avoided
 * because `zoneIndex` differs per call and is surfaced in `toV3().file`.
 *
 * @internal
 */
export function emptySourceMap(zoneIndex: number): SourceMap {
  return new SourceMapImpl([], new Map(), zoneIndex);
}

class SourceMapImpl implements SourceMap {
  readonly sources: readonly string[];
  readonly entries: readonly SourceMapEntry[];
  readonly #sourcesContent: readonly (string | null)[];
  readonly #zoneIndex: number;

  constructor(
    entries: readonly SourceMapEntry[],
    sources: ReadonlyMap<string, string>,
    zoneIndex: number,
  ) {
    this.entries = entries;
    const fileSet = new Set<string>();
    for (const e of entries) fileSet.add(e.ts.file);
    this.sources = [...fileSet].sort();
    this.#sourcesContent = this.sources.map((f) => sources.get(f) ?? null);
    this.#zoneIndex = zoneIndex;
  }

  lookup(celOffset: number): SourceMapEntry | undefined {
    // "Most specific" = smallest CEL span; ties broken by smallest TS span.
    // A `wrap()` produces an outer entry that shares the inner fragment's
    // CEL span, so CEL-width is often tied at leaf offsets — the TS-width
    // tiebreaker prefers the leaf (an Identifier) over its container (a
    // PropertyAccessExpression), which is the more useful navigation
    // target for IDEs and devtools.
    let best: SourceMapEntry | undefined;
    let bestCelWidth = Infinity;
    let bestTsWidth = Infinity;
    for (const e of this.entries) {
      if (celOffset < e.celStart || celOffset >= e.celEnd) continue;
      const cw = e.celEnd - e.celStart;
      if (cw > bestCelWidth) continue;
      const tw = e.ts.end - e.ts.start;
      if (cw < bestCelWidth || tw < bestTsWidth) {
        best = e;
        bestCelWidth = cw;
        bestTsWidth = tw;
      }
    }
    return best;
  }

  findCelSpans(loc: SourceLocation): readonly SourceMapEntry[] {
    const out: SourceMapEntry[] = [];
    for (const e of this.entries) {
      if (e.ts.file !== loc.file) continue;
      if (e.ts.end <= loc.start || e.ts.start >= loc.end) continue;
      out.push(e);
    }
    return out;
  }

  toV3(): SourceMapV3 {
    // CEL is emitted as a single-line string. Build leaf segments by
    // walking each character offset and recording the most-specific entry
    // it falls under. Adjacent characters with the same entry coalesce
    // into one segment; gaps (offsets with no covering entry — only
    // possible if `lit` punctuation isn't wrapped) emit no segment, which
    // v3 represents as a hole in the mappings stream.
    const sourceIndex = new Map<string, number>();
    this.sources.forEach((f, i) => sourceIndex.set(f, i));

    // Pre-compute line-start offsets per source file for fast
    // offset-to-(line,column) translation. Source text comes from
    // sourcesContent; for files without content (always `null` in
    // practice, see SourceMapV3.sourcesContent), we degrade to line 0
    // column = offset, which is documented and consistent.
    const lineStarts = new Map<string, readonly number[]>();
    this.sources.forEach((f, i) => {
      const content = this.#sourcesContent[i];
      lineStarts.set(
        f,
        typeof content === "string" ? computeLineStarts(content) : [],
      );
    });

    const totalLen = this.entries.reduce(
      (max, e) => Math.max(max, e.celEnd),
      0,
    );
    const segments: SourceMapSegment[] = [];
    let currentEntry: SourceMapEntry | undefined;
    for (let offset = 0; offset < totalLen; offset++) {
      const entry = this.lookup(offset);
      if (entry === currentEntry) continue;
      currentEntry = entry;
      if (entry === undefined) continue;
      const srcIdx = sourceIndex.get(entry.ts.file);
      if (srcIdx === undefined) continue;
      const { line, column } = offsetToLineColumn(
        entry.ts.start,
        lineStarts.get(entry.ts.file) ?? [],
      );
      segments.push([offset, srcIdx, line, column]);
    }

    const mappings = encode([segments]);

    return {
      version: 3,
      file: `zone-${String(this.#zoneIndex)}.cel`,
      sources: this.sources,
      sourcesContent: this.#sourcesContent,
      names: [],
      mappings,
    };
  }
}

function computeLineStarts(text: string): readonly number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    // Mirror TypeScript's line-break recognition: \n, \r, \r\n,
    // U+2028 (LINE SEPARATOR), U+2029 (PARAGRAPH SEPARATOR).
    if (ch === 0x0a) {
      starts.push(i + 1);
    } else if (ch === 0x0d) {
      if (i + 1 < text.length && text.charCodeAt(i + 1) === 0x0a) {
        i++;
      }
      starts.push(i + 1);
    } else if (ch === 0x2028 || ch === 0x2029) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLineColumn(
  offset: number,
  lineStarts: readonly number[],
): { line: number; column: number } {
  if (lineStarts.length === 0) return { line: 0, column: offset };
  // Binary search for the greatest line-start <= offset.
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    const start = lineStarts[mid];
    if (start !== undefined && start <= offset) lo = mid;
    else hi = mid - 1;
  }
  const lineStart = lineStarts[lo] ?? 0;
  return { line: lo, column: offset - lineStart };
}
