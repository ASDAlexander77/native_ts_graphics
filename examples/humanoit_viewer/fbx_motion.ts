// The movement of an FBX file's skeleton, as Mixamo (mixamo.com) exports them: only what moves it is read, which is its nodes,
// their curves and how they are connected.
//
// Imported with `import { FbxMotion } from "./fbx_motion";` and listed in humanoit_viewer's sources.

import { PlaceTable } from "./character_mesh";
import { FbxNode, FileBytes } from "./fbx_file";
import { after, back, TRANSFORM_FLOATS } from "./skeleton_math";

// FBX's units of time in a second.
const TICKS = 46186158000.0;
// In seconds.
const LONGEST = 600.0;

// The axes in the order of FBX's rotation orders, which are about the first one first.
const ORDERS: int[] = [0, 1, 2, 0, 2, 1, 1, 2, 0, 1, 0, 2, 2, 0, 1, 2, 1, 0];

// What a curve node moves.
const MOVES: int = 1;
const TURNS: int = 2;
const OTHER: int = 3;

// A rotation (x, y, z, w) of a at i after one of b at j, to dst at at; it may be one of them.
export function turnAfter(dst: number[], at: int, a: number[], i: int, b: number[], j: int) {
    const x = a[i + 3] * b[j] + a[i] * b[j + 3] + a[i + 1] * b[j + 2] - a[i + 2] * b[j + 1];
    const y = a[i + 3] * b[j + 1] - a[i] * b[j + 2] + a[i + 1] * b[j + 3] + a[i + 2] * b[j];
    const z = a[i + 3] * b[j + 2] + a[i] * b[j + 1] - a[i + 1] * b[j] + a[i + 2] * b[j + 3];
    dst[at + 3] = a[i + 3] * b[j + 3] - a[i] * b[j] - a[i + 1] * b[j + 1] - a[i + 2] * b[j + 2];
    dst[at] = x;
    dst[at + 1] = y;
    dst[at + 2] = z;
}

// Makes the rotation at at one long.
export function normalize(q: number[], at: int) {
    const length = Math.sqrt(q[at] * q[at] + q[at + 1] * q[at + 1] + q[at + 2] * q[at + 2] + q[at + 3] * q[at + 3]);
    for (let i = 0; i < 4; i++) {
        q[at + i] = length > 1.0e-12 ? q[at + i] / length : i < 3 ? 0.0 : 1.0;
    }
}

// By angles in degrees about x, y and z, in one of ORDERS.
function euler(degrees: number[], order: int): number[] {
    const first = order >= 0 && order < 6 ? order * 3 : 0;
    let q: number[] = [0.0, 0.0, 0.0, 1.0];
    for (let i = 0; i < 3; i++) {
        const axis = ORDERS[first + i];
        const half = degrees[axis] * Math.PI / 360.0;
        const turn: number[] = [0.0, 0.0, 0.0, Math.cos(half)];
        turn[axis] = Math.sin(half);
        q = after(turn, q);
    }
    return q;
}

// Where nodes are in the world: a transform (skeleton_math.ts) each.
@final
export class Placement {
    transforms: number[] = [];

    constructor(count: int) {
        for (let i = 0; i < count * TRANSFORM_FLOATS; i++) {
            this.transforms.push(0.0);
        }
    }

    // A node, after its parent (-1 for none), by its transform relative to that, which is one of local's.
    add(parent: int, node: int, local: number[]) {
        const world = this.transforms;
        const at = node * TRANSFORM_FLOATS;
        if (parent < 0) {
            for (let i = 0; i < TRANSFORM_FLOATS; i++) {
                world[at + i] = local[at + i];
            }
            return;
        }
        const p = parent * TRANSFORM_FLOATS;
        const vx = local[at] * world[p + 7];
        const vy = local[at + 1] * world[p + 8];
        const vz = local[at + 2] * world[p + 9];
        const qx = world[p + 3];
        const qy = world[p + 4];
        const qz = world[p + 5];
        const qw = world[p + 6];
        const x = 2.0 * (qy * vz - qz * vy);
        const y = 2.0 * (qz * vx - qx * vz);
        const z = 2.0 * (qx * vy - qy * vx);
        world[at] = world[p] + vx + qw * x + qy * z - qz * y;
        world[at + 1] = world[p + 1] + vy + qw * y + qz * x - qx * z;
        world[at + 2] = world[p + 2] + vz + qw * z + qx * y - qy * x;
        turnAfter(world, at + 3, world, p + 3, local, at + 3);
        normalize(world, at + 3);
        for (let i = 7; i < TRANSFORM_FLOATS; i++) {
            world[at + i] = world[p + i] * local[at + i];
        }
    }

    place(node: int): number[] {
        const at = node * TRANSFORM_FLOATS;
        return [this.transforms[at], this.transforms[at + 1], this.transforms[at + 2]];
    }

    rotation(node: int): number[] {
        const at = node * TRANSFORM_FLOATS + 3;
        return [this.transforms[at], this.transforms[at + 1], this.transforms[at + 2], this.transforms[at + 3]];
    }
}

// Of count times from first on, which go up, the first one that's later; count if there's none.
function laterThan(times: number[], first: int, count: int, time: number): int {
    let low: int = 0;
    let high: int = count;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (times[first + middle] > time) {
            high = middle;
        } else {
            low = middle + 1;
        }
    }
    return low;
}

@final
export class FbxMotion {
    // The bones' names and parents (-1 for none), and an order with parents before their children.
    names: string[] = [];
    parents: int[] = [];
    order: int[] = [];
    // When it starts and ends, in seconds.
    first: number = 1.0e30;
    last: number = -1.0e30;

    // The file's bones: translation, rotation in degrees and scale; the rotations before and after that; and its order.
    private translations: number[] = [];
    private degrees: number[] = [];
    private scales: number[] = [];
    private before: number[] = [];
    private behind: number[] = [];
    private orders: int[] = [];
    // The curves' keys, one curve after the other, and each bone's curves of x, y and z, -1 for none.
    private times: number[] = [];
    private values: number[] = [];
    private firstKey: int[] = [];
    private keyCount: int[] = [];
    private moves: int[] = [];
    private turns: int[] = [];
    // The bones' rotations at every time any of their curves has a key, one bone after the other.
    private turnTimes: number[] = [];
    private rotations: number[] = [];
    private firstTurn: int[] = [];
    private turnCount: int[] = [];
    private local: number[] = [];

    // The file's objects by their numbers, and which bone, curve or curve node each one is.
    private objects: PlaceTable = new PlaceTable();
    private boneOf: int[] = [];
    private curveOf: int[] = [];
    private kindOf: int[] = [];

    read(file: FileBytes) {
        const objects = new FbxNode();
        const connections = new FbxNode();
        let hasObjects = false;
        let hasConnections = false;
        const node = new FbxNode();
        const child = new FbxNode();
        let at = file.firstNode();
        while (node.read(file, at)) {
            if (!hasObjects && node.isCalled(file, "Objects")) {
                hasObjects = objects.read(file, at);
            } else if (!hasConnections && node.isCalled(file, "Connections")) {
                hasConnections = connections.read(file, at);
            } else if (node.isCalled(file, "GlobalSettings") && node.find(file, "Properties70", child)) {
                this.checkAxes(file, child);
            }
            at = node.end;
        }
        if (!hasObjects || !hasConnections) {
            throw new Error("no objects in it");
        }

        at = objects.children;
        while (at < objects.end && node.read(file, at)) {
            if (node.isCalled(file, "Model")) {
                this.addBone(file, node);
            } else if (node.isCalled(file, "AnimationCurveNode")) {
                this.kindOf[this.objectOf(file, node, 0)] = node.text(file, 1) == "T" ? MOVES
                    : node.text(file, 1) == "R" ? TURNS : OTHER;
            } else if (node.isCalled(file, "AnimationCurve")) {
                this.addCurve(file, node);
            }
            at = node.end;
        }
        this.connect(file, connections);
        if (this.last < this.first) {
            throw new Error("no movement in it");
        }
        this.last = this.last < this.first + LONGEST ? this.last : this.first + LONGEST;
        for (let bone = 0; bone < this.names.length; bone++) {
            this.addRotations(bone);
        }
        this.sort();
        for (let i = 0; i < this.names.length * TRANSFORM_FLOATS; i++) {
            this.local.push(0.0);
        }
    }

    // Where the bones are at a time.
    place(time: number, placement: Placement) {
        for (const bone of this.order) {
            const at = bone * TRANSFORM_FLOATS;
            for (let i = 0; i < 3; i++) {
                const curve = this.moves[bone * 3 + i];
                this.local[at + i] = curve >= 0 ? this.valueAt(curve, time) : this.translations[bone * 3 + i];
                this.local[at + 7 + i] = this.scales[bone * 3 + i];
            }
            this.rotationAt(bone, time, at + 3);
            placement.add(this.parents[bone], bone, this.local);
        }
    }

    // Where they are without the movement.
    placeAtRest(placement: Placement) {
        for (const bone of this.order) {
            const at = bone * TRANSFORM_FLOATS;
            const rotation = this.turned(bone, [this.degrees[bone * 3], this.degrees[bone * 3 + 1], this.degrees[bone * 3 + 2]]);
            for (let i = 0; i < 3; i++) {
                this.local[at + i] = this.translations[bone * 3 + i];
                this.local[at + 7 + i] = this.scales[bone * 3 + i];
            }
            for (let i = 0; i < 4; i++) {
                this.local[at + 3 + i] = rotation[i];
            }
            placement.add(this.parents[bone], bone, this.local);
        }
    }

    private checkAxes(file: FileBytes, settings: FbxNode) {
        const entry = new FbxNode();
        let at = settings.children;
        while (at < settings.end && entry.read(file, at)) {
            if (entry.isText(file, 0, "UpAxis") && entry.number(file, 4) != 1.0) {
                throw new Error("its y axis isn't up");
            }
            at = entry.end;
        }
    }

    // Which of the objects a node's property has the number of, a new one if it hasn't come.
    private objectOf(file: FileBytes, node: FbxNode, index: int): int {
        const at = node.id(file, index);
        const object = at < 0 ? this.objects.add(-1.0, 0.0, 0.0) : this.objects.add(file.u16(at), file.u16(at + 2), file.i32(at + 4));
        if (object == this.boneOf.length) {
            this.boneOf.push(-1);
            this.curveOf.push(-1);
            this.kindOf.push(0);
        }
        return object;
    }

    private addBone(file: FileBytes, node: FbxNode) {
        let translation: number[] = [0.0, 0.0, 0.0];
        let degrees: number[] = [0.0, 0.0, 0.0];
        let scale: number[] = [1.0, 1.0, 1.0];
        let before: number[] = [0.0, 0.0, 0.0, 1.0];
        let behind: number[] = [0.0, 0.0, 0.0, 1.0];
        let order: int = 0;
        const all = new FbxNode();
        if (node.find(file, "Properties70", all)) {
            const entry = new FbxNode();
            let at = all.children;
            while (at < all.end && entry.read(file, at)) {
                if (entry.isText(file, 0, "RotationOrder")) {
                    order = <int>entry.number(file, 4);
                } else if (entry.isText(file, 0, "Lcl Translation")) {
                    translation = entry.vector(file);
                } else if (entry.isText(file, 0, "Lcl Rotation")) {
                    degrees = entry.vector(file);
                } else if (entry.isText(file, 0, "Lcl Scaling")) {
                    scale = entry.vector(file);
                } else if (entry.isText(file, 0, "PreRotation")) {
                    before = euler(entry.vector(file), 0);
                } else if (entry.isText(file, 0, "PostRotation")) {
                    behind = back(euler(entry.vector(file), 0));
                }
                at = entry.end;
            }
        }
        this.boneOf[this.objectOf(file, node, 0)] = this.names.length;
        this.names.push(node.text(file, 1));
        this.parents.push(-1);
        this.orders.push(order);
        for (let i = 0; i < 3; i++) {
            this.translations.push(translation[i]);
            this.degrees.push(degrees[i]);
            this.scales.push(scale[i]);
            this.moves.push(-1);
            this.turns.push(-1);
        }
        for (let i = 0; i < 4; i++) {
            this.before.push(before[i]);
            this.behind.push(behind[i]);
        }
    }

    // One that has keys whose times go up.
    private addCurve(file: FileBytes, node: FbxNode) {
        const times = new FbxNode();
        const values = new FbxNode();
        if (!node.find(file, "KeyTime", times) || !node.find(file, "KeyValueFloat", values)) {
            return;
        }
        const first: int = this.times.length;
        const count = times.addNumbers(file, this.times);
        let usable = values.addNumbers(file, this.values) == count && count > 0;
        for (let i = first; i < this.times.length; i++) {
            this.times[i] = this.times[i] / TICKS;
            usable = usable && (i == first || this.times[i] >= this.times[i - 1]);
        }
        if (!usable) {
            this.times.length = first;
            this.values.length = first;
            return;
        }
        this.curveOf[this.objectOf(file, node, 0)] = this.firstKey.length;
        this.firstKey.push(first);
        this.keyCount.push(count);
    }

    // The bones' parents and curves; of several layers of movement, those of the one with the most curve nodes.
    private connect(file: FileBytes, connections: FbxNode) {
        // By the object: the bone a curve node moves, its curves of x, y and z, and how many a layer has; and all of those.
        const boneMoved: int[] = [];
        const curves: int[] = [];
        const inLayer: int[] = [];
        const layers: int[] = [];
        const layered: int[] = [];
        const node = new FbxNode();
        let at = connections.children;
        while (at < connections.end && node.read(file, at)) {
            const child = this.objectOf(file, node, 1);
            const parent = this.objectOf(file, node, 2);
            while (boneMoved.length < this.boneOf.length) {
                boneMoved.push(-1);
                inLayer.push(0);
                for (let i = 0; i < 3; i++) {
                    curves.push(-1);
                }
            }
            const whole = node.isText(file, 0, "OO");
            if (this.boneOf[child] >= 0 && this.boneOf[parent] >= 0 && whole) {
                this.parents[this.boneOf[child]] = this.boneOf[parent];
            } else if (this.kindOf[child] != 0 && this.boneOf[parent] >= 0) {
                boneMoved[child] = this.boneOf[parent];
            } else if (this.kindOf[child] != 0 && whole) {
                layers.push(parent);
                layered.push(child);
                inLayer[parent] = inLayer[parent] + 1;
            } else if (this.kindOf[parent] != 0 && this.curveOf[child] >= 0) {
                for (let i = 0; i < 3; i++) {
                    if (node.isText(file, 3, i == 0 ? "d|X" : i == 1 ? "d|Y" : "d|Z")) {
                        curves[parent * 3 + i] = this.curveOf[child];
                    }
                }
            }
            at = node.end;
        }
        let layer: int = -1;
        for (const l of layers) {
            layer = layer < 0 || inLayer[l] > inLayer[layer] ? l : layer;
        }
        for (let n = 0; n < layered.length; n++) {
            const object = layered[n];
            const bone = boneMoved[object];
            const kind = this.kindOf[object];
            if (layers[n] != layer || bone < 0 || kind == OTHER) {
                continue;
            }
            for (let i = 0; i < 3; i++) {
                const curve = curves[object * 3 + i];
                if (kind == MOVES) {
                    this.moves[bone * 3 + i] = curve;
                } else {
                    this.turns[bone * 3 + i] = curve;
                }
                if (curve >= 0) {
                    const start = this.times[this.firstKey[curve]];
                    const end = this.times[this.firstKey[curve] + this.keyCount[curve] - 1];
                    this.first = start < this.first ? start : this.first;
                    this.last = end > this.last ? end : this.last;
                }
            }
        }
    }

    private turned(bone: int, degrees: number[]): number[] {
        const at = bone * 4;
        const q = euler(degrees, this.orders[bone]);
        turnAfter(q, 0, this.before, at, q, 0);
        turnAfter(q, 0, q, 0, this.behind, at);
        return q;
    }

    private addRotations(bone: int) {
        this.firstTurn.push(this.turnTimes.length);
        // The keys of its curves that haven't come.
        const next: int[] = [0, 0, 0];
        const degrees: number[] = [this.degrees[bone * 3], this.degrees[bone * 3 + 1], this.degrees[bone * 3 + 2]];
        let count: int = 0;
        while (true) {
            let time = 1.0e30;
            for (let i = 0; i < 3; i++) {
                const curve = this.turns[bone * 3 + i];
                if (curve >= 0 && next[i] < this.keyCount[curve]) {
                    const key = this.times[this.firstKey[curve] + next[i]];
                    time = key < time ? key : time;
                }
            }
            if (time == 1.0e30) {
                break;
            }
            for (let i = 0; i < 3; i++) {
                const curve = this.turns[bone * 3 + i];
                if (curve >= 0) {
                    degrees[i] = this.valueAt(curve, time);
                    while (next[i] < this.keyCount[curve] && this.times[this.firstKey[curve] + next[i]] <= time) {
                        next[i] = next[i] + 1;
                    }
                }
            }
            this.turnTimes.push(time);
            for (const v of this.turned(bone, degrees)) {
                this.rotations.push(v);
            }
            count++;
        }
        this.turnCount.push(count);
        if (count == 0) {
            // As it is without the movement.
            this.turnTimes.push(0.0);
            for (const v of this.turned(bone, degrees)) {
                this.rotations.push(v);
            }
        }
    }

    // A curve's, straight between its keys.
    private valueAt(curve: int, time: number): number {
        const first = this.firstKey[curve];
        const count = this.keyCount[curve];
        const next = laterThan(this.times, first, count, time);
        if (next == 0) {
            return this.values[first];
        }
        const at = first + next - 1;
        if (next == count) {
            return this.values[at];
        }
        return this.values[at] + (this.values[at + 1] - this.values[at]) * (time - this.times[at]) / (this.times[at + 1] - this.times[at]);
    }

    // A bone's at a time, to local at at.
    private rotationAt(bone: int, time: number, at: int) {
        const first = this.firstTurn[bone];
        const count = this.turnCount[bone];
        const next = laterThan(this.turnTimes, first, count, time);
        const a = (first + (next > 0 ? next - 1 : 0)) * 4;
        if (next == 0 || next == count) {
            for (let i = 0; i < 4; i++) {
                this.local[at + i] = this.rotations[a + i];
            }
            return;
        }
        const start = this.turnTimes[first + next - 1];
        const t = (time - start) / (this.turnTimes[first + next] - start);
        let along = 0.0;
        for (let i = 0; i < 4; i++) {
            along += this.rotations[a + i] * this.rotations[a + 4 + i];
        }
        const sign = along < 0.0 ? -1.0 : 1.0;
        along *= sign;
        let u = 1.0 - t;
        let v = t;
        if (along < 0.9995) {
            const angle = Math.acos(along);
            u = Math.sin((1.0 - t) * angle) / Math.sin(angle);
            v = Math.sin(t * angle) / Math.sin(angle);
        }
        for (let i = 0; i < 4; i++) {
            this.local[at + i] = u * this.rotations[a + i] + v * sign * this.rotations[a + 4 + i];
        }
        normalize(this.local, at);
    }

    // The bones' order.
    private sort() {
        const placed: int[] = [];
        for (let i = 0; i < this.names.length; i++) {
            placed.push(0);
        }
        let before: int = -1;
        while (this.order.length > before && this.order.length < this.names.length) {
            before = this.order.length;
            for (let i = 0; i < this.names.length; i++) {
                if (placed[i] == 0 && (this.parents[i] < 0 || placed[this.parents[i]] != 0)) {
                    placed[i] = 1;
                    this.order.push(i);
                }
            }
        }
        if (this.order.length < this.names.length) {
            throw new Error("its skeleton is broken");
        }
    }
}
