// erg's -lightCheck: whether the dunes' shadows are where a walk over the dunes themselves, in 64-bit numbers, has them.

import { duneHeight } from "./erg_dunes";
import { ErgLight, SHADOW_LAYERS, SHADOW_SIZE, SHADOW_SPACING } from "./erg_light";

const PLACES: int = 500;
// How far from the camera each layer is looked at, and how far off a place of it may be, metres: on average, and one in 20.
const REACH: number[] = [105.0, 440.0, 1800.0];
// (a crest further than 156 m from the camera is drawn, as walked over, from points 4 m apart, from 624 m on 16 m)
const MEAN_OFF: number[] = [0.08, 0.12, 1.5];
const MOST_OFF: number[] = [0.4, 0.6, 7.0];

// How far a dune throws its shadow, metres.
const SHADOW_REACH = 385.0;

// Whether the way from z towards the sun, whose part along z is `south`, passes the sand moved along z = trailZ.
function pastTrail(z: number, south: number, trailZ: number, wide: number): boolean {
    const end = z + SHADOW_REACH * south;
    return Math.min(z, end) - wide < trailZ && trailZ < Math.max(z, end) + wide;
}

function groupValue(i: int, k: int): number {
    let h: int = Math.imul(i & 3, 0x1B873593) ^ Math.imul(k & 3, 0x19D699A5) ^ 0x27220A95;
    h = Math.imul(h ^ (h >>> 15), 0x2F0B4C47);
    return ((h ^ (h >>> 16)) & 0xFFFF) / 65535.0;
}

// The dunes as they are drawn, higher far from the camera at (atX, atZ): erg_ground.hlsli's distantAt.
function drawnHeight(x: number, z: number, atX: number, atZ: number): number {
    const height = duneHeight(x, z);
    const away = Math.sqrt((x - atX) * (x - atX) + (z - atZ) * (z - atZ));
    if (away <= 700.0) {
        return height;
    }
    const cellX = Math.floor(x / 1024.0);
    const cellZ = Math.floor(z / 1024.0);
    const i: int = cellX;
    const k: int = cellZ;
    let u = x / 1024.0 - cellX;
    let v = z / 1024.0 - cellZ;
    u = u * u * (3.0 - 2.0 * u);
    v = v * v * (3.0 - 2.0 * v);
    const near = groupValue(i, k) * (1.0 - u) + groupValue(i + 1, k) * u;
    const far = groupValue(i, k + 1) * (1.0 - u) + groupValue(i + 1, k + 1) * u;
    const t = Math.min(1.0, (away - 700.0) / 1300.0);
    return height * (1.0 + (0.4 * (near * (1.0 - v) + far * v)) * t * t * (3.0 - 2.0 * t));
}

/** What is wrong, or "": the shadows of the sun `sun` around the camera at (x, z), but those near the trail along z = trailZ. */
export function checkLight(light: ErgLight, sun: number[], x: number, z: number, trailZ: number): string {
    const level = Math.sqrt(sun[0] * sun[0] + sun[2] * sun[2]);
    // (the sun's upper and lower rim: erg_ground.hlsli's SUN_HALF)
    const upper = Math.tan(Math.atan2(sun[1], level) + 0.0131);
    const lower = Math.tan(Math.atan2(sun[1], level) - 0.0131);
    for (let layer = 0; layer < SHADOW_LAYERS; layer++) {
        if (!light.read(layer)) {
            return "the shadows can't be read back";
        }
        const spacing = SHADOW_SPACING[layer];
        const offs: number[] = [];
        let dark = 0;
        let seed = 7.0;
        while (offs.length < PLACES) {
            seed = (seed * 16807.0) % 2147483647.0;
            const i: int = Math.floor((x + REACH[layer] * (2.0 * seed / 2147483647.0 - 1.0)) / spacing);
            seed = (seed * 16807.0) % 2147483647.0;
            const k: int = Math.floor((z + REACH[layer] * (2.0 * seed / 2147483647.0 - 1.0)) / spacing);
            const px = spacing * i;
            const pz = spacing * k;
            // (sand was moved here, or between here and the sun)
            if (pastTrail(pz, sun[2] / level, trailZ, 60.0)) {
                continue;
            }
            let highest = -1e9;
            let highestLower = -1e9;
            for (let t = 0.5 * spacing; t < (layer == 2 ? 540.0 : SHADOW_REACH); t += 0.25) {
                const h = drawnHeight(px + t * sun[0] / level, pz + t * sun[2] / level, x, z);
                highest = Math.max(highest, h - t * upper);
                highestLower = Math.max(highestLower, h - t * lower);
            }
            offs.push(Math.max(Math.abs(light.shadowAt(i, k, 0) - highest), Math.abs(light.shadowAt(i, k, 1) - highestLower)));
            dark += drawnHeight(px, pz, x, z) < highest ? 1 : 0;
        }
        offs.sort((a, b) => a - b);
        let mean = 0.0;
        for (const off of offs) {
            mean += off / PLACES;
        }
        const most = offs[Math.floor(0.95 * PLACES)];
        console.log(`Light, layer ${layer}: ${mean} m off on average, one in 20 over ${most} m, ${dark} of ${PLACES} places in the dark`);
        if (dark < PLACES / 50 || dark > PLACES * 0.8) {
            return `layer ${layer}: ${dark} of ${PLACES} places are in the dark`;
        }
        if (!(mean <= MEAN_OFF[layer] && most <= MOST_OFF[layer])) {
            return `layer ${layer}: the shadows are ${mean} m off on average, one in 20 over ${most} m`;
        }
    }
    return "";
}

/** -lightCheck still: the shadows of the same places, before and after the camera moved on. */
@final
export class StillShadows {
    private readonly i: int[] = [];
    private readonly k: int[] = [];
    private readonly shown: number[] = [];
    private x = 0.0;

    /** The shadows ahead of the camera at (x, z), heading to +x, off its trail. */
    note(light: ErgLight, x: number, z: number) {
        this.x = x;
        if (!light.read(0)) {
            return;
        }
        for (let k: int = -220; k <= 220; k += 7) {
            for (let i: int = 0; i <= 220 && Math.abs(k) >= 120; i += 5) {
                this.i.push(Math.floor(x / SHADOW_SPACING[0]) + i);
                this.k.push(Math.floor(z / SHADOW_SPACING[0]) + k);
                this.shown.push(light.shadowAt(this.i[this.i.length - 1], this.k[this.k.length - 1], 0));
            }
        }
    }

    /** What is wrong, or "", with the camera at x now. */
    check(light: ErgLight, x: number): string {
        const count = this.shown.length;
        if (count == 0 || !light.read(0)) {
            return "the shadows can't be read back";
        }
        const moved = x - this.x;
        if (moved < 50.0 || moved > 110.0) {
            return `the camera moved ${moved} m: from 50 to 110 are looked at`;
        }
        let most = 0.0;
        let changed = 0;
        for (let n = 0; n < count; n++) {
            const off = Math.abs(light.shadowAt(this.i[n], this.k[n], 0) - this.shown[n]);
            most = Math.max(most, off);
            changed += off > 0.02 ? 1 : 0;
        }
        console.log(`Light: ${changed} of ${count} places changed while the camera moved ${moved} m, by ${most} m at most`);
        return changed <= count / 100 ? "" : `${changed} of ${count} shadows changed while the camera moved ${moved} m, by up to ${most} m`;
    }
}

// How far the shadows of the first two layers are looked at, metres, and the most a frame may change them.
const STEADY_REACH: number[] = [118.0, 480.0];
const STEADY = 0.08;

/** -lightCheck steady: the shadows from one frame to the next, as the camera moves on. */
@final
export class SteadyShadows {
    // of each layer looked at, every eighth texel of every sixteenth row
    private readonly shown: number[] = [];
    private x = 0.0;
    private z = 0.0;
    private frames: int = 0;
    private readonly most: number[] = [0.0, 0.0];

    /** The shadows of the frame before, its camera at (x, z); but those near the trail along z = trailZ. */
    add(light: ErgLight, sun: number[], x: number, z: number, trailZ: number) {
        const south = sun[2] / Math.sqrt(sun[0] * sun[0] + sun[2] * sun[2]);
        let at: int = 0;
        for (let layer = 0; layer < 2; layer++) {
            if (!light.read(layer)) {
                return;
            }
            const spacing = SHADOW_SPACING[layer];
            const size: int = SHADOW_SIZE;
            const firstI: int = Math.floor(x / spacing) - size / 2;
            const firstK: int = Math.floor(z / spacing) - size / 2;
            for (let b: int = 0; b < size; b += 16) {
                for (let a: int = 0; a < size; a += 8) {
                    // the texel of the world that is there now
                    const i: int = firstI + ((a - firstI) & (size - 1));
                    const k: int = firstK + ((b - firstK) & (size - 1));
                    const height = light.shadowAt(i, k, 0);
                    if (this.frames == 0) {
                        this.shown.push(height);
                    } else {
                        const px = spacing * i;
                        const pz = spacing * k;
                        const away = Math.max(Math.max(Math.abs(px - x), Math.abs(px - this.x)), Math.max(Math.abs(pz - z), Math.abs(pz - this.z)));
                        if (away < STEADY_REACH[layer] && !pastTrail(pz, south, trailZ, 40.0)) {
                            this.most[layer] = Math.max(this.most[layer], Math.abs(height - this.shown[at]));
                        }
                        this.shown[at] = height;
                    }
                    at++;
                }
            }
        }
        this.x = x;
        this.z = z;
        this.frames++;
    }

    /** What is wrong, or "". */
    check(): string {
        console.log(`Light: in ${this.frames} frames a shadow's height changed by ${this.most[0]} and ${this.most[1]} m at most from one to the next`);
        if (this.frames < 300) {
            return `only ${this.frames} frames were looked at`;
        }
        return this.most[0] <= STEADY && this.most[1] <= STEADY ? "" : `shadows jump by up to ${this.most[0]} and ${this.most[1]} m in a frame`;
    }
}

/** What is wrong, or "": the trench along x at (x, z), `sand` high there (its coarse window's, as the shadows' second layer), has a side in the dark and one in the sun. */
export function checkTrenchLight(light: ErgLight, x: number, z: number, sand: (x: number, z: number) => number): string {
    if (!light.read(1)) {
        return "the shadows can't be read back";
    }
    const spacing = SHADOW_SPACING[1];
    let dark = 0;
    let lit = 0;
    let all = 0;
    for (let along = 0; along < 10; along++) {
        const i: int = Math.floor(x / spacing) - along;
        for (let k: int = Math.floor((z - 10.0) / spacing); k * spacing < z + 10.0; k++) {
            const h = duneHeight(spacing * i, spacing * k) + sand(spacing * i, spacing * k);
            dark += h < light.shadowAt(i, k, 0) ? 1 : 0;
            lit += h > light.shadowAt(i, k, 1) ? 1 : 0;
            all++;
        }
    }
    console.log(`Light: across the trench ${dark} texels in the dark, ${lit} in the sun`);
    return dark >= all / 10 && lit >= all / 3 ? "" : `across the trench ${dark} texels are in the dark, ${lit} in the sun, of ${all}`;
}
