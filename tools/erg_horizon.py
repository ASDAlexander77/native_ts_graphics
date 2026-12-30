#!/usr/bin/env python3
"""Checks that erg's horizon isn't a line: distant dunes stand against the sky.

    python tools/erg_horizon.py <exe> --api dx12|vk

Runs -test for a frame from two places 12 m over the ground, looking the same way: the sky is the same in both images, so the
skyline of a column is its first row that differs. Run from the folder the example runs in.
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
        images = [os.path.join(folder, f"{i}.png").replace("\\", "/") for i in range(2)]
        runs = [subprocess.Popen([exe, f"-{api}", "-test", "-frames", "1", "-testOutput", image, "-noSpray", "-eye", str(x), "14", "-300",
                                  "-target", str(x + 100), "14", "-370"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
                for image, x in zip(images, (0, 97))]
        outputs = [run.communicate()[0] for run in runs]
        if any(run.returncode == 77 for run in runs):
            print("Test SKIPPED")
            return 77
        if any(run.returncode != 0 for run in runs):
            print("\n".join(output[-2000:] for output in outputs))
            print("Test FAILED: a run failed")
            return 1
        (width, height, first), (_, _, second) = [read_png(image) for image in images]
    rows = []
    for x in range(0, width, 4):
        rows.append(next((y for y in range(height) if first[y][x][:3] != second[y][x][:3]), height))
    rows.sort()
    varies = rows[len(rows) * 19 // 20] - rows[len(rows) // 20]
    # (1 pixel with the dunes as high as they are near the camera)
    print(f"Horizon: from row {rows[0]} to {rows[-1]} of {height}, {varies} pixels between most columns")
    if varies < LEAST or rows[-1] > height * 3 // 5:
        print("Test FAILED")
        return 1
    print("Test PASSED")
    return 0


LEAST = 5

if __name__ == "__main__":
    sys.exit(main())
