#!/usr/bin/env python3
"""Checks the stone of erg's creature: that it has faces, cracks and sand, as bright as the light says, and doesn't flicker far away.

    python tools/erg_creature_look.py <exe> --api dx12|vk

Beside the head and from the deck back: how much the lit armour varies within a few pixels' surroundings, and how bright it is by
the lit sand. From 200 m: the same picture from a tenth of a pixel aside. What is the creature's is where -showBody paints it.
Run from the folder the example runs in.
"""

import math
import os
import subprocess
import sys
import tempfile

from vr_eye_compare import read_png

RIDE = ["-script", "circle", "-frames", "300", "-rideSteps", "6"]
# (from the sunny side)
VIEWS = (("beside the head", RIDE + ["-from", "16", "2", "14", "-look", "-125", "-12"]),
         ("from the deck back", RIDE + ["-look", "180", "-20"]))
AWAY = 200.0
STEP = 0.1 * 2.0 * AWAY * math.tan(math.radians(30.0)) / 720.0
AROUND = 12


def far(aside):
    return ["-script", "straight", "-frames", "600", "-rideSteps", "6", "-start", "0", "0", "90",
            "-eye", str(400.0 + aside), "60", "190", "-target", str(400.0 + aside), "4", "0"]


def linear(value):
    """The light in a pixel's channel (the output is 1 - exp(-1.15 light), sRGB)."""
    value /= 255.0
    shown = value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4
    return -math.log(1.0 - min(shown, 0.999)) / 1.15


LINEAR = [linear(v) for v in range(256)]


def loud(pixel):
    return pixel[0] > pixel[1] + 60 and pixel[2] > pixel[1] + 60


def part(values, of):
    return sorted(values)[int(of * (len(values) - 1))]


def check_near(name, image, mask):
    width, height, rows = image
    body = [[loud(p) for p in row] for row in mask[2]]
    light = [[LINEAR[p[1]] for p in row] for row in rows]
    # the armour's pixels with nothing but armour around them; sand's: not the deck's blue
    lit, sand = [], []
    for y in range(height // 3, height - AROUND, 5):
        for x in range(AROUND, width - AROUND, 5):
            if body[y][x]:
                if all(body[y + j][x + i] for j in (-AROUND, 0, AROUND) for i in (-AROUND, 0, AROUND)):
                    window = [light[y + j][x + i] for j in range(-AROUND, AROUND + 1, 4) for i in range(-AROUND, AROUND + 1, 4)]
                    lit.append((sum(window) / len(window), light[y][x] * len(window) / sum(window)))
            elif rows[y][x][0] > rows[y][x][2] + 20 and rows[y][x][0] > rows[y][x][1]:
                sand.append(light[y][x])
    if len(lit) < 500 or len(sand) < 500:
        print(f"{name}: only {len(lit)} places of the armour and {len(sand)} of the sand")
        return False
    # (the brighter half: in the sun)
    half = part([v for v, _ in lit], 0.5)
    lit = [(v, r) for v, r in lit if v >= half]
    varies = part([r for _, r in lit], 0.84) - part([r for _, r in lit], 0.16)
    # (a side may face the low sun, which the level sand hardly does)
    bright = part([v for v, _ in lit], 0.5) / part(sand, 0.75)
    print(f"{name}: the armour varies by {varies:.2f}, and is {bright:.2f} as bright as the sand")
    return varies >= 0.15 and 0.33 <= bright <= 1.6


def check_far(image, moved, mask):
    width, height, rows = image
    body = [[loud(p) for p in row] for row in mask[2]]
    changes = []
    for y in range(3, height - 3):
        for x in range(3, width - 3):
            if body[y][x] and all(body[y + j][x + i] for j in (-3, 0, 3) for i in (-3, 0, 3)):
                changes.append(max(abs(a - b) for a, b in zip(rows[y][x][:3], moved[2][y][x][:3])))
    if len(changes) < 2000:
        print(f"from {AWAY:.0f} m: only {len(changes)} pixels within the armour")
        return False
    # (the plates' edges, light against dark, are no smoother than four samples make them)
    most, hundredth = part(changes, 0.999), part(changes, 0.99)
    print(f"from {AWAY:.0f} m: a tenth of a pixel changes {len(changes)} pixels of the armour by {most} of 255 or less, but for one in a thousand; by {hundredth}, but for one in a hundred")
    return most <= 55 and hundredth <= 24


def main():
    if len(sys.argv) != 4 or sys.argv[2] != "--api":
        print(__doc__)
        return 2
    exe, api = sys.argv[1], sys.argv[3]
    cases = [case + extra for _, case in VIEWS for extra in ([], ["-showBody"])] + [far(0.0), far(STEP), far(0.0) + ["-showBody"]]
    with tempfile.TemporaryDirectory() as folder:
        images = [os.path.join(folder, f"{i}.png").replace("\\", "/") for i in range(len(cases))]
        outputs, codes = [], []
        # (four at a time)
        for first in range(0, len(cases), 4):
            runs = [subprocess.Popen([exe, f"-{api}", "-test", "-noSpray", "-testOutput", image] + case,
                                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
                    for image, case in list(zip(images, cases))[first:first + 4]]
            outputs += [run.communicate()[0] for run in runs]
            codes += [run.returncode for run in runs]
        if 77 in codes:
            print("Test SKIPPED")
            return 77
        if any(codes):
            print("\n".join(output[-2000:] for output, code in zip(outputs, codes) if code))
            print("Test FAILED: a run failed")
            return 1
        shown = [read_png(image) for image in images]
    passed = [check_near(VIEWS[i][0], shown[2 * i], shown[2 * i + 1]) for i in range(len(VIEWS))] + [check_far(*shown[-3:])]
    print("Test PASSED" if all(passed) else "Test FAILED")
    return 0 if all(passed) else 1


if __name__ == "__main__":
    sys.exit(main())
