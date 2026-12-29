// The window of an NRI example in VR (-vr on the desktop): the headset's left eye, filling the window and cropped
// to its shape. draw tone-maps the eye again into a texture of the window's size, in the headset's command buffer;
// present copies that texture into the window in a command buffer of its own, after the headset's frame has ended.
// So the headset's work waits for nothing of the window's, whose swap chain has no v-sync; and whatever fails here
// costs the mirror, not the ride. (golden_line_nri_vr and erg use it.) Where the window can only be presented at the monitor's pace there is no mirror.
//
// Imported with `import { Mirror } from "../../core/nri_vr_mirror";` (from examples/<name>/).

/// <reference path="./nri/nri_interop.d.ts" />
import { NriSwapChain } from "./nri_swap_chain";
import {
    NriBuffer, NriCommandAllocator, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline,
    NriPipelineDesc, NriPipelineLayout, NriQueue, NriSample, NriTexture,
} from "./nri";

// after the window gave no image: how many frames until its swap chain is made again
const RETRY_FRAMES = 30;
// how far a channel of a mirrored pixel may be from the eye's
const TOLERANCE = 1;

@final
export class Mirror {
    /** The frames shown in the window. */
    presented: int = 0;
    /** As if the window could only wait for the monitor (before init): a test. */
    forceVsync = false;

    private sample: NriSample;
    private device: NriDevice;
    private queue: NriQueue;
    private swapChain: NriSwapChain = new NriSwapChain();
    private pipeline: NriPipeline | null = null;
    private texture: NriTexture | null = null;
    private attachment: NriDescriptor | null = null;
    private allocators: NriCommandAllocator[] = [];
    private commandBuffers: NriCommandBuffer[] = [];
    private ready = false;
    private drawn = false;
    private retry: int = 0;
    // -test: the texture read back
    private readback: NriBuffer | null = null;
    private rowPitch: int = 0;

    // The window's swap chain and the pipeline that draws an eye in its format: its shaders
    // (each blob's path and its entry), the tone mapping's layout, the frames in flight.
    init(sample: NriSample, device: NriDevice, queue: NriQueue, vertexShader: string, vertexEntry: string, pixelShader: string,
        pixelEntry: string, layout: NriPipelineLayout, queuedFrameNum: int): boolean {
        this.sample = new NriSample(sample.handle);
        this.device = new NriDevice(device.handle);
        this.queue = new NriQueue(queue.handle);
        // A swap chain that waits for the monitor holds the queue, and so the headset, to the monitor's rate.
        if (this.forceVsync || this.sample.canPresentUnsynced(this.device) == 0) {
            console.log("The window waits for the monitor: no mirror");
            return false;
        }
        this.sample.setSwapChainVsync(0);
        this.swapChain.init(this.sample, this.device, this.queue, true);
        const desc = NriPipelineDesc.create();
        let loaded = desc.addShader(NriShaderStage.Vertex, vertexShader, vertexEntry) != 0;
        loaded = loaded && desc.addShader(NriShaderStage.Pixel, pixelShader, pixelEntry) != 0;
        desc.setColor(this.swapChain.viewFormat(), NriColorWrite.RGBA);
        desc.setCullMode(NriCullMode.None);
        this.pipeline = loaded ? this.device.createPipelineFromDesc(layout, desc) : null;
        desc.destroy();
        for (let i = 0; i < queuedFrameNum; i++) {
            const allocator = this.queue.createCommandAllocator();
            this.commandBuffers.push(allocator.createCommandBuffer());
            this.allocators.push(allocator);
        }
        this.ready = this.pipeline != null && this.createTexture();
        if (this.ready && this.sample.isTest() != 0) {
            const alignment = this.device.getUploadBufferTextureRowAlignment();
            this.rowPitch = Math.floor((this.swapChain.width() * 4 + alignment - 1) / alignment) * alignment;
            this.readback = this.device.createReadbackBuffer(this.rowPitch * this.swapChain.height());
        }
        if (!this.ready) {
            console.log("Cannot create the window's mirror");
        }
        return this.ready;
    }

    // Its image, of the window's size.
    private createTexture(): boolean {
        const format = this.swapChain.viewFormat();
        const texture = this.device.createRenderTargetTexture(this.queue, this.swapChain.width(), this.swapChain.height(), format);
        if (!texture) {
            return false;
        }
        this.attachment = texture.createColorAttachmentView(format);
        this.texture = texture;
        this.drawn = false;
        return true;
    }

    private destroyTexture() {
        const attachment = this.attachment;
        if (attachment) {
            attachment.destroy();
        }
        const texture = this.texture;
        if (texture) {
            texture.destroy();
        }
        this.attachment = null;
        this.texture = null;
        this.drawn = false;
    }

    // How much the eye is scaled to fill the window.
    private fill(eyeWidth: int, eyeHeight: int): number {
        return Math.max(1.0 * this.swapChain.width() / eyeWidth, 1.0 * this.swapChain.height() / eyeHeight);
    }

    // The left eye, whose image and glow set holds (the tone mapping's, right after its own draw), into the texture:
    // a viewport of the eye's shape around the window's, cut by the scissor.
    draw(commandBuffer: NriCommandBuffer, pool: NriDescriptorPool, layout: NriPipelineLayout, set: NriDescriptorSet, eyeWidth: int,
        eyeHeight: int) {
        const pipeline = this.pipeline;
        const texture = this.texture;
        const attachment = this.attachment;
        if (!this.ready || !pipeline || !texture || !attachment || this.sample.isMinimized() != 0) {
            return;
        }
        const width = this.swapChain.width();
        const height = this.swapChain.height();
        const fill = this.fill(eyeWidth, eyeHeight);
        commandBuffer.textureBarrier(texture, NriTextureState.Undefined, NriTextureState.ColorAttachment);
        commandBuffer.beginRendering(attachment);
        commandBuffer.setViewport(Math.floor((width - eyeWidth * fill) / 2.0), Math.floor((height - eyeHeight * fill) / 2.0),
            eyeWidth * fill, eyeHeight * fill);
        commandBuffer.setScissor(0, 0, width, height);
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setPipelineLayout(layout);
        commandBuffer.setDescriptorSet(0, set);
        commandBuffer.setPipeline(pipeline);
        commandBuffer.draw(3, 1, 0, 0);
        commandBuffer.endRendering();
        commandBuffer.textureBarrier(texture, NriTextureState.ColorAttachment, NriTextureState.CopySource);
        const readback = this.readback;
        if (readback) {
            commandBuffer.readbackTextureToBuffer(readback, this.rowPitch, texture, width, height);
        }
        this.drawn = true;
    }

    // The texture into the window, once the headset's frame has ended: nothing while the window is minimised, or if
    // it gives no image; after a change of its size (or having given none) the swap chain is made again first.
    present(frameIndex: int) {
        if (!this.ready || this.sample.isMinimized() != 0) {
            return;
        }
        if (this.retry > 0) {
            this.retry--;
        }
        if (this.swapChain.resized() || this.retry == 1) {
            this.retry = 0;
            // (which waits for the device: the texture isn't in use after it)
            this.swapChain.recreate();
            this.destroyTexture();
            this.ready = this.createTexture();
            return;
        }
        const texture = this.texture;
        if (!this.drawn || !texture) {
            return;
        }
        this.drawn = false;
        const index = this.swapChain.acquire(frameIndex);
        if (index < 0) {
            if (this.retry == 0) {
                this.retry = RETRY_FRAMES;
            }
            return;
        }
        const slot = frameIndex % this.allocators.length;
        // (the frame that used the slot last is done: NriFrameRing.wait)
        this.allocators[slot].reset();
        const commandBuffer = new NriCommandBuffer(this.commandBuffers[slot].handle);
        const image = this.swapChain.texture(index);
        commandBuffer.begin();
        commandBuffer.textureBarrier(image, NriTextureState.Undefined, NriTextureState.CopyDestination);
        commandBuffer.copyTexture(image, texture);
        commandBuffer.textureBarrier(image, NriTextureState.CopyDestination, NriTextureState.Present);
        commandBuffer.end();
        this.swapChain.submit(commandBuffer, index);
        this.swapChain.present(index);
        this.presented++;
    }

    // -test: the last frame drawn, 0xAABBGGRR a pixel, or empty.
    readBack(): int[] {
        const readback = this.readback;
        if (!readback) {
            return [];
        }
        this.device.waitIdle();
        const width = this.swapChain.width();
        const height = this.swapChain.height();
        const pixels: int[] = [];
        for (let i = 0; i < width * height; i++) {
            pixels.push(0);
        }
        if (readback.readRGBA8(this.rowPitch, width, height, this.swapChain.format(), Ref(pixels[0]), pixels.length) == 0) {
            return [];
        }
        return pixels;
    }

    // -test: what's wrong with the mirror, or "": beside eyes (the two eyes' images side by side, eyeWidth x
    // eyeHeight each) every pixel the left eye's where the eye isn't scaled, else not black; all black if black.
    check(eyes: int[], eyeWidth: int, eyeHeight: int, black: boolean): string {
        const pixels = this.readBack();
        if (pixels.length == 0 || this.presented == 0) {
            return "the mirror showed nothing";
        }
        let lit = 0;
        for (let i = 0; i < pixels.length; i++) {
            if ((pixels[i] & 0xFFFFFF) != 0) {
                lit++;
            }
        }
        if (black) {
            return lit == 0 ? "" : `the mirror: ${lit} pixels aren't black`;
        }
        if (lit == 0) {
            return "the mirror is black";
        }
        if (this.fill(eyeWidth, eyeHeight) != 1.0) {
            return "";
        }
        const width = this.swapChain.width();
        const height = this.swapChain.height();
        const left: int = Math.floor((eyeWidth - width) / 2);
        const top: int = Math.floor((eyeHeight - height) / 2);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const a = pixels[y * width + x];
                const b = eyes[(y + top) * 2 * eyeWidth + x + left];
                for (let shift = 0; shift < 24; shift += 8) {
                    if (Math.abs(((a >> shift) & 255) - ((b >> shift) & 255)) > TOLERANCE) {
                        return `the mirror's pixel ${x}, ${y} is ${a & 0xFFFFFF}, the left eye's ${b & 0xFFFFFF}`;
                    }
                }
            }
        }
        console.log(`the mirror matches the left eye: ${width} x ${height} pixels`);
        return "";
    }

    // (after the device is idle)
    destroy() {
        this.destroyTexture();
        const readback = this.readback;
        if (readback) {
            readback.destroy();
        }
        const pipeline = this.pipeline;
        if (pipeline) {
            pipeline.destroy();
        }
        for (let i = 0; i < this.allocators.length; i++) {
            this.commandBuffers[i].destroy();
            this.allocators[i].destroy();
        }
        this.allocators = [];
        this.commandBuffers = [];
        this.swapChain.destroy();
        this.readback = null;
        this.pipeline = null;
        this.ready = false;
    }
}
