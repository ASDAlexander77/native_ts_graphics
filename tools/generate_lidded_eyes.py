"""Writes examples/humanoit_viewer/test_data/lidded_eyes.gltf, humanoit_viewer's test of the wet eyes: two balls of
Humanoit's material for eyes behind a dark sheet of its skin with an opening before each, which the morph targets
"eyeBlinkLeft" and "eyeBlinkRight" close.

    python tools/generate_lidded_eyes.py
"""

import base64
import json
import math
import os
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EYE_X, EYE_Y, EYE_Z, RADIUS = 0.032, 1.57, 0.1, 0.0131
OPEN_X, OPEN_Y = 0.0105, 0.0045
SHEET_Z = EYE_Z + RADIUS + 0.0005
RINGS, SECTORS = 6, 64

buffer, views, accessors = bytearray(), [], []


def view(data):
    while len(buffer) % 4:
        buffer.append(0)
    views.append({"buffer": 0, "byteOffset": len(buffer), "byteLength": len(data)})
    buffer.extend(data)
    return len(views) - 1


def accessor(rows, kind, component=5126, code="f", bounds=False):
    flat = [x for row in rows for x in row] if kind != "SCALAR" else rows
    entry = {"componentType": component, "count": len(rows), "type": kind,
             "bufferView": view(struct.pack(f"<{len(flat)}{code}", *flat))}
    if bounds:
        entry["min"] = [struct.unpack("<f", struct.pack("<f", min(c)))[0] for c in zip(*rows)]
        entry["max"] = [struct.unpack("<f", struct.pack("<f", max(c)))[0] for c in zip(*rows)]
    accessors.append(entry)
    return len(accessors) - 1


def ball(center):
    positions, normals, coords, indices = [], [], [], []
    rings, sectors = 24, 48
    for r in range(rings + 1):
        for s in range(sectors + 1):
            theta, phi = math.pi * r / rings, 2 * math.pi * s / sectors
            n = (math.sin(theta) * math.cos(phi), math.cos(theta), math.sin(theta) * math.sin(phi))
            positions.append(tuple(c + RADIUS * x for c, x in zip(center, n)))
            normals.append(n)
            coords.append((0.5 + 0.5 * n[0], 0.5 + 0.5 * n[1]))
            if r < rings and s < sectors:
                a, b = r * (sectors + 1) + s, (r + 1) * (sectors + 1) + s
                indices += [a, a + 1, b, a + 1, b + 1, b]
    return {"attributes": {"POSITION": accessor(positions, "VEC3", bounds=True), "NORMAL": accessor(normals, "VEC3"),
                           "TEXCOORD_0": accessor(coords, "VEC2")},
            "indices": accessor(indices, "SCALAR", 5123, "H"), "material": 1}


def sheet():
    positions, blinks, indices = [], [[], []], []
    for eye, side in enumerate((1, -1)):
        base = len(positions)
        for r in range(RINGS + 1):
            t = r / RINGS
            for s in range(SECTORS + 1):
                a = 2 * math.pi * s / SECTORS
                c, d = math.cos(a), math.sin(a)
                inner = (EYE_X + OPEN_X * c, EYE_Y + OPEN_Y * d)
                # Out to a square around the eye, which meets the other's in the middle.
                scale = EYE_X / max(abs(c), abs(d))
                outer = (EYE_X + scale * c, EYE_Y + scale * d)
                x, y = (i * (1 - t) + o * t for i, o in zip(inner, outer))
                positions.append((side * x, y, SHEET_Z))
                # The upper lid comes down to the lower one, and a little over it.
                fall = -(2 * OPEN_Y * d + 0.0004) * (1 - t) if d > 0 else 0
                for k in range(2):
                    blinks[k].append((0, fall if k == eye else 0, 0))
                if r < RINGS and s < SECTORS:
                    p, q = base + r * (SECTORS + 1) + s, base + (r + 1) * (SECTORS + 1) + s
                    indices += [p, q, p + 1, p + 1, q, q + 1] if side > 0 else [p, p + 1, q, p + 1, q + 1, q]
    normals = accessor([(0, 0, 1)] * len(positions), "VEC3")
    return {"attributes": {"POSITION": accessor(positions, "VEC3", bounds=True), "NORMAL": normals},
            "indices": accessor(indices, "SCALAR", 5123, "H"), "material": 0,
            "targets": [{"POSITION": accessor(b, "VEC3", bounds=True)} for b in blinks]}


meshes = [
    {"primitives": [sheet()], "weights": [0, 0], "extras": {"targetNames": ["eyeBlinkLeft", "eyeBlinkRight"]}},
    {"primitives": [ball((EYE_X, EYE_Y, EYE_Z))]},
    {"primitives": [ball((-EYE_X, EYE_Y, EYE_Z))]},
]


def material(name, color):
    return {"name": name, "pbrMetallicRoughness": {"baseColorFactor": [color] * 3 + [1], "metallicFactor": 0}}


gltf = {
    "asset": {"version": "2.0", "generator": "tools/generate_lidded_eyes.py"},
    "scene": 0,
    "scenes": [{"nodes": [0, 1, 2]}],
    "nodes": [{"mesh": 0, "name": "Lids"}, {"mesh": 1, "name": "Left eye"}, {"mesh": 2, "name": "Right eye"}],
    "materials": [material("Character surface", 0.01), material("Cornea and iris", 0.7)],
    "meshes": meshes,
    "accessors": accessors,
    "bufferViews": views,
    "buffers": [{"byteLength": len(buffer), "uri": "data:application/octet-stream;base64," + base64.b64encode(buffer).decode()}],
}
path = os.path.join(ROOT, "examples", "humanoit_viewer", "test_data", "lidded_eyes.gltf")
with open(path, "w", encoding="utf-8", newline="\n") as file:
    json.dump(gltf, file, indent=1)
    file.write("\n")
