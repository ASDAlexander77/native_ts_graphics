// How hair moves with a character: a line through the middle of every hair card or solid lock that springs back to where the
// hairstyle has it, keeps its length and its curls, and stays off the head, the clothes and the floor. What it's away from the hairstyle by,
// the card's strands or the lock are, too. After Humanoit (github.com/azakhary/humanoit, src/hair-studio/locks/motion.js and
// live.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under the MIT License: drawn_head.ts has its text.
//
// As there, all of it happens in the head's space: hair goes where the head goes, and how the head speeds up, slows down and
// turns only pushes it, by no more than a limit. So it trails a quick head by some centimetres, all locks alike, and never
// loses it. Unlike there, there is no friction, and the hairstyle is how hair hangs from an upright head: when the head leans,
// what the hair springs back to is the hairstyle bent to hang down from there, the more the further it is from the root.
//
// Imported with `import { HairMotion } from "./hair_motion";` and listed in humanoit_viewer's sources.

import { TORSO_FLOATS, TORSO_HEIGHT, TORSO_HIGH, TORSO_LOW, TORSO_WIDTH } from "./body_measures";
import { CharacterRig } from "./character_rig";
import { STATIONS, STRIDE } from "./hair_clusters";
import { floatZeros, smooth } from "./drawn_surface";
import { SCALP_HEIGHT, SCALP_WIDTH } from "./hair_locks";

// The scalp's middle in Humanoit's space, in metres.
const SCALP_Y = 1.61;
const SCALP_Z = 0.01;

// The first stations stay where the head takes them.
const PINNED: int = 2;
// The hair moves in steps this long, in seconds, and what's drawn is between the last two.
const STEP = 1.0 / 60.0;
const LONGEST_FRAME = 0.1;
// Faster than this, in metres and radians a second, the head has jumped (a clip that starts over), which doesn't push the hair.
const FASTEST_HEAD = 8.0;
const FASTEST_TURN = 40.0;
// How much of the head's new speed counts in a step: clips have keys that repeat.
const NEWEST = 0.4;
// How hard a hair's tip is pulled to its place, for a metre it's away, and how much harder its root, in 1 / s^2; and how much
// of its speed is left after a step.
const SPRING = 140.0;
const ROOT_SPRING = 68.0;
const KEPT = 0.846;
// The air the head moves through pushes the hair back, by this much for a metre, or a radian, a second.
const AIR = 5.0;
// The most that a movement and a turn of the head push, in metres and radians a second squared.
const MOST_PUSH = 15.0;
const MOST_TWIST = 45.0;
// The fastest hair moves past the head, in metres a second.
const FASTEST = 2.5;
// Hair shorter than SHORT, in metres, gives way this much as far as hair longer than LONG: a fringe keeps its place when long
// hair flies.
const SHORT = 0.08;
const LONG = 0.3;
const SHORT_FLEX = 0.32;
// How much of a bend that isn't the hairstyle's goes away in a step.
const STIFFNESS = 0.28;
// How far from the skin and the clothes hair stays, unless the hairstyle has it closer.
const CLEARANCE = 0.004;
// How much of the way out of them it goes in a step, and the most of that way that counts, in metres.
const FIRMNESS = 0.3;
const DEEPEST = 0.003;
// The furthest it goes out of the body in a step: hair that has come over a shoulder slides off it, and doesn't jump.
const MOST_OUT = 0.01;
// How far along a hair from the root, in metres, it's still as stiff as the hairstyle, and hangs as limply as it does; and how
// limply that is: 1 for a rope.
const STIFF_ROOT = 0.02;
const LIMP = 0.2;
const LIMPNESS = 0.95;
// How many steps the hair takes to hang as it does when it starts.
const SETTLING: int = 120;
// How many times a line's spans are made as long as they were with both ends giving way.
const SHARED_PASSES: int = 4;
// How far a breeze of 1 pushes, in metres a second squared.
const BREEZE = 10.0;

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

// How much of a correction a line's station takes: none where it's pinned, all of it from the fourth free one on.
function give(station: int): number {
    const free = (station - PINNED + 1) * 0.32;
    return free <= 0.0 ? 0.0 : free < 1.0 ? free : 1.0;
}

// Deeper than DEEPEST it leaves at once: its weight would take it through the head otherwise.
function push(depth: number): number {
    return depth < DEEPEST ? FIRMNESS * depth : FIRMNESS * DEEPEST + depth - DEEPEST;
}

// A vector no longer than most.
function limited(v: number[], most: number): number[] {
    const length = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    const scale = length > most ? most / length : 1.0;
    return [v[0] * scale, v[1] * scale, v[2] * scale];
}

// A direction of the world in the space a matrix is undone to, as long as it was.
function turned(undone: number[], x: number, y: number, z: number): number[] {
    const scale = 1.0 / Math.sqrt(undone[0] * undone[0] + undone[4] * undone[4] + undone[8] * undone[8]);
    return [
        scale * (undone[0] * x + undone[4] * y + undone[8] * z),
        scale * (undone[1] * x + undone[5] * y + undone[9] * z),
        scale * (undone[2] * x + undone[6] * y + undone[10] * z)
    ];
}

// The axis a matrix has turned around since another, as long as the angle.
function turnSince(was: number[], is: number[]): number[] {
    const scale = 1.0 / Math.sqrt((was[0] * was[0] + was[1] * was[1] + was[2] * was[2]) * (is[0] * is[0] + is[1] * is[1] + is[2] * is[2]));
    const turn: number[] = [];
    for (let row = 0; row < 3; row++) {
        for (let column = 0; column < 3; column++) {
            turn.push(scale * (is[row] * was[column] + is[4 + row] * was[4 + column] + is[8 + row] * was[8 + column]));
        }
    }
    const x = turn[7] - turn[5];
    const y = turn[2] - turn[6];
    const z = turn[3] - turn[1];
    const sine = 0.5 * Math.sqrt(x * x + y * y + z * z);
    const angle = Math.atan2(sine, 0.5 * (turn[0] + turn[4] + turn[8] - 1.0));
    const size = sine > 1.0e-7 ? 0.5 * angle / sine : 0.0;
    return [x * size, y * size, z * size];
}

@final
export class HairMotion {
    // 4 floats a station: what to add to the hairstyle, in the hair's space.
    offsets: f32[] = [];
    readonly count: int;

    // The hairstyle, how it hangs from the head as that leans, where the hair is and was a step ago, and how fast it gets on,
    // all in the hair's space.
    private style: f32[] = [];
    private hanging: f32[] = [];
    private places: f32[] = [];
    private earlier: f32[] = [];
    private speeds: f32[] = [];
    // A station's: the distance to the one before, and how close it may get to the head and to the body.
    private spans: f32[] = [];
    // How limply the span before a station hangs.
    private limp: f32[] = [];
    private headGaps: f32[] = [];
    private bodyGaps: f32[] = [];
    // How far a line gives way, 1 for a long one.
    private flex: f32[] = [];
    private scalp: f32[] = [];
    private torso: f32[] = [];
    private torsoX: number;
    private torsoZ: number;
    private hairNode: int;
    private chestNode: int;
    private chestUndo: number[];
    // The hairstyle's up.
    private up: number[];
    private started = false;
    private time = 0.0;
    // The hair's matrix a frame ago; how far the head has moved and turned since the last step, and the seconds that took.
    private hairWas: number[] = [];
    private moved: number[] = [0.0, 0.0, 0.0];
    private spun: number[] = [0.0, 0.0, 0.0];
    private waited = 0.0;
    // How fast the head moves and turns.
    private speed: number[] = [0.0, 0.0, 0.0];
    private spin: number[] = [0.0, 0.0, 0.0];
    // What pushes the hair in a step, in its space: all of it alike, by a turn of the head, and the wind.
    private force: number[] = [0.0, 0.0, 0.0];
    private twist: number[] = [0.0, 0.0, 0.0];
    private windX: number[] = [0.0, 0.0, 0.0];
    private windZ: number[] = [0.0, 0.0, 0.0];
    // How high in the world a point of the hair's space is (what its x, y, z and 1 count), what a metre up is in that space, and
    // how high the floor is that hair lies on.
    private height: number[] = [0.0, 1.0, 0.0, 0.0];
    private rise: number[] = [0.0, 1.0, 0.0];
    private floor = 0.0;
    // From the hair's space to where the file has the chest, and back.
    private toChest: number[] = [];
    private fromChest: number[] = [];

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
        this.up = turned(undo(hair), 0.0, 1.0, 0.0);
        this.chestUndo = undo(rig.nodeMatrix(this.chestNode >= 0 ? this.chestNode : this.hairNode));
        this.speeds = floatZeros(lines.length);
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
            this.limp.push(LIMPNESS * smooth(STIFF_ROOT, LIMP, length));
            for (const v of [x, y, z]) {
                this.style.push(v);
                this.hanging.push(v);
                this.places.push(v);
                this.earlier.push(v);
            }
            for (let d = 0; d < 4; d++) {
                this.offsets.push(0.0);
            }
            const off = this.offScalp(x, y - SCALP_Y, z - SCALP_Z);
            this.headGaps.push(off < CLEARANCE ? off : CLEARANCE);
            const gap = this.offTorso(along(hair, 0, x, y, z), along(hair, 1, x, y, z), along(hair, 2, x, y, z));
            this.bodyGaps.push(gap < CLEARANCE ? gap : CLEARANCE);
        }
        this.flex.push(SHORT_FLEX + (1.0 - SHORT_FLEX) * smooth(SHORT, LONG, length));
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
        const withChest = product(rig.nodeMatrix(this.chestNode >= 0 ? this.chestNode : this.hairNode), this.chestUndo);
        this.toChest = product(undo(withChest), hair);
        this.fromChest = product(undone, withChest);
        this.windX = turned(undone, 1.0, 0.0, 0.0);
        this.windZ = turned(undone, 0.0, 0.0, 1.0);
        this.height = [hair[1], hair[5], hair[9], hair[13]];
        this.rise = [undone[4], undone[5], undone[6]];
        this.floor = rig.floor() + CLEARANCE;
        this.hang(undone);
        if (!this.started) {
            // It starts as it hangs, not on its way there.
            this.started = true;
            this.waited = 0.0;
            for (let d = 0; d < 3; d++) {
                this.moved[d] = 0.0;
                this.spun[d] = 0.0;
                this.speed[d] = 0.0;
                this.spin[d] = 0.0;
            }
            for (let k = 0; k < this.style.length; k++) {
                this.places[k] = this.hanging[k];
                this.speeds[k] = 0.0;
            }
            for (let s = 0; s < SETTLING; s++) {
                this.step(undone, 0.0, 0.0, 0.0);
            }
        } else if (seconds > 0.0) {
            this.follow(hair, seconds);
        }
        this.hairWas = hair;

        const steps: int = <int>Math.floor(this.waited / STEP + 1.0e-4);
        if (steps > 0) {
            const rate = 1.0 / this.waited;
            for (let s = 0; s < steps; s++) {
                this.time += STEP;
                this.step(undone, rate, STEP, breeze);
            }
            const rest = this.waited - steps * STEP;
            this.waited = rest > 0.0 ? rest : 0.0;
            for (let d = 0; d < 3; d++) {
                this.moved[d] = this.moved[d] * this.waited * rate;
                this.spun[d] = this.spun[d] * this.waited * rate;
            }
        }

        const share = this.waited / STEP;
        for (let i = 0; i < this.spans.length; i++) {
            for (let d = 0; d < 3; d++) {
                const k = 3 * i + d;
                this.offsets[4 * i + d] = this.earlier[k] + (this.places[k] - this.earlier[k]) * share - this.style[k];
            }
        }
    }

    // Bends the hairstyle to hang from the head as it is now: every span by as much as down has turned from the hairstyle's down.
    private hang(undone: number[]) {
        const up = turned(undone, 0.0, 1.0, 0.0);
        const a = this.up[0] - up[0];
        const b = this.up[1] - up[1];
        const c = this.up[2] - up[2];
        for (let line = 0; line < this.count; line++) {
            const first = line * STATIONS;
            for (let i = first + PINNED; i < first + STATIONS; i++) {
                const k = 3 * i;
                const span: number = this.spans[i];
                const bend = this.limp[i] * span;
                const x = this.style[k] - this.style[k - 3] + bend * a;
                const y = this.style[k + 1] - this.style[k - 2] + bend * b;
                const z = this.style[k + 2] - this.style[k - 1] + bend * c;
                const length = Math.sqrt(x * x + y * y + z * z);
                const scale = length > 1.0e-7 ? span / length : 0.0;
                this.hanging[k] = this.hanging[k - 3] + x * scale;
                this.hanging[k + 1] = this.hanging[k - 2] + y * scale;
                this.hanging[k + 2] = this.hanging[k - 1] + z * scale;
            }
        }
    }

    // Adds how the head has moved in a frame.
    private follow(hair: number[], seconds: number) {
        const span = seconds < LONGEST_FRAME ? seconds : LONGEST_FRAME;
        this.waited += span;
        const way: number[] = [];
        for (let d = 0; d < 3; d++) {
            way.push(along(hair, d, 0.0, SCALP_Y, SCALP_Z) - along(this.hairWas, d, 0.0, SCALP_Y, SCALP_Z));
        }
        const turn = turnSince(this.hairWas, hair);
        const far = Math.sqrt(way[0] * way[0] + way[1] * way[1] + way[2] * way[2]);
        const wide = Math.sqrt(turn[0] * turn[0] + turn[1] * turn[1] + turn[2] * turn[2]);
        const jumped = far > FASTEST_HEAD * seconds || wide > FASTEST_TURN * seconds;
        for (let d = 0; d < 3; d++) {
            // After a jump the head goes on as fast as before.
            this.moved[d] = this.moved[d] + (jumped ? this.speed[d] * span : way[d] * span / seconds);
            this.spun[d] = this.spun[d] + (jumped ? this.spin[d] * span : turn[d] * span / seconds);
        }
    }

    // A step of all the hair, on a head that has moved and turned by moved and spun times rate a second.
    private step(undone: number[], rate: number, passed: number, breeze: number) {
        const push: number[] = [0.0, 0.0, 0.0];
        const twist: number[] = [0.0, 0.0, 0.0];
        if (passed > 0.0) {
            for (let d = 0; d < 3; d++) {
                const faster = NEWEST * (this.moved[d] * rate - this.speed[d]);
                const quicker = NEWEST * (this.spun[d] * rate - this.spin[d]);
                this.speed[d] = this.speed[d] + faster;
                this.spin[d] = this.spin[d] + quicker;
                push[d] = -faster / STEP - AIR * this.speed[d];
                twist[d] = -quicker / STEP - AIR * this.spin[d];
            }
        }
        const pushed = limited(push, MOST_PUSH);
        const local = turned(undone, pushed[0], pushed[1], pushed[2]);
        const twisted = limited(twist, MOST_TWIST);
        this.twist = turned(undone, twisted[0], twisted[1], twisted[2]);
        for (let d = 0; d < 3; d++) {
            this.force[d] = local[d];
        }
        const gust = breeze > 0.0 ? breeze * BREEZE * (0.55 + 0.45 * Math.sin(0.9 * this.time) * Math.sin(0.37 * this.time + 1.0)) : 0.0;
        for (let k = 0; k < this.places.length; k++) {
            this.earlier[k] = this.places[k];
        }
        for (let line = 0; line < this.count; line++) {
            this.stepLine(line, gust);
        }
    }

    private stepLine(line: int, gust: number) {
        const p = this.places;
        const first = line * STATIONS;
        const end = first + STATIONS;
        const free = first + PINNED;
        const flex: number = this.flex[line];
        for (let i = free; i < end; i++) {
            const k = 3 * i;
            const t = (i - first) / (STATIONS - 1.0);
            const spring = SPRING / flex + ROOT_SPRING * (1.0 - t);
            const gives = flex * give(i - first);
            const x: number = p[k];
            const y = p[k + 1] - SCALP_Y;
            const z = p[k + 2] - SCALP_Z;
            const flutter = 2.6 * this.time + 7.0 * y + 5.0 * x;
            const windX = gust * t * (0.7 + 0.5 * Math.sin(flutter));
            const windZ = -0.5 * gust * t * Math.sin(0.8 * flutter + 1.3);
            for (let d = 0; d < 3; d++) {
                const twist = d == 0 ? this.twist[1] * z - this.twist[2] * y : d == 1 ? this.twist[2] * x - this.twist[0] * z
                    : this.twist[0] * y - this.twist[1] * x;
                const force = gives * (this.force[d] + twist + windX * this.windX[d] + windZ * this.windZ[d])
                    + spring * (this.hanging[k + d] - p[k + d]);
                p[k + d] = p[k + d] + (KEPT * this.speeds[k + d] + force * STEP) * STEP;
            }
        }

        // What it's bent by, evened out along it.
        for (let i = free; i < end - 1; i++) {
            for (let k = 3 * i; k < 3 * i + 3; k++) {
                const a = p[k - 3] - this.hanging[k - 3];
                const b = p[k] - this.hanging[k];
                const c = p[k + 3] - this.hanging[k + 3];
                p[k] = p[k] + STIFFNESS * (0.5 * (a + c) - b);
            }
        }

        // As long as it was. Both ends of a span give way, the one nearer the root less, up and down the line in turn: were
        // only the far end to, a lock whose root moves away would be reeled in along its own curve, and thrown up over the head.
        for (let pass = 0; pass < SHARED_PASSES; pass++) {
            for (let n = free; n < end; n++) {
                const i = pass % 2 == 1 ? end - 1 + free - n : n;
                const k = 3 * i;
                const x = p[k] - p[k - 3];
                const y = p[k + 1] - p[k - 2];
                const z = p[k + 2] - p[k - 1];
                const length = Math.sqrt(x * x + y * y + z * z);
                if (length > 1.0e-7) {
                    const far = give(i - first);
                    const near = give(i - 1 - first);
                    const scale = (1.0 - this.spans[i] / length) / (far + near);
                    p[k - 3] = p[k - 3] + near * scale * x;
                    p[k - 2] = p[k - 2] + near * scale * y;
                    p[k - 1] = p[k - 1] + near * scale * z;
                    p[k] = p[k] - far * scale * x;
                    p[k + 1] = p[k + 1] - far * scale * y;
                    p[k + 2] = p[k + 2] - far * scale * z;
                }
            }
        }
        // And from the root to the tip for what's left.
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
            this.leaveBody(k, this.headGaps[i], this.bodyGaps[i]);
            const under = this.floor - this.height[0] * p[k] - this.height[1] * p[k + 1] - this.height[2] * p[k + 2] - this.height[3];
            if (under > 0.0) {
                p[k] = p[k] + under * this.rise[0];
                p[k + 1] = p[k + 1] + under * this.rise[1];
                p[k + 2] = p[k + 2] + under * this.rise[2];
            }
        }

        for (let k = 3 * free; k < 3 * end; k += 3) {
            const x = (p[k] - this.earlier[k]) / STEP;
            const y = (p[k + 1] - this.earlier[k + 1]) / STEP;
            const z = (p[k + 2] - this.earlier[k + 2]) / STEP;
            const speed = Math.sqrt(x * x + y * y + z * z);
            const scale = speed > FASTEST ? FASTEST / speed : 1.0;
            this.speeds[k] = x * scale;
            this.speeds[k + 1] = y * scale;
            this.speeds[k + 2] = z * scale;
        }
    }

    // Moves a point out of the head and the body.
    private leaveBody(k: int, headGap: number, bodyGap: number) {
        const p = this.places;
        const x: number = p[k];
        const up = p[k + 1] - SCALP_Y;
        const ahead = p[k + 2] - SCALP_Z;
        const offHead = this.offScalp(x, up, ahead);
        if (offHead < headGap) {
            const scale = 1.0 + push(headGap - offHead) / Math.sqrt(x * x + up * up + ahead * ahead);
            p[k] = x * scale;
            p[k + 1] = SCALP_Y + up * scale;
            p[k + 2] = SCALP_Z + ahead * scale;
            return;
        }
        const y: number = p[k + 1];
        const z: number = p[k + 2];
        const a = along(this.toChest, 0, x, y, z);
        const b = along(this.toChest, 1, x, y, z);
        const c = along(this.toChest, 2, x, y, z);
        const off = this.offTorso(a, b, c);
        if (off < bodyGap) {
            const u = a - this.torsoX;
            const v = c - this.torsoZ;
            const out = push(bodyGap - off);
            const scale = 1.0 + (out < MOST_OUT ? out : MOST_OUT) / (Math.sqrt(u * u + v * v) + 1.0e-6);
            for (let d = 0; d < 3; d++) {
                p[k + d] = along(this.fromChest, d, this.torsoX + u * scale, b, this.torsoZ + v * scale);
            }
        }
    }
}
