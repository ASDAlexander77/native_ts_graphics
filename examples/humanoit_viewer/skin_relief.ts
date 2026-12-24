// The finest relief of humanoit_viewer's skin, as textures that humanoit_viewer_skin.hlsli adds to what the exports' maps are
// too coarse for: pores with the furrows between them, the skin's grain, and the lips' folds. After Humanoit
// (github.com/azakhary/humanoit, scripts/skin/micro.mjs, src/portrait/complexion.js and lip-relief.js), whose texels
// these are to the bit:
//
//   MIT License
//
//   Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.

// Texels, RGBA8. The pores' are 0.05 mm, the grain's 0.125 mm and the lips' 0.1 mm.
export const PORES_SIZE = 1024;
export const GRAIN_SIZE = 384;
export const LIPS_WIDTH = 512;
export const LIPS_HEIGHT = 256;

const TAU = 6.283185307179586;

function saturate(x: number) {
    return x < 0.0 ? 0.0 : x > 1.0 ? 1.0 : x;
}

function smooth(a: number, b: number, x: number) {
    const t = saturate((x - a) / (b - a));
    return t * t * (3.0 - 2.0 * t);
}

function smaller(a: number, b: number) {
    return a < b ? a : b;
}

function larger(a: number, b: number) {
    return a > b ? a : b;
}

function mix(a: number, b: number, t: number) {
    return a + t * (b - a);
}

function toByte(x: number): int {
    return x <= 0.0 ? 0 : x >= 255.0 ? 255 : <int>Math.floor(x + 0.5);
}

function pack(r: int, g: int, b: int, a: int): int {
    return r | (g << 8) | (b << 16) | (a << 24);
}

// Humanoit's random numbers, from 0 to 1.
@final
export class Dice {
    private seed: number;

    constructor(seed: number) {
        this.seed = seed;
    }

    next(): number {
        const x = this.seed * 1664525.0 + 1013904223.0;
        this.seed = x - Math.floor(x / 4294967296.0) * 4294967296.0;
        return this.seed / 4294967296.0;
    }
}

// Smooth noise that repeats after `size` texels, with cells x cells random values.
@final
class Tile {
    private points: f32[] = [];
    private cells: int;
    private scale: number;

    constructor(dice: Dice, cells: int, size: int) {
        this.cells = cells;
        this.scale = size;
        for (let i = 0; i < cells * cells; i++) {
            this.points.push(dice.next() - 0.5);
        }
    }

    at(x: number, y: number): number {
        const n = this.cells;
        const u = x * n / this.scale;
        const v = y * n / this.scale;
        const i: int = <int>Math.floor(u);
        const j: int = <int>Math.floor(v);
        const a = u - i;
        const b = v - j;
        const s = a * a * (3.0 - 2.0 * a);
        const t = b * b * (3.0 - 2.0 * b);
        const i0 = (i + n) % n;
        const i1 = (i + 1 + n) % n;
        const j0 = n * ((j + n) % n);
        const j1 = n * ((j + 1 + n) % n);
        return mix(mix(this.points[i0 + j0], this.points[i1 + j0], s), mix(this.points[i0 + j1], this.points[i1 + j1], s), t);
    }
}

// Smooth noise over the lips' texels, from -1 to 1, of cells sx by sy.
@final
class LipNoise {
    private points: f32[] = [];
    private columns: int;
    private sx: number;
    private sy: number;

    constructor(dice: Dice, sx: number, sy: number) {
        this.sx = sx;
        this.sy = sy;
        this.columns = 2 + <int>Math.ceil(LIPS_WIDTH / sx);
        const rows: int = 2 + <int>Math.ceil(LIPS_HEIGHT / sy);
        for (let i = 0; i < this.columns * rows; i++) {
            this.points.push(2.0 * dice.next() - 1.0);
        }
    }

    at(x: number, y: number): number {
        const u = x / this.sx;
        const v = y / this.sy;
        const i: int = <int>Math.floor(u);
        const j: int = <int>Math.floor(v);
        const a = smooth(0.0, 1.0, u - i);
        const b = smooth(0.0, 1.0, v - j);
        const k = i + j * this.columns;
        return (1.0 - b) * ((1.0 - a) * this.points[k] + a * this.points[k + 1])
            + b * ((1.0 - a) * this.points[k + this.columns] + a * this.points[k + this.columns + 1]);
    }
}

// The pores: the slopes along x and y (128 for none), the hollows, and the slopes' squared length, which their mean leaves
// out on the coarser levels.
@final
class Pores {
    height: f32[] = [];
    cavity: f32[] = [];

    // Broken furrows around irregular islands of skin.
    furrows(dice: Dice, nx: int, ny: int, width: number, depth: number) {
        const px: number[] = [];
        const py: number[] = [];
        const weights: number[] = [];
        for (let i = 0; i < nx * ny; i++) {
            px.push(0.02 + 0.96 * dice.next());
            py.push(0.02 + 0.96 * dice.next());
            weights.push(0.22 + 0.78 * dice.next());
        }
        const sx = <number>PORES_SIZE / nx;
        const sy = <number>PORES_SIZE / ny;
        const ox = new Tile(dice, 17, PORES_SIZE);
        const oy = new Tile(dice, 19, PORES_SIZE);
        const grain = new Tile(dice, 126, PORES_SIZE);
        for (let y = 0; y < PORES_SIZE; y++) {
            for (let x = 0; x < PORES_SIZE; x++) {
                const u = x + 24.0 * ox.at(x, y) + 1.2 * grain.at(x, y);
                const v = y + 15.0 * oy.at(x, y) + 1.5 * grain.at(y, x);
                const cx: int = <int>Math.floor(u / sx);
                const cy: int = <int>Math.floor(v / sy);
                let a = 1.0e30;
                let b = 1.0e30;
                let weight = 0.0;
                for (let j = cy - 1; j <= cy + 1; j++) {
                    const row = nx * ((j + ny) % ny);
                    for (let i = cx - 1; i <= cx + 1; i++) {
                        const at = (i + nx) % nx + row;
                        const dx = (i + px[at]) * sx - u;
                        const dy = (j + py[at]) * sy - v;
                        const d = dx * dx + dy * dy;
                        if (d < a) {
                            b = a;
                            a = d;
                            weight = weights[at];
                        } else if (d < b) {
                            b = d;
                        }
                    }
                }
                const dist = (Math.sqrt(b) - Math.sqrt(a)) / width;
                const cut = Math.exp(-dist * dist) * weight;
                const k = y * PORES_SIZE + x;
                this.height[k] = this.height[k] - depth * cut;
                this.cavity[k] = this.cavity[k] + 0.93 * depth * cut;
            }
        }
    }

    // Pits off the grid, each with a raised lip in a soft basin.
    pits(dice: Dice, field: Tile, coarse: Tile) {
        const wrap = PORES_SIZE - 1;
        for (let i = 0; i < 12400; i++) {
            const px = dice.next() * PORES_SIZE;
            const py = dice.next() * PORES_SIZE;
            const scale = 1.0 + 0.58 * field.at(px, py) + 0.51 * coarse.at(px, py);
            const large = dice.next();
            const r = (1.08 + 2.09 * (large * large)) * scale;
            const stretch = 0.83 + 0.87 * dice.next();
            const depth = (0.19 + 0.64 * dice.next()) * Math.sqrt(r / 2.0);
            const angle = 1.11 + 1.8 * coarse.at(px, py) + 0.76 * (dice.next() - 0.5);
            const c = Math.cos(angle);
            const s = Math.sin(angle);
            const radius: int = <int>Math.ceil(2.65 * r);
            const mx: int = <int>Math.floor(px + 0.5);
            const my: int = <int>Math.floor(py + 0.5);
            for (let y = my - radius; y <= my + radius; y++) {
                for (let x = mx - radius; x <= mx + radius; x++) {
                    const dx = x - px;
                    const dy = y - py;
                    const u = (dx * c + dy * s) / r;
                    const v = (dy * c - dx * s) * stretch / r;
                    const d = Math.sqrt(u * u + v * v);
                    const k = (x & wrap) + PORES_SIZE * (y & wrap);
                    const pit = Math.exp(-1.75 * d * d);
                    const from = (d - 1.13) * 2.3;
                    const rim = Math.exp(-(from * from));
                    this.height[k] = this.height[k] + depth * (rim * (0.13 + 0.055 * v) - pit - 0.077 * Math.exp(-0.41 * d * d));
                    this.cavity[k] = this.cavity[k] + depth * (1.79 * pit + 0.17 * Math.exp(-0.36 * d * d) - 0.12 * rim);
                }
            }
        }
    }
}

export function paintPores(): int[] {
    const size = PORES_SIZE;
    const wrap = size - 1;
    const dice = new Dice(912811.0);
    const pores = new Pores();
    for (let i = 0; i < size * size; i++) {
        pores.height.push(0.0);
        pores.cavity.push(0.0);
    }
    pores.furrows(dice, 66, 98, 2.8, 0.165);
    pores.furrows(dice, 141, 117, 1.65, 0.068);
    const field = new Tile(dice, 46, size);
    const coarse = new Tile(dice, 19, size);
    const fine = new Tile(dice, 208, size);
    const bands = new Tile(dice, 86, size);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const k = y * size + x;
            pores.height[k] = pores.height[k]
                + (0.19 * field.at(x, y) + 0.155 * bands.at(x, y) + 0.09 * fine.at(x, y) + 0.027 * (dice.next() - 0.5));
        }
    }
    pores.pits(dice, field, coarse);
    const texels: int[] = [];
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const left: number = pores.height[((x - 1) & wrap) + size * y];
            const right: number = pores.height[((x + 1) & wrap) + size * y];
            const above: number = pores.height[x + size * ((y - 1) & wrap)];
            const below: number = pores.height[x + size * ((y + 1) & wrap)];
            const hollow: number = pores.cavity[x + size * y];
            const a = (right - left) * 0.5;
            const b = (below - above) * 0.5;
            texels.push(pack(toByte(128.0 + 255.0 * a), toByte(128.0 + 255.0 * b), toByte(255.0 * hollow), toByte(1020.0 * (a * a + b * b))));
        }
    }
    return texels;
}

// Stamps of one of the grain's channels, count of them, each within a radius of least to most.
function stampGrain(pixels: f32[], dice: Dice, channel: int, count: int, least: number, most: number, dose: number, contrast: boolean) {
    const n = GRAIN_SIZE;
    for (let i = 0; i < count; i++) {
        const x = dice.next() * n;
        const y = dice.next() * n;
        const r = least + dice.next() * (most - least);
        let strength = dose * (0.48 + 0.52 * dice.next());
        if (contrast && dice.next() > 0.5) {
            strength = -strength;
        }
        const angle = 3.141592653589793 * dice.next();
        const u = Math.cos(angle);
        const v = Math.sin(angle);
        const scale = 0.87 + 0.94 * dice.next();
        const extent: int = <int>Math.ceil(r * 1.2);
        const x0: int = <int>Math.floor(x);
        const y0: int = <int>Math.floor(y);
        for (let j = y0 - extent; j <= y0 + extent; j++) {
            for (let k = x0 - extent; k <= x0 + extent; k++) {
                const a = ((k - x) * u + (j - y) * v) / r;
                const b = (-(k - x) * v + (j - y) * u) * scale / r;
                const d = a * a + b * b;
                if (d >= 1.0) {
                    continue;
                }
                const at = 4 * (((j + n) % n) * n + (k + n) % n) + channel;
                const profile = channel == 2 ? 1.0 - smooth(0.06, 1.0, d) : (1.0 - d) * (1.0 - d);
                pixels[at] = pixels[at] + profile * strength;
            }
        }
    }
}

// The skin's grain: height, how much blood there is, freckles, and noise.
export function paintGrain(): int[] {
    const count = GRAIN_SIZE * GRAIN_SIZE;
    const dice = new Dice(79193.0);
    const pixels: f32[] = [];
    for (let i = 0; i < count * 4; i++) {
        pixels.push(0.0);
    }
    stampGrain(pixels, dice, 0, 13800, 1.05, 2.38, -0.47, false);
    stampGrain(pixels, dice, 0, 3800, 1.4, 3.2, 0.17, false);
    stampGrain(pixels, dice, 1, 164, 14.0, 51.0, 0.27, true);
    stampGrain(pixels, dice, 1, 1800, 2.8, 14.0, 0.18, true);
    stampGrain(pixels, dice, 2, 142, 2.4, 7.8, 0.91, false);
    stampGrain(pixels, dice, 2, 294, 1.0, 3.4, 0.38, false);
    const texels: int[] = [];
    for (let i = 0; i < count; i++) {
        const height: number = pixels[i * 4];
        const blood: number = pixels[i * 4 + 1];
        const freckles: number = pixels[i * 4 + 2];
        const r = toByte(saturate(0.544 + height + 0.17 * (dice.next() - 0.5)) * 255.0);
        texels.push(pack(r, toByte(saturate(0.5 + blood) * 255.0), toByte(saturate(freckles) * 255.0), toByte(dice.next() * 255.0)));
    }
    return texels;
}

// A fold of a lip from the line between them outwards, between two low shoulders.
function foldLip(field: f32[], dice: Dice, isUpper: boolean, x: number, begin: number, end: number, bend: number, span: number, depth: number) {
    const half = LIPS_HEIGHT / 2;
    const phase = dice.next() * TAU;
    const rate = 4.0 + dice.next() * 6.0;
    for (let y: int = <int>Math.ceil(begin); y < end; y++) {
        const t = (y - begin) / (end - begin);
        const envelope = smooth(0.0, 0.24, t) * smooth(1.0, 0.58, t);
        const drift = Math.sin(phase + t * rate);
        const center = x + bend * t + 0.85 * drift + 0.22 * Math.sin(phase + 15.0 * t);
        const radius = span * (0.71 + 0.29 * envelope + 0.11 * drift);
        const strength = envelope * depth * (1.0 + 0.17 * Math.cos(phase + 19.0 * t));
        const row = (isUpper ? half - 1 - y : half + y) * LIPS_WIDTH;
        const from: int = <int>larger(0.0, Math.ceil(center - 5.0 * radius));
        for (let i = from; i < LIPS_WIDTH && i <= center + 5.0 * radius; i++) {
            const d = (i - center) / radius;
            field[row + i] = field[row + i] + strength * (0.5 * Math.exp(-(0.5 * d) * (0.5 * d)) - Math.exp(-d * d));
        }
    }
}

// The lips' heights, a byte each: the upper lip from its rim to the line between them, then the lower one.
function paintLipFolds(): int[] {
    const half = LIPS_HEIGHT / 2;
    const dice = new Dice(73459.0);
    const field: f32[] = [];
    for (let i = 0; i < LIPS_WIDTH * LIPS_HEIGHT; i++) {
        field.push(0.0);
    }
    for (let lip = 0; lip < 2; lip++) {
        const isUpper = lip == 0;
        let x = 12.0;
        while (x < LIPS_WIDTH - 12) {
            const side = (x - LIPS_WIDTH / 2) / (LIPS_WIDTH / 2);
            const start = dice.next() * 18.0;
            const end = half * (0.68 + dice.next() * 0.32);
            const bend = side * (isUpper ? 39.0 : -12.0) + (dice.next() - 0.5) * 7.0;
            const depth = (40.0 + dice.next() * 111.0) * (isUpper ? 1.12 : 1.0);
            const span = 2.1 + dice.next() * 2.6;
            foldLip(field, dice, isUpper, x, start, end, bend, span, depth);
            if (dice.next() < 0.63) {
                const split = 0.18 + dice.next() * 0.36;
                const turn = dice.next() < 0.5 ? -1.0 : 1.0;
                const fork = bend * (1.0 - split) + turn * (4.0 + dice.next() * 10.0);
                const narrow = 1.4 + dice.next();
                foldLip(field, dice, isUpper, x + split * bend, start + (end - start) * split, end, fork, narrow, depth * 0.34);
            }
            x += 6.0 + dice.next() * 8.0;
        }
        for (let n = 0; n < 105; n++) {
            const start = dice.next() * 0.72 * half;
            const at = dice.next() * LIPS_WIDTH;
            const end = smaller(half, start + 15.0 + dice.next() * 49.0);
            const bend = (dice.next() - 0.5) * 15.0;
            const span = 1.2 + dice.next() * 0.9;
            const depth = 9.0 + dice.next() * 16.0;
            foldLip(field, dice, isUpper, at, start, end, bend, span, depth);
        }
    }
    const heights: int[] = [];
    for (let y = 0; y < LIPS_HEIGHT; y++) {
        const fade = smooth(0.0, 12.0, smaller(y % half, half - 1 - y % half));
        for (let x = 0; x < LIPS_WIDTH; x++) {
            const height: number = field[y * LIPS_WIDTH + x];
            heights.push(toByte(128.0 + height * fade * smooth(0.0, 52.0, smaller(x, LIPS_WIDTH - 1 - x))));
        }
    }
    return heights;
}

// The lips' surface: height, color and roughness (128 for none), and how wet it is.
export function paintLipSurface(): int[] {
    const relief = paintLipFolds();
    const half = LIPS_HEIGHT / 2;
    const dice = new Dice(316048.0);
    const flow = new LipNoise(dice, 18.0, 32.0);
    const curl = new LipNoise(dice, 5.0, 11.0);
    const mottle = new LipNoise(dice, 32.0, 24.0);
    const grain = new LipNoise(dice, 3.0, 4.0);
    const patches = new LipNoise(dice, 10.0, 8.0);
    const drift = new LipNoise(dice, 7.0, 39.0);
    const beads = new LipNoise(dice, 5.0, 3.0);
    const texels: int[] = [];
    for (let y = 0; y < LIPS_HEIGHT; y++) {
        const h = y < half ? half - y - 0.5 : y - half + 0.5;
        const edge = smooth(0.5, 9.0, h) * smooth(half - 0.5, half - 11.0, h);
        for (let x = 0; x < LIPS_WIDTH; x++) {
            const fade = edge * smooth(0.0, 35.0, smaller(x, LIPS_WIDTH - 1 - x));
            const wave = flow.at(x, y);
            const fine = grain.at(x, y);
            const group = patches.at(x, y);
            const u = larger(0.0, smaller(LIPS_WIDTH - 1.001, x + 3.7 * wave + 1.1 * curl.at(x, y) + 0.24 * fine));
            const i: int = <int>Math.floor(u);
            const s = u - i;
            const at = y * LIPS_WIDTH + i;
            const roll = ((1.0 - s) * relief[at] + s * relief[at + 1] - 128.0) / 127.0;
            const crack = larger(0.0, -roll);
            const flake = smooth(0.47, 0.94, 0.48 * group + 0.63 * fine + 0.23 * drift.at(x, y)) * smooth(21.0, 60.0, h);
            const rough = dice.next() - 0.5;
            const surface = roll * 1.34 + 0.048 * fine + 0.058 * group + 0.22 * flake + 0.087 * rough;
            const tint = 0.14 * mottle.at(x, y) + 0.12 * group + 0.075 * fine - 0.28 * roll + 0.31 * crack - 0.24 * flake;
            const sheen = 0.13 * wave + 0.15 * group + 0.14 * fine + 0.5 * flake;
            const wet = smooth(3.0, 18.0, h) * smooth(84.0, 18.0, h) * (1.0 - 0.87 * flake);
            texels.push(pack(toByte(128.0 + 127.0 * fade * surface), toByte(128.0 + 127.0 * fade * tint), toByte(128.0 + 127.0 * fade * sheen),
                toByte(255.0 * fade * wet * (0.52 + 0.33 * beads.at(x, y) + 0.27 * wave + 0.51 * crack))));
        }
    }
    return texels;
}
