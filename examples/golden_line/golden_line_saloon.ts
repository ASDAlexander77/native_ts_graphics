// The Golden Line's Pullman saloon inside the camera coach: a port of golden-line's src/train/saloon.js
// (buildSaloon, ceilingY, pillow; github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026
// Prasenjit (StarKnightt)), with the marquetry and art atlas rectangles of src/train/textures.js.
//
// Built to the COACH constants that the window-seat camera relies on: mahogany and marquetry, pairs of
// winged velvet armchairs either side of every window with a table between, silk-shaded lamps, brass racks,
// old-gold curtains and a cream vaulted ceiling. Everything is in the coach's local frame. Daylight and
// lamplight are baked per vertex (examples/golden_line/golden_line_bake.ts).
//
// shadowProxy, saloon.js's low-poly shadow caster for the furniture, is buildSaloonShadow: it feeds the
// shadow maps.

import {
    Part, Bucket, Style, VFn, PFn, AX_X, AX_Y, AX_Z, fromRaw, boxGeometry, box, slab, slabS, toAxis, tubeFull,
    torus, sphere, cyl, lathe7, extrude, rodBetween, surface, surfaceRaw, strip, stripFull, polygon, extrudeSide,
    roundedRect, moulding, ellipsePts, mRotY, geoSign,
} from "./golden_line_traingeo";
import { CatmullRomCurve3 } from "./golden_line_extrude";
import { windowOutline } from "./golden_line_coach";
import {
    COACH_INNER_HALF, COACH_FLOOR_Y, COACH_SILL_Y, COACH_HEAD_Y, COACH_SALOON_HALF, COACH_WINDOW_WIDTH, COACH_WINDOW_CENTRES,
} from "./golden_line_wheels";
import { TND_mulberry32, TND_Rng } from "./golden_line_tender";
import { BAKE_Lamp, BAKE_lamp, BAKE_createBaker, BAKE_bakeGeometry } from "./golden_line_bake";

// ---------------------------------------------------------------- vertex channels (saloon.js LAYOUT)

/** color: 3, default [1, 1, 1] */
export const SAL_CH_COLOR: int = 0;
/** bake: 4 (occlusion, right windows, lamps, left windows), default [1, 0, 0, 0] */
export const SAL_CH_BAKE: int = 1;
/** uv: 2, default [0, 0] */
export const SAL_CH_UV: int = 2;
/** sr: 2 = roughness, reflectance (or glow strength and pleat for shades), default [0.5, 0.04] */
export const SAL_CH_SR: int = 3;

export function SAL_bucket(): Bucket {
    return new Bucket()
        .channel(SAL_CH_COLOR, 3, [1.0, 1.0, 1.0])
        .channel(SAL_CH_BAKE, 4, [1.0, 0.0, 0.0, 0.0])
        .channel(SAL_CH_UV, 2, [0.0, 0.0])
        .channel(SAL_CH_SR, 2, [0.5, 0.04]);
}

// ---------------------------------------------------------------- atlas rectangles (textures.js)

/** uvRect(W, H)([x, y, w, h]) = [u0, v0, u1, v1] */
export function SAL_uvRect(W: number, H: number, x: number, y: number, w: number, h: number): number[] {
    return [x / W, 1.0 - (y + h) / H, (x + w) / W, 1.0 - y / H];
}

export const SAL_INLAY_PILLAR: int = 0;
export const SAL_INLAY_WIDE: int = 1;
export const SAL_INLAY_OVAL: int = 2;
export const SAL_INLAY_ARCH: int = 3;
export const SAL_INLAY_TABLE: int = 4;
export const SAL_INLAY_BAND: int = 5;
/** INLAY_PX of textures.js (1024 x 1024 marquetry atlas), [x, y, w, h] */
export const SAL_INLAY_PX: number[][] = [
    [0.0, 0.0, 256.0, 768.0], [256.0, 0.0, 768.0, 256.0], [256.0, 256.0, 384.0, 384.0],
    [640.0, 256.0, 384.0, 768.0], [256.0, 640.0, 384.0, 384.0], [0.0, 768.0, 256.0, 256.0],
];

export const SAL_ART_PAINTING_A: int = 0;
export const SAL_ART_PAINTING_B: int = 1;
export const SAL_ART_CLOCK: int = 2;
export const SAL_ART_MENU: int = 3;
export const SAL_ART_NOTICE: int = 4;
export const SAL_ART_ETCHED: int = 5;
export const SAL_ART_LACE: int = 6;
export const SAL_ART_WHITE: int = 7;
/** ART_PX of textures.js (1024 x 1024 art atlas), [x, y, w, h] */
export const SAL_ART_PX: number[][] = [
    [0.0, 0.0, 448.0, 320.0], [448.0, 0.0, 448.0, 320.0], [0.0, 320.0, 256.0, 256.0], [256.0, 320.0, 192.0, 256.0],
    [448.0, 336.0, 384.0, 96.0], [640.0, 448.0, 256.0, 512.0], [0.0, 592.0, 384.0, 400.0], [940.0, 20.0, 40.0, 40.0],
];

/** textures.inlay.rects: each rect inset by a pixel all round. */
export function SAL_inlayRects(): number[][] {
    const out: number[][] = [];
    for (let k = 0; k < SAL_INLAY_PX.length; k++) {
        const r = SAL_INLAY_PX[k];
        out.push(SAL_uvRect(1024.0, 1024.0, r[0] + 1.0, r[1] + 1.0, r[2] - 2.0, r[3] - 2.0));
    }
    return out;
}
/** textures.art.rects */
export function SAL_artRects(): number[][] {
    const out: number[][] = [];
    for (let k = 0; k < SAL_ART_PX.length; k++) {
        const r = SAL_ART_PX[k];
        out.push(SAL_uvRect(1024.0, 1024.0, r[0], r[1], r[2], r[3]));
    }
    return out;
}

// ---------------------------------------------------------------- layout

const SAL_FLOOR: number = COACH_FLOOR_Y;
const SAL_WALL: number = COACH_INNER_HALF;      // 1.31
const SAL_SILL: number = COACH_SILL_Y;
const SAL_HEAD: number = COACH_HEAD_Y;
const SAL_ENDZ: number = COACH_SALOON_HALF;
const SAL_PILLARS: number[] = [-5.25, -3.15, -1.05, 1.05, 3.15, 5.25];
/** COACH.seatCentreX, COACH.seatOffsetZ */
export const SAL_SEAT_X: number = 0.86;
export const SAL_SEAT_Z: number = 0.76;
const SAL_TABLE_TOP: number = COACH_FLOOR_Y + 0.72;
const SAL_LAMP_X: number = 1.16;
const SAL_TOP_X0: number = 0.47;
const SAL_TOP_X1: number = COACH_INNER_HALF - 0.012;
const SAL_TIE: number = 2.36;

const SAL_CEIL: number[][] = [[1.31, 3.34], [1.265, 3.49], [1.12, 3.61], [0.86, 3.705], [0.55, 3.762], [0.28, 3.785], [0.0, 3.792]];

/**
 * What casts the furniture's shadows (saloon.js's shadowProxy): a few hundred triangles standing in for half
 * a million. Positions only: it is drawn depth-only.
 */
export function buildSaloonShadow(): Bucket {
    const b = new Bucket();
    const chair = new Part();
    chair.append(slab(-0.3, 0.3, 0.13, 0.43, -0.245, 0.24, 0.0, 2));
    chair.append(extrude([[-0.268, 0.42], [0.268, 0.42], [0.268, 1.03], [0.19, 1.082], [0.0, 1.108], [-0.19, 1.082], [-0.268, 1.03]], 0.05, 0.0, 1).at(0.0, 0.0, -0.234));
    for (let q = 0; q < 2; q++) {
        const s = q === 0 ? 1.0 : -1.0;
        const wing = extrudeSide([[-0.262, 0.62], [-0.09, 0.66], [-0.062, 0.84], [-0.14, 1.0], [-0.22, 1.055], [-0.262, 1.055]], 0.29, 0.326, 0.0, 1);
        chair.append(s > 0.0 ? wing : wing.mirrorX());
        chair.append(cyl(0.042, 0.43, 8, AX_Z).at(s * 0.31, 0.605, 0.01));
        chair.append(slab(s * 0.285, s * 0.33, 0.42, 0.6, -0.23, 0.22, 0.0, 2));
    }
    for (let q = 0; q < 2; q++) {
        const s = q === 0 ? 1.0 : -1.0;
        for (let k = 0; k < COACH_WINDOW_CENTRES.length; k++) {
            const zk = COACH_WINDOW_CENTRES[k];
            for (let tn = 0; tn < 2; tn++) {
                const turned = tn === 1;
                const m = mRotY(turned ? Math.PI : 0.0);
                m[3] = s * SAL_SEAT_X; m[7] = SAL_FLOOR; m[11] = zk + (turned ? SAL_SEAT_Z : -SAL_SEAT_Z);
                b.add(chair.clone().apply(m), new Style());
            }
            b.add(slab(s * 0.5, s * 1.29, SAL_TABLE_TOP - 0.03, SAL_TABLE_TOP - 0.012, zk - 0.265, zk + 0.265, 0.0, 2), new Style());
            b.add(rodBetween([s * 0.9, SAL_FLOOR, zk], [s * 0.9, SAL_TABLE_TOP - 0.03, zk], 0.026, 6), new Style());
            b.add(lathe7([[0.1, 0.255], [0.048, 0.378]], 12).at(s * SAL_LAMP_X, SAL_TABLE_TOP + 0.006, zk), new Style());
            b.add(rodBetween([s * SAL_LAMP_X, SAL_TABLE_TOP, zk], [s * SAL_LAMP_X, SAL_TABLE_TOP + 0.27, zk], 0.008, 4), new Style());
            b.add(cyl(0.062, 0.012, 10, AX_Y).at(s * SAL_LAMP_X, SAL_TABLE_TOP + 0.012, zk), new Style());
            b.add(sphere(0.048, 8, 6).at(s * 0.96, SAL_TABLE_TOP + 0.062, zk - 0.04), new Style());
            b.add(cyl(0.028, 0.045, 8, AX_Y).at(s * 0.59, SAL_TABLE_TOP + 0.032, zk + 0.055), new Style());
        }
        // the luggage racks: two rails and their cross bars
        const rails: number[] = [1.045, 1.17];
        for (let r = 0; r < 2; r++) b.add(rodBetween([s * rails[r], 3.105, -7.45], [s * rails[r], 3.105, 7.45], 0.01, 4), new Style());
        for (let z = -7.4; z <= 7.41; z += 0.23) b.add(rodBetween([s * 1.3, 3.11, z], [s * 1.045, 3.103, z], 0.006, 3), new Style());
    }
    // the luggage on the racks: [side, z, length]
    const cases: number[][] = [[1.0, 1.62, 0.46], [1.0, -3.55, 0.5], [-1.0, 0.55, 0.58], [-1.0, 2.55, 0.38], [-1.0, -2.2, 0.46], [1.0, 4.7, 0.42]];
    for (let k = 0; k < cases.length; k++) {
        const s = cases[k][0], z = cases[k][1], len = cases[k][2];
        b.add(slab(s * 1.08, s * 1.26, 3.14, 3.22, z - len / 2.0, z + len / 2.0, 0.0, 2), new Style());
    }
    return b;
}

/** Bucket indices, in saloon.js's `names` order. */
export const SAL_WOOD: int = 0;
export const SAL_INLAY: int = 1;
export const SAL_CARPET: int = 2;
export const SAL_VELVET: int = 3;
export const SAL_DRAPE: int = 4;
export const SAL_METAL: int = 5;
export const SAL_MATTE: int = 6;
export const SAL_ART: int = 7;
export const SAL_SHADE: int = 8;
export const SAL_CRYSTAL: int = 9;
export const SAL_NAMES: string[] = ["wood", "inlay", "carpet", "velvet", "drape", "metal", "matte", "art", "shade", "crystal"];

export function SAL_ceilingY(x: number): number {
    const ax = Math.abs(x);
    for (let i = 0; i < SAL_CEIL.length - 1; i++) {
        const x0 = SAL_CEIL[i][0], y0 = SAL_CEIL[i][1], x1 = SAL_CEIL[i + 1][0], y1 = SAL_CEIL[i + 1][1];
        if (ax <= x0 && ax >= x1) return y0 + ((x0 - ax) / (x0 - x1)) * (y1 - y0);
    }
    return SAL_CEIL[0][1];
}

/** A rounded box with vertices spread over every face, so it can be shaped and lit per vertex. */
export function SAL_pillow(w: number, h: number, d: number, r: number, step: number, shape: PFn | null): Part {
    const nx: int = Math.max(4, Math.ceil(w / step));
    const ny: int = Math.max(4, Math.ceil(h / step));
    const nz: int = Math.max(4, Math.ceil(d / step));
    const g = boxGeometry(w, h, d, nx, ny, nz);
    const radius = Math.min(Math.min(r, w * 0.499), Math.min(h * 0.499, d * 0.499));
    const half: number[] = [w / 2.0, h / 2.0, d / 2.0];
    const count: int = g.p.length / 3;
    const p: number[] = [0.0, 0.0, 0.0];
    const c: number[] = [0.0, 0.0, 0.0];
    for (let i = 0; i < count; i++) {
        // the BufferAttribute holds float32
        for (let k = 0; k < 3; k++) p[k] = Math.fround(g.p[i * 3 + k]);
        // crowd the vertices toward the edges, where the surface turns
        for (let k = 0; k < 3; k++) { const t = p[k] / half[k]; p[k] = geoSign(t) * Math.pow(Math.abs(t), 0.62) * half[k]; }
        for (let k = 0; k < 3; k++) c[k] = Math.max(-(half[k] - radius), Math.min(half[k] - radius, p[k]));
        const ex = p[0] - c[0], ey = p[1] - c[1], ez = p[2] - c[2];
        const l = Math.sqrt(ex * ex + ey * ey + ez * ez);
        if (l > 1e-6) {
            g.p[i * 3] = c[0] + (ex / l) * radius; g.p[i * 3 + 1] = c[1] + (ey / l) * radius; g.p[i * 3 + 2] = c[2] + (ez / l) * radius;
            g.n[i * 3] = ex / l; g.n[i * 3 + 1] = ey / l; g.n[i * 3 + 2] = ez / l;
        }
    }
    const part = fromRaw(g);
    if (shape !== null) part.warp(shape as PFn, true);
    return part;
}

/** The points of a centripetal Catmull-Rom curve at t = d / divisions (Curve.getPoints). */
function SAL_curvePoints(pts: number[][], divisions: int): number[][] {
    const curve = new CatmullRomCurve3(pts, false);
    const out: number[][] = [];
    const n: number = divisions;
    for (let d = 0; d <= divisions; d++) {
        const fd: number = d;
        out.push(curve.getPoint(fd / n));
    }
    return out;
}

/** Math.hypot(a, b) as V8 computes it (scaled by the larger, Kahan-summed), so ties round as in the JS. */
function SAL_hypot(a: number, b: number): number {
    const x = Math.abs(a), y = Math.abs(b);
    const max = x > y ? x : y;
    if (max === 0.0) return 0.0;
    let sum = 0.0, compensation = 0.0;
    const n0 = x / max;
    let summand = n0 * n0 - compensation;
    let preliminary = sum + summand;
    compensation = (preliminary - sum) - summand;
    sum = preliminary;
    const n1 = y / max;
    summand = n1 * n1 - compensation;
    preliminary = sum + summand;
    sum = preliminary;
    return Math.sqrt(sum) * max;
}

/**
 * geo.js's lathe(profile, seg, { crease }) with V8's Math.hypot. The toolkit's lathe uses sqrt(x*x + y*y),
 * which on the table pedestal leaves |nx| and |nz| one ulp apart where the JS has them equal, and that
 * flips woodUV's grain choice on two vertices per table.
 */
function SAL_lathe(profile: number[][], seg: int, crease: number): Part {
    const part = new Part();
    const norms: number[][] = [];
    for (let k = 0; k < profile.length - 1; k++) {
        const dr = profile[k + 1][0] - profile[k][0], dy = profile[k + 1][1] - profile[k][1];
        const l = SAL_hypot(dr, dy);
        if (l < 1e-7) norms.push([]);
        else norms.push([dy / l, -dr / l]);
    }
    let vAccum = 0.0;
    for (let k = 0; k < profile.length - 1; k++) {
        if (norms[k].length === 0) continue;
        let prev = -1;
        for (let q = k - 1; q >= 0; q--) { if (norms[q].length > 0) { prev = q; break; } }
        let next = -1;
        for (let q = k + 1; q < norms.length; q++) { if (norms[q].length > 0) { next = q; break; } }
        const na = SAL_latheBlend(norms[k], prev >= 0 ? norms[prev] : SAL_NONE, crease);
        const nb = SAL_latheBlend(norms[k], next >= 0 ? norms[next] : SAL_NONE, crease);
        const len = SAL_hypot(profile[k + 1][0] - profile[k][0], profile[k + 1][1] - profile[k][1]);
        const lo = SAL_latheRing(part, seg, profile[k][0], profile[k][1], na[0], na[1], vAccum);
        vAccum += len;
        const hi = SAL_latheRing(part, seg, profile[k + 1][0], profile[k + 1][1], nb[0], nb[1], vAccum);
        for (let j = 0; j < seg; j++) part.quad(lo + j, lo + j + 1, hi + j + 1, hi + j);
    }
    return part;
}

const SAL_NONE: number[] = [];

function SAL_latheRing(part: Part, seg: int, r: number, y: number, nr: number, ny: number, v: number): int {
    const start = part.count();
    for (let j = 0; j <= seg; j++) {
        const a = ((Math.PI * 2.0) * j) / seg;
        const s = Math.sin(a), c = Math.cos(a);
        const fj: number = j;
        part.vert(r * s, y, r * c, nr * s, ny, nr * c, fj / seg, v);
    }
    return start;
}

function SAL_latheBlend(nk: number[], other: number[], crease: number): number[] {
    if (other.length === 0) return [nk[0], nk[1]];
    const dot = nk[0] * other[0] + nk[1] * other[1];
    if (dot < Math.cos(crease)) return [nk[0], nk[1]];
    const x = nk[0] + other[0], y = nk[1] + other[1];
    let l = SAL_hypot(x, y);
    if (l === 0.0) l = 1.0;
    return [x / l, y / l];
}

function SAL_copy(v: number[]): number[] {
    const out: number[] = [];
    for (let k = 0; k < v.length; k++) out.push(v[k]);
    return out;
}

function SAL_copyPts(a: number[][]): number[][] {
    const out: number[][] = [];
    for (let k = 0; k < a.length; k++) out.push(SAL_copy(a[k]));
    return out;
}

function SAL_reversed(a: number[][]): number[][] {
    const out: number[][] = [];
    for (let k = a.length - 1; k >= 0; k--) out.push(SAL_copy(a[k]));
    return out;
}

// ---------------------------------------------------------------- finishes

function SAL_style(color: number[], sr: number[]): Style {
    const s = new Style();
    s.vals[SAL_CH_COLOR] = color;
    s.vals[SAL_CH_SR] = sr;
    return s;
}
function SAL_color(color: number[]): Style {
    const s = new Style();
    s.vals[SAL_CH_COLOR] = color;
    return s;
}
function SAL_woodUV(vertical: boolean): VFn {
    return (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => {
        let a = 0.0, b = 0.0;
        if (Math.abs(ny) > 0.72) { a = z; b = x; } else if (Math.abs(nx) > Math.abs(nz)) { a = z; b = y; } else { a = x; b = y; }
        return vertical ? [b / 1.25, a / 1.25] : [a / 1.25, b / 1.25];
    };
}
/** mahogany(k = 1, grain = 'h'); vertical = grain 'v' */
function SAL_mahogany(k: number, vertical: boolean): Style {
    return SAL_style([k, k, k], [0.22, 0.05]).withFn(SAL_CH_UV, SAL_woodUV(vertical));
}
function SAL_paint(color: number[], rough: number, f0: number): Style {
    return SAL_style(color, [rough, f0]);
}
function SAL_uvPass(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number[] {
    return [u, v];
}
function SAL_glow(color: number[], strength: number, pleat: number): Style {
    return SAL_style(color, [strength, pleat]).withFn(SAL_CH_UV, SAL_uvPass);
}
function SAL_rectUV(r: number[]): VFn {
    const u0 = r[0], v0 = r[1], u1 = r[2], v1 = r[3];
    return (x: number, y: number, z: number, nx: number, ny: number, nz: number, a: number, b: number): number[] => [u0 + (u1 - u0) * a, v0 + (v1 - v0) * b];
}

// Getters: each use is a new Style the caller owns (under -mm=own a style borrowed from a global or a
// field cannot be lent to Bucket.add, whose per-vertex callbacks may free anything).
@final
class SAL_Finish {
    get brass(): Style { return SAL_style([0.86, 0.6, 0.23], [0.24, 1.0]); }
    get gilt(): Style { return SAL_style([0.78, 0.52, 0.17], [0.34, 1.0]); }
    get silver(): Style { return SAL_style([0.86, 0.84, 0.8], [0.13, 1.0]); }
    get cream(): Style { return SAL_style([0.82, 0.69, 0.49], [0.5, 0.03]); }
    // damask is cream, not white: it has to leave room above it for the sun
    get linen(): Style { return SAL_style([0.6, 0.545, 0.445], [0.9, 0.02]); }
    get china(): Style { return SAL_style([0.76, 0.73, 0.65], [0.09, 0.06]); }
    get crimson(): Style { return SAL_color([0.168, 0.0072, 0.022]); }
    get claret(): Style { return SAL_color([0.108, 0.0046, 0.0155]); }
    get braid(): Style { return SAL_color([0.36, 0.18, 0.035]); }
    get oldGold(): Style { return SAL_color([0.27, 0.128, 0.021]); }
}
const SAL_FIN: SAL_Finish = new SAL_Finish();

const SAL_BEAD: number[][] = [[0.022, 0.0], [0.016, 0.014], [0.004, 0.014], [-0.004, 0.003]];
const SAL_FINE: number[][] = [[0.006, 0.0], [0.002, 0.006], [-0.004, 0.001]];

/** The buckets under construction and what the helpers of buildSaloon share. */
@final
class SAL_Ctx {
    bk: Bucket[] = [];
    rand: TND_Rng = TND_mulberry32(1927);
    inlay: number[][] = SAL_inlayRects();
    art: number[][] = SAL_artRects();

    add(b: int, part: Part, style: Style): void {
        // Bucket.add needs an owned bucket: take it out of the array for the call and put it back.
        let bucket = new Bucket();
        [bucket, this.bk[b]] = [this.bk[b], bucket];
        bucket.add(part, style);
        [bucket, this.bk[b]] = [this.bk[b], bucket];
    }
    rnd(): number { return this.rand.next(); }
}

function SAL_quadSurface(corners: number[][], nu: int, nv: int): Part {
    const bl0 = corners[0][0], bl1 = corners[0][1], bl2 = corners[0][2];
    const u: number[] = [corners[1][0] - bl0, corners[1][1] - bl1, corners[1][2] - bl2];
    const w: number[] = [corners[3][0] - bl0, corners[3][1] - bl1, corners[3][2] - bl2];
    let nx = u[1] * w[2] - u[2] * w[1], ny = u[2] * w[0] - u[0] * w[2], nz = u[0] * w[1] - u[1] * w[0];
    let l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l === 0.0) l = 1.0;
    const il = 1.0 / l;
    nx *= il; ny *= il; nz *= il;
    return surface((a: number, b: number): number[] => [bl0 + u[0] * a + w[0] * b, bl1 + u[1] * a + w[1] * b, bl2 + u[2] * a + w[2] * b],
        nu, nv, (x: number, y: number, z: number): number[] => [nx, ny, nz]);
}
/** inlayQuad(corners, name, k = 1, nu = 10, nv = 16) */
function SAL_inlayQuad(C: SAL_Ctx, corners: number[][], name: int, k: number, nu: int, nv: int): void {
    const part = SAL_quadSurface(corners, nu, nv);
    C.add(SAL_INLAY, part, SAL_color([k, k, k]).withFn(SAL_CH_UV, SAL_rectUV(C.inlay[name])));
}
/** artQuad(corners, name, k = 1, rough = 0.6, nu = 6, nv = 6) */
function SAL_artQuad(C: SAL_Ctx, corners: number[][], name: int, k: number, rough: number, nu: int, nv: int): void {
    const part = SAL_quadSurface(corners, nu, nv);
    C.add(SAL_ART, part, SAL_style([k, k, k], [rough, 0.04]).withFn(SAL_CH_UV, SAL_rectUV(C.art[name])));
}
/** An upright panel on a side wall, facing the aisle. */
function SAL_onWall(s: number, off: number, zc: number, yc: number, w: number, h: number): number[][] {
    const x = s * (SAL_WALL - off);
    const z0 = zc - s * (w / 2.0), z1 = zc + s * (w / 2.0);
    return [[x, yc - h / 2.0, z0], [x, yc - h / 2.0, z1], [x, yc + h / 2.0, z1], [x, yc + h / 2.0, z0]];
}
/** A raised moulding framing a rectangle on a side wall (bucket = 'wood', cs = 4). */
function SAL_wallFrame(C: SAL_Ctx, s: number, zc: number, yc: number, w: number, h: number, r: number, profile: number[][], recipe: Style, bucket: int, cs: int): void {
    C.add(bucket, moulding((o: number): number[][] => roundedRect(zc, yc, w + 2.0 * o, h + 2.0 * o, r + o, cs), profile,
        (z: number, y: number, lift: number): number[] => [s * (SAL_WALL - lift), y, z], [-s, 0.0, 0.0]), recipe);
}

function SAL_slabLong(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Part {
    // subdivide along the coach so the baked light can vary
    const nz: int = Math.ceil((z1 - z0) / 0.09);
    const dense = fromRaw(boxGeometry(Math.abs(x1 - x0), y1 - y0, z1 - z0, 2, 1, nz));
    return dense.at((x0 + x1) / 2.0, (y0 + y1) / 2.0, (z0 + z1) / 2.0);
}

// ---------------------------------------------------------------- floor, walls, racks

function SAL_sidePanel(C: SAL_Ctx, s: number, z0: number, z1: number, y0: number, y1: number, recipe: Style, off: number, step: number): void {
    const nu: int = Math.max(1, Math.ceil((z1 - z0) / step));
    const nv: int = Math.max(1, Math.ceil((y1 - y0) / step));
    C.add(SAL_WOOD, surface((u: number, v: number): number[] => [s * (SAL_WALL - off), y0 + (y1 - y0) * v, z0 + (z1 - z0) * u],
        nu, nv, (x: number, y: number, z: number): number[] => [-s, 0.0, 0.0]), recipe);
}

function SAL_sideWall(C: SAL_Ctx, s: number): void {
    const brass = SAL_FIN.brass, gilt = SAL_FIN.gilt;
    SAL_sidePanel(C, s, -SAL_ENDZ, SAL_ENDZ, SAL_FLOOR, SAL_SILL - 0.04, SAL_mahogany(0.8, false), 0.0, 0.088);
    SAL_sidePanel(C, s, -SAL_ENDZ, SAL_ENDZ, SAL_HEAD + 0.05, 3.345, SAL_mahogany(0.95, false), 0.0, 0.088);
    SAL_sidePanel(C, s, -SAL_ENDZ, -7.1, SAL_SILL - 0.04, SAL_HEAD + 0.05, SAL_mahogany(0.9, true), 0.0, 0.088);
    SAL_sidePanel(C, s, 7.1, SAL_ENDZ, SAL_SILL - 0.04, SAL_HEAD + 0.05, SAL_mahogany(0.9, true), 0.0, 0.088);
    for (let q = 0; q < SAL_PILLARS.length; q++) {
        const zp = SAL_PILLARS[q];
        SAL_sidePanel(C, s, zp - 0.25, zp + 0.25, SAL_SILL - 0.04, SAL_HEAD + 0.05, SAL_mahogany(0.92, true), 0.0, 0.055);
    }

    for (let b = 0; b < COACH_WINDOW_CENTRES.length; b++) {
        const zk = COACH_WINDOW_CENTRES[b];
        // wall round each opening: four bands and the four corner pieces
        const r = 0.1, hw = COACH_WINDOW_WIDTH / 2.0;
        SAL_sidePanel(C, s, zk - 0.8, zk + 0.8, SAL_SILL - 0.04, SAL_SILL, SAL_mahogany(0.9, false), 0.0, 0.088);
        SAL_sidePanel(C, s, zk - 0.8, zk + 0.8, SAL_HEAD, SAL_HEAD + 0.05, SAL_mahogany(0.95, false), 0.0, 0.088);
        SAL_sidePanel(C, s, zk - 0.8, zk - hw, SAL_SILL, SAL_HEAD, SAL_mahogany(0.92, true), 0.0, 0.06);
        SAL_sidePanel(C, s, zk + hw, zk + 0.8, SAL_SILL, SAL_HEAD, SAL_mahogany(0.92, true), 0.0, 0.06);
        const corners: number[][] = [[zk - hw, SAL_SILL, 1.0, 1.0], [zk + hw, SAL_SILL, -1.0, 1.0], [zk + hw, SAL_HEAD, -1.0, -1.0], [zk - hw, SAL_HEAD, 1.0, -1.0]];
        for (let c = 0; c < 4; c++) {
            const cz = corners[c][0], cy = corners[c][1], sz = corners[c][2], sy = corners[c][3];
            const pts: number[][] = [[cz, cy]];
            for (let k = 0; k <= 8; k++) {
                const a = (k / 8.0) * (Math.PI / 2.0);
                pts.push([cz + sz * r * (1.0 - Math.sin(a)), cy + sy * r * (1.0 - Math.cos(a))]);
            }
            C.add(SAL_WOOD, polygon(pts, [], (z: number, y: number): number[] => [s * SAL_WALL, y, z], [-s, 0.0, 0.0]), SAL_mahogany(0.92, true));
        }
        // the reveal through the thickness of the wall
        const xs: number[] = [SAL_WALL - 0.001, 1.325, 1.34, 1.356];
        const loops: number[][][] = [];
        for (let q = 0; q < xs.length; q++) {
            const o = windowOutline(zk, 0.0, 10);
            const loop: number[][] = [];
            for (let k = 0; k < o.length; k++) loop.push([s * xs[q], o[k][1], o[k][0]]);
            loops.push(loop);
        }
        for (let i = 0; i < loops.length - 1; i++) {
            C.add(SAL_WOOD, strip(SAL_copyPts(loops[i]), SAL_copyPts(loops[i + 1]), (x: number, y: number, z: number): number[] => [0.0, 2.51 - y, zk - z]), SAL_mahogany(1.15, false));
        }
        // mahogany surround and a brass bead
        C.add(SAL_WOOD, moulding((o: number): number[][] => windowOutline(zk, o, 8), [[0.062, 0.0], [0.052, 0.018], [0.036, 0.022], [0.02, 0.012], [0.004, 0.016], [-0.004, 0.004]],
            (z: number, y: number, lift: number): number[] => [s * (SAL_WALL - lift), y, z], [-s, 0.0, 0.0]), SAL_mahogany(1.2, false));
        C.add(SAL_METAL, moulding((o: number): number[][] => windowOutline(zk, o, 8), [[-0.002, 0.006], [-0.01, 0.012], [-0.018, -0.002]],
            (z: number, y: number, lift: number): number[] => [s * (SAL_WALL - lift), y, z], [-s, 0.0, 0.0]), brass);
        // a slim glazing bar parting the main light, in line with the toplight bar above
        C.add(SAL_WOOD, slab(s * 1.322, s * 1.352, SAL_SILL - 0.008, 2.735, zk - 0.017, zk + 0.017, 0.007, 1), SAL_mahogany(1.15, true));
        C.add(SAL_METAL, slabS(s * 1.3195, s * 1.3225, SAL_SILL - 0.006, 2.73, zk - 0.0035, zk + 0.0035), brass);
        // toplight joinery matching the outside
        C.add(SAL_WOOD, slab(s * 1.312, s * 1.353, 2.724, 2.774, zk - 0.755, zk + 0.755, 0.012, 1), SAL_mahogany(1.1, false));
        C.add(SAL_WOOD, slab(s * 1.318, s * 1.353, 2.76, SAL_HEAD, zk - 0.025, zk + 0.025, 0.01, 1), SAL_mahogany(1.1, true));
        for (let q = 0; q < 2; q++) {
            const dz = q === 0 ? -0.375 : 0.375;
            C.add(SAL_WOOD, moulding((o: number): number[][] => roundedRect(zk + dz, 2.872, 0.64 + o * 2.0, 0.15 + o * 2.0, 0.055 + o, 4),
                [[0.048, -0.004], [0.03, 0.01], [0.0, 0.003]], (z: number, y: number, lift: number): number[] => [s * (1.336 - lift), y, z], [-s, 0.0, 0.0]), SAL_mahogany(1.2, false));
            C.add(SAL_METAL, sphere(0.011, 8, 6).at(s * 1.3, 2.75, zk + dz), brass);
        }
        // the bottom rail of the sash, with its two brass lifts screwed to it
        C.add(SAL_WOOD, slab(s * 1.328, s * 1.354, SAL_SILL - 0.012, SAL_SILL + 0.04, zk - 0.748, zk + 0.748, 0.006, 1), SAL_mahogany(1.2, false));
        for (let q = 0; q < 2; q++) {
            const dz = q === 0 ? -0.52 : 0.52;
            C.add(SAL_METAL, slab(s * 1.3245, s * 1.329, SAL_SILL + 0.006, SAL_SILL + 0.032, zk + dz - 0.055, zk + dz + 0.055, 0.0018, 1), brass);
            for (let w = 0; w < 2; w++) {
                const e = w === 0 ? -0.026 : 0.026;
                C.add(SAL_METAL, rodBetween([s * 1.326, SAL_SILL + 0.022, zk + dz + e], [s * 1.312, SAL_SILL + 0.022, zk + dz + e], 0.004, 6), brass);
            }
            C.add(SAL_METAL, rodBetween([s * 1.312, SAL_SILL + 0.022, zk + dz - 0.032], [s * 1.312, SAL_SILL + 0.022, zk + dz + 0.032], 0.0055, 8), brass);
        }
        // marquetry under the window
        SAL_inlayQuad(C, SAL_onWall(s, 0.006, zk, 1.66, 1.24, 0.41), SAL_INLAY_WIDE, 1.05, 22, 8);
        SAL_wallFrame(C, s, zk, 1.66, 1.25, 0.42, 0.012, SAL_BEAD, SAL_mahogany(1.15, false), SAL_WOOD, 4);
        SAL_wallFrame(C, s, zk, 1.66, 1.38, 0.54, 0.034, SAL_FINE, brass, SAL_METAL, 8);
    }

    // pillars: marquetry urns, brass candle-lamps and coat hooks
    for (let q = 0; q < SAL_PILLARS.length; q++) {
        const zp = SAL_PILLARS[q];
        SAL_inlayQuad(C, SAL_onWall(s, 0.006, zp, 2.42, 0.25, 0.75), SAL_INLAY_PILLAR, 1.1, 8, 20);
        SAL_wallFrame(C, s, zp, 2.42, 0.26, 0.76, 0.01, SAL_BEAD, SAL_mahogany(1.2, true), SAL_WOOD, 4);
        SAL_inlayQuad(C, SAL_onWall(s, 0.006, zp, 1.66, 0.25, 0.25), SAL_INLAY_BAND, 1.1, 6, 6);
        // wall lamp
        C.add(SAL_METAL, SAL_lathe([[0.045, 0.0], [0.04, 0.012], [0.012, 0.018], [0.0, 0.02]], 16, 0.7).axis(AX_X).ry(s > 0.0 ? Math.PI : 0.0).at(s * (SAL_WALL - 0.002), 2.93, zp), brass);
        C.add(SAL_METAL, tubeFull([[s * 1.3, 2.93, zp], [s * 1.25, 2.9, zp], [s * 1.215, 2.915, zp], [s * 1.215, 2.955, zp]], 0.008, 6, 0, false), brass);
        C.add(SAL_SHADE, SAL_lathe([[0.016, 0.0], [0.034, 0.022], [0.047, 0.056], [0.058, 0.078]], 20, 0.7).at(s * 1.215, 2.955, zp), SAL_glow([1.0, 0.66, 0.34], 1.5, 0.5));
        C.add(SAL_METAL, torus(0.058, 0.0035, 5, 20, Math.PI * 2.0).rx(Math.PI / 2.0).at(s * 1.215, 3.033, zp), brass);
    }

    // skirting, sill ledge, picture rail and cornice
    C.add(SAL_WOOD, slab(s * (SAL_WALL - 0.028), s * SAL_WALL, SAL_FLOOR, SAL_FLOOR + 0.11, -SAL_ENDZ, SAL_ENDZ, 0.008, 1), SAL_mahogany(0.55, false));
    C.add(SAL_METAL, slabS(s * (SAL_WALL - 0.032), s * (SAL_WALL - 0.027), SAL_FLOOR + 0.105, SAL_FLOOR + 0.113, -SAL_ENDZ, SAL_ENDZ), gilt);
    C.add(SAL_WOOD, SAL_slabLong(s * (SAL_WALL - 0.06), s * SAL_WALL, SAL_SILL - 0.045, SAL_SILL - 0.012, -SAL_ENDZ, SAL_ENDZ), SAL_mahogany(1.2, false));
    C.add(SAL_METAL, SAL_cyl(0.0055, SAL_ENDZ * 2.0, 8, AX_Z).at(s * (SAL_WALL - 0.061), SAL_SILL - 0.022, 0.0), brass);
    C.add(SAL_WOOD, slab(s * (SAL_WALL - 0.022), s * SAL_WALL, SAL_HEAD + 0.07, SAL_HEAD + 0.1, -SAL_ENDZ, SAL_ENDZ, 0.007, 1), SAL_mahogany(1.2, false));
    C.add(SAL_METAL, slabS(s * (SAL_WALL - 0.008), s * SAL_WALL, 3.19, 3.198, -SAL_ENDZ, SAL_ENDZ), gilt);
    C.add(SAL_WOOD, slab(s * (SAL_WALL - 0.045), s * SAL_WALL, 3.305, 3.36, -SAL_ENDZ, SAL_ENDZ, 0.014, 2), SAL_mahogany(1.0, false));
    C.add(SAL_METAL, slabS(s * (SAL_WALL - 0.05), s * (SAL_WALL - 0.044), 3.322, 3.332, -SAL_ENDZ, SAL_ENDZ), gilt);

    // brass luggage racks
    const rackLen = SAL_ENDZ * 2.0 - 0.16;
    for (let q = 0; q < 2; q++) {
        const x = q === 0 ? 1.045 : 1.17;
        C.add(SAL_METAL, SAL_cyl(0.011, rackLen, 8, AX_Z).at(s * x, 3.105, 0.0), brass);
    }
    C.add(SAL_METAL, SAL_cyl(0.008, rackLen, 8, AX_Z).at(s * 1.032, 3.153, 0.0), brass);
    for (let z = -7.4; z <= 7.41; z += 0.115) C.add(SAL_METAL, rodBetween([s * 1.3, 3.112, z], [s * 1.045, 3.103, z], 0.0045, 4), brass);
    const hooks: number[] = [-7.45];
    for (let q = 0; q < SAL_PILLARS.length; q++) hooks.push(SAL_PILLARS[q]);
    hooks.push(7.45);
    for (let q = 0; q < hooks.length; q++) {
        const z = hooks[q];
        C.add(SAL_METAL, tubeFull([[s * 1.3, 2.995, z], [s * 1.22, 3.0, z], [s * 1.1, 3.05, z], [s * 1.04, 3.1, z], [s * 1.032, 3.158, z]], 0.012, 6, 24, false), brass);
        C.add(SAL_METAL, tubeFull([[s * 1.3, 3.045, z], [s * 1.23, 3.03, z], [s * 1.2, 3.055, z], [s * 1.23, 3.078, z], [s * 1.255, 3.062, z]], 0.006, 5, 24, false), brass);
        C.add(SAL_METAL, sphere(0.019, 10, 8).at(s * 1.032, 3.168, z), brass);
    }

    // the alarm signal notice and chain
    SAL_artQuad(C, SAL_onWall(s, 0.012, 2.1, 3.06, 0.3, 0.075), SAL_ART_NOTICE, 0.9, 0.6, 6, 6);
    C.add(SAL_METAL, SAL_cyl(0.004, 3.2, 6, AX_Z).at(s * (SAL_WALL - 0.014), 3.015, 2.1), SAL_style([0.5, 0.06, 0.03], [0.35, 1.0]));
}

/** cyl(r, len, seg, axis) of geo.js */
function SAL_cyl(r: number, len: number, seg: int, axis: int): Part {
    const h = len / 2.0;
    return SAL_lathe([[0.0, -h], [r, -h], [r, h], [0.0, h]], seg, 0.5).axis(axis);
}

// ---------------------------------------------------------------- luggage, ceiling, end partitions

function SAL_suitcase(C: SAL_Ctx, s: number, z: number, len: number, h: number, d: number, tone: number[]): void {
    const brass = SAL_FIN.brass;
    const y = 3.122 + h / 2.0;
    const x = s * 1.17;
    C.add(SAL_MATTE, SAL_pillow(d, h, len, 0.022, 0.05, null).at(x, y, z), SAL_paint(tone, 0.42, 0.045));
    for (let q = 0; q < 2; q++) {
        const dz = q === 0 ? -len * 0.28 : len * 0.28;
        C.add(SAL_MATTE, slab(x - d / 2.0 - 0.004, x + d / 2.0 + 0.004, y - h / 2.0 - 0.002, y + h / 2.0 + 0.004, z + dz - 0.016, z + dz + 0.016, 0.004, 1), SAL_paint([0.045, 0.018, 0.007], 0.5, 0.04));
    }
    C.add(SAL_METAL, torus(0.045, 0.007, 5, 14, Math.PI).ry(Math.PI / 2.0).at(s * (1.17 - d / 2.0 - 0.008), y, z), brass);
    for (let a = 0; a < 2; a++) {
        const dz = a === 0 ? -len / 2.0 + 0.025 : len / 2.0 - 0.025;
        for (let b = 0; b < 2; b++) {
            const dy = b === 0 ? -h / 2.0 + 0.025 : h / 2.0 - 0.025;
            C.add(SAL_METAL, sphere(0.019, 8, 6).at(s * (1.17 - d / 2.0), y + dy, z + dz), brass);
        }
    }
}

function SAL_luggage(C: SAL_Ctx): void {
    SAL_suitcase(C, 1.0, 1.62, 0.5, 0.14, 0.24, [0.15, 0.062, 0.018]);
    SAL_suitcase(C, 1.0, -3.55, 0.55, 0.16, 0.24, [0.05, 0.022, 0.012]);
    SAL_suitcase(C, -1.0, 0.55, 0.62, 0.17, 0.25, [0.17, 0.075, 0.022]);
    SAL_suitcase(C, -1.0, 2.55, 0.42, 0.12, 0.22, [0.035, 0.045, 0.026]);
    SAL_suitcase(C, -1.0, -2.2, 0.5, 0.15, 0.24, [0.09, 0.03, 0.012]);
    SAL_suitcase(C, 1.0, 4.7, 0.46, 0.13, 0.22, [0.2, 0.1, 0.032]);
    const boxes: number[][] = [[1.0, 2.3], [-1.0, -0.4]];
    for (let q = 0; q < 2; q++) {
        const s = boxes[q][0], z = boxes[q][1];
        C.add(SAL_MATTE, SAL_lathe([[0.0, 0.0], [0.12, 0.0], [0.122, 0.13], [0.13, 0.135], [0.13, 0.165], [0.0, 0.17]], 28, 0.7).at(s * 1.16, 3.122, z), SAL_paint([0.32, 0.23, 0.13], 0.55, 0.04));
        C.add(SAL_MATTE, torus(0.122, 0.008, 5, 30, Math.PI * 2.0).rx(Math.PI / 2.0).at(s * 1.16, 3.19, z), SAL_paint([0.12, 0.008, 0.016], 0.5, 0.04));
    }
}

function SAL_ceilingProfile(): number[][] {
    const out: number[][] = [];
    for (let k = 0; k < SAL_CEIL.length; k++) out.push([SAL_CEIL[k][0], SAL_CEIL[k][1]]);
    for (let k = SAL_CEIL.length - 2; k >= 0; k--) out.push([-SAL_CEIL[k][0], SAL_CEIL[k][1]]);
    return out;
}
function SAL_ceilAt(profile: number[][], u: number): number[] {
    const k = u * (profile.length - 1);
    const i: int = Math.min(profile.length - 2, Math.floor(k));
    const t = k - i;
    return [profile[i][0] + (profile[i + 1][0] - profile[i][0]) * t, profile[i][1] + (profile[i + 1][1] - profile[i][1]) * t];
}
function SAL_ceilHint(x: number, y: number, z: number): number[] { return [-x * 0.4, -1.0, 0.0]; }

function SAL_rib(C: SAL_Ctx, profile: number[][], z: number, w: number, lift: number, recipe: Style, bucket: int): void {
    const a: number[][] = [], b: number[][] = [];
    for (let i = 0; i < 37; i++) {
        const q = SAL_ceilAt(profile, i / 36.0);
        a.push([q[0] * (1.0 - lift), q[1] - lift * 0.9, z - w / 2.0]);
    }
    for (let i = 0; i < 37; i++) {
        const q = SAL_ceilAt(profile, i / 36.0);
        b.push([q[0] * (1.0 - lift), q[1] - lift * 0.9, z + w / 2.0]);
    }
    C.add(bucket, stripFull(a, b, SAL_ceilHint, false, true), recipe);
}

function SAL_ceiling(C: SAL_Ctx): void {
    const profile = SAL_ceilingProfile();
    C.add(SAL_MATTE, surface((u: number, v: number): number[] => {
        const q = SAL_ceilAt(profile, u);
        return [q[0], q[1], -SAL_ENDZ + 2.0 * SAL_ENDZ * v];
    }, 36, 150, SAL_ceilHint), SAL_FIN.cream);
    // ribs across, gilt lines along
    const ribs: number[] = [-7.46];
    for (let q = 0; q < SAL_PILLARS.length; q++) ribs.push(SAL_PILLARS[q]);
    ribs.push(7.46);
    for (let q = 0; q < ribs.length; q++) {
        const z = ribs[q];
        SAL_rib(C, profile, z, 0.085, 0.012, SAL_mahogany(1.05, false), SAL_WOOD);
        SAL_rib(C, profile, z - 0.06, 0.009, 0.007, SAL_FIN.gilt, SAL_METAL);
        SAL_rib(C, profile, z + 0.06, 0.009, 0.007, SAL_FIN.gilt, SAL_METAL);
    }
    const lines: number[] = [-1.15, -0.58, 0.58, 1.15];
    for (let q = 0; q < lines.length; q++) {
        const x = lines[q];
        const y = SAL_ceilingY(x) - 0.007;
        C.add(SAL_METAL, SAL_cyl(0.0058, SAL_ENDZ * 2.0, 5, AX_Z).at(x, y, 0.0), SAL_FIN.gilt);
    }
    for (let q = 0; q < 2; q++) {
        const x = q === 0 ? -0.26 : 0.26;
        C.add(SAL_WOOD, SAL_slabLong(x - 0.018, x + 0.018, SAL_ceilingY(x) - 0.03, SAL_ceilingY(x) + 0.004, -SAL_ENDZ, SAL_ENDZ), SAL_mahogany(1.05, false));
    }
    for (let q = 0; q < SAL_PILLARS.length; q++) {
        const z = SAL_PILLARS[q];
        const y = SAL_ceilingY(0.0) - 0.014;
        C.add(SAL_METAL, SAL_lathe(SAL_reversed([[0.19, 0.012], [0.175, -0.014], [0.14, -0.022], [0.132, -0.008]]), 36, 0.7).at(0.0, y, z), SAL_FIN.brass);
        C.add(SAL_SHADE, SAL_lathe([[0.0, -0.092], [0.05, -0.086], [0.098, -0.066], [0.126, -0.038], [0.134, -0.012]], 36, 0.7).at(0.0, y, z), SAL_glow([1.0, 0.76, 0.48], 1.35, 0.0));
        C.add(SAL_METAL, sphere(0.017, 10, 8).at(0.0, y - 0.1, z), SAL_FIN.brass);
        C.add(SAL_METAL, torus(0.1, 0.004, 5, 32, Math.PI * 2.0).rx(Math.PI / 2.0).at(0.0, y - 0.067, z), SAL_FIN.brass);
    }
}

type SAL_TopFn = (x: number) => number;

function SAL_endPartition(C: SAL_Ctx, e: number): void {
    const brass = SAL_FIN.brass;
    const z = e * SAL_ENDZ;
    const top = (x: number): number => SAL_ceilingY(x) + 0.004;
    SAL_endSheet(C, e, z, -SAL_WALL, -0.37, SAL_FLOOR, top, SAL_mahogany(0.9, true), 0.0);
    SAL_endSheet(C, e, z, 0.37, SAL_WALL, SAL_FLOOR, top, SAL_mahogany(0.9, true), 0.0);
    SAL_endSheet(C, e, z, -0.37, 0.37, 3.22, top, SAL_mahogany(1.0, false), 0.0);
    SAL_endSheet(C, e, z, -0.33, 0.33, SAL_FLOOR, (x: number): number => 3.2, SAL_mahogany(1.12, true), -0.02);
    for (let q = 0; q < 2; q++) {
        const x = q === 0 ? -0.83 : 0.83;
        SAL_inlayQuad(C, SAL_endQuad(e, z, x, 2.52, 0.52, 1.04, 0.006), SAL_INLAY_ARCH, 1.05, 12, 20);
        SAL_endFrame(C, e, z, x, 2.52, 0.53, 1.05, 0.015, SAL_BEAD, SAL_mahogany(1.2, false), SAL_WOOD, 0.0);
        SAL_endFrame(C, e, z, x, 2.52, 0.66, 1.2, 0.03, SAL_FINE, brass, SAL_METAL, 0.0);
        SAL_inlayQuad(C, SAL_endQuad(e, z, x, 1.62, 0.58, 0.4, 0.006), SAL_INLAY_OVAL, 1.05, 10, 8);
        SAL_endFrame(C, e, z, x, 1.62, 0.59, 0.41, 0.012, SAL_BEAD, SAL_mahogany(1.2, false), SAL_WOOD, 0.0);
    }
    // glazed door
    SAL_endFrame(C, e, z, 0.0, 2.24, 0.72, 1.92, 0.02, [[0.05, 0.0], [0.04, 0.03], [0.006, 0.02], [-0.012, 0.0]], SAL_mahogany(1.15, true), SAL_WOOD, 0.0);
    SAL_artQuad(C, SAL_endQuad(e, z, 0.0, 2.55, 0.42, 0.84, -0.012), SAL_ART_ETCHED, 0.95, 0.12, 8, 14);
    SAL_endFrame(C, e, z, 0.0, 2.55, 0.43, 0.85, 0.12, SAL_BEAD, brass, SAL_METAL, -0.016);
    SAL_inlayQuad(C, SAL_endQuad(e, z, 0.0, 1.66, 0.46, 0.46, -0.012), SAL_INLAY_OVAL, 1.1, 8, 8);
    SAL_endFrame(C, e, z, 0.0, 1.66, 0.47, 0.47, 0.01, SAL_FINE, brass, SAL_METAL, -0.016);
    C.add(SAL_METAL, sphere(0.032, 12, 10).at(e * -0.24, 2.08, z - e * 0.03), brass);
    C.add(SAL_METAL, slab(e * -0.27, e * -0.21, 2.12, 2.36, z - e * 0.008, z - e * -0.018, 0.006, 1), brass);
    SAL_artQuad(C, SAL_endQuad(e, z, 0.0, 3.46, 0.27, 0.27, 0.018), SAL_ART_CLOCK, 0.95, 0.2, 4, 4);
    C.add(SAL_METAL, torus(0.136, 0.018, 8, 36, Math.PI * 2.0).at(0.0, 3.46, z - e * 0.02), brass);
}

/** endPartition's sheet(x0, x1, y0, topFn, recipe, off). */
function SAL_endSheet(C: SAL_Ctx, e: number, z: number, x0: number, x1: number, y0: number, topFn: SAL_TopFn, recipe: Style, off: number): void {
    const nu: int = Math.max(2, Math.ceil((x1 - x0) / 0.075));
    C.add(SAL_WOOD, surface((u: number, v: number): number[] => {
        const x = x0 + (x1 - x0) * u;
        return [x, y0 + (topFn(x) - y0) * v, z - e * off];
    }, nu, 28, (x: number, y: number, zz: number): number[] => [0.0, 0.0, -e]), recipe);
}
/** endPartition's quad(xc, yc, w, h, off). */
function SAL_endQuad(e: number, z: number, xc: number, yc: number, w: number, h: number, off: number): number[][] {
    const x0 = xc + e * (w / 2.0), x1 = xc - e * (w / 2.0), zz = z - e * off;
    return [[x0, yc - h / 2.0, zz], [x1, yc - h / 2.0, zz], [x1, yc + h / 2.0, zz], [x0, yc + h / 2.0, zz]];
}
/** endPartition's frame(xc, yc, w, h, r, profile, recipe, bucket, off). */
function SAL_endFrame(C: SAL_Ctx, e: number, z: number, xc: number, yc: number, w: number, h: number, r: number, profile: number[][], recipe: Style, bucket: int, off: number): void {
    C.add(bucket, moulding((o: number): number[][] => roundedRect(xc, yc, w + 2.0 * o, h + 2.0 * o, r + o, 4), profile,
        (x: number, y: number, lift: number): number[] => [x, y, z - e * (lift + off)], [0.0, 0.0, -e]), recipe);
}

// ---------------------------------------------------------------- the armchair

const SAL_BW: number = 0.292;

/** The shape of the chair's deep-buttoned back (crownY, tuft, frontZ, rearZ, backPoint ...). */
@final
class SAL_ChairBack {
    bx: number[] = [];
    by: number[] = [];
    /** links: [ax, ay, bx, by] */
    links: number[][] = [];

    init(): void {
        const rows: number[][] = [[0.655, 3.0], [0.775, 2.0], [0.895, 3.0], [1.0, 2.0]];
        for (let r = 0; r < rows.length; r++) {
            const y = rows[r][0], n = rows[r][1];
            for (let i = 0; i < n; i++) { this.bx.push((i - (n - 1.0) / 2.0) * 0.155); this.by.push(y); }
        }
        for (let i = 0; i < this.bx.length; i++) {
            for (let j = i + 1; j < this.bx.length; j++) {
                const dx = this.bx[j] - this.bx[i], dy = this.by[j] - this.by[i];
                if (Math.abs(dx) < 0.09 && Math.abs(dy) < 0.14 && Math.abs(dy) > 0.05) this.links.push([this.bx[i], this.by[i], this.bx[j], this.by[j]]);
            }
        }
    }
    crownY(x: number): number {
        return 1.062 + 0.072 * Math.pow(Math.cos((Math.min(1.0, Math.abs(x) / SAL_BW) * Math.PI) / 2.0), 0.8);
    }
    tuft(x: number, y: number): number {
        let d = 0.0;
        for (let k = 0; k < this.bx.length; k++) {
            const ddx = x - this.bx[k], ddy = y - this.by[k];
            const r2 = ddx * ddx + ddy * ddy;
            d += 0.033 * Math.exp(-r2 / 0.00062) + 0.011 * Math.exp(-r2 / 0.0038);
        }
        let crease = 0.0;
        for (let k = 0; k < this.links.length; k++) {
            const L = this.links[k];
            const vx = L[2] - L[0], vy = L[3] - L[1];
            const t = Math.max(0.0, Math.min(1.0, ((x - L[0]) * vx + (y - L[1]) * vy) / (vx * vx + vy * vy)));
            const qx = x - L[0] - vx * t, qy = y - L[1] - vy * t;
            const r2 = qx * qx + qy * qy;
            crease = Math.max(crease, 0.0135 * Math.exp(-r2 / 0.00014));
        }
        return d + crease;
    }
    frontZ(x: number, y: number): number {
        const rake = -0.128 - 0.082 * Math.max(0.0, (y - 0.42) / 0.68);
        const belly = 0.03 * Math.max(0.0, 1.0 - Math.pow(x / SAL_BW, 4.0)) * Math.sin(Math.PI * Math.max(0.0, Math.min(1.0, (y - 0.4) / 0.72)));
        const g = (y - 0.53) / 0.07;
        return rake + belly + 0.028 * Math.exp(-(g * g));
    }
    rearZ(y: number): number {
        return -0.268 - 0.018 * Math.max(0.0, (y - 0.42) / 0.68);
    }
    roundK(x: number, y: number): number {
        const e = Math.min(SAL_BW - Math.abs(x), this.crownY(x) - y);
        const t = Math.max(0.0, Math.min(1.0, e / 0.062));
        return Math.sqrt(1.0 - (1.0 - t) * (1.0 - t));
    }
    backPoint(x: number, y: number, front: boolean): number[] {
        const zf = this.frontZ(x, y), zr = this.rearZ(y), mid = (zf + zr) / 2.0, k = this.roundK(x, y);
        return [x, y, front ? mid + (zf - mid) * k - this.tuft(x, y) * k : mid + (zr - mid) * k];
    }
    gridX(u: number): number {
        const t = u * 2.0 - 1.0;
        return SAL_BW * geoSign(t) * (1.0 - Math.pow(1.0 - Math.abs(t), 1.45));
    }
    seamAt(x: number, y: number): number[] {
        return [x, y, (this.frontZ(x, y) + this.rearZ(y)) / 2.0];
    }
}

function SAL_chairBack(): SAL_ChairBack {
    const B = new SAL_ChairBack();
    B.init();
    return B;
}

/**
 * The colour of the chair back's pile: darker down in each button dimple and crease, and in the shade
 * under the headrest cover. The callback owns its own copy of the back's shape.
 */
function SAL_dimpled(): VFn {
    const B = SAL_chairBack();
    const cs = SAL_FIN.crimson;
    const crim = SAL_copy(cs.color());
    return (px: number, py: number, pz: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => {
        const x = B.gridX(u), y = 0.4 + (B.crownY(x) - 0.4) * (1.0 - Math.pow(1.0 - v, 1.3));
        let k = 1.0 - 0.62 * Math.pow(Math.min(1.0, B.tuft(x, y) / 0.04), 1.15);
        const hemY = B.crownY(x) - 0.218;
        const across = Math.max(0.0, Math.min(1.0, (0.2 - Math.abs(x)) / 0.025));
        const g = (y - hemY) / 0.03;
        if (y < hemY + 0.012) k *= 1.0 - 0.42 * across * Math.exp(-(g * g));
        return [crim[0] * k, crim[1] * k, crim[2] * k];
    };
}

/** The armchair's parts, each with its bucket and style, in the order saloon.js lists them. */
@final
class SAL_Chair {
    buckets: int[] = [];
    parts: Part[] = [];
    styles: Style[] = [];
    // copies: the parts and styles stay the caller's (under -mm=own a kept part would have to be moved in)
    add(b: int, part: Part, style: Style): void { this.buckets.push(b); this.parts.push(part.clone()); this.styles.push(style.clone()); }
}

/** Points on the wing's front edge (a Catmull-Rom through (z, y)). */
@final
class SAL_Wing {
    edge: number[][] = [];
    frontOfWing(y: number): number {
        const we = this.edge;
        for (let i = 1; i < we.length; i++) {
            if (we[i][1] >= y) {
                const a = we[i - 1], b = we[i];
                let dy = b[1] - a[1];
                if (dy === 0.0) dy = 1.0;
                return a[0] + (b[0] - a[0]) * Math.max(0.0, Math.min(1.0, (y - a[1]) / dy));
            }
        }
        return we[we.length - 1][0];
    }
    // a stuffed wing: thickness rolls to nothing round the whole edge, so no flat faces or hard facets
    wingPoint(u: number, v: number, outer: boolean): number[] {
        const y = 0.56 + (1.066 - 0.56) * v;
        const zf = this.frontOfWing(Math.max(0.6, y)), zb = -0.29;
        const z = zb + (zf - zb) * u;
        const edge = Math.min(Math.min((z - zb) / 0.05, (zf - z) / 0.05), Math.min((1.069 - y) / 0.045, 1.0));
        const q = 1.0 - Math.max(0.0, edge);
        const k = Math.sqrt(Math.max(0.0, 1.0 - q * q));
        const swell = 1.0 + 0.06 * Math.sin(Math.PI * u) * Math.sin(Math.PI * Math.min(1.0, v * 1.1));
        return [0.308 + (outer ? 0.027 * swell : -0.03) * k, y, z];
    }
}
function SAL_spread(t: number): number { return 0.5 - 0.5 * Math.cos(Math.PI * t); }

function SAL_rearAt(B: SAL_ChairBack, x: number, y: number, lift: number): number[] {
    const q = B.backPoint(x, y, false);
    return [q[0], q[1], q[2] - lift];
}

// (Module functions: -mm=own (pre-alpha145) takes a closure given straight to surface() as moving a
// class-instance local it captures, so the chair back / wing could not be used again; a parameter it borrows.)
function SAL_backFace(B: SAL_ChairBack, front: boolean): Part {
    return surface((u: number, v: number): number[] => {
        const x = B.gridX(u);
        const t = 1.0 - Math.pow(1.0 - v, front ? 1.3 : 1.6);
        return B.backPoint(x, 0.4 + (B.crownY(x) - 0.4) * t, front);
    }, front ? 32 : 14, front ? 40 : 14, (x: number, y: number, z: number): number[] => [0.0, 0.05, front ? 1.0 : -1.0]);
}
function SAL_wingFace(W: SAL_Wing, outer: boolean): Part {
    return surface((u: number, v: number): number[] => W.wingPoint(SAL_spread(u), 1.0 - Math.pow(1.0 - v, 1.5), outer), 16, 18,
        (x: number, y: number, z: number): number[] => [outer ? 1.0 : -1.0, 0.0, 0.0]);
}

function SAL_buildChair(C: SAL_Ctx): SAL_Chair {
    const out = new SAL_Chair();
    const legX: number[] = [-0.275, 0.275], legZ: number[] = [-0.235, 0.215];
    for (let a = 0; a < 2; a++) {
        for (let b = 0; b < 2; b++) {
            out.add(SAL_WOOD, SAL_lathe([[0.0, 0.0], [0.019, 0.0], [0.032, 0.018], [0.022, 0.046], [0.034, 0.082], [0.036, 0.104]], 14, 0.7).at(legX[a], 0.0, legZ[b]), SAL_mahogany(0.7, true));
        }
    }
    out.add(SAL_WOOD, SAL_pillow(0.67, 0.062, 0.54, 0.018, 0.07, null).at(0.0, 0.13, -0.006), SAL_mahogany(0.9, false));
    out.add(SAL_VELVET, SAL_pillow(0.655, 0.15, 0.525, 0.036, 0.075, null).at(0.0, 0.232, -0.008), SAL_FIN.claret);
    out.add(SAL_METAL, SAL_cyl(0.0048, 0.64, 6, AX_X).at(0.0, 0.163, 0.262), SAL_FIN.brass);
    for (let k = -9; k <= 9; k++) out.add(SAL_METAL, sphere(0.0085, 5, 3).at(k * 0.033, 0.186, 0.256), SAL_FIN.brass);

    // seat cushion with a gentle crown
    out.add(SAL_VELVET, SAL_pillow(0.52, 0.15, 0.455, 0.062, 0.046, (x: number, y: number, z: number): number[] => {
        const qx = x / 0.26, qz = z / 0.228;
        const crown = Math.max(0.0, 1.0 - qx * qx) * Math.max(0.0, 1.0 - qz * qz);
        return [x, y > 0.0 ? y + 0.03 * crown : y, z];
    }).at(0.0, 0.38, 0.075), SAL_FIN.crimson);
    out.add(SAL_VELVET, tubeFull([[-0.247, 0.428, -0.12], [-0.249, 0.432, 0.24], [-0.226, 0.434, 0.29], [0.0, 0.436, 0.301], [0.226, 0.434, 0.29], [0.249, 0.432, 0.24], [0.247, 0.428, -0.12]], 0.0068, 5, 40, false), SAL_FIN.braid);

    // deep-buttoned back, raked, with an arched crown
    const B = SAL_chairBack();
    for (let f = 0; f < 2; f++) {
        const front = f === 0;
        const part = SAL_backFace(B, front);
        if (front) out.add(SAL_VELVET, part, new Style().withFn(SAL_CH_COLOR, SAL_dimpled()));
        else out.add(SAL_VELVET, part, SAL_FIN.claret);
    }
    // covered buttons sunk to the bottom of their hollows
    for (let k = 0; k < B.bx.length; k++) {
        const bx = B.bx[k], by = B.by[k];
        out.add(SAL_VELVET, sphere(0.0115, 8, 5).scale(1.0, 1.0, 0.4).at(bx, by, B.backPoint(bx, by, true)[2] + 0.0022), SAL_color([0.05, 0.0022, 0.0066]));
    }
    // piped seam over the crown and down the sides
    const seam: number[][] = [];
    for (let y = 0.62; y < 1.05; y += 0.09) seam.push(B.seamAt(-SAL_BW - 0.001, y));
    for (let i = 0; i <= 14; i++) { const x = -SAL_BW + 0.012 + ((2.0 * SAL_BW - 0.024) * i) / 14.0; seam.push(B.seamAt(x, B.crownY(x) + 0.002)); }
    for (let y = 1.05; y > 0.62; y -= 0.09) seam.push(B.seamAt(SAL_BW + 0.001, y));
    out.add(SAL_VELVET, tubeFull(seam, 0.0068, 5, 60, false), SAL_FIN.braid);
    // the back of the chair, seen down the car: a piped panel studded with brass nails
    const panelPath: number[][] = [];
    for (let y = 0.52; y < 0.96; y += 0.088) panelPath.push(SAL_rearAt(B, -0.2, y, 0.004));
    for (let i = 0; i <= 8; i++) { const x = -0.2 + (0.4 * i) / 8.0; panelPath.push(SAL_rearAt(B, x, B.crownY(x) - 0.1, 0.004)); }
    for (let y = 0.96; y > 0.5; y -= 0.088) panelPath.push(SAL_rearAt(B, 0.2, y, 0.004));
    panelPath.push(SAL_rearAt(B, 0.19, 0.5, 0.004));
    panelPath.push(SAL_rearAt(B, 0.0, 0.5, 0.004));
    panelPath.push(SAL_rearAt(B, -0.19, 0.5, 0.004));
    out.add(SAL_VELVET, tubeFull(panelPath, 0.0062, 4, 70, true), SAL_FIN.braid);
    for (let i = 0; i < panelPath.length - 3; i++) {
        const px = panelPath[i][0], py = panelPath[i][1];
        const qx = panelPath[i + 1][0], qy = panelPath[i + 1][1];
        for (let w = 0; w < 2; w++) {
            const t = w === 0 ? 0.25 : 0.75;
            const x = (px + (qx - px) * t) * 1.09, y = 0.74 + (py + (qy - py) * t - 0.74) * 1.05;
            // seated on the panel itself: a stud placed by eye pokes through the thin edge and glints in front
            out.add(SAL_METAL, sphere(0.0066, 5, 3).at(x, y, B.backPoint(x, y, false)[2] - 0.001), SAL_FIN.brass);
        }
    }
    // a show-wood rail along the foot of the back
    out.add(SAL_WOOD, box(0.6, 0.05, 0.03, 0.012, 1).at(0.0, 0.43, -0.279), SAL_mahogany(1.1, false));

    // wings and rolled arms
    const W = new SAL_Wing();
    const wingPts: number[][] = [[-0.115, 0.6], [-0.098, 0.72], [-0.108, 0.87], [-0.126, 0.975], [-0.153, 1.028], [-0.2, 1.056], [-0.262, 1.066]];
    const wing3: number[][] = [];
    for (let k = 0; k < wingPts.length; k++) wing3.push([wingPts[k][0], wingPts[k][1], 0.0]);
    W.edge = SAL_curvePoints(wing3, 40);
    for (let si = 0; si < 2; si++) {
        const s = si === 0 ? 1.0 : -1.0;
        for (let o = 0; o < 2; o++) {
            const outer = o === 0;
            const face = SAL_wingFace(W, outer);
            const st = outer ? SAL_FIN.claret : SAL_FIN.crimson;
            if (s > 0.0) out.add(SAL_VELVET, face, st);
            else out.add(SAL_VELVET, face.mirrorX(), st);
        }
        const rimPath: number[][] = [];
        for (let i = 4; i <= 20; i++) { const v = i / 20.0; rimPath.push([s * 0.309, 0.56 + 0.5 * v, W.frontOfWing(Math.max(0.6, 0.56 + 0.5 * v)) + 0.003]); }
        // carried on round the top of the wing into the seam of the back, so the cord has no loose end
        rimPath.push([s * 0.309, 1.064, -0.272]);
        rimPath.push(B.seamAt(s * (SAL_BW + 0.004), 1.03));
        rimPath.push(B.seamAt(s * (SAL_BW - 0.001), 0.985));
        out.add(SAL_VELVET, tubeFull(rimPath, 0.0066, 5, 36, false), SAL_FIN.braid);
        out.add(SAL_VELVET, SAL_pillow(0.082, 0.31, 0.51, 0.03, 0.085, null).at(s * 0.302, 0.45, -0.014), SAL_FIN.claret);
        out.add(SAL_VELVET, SAL_cyl(0.06, 0.455, 18, AX_Z).at(s * 0.299, 0.607, 0.012), SAL_FIN.crimson);
        out.add(SAL_VELVET, sphere(0.06, 14, 8).scale(1.0, 1.0, 0.45).at(s * 0.299, 0.607, 0.236), SAL_FIN.crimson);
        out.add(SAL_WOOD, SAL_lathe([[0.062, 0.0], [0.058, 0.014], [0.042, 0.022], [0.03, 0.014], [0.016, 0.024], [0.0, 0.026]], 24, 0.7).axis(AX_Z).at(s * 0.299, 0.607, 0.248), SAL_mahogany(1.2, false));
        const arm = extrudeSide([[0.236, 0.13], [0.285, 0.13], [0.272, 0.34], [0.263, 0.47], [0.268, 0.575], [0.236, 0.575]], 0.277, 0.343, 0.012, 2);
        if (s < 0.0) out.add(SAL_WOOD, arm.mirrorX(), SAL_mahogany(1.1, true));
        else out.add(SAL_WOOD, arm, SAL_mahogany(1.1, true));
        out.add(SAL_METAL, sphere(0.012, 8, 5).at(s * 0.299, 0.607, 0.274), SAL_FIN.brass);
        out.add(SAL_VELVET, torus(0.059, 0.0062, 5, 24, Math.PI * 2.0).at(s * 0.299, 0.607, 0.238), SAL_FIN.braid);
    }

    {
        const topPts: number[][] = [[0.262, 0.545, 0.0], [0.2, 0.575, 0.0], [0.08, 0.562, 0.0], [-0.05, 0.585, 0.0], [-0.13, 0.66, 0.0], [-0.175, 0.76, 0.0], [-0.23, 0.825, 0.0], [-0.296, 0.84, 0.0]];
        const tc = SAL_curvePoints(topPts, 28);
        const topCurve: number[][] = [];
        for (let k = 0; k < tc.length; k++) topCurve.push([tc[k][0], tc[k][1]]);
        const outline: number[][] = [[-0.296, 0.1], [0.262, 0.1]];
        for (let k = 0; k < topCurve.length; k++) outline.push([topCurve[k][0], topCurve[k][1]]);
        const oval = C.inlay[SAL_INLAY_OVAL];
        for (let si = 0; si < 2; si++) {
            const s = si === 0 ? 1.0 : -1.0;
            const slabSide = extrudeSide(outline, 0.343, 0.364, 0.008, 2);
            if (s > 0.0) out.add(SAL_WOOD, slabSide, SAL_mahogany(1.2, true));
            else out.add(SAL_WOOD, slabSide.mirrorX(), SAL_mahogany(1.2, true));
            // one unbroken brass wire round the side panel: along the scrolled top, down the front, back along the foot
            const wire: number[][] = [];
            for (let k = 0; k < topCurve.length; k++) {
                const z = topCurve[k][0];
                if (z < 0.222 && z > -0.262) wire.push([z, topCurve[k][1] - 0.022]);
            }
            // stable sort, descending z
            for (let i = 1; i < wire.length; i++) {
                // (insertion by adjacent swaps: the same order as shifting the run up and dropping cur in)
                let j = i - 1;
                while (j >= 0 && wire[j][0] < wire[j + 1][0]) { [wire[j], wire[j + 1]] = [wire[j + 1], wire[j]]; j--; }
            }
            const down: number[][] = [[-0.262, wire[wire.length - 1][1] - 0.03], [-0.262, 0.5], [-0.262, 0.32], [-0.261, 0.17], [-0.248, 0.145], [-0.222, 0.139],
                [-0.08, 0.139], [0.06, 0.139], [0.2, 0.139], [0.222, 0.146], [0.229, 0.172], [0.229, 0.3], [0.229, wire[0][1] - 0.05], [0.226, wire[0][1] - 0.014]];
            const path: number[][] = [];
            for (let k = 0; k < wire.length; k++) path.push([s * 0.3652, wire[k][1], wire[k][0]]);
            for (let k = 0; k < down.length; k++) path.push([s * 0.3652, down[k][1], down[k][0]]);
            out.add(SAL_METAL, tubeFull(path, 0.0036, 6, 96, true), SAL_FIN.brass);
            const medal = surface((u: number, v: number): number[] => [s * 0.3654, 0.19 + 0.27 * v, -0.015 + s * (0.135 - 0.27 * u)], 6, 6,
                (x: number, y: number, z: number): number[] => [s, 0.0, 0.0]);
            out.add(SAL_INLAY, medal, SAL_color([1.15, 1.15, 1.15]).withFn(SAL_CH_UV, SAL_rectUV(oval)));
            out.add(SAL_METAL, moulding((o: number): number[][] => ellipsePts(-0.015, 0.325, 0.12 + o, 0.12 + o, 28), [[0.008, 0.0], [0.003, 0.006], [-0.003, 0.001]],
                (z: number, y: number, lift: number): number[] => [s * (0.365 + lift), y, z], [s, 0.0, 0.0]), SAL_FIN.brass);
        }
    }

    // the lace antimacassar, draped over the crown
    {
        const u0 = C.art[SAL_ART_LACE][0], v0 = C.art[SAL_ART_LACE][1], u1 = C.art[SAL_ART_LACE][2], v1 = C.art[SAL_ART_LACE][3];
        const half = 0.17, drop = 0.215, hang = 0.13;
        const part = surfaceRaw((u: number, v: number): number[] => SAL_lacePath(B, half, drop, hang, -half + 2.0 * half * u, v), 28, 22);
        out.add(SAL_ART, part, SAL_style([0.93, 0.9, 0.82], [0.92, 0.02]).withFn(SAL_CH_UV,
            (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => [u0 + (u1 - u0) * u, v0 + (v1 - v0) * Math.min(1.0, v / 0.9)]));
    }
    return out;
}

/** The lace antimacassar's surface: path(x0, t) of saloon.js's buildChair. */
function SAL_lacePath(B: SAL_ChairBack, half: number, drop: number, hang: number, x0: number, t: number): number[] {
    // soft cloth: it narrows a little as it falls, its hem sags between the corners and it lies in
    // two shallow folds instead of following the upholstery like a card
    const free = Math.max(0.0, 1.0 - t / 0.55);
    const x = x0 * (1.0 - 0.05 * free);
    const top = B.crownY(x);
    if (t < 0.55) {
        const xh = x0 / half;
        const sag = drop * (1.0 + 0.075 * Math.cos(xh * Math.PI * 1.5) - 0.05 * (xh * xh));
        const y = top - sag + (t / 0.55) * (sag - 0.022);
        const p = B.backPoint(x, y, true);
        const fold = Math.pow(Math.max(0.0, Math.sin(x0 * 31.0 + 0.7)), 2.0) * 0.0085 + Math.pow(Math.max(0.0, Math.sin(x0 * 53.0 - 1.9)), 3.0) * 0.004;
        const lift = 0.007 + fold * Math.min(1.0, free * 2.4) + 0.011 * free * free;
        return [x, y, p[2] + lift];
    }
    if (t < 0.7) {
        const a = ((t - 0.55) / 0.15) * Math.PI;
        const zf = B.backPoint(x, top - 0.022, true)[2] + 0.0085, zr = B.backPoint(x, top - 0.022, false)[2] - 0.0085;
        return [x, top - 0.022 + Math.sin(a) * 0.031, (zf + zr) / 2.0 + Math.cos(a) * ((zf - zr) / 2.0)];
    }
    const y = top - 0.022 - ((t - 0.7) / 0.3) * hang;
    return [x, y, B.backPoint(x, y, false)[2] - 0.0085];
}

function SAL_placeChairs(C: SAL_Ctx, chair: SAL_Chair): void {
    for (let si = 0; si < 2; si++) {
        const s = si === 0 ? 1.0 : -1.0;
        for (let b = 0; b < COACH_WINDOW_CENTRES.length; b++) {
            const zk = COACH_WINDOW_CENTRES[b];
            for (let tn = 0; tn < 2; tn++) {
                const turned = tn === 1;
                const m: number[] = turned ? mRotY(Math.PI) : [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
                m[3] = s * SAL_SEAT_X; m[7] = SAL_FLOOR; m[11] = zk + (turned ? SAL_SEAT_Z : -SAL_SEAT_Z);
                for (let k = 0; k < chair.parts.length; k++) {
                    // wood grain is projected after placing, so every chair shows its own figure
                    C.add(chair.buckets[k], chair.parts[k].clone().apply(m), chair.styles[k].clone());
                }
            }
        }
    }
}

// ---------------------------------------------------------------- tables, lamps and place settings

function SAL_topOutline(s: number): number[][] {
    const pts: number[][] = [[SAL_TOP_X1, -0.29], [SAL_TOP_X1, 0.29]];
    for (let k = 0; k <= 8; k++) { const a = Math.PI / 2.0 + (k / 8.0) * (Math.PI / 2.0); pts.push([SAL_TOP_X0 + 0.1 + Math.cos(a) * 0.1, 0.19 + Math.sin(a) * 0.1]); }
    for (let k = 0; k <= 8; k++) { const a = Math.PI + (k / 8.0) * (Math.PI / 2.0); pts.push([SAL_TOP_X0 + 0.1 + Math.cos(a) * 0.1, -0.19 + Math.sin(a) * 0.1]); }
    const out: number[][] = [];
    for (let k = 0; k < pts.length; k++) out.push([s * pts[k][0], pts[k][1]]);
    return out;
}

function SAL_porcelainPlate(C: SAL_Ctx, x: number, z: number, y: number, r: number): void {
    C.add(SAL_MATTE, SAL_lathe(SAL_reversed([[0.0, 0.002], [r * 0.6, 0.002], [r * 0.66, 0.004], [r * 0.97, 0.017], [r, 0.0145], [r * 0.66, 0.0], [0.0, 0.0]]), 40, 0.7).at(x, y, z), SAL_FIN.china);
    C.add(SAL_METAL, torus(r * 0.975, 0.0021, 4, 48, Math.PI * 2.0).rx(Math.PI / 2.0).at(x, y + 0.0168, z), SAL_FIN.brass);
    C.add(SAL_METAL, torus(r * 0.69, 0.0012, 3, 40, Math.PI * 2.0).rx(Math.PI / 2.0).at(x, y + 0.0052, z), SAL_FIN.brass);
}

function SAL_wineGlass(C: SAL_Ctx, x: number, z: number, y: number, wine: boolean): void {
    // foot with a turned-up edge, a drawn stem with a knop, a tulip bowl and a gilt lip
    C.add(SAL_CRYSTAL, SAL_lathe([[0.033, 0.001], [0.032, 0.0035], [0.017, 0.0058], [0.0066, 0.011], [0.0048, 0.022], [0.0048, 0.05], [0.0078, 0.058], [0.0048, 0.066],
        [0.0052, 0.078], [0.014, 0.086], [0.0285, 0.099], [0.037, 0.118], [0.038, 0.135], [0.0348, 0.163]], 36, 1.2).at(x, y, z), SAL_color([1.0, 0.97, 0.92]));
    C.add(SAL_CRYSTAL, torus(0.0322, 0.0013, 5, 36, Math.PI * 2.0).rx(Math.PI / 2.0).at(x, y + 0.0028, z), SAL_color([1.0, 0.97, 0.92]));
    C.add(SAL_METAL, torus(0.0348, 0.0011, 4, 36, Math.PI * 2.0).rx(Math.PI / 2.0).at(x, y + 0.163, z), SAL_FIN.brass);
    if (wine) C.add(SAL_MATTE, SAL_lathe([[0.0, 0.087], [0.012, 0.088], [0.0272, 0.1], [0.0345, 0.1165], [0.0348, 0.119], [0.03, 0.118], [0.0, 0.1175]], 28, 0.9).at(x, y, z), SAL_paint([0.075, 0.0015, 0.006], 0.05, 0.06));
}

function SAL_cupAndSaucer(C: SAL_Ctx, x: number, z: number, y: number, turn: number): void {
    C.add(SAL_MATTE, SAL_lathe([[0.0, 0.0], [0.036, 0.0], [0.04, 0.0035], [0.052, 0.006], [0.067, 0.013], [0.0662, 0.0152], [0.05, 0.0092], [0.03, 0.0062], [0.028, 0.0048], [0.0, 0.0048]], 40, 0.7).at(x, y, z), SAL_FIN.china);
    C.add(SAL_METAL, torus(0.0662, 0.0011, 4, 44, Math.PI * 2.0).rx(Math.PI / 2.0).at(x, y + 0.0148, z), SAL_FIN.brass);
    // a footed cup with a flared lip, filled with tea
    C.add(SAL_MATTE, SAL_lathe([[0.0, 0.006], [0.019, 0.006], [0.02, 0.0115], [0.0165, 0.014], [0.03, 0.022], [0.0375, 0.038], [0.0392, 0.052], [0.0425, 0.0598],
        [0.0405, 0.0605], [0.037, 0.0535], [0.0345, 0.038], [0.027, 0.0235], [0.0, 0.018]], 36, 1.0).at(x, y, z), SAL_FIN.china);
    C.add(SAL_MATTE, SAL_lathe(SAL_reversed([[0.0, 0.049], [0.0366, 0.049]]), 36, 0.7).at(x, y, z), SAL_paint([0.15, 0.05, 0.011], 0.05, 0.05));
    C.add(SAL_METAL, torus(0.0418, 0.0012, 4, 40, Math.PI * 2.0).rx(Math.PI / 2.0).at(x, y + 0.0603, z), SAL_FIN.brass);
    // an ear-shaped handle, with the silver spoon lying in the saucer
    const ear = tubeFull([[0.034, 0.05, 0.0], [0.056, 0.054, 0.0], [0.063, 0.041, 0.0], [0.054, 0.028, 0.0], [0.032, 0.025, 0.0]], 0.0044, 8, 24, false);
    C.add(SAL_MATTE, ear.ry(turn).at(x, y, z), SAL_FIN.china);
    const bowl = turn + 2.2;
    C.add(SAL_METAL, rodBetween([x + Math.cos(bowl) * 0.05, y + 0.012, z - Math.sin(bowl) * 0.05], [x + Math.cos(bowl + 0.9) * 0.062, y + 0.017, z - Math.sin(bowl + 0.9) * 0.062], 0.0022, 5), SAL_FIN.silver);
    C.add(SAL_METAL, sphere(0.5, 10, 6).scale(0.018, 0.005, 0.012).ry(bowl).at(x + Math.cos(bowl) * 0.052, y + 0.0115, z - Math.sin(bowl) * 0.052), SAL_FIN.silver);
}

function SAL_cutlery(C: SAL_Ctx, x: number, z: number, y: number): void {
    const items: number[][] = [[-0.122, 0.011], [0.122, 0.009], [0.143, 0.01]];
    for (let q = 0; q < items.length; q++) {
        const dx = items[q][0], w = items[q][1];
        C.add(SAL_METAL, slab(x + dx - w / 2.0, x + dx + w / 2.0, y, y + 0.0035, z - 0.075, z + 0.012, 0.0016, 1), SAL_FIN.silver);
        C.add(SAL_METAL, sphere(0.5, 10, 6).scale(w * 1.8, 0.0042, 0.072).at(x + dx, y + 0.0024, z + 0.04), SAL_FIN.silver);
    }
}

/** A dinner napkin pressed into thirds and folded over: soft layers with rounded, slightly uneven edges. */
function SAL_napkinLeaf(C: SAL_Ctx, x: number, z: number, y: number, turn: number, w: number, h: number, d: number, ox: number, oy: number, oz: number, lift: number, k: number): void {
    const part = SAL_pillow(w, h, d, Math.min(h * 0.48, 0.0026), 0.0085, (px: number, py: number, pz: number): number[] => {
        const across = px / (w / 2.0), along = pz / (d / 2.0);
        const puff = (1.0 - across * across) * (1.0 - along * along * 0.7);
        const g = px - 0.007 * k;
        const crease = 0.0022 * Math.exp(-(g * g) / 0.000035);
        const uneven = 0.0016 * Math.sin(pz * 61.0 + k * 2.1) * across * across;
        const al = Math.max(0.0, along);
        return [px + uneven, py + (py > 0.0 ? puff * 0.0042 - crease : 0.0) + lift * (al * al), pz];
    });
    C.add(SAL_MATTE, part.at(ox, oy, oz).ry(turn).at(x, y, z), SAL_FIN.linen);
}
function SAL_napkin(C: SAL_Ctx, x: number, z: number, y: number, turn: number): void {
    SAL_napkinLeaf(C, x, z, y, turn, 0.092, 0.0075, 0.15, 0.0, 0.0038, 0.0, 0.0, 1.0);
    SAL_napkinLeaf(C, x, z, y, turn, 0.086, 0.0058, 0.138, -0.002, 0.0098, 0.002, 0.0, -1.0);
    SAL_napkinLeaf(C, x, z, y, turn, 0.05, 0.0046, 0.134, 0.016, 0.0144, 0.0, 0.0035, 2.0);
}

function SAL_teapot(C: SAL_Ctx, x: number, z: number, y: number, turn: number): void {
    const silver = SAL_FIN.silver;
    // foot ring, a full belly drawn in to the shoulder, a domed lid with its knop
    C.add(SAL_METAL, SAL_lathe([[0.0, 0.0], [0.046, 0.0], [0.049, 0.004], [0.0475, 0.0085], [0.037, 0.012], [0.0385, 0.017], [0.053, 0.026], [0.064, 0.039], [0.0695, 0.056],
        [0.0675, 0.073], [0.059, 0.089], [0.047, 0.1], [0.0355, 0.107], [0.0375, 0.1105], [0.0372, 0.114], [0.031, 0.1175], [0.022, 0.125], [0.011, 0.1295],
        [0.0065, 0.132], [0.0115, 0.1385], [0.012, 0.144], [0.0065, 0.149], [0.0, 0.1495]], 52, 1.15).ry(turn).at(x, y, z), silver);
    C.add(SAL_METAL, torus(0.0698, 0.0016, 5, 52, Math.PI * 2.0).rx(Math.PI / 2.0).at(0.0, 0.0575, 0.0).ry(turn).at(x, y, z), silver);
    C.add(SAL_METAL, tubeFull([[0.056, 0.042, 0.0], [0.084, 0.05, 0.0], [0.097, 0.074, 0.0], [0.105, 0.098, 0.0], [0.12, 0.112, 0.0], [0.129, 0.1145, 0.0]], 0.0095, 12, 36, false).ry(turn).at(x, y, z), silver);
    C.add(SAL_METAL, torus(0.0095, 0.0018, 6, 16, Math.PI * 2.0).ry(Math.PI / 2.0).at(0.1295, 0.1145, 0.0).ry(turn).at(x, y, z), silver);
    C.add(SAL_MATTE, tubeFull([[-0.05, 0.096, 0.0], [-0.082, 0.108, 0.0], [-0.108, 0.09, 0.0], [-0.106, 0.06, 0.0], [-0.087, 0.042, 0.0], [-0.06, 0.036, 0.0]], 0.0078, 10, 40, false).ry(turn).at(x, y, z), SAL_paint([0.014, 0.007, 0.004], 0.2, 0.06));
}

function SAL_flowers(C: SAL_Ctx, x: number, z: number, y: number): void {
    C.add(SAL_METAL, SAL_lathe([[0.0, 0.0], [0.03, 0.0], [0.032, 0.008], [0.013, 0.02], [0.014, 0.04], [0.03, 0.072], [0.021, 0.115], [0.03, 0.13]], 24, 0.7).at(x, y, z), SAL_FIN.silver);
    const tones: number[][] = [[0.55, 0.035, 0.03], [0.86, 0.72, 0.42], [0.62, 0.06, 0.05], [0.9, 0.83, 0.62], [0.5, 0.02, 0.05]];
    for (let i = 0; i < 5; i++) {
        const a = i * 1.35 + C.rnd();
        const r = 0.018 + C.rnd() * 0.035;
        const tx = x + Math.cos(a) * r;
        const ty = y + 0.185 + C.rnd() * 0.05 - r * 0.4;
        const tz = z + Math.sin(a) * r;
        C.add(SAL_MATTE, tubeFull([[x, y + 0.09, z], [(x + tx) / 2.0, y + 0.16, (z + tz) / 2.0], [tx, ty, tz]], 0.0022, 4, 8, false), SAL_paint([0.03, 0.08, 0.012], 0.6, 0.04));
        const t0 = tones[i][0], t1 = tones[i][1], t2 = tones[i][2];
        C.add(SAL_MATTE, sphere(0.014, 6, 4).at(tx, ty, tz), SAL_paint([t0 * 0.7, t1 * 0.7, t2 * 0.7], 0.7, 0.04));
        for (let k = 0; k < 7; k++) {
            const b = (k / 7.0) * Math.PI * 2.0 + i;
            C.add(SAL_MATTE, sphere(0.0135, 6, 4).scale(1.0, 0.38, 0.72).rz(0.5).ry(-b).at(tx + Math.cos(b) * 0.014, ty + 0.004, tz + Math.sin(b) * 0.014), SAL_paint([t0, t1, t2], 0.7, 0.04));
        }
    }
    for (let k = 0; k < 7; k++) {
        const b = k * 0.9;
        const px = x + Math.cos(b) * 0.04;
        const py = y + 0.138 + C.rnd() * 0.015;
        C.add(SAL_MATTE, sphere(0.026, 6, 4).scale(1.0, 0.12, 0.42).rz(0.35).ry(-b).at(px, py, z + Math.sin(b) * 0.04), SAL_paint([0.025, 0.1, 0.014], 0.5, 0.04));
    }
}

function SAL_tableLamp(C: SAL_Ctx, s: number, zk: number, y: number): void {
    const brass = SAL_FIN.brass;
    const x = s * SAL_LAMP_X;
    C.add(SAL_METAL, SAL_lathe([[0.0, 0.0], [0.074, 0.0], [0.078, 0.009], [0.064, 0.016], [0.05, 0.019], [0.022, 0.03], [0.012, 0.05], [0.014, 0.068], [0.028, 0.098], [0.026, 0.12], [0.011, 0.14], [0.008, 0.19], [0.012, 0.21], [0.007, 0.22], [0.007, 0.268]], 28, 0.7).at(x, y, zk), brass);
    const shade: number[] = [1.0, 0.52, 0.19];
    // pleated silk
    const part = SAL_lathe([[0.112, 0.245], [0.103, 0.272], [0.082, 0.318], [0.064, 0.357], [0.052, 0.385]], 80, 0.7);
    part.warp((px: number, py: number, pz: number): number[] => { const a = Math.atan2(px, pz); const k = 1.0 + 0.035 * Math.abs(Math.sin(a * 16.0)); return [px * k, py, pz * k]; }, true);
    const st = SAL_style([], [1.45, 1.0])
        .withFn(SAL_CH_COLOR, (px: number, py: number, pz: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => {
            const k = 1.3 - 3.9 * Math.max(0.0, py - y - 0.245);
            return [shade[0] * k, shade[1] * k * (0.9 + 0.1 * k), shade[2] * k * (0.8 + 0.2 * k)];
        })
        .withFn(SAL_CH_UV, SAL_uvPass);
    C.add(SAL_SHADE, part.at(x, y, zk), st);
    C.add(SAL_METAL, torus(0.115, 0.0042, 5, 40, Math.PI * 2.0).rx(Math.PI / 2.0).at(x, y + 0.245, zk), brass);
    C.add(SAL_METAL, torus(0.054, 0.0042, 5, 40, Math.PI * 2.0).rx(Math.PI / 2.0).at(x, y + 0.385, zk), brass);
    for (let k = 0; k < 40; k++) {
        const a = (k / 40.0) * Math.PI * 2.0;
        C.add(SAL_MATTE, SAL_cyl(0.0021, 0.028, 3, AX_Y).at(x + Math.sin(a) * 0.115, y + 0.229, zk + Math.cos(a) * 0.115), SAL_paint([0.7, 0.45, 0.12], 0.3, 0.2));
        if (k % 2 === 0) C.add(SAL_METAL, sphere(0.0042, 4, 3).at(x + Math.sin(a) * 0.115, y + 0.213, zk + Math.cos(a) * 0.115), brass);
    }
    C.add(SAL_SHADE, sphere(0.026, 12, 10).at(x, y + 0.292, zk), SAL_glow([1.0, 0.82, 0.55], 9.0, 0.0));
    C.add(SAL_METAL, SAL_lathe([[0.006, 0.385], [0.012, 0.398], [0.004, 0.41], [0.009, 0.42], [0.0, 0.432]], 14, 0.7).at(x, y, zk), brass);
}

/** The flat top of a table, rounded at its aisle corners. */
function SAL_tableTopPoint(s: number, zk: number, u: number, v: number, y: number): number[] {
    const x = SAL_TOP_X0 + (SAL_TOP_X1 - SAL_TOP_X0) * u;
    const inCorner = Math.max(0.0, SAL_TOP_X0 + 0.1 - x) / 0.1;
    const halfZ = 0.19 + 0.1 * Math.sqrt(Math.max(0.0, 1.0 - inCorner * inCorner));
    return [s * x, y, zk - halfZ + 2.0 * halfZ * v];
}

function SAL_table(C: SAL_Ctx, bayIndex: int, zk: number, s: number): void {
    const brass = SAL_FIN.brass, linen = SAL_FIN.linen;
    const laid = bayIndex >= 1 && bayIndex <= 5 && !(s < 0.0 && bayIndex === 2);
    const y = SAL_TABLE_TOP;
    // top: polished veneer inside a brass edge
    const outline = SAL_topOutline(s);
    const u0 = C.inlay[SAL_INLAY_TABLE][0], v0 = C.inlay[SAL_INLAY_TABLE][1], u1 = C.inlay[SAL_INLAY_TABLE][2], v1 = C.inlay[SAL_INLAY_TABLE][3];
    const topFace = surface((u: number, v: number): number[] => SAL_tableTopPoint(s, zk, u, v, y - 0.0005), 26, 16, (x: number, yy: number, z: number): number[] => [0.0, 1.0, 0.0]);
    C.add(SAL_INLAY, topFace, new Style().withFn(SAL_CH_UV, (px: number, py: number, pz: number, nx: number, ny: number, nz: number, u: number, v: number): number[] =>
        [u0 + (u1 - u0) * ((pz - zk) / 0.62 + 0.5), v0 + (v1 - v0) * ((Math.abs(px) - SAL_TOP_X0) / (SAL_TOP_X1 - SAL_TOP_X0))]));
    const rim = (h: number): number[][] => {
        const o: number[][] = [];
        for (let k = 0; k < outline.length; k++) o.push([outline[k][0], h, zk + outline[k][1]]);
        return o;
    };
    C.add(SAL_WOOD, strip(rim(y - 0.001), rim(y - 0.036), (px: number, py: number, pz: number): number[] => [px - s * 0.9, 0.0, pz - zk]), SAL_mahogany(1.1, false));
    C.add(SAL_WOOD, polygon(outline, [], (x: number, z: number): number[] => [x, y - 0.036, zk + z], [0.0, -1.0, 0.0]), SAL_mahogany(0.7, false));
    if (!laid) C.add(SAL_METAL, tubeFull(rim(y - 0.008), 0.0055, 6, 72, true), brass);
    // turned pedestal and a wall cleat
    C.add(SAL_WOOD, SAL_lathe([[0.0, 0.0], [0.15, 0.0], [0.145, 0.022], [0.08, 0.036], [0.038, 0.07], [0.03, 0.26], [0.058, 0.31], [0.062, 0.34], [0.03, 0.39], [0.027, 0.62], [0.044, 0.65], [0.085, 0.684]], 24, 0.7).at(s * 0.9, SAL_FLOOR, zk), SAL_mahogany(0.75, true));
    C.add(SAL_METAL, torus(0.063, 0.0045, 5, 28, Math.PI * 2.0).rx(Math.PI / 2.0).at(s * 0.9, SAL_FLOOR + 0.325, zk), brass);
    C.add(SAL_WOOD, slab(s * 1.24, s * SAL_WALL, y - 0.1, y - 0.036, zk - 0.18, zk + 0.18, 0.012, 1), SAL_mahogany(0.8, false));

    let deck = y;
    if (laid) {
        deck = y + 0.006;
        const dk = deck;
        // what stands on this table: [x, z, radius, darkness] of each foot, for its contact shadow
        const pot = bayIndex % 2 === 1;
        const feet: number[][] = [
            [SAL_LAMP_X + 0.005, 0.0, 0.076, 0.62], pot ? [1.045, 0.172, 0.052, 0.68] : [1.07, 0.16, 0.034, 0.6],
            [0.748, 0.152, 0.1, 0.46], [0.748, -0.152, 0.1, 0.46], [0.548, -0.006, 0.064, 0.44], [0.556, -0.212, 0.064, 0.44],
            [0.945, -0.012, 0.032, 0.46], [0.935, -0.222, 0.032, 0.46], [1.085, -0.15, 0.04, 0.52],
        ];
        const lc = SAL_copy(linen.color());
        const damask = (px: number, py: number, pz: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => {
            let sh = 0.0;
            for (let q = 0; q < feet.length; q++) {
                const fx = feet[q][0], fz = feet[q][1], r = feet[q][2], k = feet[q][3];
                const ddx = Math.abs(px) - fx, ddz = pz - zk - fz;
                const d = Math.sqrt(ddx * ddx + ddz * ddz);
                const t = Math.max(0.0, Math.min(1.0, (d - r * 0.82) / (r * 0.18 + 0.026)));
                sh = Math.max(sh, k * (1.0 - t * t * (3.0 - 2.0 * t)));
            }
            return [lc[0] * (1.0 - sh), lc[1] * (1.0 - sh), lc[2] * (1.0 - sh)];
        };
        // The skirt: a rounded edge, then folds that open toward a softly waved hem. The table outline is
        // walked by arc length so the folds keep one size along the straight sides and round the corners.
        const walk: number[] = [0.0];
        for (let i = 1; i <= outline.length; i++) {
            const a = outline[i - 1], b = outline[i % outline.length];
            const ex = b[0] - a[0], ez = b[1] - a[1];
            walk.push(walk[i - 1] + Math.sqrt(ex * ex + ez * ez));
        }
        const round = walk[walk.length - 1];
        const EDGE = 0.017;
        const bi: number = bayIndex;
        const cloth = (u: number, v: number): number[] => {
            const l = u * round;
            let i = 1;
            while (i < outline.length && walk[i] < l) i++;
            const a = outline[i - 1], b = outline[i % outline.length];
            let span = walk[i] - walk[i - 1];
            if (span === 0.0) span = 1.0;
            const t = (l - walk[i - 1]) / span;
            const ex = Math.abs(a[0] + (b[0] - a[0]) * t), ez = a[1] + (b[1] - a[1]) * t;
            // outward direction, blended so it turns smoothly round every corner
            const nx = (ex - 0.9) / 0.44, nz = ez / 0.3;
            const gx = geoSign(nx) * Math.pow(Math.abs(nx), 5.0), gz = geoSign(nz) * Math.pow(Math.abs(nz), 5.0);
            let gl = Math.sqrt(gx * gx + gz * gz);
            if (gl === 0.0) gl = 1.0;
            const wallSide = Math.max(0.0, Math.min(1.0, (ex - (SAL_TOP_X1 - 0.07)) / 0.055));
            const c1 = (ex - 0.5) / 0.1, c2 = (Math.abs(ez) - 0.24) / 0.09;
            const corner = Math.exp(-(c1 * c1) - (c2 * c2));
            const wave = Math.sin((l / 0.118) * Math.PI * 2.0 + 1.3 + Math.sin(l * 9.5) * 0.9) * 0.72 + Math.sin((l / 0.067) * Math.PI * 2.0 + bi) * 0.28;
            let out = 0.0, drop = 0.0;
            if (v < 0.24) {
                const q = (v / 0.24) * (Math.PI / 2.0);
                out = EDGE * Math.sin(q);
                drop = EDGE * (1.0 - Math.cos(q));
            } else {
                const h = (v - 0.24) / 0.76;
                out = EDGE + h * 0.01 + wave * 0.0135 * Math.pow(h, 0.8) * (1.0 + corner * 1.1);
                drop = EDGE + h * (0.138 + 0.014 * Math.sin(l * 11.0 + bi * 1.7) + wave * 0.006 + corner * 0.022);
            }
            out *= 1.0 - wallSide;
            return [s * Math.min(SAL_TOP_X1, ex + (gx / gl) * out), dk - drop, zk + ez + (gz / gl) * out];
        };
        C.add(SAL_MATTE, surface(cloth, 176, 8, (px: number, py: number, pz: number): number[] => [px - s * 0.9, 0.12, pz - zk]), linen);
        const flat = surface((u: number, v: number): number[] => {
            const q = SAL_tableTopPoint(s, zk, u, v, 0.0);
            const x = SAL_TOP_X0 + (SAL_TOP_X1 - SAL_TOP_X0) * u;
            return [q[0], dk + 0.00035 * Math.sin(x * 70.0) * Math.sin(v * 25.0), q[2]];
        }, 42, 32, (x: number, yy: number, z: number): number[] => [0.0, 1.0, 0.0]);
        C.add(SAL_MATTE, flat, new Style().withFn(SAL_CH_COLOR, damask).with(SAL_CH_SR, linen.vals[SAL_CH_SR]));

        const hero = s > 0.0 ? bayIndex >= 2 && bayIndex <= 4 : true;
        // two places face to face, nothing touching anything else
        for (let q = 0; q < 2; q++) {
            const e = q === 0 ? 1.0 : -1.0;
            SAL_porcelainPlate(C, s * 0.748, zk + e * 0.152, deck, 0.098);
            SAL_napkin(C, s * 0.748, zk + e * 0.152, deck + 0.003, e * s * 0.2);
            SAL_cutlery(C, s * 0.748, zk + e * 0.152, deck + 0.0012);
        }
        if (hero) {
            SAL_wineGlass(C, s * 0.945, zk - 0.012, deck, s > 0.0);
            SAL_wineGlass(C, s * 0.935, zk - 0.222, deck, bayIndex % 2 === 0);
        }
        SAL_cupAndSaucer(C, s * 0.548, zk - 0.006, deck, s > 0.0 ? 2.2 : 0.9);
        SAL_cupAndSaucer(C, s * 0.556, zk - 0.212, deck, s > 0.0 ? 3.5 : -0.4);
        if (pot) SAL_teapot(C, s * 1.045, zk + 0.172, deck, Math.PI / 2.0);
        else SAL_flowers(C, s * 1.07, zk + 0.16, deck);
        // the menu card in its brass stand, printed on both faces so neither side reads backwards
        const mx = s * 1.085, mz = zk - 0.15;
        for (let q = 0; q < 2; q++) {
            const face = q === 0 ? 1.0 : -1.0;
            const hx = 0.043 * face, hz = -0.018 * s * face, off = 0.0012 * face;
            SAL_artQuad(C, [[mx - hx, deck + 0.012, mz - hz + off], [mx + hx, deck + 0.012, mz + hz + off], [mx + hx, deck + 0.128, mz + hz + off], [mx - hx, deck + 0.128, mz - hz + off]], SAL_ART_MENU, 0.82, 0.7, 3, 3);
        }
        C.add(SAL_METAL, slab(mx - 0.046, mx + 0.046, deck, deck + 0.012, mz - 0.017, mz + 0.017, 0.003, 1), brass);
    } else {
        // a bare polished table: a book, a folded newspaper and a decanter tray
        C.add(SAL_MATTE, slab(s * 0.66, s * 0.82, y, y + 0.026, zk - 0.14, zk + 0.07, 0.004, 1), SAL_paint([0.025, 0.07, 0.035], 0.45, 0.04));
        C.add(SAL_MATTE, slabS(s * 0.667, s * 0.826, y + 0.004, y + 0.022, zk - 0.133, zk + 0.063), SAL_paint([0.74, 0.68, 0.52], 0.8, 0.04));
        C.add(SAL_METAL, SAL_lathe([[0.0, 0.0], [0.1, 0.0], [0.106, 0.009], [0.1, 0.0095], [0.095, 0.004], [0.0, 0.0035]], 36, 0.7).at(s * 0.94, y, zk + 0.07), SAL_FIN.silver);
        C.add(SAL_CRYSTAL, SAL_lathe([[0.0, 0.006], [0.042, 0.006], [0.046, 0.02], [0.046, 0.1], [0.018, 0.135], [0.013, 0.165], [0.019, 0.172]], 24, 0.7).at(s * 0.95, y, zk + 0.09), SAL_color([1.0, 0.95, 0.88]));
        C.add(SAL_MATTE, SAL_lathe([[0.0, 0.008], [0.04, 0.008], [0.0435, 0.02], [0.0435, 0.07], [0.0, 0.07]], 20, 0.7).at(s * 0.95, y, zk + 0.09), SAL_paint([0.2, 0.055, 0.008], 0.08, 0.05));
        C.add(SAL_CRYSTAL, sphere(0.022, 12, 10).at(s * 0.95, y + 0.19, zk + 0.09), SAL_color([1.0, 0.97, 0.92]));
        SAL_wineGlass(C, s * 0.86, zk + 0.14, y + 0.004, false);
    }
    SAL_tableLamp(C, s, zk, deck);
}

// ---------------------------------------------------------------- curtains tied back at every window

function SAL_widthAt(y: number): number {
    if (y > SAL_TIE) { const t = Math.min(1.0, (y - SAL_TIE) / 0.62); return 0.062 + 0.17 * Math.pow(t, 1.6); }
    const t = Math.min(1.0, (SAL_TIE - y) / 0.3);
    return 0.062 + 0.082 * Math.pow(t, 0.8);
}
/** folds of uneven width that crowd together into the tie and open out again above and below it: [wave, depth] */
function SAL_foldAt(jitter: number, u: number, y: number): number[] {
    const away = Math.min(1.0, Math.abs(y - SAL_TIE) / 0.34);
    const lean = (y - SAL_TIE) * (y > SAL_TIE ? 2.2 : -3.1);
    const a = Math.sin(u * 19.5 + jitter + Math.sin(u * 7.0 + jitter) * 1.4 + lean);
    const b = Math.sin(u * 37.0 + jitter * 2.3 - lean * 1.6);
    return [geoSign(a) * Math.pow(Math.abs(a), 0.7) * 0.78 + b * 0.22, 0.011 + 0.017 * away];
}
function SAL_heightAt(v: number): number { return 3.035 - v * 0.995; }

function SAL_curtain(C: SAL_Ctx, s: number, zk: number, e: number): void {
    const jitter = C.rnd() * 6.3;
    const hang = surface((u: number, v: number): number[] => {
        const y = SAL_heightAt(v);
        const w = SAL_widthAt(y);
        const z = zk + e * (0.79 - u * w);
        const f = SAL_foldAt(jitter, u, y);
        // the cloth bellies out into the room just above the cord, which bites into it
        const g1 = (y - SAL_TIE - 0.085) / 0.075, g2 = (y - SAL_TIE) / 0.035;
        const belly = -0.024 * Math.exp(-(g1 * g1)) * Math.sin(u * Math.PI);
        const pinch = 0.02 * Math.exp(-(g2 * g2));
        return [s * (SAL_WALL - 0.062 + f[0] * f[1] * (1.0 - pinch * 22.0) + belly + pinch * 0.5), y, z];
    }, 44, 36, (x: number, y: number, z: number): number[] => [-s, 0.0, 0.0]);
    const ogStyle = SAL_FIN.oldGold;
    const og = SAL_copy(ogStyle.color());
    C.add(SAL_DRAPE, hang, new Style().withFn(SAL_CH_COLOR, (px: number, py: number, pz: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => {
        const f = SAL_foldAt(jitter, u, SAL_heightAt(v));
        const g = (SAL_heightAt(v) - SAL_TIE) / 0.05;
        const k = 0.5 + 0.62 * (0.5 - 0.5 * f[0]) - 0.18 * Math.exp(-(g * g));
        return [og[0] * k, og[1] * k, og[2] * k];
    }));
    // a twisted two-ply cord from a rosette on the wall, round the gathered cloth and back to it
    const tz = zk + e * 0.757;
    const cord: number[][] = [[SAL_WALL - 0.012, 2.43, tz - e * 0.058], [SAL_WALL - 0.062, 2.395, tz - e * 0.053], [SAL_WALL - 0.095, 2.357, tz - e * 0.028],
        [SAL_WALL - 0.108, 2.345, tz + e * 0.006], [SAL_WALL - 0.092, 2.356, tz + e * 0.038], [SAL_WALL - 0.05, 2.388, tz + e * 0.052], [SAL_WALL - 0.012, 2.418, tz + e * 0.05]];
    const pts: number[][] = [];
    for (let k = 0; k < cord.length; k++) pts.push([s * cord[k][0], cord[k][1], cord[k][2]]);
    const path = new CatmullRomCurve3(pts, false);
    const frames = path.computeFrenetFrames(52, false);
    for (let p = 0; p < 2; p++) {
        const turn = p === 0 ? 0.0 : Math.PI;
        const tone = p === 0 ? SAL_color([0.2, 0.006, 0.016]) : SAL_color([0.31, 0.12, 0.018]);
        const ply: number[][] = [];
        for (let k = 0; k <= 52; k++) {
            const q = path.getPointAt(k / 52.0), a = (k / 52.0) * Math.PI * 13.0 + turn;
            const c = Math.cos(a) * 0.0052, d = Math.sin(a) * 0.0052;
            const N = frames.normals[k], B = frames.binormals[k];
            ply.push([q[0] + N[0] * c + B[0] * d, q[1] + N[1] * c + B[1] * d, q[2] + N[2] * c + B[2] * d]);
        }
        C.add(SAL_VELVET, tubeFull(ply, 0.0058, 4, 56, false), tone);
    }
    const rosettes: number[][] = [[2.43, tz - e * 0.058], [2.418, tz + e * 0.05]];
    for (let q = 0; q < 2; q++) {
        const y = rosettes[q][0], z = rosettes[q][1];
        C.add(SAL_METAL, SAL_lathe([[0.026, 0.0], [0.023, 0.007], [0.014, 0.009], [0.012, 0.015], [0.0, 0.019]], 18, 0.7).axis(AX_X).ry(s > 0.0 ? Math.PI : 0.0).at(s * (SAL_WALL - 0.004), y, z), SAL_FIN.brass);
        C.add(SAL_METAL, sphere(0.0085, 8, 6).at(s * (SAL_WALL - 0.024), y, z), SAL_FIN.gilt);
    }
    // the tassel hangs from the cord: a turned head, a gilt collar and a full skirt of fine strands
    {
        const hx = s * (SAL_WALL - 0.121), hy = 2.318, hz = tz + e * 0.006;
        C.add(SAL_VELVET, rodBetween([s * (SAL_WALL - 0.108), 2.343, hz], [hx, hy, hz], 0.0036, 6), SAL_FIN.braid);
        C.add(SAL_VELVET, SAL_lathe([[0.0, -0.036], [0.0125, -0.033], [0.0095, -0.027], [0.0085, -0.02], [0.0165, -0.009], [0.014, 0.001], [0.006, 0.006], [0.0, 0.007]], 18, 1.1).at(hx, hy, hz), SAL_color([0.22, 0.007, 0.018]));
        C.add(SAL_METAL, torus(0.0105, 0.0026, 5, 18, Math.PI * 2.0).rx(Math.PI / 2.0).at(hx, hy - 0.025, hz), SAL_FIN.gilt);
        C.add(SAL_VELVET, SAL_lathe([[0.019, -0.098], [0.0135, -0.062], [0.01, -0.036], [0.0, -0.034]], 14, 0.7).at(hx, hy, hz), SAL_color([0.07, 0.002, 0.007]));
        for (let k = 0; k < 33; k++) {
            const a = (k / 33.0) * Math.PI * 2.0 * 3.0 + C.rnd() * 0.3;
            const ring = 0.74 + 0.13 * Math.floor(k / 11.0);
            const r0 = 0.0105 * ring, r1 = (0.02 + C.rnd() * 0.007) * ring;
            const tone = 0.7 + C.rnd() * 0.65;
            const yEnd = hy - 0.103 - C.rnd() * 0.013;
            C.add(SAL_VELVET, rodBetween([hx + Math.cos(a) * r0, hy - 0.036, hz + Math.sin(a) * r0], [hx + Math.cos(a) * r1, yEnd, hz + Math.sin(a) * r1], 0.0014, 3), SAL_color([0.27 * tone, 0.01 * tone, 0.021 * tone]));
        }
    }
}

function SAL_pelmet(C: SAL_Ctx, s: number, zk: number): void {
    // swagged pelmet on a brass rail
    const val = surface((u: number, v: number): number[] => {
        const z = zk - 0.81 + 1.62 * u;
        const swag = Math.abs(Math.sin(u * Math.PI * 3.0));
        const lower = 2.985 - 0.062 * swag;
        const y = 3.062 - v * (3.062 - lower);
        return [s * (SAL_WALL - 0.088 - Math.sin(v * Math.PI * 2.5) * 0.009 * swag - Math.sin(u * 90.0) * 0.004), y, z];
    }, 54, 5, (x: number, y: number, z: number): number[] => [-s, 0.0, 0.0]);
    C.add(SAL_DRAPE, val, SAL_FIN.crimson);
    const fringe: number[][] = [];
    for (let i = 0; i <= 90; i++) { const u = i / 90.0; fringe.push([s * (SAL_WALL - 0.09), 2.985 - 0.062 * Math.abs(Math.sin(u * Math.PI * 3.0)), zk - 0.81 + 1.62 * u]); }
    C.add(SAL_VELVET, tubeFull(fringe, 0.008, 4, 72, false), SAL_FIN.braid);
    C.add(SAL_METAL, SAL_cyl(0.012, 1.7, 8, AX_Z).at(s * (SAL_WALL - 0.072), 3.07, zk), SAL_FIN.brass);
    for (let q = 0; q < 2; q++) {
        const dz = q === 0 ? -0.86 : 0.86;
        C.add(SAL_METAL, sphere(0.026, 10, 8).at(s * (SAL_WALL - 0.072), 3.07, zk + dz), SAL_FIN.brass);
    }
}

// ---------------------------------------------------------------- the bake

/** span(a, b) of bakeBoxes: [a, b] on the +x side, mirrored on the -x side. */
function SAL_span(s: number, a: number, b: number): number[] {
    return s > 0.0 ? [a, b] : [-b, -a];
}
/** seg(x0, x1, y0, y1, z0, z1) of bakeBoxes: a box about a seat facing dir. */
function SAL_bakeSeg(boxes: number[][], s: number, c: number, dir: number, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void {
    const ab = SAL_span(s, x0, x1);
    boxes.push([ab[0], y0, c + Math.min(z0 * dir, z1 * dir), ab[1], y1, c + Math.max(z0 * dir, z1 * dir)]);
}

function SAL_bakeBoxes(): number[][] {
    const boxes: number[][] = [];
    for (let si = 0; si < 2; si++) {
        const s = si === 0 ? 1.0 : -1.0;
        for (let b = 0; b < COACH_WINDOW_CENTRES.length; b++) {
            const zk = COACH_WINDOW_CENTRES[b];
            for (let di = 0; di < 2; di++) {
                const dir = di === 0 ? 1.0 : -1.0;
                const c = zk - dir * SAL_SEAT_Z;
                SAL_bakeSeg(boxes, s, c, dir, SAL_SEAT_X - 0.315, SAL_SEAT_X + 0.315, SAL_FLOOR + 0.11, SAL_FLOOR + 0.43, -0.25, 0.265);
                SAL_bakeSeg(boxes, s, c, dir, SAL_SEAT_X - 0.255, SAL_SEAT_X + 0.255, SAL_FLOOR + 0.43, SAL_FLOOR + 1.07, -0.262, -0.215);
                SAL_bakeSeg(boxes, s, c, dir, SAL_SEAT_X - 0.34, SAL_SEAT_X - 0.285, SAL_FLOOR + 0.42, SAL_FLOOR + 0.64, -0.24, 0.23);
                SAL_bakeSeg(boxes, s, c, dir, SAL_SEAT_X + 0.285, SAL_SEAT_X + 0.34, SAL_FLOOR + 0.42, SAL_FLOOR + 0.64, -0.24, 0.23);
            }
            const ab = SAL_span(s, SAL_TOP_X0 + 0.04, SAL_TOP_X1 - 0.01);
            boxes.push([ab[0], SAL_TABLE_TOP - 0.03, zk - 0.26, ab[1], SAL_TABLE_TOP - 0.012, zk + 0.26]);
            const cd = SAL_span(s, 0.86, 0.94);
            boxes.push([cd[0], SAL_FLOOR, zk - 0.04, cd[1], SAL_TABLE_TOP - 0.05, zk + 0.04]);
        }
        const ab = SAL_span(s, 1.05, 1.3);
        boxes.push([ab[0], 3.095, -7.45, ab[1], 3.108, 7.45]);
    }
    return boxes;
}

function SAL_bakeLamps(): BAKE_Lamp[] {
    const lamps: BAKE_Lamp[] = [];
    for (let si = 0; si < 2; si++) {
        const s = si === 0 ? 1.0 : -1.0;
        for (let b = 0; b < COACH_WINDOW_CENTRES.length; b++) lamps.push(BAKE_lamp(s * SAL_LAMP_X, SAL_TABLE_TOP + 0.31, COACH_WINDOW_CENTRES[b], 0.62, 0.05, 2.2, 0.15, true, false));
        for (let q = 0; q < SAL_PILLARS.length; q++) lamps.push(BAKE_lamp(s * 1.2, 3.0, SAL_PILLARS[q], 0.24, 0.07, 1.5, 0.12, false, false));
    }
    for (let q = 0; q < SAL_PILLARS.length; q++) lamps.push(BAKE_lamp(0.0, 3.66, SAL_PILLARS[q], 1.05, 0.25, 2.8, 0.18, false, true));
    return lamps;
}

// ---------------------------------------------------------------- output

/** One saloon mesh: flat float32-rounded vertex arrays (Bucket.build of geo.js) with the bake filled in. */
@final
export class SAL_Mesh {
    /** "wood", "inlay", ... (saloon.js names it `saloon-${name}`) */
    name: string = "";
    /** materials.saloon[material]: drape is drawn with the velvet material */
    material: string = "";
    pos: number[] = [];
    nor: number[] = [];
    color: number[] = [];
    bake: number[] = [];
    uv: number[] = [];
    sr: number[] = [];
    idx: number[] = [];
    /** baked from both faces (double-sided sheets) */
    two: boolean = false;
    /** not baked: bake stays [1, 0, 0, 0] */
    raw: boolean = false;
    receive: boolean = true;
    order: int = -4;

    count(): int { return this.pos.length / 3; }
    triangles(): int { return this.idx.length / 3; }
}

function SAL_f32(a: number[]): number[] {
    const out: number[] = [];
    for (let k = 0; k < a.length; k++) out.push(Math.fround(a[k]));
    return out;
}

@final
export class SAL_Saloon {
    meshes: SAL_Mesh[] = [];
    /** cells in the bake cache */
    bakeCells: int = 0;
    /** cache keys outside the packed range (0 unless the geometry leaves the saloon) */
    bakeKeyOverflow: int = 0;
}

/** buildSaloon: the ten saloon buckets in saloon.js's order, baked as it does. */
export function SAL_buildSaloon(): SAL_Saloon {
    const C = new SAL_Ctx();
    for (let k = 0; k < SAL_NAMES.length; k++) C.bk.push(SAL_bucket());

    // ---------------------------------------------------------------- floor
    C.add(SAL_CARPET, surface((u: number, v: number): number[] => [-SAL_WALL + 2.0 * SAL_WALL * u, SAL_FLOOR + 0.001, -SAL_ENDZ + 2.0 * SAL_ENDZ * v], 34, 190,
        (x: number, y: number, z: number): number[] => [0.0, 1.0, 0.0]), new Style());

    // ---------------------------------------------------------------- side walls
    SAL_sideWall(C, 1.0);
    SAL_sideWall(C, -1.0);

    // ---------------------------------------------------------------- luggage on the racks, ceiling, end partitions
    SAL_luggage(C);
    SAL_ceiling(C);
    SAL_endPartition(C, 1.0);
    SAL_endPartition(C, -1.0);

    // ---------------------------------------------------------------- the armchairs
    SAL_placeChairs(C, SAL_buildChair(C));

    // ---------------------------------------------------------------- tables, lamps and place settings
    for (let b = 0; b < COACH_WINDOW_CENTRES.length; b++) {
        SAL_table(C, b, COACH_WINDOW_CENTRES[b], 1.0);
        SAL_table(C, b, COACH_WINDOW_CENTRES[b], -1.0);
    }

    // ---------------------------------------------------------------- curtains
    for (let si = 0; si < 2; si++) {
        const s = si === 0 ? 1.0 : -1.0;
        for (let b = 0; b < COACH_WINDOW_CENTRES.length; b++) {
            const zk = COACH_WINDOW_CENTRES[b];
            SAL_curtain(C, s, zk, 1.0);
            SAL_curtain(C, s, zk, -1.0);
            SAL_pelmet(C, s, zk);
        }
    }

    // framed views of the line beside the end doors' vestibule windows
    for (let si = 0; si < 2; si++) {
        const s = si === 0 ? 1.0 : -1.0;
        for (let ei = 0; ei < 2; ei++) {
            const e = ei === 0 ? 1.0 : -1.0;
            const zc = e * 7.33;
            SAL_artQuad(C, SAL_onWall(s, 0.016, zc, 2.45, 0.3, 0.214), s * e > 0.0 ? SAL_ART_PAINTING_A : SAL_ART_PAINTING_B, 0.9, 0.18, 6, 6);
            SAL_wallFrame(C, s, zc, 2.45, 0.31, 0.224, 0.008, [[0.04, 0.0], [0.032, 0.022], [0.01, 0.018], [-0.006, 0.006]], SAL_FIN.brass, SAL_METAL, 2);
        }
    }

    // ---------------------------------------------------------------- bake the light
    const baker = BAKE_createBaker(SAL_bakeBoxes(), SAL_bakeLamps());
    const result = new SAL_Saloon();
    for (let k = 0; k < SAL_NAMES.length; k++) {
        const b = C.bk[k];
        const m = new SAL_Mesh();
        m.name = SAL_NAMES[k];
        m.material = k === SAL_DRAPE ? "velvet" : SAL_NAMES[k];
        m.two = k === SAL_MATTE || k === SAL_ART;
        m.raw = k === SAL_SHADE || k === SAL_CRYSTAL;
        m.receive = k !== SAL_CRYSTAL;
        m.order = k === SAL_CRYSTAL ? 3 : -4;
        m.pos = SAL_f32(b.pos);
        m.nor = SAL_f32(b.nor);
        m.color = SAL_f32(b.data(SAL_CH_COLOR));
        m.bake = SAL_f32(b.data(SAL_CH_BAKE));
        m.uv = SAL_f32(b.data(SAL_CH_UV));
        m.sr = SAL_f32(b.data(SAL_CH_SR));
        m.idx = SAL_copy(b.idx);
        if (!m.raw) {
            BAKE_bakeGeometry(baker, m.pos, m.nor, m.bake, m.two);
            for (let q = 0; q < m.bake.length; q++) m.bake[q] = Math.fround(m.bake[q]);
        }
        result.meshes.push(m);
    }
    result.bakeCells = baker.cells;
    result.bakeKeyOverflow = baker.keyOverflow;
    return result;
}
