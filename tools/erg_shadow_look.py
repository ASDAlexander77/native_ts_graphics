#!/usr/bin/env python3
"""Checks the shadows in erg's picture: the dunes' where their heights say, and the deck's as dark in every frame of a turn.

    python tools/erg_shadow_look.py <exe> --api dx12|vk

The dunes: still cameras 45 and 125 m up, far from the ride. Places which face the sun, and which this script's own walk over the
dunes finds behind a crest, must be darker than those which it finds in the light, near and far.
The deck: from the deck, in a turn, the darkest of the shadows on its floor in frames 0.1 s apart.
Run from the folder the example runs in.
"""

import math
import os
import subprocess
import sys
import tempfile

from vr_eye_compare import read_png

# towards the sun: erg.ts's 11 degrees up, 233 to the right of -z
UP, HEADING = math.radians(11.0), math.radians(233.0)
SUN = (math.cos(UP) * math.sin(HEADING), math.sin(UP), -math.cos(UP) * math.cos(HEADING))
# (its place, what it looks at) and the distances (the larger of along x and along z) looked at there: the first layer of the
# shadows is read to 120 m, the second to 490, the third beyond
VIEWS = (((1290.0, 72.0, 1000.0), (1290.0, -58.0, 700.0), ((35.0, 100.0),)),
         ((1400.0, 131.0, 1000.0), (1400.0, 46.0, 700.0), ((130.0, 400.0), (500.0, 680.0))))
FRAMES = range(1800, 1840, 7)


def cell(x, z, channel):
    """erg_dunes.ts's noise at a corner, 0 to 1."""
    mask = 0xFFFFFFFF
    h = ((x & mask) * 0x1B873593 ^ (z & mask) * 0x19D699A5 ^ channel * 0x27220A95) & mask
    h = (h ^ h >> 16) * 0x45D9F3B & mask
    h = (h ^ h >> 15) * 0x2F0B4C47 & mask
    return ((h ^ h >> 16) & 0xFFFFFF) / 16777215.0


def noise(x, z, channel):
    i, j = math.floor(x), math.floor(z)
    u, v = x - i, z - j
    a, b = (t * t * t * (t * (t * 6.0 - 15.0) + 10.0) for t in (u, v))
    near = cell(i, j, channel) * (1.0 - a) + cell(i + 1, j, channel) * a
    far = cell(i, j + 1, channel) * (1.0 - a) + cell(i + 1, j + 1, channel) * a
    return 2.0 * (near * (1.0 - b) + far * b) - 1.0


def ridges(u, v, wave, crest, varies, winds, along, channel):
    """One set of dunes (erg_dunes.ts)."""
    p = u + winds * noise(u / (2.0 * wave), v / along, channel)
    number = math.floor(p / wave)
    t = p - wave * number
    high = crest + varies * noise(0.73 * number + 0.5, 1.1 * v / along, channel + 1)
    slip = 0.92 * high
    face, foot = slip / 0.43, 0.13 * wave
    rise = wave - face - foot
    if t < rise:
        w = t / rise
        return high * w * w * (0.8 * (3.0 - 2.0 * w) + 0.2)
    if t < rise + face:
        return high - 0.43 * (t - rise)
    w = 1.0 - (t - rise - face) / foot
    return (high - slip) * w * w


def dune(x, z):
    """The ground's height (erg_dunes.ts)."""
    a = ridges(x, z, 460.0, 48.0, 20.0, 110.0, 330.0, 1)
    b = ridges(x * 0.540302306 + z * 0.841470985, z * 0.540302306 - x * 0.841470985, 380.0, 36.0, 18.0, 85.0, 300.0, 4)
    near = max(0.0, 1.0 - abs(a - b) / 14.0)
    return max(a, b) + 0.25 * 14.0 * near * near + 3.0 * noise(x / 1500.0, z / 1500.0, 3)


def linear(value):
    """The light in a pixel's channel (the output is 1 - exp(-1.15 light), sRGB)."""
    value /= 255.0
    shown = value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4
    return -math.log(1.0 - min(shown, 0.999)) / 1.15


def median(values):
    return sorted(values)[len(values) // 2]


def clearance(place, towards, reach):
    """How far over the ground the way from a place stays, at the least, but for its first metres."""
    least, step = 1e9, 6.0
    while step < reach:
        x, y, z = (place[i] + step * towards[i] for i in range(3))
        least = min(least, y - dune(x, z))
        step += 3.0
    return least


def check_dunes(image, eye, target, bands):
    width, height, rows = image
    ahead = [t - e for t, e in zip(target, eye)]
    length = math.hypot(*ahead)
    ahead = [a / length for a in ahead]
    # (the camera looks along -z: across is +x)
    top = (0.0, -ahead[2], ahead[1])
    tall = math.tan(math.radians(30.0))
    passed = True
    for near, far in bands:
        dark, lit = [], []
        for a in range(-32, 33):
            for b in range(12):
                away = near + (far - near) * (b + 0.5) / 12.0
                x, z = eye[0] + away * a / 34.0, eye[2] - away
                y = dune(x, z)
                offset = (x - eye[0], y - eye[1], z - eye[2])
                depth = sum(o * f for o, f in zip(offset, ahead))
                px = int(width / 2 * (1.0 + offset[0] / depth / (tall * width / height)))
                py = int(height / 2 * (1.0 - sum(o * t for o, t in zip(offset, top)) / depth / tall))
                if depth <= 0.0 or not (1 <= px < width - 1 and 1 <= py < height - 1):
                    continue
                slope = (dune(x - 0.5, z) - dune(x + 0.5, z), 1.0, dune(x, z - 0.5) - dune(x, z + 0.5))
                facing = sum(n * s for n, s in zip(slope, SUN)) / math.hypot(*slope)
                distance = math.hypot(*offset)
                if not 0.1 < facing < 0.3 or clearance((x, y, z), [-o / distance for o in offset], distance) < 0.5:
                    continue
                free = clearance((x, y, z), SUN, 390.0)
                if -0.5 < free < 0.5:
                    # (near a shadow's edge; or a gentle slope close by, which only grazes the way)
                    continue
                light = median([linear(rows[py + j][px + i][1]) for j in (-1, 0, 1) for i in (-1, 0, 1)])
                (dark if free < 0.0 else lit).append(light)
        ratio = median(dark) / median(lit) if len(dark) >= 5 and len(lit) >= 5 else 9.0
        # (whatever is darker than half way between the two is taken for dark)
        middle = (median(dark) + median(lit)) / 2.0 if ratio < 9.0 else 0.0
        wrong = sum(v > middle for v in dark) + sum(v < middle for v in lit)
        print(f"Dunes, {near:.0f} to {far:.0f} m: {len(dark)} places in the shadow, {ratio:.2f} as bright as the {len(lit)} in the sun; {wrong} the wrong way")
        passed = passed and ratio < 0.65 and wrong <= (len(dark) + len(lit)) // 10
    return passed


def check_deck(images):
    depths = []
    for width, height, rows in images:
        for y in (height * 11 // 12, height * 15 // 16):
            # (the floor, in from its edges)
            row = [linear(rows[y][x][1]) for x in range(width * 3 // 8, width * 5 // 8)]
            depths.append(min(row) / median(sorted(row)[len(row) // 2:]))
    print("Deck: the darkest of its floor, by the lit: " + " ".join(f"{d:.2f}" for d in depths))
    return max(depths) - min(depths) < 0.05


def main():
    if len(sys.argv) != 4 or sys.argv[2] != "--api":
        print(__doc__)
        return 2
    exe, api = sys.argv[1], sys.argv[3]
    with tempfile.TemporaryDirectory() as folder:
        cases = [["-frames", "60", "-script", "straight", "-eye", *map(str, eye), "-target", *map(str, target)] for eye, target, _ in VIEWS]
        cases += [["-frames", str(frame), "-script", "circle", "-fov", "110"] for frame in FRAMES]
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
    passed = [check_dunes(image, *view) for image, view in zip(shown, VIEWS)] + [check_deck(shown[len(VIEWS):])]
    print("Test PASSED" if all(passed) else "Test FAILED")
    return 0 if all(passed) else 1


if __name__ == "__main__":
    sys.exit(main())
