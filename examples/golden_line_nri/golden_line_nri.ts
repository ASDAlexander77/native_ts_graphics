/// <reference path="../../core/nri/nri_interop.d.ts" />
import { NriFrameRing } from "../../core/nri_frame_ring";
import { NriSwapChain } from "../../core/nri_swap_chain";
import {
    Nri, NriBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc, NriPipelineLayout,
    NriPipelineLayoutDesc, NriQueue, NriSample, NriTexture, NriTextureLevels,
} from "../../core/nri";
import { NriTrees } from "./golden_line_nri_trees";
import { NriWater } from "./golden_line_nri_water";
import { NriGrass } from "./golden_line_nri_grass";
import { NriStructures } from "./golden_line_nri_structures";
import { NriTrain } from "./golden_line_nri_train";
import { NriSteam } from "./golden_line_nri_steam";
import { NriBloom } from "./golden_line_nri_bloom";
import { NriBirds } from "./golden_line_nri_birds";
import { NriMotes } from "./golden_line_nri_motes";
import { TRN_CAMERA_COACH } from "../golden_line/golden_line_traincore";
import { SteamLight } from "../golden_line/golden_line_steamcore";
import { ShadowFit, SH_CASCADES, SH_SIZE } from "../golden_line/golden_line_shadowfit";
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

    // The original's camera: 0.5 m to 14 km.
    const Z_NEAR = 0.5;
    const Z_FAR = 14000.0;

    // The train's speed (the Donut example's CRUISE, m/s): it rocks and rolls on the move.
    const TRAIN_SPEED = 18.0;
    // The hour the ride starts at (-time's default in the Donut example).
    const START_TIME = 0.1;

    // The Donut example's options this stage takes: -time <0..1> the hour; -eye <x> <y> <z> -target <x> <y> <z>
    // a still camera in world metres; -fov <degrees>; -base <z> the z the floating origin and the valley
    // mist follow (the eye's by default); -trainz <z> where the train stands; -clock <seconds> the clock held.
    @final
    class GoldenLineNriArgs {
        time = START_TIME;
        eye: number[] = [];
        target: number[] = [];
        fov = 40.0;
        base = -1.0;
        // -noshadows: no sun shadow cascades (the baked hill shadows stay)
        noShadows = false;
        // -trainz <z>: the z of the train's front buffer (by default -base's, else the start's)
        trainZ = -1.0;
        // -clock <seconds>: the clock held there (wind, water, the train's rocking), as the Donut example's
        clock = -1.0;

        // Registers the options with the sample (NRIFramework would reject them), then reads them.
        parse(sample: NriSample, argc: int, argv: Ref<string>) {
            sample.addExampleOptionWithValues("-time", 1);
            sample.addExampleOptionWithValues("-eye", 3);
            sample.addExampleOptionWithValues("-target", 3);
            sample.addExampleOptionWithValues("-fov", 1);
            sample.addExampleOptionWithValues("-base", 1);
            sample.addExampleOption("-noshadows");
            sample.addExampleOptionWithValues("-trainz", 1);
            sample.addExampleOptionWithValues("-clock", 1);
            for (let i = 1; i < argc; i++) {
                const arg = Nri.getArg(argc, argv, i);
                if (arg == "-time" && i + 1 < argc) {
                    this.time = parseFloat(Nri.getArg(argc, argv, i + 1));
                    i++;
                } else if (arg == "-eye" && i + 3 < argc) {
                    this.eye = [parseFloat(Nri.getArg(argc, argv, i + 1)), parseFloat(Nri.getArg(argc, argv, i + 2)),
                        parseFloat(Nri.getArg(argc, argv, i + 3))];
                    i += 3;
                } else if (arg == "-target" && i + 3 < argc) {
                    this.target = [parseFloat(Nri.getArg(argc, argv, i + 1)), parseFloat(Nri.getArg(argc, argv, i + 2)),
                        parseFloat(Nri.getArg(argc, argv, i + 3))];
                    i += 3;
                } else if (arg == "-fov" && i + 1 < argc) {
                    this.fov = parseFloat(Nri.getArg(argc, argv, i + 1));
                    i++;
                } else if (arg == "-base" && i + 1 < argc) {
                    this.base = parseFloat(Nri.getArg(argc, argv, i + 1));
                    i++;
                } else if (arg == "-noshadows") {
                    this.noShadows = true;
                } else if (arg == "-trainz" && i + 1 < argc) {
                    this.trainZ = parseFloat(Nri.getArg(argc, argv, i + 1));
                    i++;
                } else if (arg == "-clock" && i + 1 < argc) {
                    this.clock = parseFloat(Nri.getArg(argc, argv, i + 1));
                    i++;
                }
            }
        }
    }

    const HDR_FORMAT = NriFormat.RGBA16_SFLOAT;
    // The copies of the Globals a queued frame writes: the frame's own, the water's mirror's.
    // The copies of the Globals a queued frame writes: its own, the water's mirror's, and one seen from each
    // shadow cascade's camera.
    const COPIES = 6;
    const COPY_MAIN = 0;
    const COPY_MIRROR = 1;
    const COPY_SHADOW = 2;
    // The sun's shadow maps: forward depth (cleared to 1), as Donut's.
    const SHADOW_FORMAT = NriFormat.D32_SFLOAT;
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
    // castStart, castCount: the chunk's near strip, which casts into the sun's cascades (terrain-chunks.js).
    class ChunkMesh {
        constructor(public index: int, public z0: number, public vertexBuffer: NriBuffer, public indexBuffer: NriBuffer,
            public indexCount: int, public castStart: int, public castCount: int) {
        }
    }

    // What a queued frame owns: its Globals (copies in the constant buffer) and the sets that read them, its
    // shadow constants and the shadow set (set 1 of the draws).
    @final
    class QueuedFrame {
        // per cascade: the Globals seen from its camera, and the draw set reading them
        castGlobalsViews: NriDescriptor[] = [];
        castSets: NriDescriptorSet[] = [];

        constructor(public globalsView: NriDescriptor, public mirrorGlobalsView: NriDescriptor, public drawSet: NriDescriptorSet,
            public mirrorDrawSet: NriDescriptorSet, public envSet: NriDescriptorSet, public tonemapSet: NriDescriptorSet,
            public shadowView: NriDescriptor, public shadowSet: NriDescriptorSet) {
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
        // the shaders' path prefix: shaders/golden_line/<dxil|spirv>/golden_line_
        private shaders: string = "";
        private test: boolean = false;
        private readbackBuffer: NriBuffer | null = null;
        private rowPitch: int = 0;
        private readbackFormat: NriFormat = 0;

        // The world, the hour, the camera.
        private world: Shared<World> = new Shared(new World(SEED));
        private trees: NriTrees;
        private water: NriWater;
        private grass: NriGrass;
        private structures: NriStructures;
        private train: NriTrain;
        private steam: NriSteam;
        private steamLight = new SteamLight();
        private steamReady = false;
        private bloom = new NriBloom();
        private bloomReady = false;
        private birds: NriBirds;
        private motes = new NriMotes();
        private mirrorConstants: f32[] = [];
        private tod: TimeOfDay;
        private fov = 40.0;
        // the z the valley mist follows
        private rideZ = START_Z;
        private cameraEye: number[] = [0.0, 0.0, 0.0];
        private cameraTarget: number[] = [0.0, 0.0, 0.0];
        private originZ: number = 0.0;
        private time: number = 0.0;
        private constants: f32[] = [];
        private pushConstants: f32[] = [0.0, 0.0, 0.0, 0.0];
        // whether the mirror image was ever drawn (else cleared once: the water reads it)
        private mirrorCleared = false;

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
        private shBuffer: NriBuffer | null = null;
        private noiseTexture: NriTexture | null = null;
        private normalTexture: NriTexture | null = null;
        // the sun's four cascades (render/lighting.js): their depth maps, fitted to the view each frame
        private shadowTextures: NriTexture[] = [];
        private shadowAttachments: NriDescriptor[] = [];
        private shadowMapViews: NriDescriptor[] = [];
        private shadowFit: ShadowFit = new ShadowFit();
        private shadowsOn = true;
        // the Globals as cascade i's camera sees them
        private castConstants: f32[] = [];
        // the ground's casters (depth only, back faces: three's shadowSide)
        private terrainShadowPipeline: NriPipeline | null = null;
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
        private depthView: NriDescriptor | null = null;
        // The water's mirror image: half the frame's size (three's reflector, resolutionScale 0.5), its depth.
        private mirror: NriTexture | null = null;
        private mirrorDepth: NriTexture | null = null;
        private mirrorAttachment: NriDescriptor | null = null;
        private mirrorView: NriDescriptor | null = null;
        private mirrorDepthAttachment: NriDescriptor | null = null;
        private mirrorWidth: int = 1;
        private mirrorHeight: int = 1;

        constructor(private sample: NriSample, private args: GoldenLineNriArgs) {
            this.tod = new TimeOfDay(args.time);
            this.fov = args.fov;
            this.shadowsOn = !args.noShadows;
            for (let i = 0; i < G_FLOATS; i++) {
                this.constants.push(<f32>0.0);
            }
            this.trees = new NriTrees(this.world);
            this.water = new NriWater(this.world);
            this.grass = new NriGrass(this.world);
            this.structures = new NriStructures(this.world);
            this.train = new NriTrain(this.world);
            this.steam = new NriSteam(this.world);
            this.birds = new NriBirds(this.world);
            for (let i = 0; i < G_FLOATS; i++) {
                this.mirrorConstants.push(<f32>0.0);
            }
            for (let i = 0; i < G_FLOATS; i++) {
                this.castConstants.push(<f32>0.0);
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
                console.log(`Trees: ${this.trees.treeCount()}`);
                console.log(`Reeds: ${this.grass.reedCount()}`);
                console.log(this.water.describe());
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
            this.shaders = `shaders/golden_line/${folder}/golden_line_`;
            if (!this.createPipelines(device, this.shaders)) {
                return 0;
            }
            if (!this.createQueuedFrames(device, queuedFrameNum)) {
                return 0;
            }
            // The glow of what is brighter than daylight: its targets come with the frame's size.
            if (!this.bloom.init(device, this.shaders)) {
                return 0;
            }
            this.bloomReady = true;
            if (!this.createSizedTargets(device)) {
                return 0;
            }
            // The engine's steam: its own constants, over the finished frame, reading the scene's depth.
            const constantBuffer = this.constantBuffer;
            const depthView = this.depthView;
            if (!constantBuffer || !depthView || !this.steam.init(device, this.queue, this.shaders, constantBuffer, this.constantStride, COPIES,
                COPY_MAIN, queuedFrameNum, depthView, HDR_FORMAT)) {
                return 0;
            }
            this.steamReady = true;
            // The flocks in the sky, and the dust in the camera coach's sunbeams
            if (!this.birds.init(device, this.queue, this.shaders, constantBuffer, this.constantStride, COPIES, COPY_MAIN, queuedFrameNum,
                HDR_FORMAT, DEPTH_FORMAT)) {
                return 0;
            }
            if (!this.motes.init(device, this.queue, this.shaders, constantBuffer, this.constantStride, COPIES, COPY_MAIN, queuedFrameNum,
                HDR_FORMAT, DEPTH_FORMAT)) {
                return 0;
            }
            this.placeCamera();
            this.streamChunks();
            this.water.stream(0, this.cameraEye[2], NaN, false, true);
            // The reeds grow along the shallows of the water bodies streamed in.
            for (const src of this.water.takeFresh()) {
                this.grass.addWater(src);
            }
            for (const index of this.water.takeDropped()) {
                this.grass.dropWater(index);
            }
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

            // The sun's four shadow maps (cleared to the far plane before any frame reads them: -noshadows leaves
            // them so); the glow, black.
            for (let i = 0; i < SH_CASCADES; i++) {
                const texture = device.createSampledDepthTexture(this.queue, SH_SIZE, SH_SIZE, SHADOW_FORMAT);
                if (!texture) {
                    return false;
                }
                this.shadowAttachments.push(texture.createDepthAttachmentView(SHADOW_FORMAT));
                this.shadowMapViews.push(texture.createView(SHADOW_FORMAT));
                this.shadowTextures.push(texture);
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

            // Globals (COPIES of them) and the shadow constants, one set to a queued frame (the host writes the
            // next while the GPU reads the last)
            this.constantStride = 512;
            this.constantBuffer = device.createHostBuffer(queuedFrameNum * COPIES * this.constantStride, NriBufferUsage.ConstantBuffer);
            this.shadowBuffer = device.createHostBuffer(queuedFrameNum * SHADOW_STRIDE, NriBufferUsage.ConstantBuffer);
            if (!this.constantBuffer || !this.shadowBuffer) {
                return false;
            }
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

            // The ground's near strips into the sun's cascades: depth only, forward depth, back faces (three's
            // shadowSide: Donut culls the front faces, counter-clockwise), not clipped at near and far.
            const terrainShadow = NriPipelineDesc.create();
            loaded = terrainShadow.addShader(NriShaderStage.Vertex, `${shaders}terrain_vs.bin`, "terrain_vs") != 0;
            terrainShadow.addVertexAttribute("POSITION", NriFormat.RGB32_SFLOAT, 0);
            terrainShadow.addVertexAttribute("NORMAL", NriFormat.RGB32_SFLOAT, 12);
            terrainShadow.addVertexAttribute("COLOR", NriFormat.RGB32_SFLOAT, 24);
            terrainShadow.addVertexAttribute("WEIGHTS", NriFormat.RGBA32_SFLOAT, 36);
            terrainShadow.addVertexAttribute("EXTRA", NriFormat.RGBA32_SFLOAT, 52);
            terrainShadow.addVertexAttribute("FIELD", NriFormat.RG32_SFLOAT, 68);
            terrainShadow.setDepth(SHADOW_FORMAT, NriCompareOp.Less, 1, 0);
            terrainShadow.setDepthClip(0);
            terrainShadow.setCullMode(NriCullMode.Front);
            terrainShadow.setFrontCounterClockwise(1);
            this.terrainShadowPipeline = loaded ? device.createPipelineFromDesc(drawLayout, terrainShadow) : null;
            terrainShadow.destroy();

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

            if (!this.terrainPipeline || !this.terrainShadowPipeline || !this.skyPipeline || !this.envPipeline || !this.tonemapPipeline) {
                console.log("Cannot create the pipelines (are the golden_line shaders built?)");
                return false;
            }
            return true;
        }

        // The pool, and per queued frame: its Globals views, its shadow constants view and their sets.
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
            // per frame: the draw, mirror, env, tonemap, shadow and four cascade sets
            const pool = device.createDescriptorPoolWithBuffers(9 * q, 9 * q, 9 * q, 19 * q, 0, 6 * q, q, 0);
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

            // (the frames' shadow constants views, for the modules' shadow sets)
            const shadowViews: NriDescriptor[] = [];
            for (let i = 0; i < q; i++) {
                const globalsView = constantBuffer.createConstantView((i * COPIES + COPY_MAIN) * this.constantStride, this.constantStride);
                const mirrorGlobalsView = constantBuffer.createConstantView((i * COPIES + COPY_MIRROR) * this.constantStride,
                    this.constantStride);
                const drawSet = pool.allocateDescriptorSet(drawLayout, 0, 0);
                const mirrorDrawSet = pool.allocateDescriptorSet(drawLayout, 0, 0);
                const envSet = pool.allocateDescriptorSet(envLayout, 0, 0);
                const tonemapSet = pool.allocateDescriptorSet(tonemapLayout, 0, 0);
                const shadowView = shadowBuffer.createConstantView(i * SHADOW_STRIDE, SHADOW_STRIDE);
                const shadowSet = pool.allocateDescriptorSet(drawLayout, 1, 0);
                if (!globalsView || !mirrorGlobalsView || !drawSet || !mirrorDrawSet || !envSet || !tonemapSet || !shadowView || !shadowSet) {
                    return false;
                }
                shadowSet.updateDescriptor(0, 0, shadowView);
                for (let k = 0; k < SH_CASCADES; k++) {
                    shadowSet.updateDescriptor(1, k, this.shadowMapViews[k]);
                }
                shadowSet.updateDescriptor(2, 0, shadowSampler);
                drawSet.updateDescriptor(0, 0, globalsView);
                mirrorDrawSet.updateDescriptor(0, 0, mirrorGlobalsView);
                drawSet.updateDescriptor(1, 0, noiseView);
                drawSet.updateDescriptor(1, 1, normalView);
                drawSet.updateDescriptor(2, 0, shView);
                drawSet.updateDescriptor(3, 0, wrap);
                mirrorDrawSet.updateDescriptor(1, 0, noiseView);
                mirrorDrawSet.updateDescriptor(1, 1, normalView);
                mirrorDrawSet.updateDescriptor(2, 0, shView);
                mirrorDrawSet.updateDescriptor(3, 0, wrap);
                envSet.updateDescriptor(0, 0, globalsView);
                envSet.updateDescriptor(1, 0, noiseView);
                envSet.updateDescriptor(2, 0, shStorageView);
                envSet.updateDescriptor(3, 0, wrap);
                tonemapSet.updateDescriptor(0, 0, globalsView);
                tonemapSet.updateDescriptor(1, 1, glowView);
                tonemapSet.updateDescriptor(2, 0, clamp);
                // (the queued frame owns its views)
                const queuedFrame = new QueuedFrame(globalsView, mirrorGlobalsView, drawSet, mirrorDrawSet, envSet, tonemapSet, shadowView,
                    shadowSet);
                for (let k = 0; k < SH_CASCADES; k++) {
                    const castGlobalsView = constantBuffer.createConstantView((i * COPIES + COPY_SHADOW + k) * this.constantStride,
                        this.constantStride);
                    const castSet = pool.allocateDescriptorSet(drawLayout, 0, 0);
                    if (!castGlobalsView || !castSet) {
                        return false;
                    }
                    castSet.updateDescriptor(0, 0, castGlobalsView);
                    castSet.updateDescriptor(1, 0, noiseView);
                    castSet.updateDescriptor(1, 1, normalView);
                    castSet.updateDescriptor(2, 0, shView);
                    castSet.updateDescriptor(3, 0, wrap);
                    queuedFrame.castGlobalsViews.push(castGlobalsView);
                    queuedFrame.castSets.push(castSet);
                }
                this.queuedFrames.push(queuedFrame);
            }
            for (const queuedFrame of this.queuedFrames) {
                shadowViews.push(new NriDescriptor(queuedFrame.shadowView.handle));
            }
            // The trees read the same Globals, noise, slopes, harmonics and shadows.
            if (!this.trees.init(device, this.queue, this.shaders, constantBuffer, this.constantStride, COPIES, q, noiseView, normalView,
                shView, shadowViews, this.shadowMapViews, shadowSampler, HDR_FORMAT, DEPTH_FORMAT, SHADOW_FORMAT)) {
                return false;
            }
            // The water: the frames' own Globals, the noise.
            if (!this.water.init(device, this.queue, this.shaders, constantBuffer, this.constantStride, COPIES, q, noiseView,
                HDR_FORMAT, DEPTH_FORMAT)) {
                return false;
            }
            // The grass, wheat, flowers and reeds: the same as the trees.
            if (!this.grass.init(device, this.queue, this.shaders, constantBuffer, this.constantStride, COPIES, q, noiseView, normalView,
                shView, shadowViews, this.shadowMapViews, shadowSampler, HDR_FORMAT, DEPTH_FORMAT)) {
                return false;
            }
            // The track, the lineside, the bridges, the tunnels and the towns: the same again.
            if (!this.structures.init(device, this.queue, this.shaders, constantBuffer, this.constantStride, COPIES, q, noiseView,
                normalView, shView, shadowViews, this.shadowMapViews, shadowSampler, HDR_FORMAT, DEPTH_FORMAT, SHADOW_FORMAT,
                "media/golden_line/")) {
                return false;
            }
            // The train: the same again, without the slopes.
            if (!this.train.init(device, this.queue, this.shaders, constantBuffer, this.constantStride, COPIES, q, noiseView, shView,
                shadowViews, this.shadowMapViews, shadowSampler, HDR_FORMAT, DEPTH_FORMAT, SHADOW_FORMAT, "media/golden_line/")) {
                return false;
            }
            // (the shared views owned by this.descriptors, once the sets are written)
            this.descriptors.push(noiseView, normalView, glowView, shView, shStorageView);
            return true;
        }

        // The frame-sized targets: the HDR image and the reversed depth; the tone mapping reads the image.
        createSizedTargets(device: NriDevice): boolean {
            const hdr = device.createRenderTargetTexture(this.queue, this.width, this.height, HDR_FORMAT);
            // (read by the steam, which softens against it: in ShaderResource outside the passes that render into it)
            const depth = device.createSampledDepthTexture(this.queue, this.width, this.height, DEPTH_FORMAT);
            this.hdr = hdr;
            this.depth = depth;
            if (!hdr || !depth) {
                return false;
            }
            this.hdrAttachment = hdr.createColorAttachmentView(HDR_FORMAT);
            this.hdrView = hdr.createView(HDR_FORMAT);
            this.depthAttachment = depth.createDepthAttachmentView(DEPTH_FORMAT);
            this.depthView = depth.createView(DEPTH_FORMAT);
            const depthView = this.depthView;
            if (this.steamReady && depthView) {
                this.steam.setDepth(depthView);
            }
            const view = this.hdrView;
            if (view) {
                for (const queuedFrame of this.queuedFrames) {
                    queuedFrame.tonemapSet.updateDescriptor(1, 0, view);
                }
                if (this.bloomReady) {
                    if (!this.bloom.createTargets(device, this.queue, view, this.width, this.height)) {
                        return false;
                    }
                    for (const queuedFrame of this.queuedFrames) {
                        this.bloom.bindGlow(queuedFrame.tonemapSet, 1, 1);
                    }
                }
            }
            this.mirrorWidth = Math.max(1, this.width >> 1);
            this.mirrorHeight = Math.max(1, this.height >> 1);
            const mirror = device.createRenderTargetTexture(this.queue, this.mirrorWidth, this.mirrorHeight, HDR_FORMAT);
            const mirrorDepth = device.createDepthTexture(this.queue, this.mirrorWidth, this.mirrorHeight, DEPTH_FORMAT);
            this.mirror = mirror;
            this.mirrorDepth = mirrorDepth;
            if (!mirror || !mirrorDepth) {
                return false;
            }
            this.mirrorAttachment = mirror.createColorAttachmentView(HDR_FORMAT);
            this.mirrorView = mirror.createView(HDR_FORMAT);
            this.mirrorDepthAttachment = mirrorDepth.createDepthAttachmentView(DEPTH_FORMAT);
            const mirrorView = this.mirrorView;
            if (mirrorView) {
                this.water.setMirror(mirrorView);
            }
            this.mirrorCleared = false;
            return true;
        }

        destroySizedTargets() {
            this.bloom.releaseTargets();
            destroyDescriptor(this.hdrAttachment);
            destroyDescriptor(this.hdrView);
            destroyDescriptor(this.depthAttachment);
            destroyDescriptor(this.depthView);
            destroyTexture(this.hdr);
            destroyTexture(this.depth);
            destroyDescriptor(this.mirrorAttachment);
            destroyDescriptor(this.mirrorView);
            destroyDescriptor(this.mirrorDepthAttachment);
            destroyTexture(this.mirror);
            destroyTexture(this.mirrorDepth);
            this.mirrorAttachment = null;
            this.mirrorView = null;
            this.mirrorDepthAttachment = null;
            this.mirror = null;
            this.mirrorDepth = null;
            this.hdrAttachment = null;
            this.hdrView = null;
            this.depthAttachment = null;
            this.depthView = null;
            this.hdr = null;
            this.depth = null;
        }

        // A fixed camera at the opening's place, the engine's side of the line (the Donut example's
        // opening take is the cameraman's, a later stage).
        placeCamera() {
            const track = this.world.value.track;
            const z = START_Z;
            const args = this.args;
            if (args.eye.length == 3 && args.target.length == 3) {
                this.cameraEye = [args.eye[0], args.eye[1], args.eye[2]];
                this.cameraTarget = [args.target[0], args.target[1], args.target[2]];
            } else {
                this.cameraEye = [track.X(z) + 17.2, track.Y(z) + 3.15, z - 18.0];
                this.cameraTarget = [track.X(z + 40.0), track.Y(z + 40.0) + 2.0, z + 40.0];
            }
            // The floating origin follows the ride in 1024 m steps.
            this.rideZ = args.base >= 0.0 ? args.base : this.cameraEye[2];
            this.originZ = Math.floor(this.rideZ / ORIGIN_STEP) * ORIGIN_STEP;
        }

        // The frame's step in seconds: none while -clock holds the clock (the Donut example's still).
        frameDt(): number {
            return this.args.clock >= 0.0 ? 0.0 : 1.0 / 60.0;
        }

        // The engine's steam for this frame (the Donut example's updateSteam): the camera, the hour's light,
        // the engine; on the first frame the plume is built as if the engine had been running all along.
        updateSteam(commandBuffer: NriCommandBuffer, slot: int, cut: boolean) {
            const steam = this.steam;
            const f = steam.frame;
            const eye = this.cameraEye;
            const target = this.cameraTarget;
            let fx = target[0] - eye[0];
            let fy = target[1] - eye[1];
            let fz = target[2] - eye[2];
            const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
            fx /= fl;
            fy /= fl;
            fz /= fl;
            // (up is +y: the still camera has no roll)
            let rx = -fz;
            let ry = 0.0;
            let rz = fx;
            const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
            rx /= rl;
            ry /= rl;
            rz /= rl;
            f.rightX = rx;
            f.rightY = ry;
            f.rightZ = rz;
            f.upX = ry * fz - rz * fy;
            f.upY = rz * fx - rx * fz;
            f.upZ = rx * fy - ry * fx;
            f.forwardX = fx;
            f.forwardY = fy;
            f.forwardZ = fz;
            f.camX = eye[0];
            f.camY = eye[1];
            f.camZ = eye[2];
            steam.tanY = Math.tan(deg(this.fov) / 2.0);
            steam.tanX = steam.tanY * this.width / this.height;
            steam.setDepthRange(Z_NEAR / (Z_FAR - Z_NEAR), Z_NEAR * Z_FAR / (Z_FAR - Z_NEAR));
            f.time = this.time;
            f.dt = this.frameDt();
            f.sFront = this.trainFront();
            f.speed = TRAIN_SPEED;
            f.interior = false;
            // (a still camera: the Donut example's inspect view, or the opening's place)
            f.aerialShot = true;
            f.tunnelFactor = this.structures.tunnelFactor(eye[0], eye[1], eye[2]);
            f.originZ = this.originZ;
            // the engine: where it is and which way a tunnel mouth ahead of it lies
            const at = this.train.vehiclePoint(0, 0.0, 0.0, 0.0);
            const ahead = this.train.vehiclePoint(0, 0.0, 0.0, 1.0);
            const ax = ahead[0] - at[0];
            const ay = ahead[1] - at[1];
            const az = ahead[2] - at[2];
            const al = Math.sqrt(ax * ax + ay * ay + az * az);
            steam.ahead = [ax / al, ay / al, az / al];
            steam.engineZ = at[2];
            if (cut) {
                f.cut++;
                steam.jump();
            }
            // the hour's light on the steam (timeofday.js's params)
            const l = this.steamLight;
            const p = this.tod.numbers;
            const col = this.tod.colors;
            l.t = this.tod.t;
            l.sunElevation = p[SUN_ELEVATION];
            l.sunIntensity = p[SUN_INTENSITY];
            l.glow = p[GLOW];
            l.lamps = p[LAMPS];
            for (let k = 0; k < 3; k++) {
                l.sunColor[k] = col[C_SUN * 3 + k];
                l.skyZenith[k] = col[C_ZENITH * 3 + k];
                l.skyMid[k] = col[C_MID * 3 + k];
                l.skyHorizonSun[k] = col[C_HORIZON_SUN * 3 + k];
                l.skyHorizonAway[k] = col[C_HORIZON_AWAY * 3 + k];
                l.skyGlow[k] = col[C_GLOW * 3 + k];
                l.hemiGround[k] = col[C_HEMI_GROUND * 3 + k];
                l.fogSun[k] = col[C_FOG_SUN * 3 + k];
            }
            const c = this.constants;
            l.lightX = c[G_LIGHT_DIR];
            l.lightY = c[G_LIGHT_DIR + 1];
            l.lightZ = c[G_LIGHT_DIR + 2];
            l.dazzle = 0.0;
            steam.update(commandBuffer, slot, l, this.width, this.height);
        }

        // The flocks for this frame (the Donut example's updateBirds), seen from the steam's camera; scattered into
        // view after a cut.
        updateBirds(slot: int, cut: boolean) {
            const f = this.steam.frame;
            const v = this.birds.view;
            v.camX = f.camX;
            v.camY = f.camY;
            v.camZ = f.camZ;
            v.rightX = f.rightX;
            v.rightY = f.rightY;
            v.rightZ = f.rightZ;
            v.upX = f.upX;
            v.upY = f.upY;
            v.upZ = f.upZ;
            v.forwardX = f.forwardX;
            v.forwardY = f.forwardY;
            v.forwardZ = f.forwardZ;
            v.tanY = this.steam.tanY;
            v.aspect = this.width / this.height;
            v.height = this.height;
            v.originZ = this.originZ;
            v.dt = this.frameDt();
            v.t = this.tod.t;
            for (let k = 0; k < 3; k++) {
                v.skyMid[k] = this.tod.colors[C_MID * 3 + k];
            }
            // the train: each vehicle's centre on the rails, which way it faces, its length
            const train = this.train;
            const vehicles: number[] = [];
            for (let k = 0; k < train.vehicleCount(); k++) {
                const at = train.vehiclePoint(k, 0.0, 0.0, 0.0);
                const forward = train.vehicleForward(k);
                vehicles.push(at[0]);
                vehicles.push(at[1]);
                vehicles.push(at[2]);
                vehicles.push(forward[0]);
                vehicles.push(forward[1]);
                vehicles.push(forward[2]);
                vehicles.push(train.vehicleLength(k));
            }
            v.vehicles = vehicles;
            if (cut) {
                this.birds.scatter();
            }
            this.birds.update(slot);
        }

        // The dust in the camera coach's sunbeams (the Donut example's updateMotes): the coach as the train placed
        // it this frame.
        updateMotes(slot: int) {
            const f = this.steam.frame;
            const v = this.motes.view;
            v.interior = f.interior;
            v.tunnelFactor = f.tunnelFactor;
            v.originZ = this.originZ;
            v.camX = f.camX;
            v.camY = f.camY;
            v.camZ = f.camZ;
            v.forwardX = f.forwardX;
            v.forwardY = f.forwardY;
            v.forwardZ = f.forwardZ;
            v.tanY = this.steam.tanY;
            v.height = this.height;
            v.coach = this.train.vehicleMatrix(TRN_CAMERA_COACH);
            const c = this.constants;
            v.lightX = c[G_LIGHT_DIR];
            v.lightY = c[G_LIGHT_DIR + 1];
            v.lightZ = c[G_LIGHT_DIR + 2];
            const p = this.tod.numbers;
            v.t = this.tod.t;
            v.sunElevation = p[SUN_ELEVATION];
            v.sunIntensity = p[SUN_INTENSITY];
            for (let k = 0; k < 3; k++) {
                v.sunColor[k] = this.tod.colors[C_SUN * 3 + k];
            }
            this.motes.light(slot);
        }

        // Where the train's front buffer stands, as an arc length (the Donut example's trainFront for a still
        // camera: -trainZ, else -base, else the start).
        trainFront(): number {
            const track = this.world.value.track;
            const args = this.args;
            if (args.trainZ >= 0.0) {
                return track.sOfZ(args.trainZ);
            }
            return track.sOfZ(args.base >= 0.0 ? args.base : START_Z);
        }

        // All the chunks about the camera, at once (streaming follows the moving camera, a later stage).
        streamChunks() {
            const first: int = Math.floor((this.cameraEye[2] - BEHIND) / CHUNK_LEN);
            const last: int = Math.floor((this.cameraEye[2] + AHEAD) / CHUNK_LEN);
            for (let index = first; index <= last; index++) {
                this.buildChunk(index);
            }
        }

        buildChunk(index: int) {
            const device = this.device;
            if (!device) {
                return;
            }
            // (shared with the grass, which builds its ground strip from it)
            const shared = new Shared(this.world.value.buildChunk(index));
            const mesh = shared.value;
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
            // (parts[0] the far part, parts[1] the near strip that casts: terrain-chunks.js)
            const castStart = mesh.parts[0].indices.length;
            const castCount = mesh.parts.length > 1 ? mesh.parts[1].indices.length : 0;
            const indices: int[] = [];
            for (const part of mesh.parts) {
                for (const i of part.indices) {
                    indices.push(i);
                }
            }
            const vertexBuffer = device.createUploadedBuffer(this.queue, Ref(vertices[0]), vertices.length * 4, NriBufferUsage.VertexBuffer);
            const indexBuffer = device.createUploadedBufferFromInts(this.queue, Ref(indices[0]), indices.length * 4, NriBufferUsage.IndexBuffer);
            if (vertexBuffer && indexBuffer) {
                this.chunks.push(new ChunkMesh(index, mesh.z0, vertexBuffer, indexBuffer, indices.length, castStart, castCount));
            }
            this.trees.addChunk(index, mesh);
            this.grass.addChunk(index, shared);
            this.structures.addChunk(index, shared, this.trees.farmSite());
            this.train.addChunk(index, shared);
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
            const inside = this.structures.tunnelFactor(eye[0], eye[1], eye[2]);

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
            const tanY = Math.tan(deg(this.fov) / 2.0);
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
            this.set4(G_VALLEY, this.world.value.track.Y(this.rideZ) - 33.0, 1.0 / 19.0, 1.0 - inside * 0.9, p[CLOUD_AMOUNT]);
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
            this.water.update(this.time, 1.0 / tanX, 1.0 / tanY, width, height);
        }

        // The Globals for the water's mirror image: the frame's, reflected across y = level, the valley mist's
        // floor dropped by mistDrop (the Donut example's updateMirrorConstants).
        updateMirrorConstants(level: number, mistDrop: number) {
            const c = this.constants;
            const m = this.mirrorConstants;
            for (let i = 0; i < G_FLOATS; i++) {
                m[i] = c[i];
            }
            // worldToClip * reflection across y = level, by rows.
            for (let r = 0; r < 4; r++) {
                const y: number = c[r * 4 + 1];
                const w: number = c[r * 4 + 3];
                m[r * 4 + 1] = <f32>(-y);
                m[r * 4 + 3] = <f32>(w + 2.0 * level * y);
            }
            const camY: number = c[G_CAMERA_POS + 1];
            m[G_CAMERA_POS + 1] = <f32>(2.0 * level - camY);
            const rightY: number = c[G_CAMERA_RIGHT + 1];
            const upY: number = c[G_CAMERA_UP + 1];
            const forwardY: number = c[G_CAMERA_FORWARD + 1];
            const valley: number = c[G_VALLEY];
            m[G_CAMERA_RIGHT + 1] = <f32>(-rightY);
            m[G_CAMERA_UP + 1] = <f32>(-upY);
            m[G_CAMERA_FORWARD + 1] = <f32>(-forwardY);
            m[G_VALLEY] = <f32>(valley - mistDrop);
            m[G_MIRROR] = <f32>level;
            m[G_MIRROR + 1] = <f32>1.0;
        }

        // The sun's cascades fitted to the frame's view (render/lighting.js): the camera's axes as
        // updateConstants makes them, the key light's direction.
        updateShadows() {
            const c = this.constants;
            const tanX = Math.tan(deg(this.fov) / 2.0) * this.width / this.height;
            const tanY = Math.tan(deg(this.fov) / 2.0);
            const eye: number[] = [c[G_CAMERA_POS], c[G_CAMERA_POS + 1], c[G_CAMERA_POS + 2]];
            const forward: number[] = [c[G_CAMERA_FORWARD], c[G_CAMERA_FORWARD + 1], c[G_CAMERA_FORWARD + 2]];
            const right: number[] = [c[G_CAMERA_RIGHT] / tanX, c[G_CAMERA_RIGHT + 1] / tanX, c[G_CAMERA_RIGHT + 2] / tanX];
            const up: number[] = [c[G_CAMERA_UP] / tanY, c[G_CAMERA_UP + 1] / tanY, c[G_CAMERA_UP + 2] / tanY];
            const light: number[] = [c[G_LIGHT_DIR], c[G_LIGHT_DIR + 1], c[G_LIGHT_DIR + 2]];
            const fit = this.shadowFit;
            fit.fit(eye, forward, right, up, this.fov, this.width / this.height, Z_NEAR, Z_FAR, light);
            fit.constants[88] = <f32>(this.shadowsOn ? 1.0 : 0.0);
        }

        // The Globals for drawing into cascade i: the frame's, seen by the cascade's camera.
        setCastConstants(i: int) {
            const c = this.castConstants;
            for (let k = 0; k < G_FLOATS; k++) {
                c[k] = this.constants[k];
            }
            for (let k = 0; k < 16; k++) {
                c[k] = <f32>this.shadowFit.clip[i * 16 + k];
            }
            for (let k = 0; k < 3; k++) {
                c[G_CAMERA_POS + k] = <f32>this.shadowFit.position[i * 3 + k];
            }
        }

        // Cascade i's depth map: what casts into it (render/lighting.js's casters, each by its own rules), the
        // ground's near strips and the trees' caster lists (outside a rendering pass, after the trees' cull).
        drawShadowCasters(commandBuffer: NriCommandBuffer, queuedFrame: QueuedFrame, slot: int, i: int) {
            const pool = this.descriptorPool;
            const drawLayout = this.drawLayout;
            const terrainShadow = this.terrainShadowPipeline;
            if (!pool || !drawLayout || !terrainShadow) {
                return;
            }
            const texture = this.shadowTextures[i];
            commandBuffer.textureBarrier(texture, NriTextureState.ShaderResource, NriTextureState.DepthAttachment);
            commandBuffer.beginRenderingDepthOnly(this.shadowAttachments[i]);
            commandBuffer.clearDepth(1.0);
            commandBuffer.setViewport(0.0, 0.0, SH_SIZE, SH_SIZE);
            commandBuffer.setScissor(0, 0, SH_SIZE, SH_SIZE);
            // the ground: each chunk's near strip (not set 1: the casters read no shadows)
            commandBuffer.setDescriptorPool(pool);
            commandBuffer.setPipelineLayout(drawLayout);
            commandBuffer.setDescriptorSet(0, queuedFrame.castSets[i]);
            commandBuffer.setPipeline(terrainShadow);
            const pc = this.pushConstants;
            for (const chunk of this.chunks) {
                if (chunk.castCount == 0) {
                    continue;
                }
                pc[2] = <f32>(chunk.z0 - this.originZ);
                commandBuffer.setRootConstants(0, Ref(pc[0]), 16);
                commandBuffer.setVertexBuffer(0, chunk.vertexBuffer, 0, VERTEX_FLOATS * 4);
                commandBuffer.setIndexBuffer(chunk.indexBuffer, 0, NriIndexType.UInt32);
                commandBuffer.drawIndexed(chunk.castCount, 1, chunk.castStart, 0, 0);
            }
            this.structures.drawShadows(commandBuffer, slot, COPY_SHADOW + i, this.originZ);
            this.trees.drawShadows(commandBuffer, slot, COPY_SHADOW + i, i);
            this.train.drawShadows(commandBuffer, slot, COPY_SHADOW + i);
            commandBuffer.endRendering();
            commandBuffer.textureBarrier(texture, NriTextureState.DepthAttachment, NriTextureState.ShaderResource);
        }

        // The ground, the trees (the near ones unless `near` is false) and the sky, inside a rendering pass
        // of the HDR formats, with the frame's Globals copy `copy`.
        drawWorld(commandBuffer: NriCommandBuffer, queuedFrame: QueuedFrame, slot: int, copy: int, near: boolean) {
            const pool = this.descriptorPool;
            const drawLayout = this.drawLayout;
            const terrainPipeline = this.terrainPipeline;
            const skyPipeline = this.skyPipeline;
            const shadowSet = queuedFrame.shadowSet;
            if (!pool || !drawLayout || !terrainPipeline || !skyPipeline) {
                return;
            }
            const drawSet = copy == COPY_MIRROR ? queuedFrame.mirrorDrawSet : queuedFrame.drawSet;
            commandBuffer.setDescriptorPool(pool);
            commandBuffer.setPipelineLayout(drawLayout);
            commandBuffer.setDescriptorSet(0, drawSet);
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
            // the track, sleepers and everything beside the line
            this.structures.draw(commandBuffer, slot, copy, copy == COPY_MIRROR, this.originZ);
            this.trees.draw(commandBuffer, slot, copy, near);
            // (never in the water's mirror)
            if (copy == COPY_MAIN) {
                this.grass.draw(commandBuffer, slot);
            }
            // the train, then the shade it gathers on the ballast
            this.train.draw(commandBuffer, slot, copy, copy == COPY_MIRROR);
            commandBuffer.setDescriptorPool(pool);
            commandBuffer.setPipelineLayout(drawLayout);
            commandBuffer.setDescriptorSet(0, drawSet);
            commandBuffer.setDescriptorSet(1, shadowSet);
            commandBuffer.setPipeline(skyPipeline);
            pc[2] = <f32>0.0;
            commandBuffer.setRootConstants(0, Ref(pc[0]), 16);
            commandBuffer.draw(3, 1, 0, 0);
            // The telegraph wires, blended by their coverage over the sky.
            this.structures.drawWires(commandBuffer, slot, copy, this.originZ);
            // The pools of lamp light in the towns after dark (additive; never in the mirror).
            if (copy == COPY_MAIN) {
                this.structures.drawGlow(commandBuffer, slot, copy, this.originZ);
            }
            // its lamps' halos (additive, after the sky)
            this.train.drawLights(commandBuffer, slot, copy, copy == COPY_MIRROR);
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
            const depth = this.depth;
            const depthAttachment = this.depthAttachment;
            const drawLayout = this.drawLayout;
            const envLayout = this.envLayout;
            const tonemapLayout = this.tonemapLayout;
            const terrainPipeline = this.terrainPipeline;
            const skyPipeline = this.skyPipeline;
            const envPipeline = this.envPipeline;
            const tonemapPipeline = this.tonemapPipeline;
            const shBuffer = this.shBuffer;
            const shadowBuffer = this.shadowBuffer;
            if (!constantBuffer || !pool || !hdr || !hdrAttachment || !depth || !depthAttachment || !drawLayout || !envLayout || !tonemapLayout
                || !terrainPipeline || !skyPipeline || !envPipeline || !tonemapPipeline || !shBuffer || !shadowBuffer) {
                return;
            }

            this.time = this.args.clock >= 0.0 ? this.args.clock : frameIndex / 60.0;
            // The train first (it lights the bores it stands in): placed on the line, its wheels, rods, lamps and fire
            const sFront = this.trainFront();
            this.train.place(sFront, this.time, TRAIN_SPEED, this.frameDt(), this.tod.numbers[LAMPS], frameIndex == 0);
            this.updateConstants();
            const slot = frameIndex % this.queuedFrames.length;
            this.train.update(slot, sFront, this.time, TRAIN_SPEED, this.frameDt(), this.originZ, this.tod.numbers[LAMPS], this.cameraEye[0],
                this.cameraEye[1], this.cameraEye[2] - this.originZ, false);
            constantBuffer.write((slot * COPIES + COPY_MAIN) * this.constantStride, Ref(this.constants[0]), GLOBALS_SIZE);
            // The sun's cascades fitted to the view, and the Globals seen from each one's camera
            this.updateShadows();
            shadowBuffer.write(slot * SHADOW_STRIDE, Ref(this.shadowFit.constants[0]), SHADOW_FLOATS * 4);
            if (this.shadowsOn) {
                for (let i = 0; i < SH_CASCADES; i++) {
                    this.setCastConstants(i);
                    constantBuffer.write((slot * COPIES + COPY_SHADOW + i) * this.constantStride, Ref(this.castConstants[0]), GLOBALS_SIZE);
                }
            }
            // The water's mirror: which body owns it this frame, and the world reflected in it
            this.water.choose(this.constants, this.cameraEye[0], this.cameraEye[1], this.cameraEye[2] - this.originZ, this.originZ,
                1.0 / 60.0);
            const mirrorOn = this.water.mirrorOn;
            if (mirrorOn) {
                this.updateMirrorConstants(this.water.mirrorLevel, this.water.mirrorMistDrop(this.cameraEye[1]));
                constantBuffer.write((slot * COPIES + COPY_MIRROR) * this.constantStride, Ref(this.mirrorConstants[0]), GLOBALS_SIZE);
            }

            const texture = this.swapChain.texture(index);
            const commandBuffer = this.frames.commandBuffer(frameIndex);
            commandBuffer.begin();
            commandBuffer.setDescriptorPool(pool);

            // Without the cascades: the shadow maps cleared to the far plane once (D3D12 wants depth textures
            // initialized before shaders read them)
            if (frameIndex == 0 && !this.shadowsOn) {
                for (let i = 0; i < SH_CASCADES; i++) {
                    commandBuffer.textureBarrier(this.shadowTextures[i], NriTextureState.ShaderResource, NriTextureState.DepthAttachment);
                    commandBuffer.beginRenderingDepthOnly(this.shadowAttachments[i]);
                    commandBuffer.clearDepth(1.0);
                    commandBuffer.endRendering();
                    commandBuffer.textureBarrier(this.shadowTextures[i], NriTextureState.DepthAttachment, NriTextureState.ShaderResource);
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

            // The trees in view, sorted into their draw lists
            this.trees.cull(commandBuffer, slot, this.originZ, this.constants, this.cameraEye[0], this.cameraEye[1],
                this.cameraEye[2] - this.originZ, deg(this.fov), this.time);
            // The grass, wheat and flowers in view, placed into their draw lists; the reeds near the camera
            this.grass.place(commandBuffer, slot, this.originZ, this.constants, this.cameraEye[0], this.cameraEye[1],
                this.cameraEye[2] - this.originZ, this.time, frameIndex == 0);
            // The permanent way and everything beside the line: the tunnel state, the stone window and the
            // lineside pools re-packed about the camera
            const train = this.train;
            this.structures.update(commandBuffer, frameIndex, slot, this.originZ, this.cameraEye[0], this.cameraEye[1], this.cameraEye[2],
                this.cameraTarget[2] - this.cameraEye[2], train.vehiclePoint(0, 0.0, 2.45, -4.9), train.vehiclePoint(0, 0.0, 1.95, 6.85),
                train.vehiclePoint(0, 0.0, 0.0, 0.0)[2], this.tod.numbers[LAMPS], frameIndex == 0);
            // The engine's steam: moved on, lit and splatted, into this frame's buffers
            this.updateSteam(commandBuffer, slot, frameIndex == 0);
            this.updateBirds(slot, frameIndex == 0);
            this.updateMotes(slot);
            commandBuffer.setDescriptorPool(pool);

            // The sun's shadow cascades, each drawn from its own camera (render/lighting.js)
            if (this.shadowsOn) {
                for (let i = 0; i < SH_CASCADES; i++) {
                    this.drawShadowCasters(commandBuffer, queuedFrame, slot, i);
                }
                commandBuffer.setDescriptorPool(pool);
            }

            // The water's mirror image: the ground, the middle and far trees and the sky, reflected (cleared
            // once when there is none yet: the water reads it)
            const mirror = this.mirror;
            const mirrorAttachment = this.mirrorAttachment;
            const mirrorDepthAttachment = this.mirrorDepthAttachment;
            if ((mirrorOn || !this.mirrorCleared) && mirror && mirrorAttachment && mirrorDepthAttachment) {
                commandBuffer.textureBarrier(mirror, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
                commandBuffer.beginRenderingWithDepth(mirrorAttachment, mirrorDepthAttachment);
                commandBuffer.clearColor(0.0, 0.0, 0.0, 0.0);
                commandBuffer.clearDepth(0.0);
                if (mirrorOn) {
                    commandBuffer.setViewport(0.0, 0.0, this.mirrorWidth, this.mirrorHeight);
                    commandBuffer.setScissor(0, 0, this.mirrorWidth, this.mirrorHeight);
                    this.drawWorld(commandBuffer, queuedFrame, slot, COPY_MIRROR, false);
                }
                commandBuffer.endRendering();
                commandBuffer.textureBarrier(mirror, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
                this.mirrorCleared = true;
            }

            // The ground, the trees, then the sky where nothing was drawn, into the HDR image; the water over them
            commandBuffer.textureBarrier(hdr, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
            commandBuffer.textureBarrier(depth, NriTextureState.ShaderResource, NriTextureState.DepthAttachment);
            commandBuffer.beginRenderingWithDepth(hdrAttachment, depthAttachment);
            commandBuffer.clearColor(0.0, 0.0, 0.0, 0.0);
            // Reversed depth: cleared to 0, the far plane.
            commandBuffer.clearDepth(0.0);
            commandBuffer.setViewport(0.0, 0.0, this.width, this.height);
            commandBuffer.setScissor(0, 0, this.width, this.height);
            this.drawWorld(commandBuffer, queuedFrame, slot, COPY_MAIN, true);
            this.water.draw(commandBuffer, slot, this.originZ);
            // The birds (before the steam, which may pass in front)
            this.birds.draw(commandBuffer, slot);
            commandBuffer.endRendering();
            commandBuffer.textureBarrier(depth, NriTextureState.DepthAttachment, NriTextureState.ShaderResource);
            // The plume's shadow on the land, then the steam over everything (never in the mirror), against the
            // depth just rendered
            if (this.steam.visible) {
                commandBuffer.beginRendering(hdrAttachment);
                commandBuffer.setViewport(0.0, 0.0, this.width, this.height);
                commandBuffer.setScissor(0, 0, this.width, this.height);
                this.steam.draw(commandBuffer, slot);
                commandBuffer.endRendering();
            }
            // The dust in the sunbeams of the camera coach, against the depth
            if (this.motes.visible) {
                commandBuffer.textureBarrier(depth, NriTextureState.ShaderResource, NriTextureState.DepthAttachment);
                commandBuffer.beginRenderingWithDepth(hdrAttachment, depthAttachment);
                commandBuffer.setViewport(0.0, 0.0, this.width, this.height);
                commandBuffer.setScissor(0, 0, this.width, this.height);
                this.motes.draw(commandBuffer, slot);
                commandBuffer.endRendering();
                commandBuffer.textureBarrier(depth, NriTextureState.DepthAttachment, NriTextureState.ShaderResource);
            }
            commandBuffer.textureBarrier(hdr, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
            // The glow of whatever is brighter than daylight (the eye's opening in a bore comes with the eye)
            this.bloom.setGlare(0.0, 0.0);
            this.bloom.draw(commandBuffer);

            // The tone mapping into the back buffer (its sRGB view)
            commandBuffer.textureBarrier(texture, NriTextureState.Undefined, NriTextureState.ColorAttachment);
            commandBuffer.beginRendering(this.swapChain.colorAttachment(index));
            commandBuffer.setViewport(0.0, 0.0, this.width, this.height);
            commandBuffer.setScissor(0, 0, this.width, this.height);
            commandBuffer.setDescriptorPool(pool);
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
                    queuedFrame.mirrorGlobalsView.destroy();
                    queuedFrame.shadowView.destroy();
                    for (const view of queuedFrame.castGlobalsViews) {
                        view.destroy();
                    }
                }
                destroyDescriptor(this.wrapSampler);
                destroyDescriptor(this.clampSampler);
                destroyDescriptor(this.shadowSampler);
                const pool = this.descriptorPool;
                if (pool) {
                    pool.destroy();
                }
                for (const pipeline of [this.terrainPipeline, this.terrainShadowPipeline, this.skyPipeline, this.envPipeline,
                    this.tonemapPipeline]) {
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
                for (const attachment of this.shadowAttachments) {
                    attachment.destroy();
                }
                this.trees.destroy();
                this.water.destroy();
                this.grass.destroy();
                this.structures.destroy();
                this.train.destroy();
                this.steam.destroy();
                this.birds.destroy();
                this.motes.destroy();
                this.bloom.destroy();
                for (const view of this.shadowMapViews) {
                    view.destroy();
                }
                for (const texture of this.shadowTextures) {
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
        const args = new GoldenLineNriArgs();
        args.parse(sample, argc, argv);
        return new GoldenLine(sample, args).run(argc, argv);
    }
}

// tslang starts the program at a global main.
function main(argc: int, argv: Ref<string>) {
    return GoldenLineNri.main(argc, argv);
}
