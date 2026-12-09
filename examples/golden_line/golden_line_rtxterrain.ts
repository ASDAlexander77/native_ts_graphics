// The Golden Line's RTX showcase (-rtx; not part of the original page): the streamed terrain chunks in the ray-tracing
// scene as cluster BLASes (RTX Mega Geometry's cluster acceleration structures, core/clas.cpp). Each chunk's ground is
// cut on the CPU, at stream-in, into clusters of at most 256 triangles and 256 vertices (its triangles split in halves at
// their centroids' median along the wider side until a half fits, so a cluster stays compact whatever the triangles'
// size); the GPU builds their CLASes and the chunk's cluster BLAS: at once for the chunks near the camera, which the rays
// need now, else one queued chunk a frame (the nearest first), so streaming ahead never builds more than one at once. See
// docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md.
//
// Without clusters (-rtx's portable path, docs/superpowers/specs/2026-12-09-golden-line-rtx-amd-design.md) the same
// clusters become the geometries of one plain triangle BLAS per chunk, built on the same budget: a hit's geometry index is
// then its cluster and its primitive index the cluster's triangle, as the cluster BLASes give them, so the hit records and
// the shaders are the same.
//
// Imported with `import { RtxTerrain } from "./golden_line_rtxterrain";` (from examples/golden_line/).

import { AccelStructBuildFlags, App, CommandList, SceneAccelStructs, TriangleBlas } from "../../core/donut";
import { Clas } from "../../core/clas";
import { toInt32 } from "./golden_line_world";

// the cluster limits (the API's largest)
export const RTX_CLUSTER_TRIANGLES: int = 256;
export const RTX_CLUSTER_VERTICES: int = 256;
// the most clusters a chunk may have (a larger chunk throws: the cluster BLAS's argument limit)
export const RTX_TERRAIN_MAX_CLUSTERS: int = 16384;
// a chunk whose ground lies within this many metres of the camera is built at once (-test fails if one is still queued)
export const RTX_TERRAIN_NEAR = 400.0;

// core/clas.cpp's operation description (ClasParam) and D3D12's values
const CLAS_PARAM_COUNT: int = 17;
const OP_BLAS_FROM_CLAS: int = 1;
const OP_CLAS_FROM_TRIANGLES: int = 2;
const MODE_IMPLICIT: int = 0;
const FLAG_FAST_TRACE: int = 4;
const VERTEX_FORMAT_FLOAT32_3: int = 2;
// D3D12_RTAS_CLUSTERED_GEOMETRY_FLAG_OPAQUE (Vulkan's opaque geometry flag sits in the same bit)
const CLUSTER_FLAG_OPAQUE: int = -2147483648;
// the arguments' sizes: D3D12_RAYTRACING_CLUSTER_..._TRIANGLES_ARGS, VkClusterAccelerationStructureBuildTriangleClusterInfoNV,
// the cluster BLAS's (both)
const CLAS_ARGS_INTS: int = 20;
const VK_CLAS_ARGS_INTS: int = 16;
const BLAS_ARGS_INTS: int = 4;
// the input buffers' sections, aligned (bytes)
const INPUT_ALIGN: int = 16;

// The hit records' pool (golden_line_rtxhitdata.hlsli's rtxTerrainSurface, the reflection rays' hits): a 16-byte header
// (a slot's bytes, the triangles' and the vertices' offsets in it), then a slot per chunk alive: per cluster (its geometry
// index) its first vertex and first triangle (uint2), per triangle its 3 local vertex indices (8 bits each), per vertex
// its albedo (RGB8) and normal (octahedral). The sizes: the largest chunk of the ride and the most chunks alive at once,
// with room to spare and the TLAS's hold (measured 2026-12-08 on the opening and a 3600-frame director run:
// at most 128 clusters, 28172 triangles and 21429 vertices a chunk, 37 chunks alive).
export const RTX_TERRAIN_HIT_SLOTS: int = 64;
const HIT_MAX_CLUSTERS: int = 256;
const HIT_MAX_TRIANGLES: int = 32768;
const HIT_MAX_VERTICES: int = 24576;
const HIT_TRIANGLES_AT: int = HIT_MAX_CLUSTERS * 8;
const HIT_VERTICES_AT: int = HIT_TRIANGLES_AT + HIT_MAX_TRIANGLES * 4;
const HIT_SLOT_BYTES: int = HIT_VERTICES_AT + HIT_MAX_VERTICES * 8;
// a freed slot is reused only after this many more TLAS builds (frames in flight may still trace its chunk's)
const HIT_HOLD_BUILDS: int = 8;
// terrainAlbedo's wet darkening (shaders/golden_line.hlsl): the rest of its noise averages out to the vertex colour
const HIT_WET_DARKEN = 0.42;

/** A unit vector octahedral-encoded, 16 bits a component (golden_line_rtxhitdata.hlsli's rtxOctDecode). */
export function octEncode(x: number, y: number, z: number): int {
    const l = Math.abs(x) + Math.abs(y) + Math.abs(z);
    let u = l > 0.0 ? x / l : 0.0;
    let v = l > 0.0 ? y / l : 0.0;
    if (z < 0.0) {
        const ou = u;
        let su = 1.0;
        if (ou < 0.0) {
            su = -1.0;
        }
        let sv = 1.0;
        if (v < 0.0) {
            sv = -1.0;
        }
        u = (1.0 - Math.abs(v)) * su;
        v = (1.0 - Math.abs(ou)) * sv;
    }
    const a: int = Math.floor((u * 0.5 + 0.5) * 65535.0 + 0.5);
    const b: int = Math.floor((v * 0.5 + 0.5) * 65535.0 + 0.5);
    return a | (b << 16);
}

/** A colour as RGB8 (golden_line_rtxhitdata.hlsli's rtxUnpackRGB8), each channel clamped to 0..1. */
export function packRgb8(r: number, g: number, b: number): int {
    const ri: int = Math.floor(Math.min(Math.max(r, 0.0), 1.0) * 255.0 + 0.5);
    const gi: int = Math.floor(Math.min(Math.max(g, 0.0), 1.0) * 255.0 + 0.5);
    const bi: int = Math.floor(Math.min(Math.max(b, 0.0), 1.0) * 255.0 + 0.5);
    return ri | (gi << 8) | (bi << 16);
}

/** An operation's description (core/clas.cpp's ClasParam; the ray-traced grass' too). */
export function clasParams(type: int, maxArgCount: int): int[] {
    const params: int[] = [];
    for (let i = 0; i < CLAS_PARAM_COUNT; i++) {
        params.push(0);
    }
    params[0] = type;
    params[1] = MODE_IMPLICIT;
    params[2] = FLAG_FAST_TRACE;
    params[3] = maxArgCount;
    params[5] = 1;
    return params;
}

/** The CLAS-from-triangles operation for `clusters` clusters of `triangles` and `vertices` in all. */
function clasOperation(clusters: int, triangles: int, vertices: int): int[] {
    const params = clasParams(OP_CLAS_FROM_TRIANGLES, clusters);
    params[4] = 0;
    params[6] = RTX_CLUSTER_TRIANGLES;
    params[7] = RTX_CLUSTER_VERTICES;
    params[8] = triangles;
    params[9] = vertices;
    params[10] = VERTEX_FORMAT_FLOAT32_3;
    return params;
}

/** The cluster-BLAS operation: one BLAS of `clusters` CLASes. */
function blasOperation(clusters: int): int[] {
    const params = clasParams(OP_BLAS_FROM_CLAS, 1);
    params[13] = clusters;
    params[14] = clusters;
    return params;
}

/** lo + hi * 2^32 + offset as two ints (a GPU address). */
function addAddress(address: int[], offset: int, out: int[], at: int) {
    const lo: number = address[0] < 0 ? address[0] + 4294967296.0 : address[0];
    const sum = lo + offset;
    const carry: int = sum >= 4294967296.0 ? 1 : 0;
    out[at] = toInt32(sum);
    out[at + 1] = address[1] + carry;
}

/**
 * Reorders order[start, end) so that order[nth] is the triangle whose centroid (centroids: x, z pairs) along axis (0 x,
 * 1 z) comes nth, those before it not after it and those after not before (a quickselect).
 */
function selectNth(order: int[], centroids: number[], axis: int, start: int, end: int, nth: int) {
    let lo = start;
    let hi = end - 1;
    while (lo < hi) {
        const pivot = centroids[order[(lo + hi) >> 1] * 2 + axis];
        let i = lo;
        let j = hi;
        while (i <= j) {
            while (centroids[order[i] * 2 + axis] < pivot) {
                i++;
            }
            while (centroids[order[j] * 2 + axis] > pivot) {
                j--;
            }
            if (i <= j) {
                const swap = order[i];
                order[i] = order[j];
                order[j] = swap;
                i++;
                j--;
            }
        }
        if (nth <= j) {
            hi = j;
        } else if (nth >= i) {
            lo = i;
        } else {
            return;
        }
    }
}

/** One chunk's clusters: their input buffers and arguments, and the GPU's results. */
@final
class RtxTerrainChunk {
    built = false;
    // its slot in the hit records' pool
    slot: int = -1;
    // the CLAS-from-triangles and cluster-BLAS operations, for this chunk's counts
    clasOp: int[] = [];
    blasOp: int[] = [];
    // without clusters: its triangle BLAS (the buffers below but the vertices and indices null)
    blas: TriangleBlas = new TriangleBlas(null);
    constructor(public index: int, public z0: number, public clusters: int, public vertexBuffer: BufferHandle,
        public indexBuffer: BufferHandle, public clasArgs: BufferHandle | null, public clasAddresses: BufferHandle | null,
        public clasStorage: BufferHandle | null, public blasArgs: BufferHandle | null, public blasStorage: BufferHandle | null,
        public blasAddress: BufferHandle | null) {
    }
}

/** The terrain chunks as cluster BLASes (or triangle BLASes, without clusters). */
@final
export class RtxTerrain {
    private app: App;
    private vulkan: boolean;
    // cluster BLASes (RTX Mega Geometry); false: a triangle BLAS per chunk, a geometry per cluster
    readonly useClusters: boolean;
    private chunks: RtxTerrainChunk[] = [];
    // the scratch the builds share, grown to the largest chunk's (the old one held by the TLAS for frames in flight)
    private scratch: BufferHandle | null = null;
    private scratchBytes = 0.0;
    private sizes: number[] = [0.0, 0.0];
    // the most chunks built in one frame, chunks built and freed, and the clusters built (-test's checks and log)
    mostBuilds: int = 0;
    built: int = 0;
    released: int = 0;
    clusters: int = 0;
    // scratch for the clustering: each vertex's index in the cluster being made (-1: not in it)
    private localOf: int[] = [];
    private address: int[] = [0, 0];
    // the hit records' pool (RtxScene.init makes it, hitPoolBytes large), each slot's chunk (-1: free) and the TLAS build
    // it was last in; the TLAS builds so far; the slots reused before their hold ran out (the long ride's check: 0)
    private hitPool: BufferHandle | null = null;
    private hitHeaderWritten = false;
    private slotOwner: int[] = [];
    private slotLastBuild: int[] = [];
    private builds: int = 0;
    slotsReusedEarly: int = 0;

    constructor(app: App, vulkan: boolean, useClusters: boolean) {
        this.app = app;
        this.vulkan = vulkan;
        this.useClusters = useClusters;
    }

    /** An operation's result storage and scratch sizes (this.sizes), from the CPU's query; throws if it gives none. */
    private operationSizes(clas: Clas, params: int[]) {
        clas.getOperationSizes(Ref(params[0]), Ref(this.sizes[0]));
        if (this.sizes[0] <= 0.0) {
            throw new Error("-rtx: the cluster operations report no storage size");
        }
    }

    /** The bytes of the hit records' pool. */
    hitPoolBytes(): number {
        return 16.0 + RTX_TERRAIN_HIT_SLOTS * HIT_SLOT_BYTES;
    }

    /** The hit records' pool (a raw buffer of hitPoolBytes), before the first chunk. */
    setHitPool(pool: BufferHandle) {
        this.hitPool = pool;
        for (let s = 0; s < RTX_TERRAIN_HIT_SLOTS; s++) {
            this.slotOwner.push(-1);
            this.slotLastBuild.push(-HIT_HOLD_BUILDS);
        }
    }

    /**
     * A free slot for chunk `index`: the one longest out of the TLASes (counted if a TLAS within the hold may still
     * reference it); throws if none is free.
     */
    private takeSlot(index: int): int {
        let pick = -1;
        for (let s = 0; s < RTX_TERRAIN_HIT_SLOTS; s++) {
            if (this.slotOwner[s] < 0 && (pick < 0 || this.slotLastBuild[s] < this.slotLastBuild[pick])) {
                pick = s;
            }
        }
        if (pick < 0) {
            throw new Error(`-rtx: more than ${RTX_TERRAIN_HIT_SLOTS} chunks alive (the terrain's hit records)`);
        }
        if (this.builds - this.slotLastBuild[pick] < HIT_HOLD_BUILDS) {
            this.slotsReusedEarly++;
        }
        this.slotOwner[pick] = index;
        return pick;
    }

    /** The chunks still to build (-test's checks). */
    queued(): int {
        let n = 0;
        for (const chunk of this.chunks) {
            if (!chunk.built) {
                n++;
            }
        }
        return n;
    }

    /** The queued chunks whose ground lies within `reach` metres of z (-test's checks). */
    queuedNear(z: number, reach: number): int {
        let n = 0;
        for (const chunk of this.chunks) {
            if (!chunk.built && chunk.z0 - reach < z && z < chunk.z0 + 200.0 + reach) {
                n++;
            }
        }
        return n;
    }

    /**
     * A streamed chunk's ground: its positions (3 floats a vertex, chunk-local: z from z0) and indices cut into clusters,
     * their vertices, indices and arguments uploaded into commandList, the chunk queued for its builds; its hit records
     * (from its vertices' normals, colours and extras: TerrainMesh's) into a slot of the pool. Without clusters, clas is
     * the null one: the clusters' vertices and indices become a triangle BLAS's geometries.
     */
    addChunk(commandList: CommandList, tlas: SceneAccelStructs, clas: Clas, index: int, z0: number, positions: f32[], indices: int[],
        normals: f32[], colors: f32[], extras: f32[]) {
        const triangleCount = indices.length / 3;
        const vertexCount = positions.length / 3;
        // the triangles' centroids (x, z)
        const centroids: number[] = [];
        const order: int[] = [];
        for (let t = 0; t < triangleCount; t++) {
            let cx = 0.0;
            let cz = 0.0;
            for (let k = 0; k < 3; k++) {
                const v = indices[t * 3 + k];
                cx += positions[v * 3];
                cz += positions[v * 3 + 2];
            }
            centroids.push(cx / 3.0);
            centroids.push(cz / 3.0);
            order.push(t);
        }
        const localOf = this.localOf;
        while (localOf.length < vertexCount) {
            localOf.push(-1);
        }
        const clusterVertices: f32[] = [];
        // the 8-bit indices, 4 to an int, each cluster's from a 16-byte boundary
        const clusterIndices: int[] = [];
        // per cluster: triangles, vertices, the first vertex float, the first index byte
        const meta: int[] = [];
        const members: int[] = [];
        // the hit records: per cluster (first vertex, first triangle), per triangle its packed local indices, per vertex
        // (albedo, normal)
        const hitClusters: int[] = [];
        const hitTriangles: int[] = [];
        const hitVertices: int[] = [];
        let triangles = 0;
        let indexBytes = 0;
        // the ranges of order still to place, depth first (start, end pairs): a range that fits is a cluster, one that
        // doesn't splits at its median along its centroids' wider side
        const stack: int[] = [0, triangleCount];
        while (stack.length > 0) {
            const end = stack.pop() as int;
            const start = stack.pop() as int;
            let fits = end - start <= RTX_CLUSTER_TRIANGLES;
            if (fits) {
                let unique = 0;
                for (let i = start; i < end; i++) {
                    for (let k = 0; k < 3; k++) {
                        const v = indices[order[i] * 3 + k];
                        if (localOf[v] < 0) {
                            localOf[v] = 0;
                            members.push(v);
                            unique++;
                        }
                    }
                }
                for (let m = members.length - unique; m < members.length; m++) {
                    localOf[members[m]] = -1;
                }
                for (let m = 0; m < unique; m++) {
                    members.pop();
                }
                fits = unique <= RTX_CLUSTER_VERTICES;
            }
            if (!fits) {
                let minX = 1e30;
                let maxX = -1e30;
                let minZ = 1e30;
                let maxZ = -1e30;
                for (let i = start; i < end; i++) {
                    const x = centroids[order[i] * 2];
                    const z = centroids[order[i] * 2 + 1];
                    minX = Math.min(minX, x);
                    maxX = Math.max(maxX, x);
                    minZ = Math.min(minZ, z);
                    maxZ = Math.max(maxZ, z);
                }
                const axis: int = maxX - minX >= maxZ - minZ ? 0 : 1;
                const middle = start + ((end - start) >> 1);
                selectNth(order, centroids, axis, start, end, middle);
                // (the second half pushed first: the first half is placed first)
                stack.push(middle);
                stack.push(end);
                stack.push(start);
                stack.push(middle);
                continue;
            }
            // a cluster: its vertices (each new one in turn) and 8-bit indices
            const firstVertex = clusterVertices.length / 3;
            const firstMember = members.length;
            const clusterTriangles = end - start;
            hitClusters.push(hitVertices.length / 2);
            hitClusters.push(hitTriangles.length);
            for (let i = start; i < end; i++) {
                const tri = order[i];
                let packed = 0;
                for (let k = 0; k < 3; k++) {
                    const v = indices[tri * 3 + k];
                    if (localOf[v] < 0) {
                        localOf[v] = members.length - firstMember;
                        members.push(v);
                        clusterVertices.push(positions[v * 3]);
                        clusterVertices.push(positions[v * 3 + 1]);
                        clusterVertices.push(positions[v * 3 + 2]);
                        const dry = 1.0 - HIT_WET_DARKEN * extras[v * 4 + 1];
                        hitVertices.push(packRgb8(colors[v * 3] * dry, colors[v * 3 + 1] * dry, colors[v * 3 + 2] * dry));
                        hitVertices.push(octEncode(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]));
                    }
                    packed = packed | (localOf[v] << (k * 8));
                    const byte = indexBytes + (i - start) * 3 + k;
                    while (clusterIndices.length <= (byte >> 2)) {
                        clusterIndices.push(0);
                    }
                    clusterIndices[byte >> 2] = clusterIndices[byte >> 2] | (localOf[v] << ((byte & 3) * 8));
                }
                hitTriangles.push(packed);
            }
            meta.push(clusterTriangles);
            meta.push(members.length - firstMember);
            meta.push(firstVertex * 3);
            meta.push(indexBytes);
            triangles += clusterTriangles;
            indexBytes += Math.floor((clusterTriangles * 3 + INPUT_ALIGN - 1) / INPUT_ALIGN) * INPUT_ALIGN;
            while (clusterIndices.length < (indexBytes >> 2)) {
                clusterIndices.push(0);
            }
            // (each cluster's vertices from a 16-byte boundary)
            while ((clusterVertices.length % 4) != 0) {
                clusterVertices.push(<f32>0.0);
            }
            for (let m = firstMember; m < members.length; m++) {
                localOf[members[m]] = -1;
            }
        }
        const clusters = meta.length / 4;
        if (clusters > RTX_TERRAIN_MAX_CLUSTERS) {
            throw new Error(`-rtx: chunk ${index} has ${clusters} clusters, more than the ${RTX_TERRAIN_MAX_CLUSTERS} its storage holds`);
        }
        // the hit records, into a slot
        if (clusters > HIT_MAX_CLUSTERS || hitTriangles.length > HIT_MAX_TRIANGLES || hitVertices.length / 2 > HIT_MAX_VERTICES) {
            throw new Error(`-rtx: chunk ${index}'s hit records (${clusters} clusters, ${hitTriangles.length} triangles, ${hitVertices.length / 2} vertices) overflow a slot`);
        }
        const pool = this.hitPool as BufferHandle;
        if (!this.hitHeaderWritten) {
            const header: int[] = [HIT_SLOT_BYTES, HIT_TRIANGLES_AT, HIT_VERTICES_AT, 0];
            commandList.writeBuffer(pool, Ref(header[0]), 16);
            this.hitHeaderWritten = true;
        }
        const slot = this.takeSlot(index);
        const slotAt: int = 16 + slot * HIT_SLOT_BYTES;
        commandList.writeBufferAt(pool, slotAt, Ref(hitClusters[0]), hitClusters.length * 4);
        commandList.writeBufferAt(pool, slotAt + HIT_TRIANGLES_AT, Ref(hitTriangles[0]), hitTriangles.length * 4);
        commandList.writeBufferAt(pool, slotAt + HIT_VERTICES_AT, Ref(hitVertices[0]), hitVertices.length * 4);
        if (!this.useClusters) {
            this.addTriangleChunk(commandList, index, z0, slot, meta, clusterVertices, clusterIndices);
            return;
        }

        // the buffers, and the arguments pointing into them
        const vertexBuffer = clas.createBuffer(clusterVertices.length * 4, "RtxTerrainVertices");
        const indexBuffer = clas.createBuffer(clusterIndices.length * 4, "RtxTerrainIndices");
        commandList.writeBuffer(vertexBuffer, Ref(clusterVertices[0]), clusterVertices.length * 4);
        commandList.writeBuffer(indexBuffer, Ref(clusterIndices[0]), clusterIndices.length * 4);
        const vertexBase: int[] = [0, 0];
        const indexBase: int[] = [0, 0];
        clas.getBufferAddress(vertexBuffer, 0.0, Ref(vertexBase[0]));
        clas.getBufferAddress(indexBuffer, 0.0, Ref(indexBase[0]));
        const argInts = this.vulkan ? VK_CLAS_ARGS_INTS : CLAS_ARGS_INTS;
        const args: int[] = [];
        for (let i = 0; i < clusters * argInts; i++) {
            args.push(0);
        }
        for (let c = 0; c < clusters; c++) {
            const tris = meta[c * 4];
            const verts = meta[c * 4 + 1];
            const a = c * argInts;
            args[a] = c;
            if (this.vulkan) {
                // VkClusterAccelerationStructureBuildTriangleClusterInfoNV: the counts and 8-bit indices in one word
                args[a + 2] = (tris & 0x1FF) | ((verts & 0x1FF) << 9) | (1 << 24);
                // (the geometry index: the cluster's number, which the hit records are looked up by)
                args[a + 3] = CLUSTER_FLAG_OPAQUE | c;
                // index stride 1, vertex stride 12
                args[a + 4] = 1 | (12 << 16);
                addAddress(indexBase, meta[c * 4 + 3], args, a + 6);
                addAddress(vertexBase, meta[c * 4 + 2] * 4, args, a + 8);
            } else {
                // D3D12_RAYTRACING_CLUSTER_ACCELERATION_STRUCTURE_TRIANGLES_ARGS (the preview's)
                args[a + 2] = (tris & 0xFFFF) | ((verts & 0xFFFF) << 16);
                args[a + 3] = CLUSTER_FLAG_OPAQUE | c;
                // vertex stride 12, index stride 1
                args[a + 5] = 12 | (1 << 16);
                addAddress(vertexBase, meta[c * 4 + 2] * 4, args, a + 8);
                addAddress(indexBase, meta[c * 4 + 3], args, a + 10);
            }
        }
        const clasArgs = clas.createBuffer(args.length * 4, "RtxTerrainClasArgs");
        commandList.writeBuffer(clasArgs, Ref(args[0]), args.length * 4);
        // the storage and scratch for this chunk's counts
        const clasOp = clasOperation(clusters, triangles, clusterVertices.length / 3);
        this.operationSizes(clas, clasOp);
        const clasStorageBytes = this.sizes[0];
        let scratchBytes = this.sizes[1];
        const blasOp = blasOperation(clusters);
        this.operationSizes(clas, blasOp);
        const blasStorageBytes = this.sizes[0];
        if (this.sizes[1] > scratchBytes) {
            scratchBytes = this.sizes[1];
        }
        if (scratchBytes > this.scratchBytes) {
            const old = this.scratch;
            if (old) {
                tlas.holdTopLevelASBuffer(old);
                clas.releaseBuffer(old);
            }
            this.scratchBytes = Math.max(scratchBytes, 256.0);
            this.scratch = clas.createBuffer(this.scratchBytes, "RtxTerrainScratch");
        }
        const clasAddresses = clas.createBuffer(clusters * 8, "RtxTerrainClasAddresses");
        const clasStorage = clas.createStorage(clasStorageBytes, "RtxTerrainClases");
        // the cluster BLAS's arguments: its CLASes' count, their addresses' stride and array
        const blasArgValues: int[] = [clusters, 8, 0, 0];
        clas.getBufferAddress(clasAddresses, 0.0, Ref(this.address[0]));
        blasArgValues[2] = this.address[0];
        blasArgValues[3] = this.address[1];
        const blasArgs = clas.createBuffer(BLAS_ARGS_INTS * 4, "RtxTerrainBlasArgs");
        commandList.writeBuffer(blasArgs, Ref(blasArgValues[0]), BLAS_ARGS_INTS * 4);
        const blasStorage = clas.createStorage(blasStorageBytes, "RtxTerrainBlas");
        const blasAddress = clas.createBuffer(8, "RtxTerrainBlasAddress");
        const chunk = new RtxTerrainChunk(index, z0, clusters, vertexBuffer, indexBuffer, clasArgs, clasAddresses, clasStorage,
            blasArgs, blasStorage, blasAddress);
        chunk.clasOp = clasOp;
        chunk.blasOp = blasOp;
        chunk.slot = slot;
        this.chunks.push(chunk);
    }

    /**
     * Once a frame: the queued chunks within RTX_TERRAIN_NEAR of cameraZ (world z) built into commandList, then the
     * nearest other queued one: each chunk's CLASes, then its BLAS.
     */
    update(commandList: CommandList, clas: Clas, cameraZ: number) {
        let builds = 0;
        for (const chunk of this.chunks) {
            if (!chunk.built && chunk.z0 - RTX_TERRAIN_NEAR < cameraZ && cameraZ < chunk.z0 + 200.0 + RTX_TERRAIN_NEAR) {
                this.buildChunk(commandList, clas, chunk);
                builds++;
            }
        }
        let best = -1;
        let bestDistance = 1e30;
        for (let k = 0; k < this.chunks.length; k++) {
            const chunk = this.chunks[k];
            if (!chunk.built) {
                const d = Math.abs(chunk.z0 + 100.0 - cameraZ);
                if (d < bestDistance) {
                    bestDistance = d;
                    best = k;
                }
            }
        }
        if (best >= 0) {
            this.buildChunk(commandList, clas, this.chunks[best]);
            builds++;
        }
        if (builds > this.mostBuilds) {
            this.mostBuilds = builds;
        }
    }

    /**
     * addChunk without clusters: the clusters (meta: per cluster its triangles, vertices, first vertex float and first
     * index byte) as the geometries of one triangle BLAS, their 8-bit local indices widened to 32 bits, each cluster's
     * 16-byte aligned; queued for its build.
     */
    private addTriangleChunk(commandList: CommandList, index: int, z0: number, slot: int, meta: int[], clusterVertices: f32[],
        clusterIndices: int[]) {
        const app = this.app;
        const clusters = meta.length / 4;
        const indices32: int[] = [];
        const firsts: int[] = [];
        for (let c = 0; c < clusters; c++) {
            firsts.push(indices32.length);
            const count = meta[c * 4] * 3;
            const at = meta[c * 4 + 3];
            for (let k = 0; k < count; k++) {
                const byte = at + k;
                indices32.push((clusterIndices[byte >> 2] >> ((byte & 3) * 8)) & 0xFF);
            }
            while ((indices32.length % 4) != 0) {
                indices32.push(0);
            }
        }
        const vertexBuffer = app.createAccelStructInputBuffer(clusterVertices.length * 4, "RtxTerrainVertices");
        const indexBuffer = app.createAccelStructInputBuffer(indices32.length * 4, "RtxTerrainIndices");
        commandList.writeBuffer(vertexBuffer, Ref(clusterVertices[0]), clusterVertices.length * 4);
        commandList.writeBuffer(indexBuffer, Ref(indices32[0]), indices32.length * 4);
        const blas = app.createEmptyTriangleBlas("RtxTerrainChunk");
        for (let c = 0; c < clusters; c++) {
            // (the cluster's vertices from its first; its triangles' indices local to them)
            blas.addGeometry(indexBuffer, firsts[c] * 4, meta[c * 4] * 3, vertexBuffer, meta[c * 4 + 2] * 4, meta[c * 4 + 1], 12, null);
        }
        const chunk = new RtxTerrainChunk(index, z0, clusters, vertexBuffer, indexBuffer, null, null, null, null, null, null);
        chunk.blas = blas;
        chunk.slot = slot;
        this.chunks.push(chunk);
    }

    private buildChunk(commandList: CommandList, clas: Clas, chunk: RtxTerrainChunk) {
        if (!this.useClusters) {
            if (chunk.blas.build(this.app, commandList, AccelStructBuildFlags.PreferFastTrace) == 0) {
                throw new Error(`-rtx: terrain chunk ${chunk.index}'s acceleration structure can't be built`);
            }
            chunk.built = true;
            this.built++;
            this.clusters += chunk.clusters;
            return;
        }
        const argInts = this.vulkan ? VK_CLAS_ARGS_INTS : CLAS_ARGS_INTS;
        const scratch = this.scratch as BufferHandle;
        clas.executeOperation(commandList.handle, Ref(chunk.clasOp[0]), chunk.clasArgs as BufferHandle, 0.0, argInts * 4, null,
            chunk.clasStorage as BufferHandle, scratch, chunk.clasAddresses as BufferHandle, 0.0, null, 0.0, chunk.vertexBuffer,
            chunk.indexBuffer);
        clas.executeOperation(commandList.handle, Ref(chunk.blasOp[0]), chunk.blasArgs as BufferHandle, 0.0, BLAS_ARGS_INTS * 4, null,
            chunk.blasStorage as BufferHandle, scratch, chunk.blasAddress as BufferHandle, 0.0, null, 0.0, chunk.clasAddresses as BufferHandle,
            chunk.clasStorage as BufferHandle);
        chunk.built = true;
        this.built++;
        this.clusters += chunk.clusters;
    }

    /**
     * A chunk streamed out: its buffers held by the TLAS for the builds frames in flight may still trace
     * (SceneAccelStructs.holdTopLevelASBuffer, core/donut_interop.cpp), and freed by the Clas now.
     */
    removeChunk(tlas: SceneAccelStructs, clas: Clas, index: int) {
        for (let k = 0; k < this.chunks.length; k++) {
            const chunk = this.chunks[k];
            if (chunk.index == index) {
                if (this.useClusters) {
                    const buffers: BufferHandle[] = [chunk.vertexBuffer, chunk.indexBuffer, chunk.clasArgs as BufferHandle,
                        chunk.clasAddresses as BufferHandle, chunk.clasStorage as BufferHandle, chunk.blasArgs as BufferHandle,
                        chunk.blasStorage as BufferHandle, chunk.blasAddress as BufferHandle];
                    for (const buffer of buffers) {
                        tlas.holdTopLevelASBuffer(buffer);
                        clas.releaseBuffer(buffer);
                    }
                } else {
                    // (the TLAS holds the BLAS itself for the frames in flight, and its input buffers by holdTopLevelASBuffer)
                    tlas.holdTopLevelASBuffer(chunk.vertexBuffer);
                    tlas.holdTopLevelASBuffer(chunk.indexBuffer);
                    this.app.releaseResource(chunk.vertexBuffer);
                    this.app.releaseResource(chunk.indexBuffer);
                    if (!chunk.blas.isNull()) {
                        this.app.releaseObject(chunk.blas.handle);
                    }
                }
                if (chunk.built) {
                    this.released++;
                }
                // (its hit records' slot free once the TLASes that may reference it are past)
                this.slotOwner[chunk.slot] = -1;
                const last = this.chunks.length - 1;
                if (k != last) {
                    [this.chunks[k], this.chunks[last]] = [this.chunks[last], this.chunks[k]];
                }
                this.chunks.pop();
                return;
            }
        }
    }

    /** The built chunks' instances in the TLAS, in render space (z minus originZ). */
    addInstances(tlas: SceneAccelStructs, originZ: number, mask: int, flags: int, transform: f32[]) {
        const t = transform;
        this.builds++;
        for (const chunk of this.chunks) {
            if (!chunk.built) {
                continue;
            }
            this.slotLastBuild[chunk.slot] = this.builds;
            for (let i = 0; i < 12; i++) {
                t[i] = <f32>0.0;
            }
            t[0] = <f32>1.0;
            t[5] = <f32>1.0;
            t[10] = <f32>1.0;
            t[11] = <f32>(chunk.z0 - originZ);
            // (its ID: kind 0, its hit records' slot)
            if (this.useClusters) {
                tlas.addTopLevelASInstanceFromAddress(chunk.blasAddress as BufferHandle, 0, mask, chunk.slot, flags, Ref(t[0]));
            } else {
                tlas.addInstanceWithTransform(chunk.blas.getAccelStruct(), mask, chunk.slot, flags, Ref(t[0]));
            }
        }
    }

    /** The built chunks in the TLAS. */
    instanceCount(): int {
        let n = 0;
        for (const chunk of this.chunks) {
            if (chunk.built) {
                n++;
            }
        }
        return n;
    }
}
