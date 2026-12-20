// The Golden Line's HUD and photo mode on NRI: golden_line_hudcore.ts's HudCore, as golden_line_hud.ts draws it
// with Donut. Its words go through NRIFramework's ImGui (the faces read by NriImgui.createFont, the system's
// Palatino Linotype and Segoe UI, else Open Sans from media/fonts); its shapes are the HUD pass
// (shaders/golden_line_hud.hlsl), which reads the tone-mapped frame from an LDR target of the back buffer's
// sRGB format and lays them over it into the back buffer, taking the place of the tone mapping's direct
// write there. When there are no shapes to draw the frame goes straight into the back buffer as before.
//
// Imported with `import { NriHud } from "./golden_line_nri_vr_hud";` (from examples/golden_line_nri_vr/).

/// <reference path="../../core/nri/nri_interop.d.ts" />
import {
    NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriImgui, NriImguiFont, NriPipeline,
    NriPipelineDesc, NriPipelineLayout, NriPipelineLayoutDesc, NriQueue, NriTexture,
} from "../../core/nri";
import { HudCore, HUD_MAX_SHAPES, HP_FLOATS } from "../golden_line/golden_line_hudcore";

// the shapes' constants (the HudShapes cbuffer: a header, HP_FLOATS each), and a queued frame's share of the
// buffer (rounded up to 256 bytes, as constant views want)
const HUD_BYTES: int = (4 + HUD_MAX_SHAPES * HP_FLOATS) * 4;
const HUD_STRIDE: int = Math.floor((HUD_BYTES + 255) / 256) * 256;

/** The HUD with NRI: its words through ImGui, its shapes by the HUD pass. */
@final
export class NriHud extends HudCore {
    // the faces' fonts (loadFont's slots)
    private fonts: NriImguiFont[] = [];

    // the HUD pass: its layout and pipeline, the shapes' constants (a share per queued frame), a set per
    // queued frame (its constants, the LDR target)
    private layout: NriPipelineLayout | null = null;
    private pipeline: NriPipeline | null = null;
    private buffer: NriBuffer | null = null;
    private pool: NriDescriptorPool | null = null;
    private constantViews: NriDescriptor[] = [];
    private sets: NriDescriptorSet[] = [];
    // the tone-mapped frame (the back buffer's sRGB format), its attachment and the view the pass reads
    private target: NriTexture | null = null;
    private targetAttachment: NriDescriptor | null = null;
    private targetView: NriDescriptor | null = null;
    private format: NriFormat = 0;

    constructor(trainLength: number) {
        super(trainLength);
    }

    /**
     * The layout, pipeline, constants and sets (shaders: shaders/golden_line/<folder>/golden_line_), for a back
     * buffer of this format (its sRGB view's) and this many queued frames.
     */
    init(device: NriDevice, shaders: string, format: NriFormat, queuedFrames: int): boolean {
        this.format = format;
        // the shapes (b0), the frame (t0)
        const desc = NriPipelineLayoutDesc.create();
        desc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.Pixel, NriRangeFlags.None);
        desc.addRange(0, 0, 1, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
        this.layout = device.createPipelineLayoutFromDesc(desc);
        desc.destroy();
        const layout = this.layout;
        if (!layout) {
            return false;
        }
        const pipelineDesc = NriPipelineDesc.create();
        let loaded = pipelineDesc.addShader(NriShaderStage.Vertex, `${shaders}hud_hud_vs.bin`, "hud_vs") != 0;
        loaded = loaded && pipelineDesc.addShader(NriShaderStage.Pixel, `${shaders}hud_hud_ps.bin`, "hud_ps") != 0;
        pipelineDesc.setColor(format, NriColorWrite.RGBA);
        pipelineDesc.setCullMode(NriCullMode.None);
        this.pipeline = loaded ? device.createPipelineFromDesc(layout, pipelineDesc) : null;
        pipelineDesc.destroy();
        this.buffer = device.createHostBuffer(queuedFrames * HUD_STRIDE, NriBufferUsage.ConstantBuffer);
        this.pool = device.createDescriptorPool(queuedFrames, 0, queuedFrames, queuedFrames, 0, 0);
        const buffer = this.buffer;
        const pool = this.pool;
        if (!this.pipeline || !buffer || !pool) {
            console.log("Cannot create the HUD's pipeline");
            return false;
        }
        for (let i = 0; i < queuedFrames; i++) {
            const view = buffer.createConstantView(i * HUD_STRIDE, HUD_STRIDE);
            const set = pool.allocateDescriptorSet(layout, 0, 0);
            if (!view || !set) {
                return false;
            }
            set.updateDescriptor(0, 0, view);
            this.constantViews.push(view);
            this.sets.push(set);
        }
        return true;
    }

    /** The LDR target of a frame this size; releaseTarget first if there was one. */
    createTarget(device: NriDevice, queue: NriQueue, width: int, height: int): boolean {
        this.target = device.createRenderTargetTexture(queue, width, height, this.format);
        const target = this.target;
        if (!target) {
            return false;
        }
        this.targetAttachment = target.createColorAttachmentView(this.format);
        this.targetView = target.createView(this.format);
        const view = this.targetView;
        if (!view) {
            return false;
        }
        for (const set of this.sets) {
            set.updateDescriptor(1, 0, view);
        }
        return true;
    }

    releaseTarget() {
        const attachment = this.targetAttachment;
        if (attachment) {
            attachment.destroy();
        }
        this.targetAttachment = null;
        const view = this.targetView;
        if (view) {
            view.destroy();
        }
        this.targetView = null;
        const target = this.target;
        if (target) {
            target.destroy();
        }
        this.target = null;
    }

    /** Whether this frame has shapes to lay over it (else the frame goes straight into the back buffer). */
    get drawsShapes(): boolean {
        return this.shapeCount > 0 && this.pipeline != null && this.target != null;
    }

    /**
     * Begins rendering into the LDR target (for the tone mapping, in the back buffer's place). (The target is
     * a shader resource outside this: it is created as one, and endFrameTarget leaves it as one.)
     */
    beginFrameTarget(commandBuffer: NriCommandBuffer) {
        const target = this.target;
        const attachment = this.targetAttachment;
        if (!target || !attachment) {
            return;
        }
        commandBuffer.textureBarrier(target, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
        commandBuffer.beginRendering(attachment);
    }

    /** After the tone mapping (before the back buffer's rendering begins): the target to be read, the shapes written. */
    endFrameTarget(commandBuffer: NriCommandBuffer, slot: int) {
        const target = this.target;
        const buffer = this.buffer;
        if (!target || !buffer) {
            return;
        }
        commandBuffer.textureBarrier(target, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
        this.shapes[0] = <f32>this.shapeCount;
        buffer.write(slot * HUD_STRIDE, Ref(this.shapes[0]), (4 + this.shapeCount * HP_FLOATS) * 4);
    }

    /** The frame with the shapes over it, into the back buffer's rendering (begun, its viewport set). */
    draw(commandBuffer: NriCommandBuffer, slot: int) {
        const layout = this.layout;
        const pipeline = this.pipeline;
        const pool = this.pool;
        if (!layout || !pipeline || !pool) {
            return;
        }
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setPipelineLayout(layout);
        commandBuffer.setDescriptorSet(0, this.sets[slot]);
        commandBuffer.setPipeline(pipeline);
        commandBuffer.draw(3, 1, 0, 0);
    }

    destroy() {
        this.releaseTarget();
        // (the sets go with their pool)
        this.sets = [];
        for (const view of this.constantViews) {
            view.destroy();
        }
        this.constantViews = [];
        const pool = this.pool;
        if (pool) {
            pool.destroy();
        }
        this.pool = null;
        const buffer = this.buffer;
        if (buffer) {
            buffer.destroy();
        }
        this.buffer = null;
        const pipeline = this.pipeline;
        if (pipeline) {
            pipeline.destroy();
        }
        this.pipeline = null;
        const layout = this.layout;
        if (layout) {
            layout.destroy();
        }
        this.layout = null;
    }

    // ------------------------------------------------------------ the words, through NRIFramework's ImGui

    loadFont(path: string, size: number): int {
        const font = NriImgui.createFont(path, size);
        if (!font) {
            return -1;
        }
        this.fonts.push(font);
        return this.fonts.length - 1;
    }

    pushFont(slot: int) {
        this.fonts[slot].pushFont();
    }

    popFont() {
        NriImgui.popFont();
    }

    textWidth(text: string): number {
        return NriImgui.calcTextWidth(text);
    }

    fontSize(): number {
        return NriImgui.getFontSize();
    }

    drawText(x: number, y: number, text: string, r: number, g: number, b: number, a: number, alignRight: int) {
        NriImgui.drawText(x, y, text, r, g, b, a, alignRight);
    }

    drawRect(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number, a: number) {
        NriImgui.drawRect(x0, y0, x1, y1, r, g, b, a);
    }
}
