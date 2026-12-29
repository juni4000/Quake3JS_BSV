#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

mkdir -p data/baseq3/vm data/baseoa/vm engine

# Prefer already-built engine artifacts from this environment, otherwise build.
if [[ ! -x engine/ioq3ded || ! -f engine/ioquake3.wasm ]]; then
  bash scripts/build-engine.sh
fi

# OpenArena is the default free asset set. Fetch it unless already installed.
if [[ ! -f data/baseoa/pak0.pk3 ]]; then
  bash scripts/fetch-assets.sh
fi

# Install the compiled Clawspan pk3. Rebuild from source when compilers exist.
if command -v q3map2 >/dev/null 2>&1 && command -v bspc >/dev/null 2>&1; then
  bash scripts/build-map.sh
fi
if [[ ! -f mapsrc/dist/zzz-clawspan.pk3 ]]; then
  echo "Compiled Clawspan pk3 is missing. Run scripts/build-map.sh." >&2
  exit 1
fi
cp mapsrc/dist/zzz-clawspan.pk3 data/baseoa/zzz-clawspan.pk3

copy_qvms() {
  local dest="$1"
  mkdir -p "$dest"
  if [[ -d /tmp/build/ioq3-native/Release/baseq3/vm ]]; then
    cp /tmp/build/ioq3-native/Release/baseq3/vm/*.qvm "$dest/" || true
  fi
  if [[ -d engine/vm ]]; then
    cp engine/vm/*.qvm "$dest/" || true
  fi
}

copy_qvms data/baseq3/vm
copy_qvms data/baseoa/vm

npm run build:client
echo "Setup complete. Start with: npm start"
