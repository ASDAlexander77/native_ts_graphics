import { InputPass } from "../../core/input_pass";
import { Args } from "../../core/args";
import { TestCheck } from "../../core/test_check";
import { inverse, multiply, perspProjD3DStyleReverse } from "../../core/matrix";
import {
    App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc, ImGui,
    InputLayoutDesc, Program
} from "../../core/donut";
import { GltfCharacter, GltfCharacterCount } from "./gltf_character";
import { GltfTools } from "./gltf_file";
import { CharacterRig } from "./character_rig";
import { CharacterFace, EXPRESSION_PRESETS } from "./character_face";
import { Dlss5, GuidePart, MovedBy } from "./character_dlss5";
import { ROUTINES, Routine, findRoutine } from "./idle_routines";
import {
    BACKDROP_STOPS, LIGHTS, Lamp, MOODS, Mood, backdropCenter, backdropColor, backdropPlace, findMood, lampColor,
    lampDirection, lampPower
} from "./light_moods";
import {
    HIGHEST_KEY, LENSES, LONGEST_LENS, LOWEST_KEY, OTHER_LENS, RIG_HEIGHT, SHORTEST_LENS, StudioLights, Tint
} from "./studio_lights";
import { EYE_COLORS, EYE_COLOR_COUNT, EYE_SIZE, EyeLook, EyePainter, IRIS_PATTERNS } from "./eye_colors";
import { HAIR_COLORS, HAIR_COLOR_COUNT, ACCENT_FLOATS, HAIR_LOOK_FLOATS, Dye, HairLook } from "./hair_colors";
import { DRAWN_SHELLS, DrawnHead, DrawnPart } from "./drawn_head";
import { OUTLINE_SAMPLES } from "./drawn_outline";
import { VERTEX_FLOATS, floatZeros } from "./drawn_surface";
import { STATIONS, STRIDE } from "./hair_clusters";
import { CARD_GAIN, HAIR_STRANDS, HAIR_VERTEX_FLOATS, HairLocks, SCALP_HEIGHT, SCALP_WIDTH, growsFromScalp } from "./hair_locks";
import { SkirtMotion } from "./skirt_motion";
import { CharacterMesh, baseColorOf } from "./character_mesh";
import { HairSample } from "./hair_sample";
import { scalpRadii } from "./scalp";
import { EYE_FLOATS, FaceMeshes, LID_PLACES } from "./eyelids";
import { placeMakeup } from "./face_chart";
import { EDGE_SKIN, addShorts } from "./under_skirt";
import { torsoRadii } from "./body_measures";
import { HairMotion } from "./hair_motion";
import { measureCharacter } from "./skin_measures";
import { POSE_NAMES, PoseId } from "./body_pose";
import { SEAT_ROUGHNESS, StudioSeat } from "./studio_seat";
import { FINE_STRANDS, HairStrands } from "./hair_strands";
import {
    BLUSH_STYLES, BlushStyle, EYE_STYLES, EyeMakeup, FOUNDATION_SIZE, LIP_STYLES, LipStyle, MAKEUP_SIZE, Makeup, MakeupMasks,
    shiftColor
} from "./makeup";
import { SKIN_FINISHES, SKIN_LOOK_FLOATS, SKIN_TONES, SkinLook } from "./skin_looks";
import { SkinResponse } from "./skin_response";
import { GRAIN_SIZE, LIPS_HEIGHT, LIPS_WIDTH, PORES_SIZE, paintGrain, paintLipSurface, paintPores } from "./skin_relief";
import { levelCount, writeLevels } from "./texel_levels";

// A viewer for the characters Humanoit (github.com/azakhary/humanoit), a character editor for the browser,
// exports as GLB files (Export > Rigged model, Animation rig, Game-ready GLB): run with --scene <file.glb>.
// The exports hold Epic Games' character data, under Epic's terms, so none comes with this repository; without
// --scene it shows glTF-Sample-Assets' BrainStem, as any other rigged glTF model can be.
//
// The character is skinned in the vertex shader (character_rig.ts poses the skeleton, idle_motion.ts has it stand at
// ease without a clip, by itself or in Humanoit's routines, idle_routines.ts) and drawn with 4x MSAA
// under a studio's lights, one of Humanoit's five rigs (-mood, light_moods.ts; studio_lights.ts has other colors,
// a rim light on its own and lenses), the key light casting a shadow. What the editor adds to the materials live isn't in
// the files, so the viewer has its own: skin whose diffuse light, drawn to a target of its own, scatters under
// the surface (Separable SSS), Humanoit's eyes under a wet cornea (humanoit_viewer_eyes.hlsli), brows and lashes over
// the finished skin, hair (other exports' cards have a highlight along the strands, from their anisotropy map), and
// garments with their yarns, leather and metal and the shade of their folds (humanoit_viewer_cloth.hlsli). The files' morph targets are its facial expressions
// (character_face.ts), blended on the CPU into a second vertex stream; the eyes glance around or follow the cursor
// by them (character_eyes.ts). The anime look (-view anime) has Humanoit's drawn head in place of the character's own
// (drawn_head.ts), which isn't in the files either, and the hair cards as solid locks (hair_locks.ts); the realistic one
// takes them apart into fine strands (hair_strands.ts), blended over the image as its colors, and lit as Humanoit does or,
// in builds with a checkout of NVIDIA's RTXCR, by its hair BCSDF (humanoit_viewer_rtxcr.hlsl; its skin's
// diffusion profile, humanoit_viewer_rtxcr_skin.hlsl, is another option). Both swing (hair_motion.ts), and
// so do skirts, as cloth over shorts the files lack (skirt_motion.ts, skirt_cloth.ts). Makeup (-makeup) is painted as Humanoit does (makeup.ts, humanoit_viewer_makeup.hlsli), on the
// character's own face. Closer than the exports' maps are fine, the skin has its pores and the lips their folds
// (skin_relief.ts, humanoit_viewer_skin.hlsli), and expressions fold and flush the skin (skin_response.ts,
// humanoit_viewer_folds.hlsli). Its tone, freckles, oil and wear can be other than the export's (-skin, -skinTone;
// skin_looks.ts, humanoit_viewer_looks.hlsli), and so can its irises (-eyeColor; eye_colors.ts), hair and
// brows (-hairColor, -browColor, -accentShare, -lashColor; hair_colors.ts). Materials are told apart by the names Humanoit gives them.
//
// On an RTX GPU, in builds with it, DLSS 5 enhances the finished image (-dlss5; character_dlss5.ts).
namespace HumanoitViewer {
    const WINDOW_TITLE = "Humanoit Character Viewer";
    const DEFAULT_SCENE = "media/glTF-Sample-Assets/Models/BrainStem/glTF/BrainStem.gltf";

    // Test mode: the frames rendered.
    const TEST_FRAMES = 30;
    // and the time each takes, so that how long loading does has no say in the pose.
    // To get into the first frame's pose, and for the hair to come to rest.
    const SETTLE_SECONDS = 3.0;
    const TEST_FRAME_SECONDS = 1.0 / 60.0;

    // -resizeAt's size.
    const RESIZED_WIDTH = 960;
    const RESIZED_HEIGHT = 720;

    const SAMPLE_COUNT = 4;
    const SHADOW_MAP_SIZE = 4096;
    const COLOR_FORMAT = Format.RGBA16_FLOAT;
    const VERTEX_SIZE = 108;
    // What the expressions add to a vertex: position and normal.
    const MORPH_SIZE = 24;
    const MATRIX_SIZE = 64;

    // Constant buffers, in floats (shaders/humanoit_viewer.hlsl's c_Frame and c_Material).
    const FRAME_FLOATS = 532;
    const FRAME_VIEW_PROJ = 0;
    const FRAME_SHADOW_VIEW_PROJ = 16;
    const FRAME_CLIP_TO_WORLD = 32;
    const FRAME_CAMERA_POSITION = 48;
    const FRAME_CAMERA_FORWARD = 52;
    const FRAME_LIGHT_DIRECTION = 56;
    const FRAME_LIGHT_COLOR = 72;
    const FRAME_SKY = 88;
    const FRAME_GROUND = 92;
    const FRAME_BACKDROP_CENTER = 96;
    const FRAME_BACKDROP_EDGE = 100;
    const FRAME_FOCUS = 104;
    const FRAME_VIEW_MODE = 108;
    const FRAME_CLOTH_DETAIL = 109;
    const FRAME_SKIN_DETAIL = 110;
    const FRAME_SKIN_GLOW = 111;
    const FRAME_VIEW_RIGHT = 112;
    const FRAME_VIEW_UP = 116;
    const FRAME_HEAD_CENTER = 120;
    const FRAME_ANIME = 124;
    const FRAME_HEAD_TO_WORLD = 132;
    const FRAME_WORLD_TO_HEAD = 148;
    const FRAME_SKIN_TONE = 164;
    const FRAME_HEAD_LIGHT = 168;
    const FRAME_HEAD_FILL = 172;
    const FRAME_HEAD_VIEW = 176;
    const FRAME_NECK_AXIS = 180;
    const FRAME_NECK_CENTER = 184;
    const FRAME_NECK_FADE = 188;
    const FRAME_OUTLINE_RECTS = 192;
    const FRAME_GAZE = 204;
    const FRAME_HAIR_TO_WORLD = 208;
    const FRAME_HAIR_GRID = 224;
    const FRAME_HAIR_FINISH = 228;
    const FRAME_HAIR_STYLE = 232;
    const FRAME_EYE_AXES = 236;
    const FRAME_EYE_SPAN = 260;
    const FRAME_EYE_LIDS = 268;
    const FRAME_PAINT_OPACITY = 404;
    const FRAME_PAINT_FINISH = 408;
    const FRAME_PAINT_EXTRA = 412;
    const FRAME_PAINT_SHAPE = 416;
    const FRAME_PAINT_COLOR = 420;
    const FRAME_FACE_UPPER = 444;
    const FRAME_FACE_LOWER = 452;
    const FRAME_FACE_DETAIL = 460;
    const FRAME_LOOK = 464;
    const FRAME_HAIR_DYE = 488;
    const FRAME_EYE_LIFE = 500;
    const FRAME_BACKDROP_STOPS = 504;
    const FRAME_STUDIO = 520;
    const FRAME_HAIR_ACCENT = 524;
    const MATERIAL_FLOATS = 64;
    const MATERIAL_FACTORS = 10;
    const MATERIAL_MAPS = 4;
    const MATERIAL_TRANSFORMS = 16;
    // Where the constants have what copyMaterial has last, of an eye, and how many values that has.
    const MATERIAL_EYE = 48;
    const EYE_VALUES = 4;
    const MATERIAL_VALUES = MATERIAL_FACTORS + MATERIAL_MAPS * 6 + EYE_VALUES;

    // The poses of each clip the character's extent is taken from.
    const CLIP_BOUNDS_SAMPLES = 32;
    // How fast the camera goes after a character that a movement takes away, and how far that must be for it to be there at once.
    const FOLLOW_SECONDS = 0.35;
    const FOLLOW_JUMP = 1.0;

    // How far an eye turns by the whole of its shapes, in degrees (as measured in an export), and the furthest it
    // follows the cursor, as weights.
    const EYE_TURN_SIDE = 40.0;
    const EYE_TURN_UP = 30.0;
    const EYE_TURN_DOWN = 40.0;
    const FARTHEST_LOOK_SIDE = 0.66;
    const FARTHEST_LOOK_UP = 0.47;
    // Where the cursor is between the camera and the eyes.
    const CURSOR_DEPTH = 0.75;

    // The lens: Humanoit's default vertical field of view, in degrees.
    const FIELD_OF_VIEW = 18.0;
    const STUDIO_TANGENT = Math.tan(0.5 * FIELD_OF_VIEW * Math.PI / 180.0);
    const Z_NEAR = 0.02;

    // How far light travels under the skin: metres a unit of the scattering kernel (its reach is 2).
    const SCATTER_METRES = 0.0048;

    // humanoit_viewer.hlsl's classes of materials.
    enum MaterialClass {
        Standard = 0,
        Skin = 1,
        Eye = 2,
        Fiber = 3,
        Hair = 4,
        Fabric = 5,
        Teeth = 6,
        Lash = 7
    }

    // What a garment is made of (shaders/humanoit_viewer_cloth.hlsli).
    enum ClothKind {
        Plain = 0,
        Woven = 1,
        Upper = 2,
        Facing = 3,
        Rubber = 4,
        Thread = 5,
        Cords = 6,
        Metal = 7
    }

    // glTF's alpha modes.
    enum AlphaMode {
        Opaque = 0,
        Mask = 1,
        Blend = 2
    }

    // humanoit_viewer.hlsl's views.
    enum ViewMode {
        Full = 0,
        Clay = 1,
        Normals = 2,
        Anime = 3
    }

    enum CameraShot {
        Body = 0,
        Face = 1
    }

    // The softbox's width: the tangent of the angle it's seen at.
    const SOFTBOX_WIDTH = 0.3249197;
    // Humanoit's for an imported hairstyle: half a strand's width in metres (less than Humanoit's, for more strands), gloss, dark roots, light tips, how much
    // the strands shade each other; and the color contrast, theirs and the solid locks': the files don't have it, this is as in
    // the editor's pictures of the character this was made with.
    const STRAND_RADIUS = 0.000168;
    // How much wider the editor draws a strand than it exports it.
    const STRAND_SPREAD = 0.0000021 / 0.00000048;
    const STRAND_FINISH = [0.45, 0.32, 0.375, 0.65];
    const STRAND_CONTRAST = 1.0;
    // The indices of a span between two of a strand's points, drawn in three pieces.
    const SPAN_INDICES = 18;
    const BACKDROP_CENTER = [66, 76, 94];
    const BACKDROP_EDGE = [21, 24, 33];

    // Humanoit's Anime fill: its key light, in degrees, and what's behind it.
    const ANIME_AZIMUTH = -14.0;
    const ANIME_BACKDROP_CENTER = [51, 64, 81];
    const ANIME_BACKDROP_EDGE = [31, 35, 46];
    // From between the eyes to the middle of the skull, and the head's radius, for a character 1.69 m tall.
    const HEAD_OFFSET = [0.0, 0.04, -0.105];
    const HEAD_RADIUS = 0.135;
    // The middle and radius of the drawn head's skull, in its height.
    const DRAWN_SKULL = [0.0, 0.56, -0.01];
    const DRAWN_SKULL_RADIUS = 0.47;
    // What the camera looks at to show all of it, in its height.
    const DRAWN_MIDDLE = 0.44;
    // The drawn brows' share of the brows' color, which is their hairs'.
    const DRAWN_BROW_SHADE = 0.6;

    // -test: how much of the last frame is as red as makeup is on dark skin.
    function checkPaint(app: App, paintMin: number, paintMax: number) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const red = check.countInRange(80, 255, 0, 62, 0, 70, 0, 0, check.width, check.height);
        return check.share(red, check.width * check.height, paintMin, paintMax, "Makeup");
    }

    function brightness(rgb: int): int {
        return (rgb & 255) + ((rgb >> 8) & 255) + ((rgb >> 16) & 255);
    }

    // -test: how much of the last frame is brighter or darker than what's left and right of it, as fine relief is.
    function checkRelief(app: App, reliefMin: number, reliefMax: number) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        let rough: int = 0;
        for (let y = 0; y < check.height; y++) {
            let left = brightness(check.rgb(0, y));
            let middle = brightness(check.rgb(1, y));
            for (let x = 2; x < check.width; x++) {
                const right = brightness(check.rgb(x, y));
                const bend = 2 * middle - left - right;
                if (bend >= 3 || bend <= -3) {
                    rough++;
                }
                left = middle;
                middle = right;
            }
        }
        return check.share(rough, check.width * check.height, reliefMin, reliefMax, "Fine relief");
    }

    // -test: checks the last frame: a lit character in the middle, the backdrop in the top right corner
    // (the settings window is in the left one).
    function checkFrame(app: App, litMin: number, litMax: number, edge: int[]) {
        const check = new TestCheck(app);
        if (check.frameRead() != "") {
            return check.frameRead();
        }
        const width = check.width;
        const height = check.height;
        // The dark backdrops' colors aren't brighter than this anywhere; the light ones' all are.
        const bright = check.countInRange(110, 255, 0, 255, 0, 255, 0, 0, width, height);
        // More than the limbs left in the frame when the pose is wrong.
        const failure = check.share(bright, width * height, litMin, litMax, "Lit character");
        if (failure != "") {
            return failure;
        }
        // The backdrop's outer color, or a dark one's anything dark.
        const dark = edge[0] < 80 && edge[1] < 80 && edge[2] < 80;
        const corner = dark ? check.countInRange(0, 80, 0, 90, 0, 110, width - 16, 0, 16, 16)
            : check.countInRange(edge[0] - 30, edge[0] + 30, edge[1] - 30, edge[1] + 30, edge[2] - 30, edge[2] + 30, width - 16, 0, 16, 16);
        return check.share(corner, 256, 100.0, 100.0, "Backdrop in the corner");
    }

    function srgbToLinear(value: number) {
        const c = value / 255.0;
        return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }

    function normalize(v: number[]) {
        const scale = 1.0 / Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
        return [v[0] * scale, v[1] * scale, v[2] * scale];
    }

    function cross(a: number[], b: number[]) {
        return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    }

    function dot(a: number[], b: number[]) {
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    }

    function clamp(x: number, low: number, high: number) {
        return x < low ? low : x > high ? high : x;
    }

    function classOf(name: string, realistic: boolean): MaterialClass {
        if (name == "Character surface" || name == EDGE_SKIN) {
            return MaterialClass.Skin;
        }
        if (name == "Cornea and iris") {
            return MaterialClass.Eye;
        }
        if (name == "Eyebrows" || name == "Solid brows") {
            return MaterialClass.Fiber;
        }
        if (name == "Lashes" || name == "Solid lashes") {
            return MaterialClass.Lash;
        }
        // The last two are the editor's "Game hair" choices, "Strands" and "Closed shell".
        if (name == "Hair contour" || name == "Hair volume" || name == "Fitted cards" || name == "Hair strands"
            || name == "Hair shell") {
            return MaterialClass.Hair;
        }
        if (name == "Enamel and gums") {
            return MaterialClass.Teeth;
        }
        // The rest of a Humanoit character is what they wear.
        return realistic ? MaterialClass.Fabric : MaterialClass.Standard;
    }

    // What a part of a boot is made of; Plain: not a name of one.
    function bootPart(name: string): ClothKind {
        if (name == "upper") {
            return ClothKind.Upper;
        }
        if (name == "facing") {
            return ClothKind.Facing;
        }
        if (name == "rubber") {
            return ClothKind.Rubber;
        }
        if (name == "thread") {
            return ClothKind.Thread;
        }
        if (name == "cords") {
            return ClothKind.Cords;
        }
        return name == "hardware" ? ClothKind.Metal : ClothKind.Plain;
    }

    // Whether a material is a boot's: other garments have parts of the same names, but boots come with rubber.
    function isBoots(character: GltfCharacter, material: int, count: int) {
        let first = material;
        while (first > 0 && bootPart(character.getMaterialName(first - 1)) != ClothKind.Plain) {
            first--;
        }
        for (let m = first; m < count && bootPart(character.getMaterialName(m)) != ClothKind.Plain; m++) {
            if (character.getMaterialName(m) == "rubber") {
                return true;
            }
        }
        return false;
    }

    // What the eyes do by themselves.
    enum EyeMode {
        Still = 0,
        Glance = 1,
        FollowCursor = 2
    }

    class Settings {
        eyeMode: int = EyeMode.Glance;
        viewMode: int = ViewMode.Full;
        scattering = 1.0;
        exposure = 1.0;
        lightAngle = 0.0;
        // The realistic look's light rig (light_moods.ts), and how strong its key light, fill light, the two behind the character
        // and the light from all around are: 1 as it has them.
        mood: int = Mood.Nocturne;
        keyPower = 1.0;
        fillPower = 1.0;
        rimPower = 1.0;
        ambientPower = 1.0;
        // What is other than the rig's, and the lens.
        lights: StudioLights = new StudioLights();
        // The anime look's light above the horizon, in degrees: as in the editor's pictures of the character this was made
        // with (Humanoit's default is 45).
        lightHeight = 15.0;
        // The anime look's, Humanoit's defaults: 0 to 1.
        animeShadow = 0.5;
        animeSoftness = 0.5;
        animeWarmth = 0.5;
        animeInk = 0.5;
        animeHighlight = 0.5;
        animeBands = 0.5;
        animeDetailInk = 0.5;
        animeFaceLight = 0.5;
        // The anime look with the drawn head, for the characters it can be joined to.
        drawnHead = true;
        // and with the hair as solid locks.
        solidHair = true;
        // The realistic look with the hair as fine strands.
        fineHair = true;
        // The strands lit by RTXCR's formula, not Humanoit's.
        rtxcrHair = false;
        // Light scattered under the skin by RTXCR's diffusion profile, not Separable SSS.
        rtxcrSkin = false;
        // The garments' yarns, leather and metal, and the shade of their folds.
        clothDetail = true;
        // How strong the skin's pores and grain and the lips' folds are.
        skinDetail = 1.0;
        // How much light comes through thin skin and catches on its down.
        skinGlow = 1.0;
        // How much an expression folds and flushes the skin.
        foldDetail = 1.0;
        // How the skin looks other than the export's.
        skin: SkinLook = new SkinLook();
        // How the irises do.
        eyes: EyeLook = new EyeLook();
        // How the hair and the brows do.
        hair: HairLook = new HairLook();
        // What is painted on the face.
        makeup: Makeup = new Makeup();
        // Whether the locks and the strands move, and the breeze they do in.
        hairSways = true;
        // Whether skirts move as cloth, not with the bones.
        skirtSways = true;
        breeze = 0.25;
        shadows = true;
        turntable = false;
        // The camera goes where a movement takes the character.
        followed = true;
        idle = true;
        // One of ROUTINES, which the idle motion goes on in.
        routine: int = Routine.None;
        animation: int = 0;
        playing = true;
        speed = 1.0;
        time = 0.0;
        frameSeconds = 0.0;
        // One of body_pose.ts', for a character without a clip playing.
        bodyPose: int = PoseId.None;
        // Seconds the character has, before the first frame, to get into the pose and its hair to rest.
        settle = 0.0;
        // -expression's are there at once, and there are no movements of the eyes' own.
        stillFace = false;
        // Test mode: every frame takes as long.
        fixedStep = false;
        // Seconds the character has moved for when the first frame shows it.
        warmUp = 0.0;
        // The frame before which the back buffers are resized, -1 for none (testing that).
        resizeAt: int = -1;
    }

    // --- Camera -------------------------------------------------------------------------------

    // Orbits a point: the left button turns, the right or middle one moves it, the wheel comes closer.
    @final
    class OrbitCamera {
        target: number[] = [0.0, 1.0, 0.0];
        // How far the character has gone from where the target is on it.
        offset: number[] = [0.0, 0.0, 0.0];
        yaw = 0.0;
        pitch = 0.0;
        distance = 5.0;
        // Of half the field of view's height.
        tangent = STUDIO_TANGENT;
        // The unit axes and position update makes of them.
        right: number[] = [1.0, 0.0, 0.0];
        up: number[] = [0.0, 1.0, 0.0];
        forward: number[] = [0.0, 0.0, -1.0];
        position: number[] = [0.0, 1.0, 5.0];

        private button: int = -1;
        private mouseX = 0.0;
        private mouseY = 0.0;

        update() {
            const cp = Math.cos(this.pitch);
            const sp = Math.sin(this.pitch);
            const cy = Math.cos(this.yaw);
            const sy = Math.sin(this.yaw);
            this.forward = [-sy * cp, -sp, -cy * cp];
            this.right = [cy, 0.0, -sy];
            this.up = cross(this.right, this.forward);
            for (let i = 0; i < 3; i++) {
                this.position[i] = this.target[i] + this.offset[i] - this.forward[i] * this.distance;
            }
        }

        mouseButton(button: int, pressed: boolean) {
            if (pressed) {
                this.button = button;
            } else if (this.button == button) {
                this.button = -1;
            }
        }

        mouseMove(x: number, y: number) {
            const dx = x - this.mouseX;
            const dy = y - this.mouseY;
            this.mouseX = x;
            this.mouseY = y;
            if (this.button == MouseButton.Left) {
                this.yaw -= dx * 0.006;
                this.pitch += dy * 0.006;
                if (this.pitch > 1.5) {
                    this.pitch = 1.5;
                }
                if (this.pitch < -1.5) {
                    this.pitch = -1.5;
                }
            } else if (this.button >= 0) {
                const scale = this.distance * this.tangent * 0.0025;
                for (let i = 0; i < 3; i++) {
                    this.target[i] += (this.up[i] * dy - this.right[i] * dx) * scale;
                }
            }
        }

        // Goes after a character that is this far from its place, along the floor.
        follow(travel: number[], seconds: number) {
            const x = travel[0] - this.offset[0];
            const z = travel[2] - this.offset[2];
            const share = Math.sqrt(x * x + z * z) > FOLLOW_JUMP ? 1.0 : 1.0 - Math.exp(-seconds / FOLLOW_SECONDS);
            this.offset = [this.offset[0] + share * x, 0.0, this.offset[2] + share * z];
        }

        // Another lens: from where the target is as large as it was.
        setLens(tangent: number) {
            this.distance *= this.tangent / tangent;
            this.tangent = tangent;
        }

        zoom(notches: number) {
            this.distance *= Math.pow(0.88, notches);
            if (this.distance < 0.08) {
                this.distance = 0.08;
            }
        }

        // The view matrix (z forward), by columns.
        view(): number[] {
            const m: number[] = [];
            for (let i = 0; i < 3; i++) {
                m.push(this.right[i]);
                m.push(this.up[i]);
                m.push(this.forward[i]);
                m.push(0.0);
            }
            m.push(-dot(this.right, this.position));
            m.push(-dot(this.up, this.position));
            m.push(-dot(this.forward, this.position));
            m.push(1.0);
            return m;
        }
    }

    // --- Passes -------------------------------------------------------------------------------

    // A draw's pipelines: the cull mode, and what it does with the alpha.
    enum DrawPass {
        // Opaque and masked materials.
        Opaque = 0,
        // The opaque part of the blended ones, with depth, so that hair hides the hair behind it.
        Solid = 1,
        // Their soft edges over everything.
        Blend = 2,
        // The realistic look's brows and lashes, over the finished skin.
        Fibers = 3,
        // DLSS 5's guides: everything with depth.
        Guides = 4
    }

    @final
    class Viewer {
        private app: App;
        settings: Settings;
        rig: CharacterRig;
        face: CharacterFace;
        camera: OrbitCamera;

        // The draws, first index, index count, base vertex, material, and first matrix in the palette of each.
        private drawFirstIndex: int[] = [];
        private drawIndexCount: int[] = [];
        private drawBaseVertex: int[] = [];
        private drawMaterial: int[] = [];
        private drawFirstMatrix: int[] = [];
        // The materials' alpha modes, sidedness (0 or 1), and binding sets for the shadow and the character pass.
        private materialAlpha: int[] = [];
        private materialDoubleSided: int[] = [];
        private materialClass: int[] = [];
        private shadowSets: BindingSet[] = [];
        private characterSets: BindingSet[] = [];
        // The left and the right eye in another color than the export's: their textures, the character pass' binding sets with
        // them (the left one's of a material at eyeSetOf, -1 for other materials), and which draws are right of the middle.
        private eyePainter: EyePainter = new EyePainter();
        private eyeTextures: TextureHandle[] = [];
        private eyeSets: BindingSet[] = [];
        private eyeSetOf: int[] = [];
        private drawIsRight: boolean[] = [];

        // The drawn head, if the character can have one, its buffers, and its pipelines: skin, eyes, lines and mouth.
        private drawnHead: DrawnHead[] = [];
        // The export's color of its brows, linear.
        private drawnBrows: number[] = [];
        private drawnVertices: BufferHandle;
        private drawnIndices: BufferHandle;
        private drawnOutlines: BufferHandle;
        private drawnLayout: BindingLayoutHandle;
        private drawnInputLayout: InputLayoutHandle;
        private drawnSet: BindingSet;
        private drawnVS: ShaderHandle;
        private drawnInkVS: ShaderHandle;
        private drawnPS: ShaderHandle[] = [];
        private drawnPipelines: GraphicsPipelineHandle[] = [];

        // The hair's solid locks: their buffers, their matrix in the palette, how many triangles' indices they have (0 if
        // there are none), and their pipelines: the locks', then their contour's.
        private hairVertices: BufferHandle;
        private hairIndices: BufferHandle;
        private hairMatrix: int = 0;
        private strandRadius = STRAND_RADIUS;
        private strandContrast = STRAND_CONTRAST;
        private hairIndexCount: int = 0;
        private hairLayout: BindingLayoutHandle;
        private hairInputLayouts: InputLayoutHandle[] = [];
        private hairSet: BindingSet;
        private hairVS: ShaderHandle[] = [];
        private hairPS: ShaderHandle[] = [];
        private hairPipelines: GraphicsPipelineHandle[] = [];
        // The hair's fine strands (none or one), which share the solid locks' matrix.
        private strands: HairStrands[] = [];
        // How the solid locks (none or one) and the strands' cards move, and by how much they have.
        private lockMotion: HairMotion[] = [];
        private cardMotion: HairMotion[] = [];
        // The skirts, if the clothes have any.
        private skirtMotion: SkirtMotion[] = [];
        private lockOffsets: BufferHandle;
        private cardOffsets: BufferHandle;
        private strandVolume: TextureHandle;
        private strandOrder: BufferHandle;
        private strandIndices: BufferHandle;
        private strandLayout: BindingLayoutHandle;
        private strandSet: BindingSet;
        private strandVS: ShaderHandle;
        private strandPS: ShaderHandle;
        private strandPipeline: GraphicsPipelineHandle;
        // The same lit by RTXCR's formula, in builds that have it.
        private rtxcrStrandVS: ShaderHandle;
        private rtxcrStrandPipeline: GraphicsPipelineHandle;
        private rtxcrScatterPS: ShaderHandle;
        private rtxcrScatterPipeline: GraphicsPipelineHandle;
        private fiberPS: ShaderHandle;
        private fiberPipeline: GraphicsPipelineHandle;
        private strandFramebuffer: FramebufferHandle;
        private msStrands: TextureHandle;
        private strandColor: TextureHandle;

        // What a seated character sits on (none or one).
        private seat: StudioSeat[] = [];
        private seatVertices: BufferHandle;
        private seatMorphs: BufferHandle;
        private seatIndices: BufferHandle;
        private seatPalette: BufferHandle;
        private seatIndexCount: int = 0;
        private seatShadowSet: BindingSet;
        private seatSet: BindingSet;

        private vertexBuffer: BufferHandle;
        private morphBuffer: BufferHandle;
        private indexBuffer: BufferHandle;
        private paletteBuffer: BufferHandle;
        private frameBuffer: BufferHandle;
        private frameConstants: f32[] = [];
        private shadowMap: TextureHandle;
        private shadowFramebuffer: FramebufferHandle;

        private backdropVS: ShaderHandle;
        private backdropPS: ShaderHandle;
        private characterVS: ShaderHandle;
        private characterPS: ShaderHandle;
        private animePS: ShaderHandle;
        private screenVS: ShaderHandle;
        private scatterPS: ShaderHandle;
        private compositePS: ShaderHandle;
        private inputLayout: InputLayoutHandle;
        private characterLayout: BindingLayoutHandle;
        private postLayout: BindingLayoutHandle;
        // Culling back faces, then double sided.
        private shadowPipelines: GraphicsPipelineHandle[] = [];
        private linearClamp: SamplerHandle;

        // The makeup's masks, and whether the character's face can wear it.
        private makeupMasks: MakeupMasks = new MakeupMasks();
        private makeupTexture: TextureHandle;
        private foundationTexture: TextureHandle;
        private takesMakeup = false;
        // The skin's linear color as the export has it; how high the eyes' corners are without an expression, and how long a
        // millimetre of Humanoit's is.
        private skinTone: f32[] = [0.72, 0.444, 0.338];
        private eyeRow = 0.0;
        private eyeMillimetre = 0.0;

        // The skin's finest relief: the pores, the grain and the lips. Painted once it's seen.
        private hasSkin = false;
        private hasRelief = false;
        private poresTexture: TextureHandle;
        private grainTexture: TextureHandle;
        private lipsTexture: TextureHandle;

        // Frame-sized, made on the first frame and again after a resize.
        private targets: ResourceHandle[] = [];
        private targetWidth: int = 0;
        private targetHeight: int = 0;
        private msColor: TextureHandle;
        private msDiffuse: TextureHandle;
        private msDepth: TextureHandle;
        private color: TextureHandle;
        private diffuse: TextureHandle;
        private characterFramebuffer: FramebufferHandle;
        // The scattering's two passes: across into the first, down into the second.
        private scatterFramebuffers: FramebufferHandle[] = [];
        private scatterSets: BindingSet[] = [];
        private compositeSet: BindingSet;
        private backdropPipeline: GraphicsPipelineHandle;
        // By draw pass, single sided then double sided: the realistic look's, then the anime look's.
        private characterPipelines: GraphicsPipelineHandle[] = [];
        private scatterPipeline: GraphicsPipelineHandle;
        private compositePipeline: GraphicsPipelineHandle;

        // -dlss5: DLSS 5 over the finished image, and what draws that for it.
        dlss5: Dlss5 | null = null;
        private shadowLayout: BindingLayoutHandle;
        private enhancedPipeline: GraphicsPipelineHandle;

        // The character's box in the file's pose, and the middle of the eyes (or where the face would be).
        private boundsMin: number[] = [1.0e30, 1.0e30, 1.0e30];
        private boundsMax: number[] = [-1.0e30, -1.0e30, -1.0e30];
        private faceCenter: number[] = [0.0, 0.0, 0.0];
        // The middle of the skull, attached to the head.
        private headCenter: number[] = [0.0, 0.0, 0.0];
        // An eye's, as copied for the constants.
        private eyeValues: f32[] = [];
        // The middle of the eyes and points a meter to the character's left, above and ahead of it, attached to the head.
        private eyeFrame: number[][] = [];
        // The cursor, in the window's width and height from its top left; outside of it, there's none.
        cursorX = -1.0;
        cursorY = -1.0;

        constructor(app: App, settings: Settings) {
            this.app = app;
            this.settings = settings;
            this.camera = new OrbitCamera();
            this.compositeSet = new BindingSet(null);
            this.drawnSet = new BindingSet(null);
            this.hairSet = new BindingSet(null);
            this.strandSet = new BindingSet(null);
            this.seatShadowSet = new BindingSet(null);
            this.seatSet = new BindingSet(null);
            for (let i = 0; i < EYE_FLOATS; i++) {
                this.eyeValues.push(0.0);
            }
            for (let i = 0; i < FRAME_FLOATS; i++) {
                this.frameConstants.push(0.0);
            }
        }

        // Before init: whether DLSS 5 is asked for.
        wantsDlss5 = false;

        // Before init: an FBX file, or a folder or an archive of them, with movements for the character; or none.
        motionPath = "";

        init(scenePath: string) {
            const shader = "humanoit_viewer.hlsl";
            const postShader = "humanoit_viewer_post.hlsl";
            const shadowVS = this.app.createShader(shader, "shadow_vs", ShaderType.Vertex);
            const shadowPS = this.app.createShader(shader, "shadow_ps", ShaderType.Pixel);
            this.characterVS = this.app.createShader(shader, "character_vs", ShaderType.Vertex);
            this.characterPS = this.app.createShader(shader, "character_ps", ShaderType.Pixel);
            this.animePS = this.app.createShader("humanoit_viewer_anime.hlsl", "anime_ps", ShaderType.Pixel);
            const drawnShader = "humanoit_viewer_drawn.hlsl";
            this.drawnVS = this.app.createShader(drawnShader, "drawn_vs", ShaderType.Vertex);
            this.drawnInkVS = this.app.createShader(drawnShader, "drawn_ink_vs", ShaderType.Vertex);
            this.drawnPS.push(this.app.createShader(drawnShader, "drawn_skin_ps", ShaderType.Pixel));
            this.drawnPS.push(this.app.createShader(drawnShader, "drawn_eye_ps", ShaderType.Pixel));
            this.drawnPS.push(this.app.createShader(drawnShader, "drawn_ink_ps", ShaderType.Pixel));
            const hairShader = "humanoit_viewer_hair.hlsl";
            this.hairVS.push(this.app.createShader(hairShader, "hair_vs", ShaderType.Vertex));
            this.hairVS.push(this.app.createShader(hairShader, "hair_ink_vs", ShaderType.Vertex));
            this.hairPS.push(this.app.createShader(hairShader, "hair_ps", ShaderType.Pixel));
            this.hairPS.push(this.app.createShader(hairShader, "hair_ink_ps", ShaderType.Pixel));
            this.strandVS = this.app.createShader("humanoit_viewer_strands.hlsl", "strand_vs", ShaderType.Vertex);
            this.fiberPS = this.app.createShader("humanoit_viewer.hlsl", "fiber_ps", ShaderType.Pixel);
            this.strandPS = this.app.createShader("humanoit_viewer_strands.hlsl", "strand_ps", ShaderType.Pixel);
            this.backdropVS = this.app.createShader(shader, "backdrop_vs", ShaderType.Vertex);
            this.backdropPS = this.app.createShader(shader, "backdrop_ps", ShaderType.Pixel);
            this.screenVS = this.app.createShader(postShader, "screen_vs", ShaderType.Vertex);
            this.scatterPS = this.app.createShader(postShader, "scatter_ps", ShaderType.Pixel);
            this.compositePS = this.app.createShader(postShader, "composite_ps", ShaderType.Pixel);
            if (!shadowVS || !shadowPS || !this.characterVS || !this.characterPS || !this.animePS || !this.backdropVS || !this.backdropPS
                || !this.screenVS || !this.scatterPS || !this.compositePS || !this.drawnVS || !this.drawnInkVS || !this.drawnPS[0]
                || !this.drawnPS[1] || !this.drawnPS[2] || !this.hairVS[0] || !this.hairVS[1] || !this.hairPS[0] || !this.hairPS[1]
                || !this.strandVS || !this.strandPS || !this.fiberPS) {
                return false;
            }
            if (GltfTools.hasRtxcrHair()) {
                this.rtxcrStrandVS = this.app.createShader("humanoit_viewer_rtxcr.hlsl", "strand_vs", ShaderType.Vertex);
                this.rtxcrScatterPS = this.app.createShader("humanoit_viewer_rtxcr_skin.hlsl", "scatter_ps", ShaderType.Pixel);
                if (!this.rtxcrStrandVS || !this.rtxcrScatterPS) {
                    return false;
                }
            }

            const shared = GltfCharacter.load(scenePath);
            if (shared == null) {
                console.log(`Cannot load the character ${scenePath}`);
                return false;
            }
            const character = shared.value;
            measureCharacter(character);
            if (!character.finishTextures()) {
                console.log(`Cannot load the character ${scenePath}`);
                return false;
            }
            this.createSkirt(character);
            const ownClips = character.getCount(GltfCharacterCount.Animations);
            this.rig = new CharacterRig(character);
            if (this.motionPath != "" && this.rig.addMotions(character, this.motionPath) == 0) {
                console.log(`No movements for the character in ${this.motionPath}`);
                return false;
            }
            this.face = new CharacterFace(shared);
            if (ownClips == 0) {
                this.settings.animation = -1;
            }

            const shadowInputLayout = this.createCharacterInputLayout(shadowVS, false);
            this.inputLayout = this.createCharacterInputLayout(this.characterVS, true);

            const shadowLayout = this.createCharacterLayout(false);
            this.shadowLayout = shadowLayout;
            this.characterLayout = this.createCharacterLayout(true);
            const postLayoutDesc = BindingLayoutDesc.create();
            postLayoutDesc.layoutPushConstants(0, 16);
            postLayoutDesc.layoutTextureSRV(0);
            postLayoutDesc.layoutTextureSRV(1);
            postLayoutDesc.layoutTextureSRV(2);
            postLayoutDesc.layoutSampler(0);
            this.postLayout = this.app.createBindingLayout(postLayoutDesc, ShaderType.All);

            // Donut's common passes, behind the common samplers, use a command list of their own: before ours.
            this.linearClamp = this.app.getCommonSampler(CommonSampler.LinearClamp);

            this.shadowMap = this.app.createDepthTexture(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, Format.D32, 1.0, "Shadow Map");
            this.shadowFramebuffer = this.app.createDepthFramebuffer(this.shadowMap);
            for (let sides = 0; sides < 2; sides++) {
                const desc = GraphicsPipelineDesc.create(shadowVS, shadowPS);
                desc.setInputLayout(shadowInputLayout);
                desc.addBindingLayout(shadowLayout);
                desc.setDepthState(1, 1, ComparisonFunc.Less);
                desc.setDepthBias(0, 0.0, 1.5);
                desc.setRasterState(sides == 0 ? CullMode.Back : CullMode.None, FillMode.Solid, 1);
                this.shadowPipelines.push(this.app.createGraphicsPipelineFromDesc(desc, this.shadowFramebuffer));
            }

            this.frameBuffer = this.app.createVolatileConstantBuffer(FRAME_FLOATS * 4, "Frame Constants");
            this.paletteBuffer = this.app.createStructuredBuffer(16, this.rig.matrixCount * 4, "Matrix Palette");

            this.createDrawnHead(character);
            const commandList = this.app.createCommandList();
            commandList.open();
            this.uploadDrawnHead(commandList);
            this.createHair(commandList, character);
            this.createMakeup(character);
            this.vertexBuffer = this.app.createStaticVertexBuffer(commandList, character.getVertices(),
                character.getCount(GltfCharacterCount.Vertices) * VERTEX_SIZE, "Character Vertices");
            const morphBytes = character.getCount(GltfCharacterCount.Vertices) * MORPH_SIZE;
            this.morphBuffer = this.app.createDynamicVertexBuffer(morphBytes, "Expressions");
            commandList.writeBuffer(this.morphBuffer, character.getMorphs(0), morphBytes);
            this.indexBuffer = this.app.createStaticIndexBuffer(commandList, character.getIndices(),
                character.getCount(GltfCharacterCount.Indices) * 4, "Character Indices");
            this.createMaterials(commandList, character, shadowLayout);
            commandList.close();
            this.app.executeCommandList(commandList);
            this.app.waitForIdle();
            this.app.releaseResource(commandList.handle);

            if (this.wantsDlss5) {
                this.createDlss5(morphBytes);
            }
            this.addDraws(character);
            console.log(`${scenePath}: ${character.getCount(GltfCharacterCount.Vertices)} vertices, ${this.drawIndexCount.length} draws, ${this.rig.nodesFirstMatrix} joints, ${this.rig.animationNames.length} clips, ${this.face.names.length} expressions`);
            character.releaseUploads();
            this.frameShot(CameraShot.Body);

            const pass = this.app.addPass();
            pass.setKeyboardCallback(this.onKey);
            pass.setMousePosCallback(this.onMousePos);
            pass.setMouseButtonCallback(this.onMouseButton);
            pass.setMouseScrollCallback(this.onMouseScroll);
            pass.setAnimateCallback(this.onAnimate);
            pass.setBackBufferResizingCallback(this.onBackBufferResizing);
            pass.setRenderCallback(this.onRender);
            return true;
        }

        // DLSS 5, and the buffers that move what's drawn. Throws if it isn't to be had.
        private createDlss5(morphBytes: int) {
            const dlss5 = new Dlss5(this.app);
            dlss5.init(this.backdropVS, VERTEX_SIZE, MORPH_SIZE);
            dlss5.keep(MovedBy.Palette, this.paletteBuffer, this.rig.matrixCount * MATRIX_SIZE, false);
            dlss5.keep(MovedBy.Morphs, this.morphBuffer, morphBytes, true);
            if (this.seat.length > 0) {
                dlss5.keep(MovedBy.Seat, this.seatPalette, MATRIX_SIZE, false);
            }
            if (this.lockMotion.length > 0) {
                dlss5.keep(MovedBy.Locks, this.lockOffsets, this.lockMotion[0].offsets.length * 4, false);
            }
            if (this.cardMotion.length > 0) {
                dlss5.keep(MovedBy.Cards, this.cardOffsets, this.cardMotion[0].offsets.length * 4, false);
            }
            if (this.drawnHead.length > 0) {
                dlss5.keep(MovedBy.DrawnHead, this.drawnVertices, this.drawnHead[0].vertexCount * VERTEX_FLOATS * 4, true);
            }
            this.dlss5 = dlss5;
        }

        // The draw of the skin along the shorts' edges, -1 without any.
        private edgeDraw: int = -1;
        // 1 if the viewer has put shorts under a skirt.
        shortsAdded: int = 0;

        // Whether the clothes have a skirt that moves.
        hasSkirt(): boolean {
            return this.skirtMotion.length > 0;
        }

        private createSkirt(character: GltfCharacter) {
            const motion = new SkirtMotion();
            if (!motion.build(character)) {
                return;
            }
            console.log(`Skirt: a net of ${motion.cloth.free.length} points and ${motion.cloth.lengths.length} links`);
            this.shortsAdded = addShorts(character, motion.cloth) ? 1 : 0;
            console.log(`Under the skirt: ${this.shortsAdded == 1 ? "shorts added" : "nothing added"}`);
            this.skirtMotion.push(motion);
        }

        // Moves the skirts by a frame's seconds. On a seat their bones have them.
        private swingSkirt(seconds: number, breeze: number) {
            if (this.hasSkirt()) {
                const settings = this.settings;
                this.skirtMotion[0].update(this.rig, seconds, breeze, settings.skirtSways && !this.rig.isSeated(),
                    settings.stillFace);
            }
        }

        // Whether the character's own head gives way to the drawn one.
        private drawsHead(): boolean {
            return this.settings.viewMode == ViewMode.Anime && this.settings.drawnHead && this.drawnHead.length > 0;
        }

        hasDrawnHead(): boolean {
            return this.drawnHead.length > 0;
        }

        // Makes the drawn head, if the character's skin and skeleton are as Humanoit's.
        private createDrawnHead(character: GltfCharacter) {
            if (this.rig.head < 0 || this.rig.neck < 0) {
                return;
            }
            const draw: int[] = [0, 0, 0, 0, 0, 0];
            const factors: f32[] = [];
            for (let i = 0; i < MATERIAL_VALUES; i++) {
                factors.push(0.0);
            }
            const state: int[] = [0, 0, 0, 0, 0, 0];
            const brows: number[] = [0.0561, 0.0185, 0.0232];
            let body: int = -1;
            let bodies: int = 0;
            let bodyMatrix: int = 0;
            for (let d = 0; d < character.getCount(GltfCharacterCount.Draws); d++) {
                character.copyDraw(d, Ref(draw[0]));
                const name = character.getMaterialName(draw[2]);
                if (name == "Eyebrows") {
                    character.copyMaterial(draw[2], Ref(factors[0]), Ref(state[0]));
                    for (let k = 0; k < 3; k++) {
                        brows[k] = factors[k] * DRAWN_BROW_SHADE;
                    }
                } else if (name == "Character surface" && draw[1] >= 0) {
                    body = d;
                    bodies++;
                    bodyMatrix = this.rig.skinFirstMatrix[draw[1]];
                }
            }
            if (bodies != 1) {
                return;
            }
            const box: f32[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
            character.copyDrawBounds(body, Ref(this.rig.palette[0]), bodyMatrix, Ref(box[0]));
            this.drawnBrows = brows;
            const head = new DrawnHead(character, this.rig, body, bodyMatrix, box[4], brows);
            if (!head.ready) {
                console.log("The character's neck can't be cut for the drawn head");
                return;
            }
            this.drawnHead.push(head);
        }

        private uploadDrawnHead(commandList: CommandList) {
            const layout = BindingLayoutDesc.create();
            layout.layoutVolatileConstantBuffer(0);
            layout.layoutPushConstants(2, 16);
            layout.layoutStructuredBufferSRV(0);
            this.drawnLayout = this.app.createBindingLayout(layout, ShaderType.All);
            const input = InputLayoutDesc.create();
            input.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, VERTEX_FLOATS * 4);
            input.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, VERTEX_FLOATS * 4);
            input.addVertexAttribute("VALUES", Format.RGBA32_FLOAT, 24, 0, VERTEX_FLOATS * 4);
            this.drawnInputLayout = this.app.createInputLayout(input, this.drawnVS);
            for (const head of this.drawnHead) {
                this.drawnVertices = this.app.createDynamicVertexBuffer(head.vertexCount * VERTEX_FLOATS * 4, "Drawn Head");
                this.drawnIndices = this.app.createStaticIndexBuffer(commandList, Ref(head.indices[0]), head.indices.length * 4,
                    "Drawn Head Indices");
                this.drawnOutlines = this.app.createStructuredBuffer(16, DRAWN_SHELLS * OUTLINE_SAMPLES, "Drawn Head Outlines");
                const desc = BindingSetDesc.create();
                desc.bindEntireConstantBuffer(0, this.frameBuffer);
                desc.bindPushConstants(2, 16);
                desc.bindStructuredBufferSRV(0, this.drawnOutlines);
                this.drawnSet = this.app.createBindingSetForLayout(desc, this.drawnLayout);
            }
        }

        // Whether the hair is drawn as solid locks in place of its cards.
        // Whether the hair is drawn by the lock, not as the export's cards or shell.
        hasLocks(): boolean {
            return this.drawsLocks() || this.drawsStrands();
        }

        private drawsLocks(): boolean {
            return this.settings.viewMode == ViewMode.Anime && this.settings.solidHair && this.hairIndexCount > 0;
        }

        // Whether it is as fine strands.
        private drawsStrands(): boolean {
            const view = this.settings.viewMode;
            return (view == ViewMode.Full || view == ViewMode.Clay) && this.settings.fineHair && this.strands.length > 0;
        }

        // Whether brows and lashes are blended over the finished skin.
        private drawsFibersOver(): boolean {
            const view = this.settings.viewMode;
            return view == ViewMode.Full || view == ViewMode.Clay;
        }

        // Whether there are draws of a kind of material.
        hasClass(materialClass: MaterialClass): boolean {
            for (let d = 0; d < this.drawMaterial.length; d++) {
                if (this.materialClass[this.drawMaterial[d]] == materialClass) {
                    return true;
                }
            }
            return false;
        }

        hasFineHair(): boolean {
            return this.strands.length > 0;
        }

        hasGarments(): boolean {
            return this.materialClass.indexOf(MaterialClass.Fabric) >= 0;
        }

        // Whether there is a face for makeup, and it's seen: the drawn head has none.
        hasMakeup(): boolean {
            return this.takesMakeup;
        }

        wearsMakeup(): boolean {
            return this.takesMakeup && this.settings.makeup.isOn() && !this.drawsHead() && this.settings.viewMode != ViewMode.Clay
                && this.settings.viewMode != ViewMode.Normals;
        }

        // Finds the lids around the eyes and the face the makeup goes on, before its vertices are uploaded.
        private createMakeup(character: GltfCharacter) {
            const tone: f32[] = [0.0, 0.0, 0.0];
            const meshes = new FaceMeshes(character);
            const lidded = this.face.lids.find(meshes);
            if (lidded > 0) {
                console.log(`Eyes: ${lidded} with lids`);
            }
            this.takesMakeup = placeMakeup(character, meshes, this.face.lids, tone);
            if (this.takesMakeup && tone[0] > 0.0) {
                this.skinTone = tone;
                this.settings.skin.matchSkin(tone[0], tone[1], tone[2]);
                this.matchFoundation();
            }
            if (this.takesMakeup) {
                const eye = this.eyeValues;
                this.face.copyEye(0, eye);
                this.eyeRow = 0.5 * (eye[12] + eye[12 + LID_PLACES - 1]);
                this.eyeMillimetre = eye[11];
            }
            this.makeupTexture = this.takesMakeup
                ? this.app.createTextureWithLevels(MAKEUP_SIZE, MAKEUP_SIZE, levelCount(MAKEUP_SIZE, MAKEUP_SIZE), Format.RGBA8_UNORM, "Makeup")
                : this.app.createTextureWithLevels(1, 1, 1, Format.RGBA8_UNORM, "No Makeup");
            this.foundationTexture = this.takesMakeup
                ? this.app.createTextureWithLevels(FOUNDATION_SIZE, FOUNDATION_SIZE, levelCount(FOUNDATION_SIZE, FOUNDATION_SIZE),
                    Format.RGBA8_UNORM, "Foundation")
                : this.makeupTexture;
        }

        // The foundation in the color the skin has, as the export's or with another tone.
        matchFoundation() {
            const gain = this.settings.skin.gain();
            this.settings.makeup.matchSkin(this.skinTone[0] * gain[0], this.skinTone[1] * gain[1], this.skinTone[2] * gain[2]);
        }

        private createRelief(name: string, width: int, height: int): TextureHandle {
            const columns = this.hasSkin ? width : 1;
            const rows = this.hasSkin ? height : 1;
            return this.app.createTextureWithLevels(columns, rows, levelCount(columns, rows), Format.RGBA8_UNORM, name);
        }

        hasSkinDetail(): boolean {
            return this.hasSkin;
        }

        // Whether expressions fold the skin: on a face that has some.
        hasFolds(): boolean {
            return this.takesMakeup && this.face.hasPresets();
        }

        // What the expression does to the skin, into the constants; false if nothing.
        private updateFolds(): boolean {
            const c = this.frameConstants;
            const settings = this.settings;
            c[FRAME_FACE_DETAIL + 2] = 0.0;
            c[FRAME_FACE_DETAIL + 3] = 0.0;
            if (!this.hasFolds() || settings.foldDetail <= 0.0 || settings.viewMode == ViewMode.Anime || settings.viewMode == ViewMode.Clay) {
                return false;
            }
            const sides = ["Left", "Right"];
            let moves = false;
            for (let side = 0; side < 2; side++) {
                const parts = new SkinResponse(this.face, sides[side]).parts;
                for (let i = 0; i < 4; i++) {
                    c[FRAME_FACE_UPPER + side * 4 + i] = parts[i];
                    c[FRAME_FACE_LOWER + side * 4 + i] = parts[4 + i];
                }
                c[FRAME_FACE_DETAIL + side] = parts[8];
                for (let i = 0; i < parts.length; i++) {
                    moves = moves || parts[i] > 0.0;
                }
            }
            if (moves) {
                c[FRAME_FACE_DETAIL + 2] = settings.foldDetail;
                c[FRAME_FACE_DETAIL + 3] = settings.foldDetail;
            }
            return moves;
        }

        // The strength of the skin's relief, into the constants, and the relief to the GPU.
        private updateRelief(commandList: CommandList) {
            const settings = this.settings;
            const seen = this.hasSkin && settings.skinDetail > 0.0 && settings.viewMode != ViewMode.Anime && settings.viewMode != ViewMode.Clay;
            this.frameConstants[FRAME_SKIN_DETAIL] = seen ? settings.skinDetail : 0.0;
            const folds = this.updateFolds();
            const look = settings.skin.skinLook(this.eyeRow, this.eyeMillimetre);
            for (let i = 0; i < SKIN_LOOK_FLOATS; i++) {
                this.frameConstants[FRAME_LOOK + i] = look[i];
            }
            if ((seen || folds || (this.hasSkin && look[3] > 0.0)) && !this.hasRelief) {
                writeLevels(commandList, this.poresTexture, paintPores(), PORES_SIZE, PORES_SIZE);
                writeLevels(commandList, this.grainTexture, paintGrain(), GRAIN_SIZE, GRAIN_SIZE);
                writeLevels(commandList, this.lipsTexture, paintLipSurface(), LIPS_WIDTH, LIPS_HEIGHT);
                this.hasRelief = true;
            }
        }

        private setPaintColor(paint: int, r: number, g: number, b: number) {
            const at = FRAME_PAINT_COLOR + paint * 4;
            this.frameConstants[at] = r;
            this.frameConstants[at + 1] = g;
            this.frameConstants[at + 2] = b;
        }

        // The eyes in the colors they're set to, to the GPU, if they're seen.
        private updateEyeColors(commandList: CommandList) {
            const settings = this.settings;
            if (settings.eyes.color == 0 || this.eyeTextures.length == 0 || this.drawsHead() || settings.viewMode == ViewMode.Normals
                || settings.viewMode == ViewMode.Clay) {
                return;
            }
            const gain = settings.skin.gain();
            const tone: number[] = [];
            for (let i = 0; i < 3; i++) {
                tone.push(this.skinTone[i] * gain[i]);
            }
            this.eyePainter.upload(commandList, settings.eyes, tone, this.eyeTextures[0], this.eyeTextures[1]);
        }

        // The makeup, into the constants, and its masks to the GPU.
        private updateMakeup(commandList: CommandList) {
            const c = this.frameConstants;
            const makeup = this.settings.makeup;
            c[FRAME_PAINT_SHAPE + 2] = 0.0;
            if (!this.wearsMakeup()) {
                return;
            }
            this.makeupMasks.upload(commandList, makeup, this.makeupTexture, this.foundationTexture);
            c[FRAME_PAINT_SHAPE] = makeup.eyeEdge;
            c[FRAME_PAINT_SHAPE + 1] = makeup.linerStrength;
            c[FRAME_PAINT_SHAPE + 2] = 1.0;
            c[FRAME_PAINT_OPACITY] = makeup.foundation ? makeup.foundationOpacity : 0.0;
            c[FRAME_PAINT_OPACITY + 1] = makeup.eyeOpacity;
            c[FRAME_PAINT_OPACITY + 2] = makeup.blushOpacity;
            c[FRAME_PAINT_OPACITY + 3] = makeup.lipOpacity;
            c[FRAME_PAINT_FINISH] = makeup.foundationRoughness;
            c[FRAME_PAINT_FINISH + 1] = makeup.eyeRoughness;
            c[FRAME_PAINT_FINISH + 2] = makeup.blushRoughness;
            c[FRAME_PAINT_FINISH + 3] = makeup.lipRoughness;
            c[FRAME_PAINT_EXTRA] = makeup.foundation ? makeup.concealer : 0.0;
            c[FRAME_PAINT_EXTRA + 1] = makeup.eyeMetal;
            c[FRAME_PAINT_EXTRA + 2] = makeup.lipMetal;
            c[FRAME_PAINT_EXTRA + 3] = makeup.concealerRoughness;
            const colors: f32[][] = [makeup.foundationColor, makeup.blushColor, makeup.eyeColor, makeup.linerColor, makeup.lipColor];
            for (let i = 0; i < colors.length; i++) {
                const color = colors[i];
                const r = srgbToLinear(color[0] * 255.0);
                const g = srgbToLinear(color[1] * 255.0);
                const b = srgbToLinear(color[2] * 255.0);
                this.setPaintColor(i == 0 ? 0 : i + 1, r, g, b);
                if (i == 0) {
                    // Humanoit's concealer for a foundation.
                    const lighter = shiftColor(r, g, b, 0.0, 0.17);
                    this.setPaintColor(1, lighter[0], lighter[1], lighter[2]);
                }
            }
        }

        hasSolidHair(): boolean {
            return this.hairIndexCount > 0;
        }

        // Makes solid locks and fine strands of the hair cards or the editor's own strands, if they are as Humanoit's.
        private createHair(commandList: CommandList, character: GltfCharacter) {
            const layout = BindingLayoutDesc.create();
            layout.layoutVolatileConstantBuffer(0);
            layout.layoutStructuredBufferSRV(0);
            this.hairLayout = this.app.createBindingLayout(layout, ShaderType.All);
            const size = HAIR_VERTEX_FLOATS * 4;
            for (let i = 0; i < 2; i++) {
                const input = InputLayoutDesc.create();
                input.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, size);
                input.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, size);
                if (i == 0) {
                    input.addVertexAttribute("MIDDLE", Format.RGB32_FLOAT, 24, 0, size);
                }
                input.addVertexAttribute("COLOR", Format.RGB32_FLOAT, 36, 0, size);
                input.addVertexAttribute("VALUES", Format.RGBA32_FLOAT, 48, 0, size);
                input.addVertexAttribute("GROWTH", Format.RG32_FLOAT, 64, 0, size);
                this.hairInputLayouts.push(this.app.createInputLayout(input, this.hairVS[i]));
            }
            const strandLayout = BindingLayoutDesc.create();
            strandLayout.layoutVolatileConstantBuffer(0);
            for (let i = 0; i < 4; i++) {
                strandLayout.layoutStructuredBufferSRV(i);
            }
            strandLayout.layoutTextureSRV(4);
            strandLayout.layoutStructuredBufferSRV(5);
            strandLayout.layoutStructuredBufferSRV(6);
            strandLayout.layoutSampler(0);
            this.strandLayout = this.app.createBindingLayout(strandLayout, ShaderType.All);
            this.strandVolume = this.app.createVolumeTexture(1, 1, 1, Format.RGBA8_UNORM, false, "No Hair Density");
            const empty: int[] = [0];
            commandList.writeVolumeTexture(this.strandVolume, Ref(empty[0]), 4, 4);

            const draw: int[] = [0, 0, 0, 0, 0, 0];
            let body: int = -1;
            let bodyMatrix: int = 0;
            for (let d = 0; d < character.getCount(GltfCharacterCount.Draws); d++) {
                character.copyDraw(d, Ref(draw[0]));
                if (character.getMaterialName(draw[2]) == "Character surface" && draw[1] >= 0) {
                    body = d;
                    bodyMatrix = this.rig.skinFirstMatrix[draw[1]];
                }
            }
            for (let d = 0; d < character.getCount(GltfCharacterCount.Draws); d++) {
                character.copyDraw(d, Ref(draw[0]));
                // Cards hang from the head's node, the editor's strands from its joint.
                if (character.getMaterialName(draw[2]) != (draw[1] < 0 ? "Fitted cards" : "Hair strands")) {
                    continue;
                }
                const mesh = new CharacterMesh(character, d);
                mesh.readVertices(character);
                const sample = new HairSample(mesh, baseColorOf(character, draw[2]), draw[1] >= 0, HAIR_STRANDS, false);
                const strands: int = sample.cards.length;
                if (strands == 0) {
                    continue;
                }
                if (!growsFromScalp(sample.points, strands)) {
                    console.log("The hair isn't where Humanoit's is: it stays as it is");
                    return;
                }
                const own = sample.ribbonRadius > 0.0;
                if (own) {
                    // The locks take the cards' brighter colors.
                    for (let i = 0; i < sample.colors.length; i++) {
                        sample.colors[i] = sample.colors[i] * CARD_GAIN;
                    }
                }
                this.hairMatrix = own ? this.rig.skinFirstMatrix[draw[1]] + sample.ribbonJoint : this.rig.nodesFirstMatrix + draw[0];
                let scalp = floatZeros(SCALP_WIDTH * SCALP_HEIGHT);
                if (body >= 0) {
                    const skin = new CharacterMesh(character, body);
                    skin.readVertices(character);
                    scalp = scalpRadii(skin, this.rig.palette, bodyMatrix, this.hairMatrix);
                }
                const torso = torsoRadii(character, this.rig.palette, this.rig.skinFirstMatrix);
                this.createStrands(commandList, new HairSample(mesh, baseColorOf(character, draw[2]), own, FINE_STRANDS, true), scalp, torso);
                if (body < 0) {
                    return;
                }
                const hair = new HairLocks(sample.points, sample.colors, sample.cards, scalp);
                console.log(`Solid hair: ${hair.lockCount} locks of ${strands} strands`);
                this.hairVertices = this.app.createStaticVertexBuffer(commandList, Ref(hair.vertices[0]), hair.vertices.length * 4,
                    "Solid Hair");
                this.hairIndices = this.app.createStaticIndexBuffer(commandList, Ref(hair.indices[0]), hair.indices.length * 4,
                    "Solid Hair Indices");
                this.hairIndexCount = hair.indices.length;
                this.lockMotion.push(new HairMotion(hair.centers, scalp, torso, this.rig, this.hairMatrix));
                this.lockOffsets = this.app.createStructuredBuffer(16, hair.lockCount * STATIONS, "Lock Offsets");
                const set = BindingSetDesc.create();
                set.bindEntireConstantBuffer(0, this.frameBuffer);
                set.bindStructuredBufferSRV(0, this.lockOffsets);
                this.hairSet = this.app.createBindingSetForLayout(set, this.hairLayout);
                return;
            }
        }

        // The fine strands of the hair.
        private createStrands(commandList: CommandList, sample: HairSample, scalp: f32[], torso: f32[]) {
            const own = sample.ribbonRadius > 0.0;
            if (own) {
                // Fewer strands than the file's are wider by as much.
                this.strandContrast = 0.0;
                this.strandRadius = sample.ribbonRadius * STRAND_SPREAD * sample.ribbonShare;
            }
            const strands = new HairStrands(sample.points, sample.colors, sample.cards, scalp, own ? 1.0 : 1.0 / CARD_GAIN,
                own ? sample.ribbonShare : 0.0);
            const size = strands.volumeSize;
            this.strandVolume = this.app.createVolumeTexture(size[0], size[1], size[2], Format.RGBA8_UNORM, false, "Hair Density");
            commandList.writeVolumeTexture(this.strandVolume, Ref(strands.volume[0]), size[0] * 4, size[0] * size[1] * 4);
            const paths = this.app.createStaticShaderBuffer(commandList, Ref(strands.paths[0]), strands.paths.length * 4, 16, "Strand Paths");
            const dyes = this.app.createStaticShaderBuffer(commandList, Ref(strands.colors[0]), strands.colors.length * 4, 16, "Strand Colors");
            const each = this.app.createStaticShaderBuffer(commandList, Ref(strands.strands[0]), strands.strands.length * 4, 16, "Strands");
            const owners = this.app.createStaticShaderBuffer(commandList, Ref(strands.cards[0]), strands.cards.length * 4, 4, "Strand Cards");
            this.strandOrder = this.app.createStructuredBuffer(4, strands.spanCount, "Strand Order");
            this.cardMotion.push(new HairMotion(strands.middles, scalp, torso, this.rig, this.hairMatrix));
            this.cardOffsets = this.app.createStructuredBuffer(16, strands.middles.length / 3, "Card Offsets");
            const indices: u32[] = [];
            for (let piece = 0; piece < SPAN_INDICES / 6; piece++) {
                const corners = [0, 1, 2, 1, 3, 2];
                for (let i = 0; i < 6; i++) {
                    indices.push(<u32>(piece * 2 + corners[i]));
                }
            }
            this.strandIndices = this.app.createStaticIndexBuffer(commandList, Ref(indices[0]), SPAN_INDICES * 4, "Strand Indices");
            const set = BindingSetDesc.create();
            set.bindEntireConstantBuffer(0, this.frameBuffer);
            set.bindStructuredBufferSRV(0, paths);
            set.bindStructuredBufferSRV(1, dyes);
            set.bindStructuredBufferSRV(2, each);
            set.bindStructuredBufferSRV(3, this.strandOrder);
            set.bindTextureSRV(4, this.strandVolume);
            set.bindStructuredBufferSRV(5, owners);
            set.bindStructuredBufferSRV(6, this.cardOffsets);
            set.bindSampler(0, this.linearClamp);
            this.strandSet = this.app.createBindingSetForLayout(set, this.strandLayout);
            console.log(`Fine hair: ${sample.cards.length} strands ${own ? "of the editor's in" : "of"} ${strands.middles.length / STRIDE} ${own ? "locks" : "cards"}`);
            this.strands.push(strands);
        }

        // A vertex as gltf_character.ts lays it out; the shadow pass reads no normals and tangents.
        private createCharacterInputLayout(vertexShader: ShaderHandle, withNormals: boolean): InputLayoutHandle {
            const desc = InputLayoutDesc.create();
            desc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, VERTEX_SIZE);
            if (withNormals) {
                desc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, VERTEX_SIZE);
                desc.addVertexAttribute("TANGENT", Format.RGBA32_FLOAT, 24, 0, VERTEX_SIZE);
            }
            desc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 40, 0, VERTEX_SIZE);
            desc.addVertexAttribute("COLOR", Format.RGBA32_FLOAT, 48, 0, VERTEX_SIZE);
            desc.addVertexAttribute("JOINTS", Format.RGBA16_UINT, 64, 0, VERTEX_SIZE);
            desc.addVertexAttribute("WEIGHTS", Format.RGBA32_FLOAT, 72, 0, VERTEX_SIZE);
            if (withNormals) {
                desc.addVertexAttribute("SHADE", Format.RGBA32_FLOAT, 88, 0, VERTEX_SIZE);
                desc.addVertexAttribute("THICKNESS", Format.R32_FLOAT, 104, 0, VERTEX_SIZE);
            }
            desc.addVertexAttribute("MORPHPOSITION", Format.RGB32_FLOAT, 0, 1, MORPH_SIZE);
            if (withNormals) {
                desc.addVertexAttribute("MORPHNORMAL", Format.RGB32_FLOAT, 12, 1, MORPH_SIZE);
            }
            return this.app.createInputLayout(desc, vertexShader);
        }

        // The character shaders' bindings; the shadow pass's without the shadow map it draws.
        private createCharacterLayout(withShadow: boolean): BindingLayoutHandle {
            const desc = BindingLayoutDesc.create();
            desc.layoutVolatileConstantBuffer(0);
            desc.layoutConstantBuffer(1);
            desc.layoutPushConstants(2, 16);
            desc.layoutStructuredBufferSRV(0);
            const textures = withShadow ? 12 : 2;
            for (let i = 1; i < textures; i++) {
                desc.layoutTextureSRV(i);
            }
            desc.layoutSampler(0);
            if (withShadow) {
                desc.layoutSampler(1);
                desc.layoutSampler(2);
            }
            return this.app.createBindingLayout(desc, ShaderType.All);
        }

        // A texture of one texel, for the maps a material doesn't have.
        private createTexel(commandList: CommandList, rgba: int, name: string): TextureHandle {
            const texture = this.app.createTextureWithLevels(1, 1, 1, Format.RGBA8_UNORM, name);
            const texel: int[] = [rgba];
            commandList.writeTextureLevel(texture, 0, Ref(texel[0]), 4);
            return texture;
        }

        private createMaterials(commandList: CommandList, character: GltfCharacter, shadowLayout: BindingLayoutHandle) {
            const white = this.createTexel(commandList, -1, "White");
            // The strand direction along x, at no strength.
            const flat = this.createTexel(commandList, 0x0080FF | (255 << 24), "Flat");

            const textures: TextureHandle[] = [];
            const repeats: int[] = [];
            const info: int[] = [0, 0, 0, 0, 0];
            const textureCount = character.getCount(GltfCharacterCount.Textures);
            for (let t = 0; t < textureCount; t++) {
                character.copyTexture(t, Ref(info[0]));
                const texture = this.app.createTextureWithLevels(info[0], info[1], info[2],
                    info[3] != 0 ? Format.SRGBA8_UNORM : Format.RGBA8_UNORM, "Character Texture");
                for (let level = 0; level < info[2]; level++) {
                    let width = info[0] >> level;
                    if (width < 1) {
                        width = 1;
                    }
                    commandList.writeTextureLevel(texture, level, character.getTextureLevel(t, level), width * 4);
                }
                textures.push(texture);
                repeats.push(info[4]);
            }
            const anisotropy = Math.min(16.0, this.app.getMaxSamplerAnisotropy());
            const clampSampler = this.app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Clamp, 0.0, 0.0, 1000.0, anisotropy);
            const wrapSampler = this.app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Wrap, 0.0, 0.0, 1000.0, anisotropy);

            const materialCount = character.getCount(GltfCharacterCount.Materials);
            let realistic = false;
            for (let m = 0; m < materialCount; m++) {
                if (character.getMaterialName(m) == "Character surface") {
                    realistic = true;
                }
            }
            this.hasSkin = realistic;
            this.poresTexture = this.createRelief("Pores", PORES_SIZE, PORES_SIZE);
            this.grainTexture = this.createRelief("Skin Grain", GRAIN_SIZE, GRAIN_SIZE);
            this.lipsTexture = this.createRelief("Lips", LIPS_WIDTH, LIPS_HEIGHT);
            const factors: f32[] = [];
            for (let i = 0; i < MATERIAL_VALUES; i++) {
                factors.push(0.0);
            }
            const state: int[] = [0, 0, 0, 0, 0, 0];
            for (let m = 0; m < materialCount; m++) {
                character.copyMaterial(m, Ref(factors[0]), Ref(state[0]));
                const name = character.getMaterialName(m);
                const materialClass = classOf(name, realistic);
                if (name == "Eyebrows" || name == "Lashes") {
                    // Single hairs, which are blended: exports without textures have them opaque.
                    state[0] = AlphaMode.Blend;
                }
                this.materialAlpha.push(state[0]);
                this.materialDoubleSided.push(state[1]);
                this.materialClass.push(materialClass);

                let cloth = ClothKind.Plain;
                if (materialClass == MaterialClass.Fabric) {
                    const part = bootPart(character.getMaterialName(m));
                    // A weave's yarns are 50 to 61 a repeat; where the base color is a pattern of its own (a tartan), it
                    // doesn't have them.
                    const pattern: number = factors[MATERIAL_FACTORS];
                    const across: number = factors[MATERIAL_FACTORS + 12];
                    const along: number = factors[MATERIAL_FACTORS + 16];
                    if (part != ClothKind.Plain && isBoots(character, m, materialCount)) {
                        cloth = part;
                    } else if (factors[4] > 0.5) {
                        cloth = ClothKind.Metal;
                    } else if (state[2] >= 0 && state[4] >= 0 && pattern < across && Math.abs(along - 1.22 * across) < 0.01 * across) {
                        cloth = ClothKind.Woven;
                    }
                }

                const constants: f32[] = [];
                for (let i = 0; i < MATERIAL_FLOATS; i++) {
                    constants.push(i < MATERIAL_FACTORS ? factors[i] : 0.0);
                }
                // Two rows of three a map, four floats apart.
                for (let row = 0; row < MATERIAL_MAPS * 2; row++) {
                    for (let i = 0; i < 3; i++) {
                        constants[MATERIAL_TRANSFORMS + row * 4 + i] = factors[MATERIAL_FACTORS + row * 3 + i];
                    }
                }
                for (let i = 0; i < EYE_VALUES; i++) {
                    constants[MATERIAL_EYE + i] = factors[MATERIAL_VALUES - EYE_VALUES + i];
                }
                const buffer = this.app.createConstantBuffer(MATERIAL_FLOATS * 4, "Material Constants");
                commandList.writeBuffer(buffer, Ref(constants[0]), MATERIAL_FLOATS * 4);
                const ints: int[] = [materialClass, state[4] >= 0 ? 1 : 0, state[0], cloth];
                commandList.writeBufferAt(buffer, 40, Ref(ints[0]), 16);

                const colored = this.takesMakeup && materialClass == MaterialClass.Eye;
                this.eyeSetOf.push(colored ? this.eyeSets.length : -1);
                if (colored && this.eyeTextures.length == 0) {
                    for (let side = 0; side < 2; side++) {
                        this.eyeTextures.push(this.app.createTextureWithLevels(EYE_SIZE, EYE_SIZE, levelCount(EYE_SIZE, EYE_SIZE),
                            Format.SRGBA8_UNORM, "Colored Eye"));
                    }
                }
                const base = state[2] >= 0 ? textures[state[2]] : white;
                const repeat = state[2] >= 0 ? repeats[state[2]] != 0 : true;
                const maps = [base, state[3] >= 0 ? textures[state[3]] : white, state[4] >= 0 ? textures[state[4]] : white,
                    state[5] >= 0 ? textures[state[5]] : flat];
                const sampler = repeat ? wrapSampler : clampSampler;
                this.shadowSets.push(this.createSurfaceSet(shadowLayout, false, buffer, this.paletteBuffer, maps, sampler, wrapSampler));
                this.characterSets.push(this.createSurfaceSet(this.characterLayout, true, buffer, this.paletteBuffer, maps, sampler,
                    wrapSampler));
                for (let side = 0; side < (colored ? 2 : 0); side++) {
                    maps[0] = this.eyeTextures[side];
                    this.eyeSets.push(this.createSurfaceSet(this.characterLayout, true, buffer, this.paletteBuffer, maps, sampler,
                        wrapSampler));
                }
            }
            if (this.rig.canPose()) {
                this.createSeat(commandList, [white, white, white, flat], wrapSampler, shadowLayout);
            }
        }

        // The bindings of a surface with a material's constants and maps (base color, metallic-roughness, normal, anisotropy), and
        // a palette's matrices: for the shadow pass, or to be lit.
        private createSurfaceSet(layout: BindingLayoutHandle, lit: boolean, material: BufferHandle, palette: BufferHandle,
            maps: TextureHandle[], sampler: SamplerHandle, wrapSampler: SamplerHandle): BindingSet {
            const desc = BindingSetDesc.create();
            desc.bindEntireConstantBuffer(0, this.frameBuffer);
            desc.bindEntireConstantBuffer(1, material);
            desc.bindPushConstants(2, 16);
            desc.bindStructuredBufferSRV(0, palette);
            desc.bindTextureSRV(1, maps[0]);
            desc.bindSampler(0, sampler);
            if (lit) {
                desc.bindTextureSRV(2, maps[1]);
                desc.bindTextureSRV(3, maps[2]);
                desc.bindTextureSRV(4, maps[3]);
                desc.bindTextureSRV(5, this.shadowMap);
                desc.bindTextureSRV(6, this.strandVolume);
                desc.bindTextureSRV(7, this.makeupTexture);
                desc.bindTextureSRV(8, this.foundationTexture);
                desc.bindTextureSRV(9, this.poresTexture);
                desc.bindTextureSRV(10, this.grainTexture);
                desc.bindTextureSRV(11, this.lipsTexture);
                desc.bindSampler(1, this.linearClamp);
                desc.bindSampler(2, wrapSampler);
            }
            return this.app.createBindingSetForLayout(desc, layout);
        }

        // The sofa, which the character's own shaders draw.
        private createSeat(commandList: CommandList, maps: TextureHandle[], sampler: SamplerHandle, shadowLayout: BindingLayoutHandle) {
            const seat = new StudioSeat();
            this.seatVertices = this.app.createStaticVertexBuffer(commandList, Ref(seat.vertices[0]), seat.vertexCount * VERTEX_SIZE,
                "Seat Vertices");
            this.seatIndices = this.app.createStaticIndexBuffer(commandList, Ref(seat.indices[0]), seat.indices.length * 4, "Seat Indices");
            const still: f32[] = [];
            for (let i = 0; i < seat.vertexCount * MORPH_SIZE / 4; i++) {
                still.push(0.0);
            }
            this.seatMorphs = this.app.createStaticVertexBuffer(commandList, Ref(still[0]), seat.vertexCount * MORPH_SIZE, "Seat Morphs");
            this.seatPalette = this.app.createStructuredBuffer(16, 4, "Seat Matrix");

            const constants: f32[] = [];
            for (let i = 0; i < MATERIAL_FLOATS; i++) {
                constants.push(i < 4 ? 1.0 : 0.0);
            }
            constants[5] = SEAT_ROUGHNESS;
            const material = this.app.createConstantBuffer(MATERIAL_FLOATS * 4, "Seat Material");
            commandList.writeBuffer(material, Ref(constants[0]), MATERIAL_FLOATS * 4);
            const ints: int[] = [MaterialClass.Standard, 0, AlphaMode.Opaque, ClothKind.Plain];
            commandList.writeBufferAt(material, 40, Ref(ints[0]), 16);
            this.seatShadowSet = this.createSurfaceSet(shadowLayout, false, material, this.seatPalette, maps, sampler, sampler);
            this.seatSet = this.createSurfaceSet(this.characterLayout, true, material, this.seatPalette, maps, sampler, sampler);
            this.seatIndexCount = seat.indices.length;
            this.seat.push(seat);
        }

        private drawSeat(frame: Frame, framebuffer: FramebufferHandle, shadow: boolean) {
            const look = this.settings.viewMode == ViewMode.Anime ? 1 : 0;
            frame.beginDrawToFramebuffer(shadow ? this.shadowPipelines[0] : this.characterPipelines[look * 6], framebuffer);
            frame.drawAddBindingSet(shadow ? this.seatShadowSet : this.seatSet);
            frame.drawSetIndexBuffer(this.seatIndices);
            frame.drawAddVertexBuffer(this.seatVertices, 0, 0);
            frame.drawAddVertexBuffer(this.seatMorphs, 1, 0);
            const push: int[] = [0, 0, 1, 0];
            frame.drawIndexedRangeWithPushConstants(this.seatIndexCount, 0, 0, Ref(push[0]), 16);
        }

        // The draws, and the character's extent.
        private addDraws(character: GltfCharacter) {
            const draw: int[] = [0, 0, 0, 0, 0, 0];
            const count = character.getCount(GltfCharacterCount.Draws);
            for (let d = 0; d < count; d++) {
                character.copyDraw(d, Ref(draw[0]));
                this.drawFirstMatrix.push(draw[1] >= 0 ? this.rig.skinFirstMatrix[draw[1]] : this.rig.nodesFirstMatrix + draw[0]);
                this.drawMaterial.push(draw[2]);
                if (character.getMaterialName(draw[2]) == EDGE_SKIN) {
                    this.edgeDraw = d;
                }
                this.drawFirstIndex.push(draw[3]);
                this.drawIndexCount.push(draw[4]);
                this.drawBaseVertex.push(draw[5]);
            }

            // Wherever its clips take it, at a few times of each.
            for (let clip = 0; clip < this.rig.animationNames.length && !this.rig.isMotion(clip); clip++) {
                for (let i = 0; i < CLIP_BOUNDS_SAMPLES; i++) {
                    this.rig.update(clip, this.rig.animationDurations[clip] * i / CLIP_BOUNDS_SAMPLES, false);
                    this.growBounds(character);
                }
            }
            // The eyes are where the first frame has them.
            this.rig.update(this.settings.animation, 0.0, false);
            this.growBounds(character);
            this.headCenter = this.rig.attach([this.faceCenter[0] + HEAD_OFFSET[0], this.faceCenter[1] + HEAD_OFFSET[1],
                this.faceCenter[2] + HEAD_OFFSET[2]]);
            const eyes = this.faceCenter;
            this.eyeFrame = [this.rig.attach(eyes), this.rig.attach([eyes[0] + 1.0, eyes[1], eyes[2]]),
                this.rig.attach([eyes[0], eyes[1] + 1.0, eyes[2]]), this.rig.attach([eyes[0], eyes[1], eyes[2] + 1.0])];
        }

        // Points the eyes at the cursor, taken to be between them and the camera: over the face, it makes them look
        // at the viewer.
        private followCursor(aspect: number) {
            const face = this.face;
            face.glancing = this.settings.eyeMode != EyeMode.Still;
            face.pointed = false;
            if (this.settings.eyeMode != EyeMode.FollowCursor || this.cursorX < 0.0 || this.cursorX > 1.0
                || this.cursorY < 0.0 || this.cursorY > 1.0) {
                return;
            }
            const camera = this.camera;
            camera.update();
            const eyes = this.rig.follow(this.eyeFrame[0]);
            const toEyes = [eyes[0] - camera.position[0], eyes[1] - camera.position[1], eyes[2] - camera.position[2]];
            const depth = CURSOR_DEPTH * dot(toEyes, camera.forward);
            const tangent = this.camera.tangent;
            const across = (2.0 * this.cursorX - 1.0) * tangent * aspect * depth;
            const up = (1.0 - 2.0 * this.cursorY) * tangent * depth;
            const look: number[] = [];
            for (let i = 0; i < 3; i++) {
                look.push(camera.forward[i] * depth + camera.right[i] * across + camera.up[i] * up - toEyes[i]);
            }
            // Along the head's axes: left, up and ahead.
            const along: number[] = [];
            for (let axis = 1; axis < 4; axis++) {
                const end = this.rig.follow(this.eyeFrame[axis]);
                along.push(dot(look, [end[0] - eyes[0], end[1] - eyes[1], end[2] - eyes[2]]));
            }
            if (depth <= 0.0 || along[2] <= 0.0) {
                // Behind the character.
                return;
            }
            const side = Math.atan2(-along[0], along[2]) * 180.0 / Math.PI;
            const rise = Math.atan2(along[1], Math.sqrt(along[0] * along[0] + along[2] * along[2])) * 180.0 / Math.PI;
            face.pointed = true;
            face.pointX = clamp(side / EYE_TURN_SIDE, -FARTHEST_LOOK_SIDE, FARTHEST_LOOK_SIDE);
            face.pointY = clamp(rise / (rise > 0.0 ? EYE_TURN_UP : EYE_TURN_DOWN), -FARTHEST_LOOK_UP, FARTHEST_LOOK_UP);
        }

        // Grows the box by the character as the rig has it now, and finds its face.
        private growBounds(character: GltfCharacter) {
            const box: f32[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
            const eyes: number[] = [0.0, 0.0, 0.0];
            let eyeCount = 0;
            for (let d = 0; d < this.drawIndexCount.length; d++) {
                character.copyDrawBounds(d, Ref(this.rig.palette[0]), this.drawFirstMatrix[d], Ref(box[0]));
                const isEye = this.materialClass[this.drawMaterial[d]] == MaterialClass.Eye;
                if (this.drawIsRight.length == d) {
                    this.drawIsRight.push(box[0] + box[3] < 0.0);
                }
                for (let i = 0; i < 3; i++) {
                    if (box[i] < this.boundsMin[i]) {
                        this.boundsMin[i] = box[i];
                    }
                    if (box[3 + i] > this.boundsMax[i]) {
                        this.boundsMax[i] = box[3 + i];
                    }
                    if (isEye) {
                        eyes[i] += 0.5 * (box[i] + box[3 + i]);
                    }
                }
                if (isEye) {
                    eyeCount++;
                }
            }
            for (let i = 0; i < 3; i++) {
                this.faceCenter[i] = eyeCount > 0 ? eyes[i] / eyeCount : 0.5 * (this.boundsMin[i] + this.boundsMax[i]);
            }
            if (eyeCount == 0) {
                this.faceCenter[1] = this.boundsMax[1] - 0.08 * (this.boundsMax[1] - this.boundsMin[1]);
            }
        }

        // Whether a movement is on that isn't the character's own.
        private isMoving(): boolean {
            return this.settings.animation >= 0 && this.rig.isMotion(this.settings.animation);
        }

        // Starts a clip by its name, or the first that was added if that's empty; false if there's none.
        startClip(name: string): boolean {
            for (let i = 0; i < this.rig.animationNames.length; i++) {
                if (name == "" ? this.rig.isMotion(i) : this.rig.animationNames[i].toLowerCase() == name.toLowerCase()) {
                    this.settings.animation = i;
                    this.rig.update(i, this.settings.time, false);
                    this.frameShot(CameraShot.Body);
                    return true;
                }
            }
            return false;
        }

        // Takes one of Humanoit's poses at once; false if there's none of that name, or the skeleton isn't one for them.
        takePose(name: string): boolean {
            for (let i = 0; i < POSE_NAMES.length; i++) {
                if (POSE_NAMES[i].toLowerCase() == name.toLowerCase() && this.rig.canPose()) {
                    this.settings.bodyPose = i;
                    this.settings.settle = SETTLE_SECONDS;
                    this.rig.setPose(i, true);
                    this.rig.update(this.settings.animation, 0.0, false);
                    this.frameShot(CameraShot.Body);
                    return true;
                }
            }
            return false;
        }

        // Places the camera in front of the whole character or its face.
        frameShot(shot: CameraShot) {
            const height = this.boundsMax[1] - this.boundsMin[1];
            // Raised hands are above that, by what's beyond the fingers' last joints.
            const hands = this.rig.hasPose() ? this.rig.top() + 0.05 * height - this.boundsMax[1] : 0.0;
            // Seated, the head is lower.
            const raised = this.rig.isSeated() ? hands + 0.05 * height : hands > 0.0 ? hands : 0.0;
            const tangent = this.camera.tangent;
            const camera = this.camera;
            if (shot == CameraShot.Face) {
                // The eyes a little above the middle.
                const eyes = this.rig.hasPose() ? this.rig.follow(this.eyeFrame[0]) : [this.faceCenter[0], this.faceCenter[1], this.faceCenter[2]];
                camera.target = [eyes[0], eyes[1] - 0.012 * height, eyes[2]];
                camera.distance = 0.095 * height / tangent;
                if (this.drawsHead()) {
                    // All of it: it's larger, and its eyes are lower.
                    const head = this.drawnHead[0].toWorld;
                    for (let i = 0; i < 3; i++) {
                        camera.target[i] = head[4 + i] * DRAWN_MIDDLE + head[12 + i];
                    }
                    camera.distance = 0.78 * head[5] / tangent;
                }
                camera.yaw = 0.35;
                camera.pitch = 0.02;
            } else {
                camera.target = [0.5 * (this.boundsMin[0] + this.boundsMax[0]), 0.5 * (this.boundsMin[1] + this.boundsMax[1] + raised),
                    0.5 * (this.boundsMin[2] + this.boundsMax[2])];
                // A movement throws the arms and legs out further.
                camera.distance = (this.isMoving() ? 0.7 : 0.6) * (height + raised) / tangent;
                camera.yaw = 0.35;
                camera.pitch = 0.08;
            }
        }

        // Places the camera in front of a part of the character: its middle's height and its size, in the character's heights.
        closeUp(at: number, size: number) {
            const height = this.boundsMax[1] - this.boundsMin[1];
            this.frameShot(CameraShot.Body);
            this.camera.target[1] = this.boundsMin[1] + at * height;
            this.camera.distance *= size / 1.2;
        }

        onKey(key: Key, scancode: ScanCode, action: Action, mods: KeyMods) {
            if (action != Action.Press) {
                return 0;
            }
            if (key == Key.B) {
                this.frameShot(CameraShot.Body);
            } else if (key == Key.F) {
                this.frameShot(CameraShot.Face);
            } else if (key == Key.T) {
                this.settings.turntable = !this.settings.turntable;
            } else if (key == Key.Space) {
                this.settings.playing = !this.settings.playing;
            } else {
                return 0;
            }
            return 1;
        }

        onMousePos(x: number, y: number) {
            this.camera.mouseMove(x, y);
            if (this.targetWidth > 0 && this.targetHeight > 0) {
                this.cursorX = x / this.targetWidth;
                this.cursorY = y / this.targetHeight;
            }
            return 1;
        }

        onMouseButton(button: MouseButton, action: Action, mods: KeyMods) {
            this.camera.mouseButton(button, action == Action.Press);
            return 1;
        }

        onMouseScroll(xOffset: number, yOffset: number) {
            this.camera.zoom(yOffset);
            return 1;
        }

        onAnimate(elapsedSeconds: number) {
            const settings = this.settings;
            settings.frameSeconds = elapsedSeconds;
            if (settings.playing) {
                settings.time += (settings.fixedStep ? TEST_FRAME_SECONDS : elapsedSeconds) * settings.speed;
            }
            if (settings.turntable) {
                this.camera.yaw += elapsedSeconds * 0.5;
            }
            if (settings.resizeAt >= 0) {
                if (settings.resizeAt == 0) {
                    this.app.resizeBackBuffers(RESIZED_WIDTH, RESIZED_HEIGHT);
                }
                settings.resizeAt--;
            }
            this.app.setInformativeWindowTitle(WINDOW_TITLE);
        }

        onBackBufferResizing() {
            this.releaseTargets();
        }

        private releaseTargets() {
            for (const target of this.targets) {
                this.app.releaseResource(target);
            }
            this.targets = [];
            const dlss5 = this.dlss5;
            if (dlss5) {
                dlss5.releaseTargets();
            }
            this.characterPipelines = [];
            this.drawnPipelines = [];
            this.hairPipelines = [];
            this.scatterFramebuffers = [];
            this.scatterSets = [];
            this.targetWidth = 0;
            this.targetHeight = 0;
        }

        private own<T extends ResourceHandle>(resource: T) {
            this.targets.push(resource);
            return resource;
        }

        private createTargets(frame: Frame, width: int, height: int) {
            this.app.waitForIdle();
            this.releaseTargets();
            this.targetWidth = width;
            this.targetHeight = height;

            this.msColor = this.own(this.app.createMultisampledTexture(width, height, COLOR_FORMAT, SAMPLE_COUNT, 0.0, "Color (MSAA)"));
            this.msDiffuse = this.own(this.app.createMultisampledTexture(width, height, COLOR_FORMAT, SAMPLE_COUNT, 0.0,
                "Skin Diffuse (MSAA)"));
            this.msDepth = this.own(this.app.createMultisampledTexture(width, height, Format.D32, SAMPLE_COUNT, 0.0, "Depth (MSAA)"));
            this.color = this.own(this.app.createMultisampledTexture(width, height, COLOR_FORMAT, 1, 0.0, "Color"));
            this.diffuse = this.own(this.app.createMultisampledTexture(width, height, COLOR_FORMAT, 1, 0.0, "Skin Diffuse"));
            const scattered0 = this.own(this.app.createMultisampledTexture(width, height, COLOR_FORMAT, 1, 0.0, "Scattered Across"));
            const scattered1 = this.own(this.app.createMultisampledTexture(width, height, COLOR_FORMAT, 1, 0.0, "Scattered"));
            this.characterFramebuffer = this.own(this.app.createFramebufferWithTwoTargets(this.msColor, this.msDiffuse, this.msDepth));
            this.msStrands = this.own(this.app.createMultisampledTexture(width, height, COLOR_FORMAT, SAMPLE_COUNT, 0.0, "Strands (MSAA)"));
            this.strandColor = this.own(this.app.createMultisampledTexture(width, height, COLOR_FORMAT, 1, 0.0, "Strands"));
            this.strandFramebuffer = this.own(this.app.createFramebuffer(this.msStrands, this.msDepth));
            this.scatterFramebuffers.push(this.own(this.app.createFramebuffer(scattered0, null)));
            this.scatterFramebuffers.push(this.own(this.app.createFramebuffer(scattered1, null)));

            this.scatterSets.push(this.createPostSet(this.diffuse));
            this.scatterSets.push(this.createPostSet(scattered0));
            this.compositeSet = this.createPostSet(scattered1);

            const backdrop = GraphicsPipelineDesc.create(this.backdropVS, this.backdropPS);
            backdrop.addBindingLayout(this.characterLayout);
            backdrop.setDepthState(0, 0, ComparisonFunc.Always);
            backdrop.setRasterState(CullMode.None, FillMode.Solid, 1);
            this.backdropPipeline = this.own(this.app.createGraphicsPipelineFromDesc(backdrop, this.characterFramebuffer));

            for (let i = 0; i < 6; i++) {
                this.createCharacterPipelines(i < 3 ? 0 : 1, i % 3);
            }

            for (let i = 0; i < 3; i++) {
                const desc = GraphicsPipelineDesc.create(i == 2 ? this.drawnInkVS : this.drawnVS, this.drawnPS[i]);
                desc.setInputLayout(this.drawnInputLayout);
                desc.addBindingLayout(this.drawnLayout);
                desc.setDepthState(1, i == 2 ? 0 : 1, ComparisonFunc.Greater);
                desc.setDepthClip(true);
                desc.setRasterState(i == 0 ? CullMode.Back : CullMode.None, FillMode.Solid, 1);
                if (i == 2) {
                    desc.setBlendState(true, BlendFactor.SrcAlpha, BlendFactor.InvSrcAlpha, BlendOp.Add,
                        BlendFactor.Zero, BlendFactor.One, BlendOp.Add);
                }
                this.drawnPipelines.push(this.own(this.app.createGraphicsPipelineFromDesc(desc, this.characterFramebuffer)));
            }

            for (let i = 0; i < 2; i++) {
                const desc = GraphicsPipelineDesc.create(this.hairVS[i], this.hairPS[i]);
                desc.setInputLayout(this.hairInputLayouts[i]);
                desc.addBindingLayout(this.hairLayout);
                desc.setDepthState(1, 1, ComparisonFunc.Greater);
                desc.setDepthClip(true);
                desc.setRasterState(i == 0 ? CullMode.Back : CullMode.Front, FillMode.Solid, 1);
                this.hairPipelines.push(this.own(this.app.createGraphicsPipelineFromDesc(desc, this.characterFramebuffer)));
            }

            // Over each other, their colors already times their share.
            this.strandPipeline = this.createStrandPipeline(this.strandVS);
            if (GltfTools.hasRtxcrHair()) {
                this.rtxcrStrandPipeline = this.createStrandPipeline(this.rtxcrStrandVS);
            }
            const fibers = GraphicsPipelineDesc.create(this.characterVS, this.fiberPS);
            fibers.setInputLayout(this.inputLayout);
            fibers.addBindingLayout(this.characterLayout);
            fibers.setDepthState(1, 0, ComparisonFunc.Greater);
            fibers.setDepthClip(true);
            fibers.setRasterState(CullMode.None, FillMode.Solid, 1);
            fibers.setBlendState(true, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add,
                BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add);
            this.fiberPipeline = this.own(this.app.createGraphicsPipelineFromDesc(fibers, this.strandFramebuffer));

            this.scatterPipeline = this.own(this.app.createGraphicsPipelineFromDesc(this.postPipeline(this.scatterPS),
                this.scatterFramebuffers[0]));
            if (GltfTools.hasRtxcrHair()) {
                this.rtxcrScatterPipeline = this.own(this.app.createGraphicsPipelineFromDesc(this.postPipeline(this.rtxcrScatterPS),
                    this.scatterFramebuffers[1]));
            }
            this.compositePipeline = this.own(this.app.createGraphicsPipelineFromDescForFrame(this.postPipeline(this.compositePS), frame));
            const dlss5 = this.dlss5;
            if (dlss5) {
                dlss5.createTargets(width, height, this.shadowLayout, this.characterLayout, this.hairLayout, this.strandLayout,
                    this.drawnLayout, this.strandColor);
                this.enhancedPipeline = this.own(this.app.createGraphicsPipelineFromDesc(this.postPipeline(this.compositePS),
                    dlss5.imageFramebuffer));
            }
        }

        // A look's (0 realistic, 1 anime) pipelines of a draw pass.
        private createCharacterPipelines(look: int, pass: DrawPass) {
            for (let sides = 0; sides < 2; sides++) {
                const desc = GraphicsPipelineDesc.create(this.characterVS, look == 0 ? this.characterPS : this.animePS);
                desc.setInputLayout(this.inputLayout);
                desc.addBindingLayout(this.characterLayout);
                desc.setDepthState(1, pass == DrawPass.Blend ? 0 : 1, ComparisonFunc.Greater);
                desc.setDepthClip(true);
                desc.setRasterState(sides == 0 ? CullMode.Back : CullMode.None, FillMode.Solid, 1);
                if (pass == DrawPass.Blend) {
                    // Over the colors; the skin keeps its distance in the diffuse target's alpha.
                    desc.setBlendState(true, BlendFactor.SrcAlpha, BlendFactor.InvSrcAlpha, BlendOp.Add,
                        BlendFactor.Zero, BlendFactor.One, BlendOp.Add);
                }
                this.characterPipelines.push(this.own(this.app.createGraphicsPipelineFromDesc(desc, this.characterFramebuffer)));
            }
        }

        private createPostSet(diffuse: TextureHandle): BindingSet {
            const desc = BindingSetDesc.create();
            desc.bindPushConstants(0, 16);
            desc.bindTextureSRV(0, this.color);
            desc.bindTextureSRV(1, diffuse);
            desc.bindTextureSRV(2, this.strandColor);
            desc.bindSampler(0, this.linearClamp);
            const bindingSet = this.app.createBindingSetForLayout(desc, this.postLayout);
            this.targets.push(bindingSet.handle);
            return bindingSet;
        }

        private postPipeline(pixelShader: ShaderHandle): GraphicsPipelineDesc {
            const desc = GraphicsPipelineDesc.create(this.screenVS, pixelShader);
            desc.addBindingLayout(this.postLayout);
            desc.setDepthState(0, 0, ComparisonFunc.Always);
            desc.setRasterState(CullMode.None, FillMode.Solid, 1);
            return desc;
        }

        private setColor(at: int, rgb: int[], scale: number) {
            for (let i = 0; i < 3; i++) {
                this.frameConstants[at + i] = srgbToLinear(rgb[i]) * scale;
            }
        }

        // A lamp's color: the anime look has the rig's.
        private setLamp(at: int, mood: int, lamp: int, anime: boolean, scale: number) {
            if (anime) {
                this.setColor(at, lampColor(mood, lamp), scale);
                return;
            }
            const color = this.settings.lights.color(mood, lamp);
            for (let i = 0; i < 3; i++) {
                this.frameConstants[at + i] = color[i] * scale;
            }
        }

        private updateConstants(commandList: CommandList, projection: number[]) {
            const c = this.frameConstants;
            const settings = this.settings;
            const camera = this.camera;
            camera.update();
            const viewProj = multiply(projection, camera.view());
            const clipToWorld = inverse(viewProj);

            const anime = settings.viewMode == ViewMode.Anime;

            // The lights, and the shadow map over a sphere around the character.
            const center: number[] = [0.0, 0.0, 0.0];
            let radius = 0.0;
            for (let i = 0; i < 3; i++) {
                center[i] = 0.5 * (this.boundsMin[i] + this.boundsMax[i]);
                const half = 0.5 * (this.boundsMax[i] - this.boundsMin[i]);
                radius += half * half;
            }
            // A little room for what's between the samples of the clips.
            radius = Math.sqrt(radius) * 1.08;
            if (this.rig.hasPose()) {
                // The arms may be out to the sides, or a leg behind.
                radius *= 1.25;
            }
            // The light on the floor goes with the camera.
            const floorCenter: number[] = [center[0], center[1], center[2]];
            if (this.isMoving()) {
                radius *= 1.4;
                const travel = this.rig.travel();
                for (let i = 0; i < 3; i++) {
                    center[i] += travel[i];
                }
            }
            // The anime look has lights of its own.
            const mood: int = anime ? Mood.Nocturne : settings.mood;
            const lights = settings.lights;
            let key: number[] = [0.0, 1.0, 0.0];
            for (let l = 0; l < LIGHTS; l++) {
                let direction = normalize(anime ? lampDirection(mood, l, settings.lightAngle) : lights.direction(mood, l, settings.lightAngle));
                if (anime && l == 0) {
                    const azimuth = (ANIME_AZIMUTH + settings.lightAngle) * Math.PI / 180.0;
                    const elevation = settings.lightHeight * Math.PI / 180.0;
                    direction = [Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.cos(azimuth)];
                }
                if (l == 0) {
                    key = [direction[0], direction[1], direction[2]];
                }
                for (let i = 0; i < 3; i++) {
                    c[FRAME_LIGHT_DIRECTION + l * 4 + i] = direction[i];
                }
                const share = anime ? 1.0 : l == Lamp.Key ? settings.keyPower : l == Lamp.Fill ? settings.fillPower
                    : l == Lamp.Edge && lights.rimAlone ? lights.rimPower : settings.rimPower;
                c[FRAME_LIGHT_DIRECTION + l * 4 + 3] = (anime ? lampPower(mood, l) : lights.power(mood, l)) * share / Math.PI;
                this.setLamp(FRAME_LIGHT_COLOR + l * 4, mood, l, anime, 1.0);
            }
            const lightForward = [-key[0], -key[1], -key[2]];
            const lightRight = normalize(cross(lightForward, [0.0, 1.0, 0.0]));
            const lightUp = cross(lightRight, lightForward);
            for (let i = 0; i < 3; i++) {
                const m = FRAME_SHADOW_VIEW_PROJ + i * 4;
                c[m] = lightRight[i] / radius;
                c[m + 1] = lightUp[i] / radius;
                c[m + 2] = lightForward[i] / (2.0 * radius);
                c[m + 3] = 0.0;
            }
            c[FRAME_SHADOW_VIEW_PROJ + 12] = -dot(lightRight, center) / radius;
            c[FRAME_SHADOW_VIEW_PROJ + 13] = -dot(lightUp, center) / radius;
            c[FRAME_SHADOW_VIEW_PROJ + 14] = 0.5 - dot(lightForward, center) / (2.0 * radius);
            c[FRAME_SHADOW_VIEW_PROJ + 15] = 1.0;

            for (let i = 0; i < 16; i++) {
                c[FRAME_VIEW_PROJ + i] = viewProj[i];
                c[FRAME_CLIP_TO_WORLD + i] = clipToWorld[i];
            }
            for (let i = 0; i < 3; i++) {
                c[FRAME_CAMERA_POSITION + i] = camera.position[i];
                c[FRAME_CAMERA_FORWARD + i] = camera.forward[i];
                c[FRAME_FOCUS + i] = floorCenter[i] + camera.offset[i];
            }
            c[FRAME_CAMERA_FORWARD + 3] = 2.0 * radius / SHADOW_MAP_SIZE;
            c[FRAME_CLOTH_DETAIL] = settings.clothDetail ? 1.0 : 0.0;
            c[FRAME_SKIN_GLOW] = settings.skinGlow;
            c[FRAME_FOCUS + 3] = settings.shadows ? 1.0 : 0.0;
            const ambient = (anime ? lampPower(mood, Lamp.Sky) : lights.power(mood, Lamp.Sky) * settings.ambientPower) / Math.PI;
            this.setLamp(FRAME_SKY, mood, Lamp.Sky, anime, ambient);
            this.setLamp(FRAME_GROUND, mood, Lamp.Ground, anime, ambient);
            for (let stop = 0; stop < BACKDROP_STOPS; stop++) {
                const color = lights.backdropColor(mood, stop);
                for (let i = 0; i < 3; i++) {
                    c[FRAME_BACKDROP_STOPS + stop * 4 + i] = color[i] / 255.0;
                }
                c[FRAME_BACKDROP_STOPS + stop * 4 + 3] = backdropPlace(mood, stop);
            }
            c[FRAME_STUDIO] = backdropCenter(mood, 0);
            c[FRAME_STUDIO + 1] = backdropCenter(mood, 1);
            c[FRAME_STUDIO + 2] = lights.floorDepth(mood);
            c[FRAME_STUDIO + 3] = !anime && lights.isSoft(mood) ? SOFTBOX_WIDTH : 0.0;
            this.setColor(FRAME_BACKDROP_CENTER, anime ? ANIME_BACKDROP_CENTER : BACKDROP_CENTER, 1.0);
            this.setColor(FRAME_BACKDROP_EDGE, anime ? ANIME_BACKDROP_EDGE : BACKDROP_EDGE, 1.0);
            const head = this.rig.follow(this.headCenter);
            for (let i = 0; i < 3; i++) {
                c[FRAME_VIEW_RIGHT + i] = camera.right[i];
                c[FRAME_VIEW_UP + i] = camera.up[i];
                c[FRAME_HEAD_CENTER + i] = head[i];
            }
            c[FRAME_HEAD_CENTER + 3] = HEAD_RADIUS;
            c[FRAME_ANIME] = settings.animeShadow;
            c[FRAME_ANIME + 1] = settings.animeSoftness;
            c[FRAME_ANIME + 2] = settings.animeWarmth;
            c[FRAME_ANIME + 3] = settings.animeInk;
            c[FRAME_ANIME + 4] = settings.animeHighlight;
            c[FRAME_ANIME + 5] = settings.animeBands;
            c[FRAME_ANIME + 6] = settings.animeDetailInk;
            c[FRAME_ANIME + 7] = settings.animeFaceLight;
            c[FRAME_SKIN_TONE + 3] = 0.0;
            const dyes = settings.hair.hairLook();
            for (let i = 0; i < HAIR_LOOK_FLOATS; i++) {
                c[FRAME_HAIR_DYE + i] = dyes[i];
            }
            const accents = settings.hair.accentLook();
            for (let i = 0; i < ACCENT_FLOATS; i++) {
                c[FRAME_HAIR_ACCENT + i] = accents[i];
            }
            if (this.drawsHead()) {
                const brows: number[] = [];
                for (let i = 0; i < 3; i++) {
                    brows.push(settings.hair.brows.kind > 0 ? settings.hair.brows.linear(i) * DRAWN_BROW_SHADE : this.drawnBrows[i]);
                }
                this.drawnHead[0].paintBrows(brows);
                const lashes: number[] = [];
                for (let i = 0; i < 3 && settings.hair.lashes.kind > 0; i++) {
                    lashes.push(accents[4 + i]);
                }
                this.drawnHead[0].paintLashes(lashes);
                this.updateDrawnHead(commandList, viewProj, key);
            }
            for (let i = 0; i < 16; i++) {
                c[FRAME_HAIR_TO_WORLD + i] = this.rig.palette[this.hairMatrix * 16 + i];
            }
            c[FRAME_CAMERA_POSITION + 3] = settings.exposure;
            c[FRAME_HAIR_GRID + 3] = 0.0;
            c[FRAME_HAIR_STYLE + 1] = settings.viewMode == ViewMode.Clay ? 0.0 : settings.hair.hair.kind > 0 ? settings.hair.contrast : this.strandContrast;
            c[FRAME_HAIR_STYLE + 2] = 0.5 * this.targetHeight * projection[5];
            this.updateEyes();
            this.updateMakeup(commandList);
            this.updateEyeColors(commandList);
            this.updateRelief(commandList);
            if (this.drawsStrands()) {
                const strands = this.strands[0];
                for (let i = 0; i < 3; i++) {
                    c[FRAME_HAIR_GRID + i] = strands.volumeOrigin[i];
                }
                c[FRAME_HAIR_GRID + 3] = strands.volumeScale;
                for (let i = 0; i < 4; i++) {
                    c[FRAME_HAIR_FINISH + i] = STRAND_FINISH[i];
                }
                c[FRAME_HAIR_STYLE] = this.strandRadius;
                c[FRAME_HAIR_STYLE + 3] = settings.exposure;
                // Towards the viewer, in the hair's space.
                const towards: number[] = [];
                for (let axis = 0; axis < 3; axis++) {
                    const m = FRAME_HAIR_TO_WORLD + axis * 4;
                    towards.push(-c[m] * camera.forward[0] - c[m + 1] * camera.forward[1] - c[m + 2] * camera.forward[2]);
                }
                const axis = normalize(towards);
                if (strands.sort(axis[0], axis[1], axis[2])) {
                    commandList.writeBuffer(this.strandOrder, Ref(strands.order[0]), strands.spanCount * 4);
                }
            }
            c[FRAME_BACKDROP_CENTER + 3] = this.boundsMin[1];
            c[FRAME_BACKDROP_EDGE + 3] = 2.5 * radius;
            commandList.writeBuffer(this.frameBuffer, Ref(c[0]), FRAME_FLOATS * 4);
        }

        // How the eyes are turned and where their lids are, into the constants.
        private updateEyes() {
            const c = this.frameConstants;
            const eye = this.eyeValues;
            c[FRAME_EYE_LIFE] = this.face.pupil();
            c[FRAME_EYE_LIFE + 1] = this.settings.eyes.color > 0 && this.eyeTextures.length > 0 ? 1.0 : 0.0;
            for (let side = 0; side < 2; side++) {
                this.face.copyEye(side, eye);
                for (let axis = 0; axis < 3; axis++) {
                    for (let i = 0; i < 3; i++) {
                        c[FRAME_EYE_AXES + (side * 3 + axis) * 4 + i] = eye[axis * 3 + i];
                    }
                }
                for (let i = 0; i < 3; i++) {
                    c[FRAME_EYE_SPAN + side * 4 + i] = eye[9 + i];
                }
                for (let i = 0; i < EYE_FLOATS - 12; i++) {
                    c[FRAME_EYE_LIDS + side * 68 + i] = eye[12 + i];
                }
            }
        }

        // A direction of the world in the drawn head's frame, into the constants.
        private setHeadDirection(at: int, toLocal: number[], x: number, y: number, z: number) {
            const local: number[] = [];
            for (let i = 0; i < 3; i++) {
                local.push(toLocal[i] * x + toLocal[4 + i] * y + toLocal[8 + i] * z);
            }
            const unit = normalize(local);
            for (let i = 0; i < 3; i++) {
                this.frameConstants[at + i] = unit[i];
            }
        }

        private updateDrawnHead(commandList: CommandList, viewProj: number[], key: number[]) {
            const c = this.frameConstants;
            const head = this.drawnHead[0];
            head.update(this.rig, this.face);
            head.outline(viewProj);
            head.upload(commandList, this.drawnVertices, this.drawnOutlines);

            for (let i = 0; i < 16; i++) {
                c[FRAME_HEAD_TO_WORLD + i] = head.toWorld[i];
                c[FRAME_WORLD_TO_HEAD + i] = head.toLocal[i];
            }
            const forward = this.camera.forward;
            this.setHeadDirection(FRAME_HEAD_LIGHT, head.toLocal, key[0], key[1], key[2]);
            this.setHeadDirection(FRAME_HEAD_FILL, head.toLocal, -key[0], key[1], -key[2]);
            this.setHeadDirection(FRAME_HEAD_VIEW, head.toLocal, -forward[0], -forward[1], -forward[2]);
            let square = 0.0;
            const gain = this.settings.skin.gain();
            for (let i = 0; i < 3; i++) {
                const tone = head.skinTone[i] * gain[i];
                c[FRAME_SKIN_TONE + i] = tone < 1.0 ? tone : 1.0;
                c[FRAME_NECK_AXIS + i] = head.neck.axis[i];
                c[FRAME_NECK_CENTER + i] = head.neck.center[i];
                // The hair's ball is the drawn skull.
                c[FRAME_HEAD_CENTER + i] = head.toWorld[i] * DRAWN_SKULL[0] + head.toWorld[4 + i] * DRAWN_SKULL[1]
                    + head.toWorld[8 + i] * DRAWN_SKULL[2] + head.toWorld[12 + i];
                square += head.toWorld[i] * head.toWorld[i];
            }
            c[FRAME_HEAD_CENTER + 3] = DRAWN_SKULL_RADIUS * Math.sqrt(square);
            c[FRAME_SKIN_TONE + 3] = 1.0;
            c[FRAME_HEAD_LIGHT + 3] = head.jawOpen;
            c[FRAME_HEAD_FILL + 3] = head.mouth.neutral;
            c[FRAME_HEAD_VIEW + 3] = head.mouth.halfWidth;
            c[FRAME_NECK_AXIS + 3] = head.openingHeight;
            for (let i = 0; i < 4; i++) {
                c[FRAME_NECK_FADE + i] = head.neck.fade[i];
                c[FRAME_GAZE + i] = head.gaze[i];
            }
            for (let shell = 0; shell < DRAWN_SHELLS; shell++) {
                for (let i = 0; i < 4; i++) {
                    c[FRAME_OUTLINE_RECTS + shell * 4 + i] = head.outlines[shell].rect[i];
                }
            }
        }

        // Draws some of the drawn head's triangles (by their order in it), a part's.
        private drawHeadPart(frame: Frame, pipeline: int, range: int, part: DrawnPart) {
            const head = this.drawnHead[0];
            const push: int[] = [part < DRAWN_SHELLS ? part : 0, 0, 0, 0];
            frame.beginDrawToFramebuffer(this.drawnPipelines[pipeline], this.characterFramebuffer);
            frame.drawAddBindingSet(this.drawnSet);
            frame.drawSetIndexBuffer(this.drawnIndices);
            frame.drawAddVertexBuffer(this.drawnVertices, 0, 0);
            frame.drawIndexedRangeWithPushConstants(head.indexCount[range], head.firstIndex[range], head.firstVertex[part],
                Ref(push[0]), 16);
        }

        private drawDrawnHead(frame: Frame) {
            const head = this.drawnHead[0];
            this.drawHeadPart(frame, 0, 0, DrawnPart.Face);
            this.drawHeadPart(frame, 0, 1, DrawnPart.RightEar);
            this.drawHeadPart(frame, 0, 2, DrawnPart.LeftEar);
            this.drawHeadPart(frame, 0, 3, DrawnPart.Neck);
            if (head.isOpen(DrawnPart.LeftEye)) {
                this.drawHeadPart(frame, 1, 4, DrawnPart.LeftEye);
            }
            if (head.isOpen(DrawnPart.RightEye)) {
                this.drawHeadPart(frame, 1, 6, DrawnPart.RightEye);
            }
            this.drawHeadPart(frame, 2, 5, DrawnPart.LeftEye);
            this.drawHeadPart(frame, 2, 7, DrawnPart.RightEye);
            this.drawHeadPart(frame, 2, 8, DrawnPart.Mouth);
        }

        // The guides of DLSS 5: all of the frame that has depth, the fine strands too.
        private drawGuides(frame: Frame, dlss5: Dlss5, seated: boolean) {
            const push: int[] = [0, 0, 0, 0];
            dlss5.beginDraw(frame, GuidePart.Backdrop, this.characterSets[0], MovedBy.Palette);
            frame.drawVerticesWithPushConstants(3, Ref(push[0]), 16);
            this.drawCharacter(frame, DrawPass.Guides, this.characterFramebuffer, false);
            if (seated) {
                dlss5.beginDraw(frame, GuidePart.Character, this.seatShadowSet, MovedBy.Seat);
                frame.drawSetIndexBuffer(this.seatIndices);
                frame.drawAddVertexBuffer(this.seatVertices, 0, 0);
                frame.drawAddVertexBuffer(this.seatMorphs, 1, 0);
                frame.drawAddVertexBuffer(this.seatMorphs, 2, 0);
                push[2] = 1;
                frame.drawIndexedRangeWithPushConstants(this.seatIndexCount, 0, 0, Ref(push[0]), 16);
            }
            if (this.drawsHead()) {
                const head = this.drawnHead[0];
                this.drawHeadGuides(frame, dlss5, GuidePart.DrawnSkin, 0, DrawnPart.Face);
                this.drawHeadGuides(frame, dlss5, GuidePart.DrawnSkin, 1, DrawnPart.RightEar);
                this.drawHeadGuides(frame, dlss5, GuidePart.DrawnSkin, 2, DrawnPart.LeftEar);
                this.drawHeadGuides(frame, dlss5, GuidePart.DrawnSkin, 3, DrawnPart.Neck);
                if (head.isOpen(DrawnPart.LeftEye)) {
                    this.drawHeadGuides(frame, dlss5, GuidePart.DrawnEyes, 4, DrawnPart.LeftEye);
                }
                if (head.isOpen(DrawnPart.RightEye)) {
                    this.drawHeadGuides(frame, dlss5, GuidePart.DrawnEyes, 6, DrawnPart.RightEye);
                }
                this.drawHeadGuides(frame, dlss5, GuidePart.DrawnInk, 5, DrawnPart.LeftEye);
                this.drawHeadGuides(frame, dlss5, GuidePart.DrawnInk, 7, DrawnPart.RightEye);
                this.drawHeadGuides(frame, dlss5, GuidePart.DrawnInk, 8, DrawnPart.Mouth);
            }
            if (this.drawsLocks()) {
                for (let i = 0; i < 2; i++) {
                    dlss5.beginDraw(frame, i == 0 ? GuidePart.Locks : GuidePart.LockContour, this.hairSet, MovedBy.Locks);
                    frame.drawSetIndexBuffer(this.hairIndices);
                    frame.drawAddVertexBuffer(this.hairVertices, 0, 0);
                    frame.drawIndexed(this.hairIndexCount);
                }
            }
            if (this.drawsStrands()) {
                dlss5.beginDraw(frame, GuidePart.Strands, this.strandSet, MovedBy.Cards);
                frame.drawSetIndexBuffer(this.strandIndices);
                frame.drawIndexedInstanced(SPAN_INDICES, this.strands[0].spanCount);
            }
        }

        private drawHeadGuides(frame: Frame, dlss5: Dlss5, guide: GuidePart, range: int, part: DrawnPart) {
            const head = this.drawnHead[0];
            const push: int[] = [0, 0, 0, 0];
            dlss5.beginDraw(frame, guide, this.drawnSet, MovedBy.Palette);
            frame.drawSetIndexBuffer(this.drawnIndices);
            frame.drawAddVertexBuffer(this.drawnVertices, 0, 0);
            dlss5.addVerticesBefore(frame, MovedBy.DrawnHead, 1);
            frame.drawIndexedRangeWithPushConstants(head.indexCount[range], head.firstIndex[range], head.firstVertex[part],
                Ref(push[0]), 16);
        }

        // What the frame shows, for DLSS 5: with another, nothing of the last one is where it was.
        private lookName(seated: boolean): string {
            const s = this.settings;
            return `${s.viewMode} ${s.animation} ${seated} ${this.drawsHead()} ${this.drawsLocks()} ${this.drawsStrands()}`;
        }

        private drawSolidHair(frame: Frame) {
            for (let i = 0; i < 2; i++) {
                frame.beginDrawToFramebuffer(this.hairPipelines[i], this.characterFramebuffer);
                frame.drawAddBindingSet(this.hairSet);
                frame.drawSetIndexBuffer(this.hairIndices);
                frame.drawAddVertexBuffer(this.hairVertices, 0, 0);
                frame.drawIndexed(this.hairIndexCount);
            }
        }

        private drawCharacter(frame: Frame, pass: DrawPass, framebuffer: FramebufferHandle, shadow: boolean) {
            const look = this.settings.viewMode == ViewMode.Anime ? 1 : 0;
            const push: int[] = [0, pass == DrawPass.Solid ? 1 : 0, 0, 0];
            const drawn = this.drawsHead();
            const locks = this.drawsLocks();
            const strands = this.drawsStrands();
            const dlss5 = this.dlss5;
            const guides = pass == DrawPass.Guides;
            for (let d = 0; d < this.drawIndexCount.length; d++) {
                const material = this.drawMaterial[d];
                const materialClass = this.materialClass[material];
                if (drawn && (materialClass == MaterialClass.Eye || materialClass == MaterialClass.Fiber
                    || materialClass == MaterialClass.Lash || materialClass == MaterialClass.Teeth)) {
                    // The drawn head has its own.
                    continue;
                }
                if ((strands || (locks && !shadow)) && materialClass == MaterialClass.Hair) {
                    continue;
                }
                const blended = this.materialAlpha[material] == AlphaMode.Blend;
                if (!shadow && !guides && blended != (pass != DrawPass.Opaque)) {
                    continue;
                }
                // Solid brows and lashes are drawn with the rest.
                const fiber = blended && (materialClass == MaterialClass.Fiber || materialClass == MaterialClass.Lash);
                if (pass == DrawPass.Fibers ? !fiber : fiber && !shadow && (guides || this.drawsFibersOver())) {
                    continue;
                }
                const sides = this.materialDoubleSided[material];
                if (shadow) {
                    frame.beginDrawToFramebuffer(this.shadowPipelines[sides], framebuffer);
                    frame.drawAddBindingSet(this.shadowSets[material]);
                } else if (guides && dlss5) {
                    dlss5.beginDraw(frame, sides == 0 ? GuidePart.Character : GuidePart.DoubleSided, this.shadowSets[material], MovedBy.Palette);
                    dlss5.addVerticesBefore(frame, MovedBy.Morphs, 2);
                } else if (pass == DrawPass.Fibers) {
                    frame.beginDrawToFramebuffer(this.fiberPipeline, framebuffer);
                    frame.drawAddBindingSet(this.characterSets[material]);
                } else {
                    frame.beginDrawToFramebuffer(this.characterPipelines[look * 6 + pass * 2 + sides], framebuffer);
                    if (this.settings.eyes.color > 0 && this.eyeSetOf[material] >= 0) {
                        frame.drawAddBindingSet(this.eyeSets[this.eyeSetOf[material] + (this.drawIsRight[d] ? 1 : 0)]);
                    } else {
                        frame.drawAddBindingSet(this.characterSets[material]);
                    }
                }
                frame.drawSetIndexBuffer(this.indexBuffer);
                frame.drawAddVertexBuffer(this.vertexBuffer, 0, 0);
                frame.drawAddVertexBuffer(this.morphBuffer, 1, 0);
                push[0] = this.drawFirstMatrix[d];
                const headless = drawn && materialClass == MaterialClass.Skin && d != this.edgeDraw;
                // The expressions would move the throat away from the drawn neck.
                push[2] = headless ? 1 : 0;
                frame.drawIndexedRangeWithPushConstants(headless ? this.drawnHead[0].bodyIndexCount : this.drawIndexCount[d],
                    headless ? this.drawnHead[0].bodyFirstIndex : this.drawFirstIndex[d], this.drawBaseVertex[d], Ref(push[0]), 16);
            }
        }

        // How far the hair is from its style, or without hair the skirt from where the bones have it, in millimetres.
        hairSwing(): number {
            if (this.drawsLocks()) {
                return 1000.0 * this.lockMotion[0].farthest();
            }
            if (this.drawsStrands()) {
                return 1000.0 * this.cardMotion[0].farthest();
            }
            return this.hasSkirt() ? 1000.0 * this.skirtMotion[0].farthest() : 0.0;
        }

        private createStrandPipeline(vertexShader: ShaderHandle): GraphicsPipelineHandle {
            const strands = GraphicsPipelineDesc.create(vertexShader, this.strandPS);
            strands.addBindingLayout(this.strandLayout);
            strands.setDepthState(1, 0, ComparisonFunc.Greater);
            strands.setDepthClip(true);
            strands.setRasterState(CullMode.None, FillMode.Solid, 1);
            strands.setBlendState(true, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add,
                BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add);
            return this.own(this.app.createGraphicsPipelineFromDesc(strands, this.strandFramebuffer));
        }

        // The drawn hair's movement for a frame of a test, before it's drawn.
        private swingHair(breeze: number) {
            this.swingSkirt(TEST_FRAME_SECONDS, breeze);
            if (!this.settings.hairSways) {
                return;
            }
            if (this.drawsLocks()) {
                this.lockMotion[0].update(this.rig, TEST_FRAME_SECONDS, breeze);
            } else if (this.drawsStrands()) {
                this.cardMotion[0].update(this.rig, TEST_FRAME_SECONDS, breeze);
            }
        }

        private moveHair(commandList: CommandList, motion: HairMotion, offsets: BufferHandle, seconds: number) {
            if (this.settings.hairSways) {
                motion.update(this.rig, seconds, this.settings.breeze);
            } else {
                motion.rest();
            }
            commandList.writeBuffer(offsets, Ref(motion.offsets[0]), motion.offsets.length * 4);
        }

        onRender(frameHandle: FrameHandle) {
            const frame = new Frame(frameHandle);
            const width = frame.getWidth();
            const height = frame.getHeight();
            const commandList = frame.getCommandList();
            const settings = this.settings;
            if (this.targetWidth != width || this.targetHeight != height) {
                this.createTargets(frame, width, height);
            }
            const remembering = this.dlss5;
            if (remembering) {
                remembering.remember(commandList);
            }

            const idles = settings.idle && settings.animation < 0;
            if (settings.settle > 0.0) {
                // From how it stands, for the hair not to be thrown there.
                this.rig.setPose(PoseId.None, true);
                this.rig.setRoutine(settings.routine, true);
                this.rig.update(settings.animation, settings.time, idles);
                this.swingHair(0.0);
                this.rig.setPose(settings.bodyPose, false);
                while (settings.settle > 0.0) {
                    this.rig.advance(TEST_FRAME_SECONDS);
                    this.rig.update(settings.animation, settings.time, idles);
                    this.swingHair(0.0);
                    settings.settle -= TEST_FRAME_SECONDS;
                }
            }
            this.rig.setPose(settings.bodyPose, false);
            this.rig.setRoutine(settings.routine, settings.stillFace);
            while (settings.warmUp > 0.0) {
                this.rig.advance(TEST_FRAME_SECONDS);
                this.rig.update(settings.animation, settings.time, settings.idle && settings.animation < 0);
                this.swingHair(settings.breeze);
                settings.time += TEST_FRAME_SECONDS * settings.speed;
                settings.warmUp -= TEST_FRAME_SECONDS;
            }
            this.rig.advance(settings.fixedStep ? TEST_FRAME_SECONDS : settings.frameSeconds);
            this.rig.update(settings.animation, settings.time, settings.idle && settings.animation < 0);
            commandList.writeBuffer(this.paletteBuffer, Ref(this.rig.palette[0]), this.rig.matrixCount * MATRIX_SIZE);
            const frameSeconds = settings.fixedStep ? TEST_FRAME_SECONDS : settings.frameSeconds;
            this.camera.follow(settings.followed && this.isMoving() ? this.rig.travel() : [0.0, 0.0, 0.0],
                settings.stillFace ? 1000.0 : frameSeconds);
            const seated = this.rig.isSeated() && this.seat.length > 0;
            if (seated) {
                const place = this.seat[0].place(this.rig.hipHeight(), this.rig.hipAhead(), this.rig.floor());
                commandList.writeBuffer(this.seatPalette, Ref(place[0]), MATRIX_SIZE);
            }
            const clipSeconds = settings.animation >= 0 ? this.rig.clipTime(settings.animation, settings.time) : 0.0;
            const faceSeconds = settings.stillFace ? 0.0 : settings.fixedStep ? TEST_FRAME_SECONDS : settings.frameSeconds;
            const hairSeconds = settings.fixedStep ? TEST_FRAME_SECONDS : settings.frameSeconds;
            if (this.hasSkirt()) {
                this.swingSkirt(hairSeconds, settings.breeze);
                this.skirtMotion[0].upload(commandList, this.morphBuffer);
            }
            if (this.drawsStrands()) {
                this.moveHair(commandList, this.cardMotion[0], this.cardOffsets, hairSeconds);
            }
            if (this.drawsLocks()) {
                this.moveHair(commandList, this.lockMotion[0], this.lockOffsets, hairSeconds);
            }
            const tangent = settings.lights.tangent(STUDIO_TANGENT, width / height);
            if (tangent != this.camera.tangent) {
                this.camera.setLens(tangent);
            }
            this.followCursor(width / height);
            this.face.routine = idles ? settings.routine : Routine.None;
            this.face.routineSeconds = settings.time;
            if (this.face.update(this.isMoving() ? -1 : settings.animation, clipSeconds, faceSeconds, settings.stillFace)) {
                const first = this.face.firstVertex;
                commandList.writeBufferAt(this.morphBuffer, first * MORPH_SIZE, this.face.morphs(), this.face.vertexCount * MORPH_SIZE);
            }
            const projection = perspProjD3DStyleReverse(2.0 * Math.atan(this.camera.tangent), width / height, Z_NEAR);
            this.frameConstants[FRAME_VIEW_MODE] = settings.viewMode;
            this.updateConstants(commandList, projection);

            commandList.beginMarker("Shadow Map");
            commandList.clearDepth(this.shadowMap, 1.0);
            if (settings.shadows) {
                this.drawCharacter(frame, DrawPass.Opaque, this.shadowFramebuffer, true);
                if (seated) {
                    this.drawSeat(frame, this.shadowFramebuffer, true);
                }
            }
            commandList.endMarker();

            commandList.beginMarker("Character");
            commandList.clearTextureFloat(this.msColor, 0.0, 0.0, 0.0, 0.0);
            commandList.clearTextureFloat(this.msDiffuse, 0.0, 0.0, 0.0, 0.0);
            commandList.clearDepth(this.msDepth, 0.0);
            const push: int[] = [0, 0, 0, 0];
            frame.beginDrawToFramebuffer(this.backdropPipeline, this.characterFramebuffer);
            frame.drawAddBindingSet(this.characterSets[0]);
            frame.drawVerticesWithPushConstants(3, Ref(push[0]), 16);
            this.drawCharacter(frame, DrawPass.Opaque, this.characterFramebuffer, false);
            if (seated) {
                this.drawSeat(frame, this.characterFramebuffer, false);
            }
            if (this.drawsHead()) {
                this.drawDrawnHead(frame);
            }
            if (this.drawsLocks()) {
                this.drawSolidHair(frame);
            }
            this.drawCharacter(frame, DrawPass.Solid, this.characterFramebuffer, false);
            this.drawCharacter(frame, DrawPass.Blend, this.characterFramebuffer, false);
            commandList.resolveTexture(this.color, this.msColor);
            commandList.resolveTexture(this.diffuse, this.msDiffuse);
            commandList.endMarker();

            // Apart from the rest: they are blended as the image's colors, not as light.
            commandList.beginMarker("Strands");
            if (this.drawsFibersOver()) {
                commandList.clearTextureFloat(this.msStrands, 0.0, 0.0, 0.0, 0.0);
                this.drawCharacter(frame, DrawPass.Fibers, this.strandFramebuffer, false);
                if (this.drawsStrands()) {
                    frame.beginDrawToFramebuffer(this.settings.rtxcrHair ? this.rtxcrStrandPipeline : this.strandPipeline,
                        this.strandFramebuffer);
                    frame.drawAddBindingSet(this.strandSet);
                    frame.drawSetIndexBuffer(this.strandIndices);
                    frame.drawIndexedInstanced(SPAN_INDICES, this.strands[0].spanCount);
                }
                commandList.resolveTexture(this.strandColor, this.msStrands);
            } else {
                commandList.clearTextureFloat(this.strandColor, 0.0, 0.0, 0.0, 0.0);
            }
            commandList.endMarker();

            commandList.beginMarker("Scattering");
            const reach = SCATTER_METRES * settings.scattering * 0.5;
            const post: f32[] = [0.0, 0.0, settings.exposure, 0.0];
            if (settings.rtxcrSkin) {
                // RTXCR's profile is in metres, and one pass does.
                const skin: f32[] = [settings.scattering * 0.5 * projection[0], settings.scattering * 0.5 * projection[5],
                    settings.scattering, 0.0];
                frame.beginDrawToFramebuffer(this.rtxcrScatterPipeline, this.scatterFramebuffers[1]);
                frame.drawAddBindingSet(this.scatterSets[0]);
                frame.drawVerticesWithPushConstants(3, Ref(skin[0]), 16);
            } else {
                for (let axis = 0; axis < 2; axis++) {
                    post[0] = axis == 0 ? reach * projection[0] : 0.0;
                    post[1] = axis == 1 ? reach * projection[5] : 0.0;
                    frame.beginDrawToFramebuffer(this.scatterPipeline, this.scatterFramebuffers[axis]);
                    frame.drawAddBindingSet(this.scatterSets[axis]);
                    frame.drawVerticesWithPushConstants(3, Ref(post[0]), 16);
                }
            }
            commandList.endMarker();

            commandList.beginMarker("Composite");
            const format = this.app.getBackBufferFormat();
            post[0] = 0.0;
            post[1] = 0.0;
            const dlss5 = this.dlss5;
            if (dlss5 && dlss5.enabled) {
                frame.beginDrawToFramebuffer(this.enhancedPipeline, dlss5.imageFramebuffer);
                frame.drawAddBindingSet(this.compositeSet);
                frame.drawVerticesWithPushConstants(3, Ref(post[0]), 16);
                commandList.endMarker();

                commandList.beginMarker("DLSS 5");
                dlss5.begin(commandList, this.frameConstants, FRAME_VIEW_PROJ, FRAME_HAIR_TO_WORLD, FRAME_HEAD_TO_WORLD, FRAME_FOCUS,
                    this.lookName(seated), width, height);
                this.drawGuides(frame, dlss5, seated);
                dlss5.finish(commandList, frame);
                commandList.endMarker();
                return;
            }
            post[3] = format == Format.SRGBA8_UNORM || format == Format.SBGRA8_UNORM ? 0.0 : 1.0;
            frame.beginDraw(this.compositePipeline);
            frame.drawAddBindingSet(this.compositeSet);
            frame.drawVerticesWithPushConstants(3, Ref(post[0]), 16);
            commandList.endMarker();
        }
    }

    // --- Settings window -----------------------------------------------------------------------

    class UserInterface {
        private viewer: Viewer;
        private clips: string;
        private poses: string;

        constructor(viewer: Viewer) {
            this.viewer = viewer;
            // The combo box's items: the file's pose, then its clips.
            this.clips = "Rest pose";
            this.poses = "Standing|" + POSE_NAMES.join("|");
            for (const name of viewer.rig.animationNames) {
                this.clips += "|" + name;
            }
        }

        init(app: App) {
            return !app.addImGuiPass(this.buildUI).isNull();
        }

        buildUI() {
            const s = this.viewer.settings;
            const rig = this.viewer.rig;
            ImGui.setNextWindowPos(10.0, 10.0);
            ImGui.begin("Humanoit Character", true);
            ImGui.text(`${s.frameSeconds > 0.0 ? Math.round(1.0 / s.frameSeconds) : 0} FPS`);
            if (ImGui.button("Body (B)")) {
                this.viewer.frameShot(CameraShot.Body);
            }
            if (ImGui.button("Face (F)")) {
                this.viewer.frameShot(CameraShot.Face);
            }
            s.turntable = ImGui.checkbox("Turntable (T)", s.turntable);
            ImGui.separator();
            s.viewMode = ImGui.combo("View", s.viewMode, "Realistic|Clay|Normals|Anime");
            if (s.viewMode == ViewMode.Anime) {
                if (this.viewer.hasDrawnHead()) {
                    s.drawnHead = ImGui.checkbox("Drawn head", s.drawnHead);
                    if (s.drawnHead) {
                        s.animeFaceLight = ImGui.sliderFloat("Face shading", s.animeFaceLight, 0.0, 1.0);
                    }
                }
                if (this.viewer.hasSolidHair()) {
                    s.solidHair = ImGui.checkbox("Solid hair", s.solidHair);
                }
                s.lightHeight = ImGui.sliderFloat("Light height", s.lightHeight, -30.0, 90.0);
                s.animeShadow = ImGui.sliderFloat("Shadow strength", s.animeShadow, 0.0, 1.0);
                s.animeBands = ImGui.sliderFloat("Shadow bands", s.animeBands, 0.0, 1.0);
                s.animeSoftness = ImGui.sliderFloat("Edge softness", s.animeSoftness, 0.0, 1.0);
                s.animeWarmth = ImGui.sliderFloat("Shadow warmth", s.animeWarmth, 0.0, 1.0);
                s.animeHighlight = ImGui.sliderFloat("Highlights", s.animeHighlight, 0.0, 1.0);
                s.animeInk = ImGui.sliderFloat("Line weight", s.animeInk, 0.0, 1.0);
                s.animeDetailInk = ImGui.sliderFloat("Inner lines", s.animeDetailInk, 0.0, 1.0);
            } else {
                if (this.viewer.hasFineHair()) {
                    s.fineHair = ImGui.checkbox("Fine strands", s.fineHair);
                    if (GltfTools.hasRtxcrHair() && s.fineHair) {
                        s.rtxcrHair = ImGui.checkbox("RTXCR hair light", s.rtxcrHair);
                    }
                }
                s.scattering = ImGui.sliderFloat("Skin scattering", s.scattering, 0.0, 3.0);
                if (GltfTools.hasRtxcrHair()) {
                    s.rtxcrSkin = ImGui.checkbox("RTXCR skin scattering", s.rtxcrSkin);
                }
            }
            if (this.viewer.hasGarments()) {
                s.clothDetail = ImGui.checkbox("Cloth detail", s.clothDetail);
                if (this.viewer.hasSkinDetail()) {
                    s.skinDetail = ImGui.sliderFloat("Skin detail", s.skinDetail, 0.0, 2.0);
                    s.skinGlow = ImGui.sliderFloat("Skin glow", s.skinGlow, 0.0, 2.0);
                }
            }
            if (this.viewer.hasSkinDetail() && ImGui.collapsingHeader("Skin")) {
                this.buildSkin();
            }
            if ((this.viewer.hasClass(MaterialClass.Hair) || this.viewer.hasClass(MaterialClass.Fiber)) && ImGui.collapsingHeader("Hair colors")) {
                this.buildHairColors();
            }
            if (this.viewer.hasMakeup() && ImGui.collapsingHeader("Eye colors")) {
                this.buildEyeColors();
            }
            if (this.viewer.hasMakeup() && ImGui.collapsingHeader("Makeup")) {
                this.buildMakeup();
            }
            if (this.viewer.hasFineHair() || this.viewer.hasSolidHair()) {
                s.hairSways = ImGui.checkbox("Hair sways", s.hairSways);
                if (this.viewer.hasSkirt()) {
                    s.skirtSways = ImGui.checkbox("Skirt sways", s.skirtSways);
                }
                s.breeze = ImGui.sliderFloat("Breeze", s.breeze, 0.0, 1.0);
            }
            if (s.viewMode != ViewMode.Anime) {
                s.mood = ImGui.combo("Light rig", s.mood, MOODS);
                if (ImGui.collapsingHeader("Lamps")) {
                    s.keyPower = ImGui.sliderFloat("Key light", s.keyPower, 0.0, 2.0);
                    s.fillPower = ImGui.sliderFloat("Fill light", s.fillPower, 0.0, 2.0);
                    s.rimPower = ImGui.sliderFloat("Rim light", s.rimPower, 0.0, 2.0);
                    s.ambientPower = ImGui.sliderFloat("Ambient light", s.ambientPower, 0.0, 2.0);
                    this.buildLights();
                }
            }
            const dlss5 = this.viewer.dlss5;
            if (dlss5) {
                dlss5.enabled = ImGui.checkbox("DLSS 5", dlss5.enabled);
                if (dlss5.enabled && ImGui.collapsingHeader("DLSS 5 settings")) {
                    dlss5.intensity = ImGui.sliderFloat("Intensity", dlss5.intensity, 0.0, 1.0);
                    dlss5.toneStrength = ImGui.sliderFloat("Tone strength", dlss5.toneStrength, 0.0, 1.0);
                    dlss5.structureStrength = ImGui.sliderFloat("Structure strength", dlss5.structureStrength, 0.0, 1.0);
                    dlss5.model = ImGui.combo("Model", dlss5.model, "A|B|C");
                    dlss5.useAutoMask = ImGui.checkbox("Automatic mask", dlss5.useAutoMask);
                    if (dlss5.useAutoMask) {
                        dlss5.skinStrength = ImGui.sliderFloat("Skin strength", dlss5.skinStrength, 0.0, 1.0);
                    }
                }
            }
            s.exposure = ImGui.sliderFloat("Exposure", s.exposure, 0.1, 4.0);
            s.lightAngle = ImGui.sliderFloat("Light angle", s.lightAngle, -180.0, 180.0);
            s.shadows = ImGui.checkbox("Shadows", s.shadows);
            this.buildLens();
            ImGui.separator();
            if (rig.animationNames.length > 0) {
                const animation = ImGui.combo("Clip", s.animation + 1, this.clips) - 1;
                if (animation != s.animation) {
                    s.animation = animation;
                    s.time = 0.0;
                }
            }
            if (s.animation >= 0) {
                const duration = rig.animationDurations[s.animation];
                if (rig.isMotion(s.animation)) {
                    s.followed = ImGui.checkbox("Camera follows", s.followed);
                }
                s.playing = ImGui.checkbox("Play (Space)", s.playing);
                s.speed = ImGui.sliderFloat("Speed", s.speed, 0.0, 2.0);
                const time = s.time - Math.floor(s.time / duration) * duration;
                const scrubbed = ImGui.sliderFloat("Time", time, 0.0, duration);
                if (scrubbed != time) {
                    s.time = scrubbed;
                }
            } else {
                if (rig.canPose()) {
                    s.bodyPose = ImGui.combo("Pose", s.bodyPose + 1, this.poses) - 1;
                }
                if (rig.canIdle()) {
                    s.idle = ImGui.checkbox("Idle motion", s.idle);
                    if (s.idle) {
                        s.routine = ImGui.combo("Routine", s.routine, ROUTINES);
                    }
                }
            }
            this.buildExpressions();
            ImGui.end();
        }

        private buildSkin() {
            const s = this.viewer.settings.skin;
            const gain = s.tone * 1000.0 + s.melanin + s.warmth * 0.001 + s.blood * 0.000001;
            ImGui.pushItemWidth(170.0);
            const finish = ImGui.combo("Finish", s.finish, SKIN_FINISHES);
            if (finish != s.finish) {
                s.setFinish(finish);
            }
            s.tone = ImGui.combo("Tone", s.tone, SKIN_TONES);
            s.melanin = ImGui.sliderFloat("Melanin", s.melanin, -100.0, 100.0);
            s.warmth = ImGui.sliderFloat("Warmth", s.warmth, -100.0, 100.0);
            s.blood = ImGui.sliderFloat("Blood", s.blood, 0.0, 100.0);
            s.flush = ImGui.sliderFloat("Cheeks and nose", s.flush, 0.0, 100.0);
            s.underEyes = ImGui.sliderFloat("Under eyes", s.underEyes, 0.0, 100.0);
            s.mottling = ImGui.sliderFloat("Mottling", s.mottling, 0.0, 100.0);
            s.sun = ImGui.sliderFloat("Sun", s.sun, 0.0, 100.0);
            s.freckles = ImGui.sliderFloat("Freckles", s.freckles, 0.0, 100.0);
            s.freckleSize = ImGui.sliderFloat("Freckle size", s.freckleSize, 40.0, 240.0);
            s.freckleDepth = ImGui.sliderFloat("Freckle depth", s.freckleDepth, 0.0, 100.0);
            s.bodyFreckles = ImGui.sliderFloat("Body freckles", s.bodyFreckles, 0.0, 100.0);
            s.spots = ImGui.sliderFloat("Larger spots", s.spots, 0.0, 100.0);
            s.roughness = ImGui.sliderFloat("Roughness", s.roughness, 0.0, 100.0);
            s.oil = ImGui.sliderFloat("Oiliness", s.oil, 0.0, 100.0);
            s.gloss = ImGui.sliderFloat("Oil gloss", s.gloss, 0.0, 100.0);
            s.zoneOil = ImGui.sliderFloat("T-zone oil", s.zoneOil, 0.0, 100.0);
            s.sweat = ImGui.sliderFloat("Sweat", s.sweat, 0.0, 100.0);
            s.lines = ImGui.sliderFloat("Fine lines", s.lines, 0.0, 100.0);
            s.dryness = ImGui.sliderFloat("Dryness", s.dryness, 0.0, 100.0);
            ImGui.popItemWidth();
            // The foundation follows the skin it's on.
            if (gain != s.tone * 1000.0 + s.melanin + s.warmth * 0.001 + s.blood * 0.000001) {
                this.viewer.matchFoundation();
            }
        }

        private buildDye(label: string, dye: Dye) {
            const kind = ImGui.combo(label, dye.kind, HAIR_COLORS);
            if (kind != dye.kind) {
                dye.setKind(kind);
            }
            if (dye.kind > 0) {
                this.editDye(`${label} is`, dye);
            }
        }

        private editDye(label: string, dye: Dye) {
            if (ImGui.colorEdit4(label, Ref(dye.color[0]), 170.0)) {
                dye.setOther();
            }
        }

        // A checkbox, and the color if it's set: from the rig's on.
        private buildTint(label: string, tint: Tint, rig: int[]) {
            const on = ImGui.checkbox(label, tint.on);
            if (on && !tint.on) {
                tint.set(rig);
            }
            tint.on = on;
            if (on) {
                ImGui.colorEdit4(`##${label}`, Ref(tint.color[0]), 170.0);
            }
        }

        private buildLights() {
            const s = this.viewer.settings;
            const l = s.lights;
            const mood = s.mood;
            l.portrait = ImGui.checkbox("Portrait lights", l.portrait);
            l.warmth = ImGui.sliderFloat("Key warmth", l.warmth, -1.0, 1.0);
            if (!l.portrait) {
                const height = l.keyHeight == RIG_HEIGHT ? l.rigKeyHeight(mood) : l.keyHeight;
                const chosen = ImGui.sliderFloat("Key height", height, LOWEST_KEY, HIGHEST_KEY);
                if (chosen != height) {
                    l.keyHeight = chosen;
                }
            }
            this.buildTint("Key color", l.key, l.rigColor(mood, Lamp.Key));
            this.buildTint("Fill color", l.fill, l.rigColor(mood, Lamp.Fill));
            this.buildTint("Ambient color", l.ambient, l.rigColor(mood, Lamp.Sky));
            this.buildTint("Backdrop color", l.backdrop, l.edge(mood));
            const alone = ImGui.checkbox("Rim on its own", l.rimAlone);
            if (alone && !l.rimAlone) {
                l.rimPower = s.rimPower;
            }
            l.rimAlone = alone;
            if (alone) {
                l.rimAngle = ImGui.sliderFloat("Rim angle", l.rimAngle, -180.0, 180.0);
                l.rimHeight = ImGui.sliderFloat("Rim height", l.rimHeight, -80.0, 80.0);
                l.rimPower = ImGui.sliderFloat("Rim strength", l.rimPower, 0.0, 2.0);
                this.buildTint("Rim color", l.rim, l.rigColor(mood, Lamp.Edge));
            }
        }

        private buildLens() {
            const l = this.viewer.settings.lights;
            const lens = ImGui.combo("Lens", l.lens, LENSES);
            if (lens != l.lens) {
                l.setLens(lens);
            }
            if (lens == OTHER_LENS) {
                l.focalLength = ImGui.sliderFloat("Focal length, mm", l.focalLength, SHORTEST_LENS, LONGEST_LENS);
            }
        }

        private buildHairColors() {
            const hair = this.viewer.settings.hair;
            ImGui.pushItemWidth(170.0);
            if (this.viewer.hasClass(MaterialClass.Hair)) {
                this.buildDye("Hair", hair.hair);
                if (hair.hair.kind > 0) {
                    this.editDye("Roots are", hair.root);
                    hair.rootLength = ImGui.sliderFloat("Root length, mm", hair.rootLength, 0.0, 120.0);
                    hair.rootBlend = ImGui.sliderFloat("Root blend, mm", hair.rootBlend, 1.0, 80.0);
                    hair.contrast = ImGui.sliderFloat("Color contrast", hair.contrast, 0.0, 1.0);
                }
            }
            if (this.viewer.hasLocks()) {
                hair.accentShare = ImGui.sliderFloat("Accent locks", hair.accentShare, 0.0, 1.0);
                if (hair.accentShare > 0.0) {
                    this.editDye("Accent is", hair.accent);
                }
            }
            if (this.viewer.hasClass(MaterialClass.Fiber)) {
                this.buildDye("Brows", hair.brows);
            }
            if (this.viewer.hasClass(MaterialClass.Lash)) {
                this.buildDye("Lashes", hair.lashes);
                if (hair.lashes.kind > 0) {
                    hair.lashPigment = ImGui.sliderFloat("Lash pigment", hair.lashPigment, 0.0, 1.0);
                    hair.lashRedness = ImGui.sliderFloat("Lash redness", hair.lashRedness, 0.0, 1.0);
                    hair.lashLightness = ImGui.sliderFloat("Lash lightness", hair.lashLightness, 0.0, 1.0);
                    hair.whiteLashes = ImGui.sliderFloat("White lashes", hair.whiteLashes, 0.0, 1.0);
                }
            }
            ImGui.popItemWidth();
        }

        private buildEyeColors() {
            const s = this.viewer.settings;
            const e = s.eyes;
            if (s.viewMode == ViewMode.Anime && s.drawnHead && this.viewer.hasDrawnHead()) {
                ImGui.text("The drawn head has its own");
                return;
            }
            ImGui.pushItemWidth(170.0);
            const color = ImGui.combo("Eyes like", e.color, EYE_COLORS);
            if (color != e.color) {
                e.setColor(color);
            }
            if (e.color > 0) {
                e.pattern = ImGui.combo("Iris pattern", e.pattern, IRIS_PATTERNS);
                e.innerHue = ImGui.sliderFloat("Inner hue", e.innerHue, 0.0, 1.0);
                e.innerLight = ImGui.sliderFloat("Inner lightness", e.innerLight, 0.0, 1.0);
                e.outerHue = ImGui.sliderFloat("Outer hue", e.outerHue, 0.0, 1.0);
                e.outerLight = ImGui.sliderFloat("Outer lightness", e.outerLight, 0.0, 1.0);
                e.reach = ImGui.sliderFloat("Inner color's reach", e.reach, 0.0, 1.0);
                e.saturation = ImGui.sliderFloat("Iris saturation", e.saturation, 0.0, 4.0);
                e.clefts = ImGui.sliderFloat("Iris clefts", e.clefts, 0.0, 1.0);
                e.pupil = ImGui.sliderFloat("Pupil", e.pupil, 0.85, 1.2);
                e.ring = ImGui.sliderFloat("Limbal ring", e.ring, 0.6, 0.85);
                e.vessels = ImGui.sliderFloat("Vessels", e.vessels, 0.0, 2.0);
            }
            ImGui.popItemWidth();
        }

        private buildMakeup() {
            const s = this.viewer.settings;
            const m = s.makeup;
            if (s.viewMode == ViewMode.Anime && s.drawnHead && this.viewer.hasDrawnHead()) {
                ImGui.text("The drawn head wears none");
                return;
            }
            ImGui.pushItemWidth(170.0);
            m.eyes = ImGui.combo("Eye makeup", m.eyes, EYE_STYLES);
            if (m.eyes != EyeMakeup.None) {
                ImGui.colorEdit4("Eye color", Ref(m.eyeColor[0]), 170.0);
                ImGui.colorEdit4("Liner color", Ref(m.linerColor[0]), 170.0);
                m.eyeOpacity = ImGui.sliderFloat("Eye opacity", m.eyeOpacity, 0.0, 1.0);
                m.linerStrength = ImGui.sliderFloat("Liner strength", m.linerStrength, 0.0, 1.0);
                m.eyeEdge = ImGui.sliderFloat("Eye edge", m.eyeEdge, 0.0, 1.0);
                m.eyeMetal = ImGui.sliderFloat("Eye shimmer", m.eyeMetal, 0.0, 1.0);
            }
            m.blush = ImGui.combo("Blush", m.blush, BLUSH_STYLES);
            if (m.blush != BlushStyle.None) {
                ImGui.colorEdit4("Blush color", Ref(m.blushColor[0]), 170.0);
                m.blushOpacity = ImGui.sliderFloat("Blush opacity", m.blushOpacity, 0.0, 1.0);
            }
            m.lips = ImGui.combo("Lipstick", m.lips, LIP_STYLES);
            if (m.lips != LipStyle.None) {
                ImGui.colorEdit4("Lip color", Ref(m.lipColor[0]), 170.0);
                m.lipOpacity = ImGui.sliderFloat("Lip opacity", m.lipOpacity, 0.0, 1.0);
                m.lipRoughness = ImGui.sliderFloat("Lip roughness", m.lipRoughness, 0.0, 1.0);
                m.lipMetal = ImGui.sliderFloat("Lip shimmer", m.lipMetal, 0.0, 1.0);
            }
            m.foundation = ImGui.checkbox("Foundation", m.foundation);
            if (m.foundation) {
                ImGui.colorEdit4("Foundation color", Ref(m.foundationColor[0]), 170.0);
                m.foundationOpacity = ImGui.sliderFloat("Foundation opacity", m.foundationOpacity, 0.0, 1.0);
                m.concealer = ImGui.sliderFloat("Concealer", m.concealer, 0.0, 1.0);
            }
            ImGui.popItemWidth();
        }

        private buildExpressions() {
            const face = this.viewer.face;
            if (face.names.length == 0) {
                return;
            }
            ImGui.separator();
            if (face.hasPresets()) {
                const preset = ImGui.combo("Expression", face.preset, EXPRESSION_PRESETS);
                if (preset != face.preset) {
                    face.setPreset(preset);
                }
                if (this.viewer.hasFolds()) {
                    const s = this.viewer.settings;
                    s.foldDetail = ImGui.sliderFloat("Skin folds", s.foldDetail, 0.0, 2.0);
                }
            }
            if (face.canBlink()) {
                face.blinking = ImGui.checkbox("Blink", face.blinking);
            }
            if (face.canLook()) {
                const settings = this.viewer.settings;
                settings.eyeMode = ImGui.combo("Eyes", settings.eyeMode, "Still|Glance around|Follow the cursor");
            }
            if (ImGui.collapsingHeader("All expressions")) {
                if (ImGui.button("Reset")) {
                    face.setPreset(0);
                }
                ImGui.beginChild("Expressions", 330.0, 320.0, true);
                ImGui.pushItemWidth(130.0);
                for (let i = 0; i < face.names.length; i++) {
                    face.targets[i] = ImGui.sliderFloat(face.names[i], face.targets[i], 0.0, 1.0);
                }
                ImGui.popItemWidth();
                ImGui.endChild();
            }
        }
    }

    // An angle not asked for.
    const NO_ANGLE = 1000.0;

    class HumanoitViewerArgs extends Args {
        // -face: starts at the face.
        face = false;
        // -view full (the realistic look)|clay|normals|anime.
        viewMode: int = ViewMode.Full;
        // -ownHead: the anime look with the character's own head, not the drawn one.
        ownHead = false;
        // -hairCards: the hair cards as they are, made neither into fine strands nor, in the anime look, into solid locks.
        hairCards = false;
        // -lightAngle <degrees>: turns the lights around the character, 180 for the key light behind it.
        lightAngle = NO_ANGLE;
        // -mood nocturne|daylight|sienna|carbon|softbox: the realistic look's light rig and backdrop.
        mood = "Nocturne";
        // -lamps <key,fill,rim,ambient>: how strong its lights are, 1 as it has them.
        lamps = "";
        // -portraitLights: Humanoit's lights for portraits, in place of the rig's.
        portraitLights = false;
        // -keyColor, -fillColor, -rimColor, -ambientColor, -backdrop <RRGGBB>: other colors than the rig's.
        keyColor = "";
        fillColor = "";
        rimColor = "";
        ambientColor = "";
        backdrop = "";
        // -keyWarmth <-1 to 1>, and -keyHeight <-30 to 80 degrees above the horizon>.
        keyWarmth = 0.0;
        keyHeight = RIG_HEIGHT;
        // -rim <angle,height,power>: a rim light that stays there when the others turn.
        rim = "";
        // -lens <15 to 300>: the lens' focal length in millimetres, on Super 35 film.
        lens = 0.0;
        // -rtxcrHair: the fine strands lit by RTXCR's formula, in builds with HUMANOIT_RTXCR_DIR.
        rtxcrHair = false;
        // -rtxcrSkin: light scattered under the skin by RTXCR's profile, in the same builds.
        rtxcrSkin = false;
        // -dlss5: DLSS 5 over the finished image, in builds with DONUT_WITH_DLSS_NR, on an RTX GPU.
        dlss5 = false;
        // -closeUp <height,size>: a part of the character: its middle's height and its size, in the character's heights.
        closeUp = "";
        // -plainCloth: the garments as their maps are, without yarns, leather, metal and the shade of their folds.
        plainCloth = false;
        // -skinDetail <0 to 2>: how strong the skin's pores and grain and the lips' folds are; 0 for the maps alone.
        skinDetail = 1.0;
        // -skinGlow <0 to 2>: how much light comes through thin skin, as of ears, and catches on its down.
        skinGlow = 1.0;
        // -foldDetail <0 to 2>: how much an expression folds and flushes the skin.
        foldDetail = 1.0;
        // -skin natural|matte|dewy|oily|exercise|freckled|weathered: the skin's finish.
        skin = "natural";
        // -skinTone <1 to 16>: the skin's tone, from the lightest to the darkest; 0 for the export's.
        skinTone: int = 0;
        // -hairColor, -browColor <1 to 8 or RRGGBB>: one of Humanoit's swatches or another color; 0 for the export's.
        // -rootColor, -rootLength <mm>, -rootBlend <mm>: a color the colored hair has grown out in from the scalp.
        hairColor = "0";
        browColor = "0";
        rootColor = "302522";
        rootLength = 0.0;
        rootBlend = 14.0;
        // -accentColor <1 to 8 or RRGGBB>, -accentShare <0 to 1>: another color for that share of the hair's locks.
        accentColor = "bc6746";
        accentShare = 0.0;
        // -lashColor <1 to 8 or RRGGBB>: the lashes' dye; 0 for the export's color. -lashPigment, -lashRedness <0 to 1>: their own
        // pigment under it, and how red that is (white, ffffff, for lashes without dye).
        lashColor = "0";
        lashPigment = 0.0;
        lashRedness = 0.0;
        // -eyeColor <1 to 12>: one of Humanoit's eyes; 0 for the export's.
        eyeColor: int = 0;
        // -makeup off|natural|evening|cat|mod: what is painted on the character's own face.
        makeup = "off";
        // -yaw, -pitch <degrees>: turns the camera around the character, from the front.
        yaw = NO_ANGLE;
        pitch = NO_ANGLE;
        // -scattering <scale>: the skin's scattering, 0 for none.
        scattering = 1.0;
        // -lightHeight <degrees>: the anime look's light above the horizon.
        lightHeight = 15.0;
        // -time <seconds>: stops the clip at this time.
        time = -1.0;
        // -skinnedSkirt: skirts go with the bones, not as cloth.
        skinnedSkirt = false;
        // -breeze <strength>: the breeze the hair moves in, 0 for none (as it is with -time), or 1.
        breeze = -1.0;
        // -warmUp <seconds>: the first frame shows the character after it has moved this long.
        warmUp = 0.0;
        // -pose <T|Relaxed|Stride|Squat|Contrapposto|Reach|Sitting>: how a character without clips stands, or sits.
        pose = "";
        // -motions <file.fbx|folder|archive.zip>: movements for the character, as Mixamo's; and -clip <name>: the one of them, or
        // of the character's own clips, to start with.
        motions = "";
        clip = "";
        // -still: a character without clips stays in the file's pose, without the idle motion.
        still = false;
        // -routine <free|standard|quiet|expressive>: Humanoit's loop of 5 seconds the idle motion goes on in, if any.
        routine = "free";
        // -ui: the settings window under -test too.
        showUI = false;
        // -expression <preset or name=weight,name=weight...>: holds a facial expression.
        expression = "";
        // -eyes still|glance|cursor: what the eyes do by themselves.
        eyeMode: int = EyeMode.Glance;
        // -cursor <x,y>: where the cursor is until it moves, in the window's width and height from its top left.
        cursor = "";
        // -litMin, -litMax <percent>: how much of the frame -test wants the lit character to cover.
        litMin = 4.0;
        litMax = 60.0;
        // -shorts <0 or 1>: whether -test wants the viewer to have added shorts under the skirt.
        shorts: int = -1;
        // -swingMin, -swingMax <millimetres>: how far -test wants the hair, or a skirt, to have swung at most.
        swingMin = 0.0;
        swingMax = -1.0;
        // -paintMin, -paintMax <percent>: how much of the frame -test wants red makeup on dark skin to cover.
        paintMin = 0.0;
        paintMax = -1.0;
        // -reliefMin, -reliefMax <percent>: how much of the frame -test wants fine relief to cover.
        reliefMin = 0.0;
        reliefMax = -1.0;

        protected parseOptions() {
            this.face = this.hasFlag("-face");
            this.showUI = this.hasFlag("-ui");
            this.still = this.hasFlag("-still");
            this.pose = this.optionValue("-pose", "");
            this.motions = this.optionValue("-motions", "");
            this.clip = this.optionValue("-clip", "");
            this.warmUp = parseFloat(this.optionValue("-warmUp", "0.0"));
            this.breeze = parseFloat(this.optionValue("-breeze", "-1.0"));
            this.ownHead = this.hasFlag("-ownHead");
            this.hairCards = this.hasFlag("-hairCards");
            this.rtxcrHair = this.hasFlag("-rtxcrHair");
            this.rtxcrSkin = this.hasFlag("-rtxcrSkin");
            this.dlss5 = this.hasFlag("-dlss5");
            this.closeUp = this.optionValue("-closeUp", "");
            this.plainCloth = this.hasFlag("-plainCloth");
            this.skinnedSkirt = this.hasFlag("-skinnedSkirt");
            this.skinDetail = parseFloat(this.optionValue("-skinDetail", "1.0"));
            this.skinGlow = parseFloat(this.optionValue("-skinGlow", "1.0"));
            this.foldDetail = parseFloat(this.optionValue("-foldDetail", "1.0"));
            this.skin = this.optionValue("-skin", "natural");
            this.skinTone = parseInt(this.optionValue("-skinTone", "0"));
            this.hairColor = this.optionValue("-hairColor", "0");
            this.browColor = this.optionValue("-browColor", "0");
            this.rootColor = this.optionValue("-rootColor", "302522");
            this.rootLength = parseFloat(this.optionValue("-rootLength", "0.0"));
            this.rootBlend = parseFloat(this.optionValue("-rootBlend", "14.0"));
            this.accentColor = this.optionValue("-accentColor", "bc6746");
            this.accentShare = parseFloat(this.optionValue("-accentShare", "0.0"));
            this.lashColor = this.optionValue("-lashColor", "0");
            this.lashPigment = parseFloat(this.optionValue("-lashPigment", "0.0"));
            this.lashRedness = parseFloat(this.optionValue("-lashRedness", "0.0"));
            this.eyeColor = parseInt(this.optionValue("-eyeColor", "0"));
            this.makeup = this.optionValue("-makeup", "off");
            this.lightAngle = parseFloat(this.optionValue("-lightAngle", `${NO_ANGLE}`));
            this.portraitLights = this.hasFlag("-portraitLights");
            this.keyColor = this.optionValue("-keyColor", "");
            this.fillColor = this.optionValue("-fillColor", "");
            this.rimColor = this.optionValue("-rimColor", "");
            this.ambientColor = this.optionValue("-ambientColor", "");
            this.backdrop = this.optionValue("-backdrop", "");
            this.keyWarmth = parseFloat(this.optionValue("-keyWarmth", "0.0"));
            this.keyHeight = parseFloat(this.optionValue("-keyHeight", `${RIG_HEIGHT}`));
            this.rim = this.optionValue("-rim", "");
            this.lens = parseFloat(this.optionValue("-lens", "0.0"));
            this.mood = this.optionValue("-mood", "Nocturne");
            this.lamps = this.optionValue("-lamps", "");
            this.yaw = parseFloat(this.optionValue("-yaw", `${NO_ANGLE}`));
            this.pitch = parseFloat(this.optionValue("-pitch", `${NO_ANGLE}`));
            this.expression = this.optionValue("-expression", "");
            this.routine = this.optionValue("-routine", "free");
            const eyes = this.optionValue("-eyes", "glance");
            if (eyes == "still") {
                this.eyeMode = EyeMode.Still;
            } else if (eyes == "cursor") {
                this.eyeMode = EyeMode.FollowCursor;
            }
            this.cursor = this.optionValue("-cursor", "");
            this.litMin = parseFloat(this.optionValue("-litMin", "4.0"));
            this.litMax = parseFloat(this.optionValue("-litMax", "60.0"));
            this.shorts = parseInt(this.optionValue("-shorts", "-1"));
            this.swingMin = parseFloat(this.optionValue("-swingMin", "0.0"));
            this.swingMax = parseFloat(this.optionValue("-swingMax", "-1.0"));
            this.paintMin = parseFloat(this.optionValue("-paintMin", "0.0"));
            this.paintMax = parseFloat(this.optionValue("-paintMax", "-1.0"));
            this.reliefMin = parseFloat(this.optionValue("-reliefMin", "0.0"));
            this.reliefMax = parseFloat(this.optionValue("-reliefMax", "-1.0"));
            const view = this.optionValue("-view", "full");
            if (view == "clay") {
                this.viewMode = ViewMode.Clay;
            } else if (view == "normals") {
                this.viewMode = ViewMode.Normals;
            } else if (view == "anime") {
                this.viewMode = ViewMode.Anime;
            }
            this.scattering = parseFloat(this.optionValue("-scattering", "1.0"));
            this.lightHeight = parseFloat(this.optionValue("-lightHeight", "15.0"));
            this.time = parseFloat(this.optionValue("-time", "-1.0"));
        }
    }

    export function main(argc: int, argv: Ref<string>) {
        // Under the JIT the shaders can't be found from the executable's name (see Donut_SetAppName).
        Program.setAppName("humanoit_viewer");

        const args = new HumanoitViewerArgs(argc, argv, TEST_FRAMES);
        args.parseArgs();

        // DLSS needs Vulkan extensions of its own.
        const options = args.dlss5 ? args.options | AppOptions.Dlss : args.options;
        const app = App.createWithOptions(args.api, WINDOW_TITLE, 1280, 960, options);
        if (app.isNull()) {
            console.log("Cannot initialize a graphics device with the requested parameters");
            return 1;
        }
        console.log(`Renderer: ${app.getRendererString()}`);

        const settings = new Settings();
        settings.viewMode = args.viewMode;
        settings.scattering = args.scattering;
        settings.drawnHead = !args.ownHead;
        settings.solidHair = !args.hairCards;
        settings.fineHair = !args.hairCards;
        settings.rtxcrHair = args.rtxcrHair;
        settings.rtxcrSkin = args.rtxcrSkin;
        settings.clothDetail = !args.plainCloth;
        settings.skirtSways = !args.skinnedSkirt;
        settings.skinDetail = args.skinDetail;
        settings.skinGlow = args.skinGlow;
        settings.foldDetail = args.foldDetail;
        if ((args.rtxcrHair || args.rtxcrSkin) && !GltfTools.hasRtxcrHair()) {
            console.log("This build has no RTXCR: configure it with HUMANOIT_RTXCR_DIR (CMakeLists.txt)");
            app.destroy();
            return 1;
        }
        if (!settings.skin.setNamed(args.skin)) {
            console.log(`No skin is called ${args.skin}: natural, matte, dewy, oily, exercise, freckled, weathered`);
            app.destroy();
            return 1;
        }
        if (args.skinTone < 0 || args.skinTone > 16) {
            console.log("-skinTone is 1 to 16, or 0 for the export's");
            app.destroy();
            return 1;
        }
        settings.skin.tone = args.skinTone;
        const hair = settings.hair;
        if (!hair.hair.parse(args.hairColor) || !hair.brows.parse(args.browColor) || !hair.root.parse(args.rootColor)) {
            console.log(`-hairColor, -browColor and -rootColor are 1 to ${HAIR_COLOR_COUNT} or six hexadecimal digits`);
            app.destroy();
            return 1;
        }
        if (!hair.accent.parse(args.accentColor) || hair.accent.kind == 0 || !hair.lashes.parse(args.lashColor)) {
            console.log(`-accentColor and -lashColor are 1 to ${HAIR_COLOR_COUNT} or six hexadecimal digits`);
            app.destroy();
            return 1;
        }
        if (!(args.accentShare >= 0.0 && args.accentShare <= 1.0 && args.lashPigment >= 0.0 && args.lashPigment <= 1.0
            && args.lashRedness >= 0.0 && args.lashRedness <= 1.0)) {
            console.log("-accentShare, -lashPigment and -lashRedness are 0 to 1");
            app.destroy();
            return 1;
        }
        if (args.lashPigment + args.lashRedness > 0.0 && hair.lashes.kind == 0) {
            console.log("-lashPigment and -lashRedness need a -lashColor: ffffff for lashes without dye");
            app.destroy();
            return 1;
        }
        hair.accentShare = args.accentShare;
        hair.lashPigment = args.lashPigment;
        hair.lashRedness = args.lashRedness;
        if (hair.lashes.kind > 0) {
            const lash = hair.lashColor();
            console.log(`Lashes: ${lash[0]} ${lash[1]} ${lash[2]}`);
        }
        if (!(args.rootLength >= 0.0 && args.rootLength <= 120.0 && args.rootBlend >= 1.0 && args.rootBlend <= 80.0)) {
            console.log("-rootLength is 0 to 120 mm, -rootBlend 1 to 80 mm");
            app.destroy();
            return 1;
        }
        if (hair.root.kind == 0 || (args.rootLength > 0.0 && hair.hair.kind == 0)) {
            console.log("The roots need a color of their own, and a -hairColor to grow out into");
            app.destroy();
            return 1;
        }
        hair.rootLength = args.rootLength;
        hair.rootBlend = args.rootBlend;
        if (args.eyeColor < 0 || args.eyeColor > EYE_COLOR_COUNT) {
            console.log(`-eyeColor is 1 to ${EYE_COLOR_COUNT}, or 0 for the export's`);
            app.destroy();
            return 1;
        }
        settings.eyes.setColor(args.eyeColor);
        if (!settings.makeup.setLook(args.makeup)) {
            console.log(`No makeup is called ${args.makeup}: off, natural, evening, cat, mod`);
            app.destroy();
            return 1;
        }
        settings.lightHeight = args.lightHeight;
        if (args.lightAngle != NO_ANGLE) {
            settings.lightAngle = args.lightAngle;
        }
        settings.eyeMode = args.eyeMode;
        settings.idle = !args.still;
        settings.mood = findMood(args.mood);
        if (settings.mood < 0) {
            console.log(`No light rig is called ${args.mood}: nocturne, daylight, sienna, carbon, softbox`);
            app.destroy();
            return 1;
        }
        if (args.lamps != "") {
            const powers = args.lamps.split(",");
            if (powers.length != 4) {
                console.log("-lamps takes four numbers: key,fill,rim,ambient");
                app.destroy();
                return 1;
            }
            settings.keyPower = parseFloat(powers[0]);
            settings.fillPower = parseFloat(powers[1]);
            settings.rimPower = parseFloat(powers[2]);
            settings.ambientPower = parseFloat(powers[3]);
        }
        const lights = settings.lights;
        if (!lights.key.parse(args.keyColor) || !lights.fill.parse(args.fillColor) || !lights.rim.parse(args.rimColor)
            || !lights.ambient.parse(args.ambientColor) || !lights.backdrop.parse(args.backdrop)) {
            console.log("-keyColor, -fillColor, -rimColor, -ambientColor and -backdrop are six hexadecimal digits");
            app.destroy();
            return 1;
        }
        if (!(args.keyWarmth >= -1.0 && args.keyWarmth <= 1.0)
            || (args.keyHeight != RIG_HEIGHT && !(args.keyHeight >= LOWEST_KEY && args.keyHeight <= HIGHEST_KEY))) {
            console.log(`-keyWarmth is -1 to 1, -keyHeight ${LOWEST_KEY} to ${HIGHEST_KEY}`);
            app.destroy();
            return 1;
        }
        lights.portrait = args.portraitLights;
        lights.warmth = args.keyWarmth;
        lights.keyHeight = args.keyHeight;
        lights.rimHeight = StudioLights.rigRimHeight();
        if (args.rim != "") {
            const rim = args.rim.split(",");
            if (rim.length != 3) {
                console.log("-rim takes three numbers: angle,height,power");
                app.destroy();
                return 1;
            }
            lights.rimAlone = true;
            lights.rimAngle = parseFloat(rim[0]);
            lights.rimHeight = parseFloat(rim[1]);
            lights.rimPower = parseFloat(rim[2]);
        } else if (lights.rim.on) {
            console.log("-rimColor is of a rim light on its own: with -rim <angle,height,power>");
            app.destroy();
            return 1;
        }
        if (args.lens != 0.0) {
            if (!(args.lens >= SHORTEST_LENS && args.lens <= LONGEST_LENS)) {
                console.log(`-lens is ${SHORTEST_LENS} to ${LONGEST_LENS} mm`);
                app.destroy();
                return 1;
            }
            lights.lens = OTHER_LENS;
            lights.focalLength = args.lens;
        }
        settings.routine = findRoutine(args.routine);
        if (settings.routine < 0) {
            console.log(`No idle routine is called ${args.routine}: free, standard, quiet, expressive`);
            app.destroy();
            return 1;
        }
        settings.warmUp = args.warmUp;
        settings.fixedStep = args.test;
        settings.resizeAt = args.resizeAt;
        settings.stillFace = args.expression != "" || args.time >= 0.0;
        if (args.time >= 0.0) {
            settings.time = args.time;
            settings.playing = false;
            settings.breeze = 0.0;
        }
        if (args.breeze >= 0.0) {
            settings.breeze = args.breeze;
        }
        const viewer = new Viewer(app, settings);
        viewer.motionPath = args.motions;
        viewer.wantsDlss5 = args.dlss5;
        if (!viewer.init(args.scenePath != "" ? args.scenePath : DEFAULT_SCENE)) {
            app.destroy();
            return 1;
        }
        if (args.expression != "" && !viewer.face.set(args.expression)) {
            console.log(`The character has no expression ${args.expression}`);
            app.destroy();
            return 1;
        }
        if ((args.motions != "" || args.clip != "") && !viewer.startClip(args.clip)) {
            console.log(`The character has no clip ${args.clip}`);
            app.destroy();
            return 1;
        }
        if (args.pose != "" && !viewer.takePose(args.pose)) {
            console.log(`The character can't take a pose ${args.pose}`);
            app.destroy();
            return 1;
        }
        if (args.makeup != "off" && !viewer.hasMakeup()) {
            console.log("The character has no face for makeup: eyes with lids, as Humanoit's");
            app.destroy();
            return 1;
        }
        if ((hair.hair.kind > 0 && !viewer.hasClass(MaterialClass.Hair)) || (hair.brows.kind > 0 && !viewer.hasClass(MaterialClass.Fiber))) {
            console.log("The character has no such hair or brows to color");
            app.destroy();
            return 1;
        }
        if (args.eyeColor > 0 && !viewer.hasMakeup()) {
            console.log("The character has no eyes to color: with lids, as Humanoit's");
            app.destroy();
            return 1;
        }
        const cursor = args.cursor.split(",");
        if (cursor.length == 2) {
            viewer.cursorX = parseFloat(cursor[0]);
            viewer.cursorY = parseFloat(cursor[1]);
        }
        if (args.face) {
            viewer.frameShot(CameraShot.Face);
        }
        const closeUp = args.closeUp.split(",");
        if (closeUp.length == 2) {
            viewer.closeUp(parseFloat(closeUp[0]), parseFloat(closeUp[1]));
        }
        if (args.yaw != NO_ANGLE) {
            viewer.camera.yaw = args.yaw * Math.PI / 180.0;
        }
        if (args.pitch != NO_ANGLE) {
            viewer.camera.pitch = args.pitch * Math.PI / 180.0;
        }
        const ui = new UserInterface(viewer);
        if (!args.noUI && (!args.test || args.showUI) && !ui.init(app)) {
            app.destroy();
            return 1;
        }

        const input = new InputPass(app.handle);

        app.run();
        let result = 0;
        if (args.test) {
            let failure = checkFrame(app, args.litMin, args.litMax,
                viewer.settings.viewMode == ViewMode.Anime ? backdropColor(Mood.Nocturne, BACKDROP_STOPS - 1) : lights.edge(viewer.settings.mood));
            if (args.swingMax >= 0.0) {
                const swing = viewer.hairSwing();
                console.log(`Swing: ${swing} mm`);
                if (failure == "" && (swing < args.swingMin || swing > args.swingMax)) {
                    failure = `it has swung ${swing} mm, not ${args.swingMin} to ${args.swingMax}`;
                }
            }
            const dlss5 = viewer.dlss5;
            if (dlss5) {
                console.log(`DLSS 5: ${dlss5.evaluations} frames, ${dlss5.resets} of them without one before`);
                // The first frame has none, nor has the first of another size.
                const resets = args.resizeAt >= 0 ? 2 : 1;
                if (failure == "" && (dlss5.evaluations != TEST_FRAMES || dlss5.resets != resets)) {
                    failure = `DLSS 5 ran in ${dlss5.evaluations} of ${TEST_FRAMES} frames, ${dlss5.resets} without one before, not ${resets}`;
                }
            }
            if (failure == "" && args.shorts >= 0 && viewer.shortsAdded != args.shorts) {
                failure = `shorts added under the skirt: ${viewer.shortsAdded}, not ${args.shorts}`;
            }
            if (args.paintMax >= 0.0) {
                const paint = checkPaint(app, args.paintMin, args.paintMax);
                if (failure == "") {
                    failure = paint;
                }
            }
            if (args.reliefMax >= 0.0) {
                const relief = checkRelief(app, args.reliefMin, args.reliefMax);
                if (failure == "") {
                    failure = relief;
                }
            }
            result = app.finishTest(failure);
        }
        app.destroy();
        return result;
    }
}

// tslang starts the program at a global main.
function main(argc: int, argv: Ref<string>) {
    return HumanoitViewer.main(argc, argv);
}
