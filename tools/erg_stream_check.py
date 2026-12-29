#!/usr/bin/env python3
"""Checks the ground erg builds while riding: after a ride, the same image as with all of it built afresh.

    python tools/erg_stream_check.py <exe> --api dx12|vk --frames <n> -- <args for both runs>

Runs -test for n frames twice, the second with -refill (every tile of the ground built again for the last frame), and
asserts that both pass and that their images are the same, byte for byte. Run from the folder the example runs in.
"""

import os
import subprocess
import sys
import tempfile


def main():
    if "--" not in sys.argv or sys.argv[2] != "--api" or sys.argv[4] != "--frames":
        print(__doc__)
        return 2
    exe, api, frames = sys.argv[1], sys.argv[3], sys.argv[5]
    args = sys.argv[sys.argv.index("--") + 1:]
    with tempfile.TemporaryDirectory() as folder:
        images = [os.path.join(folder, name).replace("\\", "/") for name in ("ridden.png", "afresh.png")]
        runs = [subprocess.Popen([exe, f"-{api}", "-test", "-frames", frames, "-testOutput", image] + extra + args,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
                for image, extra in zip(images, ([], ["-refill"]))]
        outputs = [run.communicate()[0] for run in runs]
        if any(run.returncode == 77 for run in runs):
            print("Test SKIPPED")
            return 77
        ridden = [line for line in outputs[0].splitlines() if line.startswith("Ground:")]
        print("\n".join(ridden))
        if any(run.returncode != 0 for run in runs) or not all(os.path.exists(image) for image in images):
            print("\n".join(output[-2000:] for output in outputs))
            print("Test FAILED: a run failed")
            return 1
        with open(images[0], "rb") as a, open(images[1], "rb") as b:
            same = a.read() == b.read()
        # (the ride must have built tiles after its first frame's 192)
        built = int(ridden[0].split(" tiles built")[0].split()[-1]) if ridden and " tiles built" in ridden[0] else 0
        if not same or built <= 192:
            print(f"Test FAILED: {built} tiles built, the images {'are the same' if same else 'differ'}")
            return 1
    print("Test PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
