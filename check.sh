#!/bin/sh
set -eu
cd "$(dirname "$0")"
sh build.sh
export GOOS=js GOARCH=wasm
go vet -buildvcs=false ./logic
go test -buildvcs=false -exec="$(go env GOROOT)/lib/wasm/go_js_wasm_exec" ./logic
node --test tests/*.mjs
