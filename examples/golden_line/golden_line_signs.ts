// The station's enamel name boards (textures.js's createSignTexture). The original draws each town's name
// into a 1024 x 192 canvas; here the board is drawn where it is seen, in the sign shader, from a layout made
// on the CPU: the name's glyphs (cut from an atlas of the page's own lettering, 700 Gill Sans MT at 208 px,
// read back from Chrome with its mips, media/golden_line/sign_glyphs.png), placed with the font's advances
// and kerning as canvas measures them at 100 px, and the rust spots (the same mulberry32 draws).

import { TND_mulberry32 } from "./golden_line_tender";

/** Floats per board: 64 rows of four (see sgLayout). */
export const SG_FLOATS: int = 256;
export const SG_ATLAS_W: int = 6336;
export const SG_ATLAS_H: int = 320;
export const SG_ATLAS_LEVELS: int = 7;
const SG_MAX_GLYPHS: int = 24;
const SG_SPOTS: int = 26;

const SG_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ. ";
// advances at 100 px
const SG_ADV: number[] = [78.076171875, 69.82421875, 77.099609375, 80.17578125, 63.4765625, 60.400390625, 81.298828125, 83.30078125, 33.30078125, 33.30078125, 71.923828125, 61.5234375, 88.4765625, 84.423828125, 87.5, 65.576171875, 87.5, 67.67578125, 60.400390625, 71.923828125, 82.32421875, 71.923828125, 116.69921875, 81.298828125, 70.80078125, 69.82421875, 27.099609375, 27.783203125];
// kerning pairs at 100 px: first, second, adjustment
const SG_KERN: number[] = [0, 2, -4.0039, 0, 6, -4.0039, 0, 14, -4.0039, 0, 16, -4.0039, 0, 19, -12.0117, 0, 20, -2.002, 0, 21, -8.0078, 0, 22, -8.0078, 0, 24, -10.9863, 1, 20, -2.002, 1, 26, -1.5137, 2, 26, 2.4902, 3, 0, -5.5176, 3, 21, -6.9824, 3, 22, -6.9824, 3, 24, -10.0098, 3, 26, -7.5195, 5, 0, -6.0059, 5, 26, -14.0137, 10, 14, -6.9824, 11, 19, -12.5, 11, 21, -12.5, 11, 22, -12.0117, 11, 24, -12.5, 14, 0, -4.0039, 14, 19, -6.4941, 14, 21, -6.4941, 14, 22, -6.0059, 14, 23, -8.0078, 14, 24, -8.0078, 14, 26, -6.0059, 15, 0, -10.9863, 15, 26, -18.9941, 17, 14, -1.5137, 17, 19, -6.0059, 17, 20, -2.9785, 17, 21, -6.0059, 17, 22, -6.9824, 17, 24, -10.0098, 19, 0, -12.0117, 19, 14, -6.4941, 19, 26, -14.9902, 20, 0, -4.4922, 20, 26, -2.4902, 21, 0, -8.0078, 21, 6, -6.4941, 21, 14, -6.4941, 21, 26, -12.9883, 22, 0, -8.0078, 22, 14, -6.0059, 22, 26, -12.9883, 24, 0, -10.9863, 24, 14, -8.0078, 24, 18, -3.5156, 24, 26, -14.9902];
// the atlas cells: x, width (the glyph's origin PAD px in from its cell's left)
const SG_CELLS: number[] = [0, 243, 243, 226, 469, 241, 710, 247, 957, 213, 1170, 206, 1376, 250, 1626, 254, 1880, 150, 2030, 150, 2180, 230, 2410, 208, 2618, 265, 2883, 256, 3139, 262, 3401, 217, 3618, 262, 3880, 221, 4101, 206, 4307, 230, 4537, 252, 4789, 230, 5019, 323, 5342, 250, 5592, 228, 5820, 226, 6046, 137, 6183, 138];

function sgIndex(c: string): int {
    for (let k = 0; k < SG_CHARS.length; k++) {
        if (SG_CHARS.charAt(k) == c) {
            return k;
        }
    }
    return SG_CHARS.length - 1;
}

function sgKern(a: int, b: int): number {
    for (let k = 0; k < SG_KERN.length; k += 3) {
        if (<int>SG_KERN[k] == a && <int>SG_KERN[k + 1] == b) {
            return SG_KERN[k + 2];
        }
    }
    return 0.0;
}

/**
 * Board for a town's name into out[offset ..]: row 0 (glyph count, atlas scale), rows 1 .. 24 (a glyph's pen x
 * on the board in px, its cell's x and width in the atlas), rows 25 .. 50 (a rust spot's centre, radius and
 * opacity), in canvas pixels (y down).
 */
export function sgLayout(name: string, out: f32[], offset: int): void {
    for (let k = 0; k < SG_FLOATS; k++) {
        out[offset + k] = 0.0;
    }
    const text = name.toUpperCase();
    const glyphs: int[] = [];
    for (let k = 0; k < text.length && glyphs.length < SG_MAX_GLYPHS; k++) {
        glyphs.push(sgIndex(text.charAt(k)));
    }
    // c.measureText at 100 px, then the size that fits 900 px
    let width100 = 0.0;
    for (let k = 0; k < glyphs.length; k++) {
        width100 += SG_ADV[glyphs[k]] + (k > 0 ? sgKern(glyphs[k - 1], glyphs[k]) : 0.0);
    }
    const size = Math.max(40.0, Math.min(104.0, Math.floor(100.0 * 900.0 / width100)));
    const scale = size / 100.0;
    let pen = 512.0 - width100 * scale / 2.0;
    out[offset] = <f32>glyphs.length;
    out[offset + 1] = <f32>(size / 208.0);
    for (let k = 0; k < glyphs.length; k++) {
        const g = glyphs[k];
        if (k > 0) {
            pen += sgKern(glyphs[k - 1], g) * scale;
        }
        const row = offset + 4 + k * 4;
        out[row] = <f32>pen;
        out[row + 1] = <f32>SG_CELLS[g * 2];
        out[row + 2] = <f32>SG_CELLS[g * 2 + 1];
        out[row + 3] = g == SG_CHARS.length - 1 ? 0.0 : 1.0;
        pen += SG_ADV[g] * scale;
    }
    // years of rain: the rust spots (rgba(120,62,24,a), the opacity kept as canvas keeps it, in 8 bits)
    const rand = TND_mulberry32(text.length * 977 + name.charCodeAt(0));
    for (let i = 0; i < SG_SPOTS; i++) {
        const a = 0.12 + rand.next() * 0.3;
        const x = rand.next() * 1024.0;
        const y = rand.next() < 0.5 ? rand.next() * 24.0 : 168.0 + rand.next() * 24.0;
        const r = 1.0 + rand.next() * 5.0;
        const row = offset + 100 + i * 4;
        out[row] = <f32>x;
        out[row + 1] = <f32>y;
        out[row + 2] = <f32>r;
        out[row + 3] = <f32>(Math.round(a * 255.0) / 255.0);
    }
}
