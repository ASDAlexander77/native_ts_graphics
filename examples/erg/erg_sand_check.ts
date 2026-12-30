// erg's -sandCheck: whether the sand lies as the ride left it, after a -test's last frame.

import { ErgSand, SAND_STEP, SAND_WINDOWS } from "./erg_sand";
import { Footprint } from "./erg_tread";
import { BODY_LENGTH } from "./erg_ride";

// The frames held at which the sand is looked at.
const LOOK_EARLY: int = 2;
const LOOK_LATE: int = 98;

/** Where the head was at each of the sand's steps. */
@final
export class SandTrail {
    /** Frames with the ride held, and the sand's steps in them. */
    held: int = 0;
    heldSteps: int = 0;

    private readonly sums: number[] = [];
    private noted: int = 0;
    private readonly x: number[] = [];
    private readonly z: number[] = [];
    private readonly heading: number[] = [];
    // the fine window's heights where the coarse one takes over
    private readonly fine: number[] = [];

    constructor(private readonly name: string) {
        if (name != "straight" && name != "uturn" && name != "held") {
            throw new Error(`There is no check of the sand ${name}: straight, uturn or held`);
        }
    }

    add(head: Footprint) {
        this.x.push(head.x);
        this.z.push(head.z);
        this.heading.push(head.heading);
    }

    /** Whether the sand is to be copied in this frame: early while the ride is held, and late. */
    wants(): boolean {
        return this.name == "held" && (this.held == LOOK_EARLY || this.held == LOOK_LATE);
    }

    /** Whether it was, in the frame before. */
    has(): boolean {
        return this.name == "held" && (this.held == LOOK_EARLY + 1 || this.held == LOOK_LATE + 1);
    }

    /** What it was, for check(): the GPU is idle. */
    note(sand: ErgSand) {
        // (frames that aren't held may follow at once)
        if (this.sums.length < 2 * SAND_WINDOWS && this.noted != this.held) {
            this.noted = this.held;
            for (let w = 0; w < SAND_WINDOWS; w++) {
                this.sums.push(sand.read(w) ? sand.sum() : 0.0);
            }
        }
    }

    /** What is wrong, or "". The sand was copied by readback(), and the GPU is idle. */
    check(sand: ErgSand): string {
        if (this.name == "held") {
            console.log(`Sand: ${this.held} frames held, ${this.heldSteps} steps in them, ${this.x.length} in all`);
            if (this.sums.length < 2 * SAND_WINDOWS) {
                return "the sand wasn't looked at while the ride was held";
            }
            for (let w = 0; w < SAND_WINDOWS; w++) {
                if (this.sums[w] == 0.0 || this.sums[w] != this.sums[SAND_WINDOWS + w]) {
                    return `window ${w} changed while the ride was held: ${this.sums[w]} became ${this.sums[SAND_WINDOWS + w]}`;
                }
            }
            return this.held < 100 || this.x.length < 100 ? "the ride wasn't held, or not ridden"
                : this.heldSteps > 0 ? `${this.heldSteps} steps of the sand while the ride was held` : "";
        }
        for (let w = 0; w < SAND_WINDOWS; w++) {
            if (!sand.read(w)) {
                return "the sand can't be read back";
            }
            const failure = this.name == "straight" ? this.checkStraight(sand, w) : this.checkUturn(sand, w);
            if (failure != "") {
                return `window ${w}: ${failure}`;
            }
            const step = this.name == "straight" ? this.checkMeeting(sand, w) : "";
            if (step != "") {
                return step;
            }
        }
        return "";
    }

    // The trench under the body, all of its length; behind the tail, ever shallower, between ridges; and nothing beside it.
    private checkStraight(sand: ErgSand, w: int): string {
        const last = this.x.length - 1;
        // (from the oldest: a sample a second, in the fine window, which reaches 128 m, six)
        const apart: int = (w == 0 ? 1.0 / 6.0 : 1.0) / SAND_STEP + 0.5;
        const reach = w == 0 ? 120.0 : 1000.0;
        let looked = 0;
        let under = 0;
        let before = 0.0;
        // when the tail was where the head had been
        let tail = 0;
        for (let i = last; i >= 0 && tail == 0; i--) {
            const dx = this.x[i] - this.x[last];
            const dz = this.z[i] - this.z[last];
            tail = Math.sqrt(dx * dx + dz * dz) > BODY_LENGTH ? i : 0;
        }
        for (let i = last % apart; i <= last; i += apart) {
            const dx = this.x[i] - this.x[last];
            const dz = this.z[i] - this.z[last];
            const away = Math.sqrt(dx * dx + dz * dz);
            // (not where the body begins and ends)
            if (away < 15.0 || away > reach || away > BODY_LENGTH - 45.0 && away < BODY_LENGTH + 10.0) {
                continue;
            }
            if (away < BODY_LENGTH) {
                under++;
                const pressed = sand.heightAt(this.x[i], this.z[i]);
                if (pressed < -2.5 - 1e-6 || pressed > -0.5) {
                    return `the sand under the body, ${away} m behind its front, is ${pressed} m`;
                }
                continue;
            }
            looked++;
            const age = (tail - i) * SAND_STEP;
            const rightX = Math.cos(this.heading[i]);
            const rightZ = Math.sin(this.heading[i]);
            const h = sand.heightAt(this.x[i], this.z[i]);
            console.log(`Sand, window ${w}: ${h} m after ${age} s, ${away} m behind`);
            if (h < -2.5 - 1e-6 || h > -0.1) {
                return `the trench is ${h} m after ${age} s`;
            }
            // (the dunes under it and the texels' places make it uneven)
            if (h > before + 0.35) {
                return `the trench is ${h} m after ${age} s, and was ${before} just before`;
            }
            // the wind: it falls by a third in 8 s
            if (age > 30.0 && h < -1.0) {
                return `the trench is still ${h} m after ${age} s`;
            }
            before = h;
            for (const side of [-1.0, 1.0]) {
                // (4 m wide; its height is of the nearest texel, up to 1 m off in the coarse window)
                let ridge = 0.0;
                for (const out of [11.0, 12.0, 13.0, 14.0]) {
                    ridge = Math.max(ridge, sand.heightAt(this.x[i] + out * side * rightX, this.z[i] + out * side * rightZ));
                }
                // (lower than the trench is deep, it is gone before it; and the narrowing tail left it 5 s before)
                if (age < 16.0 && ridge <= 0.0) {
                    return `no ridge beside the trench after ${age} s: ${ridge}`;
                }
                const beside = sand.heightAt(this.x[i] + 60.0 * side * rightX, this.z[i] + 60.0 * side * rightZ);
                if (beside != 0.0) {
                    return `${beside} m of sand 60 m beside the trail`;
                }
            }
        }
        console.log(`Sand, window ${w}: pressed at ${under} places under the body, ${looked} of the trail`);
        return under >= (w == 0 ? 25 : 20) && (w == 0 || looked >= (last > 2000 ? 30 : 6)) ? ""
            : `only ${under} places under the body and ${looked} of the trail were in reach`;
    }

    // Where the picture goes over from the fine window to the coarse one, 96 to 120 m from the head, both hold the same sand:
    // in the trench under the body, and in the ridges beside it.
    private checkMeeting(sand: ErgSand, w: int): string {
        const last = this.x.length - 1;
        let k = 0;
        for (const aside of [0.0, 12.0, -12.0]) {
            let sum = 0.0;
            let most = 0.0;
            let places = 0;
            for (let i = 0; i <= last; i++) {
                const dx = this.x[i] - this.x[last];
                const dz = this.z[i] - this.z[last];
                const away = Math.sqrt(dx * dx + dz * dz);
                if (away < 94.0 || away > 122.0) {
                    continue;
                }
                const h = sand.heightAt(this.x[i] + aside * Math.cos(this.heading[i]), this.z[i] + aside * Math.sin(this.heading[i]));
                if (w == 0) {
                    this.fine.push(h);
                } else {
                    sum += h - this.fine[k];
                    most = Math.max(most, Math.abs(h - this.fine[k]));
                    k++;
                }
                places++;
            }
            if (w == 1) {
                console.log(`Sand, where the windows meet, ${aside} m aside: ${sum / places} m apart at the mean, ${most} at most, ${places} places`);
                // (a ridge is 4 m wide and steep, and the coarse window's texel up to 1 m off: only its mean counts)
                if (places < 20 || Math.abs(sum / places) > 0.2 || aside == 0.0 && most > 0.2) {
                    return `where the windows meet, ${aside} m aside, they are ${sum / places} m apart at the mean and ${most} at most`;
                }
            }
        }
        return "";
    }

    // Back beside the way out: its trench is still there.
    private checkUturn(sand: ErgSand, w: int): string {
        const last = this.x.length - 1;
        // (140 m aside: only the coarse window reaches it)
        if (w == 0) {
            return "";
        }
        let looked = 0;
        let shallowest = -1e9;
        for (let i = 0; i <= last; i++) {
            const dx = this.x[i] - this.x[last];
            const dz = this.z[i] - this.z[last];
            const away = Math.sqrt(dx * dx + dz * dz);
            if ((last - i) * SAND_STEP < 50.0 || away > 250.0) {
                continue;
            }
            looked++;
            shallowest = Math.max(shallowest, sand.heightAt(this.x[i], this.z[i]));
        }
        console.log(`Sand, window ${w}: the way out beside it, ${looked} places, ${shallowest} m at least`);
        return looked < 30 ? `only ${looked} places of the way out were in reach` : shallowest > -0.1 ? `the way out is ${shallowest} m deep` : "";
    }
}
