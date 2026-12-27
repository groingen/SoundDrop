#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
sh scripts/build.sh
export GOOS=js GOARCH=wasm
go vet -buildvcs=false ./backend
go test -buildvcs=false -exec="$(go env GOROOT)/lib/wasm/go_js_wasm_exec" ./backend
node --test tests/*.mjs
