// Where the lids of a character's eyes are, and how its eyes are turned, as the expressions have them: for the shaders' wet
// edges, shadows and refraction, and for face_chart.ts to place the makeup by.
//
// Imported with `import { Eyelids } from "./eyelids";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfCharacter, GltfCharacterCount } from "./gltf_character";
import { CharacterMesh, FLOATS, TEX_COORD } from "./character_mesh";
import { cross, minus, normalized } from "./skeleton_math";
import { clamp } from "./drawn_surface";

// The places of a lid, from the nose to the temple.
export const LID_PLACES: int = 33;
// Eyelids.copy's floats.
export const EYE_FLOATS: int = 12 + 2 * LID_PLACES;

// The points of an eye: the ends of its ball along x and y, then the upper lid's and the lower one's.
const POLES: int = 4;
const EYE_POINTS: int = POLES + 2 * LID_PLACES;
// The width and height of the grid the lids are found on, seen from the front.
const CELLS: int = 512;
const FAR = 1.0e30;
// How many of Humanoit's millimetres its eye's texture has across.
const TEXTURE_MILLIMETRES = 26.18;

// The skin and the eyes' balls of a character, by their materials' names; they take long to read.
@final
export class FaceMeshes {
    skins: CharacterMesh[] = [];
    eyes: CharacterMesh[] = [];

    constructor(character: GltfCharacter) {
        const draws = character.getCount(GltfCharacterCount.Draws);
        for (let d = 0; d < draws; d++) {
            const mesh = new CharacterMesh(character, d);
            const name = mesh.material < 0 ? "" : character.getMaterialName(mesh.material);
            if (name == "Character surface") {
                mesh.readVertices(character);
                this.skins.push(mesh);
            } else if (name == "Cornea and iris") {
                mesh.readVertices(character);
                this.eyes.push(mesh);
            }
        }
    }
}

// An eye's points, each by the triangle of the file it's on: that's vertices and how much of each, and where those are.
@final
export class LiddedEye {
    // One of Humanoit's, 0 if there is no such eye.
    millimetre = 0.0;
    vertices: int[] = [];
    weights: number[] = [];
    private positions: number[] = [];

    add(mesh: CharacterMesh, a: int, b: int, c: int, s: number, t: number) {
        const corners: int[] = [a, b, c];
        for (const corner of corners) {
            this.vertices.push(mesh.baseVertex + corner);
            for (let d = 0; d < 3; d++) {
                this.positions.push(mesh.floats[corner * FLOATS + d]);
            }
        }
        this.weights.push(1.0 - s - t);
        this.weights.push(s);
        this.weights.push(t);
    }

    // Where a point is in the file.
    place(point: int): number[] {
        const p: number[] = [0.0, 0.0, 0.0];
        for (let k = point * 3; k < point * 3 + 3; k++) {
            for (let d = 0; d < 3; d++) {
                p[d] += this.weights[k] * this.positions[k * 3 + d];
            }
        }
        return p;
    }

    // Where the character's last blend of expressions has it, in the model's own pose.
    blended(character: GltfCharacter, point: int): number[] {
        const p = this.place(point);
        const morph: f32[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        for (let k = point * 3; k < point * 3 + 3; k++) {
            if (this.weights[k] == 0.0) {
                continue;
            }
            character.copyMorph(this.vertices[k], Ref(morph[0]));
            for (let d = 0; d < 3; d++) {
                p[d] += this.weights[k] * morph[d];
            }
        }
        return p;
    }
}

function least(a: number, b: number, c: number): number {
    const ab = a < b ? a : b;
    return ab < c ? ab : c;
}

// Finds the lids around an eye: where, seen from the front, the skin starts to cover it.
@final
class LidFinder {
    private left = 0.0;
    private bottom = 0.0;
    private cell = 0.0;
    // How far ahead the ball and the skin are in each cell, and which of the skin's triangles that is.
    private ball: number[] = [];
    private skin: number[] = [];
    private covering: int[] = [];
    // The opening's rows by column.
    private from: int[] = [];
    private to: int[] = [];

    // The eye, its millimetre 0 if it has no lids there.
    find(eye: CharacterMesh, skin: CharacterMesh): LiddedEye {
        const none = new LiddedEye();
        const f = eye.floats;
        const low: number[] = [FAR, FAR, FAR];
        const high: number[] = [-FAR, -FAR, -FAR];
        const ends: int[] = [0, 0, 0, 0];
        for (const vertex of eye.indices) {
            for (let d = 0; d < 3; d++) {
                const p: number = f[vertex * FLOATS + d];
                if (p < low[d]) {
                    low[d] = p;
                    if (d < 2) {
                        ends[d * 2] = vertex;
                    }
                }
                if (p > high[d]) {
                    high[d] = p;
                    if (d < 2) {
                        ends[d * 2 + 1] = vertex;
                    }
                }
            }
        }
        const width = high[0] - low[0];
        const height = high[1] - low[1];
        this.left = low[0];
        this.bottom = low[1];
        this.cell = (width > height ? width : height) / (CELLS - 1.0);
        if (this.cell <= 0.0 || low[0] * high[0] <= 0.0) {
            return none;
        }
        const millimetre = this.textureScale(eye, 0.25 * low[2] + 0.75 * high[2]) / TEXTURE_MILLIMETRES;
        if (millimetre <= 0.0) {
            return none;
        }
        for (let i = 0; i < CELLS * CELLS; i++) {
            this.ball.push(-FAR);
            this.skin.push(-FAR);
            this.covering.push(-1);
        }
        this.cover(eye, false);
        this.cover(skin, true);
        const middle = 0.5 * (low[0] + high[0]);
        const start: int = <int>Math.floor((middle - low[0]) / this.cell);
        for (let i = 0; i < CELLS; i++) {
            this.from.push(0);
            this.to.push(-1);
        }
        // The opening, column by column from the middle.
        if (!this.open(start, 0, CELLS - 1)) {
            return none;
        }
        let first: int = start;
        let last: int = start;
        while (first > 0 && this.open(first - 1, this.from[first], this.to[first])) {
            first--;
        }
        while (last + 1 < CELLS && this.open(last + 1, this.from[last], this.to[last])) {
            last++;
        }
        // An eye without lids has its own outline.
        if (first == 0 || last == CELLS - 1 || last - first < LID_PLACES) {
            return none;
        }

        const found = new LiddedEye();
        for (const end of ends) {
            found.add(eye, end, end, end, 0.0, 0.0);
        }
        for (let side = 0; side < 2; side++) {
            for (let i = 0; i < LID_PLACES; i++) {
                const along = i / (LID_PLACES - 1.0);
                const x: int = <int>Math.floor(first + (last - first) * (middle < 0.0 ? 1.0 - along : along) + 0.5);
                const y: int = side == 0 ? this.to[x] + 1 : this.from[x] - 1;
                if (y < 0 || y >= CELLS || this.covering[y * CELLS + x] < 0) {
                    return none;
                }
                this.addPoint(found, skin, this.covering[y * CELLS + x], x, y);
            }
        }
        found.millimetre = millimetre;
        return found;
    }

    // How far x goes by the texture's u, on the front of the ball; 0 if it doesn't.
    private textureScale(eye: CharacterMesh, front: number): number {
        const f = eye.floats;
        let products = 0.0;
        let squares = 0.0;
        let sumX = 0.0;
        let sumU = 0.0;
        let count = 0.0;
        for (const vertex of eye.indices) {
            const v = vertex * FLOATS;
            if (f[v + 2] >= front) {
                sumX += f[v];
                sumU += f[v + TEX_COORD];
                count += 1.0;
            }
        }
        for (const vertex of eye.indices) {
            const v = vertex * FLOATS;
            if (f[v + 2] >= front) {
                const du = f[v + TEX_COORD] - sumU / count;
                products += du * (f[v] - sumX / count);
                squares += du * du;
            }
        }
        return products > 0.0 && squares > 0.0 ? products / squares : 0.0;
    }

    // Has the cells whose middle a mesh is in front of have how far ahead it is; of the skin, the triangle too.
    private cover(mesh: CharacterMesh, isSkin: boolean) {
        const depths = isSkin ? this.skin : this.ball;
        const f = mesh.floats;
        for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
            const a = mesh.indices[i] * FLOATS;
            const b = mesh.indices[i + 1] * FLOATS;
            const c = mesh.indices[i + 2] * FLOATS;
            const ax = (f[a] - this.left) / this.cell;
            const ay = (f[a + 1] - this.bottom) / this.cell;
            const bx = (f[b] - this.left) / this.cell;
            const by = (f[b + 1] - this.bottom) / this.cell;
            const cx = (f[c] - this.left) / this.cell;
            const cy = (f[c + 1] - this.bottom) / this.cell;
            const lowX = Math.ceil(least(ax, bx, cx));
            const highX = Math.floor(-least(-ax, -bx, -cx));
            const lowY = Math.ceil(least(ay, by, cy));
            const highY = Math.floor(-least(-ay, -by, -cy));
            if (highX < 0.0 || highY < 0.0 || lowX > CELLS - 1.0 || lowY > CELLS - 1.0) {
                continue;
            }
            const dx = bx - ax;
            const dy = by - ay;
            const ex = cx - ax;
            const ey = cy - ay;
            const det = dx * ey - ex * dy;
            if (Math.abs(det) < 1.0e-9) {
                continue;
            }
            const az: number = f[a + 2];
            const dz: number = f[b + 2] - az;
            const ez: number = f[c + 2] - az;
            const x0: int = lowX < 0.0 ? 0 : <int>lowX;
            const x1: int = highX > CELLS - 1.0 ? CELLS - 1 : <int>highX;
            const y0: int = lowY < 0.0 ? 0 : <int>lowY;
            const y1: int = highY > CELLS - 1.0 ? CELLS - 1 : <int>highY;
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    const s = ((x - ax) * ey - (y - ay) * ex) / det;
                    const t = (dx * (y - ay) - dy * (x - ax)) / det;
                    if (s < 0.0 || t < 0.0 || s + t > 1.0) {
                        continue;
                    }
                    const at = y * CELLS + x;
                    const z = az + s * dz + t * ez;
                    if (z > depths[at]) {
                        depths[at] = z;
                        if (isSkin) {
                            this.covering[at] = i;
                        }
                    }
                }
            }
        }
    }

    // Finds a column's opening, the longest run of the ball that touches the rows of the last column's. False if there's none.
    private open(x: int, near0: int, near1: int): boolean {
        let from: int = 0;
        let to: int = -1;
        let y: int = 0;
        while (y < CELLS) {
            if (!this.isOpen(x, y)) {
                y++;
                continue;
            }
            let end = y;
            while (end + 1 < CELLS && this.isOpen(x, end + 1)) {
                end++;
            }
            if (end >= near0 && y <= near1 && end - y > to - from) {
                from = y;
                to = end;
            }
            y = end + 1;
        }
        this.from[x] = from;
        this.to[x] = to;
        return to >= from;
    }

    private isOpen(x: int, y: int): boolean {
        return this.ball[y * CELLS + x] > this.skin[y * CELLS + x];
    }

    // The place of a triangle that's seen in the middle of a cell.
    private addPoint(eye: LiddedEye, skin: CharacterMesh, triangle: int, x: int, y: int) {
        const f = skin.floats;
        const a = skin.indices[triangle];
        const b = skin.indices[triangle + 1];
        const c = skin.indices[triangle + 2];
        const ax: number = f[a * FLOATS];
        const ay: number = f[a * FLOATS + 1];
        const px = this.left + x * this.cell - ax;
        const py = this.bottom + y * this.cell - ay;
        const dx = f[b * FLOATS] - ax;
        const dy = f[b * FLOATS + 1] - ay;
        const ex = f[c * FLOATS] - ax;
        const ey = f[c * FLOATS + 1] - ay;
        const det = dx * ey - ex * dy;
        eye.add(skin, a, b, c, (px * ey - py * ex) / det, (dx * py - dy * px) / det);
    }
}

@final
export class Eyelids {
    // The left and the right one.
    eyes: LiddedEye[] = [new LiddedEye(), new LiddedEye()];

    // Finds the lids in the skin. How many eyes have them.
    find(face: FaceMeshes): int {
        let count: int = 0;
        for (let e = 0; e < face.eyes.length; e++) {
            for (let s = 0; s < face.skins.length; s++) {
                const eye = new LidFinder().find(face.eyes[e], face.skins[s]);
                if (eye.millimetre > 0.0) {
                    const side: int = eye.place(0)[0] < 0.0 ? 1 : 0;
                    this.eyes[side] = eye;
                    count++;
                    break;
                }
            }
        }
        return count;
    }

    hasBoth(): boolean {
        return this.eyes[0].millimetre > 0.0 && this.eyes[1].millimetre > 0.0;
    }

    // The left (0) or right (1) eye as the character's last blend of expressions has it, in the model's own pose, EYE_FLOATS: the
    // axes that turn with the ball (9), the inner corner's |x|, how far the outer one is and a millimetre of Humanoit's (0: no eye
    // found), and the heights of the upper and lower lid at LID_PLACES from corner to corner.
    copy(character: GltfCharacter, side: int, dst: f32[]) {
        for (let i = 0; i < EYE_FLOATS; i++) {
            dst[i] = 0.0;
        }
        const eye = this.eyes[side];
        if (eye.millimetre == 0.0) {
            return;
        }
        // Where the ball's turn has taken the model's axes.
        const before = ballAxes(eye.place(0), eye.place(1), eye.place(2), eye.place(3));
        const after = ballAxes(eye.blended(character, 0), eye.blended(character, 1), eye.blended(character, 2),
            eye.blended(character, 3));
        for (let axis = 0; axis < 3; axis++) {
            for (let d = 0; d < 3; d++) {
                dst[axis * 3 + d] = before[axis] * after[d] + before[3 + axis] * after[3 + d] + before[6 + axis] * after[6 + d];
            }
        }

        const across: number[] = [];
        const heights: number[] = [];
        for (let i = 0; i < 2 * LID_PLACES; i++) {
            const p = eye.blended(character, POLES + i);
            across.push(Math.abs(p[0]));
            heights.push(p[1]);
        }
        const start = across[0];
        const span = across[LID_PLACES - 1] - start;
        const width = span > eye.millimetre ? span : eye.millimetre;
        dst[9] = start;
        dst[10] = width;
        dst[11] = eye.millimetre;
        for (let lid = 0; lid < 2; lid++) {
            const first = lid * LID_PLACES;
            // The raster's steps are smoothed out.
            const smoothed: number[] = [];
            for (let i = first; i < first + LID_PLACES; i++) {
                smoothed.push(i == first || i == first + LID_PLACES - 1 ? heights[i]
                    : 0.25 * heights[i - 1] + 0.5 * heights[i] + 0.25 * heights[i + 1]);
            }
            for (let i = 0; i < LID_PLACES; i++) {
                const x = start + width * i / (LID_PLACES - 1.0);
                let k: int = 1;
                while (k + 1 < LID_PLACES && across[first + k] < x) {
                    k++;
                }
                const from = across[first + k - 1];
                const step = across[first + k] - from;
                const t = clamp((x - from) / (step > 1.0e-6 ? step : 1.0e-6), 0.0, 1.0);
                dst[12 + i * 2 + lid] = smoothed[k - 1] * (1.0 - t) + smoothed[k] * t;
            }
        }
    }
}

// The ball's axes, 9 numbers, by its ends along x and y.
function ballAxes(left: number[], right: number[], bottom: number[], top: number[]): number[] {
    const x = normalized(minus(right, left));
    const z = normalized(cross(x, minus(top, bottom)));
    const y = cross(z, x);
    return [x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2]];
}
