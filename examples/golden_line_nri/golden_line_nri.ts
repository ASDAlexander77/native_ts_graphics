/// <reference path="../../core/nri/nri_interop.d.ts" />
import { NriFrameRing } from "../../core/nri_frame_ring";
import { NriSwapChain } from "../../core/nri_swap_chain";
import {
    Nri, NriBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc, NriPipelineLayout,
    NriPipelineLayoutDesc, NriQueue, NriSample, NriTexture, NriTextureLevels,
} from "../../core/nri";
import { World, NoiseTextures, NOISE_SIZE, SEED, CHUNK_LEN, ORIGIN_STEP, START_Z, SUN_AZIMUTH, deg } from "../golden_line/golden_line_world";
import {
    TimeOfDay, VERTEX_FLOATS, G_FLOATS, G_CAMERA_POS, G_CAMERA_RIGHT, G_CAMERA_UP, G_CAMERA_FORWARD, G_SUN_DIR, G_LIGHT_DIR, G_SUN_COLOR,
    G_ZENITH, G_MID, G_HORIZON_SUN, G_HORIZON_AWAY, G_GLOW, G_FOG_SUN, G_FOG_AWAY, G_VALLEY, G_CLOUD_LIT, G_CLOUD_SHADE, G_CLOUD_SHIFT,
    G_GROUND_BOUNCE, G_BOUNCE, G_HEMI_SKY, G_HEMI_GROUND, G_RIDGE_SHIFT, G_TONE, G_MIRROR, G_HEAD_POS, G_HEAD_DIR, RIDGE_DRIFT, RIDGE_TILE,
    RIDGE_AT, SUN_ELEVATION, SUN_INTENSITY, HEMI_INTENSITY, GROUND_FILL, FOG_DENSITY, VALLEY_DENSITY, EXPOSURE, LAMPS, CLOUD_AMOUNT, GLOW,
    STARS, C_SUN, C_ZENITH, C_MID, C_HORIZON_SUN, C_HORIZON_AWAY, C_GLOW, C_FOG_SUN, C_FOG_AWAY, C_HEMI_SKY, C_HEMI_GROUND, C_CLOUD_LIT,
    C_CLOUD_SHADE,
} from "../golden_line/golden_line_sky";

namespace GoldenLineNri {
    // golden_line rendered with NRI (no Donut or NVRHI), stage 2: the ground and the sky. Its
    // generators that need nothing of Donut (golden_line_world.ts, golden_line_sky.ts) are shared
    // with the Donut example; its renderer modules (they take Donut's App and CommandList) are
    // rewritten here on NRI, stage by stage: now the streamed ground chunks, the sky dome, the
    // sky's light (env_cs) and the tone mapping, from a fixed camera at the opening's place, in
    // the HDR target and the reversed depth of the original. The sun's shadows (set 1) are bound
    // but not cast yet; the water, trees, grass, train and structures follow.

    // Test mode: the frames rendered.
    const TEST_FRAMES = 60;

    const WINDOW_TITLE = "NRI Example: The Golden Line";

    // The streamed ground: metres behind and ahead of the camera.
    const BEHIND = 1100.0;
    const AHEAD = 2500.0;

    // The original's camera: 0.5 m to 14 km, a 40 degree field of view.
    const Z_NEAR = 0.5;
    const Z_FAR = 14000.0;
    const FOV = 40.0;

    // The hour the ride starts at (-time's default in the Donut example).
    const START_TIME = 0.1;

    const HDR_FORMAT = NriFormat.RGBA16_SFLOAT;
    const DEPTH_FORMAT = NriFormat.D32_SFLOAT;

    // The Globals constant buffer's size in bytes, and the shadow constants' (golden_line_shadow.hlsli's
    // ShadowConstants: four matrices, four cascades, eye, forward, params), each rounded up to 256.
    const GLOBALS_SIZE = G_FLOATS * 4;
    const SHADOW_FLOATS = 16 * 4 + 4 * 4 + 12;
    const SHADOW_STRIDE = 512;

    let retainedInitializeCallbacks: NriInitializeCallback[] = [];
    let retainedFrameCallbacks: NriFrameCallback[] = [];

    // -test: sky above, ground below: neither black, and not the same.
    function checkFrame(pixels: int[], width: int, height: int) {
        if (pixels.length == 0) {
            return "cannot read the back buffer";
        }
        const sky = pixels[(height / 10) * width + width / 2] & 0xFFFFFF;
        const ground = pixels[(height - 1 - height / 20) * width + width / 2] & 0xFFFFFF;
        console.log(`Sky: ${sky & 0xFF}, ${(sky >> 8) & 0xFF}, ${(sky >> 16) & 0xFF}; ground: ${ground & 0xFF}, ${(ground >> 8) & 0xFF}, ${(ground >> 16) & 0xFF}`);
        if (sky == 0) {
            return "the sky is black";
        }
        if (ground == 0) {
            return "the ground is black";
        }
        if (sky == ground) {
            return "the sky and the ground are the same";
        }
        return "";
    }

    function destroyDescriptor(descriptor: NriDescriptor | null) {
        if (descriptor) {
            descriptor.destroy();
        }
    }

    function destroyTexture(texture: NriTexture | null) {
        if (texture) {
            texture.destroy();
        }
    }

    function destroyBuffer(buffer: NriBuffer | null) {
        if (buffer) {
            buffer.destroy();
        }
    }

    // One streamed chunk's ground on the GPU.
    @final
    class ChunkMesh {
        constructor(public index: int, public z0: number, public vertexBuffer: NriBuffer, public indexBuffer: NriBuffer,
            public indexCount: int) {
        }
    }

    // What a queued frame owns: its Globals (a copy in the constant buffer) and the sets that read it.
    @final
    class QueuedFrame {
        constructor(public globalsView: NriDescriptor, public drawSet: NriDescriptorSet, public envSet: NriDescriptorSet,
            public tonemapSet: NriDescriptorSet) {
        }
    }

    class GoldenLine {
        private device: NriDevice | null = null;
        private queue: NriQueue;
        private frames: NriFrameRing = new NriFrameRing();
        private swapChain: NriSwapChain = new NriSwapChain();
        private width: int = 0;
        private height: int = 0;
        private viewFormat: NriFormat = 0;
        private test: boolean = false;
        private readbackBuffer: NriBuffer | null = null;
        private rowPitch: int = 0;
        private readbackFormat: NriFormat = 0;

        // The world, the hour, the camera.
        private world: World = new World(SEED);
        private tod: TimeOfDay = new TimeOfDay(START_TIME);
        private cameraEye: number[] = [0.0, 0.0, 0.0];
        private cameraTarget: number[] = [0.0, 0.0, 0.0];
        private originZ: number = 0.0;
        private time: number = 0.0;
        private constants: f32[] = [];
        private shadowConstants: f32[] = [];
        private pushConstants: f32[] = [0.0, 0.0, 0.0, 0.0];

        // Layouts, pipelines, the pool and the shared resources.
        private drawLayout: NriPipelineLayout | null = null;
        private envLayout: NriPipelineLayout | null = null;
        private tonemapLayout: NriPipelineLayout | null = null;
        private terrainPipeline: NriPipeline | null = null;
        private skyPipeline: NriPipeline | null = null;
        private envPipeline: NriPipeline | null = null;
        private tonemapPipeline: NriPipeline | null = null;
        private descriptorPool: NriDescriptorPool | null = null;
        private constantBuffer: NriBuffer | null = null;
        private constantStride: int = 0;
        private shadowBuffer: NriBuffer | null = null;
        private shadowSet: NriDescriptorSet | null = null;
        private shBuffer: NriBuffer | null = null;
        private noiseTexture: NriTexture | null = null;
        private normalTexture: NriTexture | null = null;
        private noShadowTextures: NriTexture[] = [];
        private noShadowAttachments: NriDescriptor[] = [];
        private glowTexture: NriTexture | null = null;
        private wrapSampler: NriDescriptor | null = null;
        private clampSampler: NriDescriptor | null = null;
        private shadowSampler: NriDescriptor | null = null;
        private descriptors: NriDescriptor[] = [];
        private queuedFrames: QueuedFrame[] = [];
        private chunks: ChunkMesh[] = [];

        // The frame-sized targets.
        private hdr: NriTexture | null = null;
        private depth: NriTexture | null = null;
        private hdrAttachment: NriDescriptor | null = null;
        private hdrView: NriDescriptor | null = null;
        private depthAttachment: NriDescriptor | null = null;

        constructor(private sample: NriSample) {
            for (let i = 0; i < G_FLOATS; i++) {
                this.constants.push(<f32>0.0);
            }
            for (let i = 0; i < SHADOW_FLOATS; i++) {
                this.shadowConstants.push(<f32>0.0);
            }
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
            if (result == 0 && this.test) {
                const failure = checkFrame(this.readBack(), this.width, this.height);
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
            this.queue = device.getGraphicsQueue();
            this.test = this.sample.isTest() != 0;

            const queuedFrameNum = this.sample.getQueuedFrameNum();
            this.swapChain.init(this.sample, device, this.queue, true);
            this.width = this.swapChain.width();
            this.height = this.swapChain.height();
            this.viewFormat = this.swapChain.viewFormat();
            this.frames.init(device, this.queue, queuedFrameNum);

            if (this.test) {
                const alignment = device.getUploadBufferTextureRowAlignment();
                this.rowPitch = Math.floor((this.width * 4 + alignment - 1) / alignment) * alignment;
                this.readbackBuffer = device.createReadbackBuffer(this.rowPitch * this.height);
                this.readbackFormat = this.swapChain.format();
            }

            const folder = graphicsAPI == NriGraphicsAPI.D3D11 ? "dxbc" : graphicsAPI == NriGraphicsAPI.D3D12 ? "dxil" : "spirv";
            if (!this.createResources(device, queuedFrameNum)) {
                return 0;
            }
            if (!this.createPipelines(device, `shaders/golden_line/${folder}/golden_line_`)) {
                return 0;
            }
            if (!this.createQueuedFrames(device, queuedFrameNum)) {
                return 0;
            }
            if (!this.createSizedTargets(device)) {
                return 0;
            }
            this.placeCamera();
            this.streamChunks(device);
            return 1;
        }

        // The noise textures (src/render/noise-textures.js), every level, RGBA8; the sky's light
        // buffer; the placeholders of what later stages fill (the sun's shadow maps, the bloom's glow);
        // the samplers, the constants.
        createResources(device: NriDevice, queuedFrameNum: int): boolean {
            const textures = new NoiseTextures();
            let levels = 0;
            for (let size = NOISE_SIZE; size >= 1; size = size >> 1) {
                levels++;
            }
            const noiseLevels = NriTextureLevels.create(NOISE_SIZE, NOISE_SIZE, levels, NriFormat.RGBA8_UNORM);
            const normalLevels = NriTextureLevels.create(NOISE_SIZE, NOISE_SIZE, levels, NriFormat.RGBA8_UNORM);
            let offset = 0;
            let size = NOISE_SIZE;
            for (let level = 0; level < levels; level++) {
                noiseLevels.setTextureLevel(level, <Opaque>Ref(textures.noise[offset]), size * 4);
                normalLevels.setTextureLevel(level, <Opaque>Ref(textures.normal[offset]), size * 4);
                offset += size * size;
                size = size >> 1;
            }
            this.noiseTexture = device.createTextureFromLevels(this.queue, noiseLevels);
            this.normalTexture = device.createTextureFromLevels(this.queue, normalLevels);
            noiseLevels.destroy();
            normalLevels.destroy();
            if (!this.noiseTexture || !this.normalTexture) {
                console.log("Cannot create the noise textures");
                return false;
            }

            // SkyHarmonics: 9 float4, written by env_cs, read by the ground and the sky.
            this.shBuffer = device.createUninitializedStorageBuffer(this.queue, 16 * 9, 16, NriBufferState.Storage);
            if (!this.shBuffer) {
                return false;
            }

            // The sun's shadow maps, not cast yet: 1 x 1 depth textures that read as far; the glow, black.
            for (let i = 0; i < 4; i++) {
                const texture = device.createSampledDepthTexture(this.queue, 1, 1, NriFormat.D16_UNORM);
                if (!texture) {
                    return false;
                }
                this.noShadowTextures.push(texture);
                this.noShadowAttachments.push(texture.createDepthAttachmentView(NriFormat.D16_UNORM));
            }
            this.glowTexture = device.createSolidTexture(this.queue, 1, 0, NriTextureState.ShaderResource);
            if (!this.glowTexture) {
                return false;
            }

            this.wrapSampler = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.Repeat, 16);
            this.clampSampler = device.createSampler(NriFilter.Linear, NriAddressMode.ClampToEdge, 1);
            this.shadowSampler = device.createComparisonSampler(NriCompareOp.LessEqual);
            if (!this.wrapSampler || !this.clampSampler || !this.shadowSampler) {
                return false;
            }

            // Globals, one copy to a queued frame (the host writes the next while the GPU reads the last)
            this.constantStride = 512;
            this.constantBuffer = device.createHostBuffer(queuedFrameNum * this.constantStride, NriBufferUsage.ConstantBuffer);
            this.shadowBuffer = device.createHostBuffer(SHADOW_STRIDE, NriBufferUsage.ConstantBuffer);
            if (!this.constantBuffer || !this.shadowBuffer) {
                return false;
            }
            this.shadowBuffer.write(0, Ref(this.shadowConstants[0]), SHADOW_FLOATS * 4);
            return true;
        }

        // The layouts (golden_line.hlsl's registers: Donut's binding sets, as NRI sets) and pipelines.
        createPipelines(device: NriDevice, shaders: string): boolean {
            // Draws: set 0 the Globals (b0), the noise and slopes (t0, t1), the sky's light (t2), the
            // wrap sampler (s0); set 1, register space 1, the shadows (b0, t0-t3, s0); the ground's
            // offset as root constants (b1).
            const drawDesc = NriPipelineLayoutDesc.create();
            drawDesc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
            drawDesc.addRange(0, 0, 2, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
            drawDesc.addRange(0, 2, 1, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
            drawDesc.addRange(0, 0, 1, NriDescriptorType.Sampler, NriStage.AllGraphics, NriRangeFlags.None);
            drawDesc.addRange(1, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.Pixel, NriRangeFlags.None);
            drawDesc.addRange(1, 0, 4, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
            drawDesc.addRange(1, 0, 1, NriDescriptorType.Sampler, NriStage.Pixel, NriRangeFlags.None);
            drawDesc.setRegisterSpace(1, 1);
            drawDesc.addRootConstants(1, 16, NriStage.VertexPixel);
            this.drawLayout = device.createPipelineLayoutFromDesc(drawDesc);
            drawDesc.destroy();

            // The sky's light: the Globals (b0), the noise (t0), the harmonics (u0), the sampler (s0).
            const envDesc = NriPipelineLayoutDesc.create();
            envDesc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.Compute, NriRangeFlags.None);
            envDesc.addRange(0, 0, 1, NriDescriptorType.Texture, NriStage.Compute, NriRangeFlags.None);
            envDesc.addRange(0, 0, 1, NriDescriptorType.StorageStructuredBuffer, NriStage.Compute, NriRangeFlags.None);
            envDesc.addRange(0, 0, 1, NriDescriptorType.Sampler, NriStage.Compute, NriRangeFlags.None);
            this.envLayout = device.createPipelineLayoutFromDesc(envDesc);
            envDesc.destroy();

            // The tone mapping: the Globals (b0), the image and its glow (t0, t1), the glow's sampler (s1).
            const tonemapDesc = NriPipelineLayoutDesc.create();
            tonemapDesc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.Pixel, NriRangeFlags.None);
            tonemapDesc.addRange(0, 0, 2, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
            tonemapDesc.addRange(0, 1, 1, NriDescriptorType.Sampler, NriStage.Pixel, NriRangeFlags.None);
            this.tonemapLayout = device.createPipelineLayoutFromDesc(tonemapDesc);
            tonemapDesc.destroy();
            const drawLayout = this.drawLayout;
            const envLayout = this.envLayout;
            const tonemapLayout = this.tonemapLayout;
            if (!drawLayout || !envLayout || !tonemapLayout) {
                console.log("Cannot create the pipeline layouts");
                return false;
            }

            // The ground: an interleaved vertex, reversed depth (cleared to 0, drawn where greater).
            const terrain = NriPipelineDesc.create();
            let loaded = terrain.addShader(NriShaderStage.Vertex, `${shaders}terrain_vs.bin`, "terrain_vs") != 0;
            loaded = loaded && terrain.addShader(NriShaderStage.Pixel, `${shaders}terrain_ps.bin`, "terrain_ps") != 0;
            terrain.addVertexAttribute("POSITION", NriFormat.RGB32_SFLOAT, 0);
            terrain.addVertexAttribute("NORMAL", NriFormat.RGB32_SFLOAT, 12);
            terrain.addVertexAttribute("COLOR", NriFormat.RGB32_SFLOAT, 24);
            terrain.addVertexAttribute("WEIGHTS", NriFormat.RGBA32_SFLOAT, 36);
            terrain.addVertexAttribute("EXTRA", NriFormat.RGBA32_SFLOAT, 52);
            terrain.addVertexAttribute("FIELD", NriFormat.RG32_SFLOAT, 68);
            terrain.setColor(HDR_FORMAT, NriColorWrite.RGBA);
            terrain.setDepth(DEPTH_FORMAT, NriCompareOp.Greater, 1, 0);
            terrain.setCullMode(NriCullMode.None);
            this.terrainPipeline = loaded ? device.createPipelineFromDesc(drawLayout, terrain) : null;
            terrain.destroy();

            // The sky after the ground, only where nothing was drawn.
            const sky = NriPipelineDesc.create();
            loaded = sky.addShader(NriShaderStage.Vertex, `${shaders}sky_vs.bin`, "sky_vs") != 0;
            loaded = loaded && sky.addShader(NriShaderStage.Pixel, `${shaders}sky_ps.bin`, "sky_ps") != 0;
            sky.setColor(HDR_FORMAT, NriColorWrite.RGBA);
            sky.setDepth(DEPTH_FORMAT, NriCompareOp.GreaterEqual, 0, 0);
            sky.setCullMode(NriCullMode.None);
            this.skyPipeline = loaded ? device.createPipelineFromDesc(drawLayout, sky) : null;
            sky.destroy();

            this.envPipeline = device.createComputePipeline(envLayout, `${shaders}env_cs.bin`, "env_cs");

            const tonemap = NriPipelineDesc.create();
            loaded = tonemap.addShader(NriShaderStage.Vertex, `${shaders}tonemap_vs.bin`, "tonemap_vs") != 0;
            loaded = loaded && tonemap.addShader(NriShaderStage.Pixel, `${shaders}tonemap_ps.bin`, "tonemap_ps") != 0;
            tonemap.setColor(this.viewFormat, NriColorWrite.RGBA);
            tonemap.setCullMode(NriCullMode.None);
            this.tonemapPipeline = loaded ? device.createPipelineFromDesc(tonemapLayout, tonemap) : null;
            tonemap.destroy();

            if (!this.terrainPipeline || !this.skyPipeline || !this.envPipeline || !this.tonemapPipeline) {
                console.log("Cannot create the pipelines (are the golden_line shaders built?)");
                return false;
            }
            return true;
        }

        // The pool, and per queued frame: its Globals view and its three sets; the shadow set once.
        createQueuedFrames(device: NriDevice, queuedFrameNum: int): boolean {
            const drawLayout = this.drawLayout;
            const envLayout = this.envLayout;
            const tonemapLayout = this.tonemapLayout;
            const constantBuffer = this.constantBuffer;
            const shadowBuffer = this.shadowBuffer;
            const shBuffer = this.shBuffer;
            const noise = this.noiseTexture;
            const normal = this.normalTexture;
            const glow = this.glowTexture;
            const wrap = this.wrapSampler;
            const clamp = this.clampSampler;
            const shadowSampler = this.shadowSampler;
            if (!drawLayout || !envLayout || !tonemapLayout || !constantBuffer || !shadowBuffer || !shBuffer || !noise || !normal || !glow
                || !wrap || !clamp || !shadowSampler) {
                return false;
            }
            const q = queuedFrameNum;
            const pool = device.createDescriptorPoolWithBuffers(3 * q + 1, 3 * q + 2, 3 * q + 2, 5 * q + 5, 0, q, q, 0);
            this.descriptorPool = pool;
            if (!pool) {
                return false;
            }

            const noiseView = noise.createView(NriFormat.RGBA8_UNORM);
            const normalView = normal.createView(NriFormat.RGBA8_UNORM);
            const glowView = glow.createView(NriFormat.RGBA8_UNORM);
            const shView = shBuffer.createStructuredView(0);
            const shStorageView = shBuffer.createStructuredView(1);
            if (!shView || !shStorageView) {
                return false;
            }

            const shadowSet = pool.allocateDescriptorSet(drawLayout, 1, 0);
            this.shadowSet = shadowSet;
            const shadowView = shadowBuffer.createConstantView(0, SHADOW_STRIDE);
            if (!shadowSet || !shadowView) {
                return false;
            }
            shadowSet.updateDescriptor(0, 0, shadowView);
            this.descriptors.push(shadowView);
            for (let i = 0; i < 4; i++) {
                const view = this.noShadowTextures[i].createView(NriFormat.D16_UNORM);
                shadowSet.updateDescriptor(1, i, view);
                this.descriptors.push(view);
            }
            shadowSet.updateDescriptor(2, 0, shadowSampler);

            for (let i = 0; i < q; i++) {
                const globalsView = constantBuffer.createConstantView(i * this.constantStride, this.constantStride);
                const drawSet = pool.allocateDescriptorSet(drawLayout, 0, 0);
                const envSet = pool.allocateDescriptorSet(envLayout, 0, 0);
                const tonemapSet = pool.allocateDescriptorSet(tonemapLayout, 0, 0);
                if (!globalsView || !drawSet || !envSet || !tonemapSet) {
                    return false;
                }
                drawSet.updateDescriptor(0, 0, globalsView);
                drawSet.updateDescriptor(1, 0, noiseView);
                drawSet.updateDescriptor(1, 1, normalView);
                drawSet.updateDescriptor(2, 0, shView);
                drawSet.updateDescriptor(3, 0, wrap);
                envSet.updateDescriptor(0, 0, globalsView);
                envSet.updateDescriptor(1, 0, noiseView);
                envSet.updateDescriptor(2, 0, shStorageView);
                envSet.updateDescriptor(3, 0, wrap);
                tonemapSet.updateDescriptor(0, 0, globalsView);
                tonemapSet.updateDescriptor(1, 1, glowView);
                tonemapSet.updateDescriptor(2, 0, clamp);
                // (the queued frame owns its Globals view)
                this.queuedFrames.push(new QueuedFrame(globalsView, drawSet, envSet, tonemapSet));
            }
            // (the shared views owned by this.descriptors, once the sets are written)
            this.descriptors.push(noiseView, normalView, glowView, shView, shStorageView);
            return true;
        }

        // The frame-sized targets: the HDR image and the reversed depth; the tone mapping reads the image.
        createSizedTargets(device: NriDevice): boolean {
            const hdr = device.createRenderTargetTexture(this.queue, this.width, this.height, HDR_FORMAT);
            const depth = device.createDepthTexture(this.queue, this.width, this.height, DEPTH_FORMAT);
            this.hdr = hdr;
            this.depth = depth;
            if (!hdr || !depth) {
                return false;
            }
            this.hdrAttachment = hdr.createColorAttachmentView(HDR_FORMAT);
            this.hdrView = hdr.createView(HDR_FORMAT);
            this.depthAttachment = depth.createDepthAttachmentView(DEPTH_FORMAT);
            const view = this.hdrView;
            if (view) {
                for (const queuedFrame of this.queuedFrames) {
                    queuedFrame.tonemapSet.updateDescriptor(1, 0, view);
                }
            }
            return true;
        }

        destroySizedTargets() {
            destroyDescriptor(this.hdrAttachment);
            destroyDescriptor(this.hdrView);
            destroyDescriptor(this.depthAttachment);
            destroyTexture(this.hdr);
            destroyTexture(this.depth);
            this.hdrAttachment = null;
            this.hdrView = null;
            this.depthAttachment = null;
            this.hdr = null;
            this.depth = null;
        }

        // A fixed camera at the opening's place, the engine's side of the line (the Donut example's
        // opening take is the cameraman's, a later stage).
        placeCamera() {
            const track = this.world.track;
            const z = START_Z;
            this.cameraEye = [track.X(z) + 17.2, track.Y(z) + 3.15, z - 18.0];
            this.cameraTarget = [track.X(z + 40.0), track.Y(z + 40.0) + 2.0, z + 40.0];
            // The floating origin follows the ride in 1024 m steps.
            this.originZ = Math.floor(z / ORIGIN_STEP) * ORIGIN_STEP;
        }

        // All the chunks about the camera, at once (streaming follows the moving camera, a later stage).
        streamChunks(device: NriDevice) {
            const first: int = Math.floor((this.cameraEye[2] - BEHIND) / CHUNK_LEN);
            const last: int = Math.floor((this.cameraEye[2] + AHEAD) / CHUNK_LEN);
            for (let index = first; index <= last; index++) {
                this.buildChunk(device, index);
            }
        }

        buildChunk(device: NriDevice, index: int) {
            const mesh = this.world.buildChunk(index);
            const vertices: f32[] = [];
            for (let v = 0; v < mesh.vertexCount; v++) {
                for (let k = 0; k < 3; k++) {
                    vertices.push(mesh.position[v * 3 + k]);
                }
                for (let k = 0; k < 3; k++) {
                    vertices.push(mesh.normal[v * 3 + k]);
                }
                for (let k = 0; k < 3; k++) {
                    vertices.push(mesh.color[v * 3 + k]);
                }
                for (let k = 0; k < 4; k++) {
                    vertices.push(mesh.weights[v * 4 + k]);
                }
                for (let k = 0; k < 4; k++) {
                    vertices.push(mesh.extra[v * 4 + k]);
                }
                for (let k = 0; k < 2; k++) {
                    vertices.push(mesh.furrows[v * 2 + k]);
                }
            }
            const indices: int[] = [];
            for (const part of mesh.parts) {
                for (const i of part.indices) {
                    indices.push(i);
                }
            }
            const vertexBuffer = device.createUploadedBuffer(this.queue, Ref(vertices[0]), vertices.length * 4, NriBufferUsage.VertexBuffer);
            const indexBuffer = device.createUploadedBufferFromInts(this.queue, Ref(indices[0]), indices.length * 4, NriBufferUsage.IndexBuffer);
            if (vertexBuffer && indexBuffer) {
                this.chunks.push(new ChunkMesh(index, mesh.z0, vertexBuffer, indexBuffer, indices.length));
            }
        }

        private set4(offset: int, x: number, y: number, z: number, w: number) {
            const c = this.constants;
            c[offset] = <f32>x;
            c[offset + 1] = <f32>y;
            c[offset + 2] = <f32>z;
            c[offset + 3] = <f32>w;
        }

        private setColor(offset: int, color: int, scale: number, w: number) {
            const col = this.tod.colors;
            this.set4(offset, col[color * 3] * scale, col[color * 3 + 1] * scale, col[color * 3 + 2] * scale, w);
        }

        // The Globals (updateConstants of the Donut example, without the tunnel, the water's mirror, the
        // headlight and the eye's adaptation: daylight, the eye at rest).
        updateConstants() {
            const c = this.constants;
            const p = this.tod.numbers;
            const eye = this.cameraEye;
            const target = this.cameraTarget;
            const width = this.width;
            const height = this.height;
            const ex = eye[0];
            const ey = eye[1];
            const ez = eye[2] - this.originZ;
            const inside = 0.0;

            // A right-handed look-at, y up, the camera looking down -z in view space (three's).
            let fx = target[0] - eye[0];
            let fy = target[1] - eye[1];
            let fz = target[2] - eye[2];
            const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
            fx /= fl;
            fy /= fl;
            fz /= fl;
            const up = [0.0, 1.0, 0.0];
            let rx = fy * up[2] - fz * up[1];
            let ry = fz * up[0] - fx * up[2];
            let rz = fx * up[1] - fy * up[0];
            const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
            rx /= rl;
            ry /= rl;
            rz /= rl;
            const ux = ry * fz - rz * fy;
            const uy = rz * fx - rx * fz;
            const uz = rx * fy - ry * fx;
            const tanY = Math.tan(deg(FOV) / 2.0);
            const tanX = tanY * width / height;
            // Reversed depth: 1 at the near plane, 0 at the far.
            const a = Z_NEAR / (Z_FAR - Z_NEAR);
            const b = Z_NEAR * Z_FAR / (Z_FAR - Z_NEAR);
            const view: number[] = [
                rx, ry, rz, -(rx * ex + ry * ey + rz * ez),
                ux, uy, uz, -(ux * ex + uy * ey + uz * ez),
                -fx, -fy, -fz, fx * ex + fy * ey + fz * ez,
            ];
            for (let k = 0; k < 4; k++) {
                c[k] = <f32>(view[k] / tanX);
                c[4 + k] = <f32>(view[4 + k] / tanY);
                c[8 + k] = <f32>(view[8 + k] * a + (k == 3 ? b : 0.0));
                c[12 + k] = <f32>(-view[8 + k]);
            }
            this.set4(G_CAMERA_POS, ex, ey, ez, this.time);
            this.set4(G_CAMERA_RIGHT, rx * tanX, ry * tanX, rz * tanX, 0.0);
            this.set4(G_CAMERA_UP, ux * tanY, uy * tanY, uz * tanY, 0.0);
            this.set4(G_CAMERA_FORWARD, fx, fy, fz, (tanY * 2.0) / Math.max(1, height));

            const elevation = p[SUN_ELEVATION];
            const sunVisible = Math.max(0.0, Math.min(1.0, (elevation + 1.0) / 2.0));
            const el = deg(elevation);
            this.set4(G_SUN_DIR, Math.sin(SUN_AZIMUTH) * Math.cos(el), Math.sin(el), Math.cos(SUN_AZIMUTH) * Math.cos(el), Math.tan(el));
            const lightEl = deg(Math.max(elevation, 1.8));
            this.set4(G_LIGHT_DIR, Math.sin(SUN_AZIMUTH) * Math.cos(lightEl), Math.sin(lightEl), Math.cos(SUN_AZIMUTH) * Math.cos(lightEl), sunVisible);
            this.setColor(G_SUN_COLOR, C_SUN, 1.0, p[SUN_INTENSITY]);
            this.setColor(G_ZENITH, C_ZENITH, 1.0, 0.0);
            this.setColor(G_MID, C_MID, 1.0, 0.0);
            this.setColor(G_HORIZON_SUN, C_HORIZON_SUN, 1.12, 0.0);
            this.setColor(G_HORIZON_AWAY, C_HORIZON_AWAY, 1.0, 0.0);
            this.setColor(G_GLOW, C_GLOW, 1.0, p[GLOW]);
            this.setColor(G_FOG_SUN, C_FOG_SUN, 1.0, p[FOG_DENSITY]);
            this.setColor(G_FOG_AWAY, C_FOG_AWAY, 1.0, p[VALLEY_DENSITY]);
            // The valley mist lies about 33 m below the line at the ride's position.
            this.set4(G_VALLEY, this.world.track.Y(START_Z) - 33.0, 1.0 / 19.0, 1.0 - inside * 0.9, p[CLOUD_AMOUNT]);
            this.setColor(G_CLOUD_LIT, C_CLOUD_LIT, 1.0, p[STARS]);
            this.setColor(G_CLOUD_SHADE, C_CLOUD_SHADE, 1.0, p[GROUND_FILL]);
            this.set4(G_CLOUD_SHIFT, 0.0, 0.0, 0.0, 0.0);
            this.setColor(G_GROUND_BOUNCE, C_HEMI_GROUND, 0.8, 0.0);
            const bounce = p[SUN_INTENSITY] * 0.036 * sunVisible;
            this.setColor(G_BOUNCE, C_SUN, bounce, 0.55 * (1.0 - 0.7 * inside));
            this.setColor(G_HEMI_SKY, C_HEMI_SKY, p[HEMI_INTENSITY] * (1.0 - 0.8 * inside), 0.0);
            this.setColor(G_HEMI_GROUND, C_HEMI_GROUND, p[HEMI_INTENSITY] * (1.0 - 0.8 * inside), 0.0);
            // The far ridges' rings move with the camera, wrapped in double precision.
            for (let i = 0; i < 4; i++) {
                const x = (eye[0] * RIDGE_DRIFT[i]) / RIDGE_TILE[i] + RIDGE_AT[i * 2];
                const z = (eye[2] * RIDGE_DRIFT[i]) / RIDGE_TILE[i] + RIDGE_AT[i * 2 + 1];
                c[G_RIDGE_SHIFT + i * 2] = <f32>(x - Math.floor(x));
                c[G_RIDGE_SHIFT + i * 2 + 1] = <f32>(z - Math.floor(z));
            }
            this.set4(G_TONE, p[EXPOSURE], width, height, 0.0);
            this.set4(G_MIRROR, 0.0, 0.0, p[LAMPS], 0.0);
            // (no headlight yet: intensity 0, the beam's axis any unit vector)
            this.set4(G_HEAD_POS, 0.0, 0.0, 0.0, 0.0);
            this.set4(G_HEAD_DIR, 0.0, 0.0, 1.0, 0.0);
        }

        latencySleep(frameIndex: int) {
            this.frames.wait(frameIndex);
        }

        renderFrame(frameIndex: int) {
            const device = this.device;
            if (!device) {
                return;
            }
            if (this.swapChain.resized()) {
                device.waitIdle();
                this.swapChain.recreate();
                this.width = this.swapChain.width();
                this.height = this.swapChain.height();
                this.destroySizedTargets();
                this.createSizedTargets(device);
            }
            const index = this.swapChain.acquire(frameIndex);
            if (index >= 0) {
                this.record(frameIndex, index);
            }
            this.frames.signal(frameIndex);
        }

        record(frameIndex: int, index: int) {
            const queuedFrame = this.queuedFrames[frameIndex % this.queuedFrames.length];
            const constantBuffer = this.constantBuffer;
            const pool = this.descriptorPool;
            const hdr = this.hdr;
            const hdrAttachment = this.hdrAttachment;
            const depthAttachment = this.depthAttachment;
            const drawLayout = this.drawLayout;
            const envLayout = this.envLayout;
            const tonemapLayout = this.tonemapLayout;
            const terrainPipeline = this.terrainPipeline;
            const skyPipeline = this.skyPipeline;
            const envPipeline = this.envPipeline;
            const tonemapPipeline = this.tonemapPipeline;
            const shadowSet = this.shadowSet;
            const shBuffer = this.shBuffer;
            if (!constantBuffer || !pool || !hdr || !hdrAttachment || !depthAttachment || !drawLayout || !envLayout || !tonemapLayout
                || !terrainPipeline || !skyPipeline || !envPipeline || !tonemapPipeline || !shadowSet || !shBuffer) {
                return;
            }

            this.time = frameIndex / 60.0;
            this.updateConstants();
            constantBuffer.write((frameIndex % this.queuedFrames.length) * this.constantStride, Ref(this.constants[0]), GLOBALS_SIZE);

            const texture = this.swapChain.texture(index);
            const commandBuffer = this.frames.commandBuffer(frameIndex);
            commandBuffer.begin();
            commandBuffer.setDescriptorPool(pool);

            // The first frame: the fallback shadow maps cleared to the far plane (D3D12 wants depth textures
            // initialized before shaders read them)
            if (frameIndex == 0) {
                for (let i = 0; i < 4; i++) {
                    commandBuffer.textureBarrier(this.noShadowTextures[i], NriTextureState.ShaderResource, NriTextureState.DepthAttachment);
                    commandBuffer.beginRenderingDepthOnly(this.noShadowAttachments[i]);
                    commandBuffer.clearDepth(1.0);
                    commandBuffer.endRendering();
                    commandBuffer.textureBarrier(this.noShadowTextures[i], NriTextureState.DepthAttachment, NriTextureState.ShaderResource);
                }
            }

            // The sky's light, for the ground's environment term
            if (frameIndex > 0) {
                commandBuffer.bufferBarrier(shBuffer, NriBufferState.PixelShaderResource, NriBufferState.Storage);
            }
            commandBuffer.setComputePipelineLayout(envLayout);
            commandBuffer.setPipeline(envPipeline);
            commandBuffer.setComputeDescriptorSet(0, queuedFrame.envSet);
            commandBuffer.dispatch(1, 1, 1);
            commandBuffer.bufferBarrier(shBuffer, NriBufferState.Storage, NriBufferState.PixelShaderResource);

            // The ground, then the sky where nothing was drawn, into the HDR image
            commandBuffer.textureBarrier(hdr, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
            commandBuffer.beginRenderingWithDepth(hdrAttachment, depthAttachment);
            commandBuffer.clearColor(0.0, 0.0, 0.0, 0.0);
            // Reversed depth: cleared to 0, the far plane.
            commandBuffer.clearDepth(0.0);
            commandBuffer.setViewport(0.0, 0.0, this.width, this.height);
            commandBuffer.setScissor(0, 0, this.width, this.height);
            commandBuffer.setPipelineLayout(drawLayout);
            commandBuffer.setDescriptorSet(0, queuedFrame.drawSet);
            commandBuffer.setDescriptorSet(1, shadowSet);
            commandBuffer.setPipeline(terrainPipeline);
            const pc = this.pushConstants;
            for (const chunk of this.chunks) {
                pc[2] = <f32>(chunk.z0 - this.originZ);
                commandBuffer.setRootConstants(0, Ref(pc[0]), 16);
                commandBuffer.setVertexBuffer(0, chunk.vertexBuffer, 0, VERTEX_FLOATS * 4);
                commandBuffer.setIndexBuffer(chunk.indexBuffer, 0, NriIndexType.UInt32);
                commandBuffer.drawIndexed(chunk.indexCount, 1, 0, 0, 0);
            }
            commandBuffer.setPipeline(skyPipeline);
            pc[2] = <f32>0.0;
            commandBuffer.setRootConstants(0, Ref(pc[0]), 16);
            commandBuffer.draw(3, 1, 0, 0);
            commandBuffer.endRendering();
            commandBuffer.textureBarrier(hdr, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);

            // The tone mapping into the back buffer (its sRGB view)
            commandBuffer.textureBarrier(texture, NriTextureState.Undefined, NriTextureState.ColorAttachment);
            commandBuffer.beginRendering(this.swapChain.colorAttachment(index));
            commandBuffer.setViewport(0.0, 0.0, this.width, this.height);
            commandBuffer.setScissor(0, 0, this.width, this.height);
            commandBuffer.setPipelineLayout(tonemapLayout);
            commandBuffer.setDescriptorSet(0, queuedFrame.tonemapSet);
            commandBuffer.setPipeline(tonemapPipeline);
            commandBuffer.draw(3, 1, 0, 0);
            commandBuffer.endRendering();

            let presentFrom = NriTextureState.ColorAttachment;
            const readbackBuffer = this.readbackBuffer;
            if (readbackBuffer && frameIndex == TEST_FRAMES - 1) {
                commandBuffer.textureBarrier(texture, NriTextureState.ColorAttachment, NriTextureState.CopySource);
                commandBuffer.readbackTextureToBuffer(readbackBuffer, this.rowPitch, texture, this.width, this.height);
                presentFrom = NriTextureState.CopySource;
            }
            commandBuffer.textureBarrier(texture, presentFrom, NriTextureState.Present);
            commandBuffer.end();
            this.swapChain.submit(commandBuffer, index);
            this.swapChain.present(index);
        }

        readBack(): int[] {
            const device = this.device;
            const readbackBuffer = this.readbackBuffer;
            if (!device || !readbackBuffer) {
                return [];
            }
            device.waitIdle();
            const pixels: int[] = [];
            for (let i = 0; i < this.width * this.height; i++) {
                pixels.push(0);
            }
            if (readbackBuffer.readRGBA8(this.rowPitch, this.width, this.height, this.readbackFormat,
                Ref(pixels[0]), pixels.length) == 0) {
                return [];
            }
            return pixels;
        }

        destroy() {
            const device = this.device;
            if (device) {
                device.waitIdle();
                this.destroySizedTargets();
                for (const chunk of this.chunks) {
                    chunk.vertexBuffer.destroy();
                    chunk.indexBuffer.destroy();
                }
                for (const descriptor of this.descriptors) {
                    descriptor.destroy();
                }
                for (const queuedFrame of this.queuedFrames) {
                    queuedFrame.globalsView.destroy();
                }
                destroyDescriptor(this.wrapSampler);
                destroyDescriptor(this.clampSampler);
                destroyDescriptor(this.shadowSampler);
                const pool = this.descriptorPool;
                if (pool) {
                    pool.destroy();
                }
                for (const pipeline of [this.terrainPipeline, this.skyPipeline, this.envPipeline, this.tonemapPipeline]) {
                    if (pipeline) {
                        pipeline.destroy();
                    }
                }
                for (const layout of [this.drawLayout, this.envLayout, this.tonemapLayout]) {
                    if (layout) {
                        layout.destroy();
                    }
                }
                destroyBuffer(this.constantBuffer);
                destroyBuffer(this.shadowBuffer);
                destroyBuffer(this.shBuffer);
                destroyTexture(this.noiseTexture);
                destroyTexture(this.normalTexture);
                destroyTexture(this.glowTexture);
                for (const attachment of this.noShadowAttachments) {
                    attachment.destroy();
                }
                for (const texture of this.noShadowTextures) {
                    texture.destroy();
                }
                this.swapChain.destroy();
                destroyBuffer(this.readbackBuffer);
                this.frames.destroy();
                device.destroy();
            }
            this.sample.destroy();
        }
    }

    export function main(argc: int, argv: Ref<string>) {
        const sample = NriSample.create();
        sample.useResizableWindow();
        return new GoldenLine(sample).run(argc, argv);
    }
}

// tslang starts the program at a global main.
function main(argc: int, argv: Ref<string>) {
    return GoldenLineNri.main(argc, argv);
}
