// erg's -lightCheck: whether the dunes' shadows are where a walk over the dunes themselves, in 64-bit numbers, has them.

import { duneHeight } from "./erg_dunes";
import { ErgLight, SHADOW_LAYERS, SHADOW_SPACING } from "./erg_light";

const PLACES: int = 500;
// How far from the camera each layer is looked at, and how far off a place of it may be, metres: on average, and one in 20.
const REACH: number[] = [105.0, 440.0, 1800.0];
const MEAN_OFF: number[] = [0.03, 0.12, 0.6];
const MOST_OFF: number[] = [0.15, 0.4, 2.0];

/** What is wrong, or "": the shadows of the sun `sun` around the camera at (x, z), but those near the trail along z = trailZ. */
export function checkLight(light: ErgLight, sun: number[], x: number, z: number, trailZ: number): string {
    const level = Math.sqrt(sun[0] * sun[0] + sun[2] * sun[2]);
    const slope = sun[1] / level;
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
            if (Math.abs(pz - trailZ) < 60.0) {
                continue;
            }
            let highest = -1e9;
            for (let t = 0.5 * spacing; t < 90.0; t += 0.25) {
                highest = Math.max(highest, duneHeight(px + t * sun[0] / level, pz + t * sun[2] / level) - t * slope);
            }
            const shown = 0.5 * (light.shadowAt(i, k, 0) + light.shadowAt(i, k, 1));
            offs.push(Math.abs(shown - highest));
            dark += duneHeight(px, pz) < highest ? 1 : 0;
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

/** What is wrong, or "": the trench along x at (x, z), `sand` high there, has a side in the dark and one in the sun. */
export function checkTrenchLight(light: ErgLight, x: number, z: number, sand: (x: number, z: number) => number): string {
    if (!light.read(0)) {
        return "the shadows can't be read back";
    }
    const spacing = SHADOW_SPACING[0];
    let dark = 0;
    let lit = 0;
    for (let k: int = Math.floor((z - 7.0) / spacing); k * spacing < z + 7.0; k++) {
        const i: int = Math.floor(x / spacing);
        const h = duneHeight(spacing * i, spacing * k) + sand(spacing * i, spacing * k);
        dark += h < light.shadowAt(i, k, 0) ? 1 : 0;
        lit += h > light.shadowAt(i, k, 1) ? 1 : 0;
    }
    console.log(`Light: across the trench ${dark} texels in the dark, ${lit} in the sun`);
    return dark >= 3 && lit >= 6 ? "" : `across the trench ${dark} texels are in the dark, ${lit} in the sun`;
}
