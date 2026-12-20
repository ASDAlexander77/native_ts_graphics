#!/usr/bin/env python3
"""Checks golden_line_nri_vr's -vrSim eyes against the plain render from each eye's position.

    python tools/vr_eye_compare.py <exe> --api vk --ipd <m> --eye x y z --target x y z [--size w h]
        [--max-bad <fraction>] [--tolerance <0-255>] [--fov L R U D L R U D] [--head YAW PITCH]
        [-- <more args for both runs>]

Renders -vrSim -ipd <m> at w x h (both eyes side by side), then the plain (one-eye) render at w/2 x h from
the left eye's position and from the right eye's (the camera moved by -/+ ipd/2 along its right vector,
right = normalize(forward x up), up = +y), and compares each with its half of the -vrSim frame. A pixel is
bad when a channel differs by more than --tolerance/255 (default 8); the test fails when more than --max-bad
of a half's pixels are bad (default 0.01). With --ipd 0 the eyes are the plain camera: --tolerance 0
--max-bad 0 asks for the same bytes. A -vrSim run that skips (exit 77) makes this exit 77.

--fov L R U D L R U D (degrees, left/down negative: the left eye's, then the right's) gives the eyes those
angles (-vrSimFov) and asks --ipd 0 and both eyes of one height: each eye is then compared with its crop of one
plain render whose symmetric frustum holds both eyes', at the plain render's size that makes the crops whole
pixels. (The shadows turn their samples by noise keyed to the pixel: a crop that doesn't start at column 0
differs there, a few tenths of a percent.)
--head YAW PITCH (degrees; yaw to the left, pitch up) turns the head (-vrSimHead): the plain renders look
along the eye's forward turned by yaw about +y and then by pitch about the turned right (a level --eye/--target
is asked for: the anchor then has no pitch of its own).
Run from the folder the example runs in (its bin/). Exit 0 when both eyes match.
"""
import argparse
import math
import os
import struct
import subprocess
import sys
import tempfile
import zlib


def read_png(path):
    """(width, height, rows of (r, g, b) tuples) of an 8-bit RGB or RGBA, non-interlaced PNG."""
    with open(path, "rb") as f:
        data = f.read()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{path}: not a PNG")
    pos = 8
    idat = b""
    width = height = channels = 0
    while pos < len(data):
        length, kind = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if kind == b"IHDR":
            width, height, depth, colour, _, _, interlace = struct.unpack(">IIBBBBB", body)
            if depth != 8 or colour not in (2, 6) or interlace != 0:
                raise ValueError(f"{path}: only 8-bit RGB/RGBA non-interlaced PNGs")
            channels = 3 if colour == 2 else 4
        elif kind == b"IDAT":
            idat += body
        elif kind == b"IEND":
            break
    raw = zlib.decompress(idat)
    stride = width * channels
    rows = []
    previous = bytearray(stride)
    i = 0
    for _ in range(height):
        kind = raw[i]
        line = bytearray(raw[i + 1:i + 1 + stride])
        i += 1 + stride
        for x in range(stride):
            a = line[x - channels] if x >= channels else 0
            b = previous[x]
            c = previous[x - channels] if x >= channels else 0
            if kind == 1:
                line[x] = (line[x] + a) & 0xFF
            elif kind == 2:
                line[x] = (line[x] + b) & 0xFF
            elif kind == 3:
                line[x] = (line[x] + (a + b) // 2) & 0xFF
            elif kind == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 0xFF
        rows.append([tuple(line[x * channels:x * channels + 3]) for x in range(width)])
        previous = line
    return width, height, rows


def run(exe, api, args, output):
    command = [exe, f"-{api}", "-test", "-testOutput", output] + args
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode == 77:
        # (the device cannot: pass ctest's skip on)
        print(result.stdout.strip().splitlines()[-1] if result.stdout.strip() else "Test SKIPPED")
        sys.exit(77)
    if result.returncode != 0 or not os.path.exists(output):
        sys.stdout.write(result.stdout)
        sys.stdout.write(result.stderr)
        raise RuntimeError(f"{' '.join(command)} failed ({result.returncode})")
    return read_png(output)


def bad_share(rows, x0, mono_rows, tolerance, crop=None):
    """The share of rows' pixels from column x0 that differ from mono_rows' (or from its crop: x, y, w, h)."""
    if crop is None:
        crop = (0, 0, len(mono_rows[0]), len(mono_rows))
    cx, cy, cw, ch = crop
    bad = 0
    total = 0
    for y in range(ch):
        row = rows[y]
        mono = mono_rows[cy + y]
        for x in range(cw):
            pixel = mono[cx + x]
            other = row[x0 + x]
            total += 1
            if max(abs(pixel[k] - other[k]) for k in range(3)) > tolerance:
                bad += 1
    return bad / total


def turn(v, axis, angle):
    """v turned about the unit axis by angle (radians, right-handed)."""
    c, s = math.cos(angle), math.sin(angle)
    cross = [axis[1] * v[2] - axis[2] * v[1], axis[2] * v[0] - axis[0] * v[2], axis[0] * v[1] - axis[1] * v[0]]
    dot = sum(axis[k] * v[k] for k in range(3))
    return [v[k] * c + cross[k] * s + axis[k] * dot * (1.0 - c) for k in range(3)]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("exe")
    parser.add_argument("--api", default="vk")
    parser.add_argument("--ipd", type=float, required=True)
    parser.add_argument("--eye", type=float, nargs=3, required=True)
    parser.add_argument("--target", type=float, nargs=3, required=True)
    parser.add_argument("--size", type=int, nargs=2, default=[1280, 720])
    parser.add_argument("--max-bad", type=float, default=0.01)
    parser.add_argument("--tolerance", type=int, default=8)
    parser.add_argument("--fov", type=float, nargs=8)
    parser.add_argument("--head", type=float, nargs=2)
    parser.add_argument("rest", nargs="*")
    options = parser.parse_args()

    eye, target = options.eye, options.target
    forward = [target[k] - eye[k] for k in range(3)]
    distance = math.sqrt(sum(f * f for f in forward))
    forward = [f / distance for f in forward]
    # right = forward x (0, 1, 0)
    right = [-forward[2], 0.0, forward[0]]
    length = math.hypot(right[0], right[2])
    right = [r / length for r in right]
    width, height = options.size
    stereo_args = []
    if options.head:
        if abs(forward[1]) > 1e-9:
            parser.error("--head asks for a level --eye/--target")
        yaw, pitch = (math.radians(a) for a in options.head)
        forward = turn(forward, [0.0, 1.0, 0.0], yaw)
        right = turn(right, [0.0, 1.0, 0.0], yaw)
        forward = turn(forward, right, pitch)
        target = [eye[k] + forward[k] * distance for k in range(3)]
        stereo_args += ["-vrSimHead", *map(str, options.head)]
        eye_target = options.target
    else:
        eye_target = target
    # each eye's crop of the plain render (x, y, w, h) and the plain render's size and fov
    eye_width = width // 2
    crops = [None, None]
    plain_size = [eye_width, height]
    plain_fov = []
    if options.fov:
        if options.ipd != 0.0:
            parser.error("--fov asks for --ipd 0")
        tans = [math.tan(math.radians(a)) for a in options.fov]
        eyes = [tans[0:4], tans[4:8]]
        stereo_args += ["-vrSimFov", *map(str, options.fov)]
        half_x = max(max(-e[0], e[1]) for e in eyes)
        half_y = max(max(e[2], -e[3]) for e in eyes)
        l, r, u, d = eyes[0]
        plain_size = [round(eye_width * 2.0 * half_x / (r - l)), round(height * 2.0 * half_y / (u - d))]
        crops = [(round((e[0] + half_x) / (2.0 * half_x) * plain_size[0]),
                  round((half_y - e[2]) / (2.0 * half_y) * plain_size[1]), eye_width, height) for e in eyes]
        plain_fov = ["-fov", str(math.degrees(2.0 * math.atan(half_y)))]

    with tempfile.TemporaryDirectory() as folder:
        stereo = run(options.exe, options.api,
                     ["-windowSize", str(width), str(height), "-vrSim", "-ipd", str(options.ipd),
                      "-eye", *map(str, eye), "-target", *map(str, eye_target)] + stereo_args + options.rest,
                     os.path.join(folder, "stereo.png"))
        failed = False
        for index, (name, side, x0) in enumerate((("left", -0.5, 0), ("right", 0.5, eye_width))):
            if options.fov and index == 1:
                mono = left_mono      # (one plain render holds both eyes' crops)
            else:
                shift = [right[k] * side * options.ipd for k in range(3)]
                mono = run(options.exe, options.api,
                           ["-windowSize", str(plain_size[0]), str(plain_size[1]),
                            "-eye", *[str(eye[k] + shift[k]) for k in range(3)],
                            "-target", *[str(target[k] + shift[k]) for k in range(3)]] + plain_fov + options.rest,
                           os.path.join(folder, f"{name}.png"))
                left_mono = mono
            share = bad_share(stereo[2], x0, mono[2], options.tolerance, crops[index])
            print(f"{name} eye: {share * 100:.3f}% of the pixels differ by more than {options.tolerance}/255")
            failed = failed or share > options.max_bad
        print("Test FAILED" if failed else "Test PASSED")
        return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
