// The Golden Line's RTX showcase (-rtx; not part of the original page): the ray-tracing scene the lit shaders cast
// their rays into. A bottom-level acceleration structure per streamed terrain chunk and per train draw range (its
// solid parts), and a top-level one rebuilt every frame in render space (z minus the floating origin), as the
// raster passes draw them. See docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md.
//
// Imported with `import { RtxScene } from "./golden_line_rtx";` (from examples/golden_line/).

import { AccelStructBuildFlags, App, CommandList, Feature, Frame, SceneAccelStructs, TriangleBlas } from "../../core/donut";
import { TrainRenderer } from "./golden_line_train";
import { RTX_TREE_CAP, RtxTrees } from "./golden_line_rtxtrees";
import { Clas } from "../../core/clas";

// the most instances the TLAS's CPU part holds (chunks, train ranges; the trees come after them, RTX_TREE_CAP more)
export const RTX_MAX_INSTANCES: int = 8192;
// instance masks: what a ray may hit
export const RTX_MASK_TERRAIN: int = 1;
export const RTX_MASK_TRAIN: int = 2;
export const RTX_MASK_TREES: int = 4;
// nvrhi::rt::InstanceFlags: no triangle culling (no effect on the shadow rays, traced without cull flags; for the later
// stages' rays that may cull)
const INSTANCE_NO_CULL: int = 1;

/** One terrain chunk's BLAS and the input buffers it was built from. */
@final
class RtxChunk {
    constructor(public index: int, public z0: number, public blas: TriangleBlas, public vertexBuffer: BufferHandle,
        public indexBuffer: BufferHandle) {
    }
}

/** The ray-tracing scene: the BLASes and the TLAS over them. */
@final
export class RtxScene {
    private app: App;
    private tlas: SceneAccelStructs = new SceneAccelStructs(null);
    // the cluster operations (core/clas.cpp): RTX Mega Geometry's terrain and grass; freed by destroy() before the app
    private clas: Clas = new Clas(null);
    private chunks: RtxChunk[] = [];
    // the streamed-out chunks freed so far (-rtx's long-ride test)
    releasedChunks: int = 0;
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

    constructor(app: App) {
        this.app = app;
        for (let i = 0; i < 12; i++) {
            this.transform.push(<f32>0.0);
        }
    }

    /**
     * The TLAS and the cluster operations. Throws where ray tracing can't run (-rtx asked for it): no ray queries,
     * D3D11; no cluster acceleration structures (on D3D12, main enables the raytracing preview before the device).
     */
    init() {
        if (!this.app.isFeatureSupported(Feature.RayQuery)) {
            throw new Error("-rtx: ray tracing isn't available here (ray queries: an RTX GPU on D3D12 or Vulkan)");
        }
        const clas = Clas.create(this.app.getNvrhiDevice());
        if (clas.isNull()) {
            throw new Error("-rtx: cluster acceleration structures aren't available here (D3D12 preview ClustersAndPTLASSupported, Vulkan VK_NV_cluster_acceleration_structure)");
        }
        this.clas = clas;
        this.tlas = this.app.createTopLevelAS(RTX_MAX_INSTANCES + RTX_TREE_CAP);
        if (this.tlas.isNull()) {
            throw new Error("-rtx: the top-level acceleration structure can't be made");
        }
    }

    /**
     * A streamed chunk's ground: its positions (3 floats a vertex, chunk-local: z from z0) and all its indices, built
     * into a BLAS recorded into commandList.
     */
    addChunk(commandList: CommandList, index: int, z0: number, positions: f32[], indices: int[]) {
        const app = this.app;
        const vertexBuffer = app.createAccelStructInputBuffer(positions.length * 4, "RtxGroundVertices");
        const indexBuffer = app.createAccelStructInputBuffer(indices.length * 4, "RtxGroundIndices");
        commandList.writeBuffer(vertexBuffer, Ref(positions[0]), positions.length * 4);
        commandList.writeBuffer(indexBuffer, Ref(indices[0]), indices.length * 4);
        const blas = app.createEmptyTriangleBlas("RtxGround");
        blas.addGeometry(indexBuffer, 0, indices.length, vertexBuffer, 0, positions.length / 3, 12, null);
        if (blas.build(app, commandList, AccelStructBuildFlags.PreferFastTrace) == 0) {
            throw new Error(`-rtx: chunk ${index}'s acceleration structure can't be built`);
        }
        this.chunks.push(new RtxChunk(index, z0, blas, vertexBuffer, indexBuffer));
    }

    /**
     * The train's shadow casters (TrainRenderer.rtxRanges), each range of a mesh built into its own BLAS recorded into
     * commandList; placed each frame by build() from the range's object.
     */
    addTrain(train: TrainRenderer, commandList: CommandList) {
        const app = this.app;
        const ranges = train.rtxRanges();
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
        }
        this.trainAdded = true;
    }

    /**
     * A chunk streamed out: its BLAS leaves the next TLAS, and is freed now. (Frames still in flight may trace the TLASes
     * built over it: SceneAccelStructs holds the BLASes of its last 8 builds itself, core/donut_interop.cpp.)
     */
    removeChunk(index: int) {
        for (let k = 0; k < this.chunks.length; k++) {
            const chunk = this.chunks[k];
            if (chunk.index == index) {
                this.app.releaseObject(chunk.blas.handle);
                this.app.releaseResource(chunk.vertexBuffer);
                this.app.releaseResource(chunk.indexBuffer);
                this.releasedChunks++;
                // (compacted by a swap with the last, then a pop)
                const last = this.chunks.length - 1;
                if (k != last) {
                    [this.chunks[k], this.chunks[last]] = [this.chunks[last], this.chunks[k]];
                }
                this.chunks.pop();
                return;
            }
        }
    }

    /**
     * This frame's TLAS, in render space (z minus originZ), recorded into frame's command list: the chunks, then the
     * train as train.update() placed it this frame (its BLASes built the first time), then the trees in reach (after
     * their culling this frame; TreeRenderer.rtxTrees, their instances written on the GPU after the CPU's).
     */
    build(frame: Frame, originZ: number, train: TrainRenderer, trees: RtxTrees | null) {
        const t = this.transform;
        this.instances = 0;
        for (const chunk of this.chunks) {
            for (let i = 0; i < 12; i++) {
                t[i] = <f32>0.0;
            }
            t[0] = <f32>1.0;
            t[5] = <f32>1.0;
            t[10] = <f32>1.0;
            t[11] = <f32>(chunk.z0 - originZ);
            this.tlas.addInstanceWithTransform(chunk.blas.getAccelStruct(), RTX_MASK_TERRAIN, this.instances, INSTANCE_NO_CULL, Ref(t[0]));
            this.instances++;
        }
        if (!this.trainAdded) {
            this.addTrain(train, frame.getCommandList());
        }
        for (let r = 0; r < this.trainRangeBlas.length; r++) {
            train.objectTransform(this.trainRangeObject[r], t);
            this.tlas.addInstanceWithTransform(this.trainBlases[this.trainRangeBlas[r]].getAccelStruct(), RTX_MASK_TRAIN, this.instances,
                INSTANCE_NO_CULL, Ref(t[0]));
            this.instances++;
        }
        // the trees after the CPU's instances, written by the GPU
        if (trees) {
            trees.record(frame.getCommandList(), this.instances);
            frame.buildTopLevelASFromBuffer(this.tlas, trees.instanceBuffer, trees.cap);
        } else {
            frame.buildTopLevelAS(this.tlas);
        }
    }

    /** Frees the cluster operations' buffers: before the app. */
    destroy() {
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
