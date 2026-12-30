#!/usr/bin/env python3
"""Checks the dust that hangs behind erg's creature.

    python tools/erg_dust_look.py <exe> --api dx12|vk

Runs -test for some 40 s of a straight ride along +x, with and without the dust (-noDust). From above, beside the trail: it widens
with the distance behind the head. From beside, low: it has no hard edge where it meets the ground, and with the sun behind it
is brighter than with the sun beside it.
Run from the folder the example runs in.
"""

import math
import os
import subprocess
import sys
import tempfile

from erg_creature_look import LINEAR, part
from vr_eye_compare import read_png

RIDE = ["-script", "straight", "-frames", "600", "-rideSteps", "6", "-start", "0", "0", "90", "-dunes", "0", "-noSpray"]
# the head's front by then, along x
FRONT = 506.0
HIGH = (394.0, 80.0, 180.0)
# (without the creature's shadow, whose edge is seen on the dust)
LOW = ["-eye", "394", "16", "70", "-target", "379", "13", "0", "-noShadow"]
VIEWS = (RIDE + ["-eye"] + [str(v) for v in HIGH] + ["-target", str(HIGH[0]), "0", "0", "-sun", "12", "0", "-noShadow"],
         RIDE + LOW + ["-sun", "12", "0"], RIDE + LOW + ["-sun", "12", "90"])
# the dust's middle height over the ground, about
LEVEL = 6.0


def changed(a, b):
    return max(abs(a[c] - b[c]) for c in range(3))


def widths(dusty, plain):
    """Half of the way from the dust's one edge to its other, a place behind the head after another."""
    width, height, _ = dusty
    down = math.atan2(HIGH[1], HIGH[2])
    half = math.tan(math.radians(30.0))
    sums = {}
    for y in range(height // 8, height, 2):
        up = (1.0 - 2.0 * (y + 0.5) / height) * half
        fall = math.sin(down) - up * math.cos(down)
        if fall <= 0.02:
            continue
        t = (HIGH[1] - LEVEL) / fall
        z = HIGH[2] - t * (math.cos(down) + up * math.sin(down))
        if abs(z) > 60.0:
            continue
        for x in range(0, width, 2):
            at = HIGH[0] + t * (2.0 * (x + 0.5) / width - 1.0) * half * width / height
            d = changed(dusty[2][y][x], plain[2][y][x])
            if d > 2:
                # (a pixel stands for t^2 / fall of the ground)
                sums.setdefault(int((FRONT - at) // 40.0), []).append((z, d * t * t))
    # (between its edges, not from the trail: a puff higher or lower than LEVEL seems nearer or further, on both sides alike)
    wide = {}
    for k, seen in sums.items():
        seen.sort()
        most, so_far, edges = sum(s for _, s in seen), 0.0, []
        for z, s in seen:
            so_far += s
            if len(edges) < 1 and so_far >= 0.02 * most or len(edges) == 1 and so_far >= 0.98 * most:
                edges.append(z)
        wide[k] = (edges[-1] - edges[0]) / 2.0
    return wide


def main():
    if len(sys.argv) != 4 or sys.argv[2] != "--api":
        print(__doc__)
        return 2
    exe, api = sys.argv[1], sys.argv[3]
    cases = [view + extra for view in VIEWS for extra in ([], ["-noDust"])]
    with tempfile.TemporaryDirectory() as folder:
        images = [os.path.join(folder, f"{i}.png").replace("\\", "/") for i in range(len(cases))]
        outputs, codes = [], []
        # (three at a time)
        for first in range(0, len(cases), 3):
            runs = [subprocess.Popen([exe, f"-{api}", "-test", "-testOutput", image] + case,
                                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
                    for image, case in list(zip(images, cases))[first:first + 3]]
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
    wide = widths(shown[0], shown[1])
    print("Half of the dust's width: " + ", ".join(f"{40 * k} m behind {w:.1f} m" for k, w in sorted(wide.items())))
    # (the nearest is as far from the middle as the body is wide)
    widens = all(k in wide for k in range(5)) and wide[0] < wide[1] < wide[2] and wide[4] >= 1.3 * wide[0]
    # what the dust adds to the light, and its steps from a pixel to the next where there is none without it
    adds, steps = [], []
    for dusty, plain in ((shown[2], shown[3]), (shown[4], shown[5])):
        width, height, rows = dusty
        more = [LINEAR[rows[y][x][1]] - LINEAR[plain[2][y][x][1]] for y in range(height // 8, height, 3) for x in range(0, width, 3)
                if changed(rows[y][x], plain[2][y][x]) > 4]
        adds.append((len(more), sum(more) / max(len(more), 1)))
        for y in range(height // 8, height - 1):
            for x in range(0, width, 2):
                a, b, c, d = rows[y][x], rows[y + 1][x], plain[2][y][x], plain[2][y + 1][x]
                if changed(c, d) <= 3:
                    steps.append(max(abs((a[i] - c[i]) - (b[i] - d[i])) for i in range(3)))
    edge = part(steps, 0.9999)
    print(f"The dust adds {adds[0][1]:.3f} to {adds[0][0]} places with the sun behind it, {adds[1][1]:.3f} to {adds[1][0]} beside it; "
          f"its steps are {edge} of 255 or less, but for one in ten thousand")
    # (its soft rim, bright against the shade, makes some 11; a puff cut by the ground over 100)
    passed = widens and adds[0][0] > 3000 and adds[1][0] > 3000 and adds[0][1] >= adds[1][1] + 0.02 and edge <= 20
    print("Test PASSED" if passed else "Test FAILED")
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
