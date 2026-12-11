"""Render the plugin tile as a 180x180 PNG (the market wants a raster icon).

The source is `icon.svg`; this script redraws the same geometry with Pillow at
4x and downsamples, because there is no SVG rasteriser in this environment and
the market rejects vectors. Run it only when icon.svg changes.

    python scripts/make_icon.py
"""
from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "icon-180.png"
SIZE = 180
SCALE = 4
VB = 64  # the SVG viewBox edge

STOP_A = (0x5B, 0x8C, 0xFF)
STOP_B = (0x8B, 0x5C, 0xF6)
WHITE = (255, 255, 255)


def s(value: float) -> float:
    """Map a viewBox coordinate to supersampled pixels."""
    return value * SCALE * SIZE / VB


def main() -> int:
    edge = SIZE * SCALE
    # Diagonal gradient: project each pixel onto the (0,0)->(1,1) axis.
    gradient = Image.new("RGB", (edge, edge))
    pixels = gradient.load()
    for y in range(edge):
        for x in range(edge):
            t = (x + y) / (2 * (edge - 1))
            pixels[x, y] = tuple(
                round(a + (b - a) * t) for a, b in zip(STOP_A, STOP_B)
            )

    mask = Image.new("L", (edge, edge), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [s(4), s(4), s(60), s(60)], radius=s(14), fill=255
    )

    canvas = Image.new("RGBA", (edge, edge), (0, 0, 0, 0))
    canvas.paste(gradient, (0, 0), mask)

    overlay = Image.new("RGBA", (edge, edge), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    draw.polygon(
        [(s(25), s(20.5)), (s(44.5), s(32)), (s(25), s(43.5))],
        fill=WHITE + (round(0.95 * 255),),
    )
    for left in (13, 42):
        draw.rounded_rectangle(
            [s(left), s(30.6), s(left + 9), s(30.6 + 2.8)],
            radius=s(1.4),
            fill=WHITE + (round(0.72 * 255),),
        )
    canvas = Image.alpha_composite(canvas, overlay)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    canvas.resize((SIZE, SIZE), Image.LANCZOS).save(OUT, "PNG", optimize=True)
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
