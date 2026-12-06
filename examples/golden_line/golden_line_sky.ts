// The Golden Line's sky and clock, shared by the Donut example (golden_line.ts) and the NRI one
// (examples/golden_line_nri): the Globals layout (offsets into the f32 constants), the time of day's
// keys (src/render/timeofday.js) and the far ridges' drift. Nothing of Donut or NRI.
import { linearFromHex, lerp, smoothstep } from "./golden_line_world";

// Interleaved vertex: position, normal, colour (3 floats each), weights, extra (4), field (2).
export const VERTEX_FLOATS = 19;

// struct Globals in golden_line.hlsl, as f32 offsets: worldToClip, then float4s.
export const G_CAMERA_POS = 16;
export const G_CAMERA_RIGHT = 20;
export const G_CAMERA_UP = 24;
export const G_CAMERA_FORWARD = 28;
export const G_SUN_DIR = 32;
export const G_LIGHT_DIR = 36;
export const G_SUN_COLOR = 40;
export const G_ZENITH = 44;
export const G_MID = 48;
export const G_HORIZON_SUN = 52;
export const G_HORIZON_AWAY = 56;
export const G_GLOW = 60;
export const G_FOG_SUN = 64;
export const G_FOG_AWAY = 68;
export const G_VALLEY = 72;
export const G_CLOUD_LIT = 76;
export const G_CLOUD_SHADE = 80;
export const G_CLOUD_SHIFT = 84;
export const G_GROUND_BOUNCE = 88;
export const G_BOUNCE = 92;
export const G_HEMI_SKY = 96;
export const G_HEMI_GROUND = 100;
export const G_RIDGE_SHIFT = 104;
export const G_TONE = 112;
export const G_MIRROR = 116;
export const G_HEAD_POS = 120;
export const G_HEAD_DIR = 124;
export const G_FLOATS = 128;

// --- Time of day (src/render/timeofday.js) ---------------------------------------------------
// golden hour -> sunset -> dusk -> blue hour, every value that depends on the hour keyed here.

// Per key: t, sunElevation, sunIntensity, hemiIntensity, groundFill, fogDensity, valleyDensity,
// exposure, lamps, cloudAmount, glow, stars.
export const KEY_NUMBERS = 12;
export const KEYS: number[] = [
    0.0, 11.0, 5.4, 1.0, 0.64, 0.00019, 0.0017, 0.98, 0.0, 0.46, 1.0, 0.0,
    0.24, 6.2, 5.0, 0.92, 0.68, 0.00021, 0.0021, 1.02, 0.0, 0.48, 1.15, 0.0,
    0.46, 1.8, 2.9, 1.12, 0.84, 0.00022, 0.0022, 1.12, 0.3, 0.5, 1.25, 0.0,
    0.6, -1.2, 0.62, 0.9, 1.0, 0.00022, 0.002, 1.24, 0.78, 0.5, 0.9, 0.08,
    0.78, -4.2, 0.3, 0.84, 1.0, 0.0002, 0.0017, 1.38, 1.0, 0.46, 0.55, 0.4,
    1.0, -7.5, 0.26, 0.76, 1.0, 0.00018, 0.0014, 1.5, 1.0, 0.42, 0.28, 0.85,
];
// Per key: sunColor, skyZenith, skyMid, skyHorizonSun, skyHorizonAway, skyGlow, fogSun, fogAway,
// hemiSky, hemiGround, cloudLit, cloudShade (sRGB).
export const KEY_COLORS = 12;
export const COLORS: int[] = [
    0xffc683, 0x537aa9, 0xa8b2bb, 0xf6cd98, 0xe3cbac, 0xffbd72, 0xe9bd8c, 0xc3b1a6, 0xb3bbd2, 0x97744a, 0xffe0b6, 0x93929f,
    0xffac5e, 0x48699c, 0x949db2, 0xffbd78, 0xc4aca8, 0xffa653, 0xea9f68, 0xa19dac, 0x93a8d2, 0x7f5b3c, 0xffc08a, 0x7f7890,
    0xff7a34, 0x3d5880, 0x8a8b92, 0xff8c44, 0x93809e, 0xff7a30, 0xd57a52, 0x7a7494, 0x978cb4, 0x77492f, 0xff8d58, 0x584f73,
    0xff6a46, 0x233763, 0x51598a, 0xe8784e, 0x5d628c, 0xf2663a, 0x9c6366, 0x51587c, 0x6674ae, 0x332a33, 0xe97a6a, 0x353a5c,
    0x8a8fd0, 0x142348, 0x2e3d6c, 0x9c6270, 0x34426c, 0xb05a58, 0x584a66, 0x2f3b61, 0x4d609c, 0x1d1c28, 0x84607a, 0x222b4a,
    0x7c8cc8, 0x0b1634, 0x1c2a54, 0x574a6c, 0x212e55, 0x5c4668, 0x35344f, 0x1f2a4a, 0x394c86, 0x141520, 0x453e60, 0x161d38,
];
export const KEY_COUNT = 6;

// Indices into TimeOfDay.numbers and (x 3) TimeOfDay.colors.
export const SUN_ELEVATION = 1;
export const SUN_INTENSITY = 2;
export const HEMI_INTENSITY = 3;
export const GROUND_FILL = 4;
export const FOG_DENSITY = 5;
export const VALLEY_DENSITY = 6;
export const EXPOSURE = 7;
export const LAMPS = 8;
export const CLOUD_AMOUNT = 9;
export const GLOW = 10;
export const STARS = 11;
export const C_SUN = 0;
export const C_ZENITH = 1;
export const C_MID = 2;
export const C_HORIZON_SUN = 3;
export const C_HORIZON_AWAY = 4;
export const C_GLOW = 5;
export const C_FOG_SUN = 6;
export const C_FOG_AWAY = 7;
export const C_HEMI_SKY = 8;
export const C_HEMI_GROUND = 9;
export const C_CLOUD_LIT = 10;
export const C_CLOUD_SHADE = 11;

// Seconds spent crossing each stretch of the day (golden hour lingers).
export const PACE_TO: number[] = [0.46, 0.78, 1.0];
export const PACE_SECONDS: number[] = [235.0, 165.0, 110.0];

@final
@final
export class TimeOfDay {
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
export const RIDGE_DRIFT: number[] = [0.5, 0.4, 0.32, 0.26];
export const RIDGE_TILE: number[] = [9200.0, 11500.0, 15000.0, 19000.0];
export const RIDGE_AT: number[] = [0.13, 0.71, 0.57, 0.23, 0.31, 0.47, 0.83, 0.05];
