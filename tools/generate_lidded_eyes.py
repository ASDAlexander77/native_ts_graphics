"""Writes examples/humanoit_viewer/test_data/lidded_eyes.gltf, humanoit_viewer's test of the wet eyes: two balls of
Humanoit's material for eyes behind a dark sheet of its skin with an opening before each, which the morph targets
"eyeBlinkLeft" and "eyeBlinkRight" close. And makeup_face.gltf, its test of the makeup: the same with a sheet
below them that "jawOpen" tears along a mouth. And fold_face.gltf, its test of what expressions do to the skin: a lighter one
whose other expressions move nothing. And relief_eyes.gltf and creator_eyes.gltf, lidded_eyes.gltf with the irises as
Humanoit's newer exports have them: their relief a normal map, their size, depth and wetness in glTF's extensions; the
second as those with Epic's irises.

    python tools/generate_lidded_eyes.py
"""

import base64
import json
import math
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EYE_X, EYE_Y, EYE_Z, RADIUS = 0.032, 1.57, 0.1, 0.0131
OPEN_X, OPEN_Y = 0.0105, 0.0045
SHEET_Z = EYE_Z + RADIUS + 0.0005
RINGS, SECTORS = 6, 64
MOUTH_X, MOUTH_Y = 0.026, 1.496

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


def mouth():
    positions, drops, indices = [], [], []
    columns, rows = 64, 24
    for part, (top, bottom) in enumerate(((EYE_Y - EYE_X, MOUTH_Y), (MOUTH_Y, MOUTH_Y - 0.05))):
        base = len(positions)
        for r in range(rows + 1):
            y = top + (bottom - top) * r / rows
            for s in range(columns + 1):
                x = 2 * EYE_X * (2 * s / columns - 1)
                positions.append((x, y, SHEET_Z))
                wide = max(0, 1 - (x / MOUTH_X) ** 2) if part else 0
                drops.append((0, -0.012 * wide * (1 - r / rows), 0))
                if r < rows and s < columns:
                    p, q = base + r * (columns + 1) + s, base + (r + 1) * (columns + 1) + s
                    indices += [p, q, p + 1, p + 1, q, q + 1]
    return {"attributes": {"POSITION": accessor(positions, "VEC3", bounds=True),
                           "NORMAL": accessor([(0, 0, 1)] * len(positions), "VEC3")},
            "indices": accessor(indices, "SCALAR", 5123, "H"), "material": 0,
            "targets": [{"POSITION": accessor(drops, "VEC3", bounds=True)}]}


def material(name, color):
    return {"name": name, "pbrMetallicRoughness": {"baseColorFactor": [color] * 3 + [1], "metallicFactor": 0}}


def png(size, texel):
    """A square image of RGB texels, 0 to 1 at the texels' middles."""
    rows = bytearray()
    for y in range(size):
        rows.append(0)
        for x in range(size):
            rows += bytes(max(0, min(255, int(255 * c + 0.5))) for c in texel(x, y))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b""))


def relief_eye(ior):
    """The eyes' material, its images, and the views of those: a gray iris of 7.4 mm whose fibers are only relief."""
    size, radius = 256, 7.4

    def place(x, y, n):
        return ((x + 0.5) / n - 0.5) * 26.18, ((y + 0.5) / n - 0.5) * 26.18 + 1.18

    def height(x, y):
        u, v = place(x, y, size)
        r = math.hypot(u, v) / radius
        return 0.5 * math.sin(44 * math.atan2(v, u)) * max(0, 1 - ((r - 0.6) / 0.4) ** 4)

    def normal(x, y):
        n = (height(x - 1, y) - height(x + 1, y), height(x, y - 1) - height(x, y + 1), 1)
        return [0.5 + 0.5 * c / math.hypot(*n) for c in n]

    def mask(x, y):
        u, v = place(x, y, 64)
        return 0, max(0, 1 - (u * u + v * v) / radius ** 2), 0

    images = [png(size, lambda x, y: (0.6, 0.6, 0.6)), png(size, normal), png(64, mask)]
    return images, {
        "name": "Cornea and iris",
        "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": 0, "roughnessFactor": 0.35},
        "normalTexture": {"index": 1, "scale": 0.32},
        "extensions": {
            "KHR_materials_clearcoat": {"clearcoatFactor": 0.89, "clearcoatRoughnessFactor": 0.06},
            "KHR_materials_ior": {"ior": ior},
            "KHR_materials_transmission": {"transmissionFactor": 0.12, "transmissionTexture": {"index": 2}},
            "KHR_materials_volume": {"thicknessFactor": 0.00415, "thicknessTexture": {"index": 2}},
        },
    }


def write(name, skin, face, still=(), ior=0):
    del buffer[:], views[:], accessors[:]
    lids = sheet()
    if still:
        # Without a buffer view, all of it is 0.
        accessors.append({"componentType": 5126, "count": accessors[lids["attributes"]["POSITION"]]["count"], "type": "VEC3",
                          "min": [0, 0, 0], "max": [0, 0, 0]})
        lids["targets"] += [{"POSITION": len(accessors) - 1}] * len(still)
    names = ["eyeBlinkLeft", "eyeBlinkRight", *still]
    meshes = [
        {"primitives": [lids], "weights": [0] * len(names), "extras": {"targetNames": names}},
        {"primitives": [ball((EYE_X, EYE_Y, EYE_Z))]},
        {"primitives": [ball((-EYE_X, EYE_Y, EYE_Z))]},
    ]
    nodes = [{"mesh": 0, "name": "Lids"}, {"mesh": 1, "name": "Left eye"}, {"mesh": 2, "name": "Right eye"}]
    if face:
        meshes.append({"primitives": [mouth()], "weights": [0], "extras": {"targetNames": ["jawOpen"]}})
        nodes.append({"mesh": 3, "name": "Mouth"})
    images, eye = relief_eye(ior) if ior else ([], material("Cornea and iris", 0.7))
    images = [{"mimeType": "image/png", "bufferView": view(image)} for image in images]
    gltf = {
        "asset": {"version": "2.0", "generator": "tools/generate_lidded_eyes.py"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes)))}],
        "nodes": nodes,
        "materials": [material("Character surface", skin), eye],
        "meshes": meshes,
        "accessors": accessors,
        "bufferViews": views,
        "buffers": [{"byteLength": len(buffer),
                     "uri": "data:application/octet-stream;base64," + base64.b64encode(buffer).decode()}],
    }
    if images:
        gltf["images"] = images
        gltf["textures"] = [{"source": i} for i in range(len(images))]
        gltf["extensionsUsed"] = list(eye["extensions"])
    path = os.path.join(ROOT, "examples", "humanoit_viewer", "test_data", name)
    with open(path, "w", encoding="utf-8", newline="\n") as file:
        json.dump(gltf, file, indent=1)
        file.write("\n")


write("lidded_eyes.gltf", 0.01, False)
write("makeup_face.gltf", 0.05, True)
write("fold_face.gltf", 0.4, True, ("browInnerUp", "mouthSmileLeft", "mouthSmileRight", "eyeSquintLeft", "eyeSquintRight"))
write("relief_eyes.gltf", 0.01, False, ior=1.336)
write("creator_eyes.gltf", 0.01, False, ior=1.41)
