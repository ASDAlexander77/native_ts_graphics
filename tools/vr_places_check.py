#!/usr/bin/env python3
"""Checks golden_line_nri_vr's places in VR: the window seat (0), the driver's cab (1), the lineside (2).

    python tools/vr_places_check.py <exe> --expect <place>[,<place>...] [--turns <degrees>[,...]] [--jumps <n>]
        [--held <first>,<last>] [--standing] [--sent <metres>] -- <args for the run>

Runs the example (its args should include -vrPoseDump, which prints one line a frame:
`POSE <frame> <vehicle's 3 x 4 matrix by rows, 12 floats> <head centre 3> <right 3> <up 3> <forward 3> <place> <fade>`,
true world metres; the vehicle is the place's: the coach, the engine, and the coach again at the lineside) and
asserts:
- the places seen, in order, are exactly --expect;
- within one place the head stays put within 1 mm: in the vehicle's roll-free frame (vr_pose_check.py's) in the
  seat and the cab, in the world at the lineside, where a move of over 1 m begins anew (the player set down ahead
  of the train again); --jumps: at least that many such moves;
- the view never rolls: its right vector lies in that frame's floor within 1e-4 (the head is level);
- the view's heading only ever steps by --turns, in order, each within 0.1 degrees (positive to the left);
- the place changes, and a lineside move happens, only behind black: the frame before and the frame itself both
  have fade 0; the last frame has fade 1;
- the vehicles travel more than 10 m in all (the train ran); with --standing, it needn't;
- --held: from frame <first> to frame <last> the fade is part way and stays as it is, and so does the place;
- --sent: at the last change of place the train went at least that far down the line.
A run that skips (exit 77) makes this exit 77. Run from the folder the example runs in (its bin/).
"""

import argparse
import math
import subprocess
import sys

from vr_pose_check import dot, roll_free_local

LINESIDE = 2
HEADING_STEP = 1.0


def distance(a, b):
    return math.sqrt(sum((a[k] - b[k]) ** 2 for k in range(3)))


def numbers(text, kind):
    return [kind(v) for v in text.split(",") if v != ""]


def main():
    own = sys.argv[1:]
    args = []
    if "--" in own:
        args = own[own.index("--") + 1:]
        own = own[:own.index("--")]
    parser = argparse.ArgumentParser()
    parser.add_argument("exe")
    parser.add_argument("--expect", required=True)
    parser.add_argument("--turns", default="")
    parser.add_argument("--jumps", type=int, default=0)
    parser.add_argument("--held", default="")
    parser.add_argument("--standing", action="store_true")
    parser.add_argument("--sent", type=float, default=0.0)
    options = parser.parse_args(own)
    expected = numbers(options.expect, int)
    expected_turns = numbers(options.turns, float)

    result = subprocess.run([options.exe] + args, capture_output=True, text=True)
    if result.returncode == 77:
        print("Test SKIPPED")
        return 77
    frames = [[float(v) for v in line.split()[1:]] for line in result.stdout.splitlines() if line.startswith("POSE ")]
    if result.returncode != 0 or len(frames) < 2 or len(frames[0]) != 27 or "misuse:" in result.stdout + result.stderr:
        sys.stdout.write("\n".join(line for line in result.stdout.splitlines() if not line.startswith("POSE "))[-4000:] + "\n")
        sys.stdout.write(result.stderr[-4000:])
        print(f"Test FAILED: exit {result.returncode}, {len(frames)} POSE lines")
        return 1

    failures = []
    places = []
    turns = []
    jumps = 0
    sent = 0.0
    worst_drift = 0.0
    worst_roll = 0.0
    travelled = 0.0
    anchor = None
    before = None
    for values in frames:
        number = int(values[0])
        matrix = values[1:13]
        centre = values[13:16]
        right = values[16:19]
        forward = values[22:25]
        place = int(values[25])
        fade = values[26]
        local, origin, direction, y = roll_free_local(matrix, centre, forward)
        if place == LINESIDE:
            local, direction, y = centre, forward, [0.0, 1.0, 0.0]
        heading = math.degrees(math.atan2(-direction[0], -direction[2]))
        changed = before is not None and place != before["place"]
        moved = before is not None and not changed and place == LINESIDE and distance(local, before["local"]) > 1.0
        if (changed or moved) and (fade != 0.0 or before["fade"] != 0.0):
            failures.append(f"frame {number}: {'the place changed' if changed else 'the player was moved'} in sight "
                            f"(fade {before['fade']} then {fade})")
        if before is None or changed:
            places.append(place)
        if changed:
            sent = distance(origin, before["origin"])
        if before is None or changed or moved:
            anchor = local
        else:
            step = (heading - before["heading"] + 180.0) % 360.0 - 180.0
            if abs(step) > HEADING_STEP:
                turns.append(step)
            travelled += distance(origin, before["origin"]) if distance(origin, before["origin"]) < 50.0 else 0.0
        jumps += 1 if moved else 0
        worst_drift = max(worst_drift, distance(local, anchor))
        worst_roll = max(worst_roll, abs(dot(right, y)))
        before = {"place": place, "fade": fade, "local": local, "heading": heading, "origin": origin}

    print(f"{len(frames)} frames: places {places}, turns {[round(t, 2) for t in turns]}, lineside moves {jumps}, the head's "
          f"drift {worst_drift * 1000:.3f} mm, the view's roll {worst_roll:.2e}, travelled {travelled:.1f} m, last fade {before['fade']}")
    if places != expected:
        failures.append(f"places {places}, not {expected}")
    if len(turns) != len(expected_turns) or any(abs(a - b) > 0.1 for a, b in zip(turns, expected_turns)):
        failures.append(f"turns {turns}, not {expected_turns}")
    if jumps < options.jumps:
        failures.append(f"{jumps} lineside moves, not {options.jumps} or more")
    if worst_drift > 1e-3:
        failures.append("the head drifted")
    if worst_roll > 1e-4:
        failures.append("the view rolled")
    if options.held:
        first, last = numbers(options.held, int)
        held = {(int(v[25]), v[26]) for v in frames if first <= int(v[0]) <= last}
        if len(held) != 1 or not 0.0 < next(iter(held))[1] < 1.0:
            failures.append(f"frames {first} to {last}: the fade wasn't held part way: {sorted(held)[:4]}")
    if sent < options.sent:
        failures.append(f"the train was sent {sent:.1f} m at the change of place, not {options.sent} or more")
    if travelled <= 10.0 and not options.standing:
        failures.append("the train didn't run")
    if before["fade"] != 1.0:
        failures.append("the view didn't come back")
    for failure in failures:
        print(f"  {failure}")
    print("Test FAILED" if failures else "Test PASSED")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
