// The Golden Line's RTX showcase (-rtx; not part of the original page): the ray-tracing scene the lit shaders cast
// their rays into. A cluster BLAS per streamed terrain chunk (golden_line_rtxterrain.ts: RTX Mega Geometry), a
// bottom-level acceleration structure per train draw range (its solid parts), and a top-level one rebuilt every frame
// from an instance buffer in render space (z minus the floating origin), as the raster passes draw them. See docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md.
//
// Imported with `import { RtxScene } from "./golden_line_rtx";` (from examples/golden_line/).

import { AccelStructBuildFlags, App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Feature, Frame, SceneAccelStructs, TriangleBlas } from "../../core/donut";
import { RtxTerrain, RTX_TERRAIN_NEAR } from "./golden_line_rtxterrain";
import { TrainRenderer } from "./golden_line_train";
import { RTX_TREE_ROOM, RtxTrees } from "./golden_line_rtxtrees";
import { Clas } from "../../core/clas";
import { RtxGrass, RTX_GRASS_TILES } from "./golden_line_rtxgrass";
import { GpuProfile, PROFILE_GRASS, PROFILE_TERRAIN, PROFILE_TLAS } from "./golden_line_profile";
import { StructuresRenderer } from "./golden_line_structures";

// the most instances the TLAS's CPU part holds (chunks, train ranges, structures; the grass' tiles come after them, RTX_GRASS_TILES,
// then the trees and their far band, RTX_TREE_ROOM more)
export const RTX_MAX_INSTANCES: int = 8192;
// instance masks: what a ray may hit
export const RTX_MASK_TERRAIN: int = 1;
export const RTX_MASK_TRAIN: int = 2;
export const RTX_MASK_TREES: int = 4;
export const RTX_MASK_GRASS: int = 8;
// (the structures: in the reflection rays' mask, not the shadow rays')
export const RTX_MASK_STRUCTURES: int = 16;
// what reflection rays may hit (golden_line_rtxhit.hlsli's): not the grass, which the water's mirror never showed
export const RTX_MASK_REFLECT: int = RTX_MASK_TERRAIN | RTX_MASK_TRAIN | RTX_MASK_TREES | RTX_MASK_STRUCTURES;
// instance ID kinds: the ID's bits from RTX_ID_KIND_SHIFT on say what an instance is (golden_line_shadow.hlsli's
// rtxCandidateSolid picks the alpha test by it), the payload below them (a chunk's index, a tree's prototype)
export const RTX_ID_KIND_SHIFT: int = 20;
export const RTX_KIND_SOLID: int = 0;
export const RTX_KIND_TREE: int = 1;
export const RTX_KIND_GRASS: int = 2;
// (the terrain is kind 0, its payload its hit records' slot; the train's ranges kind 3, their payload the range's number)
export const RTX_KIND_TRAIN: int = 3;
export const RTX_KIND_STRUCTURE: int = 4;
// the most train ranges the train's hit records have entries for
const RTX_TRAIN_MAX_RANGES: int = 1024;
// nvrhi::rt::InstanceFlags: no triangle culling (no effect on the shadow rays, traced without cull flags; for the later
// stages' rays that may cull)
const INSTANCE_NO_CULL: int = 1;
// -test's probe (shaders/golden_line_rtxprobe.hlsl): a 3 x 3 grid of rays straight down onto the terrain, this far
// apart (m), from this far above the camera, and 9 more from the camera down at a slant, reaching this far
const PROBE_RAYS: int = 18;
const PROBE_SPACING = 20.0;
const PROBE_HEIGHT = 500.0;
const PROBE_REACH = 5000.0;

/** The ray-tracing scene: the BLASes and the TLAS over them. */
@final
export class RtxScene {
    private app: App;
    private tlas: SceneAccelStructs = new SceneAccelStructs(null);
    // the cluster operations (core/clas.cpp): RTX Mega Geometry's terrain and grass; freed by destroy() before the app
    private clas: Clas = new Clas(null);
    // the terrain chunks' cluster BLASes
    private terrain: RtxTerrain;
    // the instance buffer when there are no trees to own one (their pass writes after the CPU's instances)
    private ownInstances: BufferHandle | null = null;
    private transform: f32[] = [];
    private instances: int = 0;
    // the train: a BLAS per distinct draw range (mesh, first index, count), and per range drawn its BLAS and object
    private trainAdded = false;
    private trainMeshes: int[] = [];
    private trainVertexBuffers: BufferHandle[] = [];
    private trainIndexBuffers: BufferHandle[] = [];
    private trainKeys: int[] = [];
    private trainBlases: TriangleBlas[] = [];
    private trainRangeBlas: int[] = [];
    private trainRangeObject: int[] = [];
    // the hit records of the reflection rays' hits (golden_line_rtxhitdata.hlsli): the terrain's pool (RtxTerrain's
    // slots) and the train's (initHits: every mesh's vertices and indices, then addTrain's range entries); each train
    // mesh's first index in the train's
    private terrainHit: BufferHandle | null = null;
    private trainHit: BufferHandle | null = null;
    private trainIndexBase: int[] = [];
    // the structures placed alone (the reflection rays' only: StructuresRenderer.rtxScene): this frame's placed meshes
    // and their z, and the instances in the last TLAS
    private structInstances: int = 0;
    private structMeshes: int[] = [];
    private structZs: number[] = [];
    // -test's terrain probe: made on the first setProbe; the camera (render space) it is cast around
    private probeOn = false;
    private probeConstants: f32[] = [<f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0,
        <f32>0.0, <f32>0.0];
    private probePipeline: ComputePipelineHandle | null = null;
    private probeSet: BindingSet = new BindingSet(null);
    private probeBuffer: BufferHandle | null = null;
    private probeCB: BufferHandle | null = null;
    private probeReadback: BufferHandle | null = null;
    private probeResults: int[] = [];

    // cluster BLASes for the terrain and the grass (RTX Mega Geometry); false: -rtx's portable path (the terrain's chunks
    // as triangle BLASes, no grass)
    private useClusters: boolean;

    constructor(app: App, vulkan: boolean, useClusters: boolean) {
        this.app = app;
        this.useClusters = useClusters;
        this.terrain = new RtxTerrain(app, vulkan, useClusters);
        for (let i = 0; i < 12; i++) {
            this.transform.push(<f32>0.0);
        }
    }

    /**
     * The TLAS and the cluster operations. Throws where ray tracing can't run (-rtx asked for it): no ray queries,
     * D3D11; no cluster acceleration structures (on D3D12, main enables the raytracing preview before the device; the
     * portable path makes none).
     */
    init() {
        if (!this.app.isFeatureSupported(Feature.RayQuery)) {
            throw new Error("-rtx: ray tracing isn't available here (ray queries: a ray-tracing GPU on D3D12 or Vulkan)");
        }
        if (this.useClusters) {
            const clas = Clas.create(this.app.getNvrhiDevice());
            if (clas.isNull()) {
                throw new Error("-rtx: cluster acceleration structures aren't available here (D3D12 preview ClustersAndPTLASSupported, Vulkan VK_NV_cluster_acceleration_structure)");
            }
            this.clas = clas;
        }
        this.tlas = this.app.createTopLevelAS(RTX_MAX_INSTANCES + RTX_GRASS_TILES + RTX_TREE_ROOM);
        if (this.tlas.isNull()) {
            throw new Error("-rtx: the top-level acceleration structure can't be made");
        }
        const poolBytes: int = Math.floor(this.terrain.hitPoolBytes());
        const pool = this.app.createRawBuffer(poolBytes, "RtxTerrainHit");
        this.terrainHit = pool;
        this.terrain.setHitPool(pool);
    }

    /**
     * The train's hit records (every mesh's vertices and indices; the ranges' entries follow in addTrain), uploaded into
     * commandList. Before the shaders' binding sets (golden_line_shadows.ts binds them).
     */
    initHits(train: TrainRenderer, commandList: CommandList) {
        const records: int[] = [];
        const indices: int[] = [];
        const vertexBase: int[] = [];
        train.rtxHitRecords(records, indices, vertexBase, this.trainIndexBase);
        const indicesAt: int = 16 + RTX_TRAIN_MAX_RANGES * 16;
        const verticesAt: int = indicesAt + indices.length * 4;
        const buffer = this.app.createRawBuffer(verticesAt + records.length * 4, "RtxTrainHit");
        const header: int[] = [indicesAt, verticesAt, 0, 0];
        commandList.writeBuffer(buffer, Ref(header[0]), 16);
        commandList.writeBufferAt(buffer, indicesAt, Ref(indices[0]), indices.length * 4);
        commandList.writeBufferAt(buffer, verticesAt, Ref(records[0]), records.length * 4);
        this.trainHit = buffer;
    }

    /** The structures in the last TLAS (-test's log and check). */
    structureInstances(): int {
        return this.structInstances;
    }

    /** The terrain's hit records (for the shaders' binding sets). */
    terrainHitBuffer(): BufferHandle {
        return this.terrainHit as BufferHandle;
    }

    /** The train's hit records (initHits; for the shaders' binding sets). */
    trainHitBuffer(): BufferHandle {
        return this.trainHit as BufferHandle;
    }

    /** The terrain's hit slots reused while a TLAS might still reference them (golden_line.rtx_director's check: 0). */
    slotsReusedEarly(): int {
        return this.terrain.slotsReusedEarly;
    }

    /**
     * A streamed chunk's ground: its positions (3 floats a vertex, chunk-local: z from z0) and all its indices, cut into
     * clusters and uploaded into commandList, its cluster BLAS queued (RtxTerrain).
     */
    addChunk(commandList: CommandList, index: int, z0: number, positions: f32[], indices: int[], normals: f32[], colors: f32[],
        extras: f32[]) {
        this.terrain.addChunk(commandList, this.tlas, this.clas, index, z0, positions, indices, normals, colors, extras);
    }

    /**
     * The train's shadow casters (TrainRenderer.rtxRanges), each range of a mesh built into its own BLAS recorded into
     * commandList; placed each frame by build() from the range's object.
     */
    addTrain(train: TrainRenderer, commandList: CommandList) {
        const app = this.app;
        const ranges = train.rtxRanges();
        // each range's entry in the train's hit records: its first index there
        const entries: int[] = [];
        for (let r = 0; r + 3 < ranges.length; r += 4) {
            const mesh = ranges[r];
            const first = ranges[r + 1];
            const count = ranges[r + 2];
            // the mesh's input buffers, once
            let m = this.trainMeshes.indexOf(mesh);
            if (m < 0) {
                const vertexBuffer = app.createAccelStructInputBuffer(train.rtxVertexFloats(mesh) * 4, "RtxTrainVertices");
                const indexBuffer = app.createAccelStructInputBuffer(train.rtxIndexCount(mesh) * 4, "RtxTrainIndices");
                train.rtxWrite(commandList, mesh, vertexBuffer, indexBuffer);
                m = this.trainMeshes.length;
                this.trainMeshes.push(mesh);
                this.trainVertexBuffers.push(vertexBuffer);
                this.trainIndexBuffers.push(indexBuffer);
            }
            // the range's BLAS, once
            let b = -1;
            for (let k = 0; k + 2 < this.trainKeys.length; k += 3) {
                if (this.trainKeys[k] == mesh && this.trainKeys[k + 1] == first && this.trainKeys[k + 2] == count) {
                    b = k / 3;
                    break;
                }
            }
            if (b < 0) {
                const stride = train.rtxStride(mesh);
                const vertexCount = train.rtxVertexFloats(mesh) / stride;
                const blas = app.createEmptyTriangleBlas("RtxTrain");
                blas.addGeometry(this.trainIndexBuffers[m], first * 4, count, this.trainVertexBuffers[m], 0, vertexCount, stride * 4, null);
                if (blas.build(app, commandList, AccelStructBuildFlags.PreferFastTrace) == 0) {
                    throw new Error(`-rtx: the train's acceleration structure (mesh ${mesh}) can't be built`);
                }
                b = this.trainBlases.length;
                this.trainBlases.push(blas);
                this.trainKeys.push(mesh);
                this.trainKeys.push(first);
                this.trainKeys.push(count);
            }
            this.trainRangeBlas.push(b);
            this.trainRangeObject.push(ranges[r + 3]);
            entries.push(this.trainIndexBase[mesh] + first);
            entries.push(0);
            entries.push(0);
            entries.push(0);
        }
        if (this.trainRangeBlas.length > RTX_TRAIN_MAX_RANGES) {
            throw new Error(`-rtx: the train has ${this.trainRangeBlas.length} ranges, more than its hit records' ${RTX_TRAIN_MAX_RANGES}`);
        }
        if (entries.length > 0) {
            commandList.writeBufferAt(this.trainHit as BufferHandle, 16, Ref(entries[0]), entries.length * 4);
        }
        this.trainAdded = true;
    }

    /**
     * A chunk streamed out: its cluster BLAS leaves the next TLAS, and its buffers are freed now. (Frames still in flight
     * may trace the TLASes built over it: SceneAccelStructs holds the buffers for its next 8 builds itself,
     * core/donut_interop.cpp.)
     */
    removeChunk(index: int) {
        this.terrain.removeChunk(this.tlas, this.clas, index);
    }

    /** The streamed-out chunks freed so far (-rtx's long-ride test). */
    releasedChunks(): int {
        return this.terrain.released;
    }

    /** The terrain's chunks' kind of BLAS, for the log: "cluster" or "triangle". */
    terrainBlasKind(): string {
        return this.useClusters ? "cluster" : "triangle";
    }

    /**
     * This frame's TLAS, in render space (z minus originZ), recorded into frame's command list: the chunk nearest cameraZ
     * (world z) still queued built first; then the built chunks, the train as train.update() placed it this frame (its
     * BLASes built the first time), then the trees in reach (after their culling this frame; TreeRenderer.rtxTrees, their
     * instances written on the GPU after the CPU's and the grass'). grass (GrassRenderer.rtxGrass): the grass, wheat
     * and reeds near the camera, from cluster templates (after the placement this frame), reedCount reeds; none while
     * the rays are off (rays false). profile (-profile): the build's parts timed. structures: the meshes placed alone
     * (the viaducts, the bridges, the towns' buildings; its rtxScene), for the reflection rays.
     */
    build(frame: Frame, originZ: number, cameraZ: number, train: TrainRenderer, trees: RtxTrees | null, grass: RtxGrass | null,
        reedCount: int, rays: boolean, profile: GpuProfile | null, structures: StructuresRenderer) {
        const t = this.transform;
        const cl = frame.getCommandList();
        // the nearest queued chunk's clusters and BLAS, before the TLAS reads them
        if (profile) {
            profile.begin(cl, PROFILE_TERRAIN);
        }
        this.terrain.update(cl, this.clas, cameraZ);
        if (profile) {
            profile.end(cl, PROFILE_TERRAIN);
        }
        this.terrain.addInstances(this.tlas, originZ, RTX_MASK_TERRAIN, INSTANCE_NO_CULL, t);
        this.instances = this.terrain.instanceCount();
        if (!this.trainAdded) {
            this.addTrain(train, frame.getCommandList());
        }
        for (let r = 0; r < this.trainRangeBlas.length; r++) {
            train.objectTransform(this.trainRangeObject[r], t);
            // (its ID: the train's kind, the range's number: its hit records' entry)
            this.tlas.addInstanceWithTransform(this.trainBlases[this.trainRangeBlas[r]].getAccelStruct(), RTX_MASK_TRAIN,
                (RTX_KIND_TRAIN << RTX_ID_KIND_SHIFT) | r, INSTANCE_NO_CULL, Ref(t[0]));
            this.instances++;
        }
        // the structures placed alone (only the reflection rays' mask)
        const structs = structures.rtxScene;
        if (structs) {
            this.structMeshes = [];
            this.structZs = [];
            structures.rtxPlaced(this.structMeshes, this.structZs, originZ);
            this.structInstances = structs.addInstances(this.tlas, this.structMeshes, this.structZs, RTX_MASK_STRUCTURES,
                INSTANCE_NO_CULL, RTX_KIND_STRUCTURE << RTX_ID_KIND_SHIFT, t);
            this.instances += this.structInstances;
        }
        // the grass' tiles, then the trees after the CPU's instances, written by the GPU (the cluster BLASes' addresses
        // need the buffer build)
        let instanceBuffer: BufferHandle;
        if (trees) {
            instanceBuffer = trees.instanceBuffer;
        } else {
            if (!this.ownInstances) {
                this.ownInstances = this.app.createInstanceBuffer(RTX_MAX_INSTANCES + RTX_GRASS_TILES, "RtxInstances");
            }
            instanceBuffer = this.ownInstances as BufferHandle;
        }
        let gpuInstances: int = 0;
        if (grass) {
            if (profile) {
                profile.begin(cl, PROFILE_GRASS);
            }
            grass.record(cl, this.clas, instanceBuffer, this.instances, reedCount, rays);
            if (profile) {
                profile.end(cl, PROFILE_GRASS);
            }
            gpuInstances = RTX_GRASS_TILES;
        }
        if (trees) {
            trees.record(cl, this.instances + gpuInstances);
            gpuInstances += trees.room();
        }
        if (profile) {
            profile.begin(cl, PROFILE_TLAS);
        }
        frame.buildTopLevelASFromBuffer(this.tlas, instanceBuffer, gpuInstances);
        if (profile) {
            profile.end(cl, PROFILE_TLAS);
        }
        if (this.probeOn) {
            this.recordProbe(cl);
        }
    }

    /**
     * -test: from now on each build() also casts the terrain probe's rays down around (x, y, z), the camera in render
     * space; terrainFailure reads the last frame's.
     */
    setProbe(x: number, y: number, z: number) {
        if (!this.probeOn) {
            const app = this.app;
            const cs = app.createShader("golden_line_rtxprobe.hlsl", "rtx_probe_cs", ShaderType.Compute);
            const layoutDesc = BindingLayoutDesc.create();
            layoutDesc.layoutVolatileConstantBuffer(0);
            layoutDesc.layoutAccelStruct(0);
            layoutDesc.layoutRawBufferSRV(1);
            layoutDesc.layoutRawBufferUAV(0);
            const layout = app.createBindingLayout(layoutDesc, ShaderType.Compute);
            this.probeCB = app.createVolatileConstantBuffer(48, "RtxProbeConstants");
            this.probeBuffer = app.createRawBuffer(PROBE_RAYS * 16, "RtxProbe");
            this.probeReadback = app.createReadbackBuffer(PROBE_RAYS * 16, "RtxProbeReadback");
            const setDesc = BindingSetDesc.create();
            setDesc.bindEntireConstantBuffer(0, this.probeCB as BufferHandle);
            setDesc.bindAccelStruct(0, this.tlas.getTopLevelAS());
            setDesc.bindRawBufferSRV(1, this.terrainHit as BufferHandle);
            setDesc.bindRawBufferUAV(0, this.probeBuffer as BufferHandle);
            this.probeSet = app.createBindingSetForLayout(setDesc, layout);
            this.probePipeline = app.createComputePipelineWithLayout(cs, layout);
            app.releaseResource(cs);
            for (let i = 0; i < PROBE_RAYS * 4; i++) {
                this.probeResults.push(0);
            }
            this.probeOn = true;
        }
        const c = this.probeConstants;
        c[0] = <f32>x;
        c[1] = <f32>(y + PROBE_HEIGHT);
        c[2] = <f32>z;
        c[3] = <f32>PROBE_REACH;
        c[4] = <f32>PROBE_SPACING;
        c[8] = <f32>x;
        c[9] = <f32>y;
        c[10] = <f32>z;
    }

    private recordProbe(cl: CommandList) {
        cl.writeBuffer(this.probeCB as BufferHandle, Ref(this.probeConstants[0]), 48);
        cl.dispatch(this.probePipeline as ComputePipelineHandle, this.probeSet, 1, 1, 1);
        cl.copyBuffer(this.probeReadback as BufferHandle, 0, this.probeBuffer as BufferHandle, 0, PROBE_RAYS * 16);
    }

    /**
     * The probe's rays that hit the terrain in the last frame (setProbe; waits for the GPU), or (shaded) those whose hit
     * records gave a plausible ground: an albedo's luminance in 0.02..0.8, a normal facing up.
     */
    private probeHits(shaded: boolean): int {
        if (!this.probeOn) {
            return -1;
        }
        this.app.waitForIdle();
        this.app.readBuffer(this.probeReadback as BufferHandle, Ref(this.probeResults[0]), PROBE_RAYS * 16);
        const field: int = shaded ? 2 : 0;
        let hits: int = 0;
        for (let i = 0; i < PROBE_RAYS; i++) {
            if (this.probeResults[i * 4 + field] != 0) {
                hits++;
            }
        }
        return hits;
    }

    /**
     * -test's terrain checks (logs its lines first): some chunk built as a cluster BLAS, the probe's rays (setProbe) all
     * hitting the terrain, none queued within RTX_TERRAIN_NEAR of cameraZ (world z). "" if they hold.
     */
    terrainFailure(cameraZ: number): string {
        const terrain = this.terrain;
        if (terrain.useClusters) {
            console.log(`RTX: terrain ${terrain.instanceCount()} chunks as cluster BLASes, ${terrain.clusters} clusters, at most ${terrain.mostBuilds} built in a frame`);
        } else {
            console.log(`RTX: terrain ${terrain.instanceCount()} chunks as triangle BLASes, ${terrain.clusters} clusters as geometries, at most ${terrain.mostBuilds} built in a frame`);
        }
        if (terrain.built == 0) {
            return "-rtx: no chunk is in a BLAS";
        }
        // (rays must hit it: the TLAS may hold a chunk they miss)
        const hits = this.probeHits(false);
        console.log(`RTX terrain probe: ${hits} of ${PROBE_RAYS} rays hit the terrain`);
        if (hits != PROBE_RAYS) {
            return `-rtx: ${PROBE_RAYS - hits} of ${PROBE_RAYS} probe rays missed the terrain's cluster BLASes`;
        }
        // (and their hits found the ground's hit records: the reflection rays' material)
        const shaded = this.probeHits(true);
        console.log(`RTX terrain hits: ${shaded} of ${PROBE_RAYS} shaded`);
        if (shaded != PROBE_RAYS) {
            return `-rtx: ${PROBE_RAYS - shaded} of ${PROBE_RAYS} terrain hits have no material`;
        }
        const near = terrain.queuedNear(cameraZ, RTX_TERRAIN_NEAR);
        if (near > 0) {
            return `-rtx: ${near} chunks within ${RTX_TERRAIN_NEAR} m are still queued`;
        }
        return "";
    }

    /** The chunks streamed in, built or queued (-test's check). */
    terrainChunks(): int {
        return this.terrain.instanceCount() + this.terrain.queued();
    }

    /** Frees the cluster operations, and first the cluster buffers of grass (the RtxGrass build() was given). */
    destroy(grass: RtxGrass | null) {
        if (grass && !this.clas.isNull()) {
            grass.destroy(this.clas);
        }
        if (!this.clas.isNull()) {
            this.clas.destroy();
            this.clas = new Clas(null);
        }
    }

    /** For the shaders' binding sets. */
    topLevelAS(): AccelStructHandle {
        return this.tlas.getTopLevelAS();
    }

    /** The train's ranges in the TLAS (0 before the first build; -test's check). */
    trainRangeCount(): int {
        return this.trainRangeBlas.length;
    }

    /** The instances in the last TLAS built (-test's check). */
    instanceCount(): int {
        return this.instances;
    }
}
