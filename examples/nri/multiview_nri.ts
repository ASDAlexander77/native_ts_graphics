/// <reference path="../../core/nri/nri_interop.d.ts" />
import { NriFrameRing } from "../../core/nri_frame_ring";
import { NriSwapChain } from "../../core/nri_swap_chain";
import { Nri, NriBuffer, NriDescriptor, NriDevice, NriPipeline, NriPipelineDesc, NriPipelineLayout, NriQueue, NriSample, NriTexture } from "../../core/nri";

namespace MultiviewNri {
    // Layer-based multiview with NRI: one draw renders into both layers of a 2-layer target (view mask
    // 0b11), the pixel shader colouring each view by SV_ViewID (multiview_nri.hlsl: red for view 0,
    // green for view 1). What golden_line_nri_vr renders its two eyes with; -test reads both layers back.

    const TEST_FRAMES = 30;
    // core/test_check.ts' TEST_SKIPPED (CTest's SKIP_RETURN_CODE): no layer-based multiview.
    const TEST_SKIPPED = 77;
    const WINDOW_TITLE = "NRI Example: Multiview";
    // The layered target's size and layers (views).
    const SIZE = 64;
    const VIEWS = 2;

    let retainedInitializeCallbacks: NriInitializeCallback[] = [];
    let retainedFrameCallbacks: NriFrameCallback[] = [];

    // -test: every pixel of layer `layer` is `rgb` (0xBBGGRR); "" when it is.
    function checkLayer(pixels: int[], layer: int, rgb: int) {
        if (pixels.length == 0) {
            return `cannot read layer ${layer}`;
        }
        for (let i = 0; i < pixels.length; i++) {
            const p = pixels[i] & 0xFFFFFF;
            if (p != rgb) {
                return `layer ${layer} pixel (${i % SIZE}, ${Math.floor(i / SIZE)}) is ${p & 0xFF}, ${(p >> 8) & 0xFF}, ${(p >> 16) & 0xFF}, not ${rgb & 0xFF}, ${(rgb >> 8) & 0xFF}, ${(rgb >> 16) & 0xFF}`;
            }
        }
        return "";
    }

    class Multiview {
        private device: NriDevice | null = null;
        private queue: NriQueue;
        private frames: NriFrameRing = new NriFrameRing();
        private swapChain: NriSwapChain = new NriSwapChain();
        private pipelineLayout: NriPipelineLayout;
        private pipeline: NriPipeline | null = null;
        private target: NriTexture | null = null;
        private targetAttachment: NriDescriptor | null = null;
        private test: boolean = false;
        private unsupportedReason: string = "";
        // -test: each layer read back into its own buffer on the last frame
        private readbackBuffers: NriBuffer[] = [];
        private rowPitch: int = 0;

        constructor(private sample: NriSample) {
        }

        run(argc: int, argv: Ref<string>): int {
            const initialize: NriInitializeCallback = this.initialize;
            const latencySleep: NriFrameCallback = this.latencySleep;
            const renderFrame: NriFrameCallback = this.renderFrame;
            retainedInitializeCallbacks.push(initialize);
            retainedFrameCallbacks.push(latencySleep);
            retainedFrameCallbacks.push(renderFrame);
            this.sample.setInitializeCallback(initialize);
            this.sample.setLatencySleepCallback(latencySleep);
            this.sample.setRenderFrameCallback(renderFrame);

            let result = new NriSample(this.sample.handle).run(argc, argv, WINDOW_TITLE, TEST_FRAMES);
            if (this.unsupportedReason != "") {
                const test = this.sample.isTest() != 0;
                console.log(test ? `Test SKIPPED: ${this.unsupportedReason}` : this.unsupportedReason);
                result = test ? TEST_SKIPPED : 1;
            } else if (result == 0 && this.test) {
                let failure = checkLayer(this.readBack(0), 0, 0x0000FF);
                if (failure == "") {
                    failure = checkLayer(this.readBack(1), 1, 0x00FF00);
                }
                console.log(failure == "" ? "Test PASSED" : `Test FAILED: ${failure}`);
                result = failure == "" ? 0 : 1;
            }
            this.destroy();
            return result;
        }

        initialize(graphicsAPI: NriGraphicsAPI): int {
            const device = this.sample.createDevice(graphicsAPI);
            if (!device) {
                console.log("Cannot initialize a graphics device with the requested parameters");
                return 0;
            }
            this.device = device;
            console.log(`Renderer: ${Nri.getGraphicsAPIString(graphicsAPI)} (${device.getAdapterName()})`);
            if (device.supportsLayerMultiview() == 0) {
                this.unsupportedReason = "The graphics device has no layer-based multiview";
                return 0;
            }
            this.queue = device.getGraphicsQueue();
            this.test = this.sample.isTest() != 0;
            this.swapChain.init(this.sample, device, this.queue, true);
            this.frames.init(device, this.queue, this.sample.getQueuedFrameNum());

            const target = device.createLayeredRenderTargetTexture(this.queue, SIZE, SIZE, VIEWS, NriFormat.RGBA8_UNORM);
            if (!target) {
                console.log("Cannot create the layered target");
                return 0;
            }
            this.target = target;
            this.targetAttachment = target.createColorAttachmentView(NriFormat.RGBA8_UNORM);

            this.pipelineLayout = device.createPipelineLayout();
            const folder = graphicsAPI == NriGraphicsAPI.D3D12 ? "dxil" : "spirv";
            const shaders = `shaders/multiview_nri/${folder}/multiview_nri`;
            const desc = NriPipelineDesc.create();
            desc.addShader(NriShaderStage.Vertex, `${shaders}_main_vs.bin`, "main_vs");
            desc.addShader(NriShaderStage.Pixel, `${shaders}_main_ps.bin`, "main_ps");
            desc.setColor(NriFormat.RGBA8_UNORM, 0xF);
            desc.setViewMask((1 << VIEWS) - 1);
            this.pipeline = device.createPipelineFromDesc(this.pipelineLayout, desc);
            desc.destroy();
            if (!this.pipeline) {
                console.log("Cannot create the multiview pipeline");
                return 0;
            }

            if (this.test) {
                const alignment = device.getUploadBufferTextureRowAlignment();
                this.rowPitch = Math.floor((SIZE * 4 + alignment - 1) / alignment) * alignment;
                for (let i = 0; i < VIEWS; i++) {
                    this.readbackBuffers.push(device.createReadbackBuffer(this.rowPitch * SIZE));
                }
            }
            return 1;
        }

        latencySleep(frameIndex: int) {
            this.frames.wait(frameIndex);
        }

        renderFrame(frameIndex: int) {
            const index = this.swapChain.acquire(frameIndex);
            const target = this.target;
            const attachment = this.targetAttachment;
            const pipeline = this.pipeline;
            if (index >= 0 && target && attachment && pipeline) {
                const texture = this.swapChain.texture(index);
                const commandBuffer = this.frames.commandBuffer(frameIndex);
                commandBuffer.begin();

                // Both views in one draw
                commandBuffer.textureBarrier(target, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
                commandBuffer.setRenderingViewMask((1 << VIEWS) - 1);
                commandBuffer.beginRendering(attachment);
                commandBuffer.clearColor(0.0, 0.0, 0.0, 0.0);
                commandBuffer.setViewport(0.0, 0.0, SIZE, SIZE);
                commandBuffer.setScissor(0, 0, SIZE, SIZE);
                commandBuffer.setPipelineLayout(this.pipelineLayout);
                commandBuffer.setPipeline(pipeline);
                commandBuffer.draw(3, 1, 0, 0);
                commandBuffer.endRendering();
                commandBuffer.setRenderingViewMask(0);

                // The test's last frame: each layer read back
                if (this.test && frameIndex == TEST_FRAMES - 1) {
                    commandBuffer.textureBarrier(target, NriTextureState.ColorAttachment, NriTextureState.CopySource);
                    for (let i = 0; i < VIEWS; i++) {
                        commandBuffer.readbackTextureLayerToBuffer(this.readbackBuffers[i], this.rowPitch, target, SIZE, SIZE, i);
                    }
                    commandBuffer.textureBarrier(target, NriTextureState.CopySource, NriTextureState.ShaderResource);
                } else {
                    commandBuffer.textureBarrier(target, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
                }

                // The window: cleared, presented
                commandBuffer.textureBarrier(texture, NriTextureState.Undefined, NriTextureState.ColorAttachment);
                commandBuffer.beginRendering(this.swapChain.colorAttachment(index));
                commandBuffer.clearColor(0.0, 0.0, 0.0, 0.0);
                commandBuffer.endRendering();
                commandBuffer.textureBarrier(texture, NriTextureState.ColorAttachment, NriTextureState.Present);
                commandBuffer.end();
                this.swapChain.submit(commandBuffer, index);
                this.swapChain.present(index);
            }
            this.frames.signal(frameIndex);
        }

        // Layer `layer` of the last frame (0xAABBGGRR), empty if it can't be read.
        readBack(layer: int): int[] {
            const device = this.device;
            if (!device || layer >= this.readbackBuffers.length) {
                return [];
            }
            device.waitIdle();
            const pixels: int[] = [];
            for (let i = 0; i < SIZE * SIZE; i++) {
                pixels.push(0);
            }
            if (this.readbackBuffers[layer].readRGBA8(this.rowPitch, SIZE, SIZE, NriFormat.RGBA8_UNORM, Ref(pixels[0]), pixels.length) == 0) {
                return [];
            }
            return pixels;
        }

        destroy() {
            const device = this.device;
            if (device) {
                device.waitIdle();
                this.swapChain.destroy();
                const pipeline = this.pipeline;
                if (pipeline) {
                    pipeline.destroy();
                    this.pipelineLayout.destroy();
                }
                const attachment = this.targetAttachment;
                if (attachment) {
                    attachment.destroy();
                }
                const target = this.target;
                if (target) {
                    target.destroy();
                }
                for (let i = 0; i < this.readbackBuffers.length; i++) {
                    this.readbackBuffers[i].destroy();
                }
                this.frames.destroy();
                device.destroy();
            }
            this.sample.destroy();
        }
    }

    export function main(argc: int, argv: Ref<string>) {
        const sample = NriSample.create();
        const multiview = new Multiview(sample);
        return multiview.run(argc, argv);
    }
}

function main(argc: int, argv: Ref<string>) {
    return MultiviewNri.main(argc, argv);
}
