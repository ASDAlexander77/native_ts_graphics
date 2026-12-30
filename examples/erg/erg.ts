/// <reference path="../../core/nri/nri_interop.d.ts" />
// erg: standing on a level deck on the back of a giant burrower, steering it over endless dunes (docs/erg.md). An
// original example, in progress: the ride and the sand that gives way to it, an armoured creature.
//
// The ride (erg_ride.ts) knows nothing of the GPU; here are the options, the frame loop and what draws it: the ground
// (erg_ground.ts), the sand moved on it (erg_sand.ts), the boxes (erg_boxes.ts), the sky, and each eye's image from its layer of the scene.

import { NriFrameRing } from "../../core/nri_frame_ring";
import { NriSwapChain } from "../../core/nri_swap_chain";
import { NriGpuProfiler } from "../../core/nri_gpu_profiler";
import { formatFixed } from "../../core/text_format";
import {
    Nri, NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc,
    NriPipelineLayout, NriPipelineLayoutDesc, NriQueue, NriSample, NriTexture
} from "../../core/nri";
import { Mirror } from "../../core/nri_vr_mirror";
import { SnapTurn } from "../../core/vr_comfort";
import { VR_EYES, VR_VIEW_MASK, addSceneShader } from "../../core/nri_multiview";
import { EyeView, Recentre, composeView, quatFromBasis, quatMul, quatPitchOf, quatRotate, quatYawOf } from "../../core/vr_eyes";
import { BOX_FLOATS, ErgBoxes, MAX_BOXES } from "./erg_boxes";
import { DRAW_FLOATS, ErgCreature, MAX_PARTS, PART_FLOATS } from "./erg_creature";
import { SHAPE_FLOATS } from "./erg_shapes";
import { GroundTiles, RINGS, RING_REACH } from "./erg_ground";
import { setDuneSize } from "./erg_dunes";
import { ErgLight, sunTowards } from "./erg_light";
import { checkLight, checkTrenchLight, SteadyShadows, StillShadows } from "./erg_light_check";
import { ErgSand, RIDE_STEPS } from "./erg_sand";
import { SandTrail } from "./erg_sand_check";
import { DUST_FLOATS, DUST_VERTICES, ErgDust, MAX_DUST } from "./erg_dust";
import { ErgSpray, MAX_PUFFS, PUFF_FLOATS } from "./erg_spray";
import { Footprint, footprints } from "./erg_tread";
import { DeckPose, EYE_ABOVE_DECK, RIDE_STEP, Ride, RideInput, RideScript } from "./erg_ride";
import { Rider } from "./erg_rider";
import { Vignette } from "./erg_vignette";

namespace Erg {
    const WINDOW_TITLE = "NRI Example: erg";
    const TEST_FRAMES = 30;
    // a -test's exit code when the device can't do what was asked
    const TEST_SKIPPED = 77;

    const HDR_FORMAT = NriFormat.R11_G11_B10_UFLOAT;
    const DEPTH_FORMAT = NriFormat.D32_SFLOAT;
    const NEAR = 0.1;

    // shaders/erg_common.hlsli's Constants, in floats: an eye's, then the frame's
    const EYE_FLOATS: int = 64;
    const RINGS_AT: int = 2 * EYE_FLOATS;
    const HOLES_AT: int = RINGS_AT + 16;
    const SUN_AT: int = HOLES_AT + 16;
    const CAMERA_AT: int = SUN_AT + 4;
    const SAND_AT: int = CAMERA_AT + 4;
    const LIGHT_AT: int = SAND_AT + 4;
    const CONSTANT_FLOATS: int = 192;
    const CONSTANTS_SIZE: int = CONSTANT_FLOATS * 4;
    // the output's constants: the layer it reads
    const LAYER_SIZE: int = 256;

    // The ground's rings as drawn: one finer than its heights inside them, its cells this wide.
    const DRAWN_RINGS: int = RINGS + 1;
    const FINEST = 0.25;
    // The ground's grid: its cells to a side, and how it repeats (erg.hlsl's GRID, HEIGHTS, RIPPLES and SAND_REPEATS).
    const GRID: int = 2 * RING_REACH;
    // a frame's puffs: the spray's, then the dust's, as large
    const SPRAY_BYTES: int = (MAX_PUFFS * PUFF_FLOATS + MAX_DUST * DUST_FLOATS) * 4;
    const HEIGHTS: int = 512;
    const RIPPLES = 512.0;
    const SAND_REPEATS = 4096.0;
    // the time a frame may spend on ground that isn't needed yet
    const GROUND_BUDGET_MS = 2.0;
    // The steepest way down that can miss the ground: it reaches this far, and no lower than this.
    const GROUND_REACH = 2400.0;
    const GROUND_LOWEST = -6.5;


    // Dragging turns the view by this much a pixel, and tips it no further than this.
    const LOOK_TURN = 0.0025;
    const LOOK_TIP = 1.4;

    // -vr: a turn of the loop with no session running sleeps XR_IDLE_SLEEP_MS; a -test's turns (it closes itself after its
    // frames), and how many of them without a session it waits
    const XR_SESSION_FOCUSED = 5;
    const XR_IDLE_SLEEP_MS = 10;
    const XR_TEST_TURNS = 100000;
    const XR_IDLE_LIMIT = 3000;
    // the longest a frame moves the ride on, seconds
    const LONGEST_FRAME = 0.1;

    const PROFILE_GROUND: int = 0;
    const PROFILE_SAND: int = 1;
    const PROFILE_LIGHT: int = 2;
    const PROFILE_SCENE: int = 3;
    const PROFILE_OUTPUT: int = 4;
    const PROFILE_NAMES: string[] = ["ground upload", "sand", "shadows", "scene", "output"];

    let retainedInitializeCallbacks: NriInitializeCallback[] = [];
    let retainedFrameCallbacks: NriFrameCallback[] = [];

    function radians(degrees: number): number {
        return degrees * Math.PI / 180.0;
    }

    // -vr: ridden in the headset (OpenXR, Vulkan), the window showing the left eye unless -nomirror; -scale <f>: the size
    // of an eye's image, by the headset's own.
    // -vrSim: both eyes in one pass (Vulkan), side by side in the window; -ipd <m>: their distance; -vrSimFov L R U D
    // L R U D: each eye's angles, degrees, left and down negative. -vignette <0..1>: how much of the vignette there is
    // (1 with -vrSim, else 0); -vignetteHold <0..1>: held there (a test).
    // -script <name>: ridden by a script (erg_ride.ts's RideScript); -poseDump: an ERGPOSE line a frame; -msaa <1|2|4|8>;
    // -profile: the GPU's time per pass, logged; -start <x> <z> <heading>: where the ride begins (metres, degrees to the
    // right of -z); -eye, -target <x> <y> <z>: a still camera, metres; -fov <degrees>: the view's height.
    @final
    class ErgArgs {
        test = false;
        // -frames <n>: a -test's; -refill: with all of the ground built again for the last one
        frames: int = TEST_FRAMES;
        refill = false;
        // -sandCheck <name>: what a -test also checks (erg_sand_check.ts)
        sandCheck = "";
        // -lightCheck <dunes, steady, still or trench>: and this (erg_light_check.ts)
        lightCheck = "";
        // -sun <up> <heading>: degrees over the horizon, and to the right of -z
        sunUp = 11.0;
        sunHeading = 233.0;
        // -rideSteps <n>: a -test's frames take this many of the ride's steps, as slow frames do
        rideSteps: int = 1;
        // -noShadow: the creature throws none
        noShadow: boolean = false;
        // -noSpray, -noDust: without them, for a test to compare
        spray = true;
        dust = true;
        // -dunes <0 to 1>: how high the dunes are, 0 for level sand
        dunes = 1.0;
        // -showBuried: only the dust that takes itself to be under the sand, in the colour of a gap: none may be seen
        showBuried = false;
        // a run nobody watches: its frames are a step each, whatever time they take
        stepped = false;
        script = "";
        poseDump = false;
        msaa: int = 4;
        profile = false;
        startX = 0.0;
        startZ = 0.0;
        startHeading = 60.0;
        fixedCamera = false;
        eye: number[] = [0.0, 0.0, 0.0];
        target: number[] = [0.0, 0.0, -1.0];
        fov = 60.0;
        // -look <turn> <tip>: from the deck, degrees to the right of ahead and up; -from <right> <up> <ahead>: the camera is there
        // from the deck's floor instead, metres
        lookTurn = 0.0;
        lookTip = 0.0;
        hasFrom = false;
        from: number[] = [0.0, 0.0, 0.0];
        // -showHide: what is under the plates in magenta, which a -test must not see
        showHide = false;
        // -showBody: all of the creature in magenta, for a test to know its pixels
        showBody = false;
        vr = false;
        mirror = true;
        scale = 1.0;
        vrSim = false;
        ipd = 0.063;
        vrSimFov: number[] = [];
        vignette = -1.0;
        vignetteHold = -1.0;

        /** The images a frame has. */
        get eyes(): int {
            return this.vr || this.vrSim ? VR_EYES : 1;
        }

        parse(sample: NriSample, argc: int, argv: Ref<string>) {
            sample.addExampleOptionWithValues("-script", 1);
            sample.addExampleOption("-poseDump");
            sample.addExampleOptionWithValues("-frames", 1);
            sample.addExampleOption("-refill");
            sample.addExampleOption("-noSpray");
            sample.addExampleOption("-noDust");
            sample.addExampleOptionWithValues("-dunes", 1);
            sample.addExampleOption("-showBuried");
            sample.addExampleOption("-noShadow");
            sample.addExampleOptionWithValues("-rideSteps", 1);
            sample.addExampleOptionWithValues("-sandCheck", 1);
            sample.addExampleOptionWithValues("-lightCheck", 1);
            sample.addExampleOptionWithValues("-sun", 2);
            sample.addExampleOptionWithValues("-msaa", 1);
            sample.addExampleOption("-profile");
            sample.addExampleOptionWithValues("-start", 3);
            sample.addExampleOptionWithValues("-eye", 3);
            sample.addExampleOptionWithValues("-target", 3);
            sample.addExampleOptionWithValues("-fov", 1);
            sample.addExampleOptionWithValues("-look", 2);
            sample.addExampleOptionWithValues("-from", 3);
            sample.addExampleOption("-showHide");
            sample.addExampleOption("-showBody");
            sample.addExampleOption("-vr");
            sample.addExampleOption("-nomirror");
            sample.addExampleOptionWithValues("-scale", 1);
            sample.addExampleOption("-vrSim");
            sample.addExampleOptionWithValues("-ipd", 1);
            sample.addExampleOptionWithValues("-vrSimFov", 8);
            sample.addExampleOptionWithValues("-vignette", 1);
            sample.addExampleOptionWithValues("-vignetteHold", 1);
            for (let i = 1; i < argc; i++) {
                const arg = Nri.getArg(argc, argv, i);
                if (arg == "-test") {
                    this.test = true;
                    this.stepped = true;
                } else if (arg == "-hiddenWindow") {
                    this.stepped = true;
                } else if (arg == "-poseDump") {
                    this.poseDump = true;
                    this.stepped = true;
                } else if (arg == "-frames" && i + 1 < argc) {
                    this.frames = parseInt(Nri.getArg(argc, argv, i + 1));
                    i++;
                } else if (arg == "-rideSteps" && i + 1 < argc) {
                    this.rideSteps = parseInt(Nri.getArg(argc, argv, i + 1));
                    i++;
                } else if (arg == "-noShadow") {
                    this.noShadow = true;
                } else if (arg == "-showBuried") {
                    this.showBuried = true;
                } else if (arg == "-noDust") {
                    this.dust = false;
                } else if (arg == "-noSpray") {
                    this.spray = false;
                } else if (arg == "-showBody") {
                    this.showBody = true;
                } else if (arg == "-showHide") {
                    this.showHide = true;
                } else if (arg == "-look" && i + 2 < argc) {
                    this.lookTurn = parseFloat(Nri.getArg(argc, argv, i + 1));
                    this.lookTip = parseFloat(Nri.getArg(argc, argv, i + 2));
                    i += 2;
                } else if (arg == "-from" && i + 3 < argc) {
                    for (let k = 0; k < 3; k++) {
                        this.from[k] = parseFloat(Nri.getArg(argc, argv, i + 1 + k));
                    }
                    this.hasFrom = true;
                    i += 3;
                } else if (arg == "-refill") {
                    this.refill = true;
                } else if (arg == "-lightCheck" && i + 1 < argc) {
                    this.lightCheck = Nri.getArg(argc, argv, i + 1);
                    i++;
                    if (this.lightCheck != "dunes" && this.lightCheck != "steady" && this.lightCheck != "still" && this.lightCheck != "trench") {
                        throw new Error(`There is no check of the light ${this.lightCheck}: dunes, steady, still or trench`);
                    }
                } else if (arg == "-sun" && i + 2 < argc) {
                    this.sunUp = parseFloat(Nri.getArg(argc, argv, i + 1));
                    this.sunHeading = parseFloat(Nri.getArg(argc, argv, i + 2));
                    i += 2;
                    if (!(this.sunUp >= 5.0 && this.sunUp <= 85.0)) {
                        throw new Error("-sun: from 5 to 85 degrees up");
                    }
                } else if (arg == "-sandCheck" && i + 1 < argc) {
                    this.sandCheck = Nri.getArg(argc, argv, i + 1);
                    i++;
                } else if (arg == "-profile") {
                    this.profile = true;
                } else if (arg == "-script" && i + 1 < argc) {
                    this.script = Nri.getArg(argc, argv, i + 1);
                    i++;
                } else if (arg == "-msaa" && i + 1 < argc) {
                    this.msaa = parseInt(Nri.getArg(argc, argv, i + 1));
                    i++;
                } else if (arg == "-fov" && i + 1 < argc) {
                    this.fov = parseFloat(Nri.getArg(argc, argv, i + 1));
                    i++;
                } else if (arg == "-vr") {
                    this.vr = true;
                } else if (arg == "-nomirror") {
                    this.mirror = false;
                } else if (arg == "-scale" && i + 1 < argc) {
                    this.scale = Math.max(0.1, parseFloat(Nri.getArg(argc, argv, i + 1)));
                    i++;
                } else if (arg == "-vrSim") {
                    this.vrSim = true;
                } else if (arg == "-ipd" && i + 1 < argc) {
                    this.ipd = Math.max(0.0, parseFloat(Nri.getArg(argc, argv, i + 1)));
                    i++;
                } else if (arg == "-vrSimFov" && i + 8 < argc) {
                    this.vrSimFov = [];
                    for (let k = 1; k <= 8; k++) {
                        this.vrSimFov.push(radians(parseFloat(Nri.getArg(argc, argv, i + k))));
                    }
                    i += 8;
                } else if (arg == "-vignette" && i + 1 < argc) {
                    this.vignette = Math.min(1.0, Math.max(0.0, parseFloat(Nri.getArg(argc, argv, i + 1))));
                    i++;
                } else if (arg == "-vignetteHold" && i + 1 < argc) {
                    this.vignetteHold = Math.min(1.0, Math.max(0.0, parseFloat(Nri.getArg(argc, argv, i + 1))));
                    i++;
                } else if (arg == "-dunes" && i + 1 < argc) {
                    this.dunes = Math.min(1.0, Math.max(0.0, parseFloat(Nri.getArg(argc, argv, i + 1))));
                    i++;
                } else if (arg == "-start" && i + 3 < argc) {
                    this.startX = parseFloat(Nri.getArg(argc, argv, i + 1));
                    this.startZ = parseFloat(Nri.getArg(argc, argv, i + 2));
                    this.startHeading = parseFloat(Nri.getArg(argc, argv, i + 3));
                    i += 3;
                } else if ((arg == "-eye" || arg == "-target") && i + 3 < argc) {
                    const at: number[] = arg == "-eye" ? this.eye : this.target;
                    for (let k = 0; k < 3; k++) {
                        at[k] = parseFloat(Nri.getArg(argc, argv, i + 1 + k));
                    }
                    this.fixedCamera = true;
                    i += 3;
                }
            }
            // (in the headset the ride's time is the headset's, whoever watches; but a -test's image is always the same)
            this.stepped = this.stepped && (!this.vr || this.test);
            if (this.test && this.script == "") {
                this.script = "cruise";
            }
            if (this.vignette < 0.0) {
                this.vignette = this.eyes > 1 ? 1.0 : 0.0;
            }
        }
    }

    // -test: one eye's image, the columns from x0 of a frame `stride` wide: sky at the top, sand under the horizon, no gap
    // in the ground (magenta) and, seen from the deck, its rail. What is wrong, or "".
    function checkImage(pixels: int[], stride: int, x0: int, width: int, height: int, ofDeck: boolean, showBody: boolean): string {
        if (pixels.length == 0) {
            return "no image was read back";
        }
        let hazy = 0;
        for (const side of [0.06, 0.94]) {
            const x: int = x0 + side * width;
            const topRow: int = height / 16;
            const top = pixels[topRow * stride + x];
            // (paler than sand, in the sun or in the dark, however much the vignette takes)
            if ((top & 255) == 0 || ((top >> 16) & 255) < 0.7 * (top & 255)) {
                return `no sky at ${x}, ${topRow}: ${top & 0xFFFFFF}`;
            }
            const lowRow: int = height * 0.58;
            const low = pixels[lowRow * stride + x];
            if (!showBody && (low & 255) <= ((low >> 16) & 255) + 8) {
                return `no sand at ${x}, ${lowRow}: ${low & 0xFFFFFF}`;
            }
            // (haze alone is as the sky low over it; but a dune may stand there)
            const sky = pixels[<int>(height * 0.47) * stride + x];
            hazy += ((sky >> 16) & 255) >= 0.65 * (sky & 255) && Math.abs(((low >> 8) & 255) - ((sky >> 8) & 255)) < 8 ? 1 : 0;
        }
        if (ofDeck && hazy == 2) {
            return "no sand but haze on both sides";
        }
        let gaps = 0;
        let rail = 0;
        for (let y = 0; y < height; y++) {
            for (let x = x0; x < x0 + width; x++) {
                const p = pixels[y * stride + x];
                const r = p & 255;
                const g = (p >> 8) & 255;
                const b = (p >> 16) & 255;
                // (a gap's pixel may be covered in part)
                if (r > g + 60 && b > g + 60) {
                    gaps++;
                }
                if (2 * y > height && b > r + 20) {
                    rail++;
                }
            }
        }
        if (gaps > 0 && !showBody) {
            return `${gaps} pixels show gaps in the ground`;
        }
        if (ofDeck && rail < width * height / 1000) {
            return `the deck's rail covers ${rail} pixels only`;
        }
        return "";
    }

    // -test -vignetteHold 1, a wide view (-fov 120): beyond 50 degrees the sky and the sand are black, and the deck's rail
    // is as it was. What is wrong, or "".
    function checkVignette(pixels: int[], stride: int, x0: int, width: int, height: int, fov: number): string {
        for (const side of [0.03, 0.97]) {
            for (const down of [0.06, 0.53]) {
                const x: int = x0 + side * width;
                const y: int = down * height;
                const p = pixels[y * stride + x] & 0xFFFFFF;
                if (p != 0) {
                    return `the vignette leaves ${p} at ${x}, ${y}`;
                }
            }
        }
        const tanY = Math.tan(0.5 * radians(fov));
        const edge = Math.tan(radians(52.0));
        let rail = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const p = pixels[y * stride + x0 + x];
                const across = tanY * (2.0 * x - width) / height;
                const up = tanY * (2.0 * y - height) / height;
                if (across * across + up * up > edge * edge && ((p >> 16) & 255) > (p & 255) + 60) {
                    rail++;
                }
            }
        }
        return rail > width * height / 1000 ? "" : `the vignette covers the deck: ${rail} pixels of its rail are left outside 52 degrees`;
    }

    // What a queued frame binds: its constants and boxes, and the ground's heights.
    @final
    class QueuedFrame {
        constructor(public readonly set: NriDescriptorSet, public readonly constants: NriDescriptor, public readonly boxes: NriDescriptor) {
        }
    }

    @final
    class ErgApp {
        private readonly sample: NriSample;
        private readonly args: ErgArgs;
        private unsupportedReason: string = "";
        private device: NriDevice | null = null;
        private queue: NriQueue;
        private readonly swapChain: NriSwapChain = new NriSwapChain();
        private readonly frames: NriFrameRing = new NriFrameRing();
        private readonly profiler: NriGpuProfiler = new NriGpuProfiler();
        private profiling: boolean = false;
        private samples: int = 1;
        // the images rendered a frame, a layer each
        private readonly eyes: int = 1;
        // the vignette, and how dark it is now
        private readonly vignette: Vignette;
        private darkness: number = 0.0;

        // the ride, and what is shown of it
        private readonly ride: Ride;
        private readonly script: RideScript | null = null;
        private readonly input: RideInput = new RideInput();
        private readonly deck: DeckPose = new DeckPose();
        private readonly ground: GroundTiles = new GroundTiles();
        private readonly boxes: ErgBoxes = new ErgBoxes();
        private readonly creature: ErgCreature;
        private shapeBuffer: NriBuffer | null = null;
        private shapeView: NriDescriptor | null = null;
        private partBuffer: NriBuffer | null = null;
        private readonly partViews: NriDescriptor[] = [];
        private bodyPipeline: NriPipeline | null = null;
        // the moved sand, the ride's step it is at (-1: none yet), and the body's footprints
        private readonly sand: ErgSand = new ErgSand();
        private sandStep: int = -1;
        private readonly light: ErgLight = new ErgLight();
        private readonly sun: number[] = [];
        private readonly still: StillShadows = new StillShadows();
        private readonly steady: SteadyShadows = new SteadyShadows();
        // the camera of the last frame shaded
        private lightX = 0.0;
        private lightZ = 0.0;
        private readonly feet: Footprint[] = [];
        private readonly trail: SandTrail | null = null;
        private repeatSampler: NriDescriptor | null = null;
        private nearerSampler: NriDescriptor | null = null;
        private lookTurn: number = 0.0;
        private lookTip: number = 0.0;
        private dragging: boolean = false;
        private dragX: number = 0.0;
        private dragY: number = 0.0;
        private frame: int = 0;

        // the eyes' views, and the camera: the point between them
        private views: EyeView[] = [];
        private cameraX: number = 0.0;
        private cameraY: number = 0.0;
        private cameraZ: number = 0.0;
        private readonly constants: f32[] = [];
        private readonly draw: f32[] = [0.0, 0.0, 0.0, 0.0];

        private constantBuffer: NriBuffer | null = null;
        private boxBuffer: NriBuffer | null = null;
        private layerBuffer: NriBuffer | null = null;
        private indexBuffer: NriBuffer | null = null;
        private pool: NriDescriptorPool | null = null;
        private readonly queuedFrames: QueuedFrame[] = [];
        private readonly outputSets: NriDescriptorSet[] = [];
        private readonly layerViews: NriDescriptor[] = [];
        private sceneLayout: NriPipelineLayout | null = null;
        private outputLayout: NriPipelineLayout | null = null;
        private groundPipeline: NriPipeline | null = null;
        private skyPipeline: NriPipeline | null = null;
        private boxPipeline: NriPipeline | null = null;
        private sprayPipeline: NriPipeline | null = null;
        private sprayBuffer: NriBuffer | null = null;
        private readonly sprayViews: NriDescriptor[] = [];
        private readonly spray: ErgSpray = new ErgSpray();
        // (its puffs are in the spray's buffer, after them)
        private dustPipeline: NriPipeline | null = null;
        private readonly dust: ErgDust = new ErgDust();
        private outputPipeline: NriPipeline | null = null;

        // the scene, `samples` samples a pixel and a layer an eye, and its size
        private scene: NriTexture | null = null;
        private sceneAttachment: NriDescriptor | null = null;
        private sceneView: NriDescriptor | null = null;
        private depth: NriTexture | null = null;
        private depthAttachment: NriDescriptor | null = null;
        private sceneWidth: int = 0;
        private sceneHeight: int = 0;
        private viewFormat: NriFormat = NriFormat.Unknown;

        // -vr: the headset's images (an attachment an eye each), their size, and what the session is up to
        private xrWidth: int = 0;
        private xrHeight: int = 0;
        private readonly xrAttachments: NriDescriptor[] = [];
        private readonly xrViews: f32[] = [];
        private readonly xrReadback: NriBuffer[] = [];
        private xrIdle: int = 0;
        private xrExitLogged: boolean = false;
        // the frames rendered for it, and the time since the last one, not ridden yet
        private rendered: int = 0;
        private pendingSeconds: number = 0.0;
        // the ride held: the player isn't there (the system's menu, the headset off)
        private held: boolean = false;
        private readonly rider: Rider = new Rider();
        private readonly recentre: Recentre = new Recentre();
        // the player has been there: the head's place on the deck is the one it had then, not before the headset was on
        private begun: boolean = false;
        private readonly snapTurn: SnapTurn = new SnapTurn();
        private turnBy: number = 0.0;
        private readonly mirror: Mirror = new Mirror();
        private mirrored: boolean = false;

        // -test: the last frame read back
        private readbackBuffer: NriBuffer | null = null;
        private rowPitch: int = 0;

        constructor(sample: NriSample, args: ErgArgs) {
            this.sample = sample;
            this.args = args;
            this.eyes = args.eyes;
            this.creature = new ErgCreature();
            this.lookTurn = -radians(args.lookTurn);
            this.lookTip = radians(args.lookTip);
            this.vignette = new Vignette(args.vignette);
            setDuneSize(args.dunes);
            this.ride = new Ride(args.startX, args.startZ, radians(args.startHeading));
            if (args.script != "") {
                this.script = new RideScript(args.script);
            }
            for (const s of sunTowards(args.sunUp, args.sunHeading)) {
                this.sun.push(s);
            }
            if (args.sandCheck != "") {
                this.trail = new SandTrail(args.sandCheck);
            }
            for (let i = 0; i < CONSTANT_FLOATS; i++) {
                this.constants.push(0.0);
            }
            for (let i = 0; i < 22; i++) {
                this.xrViews.push(0.0);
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

            const test = this.args.test;
            const vr = this.args.vr;
            // (-vr: the loop goes on while the window isn't active, for the session's frames)
            if (vr) {
                this.sample.setAlwaysActive(1);
            }
            let result = new NriSample(this.sample.handle).run(argc, argv, WINDOW_TITLE, vr ? XR_TEST_TURNS : this.args.frames);
            if (this.unsupportedReason != "") {
                console.log(test ? `Test SKIPPED: ${this.unsupportedReason}` : this.unsupportedReason);
                this.destroy();
                return test ? TEST_SKIPPED : 1;
            }
            if (result == 0 && (test || this.args.profile)) {
                console.log(`Ground: the longest update after the first took ${this.ground.longest} ms, ${this.ground.late} tiles were late, ${this.ground.count} tiles built`);
            }
            if (result == 0 && vr) {
                console.log(`Mirror: ${this.mirror.presented} frames presented`);
            }
            if (result == 0 && test) {
                const failure = this.check();
                console.log(failure == "" ? "Test PASSED" : `Test FAILED: ${failure}`);
                result = failure == "" ? 0 : 1;
            }
            this.destroy();
            return result;
        }

        check(): string {
            if (this.ground.late > 0) {
                return `${this.ground.late} tiles of the ground were late`;
            }
            if (this.args.vr && this.rendered == 0) {
                return "no frame was rendered (the session never ran)";
            }
            const trail = this.trail;
            const device = this.device;
            if (trail && device) {
                device.waitIdle();
                const failure = trail.check(this.sand);
                if (failure != "") {
                    return `the sand: ${failure}`;
                }
            }
            if (device && this.args.lightCheck != "") {
                device.waitIdle();
                const failure = this.args.lightCheck == "dunes"
                    ? checkLight(this.light, this.sun, this.cameraX, this.cameraZ, this.args.startZ)
                    : this.args.lightCheck == "steady" ? this.steady.check()
                    : this.args.lightCheck == "still" ? this.still.check(this.light, this.cameraX)
                    : !this.sand.read(1) ? "the sand can't be read back"
                    : checkTrenchLight(this.light, this.cameraX - 420.0, this.args.startZ, (x, z) => this.sand.heightAt(x, z));
                if (failure != "") {
                    return `the light: ${failure}`;
                }
            }
            const pixels = this.args.vr ? this.readBackEyes() : this.readBack();
            for (let k = 0; k < this.eyes; k++) {
                const x0 = k * this.sceneWidth;
                const failure = this.args.vignetteHold == 1.0
                    ? checkVignette(pixels, this.outputWidth(), x0, this.sceneWidth, this.sceneHeight, this.args.fov)
                    : checkImage(pixels, this.outputWidth(), x0, this.sceneWidth, this.sceneHeight, !this.args.fixedCamera && !this.args.hasFrom, this.args.showBody);
                if (failure != "") {
                    return this.eyes > 1 ? `eye ${k}: ${failure}` : failure;
                }
            }
            return this.mirrored ? this.mirror.check(pixels, this.xrWidth, this.xrHeight, false) : "";
        }

        // The size of what the eyes are drawn into, side by side: the window, or the headset's two images.
        outputWidth(): int {
            return this.args.vr ? VR_EYES * this.xrWidth : this.swapChain.width();
        }

        outputHeight(): int {
            return this.args.vr ? this.xrHeight : this.swapChain.height();
        }

        // -vr: the session on the device, and its images at -scale of the size it recommends, each eye's layer an
        // attachment.
        createXr(device: NriDevice): boolean {
            if (device.xrCreateSession(this.queue) == 0) {
                this.unsupportedReason = Nri.xrGetError();
                return false;
            }
            // (no larger than the runtime takes, the shape kept)
            const width = Nri.xrRecommendedWidth();
            const height = Nri.xrRecommendedHeight();
            const scale = Math.min(this.args.scale, Math.min(1.0 * Nri.xrMaxWidth() / width, 1.0 * Nri.xrMaxHeight() / height));
            this.xrWidth = Math.max(16, Math.round(width * scale));
            this.xrHeight = Math.max(16, Math.round(height * scale));
            const images = Nri.xrCreateSwapchain(this.xrWidth, this.xrHeight);
            if (images == 0) {
                this.unsupportedReason = Nri.xrGetError();
                return false;
            }
            this.viewFormat = Nri.xrSwapchainFormat();
            for (let i = 0; i < images; i++) {
                const texture = NriTexture.xrSwapchain(i);
                for (let k = 0; k < VR_EYES; k++) {
                    this.xrAttachments.push(texture.createColorAttachmentLayerView(this.viewFormat, k));
                }
            }
            console.log(`OpenXR: ${images} images of ${this.xrWidth} x ${this.xrHeight} an eye`);
            return true;
        }

        initialize(graphicsAPI: NriGraphicsAPI): int {
            if (this.args.vr) {
                // (OpenXR's instance before the device, which gets the Vulkan extensions it asks for)
                if (graphicsAPI != NriGraphicsAPI.VK) {
                    this.unsupportedReason = "OpenXR: -vr renders with Vulkan only";
                    return 0;
                }
                if (Nri.xrCreateInstance("erg") != 0) {
                    this.unsupportedReason = Nri.xrGetError();
                    return 0;
                }
            }
            const device = this.sample.createDevice(graphicsAPI);
            if (!device) {
                console.log("Cannot initialize a graphics device with the requested parameters");
                return 0;
            }
            this.device = device;
            console.log(`Renderer: ${Nri.getGraphicsAPIString(graphicsAPI)} (${device.getAdapterName()})`);
            if (graphicsAPI == NriGraphicsAPI.D3D11) {
                this.unsupportedReason = "erg renders with D3D12 or Vulkan";
                return 0;
            }
            this.queue = device.getGraphicsQueue();
            if (this.eyes > 1 && (graphicsAPI != NriGraphicsAPI.VK || device.supportsLayerMultiview() == 0)) {
                this.unsupportedReason = graphicsAPI != NriGraphicsAPI.VK ? "Both eyes are rendered with Vulkan only"
                    : "The graphics device has no layer-based multiview";
                return 0;
            }
            const samples = this.args.msaa;
            if (samples != 1 && ((samples != 2 && samples != 4 && samples != 8)
                || (device.getSupportedSampleCounts(HDR_FORMAT, DEPTH_FORMAT) & samples) == 0)) {
                this.unsupportedReason = `The graphics device has no ${samples} samples a pixel (-msaa)`;
                return 0;
            }
            this.samples = samples;

            const queuedFrameNum = this.sample.getQueuedFrameNum();
            if (this.args.vr) {
                // (the window is the mirror's)
                if (!this.createXr(device)) {
                    return 0;
                }
            } else {
                this.swapChain.init(this.sample, device, this.queue, true);
                this.viewFormat = this.swapChain.viewFormat();
            }
            this.frames.init(device, this.queue, queuedFrameNum);
            if (this.args.test) {
                const alignment = device.getUploadBufferTextureRowAlignment();
                const width = this.args.vr ? this.xrWidth : this.swapChain.width();
                this.rowPitch = Math.floor((width * 4 + alignment - 1) / alignment) * alignment;
                if (this.args.vr) {
                    for (let k = 0; k < VR_EYES; k++) {
                        this.xrReadback.push(device.createReadbackBuffer(this.rowPitch * this.xrHeight));
                    }
                } else {
                    this.readbackBuffer = device.createReadbackBuffer(this.rowPitch * this.swapChain.height());
                }
            }
            const folder = graphicsAPI == NriGraphicsAPI.D3D12 ? "dxil" : "spirv";
            if (!this.createPipelines(device, folder) || !this.sand.init(device, this.queue, folder, queuedFrameNum)
                || !this.light.init(device, this.queue, folder, queuedFrameNum)
                || !this.createQueuedFrames(device, queuedFrameNum)
                || !this.createTargets(device)) {
                console.log("Cannot create the resources (are the erg shaders built?)");
                return 0;
            }
            const outputLayout = this.outputLayout;
            if (this.args.vr && this.args.mirror && outputLayout) {
                this.mirrored = this.mirror.init(this.sample, new NriDevice(device.handle), this.queue, this.outputShader(folder, "output_vs"),
                    "output_vs", this.outputShader(folder, this.outputEntry()), this.outputEntry(), new NriPipelineLayout(outputLayout.handle),
                    queuedFrameNum);
            }
            this.profiling = this.args.profile;
            if (this.profiling && !this.profiler.init(device, PROFILE_NAMES, 8, 2, 60)) {
                console.log("No GPU timestamps: -profile off");
                this.profiling = false;
            }
            return 1;
        }

        // The output's pixel shader, for the scene's samples, and where its shaders are.
        outputEntry(): string {
            return this.samples > 1 ? "output_samples_ps" : "output_ps";
        }

        outputShader(folder: string, entry: string): string {
            return `shaders/erg/${folder}/erg_output_${entry}.bin`;
        }

        createPipelines(device: NriDevice, folder: string): boolean {
            const both = NriStage.Vertex | NriStage.Pixel;
            const sceneDesc = NriPipelineLayoutDesc.create();
            sceneDesc.setRootRegisterSpace(1);
            sceneDesc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, both, NriRangeFlags.None);
            sceneDesc.addRange(0, 0, 2, NriDescriptorType.StructuredBuffer, NriStage.Vertex, NriRangeFlags.None);
            sceneDesc.addRange(0, 2, 1, NriDescriptorType.Texture, both, NriRangeFlags.None);
            sceneDesc.addRange(0, 0, 1, NriDescriptorType.Sampler, both, NriRangeFlags.None);
            sceneDesc.addRange(0, 3, 1, NriDescriptorType.StructuredBuffer, NriStage.Vertex, NriRangeFlags.None);
            sceneDesc.addRange(0, 4, 1, NriDescriptorType.Texture, both, NriRangeFlags.None);
            sceneDesc.addRange(0, 5, 3, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
            sceneDesc.addRange(0, 1, 1, NriDescriptorType.Sampler, NriStage.Pixel, NriRangeFlags.None);
            sceneDesc.addRange(0, 8, 2, NriDescriptorType.StructuredBuffer, NriStage.Vertex, NriRangeFlags.None);
            sceneDesc.addRootConstants(0, 4 * DRAW_FLOATS, both);
            const sceneLayout = device.createPipelineLayoutFromDesc(sceneDesc);
            sceneDesc.destroy();
            const outputDesc = NriPipelineLayoutDesc.create();
            outputDesc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.Pixel, NriRangeFlags.None);
            outputDesc.addRange(0, 0, 1, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
            const outputLayout = device.createPipelineLayoutFromDesc(outputDesc);
            outputDesc.destroy();
            this.sceneLayout = sceneLayout;
            this.outputLayout = outputLayout;
            if (!sceneLayout || !outputLayout) {
                return false;
            }
            // (reversed depth: nearer is more)
            this.groundPipeline = this.createScenePipeline(device, sceneLayout, folder, "ground", NriCompareOp.GreaterEqual, 1);
            this.boxPipeline = this.createScenePipeline(device, sceneLayout, folder, "box", NriCompareOp.GreaterEqual, 1);
            this.bodyPipeline = this.createScenePipeline(device, sceneLayout, folder, "body", NriCompareOp.GreaterEqual, 1);
            this.skyPipeline = this.createScenePipeline(device, sceneLayout, folder, "sky", NriCompareOp.GreaterEqual, 0);
            this.sprayPipeline = this.createScenePipeline(device, sceneLayout, folder, "spray", NriCompareOp.GreaterEqual, 0);
            this.dustPipeline = this.createScenePipeline(device, sceneLayout, folder, "dust", NriCompareOp.GreaterEqual, 0);

            const desc = NriPipelineDesc.create();
            const entry = this.outputEntry();
            let loaded = desc.addShader(NriShaderStage.Vertex, this.outputShader(folder, "output_vs"), "output_vs") != 0;
            loaded = desc.addShader(NriShaderStage.Pixel, this.outputShader(folder, entry), entry) != 0 && loaded;
            desc.setColor(this.viewFormat, NriColorWrite.RGBA);
            this.outputPipeline = loaded ? device.createPipelineFromDesc(outputLayout, desc) : null;
            desc.destroy();
            return this.groundPipeline != null && this.boxPipeline != null && this.bodyPipeline != null && this.skyPipeline != null && this.sprayPipeline != null && this.dustPipeline != null && this.outputPipeline != null;
        }

        // One of the scene's pipelines: the shaders `${name}_vs` and `${name}_ps`.
        createScenePipeline(device: NriDevice, layout: NriPipelineLayout, folder: string, name: string, compare: NriCompareOp, write: int)
            : NriPipeline | null {
            const desc = NriPipelineDesc.create();
            const multiview = this.eyes > 1;
            // (the spray's shaders are a file of their own, the dust's and the creature's)
            const file = name == "spray" ? `shaders/erg/${folder}/erg_spray_` : name == "dust" ? `shaders/erg/${folder}/erg_dust_` : name == "body" ? `shaders/erg/${folder}/erg_creature_` : `shaders/erg/${folder}/erg_`;
            let loaded = addSceneShader(desc, NriShaderStage.Vertex, file, `${name}_vs`, "", multiview, "ERG_MULTIVIEW");
            loaded = addSceneShader(desc, NriShaderStage.Pixel, file, `${name}_ps`, "", multiview, "ERG_MULTIVIEW") && loaded;
            desc.setColor(HDR_FORMAT, NriColorWrite.RGBA);
            desc.setDepth(DEPTH_FORMAT, compare, write, 0);
            desc.setDepthClip(1);
            desc.setSampleCount(this.samples);
            if (name == "spray" || name == "dust") {
                desc.setBlend(NriBlendFactor.One, NriBlendFactor.OneMinusSrcAlpha, NriBlendOp.Add, NriBlendFactor.One, NriBlendFactor.OneMinusSrcAlpha,
                    NriBlendOp.Add);
            }
            const pipeline = loaded ? device.createPipelineFromDesc(layout, desc) : null;
            desc.destroy();
            return pipeline;
        }

        createQueuedFrames(device: NriDevice, queuedFrameNum: int): boolean {
            if (!this.ground.init(device, this.queue, queuedFrameNum)) {
                return false;
            }
            const heights = this.ground.heights();
            const q = queuedFrameNum;
            const boxBytes = MAX_BOXES * BOX_FLOATS * 4;
            const constantBuffer = device.createHostBuffer(q * CONSTANTS_SIZE, NriBufferUsage.ConstantBuffer);
            const boxBuffer = device.createHostBufferWithStride(q * boxBytes, NriBufferUsage.StructuredBuffer, BOX_FLOATS * 4);
            const layerBuffer = device.createHostBuffer(this.eyes * LAYER_SIZE, NriBufferUsage.ConstantBuffer);
            const pool = device.createDescriptorPoolWithBuffers(q + this.eyes, 2 * q, q + this.eyes, 5 * q + this.eyes, 0, 5 * q, 0, 0);
            const partBytes = MAX_PARTS * PART_FLOATS * 4;
            const partBuffer = device.createHostBufferWithStride(q * partBytes, NriBufferUsage.StructuredBuffer, PART_FLOATS * 4);
            this.partBuffer = partBuffer;
            const shapeBuffer = device.createUploadedStructuredBuffer(this.queue, Ref(this.creature.shapes.vertices[0]), this.creature.shapes.vertices.length * 4, SHAPE_FLOATS * 4);
            this.shapeBuffer = shapeBuffer;
            const shapeView = shapeBuffer ? shapeBuffer.createStructuredView(0) : null;
            this.shapeView = shapeView;
            const sprayBytes = SPRAY_BYTES;
            const sprayBuffer = device.createHostBufferWithStride(q * sprayBytes, NriBufferUsage.StructuredBuffer, PUFF_FLOATS * 4);
            this.sprayBuffer = sprayBuffer;
            const moved = this.sand.view();
            const shadows = this.light.view();
            const creature = this.light.mapView(0);
            const nearMap = this.light.mapView(1);
            const deckMap = this.light.mapView(2);
            const nearerSampler = device.createComparisonSampler(NriCompareOp.GreaterEqual);
            this.nearerSampler = nearerSampler;
            const repeatSampler = device.createSampler(NriFilter.Linear, NriAddressMode.Repeat, 1);
            this.repeatSampler = repeatSampler;
            const sceneLayout = this.sceneLayout;
            const outputLayout = this.outputLayout;
            this.constantBuffer = constantBuffer;
            this.boxBuffer = boxBuffer;
            this.layerBuffer = layerBuffer;
            this.pool = pool;
            if (!heights || !moved || !shadows || !creature || !deckMap || !nearMap || !nearerSampler || !repeatSampler || !constantBuffer || !boxBuffer || !sprayBuffer || !partBuffer || !shapeView || !layerBuffer || !pool || !sceneLayout || !outputLayout) {
                return false;
            }
            for (let i = 0; i < q; i++) {
                const constants = constantBuffer.createConstantView(i * CONSTANTS_SIZE, CONSTANTS_SIZE);
                const boxes = boxBuffer.createStructuredRangeView(i * boxBytes, boxBytes, 0);
                const set = pool.allocateDescriptorSet(sceneLayout, 0, 0);
                const puffs = sprayBuffer.createStructuredRangeView(i * sprayBytes, sprayBytes, 0);
                const parts = partBuffer.createStructuredRangeView(i * partBytes, partBytes, 0);
                if (!constants || !boxes || !puffs || !parts || !set) {
                    return false;
                }
                set.updateDescriptor(0, 0, constants);
                set.updateDescriptor(1, 0, heights);
                set.updateDescriptor(1, 1, boxes);
                set.updateDescriptor(2, 0, moved);
                set.updateDescriptor(3, 0, repeatSampler);
                set.updateDescriptor(4, 0, puffs);
                set.updateDescriptor(5, 0, shadows);
                set.updateDescriptor(6, 0, creature);
                set.updateDescriptor(6, 1, deckMap);
                set.updateDescriptor(6, 2, nearMap);
                set.updateDescriptor(7, 0, nearerSampler);
                set.updateDescriptor(8, 0, shapeView);
                set.updateDescriptor(8, 1, parts);
                if (!this.light.addFrame(constants, boxes, shapeView, parts, heights, moved, repeatSampler)) {
                    return false;
                }
                this.sprayViews.push(puffs);
                this.partViews.push(parts);
                this.queuedFrames.push(new QueuedFrame(set, constants, boxes));
            }
            for (let k = 0; k < this.eyes; k++) {
                const layer: f32[] = [k, 0.0, 0.0, 0.0];
                layerBuffer.write(k * LAYER_SIZE, Ref(layer[0]), 16);
                const view = layerBuffer.createConstantView(k * LAYER_SIZE, LAYER_SIZE);
                const set = pool.allocateDescriptorSet(outputLayout, 0, 0);
                if (!view || !set) {
                    return false;
                }
                set.updateDescriptor(0, 0, view);
                this.layerViews.push(view);
                this.outputSets.push(set);
            }

            // the grid's triangles, a row of cells after another
            const indices: int[] = [];
            for (let j = 0; j < GRID; j++) {
                for (let i = 0; i < GRID; i++) {
                    const a = j * (GRID + 1) + i;
                    const c = a + GRID + 1;
                    indices.push(a);
                    indices.push(c);
                    indices.push(a + 1);
                    indices.push(a + 1);
                    indices.push(c);
                    indices.push(c + 1);
                }
            }
            this.indexBuffer = device.createUploadedBufferFromInts(this.queue, Ref(indices[0]), indices.length * 4, NriBufferUsage.IndexBuffer);
            return this.indexBuffer != null;
        }

        createTargets(device: NriDevice): boolean {
            // (-vrSim: each eye half the window)
            const width: int = Math.max(1, Math.floor(this.outputWidth() / this.eyes));
            const height = this.outputHeight();
            const layers = this.eyes;
            this.sceneWidth = width;
            this.sceneHeight = height;
            const scene = this.samples > 1
                ? device.createLayeredMultisampledRenderTarget(this.queue, width, height, layers, HDR_FORMAT, this.samples)
                : device.createLayeredRenderTargetTexture(this.queue, width, height, layers, HDR_FORMAT);
            const depth = this.samples > 1
                ? device.createLayeredMultisampledDepthTexture(this.queue, width, height, layers, DEPTH_FORMAT, this.samples)
                : device.createLayeredDepthTexture(this.queue, width, height, layers, DEPTH_FORMAT);
            this.scene = scene;
            this.depth = depth;
            if (!scene || !depth) {
                return false;
            }
            this.sceneAttachment = scene.createColorAttachmentView(HDR_FORMAT);
            this.depthAttachment = depth.createDepthAttachmentView(DEPTH_FORMAT);
            const view = scene.createArrayView(HDR_FORMAT);
            for (let k = 0; k < this.outputSets.length; k++) {
                this.outputSets[k].updateDescriptor(1, 0, view);
            }
            this.sceneView = view;
            return true;
        }

        destroyTargets() {
            for (const view of [this.sceneAttachment, this.sceneView, this.depthAttachment]) {
                if (view) {
                    view.destroy();
                }
            }
            for (const texture of [this.scene, this.depth]) {
                if (texture) {
                    texture.destroy();
                }
            }
            this.sceneAttachment = null;
            this.sceneView = null;
            this.depthAttachment = null;
            this.scene = null;
            this.depth = null;
        }

        latencySleep(frameIndex: int) {
            this.frames.wait(frameIndex);
        }

        renderFrame(frameIndex: int) {
            const device = this.device;
            if (!device) {
                return;
            }
            if (this.args.vr) {
                this.renderXrFrame(frameIndex);
                this.frames.signal(frameIndex);
                return;
            }
            if (this.swapChain.resized()) {
                device.waitIdle();
                this.swapChain.recreate();
                this.destroyTargets();
                if (!this.createTargets(device)) {
                    console.log("Cannot create the targets for the window's new size");
                    this.sample.requestClose();
                    return;
                }
            }
            const index = this.swapChain.acquire(frameIndex);
            if (index >= 0) {
                this.record(frameIndex, index);
            }
            this.frames.signal(frameIndex);
        }

        // -vr: the session's events (the ride held while the player isn't there), then a frame if the runtime wants one.
        renderXrFrame(frameIndex: int) {
            const focused = Nri.xrPollEvents() == XR_SESSION_FOCUSED;
            if (focused == this.held) {
                this.held = !focused;
                this.pendingSeconds = 0.0;
                if (this.held) {
                    this.ride.pause();
                }
                if (focused && !this.begun) {
                    this.begun = true;
                    this.recentre.done = false;
                }
            }
            if (Nri.xrExitRequested() != 0) {
                if (!this.xrExitLogged) {
                    this.xrExitLogged = true;
                    console.log("OpenXR: the runtime asked the app to exit");
                }
                this.sample.requestClose();
                return;
            }
            // (the head put back over the deck's middle on the next views)
            if (Nri.xrRecentreRequested() != 0) {
                this.recentre.done = false;
            }
            const begun = Nri.xrBeginFrame();
            if (begun < 0) {
                Nri.sleep(XR_IDLE_SLEEP_MS);
                this.xrIdle++;
                if (this.args.test && this.xrIdle >= XR_IDLE_LIMIT) {
                    this.sample.requestClose();
                }
                return;
            }
            this.xrIdle = 0;
            this.pendingSeconds += Nri.xrFrameSeconds();
            // (the right hand's button, or the space bar: back over the deck's middle)
            if (Nri.xrSyncInput() != 0 || this.sample.isKeyToggled(NriKey.Space) != 0) {
                this.recentre.done = false;
            }
            const turn = this.snapTurn.step(Nri.xrTurnAxis());
            this.turnBy += this.held ? 0.0 : turn;
            const index = begun == 1 ? Nri.xrAcquireImage() : -1;
            if (index >= 0) {
                Nri.xrViews(Ref(this.xrViews[0]));
                const seconds = Math.max(0.0, Math.min(LONGEST_FRAME, this.pendingSeconds));
                this.pendingSeconds = 0.0;
                this.advanceRide(this.held ? 0.0 : this.args.stepped ? this.args.rideSteps * RIDE_STEP : seconds);
                this.updateXrViews();
                this.recordXr(frameIndex, index);
                Nri.xrReleaseImage();
            }
            Nri.xrEndFrame(index >= 0 ? 1 : 0);
            if (index >= 0 && this.mirrored) {
                this.mirror.present(frameIndex);
            }
            // (a -test's frames are the ones rendered: the session may begin late)
            if (this.args.test && this.rendered >= this.args.frames) {
                this.sample.requestClose();
            }
        }

        // The headset's views, carried from the player's room to the deck: the head, as it was when recentred, 1.6 m over
        // the floor's middle and looking ahead. The deck's heading alone turns them: the view never tilts with the ride.
        updateXrViews() {
            const f: number[] = [];
            for (let i = 0; i < 22; i++) {
                f.push(this.xrViews[i]);
            }
            const left = EyeView.fromFloats(f, 0);
            const right = EyeView.fromFloats(f, 11);
            if (!this.recentre.done) {
                this.recentre.set(left, right);
            } else if (this.turnBy != 0.0) {
                this.recentre.turn(left, right, this.turnBy);
            }
            this.turnBy = 0.0;
            const deck = this.deck;
            const at: number[] = [deck.x, deck.y + EYE_ABOVE_DECK, deck.z];
            const turned = quatYawOf(-deck.heading);
            const a = composeView(at, turned, left, this.recentre);
            const b = composeView(at, turned, right, this.recentre);
            this.cameraX = 0.5 * (a.px + b.px);
            this.cameraY = 0.5 * (a.py + b.py);
            this.cameraZ = 0.5 * (a.pz + b.pz);
            this.views = [a, b];
        }

        // -vr: a frame into the headset's image `index` (which comes and goes as a colour attachment), and the mirror's.
        recordXr(frameIndex: int, index: int) {
            if (this.args.poseDump) {
                this.dumpPose(this.held);
            }
            const slot = frameIndex % this.queuedFrames.length;
            const commandBuffer = this.frames.commandBuffer(frameIndex);
            commandBuffer.begin();
            this.profiler.begin(commandBuffer, frameIndex);
            this.recordScene(commandBuffer, slot);
            for (let k = 0; k < VR_EYES; k++) {
                commandBuffer.beginRendering(this.xrAttachments[index * VR_EYES + k]);
                this.drawOutput(commandBuffer, k, 0, this.xrWidth, this.xrHeight);
                commandBuffer.endRendering();
            }
            const pool = this.pool;
            const layout = this.outputLayout;
            if (this.mirrored && pool && layout) {
                this.mirror.draw(commandBuffer, new NriDescriptorPool(pool.handle), new NriPipelineLayout(layout.handle), this.outputSets[0],
                    this.xrWidth, this.xrHeight);
            }
            this.endScene(commandBuffer);
            this.profiler.mark(commandBuffer, PROFILE_OUTPUT);
            this.profiler.end(commandBuffer, frameIndex);
            if (this.xrReadback.length == VR_EYES) {
                const texture = NriTexture.xrSwapchain(index);
                commandBuffer.textureBarrier(texture, NriTextureState.ColorAttachment, NriTextureState.CopySource);
                for (let k = 0; k < VR_EYES; k++) {
                    commandBuffer.readbackTextureLayerToBuffer(this.xrReadback[k], this.rowPitch, texture, this.xrWidth, this.xrHeight, k);
                }
                commandBuffer.textureBarrier(texture, NriTextureState.CopySource, NriTextureState.ColorAttachment);
            }
            commandBuffer.end();
            this.queue.submitCommandBuffer(commandBuffer);
            this.rendered++;
            this.finishFrame(frameIndex);
        }

        // The player's keys and stick, over `seconds`, and the view dragged about in a window.
        pollInput(seconds: number) {
            const sample = this.sample;
            if (sample.isKeyToggled(NriKey.Escape) != 0) {
                sample.requestClose();
            }
            const steer = (sample.isKeyPressed(NriKey.D) != 0 ? 1.0 : 0.0) - (sample.isKeyPressed(NriKey.A) != 0 ? 1.0 : 0.0);
            const pace = (sample.isKeyPressed(NriKey.W) != 0 ? 1.0 : 0.0) - (sample.isKeyPressed(NriKey.S) != 0 ? 1.0 : 0.0);
            if (this.args.vr) {
                this.rider.step(Nri.xrInputActive() != 0, Nri.xrSteerAxis(), Nri.xrPaceAxis(), steer, pace, seconds, this.input);
                return;
            }
            this.input.steer = steer;
            this.input.pace = pace;
            const x = sample.getMouseX();
            const y = sample.getMouseY();
            const down = sample.isButtonPressed(0) != 0;
            if (down && this.dragging) {
                this.lookTurn -= LOOK_TURN * (x - this.dragX);
                this.lookTip = Math.max(-LOOK_TIP, Math.min(LOOK_TIP, this.lookTip - LOOK_TURN * (y - this.dragY)));
            }
            this.dragging = down;
            this.dragX = x;
            this.dragY = y;
        }

        // The ride moved on by the frame's time (held: not at all, nor is anybody heard).
        advanceRide(seconds: number) {
            this.pollInput(seconds);
            if (this.held) {
                this.ride.deck(this.deck);
                return;
            }
            const script = this.script;
            if (script) {
                script.input(this.ride.time, this.input);
            }
            this.ride.advance(seconds, this.input);
            this.ride.deck(this.deck);
            const darkness = this.vignette.step(this.deck, seconds);
            this.darkness = this.args.vignetteHold >= 0.0 ? this.args.vignetteHold : darkness;
        }

        // The view from the window: over the deck's middle, or the still camera.
        updateViews() {
            const v = new EyeView();
            const args = this.args;
            let q: number[] = [0.0, 0.0, 0.0, 1.0];
            if (args.fixedCamera) {
                v.px = args.eye[0];
                v.py = args.eye[1];
                v.pz = args.eye[2];
                let fx = args.target[0] - v.px;
                let fy = args.target[1] - v.py;
                let fz = args.target[2] - v.pz;
                const length = Math.sqrt(fx * fx + fy * fy + fz * fz);
                fx /= length;
                fy /= length;
                fz /= length;
                const level = Math.sqrt(fx * fx + fz * fz);
                const rx = -fz / level;
                const rz = fx / level;
                q = quatFromBasis([rx, 0.0, rz], [-rz * fy, rz * fx - rx * fz, rx * fy], [fx, fy, fz]);
            } else {
                v.px = this.deck.x;
                v.py = this.deck.y + EYE_ABOVE_DECK;
                v.pz = this.deck.z;
                q = quatMul(quatYawOf(this.lookTurn - this.deck.heading), quatPitchOf(this.lookTip));
                if (args.hasFrom) {
                    const deck = this.deck;
                    const sh = Math.sin(deck.heading), ch = Math.cos(deck.heading);
                    v.px = deck.x + args.from[0] * ch + args.from[2] * sh;
                    v.py = deck.y + args.from[1];
                    v.pz = deck.z + args.from[0] * sh - args.from[2] * ch;
                }
            }
            v.qx = q[0];
            v.qy = q[1];
            v.qz = q[2];
            v.qw = q[3];
            const tanY = Math.tan(0.5 * radians(args.fov));
            const tanX = tanY * this.sceneWidth / this.sceneHeight;
            v.angleLeft = -Math.atan(tanX);
            v.angleRight = Math.atan(tanX);
            v.angleUp = Math.atan(tanY);
            v.angleDown = -Math.atan(tanY);
            this.cameraX = v.px;
            this.cameraY = v.py;
            this.cameraZ = v.pz;
            if (this.eyes == 1) {
                this.views = [v];
                return;
            }
            const right = quatRotate(q, [1.0, 0.0, 0.0]);
            this.views = [];
            for (let k = 0; k < this.eyes; k++) {
                const eye = new EyeView();
                const aside = (k == 0 ? -0.5 : 0.5) * args.ipd;
                eye.px = v.px + aside * right[0];
                eye.py = v.py + aside * right[1];
                eye.pz = v.pz + aside * right[2];
                eye.qx = v.qx;
                eye.qy = v.qy;
                eye.qz = v.qz;
                eye.qw = v.qw;
                const f = args.vrSimFov;
                const given = f.length == 8;
                eye.angleLeft = given ? f[4 * k] : v.angleLeft;
                eye.angleRight = given ? f[4 * k + 1] : v.angleRight;
                eye.angleUp = given ? f[4 * k + 2] : v.angleUp;
                eye.angleDown = given ? f[4 * k + 3] : v.angleDown;
                this.views.push(eye);
            }
        }

        // The frame's constants (shaders/erg_common.hlsli), for the views.
        updateConstants() {
            const c = this.constants;
            for (let k = 0; k < this.eyes; k++) {
                this.setEye(EYE_FLOATS * k, this.views[k]);
            }
            let insideX = 0.0;
            let insideZ = 0.0;
            for (let r = 0; r < DRAWN_RINGS; r++) {
                const spacing = FINEST * (1 << (2 * r));
                // (the ring moves by the next one's cells, so that its edge lies on them)
                const cornerX = Math.floor(this.cameraX / (4.0 * spacing) + 0.5) * 4.0 - RING_REACH;
                const cornerZ = Math.floor(this.cameraZ / (4.0 * spacing) + 0.5) * 4.0 - RING_REACH;
                const at = RINGS_AT + 4 * r;
                c[at] = <f32>(cornerX * spacing - this.cameraX);
                c[at + 1] = <f32>(cornerZ * spacing - this.cameraZ);
                c[at + 2] = <f32>(cornerX - 4.0 * HEIGHTS * Math.floor(cornerX / (4.0 * HEIGHTS)));
                c[at + 3] = <f32>(cornerZ - 4.0 * HEIGHTS * Math.floor(cornerZ / (4.0 * HEIGHTS)));
                // the hole under the ring inside, a cell smaller all around: no seam to see through
                const hole = HOLES_AT + 4 * r;
                c[hole] = <f32>(r == 0 ? 0.0 : 0.25 * insideX - cornerX + 1.0);
                c[hole + 1] = <f32>(r == 0 ? 0.0 : 0.25 * insideZ - cornerZ + 1.0);
                c[hole + 2] = <f32>(r == 0 ? 0.0 : 0.25 * (insideX + GRID) - cornerX - 1.0);
                c[hole + 3] = <f32>(r == 0 ? 0.0 : 0.25 * (insideZ + GRID) - cornerZ - 1.0);
                insideX = cornerX;
                insideZ = cornerZ;
            }
            c[SUN_AT] = <f32>this.sun[0];
            c[SUN_AT + 1] = <f32>this.sun[1];
            c[SUN_AT + 2] = <f32>this.sun[2];
            c[SUN_AT + 3] = <f32>this.darkness;
            c[CAMERA_AT] = <f32>this.cameraY;
            c[CAMERA_AT + 1] = <f32>(this.cameraX - RIPPLES * Math.floor(this.cameraX / RIPPLES));
            c[CAMERA_AT + 2] = <f32>(this.cameraZ - RIPPLES * Math.floor(this.cameraZ / RIPPLES));
            // (-test: what must be ground and isn't is magenta)
            c[CAMERA_AT + 3] = <f32>(this.args.test ? -(this.cameraY - GROUND_LOWEST) / GROUND_REACH : -1e9);
        }

        // The sand moved on to where the ride is, and what is seen of it.
        moveSand(commandBuffer: NriCommandBuffer, slot: int) {
            const ride = this.ride;
            const trail = this.trail;
            const device = this.device;
            if (device && this.args.lightCheck == "still" && this.frame == this.args.frames - 90) {
                device.waitIdle();
                this.still.note(this.light, this.lightX, this.lightZ);
            }
            // (the 360 frames before the last: at 0.8 m a frame, all of a dune and the next one's crest)
            if (device && this.args.lightCheck == "steady" && this.frame > this.args.frames - 361) {
                device.waitIdle();
                this.steady.add(this.light, this.sun, this.lightX, this.lightZ, this.args.startZ);
            }
            if (trail && device && trail.has()) {
                device.waitIdle();
                trail.note(this.sand);
            }
            this.sand.begin(slot);
            const due: int = ride.stepCount - ride.stepCount % RIDE_STEPS;
            if (this.sandStep < 0) {
                this.sandStep = due - RIDE_STEPS;
            }
            if (trail && this.held) {
                trail.held++;
            }
            while (this.sandStep < due) {
                this.sandStep += RIDE_STEPS;
                footprints(ride, Math.max(0, this.sandStep), this.feet);
                this.sand.step(commandBuffer, this.feet[0].x, this.feet[0].z, this.feet, ride.riddenAt(Math.max(0, this.sandStep)), true);
                // (the first step's is before the ride)
                if (this.sandStep > 0) {
                    this.spray.step(this.feet, this.deck.speed, this.sandStep * RIDE_STEP);
                    this.dust.step(this.feet, ride.riddenAt(this.sandStep), this.sandStep * RIDE_STEP);
                }
                if (trail) {
                    trail.add(this.feet[0]);
                    trail.heldSteps += this.held ? 1 : 0;
                }
            }
            footprints(ride, -1, this.feet);
            this.sand.show(commandBuffer, this.feet[0].x, this.feet[0].z, (ride.stepCount - due + ride.shownFraction) / RIDE_STEPS, this.feet, ride.ridden);
            if (this.args.test && (this.frame == this.args.frames - 1 && (trail != null || this.args.lightCheck != "") || trail != null && trail.wants())) {
                this.sandReadback(commandBuffer);
            }
            const c = this.constants;
            c[SAND_AT] = <f32>(this.cameraX - SAND_REPEATS * Math.floor(this.cameraX / SAND_REPEATS));
            c[SAND_AT + 1] = <f32>(this.cameraZ - SAND_REPEATS * Math.floor(this.cameraZ / SAND_REPEATS));
            c[SAND_AT + 2] = <f32>(this.sand.centreX - this.cameraX);
            c[SAND_AT + 3] = <f32>(this.sand.centreZ - this.cameraZ);
            const deck = this.deck;
            this.light.placeMap(c, LIGHT_AT, this.sun, this.creature.middle(), this.creature.nearMiddle(),
                [deck.x - this.cameraX, deck.y - this.cameraY, deck.z - this.cameraZ]);
        }

        sandReadback(commandBuffer: NriCommandBuffer) {
            const device = this.device;
            if (device) {
                this.sand.readback(device, commandBuffer);
            }
        }

        // An eye's constants, at c[at]: its projection of positions relative to the camera, and its rays.
        setEye(at: int, v: EyeView) {
            const c = this.constants;
            const q = v.orientation();
            const right = quatRotate(q, [1.0, 0.0, 0.0]);
            const up = quatRotate(q, [0.0, 1.0, 0.0]);
            const forward = quatRotate(q, [0.0, 0.0, -1.0]);
            const offset: number[] = [v.px - this.cameraX, v.py - this.cameraY, v.pz - this.cameraZ];
            const tanL = Math.tan(v.angleLeft);
            const tanR = Math.tan(v.angleRight);
            const tanU = Math.tan(v.angleUp);
            const tanD = Math.tan(v.angleDown);
            const scaleX = 2.0 / (tanR - tanL);
            const scaleY = 2.0 / (tanU - tanD);
            const shiftX = (tanR + tanL) / (tanR - tanL);
            const shiftY = (tanU + tanD) / (tanU - tanD);
            let x = 0.0;
            let y = 0.0;
            let w = 0.0;
            for (let i = 0; i < 3; i++) {
                const cx = scaleX * right[i] - shiftX * forward[i];
                const cy = scaleY * up[i] - shiftY * forward[i];
                x -= cx * offset[i];
                y -= cy * offset[i];
                w -= forward[i] * offset[i];
                c[at + i] = <f32>cx;
                c[at + 4 + i] = <f32>cy;
                c[at + 8 + i] = 0.0;
                c[at + 12 + i] = <f32>forward[i];
                c[at + 16 + i] = <f32>offset[i];
                c[at + 20 + i] = <f32>forward[i];
                c[at + 24 + i] = <f32>(forward[i] + right[i] * 0.5 * (tanR + tanL) + up[i] * 0.5 * (tanU + tanD));
                c[at + 28 + i] = <f32>(right[i] * 0.5 * (tanR - tanL));
                c[at + 32 + i] = <f32>(up[i] * 0.5 * (tanU - tanD));
            }
            c[at + 3] = <f32>x;
            c[at + 7] = <f32>y;
            // (depth: the near plane's distance over the point's)
            c[at + 11] = <f32>NEAR;
            c[at + 15] = <f32>w;
        }

        // -poseDump: the frame, the ride's time as shown, the deck, the head's place, right, up and forward, the speed, whether the
        // ride is held, and the legs (tools/erg_pose_check.py).
        dumpPose(paused: boolean) {
            const deck = this.deck;
            const q = this.views[0].orientation();
            let line = `ERGPOSE ${this.frame} ${this.ride.shownTime} ${deck.x} ${deck.y} ${deck.z} ${deck.heading} `
                + `${this.cameraX} ${this.cameraY} ${this.cameraZ}`;
            for (const v of [quatRotate(q, [1.0, 0.0, 0.0]), quatRotate(q, [0.0, 1.0, 0.0]), quatRotate(q, [0.0, 0.0, -1.0])]) {
                line += ` ${v[0]} ${v[1]} ${v[2]}`;
            }
            line += ` ${deck.speed} ${paused ? 1 : 0}`;
            for (let i = 0; i < 4; i++) {
                line += ` ${deck.legs[i]}`;
            }
            console.log(line);
        }

        // A frame of the window: `index` its back buffer.
        record(frameIndex: int, index: int) {
            this.advanceRide(this.args.stepped ? this.args.rideSteps * RIDE_STEP : this.sample.getFrameTime());
            this.updateViews();
            if (this.args.poseDump) {
                this.dumpPose(false);
            }
            const slot = frameIndex % this.queuedFrames.length;
            const commandBuffer = this.frames.commandBuffer(frameIndex);
            commandBuffer.begin();
            this.profiler.begin(commandBuffer, frameIndex);
            this.recordScene(commandBuffer, slot);
            const texture = this.swapChain.texture(index);
            commandBuffer.textureBarrier(texture, NriTextureState.Undefined, NriTextureState.ColorAttachment);
            commandBuffer.beginRendering(this.swapChain.colorAttachment(index));
            for (let k = 0; k < this.eyes; k++) {
                this.drawOutput(commandBuffer, k, k * this.sceneWidth, this.sceneWidth, this.sceneHeight);
            }
            commandBuffer.endRendering();
            this.endScene(commandBuffer);
            this.profiler.mark(commandBuffer, PROFILE_OUTPUT);
            this.profiler.end(commandBuffer, frameIndex);
            let presentFrom = NriTextureState.ColorAttachment;
            const readback = this.readbackBuffer;
            if (readback && frameIndex == this.args.frames - 1) {
                commandBuffer.textureBarrier(texture, NriTextureState.ColorAttachment, NriTextureState.CopySource);
                commandBuffer.readbackTextureToBuffer(readback, this.rowPitch, texture, this.swapChain.width(), this.swapChain.height());
                presentFrom = NriTextureState.CopySource;
            }
            commandBuffer.textureBarrier(texture, presentFrom, NriTextureState.Present);
            commandBuffer.end();
            this.swapChain.submit(commandBuffer, index);
            this.swapChain.present(index);
            this.finishFrame(frameIndex);
        }

        // The scene from the views, into its layers, which are left for drawOutput to read (endScene gives them back).
        recordScene(commandBuffer: NriCommandBuffer, slot: int) {
            if (this.args.refill && this.frame == this.args.frames - 1) {
                this.ground.refill();
            }
            this.ground.update(slot, this.cameraX, this.cameraZ, GROUND_BUDGET_MS);
            this.boxes.fill(this.ride, this.cameraX, this.cameraY, this.cameraZ);
            this.creature.fill(this.ride, this.cameraX, this.cameraY, this.cameraZ);
            this.updateConstants();
            const constantBuffer = this.constantBuffer;
            const boxBuffer = this.boxBuffer;
            const indexBuffer = this.indexBuffer;
            const pool = this.pool;
            const layout = this.sceneLayout;
            const scene = this.scene;
            const sceneAttachment = this.sceneAttachment;
            const depthAttachment = this.depthAttachment;
            const groundPipeline = this.groundPipeline;
            const boxPipeline = this.boxPipeline;
            const bodyPipeline = this.bodyPipeline;
            const partBuffer = this.partBuffer;
            const skyPipeline = this.skyPipeline;
            const sprayPipeline = this.sprayPipeline;
            const dustPipeline = this.dustPipeline;
            const sprayBuffer = this.sprayBuffer;
            if (!constantBuffer || !boxBuffer || !indexBuffer || !pool || !layout || !scene || !sceneAttachment || !depthAttachment
                || !groundPipeline || !boxPipeline || !bodyPipeline || !partBuffer || !skyPipeline || !sprayPipeline || !dustPipeline || !sprayBuffer) {
                return;
            }
            boxBuffer.write(slot * MAX_BOXES * BOX_FLOATS * 4, Ref(this.boxes.data[0]), this.boxes.count * BOX_FLOATS * 4);
            partBuffer.write(slot * MAX_PARTS * PART_FLOATS * 4, Ref(this.creature.data[0]), this.creature.parts * PART_FLOATS * 4);
            this.ground.record(commandBuffer, slot);
            this.profiler.mark(commandBuffer, PROFILE_GROUND);
            this.moveSand(commandBuffer, slot);
            const puffTime = (this.ride.stepCount + this.ride.shownFraction) * RIDE_STEP;
            this.spray.fill(this.cameraX, this.cameraY, this.cameraZ, puffTime);
            if (this.spray.count > 0) {
                sprayBuffer.write(slot * SPRAY_BYTES, Ref(this.spray.data[0]), this.spray.count * PUFF_FLOATS * 4);
            }
            this.dust.fill(this.cameraX, this.cameraY, this.cameraZ, puffTime);
            if (this.dust.count > 0) {
                sprayBuffer.write(slot * SPRAY_BYTES + MAX_PUFFS * PUFF_FLOATS * 4, Ref(this.dust.data[0]), this.dust.count * DUST_FLOATS * 4);
            }
            constantBuffer.write(slot * CONSTANTS_SIZE, Ref(this.constants[0]), CONSTANTS_SIZE);
            this.profiler.mark(commandBuffer, PROFILE_SAND);
            const device = this.device;
            // (90 frames before the last, for -lightCheck still: 74 m, and half of a texel)
            const early = this.args.lightCheck == "steady" && this.frame >= this.args.frames - 361 || this.args.lightCheck == "still" && this.frame == this.args.frames - 91;
            this.light.shade(commandBuffer, slot);
            this.light.drawMaps(commandBuffer, slot, this.creature, this.args.noShadow ? 0 : this.boxes.count);
            this.lightX = this.cameraX;
            this.lightZ = this.cameraZ;
            if (device && this.args.lightCheck != "" && (early || this.frame == this.args.frames - 1)) {
                this.light.readback(new NriDevice(device.handle), commandBuffer);
            }
            this.profiler.mark(commandBuffer, PROFILE_LIGHT);

            if (this.samples == 1) {
                commandBuffer.textureBarrier(scene, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
            }
            if (this.eyes > 1) {
                commandBuffer.setRenderingViewMask(VR_VIEW_MASK);
            }
            commandBuffer.beginRenderingWithDepth(sceneAttachment, depthAttachment);
            commandBuffer.clearColor(0.0, 0.0, 0.0, 0.0);
            commandBuffer.clearDepth(0.0);
            commandBuffer.setViewport(0.0, 0.0, this.sceneWidth, this.sceneHeight);
            commandBuffer.setScissor(0, 0, this.sceneWidth, this.sceneHeight);
            commandBuffer.setDescriptorPool(pool);
            commandBuffer.setPipelineLayout(layout);
            commandBuffer.setDescriptorSet(0, this.queuedFrames[slot].set);
            commandBuffer.setPipeline(boxPipeline);
            commandBuffer.draw(36, this.boxes.count, 0, 0);
            commandBuffer.setPipeline(bodyPipeline);
            this.creature.draw(commandBuffer, this.draw, this.args.showBody ? 2.0 : this.args.showHide ? 1.0 : 0.0);
            commandBuffer.setPipeline(groundPipeline);
            commandBuffer.setIndexBuffer(indexBuffer, 0, NriIndexType.UInt32);
            for (let r = 0; r < DRAWN_RINGS; r++) {
                this.draw[0] = r;
                commandBuffer.setRootConstants(0, Ref(this.draw[0]), 4 * DRAW_FLOATS);
                commandBuffer.drawIndexed(GRID * GRID * 6, 1, 0, 0, 0);
            }
            commandBuffer.setPipeline(skyPipeline);
            commandBuffer.draw(3, 1, 0, 0);
            if (this.args.dust && this.dust.count > 0) {
                commandBuffer.setPipeline(dustPipeline);
                this.draw[0] = MAX_PUFFS;
                this.draw[3] = this.args.showBuried ? 1.0 : 0.0;
                commandBuffer.setRootConstants(0, Ref(this.draw[0]), 4 * DRAW_FLOATS);
                commandBuffer.draw(DUST_VERTICES, this.dust.count, 0, 0);
            }
            if (this.args.spray && this.spray.count > 0) {
                commandBuffer.setPipeline(sprayPipeline);
                commandBuffer.draw(6, this.spray.count, 0, 0);
            }
            commandBuffer.endRendering();
            if (this.eyes > 1) {
                commandBuffer.setRenderingViewMask(0);
            }
            commandBuffer.textureBarrier(scene, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
            this.profiler.mark(commandBuffer, PROFILE_SCENE);
        }

        // An eye's image, inside a rendering pass, into width x height pixels from column x.
        drawOutput(commandBuffer: NriCommandBuffer, eye: int, x: int, width: int, height: int) {
            const pool = this.pool;
            const layout = this.outputLayout;
            const pipeline = this.outputPipeline;
            if (!pool || !layout || !pipeline) {
                return;
            }
            commandBuffer.setViewport(x, 0.0, width, height);
            commandBuffer.setScissor(x, 0, width, height);
            commandBuffer.setDescriptorPool(pool);
            commandBuffer.setPipelineLayout(layout);
            commandBuffer.setDescriptorSet(0, this.outputSets[eye]);
            commandBuffer.setPipeline(pipeline);
            commandBuffer.draw(3, 1, 0, 0);
        }

        // (a multisampled scene stays a colour attachment between frames, one with one sample a shader resource)
        endScene(commandBuffer: NriCommandBuffer) {
            const scene = this.scene;
            if (scene && this.samples > 1) {
                commandBuffer.textureBarrier(scene, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
            }
        }

        finishFrame(frameIndex: int) {
            this.frame++;
            if (this.profiling && this.profiler.read(frameIndex, this.queuedFrames.length)) {
                console.log(`Profile: ${formatFixed(this.deck.speed, 1)} m/s, frame ${formatFixed(this.sample.getFrameTime() * 1000.0, 2)} ms, GPU ${this.profiler.report()}`);
            }
        }

        // -vr: both eyes' images, side by side.
        readBackEyes(): int[] {
            const device = this.device;
            if (!device) {
                return [];
            }
            device.waitIdle();
            const w = this.xrWidth;
            const h = this.xrHeight;
            const pixels: int[] = [];
            const layer: int[] = [];
            for (let i = 0; i < VR_EYES * w * h; i++) {
                pixels.push(0);
            }
            for (let i = 0; i < w * h; i++) {
                layer.push(0);
            }
            for (let k = 0; k < VR_EYES; k++) {
                if (this.xrReadback[k].readRGBA8(this.rowPitch, w, h, this.viewFormat, Ref(layer[0]), layer.length) == 0) {
                    return [];
                }
                for (let y = 0; y < h; y++) {
                    for (let x = 0; x < w; x++) {
                        pixels[(y * VR_EYES + k) * w + x] = layer[y * w + x];
                    }
                }
            }
            return pixels;
        }

        readBack(): int[] {
            const device = this.device;
            const readback = this.readbackBuffer;
            if (!device || !readback) {
                return [];
            }
            device.waitIdle();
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

        destroy() {
            const device = this.device;
            if (device) {
                device.waitIdle();
                this.profiler.destroy();
                this.destroyTargets();
                for (const frame of this.queuedFrames) {
                    frame.constants.destroy();
                    frame.boxes.destroy();
                }
                for (const view of this.layerViews) {
                    view.destroy();
                }
                const pool = this.pool;
                if (pool) {
                    pool.destroy();
                }
                for (const pipeline of [this.groundPipeline, this.boxPipeline, this.bodyPipeline, this.skyPipeline, this.sprayPipeline, this.dustPipeline, this.outputPipeline]) {
                    if (pipeline) {
                        pipeline.destroy();
                    }
                }
                for (const layout of [this.sceneLayout, this.outputLayout]) {
                    if (layout) {
                        layout.destroy();
                    }
                }
                this.ground.destroy();
                this.sand.destroy();
                this.light.destroy();
                for (const view of this.partViews) {
                    view.destroy();
                }
                const shapeView = this.shapeView;
                if (shapeView) {
                    shapeView.destroy();
                }
                for (const view of this.sprayViews) {
                    view.destroy();
                }
                const sprayBuffer = this.sprayBuffer;
                if (sprayBuffer) {
                    sprayBuffer.destroy();
                }
                const nearerSampler = this.nearerSampler;
                if (nearerSampler) {
                    nearerSampler.destroy();
                }
                const repeatSampler = this.repeatSampler;
                if (repeatSampler) {
                    repeatSampler.destroy();
                }
                for (const buffer of [this.constantBuffer, this.boxBuffer, this.shapeBuffer, this.partBuffer, this.layerBuffer, this.indexBuffer, this.readbackBuffer]) {
                    if (buffer) {
                        buffer.destroy();
                    }
                }
                this.swapChain.destroy();
                this.mirror.destroy();
                for (const attachment of this.xrAttachments) {
                    attachment.destroy();
                }
                for (const buffer of this.xrReadback) {
                    buffer.destroy();
                }
                this.frames.destroy();
                // (OpenXR's, with its images, before the device)
                if (this.args.vr) {
                    Nri.xrDestroy();
                }
                device.destroy();
            } else if (this.args.vr) {
                Nri.xrDestroy();
            }
            this.sample.destroy();
        }
    }

    export function main(argc: int, argv: Ref<string>): int {
        const sample = NriSample.create();
        sample.useResizableWindow();
        const args = new ErgArgs();
        args.parse(sample, argc, argv);
        return new ErgApp(sample, args).run(argc, argv);
    }
}

// tslang starts the program at a global main.
function main(argc: int, argv: Ref<string>): int {
    return Erg.main(argc, argv);
}
