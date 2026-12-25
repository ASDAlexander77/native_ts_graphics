// A standing character's idle motion, for skeletons with Mixamo's or Unreal's bone names, which Humanoit's exports
// have: the arms come down from the pose the file has them in, the weight goes from one leg to the other over feet that
// stay where they are, the chest breathes and the head looks around a little. The editor's own idle clip isn't part of
// the exports, nor is it under Humanoit's license: this isn't it.
//
// The character stands along y and looks along z.
//
// Imported with `import { IdleMotion } from "./idle_motion";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import {
    aim, back, lengthOf, minus, placeOf, rotate, rotationOf, setRotation, TRANSFORM_FLOATS, turn, turnBy
} from "./skeleton_math";
import { Routine, stance } from "./idle_routines";

// Seconds of a breath.
const BREATH_SECONDS = 4.2;
// How far the hips go to a side, and down with it, in shares of a leg's length.
const SHIFT = 0.021;
const DROP = 0.003;
// In a routine: how far the hips go, in shares of the way between the ankles, how they tilt, and the spine back (Humanoit's
// src/dynamics/engine.js); and how much of a leg's length they may use, for the knees to stay a little bent.
const ROUTINE_SHIFT = 0.32;
const ROUTINE_ROLL = 0.065;
const ROUTINE_COUNTER = 0.027;
const LEG_REACH = 0.9988;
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

    // Moves a pose: the nodes' transforms and their parents. The arms come down to hang, unless posed: then they, and the
    // way the knees point, are as the pose has them. In a routine the weight goes where that has it. Seated, the hips stay
    // where they are.
    apply(pose: f32[], parents: int[], seconds: number, posed: boolean, seated: boolean, routine: int) {
        const hips = this.bones[Bone.Hips];
        // Where the feet are, and stay.
        const feet: number[][] = [];
        const soles: number[][] = [];
        const knees: number[][] = [];
        for (let side = 0; side < 2; side++) {
            const foot = this.bones[Bone.LeftSide + side * 7 + Limb.Foot];
            feet.push(placeOf(pose, parents, foot));
            soles.push(rotationOf(pose, parents, foot));
            knees.push(posed ? this.kneeWay(pose, parents, side) : [0.0, 0.0, 1.0]);
        }
        const leg = placeOf(pose, parents, hips)[1] - feet[0][1];

        // On one leg, then on the other, with time on each.
        const swing = 1.35 * wander(seconds, 11.0, 0.9);
        const inRoutine = routine != Routine.None && !seated;
        const onLeft = inRoutine ? stance(routine, seconds) : 0.0;
        const shift = seated ? 0.0 : inRoutine ? onLeft : swing / Math.sqrt(1.0 + swing * swing);
        const breath = Math.sin(2.0 * Math.PI * seconds / BREATH_SECONDS);
        const roll = (inRoutine ? ROUTINE_ROLL : 0.028) * shift;
        const yaw = (seated ? 0.0 : 0.022) * wander(seconds, 13.7, 2.1);
        const across = inRoutine ? ROUTINE_SHIFT * (feet[0][0] - feet[1][0]) * shift : SHIFT * leg * shift;
        if (!seated) {
            this.move(pose, parents, hips, [across, -DROP * leg * (0.6 + 0.4 * shift * shift), 0.004 * leg * wander(seconds, 8.3, 0.4)]);
            turn(pose, parents, hips, turnBy(0.006 * wander(seconds, 9.1, 1.7), yaw, roll));
        }

        if (inRoutine) {
            this.lowerHips(pose, parents, hips, feet);
        }

        // The spine takes the hips' tilt back, and breathes.
        const lean = inRoutine ? 0.0 : roll;
        turn(pose, parents, this.bones[Bone.Spine], turnBy(0.0, 0.0, inRoutine ? -ROUTINE_COUNTER * shift : -0.6 * roll));
        turn(pose, parents, this.bones[Bone.Spine + 1], turnBy(0.004 * breath, -0.4 * yaw, -0.6 * lean));
        turn(pose, parents, this.bones[Bone.Chest], turnBy(-0.014 * breath, -0.4 * yaw, -0.2 * lean));
        turn(pose, parents, this.bones[Bone.Neck], turnBy(0.007 * breath, 0.03 * wander(seconds, 7.9, 3.3), 0.012 * wander(seconds, 10.3, 5.2)));
        turn(pose, parents, this.bones[Bone.Head], turnBy(0.005 * breath + 0.02 * wander(seconds, 9.7, 0.2),
            0.055 * wander(seconds, 7.9, 3.1), 0.022 * wander(seconds, 10.3, 5.0) + 0.25 * lean));

        for (let side = 0; side < 2; side++) {
            const first = Bone.LeftSide + side * 7;
            const out = side == 0 ? 1.0 : -1.0;
            turn(pose, parents, this.bones[first + Limb.Shoulder], turnBy(0.0, 0.0, out * (0.01 * breath - (posed ? 0.0 : 0.05))));
            if (!posed) {
                const upper = this.bones[first + Limb.UpperArm];
                const fore = this.bones[first + Limb.Forearm];
                const hand = this.bones[first + Limb.Hand];
                const drift = 0.014 * wander(seconds, 6.7, 1.0 + 2.0 * side);
                aim(pose, parents, upper, fore, [out * (UPPER_ARM_OUT + 0.008 * breath) - 0.3 * roll, -1.0, UPPER_ARM_AHEAD + drift]);
                aim(pose, parents, fore, hand, [out * FOREARM_OUT - 0.2 * roll, -1.0, FOREARM_AHEAD + 2.0 * drift]);
            }

            const thigh = this.bones[first + Limb.Thigh];
            const calf = this.bones[first + Limb.Calf];
            const foot = this.bones[first + Limb.Foot];
            this.plant(pose, parents, thigh, calf, foot, feet[side], knees[side]);
            setRotation(pose, parents, foot, soles[side]);
        }
    }

    // Lowers the hips as far as both legs need to reach the feet.
    private lowerHips(pose: f32[], parents: int[], hips: int, feet: number[][]) {
        let down = 0.0;
        for (let side = 0; side < 2; side++) {
            const first = Bone.LeftSide + side * 7;
            const hip = placeOf(pose, parents, this.bones[first + Limb.Thigh]);
            const knee = placeOf(pose, parents, this.bones[first + Limb.Calf]);
            const ankle = placeOf(pose, parents, this.bones[first + Limb.Foot]);
            const reach = LEG_REACH * (lengthOf(minus(knee, hip)) + lengthOf(minus(ankle, knee)));
            const x = hip[0] - feet[side][0];
            const z = hip[2] - feet[side][2];
            const square = reach * reach - x * x - z * z;
            const over = hip[1] - feet[side][1] - (square > 0.0 ? Math.sqrt(square) : 0.0);
            down = over > down ? over : down;
        }
        this.move(pose, parents, hips, [0.0, -down, 0.0]);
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

    // Which way a leg's knee is off the line from the hip to the foot; ahead, if it's hardly bent.
    private kneeWay(pose: f32[], parents: int[], side: int): number[] {
        const first = Bone.LeftSide + side * 7;
        const hip = placeOf(pose, parents, this.bones[first + Limb.Thigh]);
        const upper = minus(placeOf(pose, parents, this.bones[first + Limb.Calf]), hip);
        const whole = minus(placeOf(pose, parents, this.bones[first + Limb.Foot]), hip);
        const size = lengthOf(whole);
        const share = (upper[0] * whole[0] + upper[1] * whole[1] + upper[2] * whole[2]) / (size * size);
        return [upper[0] - share * whole[0], upper[1] - share * whole[1], upper[2] - share * whole[2] + 0.02 * size];
    }

    // Bends a leg at the knee, the way knee, for its foot to get to a place.
    private plant(pose: f32[], parents: int[], thigh: int, calf: int, foot: int, place: number[], knee: number[]) {
        const hip = placeOf(pose, parents, thigh);
        const middle = placeOf(pose, parents, calf);
        const upper = lengthOf(minus(middle, hip));
        const lower = lengthOf(minus(placeOf(pose, parents, foot), middle));
        const way = minus(place, hip);
        const whole = lengthOf(way);
        const longest = 0.99999 * (upper + lower);
        const reach = whole < longest ? whole : longest;
        const along = (reach * reach + upper * upper - lower * lower) / (2.0 * reach);
        const square = upper * upper - along * along;
        const bend = square > 0.0 ? Math.sqrt(square) : 0.0;
        // The knee's way, square to the one to the foot.
        const d = [way[0] / whole, way[1] / whole, way[2] / whole];
        const share = d[0] * knee[0] + d[1] * knee[1] + d[2] * knee[2];
        const ahead = [knee[0] - share * d[0], knee[1] - share * d[1], knee[2] - share * d[2]];
        const size = lengthOf(ahead);
        const direction: number[] = [];
        for (let i = 0; i < 3; i++) {
            direction.push(along * d[i] + bend * ahead[i] / size);
        }
        aim(pose, parents, thigh, calf, direction);
        aim(pose, parents, calf, foot, minus(place, placeOf(pose, parents, calf)));
    }
}
