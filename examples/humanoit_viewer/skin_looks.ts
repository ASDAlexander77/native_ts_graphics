// How the skin of humanoit_viewer looks other than the export has it: its tone, freckles and spots, flush, fine lines, oil and
// sweat, and Humanoit's finishes of them; humanoit_viewer_looks.hlsli colors the skin by it. After Humanoit
// (github.com/azakhary/humanoit, src/skin/parameters.js and spectrum.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit
// contributors, under the MIT License: skin_relief.ts has its text. The absorption of blood is Scott Prahl's compilation
// (omlc.org/spectra/hemoglobin), the CIE fits Wyman's.
//
// The export's maps have a look already, Humanoit's natural one as far as is known. So the shader gets what's different
// from that, and with nothing different the skin stays as the maps have it.

// The finishes as combo box items, and -skin's names for them.
export const SKIN_FINISHES = "Natural|Soft matte|Dewy|Oily|After exercise|Freckled|Weathered";
const FINISH_NAMES = ["natural", "matte", "dewy", "oily", "exercise", "freckled", "weathered"];

export const SKIN_TONES = "As exported|1 Lightest|2|3|4|5|6|7|8|9|10|11|12|13|14|15|16 Darkest";
const TONES = [
    0xf7d8c8, 0xf0c6ad, 0xe4b7a6, 0xe0ae90, 0xd9a481, 0xcb9074, 0xbd805e, 0xac755d,
    0x955f44, 0x814c3b, 0x714335, 0x60392e, 0x502e28, 0x402824, 0x332222, 0x26191a
];

// Molar extinction of blood with and without oxygen, from 400 to 700 nm by 10.
const OXYGENATED = [
    266232.0, 466840.0, 480360.0, 246072.0, 102580.0, 62816.0, 44480.0, 33209.2, 26629.2, 23684.4, 20932.8, 20035.2, 24202.4,
    39956.8, 53236.0, 43016.0, 32613.2, 44496.0, 50104.0, 14400.8, 3200.0, 1506.0, 942.0, 610.0, 442.0, 368.0, 319.6, 294.0,
    277.6, 276.0, 290.0
];
const DEOXYGENATED = [
    223296.0, 303956.0, 407560.0, 528600.0, 413280.0, 103292.0, 23388.8, 16156.4, 14550.0, 16684.0, 20862.0, 25773.6, 31589.6,
    39036.4, 46592.0, 53412.0, 53788.0, 45072.0, 37020.0, 28324.4, 14677.2, 9443.6, 6509.6, 5148.8, 4345.2, 3750.12, 3226.56,
    2795.12, 2407.92, 2051.96, 1794.28
];
// The share of the pigment that's pheomelanin, how thick the epidermis is, in millimetres, and how much blood has oxygen.
const PHEOMELANIN = 0.18;
const EPIDERMIS = 0.08;
const OXYGENATION = 0.76;

// What skinLook() has.
export const SKIN_LOOK_FLOATS = 24;

function bell(x: number, middle: number, below: number, above: number) {
    const d = (x - middle) * (x < middle ? below : above);
    return Math.exp(-0.5 * d * d);
}

function toLinear(value: number) {
    return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
}

// The linear color of light that skin with so much melanin and blood gives back.
function reflect(melanin: number, blood: number): number[] {
    let x = 0.0;
    let y = 0.0;
    let z = 0.0;
    for (let i = 0; i < OXYGENATED.length; i++) {
        const w = 400.0 + 10.0 * i;
        const eumelanin = 6.6e10 * Math.pow(w, -3.33);
        const pigment = eumelanin + (2.9e14 * Math.pow(w, -4.75) - eumelanin) * PHEOMELANIN;
        const epidermis = 2.0 * EPIDERMIS * melanin * pigment;
        const bound = DEOXYGENATED[i] + (OXYGENATED[i] - DEOXYGENATED[i]) * OXYGENATION;
        const dermis = blood * bound * (2.302585092994046 * 150.0 / 645000.0);
        const light = Math.exp(-epidermis) * (0.37 * Math.exp(-0.42 * dermis) + 0.63 * Math.exp(-2.4 * dermis));
        x += light * (1.056 * bell(w, 599.8, 0.0264, 0.0323) + 0.362 * bell(w, 442.0, 0.0624, 0.0374)
            - 0.065 * bell(w, 501.1, 0.049, 0.0382));
        y += light * (0.821 * bell(w, 568.8, 0.0213, 0.0247) + 0.286 * bell(w, 530.9, 0.0613, 0.0322));
        z += light * (1.217 * bell(w, 437.0, 0.0845, 0.0278) + 0.681 * bell(w, 459.0, 0.0385, 0.0725));
    }
    return [3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.204 * y + 1.057 * z];
}

// The settings are Humanoit's, in percent, and start as its natural skin.
@final
export class SkinLook {
    finish: int = 0;
    // One of TONES from 1 on; 0: the export's.
    tone: int = 0;
    // The skin's linear color in the export, once it's measured.
    private own: number[] = [0.72, 0.444, 0.338];

    melanin = 0.0;
    warmth = 0.0;
    blood = 35.0;
    flush = 32.0;
    underEyes = 24.0;
    mottling = 36.0;
    sun = 0.0;

    freckles = 8.0;
    freckleSize = 100.0;
    freckleDepth = 52.0;
    bodyFreckles = 3.0;
    spots = 4.0;

    roughness = 52.0;
    specular = 52.0;
    oil = 28.0;
    gloss = 45.0;
    zoneOil = 42.0;
    sweat = 0.0;
    fuzz = 22.0;
    lines = 16.0;
    dryness = 14.0;

    matchSkin(r: number, g: number, b: number) {
        this.own = [r, g, b];
    }

    // One of SKIN_FINISHES. It leaves the tone alone.
    setFinish(finish: int) {
        this.finish = finish;
        // After exercise, there's more blood in the skin.
        this.blood = finish == 4 ? 61.0 : 35.0;
        this.flush = finish == 4 ? 80.0 : 32.0;
        this.mottling = finish == 4 ? 47.0 : finish == 6 ? 65.0 : 36.0;
        this.underEyes = finish == 6 ? 56.0 : 24.0;
        this.sun = finish == 5 ? 29.0 : finish == 6 ? 49.0 : 0.0;
        this.freckles = finish == 5 ? 83.0 : 8.0;
        this.freckleSize = finish == 5 ? 123.0 : 100.0;
        this.freckleDepth = finish == 5 ? 77.0 : 52.0;
        this.bodyFreckles = finish == 5 ? 49.0 : 3.0;
        this.spots = finish == 5 ? 23.0 : finish == 6 ? 64.0 : 4.0;
        this.roughness = finish == 1 ? 69.0 : finish == 2 ? 42.0 : finish == 3 ? 36.0 : finish == 6 ? 65.0 : 52.0;
        this.specular = finish == 1 ? 39.0 : 52.0;
        this.oil = finish == 1 ? 7.0 : finish == 2 ? 64.0 : finish == 3 ? 72.0 : finish == 4 ? 56.0 : 28.0;
        this.gloss = finish == 2 ? 55.0 : finish == 3 ? 68.0 : 45.0;
        this.zoneOil = finish == 1 ? 10.0 : finish == 2 ? 46.0 : finish == 3 ? 90.0 : finish == 4 ? 65.0 : 42.0;
        this.sweat = finish == 2 ? 15.0 : finish == 4 ? 80.0 : 0.0;
        this.fuzz = finish == 1 ? 38.0 : 22.0;
        this.lines = finish == 6 ? 82.0 : 16.0;
        this.dryness = finish == 1 ? 27.0 : finish == 2 ? 3.0 : finish == 6 ? 65.0 : 14.0;
    }

    // -skin's: false if there's no such finish.
    setNamed(name: string): boolean {
        for (let i = 0; i < FINISH_NAMES.length; i++) {
            if (FINISH_NAMES[i] == name) {
                this.setFinish(i);
                return true;
            }
        }
        return false;
    }

    // What the skin's linear color is times.
    gain(): number[] {
        const gains: number[] = [1.0, 1.0, 1.0];
        let red = this.own[0];
        if (this.tone > 0) {
            const color = TONES[this.tone - 1];
            const tone = [toLinear(((color >> 16) & 255) / 255.0), toLinear(((color >> 8) & 255) / 255.0), toLinear((color & 255) / 255.0)];
            for (let i = 0; i < 3; i++) {
                gains[i] = tone[i] / (this.own[i] > 0.004 ? this.own[i] : 0.004);
            }
            red = tone[0];
        }
        if (this.melanin == 0.0 && this.warmth == 0.0 && this.blood == 35.0) {
            return gains;
        }
        const light = red < 1.0 ? 1.0 - red : 0.0;
        const base = 0.036 + 0.145 * light * light * light;
        const melanin = this.melanin / 100.0;
        const before = reflect(base, 0.012);
        const after = reflect(base + (melanin < 0.0 ? base * 0.98 : 0.32) * melanin, this.blood * 0.012 / 35.0);
        const ratios: number[] = [];
        for (let i = 0; i < 3; i++) {
            const ratio = after[i] / before[i];
            ratios.push(Math.log(ratio > 0.006 ? ratio : 0.006));
        }
        // The more of it there is, the less its color counts: the tone has the like in it already.
        const mean = 0.27 * ratios[0] + 0.63 * ratios[1] + 0.10 * ratios[2];
        const chroma = 0.56 / (1.0 + 0.64 * Math.abs(mean));
        const tint = [this.warmth * 0.003, 0.0, -this.warmth * 0.003];
        for (let i = 0; i < 3; i++) {
            gains[i] = gains[i] * Math.exp(mean + chroma * (ratios[i] - mean) + tint[i]);
        }
        return gains;
    }

    // The frame's g_Look..., with 0 for the first w if there's nothing different. eyeRow: how high the eyes' corners are in the
    // model's own pose, millimetre: how long one of Humanoit's is there (0 for a model without such eyes).
    skinLook(eyeRow: number, millimetre: number): f32[] {
        const gains = this.gain();
        const look: f32[] = [
            gains[0], gains[1], gains[2], 1.0,
            this.freckles / 100.0, this.freckleSize / 100.0, this.freckleDepth / 100.0, this.bodyFreckles / 100.0,
            (this.spots - 4.0) / 100.0, this.sun / 100.0, (this.mottling - 36.0) / 100.0, (this.flush - 32.0) / 100.0,
            (this.underEyes - 24.0) / 100.0, (this.lines - 16.0) / 100.0, (this.dryness - 14.0) / 100.0, 0.389 * (this.roughness - 52.0) / 100.0,
            (this.oil - 28.0) / 100.0, (this.zoneOil - 42.0) / 100.0, this.sweat / 100.0,
            (0.49 - 0.214 * this.gloss / 100.0) / (0.49 - 0.214 * 0.45),
            this.specular / 52.0, this.fuzz / 22.0, eyeRow, millimetre > 0.0 ? 0.001 / millimetre : 0.0
        ];
        const natural: f32[] = [1.0, 1.0, 1.0, 1.0, 0.08, 1.0, 0.52, 0.03, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0];
        let differs = false;
        for (let i = 0; i < natural.length; i++) {
            const difference = look[i] - natural[i];
            differs = differs || difference > 0.00001 || difference < -0.00001;
        }
        if (!differs) {
            look[3] = 0.0;
        }
        return look;
    }
}
