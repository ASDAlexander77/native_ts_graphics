"""Writes examples/humanoit_viewer/test_data/idle_body.gltf, humanoit_viewer's test of the idle motion: a figure of boxes
with its arms out to the sides and Mixamo's bone names, a box a bone. All but the arms is dark: from the side they're there
when they hang.

    python tools/generate_idle_body.py
"""

import base64
import json
import os
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Name, parent, where it starts, where its box ends, and half the box's thickness.
BONES = [("Hips", None, (0, 0.95, 0), (0, 1.02, 0), 0.12), ("Spine", "Hips", (0, 1.02, 0), (0, 1.12, 0), 0.11),
         ("Spine1", "Spine", (0, 1.12, 0), (0, 1.25, 0), 0.12), ("Spine2", "Spine1", (0, 1.25, 0), (0, 1.42, 0), 0.13),
         ("Neck", "Spine2", (0, 1.42, 0), (0, 1.5, 0), 0.05), ("Head", "Neck", (0, 1.5, 0), (0, 1.72, 0), 0.09)]
for name, side in (("Left", 1), ("Right", -1)):
    BONES += [(name + "Shoulder", "Spine2", (0.05 * side, 1.4, 0), (0.16 * side, 1.4, 0), 0.04),
              (name + "Arm", name + "Shoulder", (0.16 * side, 1.4, 0), (0.4 * side, 1.4, 0), 0.04),
              (name + "ForeArm", name + "Arm", (0.4 * side, 1.4, 0), (0.64 * side, 1.4, 0), 0.035),
              (name + "Hand", name + "ForeArm", (0.64 * side, 1.4, 0), (0.8 * side, 1.4, 0), 0.03),
              (name + "UpLeg", "Hips", (0.09 * side, 0.93, 0), (0.09 * side, 0.51, 0), 0.07),
              (name + "Leg", name + "UpLeg", (0.09 * side, 0.51, 0), (0.09 * side, 0.09, 0), 0.05),
              (name + "Foot", name + "Leg", (0.09 * side, 0.09, 0), (0.09 * side, 0.03, 0.14), 0.03)]
names = [bone[0] for bone in BONES]

positions, normals, joints, weights = [], [], [], []
dark, bright = [], []
for joint, (_, _, start, end, half) in enumerate(BONES):
    # Along the box's axis its length, across it its thickness.
    way = [b - a for a, b in zip(start, end)]
    low = [min(a, b) - (0 if abs(w) > 0.05 else half) for a, b, w in zip(start, end, way)]
    high = [max(a, b) + (0 if abs(w) > 0.05 else half) for a, b, w in zip(start, end, way)]
    for axis in range(3):
        for sign in (-1, 1):
            first = len(positions)
            for u, v in ((0, 0), (1, 0), (1, 1), (0, 1)):
                p = [0.0] * 3
                p[axis] = (high if sign > 0 else low)[axis]
                p[(axis + 1) % 3] = (high if u else low)[(axis + 1) % 3]
                p[(axis + 2) % 3] = (high if v else low)[(axis + 2) % 3]
                positions.append(p)
                normals.append([sign if d == axis else 0 for d in range(3)])
                joints.append((joint, 0, 0, 0))
                weights.append((1, 0, 0, 0))
            corners = (0, 1, 2, 0, 2, 3) if sign > 0 else (0, 2, 1, 0, 3, 2)
            (bright if "Arm" in BONES[joint][0] or "Hand" in BONES[joint][0] else dark).extend(first + c for c in corners)

buffer, views, accessors = bytearray(), [], []


def accessor(rows, kind, code="f", bounds=False):
    while len(buffer) % 4:
        buffer.append(0)
    start = len(buffer)
    for row in rows:
        buffer.extend(struct.pack("<%d%s" % (len(row), code), *row))
    views.append({"buffer": 0, "byteOffset": start, "byteLength": len(buffer) - start})
    entry = {"bufferView": len(views) - 1, "componentType": {"f": 5126, "H": 5123}[code], "count": len(rows), "type": kind}
    if bounds:
        entry["min"] = [struct.unpack("<f", struct.pack("<f", min(c)))[0] for c in zip(*rows)]
        entry["max"] = [struct.unpack("<f", struct.pack("<f", max(c)))[0] for c in zip(*rows)]
    accessors.append(entry)
    return len(accessors) - 1


nodes = [{"mesh": 0, "skin": 0, "name": "Body"}]
for name, parent, start, _, _ in BONES:
    origin = BONES[names.index(parent)][2] if parent else (0, 0, 0)
    node = {"name": "mixamorig" + name, "translation": [round(a - b, 6) for a, b in zip(start, origin)]}
    children = [1 + i for i, bone in enumerate(BONES) if bone[1] == name]
    if children:
        node["children"] = children
    nodes.append(node)

attributes = {"POSITION": accessor(positions, "VEC3", bounds=True), "NORMAL": accessor(normals, "VEC3"),
              "JOINTS_0": accessor(joints, "VEC4", "H"), "WEIGHTS_0": accessor(weights, "VEC4")}
inverse = accessor([(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -b[2][0], -b[2][1], -b[2][2], 1) for b in BONES], "MAT4")
gltf = {
    "asset": {"version": "2.0", "generator": "tools/generate_idle_body.py"},
    "scene": 0,
    "scenes": [{"nodes": [0, 1]}],
    "nodes": nodes,
    "materials": [{"name": name, "pbrMetallicRoughness": {"baseColorFactor": [color] * 3 + [1], "metallicFactor": 0}}
                  for name, color in (("Body", 0.01), ("Arms", 0.8))],
    "meshes": [{"primitives": [{"attributes": attributes, "indices": accessor([(i,) for i in part], "SCALAR", "H"), "material": m}
                               for m, part in enumerate((dark, bright))]}],
    "skins": [{"joints": list(range(1, len(BONES) + 1)), "inverseBindMatrices": inverse}],
    "accessors": accessors,
    "bufferViews": views,
    "buffers": [{"byteLength": len(buffer), "uri": "data:application/octet-stream;base64," + base64.b64encode(buffer).decode()}],
}
path = os.path.join(ROOT, "examples", "humanoit_viewer", "test_data", "idle_body.gltf")
with open(path, "w", encoding="utf-8", newline="\n") as file:
    json.dump(gltf, file, indent=1)
    file.write("\n")
