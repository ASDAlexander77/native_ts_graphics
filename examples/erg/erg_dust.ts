// The dust: large soft puffs that hang behind the creature, born along the ridges beside its front third as it moves and
// carried by the wind. Where a puff is, and how much it hides, follows from its birth and the time alone. Nothing here
// knows the GPU (erg_dust.hlsl draws them).

import { duneHeight } from "./erg_dunes";
import { SEGMENTS } from "./erg_ride";
import { Footprint } from "./erg_tread";

/** The most puffs there are, and a puff's floats: its place from the camera and its radius, how much of it is seen (0 to
 * 1), its seed, how old it is (0 to 1), nothing. */
export const MAX_DUST: int = 1024;
export const DUST_FLOATS: int = 8;
/** ... and its vertices (erg_dust.hlsl's CELLS x CELLS squares). */
export const DUST_VERTICES: int = 96;

// Born a metre ridden, this far behind the front at least and at most.
const BORN = 6.0;
const FROM = 20.0;
const TO = 120.0;
// The ridge's top: out from the body's side, and up, metres.
const RIDGE_OUT = 1.5;
const RIDGE_UP = 1.0;
// Its radius then and at its end.
const RADIUS_BORN = 1.0;
const RADIUS_GROWN = 7.0;
const LIFE_LEAST = 6.0;
const LIFE_MOST = 10.0;
// How fast it is thrown out and up, m/s, for about SLOWED seconds; then it rises and goes with the wind, along x.
const OUT_LEAST = 1.0;
const OUT_MOST = 5.0;
const UP_LEAST = 0.8;
const UP_MOST = 2.8;
const SLOWED = 2.5;
const RISE = 0.3;
const WIND = 1.6;
// How much of what is behind it a puff's middle hides at the most.
const DENSEST = 0.42;
// Nothing of it is seen this near to the eyes, all of it from there on (metres to its rim).
const NEAR = 4.0;
const CLEAR = 10.0;

// A puff as kept: its birth's place and time, its velocity, how long it lives, its seed.
const KEPT: int = 9;

function smooth(from: number, to: number, x: number): number {
    const t = Math.min(1.0, Math.max(0.0, (x - from) / (to - from)));
    return t * t * (3.0 - 2.0 * t);
}

@final
export class ErgDust {
    /** The puffs seen at fill()'s time. */
    count: int = 0;
    /** All that were ever born. */
    born: int = 0;
    readonly data: f32[] = [];

    private readonly puffs: number[] = [];
    // how far the body had come at the last step (or -1), and the part of a puff still to be born
    private ridden: number = -1.0;
    private owed: number = 0.0;
    private seed: number = 20261230.0;
    // the puffs from the furthest to the nearest, as they were last, and how far each is now (squared; not seen: -1)
    private readonly order: int[] = [];
    private readonly away: number[] = [];
    private readonly at: number[] = [0.0, 0.0, 0.0, 0.0];

    constructor() {
        for (let i = 0; i < MAX_DUST * DUST_FLOATS; i++) {
            this.data.push(0.0);
        }
        for (let i = 0; i < MAX_DUST * KEPT; i++) {
            this.puffs.push(0.0);
        }
        for (let i = 0; i < MAX_DUST; i++) {
            this.order.push(i);
            this.away.push(-1.0);
        }
    }

    // The next number of a sequence that is always the same, from `least` to `most`.
    private random(least: number, most: number): number {
        this.seed = (this.seed * 16807.0) % 2147483647.0;
        return least + (most - least) * this.seed / 2147483647.0;
    }

    /** The puffs born at `time` (s), at a step of the sand: along the body at `feet`, which has come `ridden` metres. */
    step(feet: Footprint[], ridden: number, time: number) {
        this.owed += this.ridden < 0.0 ? 0.0 : BORN * Math.max(0.0, ridden - this.ridden);
        this.ridden = ridden;
        while (this.owed >= 1.0) {
            this.owed -= 1.0;
            const back = this.random(FROM, TO);
            const which: int = Math.floor(back / (2.0 * feet[0].halfLength));
            const f = feet[Math.min(which, SEGMENTS - 1)];
            const side = this.random(0.0, 1.0) < 0.5 ? -1.0 : 1.0;
            const along = this.random(-f.halfLength, f.halfLength);
            const out = side * (f.halfWidth + RIDGE_OUT);
            const thrown = side * this.random(OUT_LEAST, OUT_MOST);
            // (heading 0 is along -z, 90 degrees along x)
            const x = f.x + along * Math.sin(f.heading) + out * Math.cos(f.heading);
            const z = f.z - along * Math.cos(f.heading) + out * Math.sin(f.heading);
            const p = this.puffs;
            const at = this.born % MAX_DUST * KEPT;
            p[at] = x;
            p[at + 1] = duneHeight(x, z) + RIDGE_UP;
            p[at + 2] = z;
            p[at + 3] = time;
            p[at + 4] = thrown * Math.cos(f.heading);
            p[at + 5] = this.random(UP_LEAST, UP_MOST);
            p[at + 6] = thrown * Math.sin(f.heading);
            p[at + 7] = this.random(LIFE_LEAST, LIFE_MOST);
            p[at + 8] = this.random(0.0, 1.0);
            this.born++;
        }
    }

    /** Puff `i` (of MAX_DUST) at `time`: x, y, z and its radius into `out`; false if it isn't alive then. */
    place(i: int, time: number, out: number[]): boolean {
        const p = this.puffs;
        const at = i * KEPT;
        const life = p[at + 7];
        const age = time - p[at + 3];
        if (age < 0.0 || age >= life) {
            return false;
        }
        const thrown = SLOWED * (1.0 - Math.exp(-age / SLOWED));
        const left = 1.0 - age / life;
        out[0] = p[at] + p[at + 4] * thrown + WIND * (age - thrown);
        out[1] = p[at + 1] + p[at + 5] * thrown + RISE * age;
        out[2] = p[at + 2] + p[at + 6] * thrown;
        // (it swells fast at first)
        out[3] = RADIUS_BORN + (RADIUS_GROWN - RADIUS_BORN) * (1.0 - left * left);
        return true;
    }

    /** The puffs seen at `time` from the camera at (x, y, z), for the GPU, relative to it, the furthest first. */
    fill(x: number, y: number, z: number, time: number) {
        const p = this.puffs;
        const d = this.data;
        const q = this.at;
        const order = this.order;
        const away = this.away;
        for (let i = 0; i < MAX_DUST; i++) {
            away[i] = -1.0;
            if (this.place(i, time, q)) {
                const dx = q[0] - x;
                const dy = q[1] - y;
                const dz = q[2] - z;
                const far = dx * dx + dy * dy + dz * dz;
                away[i] = far > (NEAR + q[3]) * (NEAR + q[3]) ? far : -1.0;
            }
        }
        // (almost in order from the last time)
        for (let n = 1; n < MAX_DUST; n++) {
            const i = order[n];
            let k = n;
            while (k > 0 && away[order[k - 1]] < away[i]) {
                order[k] = order[k - 1];
                k--;
            }
            order[k] = i;
        }
        this.count = 0;
        while (this.count < MAX_DUST && away[order[this.count]] >= 0.0) {
            const i = order[this.count];
            this.place(i, time, q);
            const age = (time - p[i * KEPT + 3]) / p[i * KEPT + 7];
            const to = this.count * DUST_FLOATS;
            d[to] = <f32>(q[0] - x);
            d[to + 1] = <f32>(q[1] - y);
            d[to + 2] = <f32>(q[2] - z);
            d[to + 3] = <f32>q[3];
            d[to + 4] = <f32>(DENSEST * smooth(0.0, 0.12, age) * (1.0 - smooth(0.45, 1.0, age)) * smooth(NEAR, CLEAR, Math.sqrt(away[i]) - q[3]));
            d[to + 5] = <f32>p[i * KEPT + 8];
            d[to + 6] = <f32>age;
            this.count++;
        }
    }
}
