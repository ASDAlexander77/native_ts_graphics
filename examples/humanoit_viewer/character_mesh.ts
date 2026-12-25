// A character's triangles as its file has them, for what looks for garments among them (skirt_cloth.ts, under_skirt.ts), and what
// those have in common: a table of places, a sort, and the parts of the body by the names of the skeleton's joints.
//
// Imported with `import { CharacterMesh } from "./character_mesh";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfCharacter } from "./gltf_character";

// GltfCharacter.copyVertices' floats.
export const FLOATS = 25;
export const NORMAL = 3;
export const TANGENT = 6;
export const TEX_COORD = 10;
export const COLOR = 12;
export const WEIGHTS = 16;
export const SHADE = 20;
export const THICKNESS = 24;
// As thick as the skin's body gets there, in millimetres: what no light comes through.
export const SOLID = 32.0;

// A draw's triangles: 3 vertices each.
@final
export class CharacterMesh {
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

    // Where the vertices are, 3 numbers each, posed by palette's matrices from firstMatrix on.
    posed(palette: f32[], firstMatrix: int): number[] {
        const f = this.floats;
        const places: number[] = [];
        for (let i = 0; i < this.vertexCount; i++) {
            const v = i * FLOATS;
            let x = 0.0;
            let y = 0.0;
            let z = 0.0;
            for (let j = 0; j < 4; j++) {
                const weight: number = f[v + WEIGHTS + j];
                if (weight == 0.0) {
                    continue;
                }
                const m = (firstMatrix + this.joints[i * 4 + j]) * 16;
                x += weight * (palette[m] * f[v] + palette[m + 4] * f[v + 1] + palette[m + 8] * f[v + 2] + palette[m + 12]);
                y += weight * (palette[m + 1] * f[v] + palette[m + 5] * f[v + 1] + palette[m + 9] * f[v + 2] + palette[m + 13]);
                z += weight * (palette[m + 2] * f[v] + palette[m + 6] * f[v + 1] + palette[m + 10] * f[v + 2] + palette[m + 14]);
            }
            places.push(x);
            places.push(y);
            places.push(z);
        }
        return places;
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

// Different places, or other threes of numbers, numbered in the order they come.
@final
export class PlaceTable {
    count: int = 0;
    private places: number[] = [];
    // Of the places, -1 for none; never more than half full.
    private slots: int[] = [];
    private size: int = 1024;

    constructor() {
        for (let i = 0; i < this.size; i++) {
            this.slots.push(-1);
        }
    }

    // The number of a place, -1 if it hasn't come.
    find(x: number, y: number, z: number): int {
        return this.slots[this.slotOf(x, y, z)];
    }

    // The number of a place, count's before if it's new.
    add(x: number, y: number, z: number): int {
        const slot = this.slotOf(x, y, z);
        if (this.slots[slot] >= 0) {
            return this.slots[slot];
        }
        const added = this.count;
        this.slots[slot] = added;
        this.places.push(x);
        this.places.push(y);
        this.places.push(z);
        this.count++;
        if (this.count * 2 > this.size) {
            this.grow();
        }
        return added;
    }

    private slotOf(x: number, y: number, z: number): int {
        const mixed = Math.abs(Math.floor(x * 65536.0) * 31.0 + Math.floor(y * 65536.0) * 1009.0 + Math.floor(z * 65536.0) * 9176.0);
        const spread = mixed * 0.6180339887498949;
        let slot: int = <int>Math.floor((spread - Math.floor(spread)) * this.size);
        while (this.slots[slot] >= 0) {
            const at = this.slots[slot] * 3;
            if (this.places[at] == x && this.places[at + 1] == y && this.places[at + 2] == z) {
                break;
            }
            slot = slot + 1 < this.size ? slot + 1 : 0;
        }
        return slot;
    }

    private grow() {
        for (let i = 0; i < this.size; i++) {
            this.slots[i] = -1;
        }
        for (let i = 0; i < this.size * 3; i++) {
            this.slots.push(-1);
        }
        this.size *= 4;
        for (let i = 0; i < this.count; i++) {
            this.slots[this.slotOf(this.places[i * 3], this.places[i * 3 + 1], this.places[i * 3 + 2])] = i;
        }
    }
}

export function rounded(value: number): number {
    return value < 0.0 ? -Math.floor(0.5 - value) : Math.floor(value + 0.5);
}

// The number of a vertex' place in a table, which those a hundredth of a millimetre apart share.
export function weldedPlace(table: PlaceTable, floats: f32[], vertex: int): int {
    const at = vertex * FLOATS;
    return table.add(rounded(floats[at] * 100000.0), rounded(floats[at + 1] * 100000.0), rounded(floats[at + 2] * 100000.0));
}

// What stands for all that i is joined to: roots has for each another one it's joined to, or itself.
export function rootOf(roots: int[], i: int): int {
    let at = i;
    while (roots[at] != at) {
        roots[at] = roots[roots[at]];
        at = roots[at];
    }
    return at;
}

// A material's base color without its texture, linear.
export function baseColorOf(character: GltfCharacter, material: int): number[] {
    const factors: f32[] = [];
    for (let i = 0; i < 38; i++) {
        factors.push(0.0);
    }
    const state: int[] = [0, 0, 0, 0, 0, 0];
    character.copyMaterial(material, Ref(factors[0]), Ref(state[0]));
    return [factors[0], factors[1], factors[2]];
}

// Where the keys are from the least to the greatest, the same ones in the order they come.
export function sortedOrder(keys: number[]): int[] {
    const count: int = keys.length;
    let order: int[] = [];
    let merged: int[] = [];
    for (let i = 0; i < count; i++) {
        order.push(i);
        merged.push(0);
    }
    for (let width: int = 1; width < count; width *= 2) {
        for (let low: int = 0; low < count; low += 2 * width) {
            const middle: int = low + width < count ? low + width : count;
            const high: int = low + 2 * width < count ? low + 2 * width : count;
            let a: int = low;
            let b: int = middle;
            for (let k = low; k < high; k++) {
                if (a < middle && (b >= high || keys[order[a]] <= keys[order[b]])) {
                    merged[k] = order[a];
                    a++;
                } else {
                    merged[k] = order[b];
                    b++;
                }
            }
        }
        for (let i = 0; i < count; i++) {
            order[i] = merged[i];
        }
    }
    return order;
}

// Which part of the trunk and the legs a joint moves, in Mixamo's skeleton or Unreal's: the hips, three of the spine, the
// thighs and the calves, the left ones first; -1 for the rest.
export function bodyPart(joint: string): int {
    let name = joint;
    if (name.startsWith("mixamorig:")) {
        name = name.substring(10);
    } else if (name.startsWith("mixamorig")) {
        name = name.substring(9);
    }
    if (name == "Hips" || name == "pelvis") {
        return 0;
    }
    if (name == "Spine" || name == "spine_01" || name == "spine_02") {
        return 1;
    }
    if (name == "Spine1" || name == "spine_03" || name == "spine_04") {
        return 2;
    }
    if (name == "Spine2" || name == "spine_05") {
        return 3;
    }
    const side: int = name.endsWith("_r") ? 1 : 0;
    if (name == "LeftUpLeg" || name == "RightUpLeg") {
        return name == "LeftUpLeg" ? 4 : 5;
    }
    if (name == "LeftLeg" || name == "RightLeg") {
        return name == "LeftLeg" ? 6 : 7;
    }
    return name.startsWith("thigh") ? 4 + side : name.startsWith("calf") ? 6 + side : -1;
}
