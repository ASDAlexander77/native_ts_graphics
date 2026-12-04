// The Golden Line's six-wheeled tender: a port of golden-line's src/train/tender.js and coalLump from
// src/train/cab.js (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit
// (StarKnightt)), with three.js r187's IcosahedronGeometry / PolyhedronGeometry (detail 0; MIT License,
// Copyright (c) 2010-2025 three.js authors) ported alongside for the coal lumps.
//
// Outside frames with leaf springs, flared lined tank, crest, heaped coal.
// Local frame as consist.js: origin on the rail head at mid length, +z toward the engine.

import {
    Part, Bucket, Style, PAINT, CH_SURF, CH_UV, CH_COLOR, AX_X, AX_Y, AX_Z,
    slab, box, cyl, lathe, toAxis, tube, tubeFull, torus, sphere, rodBetween, surface, polygon,
    extrudeSide, extrudeSideFull, extrude, ellipsePts, lined, coordZY, coordXY, paintBucket, lampBucket, fromRaw, VFn,
} from "./golden_line_traingeo";
import { RawGeometry } from "./golden_line_extrude";
import { spokedWheel, axle, TENDER_WHEEL_RADIUS, decalRect, DECAL_CREST } from "./golden_line_wheels";

// ---------------------------------------------------------------- mulberry32 (src/core/rng.js)

function TND_ushr(x: int, n: int): int {
    return (x >> n) & ((1 << (32 - n)) - 1);
}

const TND_MULBERRY: int = 1831565813;   // 0x6d2b79f5

/** mulberry32(seed) as a stream: next() is the JS closure call. */
@final
export class TND_Rng {
    s: int = 0;
    next(): number {
        this.s = this.s + TND_MULBERRY;
        let t: int = this.s;
        t = Math.imul(t ^ TND_ushr(t, 15), t | 1);
        t = t ^ (t + Math.imul(t ^ TND_ushr(t, 7), t | 61));
        const d: number = t ^ TND_ushr(t, 14);
        return (d < 0.0 ? d + 4294967296.0 : d) / 4294967296.0;
    }
}
export function TND_mulberry32(seed: int): TND_Rng {
    const r = new TND_Rng();
    r.s = seed;
    return r;
}

export const TENDER_AXLES: number[] = [2.25, 0.0, -2.25];

function TND_along(profile: number[][], seg: int): Part {
    return lathe(profile, seg, 0.6).axis(AX_Z);
}

/** Cab firelight falls on the front of the tender. The engine's fire sits 6.26 m ahead of the tender's middle. */
function TND_glowFront(recipe: Style, k: number): Style {
    const sf = recipe.surf();
    const rough = sf[0], metal = sf[1], clear = sf[3];
    return recipe.withFn(CH_SURF, (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => {
        const dx = -x, dy = 2.3 - y, dz = 5.4 - z;
        const d2 = dx * dx + dy * dy + dz * dz;
        let dl = Math.sqrt(d2);
        if (dl === 0.0) dl = 1.0;
        const facing = Math.max(0.0, (nx * dx + ny * dy + nz * dz) / dl);
        return [rough, metal, Math.min(1.1, (k * facing) / (0.6 + d2)), clear];
    });
}

// ---------------------------------------------------------------- three's IcosahedronGeometry(1, 0)

function TND_lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}
function TND_azimuth(x: number, y: number, z: number): number {
    return Math.atan2(z, -x);
}
function TND_inclination(x: number, y: number, z: number): number {
    return Math.atan2(-y, Math.sqrt(x * x + z * z));
}

/** PolyhedronGeometry(vertices, indices, 1, 0) with the icosahedron's tables: flat normals, sphere uvs. */
function TND_icosahedron(): RawGeometry {
    const t = (1.0 + Math.sqrt(5.0)) / 2.0;
    const vertices: number[] = [
        -1.0, t, 0.0, 1.0, t, 0.0, -1.0, -t, 0.0, 1.0, -t, 0.0,
        0.0, -1.0, t, 0.0, 1.0, t, 0.0, -1.0, -t, 0.0, 1.0, -t,
        t, 0.0, -1.0, t, 0.0, 1.0, -t, 0.0, -1.0, -t, 0.0, 1.0,
    ];
    const indices: int[] = [
        0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
        1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
        3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
        4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
    ];
    const vb: number[] = [];
    // subdivide(0): one face per index triple, pushed as v[0][1], v[1][0], v[0][0]
    for (let i = 0; i < indices.length; i += 3) {
        const ia = indices[i] * 3, ib = indices[i + 1] * 3, ic = indices[i + 2] * 3;
        const a: number[] = [vertices[ia], vertices[ia + 1], vertices[ia + 2]];
        const b: number[] = [vertices[ib], vertices[ib + 1], vertices[ib + 2]];
        const c: number[] = [vertices[ic], vertices[ic + 1], vertices[ic + 2]];
        const aj0: number[] = [], bj0: number[] = [], v01: number[] = [], v10: number[] = [];
        for (let q = 0; q < 3; q++) {
            aj0.push(TND_lerp(a[q], c[q], 0.0));
            bj0.push(TND_lerp(b[q], c[q], 0.0));
        }
        for (let q = 0; q < 3; q++) {
            v01.push(TND_lerp(aj0[q], bj0[q], 1.0));
            v10.push(TND_lerp(a[q], c[q], 1.0));
        }
        for (let q = 0; q < 3; q++) vb.push(v01[q]);
        for (let q = 0; q < 3; q++) vb.push(v10[q]);
        for (let q = 0; q < 3; q++) vb.push(aj0[q]);
    }
    // applyRadius(1)
    for (let i = 0; i < vb.length; i += 3) {
        const x = vb[i], y = vb[i + 1], z = vb[i + 2];
        let l = Math.sqrt(x * x + y * y + z * z);
        if (l === 0.0) l = 1.0;
        const s = 1.0 / l;
        vb[i] = x * s * 1.0; vb[i + 1] = y * s * 1.0; vb[i + 2] = z * s * 1.0;
    }
    // generateUVs
    const uv: number[] = [];
    for (let i = 0; i < vb.length; i += 3) {
        const u = TND_azimuth(vb[i], vb[i + 1], vb[i + 2]) / 2.0 / Math.PI + 0.5;
        const v = TND_inclination(vb[i], vb[i + 1], vb[i + 2]) / Math.PI + 0.5;
        uv.push(u); uv.push(1.0 - v);
    }
    // correctUVs
    const third = 1.0 / 3.0;
    for (let i = 0, j = 0; i < vb.length; i += 9, j += 6) {
        const cx = (vb[i] + vb[i + 3] + vb[i + 6]) * third;
        const cy = (vb[i + 1] + vb[i + 4] + vb[i + 7]) * third;
        const cz = (vb[i + 2] + vb[i + 5] + vb[i + 8]) * third;
        const azi = TND_azimuth(cx, cy, cz);
        const ux: number[] = [uv[j], uv[j + 2], uv[j + 4]];
        for (let q = 0; q < 3; q++) {
            const stride = j + q * 2;
            if (azi < 0.0 && ux[q] === 1.0) uv[stride] = ux[q] - 1.0;
            if (vb[i + q * 3] === 0.0 && vb[i + q * 3 + 2] === 0.0) uv[stride] = azi / 2.0 / Math.PI + 0.5;
        }
    }
    // correctSeam
    for (let i = 0; i < uv.length; i += 6) {
        const x0 = uv[i], x1 = uv[i + 2], x2 = uv[i + 4];
        const mx = Math.max(x0, Math.max(x1, x2));
        const mn = Math.min(x0, Math.min(x1, x2));
        if (mx > 0.9 && mn < 0.1) {
            if (x0 < 0.2) uv[i] += 1.0;
            if (x1 < 0.2) uv[i + 2] += 1.0;
            if (x2 < 0.2) uv[i + 4] += 1.0;
        }
    }
    // computeVertexNormals (non-indexed) on the float32 positions, then normalizeNormals
    const g = new RawGeometry();
    for (let i = 0; i < vb.length; i++) g.p.push(Math.fround(vb[i]));
    for (let i = 0; i < uv.length; i++) g.t.push(uv[i]);
    const p = g.p;
    for (let i = 0; i < p.length; i += 9) {
        const cbx = p[i + 6] - p[i + 3], cby = p[i + 7] - p[i + 4], cbz = p[i + 8] - p[i + 5];
        const abx = p[i] - p[i + 3], aby = p[i + 1] - p[i + 4], abz = p[i + 2] - p[i + 5];
        const nx = Math.fround(cby * abz - cbz * aby);
        const ny = Math.fround(cbz * abx - cbx * abz);
        const nz = Math.fround(cbx * aby - cby * abx);
        let l = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (l === 0.0) l = 1.0;
        const s = 1.0 / l;
        for (let q = 0; q < 3; q++) {
            g.n.push(Math.fround(nx * s)); g.n.push(Math.fround(ny * s)); g.n.push(Math.fround(nz * s));
        }
    }
    return g;
}

/** Jitter lookup for coalLump: vertices keyed by their coordinates rounded to 0.01 (cab.js keys toFixed(2) strings). */
class TND_Jitter {
    keys: int[] = [];
    vals: number[] = [];
}

/** A rough lump of coal: a jittered, flat-faced icosahedron. */
export function coalLump(rand: TND_Rng, size: number, squash: number): Part {
    const g = fromRaw(TND_icosahedron());
    const jitter = new TND_Jitter();
    // g.warp(jitter) written out: a closure given to warp could not use the caller's rand under -mm=own.
    for (let v = 0; v < g.p.length; v += 3) {
        const x = g.p[v], y = g.p[v + 1], z = g.p[v + 2];
        const kx: int = Math.round(x * 100.0), ky: int = Math.round(y * 100.0), kz: int = Math.round(z * 100.0);
        const key: int = ((kx + 200) * 400 + (ky + 200)) * 400 + (kz + 200);
        let k = -1.0;
        for (let q = 0; q < jitter.keys.length; q++) {
            if (jitter.keys[q] === key) { k = jitter.vals[q]; break; }
        }
        if (k < 0.0) {
            k = 0.6 + rand.next() * 0.75;
            jitter.keys.push(key); jitter.vals.push(k);
        }
        g.p[v] = x * k; g.p[v + 1] = y * k * squash; g.p[v + 2] = z * k;
    }
    const f = g.faceted();
    f.scale(size, size, size * (0.75 + rand.next() * 0.55));
    f.rx(rand.next() * 6.3);
    f.ry(rand.next() * 6.3);
    return f;
}

// ---------------------------------------------------------------- buffers

function TND_putBuffer(bucket: Bucket, part: Part, st: Style, dir: number, x: number, y: number, z0: number): void {
    if (dir < 0.0) part.ry(Math.PI);
    part.at(x, y, z0);
    bucket.add(part, st);
}

/** Sprung buffer pointing along dir (+1 or -1) from the beam face at z0 to the head face at z1. */
export function buffer(bucket: Bucket, x: number, y: number, z0: number, z1: number, painted: Style): void {
    const dir = Math.sign(z1 - z0), len = Math.abs(z1 - z0);
    TND_putBuffer(bucket, box(0.34, 0.34, 0.035, 0.015, 1).at(0.0, 0.0, 0.018), painted, dir, x, y, z0);
    TND_putBuffer(bucket, TND_along([[0.13, 0.03], [0.104, 0.07], [0.095, len * 0.55], [0.11, len * 0.58], [0.11, len * 0.65], [0.07, len * 0.66]], 18), painted, dir, x, y, z0);
    TND_putBuffer(bucket, cyl(0.06, len * 0.3, 12, AX_Z).at(0.0, 0.0, len * 0.76), PAINT.iron, dir, x, y, z0);
    TND_putBuffer(bucket, TND_along([[0.06, len - 0.07], [0.215, len - 0.062], [0.222, len - 0.046], [0.216, len - 0.036]], 28), PAINT.buffer, dir, x, y, z0);
    TND_putBuffer(bucket, TND_along([[0.216, len - 0.036], [0.19, len - 0.018], [0.116, len - 0.012], [0.112, len - 0.013]], 28), PAINT.buffer, dir, x, y, z0);
    TND_putBuffer(bucket, TND_along([[0.112, len - 0.013], [0.096, len - 0.011], [0.0, len - 0.009]], 28), PAINT.bufferWorn, dir, x, y, z0);
}

// ---------------------------------------------------------------- the tender

export class TenderMeshes {
    body: Bucket = new Bucket();
    wheel: Bucket = new Bucket();
    /** Null when the tender carries no lamps (as now). */
    lamps: Bucket | null = null;
}

function TND_frontCut(y: number): number {
    return y > 2.35 ? 3.0 - 0.34 * Math.min(1.0, (y - 2.35) / 0.35) : 3.0;
}

function TND_coalTop(x: number, z: number): number {
    const fall = Math.max(0.0, Math.min(1.0, (z - 0.9) / 1.75));
    const base = 2.64 - 0.72 * fall * fall;
    const heap = 0.42 * Math.exp(-Math.pow(z + 0.35, 2.0) / 1.5) + 0.2 * Math.exp(-Math.pow(z - 1.0, 2.0) / 0.35);
    const across = Math.max(0.0, 1.0 - Math.pow(x / 1.3, 2.0));
    return base + heap * across + 0.06 * Math.sin(x * 4.1 + z * 2.3) * Math.sin(z * 3.7 - x * 1.9);
}

const TND_SIDE_PROFILE: number[][] = [[1.268, 1.43], [1.268, 1.9], [1.268, 2.4], [1.268, 2.6], [1.282, 2.7], [1.315, 2.79], [1.37, 2.855], [1.4, 2.872]];

/** One skin of a tank side: the outer face (hint 1) or the inner one (hint -1), `off` inboard. */
function TND_shell(B: Bucket, s: number, off: number, hint: number, st: Style): void {
    const zBack = -3.42;
    const n: int = TND_SIDE_PROFILE.length;
    B.add(surface((u: number, v: number): number[] => {
        const k = v * (n - 1);
        const i: int = Math.min(n - 2, Math.floor(k));
        const t = k - i;
        const prof = TND_SIDE_PROFILE;
        const x = prof[i][0] + (prof[i + 1][0] - prof[i][0]) * t;
        const y = prof[i][1] + (prof[i + 1][1] - prof[i][1]) * t;
        return [s * (x - off), y, zBack + (TND_frontCut(y) - zBack) * u];
    }, 30, n - 1, (x: number, y: number, z: number): number[] => [s * hint, 0.0, 0.0]), st);
}

function TND_put(B: Bucket, s: number, part: Part, st: Style): void {
    if (s > 0.0) B.add(part, st);
    else B.add(part.mirrorX(), st);
}

function TND_leaf(B: Bucket, s: number, za: number): void {
    for (let k = 0; k < 6; k++) {
        const half = 0.6 - k * 0.07;
        const top = 0.93 - k * 0.026;
        TND_put(B, s, surface((u: number, v: number): number[] => {
            const z = za - half + 2.0 * half * u;
            return [1.075 + 0.075 * v, top - 0.13 * (1.0 - Math.pow((z - za) / 0.6, 2.0)), z];
        }, 14, 1, (x: number, y: number, z: number): number[] => [0.0, 1.0, 0.0]), PAINT.spring);
        TND_put(B, s, surface((u: number, v: number): number[] => {
            const z = za - half + 2.0 * half * u;
            return [1.15, top - 0.13 * (1.0 - Math.pow((z - za) / 0.6, 2.0)) - 0.022 * v, z];
        }, 14, 1, (x: number, y: number, z: number): number[] => [1.0, 0.0, 0.0]), PAINT.spring);
    }
}

export function buildTender(): TenderMeshes {
    const B = paintBucket();
    const Lm = lampBucket();
    const rand = TND_mulberry32(1904);
    const sides: number[] = [1.0, -1.0];

    // ------------------------------------------------------------ outside frames, axleboxes, springs
    const outline: number[][] = [[-3.46, 1.35], [-3.46, 0.98]];
    const zas: number[] = [-2.25, 0.0, 2.25];
    for (let q = 0; q < 3; q++) {
        const za = zas[q];
        outline.push([za - 0.46, 0.98]); outline.push([za - 0.27, 0.46]); outline.push([za + 0.27, 0.46]); outline.push([za + 0.46, 0.98]);
    }
    outline.push([3.46, 0.98]); outline.push([3.46, 1.35]);
    const holes: number[][][] = [ellipsePts(-1.125, 1.165, 0.34, 0.095, 20), ellipsePts(1.125, 1.165, 0.34, 0.095, 20)];
    B.pair(extrudeSideFull(outline, 0.99, 1.045, 0.008, 1, holes), PAINT.black);
    for (let si = 0; si < 2; si++) {
        const s = sides[si];
        for (let q = 0; q < TENDER_AXLES.length; q++) {
            const za = TENDER_AXLES[q];
            TND_put(B, s, slab(1.04, 1.13, 0.47, 0.78, za - 0.15, za + 0.15, 0.035, 2), PAINT.black);
            TND_put(B, s, cyl(0.095, 0.05, 20, AX_X).at(1.15, TENDER_WHEEL_RADIUS, za), PAINT.gear);
            TND_put(B, s, cyl(0.035, 0.04, 8, AX_X).at(1.18, TENDER_WHEEL_RADIUS, za), PAINT.iron);
            // laminated spring standing on the box, its ends shackled to the frame
            TND_leaf(B, s, za);
            TND_put(B, s, slab(1.07, 1.16, 0.74, 0.82, za - 0.07, za + 0.07, 0.012, 1), PAINT.black);
            for (let ei = 0; ei < 2; ei++) {
                const e = ei === 0 ? -0.6 : 0.6;
                TND_put(B, s, rodBetween([1.11, 0.92, za + e], [1.11, 1.1, za + e * 1.03], 0.022, 6), PAINT.black);
                TND_put(B, s, slab(1.03, 1.15, 1.07, 1.14, za + e * 1.03 - 0.04, za + e * 1.03 + 0.04, 0.012, 1), PAINT.black);
            }
        }
        // pull rods and brake blocks
        for (let q = 0; q < TENDER_AXLES.length; q++) {
            const za = TENDER_AXLES[q];
            TND_put(B, s, extrudeSide([[za - 0.7, 0.86], [za - 0.66, 0.4], [za - 0.76, 0.38], [za - 0.82, 0.84]], 0.72, 0.82, 0.012, 1), PAINT.gear);
        }
        TND_put(B, s, rodBetween([0.78, 0.34, -3.0], [0.78, 0.34, 2.0], 0.018, 5), PAINT.iron);
    }
    B.add(slab(-0.9, 0.9, 0.98, 1.36, -3.4, 3.4, 0.0, 2), PAINT.matte);

    // ------------------------------------------------------------ footplate and valance
    B.add(slab(-1.31, 1.31, 1.352, 1.43, -3.48, 3.48, 0.012, 1), PAINT.plate);
    B.pair2(slab(1.296, 1.32, 1.3, 1.428, -3.47, 3.47, 0.0, 2), lined(PAINT.black, coordZY, 0.0, 1.364, 3.43, 0.036), lined(PAINT.black, coordZY, 0.0, 1.364, 3.43, 0.036));
    B.add(slab(-1.18, 1.18, 1.43, 1.555, 2.85, 3.62, 0.015, 1), TND_glowFront(PAINT.black, 2.4));
    B.add(slab(-0.86, 0.86, 1.52, 1.556, 3.55, 4.12, 0.008, 1), TND_glowFront(PAINT.gear, 0.8));

    // ------------------------------------------------------------ tank sides with flared coping
    const zBack = -3.42;
    const crest = decalRect(DECAL_CREST);
    const u0 = crest[0], v0 = crest[1], u1 = crest[2], v1 = crest[3];
    for (let si = 0; si < 2; si++) {
        const s = sides[si];
        TND_shell(B, s, 0.0, 1.0, lined(PAINT.green, coordZY, -0.24, 2.0, 2.98, 0.47));
        TND_shell(B, s, 0.04, -1.0, PAINT.black);
        // coping bead along the top of the flare, round the rear and down the front cut
        const bead: number[][] = [[s * 1.398, 2.875, zBack + 0.02], [s * 1.398, 2.875, 0.0], [s * 1.398, 2.875, 2.66], [s * 1.32, 2.78, 2.76], [s * 1.272, 2.6, 2.86], [s * 1.266, 2.4, 3.0], [s * 1.266, 1.45, 3.005]];
        B.add(tubeFull(bead, 0.026, 7, 110, false), PAINT.black);
        // crest
        const half = 0.43;
        B.add(surface((u: number, v: number): number[] => [s * 1.2715, 1.585 + 0.86 * v, -0.24 + s * (half - 2.0 * half * u)], 1, 1,
            (x: number, y: number, z: number): number[] => [s, 0.0, 0.0]),
            PAINT.green.withFn(CH_UV, (x: number, y: number, z: number, nx: number, ny: number, nz: number, a: number, b: number): number[] => [u0 + (u1 - u0) * a, v0 + (v1 - v0) * b]));
        // front handrails and the steps to the cab
        B.add(rodBetween([s * 1.285, 1.5, 3.44], [s * 1.285, 2.82, 3.44], 0.022, 8), PAINT.grab);
        B.add(sphere(0.036, 8, 6).at(s * 1.285, 2.84, 3.44), PAINT.agedBrass);
        const steps: number[][] = [[3.2, 0.46], [-3.2, 0.42]];
        for (let q = 0; q < 2; q++) {
            const zs = steps[q][0], zw = steps[q][1];
            for (let yi = 0; yi < 2; yi++) {
                const y = yi === 0 ? 0.5 : 0.94;
                B.add(slab(s * 1.12, s * 1.39, y, y + 0.038, zs - zw / 2.0, zs + zw / 2.0, 0.012, 1), PAINT.plate);
                B.add(slab(s * 1.375, s * 1.396, y - 0.03, y + 0.05, zs - zw / 2.0, zs + zw / 2.0, 0.0, 2), PAINT.red);
            }
            for (let ei = 0; ei < 2; ei++) {
                const e = ei === 0 ? -0.2 : 0.2;
                B.add(rodBetween([s * 1.22, 1.36, zs + e], [s * 1.28, 0.5, zs + e], 0.022, 6), PAINT.black);
            }
        }
        // front tool lockers beside the coal door
        B.add(slab(s * 0.82, s * 1.23, 1.55, 2.42, 2.5, 3.0, 0.03, 2), TND_glowFront(PAINT.black, 2.4));
        B.add(slab(s * 0.88, s * 1.17, 2.18, 2.22, 2.995, 3.02, 0.006, 1), TND_glowFront(PAINT.brass, 2.4));
    }

    // ------------------------------------------------------------ rear of the tank and top deck
    const rear: number[][] = [[-1.265, 1.43], [1.265, 1.43], [1.265, 2.6], [1.31, 2.78], [1.385, 2.86], [-1.385, 2.86], [-1.31, 2.78], [-1.265, 2.6]];
    B.add(polygon(rear, [], (x: number, y: number): number[] => [x, y, zBack], [0.0, 0.0, -1.0]), lined(PAINT.green, coordXY, 0.0, 2.02, 1.13, 0.48));
    B.add(polygon(rear, [], (x: number, y: number): number[] => [x, y, zBack + 0.04], [0.0, 0.0, 1.0]), PAINT.black);
    B.add(slab(-1.25, 1.25, 2.52, 2.58, zBack, -1.9, 0.01, 1), PAINT.black);
    B.add(slab(-1.25, 1.25, 1.55, 2.54, -1.96, -1.9, 0.0, 2), PAINT.black);
    B.add(cyl(0.27, 0.16, 28, AX_Y).at(0.0, 2.66, -2.75), PAINT.black);
    B.add(cyl(0.3, 0.035, 28, AX_Y).at(0.0, 2.75, -2.75), PAINT.black);
    B.add(torus(0.07, 0.016, 6, 16, Math.PI).at(0.0, 2.77, -2.75), PAINT.brass);
    for (let q = 0; q < 2; q++) {
        const x = q === 0 ? -0.75 : 0.75;
        B.add(slab(x - 0.3, x + 0.3, 2.58, 2.82, -2.35, -2.05, 0.06, 2), PAINT.black);
    }
    // ladder up the back
    for (let q = 0; q < 2; q++) {
        const x = q === 0 ? 0.55 : 0.85;
        B.add(rodBetween([x, 1.42, zBack - 0.07], [x, 2.92, zBack - 0.07], 0.018, 6), PAINT.black);
    }
    for (let k = 0; k < 6; k++) B.add(rodBetween([0.55, 1.55 + k * 0.24, zBack - 0.07], [0.85, 1.55 + k * 0.24, zBack - 0.07], 0.012, 5), PAINT.black);

    // ------------------------------------------------------------ shovelling plate and coal door
    B.add(polygon([[-0.82, 1.55], [0.82, 1.55], [0.82, 2.34], [-0.82, 2.34]], [[[-0.3, 1.56], [-0.3, 1.98], [0.3, 1.98], [0.3, 1.56]]],
        (x: number, y: number): number[] => [x, y, 2.74], [0.0, 0.0, 1.0]), TND_glowFront(PAINT.iron, 2.4));
    B.add(slab(-0.34, 0.34, 1.98, 2.04, 2.7, 2.78, 0.012, 1), TND_glowFront(PAINT.iron, 2.4));
    B.add(slab(-0.3, 0.3, 1.55, 1.58, 2.74, 3.06, 0.006, 1), TND_glowFront(PAINT.iron, 2.4));
    B.add(slab(-0.82, 0.82, 2.3, 2.36, 2.66, 2.76, 0.012, 1), TND_glowFront(PAINT.black, 2.4));
    B.add(torus(0.17, 0.018, 6, 24, Math.PI * 2.0).at(-0.62, 2.14, 2.82), TND_glowFront(PAINT.steel, 2.4));
    B.add(rodBetween([-0.62, 2.14, 2.74], [-0.62, 2.14, 2.82], 0.02, 6), TND_glowFront(PAINT.iron, 2.4));

    // ------------------------------------------------------------ coal: a dark mound under lumps of four sizes
    // the mound itself is slack and shadow: it only shows in the gaps
    B.add(surface((u: number, v: number): number[] => {
        const x = -1.23 + 2.46 * u, z = -1.92 + 4.66 * v;
        return [x, TND_coalTop(x, z) - 0.075 + 0.016 * Math.sin(x * 23.0 + z * 17.0) * Math.sin(z * 29.0 - x * 11.0), z];
    }, 40, 72, (x: number, y: number, z: number): number[] => [0.0, 1.0, 0.0]), PAINT.coal.with(CH_SURF, [0.8, 0.0, 0.0, -1.0]).with(CH_UV, [-1.0, 0.42]));
    // big lumps first, then the smaller stuff that fills between them: [how many, size, spread, lift]
    const GRADES: number[][] = [[46.0, 0.105, 0.04, 0.035], [150.0, 0.07, 0.024, 0.016], [430.0, 0.044, 0.016, 0.0], [900.0, 0.024, 0.01, -0.012]];
    const c = PAINT.coal.color();
    for (let gi = 0; gi < GRADES.length; gi++) {
        const count: int = GRADES[gi][0], size0 = GRADES[gi][1], spread = GRADES[gi][2], lift = GRADES[gi][3];
        for (let i = 0; i < count; i++) {
            const x = (rand.next() * 2.0 - 1.0) * 1.18;
            const z = -1.87 + rand.next() * 4.52;
            const size = size0 + (rand.next() - 0.35) * spread * 1.6;
            const sink = rand.next();
            const y = TND_coalTop(x, z) - 0.062 + lift + sink * 0.05;
            // lumps lying low are shaded by the ones above them
            const shade = 0.34 + 0.66 * Math.min(1.0, sink * 1.1 + Math.max(0.0, lift) * 9.0);
            const tone = 0.6 + rand.next() * 0.85;
            const glint = rand.next() < 0.035;                       // a freshly broken face
            const lump = coalLump(rand, size, 0.72).at(x, y, z);
            const rough = glint ? 0.24 : 0.4 + rand.next() * 0.28;
            B.add(lump, new Style()
                .with(CH_COLOR, [c[0] * tone, c[1] * tone, c[2] * tone])
                .with(CH_SURF, [rough, 0.0, 0.0, -1.0])
                .with(CH_UV, [-1.0, shade]));
        }
    }
    // a few lumps that have spilled onto the footplate
    const spill = TND_glowFront(PAINT.coal, 1.4);
    for (let i = 0; i < 40; i++) {
        const r = rand.next();
        const size = 0.016 + r * r * 0.05;
        const lump = coalLump(rand, size, 0.72);
        const lx = (rand.next() - 0.5) * 0.9;
        const lz = 2.8 + rand.next() * 0.46;
        B.add(lump.at(lx, 1.568 + size * 0.34, lz), spill);
    }

    // the fireman's shovel resting in the coal
    B.add(rodBetween([0.45, 1.62, 3.2], [0.62, 2.45, 2.45], 0.022, 7), PAINT.timber);
    B.add(extrude([[-0.12, 0.0], [0.12, 0.0], [0.1, 0.26], [-0.1, 0.26]], 0.018, 0.004, 1).rx(0.9).at(0.45, 1.6, 3.2), PAINT.iron);

    // ------------------------------------------------------------ rear buffer beam, buffers, lamp irons
    B.add(slab(-1.33, 1.33, 0.95, 1.33, -3.6, -3.47, 0.012, 1), lined(PAINT.red, coordXY, 0.0, 1.14, 1.265, 0.13));
    for (let si = 0; si < 2; si++) buffer(B, sides[si] * 0.88, 1.08, -3.6, -3.95, PAINT.black);
    B.add(slab(-0.05, 0.05, 1.0, 1.16, -3.72, -3.6, 0.02, 2), PAINT.black);
    B.add(tube([[0.35, 1.0, -3.6], [0.37, 1.2, -3.68], [0.42, 1.34, -3.67], [0.48, 1.2, -3.66]], 0.032, 8), PAINT.matte);
    for (let q = 0; q < 3; q++) {
        const x = (q - 1) * 0.9;
        B.add(slab(x - 0.025, x + 0.025, 1.35, 1.5, -3.54, -3.51, 0.0, 2), PAINT.black);
    }

    const wheel = paintBucket();
    for (let si = 0; si < 2; si++) spokedWheel(wheel, TENDER_WHEEL_RADIUS, sides[si], 11, false, 0.0, 0.0, 0.0, 0.0, 40, PAINT.gear);
    axle(wheel);

    const out = new TenderMeshes();
    out.body = B;
    out.wheel = wheel;
    if (Lm.count() > 0) out.lamps = Lm;
    return out;
}

/** three's IcosahedronGeometry(1, 0) as a part (for checks against the original). */
export function TND_icoPart(): Part {
    return fromRaw(TND_icosahedron());
}
