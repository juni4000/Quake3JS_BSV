#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

mkdir -p data/baseq3/vm data/baseoa engine

# Prefer already-built engine artifacts from this environment, otherwise build.
if [[ ! -x engine/ioq3ded || ! -f engine/ioquake3.wasm ]]; then
  bash scripts/build-engine.sh
fi

# Demo pak0 + free point-release paks are the smaller browser payload.
if [[ ! -f data/baseq3/pak0.pk3 ]]; then
  bash scripts/fetch-assets.sh
fi

if [[ -d /tmp/build/ioq3-native/Release/baseq3/vm ]]; then
  cp /tmp/build/ioq3-native/Release/baseq3/vm/*.qvm data/baseq3/vm/ || true
fi
if [[ -d engine/vm ]]; then
  cp engine/vm/*.qvm data/baseq3/vm/ || true
fi

npm run build:client
echo "Setup complete. Start with: npm start"
