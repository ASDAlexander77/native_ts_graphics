// The body without its head, for the drawn one: the skin's triangles below a cut around the neck, and the opening that leaves.
//
// Imported with `import { NeckCut } from "./neck_cut";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfCharacter } from "./gltf_character";
import {
    CharacterMesh, FLOATS, NORMAL, PlaceTable, TEX_COORD, WEIGHTS, baseColorOf, rootOf, weldedPlace
} from "./character_mesh";
import { smooth } from "./drawn_surface";

// Floats of a vertex of the opening: position, normal, joints and weights (4 each).
export const RING_FLOATS: int = 14;
// How large the level of the base color is that the opening's color is read from, at most: a blurred one.
const TONE_SIZE: int = 512;
// How far under the cut what's no part of the head goes, in metres.
const UNDER_HEAD = 0.2;

@final
export class NeckCut {
    // Three a triangle, of the mesh's vertices.
    indices: int[] = [];
    // The opening's vertices in order, to the character's left in front.
    ring: f32[] = [];
    // The base color there, linear.
    tone: number[] = [];

    // Cuts from a surface around the neck up: height above the ground at the back and drop lower ahead of zTo, that starting
    // at zFrom. Only whole triangles go, and what then is in pieces that don't reach further down: legs under shorts are pieces of
    // their own (under_skirt.ts). False if that doesn't leave a single opening up there.
    make(character: GltfCharacter, mesh: CharacterMesh, height: number, drop: number, zFrom: number, zTo: number): boolean {
        const f = mesh.floats;
        // The vertices at the same place are one: they are split where the texture coordinates are.
        const table = new PlaceTable();
        const welded: int[] = [];
        const vertices: int[] = []; // one at each place
        const removed: int[] = [];
        const roots: int[] = [];
        let lowest: int = 0;
        for (const vertex of mesh.indices) {
            const place = weldedPlace(table, f, vertex);
            welded.push(place);
            if (place < vertices.length) {
                continue;
            }
            vertices.push(vertex);
            roots.push(place);
            const y: number = f[vertex * FLOATS + 1];
            removed.push(y > height - drop * smooth(zFrom, zTo, f[vertex * FLOATS + 2]) ? 1 : 0);
            lowest = y < f[vertices[lowest] * FLOATS + 1] ? place : lowest;
        }
        const kept: int[] = [];
        for (let i = 0; i + 2 < welded.length; i += 3) {
            const a = welded[i];
            const b = welded[i + 1];
            const c = welded[i + 2];
            if (removed[a] + removed[b] + removed[c] == 0) {
                roots[rootOf(roots, b)] = rootOf(roots, a);
                roots[rootOf(roots, c)] = rootOf(roots, a);
                if (a != b && b != c && c != a) {
                    kept.push(i);
                }
            }
        }

        const body = rootOf(roots, lowest);
        const under = height - drop - UNDER_HEAD;
        // 1 for the pieces that go on, by their roots.
        const isBody: int[] = [];
        for (let i = 0; i < vertices.length; i++) {
            isBody.push(0);
        }
        isBody[body] = 1;
        for (const i of kept) {
            if (f[vertices[welded[i]] * FLOATS + 1] < under) {
                isBody[rootOf(roots, welded[i])] = 1;
            }
        }
        const edges = new PlaceTable();
        const ends: int[] = [];
        for (const i of kept) {
            if (isBody[rootOf(roots, welded[i])] == 0) {
                continue;
            }
            for (let k = 0; k < 3; k++) {
                this.indices.push(mesh.indices[i + k]);
                const from = welded[i + k];
                const to = welded[i + (k + 1) % 3];
                const known = edges.count;
                if (edges.add(from, to, 0.0) == known) {
                    ends.push(from);
                    ends.push(to);
                }
            }
        }
        // The opening's edges, as what was above them went around: to the character's left ahead of it.
        const next: int[] = [];
        for (let i = 0; i < vertices.length; i++) {
            next.push(-1);
        }
        let around: int = 0;
        let start: int = vertices.length;
        for (let e = 0; e < ends.length; e += 2) {
            const from = ends[e];
            const to = ends[e + 1];
            if (edges.find(to, from, 0.0) >= 0 || f[vertices[from] * FLOATS + 1] < under) {
                continue;
            }
            if (next[to] >= 0) {
                return false;
            }
            next[to] = from;
            around++;
            start = to < start ? to : start;
        }
        if (around < 8) {
            return false;
        }
        const opening: int[] = [];
        let at = start;
        while (at >= 0 && opening.length < around) {
            opening.push(at);
            at = next[at];
        }
        if (at != start || opening.length != around) {
            return false;
        }
        for (const place of opening) {
            const v = vertices[place] * FLOATS;
            for (let k = 0; k < 6; k++) {
                this.ring.push(f[v + (k < 3 ? k : NORMAL + k - 3)]);
            }
            for (let k = 0; k < 4; k++) {
                this.ring.push(mesh.joints[vertices[place] * 4 + k]);
            }
            for (let k = 0; k < 4; k++) {
                this.ring.push(f[v + WEIGHTS + k]);
            }
        }
        this.readTone(character, mesh, welded, opening);
        return true;
    }

    // The mean base color of the vertices at the opening.
    private readTone(character: GltfCharacter, mesh: CharacterMesh, welded: int[], opening: int[]) {
        this.tone = baseColorOf(character, mesh.material);
        const factors: f32[] = [];
        for (let i = 0; i < 38; i++) {
            factors.push(0.0);
        }
        const state: int[] = [0, 0, 0, 0, 0, 0];
        character.copyMaterial(mesh.material, Ref(factors[0]), Ref(state[0]));
        const size: int[] = [0, 0, 0, 0, 0];
        if (state[2] >= 0) {
            character.copyTexture(state[2], Ref(size[0]));
        }
        if (size[2] == 0) {
            return;
        }
        let level: int = 0;
        while (level + 1 < size[2] && ((size[0] >> level) > TONE_SIZE || (size[1] >> level) > TONE_SIZE)) {
            level++;
        }
        const width: int = (size[0] >> level) > 1 ? size[0] >> level : 1;
        const height: int = (size[1] >> level) > 1 ? size[1] >> level : 1;
        const isOpen: int[] = [];
        const isRead: int[] = [];
        for (let i = 0; i < mesh.vertexCount; i++) {
            isOpen.push(0);
            isRead.push(0);
        }
        for (const place of opening) {
            isOpen[place] = 1;
        }
        const sum: number[] = [0.0, 0.0, 0.0];
        let count = 0.0;
        for (let i = 0; i < welded.length; i++) {
            const vertex = mesh.indices[i];
            if (isOpen[welded[i]] == 0 || isRead[vertex] == 1) {
                continue;
            }
            isRead[vertex] = 1;
            const uv = vertex * FLOATS + TEX_COORD;
            const s: number = mesh.floats[uv];
            const t: number = mesh.floats[uv + 1];
            const u = factors[10] * s + factors[11] * t + factors[12];
            const v = factors[13] * s + factors[14] * t + factors[15];
            const x: int = <int>Math.floor((u - Math.floor(u)) * width);
            const y: int = <int>Math.floor((v - Math.floor(v)) * height);
            const texel = character.getTexel(state[2], level, x < width ? x : width - 1, y < height ? y : height - 1);
            for (let k = 0; k < 3; k++) {
                const c = ((texel >> (8 * k)) & 255) / 255.0;
                sum[k] += size[3] == 0 ? c : c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
            }
            count += 1.0;
        }
        for (let k = 0; k < 3; k++) {
            this.tone[k] *= sum[k] / count;
        }
    }
}
