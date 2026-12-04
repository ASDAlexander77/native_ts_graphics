// The Golden Line's houses: a port of the six cottage, house and barn prefabs of golden-line's
// src/structures/houses.js, with the parts of src/structures/buildkit.js they are made from
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
// Each prefab is built once and instanced, each instance taking its own render colour, brick batch,
// roof and paintwork. Local frame: front of the building toward +Z, ground at y = 0, foundations run
// down to -1.1. The meshes come out as the original's do, in the same order, to the bit.
// (The parish church is not ported yet.)

import { hypot2, hypot3 } from "./golden_line_world";
import {
    SkWriter, skBuiltWriter, skPaint, skSin, skCos, skTan,
    SKIP_TOP, SKIP_BOTTOM, SKIP_SIDE0,
    KIND_PLASTER, KIND_BRICK, KIND_ASHLAR, KIND_SLATE, KIND_TILE, KIND_PAINT, KIND_GLASS, KIND_IRON,
    KIND_TIMBER, KIND_RUST, KIND_COPING,
} from "./golden_line_structkit";

export const HS_HOUSE_COUNT: int = 6;
const HS_DEG = Math.PI / 180.0;

// window styles
const HS_SASH: int = 0;
const HS_CASEMENT: int = 1;
const HS_SMALL: int = 2;
const HS_SHOP: int = 3;

function hsMin(a: number, b: number): number {
    return a < b ? a : b;
}
function hsMax(a: number, b: number): number {
    return a > b ? a : b;
}

// ---------------------------------------------------------------- buildkit.js

/**
 * A wall face (wallFrame): origin at the middle of its foot, `yaw` turns its outward normal from +Z.
 * at(u, v, n): u along the wall (to the right seen from outside), v up, n out.
 */
@final
class HsFrame {
    ox: number;
    oy: number;
    oz: number;
    nx: number;
    nz: number;
    rx: number;
    rz: number;

    constructor(ox: number, oy: number, oz: number, yaw: number) {
        const s = skSin(yaw), c = skCos(yaw);
        this.ox = ox;
        this.oy = oy;
        this.oz = oz;
        this.nx = s;
        this.nz = c;
        this.rx = c;
        this.rz = -s;
    }

    /** Appends P(u, v, n) to out. */
    put(out: number[], u: number, v: number, n: number): void {
        out.push(this.ox + this.rx * u + this.nx * n);
        out.push(this.oy + v);
        out.push(this.oz + this.rz * u + this.nz * n);
    }

    at(u: number, v: number, n: number): number[] {
        const p: number[] = [];
        this.put(p, u, v, n);
        return p;
    }

    normal(): number[] {
        return [this.nx, 0.0, this.nz];
    }
}

/** The four walls of a block (houses.js's faces). */
@final
class HsFaces {
    front: HsFrame;
    back: HsFrame;
    right: HsFrame;
    left: HsFrame;

    constructor(cx: number, cz: number, sx: number, sz: number) {
        this.front = new HsFrame(cx, 0.0, cz + sz / 2.0, 0.0);
        this.back = new HsFrame(cx, 0.0, cz - sz / 2.0, Math.PI);
        this.right = new HsFrame(cx + sx / 2.0, 0.0, cz, Math.PI / 2.0);
        this.left = new HsFrame(cx - sx / 2.0, 0.0, cz, -Math.PI / 2.0);
    }
}

/** w.quad(a, b, c, d, normal, uvs) with points of 3; uvs 8 or empty. */
function hsQuad(w: SkWriter, a: number[], b: number[], c: number[], d: number[], n: number[], uvs: number[]): void {
    const q: number[] = [a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]];
    const none: number[] = [];
    w.quad(q, n, uvs, none);
}

/** A flat panel on a wall face. */
function hsPanel(w: SkWriter, F: HsFrame, u0: number, v0: number, u1: number, v1: number, n: number): void {
    const q: number[] = [];
    F.put(q, u0, v0, n);
    F.put(q, u1, v0, n);
    F.put(q, u1, v1, n);
    F.put(q, u0, v1, n);
    const none: number[] = [];
    w.quad(q, F.normal(), [u0, v0, u1, v0, u1, v1, u0, v1], none);
}

/** A block standing proud of a wall face from n0 to n1. */
function hsRelief(w: SkWriter, F: HsFrame, u0: number, v0: number, u1: number, v1: number, n0: number, n1: number): void {
    const b: number[] = [];
    F.put(b, u0, v0, n0);
    F.put(b, u1, v0, n0);
    F.put(b, u1, v0, n1);
    F.put(b, u0, v0, n1);
    const t: number[] = [];
    F.put(t, u0, v1, n0);
    F.put(t, u1, v1, n0);
    F.put(t, u1, v1, n1);
    F.put(t, u0, v1, n1);
    w.hexa(b, t, SKIP_SIDE0);
}

/** A window bar; depths are measured in front of the glass. */
function hsBar(w: SkWriter, F: HsFrame, a: number, b: number, c: number, d: number, n: number): void {
    hsRelief(w, F, a, b, c, d, 0.03, n + 0.045);
}

/** window_ with its defaults: stone 0xcfc3a6, frame 0xe6e0cf, a surround, frame mode 0. */
function hsWindow(w: SkWriter, F: HsFrame, u: number, v: number, width: number, height: number, style: int, id: int): void {
    hsWindowEx(w, F, u, v, width, height, style, id, true, 0xe6e0cf);
}

/**
 * A window. style sash (two sliding lights with glazing bars), casement (three side-hung lights),
 * small, shop. The glass sits just proud of the wall, deep-set between jambs, lintel and sill.
 */
function hsWindowEx(w: SkWriter, F: HsFrame, u: number, v: number, width: number, height: number, style: int, id: int,
    surround: boolean, frame: int): void {
    const stone: int = 0xcfc3a6;
    const frameMode: int = 0;
    const u0 = u - width / 2.0, u1 = u + width / 2.0, v0 = v, v1 = v + height;
    skPaint(w, KIND_GLASS, 0x2a333c, id, 0);
    hsPanel(w, F, u0, v0, u1, v1, 0.045);
    skPaint(w, KIND_PAINT, frame, 0, frameMode);
    const t = 0.062;
    hsBar(w, F, u0, v0, u0 + t, v1, 0.055);
    hsBar(w, F, u1 - t, v0, u1, v1, 0.055);
    hsBar(w, F, u0 + t, v0, u1 - t, v0 + t, 0.055);
    hsBar(w, F, u0 + t, v1 - t, u1 - t, v1, 0.055);
    const thin = 0.028;
    if (style == HS_SASH) {
        hsBar(w, F, u0 + t, v + height * 0.5 - 0.035, u1 - t, v + height * 0.5 + 0.035, 0.05);
        hsBar(w, F, u - thin / 2.0, v0 + t, u + thin / 2.0, v1 - t, 0.034);
        for (let k = 0; k < 2; k++) {
            const f = k == 0 ? 0.25 : 0.75;
            hsBar(w, F, u0 + t, v + height * f - thin / 2.0, u1 - t, v + height * f + thin / 2.0, 0.032);
        }
    } else if (style == HS_CASEMENT) {
        for (let k = 0; k < 2; k++) {
            const f = k == 0 ? -0.17 : 0.17;
            hsBar(w, F, u + width * f - 0.028, v0 + t, u + width * f + 0.028, v1 - t, 0.046);
        }
        hsBar(w, F, u0 + t, v + height * 0.66 - thin / 2.0, u1 - t, v + height * 0.66 + thin / 2.0, 0.032);
    } else if (style == HS_SMALL) {
        hsBar(w, F, u - thin / 2.0, v0 + t, u + thin / 2.0, v1 - t, 0.042);
        hsBar(w, F, u0 + t, v + height / 2.0 - thin / 2.0, u1 - t, v + height / 2.0 + thin / 2.0, 0.042);
    } else if (style == HS_SHOP) {
        for (let k = 0; k < 3; k++) {
            const f = k == 0 ? -0.25 : k == 1 ? 0.0 : 0.25;
            hsBar(w, F, u + width * f - thin / 2.0, v0 + t, u + width * f + thin / 2.0, v1 - t, 0.042);
        }
        hsBar(w, F, u0 + t, v + height * 0.72, u1 - t, v + height * 0.72 + 0.05, 0.042);
    }
    if (surround) {
        skPaint(w, KIND_COPING, stone, 0, 0);
        hsRelief(w, F, u0 - 0.13, v1, u1 + 0.13, v1 + 0.2, 0.0, 0.135);              // lintel
        hsRelief(w, F, u0 - 0.11, v0 - 0.11, u1 + 0.11, v0, 0.0, 0.175);            // sill
        hsRelief(w, F, u0 - 0.075, v0, u0, v1, 0.0, 0.115);                         // jambs
        hsRelief(w, F, u1, v0, u1 + 0.075, v1, 0.0, 0.115);
    }
}

/** A panelled door with a stone surround and an optional fanlight (and hood). */
function hsDoor(w: SkWriter, F: HsFrame, u: number, v: number, width: number, height: number, id: int, colour: int, mode: int,
    fanlight: boolean, hood: boolean): void {
    const stone: int = 0xcfc3a6;
    const u0 = u - width / 2.0, u1 = u + width / 2.0;
    skPaint(w, KIND_PAINT, colour, 0, mode);
    hsPanel(w, F, u0, v, u1, v + height, 0.045);
    for (let k = 0; k < 2; k++) {
        const side = k == 0 ? -1.0 : 1.0;
        const c = u + side * width * 0.23;
        hsRelief(w, F, c - width * 0.15, v + 0.18, c + width * 0.15, v + height * 0.42, 0.03, 0.075);
        hsRelief(w, F, c - width * 0.15, v + height * 0.5, c + width * 0.15, v + height - 0.18, 0.03, 0.075);
    }
    skPaint(w, KIND_IRON, 0x8a6a30, 0, 0);
    hsRelief(w, F, u + width * 0.05, v + height * 0.45, u + width * 0.11, v + height * 0.47, 0.03, 0.11);
    let top = v + height;
    if (fanlight) {
        skPaint(w, KIND_GLASS, 0x2a333c, id + 1, 0);
        hsPanel(w, F, u0, top, u1, top + 0.45, 0.045);
        skPaint(w, KIND_PAINT, 0xe6e0cf, 0, 0);
        hsRelief(w, F, u0, top - 0.04, u1, top + 0.05, 0.03, 0.1);
        for (let k = 0; k < 3; k++) {
            const f = k == 0 ? -0.25 : k == 1 ? 0.0 : 0.25;
            hsRelief(w, F, u + width * f - 0.015, top, u + width * f + 0.015, top + 0.45, 0.03, 0.082);
        }
        top += 0.45;
    }
    skPaint(w, KIND_COPING, stone, 0, 0);
    hsRelief(w, F, u0 - 0.17, top, u1 + 0.17, top + 0.22, 0.0, 0.12);
    hsRelief(w, F, u0 - 0.13, v - 0.02, u0, top, 0.0, 0.13);
    hsRelief(w, F, u1, v - 0.02, u1 + 0.13, top, 0.0, 0.13);
    hsRelief(w, F, u0 - 0.2, v - 0.22, u1 + 0.2, v - 0.02, 0.0, 0.34);            // step
    if (hood) {
        skPaint(w, KIND_SLATE, 0x565c66, 0, 3);
        const a = F.at(u0 - 0.35, top + 0.28, 0.0), b = F.at(u1 + 0.35, top + 0.28, 0.0);
        const c = F.at(u1 + 0.35, top + 0.14, 0.72), d = F.at(u0 - 0.35, top + 0.14, 0.72);
        hsQuad(w, a, b, c, d, [F.nx * 0.2, 0.98, F.nz * 0.2], []);
        hsQuad(w, a, b, c, d, [-F.nx * 0.2, -0.98, -F.nz * 0.2], []);
        skPaint(w, KIND_PAINT, 0xddd6c4, 0, 0);
        for (let k = 0; k < 2; k++) {
            const s = k == 0 ? u0 - 0.28 : u1 + 0.28;
            w.beam(F.at(s, top - 0.25, 0.02), F.at(s, top + 0.12, 0.62), 0.06, 0.06, 0);
        }
    }
}

/** Plain rectangular walls of a block centred at (cx, cz). */
function hsWalls(w: SkWriter, cx: number, cz: number, sx: number, sz: number, y0: number, y1: number): void {
    const x0 = cx - sx / 2.0, x1 = cx + sx / 2.0, z0 = cz - sz / 2.0, z1 = cz + sz / 2.0;
    w.box(x0, y0, z0, x1, y1, z1, SKIP_TOP | SKIP_BOTTOM);
}

/** Stone quoins up the four corners of a block. */
function hsQuoins(w: SkWriter, cx: number, cz: number, sx: number, sz: number, y0: number, y1: number, hex: int): void {
    skPaint(w, KIND_COPING, hex, 0, 0);
    for (let ii = 0; ii < 2; ii++) {
        const i = ii == 0 ? -1.0 : 1.0;
        for (let jj = 0; jj < 2; jj++) {
            const j = jj == 0 ? -1.0 : 1.0;
            let y = y0;
            for (let k = 0; y < y1 - 0.2; k++) {
                const h = hsMin(0.3, y1 - y);
                const odd = k % 2 != 0;
                const a = odd ? 0.46 : 0.28, b = odd ? 0.28 : 0.46;
                const x = cx + (i * sx) / 2.0, z = cz + (j * sz) / 2.0;
                w.box(hsMin(x + i * 0.035, x - i * a), y, hsMin(z + j * 0.035, z - j * b),
                    hsMax(x + i * 0.035, x - i * a), y + h - 0.02, hsMax(z + j * 0.035, z - j * b), 0);
                y += h;
            }
        }
    }
}

/** gableRoof's options, with its defaults. */
@final
class HsRoof {
    cx: number;
    cz: number;
    sx: number;
    sz: number;
    eaves: number;
    pitch: number;
    alongX = true;
    over = 0.32;
    verge = 0.28;
    kind: int = KIND_SLATE;
    colour: int = 0x545a64;
    mode: int = 3;
    hasGable = false;
    gableKind: int = 0;
    gableColour: int = 0;
    gableMode: int = 0;
    barge: int = 0xe3ddcc;
    finial = false;
    ridge: int = 0x7a4a38;
    gutter = true;

    constructor(cx: number, cz: number, sx: number, sz: number, eaves: number, pitch: number) {
        this.cx = cx;
        this.cz = cz;
        this.sx = sx;
        this.sz = sz;
        this.eaves = eaves;
        this.pitch = pitch;
    }

    gable(kind: int, colour: int, mode: int): void {
        this.hasGable = true;
        this.gableKind = kind;
        this.gableColour = colour;
        this.gableMode = mode;
    }

    roof(kind: int, colour: int): void {
        this.kind = kind;
        this.colour = colour;
    }

    /** (a along ridge, b across, y) -> local */
    q(a: number, b: number, y: number): number[] {
        return this.alongX ? [this.cx + a, y, this.cz + b] : [this.cx + b, y, this.cz + a];
    }
    n(a: number, b: number, y: number): number[] {
        return this.alongX ? [a, y, b] : [b, y, a];
    }
}

/**
 * Gable roof over a block. alongX: the ridge runs along x. Writes the two slopes with thickness at the
 * verges and eaves, the gable triangles, ridge tiles, bargeboards and gutters. Returns the ridge height.
 */
function hsGableRoof(w: SkWriter, r: HsRoof): number {
    const length = r.alongX ? r.sx : r.sz, span = r.alongX ? r.sz : r.sx;
    const half = span / 2.0;
    const rise = half * skTan(r.pitch);
    const ridgeY = r.eaves + rise;
    const eaves = r.eaves;
    if (r.hasGable) {
        skPaint(w, r.gableKind, r.gableColour, 0, r.gableMode);
        for (let k = 0; k < 2; k++) {
            const e = k == 0 ? -1.0 : 1.0;
            const a = (e * length) / 2.0;
            const p0 = r.q(a, -half, eaves), p1 = r.q(a, half, eaves), p2 = r.q(a, 0.0, ridgeY);
            const nn = r.n(e, 0.0, 0.0);
            w.poly([p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]], nn[0], nn[1], nn[2],
                [-half, eaves, half, eaves, 0.0, ridgeY]);
        }
    }
    const eb = half + r.over, ey = eaves - r.over * skTan(r.pitch);
    const la = length / 2.0 + r.verge;
    const slopeLen = hypot2(eb, ridgeY - ey);
    const ny = skCos(r.pitch), nb = skSin(r.pitch);
    const TH = 0.13;
    for (let k = 0; k < 2; k++) {
        const s = k == 0 ? -1.0 : 1.0;
        skPaint(w, r.kind, r.colour, 0, r.mode);
        hsQuad(w, r.q(-la, s * eb, ey + TH), r.q(la, s * eb, ey + TH), r.q(la, 0.0, ridgeY + TH), r.q(-la, 0.0, ridgeY + TH),
            r.n(0.0, s * nb, ny), [-la * s, 0.0, la * s, 0.0, la * s, slopeLen, -la * s, slopeLen]);
        // underside, eaves edge and verges
        skPaint(w, KIND_TIMBER, 0x6a5a48, 0, 0);
        hsQuad(w, r.q(-la, s * eb, ey), r.q(la, s * eb, ey), r.q(la, 0.0, ridgeY), r.q(-la, 0.0, ridgeY), r.n(0.0, -s * nb, -ny), []);
        skPaint(w, KIND_PAINT, r.barge, 0, 0);
        hsQuad(w, r.q(-la, s * eb, ey), r.q(la, s * eb, ey), r.q(la, s * eb, ey + TH), r.q(-la, s * eb, ey + TH), r.n(0.0, s, 0.0), []);
        for (let m = 0; m < 2; m++) {
            const e = m == 0 ? -1.0 : 1.0;
            const a = e * la;
            hsQuad(w, r.q(a, s * eb, ey - 0.07), r.q(a, 0.0, ridgeY - 0.07), r.q(a, 0.0, ridgeY + TH), r.q(a, s * eb, ey + TH),
                r.n(e, 0.0, 0.0), []);
        }
        if (r.gutter) {
            skPaint(w, KIND_IRON, 0x23262a, 0, 0);
            w.beam(r.q(-la, s * (eb + 0.04), ey + 0.01), r.q(la, s * (eb + 0.04), ey + 0.01), 0.11, 0.09, 0);
            w.beam(r.q(length / 2.0 - 0.1, s * (half + 0.07), ey), r.q(length / 2.0 - 0.1, s * (half + 0.07), 0.1), 0.075, 0.075, 0);
        }
    }
    skPaint(w, KIND_TILE, r.ridge, 0, 0);
    w.beam(r.q(-la, 0.0, ridgeY + TH + 0.02), r.q(la, 0.0, ridgeY + TH + 0.02), 0.24, 0.15, 0);
    if (r.finial) {
        skPaint(w, KIND_PAINT, r.barge, 0, 0);
        for (let k = 0; k < 2; k++) {
            const e = k == 0 ? -1.0 : 1.0;
            const a = e * (la - 0.04);
            w.beam(r.q(a, 0.0, ridgeY - 0.35), r.q(a, 0.0, ridgeY + 0.75), 0.085, 0.085, 0);
            w.beam(r.q(a, 0.0, ridgeY + 0.75), r.q(a, 0.0, ridgeY + 0.98), 0.04, 0.04, 0);
        }
    }
    return ridgeY;
}

/** A brick stack with a stone oversail and terracotta pots (depth 0.5). */
function hsChimney(w: SkWriter, x: number, y0: number, z: number, alongX: boolean, width: number, height: number, pots: int, brick: int): void {
    const depth = 0.5;
    const sx = alongX ? width : depth, sz = alongX ? depth : width;
    skPaint(w, KIND_BRICK, brick, 0, 0);
    w.box(x - sx / 2.0, y0 - 1.1, z - sz / 2.0, x + sx / 2.0, y0 + height, z + sz / 2.0, SKIP_BOTTOM);
    skPaint(w, KIND_COPING, 0xb8ab90, 0, 0);
    w.box(x - sx / 2.0 - 0.07, y0 + height - 0.24, z - sz / 2.0 - 0.07, x + sx / 2.0 + 0.07, y0 + height - 0.12, z + sz / 2.0 + 0.07, 0);
    w.box(x - sx / 2.0 - 0.05, y0 + height, z - sz / 2.0 - 0.05, x + sx / 2.0 + 0.05, y0 + height + 0.09, z + sz / 2.0 + 0.05, 0);
    skPaint(w, KIND_TILE, 0xb0603c, 0, 0);
    const np: number = pots;
    for (let i = 0; i < pots; i++) {
        const fi: number = i;
        const o = (fi - (np - 1.0) / 2.0) * (width / (np + 0.3));
        const px = alongX ? x + o : x, pz = alongX ? z : z + o;
        w.cylinder(px, y0 + height + 0.09, pz, 0.12, 0.095, 0.36, 7, true, false, true, 0.0);
    }
}

function hsLift(p: number[]): number[] {
    return [p[0], p[1] + 0.11, p[2]];
}

/** A lean-to roof plane from a high edge to a low edge, with underside and fascia. */
function hsLeanTo(w: SkWriter, hiA: number[], hiB: number[], loB: number[], loA: number[], kind: int, colour: int, mode: int): void {
    const ax = hiB[0] - hiA[0], ay = hiB[1] - hiA[1], az = hiB[2] - hiA[2];
    const bx = loA[0] - hiA[0], by = loA[1] - hiA[1], bz = loA[2] - hiA[2];
    // THREE.Vector3.normalize: divideScalar(length || 1), a multiply by the reciprocal
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    let l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l == 0.0) {
        l = 1.0;
    }
    const inv = 1.0 / l;
    nx *= inv;
    ny *= inv;
    nz *= inv;
    if (ny < 0.0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
    }
    const len = hypot3(ax, ay, az), drop = hypot3(bx, by, bz);
    skPaint(w, kind, colour, 0, mode);
    hsQuad(w, hsLift(loA), hsLift(loB), hsLift(hiB), hsLift(hiA), [nx, ny, nz], [0.0, 0.0, len, 0.0, len, drop, 0.0, drop]);
    skPaint(w, KIND_TIMBER, 0x6a5a48, 0, 0);
    hsQuad(w, loA, loB, hiB, hiA, [-nx, -ny, -nz], [0.0, 0.0, len, 0.0, len, drop, 0.0, drop]);
    // fascia board along the low edge, facing away from the wall the roof leans on
    skPaint(w, KIND_PAINT, 0xe3ddcc, 0, 0);
    const ox = loA[0] - hiA[0], oz = loA[2] - hiA[2];
    let ol = hypot2(ox, oz);
    if (ol == 0.0) {
        ol = 1.0;
    }
    hsQuad(w, loA, loB, hsLift(loB), hsLift(loA), [ox / ol, 0.0, oz / ol], []);
}

// ---------------------------------------------------------------- houses.js

function hsPlinth(w: SkWriter, cx: number, cz: number, sx: number, sz: number, hex: int): void {
    skPaint(w, KIND_ASHLAR, hex, 0, 0);
    w.box(cx - sx / 2.0 - 0.06, -1.15, cz - sz / 2.0 - 0.06, cx + sx / 2.0 + 0.06, 0.3, cz + sz / 2.0 + 0.06, SKIP_BOTTOM);
}

/** Brick two-storey cottage, slate roof, a chimney on each gable. */
function hsBrickCottage(w: SkWriter): void {
    const sx = 8.0, sz = 5.6, eaves = 4.9;
    skPaint(w, KIND_BRICK, 0x93503a, 0, 2);
    hsWalls(w, 0.0, 0.0, sx, sz, 0.0, eaves);
    hsPlinth(w, 0.0, 0.0, sx, sz, 0x857c6d);
    const F = new HsFaces(0.0, 0.0, sx, sz);
    hsDoor(w, F.front, 0.0, 0.12, 1.05, 2.1, 1, 0x2c4a38, 4, true, true);
    let id: int = 3;
    for (let k = 0; k < 2; k++) {
        hsWindow(w, F.front, k == 0 ? -2.55 : 2.55, 0.85, 1.15, 1.45, HS_SASH, id++);
    }
    for (let k = 0; k < 3; k++) {
        hsWindow(w, F.front, k == 0 ? -2.55 : k == 1 ? 0.0 : 2.55, 3.15, 1.05, 1.32, HS_SASH, id++);
    }
    for (let k = 0; k < 2; k++) {
        const u = k == 0 ? -2.2 : 2.2;
        hsWindow(w, F.back, u, 0.9, 1.0, 1.25, HS_CASEMENT, id++);
        hsWindow(w, F.back, u, 3.15, 0.95, 1.2, HS_SASH, id++);
    }
    hsWindow(w, F.right, 0.9, 3.2, 0.78, 1.05, HS_SMALL, id++);
    hsWindow(w, F.left, -0.9, 1.0, 0.78, 1.05, HS_SMALL, id++);
    skPaint(w, KIND_COPING, 0xbfae8c, 0, 0);
    hsRelief(w, F.front, -sx / 2.0, 2.72, sx / 2.0, 2.86, 0.0, 0.05);
    hsRelief(w, F.back, -sx / 2.0, 2.72, sx / 2.0, 2.86, 0.0, 0.05);
    const r = new HsRoof(0.0, 0.0, sx, sz, eaves, 40.0 * HS_DEG);
    r.gable(KIND_BRICK, 0x93503a, 2);
    const ridge = hsGableRoof(w, r);
    for (let k = 0; k < 2; k++) {
        hsChimney(w, k == 0 ? -3.55 : 3.55, ridge, 0.0, false, 0.95, 1.25, 3, 0x8c4a33);
    }
}

/** Low rendered cottage with a steep tiled roof and two dormers. */
function hsRenderCottage(w: SkWriter): void {
    const sx = 7.2, sz = 5.4, eaves = 3.05, pitch = 50.0 * HS_DEG;
    skPaint(w, KIND_PLASTER, 0xe4dccb, 0, 1);
    hsWalls(w, 0.0, 0.0, sx, sz, 0.0, eaves);
    hsPlinth(w, 0.0, 0.0, sx, sz, 0x6f675b);
    const F = new HsFaces(0.0, 0.0, sx, sz);
    hsDoor(w, F.front, -0.8, 0.12, 1.0, 1.95, 1, 0x2c4a38, 4, false, true);
    hsWindowEx(w, F.front, 1.65, 0.95, 1.5, 1.15, HS_CASEMENT, 2, false, 0x2f4a3a);
    hsWindowEx(w, F.front, -2.65, 0.95, 0.95, 1.1, HS_CASEMENT, 3, false, 0x2f4a3a);
    skPaint(w, KIND_TIMBER, 0x4a3b2e, 0, 0);
    for (let k = 0; k < 2; k++) {
        const u = k == 0 ? 1.65 : -2.65, half = k == 0 ? 0.85 : 0.58;
        hsRelief(w, F.front, u - half, 2.12, u + half, 2.28, 0.0, 0.1);
        hsRelief(w, F.front, u - half, 0.8, u + half, 0.93, 0.0, 0.13);
    }
    hsWindow(w, F.back, 1.5, 0.95, 1.3, 1.1, HS_CASEMENT, 4);
    hsWindow(w, F.back, -1.7, 0.95, 1.0, 1.1, HS_CASEMENT, 5);
    hsWindow(w, F.right, 0.0, 3.3, 0.8, 0.95, HS_SMALL, 6);
    hsWindow(w, F.left, 0.7, 1.0, 0.8, 0.95, HS_SMALL, 7);
    const r = new HsRoof(0.0, 0.0, sx, sz, eaves, pitch);
    r.roof(KIND_TILE, 0xa0553a);
    r.gable(KIND_PLASTER, 0xe4dccb, 1);
    const ridge = hsGableRoof(w, r);
    let id: int = 8;
    for (let k = 0; k < 2; k++) {
        const x = k == 0 ? -1.75 : 1.75;
        const zf = 1.95;
        const y0 = eaves + (sz / 2.0 - zf) * skTan(pitch) - 0.1, y1 = y0 + 1.15;
        skPaint(w, KIND_PLASTER, 0xe4dccb, 0, 1);
        w.box(x - 0.65, y0, zf - 1.25, x + 0.65, y1, zf, SKIP_BOTTOM | SKIP_TOP);
        const df = new HsFrame(x, 0.0, zf, 0.0);
        hsWindowEx(w, df, 0.0, y0 + 0.2, 0.85, 0.8, HS_CASEMENT, id++, false, 0xe6e0cf);
        const d = new HsRoof(x, zf - 0.62, 1.3, 1.25, y1, 46.0 * HS_DEG);
        d.alongX = false;
        d.over = 0.18;
        d.verge = 0.2;
        d.roof(KIND_TILE, 0xa0553a);
        d.gable(KIND_PLASTER, 0xe4dccb, 1);
        d.gutter = false;
        hsGableRoof(w, d);
    }
    hsChimney(w, 2.9, ridge, 0.0, false, 0.8, 0.95, 2, 0x8a4a35);
}

/** Stone cottage with quoins and a gabled porch. */
function hsStoneCottage(w: SkWriter): void {
    const sx = 7.6, sz = 5.6, eaves = 4.5;
    skPaint(w, KIND_ASHLAR, 0x9b8f7a, 0, 0);
    hsWalls(w, 0.0, 0.0, sx, sz, 0.0, eaves);
    hsPlinth(w, 0.0, 0.0, sx, sz, 0x857c6d);
    hsQuoins(w, 0.0, 0.0, sx, sz, 0.3, eaves - 0.05, 0xc0b296);
    const F = new HsFaces(0.0, 0.0, sx, sz);
    let id: int = 3;
    for (let k = 0; k < 2; k++) {
        hsWindow(w, F.front, k == 0 ? -2.3 : 2.3, 0.9, 1.1, 1.4, HS_SASH, id++);
    }
    for (let k = 0; k < 3; k++) {
        hsWindow(w, F.front, k == 0 ? -2.3 : k == 1 ? 0.0 : 2.3, 2.95, 1.0, 1.15, HS_SASH, id++);
    }
    for (let k = 0; k < 2; k++) {
        hsWindow(w, F.back, k == 0 ? -2.0 : 2.0, 2.95, 0.95, 1.15, HS_SASH, id++);
    }
    hsWindow(w, F.back, 1.6, 0.9, 1.2, 1.3, HS_SASH, id++);
    hsWindow(w, F.right, 0.0, 3.0, 0.75, 1.0, HS_SMALL, id++);
    // porch
    hsDoor(w, F.front, 0.0, 0.12, 1.0, 2.0, 1, 0x6d2621, 4, false, false);
    skPaint(w, KIND_TIMBER, 0x57432f, 0, 0);
    for (let k = 0; k < 2; k++) {
        const x = k == 0 ? -0.82 : 0.82;
        w.box(x - 0.07, -0.3, sz / 2.0 + 1.0, x + 0.07, 2.35, sz / 2.0 + 1.14, 0);
    }
    skPaint(w, KIND_ASHLAR, 0x8f8573, 0, 0);
    for (let k = 0; k < 2; k++) {
        const x = k == 0 ? -0.9 : 0.78;
        w.box(x, -0.5, sz / 2.0, x + 0.12, 0.85, sz / 2.0 + 1.08, 0);
    }
    const p = new HsRoof(0.0, sz / 2.0 + 0.6, 1.75, 1.2, 2.35, 42.0 * HS_DEG);
    p.alongX = false;
    p.over = 0.16;
    p.verge = 0.2;
    p.gable(KIND_PAINT, 0xdcd3bf, 0);
    p.finial = true;
    p.gutter = false;
    hsGableRoof(w, p);
    const r = new HsRoof(0.0, 0.0, sx, sz, eaves, 38.0 * HS_DEG);
    r.gable(KIND_ASHLAR, 0x9b8f7a, 0);
    const ridge = hsGableRoof(w, r);
    for (let k = 0; k < 2; k++) {
        hsChimney(w, k == 0 ? -3.3 : 3.3, ridge, 0.0, false, 0.9, 1.05, 2, 0x877d6c);
    }
}

/** L-shaped house: a gabled wing stepping forward, render under tiles. */
function hsWingHouse(w: SkWriter): void {
    const mcx = 0.0, mcz = -0.9, msx = 8.2, msz = 5.0, meaves = 4.7;
    const wcx = -2.15, wcz = 2.45, wsx = 3.8, wsz = 2.4, weaves = 4.7;
    skPaint(w, KIND_PLASTER, 0xd9c7a0, 0, 1);
    hsWalls(w, mcx, mcz, msx, msz, 0.0, meaves);
    hsWalls(w, wcx, wcz - 0.4, wsx, wsz + 0.8, 0.0, weaves);
    hsPlinth(w, mcx, mcz, msx, msz, 0x857c6d);
    hsPlinth(w, wcx, wcz, wsx, wsz, 0x857c6d);
    const wf = new HsFrame(wcx, 0.0, wcz + wsz / 2.0, 0.0);
    hsWindow(w, wf, 0.0, 0.85, 1.7, 1.5, HS_CASEMENT, 2);
    hsWindow(w, wf, 0.0, 3.0, 1.35, 1.25, HS_SASH, 3);
    const mf = new HsFrame(mcx, 0.0, mcz + msz / 2.0, 0.0);
    hsDoor(w, mf, 0.75, 0.12, 1.05, 2.1, 4, 0x2c4a38, 4, true, true);
    hsWindow(w, mf, 2.85, 0.9, 1.1, 1.4, HS_SASH, 6);
    hsWindow(w, mf, 0.75, 3.1, 0.9, 1.15, HS_SASH, 7);
    hsWindow(w, mf, 2.85, 3.1, 1.05, 1.25, HS_SASH, 8);
    const F = new HsFaces(mcx, mcz, msx, msz);
    let id: int = 9;
    for (let k = 0; k < 3; k++) {
        const u = k == 0 ? -2.4 : k == 1 ? 0.2 : 2.4;
        hsWindow(w, F.back, u, 3.1, 0.95, 1.2, HS_SASH, id++);
        hsWindow(w, F.back, u, 0.9, 0.95, 1.2, HS_SASH, id++);
    }
    hsWindow(w, F.right, 0.5, 1.0, 0.85, 1.15, HS_SMALL, id++);
    const r = new HsRoof(mcx, mcz, msx, msz, meaves, 40.0 * HS_DEG);
    r.roof(KIND_TILE, 0x9a5038);
    r.gable(KIND_PLASTER, 0xd9c7a0, 1);
    const ridge = hsGableRoof(w, r);
    const g = new HsRoof(wcx, wcz - 1.1, wsx, wsz + 2.2, weaves, 44.0 * HS_DEG);
    g.alongX = false;
    g.over = 0.28;
    g.roof(KIND_TILE, 0x9a5038);
    g.gable(KIND_PLASTER, 0xd9c7a0, 1);
    g.finial = true;
    hsGableRoof(w, g);
    hsChimney(w, 3.4, ridge, mcz, false, 0.95, 1.2, 3, 0x8c4a33);
    hsChimney(w, -0.2, ridge, mcz, true, 0.85, 1.0, 2, 0x8c4a33);
}

/** A broad stone farmhouse with a lean-to dairy. */
function hsFarmhouse(w: SkWriter): void {
    const sx = 9.6, sz = 6.2, eaves = 5.15;
    skPaint(w, KIND_ASHLAR, 0xa3967e, 0, 0);
    hsWalls(w, -0.8, 0.0, sx, sz, 0.0, eaves);
    hsPlinth(w, -0.8, 0.0, sx, sz, 0x857c6d);
    hsQuoins(w, -0.8, 0.0, sx, sz, 0.3, eaves - 0.05, 0xc6b694);
    const F = new HsFaces(-0.8, 0.0, sx, sz);
    let id: int = 3;
    hsDoor(w, F.front, 0.0, 0.14, 1.15, 2.2, 1, 0x233a5e, 4, true, false);
    for (let k = 0; k < 4; k++) {
        const u = k == 0 ? -3.35 : k == 1 ? -1.75 : k == 2 ? 1.75 : 3.35;
        hsWindow(w, F.front, u, 0.9, 1.0, 1.55, HS_SASH, id++);
    }
    for (let k = 0; k < 5; k++) {
        const u = k == 0 ? -3.35 : k == 1 ? -1.75 : k == 2 ? 0.0 : k == 3 ? 1.75 : 3.35;
        hsWindow(w, F.front, u, 3.3, 0.95, 1.35, HS_SASH, id++);
    }
    for (let k = 0; k < 3; k++) {
        const u = k == 0 ? -3.0 : k == 1 ? 0.0 : 3.0;
        hsWindow(w, F.back, u, 3.3, 0.9, 1.25, HS_SASH, id++);
        hsWindow(w, F.back, u, 0.95, 0.9, 1.25, HS_SASH, id++);
    }
    hsWindow(w, F.left, 0.9, 3.35, 0.8, 1.15, HS_SASH, id++);
    hsWindow(w, F.left, -0.9, 1.0, 0.8, 1.15, HS_SASH, id++);
    const r = new HsRoof(-0.8, 0.0, sx, sz, eaves, 36.0 * HS_DEG);
    r.gable(KIND_ASHLAR, 0xa3967e, 0);
    const ridge = hsGableRoof(w, r);
    for (let k = 0; k < 3; k++) {
        const x = k == 0 ? -5.1 : k == 1 ? -0.8 : 3.5;
        hsChimney(w, x, ridge, 0.0, false, 1.0, 1.15, 3, 0x8b8070);
    }
    // dairy
    const x0 = 4.0, x1 = 6.9;
    skPaint(w, KIND_ASHLAR, 0x948874, 0, 0);
    w.box(x0, -1.1, -2.9, x1, 2.35, 2.2, SKIP_BOTTOM | SKIP_TOP);
    for (let k = 0; k < 2; k++) {
        const z = k == 0 ? -2.9 : 2.2;
        const none: number[] = [];
        w.poly([x0, 2.35, z, x1, 2.35, z, x0, 3.45, z], 0.0, 0.0, z > 0.0 ? 1.0 : -1.0, none);
    }
    hsLeanTo(w, [x0, 3.5, -3.1], [x0, 3.5, 2.4], [x1 + 0.35, 2.28, 2.4], [x1 + 0.35, 2.28, -3.1], KIND_SLATE, 0x545a64, 3);
    const df = new HsFrame(5.45, 0.0, 2.2, 0.0);
    hsDoor(w, df, -0.55, 0.05, 0.95, 1.9, 30, 0x3b3028, 0, false, false);
    hsWindow(w, df, 0.75, 1.0, 0.75, 0.75, HS_SMALL, 31);
}

/** A weatherboarded barn with tall double doors. */
function hsBarn(w: SkWriter): void {
    const sx = 11.4, sz = 6.2, eaves = 3.75;
    skPaint(w, KIND_TIMBER, 0x5c4331, 0, 0);
    hsWalls(w, 0.0, 0.0, sx, sz, 0.75, eaves);
    skPaint(w, KIND_ASHLAR, 0x8a7f6c, 0, 0);
    w.box(-sx / 2.0 - 0.1, -1.15, -sz / 2.0 - 0.1, sx / 2.0 + 0.1, 0.8, sz / 2.0 + 0.1, SKIP_BOTTOM);
    const F = new HsFaces(0.0, 0.0, sx, sz);
    skPaint(w, KIND_TIMBER, 0x2f241b, 0, 0);
    hsPanel(w, F.front, -0.35, 0.05, 3.05, 3.25, 0.13);
    skPaint(w, KIND_PAINT, 0xcfc4ac, 0, 0);
    hsRelief(w, F.front, -0.45, 3.25, 3.15, 3.4, 0.1, 0.18);
    hsRelief(w, F.front, -0.45, 0.05, -0.33, 3.25, 0.1, 0.18);
    hsRelief(w, F.front, 3.03, 0.05, 3.15, 3.25, 0.1, 0.18);
    hsRelief(w, F.front, 1.31, 0.05, 1.39, 3.25, 0.1, 0.18);
    skPaint(w, KIND_IRON, 0x1d1c1b, 0, 0);
    for (let k = 0; k < 2; k++) {
        const v = k == 0 ? 0.55 : 2.6;
        hsRelief(w, F.front, -0.35, v, 0.85, v + 0.08, 0.13, 0.17);
        hsRelief(w, F.front, 1.85, v, 3.05, v + 0.08, 0.13, 0.17);
    }
    skPaint(w, KIND_TIMBER, 0x33271d, 0, 0);
    hsRelief(w, F.front, -3.75, 0.8, -2.65, 2.65, 0.01, 0.07);
    hsWindowEx(w, F.front, -4.75, 1.7, 0.7, 0.6, HS_SMALL, 2, false, 0xe6e0cf);
    hsWindowEx(w, F.front, 4.4, 1.7, 0.7, 0.6, HS_SMALL, 3, false, 0xe6e0cf);
    for (let k = 0; k < 3; k++) {
        const u = k == 0 ? -3.2 : k == 1 ? 0.0 : 3.2;
        skPaint(w, KIND_IRON, 0x15130f, 0, 0);
        hsRelief(w, F.back, u - 0.09, 1.7, u + 0.09, 2.8, 0.0, 0.03);
    }
    const r = new HsRoof(0.0, 0.0, sx, sz, eaves, 40.0 * HS_DEG);
    r.roof(KIND_TILE, 0x8b4a35);
    r.over = 0.45;
    r.verge = 0.35;
    r.barge = 0x4a3a2c;
    r.gable(KIND_TIMBER, 0x5c4331, 0);
    hsGableRoof(w, r);
    skPaint(w, KIND_TIMBER, 0x31261c, 0, 0);
    hsRelief(w, F.right, -0.65, 3.9, 0.65, 5.05, 0.0, 0.05);
    // a cart shed along one end
    hsLeanTo(w, [-sx / 2.0, 3.2, -3.0], [-sx / 2.0, 3.2, 3.0], [-sx / 2.0 - 2.6, 2.25, 3.0], [-sx / 2.0 - 2.6, 2.25, -3.0], KIND_RUST, 0x7a4a34, 0);
    skPaint(w, KIND_TIMBER, 0x4a3827, 0, 0);
    for (let k = 0; k < 3; k++) {
        const z = k == 0 ? -2.8 : k == 1 ? 0.0 : 2.8;
        w.box(-sx / 2.0 - 2.45, -0.6, z - 0.07, -sx / 2.0 - 2.31, 2.3, z + 0.07, 0);
    }
}

/** Prefab v (0..HS_HOUSE_COUNT - 1, createHousePrefabs's order) as a built writer. */
export function hsHousePrefab(v: int): SkWriter {
    const w = skBuiltWriter();
    if (v == 0) {
        hsBrickCottage(w);
    } else if (v == 1) {
        hsRenderCottage(w);
    } else if (v == 2) {
        hsStoneCottage(w);
    } else if (v == 3) {
        hsWingHouse(w);
    } else if (v == 4) {
        hsFarmhouse(w);
    } else {
        hsBarn(w);
    }
    return w;
}
