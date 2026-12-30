#!/usr/bin/env python3
"""Checks that erg's creature throws a shadow, as long as the sun says, on the side away from it.

    python tools/erg_light_look.py <exe> --api dx12|vk

Runs -test for some seconds of a straight ride along +x, the sun 12 degrees up abeam, with and without the creature's shadow
(-noShadow), from the lee side; and with the sun low, over ground further from it than the shadow map reaches, which must stay as it is.
In that view a dune's dark side must be dark, and the sky without bands.
Run from the folder the example runs in.
"""

import math
import os
import subprocess
import sys
import tempfile

from vr_eye_compare import read_png

SUN_UP = 12.0
# the camera over the ground, which is level, how far it is from the creature's middle, and how far down it looks
HEIGHT = 40.0
ASIDE = 110.0
DOWN = math.atan(18.0 / ASIDE)
# the back over the sand, and half of its width (erg_ride.ts)
BACK_HEIGHT = 4.0
HALF_WIDTH = 10.0
# how far the plates stand off its outline
PLATES = 0.5


def main():
    if len(sys.argv) != 4 or sys.argv[2] != "--api":
        print(__doc__)
        return 2
    exe, api = sys.argv[1], sys.argv[3]
    with tempfile.TemporaryDirectory() as folder:
        images = [os.path.join(folder, f"{i}.png").replace("\\", "/") for i in range(3)]
        # (the sun is to the south, +z)
        view = ["-sun", str(SUN_UP), "180", "-eye", "70", str(HEIGHT), str(-ASIDE), "-target", "70", str(HEIGHT - 18.0), "0", "-dunes", "0"]
        far = ["-eye", "560", "40", "60", "-target", "500", "28", "-40"]
        runs = [subprocess.Popen([exe, f"-{api}", "-test", "-frames", "1200", "-testOutput", image, "-script", "straight", "-noSpray",
                                  "-start", "0", "0", "90"] + extra,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
                for image, extra in zip(images, (view, view + ["-noShadow"], far))]
        outputs = [run.communicate()[0] for run in runs]
        if any(run.returncode == 77 for run in runs):
            print("Test SKIPPED")
            return 77
        if any(run.returncode != 0 for run in runs):
            print("\n".join(output[-2000:] for output in outputs))
            print("Test FAILED: a run failed")
            return 1
        (width, height, shadowed), (_, _, plain), (_, _, far) = [read_png(image) for image in images]
    # (over its round back: erg_shapes.ts's across())
    slope = math.tan(math.radians(SUN_UP))
    expected = max(HALF_WIDTH * (u / 100.0 - 1.0) + (BACK_HEIGHT * (1.0 - (u / 100.0) ** 2.4) + PLATES) / slope for u in range(100))

    def aside(y):
        """How far from the creature's middle the ground in a row is, on the column in the middle."""
        up = (1.0 - 2.0 * (y + 0.5) / height) * math.tan(math.radians(30.0))
        down = DOWN - math.atan(up)
        return ASIDE - HEIGHT / math.tan(down) if down > 0.0 else -1e9

    widths = []
    brighter = sum(sum(a[:3]) > sum(b[:3]) + 6 for p, q in zip(shadowed, plain) for a, b in zip(p, q))
    astray = 0
    # (behind the deck, whose shadow is longer)
    for x in range(width * 9 // 20, width * 7 // 10, 8):
        dark = [y for y in range(height) if sum(shadowed[y][x][:3]) < 0.8 * sum(plain[y][x][:3])]
        # (the deck's on the back are the creature's own; nothing is in the dark between its shadow and the camera)
        beside = [y for y in dark if 5.0 < aside(y) < 1.5 * expected + 8.0]
        astray += sum(aside(y) < -30.0 or aside(y) >= 1.5 * expected + 8.0 for y in dark)
        # (the side, which the sun never reaches, hides where the shadow begins)
        widths.append(aside(max(beside)) - HALF_WIDTH if beside else 0.0)

    def light(top, bottom):
        """The brightness of some rows of the second view, left of the creature: sand in the sun."""
        return sum(sum(far[y][x][:3]) for y in range(top, bottom) for x in range(width // 3, width * 2 // 3)) / (bottom - top)

    # (the ripples are deeper near the camera, but no more than half as bright all over)
    beyond = light(height * 3 // 4, height) / light(height * 5 // 12, height // 2)
    # the dune on the left, in light (the output is 1 - exp(-1.15 light), sRGB), and the lit sand beside it
    def linear(value):
        value /= 255.0
        shown = value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4
        return -math.log(1.0 - min(shown, 0.999)) / 1.15

    around = [linear(far[y][x][1]) for y in range(height // 2, height * 2 // 3, 2) for x in range(0, width // 2, 2)]
    around.sort()
    contrast = around[len(around) * 9 // 10] / around[len(around) // 50]
    # the longest run of the same colour down a column of the sky (16 without the dither)
    band = 0
    for x in range(0, width // 3, 7):
        run = 1
        for y in range(1, height // 4):
            run = run + 1 if far[y][x][:3] == far[y - 1][x][:3] else 1
            band = max(band, run)
    widths.sort()
    middle = widths[len(widths) // 2]
    print(f"Shadow: {middle:.1f} m wide, {expected:.1f} expected; {brighter} pixels brighter, {astray} dark elsewhere, the sand further off {beyond:.2f} as bright near the camera; "
          f"the light {contrast:.1f} times the dark, {band} pixels the same in the sky")
    if abs(middle - expected) > expected / 4 or brighter > 0 or astray > 0 or beyond < 0.7 or contrast < 3.0 or band > 12:
        print("Test FAILED")
        return 1
    print("Test PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
