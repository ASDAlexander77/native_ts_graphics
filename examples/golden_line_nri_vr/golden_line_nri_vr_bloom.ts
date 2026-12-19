// The Golden Line's bloom on NRI: golden_line_bloomcore.ts's passes (shaders/golden_line_bloom.hlsl), as
// golden_line_bloom.ts draws them with Donut: the bright cut-out of the HDR image at half size, each level's blurs
// across and down into ever smaller RGBA16F targets, and the composite into the first level's across target,
// the glow the tone mapping adds.
//
// Imported with `import { NriBloom } from "./golden_line_nri_vr_bloom";` (from examples/golden_line_nri_vr/).

/// <reference path="../../core/nri/nri_interop.d.ts" />
import {
    NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc, NriPipelineLayout,
    NriPipelineLayoutDesc, NriQueue, NriTexture,
} from "../../core/nri";
import { BloomCore, BL_MIPS, BL_PUSH_FLOATS } from "../golden_line/golden_line_bloomcore";

const BLOOM_FORMAT = NriFormat.RGBA16_SFLOAT;
// the sources a pass reads (t0 - t4: the composite reads every level's down target)
const BLOOM_SOURCES: int = 5;

// A target of the passes: its texture, attachment and the view the next pass reads.
@final
class BloomTarget {
    constructor(public texture: NriTexture, public attachment: NriDescriptor, public view: NriDescriptor, public width: int,
        public height: int) {
    }
}

/** The glow, drawn with NRI. */
@final
export class NriBloom extends BloomCore {
    private layout: NriPipelineLayout | null = null;
    private sampler: NriDescriptor | null = null;
    private highPassPipeline: NriPipeline | null = null;
    private blurPipeline: NriPipeline | null = null;
    private compositePipeline: NriPipeline | null = null;
    private pool: NriDescriptorPool | null = null;
    // the bright cut-out, then each level's across and down targets
    private bright: BloomTarget | null = null;
    private horizontal: BloomTarget[] = [];
    private vertical: BloomTarget[] = [];
    private highPassSet: NriDescriptorSet | null = null;
    private horizontalSets: NriDescriptorSet[] = [];
    private verticalSets: NriDescriptorSet[] = [];
    private compositeSet: NriDescriptorSet | null = null;

    constructor() {
        super();
    }

    /** The layout, sampler and pipelines (shaders: shaders/golden_line/<folder>/golden_line_). */
    init(device: NriDevice, shaders: string): boolean {
        // the pass's constants (b0), its sources (t0 - t4), linear clamped sampling (s0)
        const desc = NriPipelineLayoutDesc.create();
        desc.addRootConstants(0, BL_PUSH_FLOATS * 4, NriStage.VertexPixel);
        desc.addRange(0, 0, BLOOM_SOURCES, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
        desc.addRange(0, 0, 1, NriDescriptorType.Sampler, NriStage.Pixel, NriRangeFlags.None);
        this.layout = device.createPipelineLayoutFromDesc(desc);
        desc.destroy();
        this.sampler = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Nearest, NriAddressMode.ClampToEdge, 1);
        const layout = this.layout;
        if (!layout || !this.sampler) {
            return false;
        }
        for (let k = 0; k < 3; k++) {
            const ps = k == 0 ? "high_pass_ps" : k == 1 ? "blur_ps" : "composite_ps";
            const pipelineDesc = NriPipelineDesc.create();
            let loaded = pipelineDesc.addShader(NriShaderStage.Vertex, `${shaders}bloom_bloom_vs.bin`, "bloom_vs") != 0;
            loaded = loaded && pipelineDesc.addShader(NriShaderStage.Pixel, `${shaders}bloom_${ps}.bin`, ps) != 0;
            pipelineDesc.setColor(BLOOM_FORMAT, NriColorWrite.RGBA);
            pipelineDesc.setCullMode(NriCullMode.None);
            const pipeline = loaded ? device.createPipelineFromDesc(layout, pipelineDesc) : null;
            pipelineDesc.destroy();
            if (!pipeline) {
                console.log(`Cannot create the bloom's ${ps} pipeline`);
                return false;
            }
            if (k == 0) {
                this.highPassPipeline = pipeline;
            } else if (k == 1) {
                this.blurPipeline = pipeline;
            } else {
                this.compositePipeline = pipeline;
            }
        }
        return true;
    }

    private static target(device: NriDevice, queue: NriQueue, width: int, height: int): BloomTarget | null {
        const texture = device.createRenderTargetTexture(queue, width, height, BLOOM_FORMAT);
        if (!texture) {
            return null;
        }
        return new BloomTarget(texture, texture.createColorAttachmentView(BLOOM_FORMAT), texture.createView(BLOOM_FORMAT), width, height);
    }

    /** The targets of a frame this size, reading the HDR image (hdrView); releaseTargets first if there were some. */
    createTargets(device: NriDevice, queue: NriQueue, hdrView: NriDescriptor, width: int, height: int): boolean {
        const layout = this.layout;
        const sampler = this.sampler;
        if (!layout || !sampler) {
            return false;
        }
        this.setSize(width, height);
        this.bright = NriBloom.target(device, queue, this.widths[0], this.heights[0]);
        for (let m = 0; m < BL_MIPS; m++) {
            const horizontal = NriBloom.target(device, queue, this.widths[m], this.heights[m]);
            const vertical = NriBloom.target(device, queue, this.widths[m], this.heights[m]);
            if (!horizontal || !vertical) {
                return false;
            }
            this.horizontal.push(horizontal);
            this.vertical.push(vertical);
        }
        const bright = this.bright;
        const sets = 2 + 2 * BL_MIPS;
        this.pool = device.createDescriptorPoolWithBuffers(sets, sets, 0, sets * BLOOM_SOURCES, 0, 0, 0, 0);
        const pool = this.pool;
        if (!bright || !pool) {
            return false;
        }
        this.highPassSet = NriBloom.createSet(pool, layout, sampler, hdrView);
        for (let m = 0; m < BL_MIPS; m++) {
            const horizontalSet = NriBloom.createSet(pool, layout, sampler, m == 0 ? bright.view : this.vertical[m - 1].view);
            const verticalSet = NriBloom.createSet(pool, layout, sampler, this.horizontal[m].view);
            if (!horizontalSet || !verticalSet) {
                return false;
            }
            this.horizontalSets.push(horizontalSet);
            this.verticalSets.push(verticalSet);
        }
        this.compositeSet = pool.allocateDescriptorSet(layout, 0, 0);
        const compositeSet = this.compositeSet;
        if (!this.highPassSet || !compositeSet) {
            return false;
        }
        for (let m = 0; m < BL_MIPS; m++) {
            compositeSet.updateDescriptor(0, m, this.vertical[m].view);
        }
        compositeSet.updateDescriptor(1, 0, sampler);
        return true;
    }

    // A pass's set: its source in every texture slot (only t0 is read), the sampler.
    private static createSet(pool: NriDescriptorPool, layout: NriPipelineLayout, sampler: NriDescriptor,
        source: NriDescriptor): NriDescriptorSet | null {
        const set = pool.allocateDescriptorSet(layout, 0, 0);
        if (set) {
            for (let t = 0; t < BLOOM_SOURCES; t++) {
                set.updateDescriptor(0, t, source);
            }
            set.updateDescriptor(1, 0, sampler);
        }
        return set;
    }

    /** Puts the glow at half the frame's size (after createTargets), what the tone mapping adds, into a set. */
    bindGlow(set: NriDescriptorSet, rangeIndex: int, offset: int) {
        if (this.horizontal.length > 0) {
            set.updateDescriptor(rangeIndex, offset, this.horizontal[0].view);
        }
    }

    /** After the device is idle: the targets and their sets. */
    releaseTargets() {
        for (const target of this.horizontal) {
            target.attachment.destroy();
            target.view.destroy();
            target.texture.destroy();
        }
        for (const target of this.vertical) {
            target.attachment.destroy();
            target.view.destroy();
            target.texture.destroy();
        }
        this.horizontal = [];
        this.vertical = [];
        const bright = this.bright;
        if (bright) {
            bright.attachment.destroy();
            bright.view.destroy();
            bright.texture.destroy();
        }
        this.bright = null;
        this.horizontalSets = [];
        this.verticalSets = [];
        this.highPassSet = null;
        this.compositeSet = null;
        const pool = this.pool;
        if (pool) {
            pool.destroy();
        }
        this.pool = null;
    }

    // One pass: the push constants as set, into `target`, reading `set`'s sources.
    private pass(commandBuffer: NriCommandBuffer, pipeline: NriPipeline, target: BloomTarget, set: NriDescriptorSet) {
        commandBuffer.textureBarrier(target.texture, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
        commandBuffer.beginRendering(target.attachment);
        commandBuffer.setViewport(0.0, 0.0, target.width, target.height);
        commandBuffer.setScissor(0, 0, target.width, target.height);
        commandBuffer.setPipeline(pipeline);
        commandBuffer.setDescriptorSet(0, set);
        commandBuffer.setRootConstants(0, Ref(this.push[0]), BL_PUSH_FLOATS * 4);
        commandBuffer.draw(3, 1, 0, 0);
        commandBuffer.endRendering();
        commandBuffer.textureBarrier(target.texture, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
    }

    /** The glow of this frame's HDR image (in ShaderResource; outside a rendering pass, leaving the pool set to this one's). */
    draw(commandBuffer: NriCommandBuffer) {
        const layout = this.layout;
        const pool = this.pool;
        const highPass = this.highPassPipeline;
        const blur = this.blurPipeline;
        const composite = this.compositePipeline;
        const bright = this.bright;
        const highPassSet = this.highPassSet;
        const compositeSet = this.compositeSet;
        if (!layout || !pool || !highPass || !blur || !composite || !bright || !highPassSet || !compositeSet) {
            return;
        }
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setPipelineLayout(layout);
        // 1. the bright areas
        this.highPassPush();
        this.pass(commandBuffer, highPass, bright, highPassSet);
        // 2. each level blurred across, then down, from the level before it
        for (let m = 0; m < BL_MIPS; m++) {
            this.blurPush(m, true);
            this.pass(commandBuffer, blur, this.horizontal[m], this.horizontalSets[m]);
            this.blurPush(m, false);
            this.pass(commandBuffer, blur, this.vertical[m], this.verticalSets[m]);
        }
        // 3. the levels summed into the glow
        this.compositePush();
        this.pass(commandBuffer, composite, this.horizontal[0], compositeSet);
    }

    destroy() {
        this.releaseTargets();
        for (const pipeline of [this.highPassPipeline, this.blurPipeline, this.compositePipeline]) {
            if (pipeline) {
                pipeline.destroy();
            }
        }
        const layout = this.layout;
        if (layout) {
            layout.destroy();
        }
        const sampler = this.sampler;
        if (sampler) {
            sampler.destroy();
        }
    }
}
