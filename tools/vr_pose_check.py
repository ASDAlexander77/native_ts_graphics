#!/usr/bin/env python3
"""Checks golden_line_nri_vr's seat in VR: the view carried by the coach without its roll.

    python tools/vr_pose_check.py <exe> [-- <args for the run>]

Runs the example (its args should include -vrPoseDump, which prints one line a frame:
`POSE <frame> <the coach's 3 x 4 matrix by rows, 12 floats> <head centre 3> <right 3> <up 3> <forward 3>`,
true world metres) and asserts, over every frame:
- the head's centre, in the coach's roll-free frame (origin and z axis the coach's, x level, y = z x x), stays
  where it was within 1 mm (the seat moves with the coach, the anchor never drifts or sways);
- the view's right vector lies in that frame's floor, |right . y| < 1e-4 (the coach's roll is not applied: the
  head is unturned), and its forward, in that frame, stays put within 1e-4 (the anchor doesn't turn by itself);
- the coach travels more than 10 m (the train ran).
A run that skips (exit 77) makes this exit 77. Run from the folder the example runs in (its bin/).
"""

import math
import subprocess
import sys


def normalize(v):
    length = math.sqrt(sum(c * c for c in v))
    return [c / length for c in v]


def cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def dot(a, b):
    return sum(a[k] * b[k] for k in range(3))


def roll_free_local(matrix, point, direction=None):
    """point (and direction) in the coach's roll-free frame: origin and z its own, x level (on its x's side),
    y = z x x; and that frame's y."""
    origin = [matrix[3], matrix[7], matrix[11]]
    z = normalize([matrix[2], matrix[6], matrix[10]])
    x = normalize(cross([0.0, 1.0, 0.0], z))
    if dot(x, [matrix[0], matrix[4], matrix[8]]) < 0.0:
        x = [-c for c in x]
    y = cross(z, x)
    d = [point[k] - origin[k] for k in range(3)]
    local_direction = None if direction is None else [dot(direction, x), dot(direction, y), dot(direction, z)]
    return [dot(d, x), dot(d, y), dot(d, z)], origin, local_direction, y


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    exe = sys.argv[1]
    args = sys.argv[2:]
    if args and args[0] == "--":
        args = args[1:]
    result = subprocess.run([exe] + args, capture_output=True, text=True)
    if result.returncode == 77:
        print("Test SKIPPED")
        return 77
    frames = []
    for line in result.stdout.splitlines():
        if line.startswith("POSE "):
            values = [float(v) for v in line.split()[1:]]
            frames.append(values)
    if result.returncode != 0 or len(frames) < 2:
        sys.stdout.write(result.stdout[-4000:])
        sys.stdout.write(result.stderr[-4000:])
        print(f"Test FAILED: exit {result.returncode}, {len(frames)} POSE lines")
        return 1
    first = None
    worst_drift = 0.0
    worst_roll = 0.0
    worst_turn = 0.0
    first_forward = None
    start = end = None
    for values in frames:
        matrix = values[1:13]
        centre = values[13:16]
        right = values[16:19]
        forward = values[22:25]
        local, origin, local_forward, y = roll_free_local(matrix, centre, forward)
        if first is None:
            first = local
            first_forward = local_forward
            start = origin
        end = origin
        worst_drift = max(worst_drift, math.sqrt(sum((local[k] - first[k]) ** 2 for k in range(3))))
        worst_roll = max(worst_roll, abs(dot(right, y)))
        worst_turn = max(worst_turn, max(abs(local_forward[k] - first_forward[k]) for k in range(3)))
    travelled = math.sqrt(sum((end[k] - start[k]) ** 2 for k in range(3)))
    print(f"{len(frames)} frames: the head's drift in the coach {worst_drift * 1000:.3f} mm, the view's roll "
          f"{worst_roll:.2e}, its turn {worst_turn:.2e}, the coach travelled {travelled:.1f} m")
    failed = worst_drift > 1e-3 or worst_roll > 1e-4 or worst_turn > 1e-4 or travelled <= 10.0
    print("Test FAILED" if failed else "Test PASSED")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
