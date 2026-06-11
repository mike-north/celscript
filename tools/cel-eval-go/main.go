// Command cel-eval-go wraps google/cel-go and exposes a tiny three-function
// API (compile / eval / release) via //go:wasmexport so the runtime is usable
// from a browser Web Worker. This file is the single source of truth for the
// host-facing protocol; the TypeScript wrapper in packages/cel-eval-wasm
// mirrors it.
//
// # Marshaling protocol
//
// Go 1.24's //go:wasmexport allows `string` as a *parameter* but not as a
// return value. We work around that by returning all results as JSON encoded
// into a Go-allocated byte buffer; the wasmexport function returns a packed
// uint64 = (high32: pointer, low32: length). The TypeScript host:
//
//  1. calls the wasmexport function with the inputs,
//  2. unpacks (ptr, len) from the returned uint64,
//  3. reads `len` bytes from WASM memory at `ptr`,
//  4. calls `freeResult(ptr, len)` to release the buffer.
//
// Keeping return buffers Go-allocated means they participate in normal GC,
// but we hold a hard reference in `pinnedResults` until the host explicitly
// releases them. Without that, Go could collect the buffer between when we
// return and when the host reads it.
//
// # Design notes
//
//   - We use env.Parse (not env.Compile) so callers don't have to declare
//     variables up front. The Playground passes arbitrary identifiers in
//     `context`, and forcing declarations would push that burden onto every
//     caller. This trades static type checking for runtime flexibility, which
//     matches the Playground's authoring story.
//   - Program IDs are int32 issued by a monotonic counter and stored under a
//     mutex. We never recycle IDs in a single process lifetime — release just
//     deletes the entry. WASM instances are per-Worker and short-lived, so
//     wraparound is not a practical concern.
//   - All errors flow back through the same JSON result shape; consumers
//     pattern-match on the `error` field to distinguish success and failure.
package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf16"
	"unsafe"

	"github.com/google/cel-go/cel"
	"github.com/google/cel-go/common"
	"github.com/google/cel-go/common/types"
	"github.com/google/cel-go/common/types/ref"
	"github.com/google/cel-go/common/types/traits"
	"github.com/google/cel-go/ext"
)

// programStore holds compiled cel-go Programs keyed by monotonic int32 IDs.
// Access is guarded by mu; the WASM runtime is single-threaded per worker,
// but cel-go's own internals may spawn goroutines, so we keep the lock.
var (
	mu       sync.Mutex
	programs = map[int32]storedProgram{}
	nextID   atomic.Int32
)

// storedProgram bundles the runnable Program with the original source string.
// Holding the source lets us produce better runtime-error offsets when cel-go
// reports a location.
type storedProgram struct {
	program cel.Program
	source  string
}

// pinnedResults holds onto byte slices we've returned to the host. The host
// must call freeResult to release them; until then, the GC must not collect
// them. The map key is the byte slice's data pointer.
var (
	pinMu         sync.Mutex
	pinnedResults = map[uintptr][]byte{}
)

// strings16LengthOption returns the JavaScript UTF-16 code-unit length of a string
// (s.length in JS), which differs from CEL size(string) (Unicode code points)
// for supplementary-plane characters. Part of the `advanced-strings` pack.
func strings16LengthOption() cel.EnvOption {
	return cel.Function("strings16.length",
		cel.Overload("strings16_length_string",
			[]*cel.Type{cel.StringType}, cel.IntType,
			cel.UnaryBinding(func(v ref.Val) ref.Val {
				s, ok := v.(types.String)
				if !ok {
					return types.NewErr("strings16.length expects a string")
				}
				// UTF-16 code-unit count without intermediate []rune/[]uint16
				// allocations: utf16.RuneLen is 1 for BMP, 2 for astral. Ranging
				// a Go string yields U+FFFD (RuneLen 1) for any invalid bytes, so
				// the sum is always well-defined.
				n := 0
				for _, r := range string(s) {
					n += utf16.RuneLen(r)
				}
				return types.Int(n)
			}),
		),
	)
}

// utf16Units converts a Go string into a slice of UTF-16 code units.
// This is the canonical representation for JS-compatible index operations,
// since JS strings are sequences of UTF-16 code units. Supplementary-plane
// characters (astral, e.g. 👋 U+1F44B) encode as two units (a surrogate pair).
// Invalid UTF-8 bytes are replaced with U+FFFD by the []rune conversion, which
// utf16.Encode then encodes as a single BMP code unit.
func utf16Units(s string) []uint16 {
	return utf16.Encode([]rune(s))
}

// strings16IndexOfOption returns the JavaScript UTF-16 code-unit indexOf host
// function. It mirrors JS String.prototype.indexOf semantics:
//
//   - Search is over UTF-16 code units, so "a👋b".indexOf("b") === 3 (not 2).
//   - 2-arg form: strings16.indexOf(haystack, needle) — fromIndex defaults to 0.
//   - 3-arg form: strings16.indexOf(haystack, needle, fromIndex).
//   - fromIndex is clamped to [0, len(haystack)] (code units).
//   - Returns -1 when not found; empty needle returns the clamped fromIndex.
//
// @see https://tc39.es/ecma262/#sec-string.prototype.indexof
func strings16IndexOfOption() cel.EnvOption {
	return cel.Function("strings16.indexOf",
		// 2-arg overload: (string, string) → int
		cel.Overload("strings16_indexof_string_string",
			[]*cel.Type{cel.StringType, cel.StringType},
			cel.IntType,
			cel.BinaryBinding(func(lhs, rhs ref.Val) ref.Val {
				h, ok := lhs.(types.String)
				if !ok {
					return types.NewErr("strings16.indexOf: first argument must be a string")
				}
				n, ok := rhs.(types.String)
				if !ok {
					return types.NewErr("strings16.indexOf: second argument must be a string")
				}
				haystack := utf16Units(string(h))
				needle := utf16Units(string(n))
				return types.Int(utf16IndexOf(haystack, needle, 0))
			}),
		),
		// 3-arg overload: (string, string, int) → int
		cel.Overload("strings16_indexof_string_string_int",
			[]*cel.Type{cel.StringType, cel.StringType, cel.IntType},
			cel.IntType,
			cel.FunctionBinding(func(args ...ref.Val) ref.Val {
				h, ok := args[0].(types.String)
				if !ok {
					return types.NewErr("strings16.indexOf: first argument must be a string")
				}
				n, ok := args[1].(types.String)
				if !ok {
					return types.NewErr("strings16.indexOf: second argument must be a string")
				}
				fi, ok := args[2].(types.Int)
				if !ok {
					return types.NewErr("strings16.indexOf: third argument (fromIndex) must be an int")
				}
				haystack := utf16Units(string(h))
				needle := utf16Units(string(n))
				return types.Int(utf16IndexOf(haystack, needle, int(fi)))
			}),
		),
	)
}

// strings16LastIndexOfOption returns the JavaScript UTF-16 code-unit lastIndexOf
// host function. It mirrors JS String.prototype.lastIndexOf semantics:
//
//   - Search is over UTF-16 code units, so "a👋b".lastIndexOf("b") === 3 (not 2).
//   - 2-arg form: strings16.lastIndexOf(haystack, needle) — fromIndex defaults to
//     len(haystack) (JS searches from the end by default).
//   - 3-arg form: strings16.lastIndexOf(haystack, needle, fromIndex).
//   - fromIndex is clamped to [0, len(haystack)] (code units).
//   - Returns -1 when not found; empty needle returns the clamped fromIndex.
//
// @see https://tc39.es/ecma262/#sec-string.prototype.lastindexof
func strings16LastIndexOfOption() cel.EnvOption {
	return cel.Function("strings16.lastIndexOf",
		// 2-arg overload: (string, string) → int
		cel.Overload("strings16_lastindexof_string_string",
			[]*cel.Type{cel.StringType, cel.StringType},
			cel.IntType,
			cel.BinaryBinding(func(lhs, rhs ref.Val) ref.Val {
				h, ok := lhs.(types.String)
				if !ok {
					return types.NewErr("strings16.lastIndexOf: first argument must be a string")
				}
				n, ok := rhs.(types.String)
				if !ok {
					return types.NewErr("strings16.lastIndexOf: second argument must be a string")
				}
				haystack := utf16Units(string(h))
				needle := utf16Units(string(n))
				// Default fromIndex for lastIndexOf is len(haystack) (search from end).
				return types.Int(utf16LastIndexOf(haystack, needle, len(haystack)))
			}),
		),
		// 3-arg overload: (string, string, int) → int
		cel.Overload("strings16_lastindexof_string_string_int",
			[]*cel.Type{cel.StringType, cel.StringType, cel.IntType},
			cel.IntType,
			cel.FunctionBinding(func(args ...ref.Val) ref.Val {
				h, ok := args[0].(types.String)
				if !ok {
					return types.NewErr("strings16.lastIndexOf: first argument must be a string")
				}
				n, ok := args[1].(types.String)
				if !ok {
					return types.NewErr("strings16.lastIndexOf: second argument must be a string")
				}
				fi, ok := args[2].(types.Int)
				if !ok {
					return types.NewErr("strings16.lastIndexOf: third argument (fromIndex) must be an int")
				}
				haystack := utf16Units(string(h))
				needle := utf16Units(string(n))
				return types.Int(utf16LastIndexOf(haystack, needle, int(fi)))
			}),
		),
	)
}

// utf16IndexOf implements JS String.prototype.indexOf semantics over []uint16.
//
// JS spec (simplified):
//  1. Clamp fromIndex to [0, len(haystack)].
//  2. For each position i from fromIndex to len(haystack)-len(needle):
//     if haystack[i:i+len(needle)] == needle, return i.
//  3. Empty needle: return the clamped fromIndex immediately.
//  4. Return -1 if not found.
//
// @see https://tc39.es/ecma262/#sec-string.prototype.indexof
func utf16IndexOf(haystack, needle []uint16, fromIndex int) int {
	hLen := len(haystack)
	nLen := len(needle)

	// Clamp fromIndex to [0, hLen] per JS spec.
	if fromIndex < 0 {
		fromIndex = 0
	}
	if fromIndex > hLen {
		fromIndex = hLen
	}

	// Empty needle: JS returns the clamped fromIndex.
	// e.g. "abc".indexOf("", 5) === 3 (clamped), "abc".indexOf("", 2) === 2.
	if nLen == 0 {
		return fromIndex
	}

	// A non-empty needle cannot match if haystack is too short.
	if nLen > hLen {
		return -1
	}

	for i := fromIndex; i <= hLen-nLen; i++ {
		match := true
		for j := 0; j < nLen; j++ {
			if haystack[i+j] != needle[j] {
				match = false
				break
			}
		}
		if match {
			return i
		}
	}
	return -1
}

// utf16LastIndexOf implements JS String.prototype.lastIndexOf semantics over []uint16.
//
// JS spec (simplified):
//  1. Clamp fromIndex to [0, len(haystack)] — the caller passes len(haystack) as
//     the default (representing JS +Infinity clamped to len).
//  2. For each position i from min(fromIndex, len(haystack)-len(needle)) down to 0:
//     if haystack[i:i+len(needle)] == needle, return i.
//  3. Empty needle: return the clamped fromIndex immediately.
//  4. Return -1 if not found.
//
// @see https://tc39.es/ecma262/#sec-string.prototype.lastindexof
func utf16LastIndexOf(haystack, needle []uint16, fromIndex int) int {
	hLen := len(haystack)
	nLen := len(needle)

	// Clamp fromIndex to [0, hLen] per JS spec.
	if fromIndex < 0 {
		fromIndex = 0
	}
	if fromIndex > hLen {
		fromIndex = hLen
	}

	// Empty needle: JS returns the clamped fromIndex.
	// e.g. "abc".lastIndexOf("") === 3 (len), "abc".lastIndexOf("", 1) === 1.
	if nLen == 0 {
		return fromIndex
	}

	// A non-empty needle cannot match if haystack is too short.
	if nLen > hLen {
		return -1
	}

	// The last position where a match of length nLen can start is hLen-nLen.
	// We also cap at fromIndex (the JS spec searches backward from fromIndex).
	start := hLen - nLen
	if fromIndex < start {
		start = fromIndex
	}

	for i := start; i >= 0; i-- {
		match := true
		for j := 0; j < nLen; j++ {
			if haystack[i+j] != needle[j] {
				match = false
				break
			}
		}
		if match {
			return i
		}
	}
	return -1
}

// celEnv is a process-singleton environment with the standard library plus
// the same extensions enabled across compile and eval. Reusing one env per
// process avoids paying NewEnv cost per compile.
var celEnv *cel.Env

func getEnv() (*cel.Env, error) {
	if celEnv != nil {
		return celEnv, nil
	}
	env, err := cel.NewEnv(
		// Enable the standard CEL library + a curated set of extensions that
		// match what celscript itself targets. Keep this list deliberately
		// small — every extension grows the WASM binary.
		ext.Strings(),
		ext.Math(),
		// Bindings provides `cel.bind`, which nearly every celscript lowering
		// depends on (const declarations, optional chaining, nullish
		// coalescing, IIFE lifts, destructuring, celFn inlining). It is one
		// of the three extensions the README requires of every host.
		ext.Bindings(),
		ext.Encoders(),
		strings16LengthOption(),
		strings16IndexOfOption(),
		strings16LastIndexOfOption(),
	)
	if err != nil {
		return nil, err
	}
	celEnv = env
	return env, nil
}

// resultEnvelope is the JSON shape returned by every wasmexport function.
// Exactly one of programID, value, ok, or error is populated, depending on
// the call. Consumers should branch on `error` first.
type resultEnvelope struct {
	ProgramID *int32          `json:"programId,omitempty"`
	Value     json.RawMessage `json:"value,omitempty"`
	OK        *bool           `json:"ok,omitempty"`
	Error     *celError       `json:"error,omitempty"`
}

// celError is the structured error payload. CelOffset / CelEnd are 0-based
// character offsets into the original CEL source, when available.
type celError struct {
	Message   string `json:"message"`
	CelOffset *int   `json:"celOffset,omitempty"`
	CelEnd    *int   `json:"celEnd,omitempty"`
}

// packResult JSON-encodes the envelope, pins the buffer, and returns it as a
// packed (ptr, len) uint64 suitable for crossing the WASM boundary.
func packResult(env resultEnvelope) uint64 {
	b, err := json.Marshal(env)
	if err != nil {
		// Marshaling a known shape should never fail; if it does, return a
		// hard-coded fallback so the host can still surface something.
		b = []byte(`{"error":{"message":"internal: result marshaling failed"}}`)
	}
	return pinAndPack(b)
}

func pinAndPack(b []byte) uint64 {
	// Always allocate at least one byte so we have a stable address. The
	// host inspects `len` to know how many bytes to read; a zero-length
	// payload is still possible if `len(b) == 0`.
	capacity := len(b)
	if capacity == 0 {
		capacity = 1
	}
	owned := make([]byte, len(b), capacity)
	copy(owned, b)
	// Ensure unsafe.SliceData is non-nil even when len == 0 by referring to
	// the backing array's first element via the cap.
	backing := owned[:cap(owned)]
	ptr := uintptr(unsafe.Pointer(unsafe.SliceData(backing)))
	pinMu.Lock()
	pinnedResults[ptr] = owned
	pinMu.Unlock()
	return (uint64(ptr) << 32) | uint64(uint32(len(owned)))
}

// lineColToOffset maps a (1-based line, 0-based col) coordinate into a 0-based
// character offset within source. cel-go reports errors with line/col only;
// our consumers want byte offsets for editor squiggles.
//
// The cel-go Location interface documents Line as 1-based and Column as 0-based.
// We preserve that contract here.
func lineColToOffset(source string, line, col int) int {
	if line < 1 || col < 0 {
		return 0
	}
	currentLine := 1
	offset := 0
	for offset < len(source) && currentLine < line {
		if source[offset] == '\n' {
			currentLine++
		}
		offset++
	}
	// col is 0-based per cel-go's Location.Column(). For ASCII inputs this
	// matches the byte offset exactly; for non-ASCII it is a best-effort
	// heuristic (cel-go uses display columns, which may diverge from byte
	// columns under multibyte runes). The celscript subset doesn't permit
	// arbitrary unicode identifiers, so this is fine for our use.
	offset += col
	if offset > len(source) {
		offset = len(source)
	}
	return offset
}

// firstIssueLocation returns the character offset of the first error in errs,
// or nil when no location is reported.
func firstIssueLocation(source string, errs []*common.Error) *int {
	for _, e := range errs {
		loc := e.Location
		if loc == nil {
			continue
		}
		off := lineColToOffset(source, loc.Line(), loc.Column())
		return &off
	}
	return nil
}

// formatIssues turns a slice of common.Error into a single user-facing message.
// We preserve cel-go's original strings verbatim — they already include the
// location markers users expect.
func formatIssues(errs []*common.Error) string {
	parts := make([]string, 0, len(errs))
	for _, e := range errs {
		parts = append(parts, e.Message)
	}
	return strings.Join(parts, "; ")
}

//go:wasmexport compile
func compile(source string) uint64 {
	env, err := getEnv()
	if err != nil {
		msg := fmt.Sprintf("environment init failed: %s", err)
		return packResult(resultEnvelope{Error: &celError{Message: msg}})
	}

	// env.Parse skips type checking, so callers don't need to declare
	// variables. Type/identifier errors surface at eval time as runtime
	// errors with a cel-go location attached.
	ast, iss := env.Parse(source)
	if iss != nil && iss.Err() != nil {
		off := firstIssueLocation(source, iss.Errors())
		return packResult(resultEnvelope{Error: &celError{
			Message:   formatIssues(iss.Errors()),
			CelOffset: off,
		}})
	}

	prg, err := env.Program(ast)
	if err != nil {
		msg := fmt.Sprintf("program creation failed: %s", err)
		return packResult(resultEnvelope{Error: &celError{Message: msg}})
	}

	id := nextID.Add(1)
	mu.Lock()
	programs[id] = storedProgram{program: prg, source: source}
	mu.Unlock()
	return packResult(resultEnvelope{ProgramID: &id})
}

//go:wasmexport eval
func eval(programID int32, contextJSON string) uint64 {
	mu.Lock()
	stored, ok := programs[programID]
	mu.Unlock()
	if !ok {
		msg := fmt.Sprintf("unknown program id: %d", programID)
		return packResult(resultEnvelope{Error: &celError{Message: msg}})
	}

	var ctx map[string]any
	if contextJSON != "" {
		if err := json.Unmarshal([]byte(contextJSON), &ctx); err != nil {
			msg := fmt.Sprintf("invalid context JSON: %s", err)
			return packResult(resultEnvelope{Error: &celError{Message: msg}})
		}
	}
	if ctx == nil {
		ctx = map[string]any{}
	}

	out, _, evalErr := stored.program.Eval(ctx)
	if evalErr != nil {
		// cel-go runtime errors don't carry a stable structured location, but
		// our caller (PR 10) is happy to highlight the whole expression when
		// no offset is present. We try to recover an offset from the cel-go
		// error's textual location prefix as a best effort.
		off := extractOffsetFromRuntimeError(stored.source, evalErr.Error())
		errPayload := &celError{Message: evalErr.Error()}
		if off != nil {
			errPayload.CelOffset = off
		}
		return packResult(resultEnvelope{Error: errPayload})
	}

	native, err := refValToNative(out)
	if err != nil {
		msg := fmt.Sprintf("result conversion failed: %s", err)
		return packResult(resultEnvelope{Error: &celError{Message: msg}})
	}

	encoded, err := json.Marshal(native)
	if err != nil {
		msg := fmt.Sprintf("result JSON marshal failed: %s", err)
		return packResult(resultEnvelope{Error: &celError{Message: msg}})
	}
	return packResult(resultEnvelope{Value: encoded})
}

//go:wasmexport release
func release(programID int32) int32 {
	mu.Lock()
	defer mu.Unlock()
	if _, ok := programs[programID]; !ok {
		return 0
	}
	delete(programs, programID)
	return 1
}

//go:wasmexport freeResult
func freeResult(ptr uint32, _ uint32) int32 {
	pinMu.Lock()
	defer pinMu.Unlock()
	if _, ok := pinnedResults[uintptr(ptr)]; !ok {
		return 0
	}
	delete(pinnedResults, uintptr(ptr))
	return 1
}

// pinnedInputs tracks host-owned input buffers the same way pinnedResults
// tracks return buffers. The host calls alloc() to reserve a region, writes
// bytes into it via the exported WASM memory, then passes the pointer +
// length to compile/eval as a Go string parameter.
var (
	pinnedInputsMu sync.Mutex
	pinnedInputs   = map[uintptr][]byte{}
)

//go:wasmexport alloc
func alloc(size uint32) uint32 {
	if size == 0 {
		// Allocating zero bytes would leave us with a slice whose data
		// pointer is unstable. Always carve out at least one byte.
		size = 1
	}
	buf := make([]byte, size)
	ptr := uintptr(unsafe.Pointer(unsafe.SliceData(buf)))
	pinnedInputsMu.Lock()
	pinnedInputs[ptr] = buf
	pinnedInputsMu.Unlock()
	return uint32(ptr)
}

//go:wasmexport free
func free(ptr uint32, _ uint32) int32 {
	pinnedInputsMu.Lock()
	defer pinnedInputsMu.Unlock()
	if _, ok := pinnedInputs[uintptr(ptr)]; !ok {
		return 0
	}
	delete(pinnedInputs, uintptr(ptr))
	return 1
}

// extractOffsetFromRuntimeError pulls a "line:col" prefix out of cel-go's
// runtime error strings when present. cel-go's interpreter formats some
// errors as "<line>:<col>: <message>"; many runtime errors omit this prefix
// entirely, and for those we return nil.
func extractOffsetFromRuntimeError(source, msg string) *int {
	colonIdx := strings.Index(msg, ":")
	if colonIdx <= 0 {
		return nil
	}
	lineStr := msg[:colonIdx]
	line, ok := parseSmallInt(lineStr)
	if !ok {
		return nil
	}
	rest := msg[colonIdx+1:]
	colonIdx2 := strings.Index(rest, ":")
	if colonIdx2 <= 0 {
		return nil
	}
	colStr := rest[:colonIdx2]
	col, ok := parseSmallInt(colStr)
	if !ok {
		return nil
	}
	off := lineColToOffset(source, line, col)
	return &off
}

func parseSmallInt(s string) (int, bool) {
	if s == "" || len(s) > 6 {
		return 0, false
	}
	n := 0
	for _, c := range s {
		if c < '0' || c > '9' {
			return 0, false
		}
		n = n*10 + int(c-'0')
	}
	return n, true
}

// refValToNative converts a cel-go ref.Val into a plain Go value that the
// stdlib JSON encoder can handle. Custom-typed values (Timestamp, Duration,
// Bytes) get string representations that survive the JSON round-trip.
func refValToNative(v ref.Val) (any, error) {
	if v == nil {
		return nil, nil
	}
	switch val := v.(type) {
	case types.Bool:
		return bool(val), nil
	case types.Int:
		return int64(val), nil
	case types.Uint:
		return uint64(val), nil
	case types.Double:
		return float64(val), nil
	case types.String:
		return string(val), nil
	case types.Bytes:
		// Bytes are not JSON-native. Serialize as base64 with a discriminator
		// object so consumers can detect them. This matches how CEL canonical
		// JSON represents bytes.
		return map[string]any{
			"@type": "bytes",
			"value": base64.StdEncoding.EncodeToString(val),
		}, nil
	case types.Null:
		return nil, nil
	case types.Timestamp:
		return val.Time.UTC().Format(time.RFC3339Nano), nil
	case types.Duration:
		// Use the standard Go duration string ("1h2m3s") because cel-go's
		// Duration matches the canonical Go formatting. Consumers that want
		// ISO-8601 can normalize on their side.
		return val.Duration.String(), nil
	}

	// Composite types use the Lister / Mapper traits. Both expose iteration
	// without exposing the underlying Go slice/map.
	if lister, ok := v.(traits.Lister); ok {
		size, ok := lister.Size().(types.Int)
		if !ok {
			return nil, fmt.Errorf("list size not an int")
		}
		out := make([]any, 0, int(size))
		for i := int64(0); i < int64(size); i++ {
			item := lister.Get(types.Int(i))
			converted, err := refValToNative(item)
			if err != nil {
				return nil, err
			}
			out = append(out, converted)
		}
		return out, nil
	}
	if mapper, ok := v.(traits.Mapper); ok {
		out := map[string]any{}
		it := mapper.Iterator()
		for it.HasNext() == types.True {
			key := it.Next()
			value, found := mapper.Find(key)
			if !found {
				continue
			}
			keyStr, err := refValToString(key)
			if err != nil {
				return nil, err
			}
			converted, err := refValToNative(value)
			if err != nil {
				return nil, err
			}
			out[keyStr] = converted
		}
		return out, nil
	}

	// Fall back to the value's stringified form. This shouldn't happen for
	// expressions our test corpus exercises, but the path keeps eval from
	// panicking on exotic types.
	return fmt.Sprintf("%v", v.Value()), nil
}

// CEL maps allow more key types than JSON objects (strings, ints, uints,
// bools — and `double` per the spec). To match the README's "keys coerced
// to strings" claim, this stringifies any scalar key. A panic-safe
// fallback handles ref.Val implementations we don't enumerate explicitly,
// so an exotic key type never bubbles up as a result-conversion error.
func refValToString(v ref.Val) (string, error) {
	switch val := v.(type) {
	case types.String:
		return string(val), nil
	case types.Int:
		return fmt.Sprintf("%d", int64(val)), nil
	case types.Uint:
		return fmt.Sprintf("%d", uint64(val)), nil
	case types.Bool:
		return fmt.Sprintf("%t", bool(val)), nil
	case types.Double:
		// CEL doubles round-trip with `strconv.FormatFloat` in 'g' form to
		// preserve both integral (`1` → `"1"`) and fractional (`1.5` → `"1.5"`)
		// values without trailing zeros.
		return strconv.FormatFloat(float64(val), 'g', -1, 64), nil
	case types.Null:
		return "null", nil
	}
	// Anything else (Bytes, Timestamp, Duration as a key — rare) falls
	// back to the value's native stringification.
	return fmt.Sprintf("%v", v.Value()), nil
}

func main() {
	// //go:wasmexport requires a main function in the linked binary. We keep
	// the program alive forever; the host (browser Worker) will tear down the
	// WASM instance when it terminates the worker.
	select {}
}
