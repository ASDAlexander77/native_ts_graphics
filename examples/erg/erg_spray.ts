// The spray: puffs of sand thrown up along the creature's sides as it moves. Where a puff is follows from its birth and
// the time alone, here and in the vertex shader (erg_spray.hlsl). Nothing here knows the GPU.

import { duneHeight } from "./erg_dunes";
import { Footprint } from "./erg_tread";

/** The most puffs there are, and a puff's floats: its birth's place from the camera, its age (s), its velocity (m/s), how
 * long it lives (s). */
export const MAX_PUFFS: int = 4096;
export const PUFF_FLOATS: int = 8;
/** A puff's radius at its birth and at its end, metres. */
export const PUFF_BORN = 0.3;
export const PUFF_GROWN = 1.2;

// How many are born a step of the sand at full speed (m/s), and along how many segments from the head.
const BORN: int = 48;
const FULL_SPEED = 15.0;
const ALONG: int = 5;
// The ridge's top: out from the body's side, and up, metres.
const RIDGE_OUT = 1.5;
const RIDGE_UP = 1.0;
// How fast they are thrown, m/s, and how much of the body's speed they take on.
const OUT_LEAST = 1.0;
const OUT_MOST = 3.0;
const UP_LEAST = 1.5;
const UP_MOST = 4.0;
const DRAGGED = 1.0 / 3.0;
const LIFE_LEAST = 0.8;
const LIFE_MOST = 1.6;
// The wind along x, and gravity: half their accelerations, m/s^2.
const WIND = 0.5;
const FALL = -4.9;

// A puff as kept: its birth's place and time, its velocity, how long it lives.
const KEPT: int = 8;

@final
export class ErgSpray {
    /** The puffs alive at fill()'s time. */
    count: int = 0;
    readonly data: f32[] = [];

    private readonly puffs: number[] = [];
    // the next one's place, and whether all have been used
    private next: int = 0;
    private seed: number = 20261229.0;

    constructor() {
        for (let i = 0; i < MAX_PUFFS * PUFF_FLOATS; i++) {
            this.data.push(0.0);
        }
        for (let i = 0; i < MAX_PUFFS * KEPT; i++) {
            this.puffs.push(0.0);
        }
    }

    // The next number of a sequence that is always the same, from `least` to `most`.
    private random(least: number, most: number): number {
        this.seed = (this.seed * 16807.0) % 2147483647.0;
        return least + (most - least) * this.seed / 2147483647.0;
    }

    /** The puffs born at `time` (s), at a step of the sand: along the body at `feet`, which moves at `speed` (m/s). */
    step(feet: Footprint[], speed: number, time: number) {
        const born: int = Math.floor(BORN * speed / FULL_SPEED + 0.5);
        for (let k = 0; k < born; k++) {
            const which: int = Math.floor(this.random(0.0, ALONG));
            const f = feet[Math.min(which, ALONG - 1)];
            const side = this.random(0.0, 1.0) < 0.5 ? -1.0 : 1.0;
            const along = this.random(-f.halfLength, f.halfLength);
            const out = side * (f.halfWidth + RIDGE_OUT);
            const thrown = side * this.random(OUT_LEAST, OUT_MOST);
            // (heading 0 is along z, 90 degrees along x)
            const aheadX = Math.sin(f.heading);
            const aheadZ = -Math.cos(f.heading);
            const rightX = Math.cos(f.heading);
            const rightZ = Math.sin(f.heading);
            const x = f.x + along * aheadX + out * rightX;
            const z = f.z + along * aheadZ + out * rightZ;
            const p = this.puffs;
            const at = this.next * KEPT;
            p[at] = x;
            p[at + 1] = duneHeight(x, z) + RIDGE_UP;
            p[at + 2] = z;
            p[at + 3] = time;
            p[at + 4] = thrown * rightX + DRAGGED * speed * aheadX;
            p[at + 5] = this.random(UP_LEAST, UP_MOST);
            p[at + 6] = thrown * rightZ + DRAGGED * speed * aheadZ;
            p[at + 7] = this.random(LIFE_LEAST, LIFE_MOST);
            this.next = (this.next + 1) % MAX_PUFFS;
        }
    }

    /** Puff `i` (of MAX_PUFFS) at `time`: x, y, z and its radius into `out`; false if it isn't alive then. */
    place(i: int, time: number, out: number[]): boolean {
        const p = this.puffs;
        const at = i * KEPT;
        const life = p[at + 7];
        const age = time - p[at + 3];
        if (age < 0.0 || age >= life) {
            return false;
        }
        out[0] = p[at] + p[at + 4] * age + WIND * age * age;
        out[1] = p[at + 1] + p[at + 5] * age + FALL * age * age;
        out[2] = p[at + 2] + p[at + 6] * age;
        out[3] = PUFF_BORN + (PUFF_GROWN - PUFF_BORN) * age / life;
        return true;
    }

    /** The puffs alive at `time`, for the GPU, relative to the camera at (x, y, z). */
    fill(x: number, y: number, z: number, time: number) {
        const p = this.puffs;
        const d = this.data;
        this.count = 0;
        for (let i = 0; i < MAX_PUFFS; i++) {
            const at = i * KEPT;
            const age = time - p[at + 3];
            if (age < 0.0 || age >= p[at + 7]) {
                continue;
            }
            const to = this.count * PUFF_FLOATS;
            d[to] = <f32>(p[at] - x);
            d[to + 1] = <f32>(p[at + 1] - y);
            d[to + 2] = <f32>(p[at + 2] - z);
            d[to + 3] = <f32>age;
            for (let k = 4; k < PUFF_FLOATS; k++) {
                d[to + k] = <f32>p[at + k];
            }
            this.count++;
        }
    }
}
