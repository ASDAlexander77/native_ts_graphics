// The Golden Line's lineside: a port of golden-line's src/structures/lineside.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
// Everything beside the line in open country: telegraph poles carrying sagging wires, post-and-rail
// fences, quarter-mile posts, round bales in the stubble, loose stones along the ballast and dry-stone
// walls, and here and there a farm: a house, its barns and a walled yard looking across at the railway.
// Geometry (the prefabs; the houses are golden_line_houses.ts) and planning (each chunk's items) only: the
// renderer packs them.

import {
    Terrain, TerrainMesh, hashFloat, hypot2, hypot3, terrainColumns,
    CHUNK_LEN, OPENING_Z0, OPENING_Z1, NO_WATER, LINE_GROUND, SEG_TOWN,
} from "./golden_line_world";
import {
    SkWriter, SkGround, SkLine, SkItem, skBuiltWriter, skAtan, skAtan2, skCos, skSin, skPaint, skRgb, skLineAt, skHorizonTan,
    SKIP_TOP, SKIP_BOTTOM, KIND_TIMBER, KIND_IRON, KIND_PAINT, KIND_STONE, KIND_WHITE, KIND_STRAW,
} from "./golden_line_structkit";

const POLE_D = 6.75;
const FENCE_SPACING = 2.7;
export const LS_MILE_QUARTER = 402.34;  // config.js
export const LS_POLE_SPACING = 46.0;    // config.js
const FENCE_RUN: int = 24;              // shorter stretches than this are not worth fencing

// wire attachment points on a pole head: [across, below the top]
const WIRE_COUNT: int = 6;
function lsWireAcross(i: int): number {
    return i == 0 ? -0.74 : i == 1 ? -0.38 : i == 2 ? 0.38 : i == 3 ? 0.74 : i == 4 ? -0.58 : 0.58;
}
function lsWireBelow(i: int): number {
    return i < 4 ? -0.2 : -0.72;
}


/** The prefabs' random draws: hashFloat(++n, salt). */
@final
class LsRand {
    n: int;
    salt: int;

    constructor(n: int, salt: int) {
        this.n = n;
        this.salt = salt;
    }

    next(): number {
        this.n++;
        return hashFloat(this.n, this.salt, 0);
    }
}

// ------------------------------------------------------------------------------------ prefabs

export function lsPolePrefab(): SkWriter {
    const w = skBuiltWriter();
    skPaint(w, KIND_TIMBER, 0x55463a, 0, 0);
    w.cylinder(0.0, -12.5, 0.0, 0.155, 0.1, 12.5, 7, true, false, true, 0.0);
    for (let a = 0; a < 2; a++) {
        const y = a == 0 ? -0.34 : -0.86;
        const half = a == 0 ? 0.92 : 0.74;
        skPaint(w, KIND_TIMBER, 0x4a3d31, 0, 0);
        w.cube(0.0, y, 0.1, half * 2.0, 0.1, 0.085, 0);
        skPaint(w, KIND_IRON, 0x2a2a28, 0, 0);
        for (let si = 0; si < 2; si++) {
            const s = si == 0 ? -1.0 : 1.0;
            w.beam([s * half * 0.55, y - 0.04, 0.11], [s * 0.06, y - 0.42, 0.11], 0.03, 0.03, 0);
        }
    }
    for (let i = 0; i < WIRE_COUNT; i++) {
        const x = lsWireAcross(i), y = lsWireBelow(i);
        skPaint(w, KIND_IRON, 0x202020, 0, 0);
        w.cube(x, y - 0.075, 0.1, 0.024, 0.09, 0.024, 0);
        skPaint(w, KIND_PAINT, 0xd8ddd6, 0, 0);
        w.cyl(x, y - 0.05, 0.1, 0.042, 0.036, 0.075, 6);
        w.cyl(x, y + 0.025, 0.1, 0.026, 0.018, 0.03, 6);
    }
    skPaint(w, KIND_IRON, 0x33312c, 0, 0);
    w.cyl(0.0, 0.0, 0.0, 0.115, 0.04, 0.09, 7);
    return w;
}

export function lsFencePostPrefab(): SkWriter {
    const w = skBuiltWriter();
    skPaint(w, KIND_TIMBER, 0x6d604e, 0, 0);
    w.frustum(0.0, -0.45, 0.0, 0.14, 0.13, 0.12, 0.11, 1.56, SKIP_TOP | SKIP_BOTTOM);
    w.frustum(0.0, 1.11, 0.0, 0.12, 0.11, 0.045, 0.04, 0.075, 0);
    return w;
}

/** One metre long, running along +Z from the origin. */
export function lsFenceRailPrefab(): SkWriter {
    const w = skBuiltWriter();
    skPaint(w, KIND_TIMBER, 0x776a56, 0, 0);
    w.cube(0.07, 0.0, 0.5, 0.034, 0.1, 1.04, 0);
    return w;
}

/** A low weathered post with a small plate; one iron bar across it for each quarter. */
export function lsMilepostPrefab(): SkWriter {
    const w = skBuiltWriter();
    skPaint(w, KIND_STONE, 0x8f877a, 0, 0);
    w.frustum(0.0, -0.4, 0.0, 0.075, 0.075, 0.062, 0.062, 0.92, 0);
    skPaint(w, KIND_WHITE, 0xbdb6a4, 0, 0);
    w.cube(0.0, 0.6, 0.0, 0.17, 0.15, 0.05, 0);
    skPaint(w, KIND_IRON, 0x201d1b, 0, 0);
    w.cube(0.0, 0.6, -0.027, 0.11, 0.018, 0.005, 0);
    w.cube(0.0, 0.6, 0.027, 0.11, 0.018, 0.005, 0);
    return w;
}

/** Math.min(255, Math.round(v)) of a non-negative v. */
function lsChannel(v: number): int {
    const r: int = Math.floor(v + 0.5);
    return r > 255 ? 255 : r;
}

/** A colour scaled by k, each channel rounded and clamped (baleGeometry's tone). */
function lsTone(hex: int, k: number): int {
    const r = lsChannel(((hex >> 16) & 255) * k);
    const g = lsChannel(((hex >> 8) & 255) * k);
    const b = lsChannel((hex & 255) * k);
    return (r << 16) | (g << 8) | b;
}

/** baleGeometry's rr: the radius of section k at spoke i, jittered. */
function lsBaleR(radii: number[], jitter: number[], k: int, i: int): number {
    return radii[k] * jitter[k * 18 + (i % 18)];
}

/**
 * A round bale lying on its side, axis along X, with the wound spiral showing on its ends. It has slumped
 * into the stubble: broad at the foot, darker underneath, ringed by trodden and spilled straw.
 * `old` is the second make: lower, greyer, more ragged, one weathered season in the field.
 */
export function lsBalePrefab(old: boolean): SkWriter {
    const w = skBuiltWriter();
    const R = 0.66, L = old ? 1.16 : 1.24;
    const SEG: int = 18;
    const rand = new LsRand(old ? 900 : 100, 5151);
    const straw0: int = old ? 0xa08a56 : 0xbf9d52;
    const straw1: int = old ? 0x8d784a : 0xb2904a;
    const rc: number[] = [];
    const rs: number[] = [];
    for (let i = 0; i <= SEG; i++) {
        const a = (i / SEG) * Math.PI * 2.0;
        const sn = skSin(a), cs = skCos(a);
        const settle = sn < -0.66 ? (old ? 0.86 : 0.9) : sn > 0.0 && old ? 0.93 : 1.0;   // it slumps under its weight
        const spread = sn < 0.0 ? 1.0 + 0.09 * Math.min(1.0, -sn * 1.6) : 1.0;          // and bulges at the foot
        rc.push(cs * spread);
        rs.push(sn * settle);
    }
    rc[SEG] = rc[0];
    rs[SEG] = rs[0];
    const xs: number[] = [-L / 2.0, -L / 2.0 + 0.09, -0.2, 0.2, L / 2.0 - 0.09, L / 2.0];
    const radii: number[] = [R * 0.93, R, R * 0.985, R * 0.975, R, R * 0.93];
    const jitter: number[] = [];
    for (let k = 0; k < 6; k++) {
        for (let i = 0; i < SEG; i++) {
            jitter.push(1.0 + (rand.next() - 0.5) * (old ? 0.085 : 0.045));
        }
    }
    const lift = R * 0.9;
    for (let k = 0; k < 5; k++) {
        for (let i = 0; i < SEG; i++) {
            const c0 = rc[i], s0 = rs[i], c1 = rc[i + 1], s1 = rs[i + 1];
            // Light pools on the shoulders and dies away under the belly, where the bale meets the ground.
            skPaint(w, KIND_STRAW, straw0, 0, 0);
            const a0 = skRgb(lsTone(straw0, 1.0 - 0.52 * Math.pow(Math.max(0.0, -s0), 0.7)));
            const a1 = skRgb(lsTone(straw0, 1.0 - 0.52 * Math.pow(Math.max(0.0, -s1), 0.7)));
            const vals: number[] = [];
            for (let v = 0; v < 4; v++) {
                const a = v == 0 || v == 3 ? a0 : a1;
                vals.push(a[0]);
                vals.push(a[1]);
                vals.push(a[2]);
                for (let e = 3; e < 7; e++) {
                    vals.push(w.cur[e]);
                }
            }
            const u0 = (i / SEG) * 4.1, u1 = ((i + 1) / SEG) * 4.1;
            const r00 = lsBaleR(radii, jitter, k, i), r01 = lsBaleR(radii, jitter, k, i + 1);
            const r11 = lsBaleR(radii, jitter, k + 1, i + 1), r10 = lsBaleR(radii, jitter, k + 1, i);
            w.quad(
                [xs[k], lift + s0 * r00, c0 * r00, xs[k], lift + s1 * r01, c1 * r01,
                    xs[k + 1], lift + s1 * r11, c1 * r11, xs[k + 1], lift + s0 * r10, c0 * r10],
                [0.0, s0, c0, 0.0, s1, c1, 0.0, s1, c1, 0.0, s0, c0],
                [xs[k], u0, xs[k], u1, xs[k + 1], u1, xs[k + 1], u0],
                vals);
        }
    }
    const rings: number[] = [0.93, 0.8, 0.69, 0.55, 0.43, 0.29, 0.16, 0.0];
    const none: number[] = [];
    for (let sd = 0; sd < 2; sd++) {
        const side = sd == 0 ? -1.0 : 1.0;
        const end: int = side < 0.0 ? 0 : 5;
        for (let k = 0; k < 7; k++) {
            for (let i = 0; i < SEG; i++) {
                const c0 = rc[i], s0 = rs[i], c1 = rc[i + 1], s1 = rs[i + 1];
                const under = Math.max(0.0, -(s0 + s1) / 2.0);
                const wound: int = k % 2 != 0 ? (old ? 0x8a7440 : 0xa88940) : (old ? 0x9f8952 : 0xc2a055);
                skPaint(w, KIND_STRAW, lsTone(wound, (1.0 - 0.42 * under) * (0.93 + rand.next() * 0.14) * (k > 4 ? 0.86 : 1.0)), 0, 0);
                const q: number[] = [];
                lsBaleEnd(q, radii, jitter, rings[k], c0, s0, i, side, end, old, L, lift);
                lsBaleEnd(q, radii, jitter, rings[k], c1, s1, i + 1, side, end, old, L, lift);
                lsBaleEnd(q, radii, jitter, rings[k + 1], c1, s1, i + 1, side, end, old, L, lift);
                lsBaleEnd(q, radii, jitter, rings[k + 1], c0, s0, i, side, end, old, L, lift);
                w.quad(q, [side, 0.0, 0.0], none, none);
            }
        }
    }
    // the pressed, shadowed bed of straw it sits in: a ragged dark mat just clear of the ground
    const mat: number[] = [];
    for (let i = 0; i < 22; i++) {
        const a = (i / 22) * Math.PI * 2.0;
        const reach = 0.84 + rand.next() * 0.2;
        mat.push(skCos(a) * (L / 2.0 + 0.12) * reach);
        mat.push(0.075);
        mat.push(skSin(a) * 0.82 * reach);
    }
    skPaint(w, KIND_STRAW, old ? 0x34280f : 0x40320f, 0, 0);
    w.poly(mat, 0.0, 1.0, 0.0, none);
    // loose straws lying and sticking out all round the foot
    for (let i = 0; i < 70; i++) {
        const a = rand.next() * Math.PI * 2.0;
        const f1 = rand.next();
        const f2 = rand.next();
        const far = 0.8 + f1 * f2 * 0.75;
        const x = skCos(a) * (L / 2.0 + 0.06) * far, z = skSin(a) * 0.76 * far;
        const turn = a + (rand.next() - 0.5) * 2.2;
        const len = 0.14 + rand.next() * 0.26;
        let rise = 0.015;
        if (rand.next() < 0.3) {
            rise = 0.07 + rand.next() * 0.13;
        }
        const dx = skCos(turn) * len, dz = skSin(turn) * len;
        const wx = -skSin(turn) * 0.012, wz = skCos(turn) * 0.012;
        skPaint(w, KIND_STRAW, lsTone(i % 2 == 0 ? straw0 : straw1, 0.85 + rand.next() * 0.45), 0, 0);
        w.poly([x - wx, 0.09, z - wz, x + wx, 0.09, z + wz, x + dx, 0.09 + rise, z + dz], 0.0, 1.0, 0.0, none);
    }
    return w;
}

/** baleGeometry's end-face corner p(r, c, sn, j), appended to out. */
function lsBaleEnd(out: number[], radii: number[], jitter: number[], r: number, c: number, sn: number, j: int,
    side: number, end: int, old: boolean, L: number, lift: number): void {
    const R = 0.66;
    let ragged = 0.0;
    if (r != 0.0) {
        const key: int = Math.floor(r * 100.0 + 0.5);
        ragged = 1.0 + (hashFloat(key, j % 18, old ? 78 : 77) - 0.5) * 0.17;
    }
    const scale = r == 0.93 ? lsBaleR(radii, jitter, end, j) / R : r * ragged;
    out.push(side * (L / 2.0 + (0.93 - r) * (old ? 0.035 : 0.065)));
    out.push(lift + sn * R * scale);
    out.push(c * R * scale);
}

/** A handful of loose ballast: small broken stones, half sunk in the cinders, no two the same shape. */
export function lsToePrefab(): SkWriter {
    const w = skBuiltWriter();
    const rand = new LsRand(0, 7373);
    const tones: int[] = [0x8b8276, 0x756d63, 0x968a7a, 0x655e55, 0x7f6f5c];
    // the twelve corners and twenty faces of an icosahedron, to be knocked out of true
    const g = (1.0 + Math.sqrt(5.0)) / 2.0;
    const corners: number[] = [-1.0, g, 0.0, 1.0, g, 0.0, -1.0, -g, 0.0, 1.0, -g, 0.0, 0.0, -1.0, g, 0.0, 1.0, g,
        0.0, -1.0, -g, 0.0, 1.0, -g, g, 0.0, -1.0, g, 0.0, 1.0, -g, 0.0, -1.0, -g, 0.0, 1.0];
    const faces: int[] = [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
        3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1];
    const none: number[] = [];
    for (let k = 0; k < 13; k++) {
        const x = (rand.next() - 0.5) * 0.85, z = (rand.next() - 0.5) * 0.85;
        const q1 = rand.next();
        const q2 = rand.next();
        const q3 = rand.next();
        const size = 0.018 + q1 * q2 * q3 * 0.06;
        const sx = 0.75 + rand.next() * 0.7, sy = 0.4 + rand.next() * 0.45, sz = 0.75 + rand.next() * 0.7;
        const turn = rand.next() * 6.283, c = skCos(turn), s = skSin(turn);
        const lift = size * sy * 0.22;
        const points: number[] = [];
        for (let v = 0; v < 12; v++) {
            const a = corners[v * 3], b = corners[v * 3 + 1], d = corners[v * 3 + 2];
            const knock = (size / 1.9) * (0.62 + rand.next() * 0.76);
            const px = a * knock * sx, py = b * knock * sy, pz = d * knock * sz;
            points.push(x + px * c - pz * s);
            points.push(lift + py);
            points.push(z + px * s + pz * c);
        }
        const tone: int = Math.floor(rand.next() * 5);
        skPaint(w, KIND_STONE, tones[tone], 0, 0);
        for (let f = 0; f < 20; f++) {
            const i0 = faces[f * 3], i1 = faces[f * 3 + 1], i2 = faces[f * 3 + 2];
            const ax = points[i0 * 3], ay = points[i0 * 3 + 1], az = points[i0 * 3 + 2];
            const bx = points[i1 * 3], by = points[i1 * 3 + 1], bz = points[i1 * 3 + 2];
            const dx = points[i2 * 3], dy = points[i2 * 3 + 1], dz = points[i2 * 3 + 2];
            const ux = bx - ax, uy = by - ay, uz = bz - az;
            const vx = dx - ax, vy = dy - ay, vz = dz - az;
            let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            let len = hypot3(nx, ny, nz);
            if (len == 0.0) {
                len = 1.0;
            }
            // normals leaned toward the sky soften the facets, so a chip never reads as a flat black shape
            nx /= len;
            ny = ny / len + 0.45;
            nz /= len;
            let l2 = hypot3(nx, ny, nz);
            if (l2 == 0.0) {
                l2 = 1.0;
            }
            w.poly([ax, ay, az, bx, by, bz, dx, dy, dz], nx / l2, ny / l2, nz / l2, none);
        }
    }
    return w;
}

/** A scatter of fine gravel, a metre across: what the strip beside the ballast is really made of. */
export function lsGritPrefab(): SkWriter {
    const w = skBuiltWriter();
    const rand = new LsRand(0, 9191);
    const tones: int[] = [0x8d8374, 0x6c655a, 0xa3947c, 0x544d43, 0x836b52, 0x7a7870];
    const none: number[] = [];
    for (let k = 0; k < 74; k++) {
        const x = (rand.next() - 0.5) * 1.1, z = (rand.next() - 0.5) * 1.1;
        const q1 = rand.next();
        const q2 = rand.next();
        const size = 0.008 + q1 * q2 * 0.024;
        const turn = rand.next() * 6.283;
        const ring: number[] = [];
        for (let i = 0; i < 4; i++) {
            const a = turn + (i / 4) * Math.PI * 2.0 + (rand.next() - 0.5) * 0.9;
            const r = size * (0.7 + rand.next() * 0.8);
            ring.push(x + skCos(a) * r);
            ring.push(0.004);
            ring.push(z + skSin(a) * r);
        }
        const tx = x + (rand.next() - 0.5) * size;
        const ty = 0.004 + size * (0.55 + rand.next() * 0.5);
        const tz = z + (rand.next() - 0.5) * size;
        const tone: int = Math.floor(rand.next() * 6);
        skPaint(w, KIND_STONE, tones[tone], 0, 0);
        for (let i = 0; i < 4; i++) {
            const j = (i + 1) % 4;
            const ax = ring[i * 3], ay = ring[i * 3 + 1], az = ring[i * 3 + 2];
            const bx = ring[j * 3], by = ring[j * 3 + 1], bz = ring[j * 3 + 2];
            const mx = (ax + bx) / 2.0 - x, mz = (az + bz) / 2.0 - z;
            let len = hypot2(mx, mz);
            if (len == 0.0) {
                len = 1.0;
            }
            w.poly([tx, ty, tz, ax, ay, az, bx, by, bz], (mx / len) * 0.55, 0.83, (mz / len) * 0.55, none);
        }
    }
    return w;
}

/** Two metres of dry-stone wall: coursed rough stones with a cope of slabs set on edge. */
export function lsWallPrefab(): SkWriter {
    const w = skBuiltWriter();
    const rand = new LsRand(0, 4242);
    const courses: number[] = [-0.3, 0.06, 0.64, 0.06, 0.32, 0.58, 0.32, 0.58, 0.5, 0.58, 0.8, 0.43, 0.8, 0.98, 0.37];
    const hexes: int[] = [0x837d6c, 0x6f6a5c, 0x8f8774, 0x5f5c4e, 0x6d6a50];
    for (let c = 0; c < 5; c++) {
        const y0 = courses[c * 3], y1 = courses[c * 3 + 1], width = courses[c * 3 + 2];
        let z = -1.04 + (c % 2) * 0.1;
        while (z < 1.0) {
            const len = Math.min(0.22 + rand.next() * 0.34, 1.04 - z);
            const pick: int = Math.floor(rand.next() * 5);
            skPaint(w, KIND_STONE, hexes[pick], 0, 0);
            const hw = width / 2.0;
            // the bottom ring's four x jitters, then x, y and z for each top corner, in the original's order
            const j: number[] = [];
            for (let q = 0; q < 16; q++) {
                j.push((rand.next() - 0.5) * 0.055);
            }
            w.hexa(
                [-hw + j[0], y0, z + 0.008, hw + j[1], y0, z + 0.008, hw + j[2], y0, z + len - 0.008, -hw + j[3], y0, z + len - 0.008],
                [-hw * 0.94 + j[4], y1 + j[5] * 0.5, z + 0.02 + j[6],
                    hw * 0.94 + j[7], y1 + j[8] * 0.5, z + 0.02 + j[9],
                    hw * 0.94 + j[10], y1 + j[11] * 0.5, z + len - 0.02 + j[12],
                    -hw * 0.94 + j[13], y1 + j[14] * 0.5, z + len - 0.02 + j[15]],
                SKIP_BOTTOM);
            z += len;
        }
    }
    const copes: int[] = [0x8b8472, 0x75705f, 0x6a6d4c];
    for (let z = -1.0; z < 0.98; z += 0.135) {
        const pick: int = Math.floor(rand.next() * 3);
        skPaint(w, KIND_STONE, copes[pick], 0, 0);
        const h = 0.16 + rand.next() * 0.13, lean = 0.05 + rand.next() * 0.05, hw = 0.17 + rand.next() * 0.05;
        w.hexa(
            [-hw, 0.97, z, hw, 0.97, z, hw, 0.97, z + 0.1, -hw, 0.97, z + 0.1],
            [-hw * 0.7, 0.97 + h, z + lean, hw * 0.6, 0.97 + h * 0.9, z + lean,
                hw * 0.6, 0.97 + h * 0.9, z + lean + 0.075, -hw * 0.7, 0.97 + h, z + lean + 0.075],
            SKIP_BOTTOM);
    }
    return w;
}

/** Four lumps of unequal height and tone, so a distant wall reads as stone and never as a painted line. */
export function lsWallFarPrefab(): SkWriter {
    const w = skBuiltWriter();
    const parts: number[] = [-1.03, -0.46, 1.06, -0.46, 0.04, 0.86, 0.04, 0.62, 1.12, 0.62, 1.03, 0.95];
    const hexes: int[] = [0x6c6758, 0x55533f, 0x756e5d, 0x4f4d3f];
    for (let p = 0; p < 4; p++) {
        const z0 = parts[p * 3], z1 = parts[p * 3 + 1], h = parts[p * 3 + 2];
        skPaint(w, KIND_STONE, hexes[p], 0, 0);
        w.hexa(
            [-0.31, -0.3, z0, 0.31, -0.3, z0, 0.31, -0.3, z1, -0.31, -0.3, z1],
            [-0.16, h, z0 + 0.05, 0.16, h - 0.07, z0 + 0.05, 0.14, h - 0.02, z1 - 0.05, -0.18, h - 0.09, z1 - 0.05],
            SKIP_BOTTOM);
    }
    return w;
}

// ------------------------------------------------------------------------------------ planning

/** One span of telegraph wire: from a to b (world), with its sag. */
@final
export class LsWire {
    ax = 0.0;
    ay = 0.0;
    az = 0.0;
    bx = 0.0;
    by = 0.0;
    bz = 0.0;
    sag = 0.0;
}

/** What a chunk plans beside the line, by prefab. */
@final
export class LsItems {
    poles: SkItem[] = [];
    posts: SkItem[] = [];
    rails: SkItem[] = [];
    miles: SkItem[] = [];
    bales: SkItem[] = [];
    oldBales: SkItem[] = [];
    toe: SkItem[] = [];
    walls: SkItem[] = [];
    farm0: SkItem[] = [];
    farm1: SkItem[] = [];
    farm2: SkItem[] = [];
    farm3: SkItem[] = [];
    farm4: SkItem[] = [];
    farm5: SkItem[] = [];
    wires: LsWire[] = [];

    /** The list of kind k (the renderer's LS_POLES .. LS_WALLS order). */
    @lends("this")
    list(k: int): SkItem[] {
        if (k == 0) return this.poles;
        if (k == 1) return this.posts;
        if (k == 2) return this.rails;
        if (k == 3) return this.miles;
        if (k == 4) return this.bales;
        if (k == 5) return this.oldBales;
        if (k == 6) return this.toe;
        if (k == 7) return this.walls;
        if (k == 8) return this.farm0;
        if (k == 9) return this.farm1;
        if (k == 10) return this.farm2;
        if (k == 11) return this.farm3;
        if (k == 12) return this.farm4;
        return this.farm5;
    }
}

/** A telegraph pole (or, ok false, a gap where the wires go underground). */
@final
export class LsPole {
    key: int = 0;
    set = false;
    ok = false;
    x = 0.0;
    y = 0.0;
    z = 0.0;
    sx = 0.0;
    sz = 0.0;
    heading = 0.0;
    roll = 0.0;
    horizon = 0.0;
}

function lsCopyPole(dst: LsPole, src: LsPole): void {
    dst.key = src.key;
    dst.set = src.set;
    dst.ok = src.ok;
    dst.x = src.x;
    dst.y = src.y;
    dst.z = src.z;
    dst.sx = src.sx;
    dst.sz = src.sz;
    dst.heading = src.heading;
    dst.roll = src.roll;
    dst.horizon = src.horizon;
}

/** Whether the line is in a tunnel or on a bridge anywhere within margin of z. */
function lsSpanNear(terrain: Terrain, z: number, margin: number): boolean {
    if (terrain.lineStateAt(z + -margin) != LINE_GROUND) {
        return true;
    }
    if (terrain.lineStateAt(z + 0.0) != LINE_GROUND) {
        return true;
    }
    return terrain.lineStateAt(z + margin) != LINE_GROUND;
}

/**
 * The town whose centre lies within reach of z: true, with its centre z and side in out[0], out[1];
 * false if there is none.
 */
function lsTownAt(terrain: Terrain, z: number, reach: number, out: number[]): boolean {
    for (const i of terrain.layout.inRange(z - reach - 400.0, z + reach + 400.0)) {
        if (terrain.layout.segments[i].type != SEG_TOWN) {
            continue;
        }
        const plan = terrain.features(terrain.layout.segments[i]).plan;
        if (plan == null) {
            continue;
        }
        const zc = plan.zc;
        const side: number = plan.side;
        if (Math.abs(z - zc) < reach) {
            out[0] = zc;
            out[1] = side;
            return true;
        }
    }
    return false;
}

function lsFenceOffset(z: number, side: number): number {
    return side * (10.1 + 0.8 * skSin(z * 0.021 + side * 2.0) + 0.35 * skSin(z * 0.0067 + side));
}

/** vegetation/ground.js's terrainSampler: the height of the drawn terrain triangles at (d, chunk-local z). */
function lsDrawnHeight(mesh: TerrainMesh, columns: number[], rowZ: number[], d: number, zl: number): number {
    const nc = columns.length;
    const nr = rowZ.length;
    const i = lsLast(columns, d, nc);
    const j = lsLast(rowZ, zl, nr);
    const cw = columns[i + 1] - columns[i];
    const rh = rowZ[j + 1] - rowZ[j];
    const u = Math.max(0.0, Math.min(1.0, (d - columns[i]) / (cw != 0.0 ? cw : 1.0)));
    const v = Math.max(0.0, Math.min(1.0, (zl - rowZ[j]) / (rh != 0.0 ? rh : 1.0)));
    if (u + v <= 1.0) {
        const a = lsMeshY(mesh, nc, j, i);
        return a + (lsMeshY(mesh, nc, j, i + 1) - a) * u + (lsMeshY(mesh, nc, j + 1, i) - a) * v;
    }
    const q = lsMeshY(mesh, nc, j + 1, i + 1);
    return q + (lsMeshY(mesh, nc, j + 1, i) - q) * (1.0 - u) + (lsMeshY(mesh, nc, j, i + 1) - q) * (1.0 - v);
}

function lsMeshY(mesh: TerrainMesh, nc: int, r: int, c: int): number {
    const y: number = mesh.position[(r * nc + c) * 3 + 1];
    return y;
}

function lsLast(list: number[], v: number, n: int): int {
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (list[m] <= v) {
            lo = m;
        } else {
            hi = m;
        }
    }
    return lo;
}

const POLE_SLOTS: int = 1024;
const FENCE_SLOTS: int = 8192;

function lsSlot(key: int, slots: int): int {
    const m = key % slots;
    return m < 0 ? m + slots : m;
}

/**
 * Plans the lineside of each chunk. Keeps the original's memo caches (the telegraph poles, and which
 * fence posts the ground would take) as direct-mapped tables: results are the same, only eviction differs.
 */
@final
export class LsPlanner {
    private poleCache: LsPole[] = [];
    private fenceKey: int[] = [];
    private fenceState: int[] = [];     // 0 unset, 1 no fence, 2 fence
    private town: number[] = [0.0, 0.0];
    // the next chunk's farm (setFarm)
    private farm = new LsFarmSite();

    constructor() {
        for (let i = 0; i < POLE_SLOTS; i++) {
            this.poleCache.push(new LsPole());
        }
        for (let i = 0; i < FENCE_SLOTS; i++) {
            this.fenceKey.push(0);
            this.fenceState.push(0);
        }
    }

    /** The k-th telegraph pole on the line into out; false (out.ok false) where the wires go underground. */
    pole(terrain: Terrain, k: int, out: LsPole): boolean {
        const slot = lsSlot(k, POLE_SLOTS);
        if (this.poleCache[slot].set && this.poleCache[slot].key == k) {
            lsCopyPole(out, this.poleCache[slot]);
            return out.ok;
        }
        out.key = k;
        out.set = true;
        out.ok = false;
        const z = k * LS_POLE_SPACING + (hashFloat(k, 301, 0) - 0.5) * 4.0;
        const town = lsTownAt(terrain, z, 170.0, this.town);
        const zc = this.town[0], side = this.town[1];
        const blocked = lsSpanNear(terrain, z, 16.0)
            || (town && side > 0.0 && Math.abs(z - zc) < 62.0)
            || (town && Math.abs(z - (zc + 118.0)) < 5.0);
        if (!blocked) {
            const f = new SkLine();
            skLineAt(terrain.track, z, f);
            const x = f.x + f.sx * POLE_D, pz = z + f.sz * POLE_D;
            const g = terrain.height(x, pz, true);
            const level = terrain.waterLevelAt(x, pz);
            if (!(level != NO_WATER && g < level + 0.2)) {
                const top = Math.max(g + 7.3 + hashFloat(k, 302, 0) * 0.45, f.y + 5.3);
                out.ok = true;
                out.z = pz;
                out.x = x;
                out.y = top;
                out.sx = f.sx;
                out.sz = f.sz;
                out.heading = skAtan2(terrain.track.slopeX(z), 1.0);
                out.roll = (hashFloat(k, 303, 0) - 0.5) * 0.035;
                out.horizon = skHorizonTan(terrain, x, top - 2.0, pz);
            }
        }
        lsCopyPole(this.poleCache[slot], out);
        return out.ok;
    }

    /** Whether the ground at post n would take a fence at all. */
    private fenceGround(terrain: Terrain, n: int, side: int): boolean {
        const key = n * 2 + (side > 0 ? 1 : 0);
        const slot = lsSlot(key, FENCE_SLOTS);
        if (this.fenceState[slot] != 0 && this.fenceKey[slot] == key) {
            return this.fenceState[slot] == 2;
        }
        const z = n * FENCE_SPACING;
        // Only the sun side is fenced, and not all the way. On the near side, where most cameras ride, a ruled
        // fence across the foreground flattened every view: clumps of thorn and bracken stand there instead
        // (world/chunk.js). The opening has no fence at all: half sunk in standing wheat it read as a chain.
        const opening = z > OPENING_Z0 - 120.0 && z < OPENING_Z1 + 40.0;
        const band: int = Math.floor((z - 170.0) / 430.0);
        let ok = side > 0 && !opening && hashFloat(band, side, 321) < 0.5;
        if (ok) {
            ok = !lsSpanNear(terrain, z, 22.0) && !lsTownAt(terrain, z, 168.0, this.town);
        }
        if (ok) {
            const track = terrain.track;
            const x = track.X(z) + lsFenceOffset(z, side);
            const y = terrain.height(x, z, false);
            const level = terrain.waterLevelAt(x, z);
            if ((level != NO_WATER && y < level + 0.25) || y - track.Y(z) > 5.5 || y - track.Y(z) < -7.0) {
                ok = false;
            } else if (terrain.biomeAt(z).pine > 0.55) {
                ok = false;
            }
        }
        this.fenceKey[slot] = key;
        this.fenceState[slot] = ok ? 2 : 1;
        return ok;
    }

    /** Post n is built only as part of a run long enough to read as a field boundary. */
    private fenceStands(terrain: Terrain, n: int, side: int): boolean {
        if (!this.fenceGround(terrain, n, side)) {
            return false;
        }
        let run = 1;
        for (let k = 1; run < FENCE_RUN && this.fenceGround(terrain, n - k, side); k++) {
            run++;
        }
        for (let k = 1; run < FENCE_RUN && this.fenceGround(terrain, n + k, side); k++) {
            run++;
        }
        return run >= FENCE_RUN;
    }

    /** The farm the next planChunk plants (sited on the chunk's trees before they were cleared). */
    setFarm(site: LsFarmSite): void {
        this.farm.ok = site.ok;
        this.farm.attempt = site.attempt;
        this.farm.x = site.x;
        this.farm.z = site.z;
        this.farm.base = site.base;
        this.farm.rx = site.rx;
        this.farm.rz = site.rz;
        this.farm.fx = site.fx;
        this.farm.fz = site.fz;
    }

    /** Everything beside the line in the chunk of this ground strip (mesh: the chunk's terrain mesh). */
    planChunk(terrain: Terrain, sample: SkGround, mesh: TerrainMesh): LsItems {
        const items = new LsItems();
        const index = sample.index;
        const z0 = sample.z0, z1 = z0 + CHUNK_LEN;
        const track = terrain.track;
        // the farm first: the original sites it before anything else
        if (this.farm.ok) {
            lsPlanFarm(terrain, items, index, this.farm);
        }

        // poles and the wires that leave them toward the next pole
        const p = new LsPole();
        const q = new LsPole();
        for (let k: int = Math.ceil((z0 - 2.0) / LS_POLE_SPACING); ; k++) {
            if (!this.pole(terrain, k, p)) {
                if (k * LS_POLE_SPACING >= z1) {
                    break;
                }
                continue;
            }
            if (p.z >= z1) {
                break;
            }
            if (p.z < z0) {
                continue;
            }
            const it = new SkItem();
            it.x = p.x;
            it.y = p.y;
            it.z = p.z;
            it.yaw = p.heading;
            it.roll = p.roll;
            it.d0 = hashFloat(k, 304, 0);
            it.d1 = p.horizon;
            it.d3 = 0.0;
            items.poles.push(it);
            if (!this.pole(terrain, k + 1, q) || q.z - p.z > 60.0) {
                continue;
            }
            for (let i = 0; i < WIRE_COUNT; i++) {
                const across = lsWireAcross(i), below = lsWireBelow(i);
                const wire = new LsWire();
                wire.ax = p.x + p.sx * across - skSin(p.heading) * -0.1;
                wire.ay = p.y + below + 0.02;
                wire.az = p.z + p.sz * across + skCos(p.heading) * 0.1;
                wire.bx = q.x + q.sx * across - skSin(q.heading) * -0.1;
                wire.by = q.y + below + 0.02;
                wire.bz = q.z + q.sz * across + skCos(q.heading) * 0.1;
                wire.sag = 0.72 + hashFloat(k, 310 + i, 0) * 0.34;
                items.wires.push(wire);
            }
        }

        // post-and-rail fences in open country: long runs that leave the frame, each closed at its ends by a
        // heavy corner post and a short return into the field, never a stub standing on its own
        for (let si = 0; si < 2; si++) {
            const side: int = si == 0 ? -1 : 1;
            let hasPrev = false;
            let prevX = 0.0, prevY = 0.0, prevZ = 0.0;
            const first: int = Math.ceil(z0 / FENCE_SPACING);
            for (let n = first - 1; n * FENCE_SPACING <= z1 + FENCE_SPACING; n++) {
                if (!this.fenceStands(terrain, n, side)) {
                    hasPrev = false;
                    continue;
                }
                const z = n * FENCE_SPACING;
                const d = lsFenceOffset(z, side);
                const x = track.X(z) + d;
                const y = z >= z0 && z <= z1 ? sample.height(d, z) : terrain.height(x, z, true);
                const horizon = sample.horizon(d, Math.min(z1, Math.max(z0, z)));
                if (hasPrev && prevZ >= z0 && prevZ < z1) {
                    lsFenceRails(items, prevX, prevY, prevZ, x, y, z, n * 2 + side, horizon);
                }
                if (z >= z0 && z < z1) {
                    const starts = !this.fenceStands(terrain, n - 1, side), ends = !this.fenceStands(terrain, n + 1, side);
                    const corner = starts || ends;
                    const it = new SkItem();
                    it.x = x;
                    it.y = y;
                    it.z = z;
                    it.yaw = skAtan2(track.slopeX(z), 1.0) + (hashFloat(n, side, 323) - 0.5) * 0.3;
                    it.roll = (hashFloat(n, side, 324) - 0.5) * 0.09;
                    it.sx = corner ? 1.7 : 1.0;
                    it.sz = corner ? 1.7 : 1.0;
                    it.sy = corner ? 1.14 : 0.93 + hashFloat(n, side, 325) * 0.14;
                    it.d0 = hashFloat(n, side, 326);
                    it.d1 = horizon;
                    items.posts.push(it);
                    if (corner) {
                        lsFenceReturn(terrain, items, x, y, z, side, n, horizon);
                    }
                }
                hasPrev = true;
                prevX = x;
                prevY = y;
                prevZ = z;
            }
        }

        // quarter-mile posts
        const s0 = track.sOfZ(z0), s1 = track.sOfZ(z1);
        const f = new SkLine();
        for (let k: int = Math.ceil(s0 / LS_MILE_QUARTER); k * LS_MILE_QUARTER < s1; k++) {
            const z = track.zOfS(k * LS_MILE_QUARTER);
            if (lsSpanNear(terrain, z, 8.0) || lsTownAt(terrain, z, 70.0, this.town)) {
                continue;
            }
            skLineAt(track, z, f);
            const d = -6.9;
            const it = new SkItem();
            it.x = f.x + f.sx * d;
            it.y = sample.height(d, z);
            it.z = z + f.sz * d;
            it.yaw = skAtan2(track.slopeX(z), 1.0);
            it.d0 = 0.5;
            it.d1 = sample.horizon(d, z);
            items.miles.push(it);
        }

        const biome = terrain.biomeAt(z0 + 100.0);
        const viaduct = biome.viaduct, tunnel = biome.tunnel;
        this.planBales(terrain, items, sample, index, z0);
        lsPlanToe(terrain, items, sample, mesh, index, z0);
        this.planWalls(terrain, items, index, z0, viaduct, tunnel);
        return items;
    }

    private planBales(terrain: Terrain, items: LsItems, sample: SkGround, index: int, z0: number): void {
        const CELL = 15.0;
        const track = terrain.track;
        const cells: int = Math.floor(CHUNK_LEN / CELL);
        for (let j = 0; j < cells; j++) {
            for (let ss = 0; ss < 2; ss++) {
                const sideSign = ss == 0 ? -1.0 : 1.0;
                const sideBit: int = ss;
                for (let i = 0; i < 9; i++) {
                    const ka = index * 977 + j, kb = i * 2 + sideBit;
                    // Dropped where the baler happened to be: thick in one corner of a field, none in the next.
                    const cellKey: int = Math.floor((z0 + j * CELL) / 46.0);
                    const group: int = Math.floor(i / 3);
                    const bunch = hashFloat(cellKey, group + (sideBit == 1 ? 40 : 0), 519);
                    if (hashFloat(ka, kb, 500) > (bunch > 0.68 ? 0.72 : 0.07)) {
                        continue;
                    }
                    const d = sideSign * (14.0 + (i + 0.15 + hashFloat(ka, kb, 501) * 0.7) * CELL);
                    const z = z0 + (j + 0.15 + hashFloat(ka, kb, 502) * 0.7) * CELL;
                    if (Math.abs(d) > 126.0) {
                        continue;
                    }
                    const x = track.X(z) + d;
                    const field = terrain.fieldAt(x, z);
                    const fieldKind = field.kind, fieldEdge = field.edge, row = field.row;
                    if (fieldKind != 2 || fieldEdge < 4.0 || terrain.biomeAt(z).viaduct > 0.35) {
                        continue;
                    }
                    if (lsSpanNear(terrain, z, 10.0) || lsTownAt(terrain, z, 230.0, this.town) || terrain.waterLevelAt(x, z) != NO_WATER) {
                        continue;
                    }
                    const y = sample.height(d, z);
                    if (Math.abs(sample.height(d + (Math.abs(d) < 122.0 ? 3.0 : -3.0), z) - y) > 0.5) {
                        continue;
                    }
                    if (terrain.forestAt(x, z, y, 0.05, d, terrain.biomeAt(z)) > 0.2) {
                        continue;
                    }
                    // Mostly dropped along the swathe, but some have rolled or been shoved well off it.
                    const old = hashFloat(ka, kb, 507) < 0.36;
                    const askew = hashFloat(ka, kb, 508) < 0.24 ? (hashFloat(ka, kb, 509) - 0.5) * 2.6 : (hashFloat(ka, kb, 503) - 0.5) * 0.75;
                    const size = 0.87 + hashFloat(ka, kb, 510) * 0.24;
                    const yaw = -0.23 + (row != 0 ? Math.PI / 2.0 : 0.0) + askew;
                    const horizon = sample.horizon(d, z);
                    const it = new SkItem();
                    it.x = x;
                    it.y = y - 0.1;
                    it.z = z;
                    it.yaw = yaw;
                    it.pitch = (hashFloat(ka, kb, 511) - 0.5) * 0.07;
                    it.roll = (hashFloat(ka, kb, 512) - 0.5) * 0.09;
                    it.sx = size * (0.9 + hashFloat(ka, kb, 504) * 0.2);
                    it.sy = size * (0.9 + hashFloat(ka, kb, 505) * 0.17);
                    it.sz = size * (0.93 + hashFloat(ka, kb, 513) * 0.14);
                    it.d0 = hashFloat(ka, kb, 506);
                    it.d1 = horizon;
                    if (old) {
                        items.oldBales.push(it);
                    } else {
                        items.bales.push(it);
                    }
                    // Some have been pushed up together, waiting for the cart.
                    if (hashFloat(ka, kb, 514) < 0.3) {
                        const beside = hashFloat(ka, kb, 515) < 0.5 ? 1.0 : -1.0;
                        const ox = skSin(yaw + Math.PI / 2.0) * beside, oz = skCos(yaw + Math.PI / 2.0) * beside;
                        const gap = 1.35 + hashFloat(ka, kb, 516) * 0.5;
                        const px = x + ox * gap, pz = z + oz * gap;
                        if (pz > z0 && pz < z0 + CHUNK_LEN) {
                            const toNew = hashFloat(ka, kb, 517) < 0.5;
                            const b = new SkItem();
                            b.x = px;
                            b.y = terrain.height(px, pz, true) - 0.1;
                            b.z = pz;
                            b.yaw = yaw + (hashFloat(ka, kb, 518) - 0.5) * 0.9;
                            b.sx = size * 0.9;
                            b.sy = size * (0.82 + hashFloat(ka, kb, 519) * 0.2);
                            b.sz = size * 0.92;
                            b.d0 = hashFloat(ka, kb, 520);
                            b.d1 = horizon;
                            if (toNew) {
                                items.bales.push(b);
                            } else {
                                items.oldBales.push(b);
                            }
                        }
                    }
                }
            }
        }
    }

    private planWalls(terrain: Terrain, items: LsItems, index: int, z0: number, viaduct: number, tunnel: number): void {
        // upland walls crowd the viaduct valley and the fells by the tunnels; elsewhere they are occasional
        const upland = Math.max(viaduct, tunnel * 0.6);
        const runs: int = upland > 0.35 ? 7 : hashFloat(index, 601, 0) < 0.45 ? 2 : 0;
        const FIELD_ANGLE = -0.23;
        const track = terrain.track;
        for (let run = 0; run < runs; run++) {
            const rb = run * 53;
            const sideSign = hashFloat(index, rb + 1, 602) < 0.5 ? -1.0 : 1.0;
            const d = sideSign * (16.0 + hashFloat(index, rb + 2, 602) * (upland > 0.35 ? 420.0 : 150.0));
            let z = z0 + hashFloat(index, rb + 3, 602) * CHUNK_LEN;
            let x = track.X(z) + d;
            const quarter: int = Math.floor(hashFloat(index, rb + 4, 602) * 4.0);
            let heading = FIELD_ANGLE + quarter * (Math.PI / 2.0);
            const total = 36.0 + hashFloat(index, rb + 5, 602) * (upland > 0.35 ? 190.0 : 90.0);
            const horizon = skHorizonTan(terrain, x, terrain.height(x, z, false) + 1.0, z);
            const STEP: int = 8;
            for (let done = 0; done < total; done += STEP) {
                heading += (hashFloat(index * 31 + run, done, 603) - 0.5) * 0.22;
                const nx = x + skSin(heading) * STEP, nz = z + skCos(heading) * STEP;
                const nd = nx - track.X(nz);
                if (Math.abs(nd) < 13.0) {
                    break;
                }
                const y = terrain.height(x, z, false), ny = terrain.height(nx, nz, false);
                if (Math.abs(ny - y) / STEP > 0.55) {
                    break;
                }
                const level = terrain.waterLevelAt(nx, nz);
                if (level != NO_WATER && ny < level + 0.5) {
                    break;
                }
                if (terrain.townInfluence(nx, nz)) {
                    break;
                }
                lsWallLine(terrain, items, x, z, nx, nz, horizon);
                x = nx;
                z = nz;
            }
        }
    }
}

function lsFenceRails(items: LsItems, ax: number, ay: number, az: number, bx: number, by: number, bz: number,
    key: int, horizon: number): void {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const flat = hypot2(dx, dz);
    for (let r = 0; r < 2; r++) {
        const h = r == 0 ? 0.52 : 0.94;
        const jitter: int = r == 0 ? 327 : 328;
        const it = new SkItem();
        it.x = ax;
        it.y = ay + h + (hashFloat(key, 1, jitter) - 0.5) * 0.05;
        it.z = az;
        it.yaw = skAtan2(dx, dz);
        it.pitch = -skAtan2(dy + (hashFloat(key, 2, jitter + 7) - 0.5) * 0.05, flat);
        it.sz = hypot2(flat, dy);
        it.d0 = hashFloat(key, 3, jitter + 3);
        it.d1 = horizon;
        items.rails.push(it);
    }
}

/** Turns the corner and runs a few bays away from the line, falling lower as it goes. */
function lsFenceReturn(terrain: Terrain, items: LsItems, fx: number, fy: number, fz: number, side: int, n: int, horizon: number): void {
    let px = fx, py = fy, pz = fz;
    const bays: int = 4 + Math.floor(hashFloat(n, side, 331) * 4.0);
    for (let k = 1; k <= bays; k++) {
        const z = fz + (hashFloat(n + k, side, 332) - 0.5) * 0.5;
        const x = fx + side * k * FENCE_SPACING;
        const y = terrain.height(x, z, true);
        const level = terrain.waterLevelAt(x, z);
        if ((level != NO_WATER && y < level + 0.25) || Math.abs(y - py) > 1.1) {
            break;
        }
        lsFenceRails(items, px, py, pz, x, y, z, n * 31 + k + side, horizon);
        const it = new SkItem();
        it.x = x;
        it.y = y;
        it.z = z;
        it.yaw = Math.PI / 2.0 + (hashFloat(n + k, side, 333) - 0.5) * 0.3;
        it.roll = (hashFloat(n + k, side, 334) - 0.5) * 0.13;
        it.sx = k == bays ? 1.6 : 1.0;
        it.sz = k == bays ? 1.6 : 1.0;
        it.sy = k == bays ? 1.1 : 0.9 + hashFloat(n + k, side, 335) * 0.12;
        it.d0 = hashFloat(n + k, side, 336);
        it.d1 = horizon;
        items.posts.push(it);
        px = x;
        py = y;
        pz = z;
    }
}

/** Loose stones strewn along the foot of the ballast on both sides, in open country. */
function lsPlanToe(terrain: Terrain, items: LsItems, sample: SkGround, mesh: TerrainMesh, index: int, z0: number): void {
    const STEP = 0.5;
    const track = terrain.track;
    const columns = terrainColumns();
    const rowZ: number[] = [];
    const nc = columns.length;
    const nr: int = mesh.vertexCount / nc;
    for (let r = 0; r < nr; r++) {
        const rz: number = mesh.position[r * nc * 3 + 2];
        rowZ.push(rz);
    }
    for (let j = 0; j * STEP < CHUNK_LEN; j++) {
        const z = z0 + j * STEP;
        if (j % 16 == 0 && lsSpanNear(terrain, z + 5.0, 6.0)) {
            j += 15;
            continue;
        }
        for (let si = 0; si < 2; si++) {
            const side: int = si == 0 ? -1 : 1;
            const key = index * 4099 + j;
            const r1 = hashFloat(key, side, 701);
            const d = side * (3.12 + r1 * r1 * 1.45);
            const along = z + hashFloat(key, side, 702) * STEP;
            if (along >= z0 + CHUNK_LEN) {
                continue;
            }
            const fx = track.X(along);
            const it = new SkItem();
            it.x = fx + d;
            it.y = lsDrawnHeight(mesh, columns, rowZ, d, along - z0) + 0.006;
            it.z = along;
            it.yaw = hashFloat(key, side, 703) * Math.PI * 2.0;
            it.sx = 0.75 + hashFloat(key, side, 704) * 0.6;
            it.sy = 0.7 + hashFloat(key, side, 705) * 0.6;
            it.sz = 0.75 + hashFloat(key, side, 704) * 0.6;
            it.d0 = hashFloat(key, side, 706);
            it.d1 = sample.horizon(d, along);
            items.toe.push(it);
        }
    }
}

/** A farm's buildings, its walled yard (open toward the lane) and the bales stacked behind the barn. */
function lsPlanFarm(terrain: Terrain, items: LsItems, index: int, site: LsFarmSite): void {
    const a = site.attempt;
    const half = Math.PI / 2.0;
    lsPutFarm(terrain, items, index, site, lsFarmR(index, a, 5) < 0.6 ? 4 : 2, 0.0, 0.0, 0.0, 1.02, 6);
    lsPutFarm(terrain, items, index, site, 5, 13.5, 8.0, -half, 1.0, 8);
    if (lsFarmR(index, a, 10) < 0.55) {
        lsPutFarm(terrain, items, index, site, 5, -4.0, 21.0, Math.PI, 0.78, 11);
    }
    if (lsFarmR(index, a, 13) < 0.4) {
        lsPutFarm(terrain, items, index, site, 1, -14.0, 3.0, half, 0.92, 14);
    }
    const x = site.x, z = site.z, rx = site.rx, rz = site.rz, fx = site.fx, fz = site.fz;
    const corners: number[] = [-21.0, -7.0, 22.0, -7.0, 22.0, 27.0, -21.0, 27.0];
    const cx: number[] = [];
    const cz: number[] = [];
    for (let k = 0; k < 4; k++) {
        cx.push(x + rx * corners[k * 2] + fx * corners[k * 2 + 1]);
        cz.push(z + rz * corners[k * 2] + fz * corners[k * 2 + 1]);
    }
    for (let k = 0; k < 3; k++) {
        lsWallLineGap(terrain, items, cx[k], cz[k], cx[k + 1], cz[k + 1], k == 2 ? 0.18 : 0.0, -0.2);
    }
    for (let i = 0; i < 7; i++) {
        const along = 20.0 - (i % 4) * 1.35;
        const ahead = -1.0 + Math.floor(i / 4) * 1.5;
        const px = x + rx * along + fx * ahead, pz = z + rz * along + fz * ahead;
        const it = new SkItem();
        it.x = px;
        it.y = terrain.height(px, pz, true) - 0.1 + (i >= 4 ? 0.04 : 0.0);
        it.z = pz;
        it.yaw = site.base + (lsFarmR(index, a, 20 + i) - 0.5) * 0.3;
        it.sy = 0.93 + lsFarmR(index, a, 40 + i) * 0.12;
        it.d0 = lsFarmR(index, a, 30 + i);
        it.d1 = -0.2;
        if (i % 3 == 1) {
            items.oldBales.push(it);
        } else {
            items.bales.push(it);
        }
    }
}

/** One of a farm's buildings: house variant v, placed in the yard's frame, its seed and tint from the hash. */
function lsPutFarm(terrain: Terrain, items: LsItems, index: int, site: LsFarmSite, v: int, along: number, ahead: number,
    turn: number, scale: number, seedKey: int): void {
    const px = site.x + site.rx * along + site.fx * ahead, pz = site.z + site.rz * along + site.fz * ahead;
    const y = terrain.height(px, pz, true) - 0.05;
    const it = new SkItem();
    it.x = px;
    it.y = y;
    it.z = pz;
    it.yaw = site.base + turn;
    it.sx = scale;
    it.sy = scale;
    it.sz = scale;
    it.d0 = lsFarmR(index, site.attempt, seedKey);
    it.d1 = skHorizonTan(terrain, px, y + 4.0, pz);
    it.d3 = lsFarmR(index, site.attempt, seedKey + 1);
    if (v == 0) {
        items.farm0.push(it);
    } else if (v == 1) {
        items.farm1.push(it);
    } else if (v == 2) {
        items.farm2.push(it);
    } else if (v == 3) {
        items.farm3.push(it);
    } else if (v == 4) {
        items.farm4.push(it);
    } else {
        items.farm5.push(it);
    }
}

/** Walls follow the ground between two points (the original's wallLine with no gap). */
function lsWallLine(terrain: Terrain, items: LsItems, ax: number, az: number, bx: number, bz: number, horizon: number): void {
    lsWallLineGap(terrain, items, ax, az, bx, bz, 0.0, horizon);
}

/** wallLine: a gap (a share of the run) left open in its middle when gap > 0. */
function lsWallLineGap(terrain: Terrain, items: LsItems, ax: number, az: number, bx: number, bz: number, gap: number, horizon: number): void {
    const len = hypot2(bx - ax, bz - az);
    let n: int = Math.floor(len / 2.0 + 0.5);
    if (n < 1) {
        n = 1;
    }
    let hasPrev = false;
    let prevY = 0.0;
    for (let i = 0; i < n; i++) {
        const t0 = i / n, t1 = (i + 1) / n;
        if (gap > 0.0 && Math.abs((t0 + t1) / 2.0 - 0.5) < gap / 2.0) {
            hasPrev = false;
            continue;
        }
        const x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0;
        const x1 = ax + (bx - ax) * t1, z1 = az + (bz - az) * t1;
        const y0 = hasPrev ? prevY : terrain.height(x0, z0, false);
        const y1 = terrain.height(x1, z1, false);
        hasPrev = true;
        prevY = y1;
        const dx = x1 - x0, dz = z1 - z0, flat = hypot2(dx, dz);
        const key: int = Math.floor(x0 * 3.0 + z0 * 7.0 + 0.5);
        const it = new SkItem();
        it.x = (x0 + x1) / 2.0;
        it.y = (y0 + y1) / 2.0 - 0.15;
        it.z = (z0 + z1) / 2.0;
        it.yaw = skAtan2(dx, dz);
        it.pitch = -skAtan2(y1 - y0, flat);
        it.roll = (hashFloat(key, 61, 0) - 0.5) * 0.05;
        it.sz = hypot2(flat, y1 - y0) / 2.02;
        it.sy = 0.9 + hashFloat(key, 62, 0) * 0.16;
        it.sx = 0.94 + hashFloat(key, 63, 0) * 0.12;
        it.d0 = hashFloat(key, 64, 0);
        it.d1 = horizon;
        items.walls.push(it);
    }
}

/**
 * Where a chunk's farm stands, if it has one (lineside.js's planFarm): the attempt that found open ground,
 * the house's position and its frame (r: along the yard, f: toward the railway).
 */
@final
export class LsFarmSite {
    ok = false;
    attempt: int = 0;
    x = 0.0;
    z = 0.0;
    base = 0.0;
    rx = 0.0;
    rz = 0.0;
    fx = 0.0;
    fz = 0.0;
}

/** How many of the chunk's trees (local z) stand within radius of (x, z), counting no further than 2. */
function lsTreesNear(trees: number[], z0: number, x: number, z: number, radius: number): int {
    let n = 0;
    const lz = z - z0, r2 = radius * radius;
    for (let i = 0; i < trees.length; i += 8) {
        const dx = trees[i] - x, dz = trees[i + 2] - lz;
        if (dx * dx + dz * dz < r2) {
            n++;
            if (n > 1) {
                break;
            }
        }
    }
    return n;
}

/** Level, dry open ground away from towns and woods (lineside.js's openGround, as a test). */
function lsOpenGround(terrain: Terrain, x: number, z: number, d: number, reach: number): boolean {
    const h = terrain.height(x, z, false);
    const slope = Math.max(Math.max(Math.max(
        Math.abs(terrain.height(x + reach, z, false) - h), Math.abs(terrain.height(x - reach, z, false) - h)),
        Math.abs(terrain.height(x, z + reach, false) - h)), Math.abs(terrain.height(x, z - reach, false) - h)) / reach;
    if (slope > 0.11) {
        return false;
    }
    const offsets: number[] = [0.0, 0.0, reach * 2.0, 0.0, -reach * 2.0, 0.0, 0.0, reach * 2.0, 0.0, -reach * 2.0];
    for (let k = 0; k < 10; k += 2) {
        const ox = offsets[k], oz = offsets[k + 1];
        const level = terrain.waterLevelAt(x + ox, z + oz);
        if (level != NO_WATER && terrain.height(x + ox, z + oz, false) < level + 1.2) {
            return false;
        }
    }
    if (terrain.townInfluence(x, z)) {
        return false;
    }
    return terrain.forestAt(x, z, h, slope, d, terrain.biomeAt(z)) <= 0.28;
}

function lsFarmR(index: int, attempt: int, k: int): number {
    return hashFloat(index, attempt * 31 + k, 402);
}

/**
 * Sites chunk index's farm, if it has one, on open ground clear of its trees (the chunk's tree data before
 * any is cleared: TREE_STRIDE floats each, z local to z0). The planner and the tree clearing both use it.
 */
export function lsSiteFarm(terrain: Terrain, index: int, z0: number, trees: number[]): LsFarmSite {
    const site = new LsFarmSite();
    if (hashFloat(index, 401, 0) > 0.55) {
        return site;
    }
    const track = terrain.track;
    const town: number[] = [0.0, 0.0];
    for (let attempt = 0; attempt < 7; attempt++) {
        const sideSign = lsFarmR(index, attempt, 1) < 0.5 ? -1.0 : 1.0;
        const r2 = lsFarmR(index, attempt, 2);
        const d = sideSign * (52.0 + r2 * r2 * 230.0);
        const z = z0 + 30.0 + lsFarmR(index, attempt, 3) * 140.0;
        if (lsSpanNear(terrain, z, 90.0) || lsTownAt(terrain, z, 330.0, town)) {
            continue;
        }
        const x = track.X(z) + d;
        if (!lsOpenGround(terrain, x, z, d, 14.0) || lsTreesNear(trees, z0, x, z, 17.0) > 1) {
            continue;
        }
        // the house looks across its yard toward the railway
        const base = (sideSign > 0.0 ? -Math.PI / 2.0 : Math.PI / 2.0) + (lsFarmR(index, attempt, 4) - 0.5) * 1.1;
        const fx = skSin(base), fz = skCos(base);
        site.ok = true;
        site.attempt = attempt;
        site.x = x;
        site.z = z;
        site.base = base;
        site.fx = fx;
        site.fz = fz;
        site.rx = fz;
        site.rz = -fx;
        return site;
    }
    return site;
}
