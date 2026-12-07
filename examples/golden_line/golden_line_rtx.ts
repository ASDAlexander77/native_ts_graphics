// The Golden Line's RTX showcase (-rtx; not part of the original page): the ray-tracing scene the lit shaders cast
// their rays into. A bottom-level acceleration structure per streamed terrain chunk (and, later, per train draw
// range), and a top-level one rebuilt every frame in render space (z minus the floating origin), as the raster
// passes draw them. See docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md.
//
// Imported with `import { RtxScene } from "./golden_line_rtx";` (from examples/golden_line/).

import { AccelStructBuildFlags, App, CommandList, Feature, Frame, SceneAccelStructs, TriangleBlas } from "../../core/donut";

// the most instances the TLAS holds (chunks, train ranges, later the trees and the grass)
export const RTX_MAX_INSTANCES: int = 8192;
// instance masks: what a ray may hit
export const RTX_MASK_TERRAIN: int = 1;
export const RTX_MASK_TRAIN: int = 2;
// nvrhi::rt::InstanceFlags: no triangle culling (the ground's skirts and the train's thin parts face both ways)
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
    private chunks: RtxChunk[] = [];
    // chunks streamed out: freed on the next build, once the TLAS built over them last frame is done with
    // (the command lists that use a resource hold it until the GPU has finished them)
    private dropped: RtxChunk[] = [];
    private transform: f32[] = [];
    private instances: int = 0;

    constructor(app: App) {
        this.app = app;
        for (let i = 0; i < 12; i++) {
            this.transform.push(<f32>0.0);
        }
    }

    /** The TLAS. Throws where ray tracing can't run (-rtx asked for it): no ray queries, D3D11. */
    init() {
        if (!this.app.isFeatureSupported(Feature.RayQuery)) {
            throw new Error("-rtx: ray tracing isn't available here (ray queries: an RTX GPU on D3D12 or Vulkan)");
        }
        this.tlas = this.app.createTopLevelAS(RTX_MAX_INSTANCES);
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

    /** A chunk streamed out: its BLAS leaves the next TLAS and is freed on the build after. */
    removeChunk(index: int) {
        for (let k = 0; k < this.chunks.length; k++) {
            if (this.chunks[k].index == index) {
                this.dropped.push(this.chunks[k]);
                this.chunks[k] = this.chunks[this.chunks.length - 1];
                this.chunks.pop();
                return;
            }
        }
    }

    /** This frame's TLAS, in render space (z minus originZ), recorded into frame's command list. */
    build(frame: Frame, originZ: number) {
        const app = this.app;
        for (const chunk of this.dropped) {
            app.releaseObject(chunk.blas.handle);
            app.releaseResource(chunk.vertexBuffer);
            app.releaseResource(chunk.indexBuffer);
        }
        this.dropped = [];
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
        frame.buildTopLevelAS(this.tlas);
    }

    /** For the shaders' binding sets. */
    topLevelAS(): AccelStructHandle {
        return this.tlas.getTopLevelAS();
    }

    /** The instances in the last TLAS built (-test's check). */
    instanceCount(): int {
        return this.instances;
    }
}
