// A glTF character's skeleton at a point in time: the nodes' transforms from its clips (or, for a
// character without any, body_pose.ts' and idle_motion.ts'), and the matrix palette its vertices are skinned with.
//
// Imported with `import { CharacterRig } from "./character_rig";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfCharacter, GltfCharacterCount } from "./gltf_character";
import { GltfTools } from "./gltf_file";
import { SolePoints } from "./body_measures";
import { BodyPose, PoseId } from "./body_pose";
import { IdleMotion } from "./idle_motion";
import { Routine } from "./idle_routines";
import { loadMotions, MotionSkeleton } from "./motion_fit";
import { TRANSFORM_FLOATS } from "./skeleton_math";

const MATRIX_FLOATS = 16;
// Ints of an animation channel, as GltfCharacter.copyAnimationChannel gives them.
const CHANNEL_INTS = 6;

// The channel interpolations.
const INTERPOLATION_LINEAR = 0;
const INTERPOLATION_STEP = 1;
const INTERPOLATION_CUBIC = 2;
// The channel paths that are a translation and a rotation.
const PATH_TRANSLATION = 0;
const PATH_ROTATION = 1;
// Seconds from a body pose to another.
const POSE_SECONDS = 0.7;

function zeros(count: int): f32[] {
    const values: f32[] = [];
    for (let i = 0; i < count; i++) {
        values.push(0.0);
    }
    return values;
}

function intZeros(count: int): int[] {
    const values: int[] = [];
    for (let i = 0; i < count; i++) {
        values.push(0);
    }
    return values;
}

@final
export class CharacterRig {
    // Every skin's joint matrices, then every node's transform (for the draws without a skin): 16 floats
    // each, by columns.
    palette: f32[];
    matrixCount: int;
    // Where each skin's matrices start in the palette, and where the nodes' do.
    skinFirstMatrix: int[];
    nodesFirstMatrix: int;
    animationNames: string[];
    animationDurations: number[];

    private nodeCount: int;
    private parents: int[];
    private order: int[];
    private rest: f32[];
    private pose: f32[];
    // The skins' joints and inverse bind matrices, one skin after the other.
    private joints: int[];
    private inverseBind: f32[];
    // The clips' channels, one clip after the other.
    private channels: int[];
    private firstChannel: int[];
    private channelCount: int[];
    private keys: f32[];
    private idleMotion: IdleMotion;
    private bodyPose: BodyPose;
    // One of idle_routines.ts' for the idle motion.
    private routine: int;
    // Whether the last update had the character sit.
    private seated: boolean;
    // The pose it has without a clip, and how it was when that changed, of which there is ever less.
    private poseId: int;
    private before: f32[];
    private arrived: number;
    // The nodes of the skeleton, -1 for none.
    neck: int;
    head: int;
    chest: int;
    // The first of the clips that were added to the character's own, which take it from place to place.
    private firstMotion: int;
    private hips: int;
    private hipsRest: number[];
    // The value of the channel being sampled.
    private sampled: number[];

    constructor(character: GltfCharacter) {
        this.hips = -1;
        this.hipsRest = [0.0, 0.0, 0.0];
        this.nodeCount = character.getCount(GltfCharacterCount.Nodes);
        this.parents = intZeros(this.nodeCount);
        this.order = intZeros(this.nodeCount);
        this.rest = zeros(this.nodeCount * TRANSFORM_FLOATS);
        character.copyNodes(Ref(this.parents[0]), Ref(this.order[0]), Ref(this.rest[0]));
        this.pose = zeros(this.nodeCount * TRANSFORM_FLOATS);

        this.skinFirstMatrix = [];
        this.joints = [];
        this.inverseBind = [];
        const skinCount = character.getCount(GltfCharacterCount.Skins);
        for (let s = 0; s < skinCount; s++) {
            const count = character.getSkinJointCount(s);
            const joints = intZeros(count);
            const inverseBind = zeros(count * MATRIX_FLOATS);
            character.copySkin(s, Ref(joints[0]), Ref(inverseBind[0]));
            this.skinFirstMatrix.push(this.joints.length);
            for (let j = 0; j < count; j++) {
                this.joints.push(joints[j]);
            }
            for (let i = 0; i < count * MATRIX_FLOATS; i++) {
                this.inverseBind.push(inverseBind[i]);
            }
        }
        this.nodesFirstMatrix = this.joints.length;
        this.matrixCount = this.nodesFirstMatrix + this.nodeCount;
        this.palette = zeros(this.matrixCount * MATRIX_FLOATS);

        this.animationNames = [];
        this.animationDurations = [];
        this.channels = [];
        this.firstChannel = [];
        this.channelCount = [];
        const channel = intZeros(CHANNEL_INTS);
        const animationCount = character.getCount(GltfCharacterCount.Animations);
        this.firstMotion = animationCount;
        for (let a = 0; a < animationCount; a++) {
            this.animationNames.push(character.getAnimationName(a));
            this.animationDurations.push(character.getAnimationDuration(a));
            const count = character.getAnimationChannelCount(a);
            this.firstChannel.push(this.channels.length / CHANNEL_INTS);
            this.channelCount.push(count);
            for (let c = 0; c < count; c++) {
                character.copyAnimationChannel(a, c, Ref(channel[0]));
                for (let i = 0; i < CHANNEL_INTS; i++) {
                    this.channels.push(channel[i]);
                }
            }
        }
        const keyCount = character.getCount(GltfCharacterCount.Keys);
        this.keys = zeros(keyCount);
        if (keyCount > 0) {
            character.copyKeys(Ref(this.keys[0]));
        }

        // The names of the skeleton Humanoit exports.
        this.idleMotion = new IdleMotion();
        this.bodyPose = new BodyPose();
        this.poseId = PoseId.None;
        this.seated = false;
        this.routine = Routine.None;
        this.before = zeros(this.pose.length);
        this.arrived = 1.0;
        this.neck = -1;
        this.head = -1;
        for (let n = 0; n < this.nodeCount; n++) {
            const name = character.getNodeName(n);
            this.idleMotion.addNode(n, name);
            this.bodyPose.addNode(n, name);
            if (name == "pelvis" || name == "mixamorigHips" || name == "mixamorig:Hips") {
                this.hips = n;
            }
            if (name == "neck_01" || name == "mixamorigNeck") {
                this.neck = n;
            } else if (name == "head" || name == "mixamorigHead") {
                this.head = n;
            }
        }
        this.idleMotion.finish();
        this.bodyPose.finish(this.rest);
        this.chest = this.idleMotion.chest();
        this.sampled = [0.0, 0.0, 0.0, 0.0];
        this.update(-1, 0.0, false);
        if (this.canPose()) {
            this.standOn(new SolePoints(character, this.palette, this.skinFirstMatrix));
        }
        if (this.hips >= 0) {
            const m = (this.nodesFirstMatrix + this.hips) * MATRIX_FLOATS;
            this.hipsRest = [this.palette[m + 12], this.palette[m + 13], this.palette[m + 14]];
        }
    }

    // Whether a clip is one that was added to the character's own.
    isMotion(animation: int): boolean {
        return animation >= this.firstMotion;
    }

    // How far the hips are from where they stand, as the last update posed them.
    travel(): number[] {
        if (this.hips < 0) {
            return [0.0, 0.0, 0.0];
        }
        const m = (this.nodesFirstMatrix + this.hips) * MATRIX_FLOATS;
        return [this.palette[m + 12] - this.hipsRest[0], this.palette[m + 13] - this.hipsRest[1], this.palette[m + 14] - this.hipsRest[2]];
    }

    // Whether the skeleton has the bones the idle motion moves.
    canIdle(): boolean {
        return this.idleMotion.ready;
    }

    // Whether the skeleton has the bones, and their axes, for Humanoit's poses.
    canPose(): boolean {
        return this.bodyPose.ready;
    }

    // Has the character take a pose (POSE_NAMES', or None): by the time it takes, or at once.
    setPose(id: int, atOnce: boolean) {
        if (id == this.poseId) {
            return;
        }
        this.poseId = id;
        this.arrived = atOnce ? 1.0 : 0.0;
        for (let i = 0; i < this.pose.length; i++) {
            this.before[i] = this.pose[i];
        }
    }

    // Has the idle motion go on in a routine (Routine), as setPose.
    setRoutine(routine: int, atOnce: boolean) {
        if (routine == this.routine) {
            return;
        }
        this.routine = routine;
        this.arrived = atOnce ? 1.0 : 0.0;
        for (let i = 0; i < this.pose.length; i++) {
            this.before[i] = this.pose[i];
        }
    }

    hasPose(): boolean {
        return this.poseId != PoseId.None;
    }

    // Whether there's to be a seat, where the hips on it are (how high, and how far ahead), and where the floor is.
    isSeated(): boolean {
        return this.seated;
    }

    hipHeight(): number {
        return this.bodyPose.hipHeight;
    }

    hipAhead(): number {
        return this.bodyPose.hipAhead;
    }

    floor(): number {
        return this.bodyPose.floor;
    }

    // How high the skeleton's highest joint is, in the world.
    top(): number {
        let top = -1.0e30;
        for (let i = 0; i < this.nodesFirstMatrix; i++) {
            const height: number = this.palette[(this.nodesFirstMatrix + this.joints[i]) * MATRIX_FLOATS + 13];
            top = height > top ? height : top;
        }
        return top;
    }

    // Time goes by for a change of pose.
    advance(seconds: number) {
        const arrived = this.arrived + seconds / POSE_SECONDS;
        this.arrived = arrived < 1.0 ? arrived : 1.0;
    }

    // What's left of the pose before.
    private blendPose() {
        const share = this.arrived * this.arrived * (3.0 - 2.0 * this.arrived);
        for (let n = 0; n < this.nodeCount; n++) {
            const at = n * TRANSFORM_FLOATS;
            let along = 0.0;
            for (let i = 3; i < 7; i++) {
                along += this.before[at + i] * this.pose[at + i];
            }
            const sign = along < 0.0 ? -1.0 : 1.0;
            let size = 0.0;
            for (let i = 0; i < TRANSFORM_FLOATS; i++) {
                const from: number = i >= 3 && i < 7 ? sign * this.before[at + i] : this.before[at + i];
                const value = from + share * (this.pose[at + i] - from);
                this.pose[at + i] = value;
                if (i >= 3 && i < 7) {
                    size += value * value;
                }
            }
            size = Math.sqrt(size);
            for (let i = 3; i < 7; i++) {
                this.pose[at + i] = this.pose[at + i] / size;
            }
        }
    }

    // A node's transform to the world as the last update posed it, by columns.
    nodeMatrix(node: int): number[] {
        const m: number[] = [];
        for (let i = 0; i < MATRIX_FLOATS; i++) {
            m.push(this.palette[(this.nodesFirstMatrix + node) * MATRIX_FLOATS + i]);
        }
        return m;
    }

    // A point of the world as one that moves with the head, for follow.
    attach(point: number[]): number[] {
        if (this.head < 0) {
            return [point[0], point[1], point[2]];
        }
        const m = (this.nodesFirstMatrix + this.head) * MATRIX_FLOATS;
        const x = point[0] - this.palette[m + 12];
        const y = point[1] - this.palette[m + 13];
        const z = point[2] - this.palette[m + 14];
        const local: number[] = [];
        for (let i = 0; i < 3; i++) {
            const a = this.palette[m + i * 4];
            const b = this.palette[m + i * 4 + 1];
            const c = this.palette[m + i * 4 + 2];
            local.push((a * x + b * y + c * z) / (a * a + b * b + c * c));
        }
        return local;
    }

    // Where the head has taken an attached point.
    follow(local: number[]): number[] {
        if (this.head < 0) {
            return [local[0], local[1], local[2]];
        }
        const m = (this.nodesFirstMatrix + this.head) * MATRIX_FLOATS;
        const point: number[] = [];
        for (let i = 0; i < 3; i++) {
            point.push(this.palette[m + i] * local[0] + this.palette[m + 4 + i] * local[1] + this.palette[m + 8 + i] * local[2]
                + this.palette[m + 12 + i]);
        }
        return point;
    }

    // Adds skeleton movements to the clips, fitted to the skeleton, by the files' names: of a binary .fbx file with Mixamo's
    // skeleton, or of all in a folder or a .zip archive. How many; why others can't be used is logged.
    addMotions(character: GltfCharacter, path: string): int {
        const skeleton = new MotionSkeleton();
        for (let n = 0; n < this.nodeCount; n++) {
            skeleton.names.push(character.getNodeName(n));
            skeleton.parents.push(this.parents[n]);
            skeleton.order.push(this.order[n]);
        }
        for (const v of this.rest) {
            skeleton.transforms.push(v);
        }
        const clips = loadMotions(GltfTools.findPath(path), skeleton);
        for (const clip of clips) {
            const first: int = this.keys.length;
            for (const v of clip.keys) {
                this.keys.push(v);
            }
            this.animationNames.push(clip.name);
            this.animationDurations.push(clip.keys[clip.count - 1]);
            this.firstChannel.push(this.channels.length / CHANNEL_INTS);
            this.channelCount.push(clip.nodes.length + 1);
            let values = first + clip.count;
            for (const node of clip.nodes) {
                this.addChannel(node, PATH_ROTATION, clip.count, first, values);
                values += 4 * clip.count;
            }
            this.addChannel(clip.hips, PATH_TRANSLATION, clip.count, first, values);
        }
        return clips.length;
    }

    // One that's straight between its keys, as GltfCharacter.copyAnimationChannel gives them.
    private addChannel(node: int, path: int, count: int, times: int, values: int) {
        this.channels.push(node);
        this.channels.push(path);
        this.channels.push(INTERPOLATION_LINEAR);
        this.channels.push(count);
        this.channels.push(times);
        this.channels.push(values);
    }

    // A time in seconds as one within a clip, which loops.
    clipTime(animation: int, seconds: number) {
        const duration = this.animationDurations[animation];
        return duration > 0.0 ? seconds - Math.floor(seconds / duration) * duration : 0.0;
    }

    // Where the floor is under the soles, and how they are on it on a seat.
    private standOn(soles: SolePoints) {
        for (let side = 0; side < 2; side++) {
            const up: f32[] = [0.0, 1.0, 0.0, 0.0];
            const floor = soles.height(side, up);
            this.bodyPose.floor = floor < this.bodyPose.floor ? floor : this.bodyPose.floor;
            this.bodyPose.setSeatedSole(side, soles.height(side, this.bodyPose.seatedPlane(this.rest, this.parents, side)));
        }
    }

    // The pose of a clip (-1: the file's) at a time in seconds (which loops), with the idle motion if idle.
    update(animation: int, seconds: number, idle: boolean) {
        for (let i = 0; i < this.pose.length; i++) {
            this.pose[i] = this.rest[i];
        }
        if (animation >= 0 && animation < this.animationNames.length) {
            const time = this.clipTime(animation, seconds);
            const first = this.firstChannel[animation];
            for (let c = first; c < first + this.channelCount[animation]; c++) {
                this.sampleChannel(c * CHANNEL_INTS, time);
            }
        }
        const posed = animation < 0 && this.poseId != PoseId.None && this.canPose();
        this.seated = posed && this.poseId == PoseId.Sitting;
        if (posed) {
            this.bodyPose.apply(this.pose, this.parents, this.poseId);
        }
        if (idle && this.canIdle()) {
            this.idleMotion.apply(this.pose, this.parents, seconds, posed, this.seated, this.routine);
        }
        if (animation < 0 && this.arrived < 1.0) {
            this.blendPose();
        }
        this.updateMatrices();
    }

    private sampleChannel(channel: int, time: number) {
        const node = this.channels[channel];
        const path = this.channels[channel + 1];
        const interpolation = this.channels[channel + 2];
        const keyCount = this.channels[channel + 3];
        const times = this.channels[channel + 4];
        const values = this.channels[channel + 5];
        const components = path == PATH_ROTATION ? 4 : 3;
        // A cubic spline's key: in tangent, value, out tangent.
        const stride = interpolation == INTERPOLATION_CUBIC ? components * 3 : components;
        const valueAt = interpolation == INTERPOLATION_CUBIC ? components : 0;

        // The last key at or before the time (the first if none is).
        let low = 0;
        let high = keyCount - 1;
        while (low < high) {
            const middle = (low + high + 1) >> 1;
            if (this.keys[times + middle] <= time) {
                low = middle;
            } else {
                high = middle - 1;
            }
        }
        const next = low + 1 < keyCount ? low + 1 : low;
        const start = this.keys[times + low];
        const span = this.keys[times + next] - start;
        let t = span > 0.0 ? (time - start) / span : 0.0;
        if (t < 0.0 || interpolation == INTERPOLATION_STEP) {
            t = 0.0;
        }
        if (t > 1.0) {
            t = 1.0;
        }
        const a = values + low * stride + valueAt;
        const b = values + next * stride + valueAt;
        const out = this.sampled;

        if (interpolation == INTERPOLATION_CUBIC) {
            const t2 = t * t;
            const t3 = t2 * t;
            for (let i = 0; i < components; i++) {
                const outTangent = this.keys[a + components + i] * span;
                const inTangent = this.keys[b - components + i] * span;
                out[i] = (2.0 * t3 - 3.0 * t2 + 1.0) * this.keys[a + i] + (t3 - 2.0 * t2 + t) * outTangent
                    + (3.0 * t2 - 2.0 * t3) * this.keys[b + i] + (t3 - t2) * inTangent;
            }
        } else {
            let weightA = 1.0 - t;
            let weightB = t;
            if (path == PATH_ROTATION) {
                // The shorter way around, at a constant speed.
                let dot = 0.0;
                for (let i = 0; i < 4; i++) {
                    dot += this.keys[a + i] * this.keys[b + i];
                }
                const sign = dot < 0.0 ? -1.0 : 1.0;
                dot *= sign;
                if (dot < 0.9995) {
                    const angle = Math.acos(dot);
                    const s = Math.sin(angle);
                    weightA = Math.sin((1.0 - t) * angle) / s;
                    weightB = Math.sin(t * angle) / s;
                }
                weightB *= sign;
            }
            for (let i = 0; i < components; i++) {
                out[i] = weightA * this.keys[a + i] + weightB * this.keys[b + i];
            }
        }
        if (path == PATH_ROTATION) {
            const length = Math.sqrt(out[0] * out[0] + out[1] * out[1] + out[2] * out[2] + out[3] * out[3]);
            for (let i = 0; i < 4; i++) {
                out[i] = length > 0.0 ? out[i] / length : (i == 3 ? 1.0 : 0.0);
            }
        }
        const at = node * TRANSFORM_FLOATS + (path == 0 ? 0 : path == PATH_ROTATION ? 3 : 7);
        for (let i = 0; i < components; i++) {
            this.pose[at + i] = out[i];
        }
    }

    // palette[dst] = a * b, matrices by their first floats (dst is neither).
    private multiply(dst: int, a: int, b: f32[], bAt: int) {
        const m = this.palette;
        for (let column = 0; column < 4; column++) {
            const x = b[bAt + column * 4];
            const y = b[bAt + column * 4 + 1];
            const z = b[bAt + column * 4 + 2];
            const w = b[bAt + column * 4 + 3];
            for (let row = 0; row < 4; row++) {
                m[dst + column * 4 + row] = m[a + row] * x + m[a + 4 + row] * y + m[a + 8 + row] * z + m[a + 12 + row] * w;
            }
        }
    }

    private updateMatrices() {
        const local = zeros(MATRIX_FLOATS);
        const nodes = this.nodesFirstMatrix * MATRIX_FLOATS;
        for (const node of this.order) {
            const p = node * TRANSFORM_FLOATS;
            const x = this.pose[p + 3];
            const y = this.pose[p + 4];
            const z = this.pose[p + 5];
            const w = this.pose[p + 6];
            const sx = this.pose[p + 7];
            const sy = this.pose[p + 8];
            const sz = this.pose[p + 9];
            local[0] = (1.0 - 2.0 * (y * y + z * z)) * sx;
            local[1] = 2.0 * (x * y + w * z) * sx;
            local[2] = 2.0 * (x * z - w * y) * sx;
            local[3] = 0.0;
            local[4] = 2.0 * (x * y - w * z) * sy;
            local[5] = (1.0 - 2.0 * (x * x + z * z)) * sy;
            local[6] = 2.0 * (y * z + w * x) * sy;
            local[7] = 0.0;
            local[8] = 2.0 * (x * z + w * y) * sz;
            local[9] = 2.0 * (y * z - w * x) * sz;
            local[10] = (1.0 - 2.0 * (x * x + y * y)) * sz;
            local[11] = 0.0;
            local[12] = this.pose[p];
            local[13] = this.pose[p + 1];
            local[14] = this.pose[p + 2];
            local[15] = 1.0;
            const dst = nodes + node * MATRIX_FLOATS;
            if (this.parents[node] < 0) {
                for (let i = 0; i < MATRIX_FLOATS; i++) {
                    this.palette[dst + i] = local[i];
                }
            } else {
                this.multiply(dst, nodes + this.parents[node] * MATRIX_FLOATS, local, 0);
            }
        }
        for (let j = 0; j < this.joints.length; j++) {
            this.multiply(j * MATRIX_FLOATS, nodes + this.joints[j] * MATRIX_FLOATS, this.inverseBind, j * MATRIX_FLOATS);
        }
    }
}
