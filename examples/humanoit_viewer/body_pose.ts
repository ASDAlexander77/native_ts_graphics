// Humanoit's poses, for the skeletons it exports: how each joint turns from the pose the file has it in, about its own axes
// (along the limb, sideways, and the bend), and legs that stand on the floor. After Humanoit (github.com/azakhary/humanoit,
// src/posing/poses.js and legs.js):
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
// Unlike there, the soles aren't measured: they are taken to be flat, from behind the ankle to the ball of the foot. The poses
// that are files of their own there, and the one that needs a seat, aren't here.

import {
    after, back, cross, fromAxes, fromDegrees, lengthOf, minus, normalized, placeOf, rotate, rotationOf, setRotation,
    TRANSFORM_FLOATS
} from "./skeleton_math";

export const enum PoseId {
    None = -1, // as the file has it
    T = 0,
    Relaxed = 1,
    Stride = 2,
    Squat = 3,
    Contrapposto = 4,
    Reach = 5
}
export const POSE_NAMES = ["T", "Relaxed", "Stride", "Squat", "Contrapposto", "Reach"];

// The joints: the spine's from below, then a side's.
const PELVIS = 0;
const SPINE = 1;
const NECK = 6;
const HEAD = 8;
const FIRST_SIDE = 9;
const SIDE_JOINTS = 20;
const CLAVICLE = 0;
const UPPER_ARM = 1;
const FOREARM = 2;
const HAND = 3;
const THIGH = 4;
const CALF = 5;
const FOOT = 6;
const BALL = 7;
// The little finger's three, then the next ones' up to the index finger's.
const FINGERS = 8;
const JOINTS = 49;

const SPINE_UNREAL = "pelvis|spine_01|spine_02|spine_03|spine_04|spine_05|neck_01|neck_02|head";
const SPINE_MIXAMO = "Hips|Spine||Spine1||Spine2|Neck||Head";
const SIDE_UNREAL = "clavicle|upperarm|lowerarm|hand|thigh|calf|foot|ball"
    + "|pinky_01|pinky_02|pinky_03|ring_01|ring_02|ring_03|middle_01|middle_02|middle_03|index_01|index_02|index_03";
const SIDE_MIXAMO = "Shoulder|Arm|ForeArm|Hand|UpLeg|Leg|Foot|ToeBase|HandPinky1|HandPinky2|HandPinky3"
    + "|HandRing1|HandRing2|HandRing3|HandMiddle1|HandMiddle2|HandMiddle3|HandIndex1|HandIndex2|HandIndex3";

// How far the heel is behind the ankle, in the ball's distance ahead of it.
const HEEL = 0.4;

// How a leg stands: where the ankle is from the hip (outwards and ahead, in the leg's lengths), the foot's pitch (the heel
// up), how far it's turned out, and how bent the knee is at most, in degrees.
@final
class Stance {
    constructor(public side: number, public ahead: number, public pitch: number, public out: number, public knee: number) { }
}

function mixed(a: number[], b: number[], share: number): number[] {
    return [a[0] + share * b[0], a[1] + share * b[1], a[2] + share * b[2]];
}

// The turn that takes a bone and the way it bends to others.
function boneTurn(bone: number[], bend: number[], newBone: number[], newBend: number[]): number[] {
    const z = normalized(cross(bone, bend));
    const newZ = normalized(cross(newBone, newBend));
    return after(fromAxes(newBone, cross(newZ, newBone), newZ), back(fromAxes(bone, cross(z, bone), z)));
}

@final
export class BodyPose {
    // Whether the skeleton has the joints, with the axes Humanoit gives them.
    ready = true;
    private nodes: int[] = [];
    // The pose's angles, in degrees: three a joint.
    private angles: number[] = [];

    constructor() {
        for (let i = 0; i < JOINTS; i++) {
            this.nodes.push(-1);
        }
        for (let i = 0; i < JOINTS * 3; i++) {
            this.angles.push(0.0);
        }
    }

    // A node of the skeleton, by its name.
    addNode(node: int, name: string) {
        const spine = SPINE_UNREAL.split("|");
        const spineMixamo = SPINE_MIXAMO.split("|");
        for (let i = 0; i < FIRST_SIDE; i++) {
            if (name == spine[i] || (spineMixamo[i] != "" && (name == `mixamorig${spineMixamo[i]}` || name == `mixamorig:${spineMixamo[i]}`))) {
                this.nodes[i] = node;
            }
        }
        const limbs = SIDE_UNREAL.split("|");
        const limbsMixamo = SIDE_MIXAMO.split("|");
        for (let i = 0; i < SIDE_JOINTS; i++) {
            for (let side = 0; side < 2; side++) {
                const mixamo = `${side == 0 ? "Left" : "Right"}${limbsMixamo[i]}`;
                if (name == `${limbs[i]}${side == 0 ? "_l" : "_r"}` || name == `mixamorig${mixamo}` || name == `mixamorig:${mixamo}`) {
                    this.nodes[FIRST_SIDE + side * SIDE_JOINTS + i] = node;
                }
            }
        }
    }

    // After the last node, with the skeleton as the file has it.
    finish(rest: f32[]) {
        for (let i = 0; i < JOINTS; i++) {
            // The spine and the neck have fewer joints in the exports, and other skeletons may have no fingers.
            const needed = i == PELVIS || i == SPINE || i == NECK || i == HEAD || (i >= FIRST_SIDE && (i - FIRST_SIDE) % SIDE_JOINTS < FINGERS);
            if (needed && this.nodes[i] < 0) {
                this.ready = false;
            }
        }
        if (!this.ready) {
            return;
        }
        for (let side = 0; side < 2; side++) {
            const first = FIRST_SIDE + side * SIDE_JOINTS;
            for (let i = FOREARM; i <= FOOT; i++) {
                if (i != THIGH) {
                    // From the joint above, along its x.
                    const at = this.nodes[first + i] * TRANSFORM_FLOATS;
                    const way: number[] = [rest[at], rest[at + 1], rest[at + 2]];
                    if (way[0] * way[0] < 0.95 * (way[0] * way[0] + way[1] * way[1] + way[2] * way[2])) {
                        this.ready = false;
                    }
                }
            }
        }
    }

    private bend(joint: int, x: number, y: number, z: number) {
        this.angles[joint * 3] = x;
        this.angles[joint * 3 + 1] = y;
        this.angles[joint * 3 + 2] = z;
    }

    private bendTorso(yaw: number, roll: number, pitch: number) {
        this.bend(SPINE, 0.0, 0.11 * roll, 0.25 * pitch);
        this.bend(SPINE + 1, 0.14 * yaw, 0.19 * roll, 0.36 * pitch);
        this.bend(SPINE + 2, 0.24 * yaw, 0.26 * roll, 0.2 * pitch);
        this.bend(SPINE + 3, 0.62 * yaw, 0.44 * roll, 0.19 * pitch);
    }

    // The fingers, by a share of a fist.
    private curl(first: int, share: number) {
        const bends: number[] = [12.0, 20.0, 4.0, 18.0, 25.0, 5.0, 15.0, 20.0, 4.0, 10.0, 15.0, 3.0];
        for (let i = 0; i < 12; i++) {
            this.bend(first + FINGERS + i, 0.0, 0.0, bends[i] * share);
        }
    }

    private setAngles(id: int) {
        for (let i = 0; i < JOINTS * 3; i++) {
            this.angles[i] = 0.0;
        }
        if (id == PoseId.Stride) {
            this.bend(PELVIS, 8.0, 0.0, -1.0);
            this.bendTorso(-16.0, 1.0, -4.0);
            this.bend(NECK, 3.0, 0.0, 2.0);
            this.bend(HEAD, 5.0, 0.0, 2.0);
        } else if (id == PoseId.Squat) {
            this.bend(PELVIS, 0.0, 0.0, -19.0);
            this.bendTorso(0.0, 0.0, -11.0);
            this.bend(NECK, 0.0, 0.0, 8.0);
            this.bend(NECK + 1, 0.0, 0.0, 6.0);
            this.bend(HEAD, 0.0, 0.0, 10.0);
        } else if (id == PoseId.Contrapposto) {
            this.bend(PELVIS, -6.0, -5.0, 0.0);
            this.bendTorso(15.0, 10.0, 1.0);
            this.bend(NECK, -2.0, -4.0, 0.0);
            this.bend(HEAD, -12.0, -4.0, -2.0);
        }
        for (let side = 0; side < 2; side++) {
            const first = FIRST_SIDE + side * SIDE_JOINTS;
            const isLeft = side == 0;
            if (id == PoseId.T) {
                this.bend(first + CLAVICLE, 0.0, -13.0, 0.0);
                this.bend(first + UPPER_ARM, 0.0, -39.7, 1.5);
                this.bend(first + FOREARM, 0.0, 0.0, 36.647);
                this.curl(first, -0.88);
            } else if (id == PoseId.Relaxed) {
                this.bend(first + CLAVICLE, 0.0, 1.6, -3.0);
                this.bend(first + UPPER_ARM, -6.0, 28.0, 11.0);
                this.bend(first + FOREARM, 0.0, 0.0, 23.0);
                this.bend(first + HAND, -7.0, 0.0, -4.0);
                this.curl(first, -0.38);
            } else if (id == PoseId.Reach) {
                this.bend(first + CLAVICLE, -3.0, -31.0, 0.0);
                this.bend(first + UPPER_ARM, -8.0, -87.0, -5.0);
                this.bend(first + FOREARM, 0.0, 0.0, 25.0);
                this.bend(first + HAND, -8.0, 0.0, -4.0);
                this.curl(first, -0.75);
            } else if (id == PoseId.Squat) {
                this.bend(first + CLAVICLE, 0.0, -8.0, -17.0);
                this.bend(first + UPPER_ARM, -18.0, -17.0, -83.0);
                this.bend(first + FOREARM, 0.0, 0.0, 17.0);
                this.bend(first + HAND, -19.0, 0.0, 2.0);
                this.curl(first, -0.56);
            } else if (id == PoseId.Stride) {
                if (isLeft) {
                    this.bend(first + CLAVICLE, 0.0, 1.0, 5.0);
                    this.bend(first + UPPER_ARM, 5.0, 23.0, 18.0);
                    this.bend(first + FOREARM, 0.0, 0.0, 21.0);
                    this.bend(first + HAND, -7.0, 0.0, 0.0);
                } else {
                    this.bend(first + CLAVICLE, 0.0, 1.0, -5.0);
                    this.bend(first + UPPER_ARM, -14.0, 25.0, -14.0);
                    this.bend(first + FOREARM, 0.0, 0.0, 8.0);
                    this.bend(first + HAND, -9.0, 0.0, -5.0);
                }
            } else if (id == PoseId.Contrapposto) {
                if (isLeft) {
                    this.bend(first + UPPER_ARM, -7.0, 23.0, 7.0);
                    this.bend(first + FOREARM, 0.0, 0.0, 15.0);
                    this.bend(first + HAND, -10.0, 0.0, 0.0);
                } else {
                    this.bend(first + CLAVICLE, 0.0, 3.0, -4.0);
                    this.bend(first + UPPER_ARM, -7.0, 25.0, 8.0);
                    this.bend(first + FOREARM, 0.0, 0.0, 24.0);
                    this.bend(first + HAND, -6.0, 0.0, -6.0);
                }
                this.curl(first, -0.21);
            }
        }
    }

    private stance(id: int, side: int): Stance {
        const isLeft = side == 0;
        if (id == PoseId.Contrapposto) {
            return isLeft ? new Stance(-0.074, -0.026, 0.0, -5.0, 5.0) : new Stance(0.1, 0.156, 0.0, 10.0, 7.0);
        }
        if (id == PoseId.Squat) {
            return new Stance(0.142, 0.116, 0.0, 6.0, 92.0);
        }
        return isLeft ? new Stance(0.018, 0.313, -4.0, -7.0, 13.0) : new Stance(0.027, -0.376, 26.0, -5.0, 16.0);
    }

    // Poses a skeleton that is as the file has it: the nodes' transforms and their parents.
    apply(pose: f32[], parents: int[], id: int) {
        if (!this.ready || id < 0) {
            return;
        }
        this.setAngles(id);
        const supported = id == PoseId.Stride || id == PoseId.Squat || id == PoseId.Contrapposto;
        // The legs as the file has them.
        const places: number[][] = [];
        const turns: number[][] = [];
        const pelvis = placeOf(pose, parents, this.nodes[PELVIS]);
        const pelvisTurn = rotationOf(pose, parents, this.nodes[PELVIS]);
        for (let side = 0; side < 2; side++) {
            for (let i = THIGH; i <= BALL; i++) {
                const node = this.nodes[FIRST_SIDE + side * SIDE_JOINTS + i];
                places.push(placeOf(pose, parents, node));
                turns.push(rotationOf(pose, parents, node));
            }
        }

        // What a joint that isn't there would turn by, the next one does.
        let carried: number[] = [0.0, 0.0, 0.0, 1.0];
        for (let i = 0; i < JOINTS; i++) {
            const turn = after(carried, fromDegrees(this.angles[i * 3], this.angles[i * 3 + 1], this.angles[i * 3 + 2]));
            carried = [0.0, 0.0, 0.0, 1.0];
            if (this.nodes[i] >= 0) {
                const at = this.nodes[i] * TRANSFORM_FLOATS + 3;
                const q = after([pose[at], pose[at + 1], pose[at + 2], pose[at + 3]], turn);
                for (let k = 0; k < 4; k++) {
                    pose[at + k] = q[k];
                }
            } else if (i < FIRST_SIDE) {
                carried = [turn[0], turn[1], turn[2], turn[3]];
            }
        }
        if (supported) {
            this.stand(pose, parents, id, places, turns, pelvis, pelvisTurn);
        }
    }

    // Puts both feet on the floor, and the pelvis as high as the legs then reach.
    private stand(pose: f32[], parents: int[], id: int, places: number[][], turns: number[][], pelvis: number[], pelvisTurn: number[]) {
        const pelvic = after(rotationOf(pose, parents, this.nodes[PELVIS]), back(pelvisTurn));
        const ankles: number[][] = [];
        let shift = 1.0e9;
        for (let side = 0; side < 2; side++) {
            const sign = side == 0 ? 1.0 : -1.0;
            const stance = this.stance(id, side);
            const hip = this.hipPlace(places[side * 4], pelvis, pelvic);
            const ankle = placeCopy(places[side * 4 + 2]);
            const toe = minus(places[side * 4 + 3], ankle);
            const upper = lengthOf(minus(places[side * 4 + 1], places[side * 4]));
            const lower = lengthOf(minus(ankle, places[side * 4 + 1]));
            const length = upper + lower;
            const dx = sign * stance.side * length;
            const dz = stance.ahead * length;
            // How far below the ankle the sole's lowest point is: under the ball if the heel is up, else under the heel.
            const pitch = fromDegrees(stance.pitch, 0.0, 0.0);
            const ball = places[side * 4 + 3];
            let low = rotate(pitch, toe)[1] - ball[1] - 0.0034 * length;
            if (stance.pitch <= 0.0) {
                low = rotate(pitch, [0.0, -ankle[1], -HEEL * toe[2]])[1];
            }
            const bent = Math.cos(stance.knee * Math.PI / 180.0);
            const rise = Math.sqrt(larger(0.0, upper * upper + lower * lower + 2.0 * upper * lower * bent - dx * dx - dz * dz));
            const lift = rise - low - hip[1];
            shift = lift < shift ? lift : shift;
            ankles.push([hip[0] + dx, -low, hip[2] + dz]);
        }
        this.raise(pose, parents, shift);
        for (let side = 0; side < 2; side++) {
            const first = FIRST_SIDE + side * SIDE_JOINTS;
            const stance = this.stance(id, side);
            const sign = side == 0 ? 1.0 : -1.0;
            const hip = this.hipPlace(places[side * 4], pelvis, pelvic);
            const span = minus(ankles[side], [hip[0], hip[1] + shift, hip[2]]);
            const thighBone = minus(places[side * 4 + 1], places[side * 4]);
            const calfBone = minus(places[side * 4 + 2], places[side * 4 + 1]);
            const upper = lengthOf(thighBone);
            const lower = lengthOf(calfBone);
            const distance = lengthOf(span);
            const along = (upper * upper + distance * distance - lower * lower) / (2.0 * distance);
            const off = Math.sqrt(larger(0.0, upper * upper - along * along));
            // The knee points where the foot does.
            const yaw = fromDegrees(0.0, sign * stance.out, 0.0);
            const pole = rotate(yaw, minus(places[side * 4 + 3], places[side * 4 + 2]));
            const normal = normalized(cross(span, [pole[0], 0.0, pole[2]]));
            const forward = normalized(cross(normal, span));
            const newThigh = mixed([span[0] * along / distance, span[1] * along / distance, span[2] * along / distance], forward, off);
            const newCalf = minus(span, newThigh);
            const flex: number[] = [0.0, -sign, 0.0];
            const thighWay = normalized(newThigh);
            const calfWay = normalized(newCalf);
            const thighTurn = boneTurn(normalized(thighBone), rotate(turns[side * 4], flex), thighWay, cross(normal, thighWay));
            const calfTurn = boneTurn(normalized(calfBone), rotate(turns[side * 4 + 1], flex), calfWay, cross(normal, calfWay));
            const footTurn = after(yaw, fromDegrees(stance.pitch, 0.0, 0.0));
            setRotation(pose, parents, this.nodes[first + THIGH], after(thighTurn, turns[side * 4]));
            setRotation(pose, parents, this.nodes[first + CALF], after(calfTurn, turns[side * 4 + 1]));
            setRotation(pose, parents, this.nodes[first + FOOT], after(footTurn, turns[side * 4 + 2]));
            // The toes stay flat under a raised heel.
            setRotation(pose, parents, this.nodes[first + BALL], after(stance.pitch > 0.0 ? yaw : footTurn, turns[side * 4 + 3]));
        }
    }

    private hipPlace(hip: number[], pelvis: number[], pelvic: number[]): number[] {
        const p = rotate(pelvic, minus(hip, pelvis));
        return [p[0] + pelvis[0], p[1] + pelvis[1], p[2] + pelvis[2]];
    }

    // Moves the pelvis up, in the character's space.
    private raise(pose: f32[], parents: int[], by: number) {
        const node = this.nodes[PELVIS];
        const way = rotate(back(rotationOf(pose, parents, parents[node])), [0.0, by, 0.0]);
        let scale = 1.0;
        let n = parents[node];
        while (n >= 0) {
            scale *= pose[n * TRANSFORM_FLOATS + 7];
            n = parents[n];
        }
        for (let i = 0; i < 3; i++) {
            pose[node * TRANSFORM_FLOATS + i] = pose[node * TRANSFORM_FLOATS + i] + way[i] / scale;
        }
    }
}

function larger(a: number, b: number) {
    return a > b ? a : b;
}

function placeCopy(p: number[]): number[] {
    return [p[0], p[1], p[2]];
}
