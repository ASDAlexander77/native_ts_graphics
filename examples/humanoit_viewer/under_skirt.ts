// Shorts for under a skirt that moves, for characters whose files have nothing there: black sports shorts from the waist to the
// skirt's hem, cut from the skin and pulled taut over its hollows as stretched cloth is, with a waistband, hems and side seams.
// Files with shorts, leggings, trousers, a swimsuit or pyjamas there keep to those.
//
// Imported with `import { addShorts } from "./under_skirt";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfCharacter, GltfCharacterCount } from "./gltf_character";
import {
    COLOR, CharacterMesh, FLOATS, NORMAL, PlaceTable, SHADE, SOLID, TEX_COORD, THICKNESS, WEIGHTS, bodyPart, rounded
} from "./character_mesh";
import { SkirtCloth } from "./skirt_cloth";

const SKIN = "Character surface";
// The skin's material again, for its strips along the shorts' edges.
export const EDGE_SKIN = "Character surface by the shorts";
const MATERIAL_FLOATS = 38;
const MATERIAL_INTS = 6;
const ALPHA_MODE = 0;
const DOUBLE_SIDED = 1;

// In metres: how low and high from the hip joints they go, and how much higher the legs end at their outer sides, which are this
// far from the middle.
const LOW = -0.135;
const HIGH = 0.12;
const RISE = 0.03;
const RISE_FROM = 0.09;
const RISE_TO = 0.17;
// The hems, the waistband and the stitches along them and down the sides.
const HEM = 0.014;
const BAND = 0.034;
const STITCH = 0.0016;
// How far out they are, and at most where they're pulled over a hollow; how much further the waistband and the hems are.
const LEAST_OUT = 0.0002;
const OUT = 0.003;
const MOST_OUT = 0.02;
const BAND_OUT = 0.001;
// How wide a hollow has to be for the cloth to go into it, and what its shading smooths over.
const HOLLOW = 0.02;
const CREASE = 0.005;
const ROUNDS = 200;
// How far the hips' share of the thighs is smoothed over, and where: this far under the legs' ends and up to this high from the hip
// joints, less and less towards both.
const SHARE_LENGTH = 0.03;
const SHARE_ROOM = 0.12;
const SHARE_TOP = -0.02;
const SHARE_FADE = 0.05;
// The skin ends this far inside the shorts, for none of it to come through them where the body bends.
const HIDDEN = 0.004;
// Linear colors.
const CLOTH_COLOR = 0.012;
const BAND_COLOR = 0.022;
const STITCH_COLOR = 0.09;

// A file's own have to be this close to the skin, which may be ahead of a tight one, up to this far above the hip joints.
const BEHIND = 0.004;
const AHEAD = 0.1;
const WAIST = 0.03;
// From where on they're looked for if the legs don't meet up anywhere.
const NO_FORK = -0.1;
const SAMPLES = 1000;
const COVERED = 0.97;

// How far to look for the skirt over a place, ahead and beside.
const MOST_ROOM = 0.02;
const BESIDE = 0.009;

// What's made: vertices as GltfCharacter.copyVertices has them.
@final
class Shorts {
    floats: f32[] = [];
    joints: int[] = [];
    indices: int[] = [];
}

// What a cut goes by: the height over the legs' ends, the height, or how far forward.
enum CutBy {
    Hem,
    Height,
    Depth
}

// The different places of vertices, and what joins them.
@final
class Net {
    places: PlaceTable = new PlaceTable();
    // By vertex.
    placeOf: int[] = [];
    // 3 numbers a place.
    rests: number[] = [];
    normals: number[] = [];
    // Two places each.
    edges: int[] = [];
    // By place where in neighbors its ones start, and how much each counts.
    firsts: int[] = [];
    neighbors: int[] = [];
    pulls: number[] = [];

    // Finds the places the vertices share, a hundredth of a millimetre apart at most, and the edges between them.
    constructor(f: f32[], indices: int[]) {
        for (let at = 0; at < f.length; at += FLOATS) {
            const known = this.places.count;
            const place = this.places.add(rounded(f[at] * 100000.0), rounded(f[at + 1] * 100000.0), rounded(f[at + 2] * 100000.0));
            this.placeOf.push(place);
            for (let d = 0; d < 3; d++) {
                if (place == known) {
                    this.rests.push(f[at + d]);
                    this.normals.push(f[at + NORMAL + d]);
                } else {
                    this.normals[place * 3 + d] += f[at + NORMAL + d];
                }
            }
        }
        normalize(this.normals);
        for (let i = 0; i + 2 < indices.length; i += 3) {
            for (let k = 0; k < 3; k++) {
                const a = this.placeOf[indices[i + k]];
                const b = this.placeOf[indices[i + (k + 1) % 3]];
                if (a != b) {
                    this.edges.push(a);
                    this.edges.push(b);
                }
            }
        }
        this.findNeighbors();
    }

    // Close ones pull more, as the skin's triangles are of very different sizes.
    private findNeighbors() {
        const count = this.places.count;
        const filled: int[] = [];
        for (let i = 0; i <= count; i++) {
            this.firsts.push(0);
            filled.push(0);
        }
        for (const place of this.edges) {
            this.firsts[place + 1] += 1;
        }
        for (let i = 0; i < count; i++) {
            this.firsts[i + 1] += this.firsts[i];
        }
        for (let i = 0; i < this.edges.length; i++) {
            this.neighbors.push(0);
            this.pulls.push(0.0);
        }
        for (let i = 0; i < this.edges.length; i++) {
            const place = this.edges[i];
            const other = this.edges[i % 2 == 0 ? i + 1 : i - 1];
            let square = 0.0;
            for (let d = 0; d < 3; d++) {
                const away = this.rests[place * 3 + d] - this.rests[other * 3 + d];
                square += away * away;
            }
            const at = this.firsts[place] + filled[place];
            filled[place] += 1;
            this.neighbors[at] = other;
            this.pulls[at] = 1.0 / (square > 2.5e-7 ? square : 2.5e-7);
        }
    }

    // Values, 3 numbers a place, without what changes within a length.
    smoothed(values: number[], length: number): number[] {
        const result: number[] = [...values];
        const own = 4.0 / (length * length);
        for (let round = 0; round < ROUNDS; round++) {
            for (let i = 0; i < this.places.count; i++) {
                let total = own;
                let x = values[i * 3] * own;
                let y = values[i * 3 + 1] * own;
                let z = values[i * 3 + 2] * own;
                for (let n = this.firsts[i]; n < this.firsts[i + 1]; n++) {
                    const pull = this.pulls[n];
                    const at = this.neighbors[n] * 3;
                    total += pull;
                    x += result[at] * pull;
                    y += result[at + 1] * pull;
                    z += result[at + 2] * pull;
                }
                result[i * 3] = x / total;
                result[i * 3 + 1] = y / total;
                result[i * 3 + 2] = z / total;
            }
        }
        return result;
    }
}

@final
class UnderSkirt {
    private hip = 0.0;
    // 1 for the file's vertices that are a skirt's.
    private ofSkirt: int[] = [];
    // Where the skirts are, 3 floats each, as high as the shorts.
    private skirt: number[] = [];
    // The middle of the hips from back to front, where the side seams are.
    private middle = 0.0;
    // Where in the skin's indices the triangles start that the shorts are cut from.
    private covered: int[] = [];

    // By the cloth's places: which way is out, 3 numbers each, and how far out it is, at least and at most.
    private ways: number[] = [];
    private outs: number[] = [];
    private leasts: number[] = [];
    private mosts: number[] = [];

    constructor(character: GltfCharacter, cloth: SkirtCloth) {
        this.hip = cloth.hip;
        this.readSkirts(character, cloth.vertices);
    }

    make(character: GltfCharacter): boolean {
        for (let d = 0; d < character.getCount(GltfCharacterCount.Draws); d++) {
            if (!this.isSkin(character, d)) {
                continue;
            }
            const body = new CharacterMesh(character, d);
            body.readVertices(character);
            const shorts = new Shorts();
            this.cut(character, body, shorts);
            if (shorts.indices.length == 0) {
                continue;
            }
            if (this.isCovered(character, shorts)) {
                return false;
            }
            // The same again, going with smoother weights.
            this.smoothHips(character, body);
            shorts.floats = [];
            shorts.joints = [];
            shorts.indices = [];
            this.covered = [];
            this.cut(character, body, shorts);
            const net = new Net(shorts.floats, shorts.indices);
            this.stretch(net);
            this.shape(net, shorts);
            this.addEdges(net, shorts);
            character.addDraw(d, this.addMaterial(character), Ref(shorts.floats[0]), Ref(shorts.joints[0]),
                shorts.joints.length / 4, Ref(shorts.indices[0]), shorts.indices.length);
            this.trimSkin(character, d, body);
            return true;
        }
        return false;
    }

    // Exports leave out joints with little weight. Where the hips' share of a thigh ends that way, a hem would be torn as the leg
    // bends, so there it goes on until it's nothing.
    private smoothHips(character: GltfCharacter, body: CharacterMesh) {
        const parts: int[] = [];
        for (const joint of this.jointsOf(character, body.skin)) {
            parts.push(bodyPart(character.getNodeName(joint)));
        }
        const hips = parts.indexOf(0);
        const left = parts.indexOf(4);
        const right = parts.indexOf(5);
        if (hips < 0 || left < 0 || right < 0) {
            return;
        }
        const indices: int[] = [];
        for (let i = 0; i + 2 < body.indices.length; i += 3) {
            let isNear = true;
            for (let k = 0; k < 3; k++) {
                const height: number = body.floats[body.indices[i + k] * FLOATS + 1] - this.hip;
                isNear = isNear && height > LOW - SHARE_ROOM && height < SHARE_TOP;
            }
            if (isNear) {
                for (let k = 0; k < 3; k++) {
                    indices.push(body.indices[i + k]);
                }
            }
        }
        const net = new Net(body.floats, indices);
        const shares: number[] = [];
        for (let i = 0; i < net.places.count * 3; i++) {
            shares.push(0.0);
        }
        for (const vertex of indices) {
            shares[net.placeOf[vertex] * 3] = this.weightOf(body, vertex, hips);
        }
        const smooth = net.smoothed(shares, SHARE_LENGTH);
        const isDone: int[] = [];
        for (let i = 0; i < body.vertexCount; i++) {
            isDone.push(0);
        }
        for (const vertex of indices) {
            if (isDone[vertex] == 1) {
                continue;
            }
            isDone[vertex] = 1;
            const at = vertex * FLOATS;
            const thigh = body.floats[at] > 0.0 ? left : right;
            const share = this.weightOf(body, vertex, hips);
            // Between the legs and on the hips the file's are as they should be.
            if (share + this.weightOf(body, vertex, thigh) < 0.999 || share > 0.999) {
                continue;
            }
            const height: number = body.floats[at + 1] - this.hip;
            const much = clamped((SHARE_TOP - height) / SHARE_FADE) * clamped((height - LOW + SHARE_ROOM) / SHARE_FADE);
            const mixed = share + (smooth[net.placeOf[vertex] * 3] - share) * much;
            character.setVertexJoints(body.baseVertex + vertex, hips, thigh, mixed);
            for (let k = 0; k < 4; k++) {
                body.joints[vertex * 4 + k] = k == 1 ? thigh : hips;
                body.floats[at + WEIGHTS + k] = k == 0 ? mixed : k == 1 ? 1.0 - mixed : 0.0;
            }
        }
    }

    private weightOf(body: CharacterMesh, vertex: int, joint: int): number {
        let weight = 0.0;
        for (let k = 0; k < 4; k++) {
            if (body.joints[vertex * 4 + k] == joint) {
                weight += body.floats[vertex * FLOATS + WEIGHTS + k];
            }
        }
        return weight;
    }

    // Whether a draw is of the character's skin.
    private isSkin(character: GltfCharacter, draw: int): boolean {
        const values: int[] = [0, 0, 0, 0, 0, 0];
        character.copyDraw(draw, Ref(values[0]));
        return values[1] >= 0 && character.getMaterialName(values[2]) == SKIN;
    }

    // The nodes of a skin's joints.
    private jointsOf(character: GltfCharacter, skin: int): int[] {
        const count = character.getSkinJointCount(skin);
        const joints: int[] = [0];
        const inverseBind: f32[] = [0.0];
        for (let i = 1; i < count; i++) {
            joints.push(0);
        }
        for (let i = 1; i < count * 16; i++) {
            inverseBind.push(0.0);
        }
        character.copySkin(skin, Ref(joints[0]), Ref(inverseBind[0]));
        return joints;
    }

    // A skin's joints, 1 for the trunk's and the legs'.
    private trunkOf(character: GltfCharacter, skin: int): int[] {
        const trunk: int[] = [];
        for (const joint of this.jointsOf(character, skin)) {
            trunk.push(bodyPart(character.getNodeName(joint)) >= 0 ? 1 : 0);
        }
        return trunk;
    }

    private readSkirts(character: GltfCharacter, vertices: int[]) {
        const count = character.getCount(GltfCharacterCount.Vertices);
        for (let i = 0; i < count; i++) {
            this.ofSkirt.push(0);
        }
        const floats: f32[] = [];
        for (let i = 0; i < FLOATS; i++) {
            floats.push(0.0);
        }
        const ints: int[] = [0, 0, 0, 0];
        for (const vertex of vertices) {
            this.ofSkirt[vertex] = 1;
            character.copyVertices(vertex, 1, Ref(floats[0]), Ref(ints[0]));
            const height = floats[1] - this.hip;
            if (height > LOW - MOST_ROOM && height < HIGH + MOST_ROOM) {
                for (let d = 0; d < 3; d++) {
                    this.skirt.push(floats[d]);
                }
            }
        }
    }

    // What of the skin the shorts are over, in pieces along their hems, waistband and seams.
    private cut(character: GltfCharacter, body: CharacterMesh, shorts: Shorts) {
        const trunk = this.trunkOf(character, body.skin);
        const f = body.floats;
        let back = 1e9;
        let front = -1e9;
        for (let i = 0; i + 2 < body.indices.length; i += 3) {
            const a = body.indices[i];
            const b = body.indices[i + 1];
            const c = body.indices[i + 2];
            const ay: number = f[a * FLOATS + 1] - this.hip;
            const by: number = f[b * FLOATS + 1] - this.hip;
            const cy: number = f[c * FLOATS + 1] - this.hip;
            if ((ay < LOW && by < LOW && cy < LOW) || (ay > HIGH && by > HIGH && cy > HIGH)
                || !this.isTrunk(body, trunk, a) || !this.isTrunk(body, trunk, b) || !this.isTrunk(body, trunk, c)) {
                continue;
            }
            this.covered.push(i);
            if (Math.abs(ay) < 0.03) {
                const z: number = f[a * FLOATS + 2];
                back = z < back ? z : back;
                front = z > front ? z : front;
            }
        }
        this.middle = back < front ? (back + front) / 2.0 : 0.0;
        for (const i of this.covered) {
            const whole = new Shorts();
            for (let k = 0; k < 3; k++) {
                this.copyCorner(body.floats, body.joints, body.indices[i + k], whole);
            }
            const above = new Shorts();
            this.clip(whole, above, CutBy.Hem, 0.0, 1.0);
            const between = new Shorts();
            this.clip(above, between, CutBy.Height, HIGH, -1.0);
            if (between.joints.length >= 12) {
                this.split(between, shorts, 0);
            }
        }
    }

    // Cuts a polygon by the lines from one on, and adds what comes of it.
    private split(polygon: Shorts, shorts: Shorts, line: int) {
        if (line == 6) {
            this.add(polygon, shorts);
            return;
        }
        const by = line < 2 ? CutBy.Hem : line < 4 ? CutBy.Height : CutBy.Depth;
        const level = line == 0 ? HEM : line == 1 ? HEM + STITCH : line == 2 ? HIGH - BAND - STITCH : line == 3 ? HIGH - BAND
            : line == 4 ? this.middle - STITCH / 2.0 : this.middle + STITCH / 2.0;
        let least = 1e9;
        let most = -1e9;
        for (let at = 0; at < polygon.floats.length; at += FLOATS) {
            const value = this.valueAt(polygon.floats, at, by);
            least = value < least ? value : least;
            most = value > most ? value : most;
        }
        if (least >= level || most <= level) {
            this.split(polygon, shorts, line + 1);
            return;
        }
        for (let side = 0; side < 2; side++) {
            const part = new Shorts();
            this.clip(polygon, part, by, level, side == 0 ? 1.0 : -1.0);
            if (part.joints.length >= 12) {
                this.split(part, shorts, line + 1);
            }
        }
    }

    // What a vertex is cut by.
    private valueAt(floats: f32[], at: int, by: CutBy): number {
        if (by == CutBy.Depth) {
            return floats[at + 2];
        }
        const height: number = floats[at + 1] - this.hip;
        if (by == CutBy.Height) {
            return height;
        }
        const x: number = floats[at];
        const side = clamped((Math.abs(x) - RISE_FROM) / (RISE_TO - RISE_FROM));
        return height - LOW - RISE * side * side * (3.0 - 2.0 * side);
    }

    private isTrunk(body: CharacterMesh, trunk: int[], vertex: int): boolean {
        let share = 0.0;
        for (let j = 0; j < 4; j++) {
            if (trunk[body.joints[vertex * 4 + j]] == 1) {
                share += body.floats[vertex * FLOATS + WEIGHTS + j];
            }
        }
        return share > 0.9;
    }

    private copyCorner(floats: f32[], joints: int[], from: int, to: Shorts) {
        for (let i = 0; i < FLOATS; i++) {
            to.floats.push(floats[from * FLOATS + i]);
        }
        for (let i = 0; i < 4; i++) {
            to.joints.push(joints[from * 4 + i]);
        }
    }

    // The part of a polygon above a level, or with a sign of -1 below it.
    private clip(from: Shorts, to: Shorts, by: CutBy, level: number, sign: number) {
        const count: int = from.joints.length / 4;
        for (let k = 0; k < count; k++) {
            const next: int = k + 1 < count ? k + 1 : 0;
            const inside = (this.valueAt(from.floats, k * FLOATS, by) - level) * sign;
            const nextInside = (this.valueAt(from.floats, next * FLOATS, by) - level) * sign;
            if (inside >= 0.0) {
                this.copyCorner(from.floats, from.joints, k, to);
            }
            if ((inside >= 0.0) != (nextInside >= 0.0)) {
                // A place on an edge is between two of the file's, from the same one for both triangles there, for them to share it.
                const turned = this.isBefore(from.floats, next * FLOATS, k * FLOATS);
                const a = (turned ? next : k) * FLOATS;
                const b = (turned ? k : next) * FLOATS;
                const t = turned ? nextInside / (nextInside - inside) : inside / (inside - nextInside);
                const at: int = to.floats.length;
                this.copyCorner(from.floats, from.joints, (t < 0.5 ? a : b) / FLOATS, to);
                for (let i = 0; i < FLOATS; i++) {
                    // Not which way a tangent goes round, and the weights below.
                    if (i != TEX_COORD - 1 && (i < WEIGHTS || i >= WEIGHTS + 4)) {
                        const start: number = from.floats[a + i];
                        const end: number = from.floats[b + i];
                        to.floats[at + i] = start + (end - start) * t;
                    }
                }
                this.blendJoints(from, a, b, t, to);
            }
        }
    }

    // Has the last vertex go with the four joints that move it the most, between two others.
    private blendJoints(from: Shorts, a: int, b: int, t: number, to: Shorts) {
        const joints: int[] = [];
        const weights: number[] = [];
        for (let i = 0; i < 8; i++) {
            const corner = i < 4 ? a : b;
            const joint = from.joints[corner / FLOATS * 4 + i % 4];
            const weight = from.floats[corner + WEIGHTS + i % 4] * (i < 4 ? 1.0 - t : t);
            let known: int = 0;
            while (known < joints.length && joints[known] != joint) {
                known++;
            }
            if (known == joints.length) {
                joints.push(joint);
                weights.push(0.0);
            }
            weights[known] += weight;
        }
        const floatAt: int = to.floats.length - FLOATS + WEIGHTS;
        const jointAt: int = to.joints.length - 4;
        let total = 0.0;
        for (let k = 0; k < 4; k++) {
            let most: int = 0;
            for (let i = 1; i < joints.length; i++) {
                most = weights[i] > weights[most] ? i : most;
            }
            const weight = weights[most] > 0.0 ? weights[most] : 0.0;
            to.joints[jointAt + k] = joints[most];
            to.floats[floatAt + k] = weight;
            total += weight;
            weights[most] = -1.0;
        }
        for (let k = 0; k < 4; k++) {
            to.floats[floatAt + k] /= total;
        }
    }

    private isBefore(floats: f32[], a: int, b: int): boolean {
        for (let d = 0; d < 2; d++) {
            if (floats[a + d] != floats[b + d]) {
                return floats[a + d] < floats[b + d];
            }
        }
        return floats[a + 2] < floats[b + 2];
    }

    // A polygon, as a fan of triangles in the color of the part it's of.
    private add(polygon: Shorts, shorts: Shorts) {
        const first: int = shorts.joints.length / 4;
        const count: int = polygon.joints.length / 4;
        let hem = 0.0;
        let height = 0.0;
        let depth = 0.0;
        let side = 0.0;
        let across = 0.0;
        for (let k = 0; k < count; k++) {
            const at = k * FLOATS;
            hem += this.valueAt(polygon.floats, at, CutBy.Hem) / count;
            height += this.valueAt(polygon.floats, at, CutBy.Height) / count;
            depth += this.valueAt(polygon.floats, at, CutBy.Depth) / count;
            side += polygon.floats[at] / count;
            across += polygon.floats[at + NORMAL] / count;
        }
        let color = CLOTH_COLOR;
        if (height > HIGH - BAND || hem < HEM) {
            color = BAND_COLOR;
        } else if (height > HIGH - BAND - STITCH || hem < HEM + STITCH
            || (Math.abs(depth - this.middle) < STITCH / 2.0 && Math.abs(side) > 0.06 && across * side > 0.0
                && Math.abs(across) > 0.6)) {
            color = STITCH_COLOR;
        }
        for (let k = 0; k < count; k++) {
            this.copyCorner(polygon.floats, polygon.joints, k, shorts);
            const at: int = shorts.floats.length - FLOATS;
            const f = shorts.floats;
            for (let i = 0; i < 4; i++) {
                f[at + COLOR + i] = i < 3 ? color : 1.0;
                f[at + SHADE + i] = i == 1 ? 0.3 : 0.0;
            }
            f[at + THICKNESS] = SOLID;
            if (k >= 2) {
                shorts.indices.push(first);
                shorts.indices.push(first + k - 1);
                shorts.indices.push(first + k);
            }
        }
    }

    // Pulls the cloth taut: each place goes where its neighbors have it, along its way out, but not into the skin or the skirt.
    private stretch(net: Net) {
        this.ways = net.smoothed(net.normals, HOLLOW);
        normalize(this.ways);
        const w = this.ways;
        const r = net.rests;
        const count = net.places.count;
        for (let i = 0; i < count; i++) {
            const at = i * 3;
            const room = this.room(r[at], r[at + 1], r[at + 2], w[at], w[at + 1], w[at + 2]);
            const most = room >= MOST_ROOM ? MOST_OUT : 0.5 * room > LEAST_OUT ? 0.5 * room : LEAST_OUT;
            const least = most < OUT ? most : OUT;
            this.leasts.push(least);
            this.mosts.push(most);
            this.outs.push(least);
        }
        for (let round = 0; round < ROUNDS; round++) {
            for (let i = 0; i < count; i++) {
                const at = i * 3;
                let total = 0.0;
                let along = 0.0;
                for (let n = net.firsts[i]; n < net.firsts[i + 1]; n++) {
                    const other = net.neighbors[n];
                    const out = this.outs[other];
                    const pull = net.pulls[n];
                    total += pull;
                    along += pull * ((r[other * 3] + w[other * 3] * out - r[at]) * w[at]
                        + (r[other * 3 + 1] + w[other * 3 + 1] * out - r[at + 1]) * w[at + 1]
                        + (r[other * 3 + 2] + w[other * 3 + 2] * out - r[at + 2]) * w[at + 2]);
                }
                if (total > 0.0) {
                    const out = this.outs[i] + 1.7 * (along / total - this.outs[i]);
                    this.outs[i] = out < this.leasts[i] ? this.leasts[i] : out > this.mosts[i] ? this.mosts[i] : out;
                }
            }
        }
    }

    // Moves the vertices to where the cloth is, with its normals.
    private shape(net: Net, shorts: Shorts) {
        const f = shorts.floats;
        const w = this.ways;
        for (let v = 0; v < net.placeOf.length; v++) {
            const at = v * FLOATS;
            const place = net.placeOf[v];
            // The waistband and the hems are thicker, from their stitches on.
            const height = this.valueAt(f, at, CutBy.Height);
            const hem = this.valueAt(f, at, CutBy.Hem);
            const band = clamped((height - HIGH + BAND + STITCH) / STITCH) + clamped((HEM + STITCH - hem) / STITCH);
            const room = this.mosts[place] - this.outs[place];
            const out = this.outs[place] + (room < BAND_OUT * band ? room : BAND_OUT * band);
            for (let d = 0; d < 3; d++) {
                f[at + d] = net.rests[place * 3 + d] + w[place * 3 + d] * out;
            }
        }
        const normals: number[] = [];
        for (let i = 0; i < w.length; i++) {
            normals.push(w[i] * 1e-9);
        }
        for (let i = 0; i + 2 < shorts.indices.length; i += 3) {
            const a = shorts.indices[i] * FLOATS;
            const b = shorts.indices[i + 1] * FLOATS;
            const c = shorts.indices[i + 2] * FLOATS;
            const ux: number = f[b] - f[a];
            const uy: number = f[b + 1] - f[a + 1];
            const uz: number = f[b + 2] - f[a + 2];
            const vx: number = f[c] - f[a];
            const vy: number = f[c + 1] - f[a + 1];
            const vz: number = f[c + 2] - f[a + 2];
            const normal: number[] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
            const way = net.placeOf[shorts.indices[i]] * 3;
            // What was the wall of a hollow may be turned over.
            const sign = normal[0] * w[way] + normal[1] * w[way + 1] + normal[2] * w[way + 2] < 0.0 ? -1.0 : 1.0;
            for (let k = 0; k < 3; k++) {
                const place = net.placeOf[shorts.indices[i + k]] * 3;
                for (let d = 0; d < 3; d++) {
                    normals[place + d] += sign * normal[d];
                }
            }
        }
        normalize(normals);
        const shading = net.smoothed(normals, CREASE);
        normalize(shading);
        for (let v = 0; v < net.placeOf.length; v++) {
            for (let d = 0; d < 3; d++) {
                f[v * FLOATS + NORMAL + d] = shading[net.placeOf[v] * 3 + d];
            }
        }
    }

    // Leaves out the skin under the shorts. The triangles across their edges are cut there, at the very places the cloth is.
    private trimSkin(character: GltfCharacter, draw: int, body: CharacterMesh) {
        const values: int[] = [0, 0, 0, 0, 0, 0];
        character.copyDraw(draw, Ref(values[0]));
        const strips = new Shorts();
        for (const i of this.covered) {
            character.hideTriangle(values[3] + i);
            const whole = new Shorts();
            for (let k = 0; k < 3; k++) {
                this.copyCorner(body.floats, body.joints, body.indices[i + k], whole);
            }
            this.addStrip(whole, strips, CutBy.Hem, 0.0, -1.0);
            this.addStrip(whole, strips, CutBy.Height, HIGH, 1.0);
        }
        if (strips.indices.length == 0) {
            return;
        }
        const factors: f32[] = [];
        for (let i = 0; i < MATERIAL_FLOATS; i++) {
            factors.push(0.0);
        }
        const state: int[] = [0, 0, 0, 0, 0, 0];
        character.copyMaterial(values[2], Ref(factors[0]), Ref(state[0]));
        character.addDraw(draw, character.addMaterial(EDGE_SKIN, Ref(factors[0]), Ref(state[0])), Ref(strips.floats[0]),
            Ref(strips.joints[0]), strips.joints.length / 4, Ref(strips.indices[0]), strips.indices.length);
    }

    // What of a triangle is outside an edge of the shorts, and a little of what's inside.
    private addStrip(whole: Shorts, strips: Shorts, by: CutBy, level: number, sign: number) {
        const outside = new Shorts();
        this.clip(whole, outside, by, level, sign);
        if (outside.joints.length < 12) {
            return;
        }
        this.addFan(outside, strips);
        const inside = new Shorts();
        this.clip(whole, inside, by, level, -sign);
        const near = new Shorts();
        this.clip(inside, near, by, level - sign * HIDDEN, sign);
        this.addFan(near, strips);
    }

    private addFan(polygon: Shorts, to: Shorts) {
        const first: int = to.joints.length / 4;
        const count: int = polygon.joints.length / 4;
        for (let k = 0; k < count; k++) {
            this.copyCorner(polygon.floats, polygon.joints, k, to);
            if (k >= 2) {
                to.indices.push(first);
                to.indices.push(first + k - 1);
                to.indices.push(first + k);
            }
        }
    }

    // Turns the cloth in at the ends of the legs and at the waist, down to the skin, for it to have a thickness.
    private addEdges(net: Net, shorts: Shorts) {
        const seen = new PlaceTable();
        const uses: int[] = [];
        for (let e = 0; e < net.edges.length; e += 2) {
            const low = net.edges[e] < net.edges[e + 1] ? net.edges[e] : net.edges[e + 1];
            const edge = seen.add(low, net.edges[e] + net.edges[e + 1] - low, 0.0);
            if (edge == uses.length) {
                uses.push(0);
            }
            uses[edge] += 1;
        }
        const count: int = shorts.indices.length;
        for (let i = 0; i + 2 < count; i += 3) {
            for (let k = 0; k < 3; k++) {
                const a = shorts.indices[i + k];
                const b = shorts.indices[i + (k + 1) % 3];
                const from = net.placeOf[a];
                const to = net.placeOf[b];
                const low = from < to ? from : to;
                if (from == to || uses[seen.find(low, from + to - low, 0.0)] != 1) {
                    continue;
                }
                const first: int = shorts.joints.length / 4;
                for (let c = 0; c < 4; c++) {
                    const corner = c == 0 || c == 3 ? a : b;
                    const place = net.placeOf[corner] * 3;
                    this.copyCorner(shorts.floats, shorts.joints, corner, shorts);
                    const at: int = shorts.floats.length - FLOATS;
                    const f = shorts.floats;
                    const isTop = net.rests[place + 1] > this.hip;
                    for (let d = 0; d < 3; d++) {
                        if (c >= 2) {
                            f[at + d] = net.rests[place + d] + this.ways[place + d] * LEAST_OUT;
                        }
                        f[at + NORMAL + d] = d == 1 ? (isTop ? 1.0 : -1.0) : 0.0;
                    }
                }
                const corners: int[] = [0, 2, 1, 0, 3, 2];
                for (const corner of corners) {
                    shorts.indices.push(first + corner);
                }
            }
        }
    }

    // How far the skirt is from a place along its way out.
    private room(x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
        const s = this.skirt;
        let room = MOST_ROOM;
        for (let i = 0; i < s.length; i += 3) {
            const dx = s[i] - x;
            const dy = s[i + 1] - y;
            const dz = s[i + 2] - z;
            if (dx > MOST_ROOM || dx < -MOST_ROOM || dy > MOST_ROOM || dy < -MOST_ROOM || dz > MOST_ROOM || dz < -MOST_ROOM) {
                continue;
            }
            const along = dx * nx + dy * ny + dz * nz;
            if (along > -0.004 && along < room && dx * dx + dy * dy + dz * dz - along * along < BESIDE * BESIDE) {
                room = along > 0.0 ? along : 0.0;
            }
        }
        return room;
    }

    // Whether the file has its own there, from where the legs meet up: whether nearly all of it has a garment a little further out
    // that isn't the skirt and that nothing shows through.
    private isCovered(character: GltfCharacter, shorts: Shorts): boolean {
        // The triangles' middles and normals, 6 floats each.
        const places: number[] = [];
        const bounds: number[] = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
        let fork = 1e9;
        const f = shorts.floats;
        for (let i = 0; i + 2 < shorts.indices.length; i += 3) {
            const place: number[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
            for (let k = 0; k < 3; k++) {
                const at = shorts.indices[i + k] * FLOATS;
                for (let d = 0; d < 3; d++) {
                    place[d] += f[at + d] / 3.0;
                    place[3 + d] += f[at + NORMAL + d];
                }
            }
            const length = Math.sqrt(place[3] * place[3] + place[4] * place[4] + place[5] * place[5]);
            // A low waistband is no reason for more.
            if (place[1] > this.hip + WAIST || length < 0.000001) {
                continue;
            }
            for (let d = 0; d < 3; d++) {
                place[3 + d] /= length;
                bounds[d] = Math.min(bounds[d], place[d] - AHEAD);
                bounds[3 + d] = place[d] + AHEAD > bounds[3 + d] ? place[d] + AHEAD : bounds[3 + d];
            }
            for (const value of place) {
                places.push(value);
            }
            if (Math.abs(place[0]) < 0.015 && place[4] < -0.7) {
                fork = Math.min(fork, place[1]);
            }
        }
        // How long the legs of the file's own are doesn't matter.
        const kept: int[] = [];
        for (let p = 0; p < places.length; p += 6) {
            if (places[p + 1] >= (fork > 1e8 ? this.hip + NO_FORK : fork - 0.01)) {
                kept.push(p);
            }
        }
        if (kept.length == 0) {
            return false;
        }
        const triangles = this.garmentsWithin(character, bounds);
        const step: int = kept.length > SAMPLES ? <int>Math.floor(<number>kept.length / SAMPLES) : 1;
        let count = 0.0;
        let covered = 0.0;
        for (let k = 0; k < kept.length; k += step) {
            count += 1.0;
            covered += this.isUnder(places, kept[k], triangles) ? 1.0 : 0.0;
        }
        return covered >= COVERED * count;
    }

    // The triangles of solid garments other than skirts in a box, 9 floats each.
    private garmentsWithin(character: GltfCharacter, bounds: number[]): number[] {
        const triangles: number[] = [];
        const factors: f32[] = [];
        for (let i = 0; i < MATERIAL_FLOATS; i++) {
            factors.push(0.0);
        }
        const state: int[] = [0, 0, 0, 0, 0, 0];
        const draw: int[] = [0, 0, 0, 0, 0, 0];
        for (let d = 0; d < character.getCount(GltfCharacterCount.Draws); d++) {
            character.copyDraw(d, Ref(draw[0]));
            character.copyMaterial(draw[2], Ref(factors[0]), Ref(state[0]));
            if (draw[1] < 0 || state[ALPHA_MODE] != 0 || this.isSkin(character, d)) {
                continue;
            }
            const mesh = new CharacterMesh(character, d);
            mesh.readVertices(character);
            for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
                const a = mesh.indices[i];
                const b = mesh.indices[i + 1];
                const c = mesh.indices[i + 2];
                if (this.ofSkirt[mesh.baseVertex + a] + this.ofSkirt[mesh.baseVertex + b] + this.ofSkirt[mesh.baseVertex + c] > 0) {
                    continue;
                }
                let isClose = true;
                for (let k = 0; k < 3; k++) {
                    const x: number = mesh.floats[a * FLOATS + k];
                    const y: number = mesh.floats[b * FLOATS + k];
                    const z: number = mesh.floats[c * FLOATS + k];
                    if ((x < bounds[k] && y < bounds[k] && z < bounds[k])
                        || (x > bounds[3 + k] && y > bounds[3 + k] && z > bounds[3 + k])) {
                        isClose = false;
                    }
                }
                if (!isClose) {
                    continue;
                }
                for (let k = 0; k < 9; k++) {
                    const corner = k < 3 ? a : k < 6 ? b : c;
                    triangles.push(mesh.floats[corner * FLOATS + k % 3]);
                }
            }
        }
        return triangles;
    }

    // Whether a place has one of the triangles over it.
    private isUnder(places: number[], p: int, t: number[]): boolean {
        const nx = places[p + 3];
        const ny = places[p + 4];
        const nz = places[p + 5];
        for (let i = 0; i < t.length; i += 9) {
            const ax = t[i + 3] - t[i];
            const ay = t[i + 4] - t[i + 1];
            const az = t[i + 5] - t[i + 2];
            const bx = t[i + 6] - t[i];
            const by = t[i + 7] - t[i + 1];
            const bz = t[i + 8] - t[i + 2];
            const hx = ny * bz - nz * by;
            const hy = nz * bx - nx * bz;
            const hz = nx * by - ny * bx;
            const det = ax * hx + ay * hy + az * hz;
            if (Math.abs(det) < 1e-12) {
                continue;
            }
            const sx = places[p] - t[i];
            const sy = places[p + 1] - t[i + 1];
            const sz = places[p + 2] - t[i + 2];
            const u = (sx * hx + sy * hy + sz * hz) / det;
            if (u < 0.0 || u > 1.0) {
                continue;
            }
            const qx = sy * az - sz * ay;
            const qy = sz * ax - sx * az;
            const qz = sx * ay - sy * ax;
            const v = (nx * qx + ny * qy + nz * qz) / det;
            const distance = (bx * qx + by * qy + bz * qz) / det;
            if (v >= 0.0 && u + v <= 1.0 && distance > -BEHIND && distance < AHEAD) {
                return true;
            }
        }
        return false;
    }

    // Matte cloth; the vertices have its color.
    private addMaterial(character: GltfCharacter): int {
        const factors: f32[] = [];
        for (let i = 0; i < MATERIAL_FLOATS; i++) {
            factors.push(0.0);
        }
        const state: int[] = [];
        for (let i = 0; i < MATERIAL_INTS; i++) {
            state.push(0);
        }
        // The last is the one for primitives without a material.
        character.copyMaterial(character.getCount(GltfCharacterCount.Materials) - 1, Ref(factors[0]), Ref(state[0]));
        for (let i = 0; i < 4; i++) {
            factors[i] = 1.0;
        }
        factors[4] = 0.0;
        factors[5] = 0.88;
        state[ALPHA_MODE] = 0;
        state[DOUBLE_SIDED] = 1;
        return character.addMaterial("Shorts", Ref(factors[0]), Ref(state[0]));
    }
}

function clamped(value: number): number {
    return value < 0.0 ? 0.0 : value > 1.0 ? 1.0 : value;
}

// Makes directions of 3 numbers each 1 long.
function normalize(directions: number[]) {
    for (let i = 0; i + 2 < directions.length; i += 3) {
        const x = directions[i];
        const y = directions[i + 1];
        const z = directions[i + 2];
        const length = Math.sqrt(x * x + y * y + z * z);
        if (length > 0.0) {
            directions[i] = x / length;
            directions[i + 1] = y / length;
            directions[i + 2] = z / length;
        }
    }
}

// After SkirtCloth.build and before the vertices are uploaded. False if the file has its own, or no skin there.
export function addShorts(character: GltfCharacter, cloth: SkirtCloth): boolean {
    const under = new UnderSkirt(character, cloth);
    return under.make(character);
}
