"""Writes nine of examples/humanoit_viewer/test_data's figures of boxes, a box a bone, with their arms out to the sides and
Mixamo's bone names. idle_body.gltf, humanoit_viewer's test of the idle motion, is dark but for the arms: from the side they're
there when they hang. pose_body.gltf, its test of the poses, has toes and bright legs too, and its bones have axes as in
Humanoit's exports: x along the bone (against it in the left leg and the right arm), and z the one it bends about. skirt_body.gltf, its test of a skirt that moves,
is idle_body in a bright skirt down to the knees, which goes with the hips and the thighs.
skin_, swimsuit_, shorts_, leggings_, pyjamas_ and sheer_skirt.gltf, its tests of what's under a skirt, are of a figure of skin in that
skirt, with nothing under it, a swimsuit, short shorts, leggings, pyjamas and see-through
leggings.

    python tools/generate_idle_body.py
"""

import base64
import json
import math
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


def axes(name):
    """The bone's x, y and z axes in pose_body."""
    if "Arm" in name or "Hand" in name or "Shoulder" in name:
        return ((1, 0, 0), (0, 0, -1), (0, 1, 0)) if name.startswith("Left") else ((1, 0, 0), (0, 0, 1), (0, -1, 0))
    if name.startswith("Right"):
        return ((0, -1, 0), (0, 0, 1), (-1, 0, 0))
    return ((0, 1, 0), (0, 0, -1), (-1, 0, 0))


def quaternion(m):
    """Of a rotation with the columns m."""
    trace = m[0][0] + m[1][1] + m[2][2]
    rows = [(1 + 2 * m[0][0] - trace, m[1][0] + m[0][1], m[2][0] + m[0][2], m[1][2] - m[2][1]),
            (m[1][0] + m[0][1], 1 + 2 * m[1][1] - trace, m[2][1] + m[1][2], m[2][0] - m[0][2]),
            (m[2][0] + m[0][2], m[2][1] + m[1][2], 1 + 2 * m[2][2] - trace, m[0][1] - m[1][0]),
            (m[1][2] - m[2][1], m[2][0] - m[0][2], m[0][1] - m[1][0], 1 + trace)]
    row = max(rows, key=lambda r: sum(x * x for x in r))
    size = sum(x * x for x in row) ** 0.5
    return [round(x / size, 6) for x in row]


def write(file_name, bones, posed, skirt=False, skin=False, garment=None, alpha=1, room=0.01):
    # garment: how low the legs of what's worn under the skirt go; 0 for a swimsuit, which has none but goes up to the chest.
    boxes = [(joint, start, end, half) for joint, (_, _, start, end, half) in enumerate(bones)]
    worn = len(boxes)
    if garment is not None:
        boxes += [(joint, start, (end[0], garment, end[2]) if "Leg" in name else end, half + room)
                  for joint, (name, _, start, end, half) in enumerate(bones)
                  if name in (("Hips", "LeftUpLeg", "RightUpLeg") if garment else ("Hips", "Spine", "Spine1", "Spine2"))]
    lit = ("Arm", "Hand", "Leg") if posed else ("Arm", "Hand")
    names = [bone[0] for bone in bones]

    positions, normals, joints, weights = [], [], [], []
    dark, bright, under = [], [], []
    for box, (joint, start, end, half) in enumerate(boxes):
        # Along the box's axis its length, across it its thickness.
        way = [b - a for a, b in zip(start, end)]
        low = [min(a, b) - (0 if abs(w) > 0.05 else half) for a, b, w in zip(start, end, way)]
        high = [max(a, b) + (0 if abs(w) > 0.05 else half) for a, b, w in zip(start, end, way)]
        for axis in range(3):
            for sign in (-1, 1):
                # The hips' skin has places all over.
                count = 8 if skin and box == 0 else 1
                for cell in range(count * count):
                    first = len(positions)
                    for u, v in ((0, 0), (1, 0), (1, 1), (0, 1)):
                        p = [0.0] * 3
                        p[axis] = (high if sign > 0 else low)[axis]
                        for d, t in ((axis + 1) % 3, (cell % count + u) / count), ((axis + 2) % 3, (cell // count + v) / count):
                            p[d] = low[d] if t == 0 else high[d] if t == 1 else low[d] + (high[d] - low[d]) * t
                        positions.append(p)
                        normals.append([sign if d == axis else 0 for d in range(3)])
                        joints.append((joint, 0, 0, 0))
                        weights.append((1, 0, 0, 0))
                    corners = (0, 1, 2, 0, 2, 3) if sign > 0 else (0, 2, 1, 0, 3, 2)
                    (under if box >= worn else bright if any(part in bones[joint][0] for part in lit) else dark).extend(
                        first + c for c in corners)

    if skirt:
        # A cone around the hips, in rows from the waist to the hem.
        rows, sides = (8, 24) if skin else (14, 48)
        first = len(positions)
        for row in range(rows + 1):
            t = row / rows
            for side in range(sides):
                angle = 2 * math.pi * side / sides
                radius = 0.17 + 0.15 * t
                positions.append([radius * math.sin(angle), 1.06 - 0.44 * t, radius * math.cos(angle)])
                length = math.hypot(0.44, 0.15)
                normals.append([math.sin(angle) * 0.44 / length, 0.15 / length, math.cos(angle) * 0.44 / length])
                thigh = min(1, max(0, 1.6 * t - 0.5))
                left = 0.5 + 0.5 * math.sin(angle)
                joints.append((names.index("Hips"), names.index("LeftUpLeg"), names.index("RightUpLeg"), 0))
                weights.append((1 - thigh, thigh * left, thigh * (1 - left), 0))
        dark, bright = dark + bright, []
        for row in range(rows):
            for side in range(sides):
                a, b = first + row * sides + side, first + row * sides + (side + 1) % sides
                bright.extend((a, a + sides, b, b, a + sides, b + sides))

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
    for name, parent, start, _, _ in bones:
        origin = bones[names.index(parent)][2] if parent else (0, 0, 0)
        offset = [a - b for a, b in zip(start, origin)]
        node = {"name": "mixamorig" + name, "translation": [round(x, 6) for x in offset]}
        if posed:
            outer = axes(parent) if parent else ((1, 0, 0), (0, 1, 0), (0, 0, 1))
            node["translation"] = [round(sum(a * b for a, b in zip(offset, axis)), 6) for axis in outer]
            node["rotation"] = quaternion([[sum(a * b for a, b in zip(own, axis)) for axis in outer] for own in axes(name)])
        children = [1 + i for i, bone in enumerate(bones) if bone[1] == name]
        if children:
            node["children"] = children
        nodes.append(node)

    attributes = {"POSITION": accessor(positions, "VEC3", bounds=True), "NORMAL": accessor(normals, "VEC3"),
                  "JOINTS_0": accessor(joints, "VEC4", "H"), "WEIGHTS_0": accessor(weights, "VEC4")}
    matrices = []
    for name, _, start, _, _ in bones:
        x, y, z = axes(name) if posed else ((1, 0, 0), (0, 1, 0), (0, 0, 1))
        matrices.append([v for d in range(3) for v in (x[d], y[d], z[d], 0)]
                        + [0 - sum(a * b for a, b in zip(axis, start)) for axis in (x, y, z)] + [1])
    inverse = accessor(matrices, "MAT4")
    gltf = {
        "asset": {"version": "2.0", "generator": "tools/generate_idle_body.py"},
        "scene": 0,
        "scenes": [{"nodes": [0, 1]}],
        "nodes": nodes,
        "materials": [{"name": name, "pbrMetallicRoughness": {"baseColorFactor": [color] * 3 + [1], "metallicFactor": 0}}
                      for name, color in (("Character surface" if skin else "Body", 0.01), ("Skirt" if skirt else "Arms", 0.8))]
        + ([{"name": "Under", "pbrMetallicRoughness": {"baseColorFactor": [0.2] * 3 + [alpha], "metallicFactor": 0},
             "alphaMode": "OPAQUE" if alpha == 1 else "BLEND"}] if under else []),
        "meshes": [{"primitives": [{"attributes": attributes, "indices": accessor([(i,) for i in part], "SCALAR", "H"), "material": m}
                                   for m, part in enumerate((dark, bright, under)) if part]}],
        "skins": [{"joints": list(range(1, len(bones) + 1)), "inverseBindMatrices": inverse}],
        "accessors": accessors,
        "bufferViews": views,
        "buffers": [{"byteLength": len(buffer), "uri": "data:application/octet-stream;base64," + base64.b64encode(buffer).decode()}],
    }
    path = os.path.join(ROOT, "examples", "humanoit_viewer", "test_data", file_name)
    with open(path, "w", encoding="utf-8", newline="\n") as file:
        json.dump(gltf, file, indent=1)
        file.write("\n")


write("idle_body.gltf", BONES, False)
write("skirt_body.gltf", BONES, False, True)
write("skin_skirt.gltf", BONES, False, True, True)
write("swimsuit_skirt.gltf", BONES, False, True, True, 0)
write("shorts_skirt.gltf", BONES, False, True, True, 0.9)
write("leggings_skirt.gltf", BONES, False, True, True, 0.51)
write("pyjamas_skirt.gltf", BONES, False, True, True, 0.12, 1, 0.045)
write("sheer_skirt.gltf", BONES, False, True, True, 0.51, 0.5)
write("pose_body.gltf", BONES + [(side + "ToeBase", side + "Foot", (x, 0.03, 0.14), (x, 0.03, 0.2), 0.03)
                                 for side, x in (("Left", 0.09), ("Right", -0.09))], True)
