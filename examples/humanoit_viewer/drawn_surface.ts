// The shape of the drawn head: skull, face and ears, built from formulas in units of its height, from the chin (y 0)
// to the crown (y 1), looking along z, its left along x. Ported from Humanoit (github.com/azakhary/humanoit,
// src/portrait/anime-surface.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under the MIT
// License: drawn_head.ts has its text.
//
// Imported with `import { HeadSurface } from "./drawn_surface";` and listed in humanoit_viewer's sources.

// Floats of a vertex: position, normal, and four that depend on what it's part of (drawn_head.ts).
export const VERTEX_FLOATS = 10;

export function clamp(x: number, low: number, high: number): number {
    return x < low ? low : x > high ? high : x;
}

export function smooth(a: number, b: number, x: number): number {
    const t = clamp((x - a) / (b - a), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

export function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

function bell(x: number): number {
    return Math.exp(-x * x);
}

export function floatZeros(count: int): f32[] {
    const values: f32[] = [];
    for (let i = 0; i < count; i++) {
        values.push(0.0);
    }
    return values;
}

// Smooth normals of the vertices from first on, of the triangles of indices (which count from first).
export function computeNormals(vertices: f32[], indices: int[]) {
    for (let i = 0; i < vertices.length; i += VERTEX_FLOATS) {
        vertices[i + 3] = 0.0;
        vertices[i + 4] = 0.0;
        vertices[i + 5] = 0.0;
    }
    for (let t = 0; t < indices.length; t += 3) {
        const a = indices[t] * VERTEX_FLOATS;
        const b = indices[t + 1] * VERTEX_FLOATS;
        const c = indices[t + 2] * VERTEX_FLOATS;
        const ux: number = vertices[b] - vertices[a];
        const uy: number = vertices[b + 1] - vertices[a + 1];
        const uz: number = vertices[b + 2] - vertices[a + 2];
        const vx: number = vertices[c] - vertices[a];
        const vy: number = vertices[c + 1] - vertices[a + 1];
        const vz: number = vertices[c + 2] - vertices[a + 2];
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        for (let k = 0; k < 3; k++) {
            const at = indices[t + k] * VERTEX_FLOATS;
            vertices[at + 3] = vertices[at + 3] + nx;
            vertices[at + 4] = vertices[at + 4] + ny;
            vertices[at + 5] = vertices[at + 5] + nz;
        }
    }
    for (let i = 0; i < vertices.length; i += VERTEX_FLOATS) {
        const x: number = vertices[i + 3];
        const y: number = vertices[i + 4];
        const z: number = vertices[i + 5];
        const length = Math.sqrt(x * x + y * y + z * z);
        if (length > 0.0) {
            vertices[i + 3] = x / length;
            vertices[i + 4] = y / length;
            vertices[i + 5] = z / length;
        }
    }
}

// The skull's cross sections: height, half width, the depths of the face and of the back.
const SECTIONS = [
    [0.0, 0.0, 0.294, 0.294], [0.012, 0.048, 0.338, 0.184], [0.048, 0.123, 0.352, 0.035],
    [0.105, 0.209, 0.376, -0.148], [0.136, 0.238, 0.385, -0.202], [0.16, 0.259, 0.395, -0.227], [0.195, 0.282, 0.4, -0.243],
    [0.225, 0.301, 0.398, -0.26], [0.3, 0.33, 0.375, -0.338], [0.41, 0.358, 0.362, -0.402],
    [0.5, 0.373, 0.418, -0.43], [0.59, 0.38, 0.431, -0.438], [0.7, 0.374, 0.416, -0.424],
    [0.8, 0.343, 0.37, -0.383], [0.9, 0.271, 0.285, -0.302], [0.97, 0.174, 0.173, -0.198], [1.0, 0.0, 0.0, 0.0],
];

const SEGMENTS = 144;
const ROWS = 144;
const EAR_COLUMNS = 56;
const EAR_ROWS = 44;

// Sections between are interpolated by latitude, for the ends to close with level tangents.
function latitude(y: number): number {
    return Math.acos(clamp(1.0 - 2.0 * y, -1.0, 1.0));
}

function jawWeight(y: number): number {
    return 1.0 - smooth(0.09, 0.24, y);
}

// The throat follows only a part of the jaw.
function hingeWeight(z: number): number {
    return smooth(0.102, 0.294, z);
}

// The triangles of a shell with one vertex at each pole and columns around each of the parallels between.
function loft(columns: int, rows: int): int[] {
    const indices: int[] = [];
    const last = columns * (rows - 1) + 1;
    for (let i = 0; i < columns; i++) {
        const j = (i + 1) % columns;
        indices.push(0);
        indices.push(1 + j);
        indices.push(1 + i);
        let r = 1;
        while (r + columns < last) {
            indices.push(r + i);
            indices.push(r + j);
            indices.push(r + i + columns);
            indices.push(r + j);
            indices.push(r + j + columns);
            indices.push(r + i + columns);
            r += columns;
        }
        indices.push(r + i);
        indices.push(r + j);
        indices.push(last);
    }
    return indices;
}

@final
export class HeadSurface {
    // The face and skull, and the closed shell's triangles.
    vertices: f32[];
    indices: int[];

    private latitudes: number[] = [];
    private widths: number[] = [];
    private centers: number[] = [];
    private radii: number[] = [];
    // Each row's height and section.
    private rowY: number[] = [];
    private rowWidth: number[] = [];
    private rowCenter: number[] = [];
    private rowRadius: number[] = [];
    // What section found.
    private width = 0.0;
    private center = 0.0;
    private radius = 0.0;

    private jaw = -1.0;
    private smile = -1.0;
    private pucker = -1.0;

    constructor() {
        for (const s of SECTIONS) {
            this.latitudes.push(latitude(s[0]));
            this.widths.push(s[1]);
            this.centers.push(0.5 * (s[2] + s[3]));
            this.radii.push(0.5 * (s[2] - s[3]));
        }
        for (let j = 0; j <= ROWS; j++) {
            const y = 0.5 - 0.5 * Math.cos(Math.PI * j / ROWS);
            this.section(y);
            this.rowY.push(y);
            this.rowWidth.push(this.width);
            this.rowCenter.push(this.center);
            this.rowRadius.push(this.radius);
        }
        this.indices = loft(SEGMENTS, ROWS);
        this.vertices = floatZeros((SEGMENTS * (ROWS - 1) + 2) * VERTEX_FLOATS);
        for (let i = 9; i < this.vertices.length; i += VERTEX_FLOATS) {
            // Neither ear nor neck.
            this.vertices[i] = -1.0;
        }
        this.update(0.0, 0.0, 0.0);
    }

    private interpolate(values: number[], i: int, u: number, isCenter: boolean): number {
        const v = 1.0 - u;
        const b = values[i];
        const c = values[i + 1];
        const span = this.latitudes[i + 1] - this.latitudes[i];
        let m = isCenter ? 0.0 : c - b;
        let n = m;
        if (i > 0) {
            m = span * (c - values[i - 1]) / (this.latitudes[i + 1] - this.latitudes[i - 1]);
        }
        if (i + 2 < values.length) {
            n = span * (values[i + 2] - b) / (this.latitudes[i + 2] - this.latitudes[i]);
        }
        return b * v * v * (1.0 + 2.0 * u) + c * u * u * (1.0 + 2.0 * v) + u * v * (v * m - u * n);
    }

    private section(y: number) {
        const t = latitude(y);
        let i = 0;
        while (i < this.latitudes.length - 2 && t > this.latitudes[i + 1]) {
            i++;
        }
        const u = (t - this.latitudes[i]) / (this.latitudes[i + 1] - this.latitudes[i]);
        this.width = this.interpolate(this.widths, i, u, false);
        this.center = this.interpolate(this.centers, i, u, true);
        this.radius = this.interpolate(this.radii, i, u, false);
    }

    // The depth of the surface at x, y, where a section turns by an angle of cosine c, with the face's relief.
    private front(x: number, y: number, c: number, center: number, radius: number): number {
        const base = center + c * radius;
        if (y > 0.84 || y < 0.015 || c <= 0.0) {
            return base;
        }
        const u = Math.abs(x);
        const orbit = -0.017 * bell((u - 0.21) / 0.156) * bell((y - 0.46) / 0.114);
        const temple = -0.048 * bell((u - 0.296) / 0.105) * bell((y - 0.542) / 0.116);
        const canthus = -0.022 * bell((u - 0.107) / 0.105) * bell((y - 0.445) / 0.126);
        const brow = -0.053 * bell((u - 0.189) / 0.184) * bell((y - 0.579) / 0.089) * smooth(0.375, 0.522, y);
        const glabella = 0.035 * bell((u - 0.078) / 0.085) * bell((y - 0.601) / 0.085);
        const lid = -0.029 * bell((u - 0.154) / 0.13) * (bell((y - 0.343) / 0.057) + 0.71 * bell((y - 0.49) / 0.059));
        const sphere = 0.016 * bell((u - 0.21) / 0.077) * bell((y - 0.415) / 0.084);
        const socket = (canthus + brow + glabella + lid + sphere) * smooth(0.014, 0.082, u) * smooth(0.16, 0.3, y);
        const bridge = 0.052 * bell((y - 0.368) / 0.109) * bell(x / 0.074);
        const tip = 0.061 * bell((y - 0.281) / 0.044) * bell(x / 0.064);
        const philtrum = 0.016 * bell((y - 0.208) / 0.041) * bell(x / 0.095);
        const lipY = y - 0.157 - 0.008 * this.smile * smooth(0.0, 0.059, u);
        const lip = (0.019 + 0.018 * this.pucker) * bell(lipY / 0.024) * bell(x / 0.12);
        const corner = -0.017 * bell((u - 0.154) / 0.093) * bell((y - 0.161) / 0.106) * smooth(0.035, 0.168, u);
        const cheek = (0.012 + 0.009 * this.smile) * bell((u - 0.177) / 0.109) * bell((y - 0.275) / 0.08);
        return base + (orbit + temple + socket + bridge + tip + philtrum + lip + corner + cheek) * smooth(0.0, 0.55, c)
            * smooth(0.015, 0.074, y) * smooth(0.84, 0.615, y);
    }

    private closedDepth(x: number, y: number): number {
        this.section(y);
        const s = this.width != 0.0 ? x / this.width : 0.0;
        const c = 1.0 - s * s;
        return this.front(x, y, c > 0.0 ? Math.sqrt(c) : 0.0, this.center, this.radius);
    }

    // The depth of the face at x, y as it is now: what's drawn on it lies on this.
    depth(x: number, y: number): number {
        let h = y;
        if (this.jaw > 0.0 && y < 0.24) {
            // The height the jaw brought here.
            let low = y > 0.0 ? y : 0.0;
            let high = y + 0.09 * this.jaw;
            if (high > 0.24) {
                high = 0.24;
            }
            for (let i = 0; i < 16; i++) {
                h = (low + high) * 0.5;
                // All of the inner mouth is ahead of the hinge.
                const hinge = Math.abs(x) < 0.1 && y > 0.045 ? 1.0 : hingeWeight(this.closedDepth(x, h));
                if (h - 0.09 * this.jaw * jawWeight(h) * hinge < y) {
                    low = h;
                } else {
                    high = h;
                }
            }
        }
        return this.closedDepth(x, h);
    }

    // Moves the face, by weights from 0 to 1; false if it's as it was.
    update(jawOpen: number, smile: number, pucker: number): boolean {
        if (jawOpen == this.jaw && smile == this.smile && pucker == this.pucker) {
            return false;
        }
        this.jaw = jawOpen;
        this.smile = smile;
        this.pucker = pucker;
        const v = this.vertices;
        let at = 0;
        for (let r = 0; r <= ROWS; r++) {
            const y = this.rowY[r];
            const width = this.rowWidth[r];
            const opening = 0.09 * jawOpen * jawWeight(y);
            const count = r == 0 || r == ROWS ? 1 : SEGMENTS;
            for (let i = 0; i < count; i++) {
                const angle = i * 2.0 * Math.PI / SEGMENTS;
                const x = width * Math.sin(angle);
                const z = this.front(x, y, Math.cos(angle), this.rowCenter[r], this.rowRadius[r]);
                v[at] = x;
                v[at + 1] = y - opening * hingeWeight(z);
                v[at + 2] = z;
                at += VERTEX_FLOATS;
            }
        }
        computeNormals(v, this.indices);
        return true;
    }
}

// An ear, on the character's left (side 1) or right (-1). Its last floats: where on the shell a vertex is.
@final
export class EarSurface {
    vertices: f32[];
    indices: int[];

    constructor(side: number) {
        this.indices = loft(EAR_COLUMNS, EAR_ROWS);
        this.vertices = floatZeros((EAR_COLUMNS * (EAR_ROWS - 1) + 2) * VERTEX_FLOATS);
        const p = this.vertices;
        let at = 0;
        for (let j = 0; j <= EAR_ROWS; j++) {
            const v = -Math.cos(Math.PI * j / EAR_ROWS);
            const r = Math.sin(Math.PI * j / EAR_ROWS);
            const count = j == 0 || j == EAR_ROWS ? 1 : EAR_COLUMNS;
            for (let i = 0; i < count; i++) {
                const t = -i * Math.PI * 2.0 / EAR_COLUMNS;
                const u = r * Math.sin(t);
                const out0 = r * Math.cos(t);
                const d = Math.sqrt(u * u + v * v);
                const rim = 0.016 * bell((d - 0.79) / 0.108) * smooth(-0.45, 0.145, v);
                const fold = 0.012 * bell((d - 0.49) / 0.132) * smooth(-0.55, 0.43, v - u) * smooth(-0.5, 0.05, v);
                const bowl = 0.026 * bell((u - 0.12) / 0.49) * bell((v + 0.03) / 0.59);
                const out = 0.0345 * out0 + (rim + fold - bowl) * smooth(0.0, 0.45, out0);
                const along = u * 0.084 * (1.0 + 0.251 * v);
                const crest = smooth(0.35, 1.0, v);
                const flare = 0.013 * bell((v + 0.47) / 0.38) * smooth(0.03, 0.81, -u);
                const lobe = (0.0068 + 0.001 * v - 0.028 * smooth(0.26, 0.88, -v)) * r * r - 0.004 * smooth(0.64, 1.0, -v);
                const round = 0.003 * out0 * smooth(0.16, 0.89, -v);
                const forward = 0.004 * bell((v + 0.66) / 0.28) * smooth(0.15, 0.7, out0);
                const root = 0.034 * smooth(0.32, 0.69, u) + 0.009 * smooth(0.12, 0.65, v) * smooth(0.0, 0.48, u);
                const seat = 0.015 * smooth(0.1, 0.63, -v) * smooth(0.16, 0.8, -out0);
                p[at] = 0.3445 + 0.87 * out - 0.49 * along + 0.023 * v + lobe - 0.005 * crest - 0.009 * smooth(0.7, 1.0, v) - root
                    + flare - seat + round;
                p[at + 1] = 0.3365 + 0.121 * v + 0.016 * crest + 0.0085 * r * r;
                p[at + 2] = -0.075 + 0.49 * out + 0.87 * along - 0.036 * v + 0.011 * crest + 0.017 * smooth(0.45, 1.0, -v) + forward;
                p[at + 6] = u;
                p[at + 7] = v;
                p[at + 8] = out0;
                p[at + 9] = -1.0;
                at += VERTEX_FLOATS;
            }
        }
        if (side < 0.0) {
            for (let i = 0; i < p.length; i += VERTEX_FLOATS) {
                p[i] = -p[i];
            }
            for (let i = 0; i < this.indices.length; i += 3) {
                const swapped = this.indices[i + 1];
                this.indices[i + 1] = this.indices[i + 2];
                this.indices[i + 2] = swapped;
            }
        }
        computeNormals(p, this.indices);
    }
}
