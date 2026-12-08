// The Golden Line's RTX showcase (-rtx; not part of the original page): the grass, wheat, flowers and reeds near the
// camera in the ray-tracing scene, instantiated every frame from cluster templates (RTX Mega Geometry's cluster
// acceleration structures, core/clas.cpp). The clump meshes of the near and middle rings and the reeds are cut once
// into template clusters (at most 256 triangles and vertices; each its own geometry index, which the shadow rays'
// alpha test reads, golden_line_shadow.hlsli), built into templates on the first frame. Each frame the GRASS_RTX passes
// of golden_line_grass.hlsl bin the placed clumps within the radius into 8 m tiles, write their vertices swayed as the
// raster sways them (the blades turned to the sun) and the instantiate arguments in tile order; the CLASes are
// instantiated, one cluster BLAS per non-empty tile built, and a TLAS instance per tile written. See
// docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md.
//
// Imported with `import { RtxGrass } from "./golden_line_rtxgrass";` (from examples/golden_line/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList } from "../../core/donut";
import { Clas } from "../../core/clas";
import { clasParams } from "./golden_line_rtxterrain";
import { GrassMeshes, GRASS_DRAW_ALPHA, GRASS_VERTEX_FLOATS, GRASS_CAPS, REED_DRAW, REED_CAPACITY } from "./golden_line_grasscore";

// the tiles around the camera (golden_line_grass.hlsl's RTX_GRASS_TILE_SIDE squared) and their side (m)
export const RTX_GRASS_TILES: int = 225;
export const RTX_GRASS_TILE = 8.0;
// the radius the clumps are taken within (m: the middle ring's outer fade), and the most the tiles cover
export const RTX_GRASS_RADIUS = 52.0;
export const RTX_GRASS_MAX_RADIUS = 56.0;
// the most clumps, clusters and vertices a frame holds (a -test failure beyond: never silently missing shadows)
export const RTX_GRASS_CAP: int = 16384;
// (the busiest shot, the seat's, places 4428 clumps, 6013 clusters)
export const RTX_GRASS_CLUSTER_CAP: int = 16384;
export const RTX_GRASS_VERTEX_CAP: int = 2097152;
// the clump types: the draws of the near and middle rings (0..7), then the reeds
const GRASS_TYPES: int = 9;
const GRASS_TYPE_DRAWS: int = 8;
const GRASS_CLUSTER_TRIANGLES: int = 256;
const GRASS_CLUSTER_VERTICES: int = 256;

// core/clas.cpp's operation types (clasParams: golden_line_rtxterrain.ts) and D3D12's values
const GRASS_OP_BLAS_FROM_CLAS: int = 1;
const GRASS_OP_TEMPLATES_FROM_TRIANGLES: int = 3;
const GRASS_OP_INSTANTIATE_TEMPLATES: int = 4;
const GRASS_VERTEX_FORMAT_FLOAT32_3: int = 2;
// D3D12_RTAS_CLUSTERED_GEOMETRY_FLAG_OPAQUE (Vulkan's opaque geometry flag sits in the same bit)
const GRASS_CLUSTER_FLAG_OPAQUE: int = -2147483648;
// the template arguments' sizes: D3D12's (the triangles' 80 bytes, the bounding box limit, the format union),
// VkClusterAccelerationStructureBuildTriangleClusterTemplateInfoNV
const GRASS_TEMPLATE_ARGS_INTS: int = 24;
const VK_GRASS_TEMPLATE_ARGS_INTS: int = 18;
const GRASS_INSTANTIATE_ARGS_BYTES: int = 32;
const GRASS_BLAS_ARGS_BYTES: int = 16;
// golden_line_grass.hlsl's state: header and four tile arrays
const GRASS_STATE_BYTES: int = 32 + RTX_GRASS_TILES * 16;
const GRASS_STATE_ZERO_BYTES: int = 32 + RTX_GRASS_TILES * 8;
const GRASS_INPUT_ALIGN: int = 16;

/** The grass in the ray-tracing scene. */
@final
export class RtxGrass {
    private app: App;
    private vulkan: boolean;
    radius: number;
    cap: int;
    // the templates, cut on the CPU at init: per type (first cluster, clusters, vertices, 0), then per cluster
    // (first template vertex, vertices, first UV (float2 index), triangles)
    private table: int[] = [];
    // per template vertex: position, tangent, blade (10 floats)
    private templateVertices: f32[] = [];
    // per template cluster's triangle corner: its atlas UV (for the shadow rays' alpha test)
    private uvs: f32[] = [];
    // the templates' hint positions and 8-bit indices, per cluster from a 16-byte boundary, and where each starts
    private hints: f32[] = [];
    private hintIndices: int[] = [];
    private clusterMeta: int[] = [];
    private clusterCount: int = 0;
    private totalTriangles: int = 0;
    private totalVertices: int = 0;
    private maxTemplateTriangles: int = 0;
    private maxTemplateVertices: int = 0;
    // the most triangles a template cluster has per vertex (the instantiated triangles' bound: the vertex cap times it)
    private trianglesPerVertex = 0.0;
    // the GPU's, made on the first record (the Clas is the scene's)
    private ready = false;
    private sceneGlobals: BufferHandle;
    private grassGlobals: BufferHandle;
    private noise: TextureHandle;
    private wrap: SamplerHandle;
    private records: BufferHandle;
    private counters: BufferHandle;
    private reeds: BufferHandle;
    private params: BufferHandle | null = null;
    // the template table, vertices and UVs on the GPU (init's: the shadow rays' binding set takes the table and the UVs)
    private tableBuffer: BufferHandle;
    private vertexTable: BufferHandle;
    private uvBuffer: BufferHandle;
    // the clumps' atlas (its alpha: the shadow rays' cut)
    private atlas: TextureHandle;
    private templateStorage: BufferHandle | null = null;
    private templateAddresses: BufferHandle | null = null;
    private state: BufferHandle | null = null;
    private items: BufferHandle | null = null;
    private instantiateArgs: BufferHandle | null = null;
    private vertices: BufferHandle | null = null;
    private blasArgs: BufferHandle | null = null;
    private instantiateCount: BufferHandle | null = null;
    private blasCount: BufferHandle | null = null;
    private clasStorage: BufferHandle | null = null;
    private clasAddresses: BufferHandle | null = null;
    private blasStorage: BufferHandle | null = null;
    private blasAddresses: BufferHandle | null = null;
    private scratch: BufferHandle | null = null;
    private readback: BufferHandle | null = null;
    // the templates' inputs (the first record's: kept until destroy)
    private inputs: BufferHandle[] = [];
    private instantiateOp: int[] = [];
    private blasOp: int[] = [];
    private binPipeline: ComputePipelineHandle | null = null;
    private scanPipeline: ComputePipelineHandle | null = null;
    private writePipeline: ComputePipelineHandle | null = null;
    private instancesPipeline: ComputePipelineHandle | null = null;
    private set: BindingSet = new BindingSet(null);
    private paramValues: int[] = [];
    private zeros: int[] = [];
    private stateZeroed = false;
    private address: int[] = [0, 0];
    // the state's header read back (readCounts): clumps, clusters, vertices, overflowed (all the frames), tiles, placed
    private counts: int[] = [0, 0, 0, 0, 0, 0, 0, 0];

    constructor(app: App, vulkan: boolean) {
        this.app = app;
        this.vulkan = vulkan;
        this.radius = RTX_GRASS_RADIUS;
        this.cap = RTX_GRASS_CAP;
        for (let i = 0; i < 16; i++) {
            this.paramValues.push(0);
        }
        for (let i = 0; i < GRASS_STATE_ZERO_BYTES / 4; i++) {
            this.zeros.push(0);
        }
    }

    /**
     * The templates cut from the clump meshes (draws 0..7 and the reeds'; the meshes' global vertex list), and what the
     * passes read: golden_line.hlsl's globals, the grass globals, the noise and its sampler, the placement's records,
     * its counters and the reeds near the camera.
     */
    init(meshes: GrassMeshes, atlas: TextureHandle, sceneGlobals: BufferHandle, grassGlobals: BufferHandle, noise: TextureHandle,
        wrap: SamplerHandle, records: BufferHandle, counters: BufferHandle, reeds: BufferHandle) {
        this.atlas = atlas;
        this.sceneGlobals = sceneGlobals;
        this.grassGlobals = grassGlobals;
        this.noise = noise;
        this.wrap = wrap;
        this.records = records;
        this.counters = counters;
        this.reeds = reeds;
        const v = meshes.vertices;
        const localOf: int[] = [];
        for (let i = 0; i < v.length / GRASS_VERTEX_FLOATS; i++) {
            localOf.push(-1);
        }
        const typeEntries: int[] = [];
        const clusterEntries: int[] = [];
        for (let type = 0; type < GRASS_TYPES; type++) {
            const d = type < GRASS_TYPE_DRAWS ? type : REED_DRAW;
            const indexCount = meshes.args[d * 5];
            const firstIndex = meshes.args[d * 5 + 2];
            const opaque = type < GRASS_TYPE_DRAWS && GRASS_DRAW_ALPHA[d] == 0;
            const firstCluster = this.clusterCount;
            let typeVertices = 0;
            let t = 0;
            const triangles = indexCount / 3;
            while (t < triangles) {
                // a cluster: the next triangles in order while they fit
                const members: int[] = [];
                const firstTriangle = t;
                while (t < triangles && t - firstTriangle < GRASS_CLUSTER_TRIANGLES) {
                    let fresh = 0;
                    for (let k = 0; k < 3; k++) {
                        if (localOf[meshes.indices[firstIndex + t * 3 + k]] < 0) {
                            fresh++;
                        }
                    }
                    if (members.length + fresh > GRASS_CLUSTER_VERTICES) {
                        break;
                    }
                    for (let k = 0; k < 3; k++) {
                        const vi = meshes.indices[firstIndex + t * 3 + k];
                        if (localOf[vi] < 0) {
                            localOf[vi] = members.length;
                            members.push(vi);
                        }
                    }
                    t++;
                }
                const clusterTriangles = t - firstTriangle;
                const firstVertex = this.templateVertices.length / 10;
                const hintFloat = this.hints.length;
                const indexByte = this.hintIndices.length * 4;
                for (const vi of members) {
                    for (let k = 0; k < 10; k++) {
                        this.templateVertices.push(v[vi * GRASS_VERTEX_FLOATS + k]);
                    }
                    for (let k = 0; k < 3; k++) {
                        this.hints.push(v[vi * GRASS_VERTEX_FLOATS + k]);
                    }
                }
                while ((this.hints.length % 4) != 0) {
                    this.hints.push(<f32>0.0);
                }
                const firstUV = this.uvs.length / 2;
                const words = Math.floor((clusterTriangles * 3 + GRASS_INPUT_ALIGN - 1) / GRASS_INPUT_ALIGN) * (GRASS_INPUT_ALIGN / 4);
                const at = this.hintIndices.length;
                for (let w = 0; w < words; w++) {
                    this.hintIndices.push(0);
                }
                for (let i = 0; i < clusterTriangles * 3; i++) {
                    const vi = meshes.indices[firstIndex + firstTriangle * 3 + i];
                    const local = localOf[vi];
                    this.hintIndices[at + (i >> 2)] = this.hintIndices[at + (i >> 2)] | (local << ((i & 3) * 8));
                    this.uvs.push(v[vi * GRASS_VERTEX_FLOATS + 10]);
                    this.uvs.push(v[vi * GRASS_VERTEX_FLOATS + 11]);
                }
                for (const vi of members) {
                    localOf[vi] = -1;
                }
                clusterEntries.push(firstVertex);
                clusterEntries.push(members.length);
                clusterEntries.push(firstUV);
                clusterEntries.push(clusterTriangles);
                // the template's arguments' inputs: triangles, vertices, hint float, index byte, opaque
                this.clusterMeta.push(clusterTriangles);
                this.clusterMeta.push(members.length);
                this.clusterMeta.push(hintFloat);
                this.clusterMeta.push(indexByte);
                this.clusterMeta.push(opaque ? 1 : 0);
                this.clusterCount++;
                this.totalTriangles += clusterTriangles;
                this.totalVertices += members.length;
                typeVertices += members.length;
                if (clusterTriangles > this.maxTemplateTriangles) {
                    this.maxTemplateTriangles = clusterTriangles;
                }
                if (members.length > this.maxTemplateVertices) {
                    this.maxTemplateVertices = members.length;
                }
                this.trianglesPerVertex = Math.max(this.trianglesPerVertex, (clusterTriangles * 1.0) / members.length);
            }
            typeEntries.push(firstCluster);
            typeEntries.push(this.clusterCount - firstCluster);
            typeEntries.push(typeVertices);
            typeEntries.push(0);
        }
        for (const e of typeEntries) {
            this.table.push(e);
        }
        for (const e of clusterEntries) {
            this.table.push(e);
        }
        const app = this.app;
        this.tableBuffer = app.createRawBuffer(this.table.length * 4, "RtxGrassTemplateTable");
        this.vertexTable = app.createRawBuffer(this.templateVertices.length * 4, "RtxGrassTemplateVertices");
        this.uvBuffer = app.createRawBuffer(this.uvs.length * 4, "RtxGrassTemplateUVs");
        const commandList = app.createCommandList();
        commandList.open();
        commandList.writeBuffer(this.tableBuffer, Ref(this.table[0]), this.table.length * 4);
        commandList.writeBuffer(this.vertexTable, Ref(this.templateVertices[0]), this.templateVertices.length * 4);
        commandList.writeBuffer(this.uvBuffer, Ref(this.uvs[0]), this.uvs.length * 4);
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();
        app.releaseResource(commandList.handle);
    }

    /** The template clusters (-test's log). */
    templateClusters(): int {
        return this.clusterCount;
    }

    /** Per template cluster's triangle corner its atlas UV (float2): the shadow rays' alpha test. */
    uvTable(): BufferHandle {
        return this.uvBuffer;
    }

    /** The template table (per type (9): first cluster, clusters, vertices; then per cluster from entry 9: first vertex,
     * vertices, first UV, triangles; uint4 entries). */
    templateTable(): BufferHandle {
        return this.tableBuffer;
    }

    /** The clumps' atlas. */
    atlasTexture(): TextureHandle {
        return this.atlas;
    }

    private sizes(clas: Clas, params: int[]): number[] {
        const sizes: number[] = [0.0, 0.0];
        clas.getOperationSizes(Ref(params[0]), Ref(sizes[0]));
        if (sizes[0] <= 0.0) {
            throw new Error("-rtx: the grass' cluster operations report no storage size");
        }
        return sizes;
    }

    /** The buffers, the templates (built into commandList), the passes: on the first record. */
    private prepare(commandList: CommandList, clas: Clas, instanceBuffer: BufferHandle) {
        const app = this.app;
        // the templates
        const hintBuffer = clas.createBuffer(this.hints.length * 4, "RtxGrassHints");
        const hintIndexBuffer = clas.createBuffer(this.hintIndices.length * 4, "RtxGrassHintIndices");
        commandList.writeBuffer(hintBuffer, Ref(this.hints[0]), this.hints.length * 4);
        commandList.writeBuffer(hintIndexBuffer, Ref(this.hintIndices[0]), this.hintIndices.length * 4);
        const vertexBase: int[] = [0, 0];
        const indexBase: int[] = [0, 0];
        clas.getBufferAddress(hintBuffer, 0.0, Ref(vertexBase[0]));
        clas.getBufferAddress(hintIndexBuffer, 0.0, Ref(indexBase[0]));
        const argInts = this.vulkan ? VK_GRASS_TEMPLATE_ARGS_INTS : GRASS_TEMPLATE_ARGS_INTS;
        const args: int[] = [];
        for (let i = 0; i < this.clusterCount * argInts; i++) {
            args.push(0);
        }
        for (let c = 0; c < this.clusterCount; c++) {
            const tris = this.clusterMeta[c * 5];
            const verts = this.clusterMeta[c * 5 + 1];
            const a = c * argInts;
            args[a] = c;
            // the geometry index: the template cluster's own (the rays' alpha test finds its UVs by it)
            const geometry = c | (this.clusterMeta[c * 5 + 4] == 1 ? GRASS_CLUSTER_FLAG_OPAQUE : 0);
            if (this.vulkan) {
                args[a + 2] = (tris & 0x1FF) | ((verts & 0x1FF) << 9) | (1 << 24);
                args[a + 3] = geometry;
                args[a + 4] = 1 | (12 << 16);
                RtxGrass.addAddress(indexBase, this.clusterMeta[c * 5 + 3], args, a + 6);
                RtxGrass.addAddress(vertexBase, this.clusterMeta[c * 5 + 2] * 4, args, a + 8);
            } else {
                args[a + 2] = (tris & 0xFFFF) | ((verts & 0xFFFF) << 16);
                args[a + 3] = geometry;
                args[a + 5] = 12 | (1 << 16);
                RtxGrass.addAddress(vertexBase, this.clusterMeta[c * 5 + 2] * 4, args, a + 8);
                RtxGrass.addAddress(indexBase, this.clusterMeta[c * 5 + 3], args, a + 10);
            }
        }
        const templateArgs = clas.createBuffer(args.length * 4, "RtxGrassTemplateArgs");
        this.inputs = [hintBuffer, hintIndexBuffer, templateArgs];
        commandList.writeBuffer(templateArgs, Ref(args[0]), args.length * 4);
        const templateOp = clasParams(GRASS_OP_TEMPLATES_FROM_TRIANGLES, this.clusterCount);
        templateOp[4] = this.clusterCount - 1;
        templateOp[6] = GRASS_CLUSTER_TRIANGLES;
        templateOp[7] = GRASS_CLUSTER_VERTICES;
        templateOp[8] = this.totalTriangles;
        templateOp[9] = this.totalVertices;
        templateOp[10] = GRASS_VERTEX_FORMAT_FLOAT32_3;
        templateOp[11] = GRASS_VERTEX_FORMAT_FLOAT32_3;
        const templateSizes = this.sizes(clas, templateOp);
        this.templateStorage = clas.createStorage(templateSizes[0], "RtxGrassTemplates");
        this.templateAddresses = clas.createBuffer(this.clusterCount * 8, "RtxGrassTemplateAddresses");

        // the per-frame operations, at the caps
        this.instantiateOp = clasParams(GRASS_OP_INSTANTIATE_TEMPLATES, RTX_GRASS_CLUSTER_CAP);
        this.instantiateOp[4] = this.clusterCount - 1;
        // (the templates' largest cluster: what the CLASes' storage is sized by)
        this.instantiateOp[6] = this.maxTemplateTriangles;
        this.instantiateOp[7] = this.maxTemplateVertices;
        // (the bin pass holds the vertices to their cap, so the triangles to it times the templates' most per vertex)
        this.instantiateOp[8] = Math.min(RTX_GRASS_CLUSTER_CAP * this.maxTemplateTriangles,
            <int>Math.ceil(RTX_GRASS_VERTEX_CAP * this.trianglesPerVertex));
        this.instantiateOp[9] = RTX_GRASS_VERTEX_CAP;
        this.instantiateOp[10] = GRASS_VERTEX_FORMAT_FLOAT32_3;
        const instantiateSizes = this.sizes(clas, this.instantiateOp);
        this.blasOp = clasParams(GRASS_OP_BLAS_FROM_CLAS, RTX_GRASS_TILES);
        this.blasOp[13] = RTX_GRASS_CLUSTER_CAP;
        this.blasOp[14] = RTX_GRASS_CLUSTER_CAP;
        const blasSizes = this.sizes(clas, this.blasOp);
        const scratchBytes = Math.max(Math.max(templateSizes[1], instantiateSizes[1]), Math.max(blasSizes[1], 256.0));
        this.scratch = clas.createBuffer(scratchBytes, "RtxGrassScratch");
        console.log(`RTX: grass clusters: ${this.clusterCount} templates (at most ${this.maxTemplateTriangles} triangles, ${this.maxTemplateVertices} vertices; ${templateSizes[0]} bytes), ${instantiateSizes[0]} bytes of CLASes and ${blasSizes[0]} of BLASes at the caps, ${scratchBytes} of scratch`);
        clas.executeOperation(commandList.handle, Ref(templateOp[0]), templateArgs, 0.0, argInts * 4, null, this.templateStorage,
            this.scratch as BufferHandle, this.templateAddresses, 0.0, null, 0.0, hintBuffer, hintIndexBuffer);

        this.clasStorage = clas.createStorage(instantiateSizes[0], "RtxGrassClases");
        this.clasAddresses = clas.createBuffer(RTX_GRASS_CLUSTER_CAP * 8, "RtxGrassClasAddresses");
        this.blasStorage = clas.createStorage(blasSizes[0], "RtxGrassBlases");
        this.blasAddresses = clas.createBuffer(RTX_GRASS_TILES * 8, "RtxGrassBlasAddresses");
        this.instantiateArgs = clas.createBuffer(RTX_GRASS_CLUSTER_CAP * GRASS_INSTANTIATE_ARGS_BYTES, "RtxGrassInstantiateArgs");
        this.vertices = clas.createBuffer(RTX_GRASS_VERTEX_CAP * 12, "RtxGrassVertices");
        this.blasArgs = clas.createBuffer(RTX_GRASS_TILES * GRASS_BLAS_ARGS_BYTES, "RtxGrassBlasArgs");
        this.instantiateCount = clas.createBuffer(16, "RtxGrassInstantiateCount");
        this.blasCount = clas.createBuffer(16, "RtxGrassBlasCount");
        this.state = clas.createBuffer(GRASS_STATE_BYTES, "RtxGrassState");
        this.items = clas.createBuffer(RTX_GRASS_CAP * 16, "RtxGrassItems");
        this.readback = app.createReadbackBuffer(32, "RtxGrassReadback");
        this.params = app.createVolatileConstantBuffer(64, "RtxGrassParams");

        // the passes
        const file = "golden_line_grass.hlsl";
        const binCS = app.createShaderWithDefine(file, "rtx_grass_bin_cs", ShaderType.Compute, "GRASS_RTX", "1");
        const scanCS = app.createShaderWithDefine(file, "rtx_grass_scan_cs", ShaderType.Compute, "GRASS_RTX", "1");
        const writeCS = app.createShaderWithDefine(file, "rtx_grass_write_cs", ShaderType.Compute, "GRASS_RTX", "1");
        const instancesCS = app.createShaderWithDefine(file, "rtx_grass_instances_cs", ShaderType.Compute, "GRASS_RTX", "1");
        if (!binCS || !scanCS || !writeCS || !instancesCS) {
            throw new Error("-rtx: the grass' cluster shaders can't be loaded");
        }
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutVolatileConstantBuffer(0);
        layoutDesc.layoutVolatileConstantBuffer(2);
        layoutDesc.layoutVolatileConstantBuffer(3);
        layoutDesc.layoutTextureSRV(0);
        layoutDesc.layoutSampler(0);
        layoutDesc.layoutStructuredBufferSRV(7);
        layoutDesc.layoutStructuredBufferSRV(9);
        layoutDesc.layoutStructuredBufferSRV(10);
        for (let t = 11; t <= 14; t++) {
            layoutDesc.layoutRawBufferSRV(t);
        }
        for (let u = 0; u <= 7; u++) {
            layoutDesc.layoutRawBufferUAV(u);
        }
        const layout = app.createBindingLayout(layoutDesc, ShaderType.Compute);
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, this.sceneGlobals);
        setDesc.bindEntireConstantBuffer(2, this.grassGlobals);
        setDesc.bindEntireConstantBuffer(3, this.params as BufferHandle);
        setDesc.bindTextureSRV(0, this.noise);
        setDesc.bindSampler(0, this.wrap);
        setDesc.bindStructuredBufferSRV(7, this.records);
        setDesc.bindStructuredBufferSRV(9, this.reeds);
        setDesc.bindStructuredBufferSRV(10, this.counters);
        setDesc.bindRawBufferSRV(11, this.tableBuffer);
        setDesc.bindRawBufferSRV(12, this.vertexTable);
        setDesc.bindRawBufferSRV(13, this.templateAddresses as BufferHandle);
        setDesc.bindRawBufferSRV(14, this.blasAddresses as BufferHandle);
        setDesc.bindRawBufferUAV(0, this.state as BufferHandle);
        setDesc.bindRawBufferUAV(1, this.items as BufferHandle);
        setDesc.bindRawBufferUAV(2, this.instantiateArgs as BufferHandle);
        setDesc.bindRawBufferUAV(3, this.vertices as BufferHandle);
        setDesc.bindRawBufferUAV(4, this.blasArgs as BufferHandle);
        setDesc.bindRawBufferUAV(5, instanceBuffer);
        setDesc.bindRawBufferUAV(6, this.instantiateCount as BufferHandle);
        setDesc.bindRawBufferUAV(7, this.blasCount as BufferHandle);
        this.set = app.createBindingSetForLayout(setDesc, layout);
        this.binPipeline = app.createComputePipelineWithLayout(binCS, layout);
        this.scanPipeline = app.createComputePipelineWithLayout(scanCS, layout);
        this.writePipeline = app.createComputePipelineWithLayout(writeCS, layout);
        this.instancesPipeline = app.createComputePipelineWithLayout(instancesCS, layout);
        app.releaseResources([binCS, scanCS, writeCS, instancesCS]);
        this.ready = true;
    }

    private static addAddress(address: int[], offset: int, out: int[], at: int) {
        const lo: number = address[0] < 0 ? address[0] + 4294967296.0 : address[0];
        const sum = lo + offset;
        const carry: int = sum >= 4294967296.0 ? 1 : 0;
        const wrapped = sum - carry * 4294967296.0;
        out[at] = wrapped >= 2147483648.0 ? <int>(wrapped - 4294967296.0) : <int>wrapped;
        out[at + 1] = address[1] + carry;
    }

    /**
     * This frame's grass into the ray-tracing scene, recorded into commandList after the placement: its TLAS instances
     * at base .. base + RTX_GRASS_TILES of instanceBuffer (inactive ones where no tile is). reedCount: the reeds near the
     * camera; on false (the rays off), no clumps.
     */
    record(commandList: CommandList, clas: Clas, instanceBuffer: BufferHandle, base: int, reedCount: int, on: boolean) {
        if (!this.ready) {
            this.prepare(commandList, clas, instanceBuffer);
        }
        const p = this.paramValues;
        p[0] = base;
        p[1] = reedCount;
        p[2] = RTX_GRASS_CLUSTER_CAP;
        p[3] = RTX_GRASS_VERTEX_CAP;
        p[4] = this.cap;
        clas.getBufferAddress(this.clasAddresses as BufferHandle, 0.0, Ref(this.address[0]));
        p[5] = this.address[0];
        p[6] = this.address[1];
        clas.getBufferAddress(this.vertices as BufferHandle, 0.0, Ref(this.address[0]));
        p[7] = this.address[0];
        p[8] = this.address[1];
        // the radius and the tile in millimetres (a volatile buffer takes one whole write)
        p[12] = on ? <int>Math.round(this.radius * 1000.0) : 0;
        p[13] = <int>Math.round(RTX_GRASS_TILE * 1000.0);
        commandList.writeBuffer(this.params as BufferHandle, Ref(p[0]), 64);
        // (this frame's counts; the overflow, word 3, the run's: zeroed once)
        const state = this.state as BufferHandle;
        if (!this.stateZeroed) {
            commandList.writeBuffer(state, Ref(this.zeros[0]), 16);
            this.stateZeroed = true;
        } else {
            commandList.writeBuffer(state, Ref(this.zeros[0]), 12);
        }
        commandList.writeBufferAt(state, 16, Ref(this.zeros[0]), GRASS_STATE_ZERO_BYTES - 16);
        let sources = REED_CAPACITY;
        for (let b = 0; b < 6; b++) {
            sources += GRASS_CAPS[b];
        }
        commandList.dispatch(this.binPipeline as ComputePipelineHandle, this.set, Math.floor((sources + 63) / 64), 1, 1);
        commandList.dispatch(this.scanPipeline as ComputePipelineHandle, this.set, 1, 1, 1);
        commandList.dispatch(this.writePipeline as ComputePipelineHandle, this.set, Math.floor((this.cap + 63) / 64), 1, 1);
        clas.executeOperation(commandList.handle, Ref(this.instantiateOp[0]), this.instantiateArgs as BufferHandle, 0.0,
            GRASS_INSTANTIATE_ARGS_BYTES, this.instantiateCount, this.clasStorage, this.scratch as BufferHandle, this.clasAddresses, 0.0, null,
            0.0, this.vertices, this.templateStorage);
        clas.executeOperation(commandList.handle, Ref(this.blasOp[0]), this.blasArgs as BufferHandle, 0.0, GRASS_BLAS_ARGS_BYTES,
            this.blasCount, this.blasStorage, this.scratch as BufferHandle, this.blasAddresses, 0.0, null, 0.0, this.clasAddresses,
            this.clasStorage);
        commandList.dispatch(this.instancesPipeline as ComputePipelineHandle, this.set, Math.floor((RTX_GRASS_TILES + 63) / 64), 1, 1);
        commandList.copyBuffer(this.readback as BufferHandle, 0, state, 0, 32);
    }

    /** Frees the cluster buffers (before the scene's Clas is destroyed). */
    destroy(clas: Clas) {
        if (!this.ready) {
            return;
        }
        this.ready = false;
        const owned: (BufferHandle | null)[] = [this.templateStorage, this.templateAddresses, this.state, this.items, this.instantiateArgs,
            this.vertices, this.blasArgs, this.instantiateCount, this.blasCount, this.clasStorage, this.clasAddresses, this.blasStorage,
            this.blasAddresses, this.scratch];
        for (const b of owned) {
            if (b) {
                clas.releaseBuffer(b as BufferHandle);
            }
        }
        for (const b of this.inputs) {
            clas.releaseBuffer(b);
        }
        this.inputs = [];
    }

    /** The last frame's counts (-test's checks): waits for the GPU. */
    readCounts() {
        if (!this.ready) {
            return;
        }
        this.app.waitForIdle();
        this.app.readBuffer(this.readback as BufferHandle, Ref(this.counts[0]), 32);
    }

    /** readCounts's: the clumps, clusters and tiles of the last frame, the clumps that didn't fit (all the frames). */
    get clumps(): int {
        return this.counts[0];
    }

    get clusters(): int {
        return this.counts[5];
    }

    get vertexCount(): int {
        return this.counts[2];
    }

    get tiles(): int {
        return this.counts[4];
    }

    get overflow(): int {
        return this.counts[3];
    }
}
