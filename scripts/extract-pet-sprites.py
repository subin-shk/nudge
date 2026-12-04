"""
Cut the desktop-pet sprites out of the reference sheet.

    pip install rembg onnxruntime pillow
    python scripts/extract-pet-sprites.py

Reads docs/pet-reference/sheet.png and writes transparent, trimmed PNGs to
src/renderer/src/features/pet/sprites/. Each pose is:
  1. cropped from the sheet (boxes below, in sheet pixels),
  2. cleaned: decorative marks next to the character (excitement dashes, Zzz)
     are painted over with the surrounding background, because the renderer
     draws its own animated versions,
  3. upscaled 3x (the poses are ~150 px tall in the sheet; matting a larger
     image gives smoother fur edges),
  4. background-removed with rembg, then trimmed to the character.

Feet sit on the bottom edge of every output, so the renderer can anchor all
poses at the same point and swap between them without a jump.
"""

from pathlib import Path

import numpy as np
from PIL import Image
from rembg import new_session, remove
from scipy.ndimage import binary_fill_holes

ROOT = Path(__file__).resolve().parent.parent
SHEET = ROOT / "docs" / "pet-reference" / "sheet.png"
OUT = ROOT / "src" / "renderer" / "src" / "features" / "pet" / "sprites"

# name: (crop box, [rectangles to paint out, in sheet coordinates])
POSES = {
    "mochi-sit": ((42, 100, 384, 442), [(320, 170, 374, 228)]),
    "mochi-blink": ((1025, 122, 1147, 282), []),
    "mochi-walk": ((1183, 126, 1332, 282), []),
    "mochi-happy": ((1366, 118, 1486, 282), [(1474, 116, 1512, 168)]),
    "mochi-sleep": ((1018, 408, 1164, 504), [(1105, 378, 1160, 414)]),
    "mochi-stretch": ((1368, 362, 1502, 508), []),
    "mochi-hold": ((72, 686, 232, 868), []),
    "mochi-release": ((562, 686, 714, 868), [(702, 686, 744, 738)]),
    "pip": ((388, 110, 650, 424), [(563, 108, 617, 162)]),
    "bobo": ((698, 128, 918, 424), [(910, 172, 952, 238)]),
}

#: Poses where the default matting model eats into white fur.
MODEL_OVERRIDES = {"mochi-walk": "u2net"}

UPSCALE = 3
#: Alpha below this is dropped: kills the faint drop shadow rembg sometimes keeps.
ALPHA_FLOOR = 24


def paint_out(image: Image.Image, box: tuple[int, int, int, int]) -> None:
    """Fill `box` by blending, row by row, between the columns either side of it."""
    pixels = image.load()
    x0, y0, x1, y1 = box
    for y in range(y0, y1):
        left, right = pixels[x0 - 1, y], pixels[x1, y]
        for x in range(x0, x1):
            t = (x - x0 + 1) / (x1 - x0 + 1)
            pixels[x, y] = tuple(round(left[i] + (right[i] - left[i]) * t) for i in range(3))


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    sessions = {}
    for name, (box, cleanups) in POSES.items():
        model = MODEL_OVERRIDES.get(name, "isnet-general-use")
        session = sessions.setdefault(model, new_session(model))
        sheet = Image.open(SHEET).convert("RGB")
        for cleanup in cleanups:
            paint_out(sheet, cleanup)
        crop = sheet.crop(box)
        crop = crop.resize((crop.width * UPSCALE, crop.height * UPSCALE), Image.LANCZOS)
        cut = remove(crop, session=session).convert("RGBA")

        alpha = np.array(cut.getchannel("A"))
        alpha[alpha < ALPHA_FLOOR] = 0
        # The matting model sometimes makes white fur inside the silhouette
        # (a chest, a belly) semi-transparent. Nothing *inside* these
        # characters is meant to show the desktop through it.
        solid = alpha >= 128
        alpha[binary_fill_holes(solid) & ~solid] = 255
        alpha = Image.fromarray(alpha)
        cut.putalpha(alpha)
        bounds = alpha.getbbox()
        if bounds:
            cut = cut.crop(bounds)
        cut.save(OUT / f"{name}.png", optimize=True)
        print(f"{name}: {cut.width}x{cut.height}")


if __name__ == "__main__":
    main()
