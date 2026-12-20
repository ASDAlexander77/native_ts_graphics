// The Golden Line's dust in the sunbeams on NRI: golden_line_motescore.ts's light, drawn as golden_line_motes.ts
// draws it with Donut (shaders/golden_line_motes.hlsl): one instanced draw of a quad per mote, additive, depth
// tested and not written, after the steam; seen only from the window seat.
//
// Imported with `import { NriMotes } from "./golden_line_nri_vr_motes";` (from examples/golden_line_nri_vr/).

/// <reference path="../../core/nri/nri_interop.d.ts" />
import {
    NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc,
    NriPipelineLayout, NriPipelineLayoutDesc, NriQueue,
} from "../../core/nri";
import { MotesCore, MT_COUNT, MT_FLOATS, moteHomes } from "../golden_line/golden_line_motescore";

const MOTE_CONSTANTS_STRIDE = 256;

@final
class MoteFrame {
    // (stereo: the right eye's Globals and set; the left eye's are sceneView and set)
    rightSceneView: NriDescriptor | null = null;
    rightSet: NriDescriptorSet | null = null;

    constructor(public sceneView: NriDescriptor, public constantsView: NriDescriptor, public set: NriDescriptorSet) {
    }
}

/** The motes, drawn with NRI. */
@final
export class NriMotes extends MotesCore {
    /** The scene's samples per pixel (before init): the pipelines that draw into it, multisampled. */
    sampleCount: int = 1;
    /** Both eyes (before init): each copy of the Globals holds the left eye's then the right's, half the stride each;
     *  draw(…, 1) draws with the right eye's. */
    stereo = false;

    private moteBuffer: NriBuffer | null = null;
    private moteView: NriDescriptor | null = null;
    private indexBuffer: NriBuffer | null = null;
    private constantBuffer: NriBuffer | null = null;
    private layout: NriPipelineLayout | null = null;
    private pipeline: NriPipeline | null = null;
    private pool: NriDescriptorPool | null = null;
    private frames: MoteFrame[] = [];

    constructor() {
        super();
    }

    // Everything: shaders (shaders/golden_line/<folder>/golden_line_), the scene's Globals (a queued frame's copy
    // `copy` of `copies`, globalsStride bytes each), the HDR target's and the depth's formats.
    init(device: NriDevice, queue: NriQueue, shaders: string, globals: NriBuffer, globalsStride: int, copies: int, copy: int,
        queuedFrameNum: int, colorFormat: NriFormat, depthFormat: NriFormat): boolean {
        const homes = moteHomes();
        const indices: int[] = [0, 1, 2, 0, 2, 3];
        this.moteBuffer = device.createHostBufferWithStride(homes.length * 4, NriBufferUsage.StructuredBuffer, 16);
        this.indexBuffer = device.createUploadedBufferFromInts(queue, Ref(indices[0]), indices.length * 4, NriBufferUsage.IndexBuffer);
        this.constantBuffer = device.createHostBuffer(queuedFrameNum * MOTE_CONSTANTS_STRIDE, NriBufferUsage.ConstantBuffer);
        const moteBuffer = this.moteBuffer;
        const constantBuffer = this.constantBuffer;
        if (!moteBuffer || !this.indexBuffer || !constantBuffer) {
            return false;
        }
        moteBuffer.write(0, Ref(homes[0]), homes.length * 4);
        this.moteView = moteBuffer.createStructuredView(0);
        const moteView = this.moteView;

        // set 0: Globals and MoteConstants (b0, b1), the motes' homes (t3)
        const desc = NriPipelineLayoutDesc.create();
        desc.addRange(0, 0, 2, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 3, 1, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        this.layout = device.createPipelineLayoutFromDesc(desc);
        desc.destroy();
        const layout = this.layout;
        if (!layout || !moteView) {
            return false;
        }
        // additive, depth tested and not written, both faces
        const pipelineDesc = NriPipelineDesc.create();
        let loaded = pipelineDesc.addShader(NriShaderStage.Vertex, `${shaders}motes_mote_vs.bin`, "mote_vs") != 0;
        loaded = loaded && pipelineDesc.addShader(NriShaderStage.Pixel, `${shaders}motes_mote_ps.bin`, "mote_ps") != 0;
        pipelineDesc.setColor(colorFormat, NriColorWrite.RGBA);
        pipelineDesc.setSampleCount(this.sampleCount);
        pipelineDesc.setBlend(NriBlendFactor.SrcAlpha, NriBlendFactor.One, NriBlendOp.Add, NriBlendFactor.SrcAlpha, NriBlendFactor.One,
            NriBlendOp.Add);
        pipelineDesc.setDepth(depthFormat, NriCompareOp.Greater, 0, 0);
        pipelineDesc.setCullMode(NriCullMode.None);
        this.pipeline = loaded ? device.createPipelineFromDesc(layout, pipelineDesc) : null;
        pipelineDesc.destroy();
        if (!this.pipeline) {
            console.log("Cannot create the motes' pipeline");
            return false;
        }

        const q = queuedFrameNum;
        const sets = this.stereo ? 2 * q : q;
        this.pool = device.createDescriptorPoolWithBuffers(sets, 0, 2 * sets, 0, 0, sets, 0, 0);
        const pool = this.pool;
        if (!pool) {
            return false;
        }
        for (let i = 0; i < q; i++) {
            const set = pool.allocateDescriptorSet(layout, 0, 0);
            const sceneView = globals.createConstantView((i * copies + copy) * globalsStride, globalsStride);
            const constantsView = constantBuffer.createConstantView(i * MOTE_CONSTANTS_STRIDE, MOTE_CONSTANTS_STRIDE);
            if (!set || !sceneView || !constantsView) {
                return false;
            }
            set.updateDescriptor(0, 0, sceneView);
            set.updateDescriptor(0, 1, constantsView);
            set.updateDescriptor(1, 0, moteView);
            const frame = new MoteFrame(sceneView, constantsView, set);
            if (this.stereo) {
                const rightSet = pool.allocateDescriptorSet(layout, 0, 0);
                const rightSceneView = globals.createConstantView((i * copies + copy) * globalsStride + globalsStride / 2, globalsStride / 2);
                if (!rightSet || !rightSceneView) {
                    return false;
                }
                rightSet.updateDescriptor(0, 0, rightSceneView);
                rightSet.updateDescriptor(0, 1, constantsView);
                rightSet.updateDescriptor(1, 0, moteView);
                frame.rightSet = rightSet;
                frame.rightSceneView = rightSceneView;
            }
            this.frames.push(frame);
        }
        return true;
    }

    /** Lights the motes for this frame (MotesCore.update), into queued frame frameSlot's constants. */
    light(frameSlot: int) {
        this.update();
        const constantBuffer = this.constantBuffer;
        if (constantBuffer && this.visible) {
            constantBuffer.write(frameSlot * MOTE_CONSTANTS_STRIDE, Ref(this.constants[0]), MT_FLOATS * 4);
        }
    }

    /** The motes (in a rendering pass of the HDR target with the scene's depth, after the steam); eye 1: the right eye's
     *  (stereo). */
    draw(commandBuffer: NriCommandBuffer, frameSlot: int, eye: int) {
        const pool = this.pool;
        const layout = this.layout;
        const pipeline = this.pipeline;
        const indexBuffer = this.indexBuffer;
        if (!pool || !layout || !pipeline || !indexBuffer || !this.visible) {
            return;
        }
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setPipelineLayout(layout);
        const frame = this.frames[frameSlot];
        const rightSet = frame.rightSet;
        commandBuffer.setDescriptorSet(0, eye == 1 && rightSet ? rightSet : frame.set);
        commandBuffer.setPipeline(pipeline);
        commandBuffer.setIndexBuffer(indexBuffer, 0, NriIndexType.UInt32);
        commandBuffer.drawIndexed(6, MT_COUNT, 0, 0, 0);
    }

    destroy() {
        for (const frame of this.frames) {
            frame.sceneView.destroy();
            frame.constantsView.destroy();
            const rightSceneView = frame.rightSceneView;
            if (rightSceneView) {
                rightSceneView.destroy();
            }
        }
        const moteView = this.moteView;
        if (moteView) {
            moteView.destroy();
        }
        const pipeline = this.pipeline;
        if (pipeline) {
            pipeline.destroy();
        }
        const layout = this.layout;
        if (layout) {
            layout.destroy();
        }
        const pool = this.pool;
        if (pool) {
            pool.destroy();
        }
        for (const buffer of [this.moteBuffer, this.indexBuffer, this.constantBuffer]) {
            if (buffer) {
                buffer.destroy();
            }
        }
    }
}
