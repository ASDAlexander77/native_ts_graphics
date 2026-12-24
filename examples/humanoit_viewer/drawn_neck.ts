// The join between the drawn head and the body: from the opening the body's cut left (GltfCharacter.cutNeck) over a
// ring around the middle of the neck to a socket cut into the floor of the skull. Its shape is worked out again for
// every pose, in units of the head's height. Ported from Humanoit (github.com/azakhary/humanoit,
// src/portrait/anime-neck.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under the MIT License:
// drawn_head.ts has its text.
//
// Imported with `import { DrawnNeck } from "./drawn_neck";` and listed in humanoit_viewer's sources.

import { VERTEX_FLOATS, clamp, computeNormals, floatZeros, smooth } from "./drawn_surface";

const COLUMNS = 128;
// Rows from the opening to the middle, and from there to the socket.
const LOWER = 8;
const UPPER = 15;
const ROWS = LOWER + UPPER;
const TURN = 2.0 * Math.PI;

// The socket's half width and depth, and its middle's depth.
const SOCKET_X = 0.2093;
const SOCKET_Z = 0.2455;
const SOCKET_CENTER = -0.05;

function zeros(count: int): number[] {
    const values: number[] = [];
    for (let i = 0; i < count; i++) {
        values.push(0.0);
    }
    return values;
}

function length3(x: number, y: number, z: number): number {
    return Math.sqrt(x * x + y * y + z * z);
}

@final
export class DrawnNeck {
    vertices: f32[];
    indices: int[] = [];
    // The skull's triangles without the socket's.
    skullIndices: int[] = [];
    // For the neck's shadows: its axis, its middle, and a plane's coefficients for fading from the opening upwards.
    axis: number[] = [0.0, 1.0, 0.0];
    center: number[] = [0.0, 0.0, 0.0];
    fade: number[] = [0.0, 0.0, 0.0, 0.0];

    // Rings: the body's opening, the socket's rim, and the skull's vertices around it.
    private bottomCount: int;
    private bottomAngles: number[] = [];
    private rimStart: int;
    private rimAngles: number[] = [];
    // Of each rim vertex: the skull's vertices it's between, and how far from the first to the second.
    private rimFrom: int[] = [];
    private rimTo: int[] = [];
    private rimAt: number[] = [];
    private outerStart: int;
    private outer: int[] = [];
    // Of each column: the vertices of a ring it's between and how far.
    private lowSamples: int[] = [];
    private lowAt: number[] = [];
    private highSamples: int[] = [];
    private highAt: number[] = [];

    // skull and skullTriangles: the closed shell's; bottom: the opening's positions as posed now, 3 a vertex.
    constructor(skull: f32[], skullTriangles: int[], bottom: number[]) {
        this.bottomCount = bottom.length / 3;
        this.bottomAngles = this.polar(bottom);
        this.rimStart = this.bottomCount + (ROWS - 1) * COLUMNS;
        this.outerStart = this.rimStart;

        const patch = this.cutSocket(skull, skullTriangles);
        this.outerStart = this.rimStart + this.rimAngles.length;
        const circle: number[] = [];
        for (let i = 0; i < COLUMNS; i++) {
            circle.push(i * TURN / COLUMNS);
        }
        this.stitch(this.bottomAngles, 0, circle, this.row(1));
        for (let j = 2; j < ROWS; j++) {
            this.stitch(circle, this.row(j - 1), circle, this.row(j));
        }
        this.stitch(circle, this.row(ROWS - 1), this.rimAngles, this.rimStart);
        for (const corner of patch) {
            // The skull's vertices are there as -1 - index.
            this.indices.push(corner >= 0 ? this.rimStart + corner : this.outerStart - 1 - corner);
        }
        this.sampleRing(this.bottomAngles, this.lowSamples, this.lowAt);
        this.sampleRing(this.rimAngles, this.highSamples, this.highAt);

        const count = this.outerStart + this.outer.length;
        this.vertices = floatZeros(count * VERTEX_FLOATS);
        // The last float: 0 at the opening to 1 at the socket.
        for (let i = this.bottomCount; i < count; i++) {
            const j = (i - this.bottomCount) / COLUMNS + 1;
            this.vertices[i * VERTEX_FLOATS + 9] = i >= this.rimStart ? 1.0 : this.weight(j);
        }
    }

    private weight(row: int): number {
        return row <= LOWER ? 0.25 * row / LOWER : 0.25 + 0.75 * (row - LOWER) / UPPER;
    }

    private row(j: int): int {
        return this.bottomCount + (j - 1) * COLUMNS;
    }

    // The angles of a ring's vertices around the y axis, evened out to grow from one to the next, the first nearest 0.
    private polar(ring: number[]): number[] {
        const angles: number[] = [];
        let middle = 0.0;
        for (let i = 0; i < this.bottomCount; i++) {
            middle += ring[i * 3 + 2] / this.bottomCount;
        }
        for (let i = 0; i < this.bottomCount; i++) {
            let angle = Math.atan2(ring[i * 3], ring[i * 3 + 2] - middle);
            if (i > 0) {
                while (angle < angles[i - 1] - Math.PI) {
                    angle += TURN;
                }
                while (angle > angles[i - 1] + Math.PI) {
                    angle -= TURN;
                }
            }
            angles.push(angle);
        }
        const last: int = angles.length - 1;
        for (let pass = 0; pass < 5; pass++) {
            for (let i = 0; i <= last; i++) {
                const before = i > 0 ? angles[i - 1] : angles[last] - TURN;
                const after = i < last ? angles[i + 1] : angles[0] + TURN;
                angles[i] = 0.5 * angles[i] + 0.25 * (before + after);
            }
        }
        return angles;
    }

    // The triangles between two rings of different vertices: the next one is always the nearer.
    private stitch(a: number[], aStart: int, b: number[], bStart: int) {
        const m: int = a.length;
        const n: int = b.length;
        let i: int = 0;
        let j: int = 0;
        while (i < m || j < n) {
            const u = aStart + i % m;
            const v = bStart + j % n;
            const nextA = i >= m ? 1.0e9 : 0.5 * (a[i] + (i + 1 == m ? a[0] + TURN : a[i + 1]));
            const nextB = j >= n ? 1.0e9 : 0.5 * (b[j] + (j + 1 == n ? b[0] + TURN : b[j + 1]));
            this.indices.push(u);
            if (nextA < nextB) {
                i++;
                this.indices.push(aStart + i % m);
            } else {
                j++;
                this.indices.push(bStart + j % n);
            }
            this.indices.push(v);
        }
    }

    // Where the columns are on a ring, by their angles.
    private sampleRing(angles: number[], samples: int[], at: number[]) {
        const n: int = angles.length;
        for (let column = 0; column < COLUMNS; column++) {
            let angle = column * TURN / COLUMNS;
            while (angle < angles[0]) {
                angle += TURN;
            }
            while (angle >= angles[0] + TURN) {
                angle -= TURN;
            }
            let i: int = 0;
            while (i + 1 < n && angles[i + 1] < angle) {
                i++;
            }
            const j: int = i + 1 < n ? i + 1 : 0;
            const end = j > 0 ? angles[j] : angles[0] + TURN;
            samples.push(i);
            samples.push(j);
            at.push(end > angles[i] ? clamp((angle - angles[i]) / (end - angles[i]), 0.0, 1.0) : 0.0);
        }
    }

    // Cuts an oval into the floor of the skull, through its triangles for an even edge. Gives the triangles of what's
    // left of those: rim vertices by their index, the skull's as -1 - their index in outer.
    private cutSocket(skull: f32[], triangles: int[]): int[] {
        const count: int = skull.length / VERTEX_FLOATS;
        const removed: boolean[] = [];
        const outerIndex: int[] = [];
        for (let i = 0; i < count; i++) {
            const x = skull[i * VERTEX_FLOATS] / SOCKET_X;
            const z = (skull[i * VERTEX_FLOATS + 2] - SOCKET_CENTER) / SOCKET_Z;
            removed.push(skull[i * VERTEX_FLOATS + 1] < 0.38 && x * x + z * z < 1.0);
            outerIndex.push(-1);
        }
        // The cut edges, an outside then an inside vertex each.
        const from: int[] = [];
        const to: int[] = [];
        const at: number[] = [];
        const angles: number[] = [];
        const patch: int[] = [];
        for (let t = 0; t < triangles.length; t += 3) {
            let inside: int = 0;
            for (let k = 0; k < 3; k++) {
                if (removed[triangles[t + k]]) {
                    inside++;
                }
            }
            if (inside == 0) {
                for (let k = 0; k < 3; k++) {
                    this.skullIndices.push(triangles[t + k]);
                }
            }
            if (inside == 0 || inside == 3) {
                continue;
            }
            const corners: int[] = [];
            for (let k = 0; k < 3; k++) {
                const a = triangles[t + k];
                const b = triangles[t + (k + 1) % 3];
                if (!removed[a]) {
                    if (outerIndex[a] < 0) {
                        outerIndex[a] = this.outer.length;
                        this.outer.push(a);
                    }
                    corners.push(-1 - outerIndex[a]);
                }
                if (removed[a] != removed[b]) {
                    const out = removed[a] ? b : a;
                    const within = removed[a] ? a : b;
                    let id: int = -1;
                    for (let i = 0; i < from.length; i++) {
                        if (from[i] == out && to[i] == within) {
                            id = i;
                        }
                    }
                    if (id < 0) {
                        id = from.length;
                        const u = skull[out * VERTEX_FLOATS] / SOCKET_X;
                        const v = (skull[out * VERTEX_FLOATS + 2] - SOCKET_CENTER) / SOCKET_Z;
                        const du = skull[within * VERTEX_FLOATS] / SOCKET_X - u;
                        const dv = (skull[within * VERTEX_FLOATS + 2] - SOCKET_CENTER) / SOCKET_Z - v;
                        const half = u * du + v * dv;
                        const square = du * du + dv * dv;
                        const s = (-half - Math.sqrt(half * half - square * (u * u + v * v - 1.0))) / square;
                        const angle = Math.atan2((u + s * du) * SOCKET_X, (v + s * dv) * SOCKET_Z);
                        from.push(out);
                        to.push(within);
                        at.push(s);
                        angles.push(angle < 0.0 ? angle + TURN : angle);
                    }
                    corners.push(id);
                }
            }
            for (let k = 2; k < corners.length; k++) {
                patch.push(corners[0]);
                patch.push(corners[k - 1]);
                patch.push(corners[k]);
            }
        }
        // In the order of their angles.
        const rimIndex: int[] = [];
        for (let i = 0; i < from.length; i++) {
            let before: int = 0;
            for (let j = 0; j < from.length; j++) {
                if (angles[j] < angles[i] || (angles[j] == angles[i] && j < i)) {
                    before++;
                }
            }
            rimIndex.push(before);
            this.rimFrom.push(0);
            this.rimTo.push(0);
            this.rimAt.push(0.0);
            this.rimAngles.push(0.0);
        }
        for (let i = 0; i < from.length; i++) {
            const r = rimIndex[i];
            this.rimFrom[r] = from[i];
            this.rimTo[r] = to[i];
            this.rimAt[r] = at[i];
            this.rimAngles[r] = angles[i];
        }
        const result: int[] = [];
        for (const corner of patch) {
            result.push(corner >= 0 ? rimIndex[corner] : corner);
        }
        return result;
    }

    // The vertices that are the body's and the skull's, positions or (at 3) normals.
    private attach(skull: f32[], bottom: number[], at: int) {
        const v = this.vertices;
        for (let i = 0; i < this.bottomCount; i++) {
            for (let k = 0; k < 3; k++) {
                v[i * VERTEX_FLOATS + at + k] = bottom[i * 3 + k];
            }
        }
        for (let i = 0; i < this.outer.length; i++) {
            for (let k = 0; k < 3; k++) {
                v[(this.outerStart + i) * VERTEX_FLOATS + at + k] = skull[this.outer[i] * VERTEX_FLOATS + at + k];
            }
        }
        for (let i = 0; i < this.rimAt.length; i++) {
            const a = this.rimFrom[i] * VERTEX_FLOATS + at;
            const b = this.rimTo[i] * VERTEX_FLOATS + at;
            const t = this.rimAt[i];
            const x = skull[a] * (1.0 - t) + skull[b] * t;
            const y = skull[a + 1] * (1.0 - t) + skull[b + 1] * t;
            const z = skull[a + 2] * (1.0 - t) + skull[b + 2] * t;
            const scale = at == 3 ? 1.0 / length3(x, y, z) : 1.0;
            const to = (this.rimStart + i) * VERTEX_FLOATS + at;
            v[to] = x * scale;
            v[to + 1] = y * scale;
            v[to + 2] = z * scale;
        }
    }

    private place(row: int, column: int, t: number, a: number[], b: number[], u: number[], v: number[]) {
        const f = 1.0 - t;
        const at = (this.row(row) + column) * VERTEX_FLOATS;
        for (let k = 0; k < 3; k++) {
            this.vertices[at + k] = a[k] * f * f * (1.0 + 2.0 * t) + b[k] * t * t * (1.0 + 2.0 * f) + u[k] * t * f * f - v[k] * f * t * t;
        }
    }

    // Shapes the neck, everything in the head's frame. skull: the shell's vertices; bottom and bottomNormals: the
    // opening's; turn: the rotation of the neck's middle, by rows; base: its place.
    update(skull: f32[], bottom: number[], bottomNormals: number[], turn: number[], base: number[]) {
        const v = this.vertices;
        this.attach(skull, bottom, 0);
        this.attach(skull, bottomNormals, 3);

        // The neck's half width and depth, from the opening's.
        let width = 0.0;
        let front = -1.0e9;
        let back = 1.0e9;
        let topEdge = -1.0e9;
        for (let i = 0; i < this.bottomCount; i++) {
            const x = bottom[i * 3];
            const y = bottom[i * 3 + 1];
            const z = bottom[i * 3 + 2];
            // Along the neck's own axes.
            const across = turn[0] * x + turn[3] * y + turn[6] * z;
            const up = turn[1] * x + turn[4] * y + turn[7] * z;
            const ahead = turn[2] * x + turn[5] * y + turn[8] * z;
            width = Math.abs(across) > width ? Math.abs(across) : width;
            front = ahead > front ? ahead : front;
            back = ahead < back ? ahead : back;
            topEdge = up > topEdge ? up : topEdge;
        }
        const baseAhead = turn[2] * base[0] + turn[5] * base[1] + turn[8] * base[2];
        const baseUp = turn[1] * base[0] + turn[4] * base[1] + turn[7] * base[2];
        const rx = clamp(width * 0.94, 0.111, 0.221);
        const rz = clamp((front - back) * 0.48, 0.126, 0.222);
        const depth = clamp((front + back) * 0.5 - baseAhead, -0.045, 0.079);
        let twist = 2.0 * Math.atan2(turn[2] - turn[6], 1.0 + turn[0] + turn[4] + turn[8]);

        // The middle ring stays above the highest step of the cut.
        const clearance = topEdge + 0.026 > baseUp ? topEdge + 0.026 - baseUp : 0.0;
        const middle: number[] = [0.0, 0.0, 0.0];
        const axis: number[] = [0.0, 0.0, 0.0];
        for (let k = 0; k < 3; k++) {
            middle[k] = base[k] + turn[k * 3 + 1] * clearance;
            axis[k] = turn[k * 3 + 1] + turn[k * 3 + 2] * 0.19;
        }
        const axisLength = length3(axis[0], axis[1], axis[2]);
        const fadeScale = 1.0 / (baseUp + clearance - topEdge);
        for (let k = 0; k < 3; k++) {
            axis[k] = axis[k] / axisLength;
            this.axis[k] = axis[k];
            this.center[k] = middle[k] + turn[k * 3 + 2] * depth;
            this.fade[k] = turn[k * 3 + 1] * fadeScale;
        }
        this.fade[3] = -topEdge * fadeScale;

        const from: number[] = [0.0, 0.0, 0.0];
        const normal: number[] = [0.0, 0.0, 0.0];
        const waist: number[] = [0.0, 0.0, 0.0];
        const radial: number[] = [0.0, 0.0, 0.0];
        const start: number[] = [0.0, 0.0, 0.0];
        const end: number[] = [0.0, 0.0, 0.0];
        const tip: number[] = [0.0, 0.0, 0.0];
        for (let i = 0; i < COLUMNS; i++) {
            const angle = i * TURN / COLUMNS;
            const x = Math.sin(angle);
            const z = Math.cos(angle);
            const a = this.lowSamples[i * 2] * VERTEX_FLOATS;
            const b = this.lowSamples[i * 2 + 1] * VERTEX_FLOATS;
            const t = this.lowAt[i];
            let alongAxis = 0.0;
            let alongRadial = 0.0;
            let distance = 0.0;
            for (let k = 0; k < 3; k++) {
                from[k] = v[a + k] * (1.0 - t) + v[b + k] * t;
                normal[k] = v[a + 3 + k] * (1.0 - t) + v[b + 3 + k] * t;
                radial[k] = turn[k * 3] * x + turn[k * 3 + 2] * z;
                waist[k] = turn[k * 3] * x * rx + turn[k * 3 + 2] * (z * rz + depth) + middle[k];
                distance += (waist[k] - from[k]) * axis[k];
            }
            const normalLength = length3(normal[0], normal[1], normal[2]);
            for (let k = 0; k < 3; k++) {
                alongAxis += normal[k] / normalLength * axis[k];
                alongRadial += normal[k] / normalLength * radial[k];
            }
            // Leaves the body along its surface.
            const lean = clamp(alongAxis / (alongRadial > 0.3 ? alongRadial : 0.3), 0.0, 2.5);
            const d = distance > 0.012 ? distance : 0.012;
            for (let k = 0; k < 3; k++) {
                start[k] = (axis[k] - radial[k] * lean) * d;
                end[k] = axis[k] * d * 0.9;
            }
            for (let j = 1; j <= LOWER; j++) {
                this.place(j, i, j / LOWER, from, waist, start, end);
            }
            for (let j = 1; j < UPPER; j++) {
                this.placeUpper(i, j / UPPER, LOWER + j, angle, twist, turn, middle, axis, rx, rz, depth, waist, tip, start, end);
            }
        }
        computeNormals(v, this.indices);
        this.softenNormals();
        this.attach(skull, bottomNormals, 3);
    }

    // A vertex above the middle ring; the columns turn with the head on their way up.
    private placeUpper(column: int, t: number, row: int, angle: number, twist: number, turn: number[], middle: number[],
        axis: number[], rx: number, rz: number, depth: number, belt: number[], tip: number[], up: number[], into: number[]) {
        const v = this.vertices;
        const phi = angle - twist * t;
        const at = phi + twist;
        const sin = Math.sin(phi) * rx;
        const cos = Math.cos(phi) * rz + depth;
        const place = (at / TURN + 2.0) * COLUMNS;
        const floor = Math.floor(place);
        const f = place - floor;
        const k0: int = <int>floor % COLUMNS;
        const k1: int = (k0 + 1) % COLUMNS;
        let nx = 0.0;
        let ny = 0.0;
        let nz = 0.0;
        for (let k = 0; k < 3; k++) {
            belt[k] = turn[k * 3] * sin + turn[k * 3 + 2] * cos + middle[k];
            tip[k] = 0.0;
        }
        for (let s = 0; s < 2; s++) {
            const c = s == 0 ? k0 : k1;
            const share = s == 0 ? 1.0 - f : f;
            const a = (this.rimStart + this.highSamples[c * 2]) * VERTEX_FLOATS;
            const b = (this.rimStart + this.highSamples[c * 2 + 1]) * VERTEX_FLOATS;
            const wb = this.highAt[c] * share;
            const wa = share - wb;
            for (let k = 0; k < 3; k++) {
                tip[k] = tip[k] + v[a + k] * wa + v[b + k] * wb;
            }
            nx += v[a + 3] * wa + v[b + 3] * wb;
            ny += v[a + 4] * wa + v[b + 4] * wb;
            nz += v[a + 5] * wa + v[b + 5] * wb;
        }
        const scale = 1.0 / length3(nx, ny, nz);
        const edgeX = Math.sin(at);
        const edgeZ = Math.cos(at);
        const rear = smooth(0.4, -0.9, edgeZ);
        const length = length3(tip[0] - belt[0], tip[1] - belt[1], tip[2] - belt[2]);
        const outward = (nx * edgeX + nz * edgeZ) * scale;
        const down = -ny * scale;
        // Meets the skull along its floor.
        const intoLength = length * (0.83 + 0.12 * rear) / length3(edgeX * down, outward, edgeZ * down);
        into[0] = edgeX * down * intoLength;
        into[1] = outward * intoLength;
        into[2] = edgeZ * down * intoLength;
        for (let k = 0; k < 3; k++) {
            up[k] = axis[k] * length * (1.05 + 0.18 * rear);
        }
        this.place(row, column, t, belt, tip, up, into);
    }

    // Evens out the normals around the rows near the opening, whose steps would show as a second line.
    private softenNormals() {
        const v = this.vertices;
        const before: number[] = zeros(COLUMNS * 3);
        const first: number[] = zeros(COLUMNS * 3);
        for (let j = 1; j <= LOWER; j++) {
            const weight = this.weight(j);
            const gain = 0.65 * smooth(0.0, 0.04, weight) * smooth(0.27, 0.15, weight);
            const start = this.row(j);
            for (let pass = 0; pass <= 6; pass++) {
                for (let i = 0; i < COLUMNS; i++) {
                    for (let k = 0; k < 3; k++) {
                        before[i * 3 + k] = v[(start + i) * VERTEX_FLOATS + 3 + k];
                        if (pass == 0) {
                            first[i * 3 + k] = before[i * 3 + k];
                        }
                    }
                }
                if (pass == 6) {
                    break;
                }
                for (let i = 0; i < COLUMNS; i++) {
                    const left = (i + COLUMNS - 1) % COLUMNS;
                    const right = (i + 1) % COLUMNS;
                    for (let k = 0; k < 3; k++) {
                        const mean = 0.5 * (before[left * 3 + k] + before[right * 3 + k]);
                        v[(start + i) * VERTEX_FLOATS + 3 + k] = before[i * 3 + k] + gain * (mean - before[i * 3 + k]);
                    }
                }
            }
            // No further than about nine degrees.
            for (let i = 0; i < COLUMNS; i++) {
                const n = length3(before[i * 3], before[i * 3 + 1], before[i * 3 + 2]);
                const dx = before[i * 3] / n - first[i * 3];
                const dy = before[i * 3 + 1] / n - first[i * 3 + 1];
                const dz = before[i * 3 + 2] / n - first[i * 3 + 2];
                const moved = length3(dx, dy, dz);
                const share = moved > 0.16 ? 0.16 / moved : 1.0;
                const x = first[i * 3] + dx * share;
                const y = first[i * 3 + 1] + dy * share;
                const z = first[i * 3 + 2] + dz * share;
                const scale = 1.0 / length3(x, y, z);
                const at = (start + i) * VERTEX_FLOATS + 3;
                v[at] = x * scale;
                v[at + 1] = y * scale;
                v[at + 2] = z * scale;
            }
        }
    }
}
