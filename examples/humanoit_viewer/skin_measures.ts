// What a character's file doesn't say of its vertices, measured as it's loaded: how open the skin of the head is, how thin its
// body is, how wide the hairs of the brows and lashes are, and the normals of what has none.
//
// Imported with `import { measureCharacter } from "./skin_measures";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfCharacter, GltfCharacterCount } from "./gltf_character";
import { CharacterMesh, COLOR, FLOATS, NORMAL, SOLID, TANGENT, TEX_COORD, THICKNESS } from "./character_mesh";
import { clamp, floatZeros } from "./drawn_surface";

const FAR = 1.0e30;

// The directions the head is seen from, and the cells across the picture of it from each.
const DIRECTIONS: int = 64;
const PICTURE: int = 768;
// How far around the eyes that is, and how far off the skin what hides it is, in metres.
const HEAD_REACH = 0.14;
const BIAS = 0.0006;

// The grid's cells and the rays, in metres, and the cells of a block of it: along an edge, and all.
const CELL = 0.004;
const RAY_REACH = 0.001 * SOLID;
const EDGE: int = 8; // the shifts below are its
const BLOCK: int = EDGE * EDGE * EDGE;
// Millimetres that let 1/e of the red light through.
const SKIN_DEPTH = 4.0;
// The rays around the first one, and how far they lean from it, in radians.
const AROUND: int = 8;
const TILT = 0.45;
// Floats of a triangle there: a corner, the ways to the other two, and their cross product.
const TRIANGLE: int = 12;

function least(a: number, b: number, c: number): number {
    const ab = a < b ? a : b;
    return ab < c ? ab : c;
}

function most(a: number, b: number, c: number): number {
    const ab = a > b ? a : b;
    return ab > c ? ab : c;
}

// Of the picture's cells, the first one from x on and the last one up to it, one past the other where there's none.
function firstCell(x: number): int {
    if (x <= 0.0) {
        return 0;
    }
    const cell: int = <int>x;
    return cell < x ? cell + 1 : cell;
}

function lastCell(x: number): int {
    return x < 0.0 ? -1 : x < PICTURE - 1 ? <int>x : PICTURE - 1;
}

// The draws of a material's name.
function meshesOf(character: GltfCharacter, name: string): CharacterMesh[] {
    const meshes: CharacterMesh[] = [];
    const draw: int[] = [0, 0, 0, 0, 0, 0];
    for (let d = 0; d < character.getCount(GltfCharacterCount.Draws); d++) {
        character.copyDraw(d, Ref(draw[0]));
        if (character.getMaterialName(draw[2]) == name) {
            meshes.push(new CharacterMesh(character, d));
        }
    }
    return meshes;
}

function isOpaque(character: GltfCharacter, material: int): boolean {
    const factors = floatZeros(38);
    const state: int[] = [0, 0, 0, 0, 0, 0];
    character.copyMaterial(material, Ref(factors[0]), Ref(state[0]));
    return state[0] == 0;
}

// Gives the hairs, a ribbon of two vertices across each, half their width as tangents.
function measureFibers(character: GltfCharacter, name: string) {
    for (const mesh of meshesOf(character, name)) {
        mesh.readVertices(character);
        const f = mesh.floats;
        const tangents = floatZeros(mesh.vertexCount * 4);
        for (let i = 0; i < mesh.vertexCount; i++) {
            const other: int = i % 2 == 0 ? i + 1 : i - 1;
            if (other >= mesh.vertexCount) {
                continue;
            }
            const v = i * FLOATS;
            const w = other * FLOATS;
            if (f[v + TEX_COORD + 1] == f[w + TEX_COORD + 1] && Math.abs(f[v + TEX_COORD] - f[w + TEX_COORD]) == 1.0) {
                for (let d = 0; d < 3; d++) {
                    tangents[i * 4 + d] = 0.5 * (f[v + d] - f[w + d]);
                }
            }
        }
        if (mesh.vertexCount > 0) {
            character.setVertexValues(mesh.baseVertex, mesh.vertexCount, TANGENT, 4, Ref(tangents[0]));
        }
    }
}

// Smooth normals, for the triangles without any.
function makeNormals(character: GltfCharacter) {
    const bare: CharacterMesh[] = [];
    const draw: int[] = [0, 0, 0, 0, 0, 0];
    const index: int[] = [0];
    const joints: int[] = [0, 0, 0, 0];
    const vertex = floatZeros(FLOATS);
    for (let d = 0; d < character.getCount(GltfCharacterCount.Draws); d++) {
        character.copyDraw(d, Ref(draw[0]));
        if (draw[4] == 0) {
            continue;
        }
        character.copyIndices(draw[3], 1, Ref(index[0]));
        character.copyVertices(draw[5] + index[0], 1, Ref(vertex[0]), Ref(joints[0]));
        if (vertex[NORMAL] == 0.0 && vertex[NORMAL + 1] == 0.0 && vertex[NORMAL + 2] == 0.0) {
            const mesh = new CharacterMesh(character, d);
            mesh.readVertices(character);
            bare.push(mesh);
        }
    }
    for (const mesh of bare) {
        const f = mesh.floats;
        const normals = floatZeros(mesh.vertexCount * 3);
        for (const other of bare) {
            // Draws of the same vertices.
            if (other.baseVertex != mesh.baseVertex) {
                continue;
            }
            for (let i = 0; i + 2 < other.indices.length; i += 3) {
                const p = other.indices[i];
                const q = other.indices[i + 1];
                const r = other.indices[i + 2];
                if (p >= mesh.vertexCount || q >= mesh.vertexCount || r >= mesh.vertexCount) {
                    continue;
                }
                const ax: number = f[q * FLOATS] - f[p * FLOATS];
                const ay: number = f[q * FLOATS + 1] - f[p * FLOATS + 1];
                const az: number = f[q * FLOATS + 2] - f[p * FLOATS + 2];
                const bx: number = f[r * FLOATS] - f[p * FLOATS];
                const by: number = f[r * FLOATS + 1] - f[p * FLOATS + 1];
                const bz: number = f[r * FLOATS + 2] - f[p * FLOATS + 2];
                for (let k = 0; k < 3; k++) {
                    const n = other.indices[i + k] * 3;
                    normals[n] += ay * bz - az * by;
                    normals[n + 1] += az * bx - ax * bz;
                    normals[n + 2] += ax * by - ay * bx;
                }
            }
        }
        for (let n = 0; n < normals.length; n += 3) {
            const x: number = normals[n];
            const y: number = normals[n + 1];
            const z: number = normals[n + 2];
            const length = Math.sqrt(x * x + y * y + z * z);
            for (let d = 0; d < 3 && length > 0.0; d++) {
                normals[n + d] = normals[n + d] / length;
            }
        }
        character.setVertexValues(mesh.baseVertex, mesh.vertexCount, NORMAL, 3, Ref(normals[0]));
    }
}

// The opaque skin, all its draws as one.
@final
class Skin {
    // By vertex; those no triangle has aren't used.
    count: int = 0;
    places: f32[] = [];
    normals: f32[] = [];
    isUsed: int[] = [];
    // Three a triangle.
    corners: int[] = [];
    // How much of what's around sees each vertex, but 0 where the eyes are behind.
    openness: f32[] = [];
    // The vertices follow the character's from baseVertices on, as many as counts.
    private baseVertices: int[] = [];
    private counts: int[] = [];
    private alphas: f32[] = [];

    constructor(character: GltfCharacter) {
        const starts: int[] = [];
        for (const mesh of meshesOf(character, "Character surface")) {
            if (!isOpaque(character, mesh.material) || mesh.vertexCount == 0) {
                continue;
            }
            mesh.readVertices(character);
            // Draws of the same vertices have them once.
            let part: int = -1;
            for (let i = 0; i < this.baseVertices.length; i++) {
                part = this.baseVertices[i] == mesh.baseVertex && this.counts[i] >= mesh.vertexCount ? i : part;
            }
            if (part < 0) {
                part = this.baseVertices.length;
                this.baseVertices.push(mesh.baseVertex);
                this.counts.push(mesh.vertexCount);
                starts.push(this.count);
                this.count += mesh.vertexCount;
                for (let i = 0; i < mesh.vertexCount; i++) {
                    const v = i * FLOATS;
                    for (let d = 0; d < 3; d++) {
                        this.places.push(mesh.floats[v + d]);
                        this.normals.push(mesh.floats[v + NORMAL + d]);
                    }
                    this.alphas.push(mesh.floats[v + COLOR + 3]);
                    this.isUsed.push(0);
                    this.openness.push(1.0);
                }
            }
            const whole: int = mesh.indices.length - mesh.indices.length % 3;
            for (let i = 0; i < whole; i++) {
                const corner = starts[part] + mesh.indices[i];
                this.corners.push(corner);
                this.isUsed[corner] = 1;
            }
        }
    }

    // How much of what's around them the points of a Humanoit head see, without its hair, into the colors' alpha, which opaque
    // materials have no other use for: the nostrils are dark by it. The editor has it baked; the files don't.
    measureOpenness(character: GltfCharacter) {
        const low: number[] = [FAR, FAR, FAR];
        const high: number[] = [-FAR, -FAR, -FAR];
        for (const eye of meshesOf(character, "Cornea and iris")) {
            eye.readVertices(character);
            for (const vertex of eye.indices) {
                for (let d = 0; d < 3; d++) {
                    const p: number = eye.floats[vertex * FLOATS + d];
                    low[d] = p < low[d] ? p : low[d];
                    high[d] = p > high[d] ? p : high[d];
                }
            }
        }
        if (low[0] >= high[0]) {
            return;
        }
        const x0 = 0.5 * (low[0] + high[0]);
        const y0 = 0.5 * (low[1] + high[1]) - 0.02;
        const z0 = high[2] - 0.05;

        // The skin's triangles there, and their vertices: the ways from the middle, and the normals.
        const numbers: int[] = [];
        for (let i = 0; i < this.count; i++) {
            numbers.push(-1);
        }
        const points: int[] = [];
        const corners: int[] = [];
        const ways: number[] = [];
        for (let i = 0; i < this.corners.length; i += 3) {
            let isInside = true;
            for (let k = 0; k < 3; k++) {
                const p = this.corners[i + k] * 3;
                isInside = isInside && Math.abs(this.places[p] - x0) < HEAD_REACH && Math.abs(this.places[p + 1] - y0) < HEAD_REACH
                    && Math.abs(this.places[p + 2] - z0) < HEAD_REACH;
            }
            for (let k = 0; k < 3 && isInside; k++) {
                const vertex = this.corners[i + k];
                if (numbers[vertex] < 0) {
                    numbers[vertex] = points.length;
                    points.push(vertex);
                    ways.push(this.places[vertex * 3] - x0);
                    ways.push(this.places[vertex * 3 + 1] - y0);
                    ways.push(this.places[vertex * 3 + 2] - z0);
                    ways.push(this.normals[vertex * 3]);
                    ways.push(this.normals[vertex * 3 + 1]);
                    ways.push(this.normals[vertex * 3 + 2]);
                }
                corners.push(numbers[vertex]);
            }
        }
        if (points.length == 0) {
            return;
        }

        const seen: number[] = [];
        const facing: number[] = [];
        for (let i = 0; i < points.length; i++) {
            seen.push(0.0);
            facing.push(0.0);
        }
        const picture = floatZeros(PICTURE * PICTURE);
        const drawn: number[] = [];
        for (let i = 0; i < points.length * 3; i++) {
            drawn.push(0.0);
        }
        for (let n = 0; n < DIRECTIONS; n++) {
            // Evenly over the sphere, along a spiral.
            const z = 1.0 - (2.0 * n + 1.0) / DIRECTIONS;
            const across = Math.sqrt(1.0 - z * z);
            const to = [across * Math.cos(2.3999632 * n), across * Math.sin(2.3999632 * n), z];
            this.lookFrom(to, ways, corners, picture, drawn, seen, facing);
        }
        for (let i = 0; i < points.length; i++) {
            const p = points[i] * 3;
            const share = facing[i] > 0.0 ? seen[i] / facing[i] : 1.0;
            // The lids unfold as they close: what they hide now they won't then.
            let away = 0.0;
            for (let d = 0; d < 3; d++) {
                away = most(away, low[d] - this.places[p + d], this.places[p + d] - high[d]);
            }
            const t = clamp((away - 0.002) / 0.008, 0.0, 1.0);
            this.openness[points[i]] = share * t;
            // An ear isn't as deep: more of the light finds its way there.
            const aside = clamp((Math.abs(this.places[p] - x0) - 0.03) / 0.02, 0.0, 1.0);
            this.alphas[points[i]] = 1.0 + (share - 1.0) * t * (1.0 - 0.55 * aside);
        }
        let first: int = 0;
        for (let i = 0; i < this.counts.length; i++) {
            character.setVertexValues(this.baseVertices[i], this.counts[i], COLOR + 3, 1, Ref(this.alphas[first]));
            first += this.counts[i];
        }
    }

    // Adds what's seen of each point from a direction, and what would be if nothing were ahead of it. ways has 6 numbers a
    // point: from the middle, and its normal; picture and drawn are room to work in.
    private lookFrom(to: number[], ways: number[], corners: int[], picture: f32[], drawn: number[], seen: number[],
        facing: number[]) {
        const tx = to[0];
        const ty = to[1];
        const tz = to[2];
        const flat = Math.sqrt(tx * tx + ty * ty);
        const side = 1.0 / (flat > 1.0e-6 ? flat : 1.0e-6);
        const rx = -ty * side;
        const ry = tx * side;
        const ux = -tz * ry;
        const uy = tz * rx;
        const uz = tx * ry - ty * rx;
        const extent = HEAD_REACH * 1.7320508;
        const scale = PICTURE / (2.0 * extent);
        for (let i = 0; i < drawn.length; i += 3) {
            const x = ways[2 * i];
            const y = ways[2 * i + 1];
            const z = ways[2 * i + 2];
            drawn[i] = (x * rx + y * ry + extent) * scale;
            drawn[i + 1] = (x * ux + y * uy + z * uz + extent) * scale;
            drawn[i + 2] = x * tx + y * ty + z * tz;
        }
        for (let i = 0; i < picture.length; i++) {
            picture[i] = -FAR;
        }
        // What's nearest. The picture's cells are smaller than most triangles are apart: many have none.
        for (let i = 0; i < corners.length; i += 3) {
            const a = corners[i] * 3;
            const b = corners[i + 1] * 3;
            const c = corners[i + 2] * 3;
            const y0 = drawn[a + 1];
            const y1 = drawn[b + 1];
            const y2 = drawn[c + 1];
            const low = firstCell(least(y0, y1, y2));
            const high = lastCell(most(y0, y1, y2));
            if (low > high) {
                continue;
            }
            const x0 = drawn[a];
            const x1 = drawn[b];
            const x2 = drawn[c];
            const left = firstCell(least(x0, x1, x2));
            const right = lastCell(most(x0, x1, x2));
            if (left > right) {
                continue;
            }
            const dx = x1 - x0;
            const dy = y1 - y0;
            const ex = x2 - x0;
            const ey = y2 - y0;
            const det = dx * ey - ex * dy;
            if (Math.abs(det) < 1.0e-9) {
                continue;
            }
            const scaled = 1.0 / det;
            const from = drawn[a + 2];
            const db = drawn[b + 2] - from;
            const dc = drawn[c + 2] - from;
            // What changes with each cell along a row.
            const ds = ey * scaled;
            const dt = -dy * scaled;
            const deeper = ds * db + dt * dc;
            for (let y = low; y <= high; y++) {
                const s0 = -(x0 * ey + (y - y0) * ex) * scaled;
                const t0 = (dx * (y - y0) + dy * x0) * scaled;
                const depth0 = from + s0 * db + t0 * dc;
                let isInside = false;
                for (let x = left; x <= right; x++) {
                    const s = s0 + x * ds;
                    const t = t0 + x * dt;
                    if (s < 0.0 || t < 0.0 || s + t > 1.0) {
                        if (isInside) {
                            break;
                        }
                        continue;
                    }
                    isInside = true;
                    const depth = depth0 + x * deeper;
                    if (depth > picture[y * PICTURE + x]) {
                        picture[y * PICTURE + x] = depth;
                    }
                }
            }
        }
        for (let i = 0; i < seen.length; i++) {
            const nx = ways[i * 6 + 3];
            const ny = ways[i * 6 + 4];
            const nz = ways[i * 6 + 5];
            const cosine = nx * tx + ny * ty + nz * tz;
            if (cosine <= 0.0) {
                continue;
            }
            // From just off the skin.
            const x: int = <int>(clamp(drawn[i * 3] + BIAS * scale * (nx * rx + ny * ry) + 0.5, 0.0, PICTURE - 1.0));
            const y: int = <int>(clamp(drawn[i * 3 + 1] + BIAS * scale * (nx * ux + ny * uy + nz * uz) + 0.5, 0.0,
                PICTURE - 1.0));
            facing[i] += cosine;
            if (picture[y * PICTURE + x] <= drawn[i * 3 + 2] + BIAS * cosine + BIAS) {
                seen[i] += cosine;
            }
        }
    }

    // How thin the body is at each vertex, for the light that comes through ears and fingers: rays go in around the normal, and
    // out where light gets in (not in the mouth). After the thickness that Humanoit's skin takes from its data.
    measureThickness(character: GltfCharacter) {
        const grid = new SkinGrid();
        if (!grid.build(this.places, this.corners, this.isUsed)) {
            return;
        }
        const turns: number[] = [];
        for (let ray = 0; ray < AROUND; ray++) {
            const turn = 2.0 * Math.PI * (ray + 1) / AROUND;
            turns.push(Math.sin(TILT) * Math.cos(turn));
            turns.push(Math.sin(TILT) * Math.sin(turn));
        }
        const thickness: f32[] = [];
        for (let i = 0; i < this.count; i++) {
            thickness.push(SOLID);
            if (this.isUsed[i] == 0) {
                continue;
            }
            const nx: number = this.normals[i * 3];
            const ny: number = this.normals[i * 3 + 1];
            const nz: number = this.normals[i * 3 + 2];
            const x = this.places[i * 3] - 0.0001 * nx;
            const y = this.places[i * 3 + 1] - 0.0001 * ny;
            const z = this.places[i * 3 + 2] - 0.0001 * nz;
            // Across the normal.
            let rx = Math.abs(ny) < 0.9 ? nz : 0.0;
            let ry = Math.abs(ny) < 0.9 ? 0.0 : -nz;
            let rz = Math.abs(ny) < 0.9 ? -nx : ny;
            const length = Math.sqrt(rx * rx + ry * ry + rz * rz);
            const scale = length > 0.0 ? 1.0 / length : 0.0;
            rx *= scale;
            ry *= scale;
            rz *= scale;
            const ux = ny * rz - nz * ry;
            const uy = nz * rx - nx * rz;
            const uz = nx * ry - ny * rx;
            let through = grid.lightAlong(this.openness, x, y, z, -nx, -ny, -nz, 1.0);
            const cosine = Math.cos(TILT);
            for (let ray = 0; ray < AROUND; ray++) {
                const right = turns[ray * 2];
                const up = turns[ray * 2 + 1];
                through += grid.lightAlong(this.openness, x, y, z, right * rx + up * ux - cosine * nx,
                    right * ry + up * uy - cosine * ny, right * rz + up * uz - cosine * nz, cosine);
            }
            const millimetres = -SKIN_DEPTH * Math.log(through / (AROUND + 1.0) + 1.0e-9);
            thickness[i] = millimetres < SOLID ? millimetres : SOLID;
        }
        let first: int = 0;
        for (let i = 0; i < this.counts.length; i++) {
            character.setVertexValues(this.baseVertices[i], this.counts[i], THICKNESS, 1, Ref(thickness[first]));
            first += this.counts[i];
        }
    }
}

// The skin's triangles by the cells of a grid that they touch, which has its cells by blocks: those without any skin aren't there.
@final
class SkinGrid {
    private low: number[] = [FAR, FAR, FAR];
    private size: int[] = [0, 0, 0];
    // Where each block's cells start, -1 for those that aren't there.
    private blocks: int[] = [];
    private blockRow: int = 0;
    private blockLayer: int = 0;
    private corners: int[] = [];
    private shapes: f32[] = [];
    // Where each cell's triangles start among those of all.
    private starts: int[] = [];
    private triangles: int[] = [];
    // By cell, the direction its triangles face and how much of a ray has to go along it, 4 floats: with less, all of them are
    // ways in.
    private cones: f32[] = [];

    // False if there's nothing to measure, or the figure isn't in metres.
    build(places: f32[], corners: int[], isUsed: int[]): boolean {
        const high: number[] = [-FAR, -FAR, -FAR];
        for (let i = 0; i < isUsed.length; i++) {
            for (let d = 0; d < 3 && isUsed[i] == 1; d++) {
                const p: number = places[i * 3 + d];
                this.low[d] = p < this.low[d] ? p : this.low[d];
                high[d] = p > high[d] ? p : high[d];
            }
        }
        if (corners.length == 0 || most(high[0] - this.low[0], high[1] - this.low[1], high[2] - this.low[2]) > 4.0) {
            return false;
        }
        for (let d = 0; d < 3; d++) {
            this.size[d] = <int>Math.floor((high[d] - this.low[d]) / CELL) + 1;
        }
        // The cells each triangle is in: from and to, 3 each.
        const boxes: int[] = [];
        for (let i = 0; i < corners.length; i += 3) {
            const a = corners[i] * 3;
            const b = corners[i + 1] * 3;
            const c = corners[i + 2] * 3;
            for (let d = 0; d < 3; d++) {
                boxes.push(this.cellOf(least(places[a + d], places[b + d], places[c + d]), d));
            }
            for (let d = 0; d < 3; d++) {
                boxes.push(this.cellOf(most(places[a + d], places[b + d], places[c + d]), d));
            }
            const ax: number = places[b] - places[a];
            const ay: number = places[b + 1] - places[a + 1];
            const az: number = places[b + 2] - places[a + 2];
            const bx: number = places[c] - places[a];
            const by: number = places[c + 1] - places[a + 1];
            const bz: number = places[c + 2] - places[a + 2];
            this.shapes.push(places[a]);
            this.shapes.push(places[a + 1]);
            this.shapes.push(places[a + 2]);
            this.shapes.push(ax);
            this.shapes.push(ay);
            this.shapes.push(az);
            this.shapes.push(bx);
            this.shapes.push(by);
            this.shapes.push(bz);
            this.shapes.push(ay * bz - az * by);
            this.shapes.push(az * bx - ax * bz);
            this.shapes.push(ax * by - ay * bx);
            for (let k = 0; k < 3; k++) {
                this.corners.push(corners[i + k]);
            }
        }
        this.blockRow = (this.size[0] + EDGE - 1) / EDGE;
        this.blockLayer = this.blockRow * ((this.size[1] + EDGE - 1) / EDGE);
        for (let i = 0; i < this.blockLayer * ((this.size[2] + EDGE - 1) / EDGE); i++) {
            this.blocks.push(-1);
        }
        const next: int[] = [];
        // How many are in each, then which.
        for (let pass = 0; pass < 2; pass++) {
            for (let i = 0; i < boxes.length; i += 6) {
                for (let z = boxes[i + 2]; z <= boxes[i + 5]; z++) {
                    for (let y = boxes[i + 1]; y <= boxes[i + 4]; y++) {
                        for (let x = boxes[i]; x <= boxes[i + 3]; x++) {
                            const block = this.blockOf(x, y, z);
                            if (this.blocks[block] < 0) {
                                this.blocks[block] = next.length;
                                for (let k = 0; k < BLOCK; k++) {
                                    next.push(0);
                                }
                            }
                            const cell = this.blocks[block] + (((z & 7) << 6) | ((y & 7) << 3) | (x & 7));
                            if (pass == 1) {
                                this.triangles[next[cell]] = i / 6;
                            }
                            next[cell]++;
                        }
                    }
                }
            }
            if (pass == 0) {
                let first: int = 0;
                for (let cell = 0; cell < next.length; cell++) {
                    this.starts.push(first);
                    first += next[cell];
                    next[cell] = this.starts[cell];
                }
                this.starts.push(first);
                for (let i = 0; i < first; i++) {
                    this.triangles.push(0);
                }
            }
        }
        this.findCones();
        return true;
    }

    private findCones() {
        const shapes = this.shapes;
        const lengths: number[] = [];
        for (let t = 0; t < shapes.length; t += TRIANGLE) {
            const x: number = shapes[t + 9];
            const y: number = shapes[t + 10];
            const z: number = shapes[t + 11];
            const length = Math.sqrt(x * x + y * y + z * z);
            lengths.push(length > 0.0 ? 1.0 / length : 0.0);
        }
        for (let cell = 0; cell + 1 < this.starts.length; cell++) {
            const first = this.starts[cell];
            const end = this.starts[cell + 1];
            let x = 0.0;
            let y = 0.0;
            let z = 0.0;
            for (let i = first; i < end; i++) {
                const t = this.triangles[i] * TRIANGLE;
                const scale = lengths[this.triangles[i]];
                x += scale * shapes[t + 9];
                y += scale * shapes[t + 10];
                z += scale * shapes[t + 11];
            }
            const length = Math.sqrt(x * x + y * y + z * z);
            const scale = length > 0.0 ? 1.0 / length : 0.0;
            // The cosine of the widest angle to it.
            let widest = 1.0;
            for (let i = first; i < end; i++) {
                const t = this.triangles[i] * TRIANGLE;
                const along = scale * lengths[this.triangles[i]] * (x * shapes[t + 9] + y * shapes[t + 10] + z * shapes[t + 11]);
                widest = along < widest ? along : widest;
            }
            this.cones.push(x * scale);
            this.cones.push(y * scale);
            this.cones.push(z * scale);
            // With some room for rounding.
            this.cones.push(widest > 0.01 ? -Math.sqrt(1.0 - widest * widest) - 0.001 : -2.0);
        }
    }

    private blockOf(x: int, y: int, z: int): int {
        return (z >> 3) * this.blockLayer + (y >> 3) * this.blockRow + (x >> 3);
    }

    private cellOf(x: number, d: int): int {
        return <int>clamp((x - this.low[d]) / CELL, 0.0, this.size[d] - 1.0);
    }

    // How much light comes in along a ray, from where it leaves the skin; cosine: how straight it goes in.
    lightAlong(openness: f32[], fx: number, fy: number, fz: number, tx: number, ty: number, tz: number, cosine: number): number {
        const shapes = this.shapes;
        const starts = this.starts;
        const triangles = this.triangles;
        const cones = this.cones;
        const rows = this.size[1];
        const layers = this.size[2];
        let cx = this.cellOf(fx, 0);
        let cy = this.cellOf(fy, 1);
        let cz = this.cellOf(fz, 2);
        const sx: int = tx < 0.0 ? -1 : 1;
        const sy: int = ty < 0.0 ? -1 : 1;
        const sz: int = tz < 0.0 ? -1 : 1;
        // How far it is to the next cell along each axis, and through one.
        let aheadX = this.edge(fx, tx, 0, cx);
        let aheadY = this.edge(fy, ty, 1, cy);
        let aheadZ = this.edge(fz, tz, 2, cz);
        const acrossX = Math.abs(tx) > 1.0e-9 ? CELL / Math.abs(tx) : FAR;
        const acrossY = Math.abs(ty) > 1.0e-9 ? CELL / Math.abs(ty) : FAR;
        const acrossZ = Math.abs(tz) > 1.0e-9 ? CELL / Math.abs(tz) : FAR;
        const row = this.size[0];
        const blocks = this.blocks;
        const blockRow = this.blockRow;
        const blockLayer = this.blockLayer;
        let nearest = RAY_REACH;
        let left: int = -1;
        let leftU = 0.0;
        let leftV = 0.0;
        let entered = 0.0;
        while (entered <= nearest) {
            const block = blocks[(cz >> 3) * blockLayer + (cy >> 3) * blockRow + (cx >> 3)];
            const cell: int = block < 0 ? 0 : block + (((cz & 7) << 6) | ((cy & 7) << 3) | (cx & 7));
            const cone = cell * 4;
            const isWayIn = block < 0 || cones[cone] * tx + cones[cone + 1] * ty + cones[cone + 2] * tz < cones[cone + 3];
            const end = isWayIn ? 0 : starts[cell + 1];
            for (let i = starts[cell]; i < end; i++) {
                const t = triangles[i] * TRIANGLE;
                const nx: number = shapes[t + 9];
                const ny: number = shapes[t + 10];
                const nz: number = shapes[t + 11];
                const facing = nx * tx + ny * ty + nz * tz;
                if (facing <= 1.0e-14) {
                    continue; // that's a way in
                }
                const ox = fx - shapes[t];
                const oy = fy - shapes[t + 1];
                const oz = fz - shapes[t + 2];
                const distance = -(nx * ox + ny * oy + nz * oz) / facing;
                if (distance < 0.0003 || distance >= nearest) {
                    continue;
                }
                const qx = oy * tz - oz * ty;
                const qy = oz * tx - ox * tz;
                const qz = ox * ty - oy * tx;
                const u = -(qx * shapes[t + 6] + qy * shapes[t + 7] + qz * shapes[t + 8]) / facing;
                const v = (qx * shapes[t + 3] + qy * shapes[t + 4] + qz * shapes[t + 5]) / facing;
                if (u < 0.0 || v < 0.0 || u + v > 1.0) {
                    continue;
                }
                nearest = distance;
                left = triangles[i] * 3;
                leftU = u;
                leftV = v;
            }
            if (aheadX < aheadY && aheadX < aheadZ) {
                entered = aheadX;
                aheadX += acrossX;
                cx += sx;
            } else if (aheadX >= aheadY && aheadY < aheadZ) {
                entered = aheadY;
                aheadY += acrossY;
                cy += sy;
            } else {
                entered = aheadZ;
                aheadZ += acrossZ;
                cz += sz;
            }
            if (cx < 0 || cy < 0 || cz < 0 || cx >= row || cy >= rows || cz >= layers) {
                break;
            }
        }
        if (left < 0) {
            return 0.0;
        }
        const open = (1.0 - leftU - leftV) * openness[this.corners[left]] + leftU * openness[this.corners[left + 1]]
            + leftV * openness[this.corners[left + 2]];
        const t = clamp((open - 0.02) / 0.08, 0.0, 1.0);
        return t * t * (3.0 - 2.0 * t) * Math.exp(-1000.0 * nearest * cosine / SKIN_DEPTH);
    }

    private edge(from: number, to: number, d: int, cell: int): number {
        if (Math.abs(to) <= 1.0e-9) {
            return FAR;
        }
        const ahead = (this.low[d] + CELL * (to < 0.0 ? cell : cell + 1) - from) / to;
        return ahead > 0.0 ? ahead : 0.0;
    }
}

// Before the uploads, and before anything looks at the vertices.
export function measureCharacter(character: GltfCharacter) {
    makeNormals(character);
    measureFibers(character, "Eyebrows");
    measureFibers(character, "Lashes");
    const skin = new Skin(character);
    skin.measureOpenness(character);
    skin.measureThickness(character);
}
