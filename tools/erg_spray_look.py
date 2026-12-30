#!/usr/bin/env python3
"""Checks that erg's spray is seen beside the creature at speed, and only there.

    python tools/erg_spray_look.py <exe> --api dx12|vk

Runs -test for twenty seconds of a straight ride along +x, with and without the spray (-noSpray), the camera on the ground
beside the creature's head, and asserts that some pixels differ, each towards the sand's colour, and none in the sky at the
top; and that a creature that hasn't left yet has none. Run from the folder the example runs in.
"""

import os
import subprocess
import sys
import tempfile

from vr_eye_compare import read_png


def main():
    if len(sys.argv) != 4 or sys.argv[2] != "--api":
        print(__doc__)
        return 2
    exe, api = sys.argv[1], sys.argv[3]
    kinds = [("ridden", "1800", []), ("ridden_plain", "1800", ["-noSpray"]), ("resting", "1", []), ("resting_plain", "1", ["-noSpray"])]
    with tempfile.TemporaryDirectory() as folder:
        images = [os.path.join(folder, f"{name}.png").replace("\\", "/") for name, _, _ in kinds]
        runs = []
        for image, (_, frames, extra) in zip(images, kinds):
            x = 175 if frames != "1" else -10
            runs.append(subprocess.Popen([exe, f"-{api}", "-test", "-frames", frames, "-testOutput", image, "-script", "straight",
                                          "-start", "0", "0", "90", "-dunes", "0", "-eye", str(x), "12", "36", "-target", str(x), "10", "0"] + extra,
                                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True))
        outputs = [run.communicate()[0] for run in runs]
        if any(run.returncode == 77 for run in runs):
            print("Test SKIPPED")
            return 77
        if any(run.returncode != 0 for run in runs):
            print("\n".join(output[-2000:] for output in outputs))
            print("Test FAILED: a run failed")
            return 1
        ridden, plain, resting, resting_plain = [read_png(image) for image in images]
    width, height, _ = ridden
    changed = top = astray = 0
    for y in range(height):
        for x in range(width):
            a, b = ridden[2][y][x], plain[2][y][x]
            if max(abs(a[c] - b[c]) for c in range(3)) <= 6:
                continue
            changed += 1
            top += y < height // 4
            # (sand: more red than blue, as it is in the light)
            astray += a[0] <= a[2]
    still = sum(resting[2][y] != resting_plain[2][y] for y in range(height))
    print(f"Spray: {changed} pixels, {top} in the top quarter, {astray} not sand's colour; at rest, {still} rows differ")
    if changed < width * height // 200 or top > 0 or astray > 0 or still > 0:
        print("Test FAILED")
        return 1
    print("Test PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
