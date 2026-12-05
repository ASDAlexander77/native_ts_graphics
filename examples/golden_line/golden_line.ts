// donut.ts (the class wrappers over donut_interop.d.ts) comes in through input_pass.ts: tslang
// would load it twice if this file referenced it too.
import { InputPass } from "../../core/input_pass";
import { Args } from "../../core/args";
import { TestCheck } from "../../core/test_check";
import {
    World, NoiseTextures, NOISE_SIZE, SEED, CHUNK_LEN, ORIGIN_STEP, START_Z, SUN_AZIMUTH, linearFromHex,
    lerp, smoothstep, deg,
} from "./golden_line_world";
import { TreeRenderer, VEG_CLEAR_NONE, VEG_CLEAR_BRIDGE, VEG_CLEAR_TRACKSIDE, VEG_CLEAR_DRONE } from "./golden_line_vegetation";
import { WaterRenderer } from "./golden_line_water";
import { GrassRenderer } from "./golden_line_grass";
import { TrainRenderer, TRN_CAMERA_COACH } from "./golden_line_train";
import { StructuresRenderer } from "./golden_line_structures";
import { SunShadows, SH_CASCADES } from "./golden_line_shadows";
import { Steam, SteamLight } from "./golden_line_steam";
import { Motes } from "./golden_line_motes";
import { Bloom } from "./golden_line_bloom";
import { Cameraman, ShotContext, ShotOptions, ShotPose, SHOT_NAMES, shTrainLength, SHOT_DRONE, SHOT_TRACKSIDE, SHOT_BRIDGE, SHOT_INTERIOR, SHOT_TUNNEL, SHOT_CAB } from "./golden_line_shots";
import { Birds } from "./golden_line_birds";
import { Hud, HUD_SOUND_NONE, HUD_SOUND_ON, HUD_SOUND_OFF } from "./golden_line_hud";
import { Sound, SoundFrame, SOUND_NONE, SOUND_OFF } from "./golden_line_sound";

// The Golden Line's ground and sky: an endless line through European-style countryside at golden
// hour, from golden-line (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026
// Prasenjit (StarKnightt)), a three.js WebGPU page. Its world is generated on the CPU as the
// original's is (examples/golden_line/golden_line_world.ts, the same arrays to the last bit); its node materials are
// HLSL here (shaders/golden_line.hlsl, golden_line_trees.hlsl). Its trees are planted, grown and
// textured as the original's are (examples/golden_line/golden_line_trees.ts, golden_line_treegen.ts,
// golden_line_textures.ts) and culled and drawn on the GPU (examples/golden_line/golden_line_vegetation.ts); its lakes
// and rivers too (examples/golden_line/golden_line_water.ts, shaders/golden_line_water.hlsl), with the planar mirror
// the original gives the one body that fills most of the view; and its wheat, grass, wildflowers and
// reeds (examples/golden_line/golden_line_grass.ts, shaders/golden_line_grass.hlsl); and its train, the engine, tender and
// five coaches running on the line (examples/golden_line/golden_line_train.ts, golden_line_loco.ts, golden_line_tender.ts,
// golden_line_coach.ts, shaders/golden_line_train.hlsl; -trainz <z> puts its front buffer at z), with the
// footplate and its crew (golden_line_cab.ts) and the furnished saloon of the camera coach
// (golden_line_saloon.ts, shaders/golden_line_interior.hlsl); and beside the line its permanent way and
// lineside (examples/golden_line/golden_line_structures.ts, golden_line_trackway.ts, golden_line_lineside.ts,
// shaders/golden_line_structures.hlsl): ballast, rails and sleepers, telegraph poles and wires, fences,
// quarter-mile posts, bales, dry-stone walls and the outlying farms (golden_line_houses.ts); the viaducts
// and river bridges (golden_line_bridges.ts); and the tunnels, their portals and planting, lit inside by
// their mouths, oil lamps and the engine (golden_line_tunnel.ts, golden_line_portal.ts); and the station
// towns, their stations, houses, churches, gardens and gas lamps (golden_line_station.ts, the name boards
// lettered by golden_line_signs.ts); the sun's shadows (golden_line_shadows.ts); and the engine's steam,
// its puffs moved and lit as one body on the CPU (golden_line_plume.ts) and drawn as six-way-lit cards from
// an atlas baked at start-up (golden_line_puffs.ts, golden_line_steam.ts, shaders/golden_line_puffs.hlsl,
// golden_line_steam.hlsl), with its soft shadow on the land; and the flocks of rooks, geese and pigeons
// in its sky (golden_line_birds.ts, shaders/golden_line_birds.hlsl); and the dust hanging in the sunbeams
// of the camera coach (golden_line_motes.ts, shaders/golden_line_motes.hlsl); and the bloom on real light,
// three's BloomNode widened while the eye is open in a bore (golden_line_bloom.ts,
// shaders/golden_line_bloom.hlsl); and the cameraman's six takes (golden_line_shots.ts): the drone chase,
// beside the rails, the viaduct, the window seat, out of the tunnel and the driver's cab (-shot <name>, with
// -seed, -side, -at and the seat's -variant and -bay as the original's shot options), the view kept open
// through the trees and poles they look through, and the tunnel take's dazzle; -preset <name> composes one
// of the original's capture presets; and the director (cameraman.js: -director, the D key or the panel),
// which cuts from take to take, timing a cut to a tunnel exit or a viaduct coming up and sending the train on
// down the line when the next take needs somewhere else, once that place has streamed in beside the train's
// own; by hand the keys 1-5 and C choose a camera, and dragging with the left button looks about. After
// dusk the engine's headlight throws its pool on the line ahead (train/index.js's SpotLight).
// W and S open and close the throttle (or the panel's speed; -speed <m/s> starts the ride at it).
// -clock <seconds> holds the ride's clock still, as the original's captures are taken. The HUD
// (golden_line_hud.ts, hud.js) shows the hour, the next station, the speed and the buttons; H (or its button)
// hides it all for photo mode, a click or Escape brings it back, / shows the keys (-nohud: no HUD; -hud: in
// a -test still too). The soundtrack (golden_line_sound.ts, audio/*.js) is synthesised from a bank of samples
// built in code (golden_line_soundbank.ts) through Web Audio's nodes (examples/golden_line/web_audio.cpp, on miniaudio): M
// (or its button) mutes it; -nosound goes without (as a -test does).
namespace GoldenLine {
    // the exposure multiplier of an eye used to the dark (main.js)
    const EYE_OPEN = 3.8;
    // Test mode: the frames rendered.
    const TEST_FRAMES = 30;

    // -test: checks the last frame of the opening take: the low morning sky bright over the land, clear of the
    // steam at the right, the ground warm below. From the
    // driver's cab: the bright sky beyond the boiler, the frame lit; from the window seat: the crimson
    // velvet of the armchairs, the room lit.
    function checkFrame(app: App, view: int) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const total = check.width * check.height;
        const dark = check.countInRange(0, 8, 0, 8, 0, 8, 0, 0, check.width, check.height);
        if (view == VIEW_CAB) {
            const sky = check.rgb(check.width / 4, 2);
            if (((sky >> 16) & 0xFF) + ((sky >> 8) & 0xFF) + (sky & 0xFF) < 300) {
                return "the sky beyond the boiler isn't bright";
            }
            return check.share(total - dark, total, 90.0, 100.0, "Lit");
        }
        if (view == VIEW_SEAT) {
            const velvet = check.countInRange(110, 255, 0, 70, 0, 70, 0, 0, check.width, check.height);
            const shown = check.share(velvet, total, 4.0, 60.0, "Velvet");
            if (shown != "") {
                return shown;
            }
            return check.share(total - dark, total, 90.0, 100.0, "Lit");
        }
        const sky = check.rgb(check.width * 7 / 8, 2);
        if (((sky >> 16) & 0xFF) + ((sky >> 8) & 0xFF) + (sky & 0xFF) < 540) {
            return "the sky over the land isn't bright";
        }
        const ground = check.rgb(check.width / 2, check.height - 3);
        if ((ground & 0xFF) <= ((ground >> 16) & 0xFF)) {
            return "the ground isn't warm";
        }
        // (the train's underframe in its own shade, the wires and the sleepers against the low sun are near
        // black)
        return check.share(total - check.countInRange(0, 8, 0, 8, 0, 8, 0, 0, check.width, check.height), total,
            94.0, 100.0, "Lit");
    }

    const WINDOW_TITLE = "Donut Example: The Golden Line";

    // The ride: the original's cruising speed (main.js), 18 m/s, and its top speed; W/S (controls.js's
    // throttle) speed it up or slow it down by 7.5 m/s every second they're held.
    const CRUISE = 18.0;
    const MAX_SPEED = 36.0;
    const THROTTLE = 7.5;

    // The cameras (the original's shots.js): from beside the line, the driver's cab, the window seat.
    const VIEW_OUTSIDE = 0;
    const VIEW_CAB = 1;
    const VIEW_SEAT = 2;
    // The panel's camera buttons, in the original's key order (1-5, C).
    const GL_SHOT_LABELS: string[] = ["Drone chase", "Beside the rails", "Viaduct", "Window seat", "Out of the tunnel", "Driver's cab"];
    const GL_SHOT_ORDER: int[] = [SHOT_DRONE, SHOT_TRACKSIDE, SHOT_BRIDGE, SHOT_INTERIOR, SHOT_TUNNEL, SHOT_CAB];
    // the HUD's label for each camera key (controls.js's SHOT_NAMES, the page folding their double spaces), in
    // GL_SHOT_ORDER
    const GL_SHOT_KEY_NAMES: string[] = ["1 Drone", "2 Trackside", "3 Viaduct", "4 Window seat", "5 Tunnel exit"];
    // a click that wanders no further than this many pixels is a click, not a drag (controls.js's CLICK_SLOP)
    const CLICK_SLOP = 6.0;

    // How far ahead of and behind the camera the ground is kept (the original's streamer).
    const BEHIND = 1100.0;
    const AHEAD = 2500.0;
    const KEEP_MARGIN = 220.0;
    // seconds between the pieces built of the place the train is about to be sent to
    const ELSEWHERE_INTERVAL = 0.25;

    // The original's camera: 0.5 m to 14 km.
    const Z_NEAR = 0.5;
    const Z_FAR = 14000.0;

    // Interleaved vertex: position, normal, colour (3 floats each), weights, extra (4), field (2).
    const VERTEX_FLOATS = 19;

    // struct Globals in golden_line.hlsl, as f32 offsets: worldToClip, then float4s.
    const G_CAMERA_POS = 16;
    const G_CAMERA_RIGHT = 20;
    const G_CAMERA_UP = 24;
    const G_CAMERA_FORWARD = 28;
    const G_SUN_DIR = 32;
    const G_LIGHT_DIR = 36;
    const G_SUN_COLOR = 40;
    const G_ZENITH = 44;
    const G_MID = 48;
    const G_HORIZON_SUN = 52;
    const G_HORIZON_AWAY = 56;
    const G_GLOW = 60;
    const G_FOG_SUN = 64;
    const G_FOG_AWAY = 68;
    const G_VALLEY = 72;
    const G_CLOUD_LIT = 76;
    const G_CLOUD_SHADE = 80;
    const G_CLOUD_SHIFT = 84;
    const G_GROUND_BOUNCE = 88;
    const G_BOUNCE = 92;
    const G_HEMI_SKY = 96;
    const G_HEMI_GROUND = 100;
    const G_RIDGE_SHIFT = 104;
    const G_TONE = 112;
    const G_MIRROR = 116;
    const G_HEAD_POS = 120;
    const G_HEAD_DIR = 124;
    const G_FLOATS = 128;

    // --- Time of day (src/render/timeofday.js) ---------------------------------------------------
    // golden hour -> sunset -> dusk -> blue hour, every value that depends on the hour keyed here.

    // Per key: t, sunElevation, sunIntensity, hemiIntensity, groundFill, fogDensity, valleyDensity,
    // exposure, lamps, cloudAmount, glow, stars.
    const KEY_NUMBERS = 12;
    const KEYS: number[] = [
        0.0, 11.0, 5.4, 1.0, 0.64, 0.00019, 0.0017, 0.98, 0.0, 0.46, 1.0, 0.0,
        0.24, 6.2, 5.0, 0.92, 0.68, 0.00021, 0.0021, 1.02, 0.0, 0.48, 1.15, 0.0,
        0.46, 1.8, 2.9, 1.12, 0.84, 0.00022, 0.0022, 1.12, 0.3, 0.5, 1.25, 0.0,
        0.6, -1.2, 0.62, 0.9, 1.0, 0.00022, 0.002, 1.24, 0.78, 0.5, 0.9, 0.08,
        0.78, -4.2, 0.3, 0.84, 1.0, 0.0002, 0.0017, 1.38, 1.0, 0.46, 0.55, 0.4,
        1.0, -7.5, 0.26, 0.76, 1.0, 0.00018, 0.0014, 1.5, 1.0, 0.42, 0.28, 0.85,
    ];
    // Per key: sunColor, skyZenith, skyMid, skyHorizonSun, skyHorizonAway, skyGlow, fogSun, fogAway,
    // hemiSky, hemiGround, cloudLit, cloudShade (sRGB).
    const KEY_COLORS = 12;
    const COLORS: int[] = [
        0xffc683, 0x537aa9, 0xa8b2bb, 0xf6cd98, 0xe3cbac, 0xffbd72, 0xe9bd8c, 0xc3b1a6, 0xb3bbd2, 0x97744a, 0xffe0b6, 0x93929f,
        0xffac5e, 0x48699c, 0x949db2, 0xffbd78, 0xc4aca8, 0xffa653, 0xea9f68, 0xa19dac, 0x93a8d2, 0x7f5b3c, 0xffc08a, 0x7f7890,
        0xff7a34, 0x3d5880, 0x8a8b92, 0xff8c44, 0x93809e, 0xff7a30, 0xd57a52, 0x7a7494, 0x978cb4, 0x77492f, 0xff8d58, 0x584f73,
        0xff6a46, 0x233763, 0x51598a, 0xe8784e, 0x5d628c, 0xf2663a, 0x9c6366, 0x51587c, 0x6674ae, 0x332a33, 0xe97a6a, 0x353a5c,
        0x8a8fd0, 0x142348, 0x2e3d6c, 0x9c6270, 0x34426c, 0xb05a58, 0x584a66, 0x2f3b61, 0x4d609c, 0x1d1c28, 0x84607a, 0x222b4a,
        0x7c8cc8, 0x0b1634, 0x1c2a54, 0x574a6c, 0x212e55, 0x5c4668, 0x35344f, 0x1f2a4a, 0x394c86, 0x141520, 0x453e60, 0x161d38,
    ];
    const KEY_COUNT = 6;

    // Indices into TimeOfDay.numbers and (x 3) TimeOfDay.colors.
    const SUN_ELEVATION = 1;
    const SUN_INTENSITY = 2;
    const HEMI_INTENSITY = 3;
    const GROUND_FILL = 4;
    const FOG_DENSITY = 5;
    const VALLEY_DENSITY = 6;
    const EXPOSURE = 7;
    const LAMPS = 8;
    const CLOUD_AMOUNT = 9;
    const GLOW = 10;
    const STARS = 11;
    const C_SUN = 0;
    const C_ZENITH = 1;
    const C_MID = 2;
    const C_HORIZON_SUN = 3;
    const C_HORIZON_AWAY = 4;
    const C_GLOW = 5;
    const C_FOG_SUN = 6;
    const C_FOG_AWAY = 7;
    const C_HEMI_SKY = 8;
    const C_HEMI_GROUND = 9;
    const C_CLOUD_LIT = 10;
    const C_CLOUD_SHADE = 11;

    // Seconds spent crossing each stretch of the day (golden hour lingers).
    const PACE_TO: number[] = [0.46, 0.78, 1.0];
    const PACE_SECONDS: number[] = [235.0, 165.0, 110.0];

    @final
    @final
    class TimeOfDay {
        t: number;
        speed = 1.0;
        numbers: number[] = [];
        colors: number[] = [];
        // The keys' colours in linear RGB.
        private linear: number[] = [];

        constructor(start: number) {
            for (let i = 0; i < KEY_COUNT * KEY_COLORS * 3; i++) {
                this.linear.push(0.0);
            }
            for (let i = 0; i < KEY_COUNT * KEY_COLORS; i++) {
                linearFromHex(COLORS[i], this.linear, i * 3);
            }
            for (let i = 0; i < KEY_NUMBERS; i++) {
                this.numbers.push(0.0);
            }
            for (let i = 0; i < KEY_COLORS * 3; i++) {
                this.colors.push(0.0);
            }
            this.t = start;
            this.evaluate();
        }

        set(t: number) {
            this.t = Math.max(0.0, Math.min(1.0, t));
            this.evaluate();
        }

        update(dt: number) {
            const step = dt * this.speed;
            if (this.t >= 1.0) {
                return;
            }
            let leg = 0;
            while (leg < 2 && this.t >= PACE_TO[leg]) {
                leg++;
            }
            const from = leg == 0 ? 0.0 : PACE_TO[leg - 1];
            this.t = Math.min(1.0, this.t + (step * (PACE_TO[leg] - from)) / PACE_SECONDS[leg]);
            this.evaluate();
        }

        private evaluate() {
            const v = Math.max(0.0, Math.min(1.0, this.t));
            let i = 0;
            while (i < KEY_COUNT - 2 && v > KEYS[(i + 1) * KEY_NUMBERS]) {
                i++;
            }
            const a = i * KEY_NUMBERS;
            const b = (i + 1) * KEY_NUMBERS;
            const raw = (v - KEYS[a]) / (KEYS[b] - KEYS[a]);
            const mixF = lerp(raw, smoothstep(0.0, 1.0, raw), 0.35);
            for (let k = 0; k < KEY_NUMBERS; k++) {
                this.numbers[k] = lerp(KEYS[a + k], KEYS[b + k], mixF);
            }
            for (let k = 0; k < KEY_COLORS * 3; k++) {
                this.colors[k] = lerp(this.linear[i * KEY_COLORS * 3 + k], this.linear[(i + 1) * KEY_COLORS * 3 + k], mixF);
            }
            this.numbers[0] = v;
        }
    }

    // The far ridges (src/render/ridges.js): the share of the camera's travel each ring follows, the
    // metres of country one noise tile stands for, and where each ring starts.
    const RIDGE_DRIFT: number[] = [0.5, 0.4, 0.32, 0.26];
    const RIDGE_TILE: number[] = [9200.0, 11500.0, 15000.0, 19000.0];
    const RIDGE_AT: number[] = [0.13, 0.71, 0.57, 0.23, 0.31, 0.47, 0.83, 0.05];

    // --- The program ------------------------------------------------------------------------------

    // The original's opening take (main.js's OPENING): riding behind the engine, the engine and the
    // horizon on chosen marks, no telegraph pole crossing the engine while the take plays.
    // v turned by angle a (radians, right-handed) about the unit axis k
    function glRotate(v: number[], k: number[], a: number): number[] {
        const c = Math.cos(a), s = Math.sin(a);
        const d = (k[0] * v[0] + k[1] * v[1] + k[2] * v[2]) * (1.0 - c);
        return [v[0] * c + (k[1] * v[2] - k[2] * v[1]) * s + k[0] * d,
            v[1] * c + (k[2] * v[0] - k[0] * v[2]) * s + k[1] * d,
            v[2] * c + (k[0] * v[1] - k[1] * v[0]) * s + k[2] * d];
    }

    function glNormalize(v: number[]): number[] {
        const l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
        return [v[0] / l, v[1] / l, v[2] / l];
    }

    // The camera a shot is seen from: out of doors, or riding in the cab or the camera coach.
    function glViewOf(shot: int): int {
        return shot == SHOT_INTERIOR ? VIEW_SEAT : shot == SHOT_CAB ? VIEW_CAB : VIEW_OUTSIDE;
    }

    function glOpening(o: ShotOptions) {
        o.seed = 5.0;
        o.side = -1.0;
        o.back = 13.0;
        o.lat0 = 19.0;
        o.lat1 = 17.2;
        o.up0 = 3.5;
        o.up1 = 3.15;
        o.along0 = -15.5;
        o.along1 = -18.0;
        o.fov = 33.0;
        o.place = [0.65, 0.44, 0.675, 0.455];
        o.clear = 2.2;
        o.sight = 0.5;
        o.crop = 1.7;
        o.clearPoles = [1640.0, 2160.0];
        o.clearPolesSet = true;
    }

    class GoldenLineArgs extends Args {
        // -time <0..1>: the hour to start at, 0 golden hour to 1 blue hour (0.1 by default).
        time = 0.1;
        // -dayspeed <x>: how fast the day passes (1 by default; 0 holds the hour).
        daySpeed = 1.0;
        // -speed <m/s>: the train's speed (18 by default, up to 36; composeNow's speed), W/S changing it after.
        speed = CRUISE;
        // -eye <x> <y> <z> -target <x> <y> <z>: a still camera, in world metres (the original's
        // inspect shot with space 'world'), instead of the ride along the line.
        eye: number[] = [];
        target: number[] = [];
        // -fov <degrees>: the vertical field of view (40 by default).
        fov = 40.0;
        // -vehicle <k>: -eye and -target are in vehicle k's own frame (the inspect shot's space
        // 'vehicle': x to the left, y up from the rail head, z forward), and -near <m> the near plane.
        vehicle = -1;
        near = -1.0;
        // -base <z>: where the ride starts (the opening, by default); with -eye, the z the floating
        // origin follows (the eye's, by default).
        base = -1.0;
        // -trainz <z>: where the engine's front buffer stands (with -eye: at -base, as the original's
        // composed shots put it; on the ride: 30 m ahead of the camera). It holds the train still.
        trainZ = -1.0;
        // -shot <drone|trackside|bridge|tunnel|seat|cab>: the camera (shots.js's rigs): the drone chase, beside
        // the rails, the viaduct, out of a tunnel, the window seat or the driver's cab; by default the
        // original's opening take. The train is sent to where the shot works if it doesn't here (from -base).
        // -variant <0|1> (the seat: over the table, or across the aisle), -side <1|-1> (the seat's side of
        // the coach; the drone's side of the line), -bay <0..6> (which window), -seed <n> (the shot's own
        // random stream), -at <seconds|pass> (how far into the shot, played at 60 Hz as the original's
        // composeNow; pass: the trackside camera just before the engine draws level).
        shot: int = -1;
        view = VIEW_OUTSIDE;
        opts = new ShotOptions();
        atPass = false;
        // -preset <name>: one of the original's composed camera presets (main.js's PRESETS): hero, drone,
        // trackside, bridge, interior, tunnel, sunset, dusk, dusk-interior, cab, dusk-cab, motion.
        preset = "";
        // -director: the original's director mode from the start (cameraman.js): it cuts from take to take
        // every 6 to 10 seconds, sending the train on down the line when the next take needs somewhere else.
        director = false;
        // -hud: the HUD in a -test still too, all of it at once (the keys shown; the frame then goes unchecked);
        // -nohud: no HUD at all.
        hud = false;
        noHud = false;
        // -noshadows: no sun shadow cascades (the baked hill shadows stay).
        noShadows = false;
        // -nosound: no sound (a -test never has any).
        noSound = false;
        variant = 0;
        side = 1.0;
        sideSet = false;
        bay = 3;
        at = 0.0;
        // -clock <seconds>: the ride's clock, held still (the steam, the drift of the air and the water stop).
        clock = -1.0;

        protected parseOptions() {
            for (let i = 1; i < this.argc; i++) {
                const arg = this[i];
                if (arg == "-time" && i + 1 < this.argc) {
                    this.time = parseFloat(this[i + 1]);
                    i++;
                } else if (arg == "-dayspeed" && i + 1 < this.argc) {
                    this.daySpeed = parseFloat(this[i + 1]);
                    i++;
                } else if (arg == "-speed" && i + 1 < this.argc) {
                    this.speed = parseFloat(this[i + 1]);
                    i++;
                } else if (arg == "-eye" && i + 3 < this.argc) {
                    this.eye = [parseFloat(this[i + 1]), parseFloat(this[i + 2]), parseFloat(this[i + 3])];
                    i += 3;
                } else if (arg == "-target" && i + 3 < this.argc) {
                    this.target = [parseFloat(this[i + 1]), parseFloat(this[i + 2]), parseFloat(this[i + 3])];
                    i += 3;
                } else if (arg == "-vehicle" && i + 1 < this.argc) {
                    this.vehicle = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-near" && i + 1 < this.argc) {
                    this.near = parseFloat(this[i + 1]);
                    i++;
                } else if (arg == "-noshadows") {
                    this.noShadows = true;
                } else if (arg == "-nosound") {
                    this.noSound = true;
                } else if (arg == "-hud") {
                    this.hud = true;
                } else if (arg == "-nohud") {
                    this.noHud = true;
                } else if (arg == "-fov" && i + 1 < this.argc) {
                    this.fov = parseFloat(this[i + 1]);
                    i++;
                } else if (arg == "-base" && i + 1 < this.argc) {
                    this.base = parseFloat(this[i + 1]);
                    i++;
                } else if (arg == "-trainz" && i + 1 < this.argc) {
                    this.trainZ = parseFloat(this[i + 1]);
                    i++;
                } else if (arg == "-shot" && i + 1 < this.argc) {
                    const shot = this[i + 1];
                    this.shot = shot == "seat" ? SHOT_INTERIOR : SHOT_NAMES.indexOf(shot);
                    i++;
                } else if (arg == "-director") {
                    this.director = true;
                } else if (arg == "-preset" && i + 1 < this.argc) {
                    this.preset = this[i + 1];
                    i++;
                } else if (arg == "-seed" && i + 1 < this.argc) {
                    this.opts.seed = parseFloat(this[i + 1]);
                    i++;
                } else if (arg == "-variant" && i + 1 < this.argc) {
                    this.variant = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-side" && i + 1 < this.argc) {
                    this.side = parseFloat(this[i + 1]) < 0.0 ? -1.0 : 1.0;
                    this.sideSet = true;
                    i++;
                } else if (arg == "-bay" && i + 1 < this.argc) {
                    this.bay = Math.max(0, Math.min(6, parseInt(this[i + 1])));
                    i++;
                } else if (arg == "-clock" && i + 1 < this.argc) {
                    this.clock = parseFloat(this[i + 1]);
                    i++;
                } else if (arg == "-at" && i + 1 < this.argc) {
                    if (this[i + 1] == "pass") {
                        this.atPass = true;
                    } else {
                        this.at = parseFloat(this[i + 1]);
                    }
                    i++;
                }
            }
            this.applyPreset();
            const o = this.opts;
            if (this.shot == SHOT_INTERIOR) {
                o.variant = this.variant;
                o.side = this.side;
                o.bay = this.bay;
            } else if (this.shot == SHOT_DRONE && this.sideSet) {
                o.side = this.side;
            }
            if (this.shot < 0) {
                // the original's opening (main.js: cameraman.start(ctx, 'drone', OPENING))
                this.shot = SHOT_DRONE;
                glOpening(o);
            }
            this.view = this.eye.length == 3 ? VIEW_OUTSIDE : this.shot == SHOT_INTERIOR ? VIEW_SEAT : this.shot == SHOT_CAB ? VIEW_CAB : VIEW_OUTSIDE;
        }

        // main.js's PRESETS: the shot, the hour, how far in, its seed and options, where along the line.
        private applyPreset() {
            const name = this.preset;
            if (name == "") {
                return;
            }
            const o = this.opts;
            if (name == "hero" || name == "sunset") {
                this.shot = SHOT_DRONE;
                glOpening(o);
                this.time = name == "hero" ? 0.1 : 0.36;
                this.at = name == "hero" ? 1.2 : 3.0;
                if (name == "sunset") {
                    o.lat0 = 19.5;
                    o.lat1 = 18.0;
                    o.up0 = 3.5;
                    o.up1 = 3.2;
                    o.fov = 34.0;
                    o.place = [0.665, 0.5, 0.66, 0.51];
                    this.base = START_Z;
                }
            } else if (name == "drone") {
                this.shot = SHOT_DRONE;
                this.time = 0.12;
                this.at = 3.0;
                o.seed = 21.0;
                o.side = -1.0;
                this.base = 4350.0;
            } else if (name == "trackside" || name == "motion" || name == "dusk") {
                this.shot = SHOT_TRACKSIDE;
                this.time = name == "dusk" ? 0.7 : 0.12;
                this.atPass = true;
                o.seed = name == "dusk" ? 12.0 : 4.0;
                this.base = name == "dusk" ? 4300.0 : 1500.0;
            } else if (name == "bridge") {
                this.shot = SHOT_BRIDGE;
                this.time = 0.17;
                this.at = 3.5;
                o.seed = 3.0;
            } else if (name == "interior" || name == "dusk-interior") {
                this.shot = SHOT_INTERIOR;
                this.time = name == "interior" ? 0.14 : 0.74;
                this.at = 2.5;
                o.seed = 3.0;
                this.variant = name == "interior" ? 0 : 1;
                this.side = 1.0;
                this.bay = 3;
            } else if (name == "tunnel") {
                this.shot = SHOT_TUNNEL;
                this.time = 0.12;
                this.at = 3.8;
                o.seed = 2.0;
            } else if (name == "cab" || name == "dusk-cab") {
                this.shot = SHOT_CAB;
                this.time = name == "cab" ? 0.12 : 0.72;
                this.at = 2.0;
                o.seed = 3.0;
            }
        }
    }

    // One streamed chunk's ground on the GPU.
    @final
    @final
    class ChunkMesh {
        constructor(public index: int, public z0: number, public vertexBuffer: BufferHandle, public indexBuffer: BufferHandle,
            public indexCount: int, public castStart: int, public castCount: int) {
        }
    }

    @final
    class GroundAndSkyPass {
        private app: App;
        private args: GoldenLineArgs;
        private world: Shared<World>;
        tod: TimeOfDay;
        // The ride: distance along the line, and whether it moves.
        private s: number;
        riding = true;
        // Which camera: the running shot (shots.js's rigs), or a still camera from -eye.
        view = VIEW_OUTSIDE;
        private cameraman: Cameraman;
        private shotContext = new ShotContext();
        private inspect = false;
        // the train was sent somewhere else for a shot: stream the place in at once
        private jumped = false;
        private treesJumped = false;
        private time = 0.0;
        private cloudShiftX = 0.0;
        private cloudShiftY = 0.0;

        private terrainVS: ShaderHandle;
        private terrainPS: ShaderHandle;
        private skyVS: ShaderHandle;
        private skyPS: ShaderHandle;
        private tonemapVS: ShaderHandle;
        private tonemapPS: ShaderHandle;
        private envPipeline: ComputePipelineHandle;
        private inputLayout: InputLayoutHandle;
        private drawLayout: BindingLayoutHandle;
        private tonemapLayout: BindingLayoutHandle;
        private constantBuffer: BufferHandle;
        private shBuffer: BufferHandle;
        private noiseTexture: TextureHandle;
        private normalTexture: TextureHandle;
        private drawSet: BindingSet;
        private envSet: BindingSet;
        private tonemapSet: BindingSet;

        // Created on the first frame (the size of the back buffer), dropped on resize.
        private hdr: TextureHandle | null = null;
        private depth: TextureHandle | null = null;
        private ldr: TextureHandle | null = null;
        private hdrFramebuffer: FramebufferHandle | null = null;
        private ldrFramebuffer: FramebufferHandle | null = null;
        private terrainPipeline: GraphicsPipelineHandle | null = null;
        // the ground's near strip into the sun's shadow cascades (depth only, back faces: three's shadowSide)
        private terrainShadowPipeline: GraphicsPipelineHandle | null = null;
        // the globals while drawing into a cascade: its camera's
        private shadowConstants: f32[] = [];
        private skyPipeline: GraphicsPipelineHandle | null = null;
        private tonemapPipeline: GraphicsPipelineHandle | null = null;

        private chunks: ChunkMesh[] = [];
        private trees: TreeRenderer;
        private water: WaterRenderer;
        private grass: GrassRenderer;
        private train: TrainRenderer;
        private steam: Steam;
        private motes: Motes;
        private bloom: Bloom;
        // the HUD and photo mode (hud.js): its words in the ImGui pass, its shapes over the finished frame
        readonly hud: Hud;
        // the soundtrack (audio/index.js), fed after the camera is placed each frame
        private sound: Sound;
        private soundFrame = new SoundFrame();
        private pressX = 0.0;
        private pressY = 0.0;
        private pressMoved = 0.0;
        private glowSampler: SamplerHandle | null = null;
        private steamLight = new SteamLight();
        private steamCut = true;
        private birds: Birds;
        private birdsCut = true;
        private structures: StructuresRenderer;
        private shadows: SunShadows;
        // The water's mirror image (half the frame's size) and the globals it is drawn with.
        private mirror: TextureHandle | null = null;
        private mirrorDepth: TextureHandle | null = null;
        private mirrorFramebuffer: FramebufferHandle | null = null;
        private mirrorConstants: f32[] = [];
        private lastDt = 0.0;
        // the train's speed (main.js's state.speed), and the throttle held: 1 W, -1 S
        trainSpeed = CRUISE;
        private throttleUp = false;
        private throttleDown = false;
        // when a piece of the place the director is about to send the train to was last built
        private elsewhereBuiltAt = -1e9;
        // the cameraman's cut count as of the last frame drawn
        private renderedCuts: int = -1;
        // the mouse: dragging to look
        private dragging = false;
        private dragStarted = false;
        private mouseX = 0.0;
        private mouseY = 0.0;
        // the eye's adaptation to the dark of a bore (main.js's exposureAdapt), snapped on the first frame
        private exposureAdapt = 1.0;
        // the shot's own extra exposure and glare (main.js's dazzle and rig.glare)
        private dazzle = 0.0;
        private shotGlare = 0.0;
        private snapExposure = true;
        private constants: f32[] = [];
        private pushConstants: f32[] = [0.0, 0.0, 0.0, 0.0];

        constructor(app: App, args: GoldenLineArgs) {
            this.app = app;
            this.args = args;
            this.world = new Shared(new World(SEED));
            if (args.clock >= 0.0) {
                this.time = args.clock;
            }
            this.tod = new TimeOfDay(args.time);
            this.tod.speed = args.daySpeed;
            this.setSpeed(args.speed);
            this.trees = new TreeRenderer(app, this.world);
            this.water = new WaterRenderer(app, this.world);
            this.grass = new GrassRenderer(app, this.world);
            this.train = new TrainRenderer(app, this.world);
            this.steam = new Steam(app, this.world);
            this.motes = new Motes(app);
            this.bloom = new Bloom(app);
            this.hud = new Hud(app, shTrainLength());
            // (in a -test still only when asked for: its shades cover the corners the test looks at)
            this.hud.enabled = !args.noUI && !args.noHud && (!args.test || args.hud);
            this.hud.still = args.test && args.hud;
            this.sound = new Sound(!args.test && !args.noSound);
            this.birds = new Birds(app, this.world);
            this.structures = new StructuresRenderer(app, this.world);
            this.shadows = new SunShadows(app);
            this.s = this.world.value.track.sOfZ(args.base >= 0.0 && args.eye.length != 3 ? args.base : START_Z);
            this.inspect = args.eye.length == 3 && args.target.length == 3;
            this.riding = !this.inspect;
            this.view = args.view;
            this.cameraman = new Cameraman(this.world);
            if (!this.inspect) {
                this.compose(args.shot, args.opts, args.at, args.atPass);
                if (args.director) {
                    this.cameraman.setDirector(this.shotContext, true);
                    this.view = glViewOf(this.cameraman.shot);
                }
            }
            for (let i = 0; i < G_FLOATS; i++) {
                this.constants.push(<f32>0.0);
                this.mirrorConstants.push(<f32>0.0);
            }
        }

        init() {
            const app = this.app;
            this.terrainVS = app.createShader("golden_line.hlsl", "terrain_vs", ShaderType.Vertex);
            this.terrainPS = app.createShader("golden_line.hlsl", "terrain_ps", ShaderType.Pixel);
            this.skyVS = app.createShader("golden_line.hlsl", "sky_vs", ShaderType.Vertex);
            this.skyPS = app.createShader("golden_line.hlsl", "sky_ps", ShaderType.Pixel);
            this.tonemapVS = app.createShader("golden_line.hlsl", "tonemap_vs", ShaderType.Vertex);
            this.tonemapPS = app.createShader("golden_line.hlsl", "tonemap_ps", ShaderType.Pixel);
            const envCS = app.createShaderWithDefine("golden_line.hlsl", "env_cs", ShaderType.Compute, "SKY_IN_COMPUTE", "1");
            if (!this.terrainVS || !this.terrainPS || !this.skyVS || !this.skyPS || !this.tonemapVS || !this.tonemapPS || !envCS) {
                return false;
            }

            const stride = VERTEX_FLOATS * 4;
            const layoutDesc = InputLayoutDesc.create();
            layoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
            layoutDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, stride);
            layoutDesc.addVertexAttribute("COLOR", Format.RGB32_FLOAT, 24, 0, stride);
            layoutDesc.addVertexAttribute("WEIGHTS", Format.RGBA32_FLOAT, 36, 0, stride);
            layoutDesc.addVertexAttribute("EXTRA", Format.RGBA32_FLOAT, 52, 0, stride);
            layoutDesc.addVertexAttribute("FIELD", Format.RG32_FLOAT, 68, 0, stride);
            this.inputLayout = app.createInputLayout(layoutDesc, this.terrainVS);

            // The noise textures (src/render/noise-textures.js), every level, RGBA8 (linear).
            const textures = new NoiseTextures();
            let levels = 0;
            for (let size = NOISE_SIZE; size >= 1; size = size >> 1) {
                levels++;
            }
            const commandList = app.createCommandList();
            commandList.open();
            this.noiseTexture = app.createTextureWithLevels(NOISE_SIZE, NOISE_SIZE, levels, Format.RGBA8_UNORM, "Noise");
            this.normalTexture = app.createTextureWithLevels(NOISE_SIZE, NOISE_SIZE, levels, Format.RGBA8_UNORM, "NoiseSlopes");
            let offset = 0;
            let size = NOISE_SIZE;
            for (let level = 0; level < levels; level++) {
                commandList.writeTextureLevel(this.noiseTexture, level, Ref(textures.noise[offset]), size * 4);
                commandList.writeTextureLevel(this.normalTexture, level, Ref(textures.normal[offset]), size * 4);
                offset += size * size;
                size = size >> 1;
            }
            commandList.close();
            app.executeCommandList(commandList);
            app.waitForIdle();
            app.releaseResource(commandList.handle);

            // (rewritten for each sun cascade, the water's mirror and back: about nine times a frame)
            this.constantBuffer = app.createVolatileConstantBufferWithVersions(G_FLOATS * 4, "Globals", 48);
            this.shBuffer = app.createRWStructuredBuffer(16, 9, "SkyHarmonics");
            const sampler = app.getCommonSampler(CommonSampler.AnisotropicWrap);

            const drawLayoutDesc = BindingLayoutDesc.create();
            drawLayoutDesc.layoutVolatileConstantBuffer(0);
            drawLayoutDesc.layoutPushConstants(1, 16);
            drawLayoutDesc.layoutTextureSRV(0);
            drawLayoutDesc.layoutTextureSRV(1);
            drawLayoutDesc.layoutStructuredBufferSRV(2);
            drawLayoutDesc.layoutSampler(0);
            // (descriptor set 0: the sun's shadow layout beside it is set 1, and NVRHI wants them alike)
            drawLayoutDesc.setDescriptorSet(0);
            this.drawLayout = app.createBindingLayout(drawLayoutDesc, ShaderType.All);
            const drawSetDesc = BindingSetDesc.create();
            drawSetDesc.bindEntireConstantBuffer(0, this.constantBuffer);
            drawSetDesc.bindPushConstants(1, 16);
            drawSetDesc.bindTextureSRV(0, this.noiseTexture);
            drawSetDesc.bindTextureSRV(1, this.normalTexture);
            drawSetDesc.bindStructuredBufferSRV(2, this.shBuffer);
            drawSetDesc.bindSampler(0, sampler);
            this.drawSet = app.createBindingSetForLayout(drawSetDesc, this.drawLayout);

            const envLayoutDesc = BindingLayoutDesc.create();
            envLayoutDesc.layoutVolatileConstantBuffer(0);
            envLayoutDesc.layoutTextureSRV(0);
            envLayoutDesc.layoutStructuredBufferUAV(0);
            envLayoutDesc.layoutSampler(0);
            const envLayout = app.createBindingLayout(envLayoutDesc, ShaderType.Compute);
            const envSetDesc = BindingSetDesc.create();
            envSetDesc.bindEntireConstantBuffer(0, this.constantBuffer);
            envSetDesc.bindTextureSRV(0, this.noiseTexture);
            envSetDesc.bindStructuredBufferUAV(0, this.shBuffer);
            envSetDesc.bindSampler(0, sampler);
            this.envSet = app.createBindingSetForLayout(envSetDesc, envLayout);
            this.envPipeline = app.createComputePipelineWithLayout(envCS, envLayout);

            if (!this.trees.init(this.constantBuffer, this.noiseTexture, this.normalTexture, this.shBuffer)) {
                return false;
            }
            if (!this.water.init(this.constantBuffer, this.noiseTexture)) {
                return false;
            }
            if (!this.grass.init(this.constantBuffer, this.noiseTexture, this.normalTexture, this.shBuffer)) {
                return false;
            }
            if (!this.train.init(this.constantBuffer, this.noiseTexture, this.shBuffer, "media/golden_line/")) {
                return false;
            }
            if (!this.structures.init(this.constantBuffer, this.noiseTexture, this.normalTexture, this.shBuffer, "media/golden_line/")) {
                return false;
            }
            // the engine's steam: its textures baked, its buffers and shaders made
            {
                const cl = app.createCommandList();
                cl.open();
                this.steam.init(cl, this.constantBuffer, "golden_line_steam.hlsl");
                this.birds.init(cl, this.constantBuffer, "golden_line_birds.hlsl");
                this.motes.init(cl, this.constantBuffer, "golden_line_motes.hlsl");
                cl.close();
                app.executeCommandList(cl);
                app.waitForIdle();
                app.releaseResource(cl.handle);
            }
            // the sun's shadow cascades, read by every lit pipeline
            this.shadows.init();
            const shadowLayout = this.shadows.layout as BindingLayoutHandle;
            const shadowSet = this.shadows.set.handle;
            this.trees.setShadows(shadowLayout, shadowSet);
            this.grass.setShadows(shadowLayout, shadowSet);
            this.train.setShadows(shadowLayout, shadowSet);
            this.structures.setShadows(shadowLayout, shadowSet);

            const tonemapLayoutDesc = BindingLayoutDesc.create();
            tonemapLayoutDesc.layoutVolatileConstantBuffer(0);
            tonemapLayoutDesc.layoutTextureSRV(0);
            tonemapLayoutDesc.layoutTextureSRV(1);
            tonemapLayoutDesc.layoutSampler(1);
            this.tonemapLayout = app.createBindingLayout(tonemapLayoutDesc, ShaderType.All);
            // the glow (pipeline.js: bloom on real light), added by the tone mapping
            this.bloom.init("golden_line_bloom.hlsl");
            this.hud.init("golden_line_hud.hlsl");
            this.glowSampler = app.createSampler(1, 0, 0);

            const pass = app.addPass();
            pass.setKeyboardCallback(this.onKey);
            pass.setMouseButtonCallback(this.onMouseButton);
            pass.setMousePosCallback(this.onMousePos);
            pass.setAnimateCallback(this.onAnimate);
            pass.setBackBufferResizingCallback(this.onBackBufferResizing);
            pass.setRenderCallback(this.onRender);
            return true;
        }

        // The original's keys (controls.js): 1-5 the cameras, C into the driver's cab and back out to the
        // drone, D director mode, W/S the throttle while held, H photo mode (Esc back out of it), ? the keys.
        onKey(key: Key, scancode: ScanCode, action: Action, mods: KeyMods): int {
            if (key == Key.W || key == Key.S) {
                const held = action != Action.Release;
                if (key == Key.W) {
                    this.throttleUp = held;
                } else {
                    this.throttleDown = held;
                }
                return 1;
            }
            if (action != Action.Press) {
                return 0;
            }
            const hud = this.hud;
            if (key >= Key.Num1 && key <= Key.Num1 + 4) {
                this.setShot(GL_SHOT_ORDER[key - Key.Num1]);
                hud.reveal(GL_SHOT_KEY_NAMES[key - Key.Num1], 3.0, false);
                return 1;
            }
            if (key == Key.C) {
                hud.setPhoto(false);
                const into = this.targetShot != SHOT_CAB;
                this.setShot(into ? SHOT_CAB : SHOT_DRONE);
                hud.reveal(into ? "Driver's cab" : GL_SHOT_KEY_NAMES[0], 3.0, false);
                return 1;
            }
            if (key == Key.D) {
                hud.setPhoto(false);
                this.setDirector(!this.director);
                if (this.director) {
                    hud.hideLabel();
                } else {
                    hud.reveal("Manual", 3.0, false);
                }
                return 1;
            }
            if (key == Key.H) {
                if (!this.director) {
                    hud.togglePhoto();
                }
                return 1;
            }
            if (key == Key.Escape) {
                hud.setPhoto(false);
                return 1;
            }
            if (key == Key.Slash) {
                hud.reveal("Controls", 6.0, true);
                return 1;
            }
            if (key == Key.M) {
                if (this.sound.state != SOUND_NONE) {
                    hud.reveal(this.sound.toggleMute() ? "Sound off" : "Sound on", 2.0, false);
                }
                return 1;
            }
            return 0;
        }

        // Dragging with the left button looks about (controls.js: 0.0023 and 0.0021 radians a pixel).
        onMouseButton(button: MouseButton, action: Action, mods: KeyMods): int {
            if (button == MouseButton.Left) {
                if (action == Action.Press) {
                    // a press on one of the HUD's buttons is not a drag on the scene
                    if (this.hud.press(this.mouseX, this.mouseY)) {
                        if (this.hud.takeSoundPress()) {
                            this.sound.toggleMute();
                        }
                        return 1;
                    }
                    this.pressX = this.mouseX;
                    this.pressY = this.mouseY;
                    this.pressMoved = 0.0;
                } else if (this.dragging && this.pressMoved < CLICK_SLOP && !this.director) {
                    // in photo mode a click is the way back
                    this.hud.setPhoto(false);
                }
                this.dragging = action == Action.Press;
                this.dragStarted = false;
            }
            return 0;
        }

        onMousePos(x: number, y: number): int {
            if (this.dragging && !this.inspect) {
                if (this.dragStarted) {
                    this.cameraman.addLook((x - this.mouseX) * 0.0023, (y - this.mouseY) * 0.0021);
                }
                this.dragStarted = true;
            }
            if (this.dragging) {
                this.pressMoved = Math.max(this.pressMoved, Math.sqrt((x - this.pressX) * (x - this.pressX) + (y - this.pressY) * (y - this.pressY)));
            }
            this.mouseX = x;
            this.mouseY = y;
            this.hud.mouseX = x;
            this.hud.mouseY = y;
            return 0;
        }

        onAnimate(elapsed: number) {
            // (-clock: a still, as the original's captures are taken: nothing moves)
            const elapsedSeconds = this.args.clock >= 0.0 ? 0.0 : elapsed;
            this.time += elapsedSeconds;
            this.lastDt = elapsedSeconds;
            this.tod.update(elapsedSeconds);
            // the throttle (main.js's step)
            const throttle = (this.throttleUp ? 1.0 : 0.0) - (this.throttleDown ? 1.0 : 0.0);
            if (throttle != 0.0) {
                this.setSpeed(this.trainSpeed + throttle * THROTTLE * elapsedSeconds);
            }
            // (cameraman.update before the train moves on, as main.js's step; a train held still by -trainz
            // holds its shot too)
            if (this.riding && this.args.trainZ < 0.0) {
                this.stepShot(elapsedSeconds);
            }
            const ride = this.hud.ride;
            const world = this.world.value;
            ride.t = this.tod.t;
            ride.stars = this.tod.numbers[STARS];
            ride.sFront = this.trainFront();
            ride.valley = world.terrain.biomeAt(world.track.zOfS(ride.sFront)).viaduct;
            ride.speed = this.trainSpeed;
            ride.topSpeed = MAX_SPEED;
            ride.inCab = this.targetShot == SHOT_CAB;
            ride.director = this.director;
            const sound = this.sound.state;
            this.hud.sound = sound == SOUND_NONE ? HUD_SOUND_NONE : sound == SOUND_OFF ? HUD_SOUND_OFF : HUD_SOUND_ON;
            this.hud.update(world, elapsed);
            this.cloudShiftX += elapsedSeconds * 0.00042;
            this.cloudShiftY += elapsedSeconds * 0.00017;
            this.app.setInformativeWindowTitle(WINDOW_TITLE);
        }

        releaseTargets() {
            this.water.releasePipelines();
            this.app.releaseResources([this.terrainPipeline, this.terrainShadowPipeline, this.skyPipeline, this.tonemapPipeline,
                this.hdrFramebuffer, this.ldrFramebuffer, this.hdr, this.depth, this.ldr, this.mirrorFramebuffer,
                this.mirror, this.mirrorDepth]);
            this.mirrorFramebuffer = null;
            this.mirror = null;
            this.mirrorDepth = null;
            this.trees.releasePipelines();
            this.grass.releasePipelines();
            this.train.releasePipelines();
            this.structures.releasePipelines();
            this.steam.releasePipelines();
            this.birds.releasePipelines();
            this.motes.releasePipelines();
            this.bloom.releaseTargets();
            this.hud.releasePipelines();
            this.terrainPipeline = null;
            this.terrainShadowPipeline = null;
            this.skyPipeline = null;
            this.tonemapPipeline = null;
            this.hdrFramebuffer = null;
            this.ldrFramebuffer = null;
            this.hdr = null;
            this.depth = null;
            this.ldr = null;
        }

        onBackBufferResizing() {
            this.releaseTargets();
            // The blit's cached binding sets still reference the old color buffer.
            this.app.clearBindingCache();
        }

        createTargets(width: int, height: int) {
            const app = this.app;
            const hdr = app.createRenderTargetTexture(width, height, Format.RGBA16_FLOAT, "HDR");
            // Reversed depth: cleared to 0, the far plane.
            const depth = app.createDepthTexture(width, height, Format.D32, 0.0, "Depth");
            const ldr = app.createRenderTargetTexture(width, height, Format.SRGBA8_UNORM, "LDR");
            const hdrFramebuffer = app.createFramebuffer(hdr, depth);
            const ldrFramebuffer = app.createFramebuffer(ldr, null);
            this.hdr = hdr;
            this.depth = depth;
            this.ldr = ldr;
            this.hdrFramebuffer = hdrFramebuffer;
            this.ldrFramebuffer = ldrFramebuffer;

            const terrainDesc = GraphicsPipelineDesc.create(this.terrainVS, this.terrainPS);
            terrainDesc.setInputLayout(this.inputLayout);
            terrainDesc.addBindingLayout(this.drawLayout);
            terrainDesc.addBindingLayout(this.shadows.layout);
            terrainDesc.setDepthState(1, 1, ComparisonFunc.Greater);
            terrainDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
            this.terrainPipeline = app.createGraphicsPipelineFromDesc(terrainDesc, hdrFramebuffer);
            const terrainShadowDesc = GraphicsPipelineDesc.create(this.terrainVS, null);
            terrainShadowDesc.setInputLayout(this.inputLayout);
            terrainShadowDesc.addBindingLayout(this.drawLayout);
            terrainShadowDesc.setDepthState(1, 1, ComparisonFunc.Less);
            terrainShadowDesc.setRasterState(CullMode.Front, FillMode.Solid, 1);
            this.terrainShadowPipeline = app.createGraphicsPipelineFromDesc(terrainShadowDesc, this.shadows.framebuffers[0]);
            this.trees.createPipelines(hdrFramebuffer);
            this.grass.createPipelines(hdrFramebuffer);
            this.train.createPipelines(hdrFramebuffer);
            this.structures.createPipelines(hdrFramebuffer);
            this.structures.createShadowPipelines(this.shadows.framebuffers[0]);
            this.trees.createShadowPipelines(this.shadows.framebuffers[0]);
            this.train.createShadowPipelines(this.shadows.framebuffers[0]);
            // The water's mirror: half the frame's size (three's reflector, resolutionScale 0.5).
            const mirrorWidth: int = Math.max(1, width >> 1);
            const mirrorHeight: int = Math.max(1, height >> 1);
            const mirror = app.createRenderTargetTexture(mirrorWidth, mirrorHeight, Format.RGBA16_FLOAT, "WaterMirror");
            const mirrorDepth = app.createDepthTexture(mirrorWidth, mirrorHeight, Format.D32, 0.0, "WaterMirrorDepth");
            this.mirror = mirror;
            this.mirrorDepth = mirrorDepth;
            this.mirrorFramebuffer = app.createFramebuffer(mirror, mirrorDepth);
            this.water.createPipelines(hdrFramebuffer, mirror);
            this.steam.createPipelines(hdr, depth);
            this.birds.createPipelines(hdrFramebuffer);
            this.motes.createPipelines(hdrFramebuffer);
            this.bloom.createTargets(hdr, width, height);
            this.hud.createPipelines(ldr);

            // The sky after the ground, only where nothing was drawn.
            const skyDesc = GraphicsPipelineDesc.create(this.skyVS, this.skyPS);
            skyDesc.addBindingLayout(this.drawLayout);
            skyDesc.addBindingLayout(this.shadows.layout);
            skyDesc.setDepthState(1, 0, ComparisonFunc.GreaterOrEqual);
            skyDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
            this.skyPipeline = app.createGraphicsPipelineFromDesc(skyDesc, hdrFramebuffer);

            const tonemapDesc = GraphicsPipelineDesc.create(this.tonemapVS, this.tonemapPS);
            tonemapDesc.addBindingLayout(this.tonemapLayout);
            tonemapDesc.setDepthState(0, 0, ComparisonFunc.Always);
            tonemapDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
            this.tonemapPipeline = app.createGraphicsPipelineFromDesc(tonemapDesc, ldrFramebuffer);

            const setDesc = BindingSetDesc.create();
            setDesc.bindEntireConstantBuffer(0, this.constantBuffer);
            setDesc.bindTextureSRV(0, hdr);
            setDesc.bindTextureSRV(1, this.bloom.glow());
            setDesc.bindSampler(1, this.glowSampler);
            this.tonemapSet = app.createBindingSetForLayout(setDesc, this.tonemapLayout);
        }

        // The camera: eye and target in world metres (true z), its up, field of view and near plane.
        private cameraEye: number[] = [0.0, 0.0, 0.0];
        private cameraTarget: number[] = [0.0, 0.0, 0.0];
        private cameraUp: number[] = [0.0, 1.0, 0.0];
        private fov = 40.0;
        private near = Z_NEAR;

        // Composes a shot as the original's capture tools do (main.js's composeNow): the train sent to where
        // the shot works if it doesn't at -base, the rig made, then played `at` seconds in at 60 Hz.
        compose(shot: int, opts: ShotOptions, at0: number, atPass: boolean) {
            const c = this.shotContext;
            const track = this.world.value.track;
            c.speed = this.args.trainZ >= 0.0 ? 0.0 : this.trainSpeed;
            c.sFront = this.args.trainZ >= 0.0 ? track.sOfZ(this.args.trainZ) : this.s;
            if (this.args.trainZ < 0.0 && !this.cameraman.fits(shot, c)) {
                const placed = this.cameraman.place(shot, c);
                if (placed == placed) {
                    c.sFront = placed;
                }
            }
            let at = at0;
            // (at: 'pass': the trackside camera just before the engine draws level)
            if (shot == SHOT_TRACKSIDE && atPass && c.speed > 0.0) {
                at = (this.cameraman.tracksideSpotFor(c.sFront, c.speed) - c.sFront - 13.0) / c.speed;
            }
            this.cameraman.compose(c, shot, opts);
            if (at < 0.0) {
                // a long lead-in starts before the composed position: the train goes back along the line
                c.sFront += at * c.speed;
                at = 0.0;
            }
            this.s = c.sFront;
            this.view = glViewOf(shot);
            this.stepShot(0.0);
            for (let t = 0.0; t < at - 1e-6; t += 1.0 / 60.0) {
                this.stepShot(1.0 / 60.0);
            }
            this.steamCut = true;
            this.snapExposure = true;
        }

        // One step of the ride (main.js's step, the camera's part): the shot's clock (and, in director mode,
        // the cuts; a jump down the line once the place it goes to has streamed in), the train on, the rig.
        stepShot(dt: number) {
            const c = this.shotContext;
            const cam = this.cameraman;
            const cuts = cam.cuts;
            const elsewhere = cam.elsewhere;
            const ready = cam.travelling && elsewhere == elsewhere
                && this.streamedAround(this.world.value.track.zOfS(elsewhere), 420.0, 1000.0);
            cam.update(c, dt, ready);
            if (cam.jumpTo == cam.jumpTo) {
                // (main.js's onJump: everything near the new place is there on this frame, the plume and the
                // flocks begin again)
                this.s = c.sFront;
                this.jumped = true;
                this.treesJumped = true;
                this.birdsCut = true;
                this.steamCut = true;
            }
            if (cam.cuts != cuts) {
                this.snapExposure = true;
                this.view = glViewOf(cam.shot);
            }
            if (this.args.trainZ < 0.0) {
                c.speed = this.trainSpeed;
            }
            this.s += c.speed * dt;
            c.sFront = this.s;
            cam.frame(c, dt);
        }

        // The train's speed (main.js's setSpeed): 0 to MAX_SPEED.
        setSpeed(speed: number) {
            this.trainSpeed = Math.min(Math.max(speed, 0.0), MAX_SPEED);
        }

        // A camera chosen by hand (cameraman.js's select): the director stops, and the train is sent on if the
        // shot needs somewhere else (the cut comes once that place has streamed in).
        setShot(shot: int) {
            const opts = new ShotOptions();
            if (shot == SHOT_INTERIOR) {
                opts.variant = this.args.variant;
                opts.side = this.args.side;
                opts.bay = this.args.bay;
            }
            this.riding = true;
            if (this.inspect) {
                // from a still camera: composed where the shot works, at once
                const before = this.s;
                this.inspect = false;
                this.compose(shot, opts, 0.0, false);
                this.jumped = Math.abs(this.s - before) > 1.0;
                this.treesJumped = this.jumped;
                this.birdsCut = this.jumped;
                return;
            }
            const cuts = this.cameraman.cuts;
            this.cameraman.select(this.shotContext, shot, opts);
            if (this.cameraman.cuts != cuts) {
                this.snapExposure = true;
                this.view = glViewOf(this.cameraman.shot);
            }
        }

        // Director mode on or off (the D key, the panel).
        setDirector(on: boolean) {
            if (this.inspect) {
                return;
            }
            this.riding = true;
            const cuts = this.cameraman.cuts;
            this.cameraman.setDirector(this.shotContext, on);
            if (this.cameraman.cuts != cuts) {
                this.snapExposure = true;
                this.view = glViewOf(this.cameraman.shot);
            }
        }

        get director(): boolean {
            return this.cameraman.director;
        }

        get shot(): int {
            return this.cameraman.shot;
        }

        // The camera asked for (the shot the train is on its way to, while it travels).
        get targetShot(): int {
            return this.cameraman.targetShot;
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

        // The arc length of the engine's front buffer.
        trainFront(): number {
            const track = this.world.value.track;
            if (this.args.trainZ >= 0.0) {
                return track.sOfZ(this.args.trainZ);
            }
            if (this.inspect) {
                return track.sOfZ(this.args.base >= 0.0 ? this.args.base : START_Z);
            }
            return this.s;
        }

        placeCamera() {
            this.cameraUp = [0.0, 1.0, 0.0];
            this.fov = this.args.fov;
            this.near = Z_NEAR;
            if (this.inspect) {
                if (this.args.near > 0.0) {
                    this.near = this.args.near;
                }
                if (this.args.vehicle >= 0) {
                    const e = this.args.eye, t = this.args.target;
                    this.cameraEye = this.train.vehiclePoint(this.args.vehicle, e[0], e[1], e[2]);
                    this.cameraTarget = this.train.vehiclePoint(this.args.vehicle, t[0], t[1], t[2]);
                    this.cameraUp = this.train.vehicleUp(this.args.vehicle);
                    return;
                }
                for (let k = 0; k < 3; k++) {
                    this.cameraEye[k] = this.args.eye[k];
                    this.cameraTarget[k] = this.args.target[k];
                }
                return;
            }
            // The running shot, its vehicle-space shots (the cab, the window seat) placed with the train.
            const pose = this.cameraman.pose;
            if (pose.vehicle >= 0) {
                this.cameraEye = this.train.vehiclePoint(pose.vehicle, pose.px, pose.py, pose.pz);
                this.cameraTarget = this.train.vehiclePoint(pose.vehicle, pose.tx, pose.ty, pose.tz);
                this.cameraUp = this.train.vehicleUp(pose.vehicle);
            } else {
                this.cameraEye = [pose.px, pose.py, pose.pz];
                this.cameraTarget = [pose.tx, pose.ty, pose.tz];
            }
            this.fov = pose.fov;
            this.near = pose.near;
            if (pose.lookYaw != 0.0 || pose.lookPitch != 0.0) {
                // three's camera.rotateOnWorldAxis(up, yaw), then rotateX(pitch), after lookAt
                const e = this.cameraEye, t = this.cameraTarget;
                const back = [e[0] - t[0], e[1] - t[1], e[2] - t[2]];
                const dist = Math.sqrt(back[0] * back[0] + back[1] * back[1] + back[2] * back[2]);
                let b = glNormalize(back);
                const w = glNormalize(this.cameraUp);
                let r = glNormalize([w[1] * b[2] - w[2] * b[1], w[2] * b[0] - w[0] * b[2], w[0] * b[1] - w[1] * b[0]]);
                let u = [b[1] * r[2] - b[2] * r[1], b[2] * r[0] - b[0] * r[2], b[0] * r[1] - b[1] * r[0]];
                b = glRotate(b, w, pose.lookYaw);
                r = glRotate(r, w, pose.lookYaw);
                u = glRotate(u, w, pose.lookYaw);
                b = glRotate(b, r, pose.lookPitch);
                u = glRotate(u, r, pose.lookPitch);
                this.cameraTarget = [e[0] - b[0] * dist, e[1] - b[1] * dist, e[2] - b[2] * dist];
                this.cameraUp = u;
            }
            if (pose.roll != 0.0) {
                // three's camera.rotateZ(roll) after lookAt: the up turned about the line of sight
                const e = this.cameraEye, t = this.cameraTarget, u = this.cameraUp;
                let bx = e[0] - t[0], by = e[1] - t[1], bz = e[2] - t[2];
                const bl = Math.sqrt(bx * bx + by * by + bz * bz);
                bx /= bl;
                by /= bl;
                bz /= bl;
                let rx = u[1] * bz - u[2] * by, ry = u[2] * bx - u[0] * bz, rz = u[0] * by - u[1] * bx;
                const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
                rx /= rl;
                ry /= rl;
                rz /= rl;
                const ux = by * rz - bz * ry, uy = bz * rx - bx * rz, uz = bx * ry - by * rx;
                const cr = Math.cos(pose.roll), sr = Math.sin(pose.roll);
                this.cameraUp = [ux * cr - rx * sr, uy * cr - ry * sr, uz * cr - rz * sr];
            }
        }

        // Keeps the chunks about the camera on the GPU, and about elsewhereZ (NaN: none; the place the director
        // is about to send the train to, streamer.js's second focus): all of them about the camera at once at the
        // start, then at most one new chunk a frame, those about the camera first; one about elsewhereZ only
        // when `elsewhereNow`. Says whether it built one there.
        streamChunks(commandList: CommandList, cameraZ: number, elsewhereZ: number, elsewhereNow: boolean, all: boolean): boolean {
            const two = elsewhereZ == elsewhereZ;
            // Drop the chunks well out of reach of both.
            // (compacted in place: kept chunks are swapped down, the rest popped off the end)
            let kept = 0;
            for (let k = 0; k < this.chunks.length; k++) {
                const index = this.chunks[k].index;
                const z = (index + 0.5) * CHUNK_LEN;
                const nearCamera = z > cameraZ - BEHIND - KEEP_MARGIN && z < cameraZ + AHEAD + KEEP_MARGIN;
                const nearElsewhere = two && z > elsewhereZ - BEHIND - KEEP_MARGIN && z < elsewhereZ + AHEAD + KEEP_MARGIN;
                if (!nearCamera && !nearElsewhere) {
                    this.app.releaseResource(this.chunks[k].vertexBuffer);
                    this.app.releaseResource(this.chunks[k].indexBuffer);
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
                this.chunks.pop();
            }
            // Build the missing ones, nearest first: about the camera (all at once when `all`), then about
            // elsewhereZ.
            let built = 0;
            for (let f = 0; f < (two && !all && elsewhereNow ? 2 : 1); f++) {
                const focus = f == 0 ? cameraZ : elsewhereZ;
                const first: int = Math.floor((focus - BEHIND) / CHUNK_LEN);
                const last: int = Math.floor((focus + AHEAD) / CHUNK_LEN);
                for (;;) {
                    let best = -1;
                    let bestDistance = 1e30;
                    for (let index = first; index <= last; index++) {
                        if (this.hasChunk(index)) {
                            continue;
                        }
                        const distance = Math.abs((index + 0.5) * CHUNK_LEN - focus);
                        if (distance < bestDistance) {
                            bestDistance = distance;
                            best = index;
                        }
                    }
                    if (best < 0 || (!all && built >= 1)) {
                        break;
                    }
                    this.buildChunk(commandList, best);
                    built++;
                    if (f == 1) {
                        return true;
                    }
                }
                if (!all && built >= 1) {
                    return false;
                }
            }
            return false;
        }

        hasChunk(index: int): boolean {
            for (const chunk of this.chunks) {
                if (chunk.index == index) {
                    return true;
                }
            }
            return false;
        }

        buildChunk(commandList: CommandList, index: int) {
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
            const indices: int[] = [];
            // (the near strip, the second part, is the one that casts)
            const castStart = mesh.parts[0].indices.length;
            const castCount = mesh.parts[1].indices.length;
            for (const part of mesh.parts) {
                for (const i of part.indices) {
                    indices.push(i);
                }
            }
            const vertexBuffer = this.app.createStaticVertexBuffer(commandList, Ref(vertices[0]), vertices.length * 4, "GroundVertices");
            const indexBuffer = this.app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, "GroundIndices");
            this.chunks.push(new ChunkMesh(index, mesh.z0, vertexBuffer, indexBuffer, indices.length, castStart, castCount));
            this.trees.addChunk(commandList, index, mesh);
            this.grass.addChunk(index, shared);
            // (its farm, if it has one, sited by the tree planting on the trees before any were cleared)
            this.structures.addChunk(commandList, index, shared, this.trees.farmSite());
            this.train.addChunk(index, shared);
        }

        // The engine's steam for this frame (effects/index.js's update): the camera, the hour's light, the
        // engine; after a cut the plume is rebuilt as if the engine had been running all along.
        /** The soundtrack's frame (main.js's frame record), from the camera as the steam's frame has it. */
        updateSound() {
            const f = this.steam.frame;
            const sf = this.soundFrame;
            sf.dt = this.lastDt;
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

        /** Stops the sound (its device and thread) before the app goes. */
        stopSound() {
            this.sound.destroy();
        }

        updateSteam(commandList: CommandList, width: int, height: int, originZ: number) {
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
            steam.tanX = steam.tanY * width / height;
            steam.setDepthRange(this.near / (Z_FAR - this.near), this.near * Z_FAR / (Z_FAR - this.near));
            f.time = this.time;
            f.dt = this.lastDt;
            f.sFront = this.trainFront();
            f.speed = this.trainSpeed;
            f.interior = this.view == VIEW_SEAT;
            f.aerialShot = this.inspect || this.cameraman.shot == SHOT_DRONE;
            f.tunnelFactor = this.structures.tunnelFactor(eye[0], eye[1], eye[2]);
            f.originZ = originZ;
            // the engine: where it is and which way a tunnel mouth ahead of it lies
            const at = this.train.vehiclePoint(0, 0.0, 0.0, 0.0);
            const ahead = this.train.vehiclePoint(0, 0.0, 0.0, 1.0);
            const ax = ahead[0] - at[0], ay = ahead[1] - at[1], az = ahead[2] - at[2];
            const al = Math.sqrt(ax * ax + ay * ay + az * az);
            steam.ahead = [ax / al, ay / al, az / al];
            steam.engineZ = at[2];
            if (this.steamCut) {
                f.cut++;
                steam.jump();
                this.birdsCut = true;
                this.steamCut = false;
            }
            this.fillSteamLight();
            this.steamLight.dazzle = this.dazzle;
            steam.update(commandList, this.steamLight, width, height);
        }

        // The flocks for this frame (birds.js's update), seen from the steam's camera; scattered into view after a cut.
        updateBirds(commandList: CommandList, height: int, aspect: number, originZ: number) {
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
            v.aspect = aspect;
            v.height = height;
            v.originZ = originZ;
            v.dt = this.lastDt;
            v.t = this.tod.t;
            for (let k = 0; k < 3; k++) {
                v.skyMid[k] = this.tod.colors[C_MID * 3 + k];
            }
            // the train: each vehicle's centre on the rails, which way it faces, its length
            const vehicles: number[] = [];
            for (let k = 0; k < this.train.vehicleCount(); k++) {
                const at = this.train.vehiclePoint(k, 0.0, 0.0, 0.0);
                const forward = this.train.vehicleForward(k);
                vehicles.push(at[0]);
                vehicles.push(at[1]);
                vehicles.push(at[2]);
                vehicles.push(forward[0]);
                vehicles.push(forward[1]);
                vehicles.push(forward[2]);
                vehicles.push(this.train.vehicleLength(k));
            }
            v.vehicles = vehicles;
            if (this.birdsCut) {
                this.birds.scatter();
                this.birdsCut = false;
            }
            this.birds.update(commandList);
        }

        // The dust in the camera coach's sunbeams (motes.js's update): the coach as the train placed it this frame.
        updateMotes(height: int, originZ: number) {
            const f = this.steam.frame;
            const v = this.motes.view;
            v.interior = f.interior;
            v.tunnelFactor = f.tunnelFactor;
            v.originZ = originZ;
            v.camX = f.camX;
            v.camY = f.camY;
            v.camZ = f.camZ;
            v.forwardX = f.forwardX;
            v.forwardY = f.forwardY;
            v.forwardZ = f.forwardZ;
            v.tanY = this.steam.tanY;
            v.height = height;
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
            this.motes.update();
        }

        // The hour's light on the steam (timeofday.js's params).
        fillSteamLight() {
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
        }

        // The globals for the frame: camera, sun, sky and haze (atmosphere.js apply and follow).
        updateConstants(width: int, height: int, originZ: number) {
            const c = this.constants;
            const p = this.tod.numbers;
            const col = this.tod.colors;
            const eye = this.cameraEye;
            const target = this.cameraTarget;
            const ex = eye[0];
            const ey = eye[1];
            const ez = eye[2] - originZ;
            // Under the hill there is no sky: the haze, the sky fill and the reflections die away (main.js,
            // structures/index.js).
            const inside = this.structures.tunnelFactor(eye[0], eye[1], eye[2]);

            // A right-handed look-at, y up, the camera looking down -z in view space (three's).
            let fx = target[0] - eye[0];
            let fy = target[1] - eye[1];
            let fz = target[2] - eye[2];
            const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
            fx /= fl;
            fy /= fl;
            fz /= fl;
            // right = forward x up
            const up = this.cameraUp;
            let rx = fy * up[2] - fz * up[1];
            let ry = fz * up[0] - fx * up[2];
            let rz = fx * up[1] - fy * up[0];
            const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
            rx /= rl;
            ry /= rl;
            rz /= rl;
            // up = right x forward
            const ux = ry * fz - rz * fy;
            const uy = rz * fx - rx * fz;
            const uz = rx * fy - ry * fx;
            const tanY = Math.tan(deg(this.fov) / 2.0);
            const tanX = tanY * width / height;
            // Reversed depth: 1 at the near plane, 0 at the far.
            const a = this.near / (Z_FAR - this.near);
            const b = this.near * Z_FAR / (Z_FAR - this.near);
            // worldToClip = projection * view, by rows.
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
            const rideZ = this.view != VIEW_OUTSIDE ? eye[2] : !this.inspect ? this.world.value.track.zOfS(this.s) : (this.args.base >= 0.0 ? this.args.base : eye[2]);
            this.set4(G_VALLEY, this.world.value.track.Y(rideZ) - 33.0, 1.0 / 19.0, 1.0 - inside * 0.9, p[CLOUD_AMOUNT]);
            this.setColor(G_CLOUD_LIT, C_CLOUD_LIT, 1.0, p[STARS]);
            this.setColor(G_CLOUD_SHADE, C_CLOUD_SHADE, 1.0, p[GROUND_FILL]);
            this.set4(G_CLOUD_SHIFT, this.cloudShiftX, this.cloudShiftY, 0.0, 0.0);
            this.setColor(G_GROUND_BOUNCE, C_HEMI_GROUND, 0.8, 0.0);
            const bounce = p[SUN_INTENSITY] * 0.036 * sunVisible;
            // scene.environmentIntensity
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
            // The eye (main.js). Out of doors it opens wide in the dark of a bore and stays open until the
            // camera itself is out in the sun, so the daylight ahead burns out; then it closes over a second or
            // two. From a carriage seat the lamp-lit saloon is what the eye settles on, so it opens far less.
            const eyeTarget = this.view == VIEW_SEAT ? (1.0 + inside * 2.2) * 1.06 : 1.0 + this.structures.eyeDark * (EYE_OPEN - 1.0);
            if (this.snapExposure || this.args.test) {
                this.exposureAdapt = eyeTarget;
                this.snapExposure = false;
            } else {
                const tau = eyeTarget > this.exposureAdapt ? 1.3 : 0.62;
                this.exposureAdapt += (eyeTarget - this.exposureAdapt) * (1.0 - Math.exp(-this.lastDt / tau));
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
            const head = this.train.headlight(this.trainFront());
            let hx = head[3] - head[0], hy = head[4] - head[1], hz = head[5] - head[2];
            const hl = Math.sqrt(hx * hx + hy * hy + hz * hz);
            hx /= hl;
            hy /= hl;
            hz /= hl;
            this.set4(G_HEAD_POS, head[0], head[1], head[2] - originZ, head[6]);
            this.set4(G_HEAD_DIR, hx, hy, hz, 0.0);
            this.water.update(this.time, 1.0 / tanX, 1.0 / tanY, width, height);
        }

        // The sun's cascades fitted to the frame's view (render/lighting.js): the camera's axes as
        // updateConstants makes them, the key light's direction.
        updateShadows(commandList: CommandList, width: int, height: int, originZ: number) {
            const c = this.constants;
            const tanX = Math.tan(deg(this.fov) / 2.0) * width / height;
            const tanY = Math.tan(deg(this.fov) / 2.0);
            const eye: number[] = [c[G_CAMERA_POS], c[G_CAMERA_POS + 1], c[G_CAMERA_POS + 2]];
            const forward: number[] = [c[G_CAMERA_FORWARD], c[G_CAMERA_FORWARD + 1], c[G_CAMERA_FORWARD + 2]];
            const right: number[] = [c[G_CAMERA_RIGHT] / tanX, c[G_CAMERA_RIGHT + 1] / tanX, c[G_CAMERA_RIGHT + 2] / tanX];
            const up: number[] = [c[G_CAMERA_UP] / tanY, c[G_CAMERA_UP + 1] / tanY, c[G_CAMERA_UP + 2] / tanY];
            const light: number[] = [c[G_LIGHT_DIR], c[G_LIGHT_DIR + 1], c[G_LIGHT_DIR + 2]];
            this.shadows.update(commandList, eye, forward, right, up, this.fov, width / height, this.near, Z_FAR, light,
                !this.args.noShadows);
        }

        // The globals for drawing into cascade i: the frame's, seen by the cascade's camera.
        setShadowConstants(i: int) {
            const c = this.shadowConstants;
            while (c.length < G_FLOATS) {
                c.push(0.0);
            }
            for (let k = 0; k < G_FLOATS; k++) {
                c[k] = this.constants[k];
            }
            for (let k = 0; k < 16; k++) {
                c[k] = <f32>this.shadows.view.clip[i * 16 + k];
            }
            for (let k = 0; k < 3; k++) {
                c[G_CAMERA_POS + k] = <f32>this.shadows.view.position[i * 3 + k];
            }
        }

        // What casts shadows into cascade i (render/lighting.js's casters, each by its own rules).
        drawShadowCasters(frame: Frame, framebuffer: FramebufferHandle, i: int, originZ: number) {
            const terrainShadow = this.terrainShadowPipeline;
            if (!terrainShadow) {
                return;
            }
            // the ground: each chunk's near strip (terrain-chunks.js: the part that casts)
            const pc = this.pushConstants;
            for (const chunk of this.chunks) {
                if (chunk.castCount == 0) {
                    continue;
                }
                frame.beginDrawToFramebuffer(terrainShadow, framebuffer);
                frame.drawAddBindingSet(this.drawSet);
                frame.drawAddVertexBuffer(chunk.vertexBuffer, 0, 0);
                frame.drawSetIndexBuffer(chunk.indexBuffer);
                pc[2] = <f32>(chunk.z0 - originZ);
                frame.drawIndexedRangeWithPushConstants(chunk.castCount, chunk.castStart, 0, Ref(pc[0]), 16);
            }
            this.structures.drawShadows(frame, framebuffer, originZ);
            this.trees.drawShadows(frame, framebuffer, i);
            this.train.drawShadows(frame, framebuffer);
        }

        // The globals for the water's mirror image at `level` (render space): the frame's camera mirrored
        // in the water, drawing only what stands above it, with the valley mist's floor lowered by `mistDrop`.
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

        onRender(frameHandle: FrameHandle) {
            const frame = new Frame(frameHandle);
            const width = frame.getWidth();
            const height = frame.getHeight();
            const commandList = frame.getCommandList();

            const firstFrame = !this.hdr;
            // (everything streamed in at once: the first frame, a test still, or the train sent elsewhere)
            const urgent = firstFrame || this.args.test || this.jumped;
            if (this.jumped) {
                this.sound.onJump();
            }
            this.jumped = false;
            if (!this.hdrFramebuffer) {
                this.createTargets(width, height);
            }
            const hdrFramebuffer = this.hdrFramebuffer;
            const ldrFramebuffer = this.ldrFramebuffer;
            const depth = this.depth;
            const ldr = this.ldr;
            const terrainPipeline = this.terrainPipeline;
            const skyPipeline = this.skyPipeline;
            const tonemapPipeline = this.tonemapPipeline;
            if (!hdrFramebuffer || !ldrFramebuffer || !depth || !ldr || !terrainPipeline || !skyPipeline || !tonemapPipeline) {
                return;
            }

            // A new take (main.js's onCut): the train and the water settle at once.
            if (this.cameraman.cuts != this.renderedCuts) {
                this.renderedCuts = this.cameraman.cuts;
                this.train.cut();
                this.water.cut();
                this.sound.onCut(SHOT_NAMES[this.cameraman.shot]);
            }
            // The train first: the camera may ride in it.
            this.train.place(this.trainFront(), this.time, this.trainSpeed, this.lastDt, this.tod.numbers[LAMPS], urgent);
            this.placeCamera();
            // The floating origin follows the ride in 1024 m steps.
            const focusZ = this.view != VIEW_OUTSIDE || this.args.vehicle >= 0 ? this.cameraEye[2]
                : !this.inspect ? this.world.value.track.zOfS(this.s) : (this.args.base >= 0.0 ? this.args.base : this.cameraEye[2]);
            const originZ = Math.floor(focusZ / ORIGIN_STEP) * ORIGIN_STEP;
            // (the place the director is about to send the train to: a piece built every quarter second, as
            // each costs its frame some time, or every frame once the cut waits for it)
            const elsewhere = this.inspect ? NaN : this.cameraman.elsewhere;
            const elsewhereZ = elsewhere == elsewhere ? this.world.value.track.zOfS(elsewhere) : NaN;
            let elsewhereNow = this.cameraman.travelling || this.time - this.elsewhereBuiltAt >= ELSEWHERE_INTERVAL;
            if (this.streamChunks(commandList, this.cameraEye[2], elsewhereZ, elsewhereNow, urgent)) {
                this.elsewhereBuiltAt = this.time;
                elsewhereNow = this.cameraman.travelling;
            }
            if (this.water.stream(commandList, this.cameraEye[2], elsewhereZ, elsewhereNow, urgent)) {
                this.elsewhereBuiltAt = this.time;
            }
            // The reeds grow along the shallows of the water bodies streamed in.
            for (const src of this.water.takeFresh()) {
                this.grass.addWater(src);
            }
            for (const index of this.water.takeDropped()) {
                this.grass.dropWater(index);
            }

            this.updateConstants(width, height, originZ);
            commandList.writeBuffer(this.constantBuffer, Ref(this.constants[0]), G_FLOATS * 4);
            this.updateSteam(commandList, width, height, originZ);
            this.updateSound();
            this.updateBirds(commandList, height, width / height, originZ);
            this.updateShadows(commandList, width, height, originZ);

            // The sky's light, for the ground's environment term.
            commandList.dispatch(this.envPipeline, this.envSet, 1, 1, 1);
            // The trees in view, sorted into their draw lists; kept out of the shot's viewpoint.
            const shot = this.cameraman.shot;
            const rule = this.inspect ? VEG_CLEAR_NONE : shot == SHOT_BRIDGE ? VEG_CLEAR_BRIDGE : shot == SHOT_TRACKSIDE ? VEG_CLEAR_TRACKSIDE
                : shot == SHOT_DRONE ? VEG_CLEAR_DRONE : VEG_CLEAR_NONE;
            const fl = Math.sqrt((this.cameraTarget[0] - this.cameraEye[0]) * (this.cameraTarget[0] - this.cameraEye[0])
                + (this.cameraTarget[1] - this.cameraEye[1]) * (this.cameraTarget[1] - this.cameraEye[1])
                + (this.cameraTarget[2] - this.cameraEye[2]) * (this.cameraTarget[2] - this.cameraEye[2]));
            this.trees.keepViewOpen(rule, this.cameraman.cuts, this.treesJumped, this.cameraEye[0], this.cameraEye[1], this.cameraEye[2],
                (this.cameraTarget[1] - this.cameraEye[1]) / fl, this.fov, originZ, this.cameraEye[0], this.cameraEye[2] - originZ);
            this.treesJumped = false;
            this.trees.cull(commandList, originZ, this.constants, this.cameraEye[0], this.cameraEye[1], this.cameraEye[2] - originZ,
                deg(this.fov), this.time);
            // The grass, wheat and flowers in view, placed into their draw lists.
            // The train: placed on the line, wheels and rods driven, lamps lit.
            this.train.update(commandList, this.trainFront(), this.time, this.trainSpeed, this.lastDt, originZ, this.tod.numbers[LAMPS],
                this.cameraEye[0], this.cameraEye[1], this.cameraEye[2] - originZ, this.view == VIEW_SEAT);
            this.updateMotes(height, originZ);
            this.grass.update(commandList, originZ, this.constants, this.cameraEye[0], this.cameraEye[1], this.cameraEye[2] - originZ,
                this.time, urgent);
            // The permanent way and everything beside the line: the tunnel state, the stone window and the
            // lineside pools re-packed about the camera.
            // (its engine lights the bore it runs through: index.js's LOCO_ANCHORS)
            this.structures.setEngine(this.train.vehiclePoint(0, 0.0, 2.45, -4.9), this.train.vehiclePoint(0, 0.0, 1.95, 6.85),
                this.train.vehiclePoint(0, 0.0, 0.0, 0.0)[2], this.tod.numbers[LAMPS]);
            this.structures.dazzle = this.dazzle;
            this.structures.setClearPoles(this.inspect ? [] : this.cameraman.clearPoles());
            this.structures.update(commandList, originZ, this.cameraEye[0], this.cameraEye[1], this.cameraEye[2],
                this.cameraTarget[2] - this.cameraEye[2], this.view != VIEW_OUTSIDE, urgent);

            // The sun's shadow cascades, each drawn from its own camera (render/lighting.js).
            if (this.shadows.on) {
                for (let i = 0; i < SH_CASCADES; i++) {
                    this.setShadowConstants(i);
                    commandList.writeBuffer(this.constantBuffer, Ref(this.shadowConstants[0]), G_FLOATS * 4);
                    commandList.clearDepth(this.shadows.textures[i], 1.0);
                    this.drawShadowCasters(frame, this.shadows.framebuffers[i], i, originZ);
                }
                commandList.writeBuffer(this.constantBuffer, Ref(this.constants[0]), G_FLOATS * 4);
            }

            // The water's mirror image: the ground, the middle and far trees and the sky, seen in the body of
            // water that fills most of the view.
            this.water.choose(this.constants, this.cameraEye[0], this.cameraEye[1], this.cameraEye[2] - originZ, originZ, this.lastDt);
            const mirrorFramebuffer = this.mirrorFramebuffer;
            const mirrorDepth = this.mirrorDepth;
            if (this.water.mirrorOn && mirrorFramebuffer && mirrorDepth) {
                this.updateMirrorConstants(this.water.mirrorLevel, this.water.mirrorMistDrop(this.cameraEye[1]));
                commandList.writeBuffer(this.constantBuffer, Ref(this.mirrorConstants[0]), G_FLOATS * 4);
                commandList.clearDepth(mirrorDepth, 0.0);
                this.drawWorld(frame, mirrorFramebuffer, originZ, false);
                commandList.writeBuffer(this.constantBuffer, Ref(this.constants[0]), G_FLOATS * 4);
            }

            commandList.clearDepth(depth, 0.0);
            this.drawWorld(frame, hdrFramebuffer, originZ, true);
            // The water over the lit bed, after the sky (three draws transparent things last).
            this.water.draw(commandList, frame, hdrFramebuffer, originZ);
            // The birds (before the steam, which may pass in front), the plume's shadow on the land, then the
            // steam over everything (none of them in the mirror).
            this.birds.draw(commandList, frame, hdrFramebuffer);
            this.steam.draw(commandList, frame);
            // The dust in the sunbeams of the camera coach.
            this.motes.draw(commandList, frame, hdrFramebuffer);
            // The glow of whatever is brighter than daylight, wider while the eye is open in a bore (main.js's
            // setGlare, with the shot's own glare).
            const open = this.view == VIEW_SEAT ? 0.0 : Math.min(1.0, Math.max(0.0, (this.exposureAdapt - 1.0) / (EYE_OPEN - 1.0)));
            this.bloom.setGlare(open, this.shotGlare);
            this.bloom.draw(frame);

            frame.beginDrawToFramebuffer(tonemapPipeline, ldrFramebuffer);
            frame.drawAddBindingSet(this.tonemapSet);
            frame.drawVertices(3);

            // the frame into the back buffer: with the HUD's shapes over it, else as it is (the HUD's words come
            // after, in the ImGui pass)
            this.hud.width = width;
            this.hud.height = height;
            if (!this.hud.draw(commandList, frame)) {
                this.app.blitTexture(frame, ldr);
            }
        }

        // The ground, the trees and the sky into a framebuffer of the HDR target's formats.
        drawWorld(frame: Frame, framebuffer: FramebufferHandle, originZ: number, nearTrees: boolean) {
            const terrainPipeline = this.terrainPipeline;
            const skyPipeline = this.skyPipeline;
            if (!terrainPipeline || !skyPipeline) {
                return;
            }
            const pc = this.pushConstants;
            for (const chunk of this.chunks) {
                frame.beginDrawToFramebuffer(terrainPipeline, framebuffer);
                frame.drawAddBindingSet(this.drawSet);
                frame.drawAddBindingSet(this.shadows.set);
                frame.drawAddVertexBuffer(chunk.vertexBuffer, 0, 0);
                frame.drawSetIndexBuffer(chunk.indexBuffer);
                pc[2] = <f32>(chunk.z0 - originZ);
                frame.drawIndexedWithPushConstants(chunk.indexCount, Ref(pc[0]), 16);
            }
            // the track, sleepers and everything beside the line
            this.structures.draw(frame, framebuffer, !nearTrees, originZ);
            this.trees.draw(frame, framebuffer, nearTrees);
            // (never in the water's mirror)
            if (nearTrees) {
                this.grass.draw(frame, framebuffer);
            }
            // The train, then the shade it gathers on the ballast.
            this.train.draw(frame, framebuffer, !nearTrees);
            frame.beginDrawToFramebuffer(skyPipeline, framebuffer);
            frame.drawAddBindingSet(this.drawSet);
            frame.drawAddBindingSet(this.shadows.set);
            frame.drawVerticesWithPushConstants(3, Ref(this.pushConstants[0]), 16);
            // The telegraph wires, blended by their coverage over the sky.
            this.structures.drawWires(frame, framebuffer, originZ);
            // The pools of lamp light in the towns after dark (additive; never in the mirror).
            if (nearTrees) {
                this.structures.drawGlow(frame, framebuffer, originZ);
            }
            // Its lamps' halos (additive, after the sky).
            this.train.drawLights(frame, framebuffer, !nearTrees);
        }
    }

    // The settings window: the hour, and whether the clock and the ride run.
    @final
    class UserInterface {
        private pass: GroundAndSkyPass;

        constructor(pass: GroundAndSkyPass) {
            this.pass = pass;
        }

        init(app: App) {
            const imgui = app.addImGuiPass(this.buildUI);
            if (imgui.isNull()) {
                return false;
            }
            this.pass.hud.initFonts(imgui);
            return true;
        }

        buildUI() {
            const hud = this.pass.hud;
            hud.build();
            // photo mode clears the screen, this panel too
            if (hud.photo) {
                return;
            }
            const tod = this.pass.tod;
            // (under the HUD's hour while the HUD is up)
            if (hud.enabled && !this.pass.director) {
                ImGui.setNextWindowPos(Math.min(34.0, Math.max(16.0, hud.width * 0.024)), 96.0);
            } else {
                ImGui.setNextWindowPos(10.0, 10.0);
            }
            ImGui.begin("The Golden Line", true);
            const t = ImGui.sliderFloat("Hour", tod.t, 0.0, 1.0);
            if (t != tod.t) {
                tod.set(t);
            }
            tod.speed = ImGui.sliderFloat("Day speed", tod.speed, 0.0, 20.0);
            // the train's speed (hud.js's gauge, in km/h), set only when dragged; W/S too
            const kmh: int = Math.round(this.pass.trainSpeed * 3.6);
            const setKmh = ImGui.sliderInt("Speed (km/h)", kmh, 0, 130);
            if (setKmh != kmh) {
                this.pass.setSpeed(setKmh / 3.6);
            }
            this.pass.riding = ImGui.checkbox("Ride", this.pass.riding);
            ImGui.sameLine();
            const director = ImGui.checkbox("Director", this.pass.director);
            if (director != this.pass.director) {
                this.pass.setDirector(director);
            }
            // the original's camera keys (shots.js's labels); the one asked for, while the train travels to it
            const shot = this.pass.targetShot;
            for (let k = 0; k < GL_SHOT_LABELS.length; k++) {
                if (k > 0 && k != 3) {
                    ImGui.sameLine();
                }
                if (ImGui.radioButton(GL_SHOT_LABELS[k], shot == GL_SHOT_ORDER[k])) {
                    this.pass.setShot(GL_SHOT_ORDER[k]);
                }
            }
            ImGui.end();
        }
    }

    export function main(argc: int, argv: Ref<string>) {
        // Under the JIT the shaders can't be found from the executable's name (see Donut_SetAppName).
        Program.setAppName("golden_line");

        const args = new GoldenLineArgs(argc, argv, TEST_FRAMES);
        args.parseArgs();

        const app = App.createWithOptions(args.api, WINDOW_TITLE, 1280, 720, args.options);
        if (app.isNull()) {
            console.log("Cannot initialize a graphics device with the requested parameters");
            return 1;
        }

        console.log(`Renderer: ${app.getRendererString()}`);

        // (read before args moves into the pass)
        const noUI = args.noUI;
        const test = args.test;
        const hud = args.hud;
        const view = args.view;
        const pass = new GroundAndSkyPass(app, args);
        if (!pass.init()) {
            app.destroy();
            return 1;
        }

        const gui = new UserInterface(pass);
        if (!noUI && !gui.init(app)) {
            console.log("Cannot initialize the user interface");
            app.destroy();
            return 1;
        }

        const input = new InputPass(app.handle);

        app.run();
        pass.stopSound();
        let result = 0;
        if (test) {
            // (a still with the HUD isn't checked: its shades darken the corners the checks look at)
            result = app.finishTest(hud ? "" : checkFrame(app, view));
        }
        app.destroy();
        return result;
    }
}

// tslang starts the program at a global main.
function main(argc: int, argv: Ref<string>) {
    return GoldenLine.main(argc, argv);
}
