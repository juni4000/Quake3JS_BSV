#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${IOQ3_SRC:-/tmp/src/ioq3}"
NATIVE_BUILD="${IOQ3_NATIVE_BUILD:-/tmp/build/ioq3-native}"
WASM_BUILD="${IOQ3_WASM_BUILD:-/tmp/build/ioq3-wasm}"

mkdir -p "$ROOT/engine/vm" "$SRC" "$NATIVE_BUILD" "$WASM_BUILD"

if [[ ! -f "$SRC/CMakeLists.txt" ]]; then
  git clone --depth 1 https://github.com/ioquake/ioq3.git "$SRC"
fi

if [[ ! -x "$NATIVE_BUILD/Release/ioq3ded" ]]; then
  cmake -S "$SRC" -B "$NATIVE_BUILD" -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_CLIENT=OFF -DBUILD_GAME_LIBRARIES=OFF -DBUILD_GAME_QVMS=ON \
    -DUSE_OPENAL=OFF -DUSE_VOIP=OFF
  cmake --build "$NATIVE_BUILD" --parallel
fi

if [[ ! -f "$WASM_BUILD/Release/ioquake3.wasm" ]]; then
  if [[ -z "${EMSDK:-}" ]]; then
    if [[ -f /tmp/src/emsdk/emsdk_env.sh ]]; then
      # shellcheck disable=SC1091
      source /tmp/src/emsdk/emsdk_env.sh
    else
      echo "Emscripten SDK is required to build the browser client." >&2
      exit 1
    fi
  fi
  # OpenArena paks plus the Clawspan pk3 need a larger browser heap than the demo set.
  if grep -q 'TOTAL_MEMORY=256MB' "$SRC/cmake/platforms/emscripten.cmake"; then
    sed -i 's/-sTOTAL_MEMORY=256MB/-sTOTAL_MEMORY=1536MB/' "$SRC/cmake/platforms/emscripten.cmake"
  elif grep -q 'TOTAL_MEMORY=768MB' "$SRC/cmake/platforms/emscripten.cmake"; then
    sed -i 's/-sTOTAL_MEMORY=768MB/-sTOTAL_MEMORY=1536MB/' "$SRC/cmake/platforms/emscripten.cmake"
  fi
  emcmake cmake -S "$SRC" -B "$WASM_BUILD" -DCMAKE_BUILD_TYPE=Release
  cmake --build "$WASM_BUILD" --parallel
fi

cp "$NATIVE_BUILD/Release/ioq3ded" "$ROOT/engine/ioq3ded"
cp "$WASM_BUILD/Release/ioquake3.js" "$ROOT/engine/ioquake3.js"
cp "$WASM_BUILD/Release/ioquake3.wasm" "$ROOT/engine/ioquake3.wasm"
cp "$NATIVE_BUILD/Release/baseq3/vm/"*.qvm "$ROOT/engine/vm/"
echo "Engine artifacts copied to $ROOT/engine"
