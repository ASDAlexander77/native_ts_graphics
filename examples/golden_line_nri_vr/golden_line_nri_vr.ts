/// <reference path="../../core/nri/nri_interop.d.ts" />
import { NriFrameRing } from "../../core/nri_frame_ring";
import { NriSwapChain } from "../../core/nri_swap_chain";
import { NriGpuProfiler } from "../../core/nri_gpu_profiler";
import { formatFixed } from "../../core/text_format";
import {
    Nri, NriBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline,
    NriPipelineDesc, NriPipelineLayout, NriPipelineLayoutDesc, NriQueue, NriSample, NriTexture,
    NriTextureLevels, NriImgui, NriCommandBuffer
} from "../../core/nri";
import { NriTrees } from "./golden_line_nri_vr_trees";
import { NriWater } from "./golden_line_nri_vr_water";
import { NriGrass } from "./golden_line_nri_vr_grass";
import { NriStructures } from "./golden_line_nri_vr_structures";
import { NriTrain } from "./golden_line_nri_vr_train";
import { NriSteam } from "./golden_line_nri_vr_steam";
import { NriBloom } from "./golden_line_nri_vr_bloom";
import { NriBirds } from "./golden_line_nri_vr_birds";
import { NriMotes } from "./golden_line_nri_vr_motes";
import { Mirror } from "./golden_line_nri_vr_mirror";
import { NriHud } from "./golden_line_nri_vr_hud";
import { VR_EYES, VR_VIEW_MASK, addSceneShader } from "./golden_line_nri_vr_multiview";
import { PlaceAnchor, PLACES, PLACE_CAB, PLACE_LINESIDE, PLACE_SEAT, placeOfShot, placeShot } from "./golden_line_nri_vr_anchor";
import { PlaceFade, SnapTurn } from "./golden_line_nri_vr_places";
import { EyeView, Recentre, composeView, quatFromBasis, quatMul, quatRotate, quatYawOf, quatPitchOf } from "./golden_line_nri_vr_eyes";
import { Sound, SoundFrame, SOUND_NONE, SOUND_OFF } from "../golden_line/golden_line_sound";
import { HUD_SOUND_NONE, HUD_SOUND_ON, HUD_SOUND_OFF } from "../golden_line/golden_line_hudcore";
import { TRN_CAMERA_COACH } from "../golden_line/golden_line_traincore";
import { RideCore, RideOptions, RIDE_OPTION_NAMES, RIDE_OPTION_VALUES, VIEW_OUTSIDE, VIEW_SEAT, MAX_SPEED } from "../golden_line/golden_line_ride";
import { SHOT_DRONE, SHOT_TRACKSIDE, SHOT_BRIDGE, SHOT_INTERIOR, SHOT_TUNNEL, SHOT_CAB, SHOT_NAMES, ShotOptions, ShotPose, shTrainLength } from "../golden_line/golden_line_shots";
import { VEG_CLEAR_NONE, VEG_CLEAR_BRIDGE, VEG_CLEAR_TRACKSIDE, VEG_CLEAR_DRONE } from "../golden_line/golden_line_treecore";
import { SteamLight } from "../golden_line/golden_line_steamcore";
import { ShadowFit, SH_CASCADES, SH_SIZE } from "../golden_line/golden_line_shadowfit";
import { NoiseTextures, NOISE_SIZE, SEED, CHUNK_LEN, ORIGIN_STEP, START_Z, SUN_AZIMUTH, deg } from "../golden_line/golden_line_world";
import { ChunkJob, JUMP_BEHIND, JUMP_AHEAD, STREAM_BUDGET_MS, STREAM_TRAVEL_BUDGET_MS } from "../golden_line/golden_line_stream";
import { WATER_SEG_BEHIND, WATER_SEG_AHEAD } from "../golden_line/golden_line_watercore";
import {
    TimeOfDay, VERTEX_FLOATS, G_FLOATS, G_CAMERA_POS, G_CAMERA_RIGHT, G_CAMERA_UP, G_CAMERA_FORWARD, G_SUN_DIR, G_LIGHT_DIR, G_SUN_COLOR,
    G_ZENITH, G_MID, G_HORIZON_SUN, G_HORIZON_AWAY, G_GLOW, G_FOG_SUN, G_FOG_AWAY, G_VALLEY, G_CLOUD_LIT, G_CLOUD_SHADE, G_CLOUD_SHIFT,
    G_GROUND_BOUNCE, G_BOUNCE, G_HEMI_SKY, G_HEMI_GROUND, G_RIDGE_SHIFT, G_TONE, G_MIRROR, G_HEAD_POS, G_HEAD_DIR, RIDGE_DRIFT, RIDGE_TILE,
    RIDGE_AT, SUN_ELEVATION, SUN_INTENSITY, HEMI_INTENSITY, GROUND_FILL, FOG_DENSITY, VALLEY_DENSITY, EXPOSURE, LAMPS, CLOUD_AMOUNT, GLOW,
    STARS, C_SUN, C_ZENITH, C_MID, C_HORIZON_SUN, C_HORIZON_AWAY, C_GLOW, C_FOG_SUN, C_FOG_AWAY, C_HEMI_SKY, C_HEMI_GROUND, C_CLOUD_LIT,
    C_CLOUD_SHADE,
} from "../golden_line/golden_line_sky";

namespace GoldenLineNri {
    // golden_line rendered with NRI (no Donut or NVRHI): the Donut example's ride on D3D12, Vulkan and
    // Android. Its generators and cores that need nothing of Donut (golden_line_world.ts, the *core.ts
    // files, golden_line_ride.ts) are shared with the Donut example; its renderers are rewritten here
    // on NRI, one module each. The original's keys: 1-5 the cameras, C into the driver's cab and back
    // out to the drone, D director mode, W/S the throttle while held, H photo mode (Esc, or a click, back out
    // of it), ? the keys; dragging with the left button (a finger on Android) looks about. The HUD
    // (golden_line_nri_vr_hud.ts) and the settings panel are drawn with NRIFramework's ImGui. The soundtrack is the
    // Donut example's (golden_line_sound.ts over web_audio.ts' Web Audio, on miniaudio's default output): M or
    // the HUD's button mutes it, -nosound goes without (as a -test does).

    // Test mode: the frames rendered (the Donut example's 30: the same clock at the capture, so the two compare).
    const TEST_FRAMES = 30;
    // core/test_check.ts' TEST_SKIPPED (CTest's SKIP_RETURN_CODE): -vrSim on a device without layer-based multiview.
    const TEST_SKIPPED = 77;
    // XrSessionState's FOCUSED (Nri_XrPollEvents)
    const XR_SESSION_FOCUSED = 5;
    // -vr: a loop's turn with no session running sleeps XR_IDLE_SLEEP_MS; -test's turns (closed after its frames are
    // rendered) and how many idle ones it waits for a session
    const XR_IDLE_SLEEP_MS = 10;
    const XR_TEST_TURNS = 100000;
    const XR_IDLE_LIMIT = 3000;
    // The screen a composed take's lead-in steps its steam and birds for (composeStep: only what they draw uses it).
    const COMPOSE_WIDTH = 1280;
    const COMPOSE_HEIGHT = 720;

    const WINDOW_TITLE = "NRI Example: The Golden Line VR";

    // The streamed ground: metres behind and ahead of the camera.
    const BEHIND = 1100.0;
    const AHEAD = 2500.0;
    const KEEP_MARGIN = 220.0;
    // W and S (controls.js's throttle) speed the train up or slow it down by 7.5 m/s every second they're held.
    const THROTTLE = 7.5;
    // the camera keys 1-5 and their cameras (the Donut example's GL_SHOT_ORDER)
    const GL_SHOT_KEYS: NriKey[] = [NriKey.Digit1, NriKey.Digit2, NriKey.Digit3, NriKey.Digit4, NriKey.Digit5];
    const GL_SHOT_ORDER: int[] = [SHOT_DRONE, SHOT_TRACKSIDE, SHOT_BRIDGE, SHOT_INTERIOR, SHOT_TUNNEL];
    // the HUD's label for each camera key (controls.js's SHOT_NAMES), in GL_SHOT_ORDER
    const GL_SHOT_KEY_NAMES: string[] = ["1 Drone", "2 Trackside", "3 Viaduct", "4 Window seat", "5 Tunnel exit"];
    // the panel's camera buttons, in the original's key order (1-5, C)
    const GL_SHOT_LABELS: string[] = ["Drone chase", "Beside the rails", "Viaduct", "Window seat", "Out of the tunnel", "Driver's cab"];
    const GL_PANEL_SHOTS: int[] = [SHOT_DRONE, SHOT_TRACKSIDE, SHOT_BRIDGE, SHOT_INTERIOR, SHOT_TUNNEL, SHOT_CAB];
    // a click that wanders no further than this many pixels is a click, not a drag (controls.js's CLICK_SLOP)
    const CLICK_SLOP = 6.0;
    // the longest frame step (frameDt): a hitch or a pause longer than this goes by as this long
    const MAX_FRAME_DT = 0.25;
    // -profile's ride summary at exit (the Donut example's rideLine): the wall clock's frames after the first
    // PROFILE_WARMUP (shaders, pipelines and the first chunks made), and those longer than two of a 60 Hz display's
    const PROFILE_WARMUP: int = 120;
    const PROFILE_HITCH_MS = 33.3;
    // -profile's passes: what each timestamp follows
    const PROFILE_UPDATES: int = 0;     // the sky's light, the trees', grass', structures' and steam's uploads
    const PROFILE_SHADOWS: int = 1;     // the sun's cascades
    const PROFILE_MIRROR: int = 2;      // the water's mirror image
    const PROFILE_WORLD: int = 3;       // the ground, trees, grass, structures, train, sky, water and birds
    const PROFILE_STEAM: int = 4;       // the plume's ground shadow and the steam
    const PROFILE_MOTES: int = 5;
    const PROFILE_BLOOM: int = 6;
    const PROFILE_OUTPUT: int = 7;      // the tone mapping, the HUD and the panel
    const PROFILE_NAMES: string[] = ["updates", "shadows", "mirror", "world", "steam", "motes", "bloom", "output"];

    // The original's far plane (14 km; the near plane is the shot's, RideCore.near).
    const Z_FAR = 14000.0;

    // The train's speed (the Donut example's CRUISE, m/s): it rocks and rolls on the move.
    // the exposure multiplier of an eye used to the dark (main.js)
    const EYE_OPEN = 3.8;
    // The hour the ride starts at (-time's default in the Donut example).
    const START_TIME = 0.1;

    // The Donut example's options (golden_line_ride.ts's RideOptions): -time <0..1> the hour; -eye <x> <y> <z>
    // -target <x> <y> <z> a still camera in world metres (-vehicle <k>: in vehicle k's frame, -near <m>); -fov
    // <degrees>; -base <z>; -trainz <z> where the train stands; -shot <name>, -preset <name>, -at <seconds|pass>,
    // -seed, -variant, -side, -bay, -director: the camera; -speed <m/s>; -clock <seconds> the clock held; and
    // -noshadows.
    @final
    class GoldenLineNriArgs {
        ride = new RideOptions();
        // -noshadows: no sun shadow cascades (the baked hill shadows stay)
        noShadows = false;
        // -frames <n>: how many frames a -test renders (TEST_FRAMES by default)
        testFrames: int = TEST_FRAMES;
        // the HUD and the panel (ImGui): -noui neither, -nohud the panel alone; under -test only with -hud
        // (everything shown at once, in full, the keys too)
        test = false;
        hud = false;
        noHud = false;
        // -nomirror: -vr's window stays empty; -mirrorForceVsync: as on a system whose window can only wait for the
        // monitor (a test)
        noMirror = false;
        mirrorForceVsync = false;
        noUi = false;
        // -nosound: no sound (a -test never has any)
        noSound = false;
        // -silentSound: the sound is made but played on no output, and what was late of it is logged at the end
        silentSound = false;
        // -profile: the GPU's milliseconds per pass and the frame's, logged every 120 frames
        profile = false;
        // -scale <s>: the scene drawn at s times the output's size (0.25 to 1), scaled up by the tone mapping; the
        // HUD and the panel stay sharp (by default 1, or 0.5 with -mobile); with -vr, see there
        scale = -1.0;
        // -mobile, -desktop: the lighter settings of a phone (the default on Android) or the full ones: -scale 0.5,
        // 1024-texel shadow maps whose two far cascades are drawn in turn, the water's mirror at a quarter, -msaa 1
        mobile = Nri.isMobile() != 0;
        // -msaa <1|2|4|8>: the scene's samples per pixel (4, the original's pass, by default, or 1 with -mobile;
        // fewer where the device can't): the cut-out leaves, grass and reeds, the ivy and the wires by alpha to
        // coverage
        msaa: int = -1;
        // -vrSim: both eyes in one multiview pass (Vulkan), side by side in the window, without the HUD; -ipd <m> the
        // eyes' distance apart (0.063 by default); -vrSimForceUnsupported: as on a device without layer-based multiview
        vrSim = false;
        ipd: number = 0.063;
        vrSimForceUnsupported = false;
        // -vrSimFov L R U D L R U D: each eye's angles (degrees, left and down negative: the left eye's, then the
        // right's), as a headset gives them; -vrSimHead YAW PITCH: the head turned (degrees: yaw to the left, pitch up)
        vrSimFov: number[] = [];
        vrSimHead: number[] = [];
        // -vrSimSeat: the head in the window seat, carried by the coach without its roll (with -shot seat);
        // -vrPoseDump: a POSE line a frame (tools/vr_pose_check.py)
        vrSimSeat = false;
        vrPoseDump = false;
        // -vr: in an OpenXR headset (Vulkan): the window seat, the cab or the lineside (the controller's button, or
        // the keys 4, C and 2; -shot for the first), the head tracked, both eyes in one multiview pass into
        // the headset's 2-layer swapchain, at -scale of its recommended size: 0.25 to 2, by default 1 with the full
        // settings, 0.6 with -mobile's; no HUD or panel; the window shows the left eye, unless -nomirror. On Android (the Quest 3
        // APK) on by default, with -mobile's settings, at 0.6 with -desktop's too: -novr for the flat ride on the panel
        vr = Nri.isMobile() != 0;
        // -vrFade <0..1>: -vr's view held at that much of its brightness (0: black; -test then wants every pixel
        // black); -1: not given
        vrFade = -1.0;

        /** Whether ImGui draws (the HUD or the panel). */
        get ui(): boolean {
            return !this.noUi && !this.vrSim && !this.vr && (!this.test || this.hud);
        }

        // Registers the options with the sample (NRIFramework would reject them), then reads them.
        parse(sample: NriSample, argc: int, argv: Ref<string>) {
            for (let k = 0; k < RIDE_OPTION_NAMES.length; k++) {
                if (RIDE_OPTION_VALUES[k] > 0) {
                    sample.addExampleOptionWithValues(RIDE_OPTION_NAMES[k], RIDE_OPTION_VALUES[k]);
                } else {
                    sample.addExampleOption(RIDE_OPTION_NAMES[k]);
                }
            }
            sample.addExampleOption("-noshadows");
            sample.addExampleOptionWithValues("-frames", 1);
            sample.addExampleOption("-hud");
            sample.addExampleOption("-nohud");
            sample.addExampleOption("-noui");
            sample.addExampleOption("-nosound");
            sample.addExampleOption("-silentSound");
            sample.addExampleOption("-profile");
            sample.addExampleOptionWithValues("-scale", 1);
            sample.addExampleOption("-mobile");
            sample.addExampleOption("-desktop");
            sample.addExampleOptionWithValues("-msaa", 1);
            sample.addExampleOption("-vrSim");
            sample.addExampleOptionWithValues("-ipd", 1);
            sample.addExampleOption("-vrSimForceUnsupported");
            sample.addExampleOptionWithValues("-vrSimFov", 8);
            sample.addExampleOptionWithValues("-vrSimHead", 2);
            sample.addExampleOption("-vrSimSeat");
            sample.addExampleOption("-vrPoseDump");
            sample.addExampleOptionWithValues("-vrFade", 1);
            sample.addExampleOption("-vr");
            sample.addExampleOption("-novr");
            sample.addExampleOption("-nomirror");
            sample.addExampleOption("-mirrorForceVsync");
            for (let i = 1; i < argc; i++) {
                const arg = Nri.getArg(argc, argv, i);
                const values: string[] = [];
                for (let k = 1; k <= 3 && i + k < argc; k++) {
                    values.push(Nri.getArg(argc, argv, i + k));
                }
                const used = this.ride.rideOption(arg, values);
                if (used >= 0) {
                    i += used;
                } else if (arg == "-noshadows") {
                    this.noShadows = true;
                } else if (arg == "-test") {
                    this.test = true;
                } else if (arg == "-hud") {
                    this.hud = true;
                } else if (arg == "-nohud") {
                    this.noHud = true;
                } else if (arg == "-noui") {
                    this.noUi = true;
                } else if (arg == "-silentSound") {
                    this.silentSound = true;
                } else if (arg == "-nosound") {
                    this.noSound = true;
                } else if (arg == "-profile") {
                    this.profile = true;
                } else if (arg == "-nomirror") {
                    this.noMirror = true;
                } else if (arg == "-mirrorForceVsync") {
                    this.mirrorForceVsync = true;
                } else if (arg == "-mobile") {
                    this.mobile = true;
                } else if (arg == "-desktop") {
                    this.mobile = false;
                } else if (arg == "-vr") {
                    this.vr = true;
                } else if (arg == "-novr") {
                    this.vr = false;
                } else if (arg == "-scale" && i + 1 < argc) {
                    this.scale = Math.max(0.25, parseFloat(Nri.getArg(argc, argv, i + 1)));
                    i++;
                } else if (arg == "-msaa" && i + 1 < argc) {
                    this.msaa = Math.max(1, parseInt(Nri.getArg(argc, argv, i + 1)));
                    i++;
                } else if (arg == "-vrSim") {
                    this.vrSim = true;
                } else if (arg == "-ipd" && i + 1 < argc) {
                    this.ipd = Math.max(0.0, parseFloat(Nri.getArg(argc, argv, i + 1)));
                    i++;
                } else if (arg == "-vrSimForceUnsupported") {
                    this.vrSimForceUnsupported = true;
                } else if (arg == "-vrSimFov" && i + 8 < argc) {
                    this.vrSimFov = [];
                    for (let k = 1; k <= 8; k++) {
                        this.vrSimFov.push(parseFloat(Nri.getArg(argc, argv, i + k)));
                    }
                    i += 8;
                } else if (arg == "-vrSimSeat") {
                    this.vrSimSeat = true;
                } else if (arg == "-vrPoseDump") {
                    this.vrPoseDump = true;
                } else if (arg == "-vrFade" && i + 1 < argc) {
                    this.vrFade = Math.min(1.0, Math.max(0.0, parseFloat(Nri.getArg(argc, argv, i + 1))));
                    i++;
                } else if (arg == "-vrSimHead" && i + 2 < argc) {
                    this.vrSimHead = [parseFloat(Nri.getArg(argc, argv, i + 1)), parseFloat(Nri.getArg(argc, argv, i + 2))];
                    i += 2;
                } else if (arg == "-frames" && i + 1 < argc) {
                    this.testFrames = Math.max(1, parseInt(Nri.getArg(argc, argv, i + 1)));
                    i++;
                }
            }
            if (this.vr) {
                // the place it starts in: the window seat, or with -shot the cab or the lineside; no director
                this.ride.shot = placeShot(placeOfShot(this.ride.shot));
                this.ride.director = false;
                if (this.scale < 0.0) {
                    this.scale = this.mobile || Nri.isMobile() != 0 ? 0.6 : 1.0;
                }
            }
            this.scale = Math.min(this.vr ? 2.0 : 1.0, this.scale);
            this.ride.finish();
            if (this.scale < 0.0) {
                this.scale = this.mobile ? 0.5 : 1.0;
            }
            if (this.msaa < 0) {
                this.msaa = this.mobile ? 1 : 4;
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
    let retainedActiveCallbacks: NriActiveCallback[] = [];

    // -test: sky above, ground below: neither black, and not the same.
    // A copy of the numbers (-mm=own: a member's array is only borrowed, so storing or returning it needs its own)
    function copyNumbers(a: number[]): number[] {
        const out: number[] = [];
        for (let i = 0; i < a.length; i++) {
            out.push(a[i]);
        }
        return out;
    }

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

    // -test -vr -vrFade 0: every pixel black, in both eyes.
    function checkBlack(pixels: int[]) {
        if (pixels.length == 0) {
            return "cannot read the back buffer";
        }
        let lit = 0;
        for (let i = 0; i < pixels.length; i++) {
            if ((pixels[i] & 0xFFFFFF) != 0) {
                lit++;
            }
        }
        return lit == 0 ? "" : `-vrFade 0: ${lit} pixels aren't black`;
    }

    // -test -vrSim: each eye's half as checkFrame checks a frame; with the eyes the same (-ipd 0, their angles
    // alike: `same`) the halves the same, pixel for pixel (the right eye drawn from the left eye's place, with
    // its constants and layer).
    function checkVrFrame(pixels: int[], width: int, height: int, same: boolean) {
        if (pixels.length == 0) {
            return "cannot read the back buffer";
        }
        const half: int = Math.floor(width / 2);
        for (let eye = 0; eye < 2; eye++) {
            const eyePixels: int[] = [];
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < half; x++) {
                    eyePixels.push(pixels[y * width + eye * half + x]);
                }
            }
            const failure = checkFrame(eyePixels, half, height);
            if (failure != "") {
                return `${eye == 0 ? "left" : "right"} eye: ${failure}`;
            }
        }
        if (same) {
            let differing = 0;
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < half; x++) {
                    if ((pixels[y * width + x] & 0xFFFFFF) != (pixels[y * width + half + x] & 0xFFFFFF)) {
                        differing++;
                    }
                }
            }
            console.log(`Eyes: ${differing} pixels differ`);
            if (differing != 0) {
                return `-ipd 0: ${differing} pixels differ between the eyes`;
            }
        }
        return "";
    }

    // -test -hud: the hour in the top left corner, in the HUD's ink (#f6ecda, within 10 a channel): the stills
    // give some 360 such pixels there, a frame without the HUD none.
    function checkHud(pixels: int[], width: int, height: int) {
        const e: int = Math.floor(Math.min(34.0, Math.max(16.0, width * 0.024)));
        let ink = 0;
        for (let y = e; y < e + 45 && y < height; y++) {
            for (let x = e; x < e + 90 && x < width; x++) {
                const p = pixels[y * width + x];
                if (Math.abs((p & 0xFF) - 0xf6) <= 10 && Math.abs(((p >> 8) & 0xFF) - 0xec) <= 10 && Math.abs(((p >> 16) & 0xFF) - 0xda) <= 10) {
                    ink++;
                }
            }
        }
        console.log(`HUD: ${ink} ink pixels at the hour`);
        return ink < 150 ? "the HUD's hour is not there" : "";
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

    class GoldenLine extends RideCore {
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
        // -vrSim: both eyes in one multiview pass, side by side in the window; -ipd <m>: the eyes' distance apart
        private stereo = false;
        private ipd: number = 0.063;
        private vrSimForceUnsupported = false;
        private vrSimFov: number[] = [];
        private vrSimHead: number[] = [];
        private vrSimSeat = false;
        private vrPoseDump = false;
        // the place's anchor (-vr; -vrSimSeat: the window seat's), and where the player stands at the lineside
        private anchor = new PlaceAnchor();
        private standing = new ShotPose();
        // -vr: OpenXR; the views of the frame (Nri_XrViews: 11 floats an eye), the head's recentre (once, on the
        // first views), each swapchain image's two layers as colour attachments (image i's eye k at 2i + k), the
        // swapchain's size, -test's read-back layers, the frames rendered, and whether the session has lost the
        // focus (the ride and the sound held)
        private vr = false;
        private xrViewFloats: f32[] = [];
        private recentre = new Recentre();
        private xrAttachments: NriDescriptor[] = [];
        private xrWidth: int = 0;
        private xrHeight: int = 0;
        private xrReadbackBuffers: NriBuffer[] = [];
        private xrRowPitch: int = 0;
        private xrRendered: int = 0;
        private held = false;
        private xrIdle: int = 0;
        private xrExitLogged = false;
        private poseFrame: int = 0;
        // -vr: the change of place, the cameraman's cuts when it was asked for and when the head was last recentred,
        // how much of the view shows (1 all, 0 black), and -vrFade
        private fade = new PlaceFade();
        private fadeCuts: int = 0;
        private recentredCuts: int = 0;
        private fadeLevel = 1.0;
        private vrFade = -1.0;
        // the turn stick, and the turn it asked for since the last views (radians, positive to the left)
        private snapTurn = new SnapTurn();
        private turnBy = 0.0;
        // -vrSim: the eyes' views this frame (updateEyeViews), and the frustum holding both (cullEye; its
        // half-angles' tangents, its vertical field of view in degrees)
        private eyeViews: EyeView[] = [];
        private cullApex: number[] = [0.0, 0.0, 0.0];
        private cullTanX = 1.0;
        private cullTanY = 1.0;
        private cullFov = 60.0;
        private cullRight: number[] = [1.0, 0.0, 0.0];
        private cullUp: number[] = [0.0, 1.0, 0.0];
        private cullForward: number[] = [0.0, 0.0, -1.0];
        // why the example can't run as asked (a -test then reports SKIPPED, 77)
        private unsupportedReason: string = "";
        private readbackBuffer: NriBuffer | null = null;
        private rowPitch: int = 0;
        private readbackFormat: NriFormat = 0;

        // The hour, the camera (the ride: RideCore).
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
        // the HUD and photo mode (hud.js), and whether ImGui draws (it, and the panel)
        private readonly hud: NriHud = new NriHud(shTrainLength());
        // the soundtrack (audio/index.js), fed after each frame is submitted, from the steam's frame
        private readonly sound: Sound;
        private soundFrame = new SoundFrame();
        private ui = false;
        private uiReady = false;
        // (the faces are loaded on the HUD's first frame, not in initialize: after that call -mm=own takes the
        // borrow of this.device there as ended, TSLANG_ISSUES 259)
        private facesLoaded = false;
        private mirrorConstants: f32[] = [];
        private tod: TimeOfDay;
        private originZ: number = 0.0;
        // the clouds' drift (main.js)
        private cloudShiftX = 0.0;
        private cloudShiftY = 0.0;
        // the eye's adaptation to the dark of a bore (main.js's exposureAdapt), snapped on a cut
        private exposureAdapt = 1.0;
        // the shot's own extra exposure and glare (main.js's dazzle and rig.glare)
        private dazzle = 0.0;
        private shotGlare = 0.0;
        // the cameraman's cut count as of the last frame drawn
        private renderedCuts: int = -1;
        // the chunk being built a piece a frame (streamChunks)
        private chunkJob: ChunkJob | null = null;
        // this frame's place the director is about to send the train to (true z; NaN: none), and when the frame's
        // time for building the world ahead runs out (Date.now()'s): the structures build a step in it (record)
        private elsewhereZ = NaN;
        private streamDeadline = NaN;
        // the chunks dropped, kept until the frames that drew them are done (their frame index)
        private droppedChunks: ChunkMesh[] = [];
        private droppedAt: int[] = [];
        private queuedFrameNum: int = 1;
        private noShadows = false;
        private testFrames: int = TEST_FRAMES;
        // this frame's: everything streamed in at once, the train's front buffer (advanceRide)
        private urgent = false;
        private sFront = 0.0;
        private time: number = 0.0;
        // the left button held: a drag looking about, from where the cursor was last frame (pollInput)
        private dragging = false;
        private dragStarted = false;
        private dragX = 0.0;
        private dragY = 0.0;
        // where the press was, how far it has wandered since (a click or a drag), and whether it began on the
        // HUD's buttons or the panel (no drag then)
        private pressX = 0.0;
        private pressY = 0.0;
        private pressMoved = 0.0;
        private pressTaken = false;
        // the look the drags gave (radians, for the test's log)
        private lookX = 0.0;
        private lookY = 0.0;
        private constants: f32[] = [];
        // -vrSim: each eye's Globals (setEyeConstants), written one after the other into the frame's own copy
        private eyeConstants: f32[][] = [];
        // -vrSim: the Globals seen from cullEye (the trees' culling, the grass's placing, the shadow cascades' fit)
        private cullConstants: f32[] = [];
        private pushConstants: f32[] = [0.0, 0.0, 0.0, 0.0];
        // whether the mirror image was ever drawn (else cleared once: the water reads it)
        private mirrorCleared = false;

        // Layouts, pipelines, the pool and the shared resources.
        private drawLayout: NriPipelineLayout | null = null;
        private envLayout: NriPipelineLayout | null = null;
        private tonemapLayout: NriPipelineLayout | null = null;
        private terrainPipeline: NriPipeline | null = null;
        private skyPipeline: NriPipeline | null = null;
        // (the ground and the sky into the single-sampled mirror when the scene is multisampled)
        private terrainMirrorPipeline: NriPipeline | null = null;
        private skyMirrorPipeline: NriPipeline | null = null;
        // (-vrSim: the ground and the sky for both eyes in the scene pass)
        private terrainMvPipeline: NriPipeline | null = null;
        private skyMvPipeline: NriPipeline | null = null;
        private envPipeline: NriPipeline | null = null;
        private tonemapPipeline: NriPipeline | null = null;
        // (the scene smaller than the output: the image sampled, not loaded)
        private tonemapScaledPipeline: NriPipeline | null = null;
        // -scale, and the scene's size: the HDR image, its depth, the bloom's and the mirror's from it
        private renderScale = 1.0;
        // -mobile's settings
        private mobile = false;
        // -vr on the desktop, without -nomirror: the left eye in the window
        private windowMirrorOn = false;
        private windowMirror: Mirror = new Mirror();
        // -mobile: the shadow maps' side, the mirror's size (the scene's >> mirrorShift), and the far cascades in turn
        private shadowSize: int = SH_SIZE;
        private mirrorShift: int = 1;
        private alternateFar = false;
        // the cascades drawn this frame; a skipped one keeps the matrices it was last drawn with (keptRows), which
        // hold only while the floating origin stays where it was then (keptOrigin)
        private castNow: boolean[] = [true, true, true, true];
        private keptRows: f32[] = [];
        private keptOrigin = -1.0e30;
        private farTurn: int = 0;
        private sceneWidth: int = 1;
        private sceneHeight: int = 1;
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
        // -msaa: the scene's samples. Multisampled, the scene is drawn into hdrMS, resolved by
        // shaders/golden_line_resolve.hlsl into the image read after it (hdr); the multisampled target rests as a
        // color attachment, the depth (read by the steam) as a shader resource. The water's mirror is single
        // sampled (three's reflector), drawn by its own pipelines then.
        private msaa: int = 4;
        private samples: int = 1;
        private hdrMS: NriTexture | null = null;
        // -vrSim: both eyes' HDR images (layers 0 and 1), rendered by the multiview scene pass
        private hdrEyes: NriTexture | null = null;
        private hdrEyesAttachment: NriDescriptor | null = null;
        // -vrSim: each eye's layer of the depth, as an attachment (the motes) and the right eye's for the steam to read
        private depthEyeAttachments: NriDescriptor[] = [];
        private depthRightView: NriDescriptor | null = null;
        private hdrMSAttachment: NriDescriptor | null = null;
        private hdrMSView: NriDescriptor | null = null;
        private resolveLayout: NriPipelineLayout | null = null;
        private resolvePipeline: NriPipeline | null = null;
        private resolveSet: NriDescriptorSet | null = null;
        // The water's mirror image: half the frame's size (three's reflector, resolutionScale 0.5), its depth.
        private mirror: NriTexture | null = null;
        private mirrorDepth: NriTexture | null = null;
        private mirrorAttachment: NriDescriptor | null = null;
        private mirrorView: NriDescriptor | null = null;
        private mirrorDepthAttachment: NriDescriptor | null = null;
        private mirrorWidth: int = 1;
        private mirrorHeight: int = 1;

        private sample: NriSample;

        // -profile: timestamps after each pass (PROFILE_*), and the CPU's frame times summed alongside
        private profiler: NriGpuProfiler = new NriGpuProfiler();
        private profiling = false;
        private profilerReady = false;
        private profileCpu = 0.0;
        private profileFrames: int = 0;
        private wallFrames: int = 0;
        private wallSum = 0.0;
        private wallCount: int = 0;
        private wallWorst = 0.0;
        private wallHitches: int = 0;

        constructor(sample: NriSample, args: GoldenLineNriArgs) {
            super(args.ride);
            this.sample = new NriSample(sample.handle);
            this.noShadows = args.noShadows;
            this.testFrames = args.testFrames;
            this.profiling = args.profile;
            this.renderScale = args.scale;
            // (-vrSim: one sample a pixel for now; the scene's targets are 2-layer arrays)
            this.msaa = args.vrSim || args.vr ? 1 : args.msaa;
            this.stereo = args.vrSim || args.vr;
            this.vr = args.vr;
            this.vrFade = args.vrFade;
            this.cameraman.holdTrackside = args.vr;
            for (let i = 0; i < 22; i++) {
                this.xrViewFloats.push(<f32>0.0);
            }
            this.ipd = args.ipd;
            this.vrSimForceUnsupported = args.vrSimForceUnsupported;
            this.vrSimFov = copyNumbers(args.vrSimFov);
            this.vrSimHead = copyNumbers(args.vrSimHead);
            this.vrSimSeat = args.vrSimSeat;
            this.vrPoseDump = args.vrPoseDump;
            for (let k = 0; k < VR_EYES; k++) {
                const e: f32[] = [];
                for (let i = 0; i < G_FLOATS; i++) {
                    e.push(<f32>0.0);
                }
                this.eyeConstants.push(e);
            }
            for (let i = 0; i < G_FLOATS; i++) {
                this.cullConstants.push(<f32>0.0);
            }
            this.mobile = args.mobile;
            this.windowMirror.forceVsync = args.mirrorForceVsync;
            this.windowMirrorOn = args.vr && !args.noMirror && Nri.isMobile() == 0;
            if (args.mobile) {
                this.shadowSize = 1024;
                this.mirrorShift = 2;
                this.alternateFar = true;
            }
            this.shadowFit.size = this.shadowSize;
            for (let k = 0; k < SH_CASCADES * 16; k++) {
                this.keptRows.push(<f32>0.0);
            }
            this.ui = args.ui;
            this.sound = new Sound(!args.test && !args.noSound, args.silentSound);
            this.hud.enabled = args.ui && !args.noHud;
            this.hud.still = args.test && args.hud;
            this.tod = new TimeOfDay(args.ride.time);
            this.shadowsOn = !args.noShadows;
            if (args.ride.clock >= 0.0) {
                this.time = args.ride.clock;
            }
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
            this.beginRide();
        }

        // A point of vehicle k, and its up: the ride's camera may ride in the train.
        rideVehiclePoint(k: int, x: number, y: number, z: number): number[] {
            return this.train.vehiclePoint(k, x, y, z);
        }

        rideVehicleUp(k: int): number[] {
            return this.train.vehicleUp(k);
        }

        // Whether every chunk within [z - behind, z + ahead] and the water bodies there are on the GPU
        // (streamer.js's isReady).
        streamedAround(z: number, behind: number, ahead: number): boolean {
            const first: int = Math.floor((z - behind) / CHUNK_LEN);
            const last: int = Math.floor((z + ahead) / CHUNK_LEN);
            for (let index = first; index <= last; index++) {
                if (!this.hasChunk(index)) {
                    return false;
                }
            }
            return this.water.streamedAround(z, behind, ahead);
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
            const active: NriActiveCallback = this.onActive;
            retainedActiveCallbacks.push(active);
            this.sample.setActiveCallback(active);

            // (-vr: the loop goes on while the window isn't active, the session's frames must still be ended; -test
            // counts rendered frames, closing itself, as the session may become ready late)
            if (this.vr) {
                this.sample.setAlwaysActive(1);
            }
            let result = new NriSample(this.sample.handle).run(argc, argv, WINDOW_TITLE, this.vr ? XR_TEST_TURNS : this.testFrames);
            if (this.unsupportedReason != "") {
                const test = this.sample.isTest() != 0;
                console.log(test ? `Test SKIPPED: ${this.unsupportedReason}` : this.unsupportedReason);
                this.destroy();
                return test ? TEST_SKIPPED : 1;
            }
            if (result == 0 && this.profiling) {
                console.log(this.rideLine());
            }
            if (result == 0 && this.vr) {
                console.log(`Mirror: ${this.windowMirror.presented} frames presented`);
            }
            if (result == 0 && this.test) {
                console.log(`Ride: cuts ${this.cameraman.cuts}, jumps ${this.cameraman.jumps}, s ${this.s}, origin ${this.originZ}, chunks ${this.chunks.length}`);
                console.log(`Input: shot ${this.targetShot}, director ${this.director}, speed ${this.trainSpeed}, look ${this.lookX} ${this.lookY}, photo ${this.hud.photo}, sound ${this.sound.state}`);
                console.log(`Trees: ${this.trees.treeCount()}`);
                console.log(`Reeds: ${this.grass.reedCount()}`);
                console.log(this.water.describe());
                const pixels = this.readBack();
                let failure = this.vr && this.xrRendered == 0 ? "no frame was rendered (the session never ran)" : "";
                failure = failure != "" ? failure : this.vr && this.vrFade == 0.0 ? checkBlack(pixels) : this.stereo ? checkVrFrame(pixels, this.width, this.height,
                    this.ipd == 0.0 && this.vrSimFov.length != 8) : checkFrame(pixels, this.width, this.height);
                if (failure == "" && this.hud.still && !this.hud.photo && !this.director) {
                    failure = checkHud(pixels, this.width, this.height);
                }
                if (failure == "" && this.windowMirrorOn) {
                    failure = this.windowMirror.check(pixels, this.xrWidth, this.xrHeight, this.vrFade == 0.0);
                }
                console.log(failure == "" ? "Test PASSED" : `Test FAILED: ${failure}`);
                result = failure == "" ? 0 : 1;
            }
            this.destroy();
            return result;
        }

        // -vr: the session on the device, and both eyes' swapchain at -scale of the recommended size (the scene is
        // drawn at the swapchain's size: renderScale becomes 1), each image's layers as colour attachments.
        createXr(device: NriDevice): boolean {
            if (device.xrCreateSession(this.queue) == 0) {
                this.unsupportedReason = Nri.xrGetError();
                return false;
            }
            // (no larger than the runtime takes, the shape kept)
            const width = Nri.xrRecommendedWidth();
            const height = Nri.xrRecommendedHeight();
            const scale = Math.min(this.renderScale, Math.min(Nri.xrMaxWidth() / width, Nri.xrMaxHeight() / height));
            this.xrWidth = Math.max(16, Math.round(width * scale));
            this.xrHeight = Math.max(16, Math.round(height * scale));
            this.renderScale = 1.0;
            const images = Nri.xrCreateSwapchain(this.xrWidth, this.xrHeight);
            if (images == 0) {
                this.unsupportedReason = Nri.xrGetError();
                return false;
            }
            const format = Nri.xrSwapchainFormat();
            for (let i = 0; i < images; i++) {
                const texture = NriTexture.xrSwapchain(i);
                for (let k = 0; k < VR_EYES; k++) {
                    this.xrAttachments.push(texture.createColorAttachmentLayerView(format, k));
                }
            }
            console.log(`OpenXR: ${images} images of ${this.xrWidth} x ${this.xrHeight} an eye, ${this.mobile ? "mobile" : "desktop"} settings`);
            return true;
        }

        // -vr's window on the desktop: without it the ride goes on.
        createWindowMirror(queuedFrameNum: int) {
            const device = this.device;
            const layout = this.tonemapLayout;
            let ready = false;
            if (device && layout) {
                ready = this.windowMirror.init(this.sample, new NriDevice(device.handle), this.queue, this.shaders,
                    new NriPipelineLayout(layout.handle), queuedFrameNum);
            }
            this.windowMirrorOn = ready;
        }

        initialize(graphicsAPI: NriGraphicsAPI): int {
            if (this.vr) {
                // OpenXR's instance before the device: the device gets the Vulkan extensions it asks for
                if (graphicsAPI != NriGraphicsAPI.VK) {
                    this.unsupportedReason = "OpenXR: -vr renders with Vulkan only";
                    return 0;
                }
                if (Nri.xrCreateInstance("golden_line_nri_vr") != 0) {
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
            this.queue = device.getGraphicsQueue();
            this.test = this.sample.isTest() != 0;
            if (this.stereo && (graphicsAPI != NriGraphicsAPI.VK || device.supportsLayerMultiview() == 0 || this.vrSimForceUnsupported)) {
                this.unsupportedReason = graphicsAPI != NriGraphicsAPI.VK ? "-vrSim renders with Vulkan only"
                    : "The graphics device has no layer-based multiview";
                return 0;
            }
            if (this.vr && !this.createXr(device)) {
                return 0;
            }

            const queuedFrameNum = this.sample.getQueuedFrameNum();
            if (this.vr) {
                // the output is the headset's swapchain, its two layers side by side as -vrSim's window halves
                this.width = 2 * this.xrWidth;
                this.height = this.xrHeight;
                this.viewFormat = Nri.xrSwapchainFormat();
            } else {
                this.swapChain.init(this.sample, device, this.queue, true);
                this.width = this.swapChain.width();
                this.height = this.swapChain.height();
                this.viewFormat = this.swapChain.viewFormat();
            }
            this.frames.init(device, this.queue, queuedFrameNum);

            if (this.test && this.vr) {
                const alignment = device.getUploadBufferTextureRowAlignment();
                this.xrRowPitch = Math.floor((this.xrWidth * 4 + alignment - 1) / alignment) * alignment;
                for (let k = 0; k < VR_EYES; k++) {
                    this.xrReadbackBuffers.push(device.createReadbackBuffer(this.xrRowPitch * this.xrHeight));
                }
                this.readbackFormat = Nri.xrSwapchainFormat();
            } else if (this.test) {
                const alignment = device.getUploadBufferTextureRowAlignment();
                this.rowPitch = Math.floor((this.width * 4 + alignment - 1) / alignment) * alignment;
                this.readbackBuffer = device.createReadbackBuffer(this.rowPitch * this.height);
                this.readbackFormat = this.swapChain.format();
            }

            // The scene's samples: the most the device can draw both formats with, up to -msaa.
            const supported = device.getSupportedSampleCounts(HDR_FORMAT, DEPTH_FORMAT);
            let samples: int = 1;
            while (samples * 2 <= this.msaa && (supported & (samples * 2)) != 0) {
                samples = samples * 2;
            }
            this.samples = samples;
            this.trees.sampleCount = samples;
            this.water.sampleCount = samples;
            this.grass.sampleCount = samples;
            this.structures.sampleCount = samples;
            this.train.sampleCount = samples;
            this.steam.sampleCount = samples;
            this.birds.sampleCount = samples;
            this.motes.sampleCount = samples;
            this.trees.multiview = this.stereo;
            this.water.multiview = this.stereo;
            this.grass.multiview = this.stereo;
            this.structures.multiview = this.stereo;
            this.train.multiview = this.stereo;
            this.birds.multiview = this.stereo;
            // (the steam and the motes: drawn for each eye in turn, over its image, with its Globals and depth)
            this.steam.stereo = this.stereo;
            this.motes.stereo = this.stereo;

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
            if (this.windowMirrorOn) {
                this.createWindowMirror(queuedFrameNum);
            }
            // The HUD's words and the panel (ImGui), and its shapes' pass: its target comes with the frame's size.
            if (this.ui) {
                if (this.sample.initImgui(device) == 0) {
                    console.log("Cannot initialize ImGui");
                    return 0;
                }
                this.uiReady = true;
                if (!this.hud.init(device, this.shaders, this.viewFormat, queuedFrameNum)) {
                    return 0;
                }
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
            const depthRightView = this.depthRightView;
            if (depthRightView) {
                this.steam.setRightDepth(depthRightView);
            }
            // The flocks in the sky, and the dust in the camera coach's sunbeams
            if (!this.birds.init(device, this.queue, this.shaders, constantBuffer, this.constantStride, COPIES, COPY_MAIN, queuedFrameNum,
                HDR_FORMAT, DEPTH_FORMAT)) {
                return 0;
            }
            if (!this.motes.init(device, this.queue, this.shaders, constantBuffer, this.constantStride, COPIES, COPY_MAIN, queuedFrameNum,
                HDR_FORMAT, DEPTH_FORMAT)) {
                return 0;
            }
            this.queuedFrameNum = queuedFrameNum;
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
                const texture = device.createSampledDepthTexture(this.queue, this.shadowSize, this.shadowSize, SHADOW_FORMAT);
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
            // (-vrSim: room for both eyes' Globals in every copy, the right eye's after the left's: the scene pass's
            // multiview shaders read both, the others the first)
            this.constantStride = this.stereo ? 2 * GLOBALS_SIZE : 512;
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
            for (let mv = 0; mv < (this.stereo ? 2 : 1); mv++) {
                const terrain = NriPipelineDesc.create();
                let terrainLoaded = addSceneShader(terrain, NriShaderStage.Vertex, shaders, "terrain_vs", "", mv == 1);
                terrainLoaded = terrainLoaded && addSceneShader(terrain, NriShaderStage.Pixel, shaders, "terrain_ps", "", mv == 1);
                terrain.addVertexAttribute("POSITION", NriFormat.RGB32_SFLOAT, 0);
                terrain.addVertexAttribute("NORMAL", NriFormat.RGB32_SFLOAT, 12);
                terrain.addVertexAttribute("COLOR", NriFormat.RGB32_SFLOAT, 24);
                terrain.addVertexAttribute("WEIGHTS", NriFormat.RGBA32_SFLOAT, 36);
                terrain.addVertexAttribute("EXTRA", NriFormat.RGBA32_SFLOAT, 52);
                terrain.addVertexAttribute("FIELD", NriFormat.RG32_SFLOAT, 68);
                terrain.setColor(HDR_FORMAT, NriColorWrite.RGBA);
                terrain.setDepth(DEPTH_FORMAT, NriCompareOp.Greater, 1, 0);
                terrain.setCullMode(NriCullMode.None);
                terrain.setSampleCount(this.samples);
                const terrainPipeline = terrainLoaded ? device.createPipelineFromDesc(drawLayout, terrain) : null;
                if (mv == 1) {
                    // (-vrSim: both eyes in the scene pass)
                    this.terrainMvPipeline = terrainPipeline;
                } else {
                    this.terrainPipeline = terrainPipeline;
                    if (terrainLoaded && this.samples > 1) {
                        terrain.setSampleCount(1);
                        this.terrainMirrorPipeline = device.createPipelineFromDesc(drawLayout, terrain);
                    }
                }
                terrain.destroy();
            }
            let loaded = true;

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
            for (let mv = 0; mv < (this.stereo ? 2 : 1); mv++) {
                const sky = NriPipelineDesc.create();
                let skyLoaded = addSceneShader(sky, NriShaderStage.Vertex, shaders, "sky_vs", "", mv == 1);
                skyLoaded = skyLoaded && addSceneShader(sky, NriShaderStage.Pixel, shaders, "sky_ps", "", mv == 1);
                sky.setColor(HDR_FORMAT, NriColorWrite.RGBA);
                sky.setDepth(DEPTH_FORMAT, NriCompareOp.GreaterEqual, 0, 0);
                sky.setSampleCount(this.samples);
                sky.setCullMode(NriCullMode.None);
                const skyPipeline = skyLoaded ? device.createPipelineFromDesc(drawLayout, sky) : null;
                if (mv == 1) {
                    this.skyMvPipeline = skyPipeline;
                } else {
                    this.skyPipeline = skyPipeline;
                    if (skyLoaded && this.samples > 1) {
                        sky.setSampleCount(1);
                        this.skyMirrorPipeline = device.createPipelineFromDesc(drawLayout, sky);
                    }
                }
                sky.destroy();
            }

            this.envPipeline = device.createComputePipeline(envLayout, `${shaders}env_cs.bin`, "env_cs");

            const tonemap = NriPipelineDesc.create();
            loaded = tonemap.addShader(NriShaderStage.Vertex, `${shaders}tonemap_vs.bin`, "tonemap_vs") != 0;
            loaded = loaded && tonemap.addShader(NriShaderStage.Pixel, `${shaders}tonemap_ps.bin`, "tonemap_ps") != 0;
            tonemap.setColor(this.viewFormat, NriColorWrite.RGBA);
            tonemap.setCullMode(NriCullMode.None);
            this.tonemapPipeline = loaded ? device.createPipelineFromDesc(tonemapLayout, tonemap) : null;
            tonemap.destroy();
            // (-vrSim too: it reads by where in the viewport, each eye's half)
            if (this.renderScale < 1.0 || this.stereo) {
                const scaled = NriPipelineDesc.create();
                loaded = scaled.addShader(NriShaderStage.Vertex, `${shaders}tonemap_scaled_vs.bin`, "tonemap_scaled_vs") != 0;
                loaded = loaded && scaled.addShader(NriShaderStage.Pixel, `${shaders}tonemap_scaled_ps.bin`, "tonemap_scaled_ps") != 0;
                scaled.setColor(this.viewFormat, NriColorWrite.RGBA);
                scaled.setCullMode(NriCullMode.None);
                this.tonemapScaledPipeline = loaded ? device.createPipelineFromDesc(tonemapLayout, scaled) : null;
                scaled.destroy();
                if (!this.tonemapScaledPipeline) {
                    console.log("Cannot create the scaled tone mapping: -scale off");
                    this.renderScale = 1.0;
                }
            }

            // The resolve of a multisampled target (t0) into its single-sampled image.
            if (this.samples > 1) {
                const resolveDesc = NriPipelineLayoutDesc.create();
                resolveDesc.addRange(0, 0, 1, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
                const resolveLayout = device.createPipelineLayoutFromDesc(resolveDesc);
                resolveDesc.destroy();
                this.resolveLayout = resolveLayout;
                if (!resolveLayout) {
                    return false;
                }
                const resolve = NriPipelineDesc.create();
                loaded = resolve.addShader(NriShaderStage.Vertex, `${shaders}resolve_resolve_vs.bin`, "resolve_vs") != 0;
                loaded = loaded && resolve.addShader(NriShaderStage.Pixel, `${shaders}resolve_resolve_ps.bin`, "resolve_ps") != 0;
                resolve.setColor(HDR_FORMAT, NriColorWrite.RGBA);
                resolve.setCullMode(NriCullMode.None);
                this.resolvePipeline = loaded ? device.createPipelineFromDesc(resolveLayout, resolve) : null;
                resolve.destroy();
                if (!this.resolvePipeline) {
                    console.log("Cannot create the resolve's pipeline");
                    return false;
                }
            }

            if (!this.terrainPipeline || !this.terrainShadowPipeline || !this.skyPipeline || !this.envPipeline || !this.tonemapPipeline
                || (this.samples > 1 && (!this.terrainMirrorPipeline || !this.skyMirrorPipeline))
                || (this.stereo && (!this.terrainMvPipeline || !this.skyMvPipeline))) {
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
            // (and the two resolves')
            const pool = device.createDescriptorPoolWithBuffers(9 * q + 1, 9 * q, 9 * q, 19 * q + 1, 0, 6 * q, q, 0);
            this.descriptorPool = pool;
            if (!pool) {
                return false;
            }
            const resolveLayout = this.resolveLayout;
            if (resolveLayout) {
                this.resolveSet = pool.allocateDescriptorSet(resolveLayout, 0, 0);
                if (!this.resolveSet) {
                    return false;
                }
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
            // (-vrSim: each eye half the window)
            this.sceneWidth = Math.max(1, Math.round((this.stereo ? Math.floor(this.width / 2) : this.width) * this.renderScale));
            this.sceneHeight = Math.max(1, Math.round(this.height * this.renderScale));
            const samples = this.samples;
            const hdr = device.createRenderTargetTexture(this.queue, this.sceneWidth, this.sceneHeight, HDR_FORMAT);
            // (read by the steam, which softens against it: in ShaderResource outside the passes that render into it;
            // -vrSim: a layer each eye)
            const depth = this.stereo
                ? device.createLayeredSampledDepthTexture(this.queue, this.sceneWidth, this.sceneHeight, VR_EYES, DEPTH_FORMAT)
                : samples > 1
                ? device.createSampledMultisampledDepthTexture(this.queue, this.sceneWidth, this.sceneHeight, DEPTH_FORMAT, samples)
                : device.createSampledDepthTexture(this.queue, this.sceneWidth, this.sceneHeight, DEPTH_FORMAT);
            this.hdr = hdr;
            this.depth = depth;
            if (!hdr || !depth) {
                return false;
            }
            if (samples > 1) {
                const hdrMS = device.createMultisampledRenderTarget(this.queue, this.sceneWidth, this.sceneHeight, HDR_FORMAT, samples);
                if (!hdrMS) {
                    return false;
                }
                this.hdrMSAttachment = hdrMS.createColorAttachmentView(HDR_FORMAT);
                const hdrMSView = hdrMS.createView(HDR_FORMAT);
                const resolveSet = this.resolveSet;
                if (!hdrMSView || !resolveSet) {
                    return false;
                }
                resolveSet.updateDescriptor(0, 0, hdrMSView);
                this.hdrMSView = hdrMSView;
                this.hdrMS = hdrMS;
            }
            if (this.stereo) {
                // both eyes' HDR images, a layer each: the scene pass renders them, each is copied into hdr for the
                // glow and the tone mapping
                const hdrEyes = device.createLayeredRenderTargetTexture(this.queue, this.sceneWidth, this.sceneHeight, VR_EYES, HDR_FORMAT);
                if (!hdrEyes) {
                    return false;
                }
                this.hdrEyes = hdrEyes;
                this.hdrEyesAttachment = hdrEyes.createColorAttachmentView(HDR_FORMAT);
                for (let k = 0; k < VR_EYES; k++) {
                    this.depthEyeAttachments.push(depth.createDepthAttachmentLayerView(DEPTH_FORMAT, k));
                }
                this.depthRightView = depth.createLayerView(DEPTH_FORMAT, 1);
                const depthRightView = this.depthRightView;
                if (this.steamReady && depthRightView) {
                    this.steam.setRightDepth(depthRightView);
                }
            }
            this.hdrAttachment = hdr.createColorAttachmentView(HDR_FORMAT);
            this.hdrView = hdr.createView(HDR_FORMAT);
            this.depthAttachment = depth.createDepthAttachmentView(DEPTH_FORMAT);
            // (-vrSim: the left eye's layer, for what reads one image)
            this.depthView = this.stereo ? depth.createLayerView(DEPTH_FORMAT, 0) : depth.createView(DEPTH_FORMAT);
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
                    if (!this.bloom.createTargets(device, this.queue, view, this.sceneWidth, this.sceneHeight)) {
                        return false;
                    }
                    for (const queuedFrame of this.queuedFrames) {
                        this.bloom.bindGlow(queuedFrame.tonemapSet, 1, 1);
                    }
                }
            }
            this.mirrorWidth = Math.max(1, this.sceneWidth >> this.mirrorShift);
            this.mirrorHeight = Math.max(1, this.sceneHeight >> this.mirrorShift);
            // (single sampled whatever the scene's samples: three's reflector)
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
            if (this.uiReady && !this.hud.createTarget(device, this.queue, this.width, this.height)) {
                return false;
            }
            return true;
        }

        destroySizedTargets() {
            this.bloom.releaseTargets();
            this.hud.releaseTarget();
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
            destroyDescriptor(this.hdrMSAttachment);
            destroyDescriptor(this.hdrMSView);
            destroyTexture(this.hdrMS);
            destroyDescriptor(this.hdrEyesAttachment);
            destroyTexture(this.hdrEyes);
            for (const attachment of this.depthEyeAttachments) {
                attachment.destroy();
            }
            this.depthEyeAttachments = [];
            destroyDescriptor(this.depthRightView);
            this.depthRightView = null;
            this.hdrEyesAttachment = null;
            this.hdrEyes = null;
            this.hdrMSAttachment = null;
            this.hdrMSView = null;
            this.hdrMS = null;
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

        // The frame's step in seconds: the last frame's duration (the Donut example's elapsed time), at most
        // MAX_FRAME_DT (the first frame after a pause, onActive, would take the whole pause); a 60th in a -test
        // (the same frames on any machine), rounded to a float as Donut's Animate(float) hands it to the Donut
        // example: the plume's substeps are ceil(dt / PLM_SUBSTEP), 5 for the float's 60th but 4 for the double's;
        // none while -clock holds the clock (a still).
        frameDt(): number {
            return this.ride.clock >= 0.0 || this.held ? 0.0 : this.test ? Math.fround(1.0 / 60.0) : Math.min(this.sample.getFrameTime(), MAX_FRAME_DT);
        }

        // The engine's steam for this frame (the Donut example's updateSteam): the camera, the hour's light,
        // the engine; on the first frame the plume is built as if the engine had been running all along.
        updateSteam(commandBuffer: NriCommandBuffer, slot: int, cut: boolean) {
            this.fillSteamFrame(this.time, this.frameDt(), cut, this.sceneWidth, this.sceneHeight);
            this.steam.update(commandBuffer, slot, this.steamLight, this.sceneWidth, this.sceneHeight);
        }

        // A step of a composed take's lead-in (main.js's composeNow steps the effects too; the Donut example's
        // composeStep): the train, the camera, the plume and the flocks moved on, on the CPU, as a frame would
        // (the take's first frame uploads them).
        composeStep(dt: number, ago: number) {
            const time = this.time - ago;
            const sFront = this.trainFront();
            this.sFront = sFront;
            this.train.place(sFront, time, this.trainSpeed, dt, this.tod.numbers[LAMPS], dt == 0.0);
            this.placeCamera();
            this.originZ = Math.floor(this.focusZ() / ORIGIN_STEP) * ORIGIN_STEP;
            this.updateConstants();
            if (this.steamCut) {
                this.birdsCut = true;
            }
            // (the size only places what is drawn on the screen: the plume's field, the sun, the birds' fading
            // against the train, all drawn again on the take's first frame)
            this.fillSteamFrame(time, dt, this.steamCut, COMPOSE_WIDTH, COMPOSE_HEIGHT);
            this.steamCut = false;
            this.steam.prepare(this.steamLight, COMPOSE_WIDTH, COMPOSE_HEIGHT);
            // the flocks after the plume, as effects/index.js's update (scattered at the jump)
            this.fillBirdView(dt, this.birdsCut, COMPOSE_WIDTH, COMPOSE_HEIGHT);
            this.birdsCut = false;
            this.birds.prepare();
        }

        // The steam's frame and light (updateSteam's, at the given time and step, for a screen of the given size).
        fillSteamFrame(time: number, dt: number, cut: boolean, width: int, height: int) {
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
            const up = this.cameraUp;
            let rx = fy * up[2] - fz * up[1];
            let ry = fz * up[0] - fx * up[2];
            let rz = fx * up[1] - fy * up[0];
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
            steam.tanX = steam.tanY * (this.stereo ? this.centreAspect() : width / height);
            steam.setDepthRange(this.near / (Z_FAR - this.near), this.near * Z_FAR / (Z_FAR - this.near));
            f.time = time;
            f.dt = dt;
            f.sFront = this.sFront;
            f.speed = this.trainSpeed;
            f.interior = this.view == VIEW_SEAT;
            f.aerialShot = this.inspect || this.cameraman.shot == SHOT_DRONE;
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
            l.dazzle = this.dazzle;
        }

        // The flocks for this frame (the Donut example's updateBirds), seen from the steam's camera; scattered into
        // view after a cut.
        updateBirds(slot: int, cut: boolean) {
            this.fillBirdView(this.frameDt(), cut, this.sceneWidth, this.sceneHeight);
            this.birds.update(slot);
        }

        // The birds' view of this frame, from the steam's frame (fillSteamFrame first), and the flocks scattered
        // into it after a cut (updateBirds', at the given step, for a screen of the given size).
        fillBirdView(dt: number, cut: boolean, width: int, height: int) {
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
            v.aspect = width / height;
            v.height = height;
            v.originZ = this.originZ;
            v.dt = dt;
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
            v.height = this.sceneHeight;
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

        // A frame's wall-clock time (NRIFramework's timer, ms), into -profile's ride summary.
        wall(ms: number) {
            this.wallFrames++;
            if (this.wallFrames <= PROFILE_WARMUP) {
                return;
            }
            this.wallSum += ms;
            this.wallCount++;
            this.wallWorst = Math.max(this.wallWorst, ms);
            if (ms > PROFILE_HITCH_MS) {
                this.wallHitches++;
            }
        }

        // -profile's ride summary: the wall clock's frames after the first PROFILE_WARMUP.
        rideLine(): string {
            const average = this.wallCount > 0 ? formatFixed(this.wallSum / this.wallCount, 3) : "-";
            const worst = this.wallCount > 0 ? formatFixed(this.wallWorst, 3) : "-";
            return `Profile ride ${this.width}x${this.height}: ${this.wallCount} frames, wall ${average} ms average, ${worst} ms worst, ${this.wallHitches} over ${PROFILE_HITCH_MS} ms; ${this.cameraman.cuts} cuts, ${this.cameraman.jumps} jumps`;
        }

        // Keeps the chunks about the camera on the GPU, and about elsewhereZ (NaN: none; the place the director
        // is about to send the train to, streamer.js's second focus): those within [cameraZ - nowBehind,
        // cameraZ + nowAhead] at once (all of them at the start and for a test still; after a jump what the
        // director waited for), the rest a piece at a time until `deadline` (Date.now()'s), nearest first, those
        // about the camera before those about elsewhereZ. (The Donut example's streamChunks; the chunks dropped
        // are destroyed once the frames that drew them are done.)
        streamChunks(frameIndex: int, cameraZ: number, elsewhereZ: number, nowBehind: number, nowAhead: number, deadline: number) {
            this.destroyDroppedChunks(frameIndex);
            const two = elsewhereZ == elsewhereZ;
            // Drop the chunks well out of reach of both.
            // (compacted in place: kept chunks are swapped down, the rest popped off the end into the dropped)
            let kept = 0;
            for (let k = 0; k < this.chunks.length; k++) {
                const index = this.chunks[k].index;
                const z = (index + 0.5) * CHUNK_LEN;
                const nearCamera = z > cameraZ - BEHIND - KEEP_MARGIN && z < cameraZ + AHEAD + KEEP_MARGIN;
                const nearElsewhere = two && z > elsewhereZ - BEHIND - KEEP_MARGIN && z < elsewhereZ + AHEAD + KEEP_MARGIN;
                if (!nearCamera && !nearElsewhere) {
                    this.trees.removeChunk(index);
                    this.grass.removeChunk(index);
                    this.train.removeChunk(index);
                    this.structures.removeChunk(index);
                } else {
                    if (kept != k) {
                        [this.chunks[kept], this.chunks[k]] = [this.chunks[k], this.chunks[kept]];
                    }
                    kept++;
                }
            }
            while (this.chunks.length > kept) {
                const chunk = this.chunks.pop();
                if (chunk) {
                    this.droppedChunks.push(chunk);
                    this.droppedAt.push(frameIndex);
                }
            }
            // (a chunk being built that neither wants any more is given up)
            const pending = this.chunkJob;
            if (pending && !this.wantsChunk(pending.index, cameraZ) && !(two && this.wantsChunk(pending.index, elsewhereZ))) {
                this.chunkJob = null;
            }
            // Those needed now, nearest first.
            if (nowAhead >= 0.0) {
                for (;;) {
                    const best = this.missingChunk(cameraZ, nowBehind, nowAhead);
                    if (best < 0) {
                        break;
                    }
                    this.buildChunk(best);
                }
                // (all of them: nothing else that frame, as before)
                if (nowBehind >= BEHIND && nowAhead >= AHEAD) {
                    return;
                }
            }
            // The rest a piece at a time.
            for (;;) {
                if (Date.now() >= deadline) {
                    break;
                }
                if (!this.chunkJob) {
                    let best = this.missingChunk(cameraZ, BEHIND, AHEAD);
                    if (best < 0 && two) {
                        best = this.missingChunk(elsewhereZ, BEHIND, AHEAD);
                    }
                    if (best < 0) {
                        break;
                    }
                    this.chunkJob = new ChunkJob(this.world, best);
                }
                if (this.stepChunkJob()) {
                    let job: ChunkJob | null = null;
                    [job, this.chunkJob] = [this.chunkJob, job];
                    if (job) {
                        this.commitChunk(job);
                    }
                    // (one chunk goes in a frame: its uploads are the frame's largest piece)
                    break;
                }
            }
        }

        // A piece of the chunk being built; true once only its commit is left.
        stepChunkJob(): boolean {
            // (taken out of its place for the step, and put back)
            let job: ChunkJob | null = null;
            [job, this.chunkJob] = [this.chunkJob, job];
            if (!job) {
                return false;
            }
            const ready = job.step(this.world.value);
            this.chunkJob = job;
            return ready;
        }

        // Whether chunk `index` is within the streamed range about z.
        wantsChunk(index: int, z: number): boolean {
            return index >= Math.floor((z - BEHIND) / CHUNK_LEN) && index <= Math.floor((z + AHEAD) / CHUNK_LEN);
        }

        // The missing chunk within [z - behind, z + ahead] nearest to z (-1: none).
        missingChunk(z: number, behind: number, ahead: number): int {
            const first: int = Math.floor((z - behind) / CHUNK_LEN);
            const last: int = Math.floor((z + ahead) / CHUNK_LEN);
            let best = -1;
            let bestDistance = 1e30;
            for (let index = first; index <= last; index++) {
                if (this.hasChunk(index)) {
                    continue;
                }
                const distance = Math.abs((index + 0.5) * CHUNK_LEN - z);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    best = index;
                }
            }
            return best;
        }

        // The dropped chunks no frame in flight still draws.
        destroyDroppedChunks(frameIndex: int) {
            let kept = 0;
            for (let k = 0; k < this.droppedChunks.length; k++) {
                if (frameIndex - this.droppedAt[k] >= this.queuedFrameNum) {
                    this.droppedChunks[k].vertexBuffer.destroy();
                    this.droppedChunks[k].indexBuffer.destroy();
                } else {
                    if (kept != k) {
                        [this.droppedChunks[kept], this.droppedChunks[k]] = [this.droppedChunks[k], this.droppedChunks[kept]];
                        [this.droppedAt[kept], this.droppedAt[k]] = [this.droppedAt[k], this.droppedAt[kept]];
                    }
                    kept++;
                }
            }
            while (this.droppedChunks.length > kept) {
                this.droppedChunks.pop();
                this.droppedAt.pop();
            }
        }

        hasChunk(index: int): boolean {
            for (const chunk of this.chunks) {
                if (chunk.index == index) {
                    return true;
                }
            }
            return false;
        }

        // Builds chunk `index` at once (the one being built a piece at a time, if it is that one).
        buildChunk(index: int) {
            let job: ChunkJob | null = null;
            const pending = this.chunkJob;
            if (pending && pending.index == index) {
                [job, this.chunkJob] = [this.chunkJob, job];
            }
            if (!job) {
                job = new ChunkJob(this.world, index);
            }
            while (!job.step(this.world.value)) {
            }
            this.commitChunk(job);
        }

        // A built chunk goes in: its mesh uploaded, its trees planted, its grass, its track and lineside plan, the
        // train's view of it.
        commitChunk(job: ChunkJob) {
            const device = this.device;
            if (!device) {
                return;
            }
            const index = job.index;
            const shared = job.mesh;
            const ground = job.ground;
            if (!shared || !ground) {
                return;
            }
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
            this.trees.addChunkBuilt(index, mesh, job.trees.out);
            this.grass.addChunkFrom(index, shared, job.strip);
            // (its farm, if it has one, sited by the tree planting on the trees before any were cleared)
            this.structures.addChunkGround(index, shared, this.trees.farmSite(), ground);
            this.train.addChunk(index, shared);
        }

        private set4(offset: int, x: number, y: number, z: number, w: number) {
            this.set4To(this.constants, offset, x, y, z, w);
        }

        private set4To(c: f32[], offset: int, x: number, y: number, z: number, w: number) {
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
            const width = this.sceneWidth;
            const height = this.sceneHeight;
            const inside = this.structures.tunnelFactor(eye[0], eye[1], eye[2]);
            this.setCamera(c, eye, target);
            const tanY = Math.tan(deg(this.fov) / 2.0);
            const tanX = tanY * (this.stereo ? this.centreAspect() : width / height);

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
            // The valley mist lies about 33 m below the line at the ride's position.
            const rideZ = this.view != VIEW_OUTSIDE ? eye[2] : !this.inspect ? this.world.value.track.zOfS(this.s) : (this.ride.base >= 0.0 ? this.ride.base : eye[2]);
            this.set4(G_VALLEY, this.world.value.track.Y(rideZ) - 33.0, 1.0 / 19.0, 1.0 - inside * 0.9, p[CLOUD_AMOUNT]);
            this.setColor(G_CLOUD_LIT, C_CLOUD_LIT, 1.0, p[STARS]);
            this.setColor(G_CLOUD_SHADE, C_CLOUD_SHADE, 1.0, p[GROUND_FILL]);
            this.set4(G_CLOUD_SHIFT, this.cloudShiftX, this.cloudShiftY, 0.0, 0.0);
            this.setColor(G_GROUND_BOUNCE, C_HEMI_GROUND, 0.8, 0.0);
            const bounce = p[SUN_INTENSITY] * 0.036 * sunVisible;
            this.setColor(G_BOUNCE, C_SUN, bounce, 0.55 * (1.0 - 0.7 * inside));
            this.setColor(G_HEMI_SKY, C_HEMI_SKY, p[HEMI_INTENSITY] * (1.0 - 0.8 * inside), 0.0);
            this.setColor(G_HEMI_GROUND, C_HEMI_GROUND, p[HEMI_INTENSITY] * (1.0 - 0.8 * inside), 0.0);
            // The eye (main.js). Out of doors it opens wide in the dark of a bore and stays open until the
            // camera itself is out in the sun, so the daylight ahead burns out; then it closes over a second or
            // two. From a carriage seat the lamp-lit saloon is what the eye settles on, so it opens far less.
            const eyeTarget = this.view == VIEW_SEAT ? (1.0 + inside * 2.2) * 1.06 : 1.0 + this.structures.eyeDark * (EYE_OPEN - 1.0);
            if (this.snapExposure || this.test) {
                this.exposureAdapt = eyeTarget;
                this.snapExposure = false;
            } else {
                const tau = eyeTarget > this.exposureAdapt ? 1.3 : 0.62;
                this.exposureAdapt += (eyeTarget - this.exposureAdapt) * (1.0 - Math.exp(-this.frameDt() / tau));
            }
            // A shot may also work the eye itself (the tunnel exit: dazzled as the engine breaks out into the
            // sun, with more glare off bright things). After dusk there is nothing to be dazzled by.
            const daylight = 1.0 - 0.8 * p[LAMPS];
            this.dazzle = this.inspect ? 0.0 : (this.cameraman.exposure - 1.0) * daylight;
            this.shotGlare = this.inspect ? 0.0 : this.cameraman.glare * daylight;
            this.set4(G_TONE, p[EXPOSURE] * this.exposureAdapt * (1.0 + this.dazzle), width, height, 0.0);
            this.set4(G_MIRROR, 0.0, 0.0, p[LAMPS], 0.0);
            // the engine's headlight (train/index.js's SpotLight): the lamp (origin-relative) and its intensity,
            // and the beam's axis
            const head = this.train.headlight(this.sFront);
            let hx = head[3] - head[0];
            let hy = head[4] - head[1];
            let hz = head[5] - head[2];
            const hl = Math.sqrt(hx * hx + hy * hy + hz * hz);
            hx /= hl;
            hy /= hl;
            hz /= hl;
            this.set4(G_HEAD_POS, head[0], head[1], head[2] - this.originZ, head[6]);
            this.set4(G_HEAD_DIR, hx, hy, hz, 0.0);
            this.water.update(this.time, 1.0 / tanX, 1.0 / tanY, width, height);
        }

        // -vrSim: each eye's Globals, the frame's (the centre camera's) with the camera's part made from that eye's
        // view: the head at the camera (the anchor: its eye, looking at its target), turned by -vrSimHead, the eyes
        // half the eyes' distance to its left (eye 0) and right (eye 1), with -vrSimFov's angles or the example's
        // field of view at one eye's aspect. Then the frustum holding both (cullApex, cullTanX, cullTanY), and the
        // centre camera made the head's: at the eyes' midpoint, looking along the first eye's forward, its field of
        // view the frustum's (this.fov, centreAspect()); setEyeConstants then writes the eyes' Globals.
        updateEyeViews() {
            const eye = this.cameraEye;
            const target = this.cameraTarget;
            const up = this.cameraUp;
            let fx = target[0] - eye[0];
            let fy = target[1] - eye[1];
            let fz = target[2] - eye[2];
            const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
            fx /= fl;
            fy /= fl;
            fz /= fl;
            let rx = fy * up[2] - fz * up[1];
            let ry = fz * up[0] - fx * up[2];
            let rz = fx * up[1] - fy * up[0];
            const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
            rx /= rl;
            ry /= rl;
            rz /= rl;
            if (this.vr) {
                this.updateXrEyeViews();
                return;
            }
            let anchor = quatFromBasis([rx, ry, rz], [ry * fz - rz * fy, rz * fx - rx * fz, rx * fy - ry * fx], [fx, fy, fz]);
            let anchorAt = copyNumbers(eye);
            if (this.vrSimSeat) {
                // the window seat, carried by the coach without its roll
                this.anchor.ride(PLACE_SEAT, this.train.vehicleMatrix(PlaceAnchor.vehicle(PLACE_SEAT)));
                anchor = this.anchor.orientation();
                anchorAt = this.anchor.position();
            }
            let head: number[] = [0.0, 0.0, 0.0, 1.0];
            if (this.vrSimHead.length == 2) {
                head = quatMul(quatYawOf(deg(this.vrSimHead[0])), quatPitchOf(deg(this.vrSimHead[1])));
            }
            const tanY = Math.tan(deg(this.fov) / 2.0);
            const tanX = tanY * this.sceneWidth / this.sceneHeight;
            this.eyeViews = [];
            for (let k = 0; k < VR_EYES; k++) {
                const v = new EyeView();
                const offset = quatRotate(head, [(k == 0 ? -0.5 : 0.5) * this.ipd, 0.0, 0.0]);
                v.px = offset[0];
                v.py = offset[1];
                v.pz = offset[2];
                v.qx = head[0];
                v.qy = head[1];
                v.qz = head[2];
                v.qw = head[3];
                if (this.vrSimFov.length == 8) {
                    const f = this.vrSimFov;
                    v.angleLeft = deg(f[k * 4]);
                    v.angleRight = deg(f[k * 4 + 1]);
                    v.angleUp = deg(f[k * 4 + 2]);
                    v.angleDown = deg(f[k * 4 + 3]);
                } else {
                    v.angleLeft = -Math.atan(tanX);
                    v.angleRight = Math.atan(tanX);
                    v.angleUp = Math.atan(tanY);
                    v.angleDown = -Math.atan(tanY);
                }
                this.eyeViews.push(composeView(anchorAt, anchor, v, null));
            }
            this.setCentreFromEyes();
            if (this.vrPoseDump) {
                this.dumpPose();
            }
        }

        // The place the player is in (-vr): the running shot's.
        place(): int {
            return this.vr ? placeOfShot(this.cameraman.shot) : PLACE_SEAT;
        }

        // -vrPoseDump: the frame's POSE line: the place's vehicle's pose (the camera coach's at the lineside; 3 x 4 by
        // rows), the head's centre, the first eye's right, up and forward, true world, the place and the fade
        // (tools/vr_pose_check.py, tools/vr_places_check.py).
        dumpPose() {
            const place = this.place();
            const m = this.train.vehicleMatrix(PlaceAnchor.vehicle(place == PLACE_LINESIDE ? PLACE_SEAT : place));
            const q = this.eyeViews[0].orientation();
            const vectors = [copyNumbers(this.cameraEye), quatRotate(q, [1.0, 0.0, 0.0]), quatRotate(q, [0.0, 1.0, 0.0]), quatRotate(q, [0.0, 0.0, -1.0])];
            let line = `POSE ${this.poseFrame}`;
            for (let i = 0; i < 12; i++) {
                line += ` ${m[i]}`;
            }
            for (const v of vectors) {
                line += ` ${v[0]} ${v[1]} ${v[2]}`;
            }
            line += ` ${place} ${this.fadeLevel}`;
            console.log(line);
            this.poseFrame++;
        }

        // -vr: the headset's views (in its LOCAL space) recentred on the first ones (the head's centre and
        // heading then map onto the place's eye), and carried to the place: the seat, the cab or the lineside
        // (PlaceAnchor).
        updateXrEyeViews() {
            const f: number[] = [];
            for (let i = 0; i < 22; i++) {
                f.push(this.xrViewFloats[i]);
            }
            const left = EyeView.fromFloats(f, 0);
            const right = EyeView.fromFloats(f, 11);
            // (and again whenever the place changes)
            if (!this.recentre.done || this.cameraman.cuts != this.recentredCuts) {
                this.recentredCuts = this.cameraman.cuts;
                this.recentre.set(left, right);
            } else if (this.turnBy != 0.0) {
                this.recentre.turn(left, right, this.turnBy);
            }
            this.turnBy = 0.0;
            const place = this.place();
            if (place == PLACE_LINESIDE) {
                this.cameraman.tracksideStand(this.standing);
                this.anchor.stand(this.standing);
            } else {
                this.anchor.ride(place, this.train.vehicleMatrix(PlaceAnchor.vehicle(place)));
            }
            const at = this.anchor.position();
            const turn = this.anchor.orientation();
            this.eyeViews = [composeView(at, turn, left, this.recentre), composeView(at, turn, right, this.recentre)];
            this.setCentreFromEyes();
            if (this.vrPoseDump) {
                this.dumpPose();
            }
        }

        // From this.eyeViews: the frustum holding both eyes' (their widest angles, symmetric, from the head's centre
        // moved back along the first eye's forward until both eyes' frusta are inside: cullApex), and the centre
        // camera (cameraEye, cameraTarget, cameraUp, fov) the head's, with that frustum's angles.
        setCentreFromEyes() {
            const a = this.eyeViews[0];
            const b = this.eyeViews[1];
            const tanX = Math.max(-Math.tan(Math.min(a.angleLeft, b.angleLeft)), Math.tan(Math.max(a.angleRight, b.angleRight)));
            const tanY = Math.max(Math.tan(Math.max(a.angleUp, b.angleUp)), -Math.tan(Math.min(a.angleDown, b.angleDown)));
            const q = a.orientation();
            const right = quatRotate(q, [1.0, 0.0, 0.0]);
            const up = quatRotate(q, [0.0, 1.0, 0.0]);
            const forward = quatRotate(q, [0.0, 0.0, -1.0]);
            const dx = b.px - a.px, dy = b.py - a.py, dz = b.pz - a.pz;
            const back = Math.sqrt(dx * dx + dy * dy + dz * dz) * 0.5 / Math.min(tanX, Math.max(-Math.tan(a.angleLeft), Math.tan(b.angleRight)));
            this.cullApex = [(a.px + b.px) * 0.5 - forward[0] * back, (a.py + b.py) * 0.5 - forward[1] * back,
                (a.pz + b.pz) * 0.5 - forward[2] * back];
            this.cullTanX = tanX;
            this.cullTanY = tanY;
            this.cullFov = 2.0 * Math.atan(tanY) * 180.0 / Math.PI;
            this.cullRight = right;
            this.cullUp = up;
            this.cullForward = forward;
            const centre = [(a.px + b.px) * 0.5, (a.py + b.py) * 0.5, (a.pz + b.pz) * 0.5];
            this.cameraEye = centre;
            this.cameraTarget = [centre[0] + forward[0], centre[1] + forward[1], centre[2] + forward[2]];
            this.cameraUp = copyNumbers(up);
            this.fov = this.cullFov;
        }

        // The horizontal half-angle's tangent over the vertical one's for the centre camera: the scene's aspect, or
        // with -vrSim the frustum holding both eyes'.
        centreAspect(): number {
            return this.stereo ? this.cullTanX / this.cullTanY : this.sceneWidth / this.sceneHeight;
        }

        // Each eye's Globals: the frame's (the centre camera's) with the camera's part the eye's (setEyeView); and the
        // Globals from cullApex (cullConstants).
        setEyeConstants() {
            const c = this.constants;
            for (let k = 0; k < VR_EYES; k++) {
                const e = this.eyeConstants[k];
                for (let i = 0; i < G_FLOATS; i++) {
                    e[i] = c[i];
                }
                this.setEyeView(e, this.eyeViews[k]);
                // (-vr: the fade, on the exposure the tone mapping reads: black at 0)
                e[G_TONE] = <f32>(c[G_TONE] * this.fadeLevel);
            }
            const cull = this.cullConstants;
            for (let i = 0; i < G_FLOATS; i++) {
                cull[i] = c[i];
            }
            this.writeCamera(cull, this.cullApex, this.cullRight, this.cullUp, this.cullForward, -this.cullTanX, this.cullTanX,
                this.cullTanY, -this.cullTanY);
        }

        // The camera's part of Globals c for one eye's view (world metres; the angles as OpenXR's): its pose and its
        // frustum, asymmetric; the sky's rays (golden_line.hlsl's sky_vs) shifted by cloudShift.zw to the frustum's
        // centre.
        setEyeView(c: f32[], v: EyeView) {
            const q = v.orientation();
            const tanL = Math.tan(v.angleLeft);
            const tanR = Math.tan(v.angleRight);
            const tanU = Math.tan(v.angleUp);
            const tanD = Math.tan(v.angleDown);
            this.writeCamera(c, [v.px, v.py, v.pz], quatRotate(q, [1.0, 0.0, 0.0]), quatRotate(q, [0.0, 1.0, 0.0]),
                quatRotate(q, [0.0, 0.0, -1.0]), tanL, tanR, tanU, tanD);
            c[G_CLOUD_SHIFT + 2] = <f32>(-(tanR + tanL) / (tanR - tanL));
            c[G_CLOUD_SHIFT + 3] = <f32>(-(tanU + tanD) / (tanU - tanD));
        }

        // The camera's unit right vector (forward x up, as setCamera has it).
        cameraRight(): number[] {
            const eye = this.cameraEye;
            const target = this.cameraTarget;
            const up = this.cameraUp;
            const fx = target[0] - eye[0];
            const fy = target[1] - eye[1];
            const fz = target[2] - eye[2];
            const rx = fy * up[2] - fz * up[1];
            const ry = fz * up[0] - fx * up[2];
            const rz = fx * up[1] - fy * up[0];
            const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
            return [rx / rl, ry / rl, rz / rl];
        }

        // Where culling, the shadow cascades and the trees' kept-open view look from: the camera, or with -vrSim
        // the apex of one frustum holding both eyes' (setEyeConstants).
        cullEye(): number[] {
            if (!this.stereo) {
                return copyNumbers(this.cameraEye);
            }
            return copyNumbers(this.cullApex);
        }

        // The camera's part of the Globals c: worldToClip and the camera's position and axes, seen from eye
        // towards target (world metres; up this.cameraUp), and the far ridges' shifts.
        setCamera(c: f32[], eye: number[], target: number[]) {
            // A right-handed look-at, y up, the camera looking down -z in view space (three's).
            let fx = target[0] - eye[0];
            let fy = target[1] - eye[1];
            let fz = target[2] - eye[2];
            const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
            fx /= fl;
            fy /= fl;
            fz /= fl;
            const up = this.cameraUp;
            let rx = fy * up[2] - fz * up[1];
            let ry = fz * up[0] - fx * up[2];
            let rz = fx * up[1] - fy * up[0];
            const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
            rx /= rl;
            ry /= rl;
            rz /= rl;
            const tanY = Math.tan(deg(this.fov) / 2.0);
            const tanX = tanY * (this.stereo ? this.centreAspect() : this.sceneWidth / this.sceneHeight);
            this.writeCamera(c, eye, [rx, ry, rz], [ry * fz - rz * fy, rz * fx - rx * fz, rx * fy - ry * fx], [fx, fy, fz],
                -tanX, tanX, tanY, -tanY);
        }

        // The camera's part of the Globals c from its position (world metres), its unit right, up and forward, and
        // the tangents of its frustum's four half-angles (left and down negative): worldToClip, the camera's
        // position and axes (right and up scaled to the frustum's half-width and half-height), and the far ridges'
        // shifts.
        writeCamera(c: f32[], eye: number[], right: number[], up: number[], forward: number[], tanL: number, tanR: number,
            tanU: number, tanD: number) {
            const ex = eye[0];
            const ey = eye[1];
            const ez = eye[2] - this.originZ;
            const rx = right[0], ry = right[1], rz = right[2];
            const ux = up[0], uy = up[1], uz = up[2];
            const fx = forward[0], fy = forward[1], fz = forward[2];
            // the frustum's half-width and half-height (tangents) and its centre's offset from the forward axis
            const halfX = (tanR - tanL) / 2.0;
            const halfY = (tanU - tanD) / 2.0;
            const centreX = (tanR + tanL) / 2.0;
            const centreY = (tanU + tanD) / 2.0;
            // Reversed depth: 1 at the near plane, 0 at the far.
            const a = this.near / (Z_FAR - this.near);
            const b = this.near * Z_FAR / (Z_FAR - this.near);
            const view: number[] = [
                rx, ry, rz, -(rx * ex + ry * ey + rz * ez),
                ux, uy, uz, -(ux * ex + uy * ey + uz * ez),
                -fx, -fy, -fz, fx * ex + fy * ey + fz * ez,
            ];
            for (let k = 0; k < 4; k++) {
                // (x / -z - centre) / half: the view's z row is -forward, so +centre * that row
                const vx = centreX != 0.0 ? view[k] + centreX * view[8 + k] : view[k];
                const vy = centreY != 0.0 ? view[4 + k] + centreY * view[8 + k] : view[4 + k];
                c[k] = <f32>(vx / halfX);
                c[4 + k] = <f32>(vy / halfY);
                c[8 + k] = <f32>(view[8 + k] * a + (k == 3 ? b : 0.0));
                c[12 + k] = <f32>(-view[8 + k]);
            }
            this.set4To(c, G_CAMERA_POS, ex, ey, ez, this.time);
            this.set4To(c, G_CAMERA_RIGHT, rx * halfX, ry * halfX, rz * halfX, 0.0);
            this.set4To(c, G_CAMERA_UP, ux * halfY, uy * halfY, uz * halfY, 0.0);
            this.set4To(c, G_CAMERA_FORWARD, fx, fy, fz, (halfY * 2.0) / Math.max(1, this.sceneHeight));
            // The far ridges' rings move with the camera, wrapped in double precision.
            for (let i = 0; i < 4; i++) {
                const x = (eye[0] * RIDGE_DRIFT[i]) / RIDGE_TILE[i] + RIDGE_AT[i * 2];
                const z = (eye[2] * RIDGE_DRIFT[i]) / RIDGE_TILE[i] + RIDGE_AT[i * 2 + 1];
                c[G_RIDGE_SHIFT + i * 2] = <f32>(x - Math.floor(x));
                c[G_RIDGE_SHIFT + i * 2 + 1] = <f32>(z - Math.floor(z));
            }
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
            // (-vrSim: fitted to one frustum holding both eyes')
            const c = this.stereo ? this.cullConstants : this.constants;
            // (the scene's aspect, as setCamera scaled the right vector by: -vrSim, half the window)
            const aspect = this.stereo ? this.centreAspect() : this.width / this.height;
            const fov = this.stereo ? this.cullFov : this.fov;
            const tanY = Math.tan(deg(fov) / 2.0);
            const tanX = tanY * aspect;
            const eye: number[] = [c[G_CAMERA_POS], c[G_CAMERA_POS + 1], c[G_CAMERA_POS + 2]];
            const forward: number[] = [c[G_CAMERA_FORWARD], c[G_CAMERA_FORWARD + 1], c[G_CAMERA_FORWARD + 2]];
            const right: number[] = [c[G_CAMERA_RIGHT] / tanX, c[G_CAMERA_RIGHT + 1] / tanX, c[G_CAMERA_RIGHT + 2] / tanX];
            const up: number[] = [c[G_CAMERA_UP] / tanY, c[G_CAMERA_UP + 1] / tanY, c[G_CAMERA_UP + 2] / tanY];
            const light: number[] = [c[G_LIGHT_DIR], c[G_LIGHT_DIR + 1], c[G_LIGHT_DIR + 2]];
            const fit = this.shadowFit;
            fit.fit(eye, forward, right, up, fov, aspect, this.near,
                Z_FAR, light);
            fit.constants[88] = <f32>(this.shadowsOn ? 1.0 : 0.0);
            // -mobile: one of the two far cascades a frame (all of them after a cut, or the origin's step)
            const turns = this.alternateFar && !this.urgent && this.keptOrigin == this.originZ;
            const turn: int = 2 + (this.farTurn & 1);
            this.farTurn++;
            for (let i = 0; i < SH_CASCADES; i++) {
                this.castNow[i] = !turns || i < 2 || i == turn;
                for (let k = 0; k < 16; k++) {
                    if (this.castNow[i]) {
                        this.keptRows[i * 16 + k] = fit.constants[i * 16 + k];
                    } else {
                        fit.constants[i * 16 + k] = this.keptRows[i * 16 + k];
                    }
                }
            }
            this.keptOrigin = this.originZ;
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
            commandBuffer.setViewport(0.0, 0.0, this.shadowSize, this.shadowSize);
            commandBuffer.setScissor(0, 0, this.shadowSize, this.shadowSize);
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

        // The multisampled scene averaged into its image (left a shader resource); the multisampled target goes back
        // to resting as a color attachment.
        resolveScene(commandBuffer: NriCommandBuffer) {
            const source = this.hdrMS;
            const target = this.hdr;
            const attachment = this.hdrAttachment;
            const set = this.resolveSet;
            const pool = this.descriptorPool;
            const layout = this.resolveLayout;
            const pipeline = this.resolvePipeline;
            if (!source || !target || !attachment || !set || !pool || !layout || !pipeline) {
                return;
            }
            const width = this.sceneWidth;
            const height = this.sceneHeight;
            commandBuffer.textureBarrier(source, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
            commandBuffer.textureBarrier(target, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
            commandBuffer.beginRendering(attachment);
            commandBuffer.setViewport(0.0, 0.0, width, height);
            commandBuffer.setScissor(0, 0, width, height);
            commandBuffer.setDescriptorPool(pool);
            commandBuffer.setPipelineLayout(layout);
            commandBuffer.setDescriptorSet(0, set);
            commandBuffer.setPipeline(pipeline);
            commandBuffer.draw(3, 1, 0, 0);
            commandBuffer.endRendering();
            commandBuffer.textureBarrier(target, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
            commandBuffer.textureBarrier(source, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
        }

        // The ground, the trees (the near ones unless `near` is false) and the sky, inside a rendering pass
        // of the HDR formats, with the frame's Globals copy `copy`.
        // -vrSim: the plume's shadow and the steam, then the motes, over eye `eye`'s image (copied into hdr, in
        // ColorAttachment), with its Globals and its layer of the depth (as the frame's own pass draws them).
        drawEyeEffects(commandBuffer: NriCommandBuffer, slot: int, eye: int, hdr: NriTexture, hdrAttachment: NriDescriptor, depth: NriTexture) {
            if (this.steam.visible) {
                commandBuffer.beginRendering(hdrAttachment);
                commandBuffer.setViewport(0.0, 0.0, this.sceneWidth, this.sceneHeight);
                commandBuffer.setScissor(0, 0, this.sceneWidth, this.sceneHeight);
                this.steam.draw(commandBuffer, slot, eye);
                commandBuffer.endRendering();
            }
            if (this.motes.visible && eye < this.depthEyeAttachments.length) {
                commandBuffer.textureBarrier(depth, NriTextureState.ShaderResource, NriTextureState.DepthAttachment);
                commandBuffer.beginRenderingWithDepth(hdrAttachment, this.depthEyeAttachments[eye]);
                commandBuffer.setViewport(0.0, 0.0, this.sceneWidth, this.sceneHeight);
                commandBuffer.setScissor(0, 0, this.sceneWidth, this.sceneHeight);
                this.motes.draw(commandBuffer, slot, eye);
                commandBuffer.endRendering();
                commandBuffer.textureBarrier(depth, NriTextureState.DepthAttachment, NriTextureState.ShaderResource);
            }
        }

        drawWorld(commandBuffer: NriCommandBuffer, queuedFrame: QueuedFrame, slot: int, copy: int, near: boolean) {
            const pool = this.descriptorPool;
            const drawLayout = this.drawLayout;
            // (into the mirror: its own pair when the scene is multisampled)
            const mirrorOwn = copy == COPY_MIRROR && this.terrainMirrorPipeline != null;
            // (-vrSim: both eyes in the scene pass)
            const mv = copy == COPY_MAIN && this.stereo;
            const terrainPipeline = mv ? this.terrainMvPipeline : mirrorOwn ? this.terrainMirrorPipeline : this.terrainPipeline;
            const skyPipeline = mv ? this.skyMvPipeline : mirrorOwn ? this.skyMirrorPipeline : this.skyPipeline;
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
            this.structures.drawWires(commandBuffer, slot, copy, this.originZ, copy == COPY_MIRROR);
            // The pools of lamp light in the towns after dark (additive; never in the mirror).
            if (copy == COPY_MAIN) {
                this.structures.drawGlow(commandBuffer, slot, copy, this.originZ);
            }
            // its lamps' halos (additive, after the sky)
            this.train.drawLights(commandBuffer, slot, copy, copy == COPY_MIRROR);
        }

        // No frames run while the window is not active (or the activity is in the background): the sound holds
        // still meanwhile rather than play on over a picture that has stopped.
        onActive(active: int) {
            this.sound.suspend(active == 0);
        }

        latencySleep(frameIndex: int) {
            this.frames.wait(frameIndex);
        }

        // -vr: the controllers: the button asks for the next place, the right stick turns the view.
        readControllers() {
            if (Nri.xrSyncInput() != 0) {
                this.fade.request((this.place() + 1) % PLACES);
            }
            this.turnBy += this.snapTurn.step(Nri.xrTurnAxis());
        }

        // -vr: the change of place, before a frame is drawn: the fade moved on by the frame's real time (none while
        // the session isn't focused), and on a black frame the ride's camera changed. At the lineside, once the train
        // is well past, the player is set down ahead of it again the same way.
        stepPlaces() {
            if (this.place() == PLACE_LINESIDE && this.cameraman.tracksidePassed(this.shotContext)) {
                this.fade.request(PLACE_LINESIDE);
            }
            const dt = this.held ? 0.0 : this.test ? 1.0 / 60.0 : Math.min(this.sample.getFrameTime(), MAX_FRAME_DT);
            const arrived = !this.cameraman.travelling && this.cameraman.cuts != this.fadeCuts;
            const place = this.fade.step(dt, arrived);
            if (place >= 0) {
                this.fadeCuts = this.cameraman.cuts;
                this.setShot(placeShot(place));
            }
            if (this.fade.overdue && !arrived) {
                // (-trainz holds the ride's step, so the train is never sent on: the place where the train is)
                this.cameraman.compose(this.shotContext, this.cameraman.targetShot, new ShotOptions());
            }
            this.fadeLevel = this.vrFade >= 0.0 ? this.vrFade : this.fade.level;
        }

        // -vr: the session's events (the ride and the sound held while it isn't focused), then a frame if the runtime
        // wants one: its views, its image rendered (record), given back, the frame ended; a frame begun but not to be
        // rendered is ended empty.
        renderXrFrame(frameIndex: int) {
            const focused = Nri.xrPollEvents() == XR_SESSION_FOCUSED;
            if (focused == this.held) {
                this.held = !focused;
                this.sound.suspend(this.held);
            }
            if (Nri.xrExitRequested() != 0) {
                // (the session stopped and ended: the app goes)
                if (!this.xrExitLogged) {
                    this.xrExitLogged = true;
                    console.log("OpenXR: the runtime asked the app to exit");
                }
                this.sample.requestClose();
                return;
            }
            // (LOCAL recentred by the system, or the session begun again: the head is put back in the seat on the
            // next views)
            if (Nri.xrRecentreRequested() != 0) {
                this.recentre.done = false;
            }
            const begun = Nri.xrBeginFrame();
            if (begun < 0) {
                // nothing to do until the session runs: no busy loop; -test gives up after XR_IDLE_LIMIT turns
                Nri.sleep(XR_IDLE_SLEEP_MS);
                this.xrIdle++;
                if (this.test && this.xrIdle >= XR_IDLE_LIMIT) {
                    this.sample.requestClose();
                }
            } else {
                this.xrIdle = 0;
                this.readControllers();
            }
            if (begun == 1) {
                const index = Nri.xrAcquireImage();
                if (index >= 0) {
                    Nri.xrViews(Ref(this.xrViewFloats[0]));
                    this.stepPlaces();
                    this.record(frameIndex, index);
                    Nri.xrReleaseImage();
                }
                Nri.xrEndFrame(index >= 0 ? 1 : 0);
                if (index >= 0 && this.windowMirrorOn) {
                    this.windowMirror.present(frameIndex);
                }
            } else if (begun == 0) {
                Nri.xrEndFrame(0);
            }
            // -test: its frames counted as rendered ones (the session may become ready late)
            if (this.test && this.xrRendered >= this.testFrames) {
                this.sample.requestClose();
            }
        }

        renderFrame(frameIndex: int) {
            const device = this.device;
            if (!device) {
                return;
            }
            if (this.vr) {
                this.renderXrFrame(frameIndex);
            } else {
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
            }
            this.frames.signal(frameIndex);
            // (started here, after the frame: in initialize, between the uses of this.device, -mm=own takes the call
            // into another module's class as ending its borrow, TSLANG_ISSUES 259)
            if (this.profiling && !this.profilerReady) {
                this.profilerReady = true;
                const device = this.device;
                const profiled = device ? new NriDevice(device.handle) : null;
                if (!profiled || !this.profiler.init(profiled, PROFILE_NAMES, 16, 4, 30)) {
                    console.log("No GPU timestamps: -profile off");
                    this.profiling = false;
                }
            }
        }

        // -vr's keys: 4 the window seat, C the driver's cab, 2 the lineside (through the fade, as the controller's
        // button), M the sound, W/S the throttle while held.
        pollVrInput(dt: number) {
            const sample = this.sample;
            if (sample.isKeyToggled(NriKey.Digit4) != 0) {
                this.requestPlace(PLACE_SEAT);
            }
            if (sample.isKeyToggled(NriKey.C) != 0) {
                this.requestPlace(PLACE_CAB);
            }
            if (sample.isKeyToggled(NriKey.Digit2) != 0) {
                this.requestPlace(PLACE_LINESIDE);
            }
            if (sample.isKeyToggled(NriKey.M) != 0 && this.sound.state != SOUND_NONE) {
                this.sound.toggleMute();
            }
            const throttle = (sample.isKeyPressed(NriKey.W) != 0 ? 1.0 : 0.0) - (sample.isKeyPressed(NriKey.S) != 0 ? 1.0 : 0.0);
            if (throttle != 0.0) {
                this.setSpeed(this.trainSpeed + throttle * THROTTLE * dt);
            }
        }

        // A place asked for by its key: nothing when the player is there already.
        requestPlace(place: int) {
            if (place != this.place()) {
                this.fade.request(place);
            }
        }

        // The original's keys (controls.js, the Donut example's onKey): 1-5 the cameras, C into the driver's cab
        // and back out to the drone, D director mode, W/S the throttle while held (7.5 m/s every second); and
        // dragging with the left button (or a finger) looks about (onMouseButton/onMousePos: 0.0023 and
        // 0.0021 radians a pixel, from the cursor's first move after the press).
        // With -vr the places' keys alone (pollVrInput).
        pollInput(dt: number) {
            const sample = this.sample;
            if (this.vr) {
                this.pollVrInput(dt);
                return;
            }
            const hud = this.hud;
            for (let k = 0; k < GL_SHOT_KEYS.length; k++) {
                if (sample.isKeyToggled(GL_SHOT_KEYS[k]) != 0) {
                    this.setShot(GL_SHOT_ORDER[k]);
                    hud.reveal(GL_SHOT_KEY_NAMES[k], 3.0, false);
                }
            }
            if (sample.isKeyToggled(NriKey.C) != 0) {
                hud.setPhoto(false);
                const into = this.targetShot != SHOT_CAB;
                this.setShot(into ? SHOT_CAB : SHOT_DRONE);
                hud.reveal(into ? "Driver's cab" : GL_SHOT_KEY_NAMES[0], 3.0, false);
            }
            if (sample.isKeyToggled(NriKey.D) != 0) {
                hud.setPhoto(false);
                this.setDirector(!this.director);
                if (this.director) {
                    hud.hideLabel();
                } else {
                    hud.reveal("Manual", 3.0, false);
                }
            }
            if (sample.isKeyToggled(NriKey.H) != 0 && !this.director) {
                hud.togglePhoto();
            }
            if (sample.isKeyToggled(NriKey.Escape) != 0) {
                hud.setPhoto(false);
            }
            if (sample.isKeyToggled(NriKey.Slash) != 0) {
                hud.reveal("Controls", 6.0, true);
            }
            if (sample.isKeyToggled(NriKey.M) != 0 && this.sound.state != SOUND_NONE) {
                hud.reveal(this.sound.toggleMute() ? "Sound off" : "Sound on", 2.0, false);
            }
            const throttle = (sample.isKeyPressed(NriKey.W) != 0 ? 1.0 : 0.0) - (sample.isKeyPressed(NriKey.S) != 0 ? 1.0 : 0.0);
            if (throttle != 0.0) {
                this.setSpeed(this.trainSpeed + throttle * THROTTLE * dt);
            }
            const x = sample.getMouseX();
            const y = sample.getMouseY();
            hud.mouseX = x;
            hud.mouseY = y;
            const down = sample.isButtonPressed(0) != 0;
            if (down && !this.dragging) {
                // a press on one of the HUD's buttons, or on the panel, is not a drag on the scene
                this.pressTaken = hud.press(x, y) || (this.uiReady && NriImgui.wantsMouse() != 0);
                if (hud.takeSoundPress()) {
                    this.sound.toggleMute();
                }
                this.pressX = x;
                this.pressY = y;
                this.pressMoved = 0.0;
            } else if (!down && this.dragging && !this.pressTaken && this.pressMoved < CLICK_SLOP && !this.director) {
                // in photo mode a click is the way back
                hud.setPhoto(false);
            }
            // (ImGui learns where the press is only in this frame's UI, after this: a press that came with its
            // move onto the panel shows as the panel's from the next frame on, before the drag's first look)
            if (down && this.uiReady && NriImgui.wantsMouse() != 0) {
                this.pressTaken = true;
            }
            if (down) {
                this.pressMoved = Math.max(this.pressMoved, Math.sqrt((x - this.pressX) * (x - this.pressX) + (y - this.pressY) * (y - this.pressY)));
                if (this.dragging && (x != this.dragX || y != this.dragY)) {
                    if (this.dragStarted && !this.inspect && !this.pressTaken) {
                        this.cameraman.addLook((x - this.dragX) * 0.0023, (y - this.dragY) * 0.0021);
                        this.lookX += (x - this.dragX) * 0.0023;
                        this.lookY += (y - this.dragY) * 0.0021;
                    }
                    this.dragStarted = true;
                }
                if (!this.dragging) {
                    this.dragging = true;
                    this.dragStarted = false;
                }
            } else {
                this.dragging = false;
            }
            this.dragX = x;
            this.dragY = y;
        }

        // The HUD's frame (the Donut example's onAnimate and its ImGui pass): what it reads from the ride, its
        // clock (the frame's time, held still by nothing but a -test), its words and shapes, and the panel.
        updateHud() {
            if (!this.ui) {
                return;
            }
            const hud = this.hud;
            const ride = hud.ride;
            const world = this.world.value;
            ride.t = this.tod.t;
            ride.stars = this.tod.numbers[STARS];
            ride.sFront = this.sFront;
            ride.valley = world.terrain.biomeAt(world.track.zOfS(ride.sFront)).viaduct;
            ride.speed = this.trainSpeed;
            ride.topSpeed = MAX_SPEED;
            ride.inCab = this.targetShot == SHOT_CAB;
            ride.director = this.director;
            const sound = this.sound.state;
            hud.sound = sound == SOUND_NONE ? HUD_SOUND_NONE : sound == SOUND_OFF ? HUD_SOUND_OFF : HUD_SOUND_ON;
            hud.update(world, this.test ? 1.0 / 60.0 : this.sample.getFrameTime());
            if (!this.uiReady) {
                return;
            }
            if (!this.facesLoaded) {
                this.facesLoaded = true;
                hud.loadFaces();
            }
            hud.width = this.width;
            hud.height = this.height;
            this.sample.imguiNewFrame();
            hud.build();
            // photo mode clears the screen, the panel too
            if (!hud.photo) {
                this.buildPanel();
            }
            this.sample.imguiRender();
        }

        // The settings window (the Donut example's UserInterface): the hour, the clock's and the train's speeds,
        // whether the ride runs, director mode and the cameras.
        buildPanel() {
            const hud = this.hud;
            const tod = this.tod;
            // (under the HUD's hour while the HUD is up)
            if (hud.enabled && !this.director) {
                NriImgui.setNextWindowPos(Math.min(34.0, Math.max(16.0, this.width * 0.024)), 96.0);
            } else {
                NriImgui.setNextWindowPos(10.0, 10.0);
            }
            NriImgui.begin("The Golden Line", 1);
            const t = NriImgui.sliderFloat("Hour", tod.t, 0.0, 1.0);
            if (t != tod.t) {
                tod.set(t);
            }
            tod.speed = NriImgui.sliderFloat("Day speed", tod.speed, 0.0, 20.0);
            // the train's speed (hud.js's gauge, in km/h), set only when dragged; W/S too
            const kmh: int = Math.round(this.trainSpeed * 3.6);
            const setKmh = NriImgui.sliderInt("Speed (km/h)", kmh, 0, 130);
            if (setKmh != kmh) {
                this.setSpeed(setKmh / 3.6);
            }
            this.riding = NriImgui.checkbox("Ride", this.riding ? 1 : 0) != 0;
            NriImgui.sameLine();
            const director = NriImgui.checkbox("Director", this.director ? 1 : 0) != 0;
            if (director != this.director) {
                this.setDirector(director);
            }
            // the original's camera keys (shots.js's labels); the one asked for, while the train travels to it
            const shot = this.targetShot;
            for (let k = 0; k < GL_SHOT_LABELS.length; k++) {
                if (k > 0 && k != 3) {
                    NriImgui.sameLine();
                }
                if (NriImgui.radioButton(GL_SHOT_LABELS[k], shot == GL_PANEL_SHOTS[k] ? 1 : 0) != 0) {
                    this.setShot(GL_PANEL_SHOTS[k]);
                }
            }
            NriImgui.end();
        }

        // The frame's ride (the Donut example's onAnimate and the start of its render): the clock, the shot
        // stepped, the train placed, the camera, the floating origin, the ground and the water streamed.
        advanceRide(frameIndex: int) {
            const dt = this.frameDt();
            this.pollInput(dt);
            this.time += dt;
            this.tod.update(dt);
            this.cloudShiftX += dt * 0.00042;
            this.cloudShiftY += dt * 0.00017;
            // (the ride's step before the train moves on, as main.js's; a train held still by -trainz holds its
            // shot too)
            if (this.riding && this.ride.trainZ < 0.0) {
                this.stepShot(dt);
            }
            // (everything streamed in at once: the first frame, a test still, or the train sent elsewhere)
            const urgent = frameIndex == 0 || this.test || this.jumped;
            this.urgent = urgent;
            if (this.jumped) {
                this.sound.onJump();
            }
            const jumped = this.jumped;
            this.jumped = false;
            // A new take (main.js's onCut): the train and the water settle at once, the sound too.
            if (this.cameraman.cuts != this.renderedCuts) {
                this.renderedCuts = this.cameraman.cuts;
                this.train.cut();
                this.water.cut();
                this.sound.onCut(SHOT_NAMES[this.cameraman.shot]);
            }
            // The train first: the camera may ride in it (and it lights the bores it stands in)
            const sFront = this.trainFront();
            this.sFront = sFront;
            this.train.place(sFront, this.time, this.trainSpeed, dt, this.tod.numbers[LAMPS], urgent);
            this.placeCamera();
            // The floating origin follows the ride in 1024 m steps.
            this.originZ = Math.floor(this.focusZ() / ORIGIN_STEP) * ORIGIN_STEP;
            // The world about the camera, and about the place the director is about to send the train to: all at
            // once at the start and for a still; after a jump what the director waited for there; the rest a
            // piece at a time, in a few milliseconds a frame (more while the cut waits for it) shared by the
            // chunks, the water and the structures (record), in that order.
            const elsewhere = this.inspect ? NaN : this.cameraman.elsewhere;
            const elsewhereZ = elsewhere == elsewhere ? this.world.value.track.zOfS(elsewhere) : NaN;
            const allNow = frameIndex == 0 || this.test;
            const nowBehind = allNow ? BEHIND : jumped ? JUMP_BEHIND : 0.0;
            const nowAhead = allNow ? AHEAD : jumped ? JUMP_AHEAD : -1.0;
            const streamDeadline = Date.now() + (this.cameraman.travelling ? STREAM_TRAVEL_BUDGET_MS : STREAM_BUDGET_MS);
            this.elsewhereZ = elsewhereZ;
            this.streamDeadline = streamDeadline;
            this.streamChunks(frameIndex, this.cameraEye[2], elsewhereZ, nowBehind, nowAhead, streamDeadline);
            this.water.streamFor(frameIndex, this.cameraEye[2], elsewhereZ, true, allNow ? WATER_SEG_BEHIND : nowBehind,
                allNow ? WATER_SEG_AHEAD : nowAhead, Math.max(0.0, streamDeadline - Date.now()));
            // The reeds grow along the shallows of the water bodies streamed in.
            for (const src of this.water.takeFresh()) {
                this.grass.addWater(src);
            }
            for (const index of this.water.takeDropped()) {
                this.grass.dropWater(index);
            }
            this.updateHud();
        }

        record(frameIndex: int, index: int) {
            // (the ride first: the GPU's members are borrowed after it)
            this.advanceRide(frameIndex);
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

            const dt = this.frameDt();
            const urgent = this.urgent;
            const sFront = this.sFront;
            if (this.stereo) {
                // the eyes' views first: the centre camera becomes the head, with the frustum holding both eyes'
                this.updateEyeViews();
            }
            this.updateConstants();
            const slot = frameIndex % this.queuedFrames.length;
            this.train.update(slot, sFront, this.time, this.trainSpeed, dt, this.originZ, this.tod.numbers[LAMPS], this.cameraEye[0],
                this.cameraEye[1], this.cameraEye[2] - this.originZ, this.view == VIEW_SEAT);
            if (this.stereo) {
                // both eyes' Globals, one after the other (golden_line_common.hlsli's g_eyes)
                this.setEyeConstants();
                for (let k = 0; k < VR_EYES; k++) {
                    constantBuffer.write((slot * COPIES + COPY_MAIN) * this.constantStride + k * GLOBALS_SIZE, Ref(this.eyeConstants[k][0]),
                        GLOBALS_SIZE);
                }
            } else {
                constantBuffer.write((slot * COPIES + COPY_MAIN) * this.constantStride, Ref(this.constants[0]), GLOBALS_SIZE);
            }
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
                dt);
            const mirrorOn = this.water.mirrorOn;
            if (mirrorOn) {
                this.updateMirrorConstants(this.water.mirrorLevel, this.water.mirrorMistDrop(this.cameraEye[1]));
                constantBuffer.write((slot * COPIES + COPY_MIRROR) * this.constantStride, Ref(this.mirrorConstants[0]), GLOBALS_SIZE);
            }

            // the output: the window's back buffer, or with -vr the headset's image (both eyes' layers)
            const texture = this.vr ? NriTexture.xrSwapchain(index) : this.swapChain.texture(index);
            const commandBuffer = this.frames.commandBuffer(frameIndex);
            commandBuffer.begin();
            this.profiler.begin(commandBuffer, frameIndex);
            if (this.uiReady) {
                this.sample.copyImguiData(commandBuffer);
            }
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

            // The trees in view, sorted into their draw lists; kept out of the shot's viewpoint
            const shot = this.cameraman.shot;
            const rule = this.inspect ? VEG_CLEAR_NONE : shot == SHOT_BRIDGE ? VEG_CLEAR_BRIDGE : shot == SHOT_TRACKSIDE ? VEG_CLEAR_TRACKSIDE
                : shot == SHOT_DRONE ? VEG_CLEAR_DRONE : VEG_CLEAR_NONE;
            const fl = Math.sqrt((this.cameraTarget[0] - this.cameraEye[0]) * (this.cameraTarget[0] - this.cameraEye[0])
                + (this.cameraTarget[1] - this.cameraEye[1]) * (this.cameraTarget[1] - this.cameraEye[1])
                + (this.cameraTarget[2] - this.cameraEye[2]) * (this.cameraTarget[2] - this.cameraEye[2]));
            this.trees.keepViewOpen(rule, this.cameraman.cuts, this.treesJumped, this.cameraEye[0], this.cameraEye[1], this.cameraEye[2],
                (this.cameraTarget[1] - this.cameraEye[1]) / fl, this.fov, this.originZ, this.cameraEye[0], this.cameraEye[2] - this.originZ);
            this.treesJumped = false;
            // (-vrSim: from one frustum holding both eyes')
            const cullConstants = this.stereo ? this.cullConstants : this.constants;
            const cullEye = this.cullEye();
            this.trees.cull(commandBuffer, slot, this.originZ, cullConstants, cullEye[0], cullEye[1], cullEye[2] - this.originZ,
                deg(this.stereo ? this.cullFov : this.fov),
                this.time);
            // The grass, wheat and flowers in view, placed into their draw lists; the reeds near the camera
            this.grass.place(commandBuffer, slot, this.originZ, cullConstants, cullEye[0], cullEye[1], cullEye[2] - this.originZ, this.time,
                urgent);
            // The permanent way and everything beside the line: the tunnel state, the stone window and the
            // lineside pools re-packed about the camera
            const train = this.train;
            this.structures.dazzle = this.dazzle;
            this.structures.setClearPoles(this.inspect ? [] : this.cameraman.clearPoles());
            this.structures.setElsewhere(this.elsewhereZ, this.streamDeadline);
            this.structures.update(commandBuffer, frameIndex, slot, this.originZ, this.cameraEye[0], this.cameraEye[1], this.cameraEye[2],
                this.cameraTarget[2] - this.cameraEye[2], train.vehiclePoint(0, 0.0, 2.45, -4.9), train.vehiclePoint(0, 0.0, 1.95, 6.85),
                train.vehiclePoint(0, 0.0, 0.0, 0.0)[2], this.tod.numbers[LAMPS], this.view != VIEW_OUTSIDE, urgent);
            // The engine's steam: moved on, lit and splatted, into this frame's buffers
            // (the flocks begin again with the plume, as the Donut example's updateSteam has them)
            if (this.steamCut) {
                this.birdsCut = true;
            }
            this.updateSteam(commandBuffer, slot, this.steamCut);
            this.steamCut = false;
            this.updateBirds(slot, this.birdsCut);
            this.birdsCut = false;
            this.updateMotes(slot);
            commandBuffer.setDescriptorPool(pool);

            this.profiler.mark(commandBuffer, PROFILE_UPDATES);
            // The sun's shadow cascades, each drawn from its own camera (render/lighting.js)
            if (this.shadowsOn) {
                for (let i = 0; i < SH_CASCADES; i++) {
                    if (this.castNow[i]) {
                        this.drawShadowCasters(commandBuffer, queuedFrame, slot, i);
                    }
                }
                commandBuffer.setDescriptorPool(pool);
            }

            this.profiler.mark(commandBuffer, PROFILE_SHADOWS);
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

            this.profiler.mark(commandBuffer, PROFILE_MIRROR);
            // The ground, the trees, then the sky where nothing was drawn, into the HDR image; the water over them
            // (multisampled: into hdrMS, resolved into hdr after the motes)
            // (-vrSim: both eyes at once, into the layers of hdrEyes and the depth)
            const hdrMSAttachment = this.hdrMSAttachment;
            const hdrEyes = this.hdrEyes;
            const hdrEyesAttachment = this.hdrEyesAttachment;
            const eyes = this.stereo && hdrEyes && hdrEyesAttachment ? VR_EYES : 1;
            const sceneAttachment = eyes > 1 && hdrEyesAttachment ? hdrEyesAttachment : hdrMSAttachment ? hdrMSAttachment : hdrAttachment;
            if (eyes > 1 && hdrEyes) {
                commandBuffer.textureBarrier(hdrEyes, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
                commandBuffer.setRenderingViewMask(VR_VIEW_MASK);
            } else if (!hdrMSAttachment) {
                commandBuffer.textureBarrier(hdr, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
            }
            commandBuffer.textureBarrier(depth, NriTextureState.ShaderResource, NriTextureState.DepthAttachment);
            commandBuffer.beginRenderingWithDepth(sceneAttachment, depthAttachment);
            commandBuffer.clearColor(0.0, 0.0, 0.0, 0.0);
            // Reversed depth: cleared to 0, the far plane.
            commandBuffer.clearDepth(0.0);
            commandBuffer.setViewport(0.0, 0.0, this.sceneWidth, this.sceneHeight);
            commandBuffer.setScissor(0, 0, this.sceneWidth, this.sceneHeight);
            this.drawWorld(commandBuffer, queuedFrame, slot, COPY_MAIN, true);
            this.water.draw(commandBuffer, slot, this.originZ);
            // The birds (before the steam, which may pass in front)
            this.birds.draw(commandBuffer, slot);
            commandBuffer.endRendering();
            commandBuffer.setRenderingViewMask(0);
            commandBuffer.textureBarrier(depth, NriTextureState.DepthAttachment, NriTextureState.ShaderResource);
            this.profiler.mark(commandBuffer, PROFILE_WORLD);
            // The plume's shadow on the land, then the steam over everything (never in the mirror), against the
            // depth just rendered
            // (-vrSim: for each eye in turn, drawEyeEffects)
            if (this.steam.visible && eyes == 1) {
                commandBuffer.beginRendering(sceneAttachment);
                commandBuffer.setViewport(0.0, 0.0, this.sceneWidth, this.sceneHeight);
                commandBuffer.setScissor(0, 0, this.sceneWidth, this.sceneHeight);
                this.steam.draw(commandBuffer, slot, 0);
                commandBuffer.endRendering();
            }
            this.profiler.mark(commandBuffer, PROFILE_STEAM);
            // The dust in the sunbeams of the camera coach, against the depth
            if (this.motes.visible && eyes == 1) {
                commandBuffer.textureBarrier(depth, NriTextureState.ShaderResource, NriTextureState.DepthAttachment);
                commandBuffer.beginRenderingWithDepth(sceneAttachment, depthAttachment);
                commandBuffer.setViewport(0.0, 0.0, this.sceneWidth, this.sceneHeight);
                commandBuffer.setScissor(0, 0, this.sceneWidth, this.sceneHeight);
                this.motes.draw(commandBuffer, slot, 0);
                commandBuffer.endRendering();
                commandBuffer.textureBarrier(depth, NriTextureState.DepthAttachment, NriTextureState.ShaderResource);
            }
            if (eyes > 1 && hdrEyes) {
                commandBuffer.textureBarrier(hdrEyes, NriTextureState.ColorAttachment, NriTextureState.CopySource);
            } else if (hdrMSAttachment) {
                this.resolveScene(commandBuffer);
            } else {
                commandBuffer.textureBarrier(hdr, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
            }
            this.profiler.mark(commandBuffer, PROFILE_MOTES);
            // The glow of whatever is brighter than daylight, wider while the eye is open in a bore (main.js's
            // setGlare, with the shot's own glare)
            // (-vrSim: each eye in turn, its layer copied into hdr, into its half of the window)
            const open = this.view == VIEW_SEAT ? 0.0 : Math.min(1.0, Math.max(0.0, (this.exposureAdapt - 1.0) / (EYE_OPEN - 1.0)));
            const shapes = this.hud.drawsShapes;
            const half: int = Math.floor(this.width / 2);
            commandBuffer.textureBarrier(texture, NriTextureState.Undefined, NriTextureState.ColorAttachment);
            for (let eye = 0; eye < eyes; eye++) {
                if (eyes > 1 && hdrEyes) {
                    commandBuffer.textureBarrier(hdr, NriTextureState.ShaderResource, NriTextureState.CopyDestination);
                    commandBuffer.copyTextureLayer(hdr, 0, hdrEyes, eye);
                    commandBuffer.textureBarrier(hdr, NriTextureState.CopyDestination, NriTextureState.ColorAttachment);
                    this.drawEyeEffects(commandBuffer, slot, eye, hdr, hdrAttachment, depth);
                    commandBuffer.textureBarrier(hdr, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
                }
                this.bloom.setGlare(open, this.shotGlare);
                this.bloom.draw(commandBuffer);

                this.profiler.mark(commandBuffer, PROFILE_BLOOM);
                // The tone mapping into the back buffer (its sRGB view), or, when the HUD has shapes to lay over the
                // frame, into its target of the same format, which the HUD's pass then draws into the back buffer
                if (shapes) {
                    this.hud.beginFrameTarget(commandBuffer);
                } else if (this.vr) {
                    commandBuffer.beginRendering(this.xrAttachments[index * VR_EYES + eye]);
                } else {
                    commandBuffer.beginRendering(this.swapChain.colorAttachment(index));
                }
                if (this.vr) {
                    commandBuffer.setViewport(0.0, 0.0, this.xrWidth, this.xrHeight);
                    commandBuffer.setScissor(0, 0, this.xrWidth, this.xrHeight);
                } else if (eyes > 1) {
                    commandBuffer.setViewport(eye * half, 0.0, half, this.height);
                    commandBuffer.setScissor(eye * half, 0, half, this.height);
                } else {
                    commandBuffer.setViewport(0.0, 0.0, this.width, this.height);
                    commandBuffer.setScissor(0, 0, this.width, this.height);
                }
                commandBuffer.setDescriptorPool(pool);
                commandBuffer.setPipelineLayout(tonemapLayout);
                commandBuffer.setDescriptorSet(0, queuedFrame.tonemapSet);
                // (-vrSim: by where in the viewport, which the plain one, by the pixel, can't be offset by)
                const scaledPipeline = this.tonemapScaledPipeline;
                commandBuffer.setPipeline((this.renderScale < 1.0 || eyes > 1) && scaledPipeline ? scaledPipeline : tonemapPipeline);
                commandBuffer.draw(3, 1, 0, 0);
                if (eye + 1 < eyes) {
                    commandBuffer.endRendering();
                }
                if (eye == 0 && this.windowMirrorOn) {
                    // (while hdr and the glow are still the left eye's)
                    this.windowMirror.draw(commandBuffer, pool, tonemapLayout, queuedFrame.tonemapSet, this.xrWidth, this.xrHeight);
                }
            }
            if (shapes) {
                commandBuffer.endRendering();
                this.hud.endFrameTarget(commandBuffer, slot);
                commandBuffer.beginRendering(this.swapChain.colorAttachment(index));
                commandBuffer.setViewport(0.0, 0.0, this.width, this.height);
                commandBuffer.setScissor(0, 0, this.width, this.height);
                this.hud.draw(commandBuffer, slot);
            }
            // The HUD's words and the panel (their colours stored as they are: the HUD's are linear already)
            if (this.uiReady) {
                this.sample.drawImguiUnconverted(commandBuffer, this.viewFormat);
            }
            commandBuffer.endRendering();
            if (eyes > 1 && hdrEyes) {
                commandBuffer.textureBarrier(hdrEyes, NriTextureState.CopySource, NriTextureState.ShaderResource);
            }

            this.profiler.mark(commandBuffer, PROFILE_OUTPUT);
            this.profiler.end(commandBuffer, frameIndex);
            if (this.vr) {
                // -test: every frame's layers read back (the last one rendered is checked); the image given back in
                // ColorAttachment, as the runtime acquired it
                if (this.xrReadbackBuffers.length == VR_EYES) {
                    commandBuffer.textureBarrier(texture, NriTextureState.ColorAttachment, NriTextureState.CopySource);
                    for (let k = 0; k < VR_EYES; k++) {
                        commandBuffer.readbackTextureLayerToBuffer(this.xrReadbackBuffers[k], this.xrRowPitch, texture, this.xrWidth,
                            this.xrHeight, k);
                    }
                    commandBuffer.textureBarrier(texture, NriTextureState.CopySource, NriTextureState.ColorAttachment);
                }
                commandBuffer.end();
                this.queue.submitCommandBuffer(commandBuffer);
                this.xrRendered++;
                this.finishFrame(frameIndex);
                return;
            }
            let presentFrom = NriTextureState.ColorAttachment;
            const readbackBuffer = this.readbackBuffer;
            if (readbackBuffer && frameIndex == this.testFrames - 1) {
                commandBuffer.textureBarrier(texture, NriTextureState.ColorAttachment, NriTextureState.CopySource);
                commandBuffer.readbackTextureToBuffer(readbackBuffer, this.rowPitch, texture, this.width, this.height);
                presentFrom = NriTextureState.CopySource;
            }
            commandBuffer.textureBarrier(texture, presentFrom, NriTextureState.Present);
            commandBuffer.end();
            this.swapChain.submit(commandBuffer, index);
            if (this.uiReady) {
                this.sample.imguiEndFrame();
            }
            this.swapChain.present(index);
            this.finishFrame(frameIndex);
        }

        // After a frame's work is submitted (into the window or, with -vr, the headset): -profile's numbers and the
        // sound.
        finishFrame(frameIndex: int) {
            if (this.profiling) {
                this.profileCpu += this.sample.getFrameTime();
                this.profileFrames++;
                this.wall(this.sample.getFrameTime() * 1000.0);
                if (this.profiler.read(frameIndex, this.queuedFrames.length)) {
                    console.log(`Profile: frame ${formatFixed(this.profileCpu * 1000.0 / this.profileFrames, 2)} ms, GPU ${this.profiler.report()}`);
                    this.profileCpu = 0.0;
                    this.profileFrames = 0;
                }
            }
            // (the sound after the frame's GPU work is recorded: it reads the steam's frame of this frame)
            this.updateSound();
        }

        /** The soundtrack's frame (main.js's frame record), from the camera as the steam's frame has it. */
        updateSound() {
            const f = this.steam.frame;
            const sf = this.soundFrame;
            sf.dt = this.frameDt();
            sf.time = this.time;
            sf.sFront = f.sFront;
            sf.speed = f.speed;
            sf.interior = f.interior;
            sf.tunnelFactor = f.tunnelFactor;
            sf.t = this.tod.t;
            sf.x = f.camX;
            sf.y = f.camY;
            sf.z = f.camZ;
            sf.rx = f.rightX;
            sf.ry = f.rightY;
            sf.rz = f.rightZ;
            sf.fx = f.forwardX;
            sf.fy = f.forwardY;
            sf.fz = f.forwardZ;
            this.sound.update(this.world.value, sf);
        }

        readBack(): int[] {
            if (this.vr) {
                return this.readBackXr();
            }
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

        // -vr: the last frame rendered, its two layers side by side (as -vrSim's window), or empty.
        readBackXr(): int[] {
            const device = this.device;
            if (!device || this.xrReadbackBuffers.length != VR_EYES || this.xrRendered == 0) {
                return [];
            }
            device.waitIdle();
            const w = this.xrWidth;
            const h = this.xrHeight;
            const pixels: int[] = [];
            for (let i = 0; i < 2 * w * h; i++) {
                pixels.push(0);
            }
            for (let k = 0; k < VR_EYES; k++) {
                const layer: int[] = [];
                for (let i = 0; i < w * h; i++) {
                    layer.push(0);
                }
                if (this.xrReadbackBuffers[k].readRGBA8(this.xrRowPitch, w, h, this.readbackFormat, Ref(layer[0]), layer.length) == 0) {
                    return [];
                }
                for (let y = 0; y < h; y++) {
                    for (let x = 0; x < w; x++) {
                        pixels[y * 2 * w + k * w + x] = layer[y * w + x];
                    }
                }
            }
            return pixels;
        }

        destroy() {
            // the sound's device and thread first (opened with the example, whether or not the GPU came up)
            this.sound.destroy();
            const device = this.device;
            if (device) {
                device.waitIdle();
                this.destroySizedTargets();
                // (-profile's query pool and readback buffer)
                this.profiler.destroy();
                for (const chunk of this.chunks) {
                    chunk.vertexBuffer.destroy();
                    chunk.indexBuffer.destroy();
                }
                for (const chunk of this.droppedChunks) {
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
                for (const pipeline of [this.terrainPipeline, this.terrainShadowPipeline, this.skyPipeline, this.terrainMirrorPipeline,
                    this.skyMirrorPipeline, this.envPipeline, this.tonemapPipeline, this.tonemapScaledPipeline, this.resolvePipeline,
                    this.terrainMvPipeline, this.skyMvPipeline]) {
                    if (pipeline) {
                        pipeline.destroy();
                    }
                }
                for (const layout of [this.drawLayout, this.envLayout, this.tonemapLayout, this.resolveLayout]) {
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
                this.hud.destroy();
                if (this.uiReady) {
                    this.sample.destroyImgui();
                }
                for (const view of this.shadowMapViews) {
                    view.destroy();
                }
                for (const texture of this.shadowTextures) {
                    texture.destroy();
                }
                this.swapChain.destroy();
                this.windowMirror.destroy();
                destroyBuffer(this.readbackBuffer);
                for (const attachment of this.xrAttachments) {
                    attachment.destroy();
                }
                for (const buffer of this.xrReadbackBuffers) {
                    buffer.destroy();
                }
                this.frames.destroy();
                // OpenXR's (its swapchain's textures too) before the device
                if (this.vr) {
                    Nri.xrDestroy();
                }
                device.destroy();
            } else if (this.vr) {
                Nri.xrDestroy();
            }
            this.sample.destroy();
        }
    }

    export function main(argc: int, argv: Ref<string>) {
        const sample = NriSample.create();
        sample.useResizableWindow();
        const args = new GoldenLineNriArgs();
        args.parse(sample, argc, argv);
        if (args.ui) {
            sample.useImgui();
        }
        return new GoldenLine(sample, args).run(argc, argv);
    }
}

// tslang starts the program at a global main.
function main(argc: int, argv: Ref<string>) {
    return GoldenLineNri.main(argc, argv);
}
