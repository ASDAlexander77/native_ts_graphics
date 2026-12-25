// Skeleton movements from FBX files, as Mixamo's, for a character with another skeleton.
//
// A movement is taken over as how far each bone has turned, in the world, from its file's bind pose (a T-pose), and the
// character's bones turn as far from theirs, once its arms, legs and fingers point where those of a T-pose do. So the bones' own
// axes and lengths don't matter. The hips go as far as they do in the file, in the characters' hip heights.
//
// Imported with `import { loadMotions } from "./motion_fit";` and listed in humanoit_viewer's sources.

import { FileBytes, ZipArchive } from "./fbx_file";
import { FbxMotion, normalize, Placement, turnAfter } from "./fbx_motion";
import { after, back, minus, rotate, TRANSFORM_FLOATS } from "./skeleton_math";

const RATE = 60.0;

// The character's nodes: names, parents (-1 for none), an order with parents before their children, and their transforms.
@final
export class MotionSkeleton {
    names: string[] = [];
    parents: int[] = [];
    order: int[] = [];
    transforms: number[] = [];
}

// A movement for it.
@final
export class MotionClip {
    name: string = "";
    // How many times it has, their values, and those of the tracks there, one after the other: the rotations (4 floats) of each of
    // nodes, and the hips' translations (3).
    count: int = 0;
    keys: f32[] = [];
    nodes: int[] = [];
    hips: int = -1;
}

// The joints both skeletons have.
@final
class Joints {
    // Mixamo's name, and the one Unreal's skeleton has for it.
    names: string[] = [];
    unreal: string[] = [];
    // The joint above it, and the one its bone goes to; -1 for none.
    parents: int[] = [];
    next: int[] = [];
    // Whether the character's is to point where the file's does (0 or 1), as the parent's if its bone goes to none. Not the back
    // and the feet, which are right as they stand.
    points: int[] = [];
    // The file's bone, and the character's node; -1 for none.
    source: int[] = [];
    target: int[] = [];

    constructor() {
        this.add("Hips", "pelvis", -1, false, false);
        this.add("Spine", "spine_01", 0, false, false);
        this.add("Spine1", "spine_03", 1, false, false);
        const chest = this.add("Spine2", "spine_05", 2, false, false);
        const neck = this.add("Neck", "neck_01", chest, false, false);
        this.add("Head", "head", neck, false, false);
        for (let s = 0; s < 2; s++) {
            const side = s == 0 ? "Left" : "Right";
            const end = s == 0 ? "_l" : "_r";
            const shoulder = this.add(`${side}Shoulder`, `clavicle${end}`, chest, false, false);
            const arm = this.add(`${side}Arm`, `upperarm${end}`, shoulder, true, false);
            const foreArm = this.add(`${side}ForeArm`, `lowerarm${end}`, arm, true, true);
            const hand = this.add(`${side}Hand`, `hand${end}`, foreArm, true, true);
            this.addFinger(`${side}HandThumb`, "thumb", end, hand, false);
            this.addFinger(`${side}HandIndex`, "index", end, hand, false);
            this.addFinger(`${side}HandMiddle`, "middle", end, hand, true);
            this.addFinger(`${side}HandRing`, "ring", end, hand, false);
            this.addFinger(`${side}HandPinky`, "pinky", end, hand, false);
            const thigh = this.add(`${side}UpLeg`, `thigh${end}`, 0, true, false);
            const calf = this.add(`${side}Leg`, `calf${end}`, thigh, true, true);
            const foot = this.add(`${side}Foot`, `foot${end}`, calf, false, true);
            this.add(`${side}ToeBase`, `ball${end}`, foot, false, false);
        }
    }

    // follows: whether its parent's bone goes to it.
    private add(name: string, unreal: string, parent: int, points: boolean, follows: boolean): int {
        const joint: int = this.names.length;
        this.names.push(name);
        this.unreal.push(unreal);
        this.parents.push(parent);
        this.next.push(-1);
        this.points.push(points ? 1 : 0);
        this.source.push(-1);
        this.target.push(-1);
        if (follows) {
            this.next[parent] = joint;
        }
        return joint;
    }

    private addFinger(name: string, unreal: string, end: string, hand: int, follows: boolean) {
        let parent = hand;
        for (let i = 1; i < 4; i++) {
            parent = this.add(`${name}${i}`, `${unreal}_0${i}${end}`, parent, true, i > 1 || follows);
        }
    }

    // Mixamo's names come after mixamorig, mixamorig:, mixamorig9: and the like.
    private ownName(name: string): string {
        if (!name.startsWith("mixamorig")) {
            return name;
        }
        let at: int = 9;
        while (at < name.length && name.charCodeAt(at) >= 48 && name.charCodeAt(at) <= 58) {
            at++;
        }
        return name.substring(at);
    }

    find(motion: FbxMotion, skeleton: MotionSkeleton) {
        for (const bone of motion.order) {
            const own = this.ownName(motion.names[bone]);
            for (let j = 0; j < this.names.length; j++) {
                if (this.source[j] < 0 && own == this.names[j]) {
                    this.source[j] = bone;
                }
            }
        }
        for (let n = 0; n < skeleton.names.length; n++) {
            const own = this.ownName(skeleton.names[n]);
            for (let j = 0; j < this.names.length; j++) {
                if (this.target[j] < 0 && (own == this.names[j] || skeleton.names[n] == this.unreal[j])) {
                    this.target[j] = n;
                }
            }
        }
        for (let j = 0; j < this.names.length; j++) {
            const name = this.names[j];
            if (name != "Hips" && name != "LeftArm" && name != "RightArm" && name != "LeftUpLeg" && name != "RightUpLeg") {
                continue;
            }
            if (this.source[j] < 0) {
                throw new Error("its skeleton isn't Mixamo's");
            }
            if (this.target[j] < 0) {
                throw new Error("the character's skeleton has no such joints");
            }
        }
    }
}

// The shortest turn that takes a direction to another, none if they're opposite.
function arc(from: number[], to: number[]): number[] {
    const along = from[0] * to[0] + from[1] * to[1] + from[2] * to[2];
    const size = Math.sqrt((from[0] * from[0] + from[1] * from[1] + from[2] * from[2]) * (to[0] * to[0] + to[1] * to[1] + to[2] * to[2]));
    if (size < 1.0e-12 || along < -0.9999 * size) {
        return [0.0, 0.0, 0.0, 1.0];
    }
    const q: number[] = [from[1] * to[2] - from[2] * to[1], from[2] * to[0] - from[0] * to[2], from[0] * to[1] - from[1] * to[0], size + along];
    normalize(q, 0);
    return q;
}

function fit(motion: FbxMotion, skeleton: MotionSkeleton, clip: MotionClip) {
    const joints = new Joints();
    joints.find(motion, skeleton);
    const nodeCount: int = skeleton.names.length;
    const local: number[] = [];
    for (const v of skeleton.transforms) {
        local.push(v);
    }
    const stand = new Placement(nodeCount);
    for (const node of skeleton.order) {
        normalize(local, node * TRANSFORM_FLOATS + 3);
        stand.add(skeleton.parents[node], node, local);
    }

    // How the character's joints turn to be in the file's bind pose, and from there to how they stand: what's then left is the same
    // turn from each file's bind pose.
    const bind = new Placement(motion.names.length);
    motion.placeAtRest(bind);
    const aligned: number[] = [];
    const stands: number[] = [];
    const jointAt: int[] = [];
    // Whether a joint is at a node or below it (0 or 1): nothing depends on the others.
    const needed: int[] = [];
    for (let n = 0; n < nodeCount; n++) {
        jointAt.push(-1);
        needed.push(0);
    }
    for (let j = 0; j < joints.names.length; j++) {
        let turn: number[] = [0.0, 0.0, 0.0, 1.0];
        const source = joints.source[j];
        const target = joints.target[j];
        if (target >= 0 && joints.points[j] != 0) {
            const above = joints.parents[j] * 4;
            turn = [aligned[above], aligned[above + 1], aligned[above + 2], aligned[above + 3]];
            const next = joints.next[j];
            if (next >= 0 && source >= 0 && joints.source[next] >= 0 && joints.target[next] >= 0) {
                const from = minus(stand.place(joints.target[next]), stand.place(target));
                const to = minus(bind.place(joints.source[next]), bind.place(source));
                turn = after(arc(rotate(turn, from), to), turn);
            }
        }
        for (const v of turn) {
            aligned.push(v);
        }
        if (source >= 0 && target >= 0) {
            for (const v of after(after(back(bind.rotation(source)), turn), stand.rotation(target))) {
                stands.push(v);
            }
            jointAt[target] = j;
            let node = target;
            while (node >= 0) {
                needed[node] = 1;
                node = skeleton.parents[node];
            }
        } else {
            for (let i = 0; i < 4; i++) {
                stands.push(0.0);
            }
        }
    }

    const hipsSource = joints.source[0];
    const hips = joints.target[0];
    const hipsStand = stand.place(hips);
    const hipsBind = bind.place(hipsSource);
    const scale = Math.abs(hipsBind[1]) > 1.0e-6 ? hipsStand[1] / hipsBind[1] : 1.0;

    // Where a node's rotations start among the keys.
    const track: int[] = [];
    const duration = motion.last - motion.first;
    const steps: int = <int>Math.ceil(duration * RATE - 1.0e-6);
    clip.count = (steps > 1 ? steps : 1) + 1;
    clip.hips = hips;
    for (let n = 0; n < nodeCount; n++) {
        track.push(-1);
    }
    for (const node of skeleton.order) {
        if (jointAt[node] >= 0) {
            track[node] = clip.count * (1 + 4 * clip.nodes.length);
            clip.nodes.push(node);
        }
    }
    const hipsTrack = clip.count * (1 + 4 * clip.nodes.length);
    clip.keys.length = hipsTrack + 3 * clip.count;

    const from = new Placement(motion.names.length);
    const now = new Placement(nodeCount);
    const above: number[] = [0.0, 0.0, 0.0, 1.0];
    for (let s = 0; s < clip.count; s++) {
        const time = s / RATE < duration ? s / RATE : duration;
        clip.keys[s] = time;
        motion.place(motion.first + time, from);
        for (const node of skeleton.order) {
            if (needed[node] == 0) {
                continue;
            }
            const at = node * TRANSFORM_FLOATS;
            const parent = skeleton.parents[node];
            const joint = jointAt[node];
            if (joint >= 0) {
                for (let i = 0; i < 4; i++) {
                    const sign = i < 3 ? -1.0 : 1.0;
                    above[i] = parent >= 0 ? sign * now.transforms[parent * TRANSFORM_FLOATS + 3 + i] : i < 3 ? 0.0 : 1.0;
                }
                turnAfter(local, at + 3, from.transforms, joints.source[joint] * TRANSFORM_FLOATS + 3, stands, joint * 4);
                turnAfter(local, at + 3, above, 0, local, at + 3);
                normalize(local, at + 3);
                for (let i = 0; i < 4; i++) {
                    clip.keys[track[node] + 4 * s + i] = local[at + 3 + i];
                }
            }
            if (node == hips) {
                let place = minus(from.place(hipsSource), hipsBind);
                place = [hipsStand[0] + place[0] * scale, hipsStand[1] + place[1] * scale, hipsStand[2] + place[2] * scale];
                if (parent >= 0) {
                    place = rotate(above, minus(place, now.place(parent)));
                }
                for (let i = 0; i < 3; i++) {
                    const size = parent >= 0 ? now.transforms[parent * TRANSFORM_FLOATS + 7 + i] : 1.0;
                    local[at + i] = size != 0.0 ? place[i] / size : place[i];
                    clip.keys[hipsTrack + 3 * s + i] = local[at + i];
                }
            }
            now.add(parent, node, local);
        }
    }
}

function isFbx(name: string): boolean {
    return name.length > 4 && name.substring(name.length - 4).toLowerCase() == ".fbx";
}

// A name without its folders and its ending.
function stemOf(name: string): string {
    let start: int = 0;
    let end: int = name.length;
    for (let i = 0; i < name.length; i++) {
        const c = name.charCodeAt(i);
        if (c == 47 || c == 92) {
            start = i + 1;
            end = name.length;
        } else if (c == 46) {
            end = i;
        }
    }
    return name.substring(start, end);
}

// Puts a file among others, which are by their names; of two with the same one, the last stays.
function insert(names: string[], files: int[], name: string, file: int) {
    let at: int = names.length;
    while (at > 0 && name < names[at - 1]) {
        at--;
    }
    if (at > 0 && names[at - 1] == name) {
        files[at - 1] = file;
        return;
    }
    names.push("");
    files.push(0);
    for (let i: int = names.length - 1; i > at; i--) {
        names[i] = names[i - 1];
        files[i] = files[i - 1];
    }
    names[at] = name;
    files[at] = file;
}

// Reads the movements of a binary .fbx file, or of all of them in a folder or a .zip archive, by name, and fits them to the
// skeleton. What can't be used is left out, after logging why.
export function loadMotions(path: string, skeleton: MotionSkeleton): MotionClip[] {
    const clips: MotionClip[] = [];
    try {
        const isFolder = fs.statSync(path).isDirectory;
        const inArchive = !isFolder && !isFbx(path);
        const archive = new ZipArchive();
        const names: string[] = [];
        const files: int[] = [];
        let found: string[] = [];
        if (inArchive) {
            archive.open(path);
            for (const name of archive.names) {
                found.push(name);
            }
        } else if (isFolder) {
            found = fs.readdirSync(path);
        } else {
            found.push(path);
        }
        for (let i = 0; i < found.length; i++) {
            if (isFbx(found[i]) && !found[i].startsWith("__MACOSX/") && (!isFolder || fs.statSync(`${path}/${found[i]}`).isFile)) {
                insert(names, files, stemOf(found[i]), i);
            }
        }
        if (names.length == 0) {
            console.log(`${path}: no FBX files`);
        }
        const file = new FileBytes();
        for (let i = 0; i < names.length; i++) {
            try {
                if (inArchive) {
                    archive.read(files[i], file);
                } else {
                    file.load(isFolder ? `${path}/${found[files[i]]}` : path);
                }
                const motion = new FbxMotion();
                motion.read(file);
                const clip = new MotionClip();
                clip.name = names[i];
                fit(motion, skeleton, clip);
                clips.push(clip);
            } catch (e: Error) {
                console.log(`Cannot use the movement ${names[i]}: ${e.message}`);
            }
        }
    } catch (e: Error) {
        console.log(`Cannot use the movements ${path}: ${e.message}`);
    }
    return clips;
}
