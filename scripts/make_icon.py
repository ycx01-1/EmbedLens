#!/usr/bin/env python3
"""Render the EmbedLens desktop icon (SVG geometry -> multi-size Windows ICO).

Keeps a single source of truth with assets/EmbedLens-icon.svg. Uses supersampled
Pillow drawing so every size is crisp, with a dedicated simplified 16px glyph.
"""
from __future__ import annotations

import io
import struct
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
PLATE = "#151e24"
BORDER = "#31434a"
ACCENT = "#65d6c2"
ACCENT_DIM = "#2b5250"  # 28% ACCENT over PLATE, pre-blended so no alpha leaks through
DIE = "#1c2a30"
SIGNAL = "#9bf2dc"


def rgba(hex_color: str, alpha: int = 255) -> tuple[int, int, int, int]:
    value = hex_color.lstrip("#")
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4)) + (alpha,)


def draw_full(size: int, ss: int = 8) -> Image.Image:
    scale = size / 256 * ss
    canvas = Image.new("RGBA", (size * ss, size * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(canvas)
    p = lambda v: round(v * scale)
    w = lambda v: max(1, round(v * scale))

    def stroke_line(points: list[tuple[float, float]], color: str, width: float, round_caps: bool = False) -> None:
        pts = [(p(x), p(y)) for x, y in points]
        d.line(pts, fill=rgba(color), width=w(width), joint="curve")
        if round_caps:
            r = w(width) / 2
            for x, y in (pts[0], pts[-1]):
                d.ellipse((x - r, y - r, x + r, y + r), fill=rgba(color))

    # Obsidian enamel plate + hairline inset border
    d.rounded_rectangle((0, 0, p(256), p(256)), radius=p(44), fill=rgba(PLATE))
    d.rounded_rectangle(
        (p(11), p(11), p(245), p(245)), radius=p(35), outline=rgba(BORDER), width=w(2)
    )

    # Precision lens ring
    r_outer = p(82)
    d.ellipse(
        (p(128) - r_outer, p(128) - r_outer, p(128) + r_outer, p(128) + r_outer),
        outline=rgba(ACCENT),
        width=w(10),
    )
    r_inner = p(70)
    d.ellipse(
        (p(128) - r_inner, p(128) - r_inner, p(128) + r_inner, p(128) + r_inner),
        outline=rgba(ACCENT_DIM),
        width=w(1.5),
    )

    # Four calibration ticks
    for a, b in [
        ((128, 24), (128, 34)),
        ((128, 222), (128, 232)),
        ((24, 128), (34, 128)),
        ((222, 128), (232, 128)),
    ]:
        stroke_line([a, b], ACCENT, 7, round_caps=True)

    # MCU pins
    for a, b in [
        ((116, 84), (116, 100)),
        ((140, 84), (140, 100)),
        ((116, 156), (116, 172)),
        ((140, 156), (140, 172)),
        ((84, 116), (100, 116)),
        ((84, 140), (100, 140)),
        ((156, 116), (172, 116)),
        ((156, 140), (172, 140)),
    ]:
        stroke_line([a, b], ACCENT, 4, round_caps=True)

    # MCU package
    d.rounded_rectangle(
        (p(100), p(100), p(156), p(156)),
        radius=p(10),
        fill=rgba(DIE),
        outline=rgba(ACCENT),
        width=w(4),
    )

    # Live signal trace
    stroke_line(
        [(108, 128), (120, 128), (128, 112), (136, 144), (144, 128), (152, 128)],
        SIGNAL,
        4,
        round_caps=True,
    )
    return canvas.resize((size, size), Image.Resampling.BOX)


def draw_small(size: int = 16, ss: int = 16) -> Image.Image:
    """16px 专用简化字形：只保留透镜环与芯片核心，避免细节糊成一片。"""
    scale = size / 16 * ss
    canvas = Image.new("RGBA", (size * ss, size * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(canvas)
    p = lambda v: round(v * scale)
    w = lambda v: max(1, round(v * scale))

    d.rounded_rectangle((0, 0, p(16), p(16)), radius=p(3.5), fill=rgba(PLATE))
    r = p(5.4)
    d.ellipse((p(8) - r, p(8) - r, p(8) + r, p(8) + r), outline=rgba(ACCENT), width=w(1.5))
    d.rounded_rectangle((p(6), p(6), p(10), p(10)), radius=p(1), fill=rgba(SIGNAL))
    for x, y in [(8, 1.5), (8, 14.5), (1.5, 8), (14.5, 8)]:
        d.ellipse((p(x) - p(0.7), p(y) - p(0.7), p(x) + p(0.7), p(y) + p(0.7)), fill=rgba(ACCENT))
    return canvas.resize((size, size), Image.Resampling.BOX)


def write_ico(path: Path, images: list[tuple[int, Image.Image]]) -> None:
    """打包 PNG 压缩条目的 ICO（Windows Vista+ 原生支持，256px 也能无损存储）。"""
    header = struct.pack("<HHH", 0, 1, len(images))
    offset = 6 + 16 * len(images)
    entries = b""
    blobs = b""
    for size, image in images:
        buf = io.BytesIO()
        image.save(buf, format="PNG")
        data = buf.getvalue()
        dim = 0 if size == 256 else size
        entries += struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(data), offset)
        blobs += data
        offset += len(data)
    path.write_bytes(header + entries + blobs)


def main() -> None:
    sizes = [256, 128, 64, 48, 32, 16]
    images = [(size, draw_small(size) if size == 16 else draw_full(size)) for size in sizes]
    write_ico(ASSETS / "EmbedLens-icon.ico", images)
    images[0][1].save(ASSETS / "EmbedLens-icon-256.png")

    # Contact sheet for visual verification across real desktop sizes
    sheet = Image.new("RGBA", (520, 180), rgba("#e8eceb"))
    x = 24
    for size in [16, 32, 48, 64, 128]:
        img = dict(images)[size]
        sheet.paste(img, (x, 90 - size // 2), img)
        x += size + 28
    sheet.save(ASSETS / "EmbedLens-icon-preview.png")
    print("wrote:", ASSETS / "EmbedLens-icon.ico")


if __name__ == "__main__":
    main()
