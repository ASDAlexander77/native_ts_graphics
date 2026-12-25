// SDKMESH files, the legacy DirectX SDK's mesh format, which the Xbox ATG samples load through DirectXTK's
// Model::CreateFromSDKMESH. A file is checked as that loader checks it, then its vertex and index buffers, meshes, subsets,
// materials and frames are handed out as they are in the file, to upload. The structures are DirectXTK's SDKMesh.h's.
//
// Imported with `import { SdkMesh } from "../core/sdk_mesh";` (from examples/) and listed as core/sdk_mesh.ts, with
// core/model_bytes.ts, in the example's add_tslang_example sources.

/// <reference path="donut_interop.d.ts" />

import { ModelBytes } from "./model_bytes";

const VERSION: int = 101;
// With PBR materials.
const VERSION_2: int = 200;
const LARGEST: number = 2147483647.0;

// The structures' sizes in bytes, and where their members are.
const HEADER_SIZE: int = 104;
const HEADER_BIG_ENDIAN: int = 4;
const HEADER_HEADER_SIZE: int = 8;
const HEADER_OTHER_SIZE: int = 16;
const HEADER_BUFFERS_SIZE: int = 24;
const HEADER_COUNTS: int = 32;
const HEADER_OFFSETS: int = 56;

const VERTICES_SIZE: int = 288;
const VERTICES_BYTES: int = 8;
const VERTICES_STRIDE: int = 16;
const VERTICES_ELEMENTS: int = 24;
const VERTICES_OFFSET: int = 280;
const ELEMENT_COUNT: int = 32;
const ELEMENT_SIZE: int = 8;
const ELEMENT_UNUSED: int = 17;

const INDICES_SIZE: int = 32;
const INDICES_BYTES: int = 8;
const INDICES_TYPE: int = 16;
const INDICES_OFFSET: int = 24;

const NAME: int = 100;
const TEXTURE_NAME: int = 260;

const MESH_SIZE: int = 224;
const MESH_VERTEX_BUFFER_COUNT: int = 100;
const MESH_VERTEX_BUFFERS: int = 104;
const MESH_INDEX_BUFFER: int = 168;
const MESH_SUBSET_COUNT: int = 172;
const MESH_BOUNDS: int = 180;
const MESH_SUBSETS: int = 208;

const SUBSET_SIZE: int = 144;
const SUBSET_MATERIAL: int = 100;
const SUBSET_PRIMITIVE: int = 104;
const SUBSET_INDEX_START: int = 112;
const SUBSET_INDEX_COUNT: int = 120;
const SUBSET_VERTEX_START: int = 128;
const SUBSET_VERTEX_COUNT: int = 136;

const FRAME_SIZE: int = 184;
const FRAME_MESH: int = 100;
const FRAME_PARENT: int = 104;
const FRAME_MATRIX: int = 116;

const MATERIAL_SIZE: int = 1256;
// Diffuse, normal and specular of version 101; its path is before them.
const MATERIAL_TEXTURES: int = 360;
const MATERIAL_COLORS: int = 1140;
// Of version 200: roughness, metallic and ambient occlusion; albedo; normal; emissive.
const MATERIAL_2_RMA: int = 100;
const MATERIAL_2_EMISSIVE: int = 880;

// What the header counts, in its order; the structures' offsets are in the same.
enum Part {
    VertexBuffers = 0,
    IndexBuffers = 1,
    Meshes = 2,
    Subsets = 3,
    Frames = 4,
    Materials = 5
}

function sizeOf(part: Part): int {
    switch (part) {
        case Part.VertexBuffers:
            return VERTICES_SIZE;
        case Part.IndexBuffers:
            return INDICES_SIZE;
        case Part.Meshes:
            return MESH_SIZE;
        case Part.Subsets:
            return SUBSET_SIZE;
        case Part.Frames:
            return FRAME_SIZE;
    }
    return MATERIAL_SIZE;
}

@final
export class SdkMesh {
    private readonly counts: int[] = [];
    private readonly offsets: int[] = [];

    private constructor(private readonly file: ModelBytes) {}

    // A file in memory (e.g. a BinaryFile's data; byteSize bytes, copied). Null (after printing why) if it isn't valid.
    static load(data: Ref<u8>, byteSize: int): SdkMesh | null {
        const mesh = new SdkMesh(new ModelBytes(data, byteSize));
        const wrong = mesh.check();
        if (wrong != "") {
            console.error(`SdkMesh.load: ${wrong}`);
            return null;
        }
        return mesh;
    }

    // What's wrong with the file, or nothing.
    private check(): string {
        const file = this.file;
        if (file.size < HEADER_SIZE) {
            return "end of file";
        }
        const counts: number[] = [];
        for (let part = 0; part < 6; part++) {
            counts.push(file.unsigned(HEADER_COUNTS + part * 4));
        }
        const headerSize = file.long(HEADER_HEADER_SIZE);
        if (headerSize != HEADER_SIZE + counts[Part.VertexBuffers] * VERTICES_SIZE + counts[Part.IndexBuffers] * INDICES_SIZE) {
            return "not a valid SDKMESH file";
        }
        if (file.size < headerSize) {
            return "end of file";
        }
        if (this.getVersion() != VERSION && this.getVersion() != VERSION_2) {
            return "not a supported SDKMESH version";
        }
        if (file.byte(HEADER_BIG_ENDIAN) != 0) {
            return "big-endian SDKMESH files are not supported";
        }
        const missing = ["no vertex buffers found", "no index buffers found", "no meshes found", "no subsets found", "",
            "no materials found"];
        for (const part of [Part.Meshes, Part.VertexBuffers, Part.IndexBuffers, Part.Subsets, Part.Materials]) {
            if (counts[part] == 0.0) {
                return missing[part] + "";
            }
        }
        for (let part = 0; part < 6; part++) {
            const offset = file.long(HEADER_OFFSETS + part * 8);
            const present = counts[part] > 0.0;
            if (present && !file.fits(offset, counts[part] * sizeOf(<Part>part))) {
                return "end of file";
            }
            this.counts.push(<int>counts[part]);
            this.offsets.push(present ? <int>offset : 0);
        }
        if (!file.fits(headerSize + file.long(HEADER_OTHER_SIZE), file.long(HEADER_BUFFERS_SIZE))) {
            return "end of file";
        }
        const buffers = this.checkBuffers();
        return buffers != "" ? buffers : this.checkMeshes();
    }

    private checkBuffers(): string {
        const file = this.file;
        for (let i = 0; i < this.counts[Part.VertexBuffers]; i++) {
            const at = this.part(Part.VertexBuffers, i);
            const size = file.long(at + VERTICES_BYTES);
            if (size > LARGEST) {
                return "vertex buffer too large";
            }
            if (!file.fits(file.long(at + VERTICES_OFFSET), size)) {
                return "end of file";
            }
            if (this.findElement(i, 0, 0) < 0) {
                return "SV_Position is required";
            }
        }
        for (let i = 0; i < this.counts[Part.IndexBuffers]; i++) {
            const at = this.part(Part.IndexBuffers, i);
            const size = file.long(at + INDICES_BYTES);
            if (size > LARGEST) {
                return "index buffer too large";
            }
            if (!file.fits(file.long(at + INDICES_OFFSET), size)) {
                return "end of file";
            }
            const type = file.int(at + INDICES_TYPE);
            if (type != 0 && type != 1) {
                return "invalid index buffer type found";
            }
        }
        return "";
    }

    private checkMeshes(): string {
        const file = this.file;
        for (let m = 0; m < this.counts[Part.Meshes]; m++) {
            const at = this.part(Part.Meshes, m);
            const subsets = file.unsigned(at + MESH_SUBSET_COUNT);
            if (subsets == 0.0 || file.byte(at + MESH_VERTEX_BUFFER_COUNT) == 0
                || file.unsigned(at + MESH_INDEX_BUFFER) >= this.counts[Part.IndexBuffers]
                || file.unsigned(at + MESH_VERTEX_BUFFERS) >= this.counts[Part.VertexBuffers]) {
                return "invalid mesh found";
            }
            if (!file.fits(file.long(at + MESH_SUBSETS), subsets * 4.0)) {
                return "end of file";
            }
            for (let s = 0; s < subsets; s++) {
                const subset = this.getMeshSubset(m, s);
                if (subset < 0 || subset >= this.counts[Part.Subsets]
                    || file.unsigned(this.part(Part.Subsets, subset) + SUBSET_MATERIAL) >= this.counts[Part.Materials]) {
                    return "invalid mesh found";
                }
                if (file.unsigned(this.part(Part.Subsets, subset) + SUBSET_PRIMITIVE) > 8.0) {
                    return "unsupported primitive type";
                }
            }
        }
        for (let f = 0; f < this.counts[Part.Frames]; f++) {
            const mesh = this.getFrameMesh(f);
            if (mesh != -1 && (mesh < 0 || mesh >= this.counts[Part.Meshes])) {
                return "invalid mesh index found in frame data";
            }
        }
        return "";
    }

    // Where one of a part's structures is.
    private part(part: Part, which: int): int {
        return this.offsets[part] + which * sizeOf(part);
    }

    // Where a vertex element is, -1 if there's none.
    private findElement(vertexBuffer: int, usage: int, usageIndex: int): int {
        const first = this.part(Part.VertexBuffers, vertexBuffer) + VERTICES_ELEMENTS;
        for (let i = 0; i < ELEMENT_COUNT; i++) {
            const at = first + i * ELEMENT_SIZE;
            const type = this.file.byte(at + 4);
            if (this.file.short(at) == 0xFF || type == ELEMENT_UNUSED) {
                break;
            }
            if (this.file.byte(at + 6) == usage && this.file.byte(at + 7) == usageIndex) {
                return at;
            }
        }
        return -1;
    }

    // 101, or 200 for files with PBR materials.
    getVersion(): int {
        return this.file.int(0);
    }

    // Vertex buffers: their data (valid as long as the mesh), size in bytes, stride, vertex count.
    getVertexBufferCount(): int {
        return this.counts[Part.VertexBuffers];
    }

    getVertexBufferData(vertexBuffer: int): Opaque {
        return this.file.at(this.file.int(this.part(Part.VertexBuffers, vertexBuffer) + VERTICES_OFFSET));
    }

    getVertexBufferSize(vertexBuffer: int): int {
        return this.file.int(this.part(Part.VertexBuffers, vertexBuffer) + VERTICES_BYTES);
    }

    getVertexBufferStride(vertexBuffer: int): int {
        return this.file.int(this.part(Part.VertexBuffers, vertexBuffer) + VERTICES_STRIDE);
    }

    getVertexBufferVertexCount(vertexBuffer: int): int {
        return this.file.int(this.part(Part.VertexBuffers, vertexBuffer));
    }

    // The byte offset in a vertex and the D3DDECLTYPE (2 FLOAT3, 1 FLOAT2...) of a vertex element by its
    // D3DDECLUSAGE (0 position, 3 normal, 5 texture coordinates, 6 tangent, 7 binormal, 10 color) and
    // usage index; -1 if the vertices have none.
    getVertexElementOffset(vertexBuffer: int, usage: int, usageIndex: int): int {
        const element = this.findElement(vertexBuffer, usage, usageIndex);
        return element < 0 ? -1 : this.file.short(element + 2);
    }

    getVertexElementType(vertexBuffer: int, usage: int, usageIndex: int): int {
        const element = this.findElement(vertexBuffer, usage, usageIndex);
        return element < 0 ? -1 : this.file.byte(element + 4);
    }

    // Index buffers: their data, size in bytes, index count, and whether the indices are 32-bit (16-bit
    // otherwise).
    getIndexBufferCount(): int {
        return this.counts[Part.IndexBuffers];
    }

    getIndexBufferData(indexBuffer: int): Opaque {
        return this.file.at(this.file.int(this.part(Part.IndexBuffers, indexBuffer) + INDICES_OFFSET));
    }

    getIndexBufferSize(indexBuffer: int): int {
        return this.file.int(this.part(Part.IndexBuffers, indexBuffer) + INDICES_BYTES);
    }

    getIndexBufferIndexCount(indexBuffer: int): int {
        return this.file.int(this.part(Part.IndexBuffers, indexBuffer));
    }

    isIndexBuffer32Bit(indexBuffer: int): boolean {
        return this.file.int(this.part(Part.IndexBuffers, indexBuffer) + INDICES_TYPE) == 1;
    }

    // Meshes: their name, vertex and index buffers, subsets (indices into the file's subsets), and
    // bounding box (center, then extents: 6 floats into dst, Ref of a `let` f32 array element).
    getMeshCount(): int {
        return this.counts[Part.Meshes];
    }

    getMeshName(mesh: int): string {
        return this.file.text(this.part(Part.Meshes, mesh), NAME);
    }

    getMeshVertexBuffer(mesh: int): int {
        return this.file.int(this.part(Part.Meshes, mesh) + MESH_VERTEX_BUFFERS);
    }

    getMeshIndexBuffer(mesh: int): int {
        return this.file.int(this.part(Part.Meshes, mesh) + MESH_INDEX_BUFFER);
    }

    getMeshSubsetCount(mesh: int): int {
        return this.file.int(this.part(Part.Meshes, mesh) + MESH_SUBSET_COUNT);
    }

    getMeshSubset(mesh: int, index: int): int {
        return this.file.int(this.file.int(this.part(Part.Meshes, mesh) + MESH_SUBSETS) + index * 4);
    }

    copyMeshBounds(mesh: int, dst: Ref<f32>) {
        this.file.copy(this.part(Part.Meshes, mesh) + MESH_BOUNDS, 24, <Opaque>dst);
    }

    // Subsets: their material, primitive type (0 triangle list, 1 triangle strip, 2 line list, 3 line
    // strip, 4 point list...), and ranges of their mesh's index and vertex buffers.
    getSubsetMaterial(subset: int): int {
        return this.file.int(this.part(Part.Subsets, subset) + SUBSET_MATERIAL);
    }

    getSubsetPrimitiveType(subset: int): int {
        return this.file.int(this.part(Part.Subsets, subset) + SUBSET_PRIMITIVE);
    }

    getSubsetIndexStart(subset: int): int {
        return this.file.int(this.part(Part.Subsets, subset) + SUBSET_INDEX_START);
    }

    getSubsetIndexCount(subset: int): int {
        return this.file.int(this.part(Part.Subsets, subset) + SUBSET_INDEX_COUNT);
    }

    getSubsetVertexStart(subset: int): int {
        return this.file.int(this.part(Part.Subsets, subset) + SUBSET_VERTEX_START);
    }

    getSubsetVertexCount(subset: int): int {
        return this.file.int(this.part(Part.Subsets, subset) + SUBSET_VERTEX_COUNT);
    }

    // Materials: their name, a texture's file name ("" if none: which 0 diffuse, or albedo in version
    // 200; 1 normal; 2 specular, or roughness / metallic / ambient occlusion in version 200; 3 emissive,
    // version 200 only), and their colors into dst: version 101's diffuse, ambient, specular and
    // emissive (RGBA each) and specular power (17 floats), version 200's alpha (1 float).
    getMaterialCount(): int {
        return this.counts[Part.Materials];
    }

    getMaterialName(material: int): string {
        return this.file.text(this.part(Part.Materials, material), NAME);
    }

    getMaterialTexture(material: int, which: int): string {
        const pbr = this.getVersion() == VERSION_2;
        if (which < 0 || which > (pbr ? 3 : 2)) {
            return "";
        }
        let at = MATERIAL_TEXTURES + which * TEXTURE_NAME;
        if (pbr && which >= 2) {
            at = which == 2 ? MATERIAL_2_RMA : MATERIAL_2_EMISSIVE;
        }
        return this.file.text(this.part(Part.Materials, material) + at, TEXTURE_NAME);
    }

    copyMaterialColors(material: int, dst: Ref<f32>) {
        const floats = this.getVersion() == VERSION_2 ? 1 : 17;
        this.file.copy(this.part(Part.Materials, material) + MATERIAL_COLORS, floats * 4, <Opaque>dst);
    }

    // Frames (the meshes' hierarchy): their name, mesh and parent frame (-1 for none), and transform
    // relative to the parent (16 floats into dst, row-major for mul(vector, matrix) as DirectXMath).
    getFrameCount(): int {
        return this.counts[Part.Frames];
    }

    getFrameName(frame: int): string {
        return this.file.text(this.part(Part.Frames, frame), NAME);
    }

    getFrameMesh(frame: int): int {
        return this.file.int(this.part(Part.Frames, frame) + FRAME_MESH);
    }

    getFrameParent(frame: int): int {
        return this.file.int(this.part(Part.Frames, frame) + FRAME_PARENT);
    }

    copyFrameMatrix(frame: int, dst: Ref<f32>) {
        this.file.copy(this.part(Part.Frames, frame) + FRAME_MATRIX, 64, <Opaque>dst);
    }
}
