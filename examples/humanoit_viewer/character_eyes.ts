// Where a character's eyes go by themselves: glances with fixations between them, the small movements within those,
// blinks, and following a point. Ported from Humanoit (github.com/azakhary/humanoit, src/portrait/eye-motion.js):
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
//
// Imported with `import { EyeMotion } from "./character_eyes";` and listed in humanoit_viewer's sources.

// Seconds the eyes are moved on by at most, for a slow frame not to skip a glance.
const LONGEST_STEP = 0.066;

function saturate(x: number): number {
    return x < 0.0 ? 0.0 : x > 1.0 ? 1.0 : x;
}

function smooth(from: number, to: number, x: number): number {
    const t = saturate((x - from) / (to - from));
    return t * t * (3.0 - 2.0 * t);
}

// A 32 bit linear congruential generator (its products fit in a double).
@final
class RandomStream {
    private state: number;

    constructor(seed: number) {
        this.state = seed;
    }

    // From 0 to 1.
    next(): number {
        const s = this.state * 1664525.0 + 1013904223.0;
        this.state = s - Math.floor(s / 4294967296.0) * 4294967296.0;
        return this.state / 4294967296.0;
    }
}

@final
export class EyeMotion {
    // Where the eyes look, as the weights of the shapes that turn them: towards the character's right, and up.
    x = 0.0;
    y = 0.0;
    // How far the lids are closed, and how far the lower lid and the cheek gather with them.
    blink = 0.0;
    squeeze = 0.0;
    // How much of the iris the pupils open over, which is never still and wider at a glance to the side.
    pupil = 0.0;

    // Where to look and when to blink are decided apart.
    private aim: RandomStream;
    private lids: RandomStream;
    private phase: number;
    private t = 0.0;

    private nextGlance = 0.52;
    private lookAway = false;
    private following = false;
    private gazeX = 0.0;
    private gazeY = 0.0;
    private fromX = 0.0;
    private fromY = 0.0;
    private toX = 0.0;
    private toY = 0.0;
    private start = 0.0;
    private duration = 0.09;

    private nextMicro = 0.26;
    private microX = 0.0;
    private microY = 0.0;

    private blinkAt: number;
    private blinkEnd = 0.0;
    private amplitude = 1.0;
    private speed = 1.0;
    private repeat = false;

    constructor(aimSeed: number, lidSeed: number) {
        this.aim = new RandomStream(aimSeed);
        this.lids = new RandomStream(lidSeed);
        this.phase = this.aim.next() * 6.28;
        this.blinkAt = 1.7 + this.lids.next() * 0.65;
    }

    // Moves the eyes on by some seconds; if pointed, to follow a point in x and y's units, else to glance around.
    step(seconds: number, pointed: boolean, pointX: number, pointY: number) {
        const dt = seconds < LONGEST_STEP ? seconds : LONGEST_STEP;
        this.t += dt;
        this.moveGaze(dt, pointed, pointX, pointY);
        this.moveLids(dt);
    }

    private shift(x: number, y: number) {
        const dx = x - this.gazeX;
        const dy = y - this.gazeY;
        this.fromX = this.gazeX;
        this.fromY = this.gazeY;
        this.toX = x;
        this.toY = y;
        this.start = this.t;
        this.duration = 0.061 + 0.123 * Math.sqrt(Math.sqrt(dx * dx + dy * dy));
    }

    private moveGaze(dt: number, pointed: boolean, pointX: number, pointY: number) {
        const t = this.t;
        if (pointed) {
            const dx = this.toX - pointX;
            const dy = this.toY - pointY;
            const arrived = this.start + this.duration;
            if (!this.following || (Math.sqrt(dx * dx + dy * dy) > 0.07 && t > arrived + 0.04)) {
                this.shift(pointX, pointY);
            } else if (t > arrived) {
                const k = 1.0 - Math.exp(-dt * 14.0);
                this.toX += (pointX - this.toX) * k;
                this.toY += (pointY - this.toY) * k;
            }
            this.following = true;
        } else if (this.following || t >= this.nextGlance) {
            // After a short glance a longer fixation near straight ahead, or now and then a second glance.
            this.lookAway = !this.following && (!this.lookAway || this.aim.next() < 0.18);
            this.following = false;
            if (this.lookAway) {
                const side = this.aim.next() < 0.5 ? -1.0 : 1.0;
                const x = side * (0.135 + this.aim.next() * 0.245);
                this.shift(x, this.aim.next() * 0.3 - 0.19);
                this.nextGlance = t + 0.48 + 0.79 * this.aim.next();
            } else {
                const x = (this.aim.next() - 0.5) * 0.058;
                this.shift(x, (this.aim.next() - 0.5) * 0.042);
                this.nextGlance = t + 1.08 + 1.85 * this.aim.next();
            }
        }
        const a = smooth(this.start, this.start + this.duration, t);
        this.gazeX = this.fromX + (this.toX - this.fromX) * a;
        this.gazeY = this.fromY + (this.toY - this.fromY) * a;

        if (t >= this.nextMicro) {
            this.microX = (this.aim.next() - 0.5) * 0.031;
            this.microY = (this.aim.next() - 0.5) * 0.024;
            this.nextMicro = t + 0.27 + this.aim.next() * 0.76;
        }
        const fade = Math.exp(-dt * 2.6);
        this.microX *= fade;
        this.microY *= fade;
        this.x = this.gazeX + this.microX + 0.0037 * Math.sin(t * 3.2 + this.phase) + 0.0022 * Math.sin(6.7 * t);
        this.y = this.gazeY + this.microY + 0.0031 * Math.sin(t * 4.7) + 0.002 * Math.cos(t * 2.3 + this.phase);
        this.pupil = 0.011 * Math.sin(2.35 * t + this.phase) + 0.005 * Math.sin(4.85 * t) + 0.008 * saturate(Math.abs(this.gazeX) * 3.0);
    }

    private moveLids(dt: number) {
        if (this.t >= this.blinkAt) {
            const again = !this.repeat && this.lids.next() < 0.11;
            this.speed = 0.88 + 0.25 * this.lids.next();
            this.amplitude = 1.0;
            if (this.blinkEnd > 0.0 && !this.repeat && this.lids.next() < 0.13) {
                this.amplitude = 0.56 + 0.24 * this.lids.next();
            }
            this.blinkEnd = this.blinkAt + 0.39 * this.speed;
            let pause = 0.0;
            if (again) {
                pause = 0.105 + 0.12 * this.lids.next();
            } else {
                pause = 1.63 + 2.42 * this.lids.next();
                pause += 2.13 * this.lids.next();
            }
            this.blinkAt = this.blinkEnd + pause;
            this.repeat = again;
        }
        const phase = (this.t - this.blinkEnd) / this.speed + 0.39;
        // A slow frame can step over the lids' touching.
        const b = phase > 0.131 && phase - dt / this.speed < 0.098 ? 0.131 : phase;
        // Down fast, a brief contact, and a slower release.
        this.blink = this.amplitude * smooth(0.0, 0.098, b)
            * saturate(1.0 - 0.91 * smooth(0.131, 0.302, b) - 0.09 * smooth(0.215, 0.39, b));
        this.squeeze = this.amplitude * smooth(0.022, 0.124, b) * (1.0 - smooth(0.15, 0.39, b));
    }
}
