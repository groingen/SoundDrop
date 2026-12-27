#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p extension/runtime
GOOS=js GOARCH=wasm go build -buildvcs=false -trimpath -ldflags="-s -w" -o extension/runtime/sounddrop.wasm ./backend
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" extension/runtime/
cp "$(go env GOROOT)/LICENSE" extension/runtime/LICENSE-Go
