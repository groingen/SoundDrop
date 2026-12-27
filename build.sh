#!/bin/sh
set -eu
cd "$(dirname "$0")"
GOOS=js GOARCH=wasm go build -buildvcs=false -trimpath -ldflags="-s -w" -o ./sounddrop.wasm ./logic
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" ./
cp "$(go env GOROOT)/LICENSE" ./LICENSE-Go
