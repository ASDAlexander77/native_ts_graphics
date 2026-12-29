/// <reference path="../../core/nri/nri_interop.d.ts" />
import { NriFrameRing } from "../../core/nri_frame_ring";
import { NriSwapChain } from "../../core/nri_swap_chain";
import {
    Nri, NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc, NriPipelineLayout,
    NriPipelineLayoutDesc, NriQueue, NriSample, NriTexture
} from "../../core/nri";

namespace MultiviewNri {
    // Layer-based multiview with NRI: one draw renders into both layers of a 2-layer target (view mask
    // 0b11), the pixel shader colouring each view by SV_ViewID (multiview_nri.hlsl: red for view 0,
    // green for view 1). What golden_line_nri_vr renders its two eyes with; -test reads both layers back.
    // -msaa <n>: a slanted edge drawn into a 2-layer target of n samples a pixel, then each layer averaged into that
    // target (what erg renders its two eyes with).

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

    // -test -msaa: the layer is `rgb`'s one channel (0xBBGGRR) everywhere by its coverage, and some of its pixels are
    // covered in part; the coverage goes into `coverage`.
    function checkEdgeLayer(pixels: int[], layer: int, rgb: int, coverage: int[]): string {
        if (pixels.length == 0) {
            return `cannot read layer ${layer}`;
        }
        let partly = 0;
        let covered = 0;
        for (let i = 0; i < pixels.length; i++) {
            const p = pixels[i] & 0xFFFFFF;
            if ((p & ~rgb) != 0) {
                return `layer ${layer} pixel ${i} has another view's colour`;
            }
            const c: int = layer == 0 ? p & 0xFF : (p >> 8) & 0xFF;
            coverage.push(c);
            if (c == 255) {
                covered++;
            } else if (c != 0) {
                partly++;
            }
        }
        if (partly < 32 || covered < SIZE * SIZE / 3) {
            return `layer ${layer}: ${partly} pixels partly covered, ${covered} fully`;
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
        // -msaa: the multisampled layers, their depth, and the pass that averages each into the target
        private samples: int = 1;
        private scene: NriTexture | null = null;
        private sceneAttachment: NriDescriptor | null = null;
        private sceneView: NriDescriptor | null = null;
        private depth: NriTexture | null = null;
        private depthAttachment: NriDescriptor | null = null;
        private resolveLayout: NriPipelineLayout | null = null;
        private resolvePipeline: NriPipeline | null = null;
        private pool: NriDescriptorPool | null = null;
        private resolveSet: NriDescriptorSet | null = null;
        private layerAttachments: NriDescriptor[] = [];
        private layerConstant: f32[] = [0.0];

        constructor(private sample: NriSample) {
        }

        run(argc: int, argv: Ref<string>): int {
            this.sample.addExampleOptionWithValues("-msaa", 1);
            for (let i = 1; i + 1 < argc; i++) {
                if (Nri.getArg(argc, argv, i) == "-msaa") {
                    this.samples = parseInt(Nri.getArg(argc, argv, i + 1));
                }
            }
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
                let failure = "";
                if (this.samples > 1) {
                    const left: int[] = [];
                    const right: int[] = [];
                    failure = checkEdgeLayer(this.readBack(0), 0, 0x0000FF, left);
                    if (failure == "") {
                        failure = checkEdgeLayer(this.readBack(1), 1, 0x00FF00, right);
                    }
                    for (let i = 0; failure == "" && i < left.length; i++) {
                        if (left[i] != right[i]) {
                            failure = `pixel ${i} is covered ${left[i]} in layer 0, ${right[i]} in layer 1`;
                        }
                    }
                } else {
                    failure = checkLayer(this.readBack(0), 0, 0x0000FF);
                    if (failure == "") {
                        failure = checkLayer(this.readBack(1), 1, 0x00FF00);
                    }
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
            if (this.samples > 1 && (device.getSupportedSampleCounts(NriFormat.RGBA8_UNORM, NriFormat.D32_SFLOAT) & this.samples) == 0) {
                this.unsupportedReason = `The graphics device has no ${this.samples} samples a pixel`;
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
            const entry = this.samples > 1 ? "edge_vs" : "main_vs";
            desc.addShader(NriShaderStage.Vertex, `${shaders}_${entry}.bin`, entry);
            desc.addShader(NriShaderStage.Pixel, `${shaders}_main_ps.bin`, "main_ps");
            desc.setColor(NriFormat.RGBA8_UNORM, 0xF);
            desc.setViewMask((1 << VIEWS) - 1);
            if (this.samples > 1) {
                desc.setSampleCount(this.samples);
                desc.setDepth(NriFormat.D32_SFLOAT, NriCompareOp.Less, 1, 0);
                if (!this.createMultisampled(device, shaders)) {
                    console.log("Cannot create the multisampled layers");
                    return 0;
                }
            }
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

        // -msaa: the multisampled targets, and the pass that averages a layer of theirs into the target's.
        createMultisampled(device: NriDevice, shaders: string): boolean {
            const scene = device.createLayeredMultisampledRenderTarget(this.queue, SIZE, SIZE, VIEWS, NriFormat.RGBA8_UNORM, this.samples);
            const depth = device.createLayeredMultisampledDepthTexture(this.queue, SIZE, SIZE, VIEWS, NriFormat.D32_SFLOAT, this.samples);
            this.scene = scene;
            this.depth = depth;
            const target = this.target;
            if (!scene || !depth || !target) {
                return false;
            }
            this.sceneAttachment = scene.createColorAttachmentView(NriFormat.RGBA8_UNORM);
            this.depthAttachment = depth.createDepthAttachmentView(NriFormat.D32_SFLOAT);
            const sceneView = scene.createArrayView(NriFormat.RGBA8_UNORM);
            this.sceneView = sceneView;
            for (let i = 0; i < VIEWS; i++) {
                this.layerAttachments.push(target.createColorAttachmentLayerView(NriFormat.RGBA8_UNORM, i));
            }
            const layoutDesc = NriPipelineLayoutDesc.create();
            layoutDesc.setRootRegisterSpace(1);
            layoutDesc.addRange(0, 0, 1, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
            layoutDesc.addRootConstants(0, 4, NriStage.Pixel);
            const layout = device.createPipelineLayoutFromDesc(layoutDesc);
            layoutDesc.destroy();
            this.resolveLayout = layout;
            const pool = device.createDescriptorPool(1, 0, 0, 1, 0, 0);
            this.pool = pool;
            if (!layout || !pool) {
                return false;
            }
            const set = pool.allocateDescriptorSet(layout, 0, 0);
            this.resolveSet = set;
            if (!set) {
                return false;
            }
            set.updateDescriptor(0, 0, sceneView);
            const desc = NriPipelineDesc.create();
            desc.addShader(NriShaderStage.Vertex, `${shaders}_main_vs.bin`, "main_vs");
            desc.addShader(NriShaderStage.Pixel, `${shaders}_resolve_ps.bin`, "resolve_ps");
            desc.setColor(NriFormat.RGBA8_UNORM, 0xF);
            this.resolvePipeline = device.createPipelineFromDesc(layout, desc);
            desc.destroy();
            return this.resolvePipeline != null;
        }

        // The edge into the multisampled layers, then each averaged into its layer of the target (a color attachment).
        drawMultisampled(commandBuffer: NriCommandBuffer, pipeline: NriPipeline) {
            const scene = this.scene;
            const sceneAttachment = this.sceneAttachment;
            const depthAttachment = this.depthAttachment;
            const layout = this.resolveLayout;
            const resolve = this.resolvePipeline;
            const pool = this.pool;
            const set = this.resolveSet;
            if (!scene || !sceneAttachment || !depthAttachment || !layout || !resolve || !pool || !set) {
                return;
            }
            commandBuffer.setRenderingViewMask((1 << VIEWS) - 1);
            commandBuffer.beginRenderingWithDepth(sceneAttachment, depthAttachment);
            commandBuffer.clearColor(0.0, 0.0, 0.0, 0.0);
            commandBuffer.clearDepth(1.0);
            commandBuffer.setViewport(0.0, 0.0, SIZE, SIZE);
            commandBuffer.setScissor(0, 0, SIZE, SIZE);
            commandBuffer.setPipelineLayout(this.pipelineLayout);
            commandBuffer.setPipeline(pipeline);
            commandBuffer.draw(3, 1, 0, 0);
            commandBuffer.endRendering();
            commandBuffer.setRenderingViewMask(0);
            commandBuffer.textureBarrier(scene, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
            for (let i = 0; i < VIEWS; i++) {
                commandBuffer.beginRendering(this.layerAttachments[i]);
                commandBuffer.setViewport(0.0, 0.0, SIZE, SIZE);
                commandBuffer.setScissor(0, 0, SIZE, SIZE);
                commandBuffer.setDescriptorPool(pool);
                commandBuffer.setPipelineLayout(layout);
                commandBuffer.setDescriptorSet(0, set);
                this.layerConstant[0] = i;
                commandBuffer.setRootConstants(0, Ref(this.layerConstant[0]), 4);
                commandBuffer.setPipeline(resolve);
                commandBuffer.draw(3, 1, 0, 0);
                commandBuffer.endRendering();
            }
            commandBuffer.textureBarrier(scene, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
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
                if (this.samples > 1) {
                    this.drawMultisampled(commandBuffer, pipeline);
                } else {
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
                }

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
                const resolvePipeline = this.resolvePipeline;
                if (resolvePipeline) {
                    resolvePipeline.destroy();
                }
                const resolveLayout = this.resolveLayout;
                if (resolveLayout) {
                    resolveLayout.destroy();
                }
                const pool = this.pool;
                if (pool) {
                    pool.destroy();
                }
                for (const view of [this.sceneAttachment, this.sceneView, this.depthAttachment]) {
                    if (view) {
                        view.destroy();
                    }
                }
                for (let i = 0; i < this.layerAttachments.length; i++) {
                    this.layerAttachments[i].destroy();
                }
                for (const texture of [this.scene, this.depth]) {
                    if (texture) {
                        texture.destroy();
                    }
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
