// A standing character's idle motion, for skeletons with Mixamo's or Unreal's bone names, which Humanoit's exports
// have: the arms come down from the pose the file has them in, the weight goes from one leg to the other over feet that
// stay where they are, the chest breathes and the head looks around a little. The editor's own idle clip isn't part of
// the exports, nor is it under Humanoit's license: this isn't it.
//
// The character stands along y and looks along z.
//
// Imported with `import { IdleMotion } from "./idle_motion";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

// Floats of a node's transform: translation, rotation (x, y, z, w), scale (CharacterRig's).
const TRANSFORM_FLOATS = 10;

// Seconds of a breath.
const BREATH_SECONDS = 4.2;
// How far the hips go to a side, and down with it, in shares of a leg's length.
const SHIFT = 0.021;
const DROP = 0.003;
// How far from straight down the upper arms and the forearms hang: to the side, and ahead.
const UPPER_ARM_OUT = 0.24;
const UPPER_ARM_AHEAD = -0.03;
const FOREARM_OUT = 0.15;
const FOREARM_AHEAD = 0.2;

// The bones: the spine's from below, then a side's.
const enum Bone {
    Hips = 0,
    Spine = 1,
    Chest = 4,
    Neck = 5,
    Head = 6,
    LeftSide = 7,
    RightSide = 14
}
// A side's, after its first.
const enum Limb {
    Shoulder = 0,
    UpperArm = 1,
    Forearm = 2,
    Hand = 3,
    Thigh = 4,
    Calf = 5,
    Foot = 6
}
const BONES = 21;

const MIXAMO_NAMES = "Hips|Spine|Spine1||Spine2|Neck|Head"
    + "|LeftShoulder|LeftArm|LeftForeArm|LeftHand|LeftUpLeg|LeftLeg|LeftFoot"
    + "|RightShoulder|RightArm|RightForeArm|RightHand|RightUpLeg|RightLeg|RightFoot";
const UNREAL_NAMES = "pelvis|spine_01|spine_02|spine_03|spine_04|neck_01|head"
    + "|clavicle_l|upperarm_l|lowerarm_l|hand_l|thigh_l|calf_l|foot_l"
    + "|clavicle_r|upperarm_r|lowerarm_r|hand_r|thigh_r|calf_r|foot_r";

// From -1 to 1, never the same again soon: slow waves of periods that don't share one.
function wander(seconds: number, period: number, phase: number): number {
    const t = 2.0 * Math.PI * seconds / period;
    return 0.55 * Math.sin(t + phase) + 0.3 * Math.sin(1.618 * t + 2.3 * phase) + 0.15 * Math.sin(2.732 * t + 4.1 * phase);
}

// a after b, of rotations (x, y, z, w).
function after(a: number[], b: number[]): number[] {
    return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
}

function back(q: number[]): number[] {
    return [-q[0], -q[1], -q[2], q[3]];
}

function rotate(q: number[], v: number[]): number[] {
    const x = 2.0 * (q[1] * v[2] - q[2] * v[1]);
    const y = 2.0 * (q[2] * v[0] - q[0] * v[2]);
    const z = 2.0 * (q[0] * v[1] - q[1] * v[0]);
    return [v[0] + q[3] * x + q[1] * z - q[2] * y, v[1] + q[3] * y + q[2] * x - q[0] * z, v[2] + q[3] * z + q[0] * y - q[1] * x];
}

function lengthOf(v: number[]): number {
    return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
}

function minus(a: number[], b: number[]): number[] {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

// The rotation about x, y and z by small angles.
function turnBy(x: number, y: number, z: number): number[] {
    const angle = Math.sqrt(x * x + y * y + z * z);
    const s = angle > 1.0e-9 ? Math.sin(0.5 * angle) / angle : 0.5;
    return [s * x, s * y, s * z, Math.cos(0.5 * angle)];
}

// The shortest one that takes a direction to another.
function turnTo(from: number[], to: number[]): number[] {
    const scale = 1.0 / (lengthOf(from) * lengthOf(to) + 1.0e-12);
    const x = scale * (from[1] * to[2] - from[2] * to[1]);
    const y = scale * (from[2] * to[0] - from[0] * to[2]);
    const z = scale * (from[0] * to[1] - from[1] * to[0]);
    const w = 1.0 + scale * (from[0] * to[0] + from[1] * to[1] + from[2] * to[2]);
    const length = Math.sqrt(x * x + y * y + z * z + w * w) + 1.0e-12;
    return [x / length, y / length, z / length, w / length];
}

// The rotation of a node (-1: none) to the character's space.
function rotationOf(pose: f32[], parents: int[], node: int): number[] {
    let q: number[] = [0.0, 0.0, 0.0, 1.0];
    let n = node;
    while (n >= 0) {
        const at = n * TRANSFORM_FLOATS + 3;
        q = after([pose[at], pose[at + 1], pose[at + 2], pose[at + 3]], q);
        n = parents[n];
    }
    return q;
}

function placeOf(pose: f32[], parents: int[], node: int): number[] {
    const own = node * TRANSFORM_FLOATS;
    let p: number[] = [pose[own], pose[own + 1], pose[own + 2]];
    let n = parents[node];
    while (n >= 0) {
        const at = n * TRANSFORM_FLOATS;
        p = rotate([pose[at + 3], pose[at + 4], pose[at + 5], pose[at + 6]],
            [p[0] * pose[at + 7], p[1] * pose[at + 8], p[2] * pose[at + 9]]);
        p = [p[0] + pose[at], p[1] + pose[at + 1], p[2] + pose[at + 2]];
        n = parents[n];
    }
    return p;
}

// Gives a node a rotation to the character's space.
function setRotation(pose: f32[], parents: int[], node: int, rotation: number[]) {
    const q = after(back(rotationOf(pose, parents, parents[node])), rotation);
    const length = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    for (let i = 0; i < 4; i++) {
        pose[node * TRANSFORM_FLOATS + 3 + i] = q[i] / length;
    }
}

// Turns a node, and what hangs on it, about the character's axes.
function turn(pose: f32[], parents: int[], node: int, by: number[]) {
    if (node >= 0) {
        setRotation(pose, parents, node, after(by, rotationOf(pose, parents, node)));
    }
}

// Points a bone, from its node to the next one's, in a direction.
function aim(pose: f32[], parents: int[], node: int, next: int, direction: number[]) {
    turn(pose, parents, node, turnTo(minus(placeOf(pose, parents, next), placeOf(pose, parents, node)), direction));
}

@final
export class IdleMotion {
    // Whether the skeleton has the bones.
    ready = true;
    private bones: int[] = [];

    constructor() {
        for (let i = 0; i < BONES; i++) {
            this.bones.push(-1);
        }
    }

    // A node of the skeleton, by its name.
    addNode(node: int, name: string) {
        const mixamo = MIXAMO_NAMES.split("|");
        const unreal = UNREAL_NAMES.split("|");
        for (let i = 0; i < BONES; i++) {
            if (name == unreal[i] || (mixamo[i] != "" && (name == `mixamorig${mixamo[i]}` || name == `mixamorig:${mixamo[i]}`))) {
                this.bones[i] = node;
            }
        }
    }

    // After the last node.
    finish() {
        for (let i = 0; i < BONES; i++) {
            // Not every skeleton has as many in its spine, nor needs them.
            if (this.bones[i] < 0 && (i == Bone.Hips || i == Bone.Chest || i == Bone.Head || i >= Bone.LeftSide)) {
                this.ready = false;
            }
        }
    }

    chest(): int {
        return this.bones[Bone.Chest];
    }

    // Moves a pose: the nodes' transforms and their parents.
    apply(pose: f32[], parents: int[], seconds: number) {
        const hips = this.bones[Bone.Hips];
        // Where the feet are, and stay.
        const feet: number[][] = [];
        const soles: number[][] = [];
        for (let side = 0; side < 2; side++) {
            const foot = this.bones[Bone.LeftSide + side * 7 + Limb.Foot];
            feet.push(placeOf(pose, parents, foot));
            soles.push(rotationOf(pose, parents, foot));
        }
        const leg = placeOf(pose, parents, hips)[1] - feet[0][1];

        // On one leg, then on the other, with time on each.
        const swing = 1.35 * wander(seconds, 11.0, 0.9);
        const shift = swing / Math.sqrt(1.0 + swing * swing);
        const breath = Math.sin(2.0 * Math.PI * seconds / BREATH_SECONDS);
        const roll = 0.028 * shift;
        const yaw = 0.022 * wander(seconds, 13.7, 2.1);
        this.move(pose, parents, hips, [SHIFT * leg * shift, -DROP * leg * (0.6 + 0.4 * shift * shift), 0.004 * leg * wander(seconds, 8.3, 0.4)]);
        turn(pose, parents, hips, turnBy(0.006 * wander(seconds, 9.1, 1.7), yaw, roll));

        // The spine takes the hips' tilt back, and breathes.
        turn(pose, parents, this.bones[Bone.Spine], turnBy(0.0, 0.0, -0.6 * roll));
        turn(pose, parents, this.bones[Bone.Spine + 1], turnBy(0.004 * breath, -0.4 * yaw, -0.6 * roll));
        turn(pose, parents, this.bones[Bone.Chest], turnBy(-0.014 * breath, -0.4 * yaw, -0.2 * roll));
        turn(pose, parents, this.bones[Bone.Neck], turnBy(0.007 * breath, 0.03 * wander(seconds, 7.9, 3.3), 0.012 * wander(seconds, 10.3, 5.2)));
        turn(pose, parents, this.bones[Bone.Head], turnBy(0.005 * breath + 0.02 * wander(seconds, 9.7, 0.2),
            0.055 * wander(seconds, 7.9, 3.1), 0.022 * wander(seconds, 10.3, 5.0) + 0.25 * roll));

        for (let side = 0; side < 2; side++) {
            const first = Bone.LeftSide + side * 7;
            const out = side == 0 ? 1.0 : -1.0;
            turn(pose, parents, this.bones[first + Limb.Shoulder], turnBy(0.0, 0.0, out * (0.01 * breath - 0.05)));
            const upper = this.bones[first + Limb.UpperArm];
            const fore = this.bones[first + Limb.Forearm];
            const hand = this.bones[first + Limb.Hand];
            const drift = 0.014 * wander(seconds, 6.7, 1.0 + 2.0 * side);
            aim(pose, parents, upper, fore, [out * (UPPER_ARM_OUT + 0.008 * breath) - 0.3 * roll, -1.0, UPPER_ARM_AHEAD + drift]);
            aim(pose, parents, fore, hand, [out * FOREARM_OUT - 0.2 * roll, -1.0, FOREARM_AHEAD + 2.0 * drift]);

            const thigh = this.bones[first + Limb.Thigh];
            const calf = this.bones[first + Limb.Calf];
            const foot = this.bones[first + Limb.Foot];
            this.plant(pose, parents, thigh, calf, foot, feet[side]);
            setRotation(pose, parents, foot, soles[side]);
        }
    }

    // Moves a node along the character's axes.
    private move(pose: f32[], parents: int[], node: int, by: number[]) {
        const parent = parents[node];
        const way = rotate(back(rotationOf(pose, parents, parent)), by);
        let scale = 1.0;
        let n = parent;
        while (n >= 0) {
            scale *= pose[n * TRANSFORM_FLOATS + 7];
            n = parents[n];
        }
        for (let i = 0; i < 3; i++) {
            pose[node * TRANSFORM_FLOATS + i] = pose[node * TRANSFORM_FLOATS + i] + way[i] / scale;
        }
    }

    // Bends a leg at the knee, forward, for its foot to get to a place.
    private plant(pose: f32[], parents: int[], thigh: int, calf: int, foot: int, place: number[]) {
        const hip = placeOf(pose, parents, thigh);
        const knee = placeOf(pose, parents, calf);
        const upper = lengthOf(minus(knee, hip));
        const lower = lengthOf(minus(placeOf(pose, parents, foot), knee));
        const way = minus(place, hip);
        const whole = lengthOf(way);
        const longest = 0.99999 * (upper + lower);
        const reach = whole < longest ? whole : longest;
        const along = (reach * reach + upper * upper - lower * lower) / (2.0 * reach);
        const square = upper * upper - along * along;
        const bend = square > 0.0 ? Math.sqrt(square) : 0.0;
        // Ahead, square to the way to the foot.
        const d = [way[0] / whole, way[1] / whole, way[2] / whole];
        const ahead = [-d[2] * d[0], -d[2] * d[1], 1.0 - d[2] * d[2]];
        const size = lengthOf(ahead);
        const direction: number[] = [];
        for (let i = 0; i < 3; i++) {
            direction.push(along * d[i] + bend * ahead[i] / size);
        }
        aim(pose, parents, thigh, calf, direction);
        aim(pose, parents, calf, foot, minus(place, placeOf(pose, parents, calf)));
    }
}
