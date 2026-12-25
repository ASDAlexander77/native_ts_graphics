// Other colors for the hair, brows and lashes of humanoit_viewer's character than its export has: Humanoit's swatches or any
// other, hair that has grown out in another color from the scalp (HairPigment in humanoit_viewer_frame.hlsli), locks of an
// accent color, and lashes by their pigments. After Humanoit (github.com/azakhary/humanoit, src/hair-studio/root-pigment.js,
// src/app/parts.js, src/portrait/lash-color.js, src/portrait/head-material.js), Copyright (c) 2026 Avetis Zakharyan and
// Humanoit contributors, under the MIT License: skin_relief.ts has its text.

// Humanoit's swatches as sRGB; the names are this viewer's.
const SWATCHES = [0x161618, 0x352729, 0x583C35, 0x7B4731, 0x975B3D, 0xCE9C67, 0xD7C4A7, 0xD3D1CA];
export const HAIR_COLOR_COUNT = 8;
// As combo box items.
export const HAIR_COLORS = "As exported|Black|Dark brown|Brown|Chestnut|Copper|Dark blond|Light blond|Silver|Other";
const OTHER = 9;
const HEX_DIGITS = "0123456789abcdef";

// Floats of the frame's constants: the hair's and the grown out color, then the brows'; and the accent's, then the lashes'.
export const HAIR_LOOK_FLOATS = 12;
export const ACCENT_FLOATS = 8;

// How much of the light a fiber's pigments let through: what 0.3 of its roughness makes of its absorption, and how much of red,
// green and blue brown and red pigment absorb.
const ROUGH = 0.3;
const DEPTH = 5.969 - 0.215 * ROUGH + 2.532 * ROUGH * ROUGH - 10.73 * ROUGH * ROUGH * ROUGH + 5.574 * ROUGH * ROUGH * ROUGH * ROUGH
    + 0.245 * ROUGH * ROUGH * ROUGH * ROUGH * ROUGH;
const BROWN = [0.506, 0.841, 1.653];
const RED = [0.343, 0.733, 1.924];
// How much darker lashes full of pigment are than a thin film of it.
const DENSE = [0.82, 0.74, 0.56];
// White lashes, linear.
const WHITE_LASH = 0.53;

function clamp01(x: number) {
    return x < 0.0 ? 0.0 : x > 1.0 ? 1.0 : x;
}

// sRGB, 0 to 1.
export function toLinear(x: number) {
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

// A color as six hexadecimal digits, -1 if it isn't one.
export function parseHex(text: string): int {
    if (text.length != 6) {
        return -1;
    }
    const digits = text.toLowerCase();
    let value: int = 0;
    for (let i = 0; i < 6; i++) {
        const digit = HEX_DIGITS.indexOf(digits.substring(i, i + 1));
        if (digit < 0) {
            return -1;
        }
        value = value * 16 + digit;
    }
    return value;
}

// A color to choose: the export's, a swatch, or another.
@final
export class Dye {
    // One of HAIR_COLORS.
    kind: int = 0;
    // sRGB, and an unused alpha for ImGui's widget.
    color: f32[] = [0.0, 0.0, 0.0, 1.0];

    constructor(rgb: int) {
        this.setColor(rgb);
    }

    private setColor(rgb: int) {
        this.color[0] = ((rgb >> 16) & 255) / 255.0;
        this.color[1] = ((rgb >> 8) & 255) / 255.0;
        this.color[2] = (rgb & 255) / 255.0;
    }

    setKind(kind: int) {
        this.kind = kind;
        if (kind > 0 && kind <= HAIR_COLOR_COUNT) {
            this.setColor(SWATCHES[kind - 1]);
        }
    }

    // It was edited.
    setOther() {
        this.kind = OTHER;
    }

    // "0" for the export's, the number of a swatch, or six hexadecimal digits: whether it was one of them.
    parse(text: string): boolean {
        const rgb = parseHex(text);
        if (rgb >= 0) {
            this.kind = OTHER;
            this.setColor(rgb);
            return true;
        }
        const kind = text.length == 1 ? HEX_DIGITS.indexOf(text) : -1;
        if (kind < 0 || kind > HAIR_COLOR_COUNT) {
            return false;
        }
        this.setKind(kind);
        return true;
    }

    linear(channel: int): number {
        return toLinear(this.color[channel]);
    }
}

// What of the hair's and brows' color is other than the export's.
@final
export class HairLook {
    hair: Dye = new Dye(0x352729);
    brows: Dye = new Dye(0x352729);
    // Of colored hair: its color at the scalp, how far that has grown out, and how far it fades into the other, in millimetres.
    root: Dye = new Dye(0x302522);
    rootLength = 0.0;
    rootBlend = 14.0;
    // Of colored hair: how much more colorful it gets where it's dark, and paler where it's light, 0 to 1.
    contrast = 0.0;

    // The locks of another color, and their share of the hair, 0 to 1.
    accent: Dye = new Dye(0xBC6746);
    accentShare = 0.0;
    // The lashes: a dye, and over it their pigment, how red that is, how light they are (0.5: as they come), and how many are
    // white, all 0 to 1.
    lashes: Dye = new Dye(0x352729);
    lashPigment = 0.0;
    lashRedness = 0.0;
    lashLightness = 0.5;
    whiteLashes = 0.0;

    // The lashes' color, linear.
    lashColor(): number[] {
        const amount = -Math.log(this.lashPigment < 0.9999 ? 1.0 - this.lashPigment : 0.0001);
        const red = this.lashRedness;
        const film: number[] = [];
        for (let i = 0; i < 3; i++) {
            const dye = this.lashes.linear(i);
            const dyed = Math.log(dye > 0.000001 ? dye : 0.000001) / DEPTH;
            film.push(Math.exp(-Math.sqrt(amount * ((1.0 - red) * BROWN[i] + red * RED[i]) + dyed * dyed) * DEPTH));
        }
        // Red hair is more colorful than that.
        const y = 0.299 * film[0] + 0.587 * film[1] + 0.114 * film[2];
        const cb = (0.5 + 0.564 * (film[2] - y)) * 0.935 - 0.5;
        const cr = (0.5 + 0.713 * (film[0] - y)) * 1.0650001 - 0.5;
        const boosted = [y + 1.402 * cr, y - 0.34414 * cb - 0.71414 * cr, y + 1.772 * cb];
        const boost = Math.pow(red, 2.2);
        const t = clamp01(this.lashPigment / 0.3);
        const dense = t * t * (3.0 - 2.0 * t);
        const light = Math.pow(2.0, (this.lashLightness - 0.5) * 5.0);
        const white = clamp01(WHITE_LASH * light);
        const whites = Math.pow(this.whiteLashes, 4.0);
        const color: number[] = [];
        for (let i = 0; i < 3; i++) {
            const pigment = film[i] + (clamp01(boosted[i]) - film[i]) * boost;
            const own = clamp01(pigment * (1.0 - DENSE[i] * dense) * light);
            color.push(own + (white - own) * whites);
        }
        return color;
    }

    // For the shaders: the accent's color and share; and the lashes' color, and whether they have one of their own.
    accentLook(): f32[] {
        const look: f32[] = [];
        for (let i = 0; i < 3; i++) {
            look.push(this.accent.linear(i));
        }
        look.push(this.accentShare);
        const lash = this.lashColor();
        for (let i = 0; i < 3; i++) {
            look.push(lash[i]);
        }
        look.push(this.lashes.kind > 0 ? 1.0 : 0.0);
        return look;
    }

    // For the shaders: how far the grown out color fades, in metres (0: the hair has the export's color); how long it is; and
    // whether the brows have another color.
    hairLook(): f32[] {
        const look: f32[] = [];
        for (let i = 0; i < 3; i++) {
            look.push(this.hair.linear(i));
        }
        look.push(this.hair.kind > 0 ? (this.rootBlend > 1.0 ? this.rootBlend : 1.0) * 0.001 : 0.0);
        for (let i = 0; i < 3; i++) {
            look.push(this.root.linear(i));
        }
        look.push(this.rootLength * 0.001);
        for (let i = 0; i < 3; i++) {
            look.push(this.brows.linear(i));
        }
        look.push(this.brows.kind > 0 ? 1.0 : 0.0);
        return look;
    }
}
