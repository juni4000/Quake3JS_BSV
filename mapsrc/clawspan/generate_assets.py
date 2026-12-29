#!/usr/bin/env python3
"""Generate original Clawspan textures, skybox faces, shaders, and wall screens."""

from __future__ import annotations

import math
import os
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent
TEX = ROOT / "textures" / "clawspan"
ENV = ROOT / "env" / "clawspan"
SCRIPTS = ROOT / "scripts"
LOGO_PATH = ROOT / "bitclaw_logo.png"

ORANGE = (255, 122, 24)
GOLD = (255, 196, 64)
DARK = (14, 16, 20)
METAL = (38, 42, 48)
PANEL = (28, 31, 36)


def font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for path in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf",
    ):
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def noise(img: Image.Image, amount: int = 18, seed: int = 1) -> Image.Image:
    rng = random.Random(seed)
    px = img.load()
    w, h = img.size
    for y in range(h):
        for x in range(w):
            n = rng.randint(-amount, amount)
            r, g, b = px[x, y][:3]
            px[x, y] = (
                max(0, min(255, r + n)),
                max(0, min(255, g + n)),
                max(0, min(255, b + n)),
            )
    return img


def save(img: Image.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img.convert("RGB").save(path, "PNG")


def metal_panel(size: int = 512, seed: int = 3, tint=(36, 40, 46)) -> Image.Image:
    img = Image.new("RGB", (size, size), tint)
    draw = ImageDraw.Draw(img)
    step = 64
    for y in range(0, size, step):
        for x in range(0, size, step):
            shade = 8 if ((x // step) + (y // step)) % 2 == 0 else -6
            color = tuple(max(0, min(255, c + shade)) for c in tint)
            draw.rectangle([x + 2, y + 2, x + step - 3, y + step - 3], fill=color, outline=(18, 20, 24))
            for rx, ry in ((x + 8, y + 8), (x + step - 10, y + 8), (x + 8, y + step - 10), (x + step - 10, y + step - 10)):
                draw.ellipse([rx, ry, rx + 4, ry + 4], fill=(70, 74, 80))
    # orange seam
    draw.rectangle([0, size // 2 - 2, size, size // 2 + 2], fill=(120, 52, 12))
    return noise(img, 10, seed)


def grate(size: int = 512) -> Image.Image:
    img = Image.new("RGB", (size, size), (22, 24, 28))
    draw = ImageDraw.Draw(img)
    for i in range(0, size, 16):
        draw.line([(i, 0), (i, size)], fill=(48, 52, 58), width=3)
        draw.line([(0, i), (size, i)], fill=(32, 35, 40), width=2)
    for i in range(8, size, 32):
        draw.line([(0, i), (size, i)], fill=(90, 42, 12), width=1)
    return noise(img, 8, 9)


def trim(size: int = 512) -> Image.Image:
    img = Image.new("RGB", (size, size), (24, 26, 30))
    draw = ImageDraw.Draw(img)
    draw.rectangle([0, 0, size, 28], fill=(255, 122, 24))
    draw.rectangle([0, 36, size, 48], fill=(180, 80, 16))
    draw.rectangle([0, size - 28, size, size], fill=(255, 122, 24))
    for x in range(0, size, 32):
        draw.rectangle([x, 64, x + 18, size - 64], fill=(42, 46, 52))
    return noise(img, 8, 11)


def glow_strip(size: int = 512) -> Image.Image:
    img = Image.new("RGB", (size, size), (20, 12, 8))
    draw = ImageDraw.Draw(img)
    for i, alpha in enumerate(range(40, 255, 18)):
        y = size // 2 - 40 + i * 4
        draw.rectangle([0, y, size, y + 6], fill=(min(255, 80 + alpha), min(255, 30 + alpha // 2), 8))
    return img.filter(ImageFilter.GaussianBlur(1.2))


def jump_pad(size: int = 256) -> Image.Image:
    img = Image.new("RGB", (size, size), (16, 16, 18))
    draw = ImageDraw.Draw(img)
    cx = cy = size // 2
    for r, col in ((110, (60, 28, 8)), (86, (180, 70, 12)), (60, (255, 140, 32)), (28, (255, 220, 120))):
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=col, width=8)
    draw.polygon([(cx, 36), (cx - 28, 92), (cx + 28, 92)], fill=(255, 180, 60))
    return img


def teleporter(size: int = 256) -> Image.Image:
    img = Image.new("RGB", (size, size), (10, 12, 18))
    draw = ImageDraw.Draw(img)
    cx = cy = size // 2
    for i in range(8):
        r = 20 + i * 12
        col = (40 + i * 20, 90 + i * 10, 180) if i % 2 == 0 else (255, 140, 40)
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=col, width=4)
    return img


def hazard(size: int = 256) -> Image.Image:
    img = Image.new("RGB", (size, size), (18, 18, 20))
    draw = ImageDraw.Draw(img)
    for i in range(-size, size * 2, 32):
        draw.polygon([(i, 0), (i + 16, 0), (i + 16 - size, size), (i - size, size)], fill=(210, 96, 16))
    return img


def well_floor(size: int = 512) -> Image.Image:
    img = Image.new("RGB", (size, size), (28, 12, 8))
    draw = ImageDraw.Draw(img)
    cx = cy = size // 2
    for r in range(240, 20, -18):
        col = (40 + (240 - r) // 2, 16, 8)
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=col, width=6)
    draw.ellipse([cx - 40, cy - 40, cx + 40, cy + 40], fill=(255, 120, 24))
    return noise(img, 10, 21)


def logo_image() -> Image.Image:
    logo = Image.open(LOGO_PATH).convert("RGBA")
    # Crop near-black padding while keeping the wordmark.
    bbox = logo.getbbox()
    if bbox:
        logo = logo.crop(bbox)
    return logo


def paste_logo(canvas: Image.Image, box: tuple[int, int, int, int]) -> None:
    logo = logo_image()
    x0, y0, x1, y1 = box
    max_w, max_h = x1 - x0, y1 - y0
    scale = min(max_w / logo.width, max_h / logo.height)
    logo = logo.resize((max(1, int(logo.width * scale)), max(1, int(logo.height * scale))), Image.Resampling.LANCZOS)
    px = x0 + (max_w - logo.width) // 2
    py = y0 + (max_h - logo.height) // 2
    canvas.paste(logo, (px, py), logo)


def wall_logo(size: int = 512) -> Image.Image:
    img = Image.new("RGBA", (size, size), (8, 9, 12, 255))
    draw = ImageDraw.Draw(img)
    draw.rectangle([12, 12, size - 12, size - 12], outline=(255, 122, 24), width=6)
    draw.rectangle([22, 22, size - 22, size - 22], outline=(80, 40, 12), width=2)
    paste_logo(img, (36, 120, size - 36, 360))
    draw.text((size // 2, 420), "ON-CHAIN ARENA", font=font(28), fill=ORANGE, anchor="mm")
    return img.convert("RGB")


def screen(title: str, lines: list[str], accent=ORANGE, size: int = 512) -> Image.Image:
    img = Image.new("RGB", (size, size), (8, 10, 14))
    draw = ImageDraw.Draw(img)
    draw.rectangle([0, 0, size, 18], fill=accent)
    draw.rectangle([0, size - 18, size, size], fill=accent)
    draw.rectangle([16, 36, size - 16, size - 36], outline=(50, 56, 64), width=2)
    title_size = 40
    title_font = font(title_size)
    while title_size > 22 and draw.textlength(title, font=title_font) > size - 64:
        title_size -= 2
        title_font = font(title_size)
    draw.text((size // 2, 78), title, font=title_font, fill=accent, anchor="mm")
    y = 150
    for line in lines:
        draw.text((size // 2, y), line, font=font(26), fill=(230, 232, 236), anchor="mm")
        y += 48
    draw.text((size // 2, size - 56), "1bitclaw.com", font=font(22), fill=GOLD, anchor="mm")
    # scanline hint
    overlay = Image.new("RGB", (size, size), (0, 0, 0))
    od = ImageDraw.Draw(overlay)
    for yy in range(0, size, 4):
        od.line([(0, yy), (size, yy)], fill=(12, 12, 12))
    img = Image.blend(img, overlay, 0.18)
    return img


def scan_tex(size: int = 256) -> Image.Image:
    img = Image.new("RGB", (size, size), (0, 0, 0))
    draw = ImageDraw.Draw(img)
    for y in range(0, size, 8):
        draw.rectangle([0, y, size, y + 2], fill=(255, 140, 40))
    return img


def sky_face(kind: str, size: int = 512) -> Image.Image:
    img = Image.new("RGB", (size, size), (6, 7, 12))
    px = img.load()
    rng = random.Random({"rt": 11, "lf": 23, "up": 37, "dn": 41, "ft": 53, "bk": 67}[kind])
    for y in range(size):
        for x in range(size):
            t = y / size
            if kind == "up":
                r = int(6 + 10 * (1 - t))
                g = int(7 + 8 * (1 - t))
                b = int(14 + 22 * (1 - t))
            elif kind == "dn":
                r, g, b = 10, 8, 8
            else:
                horizon = abs(t - 0.78)
                glow = max(0.0, 1.0 - horizon * 7.0)
                r = int(8 + 150 * glow + 18 * (1 - t))
                g = int(8 + 48 * glow + 8 * (1 - t))
                b = int(16 + 10 * glow + 28 * (1 - t))
            px[x, y] = (r, g, b)
    draw = ImageDraw.Draw(img)
    if kind != "dn":
        for _ in range(80):
            x, y = rng.randint(0, size - 1), rng.randint(0, size // 2)
            c = rng.randint(160, 255)
            draw.point((x, y), fill=(c, c, min(255, c + 20)))
    if kind in ("ft", "bk", "lf", "rt"):
        # distant industrial skyline
        base = int(size * 0.70)
        x = 0
        while x < size:
            w = rng.randint(18, 48)
            h = rng.randint(30, 110)
            draw.rectangle([x, base - h, x + w, size], fill=(12, 12, 16))
            if rng.random() > 0.5:
                draw.rectangle([x + 6, base - h + 8, x + 12, base - h + 16], fill=(255, 140, 40))
            x += w + rng.randint(4, 12)
        draw.rectangle([0, int(size * 0.77), size, int(size * 0.785)], fill=(255, 120, 28))
    return img.filter(ImageFilter.GaussianBlur(0.4))


def write_shaders() -> None:
    shader = r'''
textures/clawspan/sky
{
	qer_editorimage textures/clawspan/sky_up.png
	surfaceparm noimpact
	surfaceparm nolightmap
	surfaceparm sky
    q3map_sun 1.00 0.62 0.32 120 210 38
	q3map_skylight 110 4
	q3map_globaltexture
	skyparms env/clawspan/sky 512 -
}

textures/clawspan/logo
{
	qer_editorimage textures/clawspan/logo.png
	surfaceparm nolightmap
	{
		map textures/clawspan/logo.png
		rgbGen identity
	}
	{
		map textures/clawspan/scan.png
		blendfunc add
		tcMod scroll 0 0.12
		rgbGen wave sin 0.25 0.12 0 0.4
	}
}

textures/clawspan/screen_safedeal
{
	qer_editorimage textures/clawspan/screen_safedeal.png
	surfaceparm nolightmap
	{
		map textures/clawspan/screen_safedeal.png
		rgbGen identity
	}
	{
		map textures/clawspan/scan.png
		blendfunc add
		tcMod scroll 0 0.18
		rgbGen wave sin 0.22 0.1 0 0.5
	}
}

textures/clawspan/screen_bounty
{
	qer_editorimage textures/clawspan/screen_bounty.png
	surfaceparm nolightmap
	{
		map textures/clawspan/screen_bounty.png
		rgbGen identity
	}
	{
		map textures/clawspan/scan.png
		blendfunc add
		tcMod scroll 0 0.16
		rgbGen wave sin 0.22 0.1 0 0.45
	}
}

textures/clawspan/screen_treasury
{
	qer_editorimage textures/clawspan/screen_treasury.png
	surfaceparm nolightmap
	{
		map textures/clawspan/screen_treasury.png
		rgbGen identity
	}
	{
		map textures/clawspan/scan.png
		blendfunc add
		tcMod scroll 0 0.14
		rgbGen wave sin 0.22 0.1 0 0.55
	}
}

textures/clawspan/screen_url
{
	qer_editorimage textures/clawspan/screen_url.png
	surfaceparm nolightmap
	{
		map textures/clawspan/screen_url.png
		rgbGen identity
	}
	{
		map textures/clawspan/scan.png
		blendfunc add
		tcMod scroll 0 0.2
		rgbGen wave sin 0.28 0.12 0 0.6
	}
}

textures/clawspan/light
{
	qer_editorimage textures/clawspan/light.png
	surfaceparm nomarks
	q3map_surfacelight 1800
	q3map_lightimage textures/clawspan/light.png
	{
		map textures/clawspan/light.png
		rgbGen identity
	}
}

textures/clawspan/jumppad
{
	qer_editorimage textures/clawspan/jumppad.png
	surfaceparm nomarks
	q3map_surfacelight 400
	{
		map textures/clawspan/jumppad.png
		rgbGen identity
	}
	{
		map textures/clawspan/jumppad.png
		blendfunc add
		rgbGen wave sin 0.4 0.3 0 1.2
	}
}

textures/clawspan/teleporter
{
	qer_editorimage textures/clawspan/teleporter.png
	surfaceparm nomarks
	q3map_surfacelight 300
	{
		map textures/clawspan/teleporter.png
		rgbGen identity
	}
	{
		map textures/clawspan/teleporter.png
		blendfunc add
		tcMod rotate 40
		rgbGen wave sin 0.35 0.2 0 0.8
	}
}

textures/clawspan/well
{
	qer_editorimage textures/clawspan/well.png
	q3map_surfacelight 250
	{
		map textures/clawspan/well.png
		rgbGen identity
	}
	{
		map textures/clawspan/scan.png
		blendfunc add
		tcMod scroll 0.04 0.02
		rgbGen wave sin 0.2 0.1 0 0.3
	}
}
'''
    SCRIPTS.mkdir(parents=True, exist_ok=True)
    (SCRIPTS / "clawspan.shader").write_text(shader.strip() + "\n", encoding="utf-8")
    (SCRIPTS / "shaderlist.txt").write_text("clawspan\n", encoding="utf-8")
    (SCRIPTS / "clawspan.arena").write_text(
        '{\nmap "clawspan"\nlongname "Clawspan"\ntype "ffa duel"\n}\n',
        encoding="utf-8",
    )


def main() -> None:
    TEX.mkdir(parents=True, exist_ok=True)
    ENV.mkdir(parents=True, exist_ok=True)
    save(metal_panel(512, 3, (34, 38, 44)), TEX / "metal.png")
    save(metal_panel(512, 7, (26, 28, 34)), TEX / "metal_dark.png")
    save(grate(), TEX / "grate.png")
    save(trim(), TEX / "trim.png")
    save(glow_strip(), TEX / "light.png")
    save(jump_pad(), TEX / "jumppad.png")
    save(teleporter(), TEX / "teleporter.png")
    save(hazard(), TEX / "hazard.png")
    save(well_floor(), TEX / "well.png")
    save(wall_logo(), TEX / "logo.png")
    save(scan_tex(), TEX / "scan.png")
    save(screen("SAFE DEAL", ["Lock sats until delivery", "Release only on proof", "No silent clawbacks"]), TEX / "screen_safedeal.png")
    save(screen("BOUNTY", ["Post a prize", "Pay the hunter", "Settle on-chain"], accent=(255, 168, 48)), TEX / "screen_bounty.png")
    save(screen("COMMUNITY TREASURY", ["Shared vault", "Voted payouts", "Public ledger"], accent=(255, 196, 64)), TEX / "screen_treasury.png")
    save(screen("1BITCLAW.COM", ["Contracts on BSV", "Flows and payments", "Play. Prove. Settle."], accent=(80, 180, 255)), TEX / "screen_url.png")
    save(sky_face("up"), TEX / "sky_up.png")
    for face in ("rt", "lf", "up", "dn", "ft", "bk"):
        save(sky_face(face), ENV / f"sky_{face}.png")
    write_shaders()
    print(f"Wrote Clawspan assets under {ROOT}")


if __name__ == "__main__":
    main()
