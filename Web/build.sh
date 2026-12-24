#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
: "${WASM_SDK:?Set WASM_SDK to the wasm32-unknown-wasip1 Swift SDK directory}"
mkdir -p .build/web Web/dist
swiftc -module-cache-path "$PWD/.build/web/cache" \
  -target wasm32-unknown-wasip1 -sdk "$WASM_SDK/WASI.sdk" \
  -resource-dir "$WASM_SDK/swift.xctoolchain/usr/lib/swift_static" \
  -static-stdlib -Osize -whole-module-optimization -parse-as-library \
  -module-name DraftingWeb Sources/DraftingCore/*.swift Web/Bridge.swift \
  -Xclang-linker "-resource-dir=$WASM_SDK/swift.xctoolchain/usr/lib/clang" \
  -Xclang-linker -mexec-model=reactor -Xlinker --strip-all \
  -Xlinker --export=reserve -Xlinker --export=parseMesh -Xlinker --export=extent \
  -Xlinker --export=renderView -Xlinker --export=outputAddress \
  -o .build/web/Drafting.wasm
node Web/bundle.mjs "$@"
