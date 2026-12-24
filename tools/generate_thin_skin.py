"""Writes examples/humanoit_viewer/test_data/thin_skin.gltf, humanoit_viewer's test of the light that comes through thin
skin: two upright plates of Humanoit's material for it, one 2 mm thick and one 40 mm.

    python tools/generate_thin_skin.py
"""

import base64
import json
import os
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CELLS = 12  # along a plate's side
HALF = 0.1  # of its width and height, in metres
PLATES = [(-0.11, 0.002), (0.11, 0.040)]  # the middle and the thickness

positions, normals, indices = [], [], []


def side(origin, across, up, normal):
    base = len(positions)
    for row in range(CELLS + 1):
        for column in range(CELLS + 1):
            positions.append([round(o + a * column / CELLS + u * row / CELLS, 6) for o, a, u in zip(origin, across, up)])
            normals.append(normal)
    for row in range(CELLS):
        for column in range(CELLS):
            a = base + row * (CELLS + 1) + column
            b = a + CELLS + 1
            indices.extend([a, a + 1, b + 1, a, b + 1, b])


for middle, thickness in PLATES:
    x0, x1, y0, y1, z = middle - HALF, middle + HALF, 0.0, 2 * HALF, thickness / 2
    width, height = 2 * HALF, 2 * HALF
    side((x0, y0, z), (width, 0, 0), (0, height, 0), (0, 0, 1))
    side((x1, y0, -z), (-width, 0, 0), (0, height, 0), (0, 0, -1))
    side((x1, y0, z), (0, 0, -2 * z), (0, height, 0), (1, 0, 0))
    side((x0, y0, -z), (0, 0, 2 * z), (0, height, 0), (-1, 0, 0))
    side((x0, y1, z), (width, 0, 0), (0, 0, -2 * z), (0, 1, 0))
    side((x0, y0, -z), (width, 0, 0), (0, 0, 2 * z), (0, -1, 0))

parts = [
    b"".join(struct.pack("<3f", *p) for p in positions),
    b"".join(struct.pack("<3f", *n) for n in normals),
    struct.pack(f"<{len(indices)}H", *indices),
]
views, at = [], 0
for part in parts:
    views.append({"buffer": 0, "byteOffset": at, "byteLength": len(part)})
    at += len(part)
model = {
    "asset": {"version": "2.0", "generator": "tools/generate_thin_skin.py"},
    "scene": 0,
    "scenes": [{"nodes": [0]}],
    "nodes": [{"mesh": 0, "name": "Plates"}],
    "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1}, "indices": 2, "material": 0}]}],
    "materials": [{"name": "Character surface",
                   "pbrMetallicRoughness": {"baseColorFactor": [0.08, 0.02, 0.02, 1], "metallicFactor": 0, "roughnessFactor": 1}}],
    "accessors": [
        {"bufferView": 0, "componentType": 5126, "count": len(positions), "type": "VEC3",
         "min": [min(p[i] for p in positions) for i in range(3)], "max": [max(p[i] for p in positions) for i in range(3)]},
        {"bufferView": 1, "componentType": 5126, "count": len(normals), "type": "VEC3"},
        {"bufferView": 2, "componentType": 5123, "count": len(indices), "type": "SCALAR"},
    ],
    "bufferViews": views,
    "buffers": [{"byteLength": at, "uri": "data:application/octet-stream;base64," + base64.b64encode(b"".join(parts)).decode()}],
}
with open(os.path.join(ROOT, "examples", "humanoit_viewer", "test_data", "thin_skin.gltf"), "w", newline="\n") as file:
    json.dump(model, file, indent=1)
    file.write("\n")
