/// <reference path="../../core/nri/nri_interop.d.ts" />
import { NriFrameRing } from "../../core/nri_frame_ring";
import { Nri, NriBuffer, NriDescriptor, NriDevice, NriQueue, NriSample, NriTexture } from "../../core/nri";

namespace OpenXrNri {
    // OpenXR with NRI (core/nri/nri_openxr.cpp): the instance before the device (which then gets the Vulkan
    // extensions the runtime needs), the session on the device's graphics queue, one 2-layer swapchain for both
    // eyes, and each frame the left eye cleared red and the right green into the headset. What
    // golden_line_nri_vr's -vr stands on. The controllers' button and stick are said on the console. -test reads both layers of the last frame rendered back; without a
    // runtime or a headset it says why (OpenXR: ...) and exits as SKIPPED.

    const TEST_FRAMES = 30;
    // The loop's turns -test allows: the frames are counted as rendered (the session may become ready late),
    // and the app closes itself after TEST_FRAMES of them, or after IDLE_LIMIT turns of 10 ms with no session
    const TEST_TURNS = 100000;
    const IDLE_LIMIT = 3000;
    const IDLE_SLEEP_MS = 10;
    // core/test_check.ts' TEST_SKIPPED (CTest's SKIP_RETURN_CODE): no OpenXR runtime, headset or Vulkan.
    const TEST_SKIPPED = 77;
    const WINDOW_TITLE = "NRI Example: OpenXR";
    const EYES = 2;
    // the turn stick pushed: past this, either way
    const STICK_PUSHED = 0.7;

    let retainedInitializeCallbacks: NriInitializeCallback[] = [];
    let retainedFrameCallbacks: NriFrameCallback[] = [];

    // -test: every pixel of layer `layer` is `rgb` (0xBBGGRR); "" when it is.
    function checkLayer(pixels: int[], width: int, layer: int, rgb: int) {
        if (pixels.length == 0) {
            return `cannot read layer ${layer}`;
        }
        for (let i = 0; i < pixels.length; i++) {
            const p = pixels[i] & 0xFFFFFF;
            if (p != rgb) {
                return `layer ${layer} pixel (${i % width}, ${Math.floor(i / width)}) is ${p & 0xFF}, ${(p >> 8) & 0xFF}, ${(p >> 16) & 0xFF}, not ${rgb & 0xFF}, ${(rgb >> 8) & 0xFF}, ${(rgb >> 16) & 0xFF}`;
            }
        }
        return "";
    }

    class OpenXr {
        private device: NriDevice | null = null;
        private queue: NriQueue;
        private frames: NriFrameRing = new NriFrameRing();
        private width: int = 0;
        private height: int = 0;
        private format: NriFormat = NriFormat.RGBA8_SRGB;
        // per swapchain image, each eye's layer as a colour attachment
        private attachments: NriDescriptor[] = [];
        private test: boolean = false;
        private unsupportedReason: string = "";
        // -test: each layer of the last frame rendered read back into its own buffer
        private readbackBuffers: NriBuffer[] = [];
        private rowPitch: int = 0;
        private rendered: int = 0;
        // turns of the loop in a row with no frame begun (the session not running yet)
        private idle: int = 0;
        private exitLogged = false;
        // which way the turn stick was pushed at the last frame: -1 left, 1 right, 0 neither
        private pushed: int = 0;
        // the left stick, sideways and forward, in the same way
        private steered: int = 0;
        private paced: int = 0;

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
            // (the loop goes on while the window isn't active: the session's frames must still be ended)
            this.sample.setAlwaysActive(1);

            let result = new NriSample(this.sample.handle).run(argc, argv, WINDOW_TITLE, TEST_TURNS);
            if (this.unsupportedReason != "") {
                const test = this.sample.isTest() != 0;
                console.log(test ? `Test SKIPPED: ${this.unsupportedReason}` : this.unsupportedReason);
                result = test ? TEST_SKIPPED : 1;
            } else if (result == 0 && this.test) {
                let failure = this.rendered == 0 ? "no frame was rendered (the session never ran)" : "";
                if (failure == "") {
                    failure = checkLayer(this.readBack(0), this.width, 0, 0x0000FF);
                }
                if (failure == "") {
                    failure = checkLayer(this.readBack(1), this.width, 1, 0x00FF00);
                }
                console.log(failure == "" ? `Test PASSED (${this.rendered} frames rendered)` : `Test FAILED: ${failure}`);
                result = failure == "" ? 0 : 1;
            }
            this.destroy();
            return result;
        }

        initialize(graphicsAPI: NriGraphicsAPI): int {
            if (graphicsAPI != NriGraphicsAPI.VK) {
                this.unsupportedReason = "OpenXR: Vulkan only (-vk)";
                return 0;
            }
            // the instance first: the device gets the Vulkan extensions it asks for
            if (Nri.xrCreateInstance("openxr_nri") != 0) {
                this.unsupportedReason = Nri.xrGetError();
                return 0;
            }
            const device = this.sample.createDevice(graphicsAPI);
            if (!device) {
                console.log("Cannot initialize a graphics device with the requested parameters");
                return 0;
            }
            this.device = device;
            console.log(`Renderer: ${Nri.getGraphicsAPIString(graphicsAPI)} (${device.getAdapterName()})`);
            this.queue = device.getGraphicsQueue();
            this.test = this.sample.isTest() != 0;
            this.frames.init(device, this.queue, this.sample.getQueuedFrameNum());
            if (device.xrCreateSession(this.queue) == 0) {
                this.unsupportedReason = Nri.xrGetError();
                return 0;
            }
            this.width = Nri.xrRecommendedWidth();
            this.height = Nri.xrRecommendedHeight();
            const images = Nri.xrCreateSwapchain(this.width, this.height);
            if (images == 0) {
                this.unsupportedReason = Nri.xrGetError();
                return 0;
            }
            this.format = Nri.xrSwapchainFormat();
            for (let i = 0; i < images; i++) {
                const texture = NriTexture.xrSwapchain(i);
                for (let eye = 0; eye < EYES; eye++) {
                    this.attachments.push(texture.createColorAttachmentLayerView(this.format, eye));
                }
            }
            console.log(`OpenXR: ${images} images of ${this.width} x ${this.height}, 2 layers`);
            if (this.test) {
                const alignment = device.getUploadBufferTextureRowAlignment();
                this.rowPitch = Math.floor((this.width * 4 + alignment - 1) / alignment) * alignment;
                for (let i = 0; i < EYES; i++) {
                    this.readbackBuffers.push(device.createReadbackBuffer(this.rowPitch * this.height));
                }
            }
            return 1;
        }

        latencySleep(frameIndex: int) {
            this.frames.wait(frameIndex);
        }

        // The controllers: a press of the place button and the pushes of both sticks, each said once.
        logInput() {
            if (Nri.xrSyncInput() != 0) {
                console.log("Input: button");
            }
            this.pushed = this.logStick(Nri.xrTurnAxis(), this.pushed, "turn right", "turn left");
            this.steered = this.logStick(Nri.xrSteerAxis(), this.steered, "steer right", "steer left");
            this.paced = this.logStick(Nri.xrPaceAxis(), this.paced, "faster", "slower");
        }

        // A stick's axis, said when it is newly pushed one way or the other; which way it is pushed now.
        logStick(axis: number, before: int, more: string, less: string): int {
            const pushed: int = axis > STICK_PUSHED ? 1 : axis < -STICK_PUSHED ? -1 : 0;
            if (pushed != before && pushed != 0) {
                console.log(`Input: ${pushed > 0 ? more : less}`);
            }
            return pushed;
        }

        renderFrame(frameIndex: int) {
            Nri.xrPollEvents();
            if (Nri.xrExitRequested() != 0) {
                // (the session stopped and ended: the app goes)
                if (!this.exitLogged) {
                    this.exitLogged = true;
                    console.log("OpenXR: the runtime asked the app to exit");
                }
                this.sample.requestClose();
                this.frames.signal(frameIndex);
                return;
            }
            const begun = Nri.xrBeginFrame();
            if (begun < 0) {
                // nothing to do until the session runs: no busy loop
                Nri.sleep(IDLE_SLEEP_MS);
                this.idle++;
                if (this.test && this.idle >= IDLE_LIMIT) {
                    this.sample.requestClose();
                }
            } else {
                this.idle = 0;
                this.logInput();
            }
            if (begun == 1) {
                const index = Nri.xrAcquireImage();
                if (index >= 0) {
                    const texture = NriTexture.xrSwapchain(index);
                    const commandBuffer = this.frames.commandBuffer(frameIndex);
                    commandBuffer.begin();
                    // (acquired in ColorAttachment, released so)
                    for (let eye = 0; eye < EYES; eye++) {
                        commandBuffer.beginRendering(this.attachments[index * EYES + eye]);
                        commandBuffer.clearColor(eye == 0 ? 1.0 : 0.0, eye == 0 ? 0.0 : 1.0, 0.0, 1.0);
                        commandBuffer.endRendering();
                    }
                    if (this.test) {
                        commandBuffer.textureBarrier(texture, NriTextureState.ColorAttachment, NriTextureState.CopySource);
                        for (let eye = 0; eye < EYES; eye++) {
                            commandBuffer.readbackTextureLayerToBuffer(this.readbackBuffers[eye], this.rowPitch, texture, this.width,
                                this.height, eye);
                        }
                        commandBuffer.textureBarrier(texture, NriTextureState.CopySource, NriTextureState.ColorAttachment);
                    }
                    commandBuffer.end();
                    this.queue.submitCommandBuffer(commandBuffer);
                    Nri.xrReleaseImage();
                    this.rendered++;
                }
                Nri.xrEndFrame(index >= 0 ? 1 : 0);
            } else if (begun == 0) {
                Nri.xrEndFrame(0);
            }
            this.frames.signal(frameIndex);
            if (this.test && this.rendered >= TEST_FRAMES) {
                this.sample.requestClose();
            }
        }

        // Layer `layer` of the last frame rendered (0xAABBGGRR), empty if it can't be read.
        readBack(layer: int): int[] {
            const device = this.device;
            if (!device || layer >= this.readbackBuffers.length) {
                return [];
            }
            device.waitIdle();
            const pixels: int[] = [];
            for (let i = 0; i < this.width * this.height; i++) {
                pixels.push(0);
            }
            if (this.readbackBuffers[layer].readRGBA8(this.rowPitch, this.width, this.height, this.format, Ref(pixels[0]),
                pixels.length) == 0) {
                return [];
            }
            return pixels;
        }

        destroy() {
            const device = this.device;
            if (device) {
                device.waitIdle();
                for (const attachment of this.attachments) {
                    attachment.destroy();
                }
                for (let i = 0; i < this.readbackBuffers.length; i++) {
                    this.readbackBuffers[i].destroy();
                }
                this.frames.destroy();
                // OpenXR's (the swapchain's textures included) before the device
                Nri.xrDestroy();
                device.destroy();
            } else {
                Nri.xrDestroy();
            }
            this.sample.destroy();
        }
    }

    export function main(argc: int, argv: Ref<string>) {
        const sample = NriSample.create();
        const openXr = new OpenXr(sample);
        return openXr.run(argc, argv);
    }
}

function main(argc: int, argv: Ref<string>) {
    return OpenXrNri.main(argc, argv);
}
