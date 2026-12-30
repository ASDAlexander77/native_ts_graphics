#!/usr/bin/env python3
"""Checks that erg's trail is seen: a dune before the creature came and after, from a still camera beside its path.

    python tools/erg_sand_look.py <exe> --api dx12|vk

Runs -test for one frame and for forty seconds of a straight ride along +x, from two still cameras beside the path:
from 24 m up, the image must change where the trail is and not in the sky; from 0.2 m over the sand, the ridge must stand
against the sky, which shading alone can't do. Run from the folder the example runs in.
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
    # (frames, eye, target; the sand is level, 0 high)
    high = ["-eye", "100", "24", "40", "-target", "100", "14", "0"]
    low = ["-eye", "100", "0.22", "14", "-target", "100", "0.22", "0"]
    views = [("1", high), ("700", high), ("1", low), ("700", low)]
    with tempfile.TemporaryDirectory() as folder:
        images = [os.path.join(folder, f"{i}.png").replace("\\", "/") for i in range(len(views))]
        runs = [subprocess.Popen([exe, f"-{api}", "-test", "-frames", frames, "-testOutput", image, "-script", "straight",
                                  "-start", "0", "0", "90", "-dunes", "0", "-rideSteps", "6"] + view,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
                for image, (frames, view) in zip(images, views)]
        outputs = [run.communicate()[0] for run in runs]
        if any(run.returncode == 77 for run in runs):
            print("Test SKIPPED")
            return 77
        if any(run.returncode != 0 for run in runs):
            print("\n".join(output[-2000:] for output in outputs))
            print("Test FAILED: a run failed")
            return 1
        width, height, before = read_png(images[0])
        after, low_before, low_after = [read_png(image)[2] for image in images[1:]]

    def differs(a, b):
        return max(abs(p - q) for p, q in zip(a[:3], b[:3])) > 6

    def changed(top, bottom, right):
        count = sum(differs(before[y][x], after[y][x]) for y in range(top, bottom, 2) for x in range(0, right, 2))
        return count / (((bottom - top + 1) // 2) * ((right + 1) // 2))

    # (the creature is still in the right half)
    trail = changed(height * 5 // 8, height * 7 // 8, width * 2 // 5)
    far = changed(0, height // 16, width)
    # how far the ridge stands over the eye's level, a column on average
    columns = range(width // 2, width * 3 // 5)
    over = sum(differs(low_before[y][x], low_after[y][x]) for y in range(height // 4, height // 2) for x in columns) / len(columns)
    print(f"Changed: {100.0 * trail:.1f}% where the trail is, {100.0 * far:.1f}% of the top; the ridge stands {over:.0f} pixels high")
    if trail < 0.15 or far > 0.0 or over < height // 40:
        print("Test FAILED")
        return 1
    print("Test PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
