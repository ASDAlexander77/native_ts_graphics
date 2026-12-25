// What is drawn on the drawn head: eyes, lashes, brows, mouth and nose, thin meshes just over the face that follow it.
// Ported from Humanoit (github.com/azakhary/humanoit, src/portrait/anime-eyes.js and anime-mouth.js), Copyright (c)
// 2026 Avetis Zakharyan and Humanoit contributors, under the MIT License: drawn_head.ts has its text.
//
// Imported with `import { DrawnEye, DrawnMouth } from "./drawn_features";` and listed in humanoit_viewer's sources.

import { HeadSurface, VERTEX_FLOATS, clamp, floatZeros, lerp, smooth } from "./drawn_surface";

// The eyes' middle and radius, in head heights.
const EYE_X = 0.1855;
const EYE_Y = 0.409;
const EYE_RADIUS = 0.0905;
const STEPS = 48;
const BANDS = 12;
// Vertices of the opening, of a line and of the brow, which has a ridge.
const OPENING_VERTICES = (STEPS + 1) * (BANDS + 1);
const LINE_VERTICES = (STEPS + 1) * 2;

// The lines: their vertices follow the opening's in this order.
const LID = 0;
const WING = 1;
const FLICK = 2;
const FOLD = 3;
const BROW = 4;
const LINES = 5;

const LASH_COLOR = [0.0561, 0.0185, 0.0232];
const CREASE_COLOR = [0.5089, 0.2874, 0.2232];

// The triangles between count + 1 columns of rows vertices each, from first on.
function strip(indices: int[], first: int, count: int, rows: int) {
    for (let i = 0; i < count; i++) {
        for (let j = 0; j < rows - 1; j++) {
            const k = first + i * rows + j;
            indices.push(k);
            indices.push(k + rows);
            indices.push(k + 1);
            indices.push(k + 1);
            indices.push(k + rows);
            indices.push(k + rows + 1);
        }
    }
}

function arch(t: number): number {
    const s = Math.sin(Math.PI * t);
    return s > 0.0 ? Math.pow(s, 0.645) : 0.0;
}

function corner(t: number): number {
    return (0.16 - 0.01 * t) * (1.0 - arch(t));
}

@final
export class DrawnEye {
    vertices: f32[];
    // The opening's triangles (last floats: where in the eye, how far to the upper lid, side), then the lines' (color).
    openingIndices: int[] = [];
    lineIndices: int[] = [];
    // Whether there's an opening.
    open = true;

    private side: number;
    private blink = -1.0;
    private raise = -1.0;
    private smile = -1.0;
    // The point of a line lineAt found, and its width.
    private x = 0.0;
    private y = 0.0;
    private width = 0.0;

    // side: 1 for the character's left, -1 for the right.
    constructor(side: number, browColor: number[]) {
        this.side = side;
        this.vertices = floatZeros((OPENING_VERTICES + LINE_VERTICES * (LINES - 1) + (STEPS + 1) * 3) * VERTEX_FLOATS);
        strip(this.openingIndices, 0, STEPS, BANDS + 1);
        for (let line = 0; line < LINES; line++) {
            const first = OPENING_VERTICES + line * LINE_VERTICES;
            const rows = line == BROW ? 3 : 2;
            strip(this.lineIndices, first, STEPS, rows);
            for (let i = first; i < first + (STEPS + 1) * rows; i++) {
                for (let k = 0; k < 3; k++) {
                    this.vertices[i * VERTEX_FLOATS + 6 + k] = line == BROW ? browColor[k] : line == FOLD ? CREASE_COLOR[k] : LASH_COLOR[k];
                }
                this.vertices[i * VERTEX_FLOATS + 9] = 1.0;
            }
        }
    }

    // The lines of the lids and lashes, linear; none: as they are drawn.
    paintLashes(color: number[]) {
        for (let line = 0; line < LINES; line++) {
            if (line == BROW || line == FOLD) {
                continue;
            }
            const first = OPENING_VERTICES + line * LINE_VERTICES;
            for (let i = first; i < first + (STEPS + 1) * 2; i++) {
                for (let k = 0; k < 3; k++) {
                    this.vertices[i * VERTEX_FLOATS + 6 + k] = color.length > 0 ? color[k] : LASH_COLOR[k];
                }
            }
        }
    }

    paintBrow(color: number[]) {
        const first = OPENING_VERTICES + BROW * LINE_VERTICES;
        for (let i = first; i < first + (STEPS + 1) * 3; i++) {
            for (let k = 0; k < 3; k++) {
                this.vertices[i * VERTEX_FLOATS + 6 + k] = color[k];
            }
        }
    }

    private closed(t: number): number {
        return arch(t) * (-0.285 + this.smile * 0.52);
    }

    private top(t: number): number {
        return corner(t) + lerp(arch(t) * (0.611 + 0.201 * (t - 0.5)), this.closed(t), this.blink);
    }

    private bottom(t: number): number {
        return corner(t) + lerp(arch(t) * (-0.751 + this.smile * 0.247), this.closed(t), this.blink);
    }

    // A point of a line at t from 0 to 1, in eye radii from the eye's middle, outwards and up.
    private lineAt(line: int, t: number) {
        const blink = this.blink;
        if (line == LID) {
            // Around the outer corner in one ribbon.
            if (t > 0.75) {
                const u = (t - 0.75) * 4.0;
                this.x = 1.0 - 0.254 * u * u;
                this.y = this.bottom(1.0 - 0.127 * u * u);
                this.width = 0.274 * (1.0 - 0.25 * blink) * (1.0 - u);
                return;
            }
            const r = 1.0 - t / 0.75;
            const s = 1.0 - r * r;
            this.width = (0.168 + 0.178 * s) * (s < 0.2 ? s * 5.0 : 1.0) * (1.0 - 0.25 * blink);
            this.x = 2.0 * s - 1.0;
            this.y = this.top(s) + this.width * 0.28 * (1.0 - s * s * s);
        } else if (line == WING) {
            this.x = 0.824 + 0.483 * t;
            this.y = this.top(0.912) + 0.014 - 0.264 * t + 0.126 * t * t;
            this.width = 0.216 * (1.0 - t) * (1.0 - 0.35 * blink);
        } else if (line == FLICK) {
            this.x = 0.602 + 0.461 * t;
            this.y = this.top(0.801) + 0.012 + 0.158 * t * t;
            this.width = 0.21 * (1.0 - t);
        } else if (line == FOLD) {
            this.x = 1.21 * t - 0.918;
            this.y = 0.768 + 0.316 * t - 0.241 * t * t + 0.142 * Math.sin(Math.PI * t) - 0.29 * blink;
            this.width = 0.059 * arch(t);
        } else {
            const s = Math.sin(Math.PI * t);
            this.x = -1.072 + t * 2.26;
            this.y = 1.444 + 0.242 * (s > 0.0 ? Math.pow(s, 0.825) : 0.0) + this.raise * (0.27 - 0.08 * t);
            this.width = 0.161 * arch(t) * (1.42 - 1.108 * t);
        }
    }

    private put(surface: HeadSurface, vertex: int, u: number, v: number, offset: number) {
        const x = this.side * (EYE_X + EYE_RADIUS * u);
        const y = EYE_Y + EYE_RADIUS * v;
        const at = vertex * VERTEX_FLOATS;
        this.vertices[at] = x;
        this.vertices[at + 1] = y;
        this.vertices[at + 2] = surface.depth(x, y) + offset;
    }

    private drawLine(surface: HeadSurface, line: int) {
        const first = OPENING_VERTICES + line * LINE_VERTICES;
        const rows = line == BROW ? 3 : 2;
        const offset = line == LID ? 0.0058 : line == FOLD || line == BROW ? 0.003 : 0.0056;
        this.lineAt(line, 0.0);
        let x = this.x;
        let y = this.y;
        let width = this.width;
        let beforeX = x;
        let beforeY = y;
        for (let i = 0; i <= STEPS; i++) {
            this.lineAt(line, i < STEPS ? (i + 1) / STEPS : 1.0);
            const dx = this.x - beforeX;
            const dy = this.y - beforeY;
            const length = Math.sqrt(dx * dx + dy * dy);
            const scale = 0.5 * width / (length > 1e-6 ? length : 1e-6);
            const k = first + rows * i;
            this.put(surface, k, x + dy * scale, y - dx * scale, offset);
            if (rows == 3) {
                // A ridge, for a brow not to vanish seen along the forehead.
                this.put(surface, k + 1, x, y, offset + 0.037 * width);
            }
            this.put(surface, k + rows - 1, x - dy * scale, y + dx * scale, offset);
            beforeX = x;
            beforeY = y;
            x = this.x;
            y = this.y;
            width = this.width;
        }
    }

    // Moves the lids and brow, by weights from 0 to 1; false if they are as they were. again: the face has moved.
    update(surface: HeadSurface, blink: number, raise: number, smile: number, again: boolean): boolean {
        if (!again && blink == this.blink && raise == this.raise && smile == this.smile) {
            return false;
        }
        this.blink = blink;
        this.raise = raise;
        this.smile = smile;
        this.open = blink < 0.999;
        for (let i = 0; i <= STEPS; i++) {
            const t = i / STEPS;
            const u = 2.0 * t - 1.0;
            const low = this.bottom(t);
            const high = this.top(t);
            for (let j = 0; j <= BANDS; j++) {
                const f = j / BANDS;
                const k = i * (BANDS + 1) + j;
                const v = lerp(low, high, f);
                this.put(surface, k, u, v, 0.0015 + 0.0006 * (1.0 - u * u) * 4.0 * f * (1.0 - f));
                this.vertices[k * VERTEX_FLOATS + 6] = u;
                this.vertices[k * VERTEX_FLOATS + 7] = v;
                this.vertices[k * VERTEX_FLOATS + 8] = f;
                this.vertices[k * VERTEX_FLOATS + 9] = this.side;
            }
        }
        for (let line = 0; line < LINES; line++) {
            this.drawLine(surface, line);
        }
        return true;
    }
}

const MOUTH_SEGMENTS = 56;
const MOUTH_ROWS = 18;
const NOSE_SEGMENTS = 10;
const NOSE_ROWS = 5;

const INK = [0.2918, 0.0999, 0.0666];
const SHADE = [0.5271, 0.1912, 0.1384];
const ENAMEL = [1.0, 0.9047, 0.8388];
const THROAT = [0.0953, 0.0168, 0.0331];
const TONGUE = [0.7605, 0.2122, 0.2232];
const ROOT = [0.4969, 0.0908, 0.1329];

@final
export class DrawnMouth {
    // The mouth's vertices (normal x 1), then the nose's (0); last floats: color.
    vertices: f32[];
    indices: int[] = [];
    // How closed and unmoved the mouth is, and half its width.
    neutral = 1.0;
    halfWidth = 0.0;

    private at: int = 0;
    private jaw = -1.0;
    private smile = -1.0;
    private pucker = -1.0;

    constructor() {
        const mouth = (MOUTH_SEGMENTS + 1) * MOUTH_ROWS;
        this.vertices = floatZeros((mouth + (NOSE_SEGMENTS + 1) * NOSE_ROWS) * VERTEX_FLOATS);
        this.triangles(0, MOUTH_SEGMENTS, MOUTH_ROWS);
        this.triangles(mouth, NOSE_SEGMENTS, NOSE_ROWS);
        for (let i = 0; i < mouth; i++) {
            this.vertices[i * VERTEX_FLOATS + 3] = 1.0;
        }
    }

    private triangles(first: int, segments: int, rows: int) {
        for (let i = 0; i < segments; i++) {
            for (let j = 0; j < rows - 1; j++) {
                const k = first + i * rows + j;
                this.indices.push(k);
                this.indices.push(k + 1);
                this.indices.push(k + rows);
                this.indices.push(k + 1);
                this.indices.push(k + rows + 1);
                this.indices.push(k + rows);
            }
        }
    }

    private point(surface: HeadSurface, clearance: number, x: number, y: number, color: number[], alpha: number) {
        const at = this.at;
        this.vertices[at] = x;
        this.vertices[at + 1] = y;
        this.vertices[at + 2] = surface.depth(x, y) + clearance;
        this.vertices[at + 6] = color[0];
        this.vertices[at + 7] = color[1];
        this.vertices[at + 8] = color[2];
        this.vertices[at + 9] = alpha;
        this.at = at + VERTEX_FLOATS;
    }

    // Moves the mouth, by weights from 0 to 1; false if it's as it was.
    update(surface: HeadSurface, jaw: number, smile: number, pucker: number): boolean {
        if (jaw == this.jaw && smile == this.smile && pucker == this.pucker) {
            return false;
        }
        this.jaw = jaw;
        this.smile = smile;
        this.pucker = pucker;
        const round = clamp(pucker, 0.0, 1.0);
        const grin = clamp(smile, 0.0, 1.0) * (1.0 - round);
        const width = 0.071 + 0.024 * grin - 0.041 * round + 0.002 * jaw;
        const opened = smooth(0.01, 0.18, jaw);
        this.halfWidth = width;
        this.neutral = (1.0 - opened) * (1.0 - grin) * (1.0 - round);
        const upper: number[] = [];
        for (let k = 0; k < 3; k++) {
            upper.push(lerp(INK[k], THROAT[k], 0.8 * opened));
        }
        const over = 0.0026;
        this.at = 0;
        for (let i = 0; i <= MOUTH_SEGMENTS; i++) {
            const u = 2.0 * i / MOUTH_SEGMENTS - 1.0;
            // A closed mouth's crease goes on around the dimples, for the profile.
            const x = (width + 0.092 * this.neutral) * u;
            const t = u * u;
            const falloff = Math.sqrt(1.0 - t);
            const rise = (0.003 + 0.014 * grin) * t;
            const top = 0.1517 + rise + 0.004 * grin - 0.002 * round
                - 0.075 * jaw * (0.13 * (1.0 - grin) + 0.34 * round) * (1.0 - falloff);
            const height = 0.075 * jaw * falloff * (1.0 - 0.38 * t * (1.0 - round));
            const bottom = top - height;
            const edge = (0.0037 + 0.0006 * round) * (falloff > 0.0 ? Math.pow(falloff, 0.64) : 0.0);
            // Two strokes with a break between them, which close as the jaw starts to move.
            const gap = this.neutral * (1.0 - smooth(0.004, 0.024, Math.abs(x)));
            const weight = (0.72 + 0.28 * opened) * (1.0 - 0.91 * gap);
            this.point(surface, over, x, top + 1.8 * edge, upper, 0.0);
            this.point(surface, over, x, top + 0.8 * edge, upper, weight);
            this.point(surface, over, x, top, upper, weight);

            const teeth = height * (0.16 + 0.18 * grin) * (1.0 - round) * (1.0 - smooth(0.55, 0.95, Math.abs(u)));
            const high = top - teeth;
            const tip = bottom + height * 0.42 * (1.0 - t * (1.0 - 0.61 * round));
            this.point(surface, over, x, top, ENAMEL, opened);
            this.point(surface, over, x, high, ENAMEL, opened);
            this.point(surface, over, x, high, THROAT, opened);
            this.point(surface, over, x, (2.0 * high + tip) / 3.0, THROAT, opened);
            this.point(surface, over, x, (high + 2.0 * tip) / 3.0, THROAT, opened);
            this.point(surface, over, x, tip, THROAT, opened);
            this.point(surface, over, x, tip, TONGUE, opened);
            this.point(surface, over, x, (tip + bottom) / 2.0, TONGUE, opened);
            this.point(surface, over, x, bottom, ROOT, opened);
            this.point(surface, over, x, bottom, INK, weight);
            this.point(surface, over, x, bottom - 0.8 * edge, INK, weight);
            this.point(surface, over, x, bottom - 1.8 * edge, INK, 0.0);

            const low = top - 0.075 * jaw - 0.029;
            this.point(surface, over, x, low + 0.014, SHADE, 0.0);
            this.point(surface, over, x, low, SHADE, 0.31 * (1.0 - smooth(0.0, 0.65, Math.abs(x / width))));
            this.point(surface, over, x, low - 0.013, SHADE, 0.0);
        }
        for (let i = 0; i <= NOSE_SEGMENTS; i++) {
            const u = 2.0 * i / NOSE_SEGMENTS - 1.0;
            const x = 0.009 * u;
            const y = 0.252 - 0.003 * u;
            const opacity = 0.65 * (1.0 - u * u) * (1.0 - u * u);
            this.point(surface, 0.0015, x, y + 0.025, SHADE, 0.0);
            this.point(surface, 0.0015, x, y + 0.007, SHADE, opacity * 0.59);
            this.point(surface, 0.0015, x, y, INK, opacity);
            this.point(surface, 0.0015, x, y - 0.004, SHADE, opacity * 0.63);
            this.point(surface, 0.0015, x, y - 0.011, SHADE, 0.0);
        }
        return true;
    }
}
