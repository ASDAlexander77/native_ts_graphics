// Meshlet model files: the ".bin" files DirectX-Graphics-Samples' D3D12MeshShaders samples load (their Model::LoadFromFile,
// written by its WavefrontConverter): meshes of vertices, indices, meshlets with their unique vertex indices and packed
// primitives, meshlet subsets and per-meshlet culling data, all in one buffer. A file is checked as that loader checks it, then
// each mesh's data is handed out as the file has it, to upload, with the bounding spheres the loader computes.
//
// Imported with `import { MeshletModel, MeshletModelData } from "../core/meshlet_model";` (from examples/) and listed as
// core/meshlet_model.ts, with core/model_bytes.ts, in the example's add_tslang_example sources.

/// <reference path="donut_interop.d.ts" />

import { ModelBytes } from "./model_bytes";

// getAttributeBuffer's attributes.
export enum MeshletAttribute {
    Position = 0,
    Normal = 1,
    TexCoord = 2,
    Tangent = 3,
    Bitangent = 4
}

// getData's parts of a mesh, in the order of the file's mesh headers but for the attributes, which are after the subsets there.
export enum MeshletModelData {
    Indices = 0,
    IndexSubsets = 1,
    // Vertex count, vertex offset, primitive count, primitive offset: 4 uints.
    Meshlets = 2,
    // Offset and count.
    MeshletSubsets = 3,
    UniqueVertexIndices = 4,
    // Three 10-bit indices a uint.
    PrimitiveIndices = 5,
    CullData = 6
}

// The file's layout: a header, the meshes' headers (accessors, 4 bytes each), the accessors, the buffer views (offset and
// size) and the buffer.
const MAGIC: int = 0x4D53484C; // 'MSHL'
const VERSION: int = 0;
const HEADER_SIZE: int = 24;
const MESH_SIZE: int = 48;
const ACCESSOR_SIZE: int = 20;
const ACCESSOR_ELEMENT: int = 8;
const ACCESSOR_STRIDE: int = 12;
const ACCESSOR_COUNT: int = 16;
const VIEW_SIZE: int = 8;

const ATTRIBUTES: int = 5;
const PARTS: int = 7;
// Where a mesh's header has the attributes, and the parts from the meshlets on.
const FIRST_ATTRIBUTE: int = 2;

const ZERO = <f32>0.0;
const HALF = <f32>0.5;
const ONE = <f32>1.0;

// An attribute's size in bytes: 3 floats, but 2 texture coordinates.
function attributeSize(attribute: int): int {
    return attribute == MeshletAttribute.TexCoord ? 8 : 12;
}

// DirectXMath's XMVector3Length, as its SSE2 path computes it.
function length3(x: f32, y: f32, z: f32): f32 {
    return <f32>Math.sqrt((x * x + z * z) + y * y);
}

@final
class MeshletMesh {
    // The vertex buffers' places in the file, sizes and strides: one per buffer view the attributes use.
    readonly vertices: int[] = [];
    readonly vertexSizes: int[] = [];
    readonly strides: int[] = [];
    vertexCount: int = 0;
    // Each attribute's vertex buffer (-1 for those it hasn't) and byte offset.
    readonly attributeBuffers: int[] = [];
    readonly attributeOffsets: int[] = [];
    indexSize: int = 0;
    // The parts' places, sizes and element counts.
    readonly data: int[] = [];
    readonly dataSizes: int[] = [];
    readonly dataCounts: int[] = [];
    // Center and radius.
    readonly sphere: f32[] = [ZERO, ZERO, ZERO, ZERO];
}

@final
export class MeshletModel {
    private readonly meshes: MeshletMesh[] = [];
    private readonly sphere: f32[] = [ZERO, ZERO, ZERO, ZERO];
    private accessorCount: number = 0.0;
    private viewCount: number = 0.0;
    private bufferSize: number = 0.0;
    private accessors: int = 0;
    private views: int = 0;
    private buffer: int = 0;

    private constructor(private readonly file: ModelBytes) {}

    // A file in memory (byteSize bytes, copied). Null (after printing why) if it isn't valid.
    static load(data: Ref<u8>, byteSize: int): MeshletModel | null {
        const model = new MeshletModel(new ModelBytes(data, byteSize));
        const wrong = model.read();
        if (wrong != "") {
            console.error(`MeshletModel.load: ${wrong}`);
            return null;
        }
        return model;
    }

    // What's wrong with the file, or nothing.
    private read(): string {
        const file = this.file;
        if (file.size < HEADER_SIZE) {
            return "end of file";
        }
        if (file.int(0) != MAGIC) {
            return "not a meshlet model file";
        }
        if (file.int(4) != VERSION) {
            return "not a supported meshlet model version";
        }
        const meshCount = file.unsigned(8);
        this.accessorCount = file.unsigned(12);
        this.viewCount = file.unsigned(16);
        this.bufferSize = file.unsigned(20);
        // The loader reads exactly the header, the metadata and the buffer, then expects the end.
        if (file.size != HEADER_SIZE + meshCount * MESH_SIZE + this.accessorCount * ACCESSOR_SIZE + this.viewCount * VIEW_SIZE
            + this.bufferSize) {
            return "unexpected file size";
        }
        this.accessors = HEADER_SIZE + <int>meshCount * MESH_SIZE;
        this.views = this.accessors + <int>this.accessorCount * ACCESSOR_SIZE;
        this.buffer = this.views + <int>this.viewCount * VIEW_SIZE;
        for (let m = 0; m < meshCount; m++) {
            const mesh = new MeshletMesh();
            const wrong = this.readMesh(HEADER_SIZE + m * MESH_SIZE, mesh);
            if (wrong != "") {
                return wrong;
            }
            this.meshes.push(mesh);
        }
        // The loader's bounding spheres: of each mesh's positions, and all of them merged.
        for (let m = 0; m < this.meshes.length; m++) {
            this.measure(this.meshes[m]);
            if (m == 0) {
                for (let i = 0; i < 4; i++) {
                    this.sphere[i] = this.meshes[m].sphere[i];
                }
            } else {
                this.merge(this.meshes[m].sphere);
            }
        }
        return "";
    }

    // Where the buffer view of an accessor starts, -1 if it isn't in the file.
    private viewOf(accessor: int): int {
        if (accessor < 0 || accessor >= this.accessorCount) {
            return -1;
        }
        const view = this.file.unsigned(this.accessors + accessor * ACCESSOR_SIZE);
        if (view >= this.viewCount) {
            return -1;
        }
        const at = this.views + <int>view * VIEW_SIZE;
        const offset = this.file.unsigned(at);
        if (offset + this.file.unsigned(at + 4) > this.bufferSize) {
            return -1;
        }
        return at;
    }

    private readMesh(header: int, mesh: MeshletMesh): string {
        const file = this.file;
        const outside = "an accessor or buffer view out of range";
        for (let part = 0; part < PARTS; part++) {
            const accessor = file.int(header + (part < FIRST_ATTRIBUTE ? part : part + ATTRIBUTES) * 4);
            // The attributes are checked before what is after them.
            if (part == FIRST_ATTRIBUTE) {
                const wrong = this.readAttributes(header, mesh);
                if (wrong != "") {
                    return wrong;
                }
            }
            const view = this.viewOf(accessor);
            if (view < 0) {
                return outside;
            }
            const at = this.accessors + accessor * ACCESSOR_SIZE;
            if (part == MeshletModelData.Indices) {
                mesh.indexSize = file.int(at + ACCESSOR_ELEMENT);
            }
            mesh.data.push(this.buffer + file.int(view));
            mesh.dataSizes.push(file.int(view + 4));
            mesh.dataCounts.push(file.int(at + ACCESSOR_COUNT));
        }
        if (mesh.attributeBuffers[MeshletAttribute.Position] < 0 || mesh.vertexCount == 0) {
            return "a mesh without vertex positions";
        }
        return "";
    }

    // A vertex buffer per buffer view the attributes use, in the order first used.
    private readAttributes(header: int, mesh: MeshletMesh): string {
        const file = this.file;
        const used: int[] = [];
        for (let a = 0; a < ATTRIBUTES; a++) {
            mesh.attributeBuffers.push(-1);
            mesh.attributeOffsets.push(0);
            const accessor = file.int(header + (FIRST_ATTRIBUTE + a) * 4);
            if (accessor == -1) {
                continue;
            }
            const view = this.viewOf(accessor);
            if (view < 0) {
                return "an accessor or buffer view out of range";
            }
            let slot = 0;
            while (slot < used.length && used[slot] != view) {
                slot++;
            }
            if (slot == used.length) {
                const stride = file.int(this.accessors + accessor * ACCESSOR_SIZE + ACCESSOR_STRIDE);
                if (stride <= 0) {
                    return "vertex stride 0";
                }
                const size = file.int(view + 4);
                used.push(view);
                mesh.vertices.push(this.buffer + file.int(view));
                mesh.vertexSizes.push(size);
                mesh.strides.push(stride);
                mesh.vertexCount = (size - size % stride) / stride;
            }
            // D3D12_APPEND_ALIGNED_ELEMENT offsets: the sizes of the attributes before it in its buffer.
            for (let before = 0; before < a; before++) {
                if (mesh.attributeBuffers[before] == slot) {
                    mesh.attributeOffsets[a] += attributeSize(before);
                }
            }
            mesh.attributeBuffers[a] = slot;
        }
        return "";
    }

    // DirectXCollision's BoundingSphere::CreateFromPoints: the farthest apart of the least and greatest points along x, y and z
    // span the first sphere, which grows to take in the points outside it.
    private measure(mesh: MeshletMesh) {
        const file = this.file;
        const buffer = mesh.attributeBuffers[MeshletAttribute.Position];
        const first = mesh.vertices[buffer] + mesh.attributeOffsets[MeshletAttribute.Position];
        const stride = mesh.strides[buffer];
        const count = mesh.vertexCount;
        const least: int[] = [first, first, first];
        const greatest: int[] = [first, first, first];
        for (let i = 1; i < count; i++) {
            const p = first + i * stride;
            for (let axis = 0; axis < 3; axis++) {
                const value = file.float(p + axis * 4);
                if (value < file.float(least[axis] + axis * 4)) {
                    least[axis] = p;
                }
                if (value > file.float(greatest[axis] + axis * 4)) {
                    greatest[axis] = p;
                }
            }
        }
        const spans: f32[] = [];
        for (let axis = 0; axis < 3; axis++) {
            const a = greatest[axis];
            const b = least[axis];
            spans.push(length3(file.float(a) - file.float(b), file.float(a + 4) - file.float(b + 4), file.float(a + 8) - file.float(b + 8)));
        }
        const wide = spans[0] > spans[1] ? 0 : 1;
        const widest = spans[wide] > spans[2] ? wide : 2;

        // XMVectorLerp(a, b, 0.5).
        const center: f32[] = [];
        for (let i = 0; i < 3; i++) {
            const a = file.float(greatest[widest] + i * 4);
            center.push(a + HALF * (file.float(least[widest] + i * 4) - a));
        }
        let radius = spans[widest] * HALF;
        for (let i = 0; i < count; i++) {
            const p = first + i * stride;
            const x = file.float(p) - center[0];
            const y = file.float(p + 4) - center[1];
            const z = file.float(p + 8) - center[2];
            const distance = length3(x, y, z);
            if (distance > radius) {
                radius = (radius + distance) * HALF;
                // (A quotient of two f32 is a double: it's made f32 again.)
                const scale = ONE - <f32>(radius / distance);
                center[0] = center[0] + scale * x;
                center[1] = center[1] + scale * y;
                center[2] = center[2] + scale * z;
            }
        }
        for (let i = 0; i < 3; i++) {
            mesh.sphere[i] = center[i];
        }
        mesh.sphere[3] = radius;
    }

    // DirectXCollision's BoundingSphere::CreateMerged, of the model's and another.
    private merge(other: f32[]) {
        const mine = this.sphere;
        const between: f32[] = [other[0] - mine[0], other[1] - mine[1], other[2] - mine[2]];
        const distance = length3(between[0], between[1], between[2]);
        const a = mine[3];
        const b = other[3];
        if (a + b >= distance) {
            if (a - b >= distance) {
                return;
            }
            if (b - a >= distance) {
                for (let i = 0; i < 4; i++) {
                    mine[i] = other[i];
                }
                return;
            }
        }
        const least = -a < distance - b ? -a : distance - b;
        const greatest = a > distance + b ? a : distance + b;
        const radius = (greatest - least) * HALF;
        for (let i = 0; i < 3; i++) {
            mine[i] = mine[i] + <f32>(between[i] / distance) * (radius + least);
        }
        mine[3] = radius;
    }

    getMeshCount(): int {
        return this.meshes.length;
    }

    // A mesh's vertex buffers (data valid as long as the model, size in bytes, stride) and vertex count.
    getVertexBufferCount(mesh: int): int {
        return this.meshes[mesh].vertices.length;
    }

    getVertexBufferData(mesh: int, vertexBuffer: int): Opaque {
        return this.file.at(this.meshes[mesh].vertices[vertexBuffer]);
    }

    getVertexBufferSize(mesh: int, vertexBuffer: int): int {
        return this.meshes[mesh].vertexSizes[vertexBuffer];
    }

    getVertexBufferStride(mesh: int, vertexBuffer: int): int {
        return this.meshes[mesh].strides[vertexBuffer];
    }

    // Copies a vertex buffer into dst (getVertexBufferSize bytes; Ref of a `let` array element).
    copyVertexBuffer(mesh: int, vertexBuffer: int, dst: Opaque) {
        this.file.copy(this.meshes[mesh].vertices[vertexBuffer], this.meshes[mesh].vertexSizes[vertexBuffer], dst);
    }

    getVertexCount(mesh: int): int {
        return this.meshes[mesh].vertexCount;
    }

    // The vertex buffer an attribute is in, -1 if the mesh hasn't it; its byte offset.
    getAttributeBuffer(mesh: int, attribute: MeshletAttribute): int {
        return this.meshes[mesh].attributeBuffers[attribute];
    }

    getAttributeOffset(mesh: int, attribute: MeshletAttribute): int {
        return this.meshes[mesh].attributeOffsets[attribute];
    }

    // Bytes per index (2 or 4) of the mesh's indices and unique vertex indices.
    getIndexSize(mesh: int): int {
        return this.meshes[mesh].indexSize;
    }

    // A part of a mesh: its data (valid as long as the model), size in bytes and element count.
    getData(mesh: int, which: MeshletModelData): Opaque {
        return this.file.at(this.meshes[mesh].data[which]);
    }

    getDataSize(mesh: int, which: MeshletModelData): int {
        return this.meshes[mesh].dataSizes[which];
    }

    getDataCount(mesh: int, which: MeshletModelData): int {
        return this.meshes[mesh].dataCounts[which];
    }

    // Copies a part of a mesh into dst (getDataSize bytes; Ref of a `let` array element).
    copyData(mesh: int, which: MeshletModelData, dst: Opaque) {
        this.file.copy(this.meshes[mesh].data[which], this.meshes[mesh].dataSizes[which], dst);
    }

    // The bounding sphere (center, radius: 4 floats into dst) of a mesh, or with mesh -1 of the model.
    copyBoundingSphere(mesh: int, dst: Ref<f32>) {
        for (let i = 0; i < 4; i++) {
            Deref(dst[i]) = mesh < 0 ? this.sphere[i] : this.meshes[mesh].sphere[i];
        }
    }
}
