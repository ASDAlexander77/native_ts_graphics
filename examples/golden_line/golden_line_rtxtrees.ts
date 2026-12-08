// The Golden Line's RTX showcase (-rtx; not part of the original page): the trees in the ray-tracing scene. Per tree
// prototype a near BLAS (its wood and its leaves) and a far one (its solid far caster), built once; every frame a
// compute pass (golden_line_trees.hlsl's rtx_trees_cs) writes an instance for each tree in reach into the TLAS's
// instance buffer, after the CPU's instances (the chunks, the train: golden_line_rtx.ts), placed as the draws place
// it. See docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md (stage 3).
//
// Imported with `import { RtxTrees } from "./golden_line_rtxtrees";` (from examples/golden_line/).

import { AccelStructBuildFlags, App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, ShaderType, TriangleBlas } from "../../core/donut";
import { TreeCore, TreeMeshes, VEG_SLOTS, VEG_SLOT_CAP, VEG_VERTEX_FLOATS } from "./golden_line_treecore";
import { PROTO_COUNT } from "./golden_line_treegen";

// the instances the trees may take in the TLAS (each frame's trees in reach, near and far; golden_line.rtx's
// -test fails when they overflow it)
export const RTX_TREE_CAP: int = 131072;
// the instances the TLAS's CPU part may take (golden_line_rtx.ts's RTX_MAX_INSTANCES)
const RTX_CPU_INSTANCES: int = 8192;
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
    // the TLAS's instance buffer: the CPU's instances, then the trees'
    instanceBuffer: BufferHandle;
    private positions: BufferHandle;
    private texCoords: BufferHandle;
    private indices: BufferHandle;
    private addresses: BufferHandle;
    private counters: BufferHandle;
    private readback: BufferHandle;
    private nearBlases: TriangleBlas[] = [];
    private farBlases: TriangleBlas[] = [];
    private leafFirsts: int[] = [];
    private clearPipeline: ComputePipelineHandle;
    private fillPipeline: ComputePipelineHandle;
    private set: BindingSet = new BindingSet(null);
    private push: int[] = [0, 0, 0, 0];
    private zeros: int[] = [0, 0, 0, 0];
    // the counters read back (readCounts): near, far, taken, overflowed
    private counts: int[] = [0, 0, 0, 0];

    constructor(app: App) {
        this.app = app;
    }

    /**
     * The input buffers and BLASes from the trees' meshes (TreeRenderer's: one vertex and one index buffer for all the
     * prototypes, core's ranges into them), recorded into commandList; the pass reads the trees (treeBuffer, slotBuffer:
     * TreeRenderer's), the culling's constants (globals) and the prototypes (protoBuffer).
     */
    init(commandList: CommandList, meshes: TreeMeshes, core: TreeCore, treeBuffer: BufferHandle, slotBuffer: BufferHandle,
        globals: BufferHandle, protoBuffer: BufferHandle) {
        const app = this.app;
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
        this.positions = app.createAccelStructInputBuffer(xyz.length * 4, "RtxTreePositions");
        this.texCoords = app.createAccelStructInputRawBuffer(uv.length * 4, "RtxTreeTexCoords");
        this.indices = app.createAccelStructInputRawBuffer(indexList.length * 4, "RtxTreeIndices");
        commandList.writeBuffer(this.positions, Ref(xyz[0]), xyz.length * 4);
        commandList.writeBuffer(this.texCoords, Ref(uv[0]), uv.length * 4);
        commandList.writeBuffer(this.indices, Ref(indexList[0]), indexList.length * 4);

        // per prototype: near (wood, then leaves), far (the solid far caster); their addresses for the pass
        this.addresses = app.createStructuredBuffer(8, 2 * PROTO_COUNT, "RtxTreeBlasAddresses");
        let range: int[] = [0, 0];
        for (let p = 0; p < PROTO_COUNT; p++) {
            const near = app.createEmptyTriangleBlas("RtxTreeNear");
            core.rtxRange(RANGE_WOOD, p, range);
            near.addGeometry(this.indices, range[0] * 4, range[1], this.positions, 0, vertexCount, 12, null);
            core.rtxRange(RANGE_LEAF, p, range);
            this.leafFirsts.push(range[0]);
            near.addGeometry(this.indices, range[0] * 4, range[1], this.positions, 0, vertexCount, 12, null);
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

        // the pass
        this.instanceBuffer = app.createInstanceBuffer(RTX_CPU_INSTANCES + RTX_TREE_CAP, "RtxInstances");
        this.counters = app.createRWStructuredBuffer(4, 4, "RtxTreeCounters");
        this.readback = app.createReadbackBuffer(16, "RtxTreeCountersReadback");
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
     * commandList after the trees' culling (its constants); then the TLAS is built over base + cap instances.
     */
    record(commandList: CommandList, base: int) {
        this.push[0] = base;
        this.push[1] = this.cap;
        commandList.writeBuffer(this.counters, Ref(this.zeros[0]), 16);
        commandList.dispatchWithPushConstants(this.clearPipeline, this.set, Ref(this.push[0]), 16, Math.floor((this.cap + 63) / 64), 1, 1);
        commandList.dispatchWithPushConstants(this.fillPipeline, this.set, Ref(this.push[0]), 16, (VEG_SLOTS * VEG_SLOT_CAP) / 64, 1, 1);
        commandList.copyBuffer(this.readback, 0, this.counters, 0, 16);
    }

    /** The last frame's counters (-test's checks): waits for the GPU. */
    readCounts() {
        this.app.waitForIdle();
        this.app.readBuffer(this.readback, Ref(this.counts[0]), 16);
    }

    /** readCounts's: the trees instanced near, far, and those that didn't fit. */
    get nearCount(): int {
        return this.counts[0];
    }

    get farCount(): int {
        return this.counts[1];
    }

    get overflow(): int {
        return this.counts[3];
    }

    /** For the shadow rays' alpha test (stage 3's micromaps): the trees' indices and texture coordinates. */
    indexBuffer(): BufferHandle {
        return this.indices;
    }

    texCoordBuffer(): BufferHandle {
        return this.texCoords;
    }

    /** Prototype p's first leaf index (into indexBuffer). */
    leafFirst(p: int): int {
        return this.leafFirsts[p];
    }
}
