# Build the cel-eval WASM module and stage it under the TypeScript package's
# dist/ directory. The TS bundler does NOT pack the .wasm file — consumers
# load it as a static asset.
#
# Targets:
#   wasm   build the WASM binary + copy Go's wasm_exec.js into dist/
#   test   run the Go unit tests on the host architecture
#   clean  remove the staged WASM artifacts

PKG_DIR := ../../packages/cel-eval-wasm
DIST_DIR := $(PKG_DIR)/dist
WASM_OUT := $(DIST_DIR)/cel-eval.wasm
WASM_EXEC_OUT := $(DIST_DIR)/wasm_exec.js
GOROOT_LIB := $(shell go env GOROOT)/lib/wasm
WASM_EXEC_SRC := $(GOROOT_LIB)/wasm_exec.js

.PHONY: wasm test clean

wasm: $(WASM_OUT) $(WASM_EXEC_OUT)

$(WASM_OUT): main.go go.mod go.sum
	@mkdir -p $(DIST_DIR)
	GOOS=js GOARCH=wasm go build -ldflags="-s -w" -trimpath -o $(WASM_OUT) ./

$(WASM_EXEC_OUT): $(WASM_EXEC_SRC)
	@mkdir -p $(DIST_DIR)
	@if [ ! -f "$(WASM_EXEC_SRC)" ]; then \
		echo "error: wasm_exec.js not found at $(WASM_EXEC_SRC)"; \
		echo "       (Go 1.24+ moved it under \$$GOROOT/lib/wasm/)"; \
		exit 1; \
	fi
	cp $(WASM_EXEC_SRC) $(WASM_EXEC_OUT)

test:
	go test ./...

clean:
	rm -f $(WASM_OUT) $(WASM_EXEC_OUT)
