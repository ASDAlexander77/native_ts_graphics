// The skirts of a character's clothes as cloth: what skirt_motion.ts moves, and how the file's vertices follow it. A garment is a
// skirt if it goes around both legs together. It gets a net of points about SPACING apart, on the surface; its vertices, and the
// trims on it, go where the net does. A layer that ends below the waist is sewn to the one it's closest to there.
//
// Imported with `import { SkirtCloth } from "./skirt_cloth";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { BufferHandle, CommandList } from "../../core/donut";
import { GltfCharacter } from "./gltf_character";
import { CharacterMesh, FLOATS, NORMAL, PlaceTable, WEIGHTS, bodyPart, sortedOrder } from "./character_mesh";
import { floatZeros } from "./drawn_surface";

// The points a place follows; a bone's floats: its origin and three axes, where it begins and ends along the first, and how far
// out it goes by HEIGHTS and LONGITUDES.
export const NEIGHBORS: int = 8;
export const LONGITUDES: int = 24;
export const HEIGHTS: int = 16;
export const BONE_FLOATS: int = 14 + LONGITUDES * HEIGHTS;
const BONES: int = 8;
const FIRST_RADIUS: int = 14;

const SPACING = 0.022;
// How far around a place the points it follows are.
const AROUND = 2.1 * SPACING;
// The heights over and under the hip joints that a skirt is held at and free from.
const HELD = 0.09;
const FREE = -0.05;
// Trims no further from a skirt than this are on it.
const TRIM = 0.012;
// How far apart two layers are at most to be kept in order.
const LAYERS = 0.03;
// The stiffness of the net's links along it, and across two of its triangles, where the cloth bends.
const STRETCH = 0.85;
const BEND = 0.12;

const FAR = 1.0e30;
// For two or three of the spots' or the net's points in one number.
const EDGE_BASE = 16777216.0;
const FACE_BASE = 131072.0;
// Runs of vertices no further apart than this are uploaded as one.
const RUN_GAP: int = 4096;
// Floats of a vertex's morph: what to add to its position and normal.
const MORPH_FLOATS: int = 6;

// What's closest first, and of the same the least number.
@final
class Queue {
    size: int = 0;
    private keys: number[] = [];
    private items: int[] = [];

    push(key: number, item: int) {
        let at: int = this.size;
        if (at == this.keys.length) {
            this.keys.push(key);
            this.items.push(item);
        }
        this.size++;
        while (at > 0) {
            const up: int = (at - 1 - (at - 1) % 2) / 2;
            if (!this.isBefore(key, item, up)) {
                break;
            }
            this.keys[at] = this.keys[up];
            this.items[at] = this.items[up];
            at = up;
        }
        this.keys[at] = key;
        this.items[at] = item;
    }

    topKey(): number {
        return this.keys[0];
    }

    topItem(): int {
        return this.items[0];
    }

    pop() {
        this.size--;
        const key = this.keys[this.size];
        const item = this.items[this.size];
        let at: int = 0;
        while (2 * at + 1 < this.size) {
            let down: int = 2 * at + 1;
            if (down + 1 < this.size && this.isBefore(this.keys[down + 1], this.items[down + 1], down)) {
                down++;
            }
            if (this.isBefore(key, item, down)) {
                break;
            }
            this.keys[at] = this.keys[down];
            this.items[at] = this.items[down];
            at = down;
        }
        this.keys[at] = key;
        this.items[at] = item;
    }

    private isBefore(key: number, item: int, other: int): boolean {
        return key < this.keys[other] || (key == this.keys[other] && item < this.items[other]);
    }
}

// A place on the net: points and how much of each, and how far off the net it is, along its normal.
@final
class NetPlace {
    points: int[] = [0, 0, 0, 0, 0, 0, 0, 0];
    weights: number[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    height = 0.0;
}

function smooth(t: number): number {
    const s = t < 0.0 ? 0.0 : t > 1.0 ? 1.0 : t;
    return s * s * (3.0 - 2.0 * s);
}

function rounded(value: number): number {
    return value < 0.0 ? -Math.floor(0.5 - value) : Math.floor(value + 0.5);
}

function cross(a: number[], b: number[]): number[] {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: number[], b: number[]): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function unit(a: number[]): number[] {
    const length = Math.sqrt(dot(a, a));
    return length > 1.0e-12 ? [a[0] / length, a[1] / length, a[2] / length] : [0.0, 1.0, 0.0];
}

// Makes the vectors of an array, 3 floats each, 1 long.
function makeUnits(v: f32[]) {
    for (let k = 0; k < v.length; k += 3) {
        const x: number = v[k];
        const y: number = v[k + 1];
        const z: number = v[k + 2];
        const length = Math.sqrt(x * x + y * y + z * z);
        const isLong = length > 1.0e-12;
        v[k] = isLong ? x / length : 0.0;
        v[k + 1] = isLong ? y / length : 1.0;
        v[k + 2] = isLong ? z / length : 0.0;
    }
}

// The normals of places by the triangles between them, places' numbers in threes.
function findNormals(places: f32[], triangles: int[], normals: f32[]) {
    for (let k = 0; k < normals.length; k++) {
        normals[k] = 0.0;
    }
    for (let t = 0; t < triangles.length; t += 3) {
        const a = triangles[t] * 3;
        const b = triangles[t + 1] * 3;
        const c = triangles[t + 2] * 3;
        const ux: number = places[b] - places[a];
        const uy: number = places[b + 1] - places[a + 1];
        const uz: number = places[b + 2] - places[a + 2];
        const vx: number = places[c] - places[a];
        const vy: number = places[c + 1] - places[a + 1];
        const vz: number = places[c + 2] - places[a + 2];
        const x = uy * vz - uz * vy;
        const y = uz * vx - ux * vz;
        const z = ux * vy - uy * vx;
        for (let k = 0; k < 3; k++) {
            const i = triangles[t + k] * 3;
            normals[i] = normals[i] + x;
            normals[i + 1] = normals[i + 1] + y;
            normals[i + 2] = normals[i + 2] + z;
        }
    }
    makeUnits(normals);
}

// The skins' joints, one after the other as in the rig's palette: their nodes' names and where they are in the file's pose.
@final
class Joints {
    names: string[] = [];
    places: number[] = [];
    // Each skin's first, and after the last how many there are.
    firsts: int[] = [];
    // bodyPart's.
    parts: int[] = [];

    constructor(character: GltfCharacter) {
        const skins = character.getCount(GltfCharacterCount.Skins);
        for (let s = 0; s < skins; s++) {
            this.firsts.push(this.names.length);
            const count = character.getSkinJointCount(s);
            const nodes: int[] = [0];
            const m: f32[] = [0.0];
            for (let i = 1; i < count; i++) {
                nodes.push(0);
            }
            for (let i = 1; i < count * 16; i++) {
                m.push(0.0);
            }
            character.copySkin(s, Ref(nodes[0]), Ref(m[0]));
            for (let j = 0; j < count; j++) {
                const name = character.getNodeName(nodes[j]);
                this.parts.push(bodyPart(name));
                this.names.push(name);
                // A joint is where the inverse of its bind matrix takes the origin.
                const at = j * 16;
                const size: number = m[at] * m[at] + m[at + 1] * m[at + 1] + m[at + 2] * m[at + 2];
                for (let d = 0; d < 3; d++) {
                    const k = at + d * 4;
                    this.places.push(-(m[k] * m[at + 12] + m[k + 1] * m[at + 13] + m[k + 2] * m[at + 14]) / size);
                }
            }
        }
        this.firsts.push(this.names.length);
    }

    // By its name in either skeleton; -1 for none.
    find(mixamo: string, unreal: string): int {
        for (let i = 0; i < this.names.length; i++) {
            const name = this.names[i];
            if (name == unreal || name == `mixamorig${mixamo}` || name == `mixamorig:${mixamo}`) {
                return i;
            }
        }
        return -1;
    }

    place(joint: int): number[] {
        return [this.places[joint * 3], this.places[joint * 3 + 1], this.places[joint * 3 + 2]];
    }
}

// Finds the skirts and lays the net. A spot is a place of a garment (the file's vertices there are one), a sheet the spots that
// triangles join.
@final
class Tailor {
    joints: Joints;
    hip = 0.0;
    private meshes: CharacterMesh[] = [];
    // By mesh, its vertices that triangles use in the order those do, their spots, and where its first is among all of them; -1
    // for meshes that are nowhere near.
    private used: int[] = [];
    private spotOf: int[] = [];
    private firstUsed: int[] = [];
    // By mesh and index, the vertices' places in those.
    private corners: int[] = [];
    private firstCorner: int[] = [];

    private spotCount: int = 0;
    private places: f32[] = [];
    private spotJoints: int[] = [];
    private spotWeights: f32[] = [];
    private sheetOf: int[] = [];
    private neighbors: int[] = [];
    private firstNeighbor: int[] = [];

    private sheetCount: int = 0;
    private lows: number[] = [];
    private highs: number[] = [];
    private isSkirt: int[] = [];
    private isTrim: int[] = [];
    private sheetMesh: int[] = [];

    // The points' spots; by spot the closest point and how far away it is, and a list of those around it.
    private points: int[] = [];
    private away: f32[] = [];
    private owner: int[] = [];
    private aroundFirst: int[] = [];
    private aroundNext: int[] = [];
    private aroundPoint: int[] = [];
    private aroundDistance: number[] = [];
    // For a point's walk over the spots: which one's has been there, and how far that was.
    private reachedBy: int[] = [];
    private reached: f32[] = [];
    private queue: Queue = new Queue();
    private pointPlaces: f32[] = [];
    private pointNormals: f32[] = [];

    // The skirts' spots by cells LAYERS wide.
    private cells: PlaceTable = new PlaceTable();
    private cellFirst: int[] = [];
    private cellLast: int[] = [];
    private cellNext: int[] = [];

    constructor(character: GltfCharacter) {
        this.joints = new Joints(character);
    }

    // False if there are no skirts, or the skeleton isn't Mixamo's or Unreal's.
    make(character: GltfCharacter, cloth: SkirtCloth): boolean {
        const j = this.joints;
        const starts: int[] = [j.find("Hips", "pelvis"), j.find("Spine", "spine_01"), j.find("Spine1", "spine_03"),
            j.find("Spine2", "spine_05"), j.find("LeftUpLeg", "thigh_l"), j.find("RightUpLeg", "thigh_r"),
            j.find("LeftLeg", "calf_l"), j.find("RightLeg", "calf_r")];
        const ends: int[] = [starts[1], starts[2], starts[3], j.find("Neck", "neck_01"), starts[6], starts[7],
            j.find("LeftFoot", "foot_l"), j.find("RightFoot", "foot_r")];
        for (let b = 0; b < BONES; b++) {
            if (starts[b] < 0 || ends[b] < 0) {
                return false;
            }
        }
        const left = j.place(starts[4]);
        const right = j.place(starts[5]);
        const thigh: number[] = [0.5 * (left[0] + right[0]), 0.5 * (left[1] + right[1]), 0.5 * (left[2] + right[2])];
        this.hip = thigh[1];
        for (let d = 0; d < character.getCount(GltfCharacterCount.Draws); d++) {
            const mesh = new CharacterMesh(character, d);
            if (mesh.skin >= 0) {
                mesh.readVertices(character);
                this.meshes.push(mesh);
            }
        }
        this.findSheets();
        if (!this.findSkirts(thigh, j.place(ends[6])[1])) {
            return false;
        }
        this.layPoints();
        this.linkPoints(cloth);
        this.fillCells();
        const trimmed = this.findTrims();
        const kept = this.keepSpots(cloth, trimmed);
        this.holdPoints(cloth, kept);
        this.measureBody(cloth, kept, starts, ends);
        cloth.hipJoint = starts[0];
        cloth.hip = this.hip;
        return true;
    }

    private findSheets() {
        const edges: int[] = [];
        for (let p = 0; p < this.meshes.length; p++) {
            const mesh = this.meshes[p];
            this.firstCorner.push(this.corners.length);
            const first: int = this.used.length;
            const place: int[] = [];
            for (let i = 0; i < mesh.vertexCount; i++) {
                place.push(-1);
            }
            let low = FAR;
            let high = -FAR;
            for (const index of mesh.indices) {
                if (place[index] < 0) {
                    place[index] = this.used.length - first;
                    this.used.push(index);
                    const y: number = mesh.floats[index * FLOATS + 1];
                    low = y < low ? y : low;
                    high = y > high ? y : high;
                }
                this.corners.push(place[index]);
            }
            // Whether it may be a skirt, or on one, by how high it is.
            const isNear = low <= this.hip + HELD && high >= this.hip - 0.3;
            this.firstUsed.push(first);
            const firstSpot = this.spotCount;
            const welded = new PlaceTable();
            for (let u = first; u < this.used.length; u++) {
                if (!isNear) {
                    this.spotOf.push(-1);
                    continue;
                }
                const at = this.used[u] * FLOATS;
                const known = welded.count;
                const spot = welded.add(rounded(mesh.floats[at] * 100000.0), rounded(mesh.floats[at + 1] * 100000.0),
                    rounded(mesh.floats[at + 2] * 100000.0));
                this.spotOf.push(firstSpot + spot);
                if (spot < known) {
                    continue;
                }
                this.spotCount++;
                for (let d = 0; d < 3; d++) {
                    this.places.push(mesh.floats[at + d]);
                }
                for (let k = 0; k < 4; k++) {
                    this.spotJoints.push(this.joints.firsts[mesh.skin] + mesh.joints[this.used[u] * 4 + k]);
                    this.spotWeights.push(mesh.floats[at + WEIGHTS + k]);
                }
            }
            if (!isNear) {
                continue;
            }
            const root: int[] = [];
            for (let i = firstSpot; i < this.spotCount; i++) {
                root.push(i - firstSpot);
            }
            for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
                for (let k = 0; k < 3; k++) {
                    const a = this.spotAt(p, t + k);
                    const b = this.spotAt(p, t + (k + 1) % 3);
                    root[this.top(root, a - firstSpot)] = this.top(root, b - firstSpot);
                    edges.push(a);
                    edges.push(b);
                }
            }
            const sheetAt: int[] = [];
            for (let i = 0; i < root.length; i++) {
                sheetAt.push(-1);
            }
            for (let i = firstSpot; i < this.spotCount; i++) {
                const y: number = this.places[i * 3 + 1];
                const top = this.top(root, i - firstSpot);
                if (sheetAt[top] < 0) {
                    sheetAt[top] = this.sheetCount;
                    this.sheetCount++;
                    this.sheetMesh.push(p);
                    this.lows.push(y);
                    this.highs.push(y);
                    this.isSkirt.push(0);
                    this.isTrim.push(0);
                }
                const sheet = sheetAt[top];
                this.sheetOf.push(sheet);
                this.lows[sheet] = y < this.lows[sheet] ? y : this.lows[sheet];
                this.highs[sheet] = y > this.highs[sheet] ? y : this.highs[sheet];
            }
        }
        // The other ends of the edges from each spot, one after the other.
        const counts: int[] = [];
        for (let i = 0; i <= this.spotCount; i++) {
            this.firstNeighbor.push(0);
            counts.push(0);
        }
        for (const spot of edges) {
            this.firstNeighbor[spot + 1]++;
            this.neighbors.push(0);
        }
        for (let i = 0; i < this.spotCount; i++) {
            this.firstNeighbor[i + 1] += this.firstNeighbor[i];
        }
        for (let e = 0; e < edges.length; e++) {
            const spot = edges[e];
            this.neighbors[this.firstNeighbor[spot] + counts[spot]] = edges[e % 2 == 0 ? e + 1 : e - 1];
            counts[spot]++;
        }
    }

    // The spot of a mesh's index, -1 if the mesh is nowhere near.
    private spotAt(mesh: int, index: int): int {
        return this.spotOf[this.firstUsed[mesh] + this.corners[this.firstCorner[mesh] + index]];
    }

    private top(root: int[], from: int): int {
        let i = from;
        while (root[i] != i) {
            root[i] = root[root[i]];
            i = root[i];
        }
        return i;
    }

    private findSkirts(thigh: number[], ankle: number): boolean {
        // Goes from side to side ahead of and behind where the legs meet: trousers have nothing there, or, if they're tight and the
        // legs touch, a surface for each leg. Loose ones, as pyjamas, may meet lower, so what's long is looked at lower.
        const ahead: int[] = [];
        const behind: int[] = [];
        for (let s = 0; s < this.sheetCount; s++) {
            ahead.push(0);
            behind.push(0);
        }
        for (let i = 0; i < this.spotCount; i++) {
            const sheet = this.sheetOf[i];
            const isLong = this.lows[sheet] < this.hip - 0.3;
            const y = this.places[i * 3 + 1] - thigh[1];
            const z = this.places[i * 3 + 2] - thigh[2];
            if (y > (isLong ? -0.17 : -0.1) || y < (isLong ? -0.3 : -0.2) || this.places[i * 3] > thigh[0] || Math.abs(z) <= 0.05) {
                continue;
            }
            for (let n = this.firstNeighbor[i]; n < this.firstNeighbor[i + 1]; n++) {
                if (this.places[this.neighbors[n] * 3] > thigh[0]) {
                    if (z > 0.0) {
                        ahead[sheet] = 1;
                    } else {
                        behind[sheet] = 1;
                    }
                }
            }
        }
        let any = false;
        for (let s = 0; s < this.sheetCount; s++) {
            if (ahead[s] == 1 && behind[s] == 1 && this.highs[s] > this.hip - 0.12 && this.lows[s] > ankle) {
                this.isSkirt[s] = 1;
                any = true;
            }
        }
        return any;
    }

    // Points over the skirts, no two closer than SPACING along the surface; the edges first, to have their shape.
    private layPoints() {
        for (let i = 0; i < this.spotCount; i++) {
            this.away.push(FAR);
            this.owner.push(-1);
            this.aroundFirst.push(-1);
            this.reachedBy.push(-1);
            this.reached.push(0.0);
        }
        const spotsOf: int[][] = [];
        for (let s = 0; s < this.sheetCount; s++) {
            spotsOf.push([]);
        }
        for (let i = 0; i < this.spotCount; i++) {
            if (this.isSkirt[this.sheetOf[i]] == 1) {
                spotsOf[this.sheetOf[i]].push(i);
            }
        }
        for (let s = 0; s < this.sheetCount; s++) {
            if (this.isSkirt[s] == 0) {
                continue;
            }
            const p = this.sheetMesh[s];
            const keys: number[] = [];
            for (let t = 0; t + 2 < this.meshes[p].indices.length; t += 3) {
                for (let k = 0; k < 3; k++) {
                    const a = this.spotAt(p, t + k);
                    const b = this.spotAt(p, t + (k + 1) % 3);
                    if (a != b && this.sheetOf[a] == s) {
                        keys.push(a < b ? a * EDGE_BASE + b : b * EDGE_BASE + a);
                    }
                }
            }
            const order = sortedOrder(keys);
            for (let k = 0; k < order.length; k++) {
                const key = keys[order[k]];
                // An edge of the sheet is one triangle's.
                if ((k > 0 && keys[order[k - 1]] == key) || (k + 1 < order.length && keys[order[k + 1]] == key)) {
                    continue;
                }
                const a = Math.floor(key / EDGE_BASE);
                this.addPoint(<int>a);
                this.addPoint(<int>(key - a * EDGE_BASE));
            }
            for (let k = 0; k < spotsOf[s].length; k++) {
                this.addPoint(spotsOf[s][k]);
            }
        }
        for (const spot of this.points) {
            for (let d = 0; d < 3; d++) {
                this.pointPlaces.push(this.places[spot * 3 + d]);
                this.pointNormals.push(0.0);
            }
        }
    }

    // If there's none close, and finds the spots around it.
    private addPoint(from: int) {
        if (this.away[from] < SPACING) {
            return;
        }
        const point: int = this.points.length;
        this.points.push(from);
        this.queue.push(0.0, from);
        this.reachedBy[from] = point;
        this.reached[from] = 0.0;
        while (this.queue.size > 0) {
            const distance = this.queue.topKey();
            const i = this.queue.topItem();
            this.queue.pop();
            if (distance > this.reached[i]) {
                continue;
            }
            this.aroundNext.push(this.aroundFirst[i]);
            this.aroundFirst[i] = this.aroundPoint.length;
            this.aroundPoint.push(point);
            this.aroundDistance.push(distance);
            if (distance < this.away[i]) {
                this.away[i] = distance;
                this.owner[i] = point;
            }
            for (let k = this.firstNeighbor[i]; k < this.firstNeighbor[i + 1]; k++) {
                const n = this.neighbors[k];
                // As a 32-bit float, for what's reached to compare with it.
                const next = Math.fround(distance + this.distance(n, i));
                if (next < AROUND && (this.reachedBy[n] != point || next < this.reached[n])) {
                    this.reachedBy[n] = point;
                    this.reached[n] = next;
                    this.queue.push(next, n);
                }
            }
        }
    }

    private distance(a: int, b: int): number {
        const x: number = this.places[a * 3] - this.places[b * 3];
        const y: number = this.places[a * 3 + 1] - this.places[b * 3 + 1];
        const z: number = this.places[a * 3 + 2] - this.places[b * 3 + 2];
        return Math.sqrt(x * x + y * y + z * z);
    }

    private pointDistance(a: int, b: int): number {
        return this.distance(this.points[a], this.points[b]);
    }

    // The net's triangles are those of the surface that have three points closest to their corners; its links are their edges, and
    // what's across those.
    private linkPoints(cloth: SkirtCloth) {
        const keys: number[] = [];
        const faces: int[] = [];
        for (let p = 0; p < this.meshes.length; p++) {
            const count: int = this.meshes[p].indices.length;
            for (let t = 0; t + 2 < count && this.spotAt(p, 0) >= 0; t += 3) {
                const a = this.owner[this.spotAt(p, t)];
                const b = this.owner[this.spotAt(p, t + 1)];
                const c = this.owner[this.spotAt(p, t + 2)];
                if (a < 0 || b < 0 || c < 0 || a == b || b == c || c == a) {
                    continue;
                }
                const least = a < b ? (a < c ? a : c) : b < c ? b : c;
                const most = a > b ? (a > c ? a : c) : b > c ? b : c;
                keys.push((least * FACE_BASE + (a + b + c - least - most)) * FACE_BASE + most);
                faces.push(a);
                faces.push(b);
                faces.push(c);
            }
        }
        const order = sortedOrder(keys);
        const edges: number[] = [];
        const across: int[] = [];
        for (let n = 0; n < order.length; n++) {
            if (n > 0 && keys[order[n - 1]] == keys[order[n]]) {
                continue;
            }
            const f = order[n] * 3;
            for (let k = 0; k < 3; k++) {
                cloth.triangles.push(faces[f + k]);
            }
            for (let k = 0; k < 3; k++) {
                const a = faces[f + k];
                const b = faces[f + (k + 1) % 3];
                edges.push(a < b ? a * EDGE_BASE + b : b * EDGE_BASE + a);
                across.push(faces[f + (k + 2) % 3]);
            }
        }
        findNormals(this.pointPlaces, cloth.triangles, this.pointNormals);
        const edgeOrder = sortedOrder(edges);
        const linked = new PlaceTable();
        for (const e of edgeOrder) {
            const known = linked.count;
            const key = edges[e];
            const a: int = <int>Math.floor(key / EDGE_BASE);
            const b: int = <int>(key - a * EDGE_BASE);
            if (linked.add(a, b, 0.0) == known) {
                this.addLink(cloth, a, b, STRETCH);
            }
        }
        for (let k = 0; k + 1 < edgeOrder.length; k++) {
            const key = edges[edgeOrder[k]];
            // Two triangles have it.
            if (edges[edgeOrder[k + 1]] != key || (k > 0 && edges[edgeOrder[k - 1]] == key)
                || (k + 2 < edgeOrder.length && edges[edgeOrder[k + 2]] == key)) {
                continue;
            }
            const a = across[edgeOrder[k]];
            const b = across[edgeOrder[k + 1]];
            const known = linked.count;
            if (a != b && linked.add(a < b ? a : b, a < b ? b : a, 0.0) == known) {
                this.addLink(cloth, a < b ? a : b, a < b ? b : a, BEND);
            }
        }
    }

    private addLink(cloth: SkirtCloth, a: int, b: int, stiffness: number) {
        cloth.links.push(a);
        cloth.links.push(b);
        cloth.lengths.push(this.pointDistance(a, b));
        cloth.stiffness.push(stiffness);
    }

    // Where a place is among the points around a spot: the weights with which the points' own places make up the closest place to
    // this one in the net, by moving least squares of the first degree, so a net that's turned or stretched takes the cloth along as
    // it is.
    private locate(at: number[], spot: int): NetPlace {
        // The closest NEIGHBORS, by insertion.
        const points: int[] = [];
        const distances: number[] = [];
        for (let e = this.aroundFirst[spot]; e >= 0; e = this.aroundNext[e]) {
            const distance = this.aroundDistance[e];
            const point = this.aroundPoint[e];
            let k: int = points.length;
            if (k < NEIGHBORS) {
                points.push(point);
                distances.push(distance);
            } else if (distance < distances[k - 1] || (distance == distances[k - 1] && point < points[k - 1])) {
                k--;
            } else {
                continue;
            }
            while (k > 0 && (distance < distances[k - 1] || (distance == distances[k - 1] && point < points[k - 1]))) {
                points[k] = points[k - 1];
                distances[k] = distances[k - 1];
                k--;
            }
            points[k] = point;
            distances[k] = distance;
        }
        const kernel: number[] = [];
        const sum: number[] = [0.0, 0.0, 0.0];
        for (let i = 0; i < points.length; i++) {
            const share = distances[i] / AROUND;
            const t = share < 0.999 ? share : 0.999;
            kernel.push((1.0 - t * t) * (1.0 - t * t));
            for (let d = 0; d < 3; d++) {
                sum[d] += this.pointNormals[points[i] * 3 + d] * kernel[i];
            }
        }
        const normal = unit(sum);
        const up: number[] = Math.abs(normal[1]) < 0.9 ? [0.0, 1.0, 0.0] : [1.0, 0.0, 0.0];
        const side = unit(cross(normal, up));
        const other = cross(normal, side);
        const m: number[] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.01, 0.0, 0.0, 0.0, 0.0, 0.01, 0.0];
        const rows: number[] = [];
        for (let i = 0; i < points.length; i++) {
            const k = points[i] * 3;
            const way: number[] = [this.pointPlaces[k] - at[0], this.pointPlaces[k + 1] - at[1], this.pointPlaces[k + 2] - at[2]];
            rows.push(1.0);
            rows.push(dot(way, side) / SPACING);
            rows.push(dot(way, other) / SPACING);
            for (let r = 0; r < 3; r++) {
                for (let c = 0; c < 3; c++) {
                    m[r * 4 + c] += kernel[i] * rows[i * 3 + r] * rows[i * 3 + c];
                }
            }
        }
        for (let r = 0; r < 3; r++) {
            for (let o = 0; o < 3; o++) {
                if (o != r && Math.abs(m[r * 5]) > 1.0e-12) {
                    const f = m[o * 4 + r] / m[r * 5];
                    for (let c = 0; c < 4; c++) {
                        m[o * 4 + c] -= f * m[r * 4 + c];
                    }
                }
            }
        }
        const out = new NetPlace();
        let total = 0.0;
        for (let i = 0; i < points.length; i++) {
            let weight = 0.0;
            for (let r = 0; r < 3; r++) {
                weight += Math.abs(m[r * 5]) > 1.0e-12 ? m[r * 4 + 3] / m[r * 5] * rows[i * 3 + r] : 0.0;
            }
            out.points[i] = points[i];
            out.weights[i] = weight * kernel[i];
            total += out.weights[i];
        }
        for (let i = 0; i < points.length; i++) {
            out.weights[i] /= total;
        }
        const middle = this.blend(this.pointPlaces, out);
        out.height = dot([at[0] - middle[0], at[1] - middle[1], at[2] - middle[2]], unit(this.blend(this.pointNormals, out)));
        return out;
    }

    private blend(values: f32[], place: NetPlace): number[] {
        const sum: number[] = [0.0, 0.0, 0.0];
        for (let i = 0; i < NEIGHBORS; i++) {
            for (let d = 0; d < 3; d++) {
                sum[d] += values[place.points[i] * 3 + d] * place.weights[i];
            }
        }
        return sum;
    }

    private placeOf(spot: int): number[] {
        return [this.places[spot * 3], this.places[spot * 3 + 1], this.places[spot * 3 + 2]];
    }

    private fillCells() {
        for (let i = 0; i < this.spotCount; i++) {
            this.cellNext.push(-1);
            if (this.isSkirt[this.sheetOf[i]] == 0) {
                continue;
            }
            const known = this.cells.count;
            const cell = this.cells.add(Math.floor(this.places[i * 3] / LAYERS), Math.floor(this.places[i * 3 + 1] / LAYERS),
                Math.floor(this.places[i * 3 + 2] / LAYERS));
            if (cell == known) {
                this.cellFirst.push(i);
                this.cellLast.push(i);
            } else {
                this.cellNext[this.cellLast[cell]] = i;
                this.cellLast[cell] = i;
            }
        }
    }

    // The closest spot of a skirt but one within a reach of LAYERS at most, -1 if there's none.
    private closest(at: int, notSheet: int, reach: number): int {
        const cx = Math.floor(this.places[at * 3] / LAYERS);
        const cy = Math.floor(this.places[at * 3 + 1] / LAYERS);
        const cz = Math.floor(this.places[at * 3 + 2] / LAYERS);
        let least = reach;
        let best: int = -1;
        for (let x = -1; x <= 1; x++) {
            for (let y = -1; y <= 1; y++) {
                for (let z = -1; z <= 1; z++) {
                    const cell = this.cells.find(cx + x, cy + y, cz + z);
                    for (let i: int = cell < 0 ? -1 : this.cellFirst[cell]; i >= 0; i = this.cellNext[i]) {
                        if (this.sheetOf[i] == notSheet) {
                            continue;
                        }
                        const distance = Math.fround(this.distance(i, at));
                        if (distance < least) {
                            least = distance;
                            best = i;
                        }
                    }
                }
            }
        }
        return best;
    }

    // A piece that is all close to a skirt goes with it. By spot of a trim, that of a skirt closest to it.
    private findTrims(): int[] {
        const onSkirt: int[] = [];
        for (let s = 0; s < this.sheetCount; s++) {
            this.isTrim[s] = this.isSkirt[s] == 0 && this.lows[s] <= this.hip + HELD ? 1 : 0;
        }
        for (let i = 0; i < this.spotCount; i++) {
            const sheet = this.sheetOf[i];
            onSkirt.push(this.isTrim[sheet] == 1 ? this.closest(i, -1, TRIM) : -1);
            if (onSkirt[i] < 0) {
                this.isTrim[sheet] = 0;
            }
        }
        return onSkirt;
    }

    private freedom(height: number): number {
        return smooth((this.hip + HELD - height) / (HELD - FREE));
    }

    // What's cloth from here on: by spot, its place there or -1.
    private keepSpots(cloth: SkirtCloth, onSkirt: int[]): int[] {
        const kept: int[] = [];
        for (let i = 0; i < this.spotCount; i++) {
            const sheet = this.sheetOf[i];
            if (this.isSkirt[sheet] == 0 && this.isTrim[sheet] == 0) {
                kept.push(-1);
                continue;
            }
            kept.push(cloth.freedoms.length);
            const at = this.placeOf(i);
            const place = this.locate(at, this.isTrim[sheet] == 1 ? onSkirt[i] : i);
            const middle = this.blend(this.pointPlaces, place);
            const raised = unit(this.blend(this.pointNormals, place));
            cloth.freedoms.push(this.freedom(at[1]));
            cloth.heights.push(place.height);
            for (let d = 0; d < 3; d++) {
                cloth.positions.push(at[d]);
                cloth.rests.push(at[d] - middle[d] - raised[d] * place.height);
            }
            for (let k = 0; k < 4; k++) {
                cloth.joints.push(this.spotJoints[i * 4 + k]);
                cloth.jointWeights.push(this.spotWeights[i * 4 + k]);
            }
            for (let k = 0; k < NEIGHBORS; k++) {
                cloth.netPoints.push(place.points[k]);
                cloth.netWeights.push(place.weights[k]);
            }
        }
        for (let p = 0; p < this.meshes.length; p++) {
            const mesh = this.meshes[p];
            const last: int = p + 1 < this.meshes.length ? this.firstUsed[p + 1] : this.used.length;
            for (let u = this.firstUsed[p]; u < last; u++) {
                const spot: int = this.spotOf[u] < 0 ? -1 : kept[this.spotOf[u]];
                if (spot < 0) {
                    continue;
                }
                const n = this.used[u] * FLOATS + NORMAL;
                const normal = unit([mesh.floats[n], mesh.floats[n + 1], mesh.floats[n + 2]]);
                cloth.vertices.push(mesh.baseVertex + this.used[u]);
                cloth.vertexSkins.push(mesh.skin);
                cloth.vertexSpots.push(spot);
                for (let d = 0; d < 3; d++) {
                    cloth.vertexNormals.push(normal[d]);
                }
            }
            for (let t = 0; t + 2 < mesh.indices.length && this.spotAt(p, 0) >= 0; t += 3) {
                const a = kept[this.spotAt(p, t)];
                const b = kept[this.spotAt(p, t + 1)];
                const c = kept[this.spotAt(p, t + 2)];
                if (a >= 0 && b >= 0 && c >= 0) {
                    cloth.faces.push(a);
                    cloth.faces.push(b);
                    cloth.faces.push(c);
                }
            }
        }
        return kept;
    }

    // What holds the points: the bones at the waist, the seams of a layer that ends below it, and the way along the cloth there.
    private holdPoints(cloth: SkirtCloth, kept: int[]) {
        const count: int = this.points.length;
        const held: int[] = [];
        const reach: number[] = [];
        for (let i = 0; i < count; i++) {
            const spot = this.points[i];
            const sheet = this.sheetOf[spot];
            const at = this.placeOf(spot);
            const free = this.freedom(at[1]);
            const other = this.closest(spot, sheet, LAYERS);
            let isHeld = free <= 0.0;
            if (this.highs[sheet] < this.hip + HELD && at[1] > this.highs[sheet] - 1.5 * SPACING && other >= 0) {
                const place = this.locate(at, other);
                cloth.seams.push(i);
                cloth.seamWeights.push(place.height);
                for (let k = 0; k < NEIGHBORS; k++) {
                    cloth.seams.push(place.points[k]);
                    cloth.seamWeights.push(place.weights[k]);
                }
                isHeld = true;
            } else if (!isHeld && other >= 0) {
                const point = this.owner[other];
                let side = 0.0;
                for (let d = 0; d < 3; d++) {
                    side += (at[d] - this.pointPlaces[point * 3 + d]) * this.pointNormals[point * 3 + d];
                }
                cloth.layers.push(i);
                cloth.layers.push(point);
                cloth.layerSides.push(side);
            }
            held.push(isHeld ? 1 : 0);
            reach.push(isHeld ? 0.0 : FAR);
            cloth.free.push(free);
            cloth.anchors.push(isHeld ? i : -1);
            cloth.pointSpots.push(kept[spot]);
        }
        // Each point's links along the net, in a list.
        const first: int[] = [];
        const next: int[] = [];
        for (let i = 0; i < count; i++) {
            first.push(-1);
        }
        for (let l = 0; l < cloth.lengths.length; l++) {
            for (let k = 0; k < 2; k++) {
                const point = cloth.links[l * 2 + k];
                const isAlong = cloth.stiffness[l] > 0.5;
                next.push(isAlong ? first[point] : -1);
                if (isAlong) {
                    first[point] = l * 2 + k;
                }
            }
        }
        for (let i = 0; i < count; i++) {
            if (held[i] == 1) {
                this.queue.push(0.0, i);
            }
        }
        while (this.queue.size > 0) {
            const distance = this.queue.topKey();
            const i = this.queue.topItem();
            this.queue.pop();
            if (distance > reach[i]) {
                continue;
            }
            for (let e = first[i]; e >= 0; e = next[e]) {
                const n = cloth.links[e % 2 == 0 ? e + 1 : e - 1];
                const way = distance + cloth.lengths[(e - e % 2) / 2];
                if (way < reach[n]) {
                    reach[n] = way;
                    cloth.anchors[n] = cloth.anchors[i];
                    this.queue.push(way, n);
                }
            }
        }
        for (let i = 0; i < count; i++) {
            cloth.reaches.push(cloth.anchors[i] < 0 ? 0.0 : reach[i]);
            if (held[i] == 1) {
                cloth.anchors[i] = -1;
            }
        }
    }

    // The body and what's worn on it, by the bones, as far out as they go.
    private measureBody(cloth: SkirtCloth, kept: int[], starts: int[], ends: int[]) {
        const bones = cloth.bones;
        for (let b = 0; b < BONES; b++) {
            const origin = this.joints.place(starts[b]);
            const end = this.joints.place(ends[b]);
            const way: number[] = [end[0] - origin[0], end[1] - origin[1], end[2] - origin[2]];
            const axis: number[] = b < 4 ? [0.0, 1.0, 0.0] : unit(way);
            const side = unit(cross(axis, [0.0, 0.0, 1.0]));
            const front = cross(side, axis);
            for (let d = 0; d < 3; d++) {
                bones.push(origin[d]);
            }
            for (let d = 0; d < 3; d++) {
                bones.push(axis[d]);
            }
            for (let d = 0; d < 3; d++) {
                bones.push(side[d]);
            }
            for (let d = 0; d < 3; d++) {
                bones.push(front[d]);
            }
            bones.push(b == 0 ? this.hip - 0.09 - origin[1] : b < 4 ? -0.03 : -0.02);
            bones.push(dot(way, axis) + 0.03);
            for (let k = 0; k < LONGITUDES * HEIGHTS; k++) {
                bones.push(0.0);
            }
            cloth.boneJoints.push(starts[b]);
        }
        for (let p = 0; p < this.meshes.length; p++) {
            const mesh = this.meshes[p];
            const firstJoint = this.joints.firsts[mesh.skin];
            const last: int = p + 1 < this.meshes.length ? this.firstUsed[p + 1] : this.used.length;
            for (let u = this.firstUsed[p]; u < last; u++) {
                if (this.spotOf[u] >= 0 && kept[this.spotOf[u]] >= 0) {
                    continue;
                }
                const vertex = this.used[u];
                const share: number[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
                for (let k = 0; k < 4; k++) {
                    const part = this.joints.parts[firstJoint + mesh.joints[vertex * 4 + k]];
                    if (part >= 0) {
                        share[part] += mesh.floats[vertex * FLOATS + WEIGHTS + k];
                    }
                }
                for (let b = 0; b < BONES; b++) {
                    if (share[b] >= 0.35) {
                        this.widen(bones, b * BONE_FLOATS, mesh.floats, vertex * FLOATS);
                    }
                }
            }
        }
        // What no vertex was close to, from around it.
        for (let b = 0; b < BONES; b++) {
            const first = b * BONE_FLOATS + FIRST_RADIUS;
            for (let pass = 0; pass < 4; pass++) {
                const before: number[] = [];
                for (let k = 0; k < LONGITUDES * HEIGHTS; k++) {
                    before.push(bones[first + k]);
                }
                for (let v = 0; v < HEIGHTS; v++) {
                    for (let u = 0; u < LONGITUDES; u++) {
                        if (before[v * LONGITUDES + u] > 0.0) {
                            continue;
                        }
                        const beside: number[] = [before[v * LONGITUDES + (u + 1) % LONGITUDES],
                            before[v * LONGITUDES + (u + LONGITUDES - 1) % LONGITUDES],
                            v + 1 < HEIGHTS ? before[(v + 1) * LONGITUDES + u] : 0.0, v > 0 ? before[(v - 1) * LONGITUDES + u] : 0.0];
                        let sum = 0.0;
                        let count = 0.0;
                        for (const radius of beside) {
                            if (radius > 0.0) {
                                sum += radius;
                                count += 1.0;
                            }
                        }
                        if (count > 0.0) {
                            bones[first + v * LONGITUDES + u] = sum / count;
                        }
                    }
                }
            }
        }
        for (const spot of this.points) {
            for (let b = 0; b < BONES; b++) {
                cloth.gaps.push(this.gapTo(bones, b * BONE_FLOATS, this.placeOf(spot)));
            }
        }
    }

    // How far along a bone a place is in heights, how far to its side and how far ahead of it.
    private besideBone(bones: f32[], bone: int, at: number[]): number[] {
        const out: number[] = [0.0, 0.0, 0.0];
        for (let axis = 0; axis < 3; axis++) {
            for (let d = 0; d < 3; d++) {
                out[axis] += (at[d] - bones[bone + d]) * bones[bone + 3 + axis * 3 + d];
            }
        }
        const low: number = bones[bone + 12];
        const high: number = bones[bone + 13];
        out[0] = (out[0] - low) / (high - low) * (HEIGHTS - 1.0);
        return out;
    }

    private widen(bones: f32[], bone: int, floats: f32[], vertex: int) {
        const at = this.besideBone(bones, bone, [floats[vertex], floats[vertex + 1], floats[vertex + 2]]);
        if (at[0] < -0.5 || at[0] > HEIGHTS - 0.5) {
            return;
        }
        const u: int = <int>rounded((Math.atan2(at[1], at[2]) / (2.0 * Math.PI) + 1.0) * LONGITUDES) % LONGITUDES;
        const v: int = <int>rounded(at[0]);
        if (v < 0 || v >= HEIGHTS) {
            return;
        }
        const k = bone + FIRST_RADIUS + v * LONGITUDES + u;
        const radius = Math.sqrt(at[1] * at[1] + at[2] * at[2]);
        if (radius > bones[k]) {
            bones[k] = radius;
        }
    }

    // How far a place is outside a bone, 1 if it isn't beside it.
    private gapTo(bones: f32[], bone: int, place: number[]): number {
        const at = this.besideBone(bones, bone, place);
        if (at[0] < 0.0 || at[0] > HEIGHTS - 1.0) {
            return 1.0;
        }
        const around = (Math.atan2(at[1], at[2]) / (2.0 * Math.PI) + 1.0) * LONGITUDES;
        const u: int = <int>Math.floor(around);
        const row: int = <int>Math.floor(at[0]);
        const v: int = row > HEIGHTS - 2 ? HEIGHTS - 2 : row;
        const fu = around - u;
        const fv = at[0] - v;
        const u0 = bone + FIRST_RADIUS + v * LONGITUDES + u % LONGITUDES;
        const u1 = bone + FIRST_RADIUS + v * LONGITUDES + (u + 1) % LONGITUDES;
        const radius = (bones[u0] * (1.0 - fu) + bones[u1] * fu) * (1.0 - fv)
            + (bones[u0 + LONGITUDES] * (1.0 - fu) + bones[u1 + LONGITUDES] * fu) * fv;
        return radius > 0.0 ? Math.sqrt(at[1] * at[1] + at[2] * at[2]) - radius : 1.0;
    }
}

@final
export class SkirtCloth {
    // How high the hip joints are in the file, and the one of the hips in the palette, which all the cloth's vertices are skinned by,
    // for deform to do the rest.
    hip = 0.0;
    hipJoint: int = 0;

    // The net's points: how free they are of the bones (0 to 1), and the held one each hangs from (-1: none), how far away at most.
    free: f32[] = [];
    anchors: int[] = [];
    reaches: f32[] = [];
    // Two points a link, its length and its stiffness.
    links: int[] = [];
    lengths: f32[] = [];
    stiffness: f32[] = [];
    // A point that's sewn to another layer and NEIGHBORS of that; how far off the net it is along its normal, and their weights.
    seams: int[] = [];
    seamWeights: f32[] = [];
    // A point and one of the layer over or under it, and on which side of that, and how far away, it is.
    layers: int[] = [];
    layerSides: f32[] = [];
    triangles: int[] = [];
    // The parts of the body the cloth stays off, BONE_FLOATS each, and their matrices in the palette; and how far each point is
    // outside each of them in the file.
    bones: f32[] = [];
    boneJoints: int[] = [];
    gaps: f32[] = [];

    // The spots, places of the garments: in the file, what they're skinned by there, where they are on the net and what that misses
    // them by.
    pointSpots: int[] = [];
    positions: f32[] = [];
    joints: int[] = [];
    jointWeights: f32[] = [];
    freedoms: f32[] = [];
    netPoints: int[] = [];
    netWeights: f32[] = [];
    heights: f32[] = [];
    rests: f32[] = [];
    // Three spots a triangle.
    faces: int[] = [];
    // The file's vertices that are cloth, their skins, spots and normals.
    vertices: int[] = [];
    vertexSkins: int[] = [];
    vertexSpots: int[] = [];
    vertexNormals: f32[] = [];

    // Runs of vertices, the first and how many, and what to add to those, MORPH_FLOATS each; and where a vertex's are.
    private runs: int[] = [];
    private morphs: f32[] = [];
    private morphOf: int[] = [];
    private spotNormals: f32[] = [];
    // The last deform's.
    private netNormals: f32[] = [];
    private places: f32[] = [];
    private normals: f32[] = [];

    // Finds the skirts among the clothes, and has their vertices go with the hips: before those are uploaded. False if there are
    // none.
    build(character: GltfCharacter): boolean {
        const tailor = new Tailor(character);
        if (!tailor.make(character, this)) {
            return false;
        }
        const range: int[] = [0, 0];
        character.copyMorphRange(Ref(range[0]));
        for (const vertex of this.vertices) {
            if (vertex >= range[0] && vertex < range[0] + range[1]) {
                // An expression moves it.
                return false;
            }
        }
        this.findRuns(range[0], range[1]);
        this.spotNormals = floatZeros(this.positions.length);
        findNormals(this.positions, this.faces, this.spotNormals);
        this.netNormals = floatZeros(this.free.length * 3);
        this.places = floatZeros(this.positions.length);
        this.normals = floatZeros(this.positions.length);
        // The hips of each vertex's own skin.
        const j = tailor.joints;
        const hips: int[] = [];
        for (let s = 0; s + 1 < j.firsts.length; s++) {
            let joint: int = 0;
            for (let i = j.firsts[s]; i < j.firsts[s + 1]; i++) {
                if (j.names[i] == j.names[this.hipJoint]) {
                    joint = i - j.firsts[s];
                    break;
                }
            }
            hips.push(joint);
        }
        for (let i = 0; i < this.vertices.length; i++) {
            character.setVertexJoint(this.vertices[i], hips[this.vertexSkins[i]]);
        }
        return true;
    }

    // The runs of the file's vertices to upload, none over those that expressions move.
    private findRuns(morphed: int, morphedCount: int) {
        const keys: number[] = [];
        for (const vertex of this.vertices) {
            keys.push(vertex);
            this.morphOf.push(0);
        }
        let run: int = -2;
        for (const i of sortedOrder(keys)) {
            const vertex = this.vertices[i];
            const end: int = run < 0 ? 0 : this.runs[run] + this.runs[run + 1];
            if (run < 0 || vertex > end + RUN_GAP || (morphedCount > 0 && end <= morphed && vertex >= morphed)) {
                run += 2;
                this.runs.push(vertex);
                this.runs.push(0);
            }
            const added = vertex + 1 - this.runs[run] - this.runs[run + 1];
            for (let k = 0; k < added * MORPH_FLOATS; k++) {
                this.morphs.push(0.0);
            }
            this.runs[run + 1] = vertex + 1 - this.runs[run];
            this.morphOf[i] = this.morphs.length - MORPH_FLOATS;
        }
    }

    // Writes what deform has found for the vertices into a buffer of MORPH_FLOATS for each of the character's.
    upload(commandList: CommandList, buffer: BufferHandle) {
        let at: int = 0;
        for (let r = 0; r < this.runs.length; r += 2) {
            const count = this.runs[r + 1] * MORPH_FLOATS;
            commandList.writeBufferAt(buffer, this.runs[r] * MORPH_FLOATS * 4, Ref(this.morphs[at]), count * 4);
            at += count;
        }
    }

    // Where the pose of the rig's palette has the points: 3 floats each.
    copyTargets(palette: f32[], to: f32[]) {
        for (let i = 0; i < this.pointSpots.length; i++) {
            this.skin(palette, this.pointSpots[i], this.positions, this.pointSpots[i] * 3, 1.0, to, i * 3);
        }
    }

    // A spot's skinning of a place (w 1) or a direction (w 0).
    private skin(palette: f32[], spot: int, from: f32[], at: int, w: number, to: f32[], out: int) {
        const vx: number = from[at];
        const vy: number = from[at + 1];
        const vz: number = from[at + 2];
        let x = 0.0;
        let y = 0.0;
        let z = 0.0;
        for (let j = spot * 4; j < spot * 4 + 4; j++) {
            const weight: number = this.jointWeights[j];
            if (weight == 0.0) {
                continue;
            }
            const m = this.joints[j] * 16;
            x += (palette[m] * vx + palette[m + 4] * vy + palette[m + 8] * vz + palette[m + 12] * w) * weight;
            y += (palette[m + 1] * vx + palette[m + 5] * vy + palette[m + 9] * vz + palette[m + 13] * w) * weight;
            z += (palette[m + 2] * vx + palette[m + 6] * vy + palette[m + 10] * vz + palette[m + 14] * w) * weight;
        }
        to[out] = x;
        to[out + 1] = y;
        to[out + 2] = z;
    }

    // Finds what takes the vertices to where the points are, or for an amount of 0 to where their bones have them.
    deform(palette: f32[], points: f32[], amount: number) {
        findNormals(points, this.triangles, this.netNormals);
        const h = this.hipJoint * 16;
        const h0: number = palette[h];
        const h1: number = palette[h + 1];
        const h2: number = palette[h + 2];
        const h4: number = palette[h + 4];
        const h5: number = palette[h + 5];
        const h6: number = palette[h + 6];
        const h8: number = palette[h + 8];
        const h9: number = palette[h + 9];
        const h10: number = palette[h + 10];
        const hx: number = palette[h + 12];
        const hy: number = palette[h + 13];
        const hz: number = palette[h + 14];
        const size = h0 * h0 + h1 * h1 + h2 * h2;
        const p = this.places;
        for (let i = 0; i < this.freedoms.length; i++) {
            const k = i * 3;
            this.skin(palette, i, this.positions, k, 1.0, p, k);
            const share = this.freedoms[i] * amount;
            if (share <= 0.0) {
                continue;
            }
            const rx: number = this.rests[k];
            const ry: number = this.rests[k + 1];
            const rz: number = this.rests[k + 2];
            let x = h0 * rx + h4 * ry + h8 * rz;
            let y = h1 * rx + h5 * ry + h9 * rz;
            let z = h2 * rx + h6 * ry + h10 * rz;
            let nx = 0.0;
            let ny = 0.0;
            let nz = 0.0;
            for (let e = i * NEIGHBORS; e < (i + 1) * NEIGHBORS; e++) {
                const from = this.netPoints[e] * 3;
                const weight: number = this.netWeights[e];
                x += points[from] * weight;
                y += points[from + 1] * weight;
                z += points[from + 2] * weight;
                nx += this.netNormals[from] * weight;
                ny += this.netNormals[from + 1] * weight;
                nz += this.netNormals[from + 2] * weight;
            }
            const off = this.heights[i] / (Math.sqrt(nx * nx + ny * ny + nz * nz) + 1.0e-20);
            p[k] = p[k] + (x + nx * off - p[k]) * share;
            p[k + 1] = p[k + 1] + (y + ny * off - p[k + 1]) * share;
            p[k + 2] = p[k + 2] + (z + nz * off - p[k + 2]) * share;
        }
        findNormals(p, this.faces, this.normals);

        const skinned: f32[] = [0.0, 0.0, 0.0];
        const scale = 1.0 / Math.sqrt(size);
        for (let v = 0; v < this.vertices.length; v++) {
            const spot = this.vertexSpots[v];
            const s = spot * 3;
            const n = v * 3;
            const ox: number = this.vertexNormals[n];
            const oy: number = this.vertexNormals[n + 1];
            const oz: number = this.vertexNormals[n + 2];
            this.skin(palette, spot, this.vertexNormals, n, 0.0, skinned, 0);
            const length = Math.sqrt(skinned[0] * skinned[0] + skinned[1] * skinned[1] + skinned[2] * skinned[2]) + 1.0e-20;
            let x = skinned[0] / length;
            let y = skinned[1] / length;
            let z = skinned[2] / length;
            const share = this.freedoms[spot] * amount;
            if (share > 0.0) {
                // The vertex's normal, turned the shortest way the spot's has.
                const fx: number = this.spotNormals[s];
                const fy: number = this.spotNormals[s + 1];
                const fz: number = this.spotNormals[s + 2];
                const ax = (h0 * fx + h4 * fy + h8 * fz) * scale;
                const ay = (h1 * fx + h5 * fy + h9 * fz) * scale;
                const az = (h2 * fx + h6 * fy + h10 * fz) * scale;
                const bx: number = this.normals[s];
                const by: number = this.normals[s + 1];
                const bz: number = this.normals[s + 2];
                const wx = (h0 * ox + h4 * oy + h8 * oz) * scale;
                const wy = (h1 * ox + h5 * oy + h9 * oz) * scale;
                const wz = (h2 * ox + h6 * oy + h10 * oz) * scale;
                const c = ax * bx + ay * by + az * bz;
                let tx = -wx;
                let ty = -wy;
                let tz = -wz;
                if (c >= -0.9999) {
                    const cx = ay * bz - az * by;
                    const cy = az * bx - ax * bz;
                    const cz = ax * by - ay * bx;
                    const along = (cx * wx + cy * wy + cz * wz) / (1.0 + c);
                    tx = wx * c + cy * wz - cz * wy + cx * along;
                    ty = wy * c + cz * wx - cx * wz + cy * along;
                    tz = wz * c + cx * wy - cy * wx + cz * along;
                }
                x += (tx - x) * share;
                y += (ty - y) * share;
                z += (tz - z) * share;
            }
            // Back by the hips, which the shader skins it with.
            const px = p[s] - hx;
            const py = p[s + 1] - hy;
            const pz = p[s + 2] - hz;
            const m = this.morphOf[v];
            this.morphs[m] = (h0 * px + h1 * py + h2 * pz) / size - this.positions[s];
            this.morphs[m + 1] = (h4 * px + h5 * py + h6 * pz) / size - this.positions[s + 1];
            this.morphs[m + 2] = (h8 * px + h9 * py + h10 * pz) / size - this.positions[s + 2];
            const ux = h0 * x + h1 * y + h2 * z;
            const uy = h4 * x + h5 * y + h6 * z;
            const uz = h8 * x + h9 * y + h10 * z;
            const long = Math.sqrt(ux * ux + uy * uy + uz * uz) + 1.0e-20;
            this.morphs[m + 3] = ux / long - ox;
            this.morphs[m + 4] = uy / long - oy;
            this.morphs[m + 5] = uz / long - oz;
        }
    }
}
