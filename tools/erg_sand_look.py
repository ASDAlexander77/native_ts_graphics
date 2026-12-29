#!/usr/bin/env python3
"""Checks that erg's trail is seen: a dune before the creature came and after, from a still camera beside its path.

    python tools/erg_sand_look.py <exe> --api dx12|vk

Runs -test for one frame and for twenty seconds of a straight ride along +x, the camera at x = 100 looking across the
path, and asserts that the lower part of the image changed, where the trail is, and the sky didn't. Run from the folder the
example runs in.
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
    with tempfile.TemporaryDirectory() as folder:
        images = [os.path.join(folder, name).replace("\\", "/") for name in ("before.png", "after.png")]
        runs = [subprocess.Popen([exe, f"-{api}", "-test", "-frames", frames, "-testOutput", image, "-script", "straight",
                                  "-start", "0", "0", "90", "-eye", "100", "24", "40", "-target", "100", "14", "0"],
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
                for image, frames in zip(images, ("1", "1800"))]
        outputs = [run.communicate()[0] for run in runs]
        if any(run.returncode == 77 for run in runs):
            print("Test SKIPPED")
            return 77
        if any(run.returncode != 0 for run in runs):
            print("\n".join(output[-2000:] for output in outputs))
            print("Test FAILED: a run failed")
            return 1
        width, height, before = read_png(images[0])
        _, _, after = read_png(images[1])

    def changed(top, bottom, right):
        count = 0
        for y in range(top, bottom, 2):
            for x in range(0, right, 2):
                count += max(abs(a - b) for a, b in zip(before[y][x][:3], after[y][x][:3])) > 6
        return count / (((bottom - top + 1) // 2) * ((right + 1) // 2))

    # (the creature is still in the right half)
    trail = changed(height * 5 // 8, height * 7 // 8, width * 2 // 5)
    far = changed(0, height // 16, width)
    print(f"Changed: {100.0 * trail:.1f}% where the trail is, {100.0 * far:.1f}% of the top")
    if trail < 0.15 or far > 0.0:
        print("Test FAILED")
        return 1
    print("Test PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
