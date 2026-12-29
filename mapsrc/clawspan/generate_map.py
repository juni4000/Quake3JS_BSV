#!/usr/bin/env python3
"""Emit the original Clawspan deathmatch .map source.

Clawspan is a three-level industrial vault: a sunken settlement well, a mid
ring with two crossing spans, and a high overlook. Circulation uses stairs,
jump pads, and teleporters. The layout is original and is not traced from any
id Software map.
"""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parent
MAP_PATH = ROOT / "maps" / "clawspan.map"

CAULK = "common/caulk"
CLIP = "common/clip"
TRIGGER = "common/trigger"
SKY = "clawspan/sky"
METAL = "clawspan/metal"
DARK = "clawspan/metal_dark"
GRATE = "clawspan/grate"
TRIM = "clawspan/trim"
LIGHT = "clawspan/light"
HAZARD = "clawspan/hazard"
WELL = "clawspan/well"
PAD = "clawspan/jumppad"
TELE = "clawspan/teleporter"
LOGO = "clawspan/logo"
SCREEN_SAFE = "clawspan/screen_safedeal"
SCREEN_BOUNTY = "clawspan/screen_bounty"
SCREEN_TREASURY = "clawspan/screen_treasury"
SCREEN_URL = "clawspan/screen_url"


class MapWriter:
    def __init__(self) -> None:
        self.world: list[str] = []
        self.entities: list[str] = []

    def brush(self, x1, y1, z1, x2, y2, z2, tex, faces=None, scale=0.50, flip=False, scale_y=None, xoff=0, yoff=0) -> None:
        if x1 > x2:
            x1, x2 = x2, x1
        if y1 > y2:
            y1, y2 = y2, y1
        if z1 > z2:
            z1, z2 = z2, z1
        if x1 == x2 or y1 == y2 or z1 == z2:
            raise ValueError(f"degenerate brush {(x1, y1, z1, x2, y2, z2)}")
        face_tex = {
            "west": tex,
            "east": tex,
            "south": tex,
            "north": tex,
            "bottom": tex,
            "top": tex,
        }
        if faces:
            face_tex.update(faces)
        # Quake map plane points are ordered so the brush interior is behind each plane.
        planes = [
            ((x1, y1, z1), (x1, y2, z1), (x1, y1, z2), face_tex["west"]),
            ((x2, y1, z2), (x2, y2, z2), (x2, y1, z1), face_tex["east"]),
            ((x1, y1, z1), (x1, y1, z2), (x2, y1, z1), face_tex["south"]),
            ((x1, y2, z2), (x1, y2, z1), (x2, y2, z2), face_tex["north"]),
            ((x1, y1, z2), (x1, y2, z2), (x2, y1, z2), face_tex["top"]),
            ((x1, y2, z1), (x1, y1, z1), (x2, y2, z1), face_tex["bottom"]),
        ]
        sx = -abs(scale) if flip else abs(scale)
        sy = abs(scale if scale_y is None else scale_y)
        lines = ["{"]
        for a, b, c, t in planes:
            lines.append(
                f"( {a[0]} {a[1]} {a[2]} ) ( {b[0]} {b[1]} {b[2]} ) ( {c[0]} {c[1]} {c[2]} ) {t} {xoff} {yoff} 0 {sx:.4f} {sy:.4f} 0 0 0"
            )
        lines.append("}")
        self.world.append("\n".join(lines))

    def detail(self, *args, **kwargs) -> None:
        # Detail brushes still seal visually; q3map2 -meta treats them as detail.
        before = len(self.world)
        self.brush(*args, **kwargs)
        self.world[before] = self.world[before].replace("{\n", "{\n", 1)

    def entity(self, classname: str, origin=None, extra=None, brushes=None) -> None:
        lines = ["{", f'"classname" "{classname}"']
        if origin is not None:
            lines.append(f'"origin" "{origin[0]} {origin[1]} {origin[2]}"')
        if extra:
            for key, value in extra.items():
                lines.append(f'"{key}" "{value}"')
        if brushes:
            lines.extend(brushes)
        lines.append("}")
        self.entities.append("\n".join(lines))

    def sign(self, x1, y1, z1, x2, y2, z2, tex, inward: str, flip: bool = False, flip_v: bool = False, tex_size: int = 512) -> None:
        """Map one texture tile onto the inward face of a thin wall panel."""
        if x1 > x2:
            x1, x2 = x2, x1
        if y1 > y2:
            y1, y2 = y2, y1
        if z1 > z2:
            z1, z2 = z2, z1
        width = (y2 - y1) if inward in ("east", "west") else (x2 - x1)
        height = z2 - z1
        scale = width / tex_size
        scale_y = height / tex_size
        # Shift so one texture tile covers the face. Negative U scale reverses the shift.
        axis_min = y1 if inward in ("east", "west") else x1
        axis_max = y2 if inward in ("east", "west") else x2
        if flip:
            xoff = int(round(tex_size * (axis_max / width))) if width else 0
        else:
            xoff = int(round(-axis_min / scale)) if scale else 0
        # Wall V grows downward, so the tile starts at the top of the face.
        if flip_v:
            yoff = int(round(-z1 / scale_y)) if scale_y else 0
        else:
            yoff = int(round(tex_size * (z2 / height))) if height else 0
        sx = -abs(scale) if flip else abs(scale)
        sy = -abs(scale_y) if flip_v else abs(scale_y)
        face_tex = {name: DARK for name in ("west", "east", "south", "north", "bottom", "top")}
        face_tex[inward] = tex
        planes = [
            ((x1, y1, z1), (x1, y2, z1), (x1, y1, z2), "west"),
            ((x2, y1, z2), (x2, y2, z2), (x2, y1, z1), "east"),
            ((x1, y1, z1), (x1, y1, z2), (x2, y1, z1), "south"),
            ((x1, y2, z2), (x1, y2, z1), (x2, y2, z2), "north"),
            ((x1, y1, z2), (x1, y2, z2), (x2, y1, z2), "top"),
            ((x1, y2, z1), (x1, y1, z1), (x2, y2, z1), "bottom"),
        ]
        lines = ["{"]
        for a, b, c, face in planes:
            t = face_tex[face]
            if face == inward:
                lines.append(
                    f"( {a[0]} {a[1]} {a[2]} ) ( {b[0]} {b[1]} {b[2]} ) ( {c[0]} {c[1]} {c[2]} ) {t} {xoff} {yoff} 0 {sx:.4f} {sy:.4f} 0 0 0"
                )
            else:
                lines.append(
                    f"( {a[0]} {a[1]} {a[2]} ) ( {b[0]} {b[1]} {b[2]} ) ( {c[0]} {c[1]} {c[2]} ) {t} 0 0 0 0.5000 0.5000 0 0 0"
                )
        lines.append("}")
        self.world.append("\n".join(lines))

    def trigger_brush(self, x1, y1, z1, x2, y2, z2) -> str:
        tmp = MapWriter()
        tmp.brush(x1, y1, z1, x2, y2, z2, TRIGGER)
        return tmp.world[0]

    def write(self) -> None:
        world = [
            "{",
            '"classname" "worldspawn"',
            '"message" "Clawspan"',
            '"_color" "1.0 0.55 0.22"',
            '"ambient" "58"',
            '"gridsize" "8 8 8"',
            *self.world,
            "}",
        ]
        MAP_PATH.parent.mkdir(parents=True, exist_ok=True)
        MAP_PATH.write_text("\n".join(world + self.entities) + "\n", encoding="utf-8")
        print(f"Wrote {MAP_PATH} ({len(self.world)} world brushes, {len(self.entities)} entities)")


def box_shell(m: MapWriter, x1, y1, z1, x2, y2, z2, wall, floor, ceil, thickness=16) -> None:
    m.brush(x1, y1, z1, x2, y2, z1 + thickness, floor, faces={"bottom": CAULK, "west": CAULK, "east": CAULK, "south": CAULK, "north": CAULK})
    m.brush(x1, y1, z2 - thickness, x2, y2, z2, ceil, faces={"top": CAULK, "west": CAULK, "east": CAULK, "south": CAULK, "north": CAULK})
    m.brush(x1, y1, z1, x1 + thickness, y2, z2, wall, faces={"west": CAULK})
    m.brush(x2 - thickness, y1, z1, x2, y2, z2, wall, faces={"east": CAULK})
    m.brush(x1, y1, z1, x2, y1 + thickness, z2, wall, faces={"south": CAULK})
    m.brush(x1, y2 - thickness, z1, x2, y2, z2, wall, faces={"north": CAULK})


def stairs(m: MapWriter, x, y, z, dx, dy, steps, rise, run, width, tex=GRATE) -> None:
    for i in range(steps):
        z0 = z + i * rise
        z1 = z0 + rise
        if dx:
            xa = x + i * run * (1 if dx > 0 else -1)
            xb = xa + run * (1 if dx > 0 else -1)
            m.brush(min(xa, xb), y, z0, max(xa, xb), y + width, z1, tex)
        else:
            ya = y + i * run * (1 if dy > 0 else -1)
            yb = ya + run * (1 if dy > 0 else -1)
            m.brush(x, min(ya, yb), z0, x + width, max(ya, yb), z1, tex)


def light(m: MapWriter, x, y, z, value=280, color="1.0 0.55 0.22") -> None:
    m.entity("light", (x, y, z), {"light": str(value), "_color": color})


def item(m: MapWriter, classname: str, x, y, z) -> None:
    m.entity(classname, (x, y, z))


def spawn(m: MapWriter, x, y, z, angle) -> None:
    m.entity("info_player_deathmatch", (x, y, z), {"angle": str(angle)})


def jumppad(m: MapWriter, x, y, z, dest, name) -> None:
    m.brush(x - 32, y - 32, z, x + 32, y + 32, z + 4, PAD)
    m.entity(
        "trigger_push",
        extra={"target": name},
        brushes=[m.trigger_brush(x - 32, y - 32, z + 4, x + 32, y + 32, z + 48)],
    )
    m.entity("target_position", dest, {"targetname": name})


def teleporter(m: MapWriter, x, y, z, dest, dest_angle, name) -> None:
    m.brush(x - 28, y - 28, z, x + 28, y + 28, z + 4, TELE)
    m.entity(
        "trigger_teleport",
        extra={"target": name},
        brushes=[m.trigger_brush(x - 28, y - 28, z + 4, x + 28, y + 28, z + 72)],
    )
    m.entity("misc_teleporter_dest", dest, {"targetname": name, "angle": str(dest_angle)})


def build() -> None:
    m = MapWriter()

    # Outer sealed sky hull.
    box_shell(m, -832, -832, -128, 832, 832, 640, SKY, SKY, SKY, thickness=16)

    # Lower foundry floor, with a hole over the settlement well.
    m.brush(-816, -816, -16, 816, -224, 0, DARK, faces={"bottom": CAULK})
    m.brush(-816, 224, -16, 816, 816, 0, DARK, faces={"bottom": CAULK})
    m.brush(-816, -224, -16, -224, 224, 0, DARK, faces={"bottom": CAULK})
    m.brush(224, -224, -16, 816, 224, 0, DARK, faces={"bottom": CAULK})

    # Sunken settlement well, with a south stair so bots can reach red armor.
    m.brush(-208, -208, -96, 208, 208, -80, WELL, faces={"bottom": CAULK})
    m.brush(-224, -224, -96, -208, 224, 0, HAZARD)
    m.brush(208, -224, -96, 224, 224, 0, HAZARD)
    m.brush(-208, -224, -96, 208, -208, 0, HAZARD)
    m.brush(-208, 208, -96, 208, 224, 0, HAZARD)
    for i in range(5):
        z0 = -80 + i * 16
        y0 = -200 + i * 24
        m.brush(-40, y0, z0, 40, y0 + 24, z0 + 16, GRATE)

    # Mid ring deck with a square hole over the well.
    m.brush(-640, -640, 144, 640, -224, 160, GRATE, faces={"bottom": DARK})
    m.brush(-640, 224, 144, 640, 640, 160, GRATE, faces={"bottom": DARK})
    m.brush(-640, -224, 144, -224, 224, 160, GRATE, faces={"bottom": DARK})
    m.brush(224, -224, 144, 640, 224, 160, GRATE, faces={"bottom": DARK})

    # Crossing mid spans over the well.
    m.brush(-48, -224, 144, 48, 224, 160, TRIM, faces={"bottom": DARK})
    m.brush(-224, -48, 144, 224, 48, 160, TRIM, faces={"bottom": DARK})

    # Mid ring parapets with gaps for stairs and pads.
    m.brush(-640, -640, 160, -80, -624, 208, METAL)
    m.brush(80, -640, 160, 640, -624, 208, METAL)
    m.brush(-640, 624, 160, -80, 640, 208, METAL)
    m.brush(80, 624, 160, 640, 640, 208, METAL)
    m.brush(-640, -624, 160, -624, -80, 208, METAL)
    m.brush(-640, 80, 160, -624, 624, 208, METAL)
    m.brush(624, -624, 160, 640, -80, 208, METAL)
    m.brush(624, 80, 160, 640, 624, 208, METAL)

    # Lower perimeter walls inside the sky hull, leaving a walkable foundry.
    m.brush(-816, -816, 0, 816, -800, 144, METAL)
    m.brush(-816, 800, 0, 816, 816, 144, METAL)
    m.brush(-816, -800, 0, -800, 800, 144, METAL)
    m.brush(800, -800, 0, 816, 800, 144, METAL)

    # Corner foundry blocks that break sightlines, inset so teleporters stay clear.
    for sx, sy in ((-1, -1), (-1, 1), (1, -1), (1, 1)):
        x1, x2 = sorted((sx * 560, sx * 720))
        y1, y2 = sorted((sy * 560, sy * 720))
        m.brush(x1, y1, 0, x2, y2, 88, DARK)
        if sx < 0:
            m.brush(x2, y1 + 16, 40, x2 + 4, y2 - 16, 56, LIGHT)
        else:
            m.brush(x1 - 4, y1 + 16, 40, x1, y2 - 16, 56, LIGHT)

    # Stairs from the outer foundry onto the mid ring.
    stairs(m, -48, 760, 0, 0, -1, 10, 16, 24, 96)   # north, lands near y=520
    stairs(m, -48, -760, 0, 0, 1, 10, 16, 24, 96)    # south
    stairs(m, 760, -48, 0, -1, 0, 10, 16, 24, 96)    # east
    stairs(m, -760, -48, 0, 1, 0, 10, 16, 24, 96)    # west

    # Upper north and south overlooks.
    m.brush(-320, 400, 304, 320, 760, 320, GRATE, faces={"bottom": DARK})
    m.brush(-320, -760, 304, 320, -400, 320, GRATE, faces={"bottom": DARK})
    # High clawspan connecting the overlooks, offset east of the mid N-S bridge.
    m.brush(80, -400, 304, 176, 400, 320, TRIM, faces={"bottom": DARK})
    # West high ledge with rail.
    m.brush(-760, -160, 304, -400, 160, 320, GRATE, faces={"bottom": DARK})

    # Upper support columns.
    for x, y in ((-300, 420), (300, 420), (-300, -420), (300, -420), (-420, -140), (-420, 140)):
        m.brush(x - 12, y - 12, 160, x + 12, y + 12, 304, METAL)

    # Stairs from mid ring to upper overlooks.
    stairs(m, -280, 400, 160, 0, 1, 10, 16, 24, 80)    # north overlook
    stairs(m, 200, -640, 160, 0, 1, 10, 16, 24, 80)    # south overlook
    stairs(m, -400, -40, 160, -1, 0, 10, 16, 24, 80)   # west ledge

    # Railings on high span so the drop is readable without blocking shots.
    m.brush(80, -400, 320, 88, 400, 352, TRIM)
    m.brush(168, -400, 320, 176, 400, 352, TRIM)

    # Wall screens and logo plates. One tile per inward face; backs stay dark metal.
    # Shifted off the stair lanes so the art stays readable from the floor.
    m.sign(80, 792, 12, 400, 800, 140, LOGO, "south", flip=False)
    m.sign(-400, -800, 16, -80, -796, 140, SCREEN_URL, "north", flip=True)
    m.sign(796, 80, 16, 800, 360, 140, SCREEN_SAFE, "west", flip=True)
    m.sign(-800, 80, 16, -796, 360, 140, SCREEN_BOUNTY, "east", flip=False)
    m.sign(-160, 392, 168, 160, 400, 316, LOGO, "south", flip=False)
    m.sign(-160, -404, 188, 160, -400, 300, SCREEN_SAFE, "north", flip=True)
    m.sign(-200, -800, 176, 200, -796, 300, SCREEN_TREASURY, "north", flip=True)

    # Jump pads.
    jumppad(m, 0, 0, -80, (0, 180, 200), "pad_well_mid")
    jumppad(m, -500, 0, 160, (-560, 0, 360), "pad_mid_west")
    jumppad(m, 0, 500, 160, (0, 560, 360), "pad_mid_north")
    jumppad(m, 0, -500, 160, (0, -560, 360), "pad_mid_south")

    # Teleporters: lower corners to opposite upper ledges.
    teleporter(m, -760, -760, 0, (-560, 0, 344), 0, "tele_sw")
    teleporter(m, 760, 760, 0, (0, 560, 344), 270, "tele_ne")
    teleporter(m, -560, 80, 320, (760, -760, 24), 180, "tele_west_down")
    teleporter(m, 80, -560, 320, (-760, 760, 24), 90, "tele_south_down")

    # Weapons and power items.
    item(m, "item_armor_body", 0, 0, -56)  # red armor in the well
    item(m, "item_health_mega", 128, 0, 344)  # mega on the high span
    item(m, "item_quad", 480, 0, 184)
    item(m, "weapon_rocketlauncher", 0, -500, 184)
    item(m, "weapon_railgun", -560, 0, 344)
    item(m, "weapon_lightning", 0, 500, 24)
    item(m, "weapon_plasmagun", 400, 400, 24)
    item(m, "weapon_grenadelauncher", -400, -400, 24)
    item(m, "weapon_shotgun", 400, -400, 24)
    item(m, "weapon_bfg", -400, 400, 184)
    item(m, "item_armor_combat", 0, 500, 184)
    item(m, "item_armor_combat", 0, -500, 344)
    item(m, "item_health_large", -300, 0, 24)
    item(m, "item_health_large", 300, 0, 24)
    item(m, "item_health", 200, 200, 24)
    item(m, "item_health", -200, -200, 24)
    item(m, "ammo_rockets", 40, -500, 184)
    item(m, "ammo_slugs", -520, 40, 344)
    item(m, "ammo_lightning", 40, 500, 24)
    item(m, "ammo_cells", 400, 360, 24)
    item(m, "ammo_grenades", -360, -400, 24)
    item(m, "ammo_shells", 360, -400, 24)
    item(m, "item_haste", -480, 480, 24)
    item(m, "item_regen", 480, -480, 24)

    # Spawns across all three levels.
    # Keep lower spawns off the stair brushes, and keep the west ledge spawn off the teleporter.
    spawn(m, -680, 140, 32, 0)
    spawn(m, 680, 140, 32, 180)
    spawn(m, 0, 780, 32, 270)
    spawn(m, 0, -780, 32, 90)
    spawn(m, -400, 400, 184, 315)
    spawn(m, 400, -400, 184, 135)
    spawn(m, 0, 560, 344, 270)
    spawn(m, 0, -560, 344, 90)
    spawn(m, -640, -80, 344, 0)

    # Lighting: warm fill plus orange accents. Keep it readable.
    for x, y, z, v in (
        (0, 0, 80, 640),
        (0, 0, 280, 500),
        (0, 0, 480, 400),
        (-200, -200, 48, 280),
        (200, 200, 48, 280),
        (-500, -500, 120, 340),
        (500, -500, 120, 340),
        (-500, 500, 120, 340),
        (500, 500, 120, 340),
        (-680, 0, 96, 360),
        (680, 0, 96, 360),
        (0, -680, 96, 360),
        (0, 680, 96, 360),
        # Corner blocks occupy +/-560..720, so these sit in the open foundry alleys.
        (-748, -640, 120, 340),
        (748, 640, 120, 340),
        (-748, 640, 120, 340),
        (748, -640, 120, 340),
        (-400, 0, 240, 240),
        (400, 0, 240, 240),
        (0, -500, 240, 240),
        (0, 500, 240, 240),
        (128, 0, 400, 280),
        (-560, 0, 400, 240),
        (0, 560, 400, 240),
        (0, -560, 400, 240),
        (-760, -760, 120, 200),
        (760, 760, 120, 200),
        (-760, 760, 120, 200),
        (760, -760, 120, 200),
    ):
        light(m, x, y, z, v)

    # Cool fill so metal stays readable.
    light(m, 0, 0, 200, 180, "0.55 0.62 0.75")
    light(m, -300, 300, 80, 140, "0.55 0.62 0.75")
    light(m, 300, -300, 80, 140, "0.55 0.62 0.75")

    m.write()


if __name__ == "__main__":
    build()
