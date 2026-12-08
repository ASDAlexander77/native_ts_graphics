// The Golden Line's RTX showcase (-rtx; not part of the original page): the lineside structures in the ray-tracing
// scene, for the reflection rays only (the cascades keep casting their shadows): the viaducts' and bridges' pieces and
// the towns' buildings (StructureCore's meshes placed alone at a zRef, ST_BUILT_FLOATS a vertex), each a BLAS built
// when it streams in, its hit records (golden_line_rtxhitdata.hlsli's rtxStructureSurface) in a range of one pool. The
// instanced prefabs (sleepers, stones, farmhouses, the lineside items) are left out. See
// docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md.
//
// Imported with `import { RtxStructures } from "./golden_line_rtxstructures";` (from examples/golden_line/).

import { AccelStructBuildFlags, App, CommandList, SceneAccelStructs, TriangleBlas } from "../../core/donut";
import { octEncode, packRgb8 } from "./golden_line_rtxterrain";
import { ST_BUILT_FLOATS } from "./golden_line_structurecore";

// The hit records' pool: a table of RTX_STRUCT_SLOTS entries (uint4: a mesh's vertex records' and indices' byte offsets
// in the pool), then the records, a range per mesh: per vertex its albedo (RGB8) and normal (octahedral), then its indices.
// An instance's payload is its mesh's table entry. Sizes from the ride (measured 2026-12-08 over a 40000-frame director
// run: at most 40 meshes alive, 68224 vertices a mesh, 496490 vertices and 249366 triangles alive, 7 MB of records),
// with room for the TLAS's hold and the ranges' fragmentation.
export const RTX_STRUCT_SLOTS: int = 128;
const STRUCT_TABLE_BYTES: int = RTX_STRUCT_SLOTS * 16;
const STRUCT_POOL_BYTES: int = 32 * 1024 * 1024;
// a freed entry or range is reused only after this many more TLAS builds (frames in flight may still trace its mesh)
const STRUCT_HOLD_BUILDS: int = 8;

/** One placed mesh in the ray-tracing scene: its BLAS, the buffers it was built from, its table entry and records' range. */
@final
class RtxStructureMesh {
    constructor(public id: int, public slot: int, public at: int, public bytes: int, public blas: TriangleBlas,
        public vertexBuffer: BufferHandle, public indexBuffer: BufferHandle) {
    }
}

/** The structures' BLASes and hit records, and their instances each frame. */
@final
export class RtxStructures {
    private app: App;
    private pool: BufferHandle;
    private meshes: RtxStructureMesh[] = [];
    private slotOwner: int[] = [];
    private slotLastBuild: int[] = [];
    // the pool's free ranges (byte offset, bytes; sorted by offset, neighbours merged), and those freed but still held
    // (offset, bytes, the build they were freed after)
    private freeAt: int[] = [];
    private freeBytes: int[] = [];
    private heldAt: int[] = [];
    private heldBytes: int[] = [];
    private heldBuild: int[] = [];
    private builds: int = 0;
    // the instances in the last TLAS, the meshes built, the table entries reused within the hold (-test's and the log's)
    instances: int = 0;
    built: int = 0;
    slotsReusedEarly: int = 0;

    constructor(app: App) {
        this.app = app;
        this.pool = app.createRawBuffer(STRUCT_POOL_BYTES, "RtxStructureHit");
        for (let s = 0; s < RTX_STRUCT_SLOTS; s++) {
            this.slotOwner.push(-1);
            this.slotLastBuild.push(-STRUCT_HOLD_BUILDS);
        }
        this.freeAt.push(STRUCT_TABLE_BYTES);
        this.freeBytes.push(STRUCT_POOL_BYTES - STRUCT_TABLE_BYTES);
    }

    /** The hit records (for the shaders' binding sets). */
    hitBuffer(): BufferHandle {
        return this.pool;
    }

    /** A range of bytes (a multiple of 16) from the free ranges, first fit; -1 if none fits. */
    private allocate(bytes: int): int {
        for (let k = 0; k < this.freeAt.length; k++) {
            if (this.freeBytes[k] >= bytes) {
                const at = this.freeAt[k];
                this.freeAt[k] += bytes;
                this.freeBytes[k] -= bytes;
                if (this.freeBytes[k] == 0) {
                    this.freeAt.splice(k, 1);
                    this.freeBytes.splice(k, 1);
                }
                return at;
            }
        }
        return -1;
    }

    /** A range back among the free ones (in offset order, merged with its neighbours). */
    private release(at: int, bytes: int) {
        let k = 0;
        while (k < this.freeAt.length && this.freeAt[k] < at) {
            k++;
        }
        this.freeAt.splice(k, 0, at);
        this.freeBytes.splice(k, 0, bytes);
        if (k + 1 < this.freeAt.length && this.freeAt[k] + this.freeBytes[k] == this.freeAt[k + 1]) {
            this.freeBytes[k] += this.freeBytes[k + 1];
            this.freeAt.splice(k + 1, 1);
            this.freeBytes.splice(k + 1, 1);
        }
        if (k > 0 && this.freeAt[k - 1] + this.freeBytes[k - 1] == this.freeAt[k]) {
            this.freeBytes[k - 1] += this.freeBytes[k];
            this.freeAt.splice(k, 1);
            this.freeBytes.splice(k, 1);
        }
    }

    /** The held ranges whose hold is over, free again. */
    private releaseHeld() {
        let k = 0;
        while (k < this.heldAt.length) {
            if (this.builds - this.heldBuild[k] >= STRUCT_HOLD_BUILDS) {
                this.release(this.heldAt[k], this.heldBytes[k]);
                this.heldAt.splice(k, 1);
                this.heldBytes.splice(k, 1);
                this.heldBuild.splice(k, 1);
            } else {
                k++;
            }
        }
    }

    /**
     * A placed mesh streamed in (StructureCore.isPlacedMesh): its vertices (ST_BUILT_FLOATS each: position, normal, uv,
     * colour, info) and indices into a BLAS, a table entry and a range of hit records, recorded into commandList. Throws
     * if no entry is free or the records don't fit the pool.
     */
    addMesh(commandList: CommandList, id: int, vertices: f32[], indices: int[]) {
        const app = this.app;
        const vertexCount: int = Math.floor(vertices.length / ST_BUILT_FLOATS);
        // the free entry longest out of the TLASes
        let pick = -1;
        for (let s = 0; s < RTX_STRUCT_SLOTS; s++) {
            if (this.slotOwner[s] < 0 && (pick < 0 || this.slotLastBuild[s] < this.slotLastBuild[pick])) {
                pick = s;
            }
        }
        if (pick < 0) {
            throw new Error(`-rtx: more than ${RTX_STRUCT_SLOTS} structure meshes alive (their hit records)`);
        }
        // the records' range: the vertex records (8 bytes each), then the indices, 16-byte aligned
        const recordBytes: int = vertexCount * 8;
        const bytes: int = Math.floor((recordBytes + indices.length * 4 + 15) / 16) * 16;
        this.releaseHeld();
        const at = this.allocate(bytes);
        if (at < 0) {
            throw new Error(`-rtx: structure mesh ${id}'s hit records (${bytes} bytes) don't fit the pool (${STRUCT_POOL_BYTES} bytes)`);
        }
        if (this.builds - this.slotLastBuild[pick] < STRUCT_HOLD_BUILDS) {
            this.slotsReusedEarly++;
        }
        this.slotOwner[pick] = id;
        // the hit records and the table entry
        const records: int[] = [];
        for (let v = 0; v < vertexCount; v++) {
            const o = v * ST_BUILT_FLOATS;
            records.push(packRgb8(vertices[o + 8], vertices[o + 9], vertices[o + 10]));
            records.push(octEncode(vertices[o + 3], vertices[o + 4], vertices[o + 5]));
        }
        commandList.writeBufferAt(this.pool, at, Ref(records[0]), records.length * 4);
        commandList.writeBufferAt(this.pool, at + recordBytes, Ref(indices[0]), indices.length * 4);
        const entry: int[] = [at, at + recordBytes, 0, 0];
        commandList.writeBufferAt(this.pool, pick * 16, Ref(entry[0]), 16);
        // the BLAS
        const vertexBuffer = app.createAccelStructInputBuffer(vertices.length * 4, "RtxStructureVertices");
        const indexBuffer = app.createAccelStructInputBuffer(indices.length * 4, "RtxStructureIndices");
        commandList.writeBuffer(vertexBuffer, Ref(vertices[0]), vertices.length * 4);
        commandList.writeBuffer(indexBuffer, Ref(indices[0]), indices.length * 4);
        const blas = app.createEmptyTriangleBlas("RtxStructure");
        blas.addGeometry(indexBuffer, 0, indices.length, vertexBuffer, 0, vertexCount, ST_BUILT_FLOATS * 4, null);
        if (blas.build(app, commandList, AccelStructBuildFlags.PreferFastTrace) == 0) {
            throw new Error(`-rtx: structure mesh ${id}'s acceleration structure can't be built`);
        }
        this.meshes.push(new RtxStructureMesh(id, pick, at, bytes, blas, vertexBuffer, indexBuffer));
        this.built++;
    }

    /**
     * A mesh freed (none if it wasn't a placed one): its BLAS and buffers released (the TLAS holds the BLAS for the frames
     * in flight), its entry and records' range free once the TLASes that may reference them are past.
     */
    removeMesh(id: int) {
        for (let k = 0; k < this.meshes.length; k++) {
            const m = this.meshes[k];
            if (m.id == id) {
                this.app.releaseObject(m.blas.handle);
                this.app.releaseResource(m.vertexBuffer);
                this.app.releaseResource(m.indexBuffer);
                this.slotOwner[m.slot] = -1;
                this.heldAt.push(m.at);
                this.heldBytes.push(m.bytes);
                this.heldBuild.push(this.builds);
                const last = this.meshes.length - 1;
                if (k != last) {
                    [this.meshes[k], this.meshes[last]] = [this.meshes[last], this.meshes[k]];
                }
                this.meshes.pop();
                return;
            }
        }
    }

    /**
     * This frame's instances: each placed mesh (ids, with its z in render space in zs) that has a BLAS, translated, with
     * mask and flags, its ID idBase | its table entry; transform is scratch (12 floats). The instances added.
     */
    addInstances(tlas: SceneAccelStructs, ids: int[], zs: number[], mask: int, flags: int, idBase: int, transform: f32[]): int {
        const t = transform;
        this.builds++;
        let n = 0;
        for (let k = 0; k < ids.length; k++) {
            for (const m of this.meshes) {
                if (m.id != ids[k]) {
                    continue;
                }
                for (let i = 0; i < 12; i++) {
                    t[i] = <f32>0.0;
                }
                t[0] = <f32>1.0;
                t[5] = <f32>1.0;
                t[10] = <f32>1.0;
                t[11] = <f32>zs[k];
                this.slotLastBuild[m.slot] = this.builds;
                tlas.addInstanceWithTransform(m.blas.getAccelStruct(), mask, idBase | m.slot, flags, Ref(t[0]));
                n++;
                break;
            }
        }
        this.instances = n;
        return n;
    }
}
