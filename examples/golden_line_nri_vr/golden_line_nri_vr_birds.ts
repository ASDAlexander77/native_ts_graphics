// The Golden Line's birds on NRI: golden_line_birdscore.ts's flocks, drawn as golden_line_birds.ts draws them
// with Donut (shaders/golden_line_birds.hlsl): one instanced draw of the silhouette, depth tested and not
// written, blended over the frame after the water.
//
// Imported with `import { NriBirds } from "./golden_line_nri_vr_birds";` (from examples/golden_line_nri_vr/).

/// <reference path="../../core/nri/nri_interop.d.ts" />
import {
    NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc,
    NriPipelineLayout, NriPipelineLayoutDesc, NriQueue,
} from "../../core/nri";
import { World } from "../golden_line/golden_line_world";
import { BirdsCore, BD_MAX, BD_FLOATS, BD_CONSTANTS, birdSilhouette } from "../golden_line/golden_line_birdscore";
import { addSceneShader } from "./golden_line_nri_vr_multiview";

const BIRD_CONSTANTS_STRIDE = 256;

@final
class BirdFrame {
    constructor(public sceneView: NriDescriptor, public constantsView: NriDescriptor, public birdBuffer: NriBuffer,
        public birdView: NriDescriptor, public set: NriDescriptorSet) {
    }
}

/** The flocks, drawn with NRI. */
@final
export class NriBirds extends BirdsCore {
    /** The scene's samples per pixel (before init): the pipelines that draw into it, multisampled. */
    sampleCount: int = 1;
    /** Both eyes in one pass (before init): drawn in the scene pass alone, so the pipeline is multiview. */
    multiview = false;

    private shapeBuffer: NriBuffer | null = null;
    private shapeView: NriDescriptor | null = null;
    private indexBuffer: NriBuffer | null = null;
    private constantBuffer: NriBuffer | null = null;
    private layout: NriPipelineLayout | null = null;
    private pipeline: NriPipeline | null = null;
    private pool: NriDescriptorPool | null = null;
    private frames: BirdFrame[] = [];
    private vertexCount: int = 0;

    constructor(world: Shared<World>) {
        super(world);
    }

    // Everything: shaders (shaders/golden_line/<folder>/golden_line_), the scene's Globals (a queued frame's copy
    // `copy` of `copies`, globalsStride bytes each), the HDR target's and the depth's formats.
    init(device: NriDevice, queue: NriQueue, shaders: string, globals: NriBuffer, globalsStride: int, copies: int, copy: int,
        queuedFrameNum: int, colorFormat: NriFormat, depthFormat: NriFormat): boolean {
        const shape = birdSilhouette();
        this.vertexCount = shape.length / 4;
        const indices: int[] = [];
        for (let i = 0; i < this.vertexCount; i++) {
            indices.push(i);
        }
        this.shapeBuffer = device.createHostBufferWithStride(shape.length * 4, NriBufferUsage.StructuredBuffer, 16);
        this.indexBuffer = device.createUploadedBufferFromInts(queue, Ref(indices[0]), indices.length * 4, NriBufferUsage.IndexBuffer);
        this.constantBuffer = device.createHostBuffer(queuedFrameNum * BIRD_CONSTANTS_STRIDE, NriBufferUsage.ConstantBuffer);
        const shapeBuffer = this.shapeBuffer;
        const constantBuffer = this.constantBuffer;
        if (!shapeBuffer || !this.indexBuffer || !constantBuffer) {
            return false;
        }
        shapeBuffer.write(0, Ref(shape[0]), shape.length * 4);
        this.shapeView = shapeBuffer.createStructuredView(0);
        const shapeView = this.shapeView;

        // set 0: Globals and BirdConstants (b0, b1), the silhouette and the birds (t3, t4)
        const desc = NriPipelineLayoutDesc.create();
        desc.addRange(0, 0, 2, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 3, 2, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        this.layout = device.createPipelineLayoutFromDesc(desc);
        desc.destroy();
        const layout = this.layout;
        if (!layout || !shapeView) {
            return false;
        }
        // blended over the frame, depth tested and not written, both faces
        const pipelineDesc = NriPipelineDesc.create();
        let loaded = addSceneShader(pipelineDesc, NriShaderStage.Vertex, `${shaders}birds_`, "bird_vs", "", this.multiview);
        loaded = loaded && addSceneShader(pipelineDesc, NriShaderStage.Pixel, `${shaders}birds_`, "bird_ps", "", this.multiview);
        pipelineDesc.setColor(colorFormat, NriColorWrite.RGBA);
        pipelineDesc.setSampleCount(this.sampleCount);
        pipelineDesc.setBlend(NriBlendFactor.SrcAlpha, NriBlendFactor.OneMinusSrcAlpha, NriBlendOp.Add, NriBlendFactor.One,
            NriBlendFactor.OneMinusSrcAlpha, NriBlendOp.Add);
        pipelineDesc.setDepth(depthFormat, NriCompareOp.Greater, 0, 0);
        pipelineDesc.setCullMode(NriCullMode.None);
        this.pipeline = loaded ? device.createPipelineFromDesc(layout, pipelineDesc) : null;
        pipelineDesc.destroy();
        if (!this.pipeline) {
            console.log("Cannot create the birds' pipeline");
            return false;
        }

        const q = queuedFrameNum;
        this.pool = device.createDescriptorPoolWithBuffers(q, 0, 2 * q, 0, 0, 2 * q, 0, 0);
        const pool = this.pool;
        if (!pool) {
            return false;
        }
        for (let i = 0; i < q; i++) {
            const birdBuffer = device.createHostBufferWithStride(BD_MAX * BD_FLOATS * 4, NriBufferUsage.StructuredBuffer, 16);
            const set = pool.allocateDescriptorSet(layout, 0, 0);
            if (!birdBuffer || !set) {
                return false;
            }
            const sceneView = globals.createConstantView((i * copies + copy) * globalsStride, globalsStride);
            const constantsView = constantBuffer.createConstantView(i * BIRD_CONSTANTS_STRIDE, BIRD_CONSTANTS_STRIDE);
            const birdView = birdBuffer.createStructuredView(0);
            if (!sceneView || !constantsView || !birdView) {
                return false;
            }
            set.updateDescriptor(0, 0, sceneView);
            set.updateDescriptor(0, 1, constantsView);
            set.updateDescriptor(1, 0, shapeView);
            set.updateDescriptor(1, 1, birdView);
            this.frames.push(new BirdFrame(sceneView, constantsView, birdBuffer, birdView, set));
        }
        return true;
    }

    /** Flies the flocks on by the view's dt (BirdsCore.prepare), into queued frame frameSlot's buffers. */
    update(frameSlot: int) {
        this.prepare();
        const constantBuffer = this.constantBuffer;
        if (!constantBuffer) {
            return;
        }
        constantBuffer.write(frameSlot * BIRD_CONSTANTS_STRIDE, Ref(this.constants[0]), BD_CONSTANTS * 4);
        if (this.count > 0) {
            this.frames[frameSlot].birdBuffer.write(0, Ref(this.data[0]), this.count * BD_FLOATS * 4);
        }
    }

    /** The flocks (in the main pass, after the water: the HDR target with the scene's depth). */
    draw(commandBuffer: NriCommandBuffer, frameSlot: int) {
        const pool = this.pool;
        const layout = this.layout;
        const pipeline = this.pipeline;
        const indexBuffer = this.indexBuffer;
        if (!pool || !layout || !pipeline || !indexBuffer || this.count == 0) {
            return;
        }
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setPipelineLayout(layout);
        commandBuffer.setDescriptorSet(0, this.frames[frameSlot].set);
        commandBuffer.setPipeline(pipeline);
        commandBuffer.setIndexBuffer(indexBuffer, 0, NriIndexType.UInt32);
        commandBuffer.drawIndexed(this.vertexCount, this.count, 0, 0, 0);
    }

    destroy() {
        for (const frame of this.frames) {
            frame.sceneView.destroy();
            frame.constantsView.destroy();
            frame.birdView.destroy();
            frame.birdBuffer.destroy();
        }
        const shapeView = this.shapeView;
        if (shapeView) {
            shapeView.destroy();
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
        for (const buffer of [this.shapeBuffer, this.indexBuffer, this.constantBuffer]) {
            if (buffer) {
                buffer.destroy();
            }
        }
    }
}
