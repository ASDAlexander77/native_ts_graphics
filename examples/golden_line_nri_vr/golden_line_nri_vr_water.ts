// The Golden Line's water on NRI: what golden_line_water.ts draws with Donut, from the same shader
// (shaders/golden_line_water.hlsl) and the same shared core (examples/golden_line/golden_line_watercore.ts:
// the bodies, their meshes, the streaming and the mirror's choice). The example draws the mirror image
// (the world reflected across the chosen body's level) and binds it here (setMirror).
//
// Imported with `import { NriWater } from "./golden_line_nri_vr_water";` (from examples/golden_line_nri_vr/).

/// <reference path="../../core/nri/nri_interop.d.ts" />
import {
    NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc,
    NriPipelineLayout, NriPipelineLayoutDesc, NriQueue, NriTexture, NriTextureLevels,
} from "../../core/nri";
import { World } from "../golden_line/golden_line_world";
import { WaterCore, WaterSource, rippleLevels, RIPPLE_SIZE, WATER_VERTEX_FLOATS, WATER_GLOBAL_FLOATS } from "../golden_line/golden_line_watercore";
import { addSceneShader } from "./golden_line_nri_vr_multiview";

const WATER_GLOBALS_STRIDE = 256;

// A dropped body's buffers, destroyed once the frames that may still draw them are done.
@final
class Retired {
    constructor(public frame: int, public vertexBuffer: NriBuffer | null, public indexBuffer: NriBuffer | null) {
    }
}

@final
export class NriWater {
    /** The scene's samples per pixel (before init): the pipelines that draw into it, multisampled. */
    sampleCount: int = 1;
    /** Both eyes in one pass (before init): drawn in the scene pass alone, so the pipeline is multiview. */
    multiview = false;

    private core: WaterCore;
    private device: NriDevice | null = null;
    private queue: NriQueue | null = null;
    private queuedFrameNum: int = 0;

    private layout: NriPipelineLayout | null = null;
    private pipeline: NriPipeline | null = null;
    private pool: NriDescriptorPool | null = null;
    private globalsBuffer: NriBuffer | null = null;
    private ripples: NriTexture | null = null;
    private wrap: NriDescriptor | null = null;
    private clamp: NriDescriptor | null = null;
    private sets: NriDescriptorSet[] = [];
    private views: NriDescriptor[] = [];
    // the bodies' buffers, by WaterBody.gpu (freed slots null, reused)
    private vertexBuffers: (NriBuffer | null)[] = [];
    private indexBuffers: (NriBuffer | null)[] = [];
    private freeSlots: int[] = [];
    private retired: Retired[] = [];

    constructor(world: Shared<World>) {
        this.core = new WaterCore(world);
    }

    get mirrorOn(): boolean {
        return this.core.mirrorOn;
    }

    get mirrorLevel(): number {
        return this.core.mirrorLevel;
    }

    // The bodies streamed in, one line each (segment, level, box), for finding a view of one.
    describe(): string {
        let text = "";
        for (const body of this.core.bodies) {
            if (body.indexCount > 0) {
                text += `Water ${body.index}: level ${body.level}, x ${body.box[0]} to ${body.box[2]}, z ${body.box[1]} to ${body.box[3]}\n`;
            }
        }
        return text;
    }

    // The pipeline (shaders/golden_line/<folder>/golden_line_water_*), the scene's Globals (globals: a copy
    // every globalsStride bytes, the frames' at queued frame i * globalsEvery), the noise view, the formats
    // of the HDR target and depth the water is drawn into. False (after printing why) on failure.
    init(device: NriDevice, queue: NriQueue, shaders: string, globals: NriBuffer, globalsStride: int, globalsEvery: int,
        queuedFrameNum: int, noiseView: NriDescriptor, colorFormat: NriFormat, depthFormat: NriFormat): boolean {
        // (wrappers of their own of the caller's handles: the caller keeps theirs)
        this.device = new NriDevice(device.handle);
        this.queue = new NriQueue(queue.handle);
        this.queuedFrameNum = queuedFrameNum;

        // The ripples (RGBA16F, every level).
        const levels = rippleLevels();
        const desc = NriTextureLevels.create(RIPPLE_SIZE, RIPPLE_SIZE, levels.length, NriFormat.RGBA16_SFLOAT);
        for (let level = 0; level < levels.length; level++) {
            const lv = levels[level];
            desc.setTextureLevel(level, <Opaque>Ref(lv.data[0]), lv.size * 8);
        }
        this.ripples = device.createTextureFromLevels(queue, desc);
        desc.destroy();
        this.globalsBuffer = device.createHostBuffer(queuedFrameNum * WATER_GLOBALS_STRIDE, NriBufferUsage.ConstantBuffer);
        this.wrap = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.Repeat, 16);
        this.clamp = device.createSampler(NriFilter.Linear, NriAddressMode.ClampToEdge, 1);
        const ripples = this.ripples;
        const globalsBuffer = this.globalsBuffer;
        const wrap = this.wrap;
        const clamp = this.clamp;
        if (!ripples || !globalsBuffer || !wrap || !clamp) {
            console.log("Cannot create the water's resources");
            return false;
        }

        // Globals and WaterGlobals (b0, b2), the noise (t0), the ripples and the mirror (t3, t4), wrap
        // and clamp sampling (s0, s1); WaterDraw as root constants (b1).
        const layoutDesc = NriPipelineLayoutDesc.create();
        layoutDesc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        layoutDesc.addRange(0, 2, 1, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        layoutDesc.addRange(0, 0, 1, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
        layoutDesc.addRange(0, 3, 2, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
        layoutDesc.addRange(0, 0, 2, NriDescriptorType.Sampler, NriStage.Pixel, NriRangeFlags.None);
        layoutDesc.addRootConstants(1, 16, NriStage.VertexPixel);
        this.layout = device.createPipelineLayoutFromDesc(layoutDesc);
        layoutDesc.destroy();
        const layout = this.layout;
        if (!layout) {
            return false;
        }

        // Over the lit bed, premultiplied (three's transparent pass), depth tested and written.
        const pipeDesc = NriPipelineDesc.create();
        let loaded = addSceneShader(pipeDesc, NriShaderStage.Vertex, `${shaders}water_`, "water_vs", "", this.multiview);
        loaded = loaded && addSceneShader(pipeDesc, NriShaderStage.Pixel, `${shaders}water_`, "water_ps", "", this.multiview);
        pipeDesc.addVertexAttribute("POSITION", NriFormat.RGB32_SFLOAT, 0);
        pipeDesc.addVertexAttribute("WATER", NriFormat.RGBA32_SFLOAT, 12);
        pipeDesc.addVertexAttribute("FADE", NriFormat.R32_SFLOAT, 28);
        pipeDesc.setColor(colorFormat, NriColorWrite.RGBA);
        pipeDesc.setSampleCount(this.sampleCount);
        pipeDesc.setBlend(NriBlendFactor.One, NriBlendFactor.OneMinusSrcAlpha, NriBlendOp.Add, NriBlendFactor.One,
            NriBlendFactor.OneMinusSrcAlpha, NriBlendOp.Add);
        pipeDesc.setDepth(depthFormat, NriCompareOp.Greater, 1, 0);
        pipeDesc.setCullMode(NriCullMode.None);
        this.pipeline = loaded ? device.createPipelineFromDesc(layout, pipeDesc) : null;
        pipeDesc.destroy();
        if (!this.pipeline) {
            console.log("Cannot create the water's pipeline");
            return false;
        }

        const q = queuedFrameNum;
        const pool = device.createDescriptorPool(q, 2 * q, 2 * q, 3 * q, 0, 0);
        this.pool = pool;
        const rippleView = ripples.createView(NriFormat.RGBA16_SFLOAT);
        if (!pool) {
            return false;
        }
        for (let i = 0; i < q; i++) {
            const set = pool.allocateDescriptorSet(layout, 0, 0);
            const sceneView = globals.createConstantView(i * globalsEvery * globalsStride, globalsStride);
            const waterView = globalsBuffer.createConstantView(i * WATER_GLOBALS_STRIDE, WATER_GLOBALS_STRIDE);
            if (!set || !sceneView || !waterView) {
                return false;
            }
            set.updateDescriptor(0, 0, sceneView);
            set.updateDescriptor(1, 0, waterView);
            set.updateDescriptor(2, 0, noiseView);
            set.updateDescriptor(3, 0, rippleView);
            set.updateDescriptor(4, 0, wrap);
            set.updateDescriptor(4, 1, clamp);
            this.views.push(sceneView);
            this.views.push(waterView);
            this.sets.push(set);
        }
        this.views.push(rippleView);
        return true;
    }

    // The mirror image the water shows (made again with the frame-sized targets), in every frame's set.
    setMirror(view: NriDescriptor) {
        for (const set of this.sets) {
            set.updateDescriptor(3, 1, view);
        }
    }

    // WaterCore.streamFor (a window of bodies built at once, budgetMs a frame for the next one), then the new
    // bodies' meshes uploaded and the dropped ones' buffers retired. frameIndex: the frame being recorded.
    streamFor(frameIndex: int, cameraZ: number, elsewhereZ: number, elsewhereNow: boolean, nowBehind: number, nowAhead: number,
        budgetMs: number): boolean {
        const device = this.device;
        const queue = this.queue;
        if (!device || !queue) {
            return false;
        }
        const result = this.core.streamFor(cameraZ, elsewhereZ, elsewhereNow, nowBehind, nowAhead, budgetMs);
        for (const slot of this.core.takeReleased()) {
            // (the slot's buffers moved out into the retired list)
            let vertexBuffer: NriBuffer | null = null;
            let indexBuffer: NriBuffer | null = null;
            [vertexBuffer, this.vertexBuffers[slot]] = [this.vertexBuffers[slot], vertexBuffer];
            [indexBuffer, this.indexBuffers[slot]] = [this.indexBuffers[slot], indexBuffer];
            this.retired.push(new Retired(frameIndex, vertexBuffer, indexBuffer));
            this.freeSlots.push(slot);
        }
        // (retired buffers outlive the queued frames that may still read them)
        let kept = 0;
        for (let i = 0; i < this.retired.length; i++) {
            const r = this.retired[i];
            if (frameIndex - r.frame > this.queuedFrameNum) {
                const vb = r.vertexBuffer;
                const ib = r.indexBuffer;
                if (vb) {
                    vb.destroy();
                }
                if (ib) {
                    ib.destroy();
                }
            } else {
                if (kept != i) {
                    [this.retired[kept], this.retired[i]] = [this.retired[i], this.retired[kept]];
                }
                kept++;
            }
        }
        while (this.retired.length > kept) {
            this.retired.pop();
        }
        for (const body of this.core.bodies) {
            if (body.indexCount == 0 || body.gpu >= 0) {
                continue;
            }
            const vertexBuffer = device.createUploadedBuffer(queue, Ref(body.vertices[0]), body.vertices.length * 4, NriBufferUsage.VertexBuffer);
            const indexBuffer = device.createUploadedBufferFromInts(queue, Ref(body.indices[0]), body.indices.length * 4,
                NriBufferUsage.IndexBuffer);
            if (this.freeSlots.length > 0) {
                body.gpu = this.freeSlots.pop();
                this.vertexBuffers[body.gpu] = vertexBuffer;
                this.indexBuffers[body.gpu] = indexBuffer;
            } else {
                body.gpu = this.vertexBuffers.length;
                this.vertexBuffers.push(vertexBuffer);
                this.indexBuffers.push(indexBuffer);
            }
            body.vertices.length = 0;
            body.indices.length = 0;
        }
        return result;
    }

    takeFresh(): WaterSource[] {
        return this.core.takeFresh();
    }

    takeDropped(): int[] {
        return this.core.takeDropped();
    }

    update(time: number, p00: number, p11: number, width: int, height: int) {
        this.core.update(time, p00, p11, width, height);
    }

    choose(m: f32[], cx: number, cy: number, cz: number, originZ: number, dt: number) {
        this.core.choose(m, cx, cy, cz, originZ, dt);
    }

    mirrorMistDrop(cy: number): number {
        return this.core.mirrorMistDrop(cy);
    }

    cut() {
        this.core.cut();
    }

    // Whether the water bodies within [z - behind, z + ahead] are streamed in (WaterCore.streamedAround).
    streamedAround(z: number, behind: number, ahead: number): boolean {
        return this.core.streamedAround(z, behind, ahead);
    }

    // The water (inside the scene's rendering pass, after the opaque world and the sky); leaves the
    // pass' descriptor pool and layout set to this module's.
    draw(commandBuffer: NriCommandBuffer, frameSlot: int, originZ: number) {
        const pool = this.pool;
        const layout = this.layout;
        const pipeline = this.pipeline;
        const globalsBuffer = this.globalsBuffer;
        if (!pool || !layout || !pipeline || !globalsBuffer) {
            return;
        }
        const core = this.core;
        globalsBuffer.write(frameSlot * WATER_GLOBALS_STRIDE, Ref(core.globals[0]), WATER_GLOBAL_FLOATS * 4);
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setPipelineLayout(layout);
        commandBuffer.setDescriptorSet(0, this.sets[frameSlot]);
        commandBuffer.setPipeline(pipeline);
        for (const body of core.bodies) {
            if (body.indexCount == 0 || body.gpu < 0) {
                continue;
            }
            const vertexBuffer = this.vertexBuffers[body.gpu];
            const indexBuffer = this.indexBuffers[body.gpu];
            if (!vertexBuffer || !indexBuffer) {
                continue;
            }
            core.setPush(body, originZ);
            commandBuffer.setRootConstants(0, Ref(core.push[0]), 16);
            commandBuffer.setVertexBuffer(0, vertexBuffer, 0, WATER_VERTEX_FLOATS * 4);
            commandBuffer.setIndexBuffer(indexBuffer, 0, NriIndexType.UInt32);
            commandBuffer.drawIndexed(body.indexCount, 1, 0, 0, 0);
        }
    }

    destroy() {
        for (const r of this.retired) {
            const vb = r.vertexBuffer;
            const ib = r.indexBuffer;
            if (vb) {
                vb.destroy();
            }
            if (ib) {
                ib.destroy();
            }
        }
        for (let i = 0; i < this.vertexBuffers.length; i++) {
            const vb = this.vertexBuffers[i];
            const ib = this.indexBuffers[i];
            if (vb) {
                vb.destroy();
            }
            if (ib) {
                ib.destroy();
            }
        }
        for (const view of this.views) {
            view.destroy();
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
        const globalsBuffer = this.globalsBuffer;
        if (globalsBuffer) {
            globalsBuffer.destroy();
        }
        const ripples = this.ripples;
        if (ripples) {
            ripples.destroy();
        }
        for (const sampler of [this.wrap, this.clamp]) {
            if (sampler) {
                sampler.destroy();
            }
        }
    }
}
