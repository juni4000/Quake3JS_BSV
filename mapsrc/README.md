# Clawspan map source

Clawspan is an original deathmatch arena for the BSV Quake Arena. It is themed after BitClaw and is not derived from any id Software map.

## Rebuild

Needs Python 3 with Pillow, `q3map2`, and `bspc`:

```bash
python3 -m pip install pillow
bash scripts/build-map.sh
```

The script regenerates textures and `maps/clawspan.map`, compiles the BSP with bounce lighting, builds AAS for bots, and writes `mapsrc/dist/zzz-clawspan.pk3`.

`npm run setup` copies that pk3 into `data/baseoa/` after fetching OpenArena.

## License

Original Clawspan source, textures, and shaders in this directory are part of this repository. The BitClaw wordmark is used with the site owner's branding for this arena. OpenArena assets are GPL-2.0-or-later and are downloaded separately; they are not stored here.
