"""Writes examples/humanoit_viewer/test_data/drawn_body.gltf, humanoit_viewer's test of the drawn head: a skittle with
the names Humanoit gives a character's skin and joints (Character surface, neck_01, head), for the viewer to cut its
top off and join the drawn head to it, a "jawOpen" expression, and a clip that holds the head turned. And drawn_hair.gltf,
the test of the hair's solid locks: the same with hair cards as Humanoit exports them (Fitted cards), a fringe and long
hair behind.

    python tools/generate_drawn_body.py
"""

import base64
import json
import math
import os
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SECTORS = 32
NECK, HEAD = 1.40, 1.50
# Height and radius: the body, the neck, the head.
PROFILE = [(0.0, 0.0), (0.0, 0.14), (0.4, 0.17), (0.9, 0.15), (1.2, 0.16), (1.32, 0.13), (1.37, 0.07), (1.395, 0.05),
           (1.41, 0.047), (1.42, 0.046), (1.43, 0.046), (1.44, 0.047), (1.455, 0.05), (1.48, 0.065), (1.52, 0.08), (1.58, 0.088),
           (1.64, 0.075), (1.68, 0.04), (1.69, 0.0)]

positions, normals, jaw, joints, weights, indices = [], [], [], [], [], []
for r, (y, radius) in enumerate(PROFILE):
    y0, r0 = PROFILE[max(r - 1, 0)]
    y1, r1 = PROFILE[min(r + 1, len(PROFILE) - 1)]
    length = math.hypot(y1 - y0, r1 - r0)
    slope, up = (y1 - y0) / length, (r0 - r1) / length
    share = min(max((y - NECK) / (HEAD - NECK), 0.0), 1.0)
    for s in range(SECTORS + 1):
        a = 2 * math.pi * (s % SECTORS) / SECTORS
        positions.append((radius * math.sin(a), y, radius * math.cos(a)))
        normals.append((slope * math.sin(a), up, slope * math.cos(a)))
        jaw.append((0.0, -0.02 if 1.4 < y < 1.5 else 0.0, 0.0))
        joints.append((0, 1, 2, 0))
        below = 1.0 if y < NECK - 0.05 else 0.0
        weights.append((below, (1 - below) * (1 - share), (1 - below) * share, 0.0))
        if r + 1 < len(PROFILE) and s < SECTORS:
            low, high = r * (SECTORS + 1) + s, (r + 1) * (SECTORS + 1) + s
            if radius > 0:
                indices += [low, low + 1, high + 1]
            if PROFILE[r + 1][1] > 0:
                indices += [low, high + 1, high]

buffer, views, accessors = bytearray(), [], []


def accessor(rows, kind, component="f", bounds=False):
    while len(buffer) % 4:
        buffer.append(0)
    start = len(buffer)
    for row in rows:
        buffer.extend(struct.pack("<%d%s" % (len(row), component), *row))
    views.append({"buffer": 0, "byteOffset": start, "byteLength": len(buffer) - start})
    entry = {"bufferView": len(views) - 1, "componentType": {"f": 5126, "H": 5123}[component], "count": len(rows), "type": kind}
    if bounds:
        entry["min"] = [struct.unpack("<f", struct.pack("<f", min(c)))[0] for c in zip(*rows)]
        entry["max"] = [struct.unpack("<f", struct.pack("<f", max(c)))[0] for c in zip(*rows)]
    accessors.append(entry)
    return len(accessors) - 1


def inverse_bind(y):
    return (1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -y, 0, 1)


def turned(yaw, nod):
    """A turn about y after one about x."""
    y, x = math.radians(yaw) / 2, math.radians(nod) / 2
    return (math.cos(y) * math.sin(x), math.sin(y) * math.cos(x), -math.sin(y) * math.sin(x), math.cos(y) * math.cos(x))


primitive = {
    "attributes": {
        "POSITION": accessor(positions, "VEC3", bounds=True), "NORMAL": accessor(normals, "VEC3"),
        "JOINTS_0": accessor(joints, "VEC4", "H"), "WEIGHTS_0": accessor(weights, "VEC4")},
    "indices": accessor([(i,) for i in indices], "SCALAR", "H"),
    "targets": [{"POSITION": accessor(jaw, "VEC3", bounds=True)}],
    "material": 0}
binds = accessor([inverse_bind(0), inverse_bind(NECK), inverse_bind(HEAD)], "MAT4")
times = accessor([(0.0,), (1.0,)], "SCALAR", bounds=True)
turn = accessor([turned(20, 10)] * 2, "VEC4")
gltf = {
    "asset": {"version": "2.0", "generator": "tools/generate_drawn_body.py"},
    "scene": 0,
    "scenes": [{"nodes": [0, 3]}],
    "nodes": [
        {"name": "root", "children": [1]}, {"name": "neck_01", "translation": [0, NECK, 0], "children": [2]},
        {"name": "head", "translation": [0, HEAD - NECK, 0]}, {"name": "Body", "mesh": 0, "skin": 0}],
    "skins": [{"joints": [0, 1, 2], "inverseBindMatrices": binds}],
    "materials": [{"name": "Character surface",
                   "pbrMetallicRoughness": {"baseColorFactor": [0.8, 0.5, 0.4, 1], "metallicFactor": 0, "roughnessFactor": 1}}],
    "meshes": [{"primitives": [primitive], "extras": {"targetNames": ["jawOpen"]}}],
    "animations": [{"name": "Turned", "samplers": [{"input": times, "output": turn}],
                    "channels": [{"sampler": 0, "target": {"node": n, "path": "rotation"}} for n in (1, 2)]}],
    "accessors": accessors,
    "bufferViews": views,
}


def write(name, count):
    gltf["buffers"] = [{"byteLength": len(buffer), "uri": "data:application/octet-stream;base64," + base64.b64encode(buffer).decode()}]
    path = os.path.join(ROOT, "examples", "humanoit_viewer", "test_data", name)
    with open(path, "w", encoding="utf-8", newline="\n") as file:
        json.dump(gltf, file, indent=1)
        file.write("\n")
    print(path, count, "vertices")


write("drawn_body.gltf", len(positions))

# A card goes from the crown over the scalp, a sphere about (0, SCALP, 0.01), and then hangs down: dark at its root.
CARDS, ROWS, COLUMNS = 48, 9, 2
SCALP, RADIUS = 1.61, 0.1
positions, normals, coords, colors, indices = [], [], [], [], []
for card in range(CARDS):
    around = 2 * math.pi * card / CARDS
    fringe = math.cos(around) > 0.55
    length = 0.15 if fringe else 0.42 + 0.06 * math.sin(card * 2.4)
    first = len(positions)
    for row in range(ROWS):
        along = length * row / (ROWS - 1)
        arc = min(along, 0.13)
        polar = 0.15 + arc / RADIUS
        out = RADIUS + 0.02 * arc / 0.13
        for column in range(COLUMNS):
            a = around + (column - 0.5) * 0.24
            x, y, z = math.sin(polar) * math.sin(a), math.cos(polar), math.sin(polar) * math.cos(a)
            positions.append((out * x, SCALP + out * y - (along - arc), 0.01 + out * z))
            normals.append((x, y, z))
            coords.append((column, row / (ROWS - 1)))
            tone = 0.1 + 0.9 * min(1.0, along / 0.06)
            colors.append((0.7 * tone, 0.55 * tone, 0.45 * tone, 1.0))
    for row in range(ROWS - 1):
        a = first + row * COLUMNS
        indices += [a, a + 2, a + 1, a + 1, a + 2, a + 3]
gltf["meshes"].append({"primitives": [{
    "attributes": {
        "POSITION": accessor(positions, "VEC3", bounds=True), "NORMAL": accessor(normals, "VEC3"),
        "TEXCOORD_0": accessor(coords, "VEC2"), "COLOR_0": accessor(colors, "VEC4")},
    "indices": accessor([(i,) for i in indices], "SCALAR", "H"), "material": 1}]})
gltf["materials"].append({"name": "Fitted cards", "doubleSided": True,
                          "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 0.6}})
gltf["nodes"][2]["children"] = [4]
gltf["nodes"].append({"name": "Hair", "mesh": 1, "translation": [0, -HEAD, 0]})
write("drawn_hair.gltf", len(positions))
