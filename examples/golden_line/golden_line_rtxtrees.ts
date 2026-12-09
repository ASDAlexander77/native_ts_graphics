// The Golden Line's RTX showcase (-rtx; not part of the original page): the trees in the ray-tracing scene. Per tree
// prototype a near BLAS (its wood, and its leaves cut out by opacity micromaps baked at start-up from the foliage's alpha
// by the Opacity Micro-Map SDK's GPU baker, examples/opacity_micromaps/omm_bake.cpp) and a far one (its solid far
// caster), built once; every frame a
// compute pass (golden_line_trees.hlsl's rtx_trees_cs) writes an instance for each tree in reach into the TLAS's
// instance buffer, after the CPU's instances (the chunks, the train: golden_line_rtx.ts), placed as the draws place
// it. See docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md (stage 3).
//
// Imported with `import { RtxTrees } from "./golden_line_rtxtrees";` (from examples/golden_line/).

import { AccelStructBuildFlags, App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Feature, ShaderType, TriangleBlas } from "../../core/donut";
import { OmmBaker } from "../opacity_micromaps/omm_bake";
import { TreeCore, TreeMeshes, VEG_SLOTS, VEG_SLOT_CAP, VEG_VERTEX_FLOATS } from "./golden_line_treecore";
import { PROTO_COUNT } from "./golden_line_treegen";
import { RTX_GRASS_TILES } from "./golden_line_rtxgrass";

// the instances the trees may take in the TLAS (each frame's trees in reach, near and far; golden_line.rtx's
// -test fails when they overflow it)
export const RTX_TREE_CAP: int = 131072;
// the band's instances (past the shadow rays' 960 m to the raster's 2900 m, thinned as its impostors are: the
// reflection and lighting rays'; a 20000-frame director ride's busiest frame took 50742), after the trees' room; those that don't
// fit are only counted (bandDropped)
export const RTX_TREE_BAND_CAP: int = 65536;
// the TLAS's room for the trees: theirs and the band's
export const RTX_TREE_ROOM: int = RTX_TREE_CAP + RTX_TREE_BAND_CAP;
// the instances the TLAS's CPU part may take (golden_line_rtx.ts's RTX_MAX_INSTANCES)
const RTX_CPU_INSTANCES: int = 8192;
// the leaves' micromaps: the foliage's alpha channel against leaf_ps's cut, 4-state (the unknown micro-triangles
// alpha-tested by the rays), up to subdivision level 9, the SDK's dynamic subdivision at opacity_micromaps' scale
const OMM_ALPHA_CHANNEL: int = 3;
const OMM_ALPHA_CUTOFF = 0.45;
const OMM_MAX_SUBDIVISION: int = 9;
const OMM_SUBDIVISION_SCALE = 2.0;
// the histograms' room (entries of three ints)
const OMM_MAX_USAGE: int = 64;
// nvrhi::rt::GeometryFlags: none (the leaves: their micromaps, then the rays' alpha test), opaque (the wood)
const GEOMETRY_FLAG_NONE: int = 0;
// nvrhi::rt::OpacityMicromapBuildFlags::FastTrace
const OMM_BUILD_FAST_TRACE: int = 1;
// TreeCore.rtxRange's kinds
const RANGE_WOOD: int = 0;
const RANGE_LEAF: int = 1;
const RANGE_FAR: int = 2;

/** The trees' BLASes, their input buffers, and the pass that instances them. */
@final
export class RtxTrees {
    private app: App;
    // the trees' instances this frame may take (RTX_TREE_CAP, or less: -rtxTreeCap)
    cap: int = RTX_TREE_CAP;
    // the band's (RTX_TREE_BAND_CAP, or less: -rtxTreeBand; 0 leaves the far trees out)
    bandCap: int = RTX_TREE_BAND_CAP;
    // the leaves cut out by opacity micromaps (before init); false: the leaves are non-opaque geometry the rays
    // alpha-test whole (-rtx's portable path where the GPU has no micromaps, or -rtxNoOmm)
    micromaps = true;
    // the TLAS's instance buffer: the CPU's instances, then the trees'
    instanceBuffer: BufferHandle;
    private positions: BufferHandle;
    private texCoords: BufferHandle;
    private indices: BufferHandle;
    private foliage: TextureHandle;
    private addresses: BufferHandle;
    private counters: BufferHandle;
    private readback: BufferHandle;
    // the first tree instance's ID | mask << 24, flags word and BLAS address (-test's check of its kind)
    private instanceReadback: BufferHandle;
    private firstInstance: int[] = [0, 0, 0, 0];
    private nearBlases: TriangleBlas[] = [];
    private farBlases: TriangleBlas[] = [];
    private leafFirsts: int[] = [];
    private clearPipeline: ComputePipelineHandle;
    private fillPipeline: ComputePipelineHandle;
    private set: BindingSet = new BindingSet(null);
    private push: int[] = [0, 0, 0, 0];
    private zeros: int[] = [0, 0, 0, 0, 0, 0, 0, 0];
    // the counters read back (readCounts): near, far, taken (the last frame); overflowed, near trees given the far
    // caster (all the frames: zeroed once)
    private counts: int[] = [0, 0, 0, 0, 0, 0, 0, 0];
    private countersZeroed = false;
    // the bakes' micro-triangles left unknown, and all of them (the log's line)
    unknownMicroTriangles: int = 0;
    microTriangles: int = 0;

    constructor(app: App) {
        this.app = app;
    }

    /**
     * The input buffers and BLASes from the trees' meshes (TreeRenderer's: one vertex and one index buffer for all the
     * prototypes, core's ranges into them), on command lists of its own, waited for (with no other open: the baker opens
     * its own); the pass reads the trees (treeBuffer, slotBuffer:
     * TreeRenderer's), the culling's constants (globals) and the prototypes (protoBuffer). The leaves' micromaps are baked
     * from foliage (uploaded, the GPU idle) first (unless micromaps is false). Throws where opacity micromaps can't be made.
     */
    init(meshes: TreeMeshes, core: TreeCore, treeBuffer: BufferHandle, slotBuffer: BufferHandle,
        globals: BufferHandle, protoBuffer: BufferHandle, foliage: TextureHandle) {
        const app = this.app;
        if (this.micromaps && !app.isFeatureSupported(Feature.RayTracingOpacityMicromap)) {
            throw new Error("-rtx: opacity micromaps aren't available here (D3D12 raytracing tier 1.2, Vulkan VK_EXT_opacity_micromap)");
        }
        const vertices = meshes.vertices;
        const vertexCount: int = vertices.length / VEG_VERTEX_FLOATS;
        // tight positions (the BLASes) and texture coordinates (the micromaps' bake, the shadow rays' alpha test)
        let xyz: f32[] = [];
        let uv: f32[] = [];
        for (let v = 0; v < vertexCount; v++) {
            const at = v * VEG_VERTEX_FLOATS;
            xyz.push(vertices[at]);
            xyz.push(vertices[at + 1]);
            xyz.push(vertices[at + 2]);
            uv.push(vertices[at + 6]);
            uv.push(vertices[at + 7]);
        }
        const indexList = meshes.indices;
        const commandList = app.createCommandList();
        commandList.open();
        this.positions = app.createAccelStructInputBuffer(xyz.length * 4, "RtxTreePositions");
        this.texCoords = app.createAccelStructInputRawBuffer(uv.length * 4, "RtxTreeTexCoords");
        this.indices = app.createAccelStructInputRawBuffer(indexList.length * 4, "RtxTreeIndices");
        commandList.writeBuffer(this.positions, Ref(xyz[0]), xyz.length * 4);
        commandList.writeBuffer(this.texCoords, Ref(uv[0]), uv.length * 4);
        commandList.writeBuffer(this.indices, Ref(indexList[0]), indexList.length * 4);
        this.foliage = foliage;
        // (the baker reads them: on the GPU before it runs, its own command lists waited for)
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();

        // the leaves' micromaps, per prototype (the baker's buffers are only the builds' inputs: it goes once they ran)
        const micromaps = this.micromaps;
        const baker = micromaps ? OmmBaker.create(app.getNvrhiDevice()) : new OmmBaker(null);
        if (micromaps && baker.isNull()) {
            throw new Error("-rtx: the trees' opacity micromaps need the Opacity Micro-Map SDK (a WITH_OMM_SDK build)");
        }
        let range: int[] = [0, 0];
        let histogram: int[] = [];
        let usage: int[] = [];
        for (let i = 0; i < OMM_MAX_USAGE * 3; i++) {
            histogram.push(0);
            usage.push(0);
        }
        // the bakes first (the baker's command lists, none of ours open), then the builds
        let bakes: int[] = [];
        for (let p = 0; p < PROTO_COUNT; p++) {
            core.rtxRange(RANGE_LEAF, p, range);
            this.leafFirsts.push(range[0]);
            if (!micromaps) {
                continue;
            }
            const bake = baker.bake(foliage, OMM_ALPHA_CHANNEL, OMM_ALPHA_CUTOFF, this.texCoords, this.indices, range[0], range[1],
                OMM_MAX_SUBDIVISION, true, OMM_SUBDIVISION_SCALE);
            if (bake < 0) {
                baker.destroy();
                throw new Error(`-rtx: tree prototype ${p}'s opacity micromaps can't be baked`);
            }
            bakes.push(bake);
        }
        commandList.open();
        // per prototype: near (wood, then leaves), far (the solid far caster); their addresses for the pass
        this.addresses = app.createStructuredBuffer(8, 2 * PROTO_COUNT, "RtxTreeBlasAddresses");
        for (let p = 0; p < PROTO_COUNT; p++) {
            const near = app.createEmptyTriangleBlas("RtxTreeNear");
            core.rtxRange(RANGE_WOOD, p, range);
            near.addGeometry(this.indices, range[0] * 4, range[1], this.positions, 0, vertexCount, 12, null);
            core.rtxRange(RANGE_LEAF, p, range);
            near.addGeometry(this.indices, range[0] * 4, range[1], this.positions, 0, vertexCount, 12, null);
            near.setGeometryFlags(1, GEOMETRY_FLAG_NONE);
            if (micromaps) {
                const bake = bakes[p];
                const histogramCount = baker.getArrayHistogram(bake, Ref(histogram[0]), OMM_MAX_USAGE);
                const usageCount = baker.getIndexHistogram(bake, Ref(usage[0]), OMM_MAX_USAGE);
                const omm = histogramCount > 0 && histogramCount <= OMM_MAX_USAGE && usageCount <= OMM_MAX_USAGE
                    ? app.createOpacityMicromap(commandList, baker.getArrayBuffer(bake), 0, baker.getDescBuffer(bake), 0, Ref(histogram[0]),
                        histogramCount, OMM_BUILD_FAST_TRACE, "RtxTreeLeaves")
                    : null;
                if (!omm) {
                    baker.destroy();
                    throw new Error(`-rtx: tree prototype ${p}'s opacity micromaps can't be made`);
                }
                near.setGeometryOpacityMicromap(1, omm as OpacityMicromapHandle, baker.getIndexBuffer(bake), 0, baker.getIndexFormat(bake),
                    Ref(usage[0]), usageCount);
                this.unknownMicroTriangles += baker.getStat(bake, 4);
                this.microTriangles += baker.getStat(bake, 2) + baker.getStat(bake, 3) + baker.getStat(bake, 4);
            }
            if (near.build(app, commandList, AccelStructBuildFlags.PreferFastTrace) == 0) {
                throw new Error(`-rtx: tree prototype ${p}'s acceleration structure can't be built`);
            }
            const far = app.createEmptyTriangleBlas("RtxTreeFar");
            core.rtxRange(RANGE_FAR, p, range);
            far.addGeometry(this.indices, range[0] * 4, range[1], this.positions, 0, vertexCount, 12, null);
            if (far.build(app, commandList, AccelStructBuildFlags.PreferFastTrace) == 0) {
                throw new Error(`-rtx: tree prototype ${p}'s far acceleration structure can't be built`);
            }
            commandList.writeAccelStructAddress(this.addresses, p * 8, near.getAccelStruct());
            commandList.writeAccelStructAddress(this.addresses, (PROTO_COUNT + p) * 8, far.getAccelStruct());
            this.nearBlases.push(near);
            this.farBlases.push(far);
        }
        // (the micromaps and BLASes built before the baker's buffers go)
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();
        if (micromaps) {
            baker.destroy();
            console.log(`RTX: tree micromaps baked (${this.unknownMicroTriangles} unknown of ${this.microTriangles} micro-triangles)`);
        } else {
            console.log("RTX: trees' leaves alpha-tested, no micromaps");
        }
        app.releaseResource(commandList.handle);

        // the pass
        this.instanceBuffer = app.createInstanceBuffer(RTX_CPU_INSTANCES + RTX_GRASS_TILES + RTX_TREE_ROOM, "RtxInstances");
        this.counters = app.createRWStructuredBuffer(4, 8, "RtxTreeCounters");
        this.readback = app.createReadbackBuffer(32, "RtxTreeCountersReadback");
        this.instanceReadback = app.createReadbackBuffer(16, "RtxTreeInstanceReadback");
        const file = "golden_line_trees.hlsl";
        const clearCS = app.createShaderWithDefine(file, "rtx_trees_clear_cs", ShaderType.Compute, "TREES_RTX", "1");
        const fillCS = app.createShaderWithDefine(file, "rtx_trees_cs", ShaderType.Compute, "TREES_RTX", "1");
        if (!clearCS || !fillCS) {
            throw new Error("-rtx: the trees' instance shaders can't be loaded");
        }
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutPushConstants(1, 16);
        layoutDesc.layoutVolatileConstantBuffer(2);
        layoutDesc.layoutStructuredBufferSRV(3);
        layoutDesc.layoutStructuredBufferSRV(4);
        layoutDesc.layoutStructuredBufferSRV(10);
        layoutDesc.layoutStructuredBufferSRV(11);
        layoutDesc.layoutRawBufferUAV(0);
        layoutDesc.layoutStructuredBufferUAV(1);
        const layout = app.createBindingLayout(layoutDesc, ShaderType.Compute);
        const setDesc = BindingSetDesc.create();
        setDesc.bindPushConstants(1, 16);
        setDesc.bindEntireConstantBuffer(2, globals);
        setDesc.bindStructuredBufferSRV(3, treeBuffer);
        setDesc.bindStructuredBufferSRV(4, slotBuffer);
        setDesc.bindStructuredBufferSRV(10, protoBuffer);
        setDesc.bindStructuredBufferSRV(11, this.addresses);
        setDesc.bindRawBufferUAV(0, this.instanceBuffer);
        setDesc.bindStructuredBufferUAV(1, this.counters);
        this.set = app.createBindingSetForLayout(setDesc, layout);
        this.clearPipeline = app.createComputePipelineWithLayout(clearCS, layout);
        this.fillPipeline = app.createComputePipelineWithLayout(fillCS, layout);
    }

    /**
     * This frame's tree instances into the instance buffer from index base (after the CPU's), recorded into
     * commandList after the trees' culling (its constants); then the TLAS is built over base + room() instances.
     */
    record(commandList: CommandList, base: int) {
        this.push[0] = base;
        this.push[1] = this.cap;
        this.push[2] = this.bandCap;
        // (this frame's counts; the run's once)
        commandList.writeBuffer(this.counters, Ref(this.zeros[0]), this.countersZeroed ? 16 : 32);
        this.countersZeroed = true;
        commandList.dispatchWithPushConstants(this.clearPipeline, this.set, Ref(this.push[0]), 16, Math.floor((this.room() + 63) / 64), 1, 1);
        commandList.dispatchWithPushConstants(this.fillPipeline, this.set, Ref(this.push[0]), 16, (VEG_SLOTS * VEG_SLOT_CAP) / 64, 1, 1);
        commandList.copyBuffer(this.readback, 0, this.counters, 0, 32);
        commandList.copyBuffer(this.instanceReadback, 0, this.instanceBuffer, base * 64 + 48, 16);
    }

    /** The last frame's counters (-test's checks): waits for the GPU. */
    readCounts() {
        this.app.waitForIdle();
        this.app.readBuffer(this.readback, Ref(this.counts[0]), 32);
        this.app.readBuffer(this.instanceReadback, Ref(this.firstInstance[0]), 16);
    }

    /** readCounts's: the first tree instance's ID (its kind in the bits from RTX_ID_KIND_SHIFT on). */
    get firstInstanceID(): int {
        return this.firstInstance[0] & 0xFFFFFF;
    }

    /** readCounts's: the trees instanced near and far (the last frame), those that didn't fit (all the frames). */
    get nearCount(): int {
        return this.counts[0];
    }

    get farCount(): int {
        return this.counts[1];
    }

    get overflow(): int {
        return this.counts[4];
    }

    /** readCounts's: the band's trees instanced (the last frame), those that didn't fit its room (all the frames). */
    get bandCount(): int {
        return Math.min(this.counts[3], this.bandCap);
    }

    get bandDropped(): int {
        return this.counts[6];
    }

    /** readCounts's: the most band trees in reach in any frame (all the frames; RTX_TREE_BAND_CAP's sizing). */
    get bandPeak(): int {
        return this.counts[7];
    }

    get bandRoom(): int {
        return this.bandCap;
    }

    /** The instances this pass writes from its base on: the trees' room, then the band's. */
    room(): int {
        return this.cap + this.bandCap;
    }

    /** readCounts's: the trees given the far caster that the raster drew as geometry (all the frames). */
    get nearAsFar(): int {
        return this.counts[5];
    }

    /** For the shadow rays' alpha test (stage 3's micromaps): the trees' indices and texture coordinates. */
    indexBuffer(): BufferHandle {
        return this.indices;
    }

    texCoordBuffer(): BufferHandle {
        return this.texCoords;
    }

    /** The foliage the leaves are cut from (TreeRenderer's). */
    foliageTexture(): TextureHandle {
        return this.foliage;
    }

    /** Prototype p's first leaf index (into indexBuffer). */
    leafFirst(p: int): int {
        return this.leafFirsts[p];
    }
}
