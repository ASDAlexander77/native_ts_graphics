"""Writes examples/humanoit_viewer/test_data's movements, humanoit_viewer's test of them: binary FBX files with a T-posed skeleton
of Mixamo's bone names, whose arms have axes of their own (y along the bone, by a PreRotation). Both take the hips 3 metres to the
left. raise.fbx has the arms go up; it's in centimetres, of version 7400, its arrays as they are. motions.zip has it too, and
kneel.fbx, whose shins go back: in metres, of version 7700, its arrays compressed.

    python tools/generate_motion_fbx.py
"""

import os
import struct
import zipfile
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TICKS = 46186158000
SECONDS = 2

# Name, parent, where it starts (metres), and its PreRotation about z.
BONES = [("Hips", None, (0, 0.95, 0), 0), ("Spine", "Hips", (0, 1.02, 0), 0), ("Spine1", "Spine", (0, 1.12, 0), 0),
         ("Spine2", "Spine1", (0, 1.25, 0), 0), ("Neck", "Spine2", (0, 1.42, 0), 0), ("Head", "Neck", (0, 1.5, 0), 0)]
for name, side in (("Left", 1), ("Right", -1)):
    BONES += [(name + "Shoulder", "Spine2", (0.05 * side, 1.4, 0), 0), (name + "Arm", name + "Shoulder", (0.16 * side, 1.4, 0), -90 * side),
              (name + "ForeArm", name + "Arm", (0.4 * side, 1.4, 0), 0), (name + "Hand", name + "ForeArm", (0.64 * side, 1.4, 0), 0),
              (name + "UpLeg", "Hips", (0.09 * side, 0.93, 0), 0), (name + "Leg", name + "UpLeg", (0.09 * side, 0.51, 0), 0),
              (name + "Foot", name + "Leg", (0.09 * side, 0.09, 0), 0)]


class Array:
    def __init__(self, code, values):
        self.code, self.values = code, values


class Long(int):
    pass


def encode(value, packed):
    if isinstance(value, Array):
        data = struct.pack("<%d%s" % (len(value.values), {"l": "q", "f": "f"}[value.code]), *value.values)
        stored = zlib.compress(data) if packed else data
        return value.code.encode() + struct.pack("<III", len(value.values), int(packed), len(stored)) + stored
    if isinstance(value, Long):
        return b"L" + struct.pack("<q", value)
    if isinstance(value, int):
        return b"I" + struct.pack("<i", value)
    if isinstance(value, float):
        return b"D" + struct.pack("<d", value)
    data = value.encode()
    return b"S" + struct.pack("<I", len(data)) + data


def node(name, properties, children, start, version):
    """The bytes of a node that starts there in the file."""
    head = "<QQQ" if version >= 7500 else "<III"
    values = b"".join(encode(p, version >= 7500) for p in properties)
    title = bytes([len(name)]) + name.encode()
    body = values
    first = start + struct.calcsize(head) + len(title)
    for child in children:
        body += node(*child, first + len(body), version)
    if children:
        body += bytes(struct.calcsize(head) + 1)
    return struct.pack(head, first + len(body), len(properties), len(values)) + title + body


def movement(version, unit, turns):
    """turns: by the bone, the axis and the degrees it has turned about it at the end."""
    names = [bone[0] for bone in BONES]
    objects, links = [], []
    ident = {name: Long(1000 + i) for i, name in enumerate(names)}
    layer, last = Long(10), [2000]

    def fresh():
        last[0] += 1
        return Long(last[0])

    def curves(kind, name, keys):
        """keys: the values of x, y and z, at the start and at the end."""
        mover = fresh()
        objects.append(("AnimationCurveNode", [mover, kind + "\0\x01AnimCurveNode", ""], []))
        links.append(("C", ["OO", mover, layer], []))
        links.append(("C", ["OP", mover, ident[name], "Lcl Translation" if kind == "T" else "Lcl Rotation"], []))
        for axis, ends in zip("XYZ", keys):
            curve = fresh()
            objects.append(("AnimationCurve", [curve, "\0\x01AnimCurve", ""],
                            [("KeyTime", [Array("l", [0, SECONDS * TICKS])], []), ("KeyValueFloat", [Array("f", ends)], [])]))
            links.append(("C", ["OP", curve, mover, "d|" + axis], []))

    for name, parent, start, before in BONES:
        outer = BONES[names.index(parent)] if parent else (None, None, (0, 0, 0), 0)
        # The bones below an arm have its axes.
        frame = -90 if name in ("LeftForeArm", "LeftHand") else 90 if name in ("RightForeArm", "RightHand") else 0
        x, y, z = [(a - b) * unit for a, b in zip(start, outer[2])]
        offset = {0: (x, y, z), -90: (-y, x, z), 90: (y, -x, z)}[frame]
        rows = [("P", ["Lcl Translation", "Lcl Translation", "", "A"] + [float(v) for v in offset], [])]
        if before:
            rows.append(("P", ["PreRotation", "Vector3D", "Vector", "", 0.0, 0.0, float(before)], []))
        objects.append(("Model", [ident[name], "mixamorig:" + name + "\0\x01Model", "LimbNode"], [("Properties70", [], rows)]))
        links.append(("C", ["OO", ident[name], ident[parent] if parent else Long(0)], []))
        if name in turns:
            axis, degrees = turns[name]
            curves("R", name, [(0, degrees if a == axis else 0) for a in range(3)])
    curves("T", "Hips", [(0, 3 * unit), (0.95 * unit, 0.95 * unit), (0, 0)])
    objects.append(("AnimationLayer", [layer, "BaseLayer\0\x01AnimLayer", ""], []))

    settings = ("GlobalSettings", [], [("Properties70", [], [("P", ["UpAxis", "int", "Integer", "", 1], [])])])
    out = b"Kaydara FBX Binary  \0\x1a\0" + struct.pack("<I", version)
    for top in (settings, ("Objects", [], objects), ("Connections", [], links)):
        out += node(*top, len(out), version)
    return out + bytes(25 if version >= 7500 else 13)


raise_arms = movement(7400, 100, {"LeftArm": (2, 90), "RightArm": (2, -90)})
kneel = movement(7700, 1, {"LeftLeg": (0, 90), "RightLeg": (0, 90)})
folder = os.path.join(ROOT, "examples", "humanoit_viewer", "test_data")
with open(os.path.join(folder, "raise.fbx"), "wb") as file:
    file.write(raise_arms)
with zipfile.ZipFile(os.path.join(folder, "motions.zip"), "w", zipfile.ZIP_DEFLATED) as archive:
    for name, data in (("raise.fbx", raise_arms), ("kneel.fbx", kneel)):
        archive.writestr(zipfile.ZipInfo("Test/" + name, (2026, 1, 1, 0, 0, 0)), data, zipfile.ZIP_DEFLATED)
