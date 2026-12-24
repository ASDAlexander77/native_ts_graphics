import { CommandList } from "../../core/donut";
import { Dice } from "./skin_relief";
import { writeLevels } from "./texel_levels";

// Other eyes for humanoit_viewer's character than its export has: nine patterns of iris fibers, colored from a palette, in a
// white with vessels of its own, painted into textures as the exports' are. After Humanoit (github.com/azakhary/humanoit,
// src/portrait/iris-fibres.js, iris-palette.js, sclera.js, eye-atlas.js and eye-defaults.js), Copyright (c) 2026 Avetis
// Zakharyan and Humanoit contributors, under the MIT License: skin_relief.ts has its text.

export const EYE_SIZE = 768;
export const EYE_COLOR_COUNT = 12;
// As combo box items.
export const EYE_COLORS = "As exported|1|2|3|4|5|6|7|8|9|10|11|12";
export const IRIS_PATTERNS = "1|2|3|4|5|6|7|8|9";

const TAU = 2.0 * Math.PI;
const FIBRE_SIZE = 512;
const PALETTE_WIDTH = 512;
const PALETTE_HEIGHT = 256;
const SHELL_SIZE = 1024;
// Millimetres of Humanoit's eye: across its texture; and what a texel of the white is.
const EYE_DIAMETER = 26.18;
const CORNEA = 0.165;
const SHELL_SCALE = SHELL_SIZE * CORNEA / 6.04;

// From slate blue through sage and hazel to a warm brown, as differences from gray.
const PIGMENTS = [
    [-4.0, 0.0, 12.0], [-9.0, 1.0, 14.0], [-6.0, 2.0, 5.0], [5.0, 2.0, -14.0], [14.0, 0.0, -24.0], [20.0, -3.0, -25.0], [10.0, -2.0, -14.0]
];

// Seed, bundles of fibers, how far out the collarette is, how deep its clefts, furrows, curl, contrast.
const PATTERNS = [
    [803.0, 73.0, 0.53, 0.98, 0.62, 0.54, 1.00],
    [491.0, 98.0, 0.44, 0.76, 0.39, 0.81, 1.10],
    [207.0, 95.0, 0.56, 0.85, 0.84, 0.38, 0.89],
    [749.0, 133.0, 0.51, 0.54, 0.91, 0.32, 1.14],
    [983.0, 48.0, 0.54, 0.91, 0.58, 0.98, 1.05],
    [567.0, 111.0, 0.48, 0.94, 0.31, 0.21, 1.20],
    [193.0, 87.0, 0.52, 0.88, 0.75, 0.71, 0.95],
    [351.0, 27.0, 0.43, 0.26, 0.12, 0.17, 0.87],
    [637.0, 158.0, 0.47, 0.72, 0.88, 0.62, 0.92]
];

// Humanoit's 12 presets: the pattern; places on the palette for the inner and the outer color; how far out the inner one
// reaches, saturation, how dark the clefts are, and vessels.
const PRESETS = [
    [2.0, 0.86, 0.14, 0.87, 0.28, 0.45, 1.04, 0.81, 0.2],
    [6.0, 0.80, 0.32, 0.82, 0.55, 0.51, 1.21, 0.99, 0.2],
    [3.0, 0.79, 0.42, 0.83, 0.53, 0.44, 1.47, 0.80, 0.2],
    [1.0, 0.28, 0.48, 0.25, 0.66, 0.51, 0.63, 0.53, 0.2],
    [6.0, 0.33, 0.78, 0.25, 0.72, 0.43, 0.58, 0.96, 0.2],
    [2.0, 0.32, 0.62, 0.31, 0.76, 0.54, 0.48, 0.82, 0.2],
    [8.0, 0.47, 0.30, 0.45, 0.52, 0.52, 0.82, 0.61, 0.2],
    [5.0, 0.56, 0.39, 0.29, 0.69, 0.46, 1.09, 0.61, 0.2],
    [6.0, 0.52, 0.41, 0.43, 0.69, 0.62, 0.89, 0.95, 0.2],
    [3.0, 0.73, 0.36, 0.30, 0.76, 0.53, 0.90, 0.73, 0.2],
    [5.0, 0.68, 0.53, 0.38, 0.77, 0.51, 1.13, 0.65, 0.2],
    [2.0, 0.29, 0.55, 0.18, 0.77, 0.53, 0.22, 0.89, 0.2]
];
// How wide the change from the one color to the other is, by preset.
const BLEND_WIDTHS = [0.29, 0.29, 0.29, 0.29, 0.29, 0.29, 0.29, 0.56, 0.29, 0.52, 0.47, 0.29];

function smaller(a: number, b: number) {
    return a < b ? a : b;
}

function larger(a: number, b: number) {
    return a > b ? a : b;
}

function saturate(x: number) {
    return x < 0.0 ? 0.0 : x > 1.0 ? 1.0 : x;
}

function smooth(a: number, b: number, x: number) {
    const t = saturate((x - a) / (b - a));
    return t * t * (3.0 - 2.0 * t);
}

function mix(a: number, b: number, t: number) {
    return a + (b - a) * t;
}

function bell(x: number) {
    return Math.exp(-x * x);
}

// To a byte, halves to the even one (as JavaScript's clamped arrays do).
function clampByte(x: number): int {
    if (x <= 0.0) {
        return 0;
    }
    if (x >= 255.0) {
        return 255;
    }
    const low = Math.floor(x);
    const rest = x - low;
    const whole: int = <int>low;
    return rest > 0.5 || (rest == 0.5 && (whole & 1) != 0) ? whole + 1 : whole;
}

function quantize(x: number): int {
    return <int>Math.floor(255.0 * saturate(x) + 0.5);
}

function encode(x: number) {
    return x <= 0.0031308 ? 12.92 * larger(0.0, x) : 1.055 * Math.pow(x, 1.0 / 2.4) - 0.055;
}

// 1 within a circle, fading out over its feather.
function circle(d: number, size: number, feather: number, middle: number) {
    return 1.0 - smooth(size - middle * feather, size + (1.0 - middle) * feather, d);
}

// The linear light of a byte of an image.
function linearBytes(): f32[] {
    const light: f32[] = [];
    for (let i = 0; i < 256; i++) {
        const v = i / 255.0;
        light.push(v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    }
    return light;
}

// What of the eyes is other than the export's: Humanoit's settings of its eye material.
@final
export class EyeLook {
    // One of EYE_COLORS; 0: the export's.
    color: int = 0;
    // One of IRIS_PATTERNS.
    pattern: int = 0;
    innerHue = 0.77;
    innerLight = 0.37;
    outerHue = 0.79;
    outerLight = 0.57;
    reach = 0.42;
    blendWidth = 0.29;
    saturation = 1.42;
    clefts = 0.84;
    // How large the pupil is, and how thick the dark ring around the iris.
    pupil = 0.95;
    ring = 0.716;
    vessels = 0.0;

    setColor(color: int) {
        this.color = color;
        if (color < 1 || color > EYE_COLOR_COUNT) {
            return;
        }
        const preset = PRESETS[color - 1];
        this.pattern = <int>preset[0] - 1;
        this.innerHue = preset[1];
        this.innerLight = preset[2];
        this.outerHue = preset[3];
        this.outerLight = preset[4];
        this.reach = preset[5];
        this.blendWidth = BLEND_WIDTHS[color - 1];
        this.saturation = preset[6];
        this.clefts = preset[7];
        this.vessels = preset[8];
        this.pupil = 0.95;
        this.ring = 0.716;
    }

    // Different for eyes that look different.
    key(): string {
        return `${this.color} ${this.pattern} ${this.innerHue} ${this.innerLight} ${this.outerHue} ${this.outerLight} ${this.reach} ${this.blendWidth} ${this.saturation} ${this.clefts} ${this.pupil} ${this.ring} ${this.vessels}`;
    }
}

// The fibers of a pattern around the pupil, by angle and radius.
@final
class IrisTissue {
    private table: f32[] = [];
    // The pattern's numbers.
    private spec: number[] = [];
    // What sample() finds: structure, occlusion, radial blend and height.
    structure = 0.0;
    occlusion = 0.0;
    radial = 0.0;
    height = 0.0;

    constructor(pattern: int) {
        for (let i = 0; i < 7; i++) {
            this.spec.push(PATTERNS[pattern][i]);
        }
        const dice = new Dice(this.spec[0]);
        for (let i = 0; i < 32768; i++) {
            this.table.push(2.0 * dice.next() - 1.0);
        }
    }

    // Repeats after a turn, of n cells.
    private noise(turn: number, n: int, y: number): number {
        const x = (turn + 2.0) * n;
        const fx = Math.floor(x);
        const fy = Math.floor(y);
        const t = x - fx;
        const r = y - fy;
        const u = t * t * (3.0 - 2.0 * t);
        const v = r * r * (3.0 - 2.0 * r);
        const row: int = <int>fy * 641;
        const left: int = <int>fx % n;
        const right = left + 1 == n ? 0 : left + 1;
        const table = this.table;
        return mix(mix(table[(row + left) & 32767], table[(row + right) & 32767], u),
            mix(table[(row + 641 + left) & 32767], table[(row + 641 + right) & 32767], u), v);
    }

    sample(a: number, r: number) {
        const bundles: int = <int>this.spec[1];
        const collar = this.spec[2];
        const depth = this.spec[3];
        const furrows = this.spec[4];
        const curl = this.spec[5];
        const contrast = this.spec[6];
        const drift = this.noise(a, 18, 4.0 * r);
        const phase = a + curl * (0.009 * drift + 0.003 * this.noise(a, 43, 7.0 * r) + 0.0011 * this.noise(a, 135, 11.0 * r));
        const ridge = collar + 0.067 * this.noise(phase, 17, 9.0) + 0.044 * this.noise(phase, 57, 8.0) + 0.022 * this.noise(phase, 122, 9.0);
        const d = r - ridge - 0.016 * this.noise(phase, 210, 4.0 * r);
        const beam = this.noise(phase, bundles, 5.0 * r + 11.0);
        const stretch = r + 0.089 * beam;
        const thread = this.noise(phase, 233, 8.0 * r + 20.0) + 0.55 * this.noise(phase, 376, r * 11.0 + 33.0);
        const grain = this.noise(a, 479, r * 75.0 + 18.0);
        const opening = this.noise(phase, 45, r * 7.0 + 21.0) + 0.28 * beam + 0.1 * thread;
        const pit = smooth(0.06, 0.78, opening) * bell((d - 0.052) / 0.173);
        const lip = bell((d + 0.016 * beam + 0.007 * thread) / 0.022);
        const gate = bell((stretch - 0.64) / 0.42);
        const rim = smooth(0.78, 1.0, r);
        const fold = 58.0 * r + 1.7 * this.noise(a, 13, 29.0) + 0.5 * beam;
        const groove = smooth(0.54, 0.73, r) * bell((Math.cos(fold) - 1.0) / 0.26) * furrows;
        const pigment = this.noise(phase, 23, r * 2.0 + 18.0);
        const border = smooth(-0.058, 0.105, d + 0.043 * thread + 0.026 * beam);
        const weave = this.noise(phase + 0.008 * r, 143, 15.0 * r + 17.0);
        const twist = this.noise(phase - 0.022 * r, 197, 12.0 * r + 6.0);
        const lace = bell((d + 0.046 * beam + 0.018 * weave) / 0.022);
        const filament = beam * 0.103 + (thread * 0.17 + grain * 0.105 + weave * 0.113 + twist * 0.105) * (0.41 + 0.59 * gate) * depth;
        const body = filament + (0.25 * lip + 0.18 * lace - 0.28 * pit) * depth - 0.098 * groove + 0.075 * gate - 0.14;
        this.structure = saturate(0.461 + contrast * (0.74 * body + 0.054 * pigment) - 0.076 * rim + 0.055 * border);
        this.occlusion = saturate(0.690 + body * 1.08 - 0.32 * rim + 0.062 * border - 0.15 * bell((r - 0.25) / 0.065));
        this.radial = saturate(smooth(0.20, 1.03, r) + 0.065 * pigment + 0.085 * body);
        this.height = saturate(0.5 + body * 1.42 - 0.1 * rim);
    }
}

// A pattern's texels, RGBA8: structure, occlusion, radial blend and height.
export function paintFibres(pattern: int): int[] {
    const tissue = new IrisTissue(pattern);
    const texels: int[] = [];
    for (let y = 0; y < FIBRE_SIZE; y++) {
        for (let x = 0; x < FIBRE_SIZE; x++) {
            const u = (2.0 * x + 1.0) / FIBRE_SIZE - 1.0;
            const v = (2.0 * y + 1.0) / FIBRE_SIZE - 1.0;
            const r = Math.sqrt(u * u + v * v);
            if (r < 0.18 || r > 1.01) {
                texels.push(0);
                continue;
            }
            tissue.sample(Math.atan2(v, u) / TAU, r);
            texels.push(quantize(tissue.structure) | (quantize(tissue.occlusion) << 8) | (quantize(tissue.radial) << 16)
                | (quantize(tissue.height) << 24));
        }
    }
    return texels;
}

// The irises' colors: from blue to brown across, from dark to light down.
export function paintPalette(): int[] {
    const texels: int[] = [];
    const last = PIGMENTS.length - 1;
    for (let y = 0; y < PALETTE_HEIGHT; y++) {
        for (let x = 0; x < PALETTE_WIDTH; x++) {
            const u = x / (PALETTE_WIDTH - 1.0);
            const t = u * last;
            const j: int = <int>smaller(Math.floor(t), last - 1.0);
            const out = (u - 0.58) / 0.25;
            const near = larger(0.0, 1.0 - out * out);
            const v = y / (PALETTE_HEIGHT - 1.0);
            const luma = 33.0 + 77.0 * v + 4.0 * u * v;
            const chroma = 0.5 + 0.55 * Math.sin(Math.PI * v) + 0.25 * u * v;
            const warmth = near * near * v * v;
            const from = PIGMENTS[j];
            const to = PIGMENTS[j + 1];
            const r = clampByte(luma + chroma * mix(from[0], to[0], t - j) + warmth * 4.0);
            const g = clampByte(luma + chroma * mix(from[1], to[1], t - j) + warmth);
            const b = clampByte(luma + chroma * mix(from[2], to[2], t - j) - warmth * 18.0);
            texels.push(r | (g << 8) | (b << 16) | (255 << 24));
        }
    }
    return texels;
}

function zeros(count: int): f32[] {
    const values: f32[] = [];
    for (let i = 0; i < count; i++) {
        values.push(0.0);
    }
    return values;
}

// The white of the eye and, for more vessels, what it's times: RGBA8 texels.
@final
export class EyeWhite {
    base: int[] = [];
    vessels: int[] = [];
    private dice: Dice = new Dice(627491.0);
    private veins: f32[] = zeros(SHELL_SIZE * SHELL_SIZE);

    constructor() {
        const count = 52;
        for (let j = 0; j < count; j++) {
            const a = TAU * (j + this.dice.next()) / count;
            const d = 10.1 + 4.0 * this.dice.next();
            const bearing = a + Math.PI + (this.dice.next() - 0.5) * 0.75;
            const radius = 0.013 + 0.042 * this.dice.next();
            this.grow(d * Math.cos(a), d * Math.sin(a), bearing, radius, 5.4 + 4.5 * this.dice.next(), 2);
        }
        const tissue = zeros(256 * 256);
        this.addNoise(tissue, 12, 0.53);
        this.addNoise(tissue, 25, 0.29);
        this.addNoise(tissue, 61, 0.15);
        this.addNoise(tissue, 133, 0.09);
        const web = zeros(256 * 256);
        this.addNoise(web, 53, 0.56);
        this.addNoise(web, 96, 0.32);
        this.addNoise(web, 159, 0.22);
        const fine = zeros(256 * 256);
        this.addNoise(fine, 44, 0.26);
        this.addNoise(fine, 115, 0.19);
        this.addNoise(fine, 220, 0.12);
        this.paint(tissue, web, fine);
    }

    // Smooth noise that repeats after 256 texels, of n x n cells.
    private addNoise(field: f32[], n: int, gain: number) {
        const lattice: f32[] = [];
        for (let k = 0; k < n * n; k++) {
            lattice.push((this.dice.next() - 0.5) * 2.0 * gain);
        }
        const cell: int[] = [];
        const weight: number[] = [];
        for (let i = 0; i < 256; i++) {
            const t = <number>(i * n) / 256.0;
            const low = Math.floor(t);
            cell.push(<int>low);
            weight.push(smooth(0.0, 1.0, t - low));
        }
        const row = zeros(n + 1);
        let k = 0;
        for (let y = 0; y < 256; y++) {
            const b = cell[y];
            const f = weight[y];
            const next = (b + 1) % n;
            for (let i = 0; i < n; i++) {
                row[i] = lattice[b * n + i] * (1.0 - f) + lattice[next * n + i] * f;
            }
            row[n] = row[0];
            for (let x = 0; x < 256; x++) {
                const a = cell[x];
                const t = weight[x];
                field[k] = field[k] + (row[a] * (1.0 - t) + row[a + 1] * t);
                k++;
            }
        }
    }

    // A vessel from a place (in millimetres) on, which branches.
    private grow(fromX: number, fromY: number, angle: number, radius: number, length: number, depth: int) {
        const size = SHELL_SIZE;
        const dice = this.dice;
        const veins = this.veins;
        let x = fromX;
        let y = fromY;
        let next = 0.32 + dice.next() * 0.95;
        let bearing = angle;
        let turn = 0.0;
        const phase = dice.next() * TAU;
        for (let d = 0.0; d < length; d += 0.045) {
            const d2 = x * x + y * y;
            if (d2 < 23.0 || d2 > 324.0) {
                break;
            }
            const taper = smooth(0.0, 0.55, 1.0 - d / length);
            const u = x * SHELL_SCALE + size / 2;
            const v = y * SHELL_SCALE + size / 2;
            const wide = 1.0 + SHELL_SCALE * radius * (0.24 + 0.58 * taper);
            const gain = taper * smaller(1.0, radius * 25.0) * (depth == 2 ? smooth(0.0, 2.5, d) : 1.0);
            const span: int = <int>Math.ceil(wide * 1.65);
            const column: int = <int>Math.floor(u);
            const row: int = <int>Math.floor(v);
            for (let j = row - span; j <= row + span; j++) {
                for (let i = column - span; i <= column + span; i++) {
                    const k = i + j * size;
                    if (k < 0 || k >= size * size) {
                        continue;
                    }
                    const q = ((i - u) * (i - u) + (j - v) * (j - v)) / (wide * wide);
                    const value = gain / (1.0 + q * (1.0 + 0.6 * q));
                    if (value > veins[k]) {
                        veins[k] = value;
                    }
                }
            }
            turn = 0.72 * turn + (dice.next() - 0.5) * 0.28;
            bearing += turn + 0.063 * (angle - bearing) + 0.048 * Math.sin(9.0 * d + phase);
            x += 0.045 * Math.cos(bearing);
            y += 0.045 * Math.sin(bearing);
            if (depth > 0 && d > next && length - d > 1.0) {
                const side = dice.next() < 0.5 ? 1.0 : -1.0;
                const away = bearing + side * (0.4 + dice.next() * 0.9);
                this.grow(x, y, away, radius * 0.67, (length - d) * (0.4 + dice.next() * 0.55), depth - 1);
                next = d + 0.46 + dice.next() * 1.45;
            }
        }
    }

    private paint(tissue: f32[], web: f32[], fine: f32[]) {
        const size = SHELL_SIZE;
        const low = zeros(257);
        const middle = zeros(257);
        for (let y = 0; y < size; y++) {
            const row = (y >> 2) * 256;
            const next = (row + 256) & 65535;
            const v = (y & 3) * 0.25;
            for (let x = 0; x < 256; x++) {
                low[x] = tissue[row + x] * (1.0 - v) + tissue[next + x] * v;
                middle[x] = web[row + x] * (1.0 - v) + web[next + x] * v;
            }
            low[256] = low[0];
            middle[256] = middle[0];
            const grains = (y & 255) << 8;
            const dy: number = y - size / 2;
            for (let x = 0; x < size; x++) {
                const a = x >> 2;
                const u = (x & 3) * 0.25;
                const shade = low[a] * (1.0 - u) + low[a + 1] * u;
                const capillary = middle[a] * (1.0 - u) + middle[a + 1] * u + fine[grains + (x & 255)];
                const dx: number = x - size / 2;
                const radius = Math.sqrt(dx * dx + dy * dy) / SHELL_SCALE;
                const d = radius + shade * 1.25;
                const depth = 0.36 * smooth(5.7, 13.0, d) + 0.64 * smooth(10.4, 14.7, d);
                const network = 1.0 - smooth(0.0, 0.32, Math.abs(capillary));
                const variation = shade * 6.0 + capillary * 4.0;
                const vessel = smooth(4.8, 7.2, radius) * this.veins[y * size + x] * larger(0.0, 0.88 + 0.66 * shade + 0.55 * capillary);
                const blush = network * 8.0 + vessel * 33.0 + shade * 12.0;
                this.base.push(clampByte(190.0 + variation + depth * 6.0 + vessel * 2.0)
                    | (clampByte(190.0 + variation - depth * 45.0 - blush) << 8)
                    | (clampByte(186.0 + variation - depth * 50.0 - blush) << 16) | (255 << 24));
                const congestion = network * 20.0 + vessel * 42.0 + shade * 15.0;
                this.vessels.push(clampByte(243.0 + variation - depth * 9.0 - vessel * 8.0)
                    | (clampByte(239.0 - depth * 14.0 - congestion) << 8)
                    | (clampByte(238.0 - depth * 14.0 - congestion) << 16) | (255 << 24));
            }
        }
    }
}

// Paints the two eyes' textures.
@final
export class EyePainter {
    private light: f32[] = linearBytes();
    private palette: int[] = [];
    private white: EyeWhite[] = [];
    private fibres: int[] = [];
    private fibresOf: int = -1;
    private painted = "";
    // What take() found, and the palette's color for the iris.
    private r = 0.0;
    private g = 0.0;
    private b = 0.0;
    private h = 0.0;
    private red = 0.0;
    private green = 0.0;
    private blue = 0.0;

    // Paints the textures (the left eye's and the right one's) if the look isn't what they have. tone: the skin's linear color,
    // which the white takes a little of.
    upload(commandList: CommandList, look: EyeLook, tone: number[], left: TextureHandle, right: TextureHandle) {
        const key = `${look.key()} ${tone[0]} ${tone[1]} ${tone[2]}`;
        if (key == this.painted) {
            return;
        }
        this.painted = key;
        writeLevels(commandList, left, this.paint(look, tone, 0), EYE_SIZE, EYE_SIZE);
        writeLevels(commandList, right, this.paint(look, tone, 1), EYE_SIZE, EYE_SIZE);
    }

    // Texels at a place, u and v from 0 to 1 across them, bilinearly; as linear light if they're an image's.
    private take(texels: int[], width: int, height: int, u: number, v: number, repeats: boolean, isImage: boolean) {
        const x = u * width - 0.5;
        const y = v * height - 0.5;
        const fx = Math.floor(x);
        const fy = Math.floor(y);
        let x0: int = <int>fx;
        let y0: int = <int>fy;
        let x1 = x0 + 1;
        let y1 = y0 + 1;
        if (repeats) {
            // (Their sizes are powers of two.)
            x0 = x0 & (width - 1);
            x1 = x1 & (width - 1);
            y0 = y0 & (height - 1);
            y1 = y1 & (height - 1);
        } else {
            x0 = x0 < 0 ? 0 : x0 >= width ? width - 1 : x0;
            x1 = x1 < 0 ? 0 : x1 >= width ? width - 1 : x1;
            y0 = y0 < 0 ? 0 : y0 >= height ? height - 1 : y0;
            y1 = y1 < 0 ? 0 : y1 >= height ? height - 1 : y1;
        }
        const t = x - fx;
        const s = y - fy;
        const a = texels[y0 * width + x0];
        const b = texels[y0 * width + x1];
        const c = texels[y1 * width + x0];
        const d = texels[y1 * width + x1];
        const wa = (1.0 - t) * (1.0 - s);
        const wb = t * (1.0 - s);
        const wc = (1.0 - t) * s;
        const wd = t * s;
        if (isImage) {
            const light = this.light;
            this.r = wa * light[a & 255] + wb * light[b & 255] + wc * light[c & 255] + wd * light[d & 255];
            this.g = wa * light[(a >> 8) & 255] + wb * light[(b >> 8) & 255] + wc * light[(c >> 8) & 255] + wd * light[(d >> 8) & 255];
            this.b = wa * light[(a >> 16) & 255] + wb * light[(b >> 16) & 255] + wc * light[(c >> 16) & 255] + wd * light[(d >> 16) & 255];
        } else {
            this.r = (wa * (a & 255) + wb * (b & 255) + wc * (c & 255) + wd * (d & 255)) / 255.0;
            this.g = (wa * ((a >> 8) & 255) + wb * ((b >> 8) & 255) + wc * ((c >> 8) & 255) + wd * ((d >> 8) & 255)) / 255.0;
            this.b = (wa * ((a >> 16) & 255) + wb * ((b >> 16) & 255) + wc * ((c >> 16) & 255) + wd * ((d >> 16) & 255)) / 255.0;
            this.h = (wa * ((a >> 24) & 255) + wb * ((b >> 24) & 255) + wc * ((c >> 24) & 255) + wd * ((d >> 24) & 255)) / 255.0;
        }
    }

    // Adds a share of the palette's color at a place, which a fiber moves.
    private addColor(hue: number, light: number, detail: number, share: number) {
        const first = 1.0 - smaller(detail * 2.0, 1.0);
        const last = larger(0.0, detail * 2.0 - 1.0);
        for (let i = 0; i < 3; i++) {
            const part = i == 0 ? first * (1.0 - last) : i == 1 ? (1.0 - first) * (1.0 - last) : last;
            if (part <= 0.0) {
                continue;
            }
            const side = 1.0 - i;
            this.take(this.palette, PALETTE_WIDTH, PALETTE_HEIGHT, hue + side * 0.065, light - side * 0.18, false, true);
            this.red += share * part * this.r;
            this.green += share * part * this.g;
            this.blue += share * part * this.b;
        }
    }

    // The left (0) or right (1) eye's texels: its color, and the height of the iris (128 for none).
    paint(look: EyeLook, tone: number[], eye: int): int[] {
        if (this.white.length == 0) {
            this.palette = paintPalette();
            this.white.push(new EyeWhite());
        }
        if (this.fibresOf != look.pattern) {
            this.fibres = paintFibres(look.pattern);
            this.fibresOf = look.pattern;
        }
        const white = this.white[0];
        const shade = 0.82 + 0.12 * Math.sqrt(saturate(0.21 * tone[0] + 0.72 * tone[1] + 0.07 * tone[2]));
        const tintR = shade + 0.06 * saturate(tone[0]);
        const tintG = shade + 0.06 * saturate(tone[1]);
        const tintB = shade + 0.06 * saturate(tone[2]);
        const middleX = eye == 0 ? -0.37 : 0.37;
        const middleY = -1.18;
        const width = larger(look.blendWidth, 0.000001);
        const ringWidth = mix(0.035, 0.26, (look.ring - 0.6) / 0.25);
        const texels: int[] = [];
        for (let y = 0; y < EYE_SIZE; y++) {
            for (let x = 0; x < EYE_SIZE; x++) {
                const qx = ((x + 0.5) / EYE_SIZE - 0.5) * EYE_DIAMETER - middleX;
                const qy = -(((y + 0.5) / EYE_SIZE - 0.5) * EYE_DIAMETER - middleY);
                const length = Math.sqrt(qx * qx + qy * qy);
                const d = length * (CORNEA / 6.04);
                const limbus = circle(d, CORNEA, 0.07, 0.5);
                let r = 0.0;
                let g = 0.0;
                let b = 0.0;
                let relief = 0.0;
                if (limbus > 0.0) {
                    // The pupil's size stretches what's between it and the rim.
                    const s = d / CORNEA;
                    const radius = 0.5 * (1.0 - saturate((1.0 - s) * look.pupil));
                    const at = smaller(0.497, radius) / larger(length, 0.00001);
                    this.take(this.fibres, FIBRE_SIZE, FIBRE_SIZE, 0.5 + at * qx, 0.5 + at * qy, false, false);
                    const structure = this.r;
                    const occlusion = this.g;
                    const radial = this.b;
                    const height = this.h;
                    const amount = smooth(look.reach - width, look.reach + width, 1.0 - radial);
                    this.red = 0.0;
                    this.green = 0.0;
                    this.blue = 0.0;
                    this.addColor(look.innerHue, look.innerLight, structure, amount);
                    this.addColor(look.outerHue, look.outerLight, structure, 1.0 - amount);
                    r = this.red * mix(1.0, mix(0.09, 1.0, occlusion), look.clefts);
                    g = this.green * mix(1.0, mix(0.075, 1.0, occlusion), look.clefts);
                    b = this.blue * mix(1.0, mix(0.06, 1.0, occlusion), look.clefts);
                    const gray = 0.3 * r + 0.59 * g + 0.11 * b;
                    const edge = circle(s, 1.0 - ringWidth, 0.24, 0.5);
                    const open = 1.0 - circle(radius, 0.125, mix(0.005, 0.062, 0.35), 0.5);
                    r = larger(0.0, mix(gray, r, look.saturation)) * mix(0.43, 1.0, edge) * open;
                    g = larger(0.0, mix(gray, g, look.saturation)) * mix(0.42, 1.0, edge) * open;
                    b = larger(0.0, mix(gray, b, look.saturation)) * mix(0.39, 1.0, edge) * open;
                    relief = (height - 0.5) * limbus * open;
                }
                if (limbus < 1.0) {
                    const u = 0.5 + qx * (CORNEA / 6.04);
                    const v = 0.5 + qy * (CORNEA / 6.04);
                    this.take(white.base, SHELL_SIZE, SHELL_SIZE, u, v, true, true);
                    const spread = circle(d, CORNEA, 0.11, 0.0);
                    const boundary = limbus * (1.0 - circle(d, CORNEA - 0.055, 0.055, 0.5));
                    let shellR = this.r * tintR * mix(1.0, 0.85, spread) * mix(1.0, 0.27, boundary);
                    let shellG = this.g * tintG * mix(1.0, 0.86, spread) * mix(1.0, 0.27, boundary);
                    let shellB = this.b * tintB * mix(1.0, 0.88, spread) * mix(1.0, 0.28, boundary);
                    const irritation = look.vessels * (1.0 - circle(d, 0.3, 0.15, 0.5));
                    if (irritation > 0.0) {
                        this.take(white.vessels, SHELL_SIZE, SHELL_SIZE, u, v, true, true);
                        shellR *= mix(1.0, this.r, irritation);
                        shellG *= mix(1.0, this.g * 0.7, irritation);
                        shellB *= mix(1.0, this.b * 0.7, irritation);
                    }
                    r = mix(shellR, r, limbus);
                    g = mix(shellG, g, limbus);
                    b = mix(shellB, b, limbus);
                }
                texels.push(quantize(encode(r)) | (quantize(encode(g)) << 8) | (quantize(encode(b)) << 16)
                    | (quantize(0.5 + relief) << 24));
            }
        }
        return texels;
    }
}
