import { CommandList } from "../../core/donut";

// The makeup of humanoit_viewer: where eye makeup, blush, lipstick, foundation and concealer are on a chart of the face,
// 0 to 2048 across and down, with the bridge of the nose at 1024. gltf_character.cpp's PlaceMakeup finds each of the
// skin's points on it, humanoit_viewer_makeup.hlsli colors them. After Humanoit (github.com/azakhary/humanoit,
// src/portrait/makeup.js, paint-eyes.js, paint-lips.js and paint-skin.js), whose masks these are to the bit:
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

export enum EyeMakeup {
    None = 0,
    ThinLiner = 1,
    SoftSmokey = 2,
    FullThinLiner = 3,
    CatEye = 4,
    PandaSmudge = 5,
    DramaticSmudge = 6,
    DoubleMod = 7,
    ClassicBar = 8
}

export enum BlushStyle {
    None = 0,
    Angled = 1,
    Apple = 2,
    LowSweep = 3,
    HighCurve = 4
}

export enum LipStyle {
    None = 0,
    Natural = 1,
    Hollywood = 2,
    Cupid = 3
}

// The styles as combo box items.
export const EYE_STYLES = "None|Thin liner|Soft smokey|Full thin liner|Cat eye|Panda smudge|Dramatic smudge|Double mod|Classic bar";
export const BLUSH_STYLES = "None|Angled|Apple|Low sweep|High curve";
export const LIP_STYLES = "None|Natural|Hollywood|Cupid";

// The chart's texels, those of the foundation's, and their mip levels.
export const MAKEUP_SIZE = 2048;
export const FOUNDATION_SIZE = 1024;
export const MAKEUP_LEVELS = 12;
export const FOUNDATION_LEVELS = 11;

function saturate(x: number) {
    return x < 0.0 ? 0.0 : x > 1.0 ? 1.0 : x;
}

function smooth(a: number, b: number, x: number) {
    const t = saturate((x - a) / (b - a));
    return t * t * (3.0 - 2.0 * t);
}

function square(x: number) {
    return x * x;
}

function bell(x: number) {
    return Math.exp(-x * x);
}

function larger(a: number, b: number) {
    return a > b ? a : b;
}

function smaller(a: number, b: number) {
    return a < b ? a : b;
}

function band(y: number, top: number, bottom: number, up: number, down: number) {
    return smooth(top - up, top + up, y) * smooth(bottom + down, bottom - down, y);
}

// A mask's value as a byte.
function toByte(x: number): int {
    return <int>Math.floor(255.0 * saturate(x) + 0.5);
}

// A linear color as the image has it, opaque: what the settings window edits.
function imageColor(r: number, g: number, b: number): f32[] {
    const color: f32[] = [];
    for (const value of [r, g, b]) {
        color.push(value <= 0.0031308 ? value * 12.92 : 1.055 * Math.pow(value, 1.0 / 2.4) - 0.055);
    }
    color.push(1.0);
    return color;
}

// A linear color more saturated and lighter by these.
export function shiftColor(r: number, g: number, b: number, saturation: number, value: number): number[] {
    const max = larger(r, larger(g, b));
    const delta = max - smaller(r, smaller(g, b));
    const chroma = delta + max * saturation;
    const shifted: number[] = [];
    for (const v of [r, g, b]) {
        const weight = delta > 0.0 ? (max - v) / delta : 0.0;
        shifted.push(saturate((max - chroma * weight) * (1.0 + 2.0 * value)));
    }
    return shifted;
}

// What of the makeup is on, its colors (as in the image, with alpha) and finishes: Humanoit's defaults.
@final
export class Makeup {
    eyes: int = EyeMakeup.None;
    blush: int = BlushStyle.None;
    lips: int = LipStyle.None;
    foundation = false;

    eyeColor: f32[] = imageColor(0.086, 0.013, 0.004);
    linerColor: f32[] = imageColor(0.0, 0.0, 0.0);
    blushColor: f32[] = imageColor(0.224, 0.011, 0.02);
    lipColor: f32[] = imageColor(0.22, 0.01, 0.008);
    // The skin's own, until it's measured.
    foundationColor: f32[] = imageColor(0.72, 0.444, 0.338);

    eyeOpacity = 0.85;
    eyeEdge = 0.5;
    linerStrength = 1.0;
    eyeRoughness = 0.75;
    eyeMetal = 0.0;
    blushOpacity = 0.4;
    blushRoughness = 0.6;
    lipOpacity = 0.7;
    lipRoughness = 0.25;
    lipMetal = 1.0;
    foundationOpacity = 0.5;
    foundationRoughness = 0.65;
    concealer = 0.57;
    concealerRoughness = 0.6;

    // Takes the foundation in the skin's own linear color.
    matchSkin(r: number, g: number, b: number) {
        this.foundationColor = imageColor(r, g, b);
    }

    isOn(): boolean {
        return this.eyes != EyeMakeup.None || this.blush != BlushStyle.None || this.lips != LipStyle.None || this.foundation;
    }

    // -makeup's: off, or a look.
    setLook(name: string): boolean {
        if (name == "natural") {
            this.eyes = EyeMakeup.ThinLiner;
            this.blush = BlushStyle.Apple;
            this.lips = LipStyle.Natural;
            this.foundation = true;
        } else if (name == "evening") {
            this.eyes = EyeMakeup.SoftSmokey;
            this.blush = BlushStyle.Angled;
            this.lips = LipStyle.Hollywood;
            this.foundation = true;
        } else if (name == "cat") {
            this.eyes = EyeMakeup.CatEye;
            this.blush = BlushStyle.HighCurve;
            this.lips = LipStyle.Cupid;
            this.foundation = true;
        } else if (name == "mod") {
            this.eyes = EyeMakeup.DoubleMod;
            this.blush = BlushStyle.LowSweep;
            this.lips = LipStyle.Natural;
            this.foundation = true;
        } else {
            return name == "off";
        }
        return true;
    }
}

// The masks as texels (RGBA8): the eyes' powder and liner, blush and lipstick; and foundation and concealer.
@final
export class MakeupMasks {
    texels: int[] = [];
    foundationTexels: int[] = [];
    // The styles in texels.
    private eyes: int = -1;
    private blush: int = -1;
    private lips: int = -1;

    // Writes the masks of the styles that are on to their textures, if they aren't there already.
    upload(commandList: CommandList, makeup: Makeup, texture: TextureHandle, foundation: TextureHandle) {
        if (makeup.eyes != this.eyes || makeup.blush != this.blush || makeup.lips != this.lips) {
            this.paint(makeup.eyes, makeup.blush, makeup.lips);
            this.write(commandList, texture, this.texels, MAKEUP_SIZE, MAKEUP_LEVELS);
        }
        if (makeup.foundation && this.foundationTexels.length == 0) {
            this.paintFoundation();
            this.write(commandList, foundation, this.foundationTexels, FOUNDATION_SIZE, FOUNDATION_LEVELS);
        }
    }

    paint(eyes: int, blush: int, lips: int) {
        const count = MAKEUP_SIZE * MAKEUP_SIZE;
        if (this.texels.length == 0) {
            for (let i = 0; i < count; i++) {
                this.texels.push(0);
            }
        } else {
            for (let i = 0; i < count; i++) {
                this.texels[i] = 0;
            }
        }
        this.eyes = eyes;
        this.blush = blush;
        this.lips = lips;
        if (eyes != EyeMakeup.None) {
            for (let x = 1060; x < 1500; x++) {
                this.paintEyeColumn(eyes, x);
            }
        }
        if (blush == BlushStyle.Angled) {
            this.paintBlush([107.0, 229.0, 52.0, 74.0, -0.47, 0.10, 0.13, 0.0]);
        } else if (blush == BlushStyle.Apple) {
            this.paintBlush([96.0, 261.0, 58.0, 79.0, -0.23, 0.07, 0.01, 0.0]);
        } else if (blush == BlushStyle.LowSweep) {
            this.paintBlush([109.0, 257.0, 63.0, 81.0, -0.39, 0.32, 0.03, 0.0]);
        } else if (blush == BlushStyle.HighCurve) {
            this.paintBlush([124.0, 194.0, 37.0, 86.0, 0.01, -0.56, 0.08, 0.6]);
        }
        if (lips != LipStyle.None) {
            this.paintLips(lips);
        }
    }

    // A level as wide as size, then those half as wide each, down to a texel.
    private write(commandList: CommandList, texture: TextureHandle, texels: int[], size: int, levels: int) {
        commandList.writeTextureLevel(texture, 0, Ref(texels[0]), size * 4);
        let width = size >> 1;
        let level = 1;
        let next = this.halve(texels, size);
        while (level < levels) {
            commandList.writeTextureLevel(texture, level, Ref(next[0]), width * 4);
            level++;
            if (level < levels) {
                next = this.halve(next, width);
                width = width >> 1;
            }
        }
    }

    // The means of a square's texels by fours.
    private halve(above: int[], width: int): int[] {
        const half = width >> 1;
        const next: int[] = [];
        for (let y = 0; y < half; y++) {
            for (let x = 0; x < half; x++) {
                const at = 2 * y * width + 2 * x;
                const a = above[at];
                const b = above[at + 1];
                const c = above[at + width];
                const d = above[at + width + 1];
                let mean: int = 0;
                if ((a | b | c | d) != 0) {
                    for (let shift = 0; shift < 32; shift += 8) {
                        const sum = ((a >> shift) & 255) + ((b >> shift) & 255) + ((c >> shift) & 255) + ((d >> shift) & 255);
                        mean = mean | (((sum + 2) >> 2) << shift);
                    }
                }
                next.push(mean);
            }
        }
        return next;
    }

    // A column of the left eye's chart and its mirror image. x is from the bridge to the temple.
    private paintEyeColumn(style: int, column: int) {
        const x: number = column;
        const t = saturate((x - 1160.0) / 190.0);
        const arch = 4.0 * t * (1.0 - t);
        const tail = saturate((x - 1320.0) / 100.0);
        const rise = 29.0 * square(saturate((1190.0 - x) / 42.0));
        const root = 769.0 - 2.0 * arch + rise + 5.0 * tail;
        const breadth = smooth(1170.0, 1215.0, x) * smooth(1398.0, 1318.0, x);
        const weight = smooth(1159.0, 1193.0, x) * smooth(1382.0, 1320.0, x);
        const shade = bell((x - 1285.0) / 111.0);
        const lid = 747.0 - 7.0 * arch;
        const point = saturate((x - 1150.0) / 52.0);
        // Around the tear duct. A gap at the lower wet edge keeps the powder from the inner rim.
        const inner = 1.0 - point;
        const rim = 791.0 + 7.0 * inner - 6.0 * tail;
        const skinTop = 769.0 + 29.0 * Math.pow(inner, 2.6);
        const wet = 1.0 - smooth(1324.0, 1357.0, x);
        const rounded = wet * smooth(1153.0, 1168.0, x);
        const crease = 740.0 - 40.0 * arch;
        const upper = 681.0 + 75.0 * square((x - 1270.0) / 128.0) + 46.0 * inner * inner * inner;
        const lower = 826.0 - 30.0 * square((x - 1296.0) / 115.0) + 22.0 * inner * inner - 69.0 * tail * tail;
        const wing = 763.0 - tail * tail * 36.0;
        for (let row = 575; row < 945; row++) {
            const y: number = row;
            let base = 0.0;
            let accent = 0.0;
            const brush = band(y, root - 3.0 - 12.0 * breadth, root, 11.0, 4.0) * weight;
            const lowerLine = band(y, rim - 3.0 - 12.0 * tail, 797.0 + 3.0 * arch - 23.0 * tail, 4.0, 12.0);
            const corner = bell((x - 1351.0) / 29.0) * bell((y - 776.0) / 18.0);
            const skin = 1.0 - wet * band(y, skinTop, rim - 2.0, 2.0, 3.0);
            const lidSkin = 1.0 - rounded * band(y, 769.0 + 12.0 * inner, rim, 6.0, 6.0);
            if (style == EyeMakeup.ThinLiner || style == EyeMakeup.FullThinLiner || style == EyeMakeup.SoftSmokey) {
                const upperShade = bell((y - lid) / (y > lid ? 29.0 : 68.0));
                const smoke = bell((x - 1350.0) / 69.0) * bell((y - 754.0) / 54.0);
                const under = bell((y - 795.0) / 20.0) * bell((x - 1310.0) / 69.0);
                base = style == EyeMakeup.SoftSmokey ? smaller(0.84, 0.77 * shade * upperShade + 0.21 * smoke + 0.26 * under)
                    : 0.113 * shade * upperShade + 0.087 * smoke + 0.115 * under;
                accent = brush;
                if (style == EyeMakeup.FullThinLiner) {
                    accent = larger(larger(brush, lowerLine * smooth(1130.0, 1340.0, x) * smooth(1395.0, 1350.0, x)),
                        larger(corner, 0.77 * bell((x - 1367.0) / 27.0) * bell((y - 762.0) / 14.0)));
                }
            } else if (style == EyeMakeup.PandaSmudge) {
                const depth = y < 765.0 ? 89.0 : 70.0;
                const powder = bell((x - 1286.0) / 132.0) * bell((y - 765.0) / depth);
                base = smaller(0.99, 1.03 * powder) * smooth(1070.0, 1190.0, x) * smooth(1470.0, 1365.0, x) * lidSkin;
            } else if (style == EyeMakeup.CatEye) {
                const blend = bell((y - crease) / 40.0) * bell((x - 1270.0) / 133.0);
                const wingShade = bell((x - 1338.0) / 43.0) * bell((y - 745.0) / 52.0);
                base = (0.65 * blend * smooth(743.0, 715.0, y) + 0.47 * wingShade + 0.48 * bell((y - 793.0) / 15.0) * shade
                    + 0.52 * bell((x - 1180.0) / 27.0) * bell((y - 747.0) / 24.0)) * lidSkin;
                const wingWidth = 22.0 * (1.0 - 0.92 * tail);
                const swept = band(y, wing - wingWidth - 5.0 * tail, wing + wingWidth, 8.0, 5.0) * smooth(1295.0, 1345.0, x)
                    * smooth(1430.0, 1410.0, x);
                accent = larger(band(y, root - 1.0 - 21.0 * breadth, root - 3.0, 7.0, 3.0) * weight, swept) * lidSkin;
            } else if (style == EyeMakeup.ClassicBar) {
                const shadow = bell((x - 1313.0) / 77.0) * bell((y - 731.0) / 40.0);
                base = shadow * smooth(771.0, 752.0, y);
                accent = larger(larger(brush, 0.54 * corner), 0.56 * lowerLine * smooth(1160.0, 1330.0, x) * smooth(1370.0, 1320.0, x));
            } else {
                const start = smooth(1146.0, 1154.0, x);
                const halo = band(y, upper - 4.0, lower + 4.0, 19.0 * point + 8.0, 9.0 * point + 4.0) * start * smooth(1435.0, 1395.0, x);
                const dark = band(y, upper + 10.0 * point, lower - 6.0 * point, 18.0 * point + 3.0, 10.0 * point + 2.0) * start
                    * smooth(1415.0, 1390.0, x);
                const innerLine = band(y, rim - 2.0, rim + 3.0 + 10.0 * point, 2.0, 5.0) * start * smooth(1266.0, 1190.0, x);
                const under = bell((x - 1265.0) / 81.0) * bell((y - 795.0) / 14.0);
                if (style == EyeMakeup.DoubleMod) {
                    const sweep = wing + 14.0 * tail;
                    const stripe = band(y, skinTop - 2.0 - 16.0 * point, skinTop, 1.5, 2.0) * smooth(1148.0, 1154.0, x)
                        * smooth(1360.0, 1335.0, x);
                    const flick = band(y, sweep - 17.0 * (1.0 - tail), lower - 5.0, 1.6, 14.0 - 12.0 * tail) * smooth(1310.0, 1340.0, x)
                        * smooth(1413.0, 1406.0, x);
                    const fold = band(y, upper - 48.0 * tail, crease - 12.0 * tail, 29.0, 5.0) * smooth(1190.0, 1280.0, x)
                        * smooth(1440.0, 1380.0, x);
                    const line = dark * smooth(770.0, 785.0, y - 17.0 * inner) * smooth(1374.0, 1340.0, x);
                    accent = larger(larger(larger(stripe, flick), larger(fold, 0.88 * innerLine)), larger(line, corner)) * skin;
                    base = larger(0.55 * halo, bell((x - 1346.0) / 72.0) * bell((y - 766.0) / 69.0)) * skin * smooth(1148.0, 1208.0, x);
                    accent *= 1.0 - 0.16 * bell((x - 1265.0) / 80.0) * bell((y - 793.0) / 9.0);
                } else {
                    base = larger(halo, 0.89 * bell((x - 1370.0) / 46.0) * bell((y - 757.0) / 42.0)) * skin * (1.0 - 0.5 * under);
                    accent = larger(0.82 * innerLine, dark) * skin * (1.0 - 0.32 * under);
                }
            }
            const powder = toByte(saturate(base) * smooth(575.0, 605.0, y) * smooth(945.0, 910.0, y) * smooth(1060.0, 1110.0, x)
                * smooth(1500.0, 1440.0, x));
            const texel = powder | (toByte(accent) << 8);
            this.texels[row * MAKEUP_SIZE + column] = texel;
            this.texels[row * MAKEUP_SIZE + MAKEUP_SIZE - 1 - column] = texel;
        }
    }

    // Blush, on a chart 512 wide: its middle x and y, width, length, slant, bend, taper and sustained pressure.
    private paintBlush(stroke: number[]) {
        const pitch = 512.0 / MAKEUP_SIZE;
        const hold = stroke[7];
        for (let j = 0; j < MAKEUP_SIZE; j++) {
            const t = ((j + 0.5) * pitch - stroke[1]) / stroke[3];
            if (t <= -1.0 || t >= 1.0) {
                continue;
            }
            const x0 = stroke[0] + stroke[3] * (stroke[4] * t + stroke[5] * t * t / (1.0 + t * t));
            const radius = stroke[2] * (1.0 + stroke[6] * t);
            const falloff = t * t * (1.0 - hold + hold * t * t);
            const middle = j * MAKEUP_SIZE + MAKEUP_SIZE / 2;
            for (let i = 0; i < MAKEUP_SIZE / 2; i++) {
                const d = square(((i + 0.5) * pitch - x0) / radius) + falloff;
                if (d >= 1.0) {
                    continue;
                }
                const pressure: int = <int>Math.floor(square(1.0 - d) * (1.0 + 0.58 * d) * 242.0 + 0.5);
                this.texels[middle + i] = this.texels[middle + i] | (pressure << 16);
                this.texels[middle - i - 1] = this.texels[middle - i - 1] | (pressure << 16);
            }
        }
    }

    // Lipstick, around the slit between the lips at a height of 1200.
    private paintLips(style: int) {
        const cupid = style == LipStyle.Cupid;
        const hollywood = style == LipStyle.Hollywood;
        const upper = cupid ? 83.5 : hollywood ? 84.0 : 85.0;
        const lower = hollywood ? 78.0 : 77.0;
        for (let x = 844; x < 1204; x++) {
            const dx = x + 0.5 - 1024.0;
            const away = dx < 0.0 ? -dx : dx;
            const u = away / 174.0;
            // The two peaks under the nose: Hollywood fills in the dip between them, Cupid sharpens them.
            const bow = cupid ? 10.0 * larger(0.0, 1.0 - u / 0.235) - 1.2 * bell((u - 0.235) / 0.06)
                : hollywood ? 8.0 * bell(u / 0.18) : 10.0 * bell(u / 0.155);
            const top = upper * Math.pow(larger(0.0, 1.0 - u * u), 0.66) + (cupid ? 1.5 : 2.0) * bell((u - 0.6) / 0.28) - bow;
            const bottom = lower * Math.pow(larger(0.0, 1.0 - Math.pow(u, 2.55)), 0.59);
            const center = 1200.0 + 0.4 * Math.cos(8.0 * u);
            const core = bell(u / 0.55);
            const inner = 6.0 + 5.0 * core;
            const blend = 3.0 + 6.0 * core;
            for (let y = 1106; y < 1288; y++) {
                const h = y + 0.5 - center;
                const edge = smaller(smaller(h + top, bottom - h), 174.0 - away);
                if (edge <= -4.6) {
                    continue;
                }
                const ripple = 0.14 * Math.sin(0.19 * dx + 0.12 * h) + 0.09 * Math.cos(0.33 * dx - 0.25 * h);
                const rim = smooth(0.0, 1.0, 0.5 + 0.5 * (edge + ripple) / 4.6);
                // None on the wet line.
                const beyond = larger(0.0, away - 157.0);
                const gap = Math.sqrt(beyond * beyond + h * h) - inner;
                const at = y * MAKEUP_SIZE + x;
                this.texels[at] = this.texels[at] | (toByte(rim * smooth(0.0, 1.0, 0.5 + 0.5 * gap / blend)) << 24);
            }
        }
    }

    // Foundation, off the lips, nostrils and lashes, and the concealer under the eyes; on a chart 512 wide.
    paintFoundation() {
        const texels = this.foundationTexels;
        for (let i = 0; i < FOUNDATION_SIZE * FOUNDATION_SIZE; i++) {
            texels.push(0);
        }
        const pitch = 512.0 / FOUNDATION_SIZE;
        for (let j = 0; j < FOUNDATION_SIZE; j++) {
            const y = (j + 0.5) * pitch;
            const height = square((y - 243.0) / 202.0);
            const crown = height + 0.085 * smooth(144.0, 30.0, y);
            const width = 166.0 + 29.0 * smooth(235.0, 330.0, y);
            const middle = j * FOUNDATION_SIZE + FOUNDATION_SIZE / 2;
            for (let i = 0; i < FOUNDATION_SIZE / 2; i++) {
                const x = (i + 0.5) * pitch;
                let base = smooth(1.53, 0.47, square(x / width) + crown);
                if (base <= 0.0) {
                    break;
                }
                base *= smooth(0.37, 2.05, square((x - 184.0) / 19.0) + square((y - 235.0) / 52.0));
                if (y > 268.0 && y < 332.0 && x < 65.0) {
                    const bow = 0.7 * Math.exp(-square((x - 13.0) / 10.0));
                    const mouth = square(x / 39.0) + square((y - 300.0) / (y < 300.0 ? 16.0 + bow : 18.0));
                    base *= smooth(0.61, 1.62, mouth);
                }
                if (y > 238.0 && y < 274.0 && x < 40.0) {
                    base *= 1.0 - 0.85 * Math.exp(-1.44 * (square((x - 20.0) / 11.0) + square((y - 257.0) / 9.0)));
                }
                let concealer = 0.0;
                if (y > 159.0 && y < 260.0 && x < 115.0) {
                    const u = (x - 61.0) / 30.0;
                    const lid = 194.0 + 0.9 * u * u;
                    const aside = x < 61.0 ? 61.0 - x : x - 61.0;
                    base *= 1.0 - 0.5 * Math.exp(-square(larger(0.0, aside - 19.0) / 9.0) - square((y - lid) / 5.6));
                    const blend = square((x - 65.0) / 49.0) + square((y - 204.0 - u) / 42.0);
                    const from = x < 63.0 ? 63.0 - x : x - 63.0;
                    const lower = smooth(204.0, 197.0, y + u * u * 2.0) * smooth(31.0, 22.0, from);
                    concealer = square(larger(0.0, 1.0 - blend)) * (1.0 - lower) * (1.0 + 0.24 * blend);
                }
                const texel = <int>Math.floor(base * 255.0 + 0.5) | (<int>Math.floor(concealer * 251.0 + 0.5) << 8);
                texels[middle + i] = texel;
                texels[middle - i - 1] = texel;
            }
        }
    }
}
