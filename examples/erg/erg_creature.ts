/// <reference path="../../core/nri/nri_interop.d.ts" />
// Where each part of erg's creature is (erg_shapes.ts has their meshes): rings of armour along the path ridden, under the
// front ones the hide, a shield for a head, and paddles that row by the way made. At rest nothing of it moves.

import { NriCommandBuffer } from "../../core/nri";
import { BODY_WIDTH, DECK_BEHIND, Ride, SegmentPose, widthAt } from "./erg_ride";
import { PLATE_LENGTH, PLATE_PITCH, SHAPES, Shape, Shapes } from "./erg_shapes";

/**
 * A part's floats: 3 rows of 4 from its mesh's place to one relative to the camera, then how far behind the front it is, its
 * seed (0 to 1), its side (1: the right one, -1: the left one, 0) and 0.
 */
export const PART_FLOATS: int = 16;
export const MAX_PARTS: int = 480;
/** A draw's constants: the shape, its first vertex and its first part, and 1 to show the hide, 2 all of it (erg_ground.hlsli's g_draw). */
export const DRAW_FLOATS: int = 4;

// The rings: the shield's two pieces, the saddle, then a ring every PLATE_PITCH metres, and the end of the tail.
const NOSE_BACK = 3.6;
const BROW_BACK = 6.1;
const PLATE_RINGS: int = 76;
const NOSE: int = 0;
const BROW: int = 1;
const SADDLE: int = 2;
const FIRST: int = 3;
const TAIL: int = FIRST + PLATE_RINGS;
const RINGS: int = TAIL + 1;
const TAIL_BACK = 396.0;
// (a ring about 40 m behind the front)
const NEAR_RING: int = FIRST + 5;

// The body narrows with its height where the tail does.
const TAIL_FROM = 200.0;
const SAND_DOWN = 4.0;

// The plates' lift, and the way ridden and along the body after which it repeats, metres.
const LIFT = 0.15;
const LIFT_RIDDEN = 12.0;
const LIFT_ALONG = 40.0;
// The paddles: which rings have a pair, how far they swing (radians), and after which way.
const PADDLES_EVERY: int = 2;
const PADDLES_FROM = 25.0;
const PADDLES_TO = 345.0;
const ROW = 0.3;
const DIP = 0.2;
const ROW_RIDDEN = 30.0;
const ROW_ALONG = 60.0;

function seedOf(i: int, k: int): number {
    const v = Math.sin(i * 91.7 + k * 47.3 + 5.1) * 43758.5453;
    return v - Math.floor(v);
}

/** How far behind the front ring `i`'s middle is. */
function ringBack(i: int): number {
    return i == NOSE ? NOSE_BACK : i == BROW ? BROW_BACK : i == TAIL ? TAIL_BACK : DECK_BEHIND + PLATE_PITCH * (i - SADDLE);
}

@final
export class ErgCreature {
    /** The parts by shape: the first of each, and how many. */
    readonly first: int[] = [];
    readonly count: int[] = [];
    parts: int = 0;
    readonly data: f32[] = [];

    private readonly shapes: Shapes;
    // each part's ring, seed and side
    private readonly ring: int[] = [];
    private readonly seed: number[] = [];
    private readonly side: number[] = [];
    // each ring's place, its axes (to the right, up, ahead), from the camera, and its width by the widest
    private readonly place: number[] = [];
    private readonly narrow: number[] = [];
    private readonly pose: SegmentPose = new SegmentPose();

    constructor(shapes: Shapes) {
        this.shapes = shapes;
        for (let i = 0; i < RINGS; i++) {
            for (let k = 0; k < 12; k++) {
                this.place.push(0.0);
            }
            // (the shield is as wide as it is made)
            this.narrow.push(i <= BROW ? 1.0 : widthAt(ringBack(i)) / BODY_WIDTH);
        }
        for (let k = 0; k < SHAPES; k++) {
            this.first.push(this.parts);
            for (let i = 0; i < RINGS; i++) {
                this.addParts(k, i);
            }
            this.count.push(this.parts - this.first[k]);
        }
        for (let i = 0; i < this.parts * PART_FLOATS; i++) {
            this.data.push(0.0);
        }
    }

    // The parts of shape `k` in ring `i`.
    private addParts(k: int, i: int) {
        const plate = i >= FIRST && i < TAIL;
        const kind: int = Math.floor(3.0 * seedOf(i, 1));
        const other = seedOf(i, 2) > 0.5;
        const back = ringBack(i);
        const paddles = plate && (i - FIRST) % PADDLES_EVERY == 0 && back > PADDLES_FROM && back < PADDLES_TO;
        let has = false;
        let side = 0.0;
        if (k <= Shape.PlateC) {
            has = plate && k == kind;
        } else if (k == Shape.SideRight || k == Shape.SideRightB) {
            has = (plate || i == SADDLE) && (k == Shape.SideRightB) == other;
            side = 1.0;
        } else if (k == Shape.SideLeft || k == Shape.SideLeftB) {
            has = (plate || i == SADDLE) && (k == Shape.SideLeft) == other;
            side = -1.0;
        } else if (k == Shape.Saddle) {
            has = i == SADDLE;
        } else if (k == Shape.Nose) {
            has = i == NOSE;
        } else if (k == Shape.Brow) {
            has = i == BROW;
        } else if (k == Shape.Hide) {
            has = plate || i == SADDLE;
        } else if (k == Shape.Tail) {
            has = i == TAIL;
        } else if (k == Shape.PaddleRight || k == Shape.PaddleLeft) {
            has = paddles;
            side = k == Shape.PaddleRight ? 1.0 : -1.0;
        } else if (k == Shape.Eye) {
            has = i == BROW;
            side = 1.0;
            if (has) {
                this.add(i, k, -1.0);
            }
        }
        if (has) {
            this.add(i, k, side);
        }
    }

    private add(ring: int, k: int, side: number) {
        if (this.parts >= MAX_PARTS) {
            throw new Error("The creature has too many parts");
        }
        this.ring.push(ring);
        this.seed.push(seedOf(ring, 10 + k));
        this.side.push(side);
        this.parts++;
    }

    /** The parts of the ride as it is shown now, relative to the camera at (x, y, z). */
    fill(ride: Ride, x: number, y: number, z: number) {
        const pose = this.pose;
        const p = this.place;
        for (let i = 0; i < RINGS; i++) {
            ride.poseAt(ringBack(i), pose);
            const sh = Math.sin(pose.heading), ch = Math.cos(pose.heading);
            const sp = Math.sin(pose.pitch), cp = Math.cos(pose.pitch);
            const sr = Math.sin(pose.roll), cr = Math.cos(pose.roll);
            // ahead; level to the right; up at right angles to both; then the last two rolled
            const ux = -sp * sh, uz = sp * ch;
            const at = 12 * i;
            p[at] = pose.x - x;
            p[at + 1] = pose.y - y;
            p[at + 2] = pose.z - z;
            p[at + 3] = ch * cr - ux * sr;
            p[at + 4] = -cp * sr;
            p[at + 5] = sh * cr - uz * sr;
            p[at + 6] = ux * cr + ch * sr;
            p[at + 7] = cp * cr;
            p[at + 8] = uz * cr + sh * sr;
            p[at + 9] = sh * cp;
            p[at + 10] = sp;
            p[at + 11] = -ch * cp;
        }
        const ridden = ride.ridden;
        for (let k = 0; k < SHAPES; k++) {
            for (let i = 0; i < this.count[k]; i++) {
                this.put(this.first[k] + i, k, ridden);
            }
        }
    }

    private put(part: int, k: int, ridden: number) {
        const ring = this.ring[part];
        const side = this.side[part];
        const back = ringBack(ring);
        const narrow = this.narrow[ring];
        // its size, its middle, and how it is turned out of the ring's axes: swung ahead, tipped down
        let wide = narrow;
        let high = back > TAIL_FROM ? narrow : 1.0;
        let long = 1.0;
        let right = 0.0;
        // (as deep in the sand)
        let up = SAND_DOWN * (high - 1.0);
        let ahead = 0.0;
        let swing = 0.0;
        let tip = 0.0;
        if (k <= Shape.SideLeftB && ring != SADDLE) {
            const phase = 2.0 * Math.PI * (ridden / LIFT_RIDDEN - back / LIFT_ALONG);
            const near = Math.min(1.0, Math.max(0.0, (Math.abs(back - DECK_BEHIND) - 6.0) / 10.0));
            up += LIFT * high * near * (0.5 + 0.5 * Math.sin(phase));
        } else if (k == Shape.PaddleRight || k == Shape.PaddleLeft) {
            const phase = 2.0 * Math.PI * (ridden / ROW_RIDDEN - back / ROW_ALONG) + (side > 0.0 ? 0.0 : Math.PI);
            swing = side * ROW * Math.sin(phase);
            tip = side * DIP * Math.cos(phase);
            right = side * (0.5 * BODY_WIDTH - 0.6);
            up = -3.7;
        } else if (k == Shape.Eye) {
            wide = 0.4;
            high = 0.4;
            long = 0.4;
            right = side * this.shapes.eye[0];
            up = this.shapes.eye[1];
            ahead = this.shapes.eye[2];
        } else if (k == Shape.Tail) {
            wide = 1.9;
            high = 0.8;
            long = 4.5;
            up = -SAND_DOWN;
        }
        const cs = Math.cos(swing), ss = Math.sin(swing);
        const ct = Math.cos(tip), st = Math.sin(tip);
        const p = this.place;
        const d = this.data;
        const at = part * PART_FLOATS;
        for (let r = 0; r < 3; r++) {
            const x = p[12 * ring + 3 + r];
            const y = p[12 * ring + 6 + r];
            const z = p[12 * ring + 9 + r];
            const out = cs * x + ss * z;
            d[at + 4 * r] = <f32>(wide * (ct * out + st * y));
            d[at + 4 * r + 1] = <f32>(high * (ct * y - st * out));
            d[at + 4 * r + 2] = <f32>(long * (cs * z - ss * x));
            d[at + 4 * r + 3] = <f32>(p[12 * ring + r] + right * x + up * y + ahead * z);
        }
        d[at + 12] = <f32>back;
        d[at + 13] = <f32>this.seed[part];
        d[at + 14] = <f32>side;
    }

    /** The middle of all that the body reaches, relative to fill()'s camera. */
    middle(): number[] {
        const middle: number[] = [0.0, 0.0, 0.0];
        for (let k = 0; k < 3; k++) {
            let least = 1e9;
            let most = -1e9;
            for (let i = 0; i < RINGS; i++) {
                least = Math.min(least, this.place[12 * i + k]);
                most = Math.max(most, this.place[12 * i + k]);
            }
            middle[k] = 0.5 * (least + most);
        }
        return middle;
    }

    /** A place in the middle of its front 90 m. */
    nearMiddle(): number[] {
        const at = 12 * NEAR_RING;
        return [this.place[at], this.place[at + 1], this.place[at + 2]];
    }

    /** A draw for each shape, `constants` (DRAW_FLOATS) for each; `loud`: the hide (1) or everything (2) in magenta. */
    draw(commandBuffer: NriCommandBuffer, constants: f32[], loud: number) {
        for (let k = 0; k < SHAPES; k++) {
            constants[0] = k;
            constants[1] = this.shapes.first[k];
            constants[2] = this.first[k];
            constants[3] = <f32>loud;
            commandBuffer.setRootConstants(0, Ref(constants[0]), 4 * DRAW_FLOATS);
            commandBuffer.draw(this.shapes.count[k], this.count[k], 0, 0);
        }
    }
}
