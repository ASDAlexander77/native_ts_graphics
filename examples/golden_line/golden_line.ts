import { RtxStructures } from "./golden_line_rtxstructures";
import { InputPass } from "../../core/input_pass";
import { Args } from "../../core/args";
import { TestCheck } from "../../core/test_check";
import {
    World, NoiseTextures, NOISE_SIZE, SEED, CHUNK_LEN, ORIGIN_STEP, START_Z, SUN_AZIMUTH, linearFromHex,
    lerp, smoothstep, deg, TerrainMesh,
} from "./golden_line_world";
import { WATER_SEG_BEHIND, WATER_SEG_AHEAD } from "./golden_line_watercore";
import { ChunkJob, JUMP_BEHIND, JUMP_AHEAD, STREAM_BUDGET_MS, STREAM_TRAVEL_BUDGET_MS } from "./golden_line_stream";
import { CLOUD_AMOUNT, COLORS, C_CLOUD_LIT, C_CLOUD_SHADE, C_FOG_AWAY, C_FOG_SUN, C_GLOW, C_HEMI_GROUND, C_HEMI_SKY, C_HORIZON_AWAY, C_HORIZON_SUN, C_MID, C_SUN, C_ZENITH, EXPOSURE, FOG_DENSITY, GLOW, GROUND_FILL, G_BOUNCE, G_CAMERA_FORWARD, G_CAMERA_POS, G_CAMERA_RIGHT, G_CAMERA_UP, G_CLOUD_LIT, G_CLOUD_SHADE, G_CLOUD_SHIFT, G_FLOATS, G_FOG_AWAY, G_FOG_SUN, G_GLOW, G_GROUND_BOUNCE, G_HEAD_DIR, G_HEAD_POS, G_HEMI_GROUND, G_HEMI_SKY, G_HORIZON_AWAY, G_HORIZON_SUN, G_LIGHT_DIR, G_MID, G_MIRROR, G_RIDGE_SHIFT, G_SUN_COLOR, G_SUN_DIR, G_TONE, G_VALLEY, G_ZENITH, HEMI_INTENSITY, KEYS, KEY_COLORS, KEY_COUNT, KEY_NUMBERS, LAMPS, PACE_SECONDS, PACE_TO, RIDGE_AT, RIDGE_DRIFT, RIDGE_TILE, STARS, SUN_ELEVATION, SUN_INTENSITY, TimeOfDay, VALLEY_DENSITY, VERTEX_FLOATS } from "./golden_line_sky";
import { TreeRenderer } from "./golden_line_vegetation";
import { VEG_CLEAR_NONE, VEG_CLEAR_BRIDGE, VEG_CLEAR_TRACKSIDE, VEG_CLEAR_DRONE } from "./golden_line_treecore";
import { WaterRenderer } from "./golden_line_water";
import { GrassRenderer } from "./golden_line_grass";
import { TrainRenderer, TRN_CAMERA_COACH } from "./golden_line_train";
import { StructuresRenderer } from "./golden_line_structures";
import { SunShadows, SH_CASCADES, RTX_LIGHT_REACH, RTX_REFLECT_MAX_ROUGHNESS } from "./golden_line_shadows";
import { Steam, SteamLight } from "./golden_line_steam";
import { Motes } from "./golden_line_motes";
import { Bloom } from "./golden_line_bloom";
import { ShotOptions, SHOT_NAMES, shTrainLength, SHOT_DRONE, SHOT_TRACKSIDE, SHOT_BRIDGE, SHOT_INTERIOR, SHOT_TUNNEL, SHOT_CAB } from "./golden_line_shots";
import { RideCore, RideOptions, VIEW_OUTSIDE, VIEW_CAB, VIEW_SEAT, CRUISE, MAX_SPEED, glViewOf } from "./golden_line_ride";
import { Birds } from "./golden_line_birds";
import { Hud } from "./golden_line_hud";
import { HUD_SOUND_NONE, HUD_SOUND_ON, HUD_SOUND_OFF } from "./golden_line_hudcore";
import { Sound, SoundFrame, SOUND_NONE, SOUND_OFF } from "./golden_line_sound";
import { Dlss5 } from "./golden_line_dlss5";
import { RtxFrame, REBLUR_FRAMES } from "./golden_line_rtxframe";
import { SceneGuides } from "./golden_line_guides";
import { litMirrorShader, maskGuides, setRtxSplit } from "./golden_line_rtxshader";
import { RtxScene, RTX_ID_KIND_SHIFT, RTX_KIND_TREE } from "./golden_line_rtx";
import { RTX_TREE_BAND_CAP, RTX_TREE_CAP } from "./golden_line_rtxtrees";
import { RTX_GRASS_CAP, RTX_GRASS_MAX_RADIUS, RTX_GRASS_RADIUS } from "./golden_line_rtxgrass";
import { GpuProfile, PROFILE_DENOISE, PROFILE_DLSS5, PROFILE_FRAME, PROFILE_SCENE, PROFILE_UPSCALE } from "./golden_line_profile";
import { litPixelShader } from "./golden_line_rtxshader";
import {
    AdapterList, App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame,
    GraphicsPipelineDesc, ImGui, InputLayoutDesc, Program
} from "../../core/donut";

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
// built in code (golden_line_soundbank.ts) through Web Audio's nodes (examples/golden_line/web_audio.ts, on miniaudio): M
// (or its button) mutes it; -nosound goes without (as a -test does).
namespace GoldenLine {
    // the exposure multiplier of an eye used to the dark (main.js)
    const EYE_OPEN = 3.8;
    // Test mode: the frames rendered.
    const TEST_FRAMES = 30;
    // The screen a composed take's lead-in steps its steam and birds for (composeStep: only what they draw uses it).
    const COMPOSE_WIDTH = 1280;
    const COMPOSE_HEIGHT = 720;

    // -test: checks the last frame of the opening take: the low morning sky bright over the land, clear of the
    // steam at the right, the ground warm below. From the
    // driver's cab: the bright sky beyond the boiler, the frame lit; from the window seat: the crimson
    // velvet of the armchairs, the room lit. Any other view (a -preset, -eye, another outside -shot or another
    // -time: forest or a blue-hour sky where those look) only has to be at least half lit.
    function checkFrame(app: App, view: int, opening: boolean) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const total = check.width * check.height;
        const dark = check.countInRange(0, 8, 0, 8, 0, 8, 0, 0, check.width, check.height);
        if (!opening) {
            return check.share(total - dark, total, 50.0, 100.0, "Lit");
        }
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

    // -rtx -test: the opening take's box of ballast in the train's shadow, under the engine (x, y, width, height at
    // 1280x720), and a box of sunlit ballast ahead of it; the shadow must be cast (by rays, with -rtxShadows).
    const RTX_SHADOW_BOX: int[] = [640, 530, 64, 24];
    // (stage 3: right of the first one, which the poplars' long shadows cross once the trees cast by rays)
    const RTX_LIT_BOX: int[] = [1120, 447, 64, 24];
    // the ballast in a poplar's ray-traced shadow, right of the engine (the cascades' clipped one ends short of it:
    // 136 there without the trees' rays, 93 with, against ~139 in RTX_LIT_BOX)
    const RTX_TREE_SHADOW_BOX: int[] = [1056, 420, 24, 12];
    // the near round tree's crown behind the tender: its rays mustn't shade it much more than the cascades did (~78.5
    // there with -rtxShadows 0; 70.5 with the rays, their tMin past the crown's sway): at least 0.8 of that
    const RTX_CROWN_BOX: int[] = [480, 270, 100, 50];
    const RTX_CROWN_MIN = 62.8;

    // the sunlit wheat right of the line (x, y, width, height at 1280x720), against RTX_LIT_BOX's ballast (DLSS-RR's
    // qualities brighten the frame unevenly): its clumps shade each other by rays at the low sun (0.64 of the ballast
    // without the grass in the rays' mask, 0.69 at Ultra Performance; 0.46 and 0.52 with it; the shading stays with
    // the rays started 2 m out: other clumps', not the blades' own)
    const RTX_GRASS_SHADOW_BOX: int[] = [1000, 580, 240, 120];
    const RTX_GRASS_SHADOW_MAX = 0.58;
    // the farther sunlit wheat by the poplars: the rays' alpha test keeps it lit (0.86 of the ballast unshaded, 0.75
    // with the rays, 0.69 with every blade solid; 0.92, 0.83, 0.76 at Ultra Performance)
    const RTX_GRASS_LIT_BOX: int[] = [1100, 480, 160, 80];
    const RTX_GRASS_LIT_MIN = 0.72;

    function meanLuminance(check: TestCheck, box: int[]): number {
        let sum = 0.0;
        for (let y = box[1]; y < box[1] + box[3]; y++) {
            for (let x = box[0]; x < box[0] + box[2]; x++) {
                const px: int = Math.floor(x * check.width / 1280);
                const py: int = Math.floor(y * check.height / 720);
                const c = check.rgb(px, py);
                sum += 0.2126 * ((c >> 16) & 0xFF) + 0.7152 * ((c >> 8) & 0xFF) + 0.0722 * (c & 0xFF);
            }
        }
        return sum / (box[2] * box[3]);
    }

    // -rtx -test of the opening take: the train's shadow on the ballast at most 0.6 of the sunlit ballast's light.
    // -rtx -test: the trees cast their shadows by rays, and a sunlit crown isn't shaded by its own unswayed leaves.
    function checkRtxTrees(app: App) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const shade = meanLuminance(check, RTX_TREE_SHADOW_BOX);
        const lit = meanLuminance(check, RTX_LIT_BOX);
        const crown = meanLuminance(check, RTX_CROWN_BOX);
        console.log(`RTX tree shadow: ${shade} of ${lit}`);
        console.log(`RTX crown: ${crown} (at least ${RTX_CROWN_MIN})`);
        if (shade > 0.8 * lit) {
            return `-rtx: the trees' shadows aren't cast (${shade} against ${lit})`;
        }
        return crown >= RTX_CROWN_MIN ? "" : `-rtx: the sunlit crowns are shadowed (${crown}, at least ${RTX_CROWN_MIN})`;
    }

    // -rtx -test of the opening take: the grass casts the sun's shadows by rays, cut by its atlas' alpha.
    function checkRtxGrass(app: App) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const ballast = meanLuminance(check, RTX_LIT_BOX);
        const shade = meanLuminance(check, RTX_GRASS_SHADOW_BOX) / ballast;
        const lit = meanLuminance(check, RTX_GRASS_LIT_BOX) / ballast;
        console.log(`RTX grass shadow: ${shade} of the ballast (at most ${RTX_GRASS_SHADOW_MAX})`);
        console.log(`RTX grass lit: ${lit} of the ballast (at least ${RTX_GRASS_LIT_MIN})`);
        if (shade > RTX_GRASS_SHADOW_MAX) {
            return `-rtx: the grass' shadows aren't cast (${shade}, at most ${RTX_GRASS_SHADOW_MAX})`;
        }
        return lit >= RTX_GRASS_LIT_MIN ? "" : `-rtx: the sunlit grass is over-shadowed (${lit}, at least ${RTX_GRASS_LIT_MIN})`;
    }

    // -rtx -test of the opening take: the train reflects the scene by rays: the coach's door window (x, y, width, height
    // at 1280x720) and the tender's lined panel, against RTX_LIT_BOX's ballast. The window: 0.15-0.17 of the ballast by
    // rays (DLSS-RR's qualities 1-3, both APIs), 0.44-0.49 with only the sky reflected (the rays' mask 0), 0.19 by the
    // raster; the panel 0.036-0.041 by rays, 0.065-0.074 sky only, 0.12 by the raster.
    const RTX_COACH_WINDOW_BOX: int[] = [66, 362, 32, 38];
    const RTX_COACH_WINDOW_MAX = 0.3;
    const RTX_TENDER_PANEL_BOX: int[] = [200, 385, 30, 40];
    const RTX_TENDER_PANEL_MAX = 0.055;
    // (with the lighting rays the panel's ambient goes too: 0.008-0.0095 by rays, 0.032-0.036 sky only, q2-q3 both APIs;
    // the window keeps its numbers, 0.52 and 0.46 sky only)
    const RTX_TENDER_PANEL_LIT_MAX = 0.02;

    // (-rtxReflectRoughness under the paint's roughness: the tender's panel keeps the raster's environment terms, no
    // rays: at least RTX_PANEL_NO_RAYS_MIN of the ballast with the gate at 0: 0.0723-0.0726, against 0.0109-0.0110 with
    // its rays, on the portable path, both APIs)
    const RTX_PANEL_NO_RAYS_MIN = 0.042;

    function checkRtxTrainReflections(app: App, lighting: boolean, gate: number) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const ballast = meanLuminance(check, RTX_LIT_BOX);
        const pane = meanLuminance(check, RTX_COACH_WINDOW_BOX) / ballast;
        const panel = meanLuminance(check, RTX_TENDER_PANEL_BOX) / ballast;
        const panelMax = lighting ? RTX_TENDER_PANEL_LIT_MAX : RTX_TENDER_PANEL_MAX;
        console.log(`RTX train reflections: window ${pane} (at most ${RTX_COACH_WINDOW_MAX}), panel ${panel} (at most ${panelMax}) of the ballast`);
        if (pane > RTX_COACH_WINDOW_MAX) {
            return `-rtx: the coach's windows don't reflect the scene (${pane}, at most ${RTX_COACH_WINDOW_MAX})`;
        }
        if (gate < RTX_REFLECT_MAX_ROUGHNESS) {
            console.log(`RTX train reflections: roughness gate ${gate}, panel ${panel} (at least ${RTX_PANEL_NO_RAYS_MIN}, no rays)`);
            return panel >= RTX_PANEL_NO_RAYS_MIN ? "" : `-rtxReflectRoughness: the tender's paint still reflects by rays (${panel}, at least ${RTX_PANEL_NO_RAYS_MIN})`;
        }
        return panel <= panelMax ? "" : `-rtx: the tender's paint doesn't reflect the scene (${panel}, at most ${panelMax})`;
    }

    // -rtx -rtxView 4 -test of the opening take: the lighting rays' sky visibility, a pixel white where its ray reached
    // the sky, black where it hit, mid grey where nothing traced. Over a box (x, y, width, height at 1280x720) the
    // visibility is the white pixels' share of the traced ones, and the traced share must be RTX_TRACED_MIN at least:
    // the ballast beside the engine's wheels (the engine hides much of its sky) and open ballast ahead. Measured (DLSS-RR
    // qualities 1-3, both APIs): beside the wheels 0.28-0.33 (traced 0.99-1, the wheels' paint too), open 0.72-0.81
    // (traced 0.91-0.95). The open ballast's lost sky is real geometry, not its own surface: 0.80 with the rays starting
    // 0.5 m off it, 0.998 with a 0.5 m reach, 0.87 with 2 m (the terrain rising beside the trackbed), the train, the trees
    // and the hills taking the rest out to 120 m.
    const RTX_UNDER_ENGINE_BOX: int[] = [775, 462, 75, 16];
    const RTX_UNDER_ENGINE_MAX = 0.5;
    const RTX_OPEN_BOX: int[] = [1000, 455, 90, 12];
    const RTX_OPEN_MIN = 0.68;
    const RTX_TRACED_MIN = 0.6;
    // the near crown (RTX_CROWN_BOX: its leaves hide much of the sky from each other) and the tender's lower side (the
    // ground hides half its sky): the crown 0.687-0.691 (traced 0.83: its gaps show the sky behind; 0.565-0.576 when its
    // rays start inside its own unswayed leaves, without RTX_TREE_TMIN), the tender's side 0.33-0.39 (DLSS-RR's qualities
    // 1-3, both APIs); neither traces without the paint's and the trees' rays (traced 0.02 and 0)
    const RTX_CANOPY_MIN = 0.63;
    const RTX_CANOPY_MAX = 0.78;
    const RTX_TENDER_SIDE_BOX: int[] = [300, 440, 80, 20];
    const RTX_TENDER_SIDE_MAX = 0.5;

    /** A box's [visibility, traced share] in the -rtxView 4 view. */
    function skyVisibility(check: TestCheck, box: int[]): number[] {
        const sky = check.countInRange(240, 255, 240, 255, 240, 255, box[0], box[1], box[2], box[3]);
        const hidden = check.countInRange(0, 15, 0, 15, 0, 15, box[0], box[1], box[2], box[3]);
        const traced = sky + hidden;
        return [traced > 0 ? sky / traced : 0.0, traced / (box[2] * box[3])];
    }

    // (-rtxLightReach under the default: the open ballast sees more sky, its rays stopping short of the hills and the
    // trees; at least RTX_SKY_SHORT_MIN with a 2 m reach: 0.893-0.896, against 0.815-0.820 at the default reach, on the
    // portable path, both APIs)
    const RTX_SKY_SHORT_MIN = 0.856;

    function checkRtxSkyVisibility(app: App, lighting: boolean, reach: number) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const under = skyVisibility(check, RTX_UNDER_ENGINE_BOX);
        const open = skyVisibility(check, RTX_OPEN_BOX);
        console.log(`RTX sky visibility: under the engine ${under[0]} (traced ${under[1]}), open ${open[0]} (traced ${open[1]}), lighting ${lighting ? 1 : 0}`);
        if (!lighting) {
            return open[1] < RTX_TRACED_MIN ? "" : `-rtxLighting 0: the open ballast still traces (${open[1]})`;
        }
        if (reach < RTX_LIGHT_REACH) {
            console.log(`RTX sky visibility: reach ${reach} m, open ${open[0]} (at least ${RTX_SKY_SHORT_MIN})`);
            return open[0] >= RTX_SKY_SHORT_MIN ? "" : `-rtxLightReach: the open ballast's rays don't stop short (${open[0]}, at least ${RTX_SKY_SHORT_MIN})`;
        }
        if (under[1] < RTX_TRACED_MIN || open[1] < RTX_TRACED_MIN) {
            return `-rtx: the ballast doesn't trace its sky (traced ${under[1]} and ${open[1]}, at least ${RTX_TRACED_MIN})`;
        }
        if (open[0] < RTX_OPEN_MIN) {
            return `-rtx: the open ballast doesn't see the sky (${open[0]}, at least ${RTX_OPEN_MIN})`;
        }
        const canopy = skyVisibility(check, RTX_CROWN_BOX);
        const tender = skyVisibility(check, RTX_TENDER_SIDE_BOX);
        console.log(`RTX sky visibility: canopy ${canopy[0]} (traced ${canopy[1]}), tender ${tender[0]} (traced ${tender[1]})`);
        if (canopy[1] < RTX_TRACED_MIN || tender[1] < RTX_TRACED_MIN) {
            return `-rtx: the trees and the train don't trace their sky (traced ${canopy[1]} and ${tender[1]}, at least ${RTX_TRACED_MIN})`;
        }
        if (canopy[0] < RTX_CANOPY_MIN) {
            return `-rtx: the crown's rays hit its own leaves (${canopy[0]}, at least ${RTX_CANOPY_MIN})`;
        }
        if (canopy[0] > RTX_CANOPY_MAX || tender[0] > RTX_TENDER_SIDE_MAX) {
            return `-rtx: the crown or the tender sees too much sky (${canopy[0]}, at most ${RTX_CANOPY_MAX}; ${tender[0]}, at most ${RTX_TENDER_SIDE_MAX})`;
        }
        return under[0] <= RTX_UNDER_ENGINE_MAX ? "" : `-rtx: the engine doesn't hide the sky from the ballast beside it (${under[0]}, at most ${RTX_UNDER_ENGINE_MAX})`;
    }

    // (-rtxLighting: the ballast in the train's shadow also loses the part of its sky the train hides: its share of
    // RTX_LIT_BOX 0.371-0.383 with the lighting rays, 0.408-0.435 without, DLSS-RR's qualities 2-3, both APIs)
    const RTX_SHADE_TRACED_MAX = 0.395;

    // -rtx -test of the opening take, with the lighting rays: the coach's shaded side (x, y, width, height at 1280x720)
    // takes light back from the sunlit ground below it (one bounce), against RTX_LIT_BOX's ballast: 0.1469-0.1473 with
    // the bounce, 0.1392-0.1394 without (DLSS-RR's quality 2, both APIs; at quality 3 0.129-0.130 and 0.123-0.124, so the
    // check runs at the default quality only)
    const RTX_BOUNCE_BOX: int[] = [0, 340, 120, 80];
    const RTX_BOUNCE_MIN = 0.143;
    // (the portable path, FSR 3.1.6 at its quality 1.5x with no denoiser, -rtxReblur 0: 0.1418-0.1423 with the bounce,
    // 0.1328-0.1332 without, both APIs)
    const RTX_BOUNCE_MIN_PORTABLE = 0.137;
    // (the portable path with ReBLUR: 0.1337-0.1340 with the bounce, 0.1268-0.1273 without, both APIs. ReBLUR keeps the
    // frame's light (its whole indirect light within 0.4% of the raw light's) but moves some of it: the coach's side
    // loses about 13% of its indirect light to its surroundings, bounce or not)
    const RTX_BOUNCE_MIN_REBLUR = 0.130;

    // -rtx -test of the opening take on the portable path, -rtxView 5 (the sun's shadow the composite used, white where
    // lit): its speckle, the mean |v(x-1) - 2 v(x) + v(x+1)| over the frame (0 to 1), at most RTX_SHADOW_NOISE_MAX with
    // SIGMA's shadow; the rays' raw visibility (-rtxSigma 0) is over it: 0.0450-0.0453 with SIGMA, 0.0735-0.0737 raw
    // (both APIs, 853x480 into 1280x720; the dappled tree and wheat shadows' speckle smoothed, the edges kept)
    const RTX_SHADOW_NOISE_MAX = 0.059;

    function checkRtxShadowNoise(app: App, sigma: boolean) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        let sum = 0.0;
        let count = 0;
        for (let y = 0; y < check.height; y++) {
            for (let x = 1; x < check.width - 1; x++) {
                const a = (check.rgb(x - 1, y) >> 8) & 0xFF;
                const b = (check.rgb(x, y) >> 8) & 0xFF;
                const c = (check.rgb(x + 1, y) >> 8) & 0xFF;
                sum += Math.abs(a - 2 * b + c);
                count++;
            }
        }
        const noise = sum / count / 255.0;
        if (!sigma) {
            console.log(`RTX shadow noise: ${noise} (raw visibility, over ${RTX_SHADOW_NOISE_MAX})`);
            return noise > RTX_SHADOW_NOISE_MAX ? "" : `-rtx: the rays' raw shadow isn't noisier than the limit SIGMA's must keep (${noise}, over ${RTX_SHADOW_NOISE_MAX})`;
        }
        console.log(`RTX shadow noise: ${noise} (at most ${RTX_SHADOW_NOISE_MAX})`);
        return noise <= RTX_SHADOW_NOISE_MAX ? "" : `-rtx: SIGMA left the sun's shadow noisy (${noise}, at most ${RTX_SHADOW_NOISE_MAX})`;
    }

    // -rtx -test of the opening take on the portable path, -rtxView 6 (the lighting and reflection rays' light the
    // composite put back, alone): the frame's mean luminance at least RTX_INDIRECT_MIN, so the signals reach it
    // (MEASURED)
    const RTX_INDIRECT_MIN = 1.0;

    function checkRtxIndirect(app: App) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const mean = meanLuminance(check, [0, 0, 1280, 720]);
        console.log(`RTX indirect: ${mean} (at least ${RTX_INDIRECT_MIN})`);
        return mean >= RTX_INDIRECT_MIN ? "" : `-rtx: the lighting and reflection rays' light doesn't reach the composite (${mean}, at least ${RTX_INDIRECT_MIN})`;
    }

    // -rtx -test of the opening take on the portable path, -rtxView 6: the speckle of the lighting and reflection rays'
    // light the composite put back, the mean |l(x-1) - 2 l(x) + l(x+1)| of the luminance over the frame's mean, at
    // most RTX_INDIRECT_NOISE_MAX with ReBLUR's light; their raw light (-rtxReblur 0) is over it (ReBLUR 0.200-0.201,
    // raw 0.267-0.269, both APIs)
    const RTX_INDIRECT_NOISE_MAX = 0.234;

    function checkRtxIndirectNoise(app: App, reblur: boolean, prepass: boolean) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        let sum = 0.0;
        let total = 0.0;
        let count = 0;
        for (let y = 0; y < check.height; y++) {
            let a = check.rgb(0, y);
            let b = check.rgb(1, y);
            let la = 0.2126 * ((a >> 16) & 0xFF) + 0.7152 * ((a >> 8) & 0xFF) + 0.0722 * (a & 0xFF);
            let lb = 0.2126 * ((b >> 16) & 0xFF) + 0.7152 * ((b >> 8) & 0xFF) + 0.0722 * (b & 0xFF);
            for (let x = 1; x < check.width - 1; x++) {
                const c = check.rgb(x + 1, y);
                const lc = 0.2126 * ((c >> 16) & 0xFF) + 0.7152 * ((c >> 8) & 0xFF) + 0.0722 * (c & 0xFF);
                sum += Math.abs(la - 2.0 * lb + lc);
                total += lb;
                count++;
                la = lb;
                lb = lc;
            }
        }
        const noise = sum / Math.max(total, 1.0);
        if (reblur && !prepass) {
            // (-rtxNrdPrepass 0: a lever whose cost and speckle are measured, not held to ReBLUR's limit)
            console.log(`RTX indirect noise: ${noise} (ReBLUR without its pre-pass, not checked)`);
            return "";
        }
        if (!reblur) {
            console.log(`RTX indirect noise: ${noise} (raw, over ${RTX_INDIRECT_NOISE_MAX})`);
            return noise > RTX_INDIRECT_NOISE_MAX ? "" : `-rtx: the rays' raw light isn't noisier than the limit ReBLUR's must keep (${noise}, over ${RTX_INDIRECT_NOISE_MAX})`;
        }
        console.log(`RTX indirect noise: ${noise} (at most ${RTX_INDIRECT_NOISE_MAX})`);
        return noise <= RTX_INDIRECT_NOISE_MAX ? "" : `-rtx: ReBLUR left the lighting and reflections noisy (${noise}, at most ${RTX_INDIRECT_NOISE_MAX})`;
    }

    // -rtx -test of the opening take on the portable path, -rtxView 7 (ReBLUR's history length, the shorter of the
    // diffuse and specular, 30 frames white): the coach's shaded side (RTX_BOUNCE_BOX: the train, riding with the chase
    // camera) keeps a history of at least RTX_REBLUR_HISTORY_MIN frames: 13.5 with the motion's view Z change (under 0.1
    // with 2D motion, its history restarting every frame), 12.3 over a floating origin's step late in the run (-base
    // 2040: 3.0-3.1 without the rebase passed to NRD), both APIs; about 4 if NRD times the frames by the wall clock, which
    // the run is faster than; the ballast beside the line (RTX_BALLAST_BAND, static, about 20-21) for the log
    const RTX_REBLUR_HISTORY_MIN = 8.0;
    const RTX_BALLAST_BAND: int[] = [250, 540, 200, 20];

    function checkRtxReblurHistory(app: App, originSteps: int, cap: int) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        // (the view writes the value as the byte: times 30 frames)
        const frames = (box: int[]): number => {
            let sum = 0.0;
            let count = 0;
            for (let y = box[1]; y < box[1] + box[3]; y++) {
                for (let x = box[0]; x < box[0] + box[2]; x++) {
                    sum += ((check.rgb(Math.floor(x * check.width / 1280), Math.floor(y * check.height / 720)) >> 8) & 0xFF) / 255.0 * 30.0;
                    count++;
                }
            }
            return sum / count;
        };
        const coach = frames(RTX_BOUNCE_BOX);
        const ballast = frames(RTX_BALLAST_BAND);
        // (the floating origin's steps passed to NRD on the way: -base just short of one keeps the history over it)
        console.log(`RTX ReBLUR history: coach ${coach}, ballast ${ballast} frames, ${originSteps} origin steps (the coach at least ${RTX_REBLUR_HISTORY_MIN})`);
        if (cap != REBLUR_FRAMES) {
            // (-rtxReblurFrames: the history held to the cap, and still kept on the train)
            const least = Math.min(RTX_REBLUR_HISTORY_MIN, cap / 2.0);
            const most = cap + 0.5;
            console.log(`RTX ReBLUR history cap: ${cap} frames, coach ${coach} (at least ${least}, at most ${most})`);
            return coach >= least && coach <= most ? "" : `-rtxReblurFrames: ReBLUR's history isn't held to ${cap} frames (${coach}, ${least} to ${most})`;
        }
        return coach >= RTX_REBLUR_HISTORY_MIN ? "" : `-rtx: ReBLUR's history restarts on the train (${coach} frames, at least ${RTX_REBLUR_HISTORY_MIN})`;
    }

    function checkRtxBounce(app: App, portable: boolean, reblur: boolean) {
        const least = !portable ? RTX_BOUNCE_MIN : reblur ? RTX_BOUNCE_MIN_REBLUR : RTX_BOUNCE_MIN_PORTABLE;
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const bounce = meanLuminance(check, RTX_BOUNCE_BOX) / meanLuminance(check, RTX_LIT_BOX);
        console.log(`RTX bounce: ${bounce} of the ballast (at least ${least})`);
        return bounce >= least ? "" : `-rtx: the coach's shaded side takes no light from the sunlit ground (${bounce}, at least ${least})`;
    }

    function checkRtxShadow(app: App, lighting: boolean) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const shade = meanLuminance(check, RTX_SHADOW_BOX);
        const lit = meanLuminance(check, RTX_LIT_BOX);
        console.log(`RTX shadow: ${shade} of ${lit} (${shade / lit}${lighting ? `, at most ${RTX_SHADE_TRACED_MAX} with the lighting rays` : ""})`);
        if (shade > 0.6 * lit) {
            return `-rtx: the train's shadow isn't cast (${shade} against ${lit} in the sun)`;
        }
        return !lighting || shade <= RTX_SHADE_TRACED_MAX * lit ? "" : `-rtx: the lighting rays don't darken the ballast the train hides the sky from (${shade / lit}, at most ${RTX_SHADE_TRACED_MAX})`;
    }

    // -rtx -rtxView 2 -test: the normal guide shown (n * 0.5 + 0.5): the sky at the top keeps the cleared normal
    // (0, 1, 0), and at least 40% of the frame is something else (the hills, the train, the trees).
    function checkRtxGuides(app: App) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const sky = check.rgb(check.width / 2, 2);
        if (Math.abs(((sky >> 16) & 0xFF) - 128) > 8 || ((sky >> 8) & 0xFF) < 247 || Math.abs((sky & 0xFF) - 128) > 8) {
            return `-rtxView 2: the sky isn't the cleared normal guide (${(sky >> 16) & 0xFF}, ${(sky >> 8) & 0xFF}, ${sky & 0xFF})`;
        }
        const total = check.width * check.height;
        return check.share(total - check.countInRange(120, 136, 247, 255, 120, 136, 0, 0, check.width, check.height), total,
            40.0, 100.0, "Normal guide");
    }

    // -rtx -preset bridge -rtxView 3 -test: the river below the viaduct (x, y, width, height at 1280x720) shows the
    // water's own roughness guide (its ripples' slopes: near 0), not the bed's under it (~0.9 with the guides masked)
    const RTX_RIVER_BOX: int[] = [720, 610, 50, 50];
    const RTX_WATER_ROUGHNESS_MAX = 64.0;

    function checkRtxWaterGuides(app: App) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const rough = meanLuminance(check, RTX_RIVER_BOX);
        console.log(`RTX water roughness guide: ${rough} (at most ${RTX_WATER_ROUGHNESS_MAX})`);
        return rough <= RTX_WATER_ROUGHNESS_MAX ? "" : `-rtx: the water writes no guides of its own (roughness ${rough}, at most ${RTX_WATER_ROUGHNESS_MAX})`;
    }

    // -rtx -preset bridge -test: the river reflects its wooded left bank (x, y, width, height at 1280x720), against a
    // stretch further down that reflects the hazy sky. Bank over sky at DLSS-RR's quality 2: 1.05 by rays, 1.12 by the
    // planar mirror, 1.30 with only the sky reflected (the rays' mask 0); RTX_RIVER_BANK_MAX between the last two.
    const RTX_RIVER_BANK_BOX: int[] = [690, 585, 35, 40];
    const RTX_RIVER_SKY_BOX: int[] = [745, 650, 40, 40];
    const RTX_RIVER_BANK_MAX = 1.2;
    // And upstream the viaduct's reflection, a darker band under the far trees (the structures in the rays' scene), over
    // the same sky stretch: 1.30-1.31 by rays (DLSS-RR's qualities 2 and 3, both APIs), 1.35 by the planar mirror, 1.50
    // without the structures (the rays' mask less RTX_MASK_STRUCTURES).
    const RTX_VIADUCT_BOX: int[] = [780, 540, 20, 40];
    const RTX_VIADUCT_MAX = 1.43;

    function checkRtxRiver(app: App, rays: boolean, mirrorPasses: int) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const sky = meanLuminance(check, RTX_RIVER_SKY_BOX);
        const ratio = meanLuminance(check, RTX_RIVER_BANK_BOX) / sky;
        const viaduct = meanLuminance(check, RTX_VIADUCT_BOX) / sky;
        console.log(`RTX river: bank ${ratio} of the sky's (at most ${RTX_RIVER_BANK_MAX}), viaduct ${viaduct} (at most ${RTX_VIADUCT_MAX}), mirror passes ${mirrorPasses}`);
        if (rays && mirrorPasses > 0) {
            return `-rtx: the mirror pass ran ${mirrorPasses} times with the rays reflecting`;
        }
        if (!rays && mirrorPasses == 0) {
            return "-rtxReflections 0: the mirror pass didn't run";
        }
        if (viaduct > RTX_VIADUCT_MAX) {
            return `-rtx: the river doesn't reflect the viaduct (${viaduct}, at most ${RTX_VIADUCT_MAX})`;
        }
        return ratio <= RTX_RIVER_BANK_MAX ? "" : `-rtx: the river doesn't reflect its bank (${ratio}, at most ${RTX_RIVER_BANK_MAX})`;
    }

    // -rtx -rtxSharpCheck -test: the mean |Laplacian| of the luminance over the rows y0..y1 (the panel's corner
    // left out: x < 400 and y < 210 above the split, the same rows below it).
    function edgeEnergy(check: TestCheck, y0: int, y1: int, split: int): number {
        let sum = 0.0;
        let count = 0;
        for (let y = y0 + 1; y < y1 - 1; y++) {
            for (let x = 1; x < check.width - 1; x++) {
                if (x < 400 && y - split < 210) {
                    continue;
                }
                const l = luminanceAt(check, x, y);
                const lap = 4.0 * l - luminanceAt(check, x - 1, y) - luminanceAt(check, x + 1, y) - luminanceAt(check, x, y - 1)
                    - luminanceAt(check, x, y + 1);
                sum += Math.abs(lap);
                count++;
            }
        }
        return count > 0 ? sum / count : 0.0;
    }

    function luminanceAt(check: TestCheck, x: int, y: int): number {
        const c = check.rgb(x, y);
        return 0.2126 * ((c >> 16) & 0xFF) + 0.7152 * ((c >> 8) & 0xFF) + 0.0722 * (c & 0xFF);
    }

    // -rtx -rtxSharpCheck -test: DLSS-RR's output (the top half) keeps at least RTX_SHARP of the edges of the scene
    // it was given (the bottom half: the same top half, drawn without DLSS-RR, single sampled: its aliasing counts as
    // edges no anti-aliasing keeps). Measured on the opening take: 0.628 (dx12), 0.638 (vk); with the jitter DLSS-RR
    // is told flipped in x, y or both 0.53 to 0.58, and with none 0.58 (dx12), 0.59 (vk).
    const RTX_SHARP = 0.60;

    function checkRtxSharp(app: App) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const half: int = Math.floor(check.height / 2);
        const output = edgeEnergy(check, 0, half, 0);
        const scene = edgeEnergy(check, half, half * 2, half);
        console.log(`RTX sharpness: ${output} of ${scene}`);
        return output >= RTX_SHARP * scene ? "" : `-rtx: DLSS-RR's output is blurred (edge energy ${output} against the scene's ${scene})`;
    }

    const WINDOW_TITLE = "Donut Example: The Golden Line";

    // -rtx's settings panel: DLSS-RR's qualities (ImGui.combo's |-separated items), each NGX's value in
    // RTX_QUALITY_VALUES (RtxFrame.quality; DLSS-RR has no ultra quality)
    const RTX_QUALITY_NAMES = "Performance|Balanced|Quality|Ultra Performance|DLAA";
    const RTX_QUALITY_VALUES: int[] = [0, 1, 2, 3, 5];

    // The ride: the original's cruising speed (main.js), 18 m/s, and its top speed; W/S (controls.js's
    // throttle) speed it up or slow it down by 7.5 m/s every second they're held.
    const THROTTLE = 7.5;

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

    // The original's camera: 0.5 m to 14 km.
    const Z_NEAR = 0.5;
    const Z_FAR = 14000.0;


    // --- The program ------------------------------------------------------------------------------

    class GoldenLineArgs extends Args {
        // the hour, the camera and the ride (golden_line_ride.ts)
        ride = new RideOptions();
        // -dayspeed <x>: how fast the day passes (1 by default; 0 holds the hour).
        daySpeed = 1.0;
        // -hud: the HUD in a -test still too, all of it at once (the keys shown; the frame then goes unchecked);
        // -nohud: no HUD at all.
        hud = false;
        noHud = false;
        // -noshadows: no sun shadow cascades (the baked hill shadows stay).
        noShadows = false;
        // -nosound: no sound (a -test never has any).
        noSound = false;
        // -silentSound: the sound is made but played on no output, and what was late of it is logged at the end.
        silentSound = false;
        // -msaa <1|2|4|8>: the scene's samples per pixel (4, the original's pass, by default; fewer where the
        // device can't): the cut-out leaves, grass and reeds, the ivy and the wires by alpha to coverage.
        msaa: int = 4;
        // -dlss5: DLSS 5 (DLSS 3D-Guided Neural Rendering) over the tone-mapped image (golden_line_dlss5.ts; not the
        // original's). Throws where the build or the GPU can't run it.
        dlss5 = false;
        // -rtx: the RTX showcase (golden_line_rtx.ts; not the original's): the sun's shadows ray traced from a TLAS of
        // the terrain and the train. Throws where ray tracing can't run. -rtxShadows <0|1>: the ray-traced shadows
        // (on by default; off: the cascades, as without -rtx).
        rtx = false;
        // -rtxPortable: -rtx's portable path (docs/superpowers/specs/2026-12-09-golden-line-rtx-amd-design.md): no
        // NVIDIA clusters or DLSS (the terrain as triangle BLASes, no grass in the TLAS, AMD FSR upscaling). -rtx takes it
        // by itself on a GPU that isn't NVIDIA's; -rtxPortable (which implies -rtx) forces it. Not with -dlss5.
        rtxPortable = false;
        rtxPortableForced = false;
        // -rtxReflections <0|1> (-rtx): the water's and the train's reflections by rays (on by default; off: the planar
        // mirror and the raster's environment terms). -rtxReflectionsAt <frame> <0|1> (-test): turned so at that frame.
        // Without -rtx either throws.
        rtxReflections = true;
        rtxReflectionsGiven = false;
        rtxReflectionsAt: int = -1;
        rtxReflectionsAtValue = false;
        // -rtxLighting <0|1> (-rtx): the ground's, the structures', the train's paint's and the trees' ambient light by
        // rays (sky visibility, one bounce; on by default; off: the raster's ambient). -rtxLightingAt <frame> <0|1>
        // (-test): turned so at that frame. Without -rtx either throws.
        rtxLighting = true;
        rtxLightingGiven = false;
        rtxLightingAt: int = -1;
        rtxLightingAtValue = false;
        rtxShadows = true;
        // -rtxView <0..6>: the frame (0), or a DLSS-RR guide shown in its place: the albedo (1), the normal (2), the
        // roughness (3); or the lighting rays' sky visibility (4, grey: written in the albedo guide's place); or, on the
        // portable path, the sun's shadow the composite used (5: SIGMA's, or with -rtxSigma 0 the rays' raw visibility),
        // or the lighting and reflection rays' light it put back (6: ReBLUR's, or with -rtxReblur 0 the raw light), or
        // ReBLUR's history length (7: the shorter of the diffuse and specular, 30 frames white)
        rtxView: int = 0;
        // -rtxQuality <0..5>: DLSS-RR's quality (NGX's: 0 performance, 1 balanced, 2 quality, 3 ultra performance,
        // 4 ultra quality, 5 DLAA), the scene's render size
        rtxQuality: int = 2;
        // -rtxSharpCheck (-test): DLSS-RR at DLAA, the frame's top half shown over the scene it was given (the
        // bottom half), whose edges it must keep (golden_line.rtx_sharp)
        rtxSharpCheck = false;
        // -rtxQualityAt <frame> <quality> (-test): DLSS-RR's quality changed at that frame (golden_line.rtx_quality_switch)
        rtxQualityAt: int = -1;
        rtxQualityAtValue: int = 0;
        // -rtxTreeCap <n> (-test): the trees may take only n instances of the TLAS (golden_line.rtx_tree_overflow)
        rtxTreeCap: int = RTX_TREE_CAP;
        // -rtxTreeBand <n>: the far trees' band (past 960 m) may take n instances (0 .. RTX_TREE_BAND_CAP; 0: none)
        rtxTreeBand: int = RTX_TREE_BAND_CAP;
        // -rtxNoOmm (-rtx's portable path, -test): no opacity micromaps even where the GPU has them (the leaves alpha-tested
        // by the rays, as where it hasn't)
        rtxNoOmm = false;
        // The Performance plan's levers (docs/superpowers/specs/2026-12-09-golden-line-rtx-amd-design.md), each at the
        // default the image was made with: -rtxLightReach <m> the lighting rays' reach (any -rtx); -rtxReflectRoughness
        // <0..1> the roughest paint the reflection rays reflect from (any -rtx); -rtxReblurFrames <5..63> ReBLUR's
        // history and -rtxNrdPrepass <0|1> its pre-pass blur (the portable path with ReBLUR)
        rtxLightReach = RTX_LIGHT_REACH;
        rtxReflectRoughness = RTX_REFLECT_MAX_ROUGHNESS;
        rtxReblurFrames: int = REBLUR_FRAMES;
        rtxNrdPrepass: int = 1;
        rtxLightReachGiven = false;
        rtxReflectRoughnessGiven = false;
        // -rtxFsr <3|4> (-rtx's portable path): that FSR upscaler (the newest of it the FSR SDK offers here); throws
        // where it hasn't one. By default the newest, falling back to FSR 3 where it can't run (FSR 4 is AMD's only).
        rtxFsr: int = 0;
        // -rtxSigma 0 (-rtx's portable path): the composite puts the sun's direct light back times the rays' raw
        // visibility, not SIGMA's denoised shadow (the frame of stage 1, which had no denoiser)
        rtxSigma: int = 1;
        // -rtxReblur 0 (-rtx's portable path): the composite puts the lighting and reflection rays' raw light back, not
        // ReBLUR's denoised light
        rtxReblur: int = 1;
        // -rtxGrassRadius <m>: the grass, wheat and reeds within it are in the TLAS (0 .. RTX_GRASS_MAX_RADIUS; 0: none)
        rtxGrassRadius = RTX_GRASS_RADIUS;
        // -rtxGrassCap <n> (-test): the ray-traced grass may take only n clumps (golden_line.rtx_grass_overflow)
        rtxGrassCap: int = RTX_GRASS_CAP;
        // -profile: the GPU's milliseconds per frame (and with -rtx its scene build's parts), logged every 120 frames
        profile = false;
        // -windowSize <width> <height>: the window's (1280 x 720 by default)
        windowWidth: int = 1280;
        windowHeight: int = 720;

        protected parseOptions() {
            for (let i = 1; i < this.argc; i++) {
                const arg = this[i];
                const values: string[] = [];
                for (let k = 1; k <= 3 && i + k < this.argc; k++) {
                    values.push(this[i + k]);
                }
                const used = this.ride.rideOption(arg, values);
                if (used >= 0) {
                    i += used;
                } else if (arg == "-dayspeed" && i + 1 < this.argc) {
                    this.daySpeed = parseFloat(this[i + 1]);
                    i++;
                } else if (arg == "-noshadows") {
                    this.noShadows = true;
                } else if (arg == "-silentSound") {
                    this.silentSound = true;
                } else if (arg == "-nosound") {
                    this.noSound = true;
                } else if (arg == "-hud") {
                    this.hud = true;
                } else if (arg == "-nohud") {
                    this.noHud = true;
                } else if (arg == "-msaa" && i + 1 < this.argc) {
                    this.msaa = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-dlss5") {
                    this.dlss5 = true;
                } else if (arg == "-rtx") {
                    this.rtx = true;
                } else if (arg == "-rtxPortable") {
                    this.rtx = true;
                    this.rtxPortable = true;
                    this.rtxPortableForced = true;
                } else if (arg == "-rtxReflections" && i + 1 < this.argc) {
                    this.rtxReflections = parseInt(this[i + 1]) != 0;
                    this.rtxReflectionsGiven = true;
                    i++;
                } else if (arg == "-rtxReflectionsAt" && i + 2 < this.argc) {
                    this.rtxReflectionsAt = parseInt(this[i + 1]);
                    this.rtxReflectionsAtValue = parseInt(this[i + 2]) != 0;
                    this.rtxReflectionsGiven = true;
                    i += 2;
                } else if (arg == "-rtxLighting" && i + 1 < this.argc) {
                    this.rtxLighting = parseInt(this[i + 1]) != 0;
                    this.rtxLightingGiven = true;
                    i++;
                } else if (arg == "-rtxLightingAt" && i + 2 < this.argc) {
                    this.rtxLightingAt = parseInt(this[i + 1]);
                    this.rtxLightingAtValue = parseInt(this[i + 2]) != 0;
                    this.rtxLightingGiven = true;
                    i += 2;
                } else if (arg == "-rtxShadows" && i + 1 < this.argc) {
                    this.rtxShadows = parseInt(this[i + 1]) != 0;
                    i++;
                } else if (arg == "-rtxView" && i + 1 < this.argc) {
                    this.rtxView = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-rtxQuality" && i + 1 < this.argc) {
                    this.rtxQuality = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-rtxQualityAt" && i + 2 < this.argc) {
                    this.rtxQualityAt = parseInt(this[i + 1]);
                    this.rtxQualityAtValue = parseInt(this[i + 2]);
                    i += 2;
                } else if (arg == "-rtxTreeCap" && i + 1 < this.argc) {
                    this.rtxTreeCap = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-rtxReblur" && i + 1 < this.argc) {
                    this.rtxReblur = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-rtxSigma" && i + 1 < this.argc) {
                    this.rtxSigma = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-rtxFsr" && i + 1 < this.argc) {
                    this.rtxFsr = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-rtxLightReach" && i + 1 < this.argc) {
                    this.rtxLightReach = parseFloat(this[i + 1]);
                    this.rtxLightReachGiven = true;
                    i++;
                } else if (arg == "-rtxReflectRoughness" && i + 1 < this.argc) {
                    this.rtxReflectRoughness = parseFloat(this[i + 1]);
                    this.rtxReflectRoughnessGiven = true;
                    i++;
                } else if (arg == "-rtxReblurFrames" && i + 1 < this.argc) {
                    this.rtxReblurFrames = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-rtxNrdPrepass" && i + 1 < this.argc) {
                    this.rtxNrdPrepass = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-rtxNoOmm") {
                    this.rtxNoOmm = true;
                } else if (arg == "-rtxTreeBand" && i + 1 < this.argc) {
                    this.rtxTreeBand = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-rtxGrassRadius" && i + 1 < this.argc) {
                    this.rtxGrassRadius = Math.min(Math.max(parseFloat(this[i + 1]), 0.0), RTX_GRASS_MAX_RADIUS);
                    i++;
                } else if (arg == "-rtxGrassCap" && i + 1 < this.argc) {
                    this.rtxGrassCap = parseInt(this[i + 1]);
                    i++;
                } else if (arg == "-profile") {
                    this.profile = true;
                } else if (arg == "-windowSize" && i + 2 < this.argc) {
                    this.windowWidth = Math.max(64, parseInt(this[i + 1]));
                    this.windowHeight = Math.max(64, parseInt(this[i + 2]));
                    i += 2;
                } else if (arg == "-rtxSharpCheck") {
                    this.rtxSharpCheck = true;
                }
            }
            this.ride.finish();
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
    class GroundAndSkyPass extends RideCore {
        private app: App;
        private args: GoldenLineArgs;
        tod: TimeOfDay;
        private time = 0.0;
        private cloudShiftX = 0.0;
        private cloudShiftY = 0.0;

        private terrainVS: ShaderHandle;
        private terrainPS: ShaderHandle;
        // (-rtx: the mirror's, litMirrorShader; else terrainPS)
        private terrainMirrorPS: ShaderHandle;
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
        // multisampled (-msaa): the scene drawn into hdrMS, resolved into hdr for the bloom and the tone map
        private samples: int = 1;
        private hdrMS: TextureHandle | null = null;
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
        // (the ground and the sky into the single-sampled mirror when the scene is multisampled)
        private terrainMirrorPipeline: GraphicsPipelineHandle | null = null;
        private skyMirrorPipeline: GraphicsPipelineHandle | null = null;
        private tonemapPipeline: GraphicsPipelineHandle | null = null;

        private chunks: ChunkMesh[] = [];
        // the chunk being built a piece a frame (streamChunks)
        private chunkJob: ChunkJob | null = null;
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
        private birds: Birds;
        private structures: StructuresRenderer;
        private shadows: SunShadows;
        // The water's mirror image (half the frame's size, single sampled as three's reflector) and the globals it
        // is drawn with.
        private mirror: TextureHandle | null = null;
        private mirrorDepth: TextureHandle | null = null;
        private mirrorFramebuffer: FramebufferHandle | null = null;
        private mirrorConstants: f32[] = [];
        private lastDt = 0.0;
        // the throttle held: 1 W, -1 S
        private throttleUp = false;
        private throttleDown = false;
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
        private constants: f32[] = [];
        // -dlss5: DLSS 5 over the tone-mapped image (null without it, or where it isn't to be had)
        dlss5: Dlss5 | null = null;
        // -rtx: DLSS Ray Reconstruction's frame (golden_line_rtxframe.ts), its depth and motion guides, and the view's
        // matrices it takes (this frame's worldToClip unjittered, by rows; worldToView and viewToClip as Donut's
        // row-vector matrices), the frames jittered so far
        rtxRR: RtxFrame | null = null;
        private rtxGuides: SceneGuides | null = null;
        private rtxUnjittered: f32[] = [];
        private rtxWorldToView: f32[] = [];
        private rtxViewToClip: f32[] = [];
        private rtxJitterFrame: int = 0;
        // this frame's jitter in ndc (the sky's rays, G_CLOUD_SHIFT's zw)
        private rtxJitterNdcX = 0.0;
        private rtxJitterNdcY = 0.0;
        // (the constants the steam, the birds and the motes see over DLSS-RR's output: unjittered, its size)
        private rtxDisplayConstants: f32[] = [];
        // -rtxSharpCheck: the frames drawn split (DLSS-RR's output over the scene it was given)
        rtxSplitFrames: int = 0;
        // -rtxView: a DLSS-RR guide shown in the frame's place
        private rtxViewVS: ShaderHandle | null = null;
        private rtxViewPS: ShaderHandle | null = null;
        private rtxViewLayout: BindingLayoutHandle | null = null;
        private rtxViewSet: BindingSet = new BindingSet(null);
        private rtxViewPipeline: GraphicsPipelineHandle | null = null;
        private rtxViewPush: f32[] = [<f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0];
        // -rtx: the ray-tracing scene (null without it), and whether the sun's shadows are ray traced from it (the
        // terrain and the train then cast by rays, not into the cascades; -rtxShadows, the settings panel)
        rtx: RtxScene | null = null;
        // -profile's timer queries (golden_line_profile.ts)
        private profile: GpuProfile | null = null;
        rtxShadows = false;
        // -rtx: whether the water and the train reflect by rays (-rtxReflections, the settings panel; off: the planar
        // mirror), and the mirror passes drawn (-test's check: none while the rays reflect)
        rtxReflections = false;
        // -rtx: whether the ambient light comes from rays (-rtxLighting, the settings panel; off: the raster's)
        rtxLighting = false;
        mirrorPasses: int = 0;
        // the frames drawn with -rtx (the sun disc's jitter seed)
        private rtxFrame: int = 0;
        private pushConstants: f32[] = [0.0, 0.0, 0.0, 0.0];

        constructor(app: App, args: GoldenLineArgs) {
            super(args.ride);
            this.app = app;
            this.args = args;
            if (args.ride.clock >= 0.0) {
                this.time = args.ride.clock;
            }
            this.tod = new TimeOfDay(args.ride.time);
            this.tod.speed = args.daySpeed;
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
            this.sound = new Sound(!args.test && !args.noSound, args.silentSound);
            this.birds = new Birds(app, this.world);
            this.structures = new StructuresRenderer(app, this.world);
            this.shadows = new SunShadows(app);
            // (before the ride begins: a composed take's lead-in fills the constants, composeStep)
            for (let i = 0; i < G_FLOATS; i++) {
                this.constants.push(<f32>0.0);
                this.mirrorConstants.push(<f32>0.0);
                this.rtxDisplayConstants.push(<f32>0.0);
            }
            for (let i = 0; i < 16; i++) {
                this.rtxUnjittered.push(<f32>0.0);
                this.rtxWorldToView.push(<f32>0.0);
                this.rtxViewToClip.push(<f32>0.0);
            }
            this.beginRide();
        }

        init() {
            const app = this.app;
            if (this.args.profile) {
                this.profile = new GpuProfile(app);
            }
            // (-rtx throws where ray tracing can't run, before anything of it is made)
            if (!this.args.rtx && this.args.rtxReflectionsGiven) {
                throw new Error("-rtxReflections needs -rtx");
            }
            if (!this.args.rtx && this.args.rtxLightingGiven) {
                throw new Error("-rtxLighting needs -rtx");
            }
            if (!this.args.rtx && this.args.rtxLightReachGiven) {
                throw new Error("-rtxLightReach needs -rtx");
            }
            if (!this.args.rtx && this.args.rtxReflectRoughnessGiven) {
                throw new Error("-rtxReflectRoughness needs -rtx");
            }
            if (this.args.rtx) {
                // (they check the scene DLSS-RR gives, which DLSS 5 would change)
                if (this.args.dlss5 && (this.args.rtxView != 0 || this.args.rtxSharpCheck)) {
                    throw new Error("-dlss5 can't be combined with -rtxView or -rtxSharpCheck (they check the scene before DLSS 5)");
                }
                // (the portable path: the lit shaders split the sun's direct light from the rest, for the composite)
                setRtxSplit(this.args.rtxPortable);
                const rtx = new RtxScene(app, this.args.api == GraphicsAPI.VULKAN, !this.args.rtxPortable);
                rtx.init();
                this.rtx = rtx;
                // (the structures placed alone go into the reflection rays' scene as they stream)
                this.structures.rtxScene = new RtxStructures(app);
                this.rtxShadows = this.args.rtxShadows;
                this.rtxReflections = this.args.rtxReflections;
                this.rtxLighting = this.args.rtxLighting;
                // (DLSS-RR denoises, anti-aliases and upscales the RTX scene; on the portable path AMD FSR upscales it:
                // throws where it can't run)
                const rr = new RtxFrame(app);
                // (-rtxSharpCheck: at DLAA, the scene the output's size)
                rr.quality = this.args.rtxSharpCheck ? 5 : this.args.rtxQuality;
                rr.fsr = this.args.rtxPortable;
                rr.sigma = this.args.rtxSigma != 0;
                rr.reblur = this.args.rtxReblur != 0;
                rr.indirectView = this.args.rtxView == 6 || this.args.rtxView == 7;
                rr.historyView = this.args.rtxView == 7;
                rr.reblurFrames = this.args.rtxReblurFrames;
                rr.reblurPrepass = this.args.rtxNrdPrepass != 0;
                rr.vulkan = this.args.api == GraphicsAPI.VULKAN;
                rr.fsrVersion = this.args.rtxFsr;
                rr.init();
                this.rtxRR = rr;
                const guides = new SceneGuides(app, "golden_line_dlss5.hlsl");
                guides.viewZMotion = rr.fsr;
                guides.init(false);
                this.rtxGuides = guides;
                if (this.args.rtxView != 0) {
                    this.rtxViewVS = app.createShaderWithDefine("golden_line_rtxframe.hlsl", "view_vs", ShaderType.Vertex, "RTX_VIEW", "1");
                    this.rtxViewPS = app.createShaderWithDefine("golden_line_rtxframe.hlsl", "view_ps", ShaderType.Pixel, "RTX_VIEW", "1");
                    const viewDesc = BindingLayoutDesc.create();
                    viewDesc.layoutPushConstants(1, 16);
                    viewDesc.layoutTextureSRV(0);
                    this.rtxViewLayout = app.createBindingLayout(viewDesc, ShaderType.All);
                }
            }
            this.terrainVS = app.createShader("golden_line.hlsl", "terrain_vs", ShaderType.Vertex);
            this.terrainPS = litPixelShader(app, "golden_line.hlsl", "terrain_ps", this.args.rtx);
            // (-rtx: the mirror's own, without the guides)
            this.terrainMirrorPS = this.args.rtx ? litMirrorShader(app, "golden_line.hlsl", "terrain_ps") : this.terrainPS;
            this.skyVS = app.createShader("golden_line.hlsl", "sky_vs", ShaderType.Vertex);
            this.skyPS = app.createShader("golden_line.hlsl", "sky_ps", ShaderType.Pixel);
            // (-rtx: DLSS-RR's output sampled across the frame, the scene drawn smaller; -rtxSharpCheck: split)
            const sharpCheck = this.args.rtx && this.args.rtxSharpCheck;
            this.tonemapVS = app.createShader("golden_line.hlsl", this.args.rtx && !sharpCheck ? "tonemap_scaled_vs" : "tonemap_vs",
                ShaderType.Vertex);
            this.tonemapPS = sharpCheck ? app.createShaderWithDefine("golden_line.hlsl", "tonemap_split_ps", ShaderType.Pixel, "RTX_SPLIT", "1")
                : app.createShader("golden_line.hlsl", this.args.rtx ? "tonemap_scaled_ps" : "tonemap_ps", ShaderType.Pixel);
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

            // The scene's samples: the most the device can draw both formats with, up to -msaa.
            const supported = app.getSupportedSampleCounts(Format.RGBA16_FLOAT, Format.D32);
            let samples: int = 1;
            // (-rtx: none; DLSS-RR anti-aliases)
            while (!this.args.rtx && samples * 2 <= this.args.msaa && (supported & (samples * 2)) != 0) {
                samples = samples * 2;
            }
            this.samples = samples;
            this.trees.multisampled = samples > 1;
            // (-rtx: the lit pixel shaders that cast the sun's shadow rays)
            this.trees.rtx = this.args.rtx;
            this.trees.rtxTreeCap = this.args.rtxTreeCap;
            this.trees.rtxTreeBand = this.args.rtxTreeBand;
            // (the portable path: micromaps where the GPU has them, else the leaves alpha-tested by the rays)
            this.trees.rtxMicromaps = !this.args.rtxPortable
                || (!this.args.rtxNoOmm && app.isFeatureSupported(Feature.RayTracingOpacityMicromap));
            this.grass.rtxCasters = !this.args.rtxPortable;
            this.grass.rtx = this.args.rtx;
            this.grass.rtxVulkan = this.args.api == GraphicsAPI.VULKAN;
            this.grass.rtxGrassRadius = this.args.rtxGrassRadius;
            this.grass.rtxGrassCap = this.args.rtxGrassCap;
            this.structures.rtx = this.args.rtx;
            this.train.rtx = this.args.rtx;
            this.water.rtx = this.args.rtx;
            this.grass.multisampled = samples > 1;
            this.structures.multisampled = samples > 1;
            this.steam.multisampled = samples > 1;
            // (-dlss5 throws where DLSS 5 can't run; under -rtx made from DLSS-RR's NGX instance)
            if (this.args.dlss5) {
                const dlss5 = new Dlss5(app);
                dlss5.init(samples > 1, this.rtxRR);
                this.dlss5 = dlss5;
            }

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
            // (-dlss5, -rtx: the train's own motion in its guides)
            if (this.dlss5 || this.rtxRR) {
                this.train.initMotion("golden_line_dlss5.hlsl");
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
            // the sun's shadow cascades, read by every lit pipeline (-rtx: the rays' TLAS and hit records too: the train's
            // made now)
            const rtxScene = this.rtx;
            if (rtxScene) {
                const cl = app.createCommandList();
                cl.open();
                rtxScene.initHits(this.train, cl);
                cl.close();
                app.executeCommandList(cl);
                app.waitForIdle();
                app.releaseResource(cl.handle);
            }
            const rtxStructures = this.structures.rtxScene;
            this.shadows.init(rtxScene ? rtxScene.topLevelAS() : null, this.trees.rtxTrees, this.grass.rtxGrass,
                rtxScene ? rtxScene.terrainHitBuffer() : null, rtxScene ? rtxScene.trainHitBuffer() : null,
                rtxStructures ? rtxStructures.hitBuffer() : null, !this.args.rtxPortable);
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
            if (this.args.rtx && this.args.rtxSharpCheck) {
                tonemapLayoutDesc.layoutTextureSRV(2);
            }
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
            const elapsedSeconds = this.ride.clock >= 0.0 ? 0.0 : elapsed;
            this.time += elapsedSeconds;
            this.lastDt = elapsedSeconds;
            // (-profile: the wall clock's frame, as it passed)
            const profile = this.profile;
            if (profile) {
                profile.wall(elapsed);
            }
            this.tod.update(elapsedSeconds);
            // the throttle (main.js's step)
            const throttle = (this.throttleUp ? 1.0 : 0.0) - (this.throttleDown ? 1.0 : 0.0);
            if (throttle != 0.0) {
                this.setSpeed(this.trainSpeed + throttle * THROTTLE * elapsedSeconds);
            }
            // (cameraman.update before the train moves on, as main.js's step; a train held still by -trainz
            // holds its shot too)
            if (this.riding && this.ride.trainZ < 0.0) {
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
                this.terrainMirrorPipeline, this.skyMirrorPipeline,
                this.hdrFramebuffer, this.ldrFramebuffer, this.hdr, this.hdrMS, this.depth, this.ldr, this.mirrorFramebuffer,
                this.mirror, this.mirrorDepth]);
            this.terrainMirrorPipeline = null;
            this.skyMirrorPipeline = null;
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
            const dlss5 = this.dlss5;
            if (dlss5) {
                dlss5.releaseTargets(this.train);
            }
            const rr = this.rtxRR;
            const rtxGuides = this.rtxGuides;
            if (rr && rtxGuides) {
                rr.releaseTargets();
                rtxGuides.releaseTargets(this.train);
                this.app.releaseBindingSets([this.rtxViewSet]);
                this.app.releaseResources([this.rtxViewPipeline]);
                this.rtxViewPipeline = null;
                this.rtxViewSet = new BindingSet(null);
            }
            this.terrainPipeline = null;
            this.terrainShadowPipeline = null;
            this.skyPipeline = null;
            this.tonemapPipeline = null;
            this.hdrFramebuffer = null;
            this.ldrFramebuffer = null;
            this.hdr = null;
            this.hdrMS = null;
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
            const samples = this.samples;
            // (-rtx: the scene drawn at DLSS-RR's render size, its output the frame's)
            const rr = this.rtxRR;
            if (rr) {
                rr.createTargets(this.constantBuffer, width, height);
            }
            const sceneWidth = rr ? rr.renderWidth : width;
            const sceneHeight = rr ? rr.renderHeight : height;
            const hdr = app.createRenderTargetTexture(sceneWidth, sceneHeight, Format.RGBA16_FLOAT, "HDR");
            // Reversed depth: cleared to 0, the far plane.
            const depth = samples > 1 ? app.createMultisampledTexture(width, height, Format.D32, samples, 0.0, "Depth")
                : app.createDepthTexture(sceneWidth, sceneHeight, Format.D32, 0.0, "Depth");
            const ldr = app.createRenderTargetTexture(width, height, Format.SRGBA8_UNORM, "LDR");
            let scene = hdr;
            if (samples > 1) {
                const hdrMS = app.createMultisampledTexture(width, height, Format.RGBA16_FLOAT, samples, 0.0, "HDRScene");
                this.hdrMS = hdrMS;
                scene = hdrMS;
            }
            // (-rtx: with DLSS-RR's guide targets, the albedo and the normal, which the lit materials write)
            const guideTargets = rr ? rr.guideTargets() : [];
            // (the portable path: and the rays' signals and their distances, which the composite reads)
            const hdrFramebuffer = rr ? (guideTargets.length == 6
                ? app.createFramebufferWithSevenTargets(scene, guideTargets[0], guideTargets[1], guideTargets[2], guideTargets[3],
                    guideTargets[4], guideTargets[5], depth)
                : app.createFramebufferWithThreeTargets(scene, guideTargets[0], guideTargets[1], depth))
                : app.createFramebuffer(scene, depth);
            const ldrFramebuffer = app.createFramebuffer(ldr, null);
            this.hdr = hdr;
            this.depth = depth;
            this.ldr = ldr;
            this.hdrFramebuffer = hdrFramebuffer;
            this.ldrFramebuffer = ldrFramebuffer;
            // (DLSS 5 at the output's size: under -rtx, its guides from the scene's depth brought up to it, DLSS-RR's
            // output's, which the steam and the birds test against too)
            const dlss5 = this.dlss5;
            if (dlss5) {
                dlss5.createTargets(this.constantBuffer, rr ? rr.displayDepth() : depth, width, height, this.train);
            }
            const rtxGuides = this.rtxGuides;
            if (rtxGuides) {
                rtxGuides.createTargets(this.constantBuffer, depth, sceneWidth, sceneHeight, this.train);
            }

            // The water's mirror: half the scene's size (three's reflector, resolutionScale 0.5), single sampled.
            const mirrorWidth: int = Math.max(1, sceneWidth >> 1);
            const mirrorHeight: int = Math.max(1, sceneHeight >> 1);
            const mirror = app.createRenderTargetTexture(mirrorWidth, mirrorHeight, Format.RGBA16_FLOAT, "WaterMirror");
            const mirrorDepth = app.createDepthTexture(mirrorWidth, mirrorHeight, Format.D32, 0.0, "WaterMirrorDepth");
            this.mirror = mirror;
            this.mirrorDepth = mirrorDepth;
            const mirrorFramebuffer = app.createFramebuffer(mirror, mirrorDepth);
            this.mirrorFramebuffer = mirrorFramebuffer;

            this.terrainPipeline = this.createTerrainPipeline(hdrFramebuffer, this.terrainPS);
            // (the mirror's own pair when the scene is multisampled, or has the guide targets too, -rtx)
            const mirrorSeparate = samples > 1 || this.rtxRR != null;
            if (mirrorSeparate) {
                this.terrainMirrorPipeline = this.createTerrainPipeline(mirrorFramebuffer, this.terrainMirrorPS);
            }
            const terrainShadowDesc = GraphicsPipelineDesc.create(this.terrainVS, null);
            terrainShadowDesc.setInputLayout(this.inputLayout);
            terrainShadowDesc.addBindingLayout(this.drawLayout);
            terrainShadowDesc.setDepthState(1, 1, ComparisonFunc.Less);
            terrainShadowDesc.setRasterState(CullMode.Front, FillMode.Solid, 1);
            this.terrainShadowPipeline = app.createGraphicsPipelineFromDesc(terrainShadowDesc, this.shadows.framebuffers[0]);
            this.trees.createPipelines(hdrFramebuffer, mirrorFramebuffer);
            this.grass.createPipelines(hdrFramebuffer);
            this.train.createPipelines(hdrFramebuffer, mirrorFramebuffer, mirrorSeparate);
            this.structures.createPipelines(hdrFramebuffer, mirrorFramebuffer);
            this.structures.createShadowPipelines(this.shadows.framebuffers[0]);
            this.trees.createShadowPipelines(this.shadows.framebuffers[0]);
            this.train.createShadowPipelines(this.shadows.framebuffers[0]);
            this.water.createPipelines(hdrFramebuffer, mirror, this.shadows.layout as BindingLayoutHandle);
            // (-rtx: over DLSS-RR's output, against the scene's depth at its size)
            if (rr) {
                this.steam.createPipelines(rr.output(), rr.displayDepth());
                this.birds.createPipelines(rr.displayFramebuffer());
                this.motes.createPipelines(rr.displayFramebuffer());
            } else {
                this.steam.createPipelines(scene, depth);
                this.birds.createPipelines(hdrFramebuffer);
                this.motes.createPipelines(hdrFramebuffer);
            }
            // (-rtx: the bloom and the tone map read DLSS-RR's output)
            const image = rr ? rr.output() : hdr;
            this.bloom.createTargets(image, width, height);
            this.hud.createPipelines(ldr);

            // The sky after the ground, only where nothing was drawn.
            this.skyPipeline = this.createSkyPipeline(hdrFramebuffer);
            if (mirrorSeparate) {
                this.skyMirrorPipeline = this.createSkyPipeline(mirrorFramebuffer);
            }

            const tonemapDesc = GraphicsPipelineDesc.create(this.tonemapVS, this.tonemapPS);
            tonemapDesc.addBindingLayout(this.tonemapLayout);
            tonemapDesc.setDepthState(0, 0, ComparisonFunc.Always);
            tonemapDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
            this.tonemapPipeline = app.createGraphicsPipelineFromDesc(tonemapDesc, ldrFramebuffer);

            const setDesc = BindingSetDesc.create();
            setDesc.bindEntireConstantBuffer(0, this.constantBuffer);
            setDesc.bindTextureSRV(0, image);
            setDesc.bindTextureSRV(1, this.bloom.glow());
            setDesc.bindSampler(1, this.glowSampler);
            // (-rtxSharpCheck: the scene DLSS-RR was given, under its output)
            if (rr && this.args.rtxSharpCheck) {
                setDesc.bindTextureSRV(2, hdr);
            }
            this.tonemapSet = app.createBindingSetForLayout(setDesc, this.tonemapLayout);
            // -rtxView: the guide shown instead
            if (rr && this.rtxViewLayout) {
                const viewDesc = GraphicsPipelineDesc.create(this.rtxViewVS, this.rtxViewPS);
                viewDesc.addBindingLayout(this.rtxViewLayout);
                viewDesc.setDepthState(0, 0, ComparisonFunc.Always);
                viewDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
                this.rtxViewPipeline = app.createGraphicsPipelineFromDesc(viewDesc, ldrFramebuffer);
                const viewSet = BindingSetDesc.create();
                viewSet.bindPushConstants(1, 16);
                // (5: the portable path's composite, the shadow in its alpha)
                viewSet.bindTextureSRV(0, this.args.rtxView >= 5 ? rr.compositeTexture()
                    : guideTargets[this.args.rtxView == 1 || this.args.rtxView == 4 ? 0 : 1]);
                this.rtxViewSet = app.createBindingSetForLayout(viewSet, this.rtxViewLayout);
            }
        }

        // The ground's pipeline for a framebuffer (a description is used up by the pipeline made from it).
        private createTerrainPipeline(framebuffer: FramebufferHandle, ps: ShaderHandle): GraphicsPipelineHandle | null {
            const desc = GraphicsPipelineDesc.create(this.terrainVS, ps);
            desc.setInputLayout(this.inputLayout);
            desc.addBindingLayout(this.drawLayout);
            desc.addBindingLayout(this.shadows.layout);
            desc.setDepthState(1, 1, ComparisonFunc.Greater);
            desc.setRasterState(CullMode.None, FillMode.Solid, 0);
            return this.app.createGraphicsPipelineFromDesc(desc, framebuffer);
        }

        // The sky after the ground, only where nothing was drawn.
        private createSkyPipeline(framebuffer: FramebufferHandle): GraphicsPipelineHandle | null {
            const desc = GraphicsPipelineDesc.create(this.skyVS, this.skyPS);
            desc.addBindingLayout(this.drawLayout);
            desc.addBindingLayout(this.shadows.layout);
            desc.setDepthState(1, 0, ComparisonFunc.GreaterOrEqual);
            desc.setRasterState(CullMode.None, FillMode.Solid, 0);
            maskGuides(desc, this.rtxRR != null);
            return this.app.createGraphicsPipelineFromDesc(desc, framebuffer);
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

        // Keeps the chunks about the camera on the GPU, and about elsewhereZ (NaN: none; the place the director
        // is about to send the train to, streamer.js's second focus): those within [cameraZ - nowBehind,
        // cameraZ + nowAhead] at once (all of them at the start and for a test still; after a jump what the
        // director waited for), the rest a piece at a time until `deadline` (Date.now()'s), nearest first, those
        // about the camera before those about elsewhereZ.
        streamChunks(commandList: CommandList, cameraZ: number, elsewhereZ: number, nowBehind: number, nowAhead: number,
            deadline: number) {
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
                    const rtx = this.rtx;
                    if (rtx) {
                        rtx.removeChunk(index);
                    }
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
                    this.buildChunk(commandList, best);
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
                        this.commitChunk(commandList, job);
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

        /** -profile's ride summary (golden_line_profile.ts), or "" without -profile. */
        profileRideLine(): string {
            const profile = this.profile;
            return profile ? profile.rideLine() : "";
        }

        /** The frames DLSS-RR's guides drew the train's own motion (-rtx -dlss5's check), or -1 without -rtx. */
        rtxTrainMotionDraws(): int {
            const guides = this.rtxGuides;
            return guides ? guides.trainMotionDraws : -1;
        }

        /** The terrain chunks streamed in (-rtx's -test check). */
        chunkCount(): int {
            return this.chunks.length;
        }

        /**
         * -rtx -test: DLSS-RR ran every frame; below DLAA the scene was drawn smaller than the output; the quality
         * -rtxQualityAt asked for (at >= 0) holds. Empty if so.
         */
        /** The trees' caster batches in the last frame's cascades (-test's checks). */
        treeCasterBatches(): int {
            return this.trees.casterBatches;
        }

        /** -rtx -test: the trees in reach are in the TLAS, every one of them (their counters read back). */
        /** -rtx: the terrain's cluster BLASes (-test's checks; RtxScene.terrainFailure). */
        rtxTerrainFailure(): string {
            const rtx = this.rtx;
            if (!rtx) {
                return "-rtx: no ray-tracing scene";
            }
            return rtx.terrainFailure(this.cameraEye[2]);
        }

        /**
         * -rtx -test: the grass near the camera is in the TLAS (its counts read back): every clump within the radius fit;
         * some are there on the default opening with the rays on (rays false: none).
         */
        rtxGrassFailure(expectGrass: boolean): string {
            if (this.args.rtxPortable) {
                console.log("RTX: grass not in the TLAS (portable path)");
                return "";
            }
            const grass = this.grass.rtxGrass;
            if (!grass) {
                return "-rtx: the grass isn't in the ray-tracing scene";
            }
            grass.readCounts();
            console.log(`RTX: grass ${grass.clumps} clumps, ${grass.clusters} clusters in ${grass.tiles} tiles (${grass.vertexCount} vertices, ${grass.templateClusters()} template clusters), ${grass.overflow} over the room`);
            if (grass.overflow > 0) {
                return `-rtx: ${grass.overflow} grass clumps didn't fit the cluster room (${grass.cap} clumps)`;
            }
            const rays = this.rtxShadows && !this.args.noShadows;
            if (!rays && grass.clumps > 0) {
                return `-rtx: ${grass.clumps} grass clumps in the TLAS with the rays off`;
            }
            if (rays && expectGrass && (grass.clumps == 0 || grass.tiles == 0)) {
                return "-rtx: the TLAS holds no grass";
            }
            return "";
        }

        /** -rtx: the structures' BLASes built and their hit records' entries reused within the hold (rtx_director's check). */
        rtxStructuresLine(): string {
            const structs = this.structures.rtxScene;
            return structs ? `RTX: structures ${structs.built} meshes built, ${structs.slotsReusedEarly} hit slots reused early` : "";
        }

        /** -rtx: the far band of trees (the reflection and lighting rays') over the run (rtx_director's check: none dropped). */
        rtxTreeBandLine(): string {
            const rtxTrees = this.trees.rtxTrees;
            if (!rtxTrees) {
                return "";
            }
            rtxTrees.readCounts();
            return `RTX: tree band at most ${rtxTrees.bandPeak} of ${rtxTrees.bandRoom}, ${rtxTrees.bandDropped} over its room`;
        }

        rtxTreesFailure(): string {
            const rtxTrees = this.trees.rtxTrees;
            if (!rtxTrees) {
                return "-rtx: the trees aren't in the ray-tracing scene";
            }
            rtxTrees.readCounts();
            console.log(`RTX: trees ${rtxTrees.nearCount} near, ${rtxTrees.farCount} far, ${rtxTrees.overflow} over the ${rtxTrees.cap} room; band ${rtxTrees.bandCount} (at most ${rtxTrees.bandPeak}), ${rtxTrees.bandDropped} over its room${rtxTrees.micromaps ? "" : "; leaves alpha-tested, no micromaps"}`);
            if (rtxTrees.overflow > 0) {
                return `-rtx: ${rtxTrees.overflow} trees didn't fit the TLAS's ${rtxTrees.cap}`;
            }
            if (rtxTrees.nearAsFar > 0) {
                return `-rtx: ${rtxTrees.nearAsFar} trees drawn as geometry were their far caster in the TLAS`;
            }
            if (rtxTrees.nearCount + rtxTrees.farCount == 0) {
                return `-rtx: the TLAS holds no trees (${rtxTrees.nearCount} near, ${rtxTrees.farCount} far)`;
            }
            // (their kind picks the shadow rays' leaf test: golden_line_shadow.hlsli's rtxCandidateSolid)
            const kind = rtxTrees.firstInstanceID >> RTX_ID_KIND_SHIFT;
            if (kind != RTX_KIND_TREE) {
                return `-rtx: the trees' instances carry kind ${kind}, not ${RTX_KIND_TREE}`;
            }
            return "";
        }

        rtxTestFailure(at: int, quality: int): string {
            const rr = this.rtxRR;
            if (!rr || rr.evaluations != TEST_FRAMES) {
                return `-rtx: DLSS-RR ran ${rr ? rr.evaluations : 0} of ${TEST_FRAMES} frames`;
            }
            if (at >= 0 && rr.quality != quality) {
                return `-rtxQualityAt: DLSS-RR's quality is ${rr.quality}, not ${quality}`;
            }
            if (rr.quality != 5 && rr.renderWidth >= rr.outputWidth) {
                return `-rtx: DLSS-RR renders ${rr.renderWidth}x${rr.renderHeight} into ${rr.outputWidth}x${rr.outputHeight} at quality ${rr.quality}`;
            }
            return "";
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
        buildChunk(commandList: CommandList, index: int) {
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
            this.commitChunk(commandList, job);
        }

        // A built chunk goes in: its mesh uploaded (and into the ray-tracing scene), its trees planted, its grass,
        // its track and lineside plan, the train's view of it.
        commitChunk(commandList: CommandList, job: ChunkJob) {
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
            const rtx = this.rtx;
            if (rtx) {
                rtx.addChunk(commandList, index, mesh.z0, mesh.position, indices, mesh.normal, mesh.color, mesh.extra);
            }
            this.trees.addChunkBuilt(commandList, index, mesh, job.trees.out);
            this.grass.addChunkFrom(index, shared, job.strip);
            // (its farm, if it has one, sited by the tree planting on the trees before any were cleared)
            this.structures.addChunkGround(commandList, index, shared, this.trees.farmSite(), ground);
            this.train.addChunk(index, shared);
        }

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
        /** -rtx: frees the ray-tracing scene's cluster operations (before the app). */
        destroyRtx() {
            const rtx = this.rtx;
            if (rtx) {
                rtx.destroy(this.grass.rtxGrass);
            }
            const rr = this.rtxRR;
            if (rr) {
                rr.destroy();
            }
        }

        stopSound() {
            this.sound.destroy();
        }

        // The engine's steam for this frame (effects/index.js's update): the camera, the hour's light, the
        // engine; after a cut the plume is rebuilt as if the engine had been running all along.
        updateSteam(commandList: CommandList, width: int, height: int, originZ: number) {
            this.fillSteamFrame(width, height, originZ, this.time, this.lastDt);
            this.steam.update(commandList, this.steamLight, width, height);
        }

        // A step of a composed take's lead-in (main.js's composeNow steps the effects too): the train, the
        // camera, the plume and the flocks moved on, on the CPU, as a frame would (the take's first frame
        // uploads them).
        composeStep(dt: number, ago: number) {
            const time = this.time - ago;
            this.train.place(this.trainFront(), time, this.trainSpeed, dt, this.tod.numbers[LAMPS], dt == 0.0);
            this.placeCamera();
            const originZ = Math.floor(this.focusZ() / ORIGIN_STEP) * ORIGIN_STEP;
            // (the size only places what is drawn on the screen: the plume's field, the sun, the birds' fading
            // against the train, all drawn again on the take's first frame)
            this.updateConstants(COMPOSE_WIDTH, COMPOSE_HEIGHT, originZ);
            this.fillSteamFrame(COMPOSE_WIDTH, COMPOSE_HEIGHT, originZ, time, dt);
            this.steam.prepare(this.steamLight, COMPOSE_WIDTH, COMPOSE_HEIGHT);
            // the flocks after the plume, as effects/index.js's update (scattered at the jump)
            this.fillBirdView(COMPOSE_HEIGHT, COMPOSE_WIDTH / COMPOSE_HEIGHT, originZ, dt);
            this.birds.prepare();
        }

        // The steam's frame and light (updateSteam's, at the given time and step).
        fillSteamFrame(width: int, height: int, originZ: number, time: number, dt: number) {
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
            f.time = time;
            f.dt = dt;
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
        }

        // The flocks for this frame (birds.js's update), seen from the steam's camera; scattered into view after a cut.
        updateBirds(commandList: CommandList, height: int, aspect: number, originZ: number) {
            this.fillBirdView(height, aspect, originZ, this.lastDt);
            this.birds.update(commandList);
        }

        // The birds' view of this frame, from the steam's frame (fillSteamFrame first), and the flocks scattered
        // into it after a cut (updateBirds', at the given step).
        fillBirdView(height: int, aspect: number, originZ: number, dt: number) {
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
            v.dt = dt;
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
            // -rtx: the projection jittered by this frame's subpixel offset (DLSS-RR's), the unjittered matrix kept
            // for the guides; and the view for DLSS-RR, as Donut's row-vector matrices (ours transposed)
            const rr = this.rtxRR;
            if (rr) {
                for (let i = 0; i < 16; i++) {
                    this.rtxUnjittered[i] = c[i];
                }
                rr.jitter(this.rtxJitterFrame);
                const jx = 2.0 * rr.jitterX / width;
                const jy = -2.0 * rr.jitterY / height;
                this.rtxJitterNdcX = jx;
                this.rtxJitterNdcY = jy;
                for (let k = 0; k < 4; k++) {
                    c[k] = <f32>(c[k] + c[12 + k] * jx);
                    c[4 + k] = <f32>(c[4 + k] + c[12 + k] * jy);
                }
                const wv = this.rtxWorldToView;
                const vc = this.rtxViewToClip;
                for (let i = 0; i < 16; i++) {
                    wv[i] = <f32>0.0;
                    vc[i] = <f32>0.0;
                }
                for (let r = 0; r < 3; r++) {
                    for (let k = 0; k < 4; k++) {
                        wv[k * 4 + r] = <f32>view[r * 4 + k];
                    }
                }
                wv[15] = <f32>1.0;
                vc[0] = <f32>(1.0 / tanX);
                vc[5] = <f32>(1.0 / tanY);
                vc[10] = <f32>a;
                vc[11] = <f32>(-1.0);
                vc[14] = <f32>b;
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
            const rideZ = this.view != VIEW_OUTSIDE ? eye[2] : !this.inspect ? this.world.value.track.zOfS(this.s) : (this.ride.base >= 0.0 ? this.ride.base : eye[2]);
            this.set4(G_VALLEY, this.world.value.track.Y(rideZ) - 33.0, 1.0 / 19.0, 1.0 - inside * 0.9, p[CLOUD_AMOUNT]);
            this.setColor(G_CLOUD_LIT, C_CLOUD_LIT, 1.0, p[STARS]);
            this.setColor(G_CLOUD_SHADE, C_CLOUD_SHADE, 1.0, p[GROUND_FILL]);
            this.set4(G_CLOUD_SHIFT, this.cloudShiftX, this.cloudShiftY, this.rtxJitterNdcX, this.rtxJitterNdcY);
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
            // (-rtx: the rays' constants, every frame: the set's volatile buffer)
            this.shadows.updateRtx(commandList, this.rtxShadows && !this.args.noShadows, light, this.rtxFrame, this.rtx != null && this.rtxReflections,
                this.rtx != null && this.rtxLighting, this.args.rtxView == 4, this.args.rtxLightReach, this.args.rtxReflectRoughness);
            // (the portable path: SIGMA's light)
            const sunFrame = this.rtxRR;
            if (sunFrame) {
                sunFrame.setSun(light);
            }
            this.rtxFrame++;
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
            // the ground: each chunk's near strip (terrain-chunks.js: the part that casts); with ray-traced shadows the
            // ground, the trees and the train cast by rays instead (none at all with -noshadows)
            const rays = this.rtxShadows && !this.args.noShadows;
            const pc = this.pushConstants;
            for (const chunk of this.chunks) {
                if (rays || chunk.castCount == 0) {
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
            if (!rays) {
                this.trees.drawShadows(frame, framebuffer, i);
                this.train.drawShadows(frame, framebuffer);
            }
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
            // (-rtx: DLSS-RR's history goes with a jump)
            const jumped = this.jumped;
            this.jumped = false;
            // (-rtx: a new quality, the targets made again for its render size; -rtxQualityAt's)
            const rr = this.rtxRR;
            if (rr && this.args.rtxQualityAt >= 0 && this.rtxJitterFrame == this.args.rtxQualityAt) {
                rr.setQuality(this.args.rtxQualityAtValue);
            }
            // (-rtxReflectionsAt's: the reflections turned as the settings' checkbox turns them)
            if (rr && this.args.rtxReflectionsAt >= 0 && this.rtxJitterFrame == this.args.rtxReflectionsAt) {
                this.rtxReflections = this.args.rtxReflectionsAtValue;
            }
            // (-rtxLightingAt's: the lighting turned as the settings' checkbox turns it)
            if (rr && this.args.rtxLightingAt >= 0 && this.rtxJitterFrame == this.args.rtxLightingAt) {
                this.rtxLighting = this.args.rtxLightingAtValue;
            }
            if (rr && rr.qualityChanged && this.hdrFramebuffer) {
                this.app.waitForIdle();
                this.releaseTargets();
                this.app.clearBindingCache();
            }
            if (!this.hdrFramebuffer) {
                this.createTargets(width, height);
            }
            // the scene's size: DLSS-RR's render size under -rtx (read again after the calls above, as below: the
            // own model's borrows)
            const sized = this.rtxRR;
            const sceneWidth = sized ? sized.renderWidth : width;
            const sceneHeight = sized ? sized.renderHeight : height;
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
            const profile = this.profile;
            if (profile) {
                profile.beginFrame();
                profile.begin(commandList, PROFILE_FRAME);
            }

            // A new take (main.js's onCut): the train and the water settle at once.
            const cut = this.cameraman.cuts != this.renderedCuts;
            if (cut) {
                this.renderedCuts = this.cameraman.cuts;
                this.train.cut();
                this.water.cut();
                this.sound.onCut(SHOT_NAMES[this.cameraman.shot]);
            }
            // The train first: the camera may ride in it.
            this.train.place(this.trainFront(), this.time, this.trainSpeed, this.lastDt, this.tod.numbers[LAMPS], urgent);
            this.placeCamera();
            // The floating origin follows the ride in 1024 m steps.
            const focusZ = this.focusZ();
            const originZ = Math.floor(focusZ / ORIGIN_STEP) * ORIGIN_STEP;
            // The world about the camera, and about the place the director is about to send the train to: all at
            // once at the start and for a still; after a jump what the director waited for there; the rest a
            // piece at a time, in a few milliseconds a frame (more while the cut waits for it) shared by the
            // chunks, the water and the structures, in that order.
            const elsewhere = this.inspect ? NaN : this.cameraman.elsewhere;
            const elsewhereZ = elsewhere == elsewhere ? this.world.value.track.zOfS(elsewhere) : NaN;
            const allNow = firstFrame || this.args.test;
            const nowBehind = allNow ? BEHIND : jumped ? JUMP_BEHIND : 0.0;
            const nowAhead = allNow ? AHEAD : jumped ? JUMP_AHEAD : -1.0;
            const streamDeadline = Date.now() + (this.cameraman.travelling ? STREAM_TRAVEL_BUDGET_MS : STREAM_BUDGET_MS);
            this.streamChunks(commandList, this.cameraEye[2], elsewhereZ, nowBehind, nowAhead, streamDeadline);
            this.water.streamFor(commandList, this.cameraEye[2], elsewhereZ, true, allNow ? WATER_SEG_BEHIND : nowBehind,
                allNow ? WATER_SEG_AHEAD : nowAhead, Math.max(0.0, streamDeadline - Date.now()));
            // The reeds grow along the shallows of the water bodies streamed in.
            for (const src of this.water.takeFresh()) {
                this.grass.addWater(src);
            }
            for (const index of this.water.takeDropped()) {
                this.grass.dropWater(index);
            }

            this.updateConstants(sceneWidth, sceneHeight, originZ);
            commandList.writeBuffer(this.constantBuffer, Ref(this.constants[0]), G_FLOATS * 4);
            // (the steam, the birds and the motes at the frame's size: -rtx draws them over DLSS-RR's output)
            this.updateSteam(commandList, width, height, originZ);
            this.updateSound();
            this.updateBirds(commandList, height, width / height, originZ);
            this.updateShadows(commandList, sceneWidth, sceneHeight, originZ);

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
            this.structures.setElsewhere(elsewhereZ, streamDeadline);
            this.structures.update(commandList, originZ, this.cameraEye[0], this.cameraEye[1], this.cameraEye[2],
                this.cameraTarget[2] - this.cameraEye[2], this.view != VIEW_OUTSIDE, urgent);

            // -rtx: this frame's ray-tracing scene, in render space, before any lit pass casts into it
            const rtx = this.rtx;
            if (rtx) {
                // (-test: rays down onto the terrain around the camera, checked by rtxTerrainFailure)
                if (this.args.test) {
                    rtx.setProbe(this.cameraEye[0], this.cameraEye[1], this.cameraEye[2] - originZ);
                }
                rtx.build(frame, originZ, this.cameraEye[2], this.train, this.trees.rtxTrees, this.grass.rtxGrass, this.grass.reedCount,
                    this.rtxShadows && !this.args.noShadows, this.profile, this.structures);
            }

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
            // (-rtx: none while the rays reflect)
            const rayReflections = this.rtx != null && this.rtxReflections;
            if (this.water.mirrorOn && mirrorFramebuffer && mirrorDepth && !rayReflections) {
                this.mirrorPasses++;
                this.updateMirrorConstants(this.water.mirrorLevel, this.water.mirrorMistDrop(this.cameraEye[1]));
                commandList.writeBuffer(this.constantBuffer, Ref(this.mirrorConstants[0]), G_FLOATS * 4);
                commandList.clearDepth(mirrorDepth, 0.0);
                this.drawWorld(frame, mirrorFramebuffer, originZ, false);
                commandList.writeBuffer(this.constantBuffer, Ref(this.constants[0]), G_FLOATS * 4);
            }

            commandList.clearDepth(depth, 0.0);
            const guided = this.rtxRR;
            if (guided) {
                guided.clearGuides(commandList);
            }
            // (-profile: the lit scene's span)
            const sceneProfile = this.profile;
            if (sceneProfile) {
                sceneProfile.begin(commandList, PROFILE_SCENE);
            }
            this.drawWorld(frame, hdrFramebuffer, originZ, true);
            // The water over the lit bed, after the sky (three draws transparent things last).
            this.water.draw(commandList, frame, hdrFramebuffer, originZ, this.shadows.set);
            const sceneProfileEnd = this.profile;
            if (sceneProfileEnd) {
                sceneProfileEnd.end(commandList, PROFILE_SCENE);
            }
            // The birds (before the steam, which may pass in front), the plume's shadow on the land, then the
            // steam over everything (none of them in the mirror).
            // (-rtx: after DLSS-RR, over its output)
            if (!this.rtxRR) {
                this.birds.draw(commandList, frame, hdrFramebuffer);
                this.steam.draw(commandList, frame);
                // The dust in the sunbeams of the camera coach.
                this.motes.draw(commandList, frame, hdrFramebuffer);
            }
            // (multisampled: the samples averaged into the HDR image the bloom and the tone map read)
            const hdr = this.hdr;
            const hdrMS = this.hdrMS;
            if (hdr && hdrMS) {
                commandList.resolveTexture(hdr, hdrMS);
            }
            // -rtx: the depth and motion guides, then DLSS-RR into its output, the image the bloom and the tone map read
            const rtxGuides = this.rtxGuides;
            // (read again after the passes above: the own model's borrows)
            const jittered = this.rtxRR;
            if (jittered && rtxGuides && hdr) {
                const near = this.near;
                const jitterX = jittered.jitterX;
                const jitterY = jittered.jitterY;
                const reset = rtxGuides.draw(frame, this.rtxUnjittered, near / (Z_FAR - near), near * Z_FAR / (Z_FAR - near), originZ,
                    sceneWidth, sceneHeight, jitterX, jitterY, cut || firstFrame || jumped, this.train);
                const guideDepth = rtxGuides.depth();
                const guideMotion = rtxGuides.motion();
                // (read again after each call handed this pass's own members: the own model's borrows)
                const evaluator = this.rtxRR;
                if (guideDepth && guideMotion && evaluator) {
                    const profile = this.profile;
                    // (the portable path: the sun's direct light put back times its shadow, SIGMA's, before FSR)
                    if (evaluator.fsr) {
                        if (profile) {
                            profile.begin(commandList, PROFILE_DENOISE);
                        }
                        // (the scene's time, not the wall clock's: -test's frames take less; a still's is none, NRD then
                        // gets a 60 Hz frame)
                        const frameMilliseconds = this.lastDt > 0.0 ? this.lastDt * 1000.0 : 1000.0 / 60.0;
                        evaluator.denoise(commandList, hdr, guideDepth, guideMotion, this.rtxWorldToView, this.rtxViewToClip, jitterX, jitterY,
                            reset, this.app.getFrameIndex(), frameMilliseconds, Z_FAR, originZ, profile);
                        if (profile) {
                            profile.end(commandList, PROFILE_DENOISE);
                        }
                    }
                    if (profile) {
                        profile.begin(commandList, PROFILE_UPSCALE);
                    }
                    // (FSR's: the frame's time at least a millisecond, as a still's is none)
                    evaluator.evaluate(commandList, hdr, guideDepth, guideMotion, this.rtxWorldToView, this.rtxViewToClip, jitterX, jitterY,
                        reset, near, Z_FAR, deg(this.fov), Math.max(this.lastDt * 1000.0, 1.0));
                    if (profile) {
                        profile.end(commandList, PROFILE_UPSCALE);
                    }
                }
                // The birds, the plume's shadow and the steam, and the motes over the output, at its size: the
                // scene's depth brought up to it, the constants unjittered at the frame's size.
                const after = this.rtxRR;
                if (guideDepth && after) {
                    const display = after.displayFramebuffer();
                    after.upsampleDepth(frame, guideDepth);
                    const c = this.constants;
                    const d = this.rtxDisplayConstants;
                    for (let i = 0; i < G_FLOATS; i++) {
                        d[i] = c[i];
                    }
                    for (let i = 0; i < 16; i++) {
                        d[i] = this.rtxUnjittered[i];
                    }
                    d[G_CLOUD_SHIFT + 2] = <f32>0.0;
                    d[G_CLOUD_SHIFT + 3] = <f32>0.0;
                    d[G_TONE + 1] = <f32>width;
                    d[G_TONE + 2] = <f32>height;
                    d[G_CAMERA_FORWARD + 3] = <f32>(c[G_CAMERA_FORWARD + 3] * sceneHeight / height);
                    commandList.writeBuffer(this.constantBuffer, Ref(d[0]), G_FLOATS * 4);
                    // (-rtxSharpCheck compares the output with the scene it was given: none of them over either)
                    if (!this.args.rtxSharpCheck) {
                        this.birds.draw(commandList, frame, display);
                        this.steam.draw(commandList, frame);
                        this.motes.draw(commandList, frame, display);
                    }
                }
                this.rtxJitterFrame++;
            }
            // The glow of whatever is brighter than daylight, wider while the eye is open in a bore (main.js's
            // setGlare, with the shot's own glare).
            const open = this.view == VIEW_SEAT ? 0.0 : Math.min(1.0, Math.max(0.0, (this.exposureAdapt - 1.0) / (EYE_OPEN - 1.0)));
            this.bloom.setGlare(open, this.shotGlare);
            this.bloom.draw(frame);

            const rtxViewPipeline = this.rtxViewPipeline;
            if (rtxViewPipeline) {
                // -rtxView: a guide in the frame's place
                this.rtxViewPush[0] = <f32>this.args.rtxView;
                this.rtxViewPush[1] = <f32>(sceneWidth / width);
                this.rtxViewPush[2] = <f32>(sceneHeight / height);
                frame.beginDrawToFramebuffer(rtxViewPipeline, ldrFramebuffer);
                frame.drawAddBindingSet(this.rtxViewSet);
                frame.drawVerticesWithPushConstants(3, Ref(this.rtxViewPush[0]), 16);
            } else {
                frame.beginDrawToFramebuffer(tonemapPipeline, ldrFramebuffer);
                frame.drawAddBindingSet(this.tonemapSet);
                frame.drawVertices(3);
                if (this.rtxRR && this.args.rtxSharpCheck) {
                    this.rtxSplitFrames++;
                }
            }
            // DLSS 5 over the tone-mapped image, before the HUD (-dlss5). Under -rtx at the output's size: the
            // unjittered worldToClip, the Globals written last the display constants (the birds'), and its history
            // dropped where DLSS-RR's is.
            const dlss5 = this.dlss5;
            if (dlss5) {
                const near = this.near;
                const overRtx = this.rtxRR != null;
                const profileNr = this.profile;
                if (profileNr) {
                    profileNr.begin(commandList, PROFILE_DLSS5);
                }
                dlss5.draw(commandList, frame, ldr, overRtx ? this.rtxUnjittered : this.constants, near / (Z_FAR - near),
                    near * Z_FAR / (Z_FAR - near), originZ, width, height, cut || firstFrame || (overRtx && jumped), this.train);
                const profileNrEnd = this.profile;
                if (profileNrEnd) {
                    profileNrEnd.end(commandList, PROFILE_DLSS5);
                }
            }

            // the frame into the back buffer: with the HUD's shapes over it, else as it is (the HUD's words come
            // after, in the ImGui pass)
            this.hud.width = width;
            this.hud.height = height;
            if (!this.hud.draw(commandList, frame)) {
                this.app.blitTexture(frame, ldr);
            }
            const profileEnd = this.profile;
            if (profileEnd) {
                profileEnd.end(commandList, PROFILE_FRAME);
                profileEnd.endFrame(width, height);
            }
        }

        // The ground, the trees and the sky into a framebuffer of the HDR target's formats.
        drawWorld(frame: Frame, framebuffer: FramebufferHandle, originZ: number, nearTrees: boolean) {
            // (into the mirror, !nearTrees: its own pair when the scene is multisampled)
            const terrainPipeline = !nearTrees && this.terrainMirrorPipeline ? this.terrainMirrorPipeline : this.terrainPipeline;
            const skyPipeline = !nearTrees && this.skyMirrorPipeline ? this.skyMirrorPipeline : this.skyPipeline;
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
            this.structures.drawWires(frame, framebuffer, originZ, !nearTrees);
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
            const dlss5 = this.pass.dlss5;
            if (dlss5 && dlss5.available) {
                dlss5.enabled = ImGui.checkbox("DLSS 5", dlss5.enabled);
                if (dlss5.enabled) {
                    dlss5.intensity = ImGui.sliderFloat("DLSS 5 intensity", dlss5.intensity, 0.0, 1.0);
                }
            }
            // -rtx: the sun's shadows by rays (off: the cascades for every caster, as without -rtx)
            if (this.pass.rtx) {
                this.pass.rtxShadows = ImGui.checkbox("Ray-traced shadows", this.pass.rtxShadows);
                this.pass.rtxReflections = ImGui.checkbox("Ray-traced reflections", this.pass.rtxReflections);
                this.pass.rtxLighting = ImGui.checkbox("Ray-traced lighting", this.pass.rtxLighting);
            }
            // -rtx: DLSS-RR's quality (its render size; the targets made again before the next frame)
            const rr = this.pass.rtxRR;
            if (rr) {
                const shown = RTX_QUALITY_VALUES.indexOf(rr.quality);
                rr.setQuality(RTX_QUALITY_VALUES[ImGui.combo("DLSS-RR", shown, RTX_QUALITY_NAMES)]);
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

    // the PCI vendor ID of NVIDIA's GPUs (-rtx's NVIDIA path: clusters, DLSS-RR, DLSS 5)
    const NVIDIA_VENDOR_ID: int = 0x10DE;

    /** Whether any adapter of the API is NVIDIA's (false if they can't be listed). */
    function hasNvidiaAdapter(api: GraphicsAPI): boolean {
        const adapters = AdapterList.enumerate(api);
        if (adapters.isNull()) {
            return false;
        }
        let nvidia = false;
        for (let i = 0; i < adapters.getCount(); i++) {
            if (adapters.getVendorId(i) == NVIDIA_VENDOR_ID) {
                nvidia = true;
            }
        }
        adapters.destroy();
        return nvidia;
    }

    export function main(argc: int, argv: Ref<string>) {
        // Under the JIT the shaders can't be found from the executable's name (see Donut_SetAppName).
        Program.setAppName("golden_line");

        const args = new GoldenLineArgs(argc, argv, TEST_FRAMES);
        args.parseArgs();

        // (-dlss5, -rtx: the Vulkan extensions DLSS needs, if built with it; not where -rtx can only take its portable
        // path: forced, or no NVIDIA adapter at all)
        // (-rtx: ray tracing)
        let options = args.options;
        if (args.dlss5 || (args.rtx && !args.rtxPortable && hasNvidiaAdapter(args.api))) {
            options = options | AppOptions.Dlss;
        }
        if (args.rtx) {
            options = options | AppOptions.RayTracing;
        }
        if (args.rtxPortable && args.dlss5) {
            throw new Error("-rtxPortable can't be combined with -dlss5 (DLSS 5 is NVIDIA's)");
        }
        // (-rtx on D3D12: the raytracing preview's experimental features before the device, for the cluster operations of
        // core/clas.cpp; the preview Agility SDK runtime loads only with Windows' Developer Mode. Not for the portable
        // path: forced, or a first adapter that isn't NVIDIA's, the one Donut's D3D12 device is made on)
        if (args.rtx && !args.rtxPortable && args.api == GraphicsAPI.D3D12) {
            const adapters = AdapterList.enumerate(args.api);
            const nvidia = !adapters.isNull() && adapters.getCount() > 0 && adapters.getVendorId(0) == NVIDIA_VENDOR_ID;
            if (!adapters.isNull()) {
                adapters.destroy();
            }
            if (nvidia && Donut_EnableD3D12RaytracingPreview() == 0) {
                throw new Error("-rtx: the D3D12 cluster API needs the preview Agility SDK runtime and Windows' Developer Mode");
            }
        }
        const app = App.createWithOptions(args.api, WINDOW_TITLE, args.windowWidth, args.windowHeight, options);
        if (app.isNull()) {
            console.log("Cannot initialize a graphics device with the requested parameters");
            return 1;
        }
        // -rtx: the portable path on a device that isn't NVIDIA's (or -rtxPortable)
        if (args.rtx) {
            const vendor = app.getDeviceVendorId();
            if (vendor != NVIDIA_VENDOR_ID) {
                args.rtxPortable = true;
            }
            if (args.rtxPortable) {
                console.log(`RTX: portable path (adapter vendor 0x${vendor.toString(16)}, ${args.rtxPortableForced ? "forced" : "auto"})`);
            } else {
                console.log(`RTX: NVIDIA path (adapter vendor 0x${vendor.toString(16)})`);
            }
            if (args.rtxPortable && args.dlss5) {
                throw new Error("-dlss5 needs an NVIDIA GPU (-rtx takes its portable path here)");
            }
        }
        if (args.rtxFsr != 0 && !args.rtxPortable) {
            throw new Error("-rtxFsr needs -rtx's portable path (-rtxPortable, or a GPU that isn't NVIDIA's)");
        }
        if (args.rtxView == 5 && !args.rtxPortable) {
            throw new Error("-rtxView 5 (the sun's shadow the composite used) needs -rtx's portable path");
        }
        if (args.rtxView == 6 && !args.rtxPortable) {
            throw new Error("-rtxView 6 (the lighting and reflection rays' light the composite put back) needs -rtx's portable path");
        }
        if (args.rtxView == 7 && (!args.rtxPortable || args.rtxReblur == 0)) {
            throw new Error("-rtxView 7 (ReBLUR's history) needs -rtx's portable path with ReBLUR");
        }
        if (args.rtxReblur != 1 && !args.rtxPortable) {
            throw new Error("-rtxReblur needs -rtx's portable path (-rtxPortable, or a GPU that isn't NVIDIA's)");
        }
        if (args.rtxSigma != 1 && !args.rtxPortable) {
            throw new Error("-rtxSigma needs -rtx's portable path (-rtxPortable, or a GPU that isn't NVIDIA's)");
        }
        // (the levers: their ranges, then ReBLUR's where ReBLUR runs)
        if (!(args.rtxLightReach > 0.0)) {
            throw new Error(`-rtxLightReach must be over 0 (metres; ${RTX_LIGHT_REACH} by default)`);
        }
        if (!(args.rtxReflectRoughness >= 0.0 && args.rtxReflectRoughness <= 1.0)) {
            throw new Error(`-rtxReflectRoughness must be in 0..1 (${RTX_REFLECT_MAX_ROUGHNESS} by default)`);
        }
        // (5 at least: NRD's history fix, 3 frames, must stay under the fast history, the history less one, at most 6)
        if (args.rtxReblurFrames < 5 || args.rtxReblurFrames > 63) {
            throw new Error(`-rtxReblurFrames must be in 5..63 (${REBLUR_FRAMES} by default)`);
        }
        if (args.rtxNrdPrepass != 0 && args.rtxNrdPrepass != 1) {
            throw new Error("-rtxNrdPrepass must be 0 or 1");
        }
        if ((args.rtxReblurFrames != REBLUR_FRAMES || args.rtxNrdPrepass != 1) && (!args.rtxPortable || args.rtxReblur == 0)) {
            throw new Error("-rtxReblurFrames and -rtxNrdPrepass need ReBLUR (-rtx's portable path, without -rtxReblur 0)");
        }

        console.log(`Renderer: ${app.getRendererString()}`);

        // (read before args moves into the pass)
        const noUI = args.noUI;
        const test = args.test;
        const hud = args.hud;
        const view = args.ride.view;
        const dlss5 = args.dlss5;
        const rtxOn = args.rtx;
        const rtxView = args.rtxView;
        const rtxSharpCheck = args.rtxSharpCheck;
        const noShadows = args.noShadows;
        const rtxQualityAt = args.rtxQualityAt;
        const rtxQualityAtValue = args.rtxQualityAtValue;
        const rtxGrassRadius = args.rtxGrassRadius;
        const rtxPortable = args.rtxPortable;
        const rtxSigma = args.rtxSigma != 0;
        const rtxReblur = args.rtxReblur != 0;
        const rtxQuality = args.rtxQuality;
        const rtxLightReach = args.rtxLightReach;
        const rtxReblurFrames = args.rtxReblurFrames;
        const rtxNrdPrepass = args.rtxNrdPrepass != 0;
        const rtxReflectRoughness = args.rtxReflectRoughness;
        const bridgePreset = args.ride.preset == "bridge";
        // (the opening drone take as -test shows it by default: no preset, eye, other hour, other shot or -trainz)
        const droneOpening = args.ride.preset == "" && args.ride.eye.length == 0 && args.ride.time == 0.1 && args.ride.shot == SHOT_DRONE
            && args.ride.trainZ < 0.0 && view == VIEW_OUTSIDE;
        // (the opening take at its hour, or the cab or seat shot then: no preset, still camera or other outside shot)
        const opening = args.ride.preset == "" && args.ride.eye.length == 0 && args.ride.time == 0.1
            && (args.ride.shot < 0 || view != VIEW_OUTSIDE);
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
        // -rtx: the streamed-out chunks whose BLASes were freed (golden_line.rtx_director's check)
        const rtxScene = pass.rtx;
        if (rtxScene) {
            console.log(`RTX: ${rtxScene.releasedChunks()} chunk ${rtxScene.terrainBlasKind()} BLASes released`);
            console.log(`RTX: ${rtxScene.slotsReusedEarly()} terrain hit slots reused early`);
            console.log(pass.rtxStructuresLine());
        }
        // -rtx: DLSS-RR's frames and its history resets (a cut, a jump, a resize: golden_line.rtx_director's check)
        const rtxFrame = pass.rtxRR;
        if (rtxFrame) {
            console.log(`RTX: ${rtxFrame.upscalerName()} ${rtxFrame.evaluations} frames, ${rtxFrame.resets} resets (${pass.cameraman.cuts} cuts)`);
            // (the portable path: the composites that put the sun's direct light back)
            if (rtxFrame.fsr) {
                console.log(`RTX: sun split, ${rtxFrame.sigma ? "SIGMA" : "raw visibility"}, lighting and reflections ${rtxFrame.reblur ? "REBLUR" : "raw"}, ${rtxFrame.composites} composites`);
                if (rtxFrame.denoises > 0) {
                    // (-rtxReblurFrames: ReBLUR's history, where it isn't the default)
                    const historyNote = rtxFrame.reblur && rtxFrame.reblurFrames != REBLUR_FRAMES ? `, ReBLUR history ${rtxFrame.reblurFrames} frames` : "";
                    console.log(`RTX: ${rtxFrame.nrdName()} ${rtxFrame.nrdDenoisers()} ${rtxFrame.denoises} frames, ${rtxFrame.denoiseResets} resets${historyNote}`);
                }
            }
        }
        // -rtx: the far trees' band over the ride (golden_line.rtx_director's check: none over its room)
        if (rtxScene) {
            console.log(pass.rtxTreeBandLine());
        }
        // -dlss5: its frames and history resets; under -rtx, the train's motion into both guide sets
        const nrRun = pass.dlss5;
        if (nrRun) {
            const rtxMotion = pass.rtxTrainMotionDraws();
            if (rtxMotion >= 0) {
                console.log(`RTX: train motion into DLSS-RR's guides ${rtxMotion} frames, DLSS 5's ${nrRun.guides.trainMotionDraws}`);
            }
            console.log(`DLSS 5 ran ${nrRun.evaluations} frames, ${nrRun.resets} resets`);
        }
        // -profile: the ride's summary
        const rideLine = pass.profileRideLine();
        if (rideLine != "") {
            console.log(rideLine);
        }
        let result = 0;
        if (test) {
            // (a still with the HUD isn't checked: its shades darken the corners the checks look at)
            // (nor a guide shown in the frame's place, -rtxView)
            let failure = hud || rtxView != 0 || rtxSharpCheck ? "" : checkFrame(app, view, opening);
            // -dlss5: it ran every frame
            const nr = pass.dlss5;
            if (dlss5 && failure == "" && (!nr || nr.evaluations != TEST_FRAMES)) {
                failure = `DLSS 5 ran ${nr ? nr.evaluations : 0} of ${TEST_FRAMES} frames`;
            }
            // -rtx: the trees cast into the cascades only while the rays don't (-rtxShadows 0, the settings' checkbox)
            if (rtxOn && failure == "") {
                const batches = pass.treeCasterBatches();
                if (pass.rtxShadows && !noShadows && batches > 0) {
                    failure = `-rtx: the trees drew ${batches} caster batches into the cascades`;
                } else if (!pass.rtxShadows && !noShadows && batches == 0) {
                    failure = "-rtxShadows 0: the trees cast no cascade shadows";
                }
            }
            // -rtx: the terrain's chunks are cluster BLASes, those near the camera built
            if (rtxOn && failure == "") {
                failure = pass.rtxTerrainFailure();
            }
            // -rtx: the trees in reach are in the TLAS, every one of them (first: too few in it fail the rest)
            if (rtxOn && failure == "") {
                failure = pass.rtxTreesFailure();
            }
            // -rtx: the grass within the radius is in the TLAS, every clump of it
            if (rtxOn && failure == "") {
                failure = pass.rtxGrassFailure(droneOpening && rtxGrassRadius > 0.0);
            }
            // -rtx: every chunk streamed in and every solid part of the train is in the TLAS
            const rtx = pass.rtx;
            if (rtxOn && failure == "") {
                const trainRanges = rtx ? rtx.trainRangeCount() : 0;
                if (!rtx || trainRanges == 0 || rtx.terrainChunks() != pass.chunkCount() || rtx.instanceCount() < trainRanges) {
                    failure = `-rtx: the TLAS holds ${rtx ? rtx.instanceCount() : 0} instances (${rtx ? rtx.terrainChunks() : 0} chunks of ${pass.chunkCount()}) and ${trainRanges} train ranges`;
                } else if (rtxView == 2) {
                    failure = checkRtxGuides(app);
                } else if (rtxView == 3 && bridgePreset) {
                    failure = checkRtxWaterGuides(app);
                } else if (rtxView == 0 && bridgePreset) {
                    // (the viaduct over the river is in the reflection rays' scene)
                    console.log(`RTX structures: ${rtx.structureInstances()} instances`);
                    failure = rtx.structureInstances() > 0 ? "" : "-rtx: the viaduct isn't in the TLAS";
                    // (-dlss5: no image bound on a frame the network touched, which differs run to run)
                    if (failure == "" && !dlss5) {
                        failure = checkRtxRiver(app, pass.rtxReflections, pass.mirrorPasses);
                    }
                } else if (rtxView == 4 && droneOpening) {
                    failure = checkRtxSkyVisibility(app, pass.rtxLighting, rtxLightReach);
                } else if (rtxView == 5 && droneOpening) {
                    failure = checkRtxShadowNoise(app, rtxSigma);
                } else if (rtxView == 7 && droneOpening) {
                    failure = checkRtxReblurHistory(app, pass.rtxRR ? pass.rtxRR.originSteps : 0, rtxReblurFrames);
                } else if (rtxView == 6 && droneOpening) {
                    failure = checkRtxIndirect(app);
                    if (failure == "") {
                        failure = checkRtxIndirectNoise(app, rtxReblur, rtxNrdPrepass);
                    }
                } else if (rtxSharpCheck) {
                    failure = pass.rtxSplitFrames == 0 ? "-rtxSharpCheck: the split frame wasn't drawn" : checkRtxSharp(app);
                } else if (rtxView == 0 && pass.rtxShadows && droneOpening && !dlss5) {
                    failure = checkRtxShadow(app, pass.rtxLighting);
                    if (failure == "") {
                        failure = checkRtxTrees(app);
                    }
                    // (the boxes are the default radius')
                    // (none on the portable path: no grass in the TLAS)
                    if (failure == "" && rtxGrassRadius == RTX_GRASS_RADIUS && !rtxPortable) {
                        failure = checkRtxGrass(app);
                    }
                    if (failure == "" && pass.rtxReflections) {
                        failure = checkRtxTrainReflections(app, pass.rtxLighting, rtxReflectRoughness);
                    }
                    if (failure == "" && pass.rtxLighting && rtxQuality == 2 && rtxQualityAt < 0) {
                        failure = checkRtxBounce(app, rtxPortable, rtxReblur);
                    }
                }
            }
            // -rtx: DLSS-RR's checks
            if (rtxOn && failure == "") {
                failure = pass.rtxTestFailure(rtxQualityAt, rtxQualityAtValue);
            }
            result = app.finishTest(failure);
        }
        pass.destroyRtx();
        app.destroy();
        return result;
    }
}

// tslang starts the program at a global main.
function main(argc: int, argv: Ref<string>) {
    return GoldenLine.main(argc, argv);
}
