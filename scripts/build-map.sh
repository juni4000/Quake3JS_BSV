#!/usr/bin/env bash
# Rebuild the Clawspan pk3 from editable source. Requires q3map2 and bspc.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/mapsrc/clawspan"
OUT="$ROOT/mapsrc/dist"
WORK="${MAP_BUILD_DIR:-/tmp/clawspan-build}"
Q3MAP2="${Q3MAP2:-q3map2}"
BSPC="${BSPC:-bspc}"

if ! command -v "$Q3MAP2" >/dev/null 2>&1; then
  if [[ -x /tmp/build/netradiant/q3map2 ]]; then
    Q3MAP2=/tmp/build/netradiant/q3map2
  else
    echo "q3map2 is required to rebuild Clawspan. Install NetRadiant tools or set Q3MAP2." >&2
    exit 1
  fi
fi
if ! command -v "$BSPC" >/dev/null 2>&1; then
  if [[ -x /tmp/src/bspc/bspc ]]; then
    BSPC=/tmp/src/bspc/bspc
  else
    echo "bspc is required to rebuild Clawspan AAS. Install BSPC or set BSPC." >&2
    exit 1
  fi
fi

python3 "$SRC/generate_assets.py"
python3 "$SRC/generate_map.py"

rm -rf "$WORK"
mkdir -p "$WORK/baseoa/maps" "$WORK/baseoa/textures" "$WORK/baseoa/scripts" "$WORK/baseoa/env" "$OUT"
cp -a "$SRC/textures/." "$WORK/baseoa/textures/"
cp -a "$SRC/scripts/." "$WORK/baseoa/scripts/"
cp -a "$SRC/env/." "$WORK/baseoa/env/"
cp "$SRC/maps/clawspan.map" "$WORK/baseoa/maps/clawspan.map"

# OpenArena common shaders keep caulk/clip/trigger consistent with the runtime set.
OA_PAK=""
for candidate in \
  "$ROOT/data/baseoa/pak0.pk3" \
  /tmp/assets/oa-extract/openarena-0.8.8/baseoa/pak0.pk3
do
  if [[ -f "$candidate" ]]; then
    OA_PAK="$candidate"
    break
  fi
done
if [[ -n "$OA_PAK" ]]; then
  cp "$OA_PAK" "$WORK/baseoa/pak0.pk3"
fi

MAP="$WORK/baseoa/maps/clawspan.map"
"$Q3MAP2" -game quake3 -fs_basepath "$WORK" -fs_game baseoa -meta "$MAP"
"$Q3MAP2" -game quake3 -fs_basepath "$WORK" -fs_game baseoa -vis "$WORK/baseoa/maps/clawspan.bsp"
"$Q3MAP2" -game quake3 -fs_basepath "$WORK" -fs_game baseoa -light -fast -bounce 6 -samples 3 -patchshadows "$WORK/baseoa/maps/clawspan.bsp"

if grep -q "leaked" "$WORK/baseoa/maps/clawspan.log" 2>/dev/null; then
  echo "Clawspan leaked; see $WORK/baseoa/maps/clawspan.log" >&2
  exit 1
fi

"$BSPC" -forcesidesvisible -optimize -bsp2aas "$WORK/baseoa/maps/clawspan.bsp"
if [[ ! -f "$WORK/baseoa/maps/clawspan.aas" ]]; then
  # Some BSPC builds write beside the working directory.
  find "$WORK" -name 'clawspan.aas' -exec cp {} "$WORK/baseoa/maps/clawspan.aas" \;
fi
if [[ ! -f "$WORK/baseoa/maps/clawspan.aas" ]]; then
  echo "AAS compile failed" >&2
  exit 1
fi

STAGE="$WORK/pk3"
rm -rf "$STAGE"
mkdir -p "$STAGE/maps" "$STAGE/textures/clawspan" "$STAGE/scripts" "$STAGE/env/clawspan" "$STAGE/levelshots"
cp "$WORK/baseoa/maps/clawspan.bsp" "$STAGE/maps/"
cp "$WORK/baseoa/maps/clawspan.aas" "$STAGE/maps/"
cp -a "$SRC/textures/clawspan/." "$STAGE/textures/clawspan/"
cp "$SRC/scripts/clawspan.shader" "$STAGE/scripts/"
cp "$SRC/scripts/shaderlist.txt" "$STAGE/scripts/"
cp "$SRC/scripts/clawspan.arena" "$STAGE/scripts/"
cp -a "$SRC/env/clawspan/." "$STAGE/env/clawspan/"
# ioquake3 skyboxes historically prefer TGA; keep PNG too for the compiler.
python3 - "$STAGE" <<'PY'
from pathlib import Path
import sys
from PIL import Image
root = Path(sys.argv[1]) / "env" / "clawspan"
for png in root.glob("sky_*.png"):
    Image.open(png).convert("RGB").save(png.with_suffix(".tga"))
PY
# Levelshot uses the logo plate so server browsers have a readable thumbnail.
cp "$SRC/textures/clawspan/logo.png" "$STAGE/levelshots/clawspan.png"

(
  cd "$STAGE"
  rm -f "$OUT/zzz-clawspan.pk3"
  zip -qr "$OUT/zzz-clawspan.pk3" maps textures scripts env levelshots
)
echo "Wrote $OUT/zzz-clawspan.pk3"
