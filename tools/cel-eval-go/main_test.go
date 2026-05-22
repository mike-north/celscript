// Tests for the cel-eval-go wrapper. These tests exercise the same logic the
// WASM exports use, but they call the helper functions directly (without the
// WASM marshaling layer) so they can run with a plain `go test` on the host
// architecture. The WASM-side end-to-end coverage lives in the TypeScript
// package's vitest suite.
//
// @see https://github.com/google/cel-go for the CEL semantics under test.
package main

import (
	"encoding/json"
	"strings"
	"testing"
)

// runCompile and runEval reach into the same helpers the //go:wasmexport
// entrypoints use. Going through packResult and back keeps the tests honest
// about the marshaling shape consumers actually see.

func runCompile(t *testing.T, src string) resultEnvelope {
	t.Helper()
	packed := compile(src)
	return unpackEnvelope(t, packed)
}

func runEval(t *testing.T, programID int32, ctxJSON string) resultEnvelope {
	t.Helper()
	packed := eval(programID, ctxJSON)
	return unpackEnvelope(t, packed)
}

// unpackEnvelope locates the most recently pinned buffer whose length matches
// the packed `length`. On WASM (32-bit pointers) the packed high32 is the
// pointer directly, but on host architectures (64-bit pointers) we can't
// recover the full pointer from a 32-bit slot — so the test walks the pin
// map. This is test-only; production consumers run on WASM where the packed
// pointer is exact.
func unpackEnvelope(t *testing.T, packed uint64) resultEnvelope {
	t.Helper()
	length := int(uint32(packed))
	truncatedPtr := uint32(packed >> 32)

	pinMu.Lock()
	var (
		matchPtr uintptr
		matchBuf []byte
		found    bool
	)
	for ptr, buf := range pinnedResults {
		if len(buf) != length {
			continue
		}
		if uint32(ptr) != truncatedPtr {
			continue
		}
		matchPtr = ptr
		matchBuf = buf
		found = true
		break
	}
	pinMu.Unlock()

	if !found {
		t.Fatalf("no pinned result matched packed=%x (length=%d)", packed, length)
	}
	var env resultEnvelope
	if err := json.Unmarshal(matchBuf, &env); err != nil {
		t.Fatalf("invalid JSON envelope %q: %v", string(matchBuf), err)
	}
	// Free directly via the map to avoid relying on the (host-truncated)
	// pointer return path.
	pinMu.Lock()
	delete(pinnedResults, matchPtr)
	pinMu.Unlock()
	return env
}

func mustCompile(t *testing.T, src string) int32 {
	t.Helper()
	env := runCompile(t, src)
	if env.Error != nil {
		t.Fatalf("compile(%q) errored: %s", src, env.Error.Message)
	}
	if env.ProgramID == nil {
		t.Fatalf("compile(%q) returned no programId", src)
	}
	return *env.ProgramID
}

func TestCompileSuccess(t *testing.T) {
	id := mustCompile(t, "1 + 1")
	if id <= 0 {
		t.Fatalf("expected positive programId, got %d", id)
	}
	defer release(id)
}

func TestCompileErrorIncludesOffset(t *testing.T) {
	env := runCompile(t, "1 + ")
	if env.Error == nil {
		t.Fatal("expected error from incomplete expression")
	}
	if env.Error.CelOffset == nil {
		t.Fatal("expected CEL offset on parse error")
	}
	if *env.Error.CelOffset < 0 || *env.Error.CelOffset > len("1 + ") {
		t.Fatalf("offset %d out of bounds for source %q", *env.Error.CelOffset, "1 + ")
	}
	if !strings.Contains(env.Error.Message, "Syntax error") &&
		!strings.Contains(env.Error.Message, "mismatched") &&
		!strings.Contains(env.Error.Message, "missing") {
		t.Logf("error message: %s", env.Error.Message)
	}
}

func TestEvalBool(t *testing.T) {
	id := mustCompile(t, "1 == 1")
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	if string(env.Value) != "true" {
		t.Fatalf("expected true, got %s", string(env.Value))
	}
}

func TestEvalInt(t *testing.T) {
	id := mustCompile(t, "2 + 3")
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	if string(env.Value) != "5" {
		t.Fatalf("expected 5, got %s", string(env.Value))
	}
}

func TestEvalDouble(t *testing.T) {
	id := mustCompile(t, "1.5 + 2.5")
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	if string(env.Value) != "4" {
		t.Fatalf("expected 4, got %s", string(env.Value))
	}
}

func TestEvalString(t *testing.T) {
	id := mustCompile(t, `"hello, " + "world"`)
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	if string(env.Value) != `"hello, world"` {
		t.Fatalf("expected hello, world, got %s", string(env.Value))
	}
}

func TestEvalList(t *testing.T) {
	id := mustCompile(t, "[1, 2, 3]")
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	if string(env.Value) != "[1,2,3]" {
		t.Fatalf("expected [1,2,3], got %s", string(env.Value))
	}
}

func TestEvalMap(t *testing.T) {
	id := mustCompile(t, `{"a": 1, "b": 2}`)
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	var m map[string]int
	if err := json.Unmarshal(env.Value, &m); err != nil {
		t.Fatalf("expected map, got %s: %v", string(env.Value), err)
	}
	if m["a"] != 1 || m["b"] != 2 {
		t.Fatalf("unexpected map %v", m)
	}
}

// Regression: map keys of non-string/int/uint/bool type previously
// returned an error from refValToString. The README claims keys are
// coerced to strings, so double-typed keys (and the rare `null` key)
// must round-trip without failing the whole eval.
func TestEvalMapWithDoubleKeys(t *testing.T) {
	id := mustCompile(t, `{1.5: "a", 2.0: "b"}`)
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	var m map[string]string
	if err := json.Unmarshal(env.Value, &m); err != nil {
		t.Fatalf("expected map, got %s: %v", string(env.Value), err)
	}
	if m["1.5"] != "a" {
		t.Fatalf("expected key \"1.5\" → \"a\"; got %v", m)
	}
	if m["2"] != "b" {
		t.Fatalf("expected key \"2\" → \"b\"; got %v", m)
	}
}

func TestEvalContextVariable(t *testing.T) {
	id := mustCompile(t, `name == "alice"`)
	defer release(id)
	env := runEval(t, id, `{"name": "alice"}`)
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	if string(env.Value) != "true" {
		t.Fatalf("expected true, got %s", string(env.Value))
	}
}

func TestEvalMacroExists(t *testing.T) {
	id := mustCompile(t, "[1, 2, 3].exists(x, x > 2)")
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	if string(env.Value) != "true" {
		t.Fatalf("expected true, got %s", string(env.Value))
	}
}

func TestEvalHasMacro(t *testing.T) {
	id := mustCompile(t, "has(o.x) ? o.x : 0")
	defer release(id)
	env := runEval(t, id, `{"o": {"y": 5}}`)
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	if string(env.Value) != "0" {
		t.Fatalf("expected 0, got %s", string(env.Value))
	}
}

func TestEvalRuntimeError(t *testing.T) {
	id := mustCompile(t, "1 / 0")
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error == nil {
		t.Fatal("expected runtime error for division by zero")
	}
	if !strings.Contains(env.Error.Message, "divide") &&
		!strings.Contains(env.Error.Message, "division") &&
		!strings.Contains(env.Error.Message, "zero") {
		t.Logf("runtime error message: %s", env.Error.Message)
	}
}

func TestEvalUndefinedField(t *testing.T) {
	id := mustCompile(t, "missing.field")
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error == nil {
		t.Fatal("expected error for undefined field")
	}
}

func TestEvalOptionalReturn(t *testing.T) {
	// has() never returns optional, but verifies optional-chain-like behavior
	// that the Playground relies on for null-safety.
	id := mustCompile(t, `has(o.x) ? o.x : "fallback"`)
	defer release(id)
	env := runEval(t, id, `{"o": {"x": "found"}}`)
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	if string(env.Value) != `"found"` {
		t.Fatalf("expected found, got %s", string(env.Value))
	}
}

func TestEvalTimestamp(t *testing.T) {
	id := mustCompile(t, `timestamp("2024-01-15T10:30:00Z")`)
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	var s string
	if err := json.Unmarshal(env.Value, &s); err != nil {
		t.Fatalf("expected string value, got %s: %v", string(env.Value), err)
	}
	if !strings.HasPrefix(s, "2024-01-15T10:30:00") {
		t.Fatalf("expected ISO-8601 timestamp, got %s", s)
	}
}

func TestEvalDuration(t *testing.T) {
	id := mustCompile(t, `duration("3600s")`)
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	var s string
	if err := json.Unmarshal(env.Value, &s); err != nil {
		t.Fatalf("expected string value, got %s: %v", string(env.Value), err)
	}
	if s != "1h0m0s" {
		t.Fatalf("expected 1h0m0s, got %s", s)
	}
}

func TestEvalBytes(t *testing.T) {
	id := mustCompile(t, `b"hello"`)
	defer release(id)
	env := runEval(t, id, "{}")
	if env.Error != nil {
		t.Fatalf("eval errored: %s", env.Error.Message)
	}
	var wrapped struct {
		Type  string `json:"@type"`
		Value string `json:"value"`
	}
	if err := json.Unmarshal(env.Value, &wrapped); err != nil {
		t.Fatalf("expected wrapped bytes object, got %s: %v", string(env.Value), err)
	}
	if wrapped.Type != "bytes" {
		t.Fatalf("expected @type=bytes, got %q", wrapped.Type)
	}
	// base64 of "hello"
	if wrapped.Value != "aGVsbG8=" {
		t.Fatalf("expected base64 aGVsbG8=, got %q", wrapped.Value)
	}
}

func TestReleaseSucceeds(t *testing.T) {
	id := mustCompile(t, "1")
	if got := release(id); got != 1 {
		t.Fatalf("expected release to return 1, got %d", got)
	}
	// Releasing again should return 0.
	if got := release(id); got != 0 {
		t.Fatalf("expected second release to return 0, got %d", got)
	}
}

func TestEvalAfterReleaseFails(t *testing.T) {
	id := mustCompile(t, "1")
	release(id)
	env := runEval(t, id, "{}")
	if env.Error == nil {
		t.Fatal("expected error evaluating released program")
	}
	if !strings.Contains(env.Error.Message, "unknown program") {
		t.Fatalf("expected unknown program error, got %s", env.Error.Message)
	}
}

func TestFreeResultUnknownPointer(t *testing.T) {
	if got := freeResult(0, 0); got != 0 {
		t.Fatalf("expected freeResult on unknown pointer to return 0, got %d", got)
	}
}

func TestInvalidContextJSON(t *testing.T) {
	id := mustCompile(t, "1 + 1")
	defer release(id)
	env := runEval(t, id, "{invalid json")
	if env.Error == nil {
		t.Fatal("expected error for invalid context JSON")
	}
}

func TestProgramIDsAreMonotonic(t *testing.T) {
	id1 := mustCompile(t, "1")
	defer release(id1)
	id2 := mustCompile(t, "2")
	defer release(id2)
	if id2 <= id1 {
		t.Fatalf("expected monotonic ids, got %d then %d", id1, id2)
	}
}
