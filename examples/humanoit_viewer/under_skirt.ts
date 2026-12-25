// Shorts for under a skirt that moves, for characters whose files have nothing there: the skin from the waist to the top of the
// thighs, a little further out, in the skirt's cloth, with dark hems. Files with shorts, leggings, trousers, a swimsuit or
// pyjamas there keep to those.
//
// Imported with `import { addShorts } from "./under_skirt";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfCharacter } from "./gltf_character";

// GltfCharacter.copyVertices' floats.
const FLOATS = 25;
const NORMAL = 3;
const TEX_COORD = 10;
const COLOR = 12;
const WEIGHTS = 16;
const SHADE = 20;
const THICKNESS = 24;
// As thick as the skin's body gets, in millimetres.
const SOLID = 32.0;

const SKIN = "Character surface";
const MATERIAL_FLOATS = 38;
const MATERIAL_INTS = 6;
const ALPHA_MODE = 0;

// In metres: how low and high from the hip joints they go, the hem of the legs, and how far out they are.
const LOW = -0.1;
const HIGH = 0.07;
const HEM = 0.007;
const LEAST_OUT = 0.0002;
const MOST_OUT = 0.0022;
const HEM_COLOR = 0.06;

// A file's own have to be this close to the skin, which may be ahead of a tight one, up to this far above the hip joints.
const BEHIND = 0.004;
const AHEAD = 0.1;
const WAIST = 0.03;
const SAMPLES = 1000;
const COVERED = 0.97;

// How far to look for the skirt over a place, ahead and beside.
const MOST_ROOM = 0.02;
const BESIDE = 0.009;

// A draw's triangles: 3 vertices each.
@final
class Mesh {
    skin: int = 0;
    material: int = 0;
    baseVertex: int = 0;
    vertexCount: int = 0;
    indices: int[] = [];
    floats: f32[] = [];
    joints: int[] = [];

    // Without the vertices, which take the longest.
    constructor(character: GltfCharacter, draw: int) {
        const values: int[] = [0, 0, 0, 0, 0, 0];
        character.copyDraw(draw, Ref(values[0]));
        this.skin = values[1];
        this.material = values[2];
        this.baseVertex = values[5];
        const count = values[4];
        if (count == 0) {
            return;
        }
        for (let i = 0; i < count; i++) {
            this.indices.push(0);
        }
        character.copyIndices(values[3], count, Ref(this.indices[0]));
        for (const index of this.indices) {
            this.vertexCount = index >= this.vertexCount ? index + 1 : this.vertexCount;
        }
    }

    readVertices(character: GltfCharacter) {
        if (this.vertexCount == 0) {
            return;
        }
        for (let i = 0; i < this.vertexCount * FLOATS; i++) {
            this.floats.push(0.0);
        }
        for (let i = 0; i < this.vertexCount * 4; i++) {
            this.joints.push(0);
        }
        character.copyVertices(this.baseVertex, this.vertexCount, Ref(this.floats[0]), Ref(this.joints[0]));
    }

    // How large a texture is on it: the length of its coordinates a metre, by the triangles' areas.
    textureScale(): number {
        const f = this.floats;
        let across = 0.0;
        let area = 0.0;
        for (let i = 0; i + 2 < this.indices.length; i += 3) {
            const p = this.indices[i] * FLOATS;
            const q = this.indices[i + 1] * FLOATS;
            const r = this.indices[i + 2] * FLOATS;
            const ax: number = f[q] - f[p];
            const ay: number = f[q + 1] - f[p + 1];
            const az: number = f[q + 2] - f[p + 2];
            const bx: number = f[r] - f[p];
            const by: number = f[r + 1] - f[p + 1];
            const bz: number = f[r + 2] - f[p + 2];
            const x = ay * bz - az * by;
            const y = az * bx - ax * bz;
            const z = ax * by - ay * bx;
            area += Math.sqrt(x * x + y * y + z * z);
            const au: number = f[q + TEX_COORD] - f[p + TEX_COORD];
            const av: number = f[q + TEX_COORD + 1] - f[p + TEX_COORD + 1];
            const bu: number = f[r + TEX_COORD] - f[p + TEX_COORD];
            const bv: number = f[r + TEX_COORD + 1] - f[p + TEX_COORD + 1];
            across += Math.abs(au * bv - av * bu);
        }
        return area > 0.0 ? Math.sqrt(across / area) : 0.0;
    }
}

// What's made: vertices as GltfCharacter.copyVertices has them.
@final
class Shorts {
    floats: f32[] = [];
    joints: int[] = [];
    indices: int[] = [];
}

// A joint's name without Mixamo's prefix.
function boneName(name: string): string {
    if (name.startsWith("mixamorig:")) {
        return name.substring(10);
    }
    return name.startsWith("mixamorig") ? name.substring(9) : name;
}

// Whether it's the trunk's or a leg's, in Mixamo's skeleton or Unreal's; the feet aren't.
function isTrunkOrLeg(joint: string): boolean {
    const name = boneName(joint);
    return name == "Hips" || name == "Spine" || name == "Spine1" || name == "Spine2" || name == "LeftUpLeg" || name == "RightUpLeg"
        || name == "LeftLeg" || name == "RightLeg" || name == "pelvis" || name == "spine_01" || name == "spine_02"
        || name == "spine_03" || name == "spine_04" || name == "spine_05" || name.startsWith("thigh") || name.startsWith("calf");
}

@final
class UnderSkirt {
    private character: GltfCharacter;
    private hip = 0.0;
    // 1 for the file's vertices that are a skirt's.
    private ofSkirt: int[] = [];
    // Where the skirts are, 3 floats each, as high as the shorts.
    private skirt: number[] = [];
    // The places that have been moved out, 3 floats each, and how far; and a table of them, -1 for none.
    private places: number[] = [];
    private outs: number[] = [];
    private table: int[] = [];

    constructor(character: GltfCharacter) {
        this.character = character;
    }

    make(): boolean {
        const character = this.character;
        this.hip = this.hipHeight();
        this.readSkirts();
        const pattern = this.patternDraw();
        for (let d = 0; d < character.getCount(GltfCharacterCount.Draws); d++) {
            if (!this.isSkin(d)) {
                continue;
            }
            const body = new Mesh(character, d);
            body.readVertices(character);
            const shorts = new Shorts();
            let scale = 1.0;
            if (pattern >= 0) {
                // The pattern is as large as on the skirt.
                const skinScale = body.textureScale();
                const cloth = new Mesh(character, pattern);
                cloth.readVertices(character);
                scale = skinScale > 0.0 ? cloth.textureScale() / skinScale : 1.0;
            }
            this.cut(body, shorts, scale, pattern >= 0);
            if (shorts.indices.length == 0) {
                continue;
            }
            if (this.isCovered(shorts)) {
                return false;
            }
            character.addDraw(d, this.addMaterial(pattern), Ref(shorts.floats[0]), Ref(shorts.joints[0]),
                shorts.joints.length / 4, Ref(shorts.indices[0]), shorts.indices.length);
            return true;
        }
        return false;
    }

    // Whether a draw is of the character's skin.
    private isSkin(draw: int): boolean {
        const values: int[] = [0, 0, 0, 0, 0, 0];
        this.character.copyDraw(draw, Ref(values[0]));
        return values[1] >= 0 && this.character.getMaterialName(values[2]) == SKIN;
    }

    // A skin's joints, 1 for the trunk's and the legs'.
    private trunkOf(skin: int): int[] {
        const trunk: int[] = [];
        const count = this.character.getSkinJointCount(skin);
        const joints: int[] = [0];
        const inverseBind: f32[] = [0.0];
        for (let i = 1; i < count; i++) {
            joints.push(0);
        }
        for (let i = 1; i < count * 16; i++) {
            inverseBind.push(0.0);
        }
        this.character.copySkin(skin, Ref(joints[0]), Ref(inverseBind[0]));
        for (const joint of joints) {
            trunk.push(isTrunkOrLeg(this.character.getNodeName(joint)) ? 1 : 0);
        }
        return trunk;
    }

    // How high the joints between the hips and the thighs are, on average.
    private hipHeight(): number {
        const heights: number[] = [0.0, 0.0];
        const found: int[] = [0, 0];
        for (let s = 0; s < this.character.getCount(GltfCharacterCount.Skins); s++) {
            const count = this.character.getSkinJointCount(s);
            const joints: int[] = [0];
            const m: f32[] = [0.0];
            for (let i = 1; i < count; i++) {
                joints.push(0);
            }
            for (let i = 1; i < count * 16; i++) {
                m.push(0.0);
            }
            this.character.copySkin(s, Ref(joints[0]), Ref(m[0]));
            for (let j = 0; j < count; j++) {
                const name = boneName(this.character.getNodeName(joints[j]));
                const side: int = name == "LeftUpLeg" || name == "thigh_l" ? 0 : name == "RightUpLeg" || name == "thigh_r" ? 1 : -1;
                if (side < 0 || found[side] == 1) {
                    continue;
                }
                // A joint is where the inverse of its bind matrix takes the origin.
                const at = j * 16;
                const size: number = m[at] * m[at] + m[at + 1] * m[at + 1] + m[at + 2] * m[at + 2];
                heights[side] = -(m[at + 4] * m[at + 12] + m[at + 5] * m[at + 13] + m[at + 6] * m[at + 14]) / size;
                found[side] = 1;
            }
        }
        return 0.5 * (heights[0] + heights[1]);
    }

    private readSkirts() {
        const character = this.character;
        const count = character.getCount(GltfCharacterCount.Vertices);
        for (let i = 0; i < count; i++) {
            this.ofSkirt.push(0);
        }
        const floats: f32[] = [];
        for (let i = 0; i < FLOATS; i++) {
            floats.push(0.0);
        }
        const ints: int[] = [0, 0, 0, 0];
        const skirtVertices = character.getSkirtCount(GltfSkirtPart.Vertices);
        for (let i = 0; i < skirtVertices; i++) {
            character.copySkirt(GltfSkirtPart.Vertices, i, Ref(floats[0]), Ref(ints[0]));
            const vertex = ints[0];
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

    // The draw with most of the skirts' vertices that nothing shows through, -1 if there's none.
    private patternDraw(): int {
        let most: int = 0;
        let found: int = -1;
        const factors: f32[] = [];
        for (let i = 0; i < MATERIAL_FLOATS; i++) {
            factors.push(0.0);
        }
        const state: int[] = [0, 0, 0, 0, 0, 0];
        const draw: int[] = [0, 0, 0, 0, 0, 0];
        for (let d = 0; d < this.character.getCount(GltfCharacterCount.Draws); d++) {
            this.character.copyDraw(d, Ref(draw[0]));
            this.character.copyMaterial(draw[2], Ref(factors[0]), Ref(state[0]));
            if (state[ALPHA_MODE] == 2 || factors[3] < 1.0 || this.isSkin(d)) {
                continue;
            }
            const mesh = new Mesh(this.character, d);
            let count: int = 0;
            for (const index of mesh.indices) {
                count += this.ofSkirt[mesh.baseVertex + index];
            }
            if (count > most) {
                most = count;
                found = d;
            }
        }
        return found;
    }

    private cut(body: Mesh, shorts: Shorts, scale: number, hems: boolean) {
        const trunk = this.trunkOf(body.skin);
        // From where to where the hem of the legs and the rest go.
        const edges: number[] = [this.hip + LOW, this.hip + LOW + HEM, this.hip + HIGH];
        const f = body.floats;
        for (let band = 0; band < 2; band++) {
            const low = edges[band];
            const high = edges[band + 1];
            for (let i = 0; i + 2 < body.indices.length; i += 3) {
                const a = body.indices[i];
                const b = body.indices[i + 1];
                const c = body.indices[i + 2];
                const ay: number = f[a * FLOATS + 1];
                const by: number = f[b * FLOATS + 1];
                const cy: number = f[c * FLOATS + 1];
                if ((ay < low && by < low && cy < low) || (ay > high && by > high && cy > high)
                    || !this.isTrunk(body, trunk, a) || !this.isTrunk(body, trunk, b) || !this.isTrunk(body, trunk, c)) {
                    continue;
                }
                const whole = new Shorts();
                this.copyCorner(body.floats, body.joints, a, whole);
                this.copyCorner(body.floats, body.joints, b, whole);
                this.copyCorner(body.floats, body.joints, c, whole);
                const above = new Shorts();
                this.clip(whole, above, low, 1.0);
                const between = new Shorts();
                this.clip(above, between, high, -1.0);
                this.add(between, shorts, scale, hems && band == 0);
            }
        }
    }

    private isTrunk(body: Mesh, trunk: int[], vertex: int): boolean {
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

    // The part of a polygon above a height, or with a sign of -1 below it.
    private clip(from: Shorts, to: Shorts, height: number, sign: number) {
        const count: int = from.joints.length / 4;
        for (let k = 0; k < count; k++) {
            const next: int = k + 1 < count ? k + 1 : 0;
            const inside = (from.floats[k * FLOATS + 1] - height) * sign;
            const nextInside = (from.floats[next * FLOATS + 1] - height) * sign;
            if (inside >= 0.0) {
                this.copyCorner(from.floats, from.joints, k, to);
            }
            if ((inside >= 0.0) != (nextInside >= 0.0)) {
                // A place on an edge is between two of the file's; joints and weights are the nearer one's, which are close.
                const t = inside / (inside - nextInside);
                const at: int = to.floats.length;
                this.copyCorner(from.floats, from.joints, t < 0.5 ? k : next, to);
                for (let i = 0; i < COLOR; i++) {
                    if (i < NORMAL + 3 || i >= TEX_COORD) {
                        const a: number = from.floats[k * FLOATS + i];
                        const b: number = from.floats[next * FLOATS + i];
                        to.floats[at + i] = a + (b - a) * t;
                    }
                }
            }
        }
    }

    // A polygon, as a fan of triangles.
    private add(polygon: Shorts, shorts: Shorts, scale: number, hem: boolean) {
        const first: int = shorts.joints.length / 4;
        const count: int = polygon.joints.length / 4;
        for (let k = 0; k < count; k++) {
            const at: int = shorts.floats.length;
            this.copyCorner(polygon.floats, polygon.joints, k, shorts);
            const f = shorts.floats;
            const x: number = f[at + NORMAL];
            const y: number = f[at + NORMAL + 1];
            const z: number = f[at + NORMAL + 2];
            const length = Math.sqrt(x * x + y * y + z * z);
            const out = this.outAt(f[at], f[at + 1], f[at + 2], x / length, y / length, z / length);
            f[at] += x / length * out;
            f[at + 1] += y / length * out;
            f[at + 2] += z / length * out;
            f[at + TEX_COORD] *= scale;
            f[at + TEX_COORD + 1] *= scale;
            for (let i = 0; i < 4; i++) {
                f[at + COLOR + i] = hem && i < 3 ? HEM_COLOR : 1.0;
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

    // How far out a place goes, the same for all vertices there: less where the skirt is tight.
    private outAt(x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
        const SIZE: int = 65536;
        if (this.table.length == 0) {
            for (let i = 0; i < SIZE; i++) {
                this.table.push(-1);
            }
        }
        const hash = Math.abs(Math.floor(x * 100000.0) * 31.0 + Math.floor(y * 100000.0) * 1009.0 + Math.floor(z * 100000.0) * 9176.0);
        let slot: int = <int>(hash % 65536.0);
        while (this.table[slot] >= 0) {
            const i = this.table[slot];
            if (this.places[i * 3] == x && this.places[i * 3 + 1] == y && this.places[i * 3 + 2] == z) {
                return this.outs[i];
            }
            slot = slot + 1 < SIZE ? slot + 1 : 0;
        }
        const room = 0.4 * this.room(x, y, z, nx, ny, nz);
        const out = room < LEAST_OUT ? LEAST_OUT : room > MOST_OUT ? MOST_OUT : room;
        // Past three quarters full the places aren't kept, which only costs time.
        if (this.outs.length < 49152) {
            this.table[slot] = this.outs.length;
            this.places.push(x);
            this.places.push(y);
            this.places.push(z);
            this.outs.push(out);
        }
        return out;
    }

    // How far the skirt is from a place along its normal.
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
    private isCovered(shorts: Shorts): boolean {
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
            if (fork > 1e8 || places[p + 1] >= fork - 0.01) {
                kept.push(p);
            }
        }
        if (kept.length == 0) {
            return false;
        }
        const triangles = this.garmentsWithin(bounds);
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
    private garmentsWithin(bounds: number[]): number[] {
        const triangles: number[] = [];
        const factors: f32[] = [];
        for (let i = 0; i < MATERIAL_FLOATS; i++) {
            factors.push(0.0);
        }
        const state: int[] = [0, 0, 0, 0, 0, 0];
        const draw: int[] = [0, 0, 0, 0, 0, 0];
        for (let d = 0; d < this.character.getCount(GltfCharacterCount.Draws); d++) {
            this.character.copyDraw(d, Ref(draw[0]));
            this.character.copyMaterial(draw[2], Ref(factors[0]), Ref(state[0]));
            if (draw[1] < 0 || state[ALPHA_MODE] != 0 || this.isSkin(d)) {
                continue;
            }
            const mesh = new Mesh(this.character, d);
            mesh.readVertices(this.character);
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

    // The skirt's, or if there's none that's solid a plain dark one.
    private addMaterial(pattern: int): int {
        const character = this.character;
        const factors: f32[] = [];
        for (let i = 0; i < MATERIAL_FLOATS; i++) {
            factors.push(0.0);
        }
        const state: int[] = [];
        for (let i = 0; i < MATERIAL_INTS; i++) {
            state.push(0);
        }
        if (pattern >= 0) {
            const draw: int[] = [0, 0, 0, 0, 0, 0];
            character.copyDraw(pattern, Ref(draw[0]));
            character.copyMaterial(draw[2], Ref(factors[0]), Ref(state[0]));
        } else {
            // The last is the one for primitives without a material.
            character.copyMaterial(character.getCount(GltfCharacterCount.Materials) - 1, Ref(factors[0]), Ref(state[0]));
            for (let i = 0; i < 3; i++) {
                factors[i] = 0.012;
            }
            factors[4] = 0.0;
            factors[5] = 0.85;
        }
        state[ALPHA_MODE] = 0;
        return character.addMaterial("Shorts", Ref(factors[0]), Ref(state[0]));
    }
}

// After GltfCharacter.findSkirts and before the vertices are uploaded. False if the file has its own, or no skin there.
export function addShorts(character: GltfCharacter): boolean {
    const under = new UnderSkirt(character);
    return under.make();
}
