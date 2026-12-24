// How hair moves with a character: a line through the middle of every hair card or solid lock, in the character's space,
// that springs back to where the hairstyle has it, keeps its length and its curls, and stays off the head and the clothes.
// What it's away from the hairstyle by, the card's strands or the lock are, too. After Humanoit
// (github.com/azakhary/humanoit, src/hair-studio/locks/motion.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit
// contributors, under the MIT License: drawn_head.ts has its text. Unlike there, the ends that lie on the body go with the chest,
// not with the head; and there is no friction.
//
// Imported with `import { HairMotion } from "./hair_motion";` and listed in humanoit_viewer's sources.

import { CharacterRig } from "./character_rig";
import { STATIONS, STRIDE } from "./hair_clusters";
import { floatZeros, smooth } from "./drawn_surface";
import { SCALP_HEIGHT, SCALP_WIDTH } from "./hair_locks";

// The body around the hair's ends as GltfCharacter.copyTorso gives it: by longitude and height.
export const TORSO_WIDTH: int = 96;
export const TORSO_HEIGHT: int = 80;
export const TORSO_LOW = 0.8;
export const TORSO_HIGH = 1.56;
// and then the x and z of its axis.
export const TORSO_FLOATS: int = TORSO_WIDTH * TORSO_HEIGHT + 2;

// The scalp's middle in Humanoit's space, in metres.
const SCALP_Y = 1.61;
const SCALP_Z = 0.01;

// The first stations stay where the head takes them.
const PINNED: int = 2;
const LONGEST_STEP = 0.0112;
const LONGEST_FRAME = 0.1;
// A jump of the character, not a movement, in metres.
const JUMP = 0.25;
// How fast a lock swings at its root and at its tip, in radians a second, if it's as long as LENGTH; and how much of a
// swing is damped.
const ROOT_SWING = 17.0;
const TIP_SWING = 4.6;
const LENGTH = 0.4;
const DAMPING = 0.34;
// Damped against the air, not the head.
const AIR = 0.45;
const FASTEST = 3.0;
// How much of a bend that isn't the hairstyle's goes away in a step.
const STIFFNESS = 0.2;
// How far from the skin and the clothes hair stays, unless the hairstyle has it closer.
const CLEARANCE = 0.004;
// How much of the way out of them it goes in a step, and the most of that way that counts, in metres.
const FIRMNESS = 0.3;
const DEEPEST = 0.003;
// How far a breeze of 1 pushes, in metres a second squared.
const BREEZE = 1.5;

// The matrix that undoes one of a rotation, a scale the same along all axes, and a translation (by columns).
function undo(m: number[]): number[] {
    const scale = 1.0 / (m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
    const out: number[] = [];
    for (let column = 0; column < 3; column++) {
        for (let row = 0; row < 3; row++) {
            out.push(m[row * 4 + column] * scale);
        }
        out.push(0.0);
    }
    for (let row = 0; row < 3; row++) {
        out.push(-out[row] * m[12] - out[4 + row] * m[13] - out[8 + row] * m[14]);
    }
    out.push(1.0);
    return out;
}

// a after b.
function product(a: number[], b: number[]): number[] {
    const out: number[] = [];
    for (let column = 0; column < 4; column++) {
        for (let row = 0; row < 4; row++) {
            let sum = 0.0;
            for (let k = 0; k < 4; k++) {
                sum += a[k * 4 + row] * b[column * 4 + k];
            }
            out.push(sum);
        }
    }
    return out;
}

// A row of a matrix's times a point.
function along(m: number[], row: int, x: number, y: number, z: number): number {
    return m[row] * x + m[4 + row] * y + m[8 + row] * z + m[12 + row];
}

function push(depth: number): number {
    return FIRMNESS * (depth < DEEPEST ? depth : DEEPEST);
}

@final
export class HairMotion {
    // 4 floats a station: what to add to the hairstyle, in the hair's space.
    offsets: f32[] = [];
    readonly count: int;

    // The hairstyle, in the hair's space and in the character's as the file has it.
    private style: f32[] = [];
    private placed: f32[] = [];
    // Where the hairstyle is now and was a frame ago, where the hair is, and how fast it gets on.
    private target: f32[];
    private before: f32[];
    private places: f32[];
    private speeds: f32[];
    // A station's: the distance to the one before, how much of it goes with the chest, how much it swings, and how close it may
    // get to the head and to the body.
    private spans: f32[] = [];
    private lying: f32[] = [];
    private swings: f32[] = [];
    private headGaps: f32[] = [];
    private bodyGaps: f32[] = [];
    private scalp: f32[] = [];
    private torso: f32[] = [];
    private torsoX: number;
    private torsoZ: number;
    private hairNode: int;
    private chestNode: int;
    private hairUndo: number[];
    private chestUndo: number[];
    // A line's places before a step.
    private old: f32[];
    private started = false;
    private time = 0.0;

    // Of lines of STATIONS points each in the hair's space, the scalp there, and the torso in the character's, all as the rig has them now. hairMatrix is the hair's in the rig's palette.
    constructor(lines: f32[], scalp: f32[], torso: f32[], rig: CharacterRig, hairMatrix: int) {
        this.count = lines.length / STRIDE;
        for (let i = 0; i < scalp.length; i++) {
            this.scalp.push(scalp[i]);
        }
        for (let i = 0; i < torso.length; i++) {
            this.torso.push(torso[i]);
        }
        this.torsoX = torso[TORSO_FLOATS - 2];
        this.torsoZ = torso[TORSO_FLOATS - 1];
        this.hairNode = hairMatrix - rig.nodesFirstMatrix;
        this.chestNode = rig.chest;
        const hair = rig.nodeMatrix(this.hairNode);
        this.hairUndo = undo(hair);
        this.chestUndo = undo(rig.nodeMatrix(this.chestNode >= 0 ? this.chestNode : this.hairNode));
        this.target = floatZeros(lines.length);
        this.before = floatZeros(lines.length);
        this.places = floatZeros(lines.length);
        this.speeds = floatZeros(lines.length);
        this.old = floatZeros(STRIDE);
        for (let i = 0; i < this.count; i++) {
            this.addLine(lines, i * STRIDE, hair);
        }
    }

    private addLine(lines: f32[], first: int, hair: number[]) {
        let length = 0.0;
        for (let j = 0; j < STATIONS; j++) {
            const k = first + 3 * j;
            const x: number = lines[k];
            const y: number = lines[k + 1];
            const z: number = lines[k + 2];
            let span = 0.0;
            if (j > 0) {
                const a = x - lines[k - 3];
                const b = y - lines[k - 2];
                const c = z - lines[k - 1];
                span = Math.sqrt(a * a + b * b + c * c);
            }
            length += span;
            this.spans.push(span);
            this.style.push(x);
            this.style.push(y);
            this.style.push(z);
            for (let d = 0; d < 3; d++) {
                this.placed.push(along(hair, d, x, y, z));
            }
            for (let d = 0; d < 4; d++) {
                this.offsets.push(0.0);
            }
            const off = this.offScalp(x, y - SCALP_Y, z - SCALP_Z);
            this.headGaps.push(off < CLEARANCE ? off : CLEARANCE);
            const gap = this.offTorso(this.placed[k], this.placed[k + 1], this.placed[k + 2]);
            this.bodyGaps.push(gap < CLEARANCE ? gap : CLEARANCE);
            // Hair that hangs free stays below the head, too, when that turns.
            const low = 1.0 - smooth(1.34, 1.5, this.placed[k + 1]);
            this.lying.push(this.chestNode >= 0 ? low * (1.0 - 0.4 * smooth(0.02, 0.1, gap)) : 0.0);
        }
        // Short hair swings faster.
        const quick = Math.sqrt(LENGTH / (length > 0.06 ? length : 0.06));
        for (let j = 0; j < STATIONS; j++) {
            const t = smooth(0.0, 0.6, j / (STATIONS - 1.0));
            const swing = ROOT_SWING + (TIP_SWING * (quick > 1.0 ? quick : 1.0) - ROOT_SWING) * t;
            this.swings.push(swing);
        }
    }

    // How far a point (from the scalp's middle) is off the head's skin.
    private offScalp(x: number, y: number, z: number): number {
        const distance = Math.sqrt(x * x + y * y + z * z);
        if (distance > 0.2 || distance < 1.0e-6 || y < -0.135) {
            return 1.0;
        }
        const u = SCALP_WIDTH * (0.5 + Math.atan2(x, z) / (2.0 * Math.PI)) - 0.5 + SCALP_WIDTH;
        const v = SCALP_HEIGHT * (0.5 + Math.atan2(y, Math.sqrt(x * x + z * z)) / Math.PI) - 0.5;
        const column: int = <int>u;
        const row: int = v < 0.0 ? 0 : v >= SCALP_HEIGHT - 1 ? SCALP_HEIGHT - 2 : <int>v;
        const s = u - column;
        const t = v < 0.0 ? 0.0 : v >= SCALP_HEIGHT - 1 ? 1.0 : v - row;
        const left = row * SCALP_WIDTH + column % SCALP_WIDTH;
        const right = row * SCALP_WIDTH + (column + 1) % SCALP_WIDTH;
        const skin = (1.0 - t) * (this.scalp[left] * (1.0 - s) + this.scalp[right] * s)
            + t * (this.scalp[left + SCALP_WIDTH] * (1.0 - s) + this.scalp[right + SCALP_WIDTH] * s);
        // The neck's isn't the head's: it ends without an edge.
        return skin > 0.0 ? distance - skin + 0.03 * (1.0 - smooth(-0.135, -0.105, y)) : 1.0;
    }

    // How far a point of the character's space, as the file has it, is off the body, away from its axis.
    private offTorso(px: number, y: number, pz: number): number {
        const v = (y - TORSO_LOW) / (TORSO_HIGH - TORSO_LOW) * (TORSO_HEIGHT - 1);
        if (v < 0.0 || v >= TORSO_HEIGHT - 1) {
            return 1.0;
        }
        const x = px - this.torsoX;
        const z = pz - this.torsoZ;
        const u = TORSO_WIDTH * (0.5 + Math.atan2(x, z) / (2.0 * Math.PI)) - 0.5 + TORSO_WIDTH;
        const column: int = <int>u;
        const row: int = <int>v;
        const s = u - column;
        const t = v - row;
        const left = row * TORSO_WIDTH + column % TORSO_WIDTH;
        const right = row * TORSO_WIDTH + (column + 1) % TORSO_WIDTH;
        const body = (1.0 - t) * (this.torso[left] * (1.0 - s) + this.torso[right] * s)
            + t * (this.torso[left + TORSO_WIDTH] * (1.0 - s) + this.torso[right + TORSO_WIDTH] * s);
        return Math.sqrt(x * x + z * z) - body;
    }

    // The hairstyle as it is, until the next update.
    rest() {
        this.started = false;
        for (let i = 0; i < this.offsets.length; i++) {
            this.offsets[i] = 0.0;
        }
    }

    // How far the station that is furthest from the hairstyle is, in metres.
    farthest(): number {
        let most = 0.0;
        for (let i = 0; i < this.offsets.length; i += 4) {
            const x: number = this.offsets[i];
            const y: number = this.offsets[i + 1];
            const z: number = this.offsets[i + 2];
            const square = x * x + y * y + z * z;
            most = square > most ? square : most;
        }
        return Math.sqrt(most);
    }

    // Moves the hair by a frame's seconds, after the rig.
    update(rig: CharacterRig, seconds: number, breeze: number) {
        const hair = rig.nodeMatrix(this.hairNode);
        const undone = undo(hair);
        const withHead = product(hair, this.hairUndo);
        const withChest = this.chestNode >= 0 ? product(rig.nodeMatrix(this.chestNode), this.chestUndo) : product(hair, this.hairUndo);
        const chestBack = undo(withChest);

        let farthest = 0.0;
        for (let i = 0; i < this.spans.length; i++) {
            const k = 3 * i;
            const x: number = this.placed[k];
            const y: number = this.placed[k + 1];
            const z: number = this.placed[k + 2];
            const w: number = this.lying[i];
            for (let d = 0; d < 3; d++) {
                const was: number = this.target[k + d];
                const is = (1.0 - w) * along(withHead, d, x, y, z) + w * along(withChest, d, x, y, z);
                this.before[k + d] = was;
                this.target[k + d] = is;
                const way = Math.abs(is - was);
                farthest = way > farthest ? way : farthest;
            }
        }
        if (!this.started || farthest > JUMP) {
            this.started = true;
            for (let k = 0; k < this.target.length; k++) {
                this.before[k] = this.target[k];
                this.places[k] = this.target[k];
                this.speeds[k] = 0.0;
            }
        }

        const span = seconds < LONGEST_FRAME ? seconds : LONGEST_FRAME;
        const steps: int = <int>Math.ceil(span / LONGEST_STEP);
        for (let s = 0; s < steps; s++) {
            const dt = span / steps;
            this.time += dt;
            for (let line = 0; line < this.count; line++) {
                this.step(line * STATIONS, dt, (s + 1.0) / steps, 1.0 / span, breeze, undone, hair, chestBack, withChest);
            }
        }

        for (let i = 0; i < this.spans.length; i++) {
            const k = 3 * i;
            const x: number = this.places[k];
            const y: number = this.places[k + 1];
            const z: number = this.places[k + 2];
            for (let d = 0; d < 3; d++) {
                this.offsets[4 * i + d] = along(undone, d, x, y, z) - this.style[k + d];
            }
        }
    }

    // A step of a line, whose first station is first: when it's done, as much as share of the frame has passed.
    private step(first: int, dt: number, share: number, rate: number, breeze: number, undone: number[], hair: number[], chestBack: number[],
        withChest: number[]) {
        const p = this.places;
        const end = first + STATIONS;
        const free = first + PINNED;
        for (let k = 0; k < STRIDE; k++) {
            this.old[k] = p[3 * first + k];
        }
        for (let k = 3 * first; k < 3 * free; k++) {
            p[k] = this.before[k] + (this.target[k] - this.before[k]) * share;
        }
        const gust = breeze > 0.0 ? breeze * BREEZE * (0.55 + 0.45 * Math.sin(0.9 * this.time) * Math.sin(0.37 * this.time + 1.0)) : 0.0;
        for (let i = free; i < end; i++) {
            const k = 3 * i;
            const swing: number = this.swings[i];
            const pull = swing * swing;
            const drag = 2.0 * DAMPING * swing;
            // Hair that lies on the body is held there.
            const loose = (i - first) / (STATIONS - 1.0) * (1.0 - 0.7 * this.lying[i]);
            const flutter = 2.6 * this.time + 7.0 * p[k + 1] + 5.0 * p[k];
            for (let d = 0; d < 3; d++) {
                const start: number = this.before[k + d];
                const way = this.target[k + d] - start;
                const wind = d == 0 ? gust * loose * (0.7 + 0.5 * Math.sin(flutter)) : d == 2 ? -0.5 * gust * loose * Math.sin(0.8 * flutter + 1.3) : 0.0;
                const force = pull * (start + way * share - p[k + d]) - drag * (this.speeds[k + d] - (1.0 - AIR) * way * rate) + wind;
                p[k + d] = p[k + d] + (this.speeds[k + d] + force * dt) * dt;
            }
        }

        // What it's bent by, evened out along it.
        for (let i = free; i < end - 1; i++) {
            const k = 3 * i;
            for (let d = 0; d < 3; d++) {
                const a = p[k + d - 3] - this.target[k + d - 3];
                const b = p[k + d] - this.target[k + d];
                const c = p[k + d + 3] - this.target[k + d + 3];
                p[k + d] = p[k + d] + STIFFNESS * (0.5 * (a + c) - b);
            }
        }

        // As long as it was, from the root to the tip.
        for (let i = free; i < end; i++) {
            const k = 3 * i;
            const x = p[k] - p[k - 3];
            const y = p[k + 1] - p[k - 2];
            const z = p[k + 2] - p[k - 1];
            const length = Math.sqrt(x * x + y * y + z * z);
            if (length > 1.0e-7) {
                const scale = this.spans[i] / length;
                p[k] = p[k - 3] + x * scale;
                p[k + 1] = p[k - 2] + y * scale;
                p[k + 2] = p[k - 1] + z * scale;
            }
            this.leaveBody(k, this.headGaps[i], this.bodyGaps[i], undone, hair, chestBack, withChest);
        }

        for (let k = 3 * free; k < 3 * end; k++) {
            const speed = (p[k] - this.old[k - 3 * first]) / dt;
            this.speeds[k] = speed > FASTEST ? FASTEST : speed < -FASTEST ? -FASTEST : speed;
        }
    }

    // Moves a point out of the head and the body.
    private leaveBody(k: int, headGap: number, bodyGap: number, undone: number[], hair: number[], chestBack: number[], withChest: number[]) {
        const p = this.places;
        const x: number = p[k];
        const y: number = p[k + 1];
        const z: number = p[k + 2];
        const right = along(undone, 0, x, y, z);
        const up = along(undone, 1, x, y, z) - SCALP_Y;
        const ahead = along(undone, 2, x, y, z) - SCALP_Z;
        const offHead = this.offScalp(right, up, ahead);
        if (offHead < headGap) {
            const scale = 1.0 + push(headGap - offHead) / Math.sqrt(right * right + up * up + ahead * ahead);
            for (let d = 0; d < 3; d++) {
                p[k + d] = along(hair, d, right * scale, up * scale + SCALP_Y, ahead * scale + SCALP_Z);
            }
            return;
        }
        const a = along(chestBack, 0, x, y, z);
        const b = along(chestBack, 1, x, y, z);
        const c = along(chestBack, 2, x, y, z);
        const off = this.offTorso(a, b, c);
        if (off < bodyGap) {
            const u = a - this.torsoX;
            const v = c - this.torsoZ;
            const scale = 1.0 + push(bodyGap - off) / (Math.sqrt(u * u + v * v) + 1.0e-6);
            for (let d = 0; d < 3; d++) {
                p[k + d] = along(withChest, d, this.torsoX + u * scale, b, this.torsoZ + v * scale);
            }
        }
    }
}
