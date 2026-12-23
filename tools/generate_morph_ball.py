"""Writes examples/humanoit_viewer/test_data/morph_ball.gltf, humanoit_viewer's test of expressions: a ball with
the morph targets "stretch" (twice as tall, with normals), "lift" (its top cap, a sparse accessor without a base),
"eyeLookUpLeft" (as stretch) and "eyeLookDownLeft" (flat), for it to be an eye that follows the cursor,
and a clip whose keys take stretch from 0 to 1 and back in two seconds.

    python tools/generate_morph_ball.py
"""

import base64
import json
import math
import os
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RINGS, SECTORS = 12, 20

positions, stretch, flat, stretch_normals, lifted, indices = [], [], [], [], [], []
for r in range(RINGS + 1):
    for s in range(SECTORS + 1):
        theta, phi = math.pi * r / RINGS, 2 * math.pi * s / SECTORS
        p = (math.sin(theta) * math.cos(phi), math.cos(theta), math.sin(theta) * math.sin(phi))
        n = (p[0], p[1] / 2, p[2])
        length = math.sqrt(sum(x * x for x in n))
        if p[1] > 0.5:
            lifted.append(len(positions))
        positions.append(p)
        stretch.append((0, p[1], 0))
        flat.append((0, -p[1], 0))
        stretch_normals.append(tuple(a / length - b for a, b in zip(n, p)))
        if r < RINGS and s < SECTORS:
            a, b = r * (SECTORS + 1) + s, (r + 1) * (SECTORS + 1) + s
            indices += [a, a + 1, b, a + 1, b + 1, b]

buffer, views, accessors = bytearray(), [], []


def view(data):
    while len(buffer) % 4:
        buffer.append(0)
    views.append({"buffer": 0, "byteOffset": len(buffer), "byteLength": len(data)})
    buffer.extend(data)
    return len(views) - 1


def vectors(rows):
    return struct.pack(f"<{len(rows) * 3}f", *(x for row in rows for x in row))


def accessor(count, kind, component=5126, rows=None, **more):
    entry = {"componentType": component, "count": count, "type": kind, **more}
    if rows:
        entry["min"] = [struct.unpack("<f", struct.pack("<f", min(c)))[0] for c in zip(*rows)]
        entry["max"] = [struct.unpack("<f", struct.pack("<f", max(c)))[0] for c in zip(*rows)]
    accessors.append(entry)
    return len(accessors) - 1


count = len(positions)
position = accessor(count, "VEC3", rows=positions, bufferView=view(vectors(positions)))
normal = accessor(count, "VEC3", bufferView=view(vectors(positions)))
index = accessor(len(indices), "SCALAR", 5123, bufferView=view(struct.pack(f"<{len(indices)}H", *indices)))
stretch_position = accessor(count, "VEC3", rows=stretch, bufferView=view(vectors(stretch)))
stretch_normal = accessor(count, "VEC3", bufferView=view(vectors(stretch_normals)))
flatten = accessor(count, "VEC3", rows=flat, bufferView=view(vectors(flat)))
lift = accessor(count, "VEC3", rows=[(0, 0, 0), (0, 1, 0)], sparse={
    "count": len(lifted),
    "indices": {"bufferView": view(struct.pack(f"<{len(lifted)}H", *lifted)), "componentType": 5123},
    "values": {"bufferView": view(vectors([(0, 1, 0)] * len(lifted)))},
})
times = accessor(3, "SCALAR", rows=[(0,), (1,), (2,)], bufferView=view(struct.pack("<3f", 0, 1, 2)))
weights = accessor(12, "SCALAR", bufferView=view(struct.pack("<12f", *[0] * 4, 1, 0, 0, 0, *[0] * 4)))

gltf = {
    "asset": {"version": "2.0", "generator": "tools/generate_morph_ball.py"},
    "scene": 0,
    "scenes": [{"nodes": [0]}],
    "nodes": [{"mesh": 0, "name": "Ball"}],
    "materials": [{"name": "Ball", "pbrMetallicRoughness": {"baseColorFactor": [0.8, 0.7, 0.6, 1], "metallicFactor": 0}}],
    "meshes": [{
        "primitives": [{
            "attributes": {"POSITION": position, "NORMAL": normal}, "indices": index, "material": 0,
            "targets": [{"POSITION": stretch_position, "NORMAL": stretch_normal}, {"POSITION": lift},
                        {"POSITION": stretch_position, "NORMAL": stretch_normal}, {"POSITION": flatten}],
        }],
        "weights": [0] * 4,
        "extras": {"targetNames": ["stretch", "lift", "eyeLookUpLeft", "eyeLookDownLeft"]},
    }],
    "animations": [{
        "name": "Breathe",
        "channels": [{"sampler": 0, "target": {"node": 0, "path": "weights"}}],
        "samplers": [{"input": times, "output": weights, "interpolation": "LINEAR"}],
    }],
    "accessors": accessors,
    "bufferViews": views,
    "buffers": [{"byteLength": len(buffer), "uri": "data:application/octet-stream;base64," + base64.b64encode(buffer).decode()}],
}
path = os.path.join(ROOT, "examples", "humanoit_viewer", "test_data", "morph_ball.gltf")
os.makedirs(os.path.dirname(path), exist_ok=True)
with open(path, "w", encoding="utf-8", newline="\n") as file:
    json.dump(gltf, file, indent=1)
    file.write("\n")
