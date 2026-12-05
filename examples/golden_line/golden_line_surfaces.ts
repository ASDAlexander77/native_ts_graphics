// golden-line's procedural surfaces of built things (createSurfaceTextures in src/structures/textures.js),
// ported to tslang.
// golden-line (MIT): see examples/golden_line/golden_line.ts.
//
// Eight layers (ashlar, brick, slate, pantile, ballast, paving, plaster, timber) of SURF_SIZE^2 texels,
// baked once into two RGBA8 texture arrays, so every built thing samples the same two textures:
//   albedo: R = per-block tone, G = joint/mortar mask, B = fine grain, A = cavity occlusion
//   normal: R = slope u, G = slope v, B = second per-block random (hue), A = height
// The bytes match the original's: it keeps its fields in Float32Arrays, so every store here is rounded to
// float32 (surfF32) at the same places, and the arithmetic in between stays in doubles, in the same order.

import { Rng } from "./golden_line_world";
import { MipLevel } from "./golden_line_textures";

export const SURF_ASHLAR: int = 0;
export const SURF_BRICK: int = 1;
export const SURF_SLATE: int = 2;
export const SURF_TILE: int = 3;
export const SURF_BALLAST: int = 4;
export const SURF_PAVING: int = 5;
export const SURF_PLASTER: int = 6;
export const SURF_TIMBER: int = 7;

export const SURF_SIZE: int = 512;
export const SURF_LAYERS: int = 8;

// Metres covered by one tile of each layer.
export function surfMetres(layer: int): number {
    switch (layer) {
        case 0: return 4.0;
        case 1: return 2.0;
        case 2: return 2.0;
        case 3: return 2.0;
        case 4: return 1.0;
        case 5: return 3.0;
        case 6: return 4.0;
        default: return 2.0;
    }
}

const SURF_N: int = 512;
const SURF_NF: number = 512.0;
const SURF_NN: int = 262144;

// A Float32Array store.
function surfF32(v: number): number {
    const f: f32 = v;
    const back: number = f;
    return back;
}

function surfFill(n: int, v: number): number[] {
    const a: number[] = [];
    for (let i = 0; i < n; i++) {
        a.push(v);
    }
    return a;
}

function surfInts(n: int, v: int): int[] {
    const a: int[] = [];
    for (let i = 0; i < n; i++) {
        a.push(v);
    }
    return a;
}

function surfMin(a: number, b: number): number {
    return b < a ? b : a;
}

function surfMax(a: number, b: number): number {
    return b > a ? b : a;
}

// Tileable value fbm in [0,1] over an N x N grid; cellsX/Y = cells of the first octave across the tile.
function surfFbm(cellsX: int, cellsY: int, octaves: int, gain: number, seed: int): number[] {
    const rand = new Rng(seed);
    const out = surfFill(SURF_NN, 0.0);
    let norm = 0.0;
    let amp = 1.0;
    for (let o = 0; o < octaves; o++) {
        const px: int = cellsX << o;
        const py: int = cellsY << o;
        const pxd: number = px;
        const pyd: number = py;
        const lat: number[] = [];
        for (let i = 0; i < px * py; i++) {
            lat.push(surfF32(rand.next()));
        }
        const x0s: int[] = [];
        const x1s: int[] = [];
        const us: number[] = [];
        for (let x = 0; x < SURF_N; x++) {
            const xd: number = x;
            const fx = (xd / SURF_NF) * pxd;
            const xi: int = Math.floor(fx);
            const f = fx - xi;
            x0s.push(xi % px);
            x1s.push((xi + 1) % px);
            us.push(surfF32(f * f * (3.0 - 2.0 * f)));
        }
        for (let y = 0; y < SURF_N; y++) {
            const yd: number = y;
            const fy = (yd / SURF_NF) * pyd;
            const yi: int = Math.floor(fy);
            const f = fy - yi;
            const v = f * f * (3.0 - 2.0 * f);
            const r0: int = (yi % py) * px;
            const r1: int = ((yi + 1) % py) * px;
            for (let x = 0; x < SURF_N; x++) {
                const a = lat[r0 + x0s[x]];
                const b = lat[r0 + x1s[x]];
                const c = lat[r1 + x0s[x]];
                const d = lat[r1 + x1s[x]];
                const top = a + (b - a) * us[x];
                const i = y * SURF_N + x;
                out[i] = surfF32(out[i] + amp * (top + (c + (d - c) * us[x] - top) * v));
            }
        }
        norm += amp;
        amp *= gain;
    }
    for (let i = 0; i < SURF_NN; i++) {
        out[i] = surfF32(out[i] / norm);
    }
    return out;
}

function surfClamp01(v: number): number {
    return v < 0.0 ? 0.0 : v > 1.0 ? 1.0 : v;
}

function surfStep(a: number, b: number, v: number): number {
    const t = surfClamp01((v - a) / (b - a));
    return t * t * (3.0 - 2.0 * t);
}

// One layer's fields (Float32Arrays in the original).
@final
class SurfLayer {
    tone: number[];
    joint: number[];
    grain: number[];
    ao: number[];
    hue: number[];
    height: number[];   // metres

    constructor() {
        this.tone = surfFill(SURF_NN, 0.5);
        this.joint = surfFill(SURF_NN, 0.0);
        this.grain = surfFill(SURF_NN, 0.5);
        this.ao = surfFill(SURF_NN, 1.0);
        this.hue = surfFill(SURF_NN, 0.5);
        this.height = surfFill(SURF_NN, 0.0);
    }
}

// What coursed() leaves behind for the layer maker: the blocks (one row per block) and per texel the
// distance to the block's edge, its block and its uv inside the block.
@final
class SurfCoursed {
    bx0: number[] = [];
    bw: number[] = [];
    btone: number[] = [];
    bhue: number[] = [];
    bbulge: number[] = [];
    btiltU: number[] = [];
    btiltV: number[] = [];
    edge: number[];
    block: int[];
    uv: number[];

    constructor() {
        this.edge = surfFill(SURF_NN, 0.0);
        this.block = surfInts(SURF_NN, 0);
        this.uv = surfFill(SURF_NN * 2, 0.0);
    }
}

// Courses of rectangular units with mortar joints: ashlar, brick, slate and flagstones.
// rows: number of courses; w0..w1: unit width in px (random bond); stretcher: stretcher bond of `unit` px.
function surfCoursed(L: SurfLayer, C: SurfCoursed, rows: int, w0: number, w1: number, joint: number, seed: int,
    heightJitter: number, stretcher: boolean, unit: number): void {
    const rand = new Rng(seed);
    const heights: number[] = [];
    let sum = 0.0;
    for (let j = 0; j < rows; j++) {
        const h = 1.0 + (rand.next() - 0.5) * heightJitter;
        heights.push(h);
        sum += h;
    }
    const cy0: int[] = [];
    const cy1: int[] = [];
    const cstart: int[] = [];
    const ccount: int[] = [];
    let y0: int = 0;
    for (let j = 0; j < rows; j++) {
        const y0d: number = y0;
        let y1: int = SURF_N;
        if (j !== rows - 1) {
            y1 = Math.round(y0d + (heights[j] / sum) * SURF_NF);
        }
        cy0.push(y0);
        cy1.push(y1);
        const start: int = C.bx0.length;
        cstart.push(start);
        y0 = y1;
        if (stretcher) {
            const count: int = Math.round(SURF_NF / unit);
            const countd: number = count;
            const w = SURF_NF / countd;
            const jm: number = j % 2;
            const off = jm * w * 0.5 + (rand.next() - 0.5) * 3.0;
            for (let i = 0; i < count; i++) {
                const id: number = i;
                C.bx0.push(off + id * w);
                C.bw.push(w);
            }
        } else {
            const s = rand.next() * SURF_NF;
            let x = 0.0;
            while (x < SURF_NF - 0.5) {
                let w = w0 + rand.next() * (w1 - w0);
                if (SURF_NF - x - w < w0) {
                    w = SURF_NF - x;
                }
                C.bx0.push(s + x);
                C.bw.push(w);
                x += w;
            }
        }
        ccount.push(C.bx0.length - start);
        for (let g = start; g < C.bx0.length; g++) {
            C.btone.push(rand.next());
            C.bhue.push(rand.next());
            C.bbulge.push(rand.next());
            C.btiltU.push(rand.next() - 0.5);
            C.btiltV.push(rand.next() - 0.5);
        }
    }
    const wobble = surfFbm(24, 24, 3, 0.6, seed + 7);
    for (let j = 0; j < rows; j++) {
        const start = cstart[j];
        // block 0 of the course for any column no block reaches, as the original's zeroed Int32Array
        const lookup = surfInts(SURF_N, start);
        const local = surfFill(SURF_N, 0.0);
        for (let g = start; g < start + ccount[j]; g++) {
            const bx0 = C.bx0[g];
            const bw = C.bw[g];
            const kmax: int = Math.round(bw);
            for (let k = 0; k < kmax + 1; k++) {
                const xf: int = Math.ceil(bx0) + k;
                const xfd: number = xf;
                if (xfd >= bx0 + bw) {
                    break;
                }
                const x: int = ((xf % SURF_N) + SURF_N) % SURF_N;
                lookup[x] = g;
                local[x] = surfF32(xfd - bx0);
            }
        }
        const ya = cy0[j];
        const yb = cy1[j];
        const ch: number = yb - ya;
        for (let y = ya; y < yb; y++) {
            for (let x = 0; x < SURF_N; x++) {
                const i = y * SURF_N + x;
                const g = lookup[x];
                const bw = C.bw[g];
                const u = local[x];
                const vy: number = y - ya;
                const v = vy + 0.5;
                const edge = surfMin(surfMin(surfMin(u, bw - u), v), ch - v) + (wobble[i] - 0.5) * joint * 2.2;
                L.joint[i] = surfF32(1.0 - surfStep(joint * 0.55, joint * 1.25, edge));
                L.tone[i] = surfF32(C.btone[g]);
                L.hue[i] = surfF32(C.bhue[g]);
                C.edge[i] = surfF32(edge);
                C.block[i] = g;
                C.uv[i * 2] = surfF32(u / bw);
                C.uv[i * 2 + 1] = surfF32(v / ch);
            }
        }
    }
}

function surfAshlar(L: SurfLayer): void {
    const C = new SurfCoursed();
    const joint = 2.1;
    surfCoursed(L, C, 10, 62.0, 168.0, joint, 101, 0.3, false, 0.0);
    const rock = surfFbm(14, 14, 5, 0.58, 102);
    const fine = surfFbm(96, 96, 2, 0.6, 103);
    const pits = surfFbm(48, 48, 3, 0.55, 104);
    for (let i = 0; i < SURF_NN; i++) {
        const g = C.block[i];
        const e = C.edge[i];
        const face = surfStep(joint * 0.7, joint * 4.2, e);
        const u = C.uv[i * 2];
        const v = C.uv[i * 2 + 1];
        const rough = (rock[i] - 0.5) * (0.018 + 0.034 * C.bbulge[g]) + (fine[i] - 0.5) * 0.004;
        L.height[i] = surfF32(face * (0.017 + rough + C.btiltU[g] * 0.011 * (u - 0.5) + C.btiltV[g] * 0.016 * (v - 0.5)) - L.joint[i] * 0.004);
        L.grain[i] = surfF32(surfClamp01(0.5 + (pits[i] - 0.5) * 1.5 + (fine[i] - 0.5) * 0.7));
        L.ao[i] = surfF32(0.62 + 0.38 * surfStep(0.0, joint * 3.4, e));
    }
}

function surfBrick(L: SurfLayer): void {
    const C = new SurfCoursed();
    const joint = 1.55;
    surfCoursed(L, C, 28, 0.0, 0.0, joint, 201, 0.0, true, SURF_NF / 9.0);
    const fine = surfFbm(96, 96, 2, 0.6, 203);
    const blot = surfFbm(32, 32, 3, 0.6, 204);
    for (let i = 0; i < SURF_NN; i++) {
        const e = C.edge[i];
        L.height[i] = surfF32(surfStep(joint * 0.5, joint * 2.4, e) * (0.006 + (fine[i] - 0.5) * 0.003));
        L.grain[i] = surfF32(surfClamp01(0.5 + (blot[i] - 0.5) * 1.2 + (fine[i] - 0.5) * 0.8));
        L.ao[i] = surfF32(0.7 + 0.3 * surfStep(0.0, joint * 2.6, e));
    }
}

function surfSlate(L: SurfLayer): void {
    const C = new SurfCoursed();
    const joint = 1.0;
    surfCoursed(L, C, 10, 44.0, 78.0, joint, 301, 0.0, false, 0.0);
    const fine = surfFbm(64, 96, 3, 0.6, 303);
    for (let i = 0; i < SURF_NN; i++) {
        const v = C.uv[i * 2 + 1];
        const g = C.block[i];
        // Each course overlaps the one below, so its lower edge stands proud and throws a thin shadow line.
        L.height[i] = surfF32((1.0 - v) * 0.012 + (fine[i] - 0.5) * 0.003 + C.btiltU[g] * 0.002);
        L.ao[i] = surfF32(0.55 + 0.45 * surfStep(0.0, 0.2, 1.0 - v));
        L.grain[i] = fine[i];
        L.joint[i] = surfF32(L.joint[i] * 0.75);
    }
}

function surfPantile(L: SurfLayer): void {
    const rand = new Rng(401);
    const cols: int = 10;
    const rows: int = 6;
    const colsd: number = cols;
    const rowsd: number = rows;
    const tones0: number[] = [];
    const tones1: number[] = [];
    for (let k = 0; k < cols * rows; k++) {
        tones0.push(rand.next());
        tones1.push(rand.next());
    }
    const fine = surfFbm(80, 80, 3, 0.6, 403);
    for (let y = 0; y < SURF_N; y++) {
        for (let x = 0; x < SURF_N; x++) {
            const i = y * SURF_N + x;
            const yd: number = y;
            const xd: number = x;
            const fr = (yd / SURF_NF) * rowsd;
            const r: int = Math.floor(fr);
            const v = fr - r;
            const rm: number = r % 2;
            const fc = (xd / SURF_NF) * colsd + rm * 0.04;
            const c: int = Math.floor(fc);
            const u = fc - c;
            const t = (r % rows) * cols + (c % cols);
            const roll = Math.sin(u * Math.PI * 2.0 - 0.6);
            L.height[i] = surfF32(roll * 0.017 + (1.0 - v) * 0.016 + (fine[i] - 0.5) * 0.003);
            L.ao[i] = surfF32((0.62 + 0.38 * surfStep(-1.0, 0.15, roll)) * (0.6 + 0.4 * surfStep(0.0, 0.16, 1.0 - v)));
            L.joint[i] = surfF32((1.0 - surfStep(0.015, 0.05, 1.0 - v)) * 0.8);
            L.tone[i] = surfF32(tones0[t]);
            L.hue[i] = surfF32(tones1[t]);
            L.grain[i] = fine[i];
        }
    }
}

// Jittered cell points (one per cell of a cells x cells tiling grid) and the nearest-two-points query
// of ballast's chips.
@final
class SurfChips {
    cells: int;
    x: number[] = [];
    y: number[] = [];
    tone: number[] = [];
    hue: number[] = [];
    lift: number[] = [];
    tx: number[] = [];
    ty: number[] = [];
    // query results
    edge: number;
    best: int;
    bx: number;
    by: number;

    constructor(cells: int, seed: int) {
        this.cells = cells;
        this.edge = 0.0;
        this.best = 0;
        this.bx = 0.0;
        this.by = 0.0;
        const rand = new Rng(seed);
        for (let j = 0; j < cells; j++) {
            for (let i = 0; i < cells; i++) {
                const a = rand.next() * Math.PI * 2.0;
                const id: number = i;
                const jd: number = j;
                this.x.push(id + 0.12 + rand.next() * 0.76);
                this.y.push(jd + 0.12 + rand.next() * 0.76);
                this.tone.push(rand.next());
                this.hue.push(rand.next());
                this.lift.push(rand.next());
                this.tx.push(Math.cos(a) * (0.35 + rand.next() * 0.9));
                this.ty.push(Math.sin(a) * (0.35 + rand.next() * 0.9));
            }
        }
    }

    query(px: number, py: number): void {
        const cells = this.cells;
        const cellsd: number = cells;
        const gx = (px / SURF_NF) * cellsd;
        const gy = (py / SURF_NF) * cellsd;
        const ix: int = Math.floor(gx);
        const iy: int = Math.floor(gy);
        let f1 = 99.0;
        let f2 = 99.0;
        let best: int = 0;
        let bx = 0.0;
        let by = 0.0;
        for (let dj = -1; dj <= 1; dj++) {
            for (let di = -1; di <= 1; di++) {
                const cx: int = (ix + di + cells) % cells;
                const cy: int = (iy + dj + cells) % cells;
                const p = cy * cells + cx;
                const ox: number = ix + di - cx;
                const oy: number = iy + dj - cy;
                const ex = this.x[p] + ox - gx;
                const ey = this.y[p] + oy - gy;
                const d = ex * ex + ey * ey;
                if (d < f1) {
                    f2 = f1;
                    f1 = d;
                    best = p;
                    bx = -ex;
                    by = -ey;
                } else if (d < f2) {
                    f2 = d;
                }
            }
        }
        this.edge = Math.sqrt(f2) - Math.sqrt(f1);
        this.best = best;
        this.bx = bx;
        this.by = by;
    }
}

// Crushed stone: two layers of angular polygonal chips with dark gaps between them.
function surfBallast(L: SurfLayer): void {
    const big = new SurfChips(21, 501);
    const small = new SurfChips(47, 502);
    const warp = surfFbm(40, 40, 2, 0.6, 503);
    const warp2 = surfFbm(40, 40, 2, 0.6, 504);
    const fine = surfFbm(128, 128, 2, 0.6, 505);
    for (let y = 0; y < SURF_N; y++) {
        for (let x = 0; x < SURF_N; x++) {
            const i = y * SURF_N + x;
            const xd: number = x;
            const yd: number = y;
            const wx = xd + (warp[i] - 0.5) * 16.0;
            const wy = yd + (warp2[i] - 0.5) * 16.0;
            big.query((wx + SURF_NF) % SURF_NF, (wy + SURF_NF) % SURF_NF);
            small.query((wx + SURF_NF) % SURF_NF, (wy + SURF_NF) % SURF_NF);
            const pa = big.best;
            const pb = small.best;
            const ha = surfStep(0.02, 0.2, big.edge) * (0.55 + 0.45 * big.lift[pa] + (big.tx[pa] * big.bx + big.ty[pa] * big.by) * 0.55);
            const hb = surfStep(0.02, 0.25, small.edge) * (0.3 + 0.3 * small.lift[pb] + (small.tx[pb] * small.bx + small.ty[pb] * small.by) * 0.25);
            const useBig = ha >= hb;
            const h = surfMax(ha, hb);
            L.height[i] = surfF32(h * 0.022 + (fine[i] - 0.5) * 0.002);
            if (useBig) {
                L.tone[i] = surfF32(big.tone[pa]);
                L.hue[i] = surfF32(big.hue[pa]);
            } else {
                L.tone[i] = surfF32(small.tone[pb]);
                L.hue[i] = surfF32(small.hue[pb]);
            }
            L.grain[i] = surfF32(surfClamp01(0.5 + (fine[i] - 0.5) * 1.6));
            L.joint[i] = surfF32(1.0 - surfStep(0.04, 0.24, h));
            L.ao[i] = surfF32(0.22 + 0.78 * surfStep(0.02, 0.55, h));
        }
    }
}

function surfPaving(L: SurfLayer): void {
    const C = new SurfCoursed();
    const joint = 1.2;
    surfCoursed(L, C, 5, 90.0, 190.0, joint, 601, 0.0, false, 0.0);
    const fine = surfFbm(80, 80, 3, 0.6, 603);
    const blot = surfFbm(10, 10, 4, 0.6, 604);
    for (let i = 0; i < SURF_NN; i++) {
        const e = C.edge[i];
        L.height[i] = surfF32(surfStep(0.0, joint * 2.5, e) * 0.006 + (fine[i] - 0.5) * 0.002);
        L.grain[i] = surfF32(surfClamp01(0.5 + (blot[i] - 0.5) * 1.3 + (fine[i] - 0.5) * 0.9));
        L.ao[i] = surfF32(0.75 + 0.25 * surfStep(0.0, joint * 2.0, e));
    }
}

function surfPlaster(L: SurfLayer): void {
    const a = surfFbm(6, 6, 6, 0.6, 701);
    const b = surfFbm(96, 96, 2, 0.6, 702);
    const c = surfFbm(24, 24, 3, 0.55, 703);
    for (let i = 0; i < SURF_NN; i++) {
        L.tone[i] = surfF32(surfClamp01(0.5 + (a[i] - 0.5) * 1.6));
        L.grain[i] = surfF32(surfClamp01(0.5 + (b[i] - 0.5) * 1.2));
        L.hue[i] = c[i];
        L.height[i] = surfF32((b[i] - 0.5) * 0.002 + (c[i] - 0.5) * 0.004);
    }
}

// Boards running along u, with stretched grain and splits.
function surfTimber(L: SurfLayer): void {
    const rand = new Rng(801);
    const rows: int = 11;
    const rowsd: number = rows;
    const boards0: number[] = [];
    const boards1: number[] = [];
    for (let k = 0; k < rows; k++) {
        boards0.push(rand.next());
        boards1.push(rand.next());
    }
    const grain = surfFbm(4, 96, 4, 0.62, 802);
    const split = surfFbm(8, 64, 3, 0.55, 803);
    const fine = surfFbm(64, 128, 2, 0.6, 804);
    for (let y = 0; y < SURF_N; y++) {
        const yd: number = y;
        const fr = (yd / SURF_NF) * rowsd;
        const r: int = Math.floor(fr);
        const v = fr - r;
        for (let x = 0; x < SURF_N; x++) {
            const i = y * SURF_N + x;
            const g = grain[i];
            const crack = surfStep(0.66, 0.74, split[i]);
            L.tone[i] = surfF32(boards0[r]);
            L.hue[i] = surfF32(boards1[r]);
            L.grain[i] = surfF32(surfClamp01(0.5 + (g - 0.5) * 2.2 + (fine[i] - 0.5) * 0.5 - crack * 0.35));
            L.joint[i] = surfF32(surfMax(1.0 - surfStep(0.02, 0.07, surfMin(v, 1.0 - v)), crack * 0.55));
            L.height[i] = surfF32(surfStep(0.0, 0.1, surfMin(v, 1.0 - v)) * 0.004 + (g - 0.5) * 0.004 - crack * 0.003);
            L.ao[i] = surfF32(1.0 - L.joint[i] * 0.35);
        }
    }
}

function surfByte(v: number): u8 {
    const i: int = Math.round(surfClamp01(v) * 255.0);
    return <u8>i;
}

// Fills albedo and normal (SURF_SIZE^2 RGBA8 texels each, grown if shorter) with one layer
// (SURF_ASHLAR .. SURF_TIMBER), byte for byte what createSurfaceTextures writes for it.
export function surfaceLayer(layer: int, albedo: u8[], normal: u8[]): void {
    const L = new SurfLayer();
    switch (layer) {
        case 0: surfAshlar(L); break;
        case 1: surfBrick(L); break;
        case 2: surfSlate(L); break;
        case 3: surfPantile(L); break;
        case 4: surfBallast(L); break;
        case 5: surfPaving(L); break;
        case 6: surfPlaster(L); break;
        default: surfTimber(L); break;
    }
    while (albedo.length < SURF_NN * 4) {
        albedo.push(0);
    }
    while (normal.length < SURF_NN * 4) {
        normal.push(0);
    }
    const texel = surfMetres(layer) / SURF_NF;
    let minH = 1e9;
    let maxH = -1e9;
    for (let i = 0; i < SURF_NN; i++) {
        if (L.height[i] < minH) {
            minH = L.height[i];
        }
        if (L.height[i] > maxH) {
            maxH = L.height[i];
        }
    }
    const range = surfMax(1e-5, maxH - minH);
    for (let y = 0; y < SURF_N; y++) {
        const up = ((y + 1) % SURF_N) * SURF_N;
        const down = ((y + SURF_N - 1) % SURF_N) * SURF_N;
        const row = y * SURF_N;
        for (let x = 0; x < SURF_N; x++) {
            const i = row + x;
            const du = (L.height[row + ((x + 1) % SURF_N)] - L.height[row + ((x + SURF_N - 1) % SURF_N)]) / (2.0 * texel);
            const dv = (L.height[up + x] - L.height[down + x]) / (2.0 * texel);
            const o = i * 4;
            albedo[o] = surfByte(L.tone[i]);
            albedo[o + 1] = surfByte(L.joint[i]);
            albedo[o + 2] = surfByte(L.grain[i]);
            albedo[o + 3] = surfByte(L.ao[i]);
            // slopes are stored at half scale so that steep stone edges survive the 8-bit range
            normal[o] = surfByte(0.5 - du * 0.25);
            normal[o + 1] = surfByte(0.5 - dv * 0.25);
            normal[o + 2] = surfByte(L.hue[i]);
            normal[o + 3] = surfByte((L.height[i] - minH) / range);
        }
    }
}

// The mip chain of one SURF_SIZE^2 RGBA8 layer down to 1x1, 2x2 box filtered (rounded to nearest);
// level 0 is rgba itself.
@keeps("rgba")
export function surfaceChain(rgba: u8[]): MipLevel[] {
    const chain: MipLevel[] = [new MipLevel(rgba, SURF_N, SURF_N)];
    let w: int = SURF_N;
    let l: int = 0;
    while (w > 1) {
        const nw: int = w >> 1;
        const out: u8[] = [];
        for (let k = 0; k < nw * nw * 4; k++) {
            out.push(0);
        }
        const src = chain[l].data;
        for (let y = 0; y < nw; y++) {
            for (let x = 0; x < nw; x++) {
                const s = ((y * 2) * w + x * 2) * 4;
                const o = (y * nw + x) * 4;
                for (let c = 0; c < 4; c++) {
                    const a: int = src[s + c];
                    const b: int = src[s + 4 + c];
                    const d: int = src[s + w * 4 + c];
                    const e: int = src[s + w * 4 + 4 + c];
                    out[o + c] = <u8>((a + b + d + e + 2) >> 2);
                }
            }
        }
        chain.push(new MipLevel(out, nw, nw));
        w = nw;
        l++;
    }
    return chain;
}
