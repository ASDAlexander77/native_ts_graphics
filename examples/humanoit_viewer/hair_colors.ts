// Other colors for the hair and brows of humanoit_viewer's character than its export has: Humanoit's swatches or any other,
// and hair that has grown out in another color from the scalp (HairPigment in humanoit_viewer_frame.hlsli). After Humanoit
// (github.com/azakhary/humanoit, src/hair-studio/root-pigment.js, src/app/parts.js), Copyright (c) 2026 Avetis Zakharyan and
// Humanoit contributors, under the MIT License: skin_relief.ts has its text.

// Humanoit's swatches as sRGB; the names are this viewer's.
const SWATCHES = [0x161618, 0x352729, 0x583C35, 0x7B4731, 0x975B3D, 0xCE9C67, 0xD7C4A7, 0xD3D1CA];
export const HAIR_COLOR_COUNT = 8;
// As combo box items.
export const HAIR_COLORS = "As exported|Black|Dark brown|Brown|Chestnut|Copper|Dark blond|Light blond|Silver|Other";
const OTHER = 9;
const HEX_DIGITS = "0123456789abcdef";

// Floats of the frame's constants: the hair's and the grown out color, then the brows'.
export const HAIR_LOOK_FLOATS = 12;

function toLinear(x: number) {
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

// A color as six hexadecimal digits, -1 if it isn't one.
function parseHex(text: string): int {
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
