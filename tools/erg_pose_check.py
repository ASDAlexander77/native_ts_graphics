#!/usr/bin/env python3
"""Checks erg's ride as the headset shows it: a level deck, the head fixed to it, and the comfort limits.

    python tools/erg_pose_check.py <exe> [--turns <deg,...>] [--auto] [--steered] [--faster <m/s>]
        [--paused <from> <to>] [--away <frames>] -- <args for the run>

Runs the example (its args should include -poseDump, which prints a line a frame: `ERGPOSE <frame> <the time shown, s>
<deck x y z> <heading> <head x y z> <right 3> <up 3> <forward 3> <speed> <paused 0|1> <leg 4>`) and asserts:
- the view's up is +y within 0.01 degrees, and the head stays 1.6 m over the deck's centre within 1 mm;
- the deck, by its places and times alone, keeps to the rider's limits: 15 m/s, 1.5 m/s^2 forward, aside and up, and
  5 degrees/s^2; its legs are 0.5 to 2.5 m long;
- the view turns on the deck by --turns (degrees, positive to the left; none by default) and never else;
- --auto: nobody steers: straight on for 4.9 s of the ride, then it turns by itself;
- --steered: the heading goes right, then back left; --faster: the speed got there;
- --paused: held from about one runtime's frame to another, and not a hair's movement meanwhile; else never held.
  After it, the ride begins again from rest.
- --away: for about that many frames in a row the head is somewhere else, turned another way; then, and before, in place.
A run that skips (exit 77) makes this exit 77. Run from the folder the example runs in (its bin/).
"""

import argparse
import math
import subprocess
import sys

EYE = 1.6
LIMIT = 1.5
TURN_LIMIT = 5.0
FASTEST = 15.0
# the span accelerations are taken over, seconds, and what the measuring itself may add
SPAN = 0.2
SLACK = 1.02


def between(rows, times, t, start):
    """The row at time t (linear between two rows), and where it was found."""
    i = start
    while times[i + 1] < t:
        i += 1
    f = (t - times[i]) / (times[i + 1] - times[i])
    return [a + f * (b - a) for a, b in zip(rows[i], rows[i + 1])], i


def limits(run, worst):
    """The worst of a stretch without a pause: rows of time, x, y, z, heading."""
    rows, times = [], []
    for row in run:
        if not times or row[0] > times[-1] + 1e-6:
            times.append(row[0])
            rows.append(row[1:])
    if len(times) < 2:
        return
    grid, i, n = [], 0, int((times[-1] - times[0]) / (SPAN / 4))
    for k in range(n):
        row, i = between(rows, times, times[0] + k * SPAN / 4, i)
        grid.append(row)
    for k in range(4, len(grid) - 4):
        a, b, c = grid[k - 4], grid[k], grid[k + 4]
        acc = [(p - 2 * q + r) / SPAN ** 2 for p, q, r in zip(a, b, c)]
        forward = [math.sin(b[3]), -math.cos(b[3])]
        found = {
            "speed": math.hypot(c[0] - a[0], c[2] - a[2]) / (2 * SPAN),
            "forward": abs(acc[0] * forward[0] + acc[2] * forward[1]),
            "aside": abs(-acc[0] * forward[1] + acc[2] * forward[0]),
            "up": abs(acc[1]),
            "turning": abs(math.degrees(acc[3])),
        }
        for name, value in found.items():
            worst[name] = max(worst.get(name, 0.0), value)


def main():
    if "--" not in sys.argv:
        print(__doc__)
        return 2
    split = sys.argv.index("--")
    parser = argparse.ArgumentParser()
    parser.add_argument("exe")
    parser.add_argument("--turns", default="")
    parser.add_argument("--auto", action="store_true")
    parser.add_argument("--steered", action="store_true")
    parser.add_argument("--faster", type=float, default=0.0)
    parser.add_argument("--paused", type=int, nargs=2)
    parser.add_argument("--away", type=int, default=0)
    options = parser.parse_args(sys.argv[1:split])
    expected = [float(t) for t in options.turns.split(",") if t]
    result = subprocess.run([options.exe] + sys.argv[split + 1:], capture_output=True, text=True)
    if result.returncode == 77:
        print("Test SKIPPED")
        return 77
    frames = [[float(v) for v in line.split()[1:]] for line in result.stdout.splitlines() if line.startswith("ERGPOSE ")]
    bad = [line for line in (result.stdout + result.stderr).splitlines() if "OpenXR stub: misuse" in line or "DebugAllocator" in line
           or "Validation Error" in line]
    if result.returncode != 0 or len(frames) < 100 or bad:
        sys.stdout.write(result.stdout[-3000:] + result.stderr[-3000:])
        print("\n".join(bad[:5]))
        print(f"Test FAILED: exit {result.returncode}, {len(frames)} ERGPOSE lines, {len(bad)} complaints")
        return 1

    failures, turns, worst, run, held, away = [], [], {}, [], [], []
    tilt = drift = 0.0
    legs = [1e9, -1e9]
    yaw = None
    unwrapped = frames[0][5]
    for number, v in enumerate(frames):
        unwrapped += (v[5] - unwrapped + math.pi) % (2 * math.pi) - math.pi
        v[5] = unwrapped
        tilt = max(tilt, math.degrees(math.hypot(v[12], v[14])))
        off = math.dist(v[6:9], [v[2], v[3] + EYE, v[4]])
        gone = options.away and off > 0.1
        if gone:
            away.append(number)
        else:
            drift = max(drift, off)
        legs = [min(legs[0], *v[20:24]), max(legs[1], *v[20:24])]
        # the view's turn on the deck, to the left
        now = math.degrees(math.atan2(-v[15], -v[17]) + v[5])
        if gone:
            now = None
        elif yaw is not None:
            step = (now - yaw + 180.0) % 360.0 - 180.0
            if abs(step) > 0.01:
                turns.append(step)
        elif abs((now + 180.0) % 360.0 - 180.0) > 0.01:
            failures.append(f"the view starts {now:.2f} degrees off the deck's heading")
        yaw = now
        if v[19] != 0.0:
            held.append(number)
            limits(run, worst)
            run = []
        else:
            run.append(v[1:6])
    limits(run, worst)

    print(f"{len(frames)} frames to {frames[-1][1]:.2f} s: tilt {tilt:.5f} degrees, the head's drift {drift * 1000:.3f} mm, legs "
          f"{legs[0]:.2f} to {legs[1]:.2f} m, turns {[round(t, 2) for t in turns]}, held {len(held)}, "
          + ", ".join(f"{name} {value:.3f}" for name, value in worst.items()))
    if tilt > 0.01:
        failures.append("the view tilts")
    if drift > 1e-3:
        failures.append("the head moves on the deck")
    if legs[0] < 0.5 or legs[1] > 2.5:
        failures.append("a leg is too short or too long")
    if len(turns) != len(expected) or any(abs(a - b) > 0.1 for a, b in zip(turns, expected)):
        failures.append(f"turns {[round(t, 2) for t in turns]}, not {expected}")
    for name, value in worst.items():
        limit = {"speed": FASTEST, "turning": TURN_LIMIT}.get(name, LIMIT)
        if value > limit * SLACK:
            failures.append(f"{name}: {value:.3f} is more than {limit}")
    if worst.get("speed", 0.0) < 2.0:
        failures.append("the ride didn't run")
    if options.faster and worst["speed"] < options.faster:
        failures.append(f"the speed reached {worst['speed']:.2f} m/s, not {options.faster}")
    first = frames[0][5]
    if options.auto:
        before = max(abs(math.degrees(v[5] - first)) for v in frames if v[1] < 4.9)
        after = max(abs(math.degrees(v[5] - first)) for v in frames)
        if before > 0.01 or after < 1.0:
            failures.append(f"left alone, it turned {before:.2f} degrees in 4.9 s and {after:.2f} in all")
    if options.steered:
        top = max(range(len(frames)), key=lambda i: frames[i][5])
        rise = math.degrees(frames[top][5] - first)
        fall = math.degrees(frames[top][5] - min(v[5] for v in frames[top:]))
        if rise < 0.3 or fall < 0.3:
            failures.append(f"steered right, then left, it turned {rise:.2f} and {fall:.2f} degrees")
    if options.paused:
        start, end = options.paused
        if not held or held != list(range(held[0], held[-1] + 1)) or abs(len(held) - (end - start)) > 5:
            failures.append(f"held for {len(held)} frames, not {end - start}")
        elif any(frames[i][2:6] != frames[held[0]][2:6] for i in held):
            failures.append("it moved while held")
        else:
            after = frames[held[-1] + 1:]
            if math.dist(frames[-1][2:5], frames[held[0]][2:5]) < 2.0:
                failures.append("it didn't go on after")
            # (the speed is the last step's, a step or two after the time shown)
            early = max(v[18] - LIMIT * (v[1] - after[0][1] + 0.05) for v in after)
            if early > 0.0:
                failures.append(f"it went on {early:.2f} m/s faster than from rest")
    elif held:
        failures.append(f"held for {len(held)} frames")
    if options.away and (not away or away != list(range(away[0], away[-1] + 1)) or abs(len(away) - options.away) > 5
                         or away[-1] == len(frames) - 1):
        failures.append(f"the head was away for {len(away)} frames, not {options.away}")
    for failure in failures:
        print(f"  {failure}")
    print("Test FAILED" if failures else "Test PASSED")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
