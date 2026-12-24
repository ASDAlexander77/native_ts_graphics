"""Writes examples/humanoit_viewer/test_data/cloth_panels.gltf, humanoit_viewer's test of what garments are made of: upright
panels with the materials' names, maps and vertex attributes of a Humanoit export. Above, light woven cloth: open, deep in
a fold (_OCCLUSION) and under another layer (_LAYERCONTACT). Below, a boot's leather and rubber, and metal.

    python tools/generate_cloth_panels.py
"""

import base64
import json
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Material, left, bottom, occlusion and layer contact; each panel is 0.5 m wide and high.
PANELS = [("skirt", -0.8, 0.8, 0, 0), ("skirt", -0.25, 0.8, 0.95, 0), ("skirt", 0.3, 0.8, 0, 0.95),
          ("upper", -0.8, 0.2, 0, 0), ("rubber", -0.25, 0.2, 0, 0), ("whole", 0.3, 0.2, 0, 0),
          ("Character surface", -0.05, 0, 0, 0)]
SIZE = 0.5
# Turned to where metal reflects one of its studio's soft boxes.
METAL_NORMAL = (0.28, 0, 0.96)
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


def png(color, size=4):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = (b"\0" + bytes(color) * size) * size
    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">2I5B", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b"")
    while len(buffer) % 4:
        buffer.append(0)
    views.append({"buffer": 0, "byteOffset": len(buffer), "byteLength": len(data)})
    buffer.extend(data)
    return {"bufferView": len(views) - 1, "mimeType": "image/png"}


def mapped(texture, u, v):
    return {"index": texture, "extensions": {"KHR_texture_transform": {"scale": [u, v]}}}


def material(name, color, roughness, metallic=0, pattern=None):
    result = {"name": name, "doubleSided": True,
              "pbrMetallicRoughness": {"baseColorFactor": list(color) + [1], "metallicFactor": metallic, "roughnessFactor": roughness}}
    if pattern:
        # The exporter's repeats a metre: the pattern's, and the weave's.
        result["pbrMetallicRoughness"]["baseColorTexture"] = mapped(0, *pattern)
        result["normalTexture"] = mapped(1, 50 * 1.625, 61 * 1.625)
    return result


materials = [material("Character surface", (0.02, 0.02, 0.02), 0.9), material("skirt", (0.5, 0.5, 0.5), 0.82, pattern=(6.41, 6.85)),
             material("upper", (0.01, 0.01, 0.01), 0.44), material("rubber", (0.0185, 0.0185, 0.016), 0.89),
             material("whole", (0.58, 0.49, 0.39), 0.19, 0.98)]
primitives = []
quad = accessor([(i,) for i in (0, 1, 2, 0, 2, 3)], "SCALAR", "H")
for name, left, bottom, occlusion, layers in PANELS:
    size = 0.1 if name == "Character surface" else SIZE
    corners = [(0, 0), (size, 0), (size, size), (0, size)]
    attributes = {"POSITION": accessor([(left + x, bottom + y, 0) for x, y in corners], "VEC3", bounds=True),
                  "NORMAL": accessor([METAL_NORMAL if name == "whole" else (0, 0, 1)] * 4, "VEC3"),
                  "TEXCOORD_0": accessor(corners, "VEC2"),
                  "_OCCLUSION": accessor([(occlusion,)] * 4, "SCALAR"),
                  "_LAYERCONTACT": accessor([(occlusion, layers)] * 4, "VEC2")}
    primitives.append({"attributes": attributes, "indices": quad, "material": [m["name"] for m in materials].index(name)})

images = [png((225, 225, 225)), png((128, 128, 255))]
gltf = {
    "asset": {"version": "2.0", "generator": "tools/generate_cloth_panels.py"},
    "extensionsUsed": ["KHR_texture_transform"],
    "scene": 0,
    "scenes": [{"nodes": [0]}],
    "nodes": [{"mesh": 0, "name": "Panels"}],
    "materials": materials,
    "textures": [{"source": 0}, {"source": 1}],
    "images": images,
    "meshes": [{"primitives": primitives}],
    "accessors": accessors,
    "bufferViews": views,
    "buffers": [{"byteLength": len(buffer), "uri": "data:application/octet-stream;base64," + base64.b64encode(buffer).decode()}],
}
path = os.path.join(ROOT, "examples", "humanoit_viewer", "test_data", "cloth_panels.gltf")
with open(path, "w", encoding="utf-8", newline="\n") as file:
    json.dump(gltf, file, indent=1)
    file.write("\n")
