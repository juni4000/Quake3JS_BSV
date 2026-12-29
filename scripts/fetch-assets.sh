#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CACHE="${ASSET_CACHE:-/tmp/assets}"
mkdir -p "$CACHE" "$ROOT/data/baseq3/vm" "$ROOT/data/baseoa"

# OpenArena 0.8.8 is the free default asset set (GPL-2.0-or-later).
# The large download is fetched at setup time and is not committed.
if [[ ! -f "$ROOT/data/baseoa/pak0.pk3" ]]; then
  cd "$CACHE"
  if [[ ! -f openarena-0.8.8.zip ]]; then
    curl -fL --retry 4 -o openarena-0.8.8.zip "https://downloads.sourceforge.net/project/oarena/openarena-0.8.8.zip"
  fi
  mkdir -p oa-extract
  unzip -qo openarena-0.8.8.zip -d oa-extract
  BOA="$(find oa-extract -type d -name baseoa | head -1)"
  cp "$BOA"/*.pk3 "$ROOT/data/baseoa/"
fi

# Optional legacy Quake III demo assets. These are non-commercial and are
# fetched only when USE_Q3_DEMO=1 and OpenArena is not being used as default.
if [[ "${USE_Q3_DEMO:-0}" == "1" && ! -f "$ROOT/data/baseq3/pak0.pk3" ]]; then
  cd "$CACHE"
  if [[ ! -f linuxq3ademo.sh ]]; then
    curl -fL --retry 4 -o linuxq3ademo.sh \
      "https://ftp.gwdg.de/pub/misc/ftp.idsoftware.com/idstuff/quake3/linux/linuxq3ademo-1.11-6.x86.gz.sh" \
      || curl -fL --retry 4 -o linuxq3ademo.sh \
      "https://ftp.idtech.space/idstuff/quake3/linux/linuxq3ademo-1.11-6.x86.gz.sh"
  fi
  mkdir -p demo-extract
  tail -n +165 linuxq3ademo.sh | tar xz -C demo-extract
  mkdir -p "$CACHE/baseq3"
  find demo-extract -name pak0.pk3 -exec cp {} "$CACHE/baseq3/pak0.pk3" \;
  if [[ ! -f "$ROOT/data/baseq3/pak1.pk3" ]]; then
    if [[ ! -f linuxq3apoint.run ]]; then
      curl -fL --retry 4 -o linuxq3apoint.run \
        "https://ftp.gwdg.de/pub/misc/ftp.idsoftware.com/idstuff/quake3/linux/linuxq3apoint-1.32b-3.x86.run"
    fi
    mkdir -p point
    tail -c +8252 linuxq3apoint.run | gzip -cd | tar x -C point
    cp point/baseq3/pak{1,2,3,4,5,6,7,8}.pk3 "$ROOT/data/baseq3/"
  fi
  if [[ -f "$CACHE/baseq3/pak0.pk3" ]]; then
    cp "$CACHE/baseq3/pak0.pk3" "$ROOT/data/baseq3/pak0.pk3"
  fi
fi

echo "Assets ready under $ROOT/data"
