// The Golden Line's houses: a port of the six cottage, house and barn prefabs of golden-line's
// src/structures/houses.js, with the parts of src/structures/buildkit.js they are made from
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
// Each prefab is built once and instanced, each instance taking its own render colour, brick batch,
// roof and paintwork. Local frame: front of the building toward +Z, ground at y = 0, foundations run
// down to -1.1. The parish church (written into a merged writer) and its clock faces are here too.
// The meshes come out as the original's do, in the same order, to the bit.

import { hypot2, hypot3 } from "./golden_line_world";
import {
    SkWriter, skBuiltWriter, skPaint, skSin, skCos, skTan,
    SKIP_TOP, SKIP_BOTTOM, SKIP_SIDE0,
    KIND_PLASTER, KIND_BRICK, KIND_ASHLAR, KIND_SLATE, KIND_TILE, KIND_PAINT, KIND_GLASS, KIND_IRON,
    KIND_TIMBER, KIND_RUST, KIND_COPING, KIND_WHITE, KIND_LEAD,
} from "./golden_line_structkit";

export const HS_HOUSE_COUNT: int = 6;
const HS_DEG = Math.PI / 180.0;

// window styles
export const HS_SASH: int = 0;
export const HS_CASEMENT: int = 1;
export const HS_SMALL: int = 2;
export const HS_SHOP: int = 3;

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
export class HsFrame {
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
export class HsFaces {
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
export function hsQuad(w: SkWriter, a: number[], b: number[], c: number[], d: number[], n: number[], uvs: number[]): void {
    const q: number[] = [a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]];
    const none: number[] = [];
    w.quad(q, n, uvs, none);
}

/** A flat panel on a wall face. */
export function hsPanel(w: SkWriter, F: HsFrame, u0: number, v0: number, u1: number, v1: number, n: number): void {
    const q: number[] = [];
    F.put(q, u0, v0, n);
    F.put(q, u1, v0, n);
    F.put(q, u1, v1, n);
    F.put(q, u0, v1, n);
    const none: number[] = [];
    w.quad(q, F.normal(), [u0, v0, u1, v0, u1, v1, u0, v1], none);
}

/** A block standing proud of a wall face from n0 to n1. */
export function hsRelief(w: SkWriter, F: HsFrame, u0: number, v0: number, u1: number, v1: number, n0: number, n1: number): void {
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
export function hsWindow(w: SkWriter, F: HsFrame, u: number, v: number, width: number, height: number, style: int, id: int): void {
    hsWindowEx(w, F, u, v, width, height, style, id, true, 0xe6e0cf);
}

/**
 * A window. style sash (two sliding lights with glazing bars), casement (three side-hung lights),
 * small, shop. The glass sits just proud of the wall, deep-set between jambs, lintel and sill.
 */
export function hsWindowEx(w: SkWriter, F: HsFrame, u: number, v: number, width: number, height: number, style: int, id: int,
    surround: boolean, frame: int): void {
    hsWindowStone(w, F, u, v, width, height, style, id, surround, frame, 0xcfc3a6);
}

/** hsWindowEx with its stone dressings in `stone`. */
export function hsWindowStone(w: SkWriter, F: HsFrame, u: number, v: number, width: number, height: number, style: int, id: int,
    surround: boolean, frame: int, stone: int): void {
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
export function hsDoor(w: SkWriter, F: HsFrame, u: number, v: number, width: number, height: number, id: int, colour: int, mode: int,
    fanlight: boolean, hood: boolean): void {
    hsDoorStone(w, F, u, v, width, height, id, colour, mode, fanlight, hood, 0xcfc3a6);
}

/** hsDoor with its stone surround in `stone`. */
export function hsDoorStone(w: SkWriter, F: HsFrame, u: number, v: number, width: number, height: number, id: int, colour: int, mode: int,
    fanlight: boolean, hood: boolean, stone: int): void {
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
export function hsWalls(w: SkWriter, cx: number, cz: number, sx: number, sz: number, y0: number, y1: number): void {
    const x0 = cx - sx / 2.0, x1 = cx + sx / 2.0, z0 = cz - sz / 2.0, z1 = cz + sz / 2.0;
    w.box(x0, y0, z0, x1, y1, z1, SKIP_TOP | SKIP_BOTTOM);
}

/** Stone quoins up the four corners of a block. */
export function hsQuoins(w: SkWriter, cx: number, cz: number, sx: number, sz: number, y0: number, y1: number, hex: int): void {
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
export class HsRoof {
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
export function hsGableRoof(w: SkWriter, r: HsRoof): number {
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

/** A brick stack with a stone oversail and terracotta pots, 0.5 deep. */
export function hsChimney(w: SkWriter, x: number, y0: number, z: number, alongX: boolean, width: number, height: number, pots: int, brick: int): void {
    hsChimneyEx(w, x, y0, z, alongX, width, 0.5, height, pots, brick);
}

/** hsChimney of any depth. */
export function hsChimneyEx(w: SkWriter, x: number, y0: number, z: number, alongX: boolean, width: number, depth: number, height: number,
    pots: int, brick: int): void {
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
export function hsLeanTo(w: SkWriter, hiA: number[], hiB: number[], loB: number[], loA: number[], kind: int, colour: int, mode: int): void {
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

export function hsPlinth(w: SkWriter, cx: number, cz: number, sx: number, sz: number, hex: int): void {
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

// ---------------------------------------------------------------- buildkit.js's hipRoof

/** Hipped roof (all four sides slope), for signal boxes and the odd house. Returns its top. */
export function hsHipRoof(w: SkWriter, cx: number, cz: number, sx: number, sz: number, eaves: number, pitch: number, over: number,
    kind: int, colour: int, mode: int): number {
    const hx = sx / 2.0 + over, hz = sz / 2.0 + over;
    const alongZ = hz > hx;
    const short = hsMin(hx, hz), long = hsMax(hx, hz);
    const rise = short * skTan(pitch);
    const r = long - short;
    const e = eaves - over * skTan(pitch) * 0.4;
    const top = e + rise;
    const c: number[] = [cx - hx, e, cz - hz, cx + hx, e, cz - hz, cx + hx, e, cz + hz, cx - hx, e, cz + hz];
    const p: number[] = alongZ ? [cx, top, cz - r, cx, top, cz + r] : [cx - r, top, cz, cx + r, top, cz];
    skPaint(w, kind, colour, 0, mode);
    const ny = skCos(pitch), nh = skSin(pitch);
    if (alongZ) {
        hsHipFace(w, [c[0], c[1], c[2], c[3], c[4], c[5], p[0], p[1], p[2]], 0.0, ny, -nh, e, pitch);
        hsHipFace(w, [c[6], c[7], c[8], c[9], c[10], c[11], p[3], p[4], p[5]], 0.0, ny, nh, e, pitch);
        hsHipFace(w, [c[3], c[4], c[5], c[6], c[7], c[8], p[3], p[4], p[5], p[0], p[1], p[2]], nh, ny, 0.0, e, pitch);
        hsHipFace(w, [c[9], c[10], c[11], c[0], c[1], c[2], p[0], p[1], p[2], p[3], p[4], p[5]], -nh, ny, 0.0, e, pitch);
    } else {
        hsHipFace(w, [c[0], c[1], c[2], c[3], c[4], c[5], p[3], p[4], p[5], p[0], p[1], p[2]], 0.0, ny, -nh, e, pitch);
        hsHipFace(w, [c[6], c[7], c[8], c[9], c[10], c[11], p[0], p[1], p[2], p[3], p[4], p[5]], 0.0, ny, nh, e, pitch);
        hsHipFace(w, [c[3], c[4], c[5], c[6], c[7], c[8], p[3], p[4], p[5]], nh, ny, 0.0, e, pitch);
        hsHipFace(w, [c[9], c[10], c[11], c[0], c[1], c[2], p[0], p[1], p[2]], -nh, ny, 0.0, e, pitch);
    }
    skPaint(w, KIND_TIMBER, 0x5e5142, 0, 0);
    const none: number[] = [];
    w.poly([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7], c[8], c[9], c[10], c[11]], 0.0, -1.0, 0.0, none);
    skPaint(w, KIND_PAINT, 0xe3ddcc, 0, 0);
    for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        w.beam([c[i * 3], c[i * 3 + 1], c[i * 3 + 2]], [c[j * 3], c[j * 3 + 1], c[j * 3 + 2]], 0.09, 0.15, 0);
    }
    skPaint(w, KIND_LEAD, 0x3c4046, 0, 0);
    w.beam([p[0], p[1], p[2]], [p[3], p[4], p[5]], 0.18, 0.12, 0);
    return top;
}

/** One slope of hsHipRoof: n is normalised, uvs run along the eaves and up the slope. */
function hsHipFace(w: SkWriter, pts: number[], n0: number, n1: number, n2: number, e: number, pitch: number): void {
    const l = hypot3(n0, n1, n2);
    const nx = n0 / l, ny = n1 / l, nz = n2 / l;
    const along: int = Math.abs(nx) > Math.abs(nz) ? 2 : 0;
    const uvs: number[] = [];
    const count: int = pts.length / 3;
    for (let i = 0; i < count; i++) {
        uvs.push(pts[i * 3 + along]);
        uvs.push((pts[i * 3 + 1] - e) / skSin(pitch));
    }
    w.poly(pts, nx, ny, nz, uvs);
}

// ---------------------------------------------------------------- houses.js: the church

/** A pointed window with tracery and a stone hood (glazed, or the dark of a bell chamber). */
function hsLancet(w: SkWriter, F: HsFrame, u: number, v: number, width: number, height: number, id: int, glazed: boolean): void {
    const depth = 0.05;
    const half = width / 2.0;
    const spring = v + height - width * 0.866;
    const pts: number[] = [-half, v, half, v, half, spring];
    for (let i = 1; i <= 5; i++) {
        const a = (i / 5) * (Math.PI / 3.0);
        pts.push(-half + width * skCos(a));
        pts.push(spring + width * skSin(a));
    }
    for (let i = 4; i >= 0; i--) {
        const a = (i / 5) * (Math.PI / 3.0);
        pts.push(half - width * skCos(a));
        pts.push(spring + width * skSin(a));
    }
    if (glazed) {
        skPaint(w, KIND_GLASS, 0x2c3138, id, 0);
    } else {
        skPaint(w, KIND_IRON, 0x15130f, 0, 0);            // the dark of the bell chamber
    }
    const count: int = pts.length / 2;
    const ps: number[] = [];
    const uvs: number[] = [];
    for (let i = 0; i < count; i++) {
        F.put(ps, u + pts[i * 2], pts[i * 2 + 1], depth);
        uvs.push(u + pts[i * 2]);
        uvs.push(pts[i * 2 + 1]);
    }
    w.poly(ps, F.nx, 0.0, F.nz, uvs);
    skPaint(w, KIND_COPING, 0xcbbd9c, 0, 0);
    for (let i = 0; i < count; i++) {
        const j = (i + 1) % count;
        const px = pts[i * 2], py = pts[i * 2 + 1], qx = pts[j * 2], qy = pts[j * 2 + 1];
        if (hypot2(qx - px, qy - py) < 0.01) {
            continue;
        }
        w.beam(F.at(u + px, py, 0.09), F.at(u + qx, qy, 0.09), 0.17, 0.14, 0);
    }
    w.beam(F.at(u, v, 0.085), F.at(u, spring + width * 0.42, 0.085), 0.075, 0.07, 0);
    w.beam(F.at(u - half, spring, 0.085), F.at(u + half, spring, 0.085), 0.07, 0.06, 0);
    w.beam(F.at(u, spring + width * 0.42, 0.085), F.at(u - half * 0.62, spring + width * 0.62, 0.085), 0.06, 0.06, 0);
    w.beam(F.at(u, spring + width * 0.42, 0.085), F.at(u + half * 0.62, spring + width * 0.62, 0.085), 0.06, 0.06, 0);
}

function hsClockDisc(w: SkWriter, F: HsFrame, u: number, v: number, radius: number, n: number): void {
    const ps: number[] = [];
    const uvs: number[] = [];
    for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2.0;
        const x = u + skCos(a) * radius, y = v + skSin(a) * radius;
        F.put(ps, x, y, n);
        uvs.push(x);
        uvs.push(y);
    }
    w.poly(ps, F.nx, 0.0, F.nz, uvs);
}

/** A clock face of radius r centred at (u, v) on a wall face. */
export function hsClockFace(w: SkWriter, F: HsFrame, u: number, v: number, r: number): void {
    skPaint(w, KIND_IRON, 0x1c1e22, 0, 0);
    hsClockDisc(w, F, u, v, r * 1.14, 0.05);
    skPaint(w, KIND_WHITE, 0xeee7d2, 0, 0);
    hsClockDisc(w, F, u, v, r, 0.065);
    skPaint(w, KIND_IRON, 0x15161a, 0, 0);
    for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2.0;
        w.beam(F.at(u + skSin(a) * r * 0.74, v + skCos(a) * r * 0.74, 0.08), F.at(u + skSin(a) * r * 0.92, v + skCos(a) * r * 0.92, 0.08), r * 0.07, 0.02, 0);
    }
    w.beam(F.at(u, v, 0.09), F.at(u - r * 0.52, v + r * 0.28, 0.09), r * 0.1, 0.02, 0);
    w.beam(F.at(u, v, 0.1), F.at(u + r * 0.12, v - r * 0.76, 0.1), r * 0.065, 0.02, 0);
}

/** The church's roofs: tiled, mode 0, ashlar gables. */
function hsChurchRoof(cx: number, cz: number, sx: number, sz: number, eaves: number, pitch: number, over: number, verge: number, stone: int): HsRoof {
    const r = new HsRoof(cx, cz, sx, sz, eaves, pitch);
    r.roof(KIND_TILE, 0x8e4b34);
    r.mode = 0;
    r.over = over;
    r.verge = verge;
    r.gable(KIND_ASHLAR, stone, 0);
    return r;
}

/** The parish church, written into a merged writer; origin at the centre of the nave floor, tower at the -X end. */
export function hsWriteChurch(w: SkWriter): void {
    const stone: int = 0xa89c85;
    // nave
    skPaint(w, KIND_ASHLAR, stone, 0, 0);
    hsWalls(w, 2.2, 0.0, 15.2, 8.6, 0.0, 5.8);
    hsPlinth(w, 2.2, 0.0, 15.2, 8.6, 0x857c6d);
    const nave = hsChurchRoof(2.2, 0.0, 15.2, 8.6, 5.8, 49.0 * HS_DEG, 0.4, 0.18, stone);
    nave.barge = 0xbcae90;
    nave.ridge = 0x5c3426;
    hsGableRoof(w, nave);
    // chancel
    skPaint(w, KIND_ASHLAR, stone, 0, 0);
    hsWalls(w, 12.4, 0.0, 5.2, 6.2, 0.0, 4.7);
    hsPlinth(w, 12.4, 0.0, 5.2, 6.2, 0x857c6d);
    const chancel = hsChurchRoof(12.4, 0.0, 5.2, 6.2, 4.7, 49.0 * HS_DEG, 0.35, 0.2, stone);
    chancel.barge = 0xbcae90;
    chancel.ridge = 0x5c3426;
    hsGableRoof(w, chancel);
    const east = new HsFrame(15.0, 0.0, 0.0, Math.PI / 2.0);
    hsLancet(w, east, 0.0, 1.5, 2.1, 4.4, 1, true);
    let id: int = 2;
    for (let k = 0; k < 2; k++) {
        const s: int = k == 0 ? 1 : -1;
        const F = new HsFrame(2.2, 0.0, s * 4.3, s > 0 ? 0.0 : Math.PI);
        for (let m = 0; m < 3; m++) {
            const x = m == 0 ? -1.2 : m == 1 ? 1.9 : 5.0;
            hsLancet(w, F, (x - 0.0) * s - 0.0, 1.5, 1.15, 3.35, id++, true);
        }
        // stepped buttresses between the windows
        skPaint(w, KIND_ASHLAR, 0x9b907b, 0, 0);
        for (let m = 0; m < 5; m++) {
            const x = m == 0 ? -2.75 : m == 1 ? 0.35 : m == 2 ? 3.45 : m == 3 ? 6.55 : 9.6;
            const z = s * 4.3;
            w.box(x - 0.32, -0.8, hsMin(z, z + s * 0.85), x + 0.32, 2.9, hsMax(z, z + s * 0.85), SKIP_BOTTOM);
            w.hexa(
                [x - 0.32, 2.9, z, x + 0.32, 2.9, z, x + 0.32, 2.9, z + s * 0.6, x - 0.32, 2.9, z + s * 0.6],
                [x - 0.32, 5.0, z, x + 0.32, 5.0, z, x + 0.32, 4.45, z + s * 0.42, x - 0.32, 4.45, z + s * 0.42], 0);
        }
        const C = new HsFrame(12.4, 0.0, s * 3.1, s > 0 ? 0.0 : Math.PI);
        hsLancet(w, C, 0.0, 1.5, 0.9, 2.5, id++, true);
    }
    // south porch
    skPaint(w, KIND_ASHLAR, stone, 0, 0);
    w.box(-4.55, -1.0, 4.3, -1.95, 2.8, 6.5, SKIP_BOTTOM | SKIP_TOP);
    const pr = hsChurchRoof(-3.25, 5.35, 2.6, 2.35, 2.8, 48.0 * HS_DEG, 0.2, 0.2, stone);
    pr.alongX = false;
    pr.gutter = false;
    hsGableRoof(w, pr);
    const porch = new HsFrame(-3.25, 0.0, 6.5, 0.0);
    skPaint(w, KIND_TIMBER, 0x3a2a1c, 0, 0);
    const door: number[] = [-0.75, 0.0, 0.75, 0.0, 0.75, 1.65, 0.45, 2.2, 0.0, 2.45, -0.45, 2.2, -0.75, 1.65];
    const dp: number[] = [];
    for (let i = 0; i < 7; i++) {
        porch.put(dp, door[i * 2], door[i * 2 + 1], 0.05);
    }
    const none: number[] = [];
    w.poly(dp, porch.nx, 0.0, porch.nz, none);

    // tower: three stages, limewashed, with a clock, louvred belfry, pinnacles and a slated broach spire
    const tx = -8.0, half = 2.75;
    const limewash: int = 0xdfd6c0;
    skPaint(w, KIND_PLASTER, limewash, 0, 0);
    hsWalls(w, tx, 0.0, half * 2.0, half * 2.0, 0.0, 19.4);
    hsPlinth(w, tx, 0.0, half * 2.0 + 0.3, half * 2.0 + 0.3, 0x857c6d);
    hsQuoins(w, tx, 0.0, half * 2.0, half * 2.0, 0.3, 19.2, 0xbfb092);
    skPaint(w, KIND_COPING, 0xbdb095, 0, 0);
    for (let k = 0; k < 3; k++) {
        const y = k == 0 ? 7.3 : k == 1 ? 13.0 : 19.2;
        w.box(tx - half - 0.2, y, -half - 0.2, tx + half + 0.2, y + 0.24, half + 0.2, 0);
    }
    const towerFaces = new HsFaces(tx, 0.0, half * 2.0, half * 2.0);
    // Object.entries order: front, back, right, left
    for (let k = 0; k < 4; k++) {
        const F = k == 0 ? towerFaces.front : k == 1 ? towerFaces.back : k == 2 ? towerFaces.right : towerFaces.left;
        hsLancet(w, F, 0.0, 14.0, 1.9, 4.0, 60, false);
        skPaint(w, KIND_TIMBER, 0x39322a, 0, 0);
        for (let y = 14.15; y < 16.9; y += 0.34) {
            w.beam(F.at(-0.88, y, 0.06), F.at(0.88, y, 0.06), 0.1, 0.17, 0);
        }
        if (k != 2) {
            hsClockFace(w, F, 0.0, 10.9, 1.02);
        }
        if (k == 3 || k == 0) {
            hsLancet(w, F, 0.0, k == 3 ? 2.6 : 3.4, 0.9, 2.7, id++, true);
        }
    }
    // parapet and pinnacles
    skPaint(w, KIND_PLASTER, limewash, 0, 0);
    const parapet = new HsFaces(tx, 0.0, half * 2.0 + 0.1, half * 2.0 + 0.1);
    for (let k = 0; k < 4; k++) {
        const F = k == 0 ? parapet.front : k == 1 ? parapet.back : k == 2 ? parapet.right : parapet.left;
        hsRelief(w, F, -half, 19.44, half, 19.95, -0.3, 0.0);
        for (let m = 0; m < 3; m++) {
            const u = m == 0 ? -1.65 : m == 1 ? 0.0 : 1.65;
            hsRelief(w, F, u - 0.42, 19.95, u + 0.42, 20.4, -0.3, 0.0);
        }
    }
    for (let ii = 0; ii < 2; ii++) {
        const i: int = ii == 0 ? -1 : 1;
        for (let jj = 0; jj < 2; jj++) {
            const j: int = jj == 0 ? -1 : 1;
            const x = tx + i * (half - 0.1), z = j * (half - 0.1);
            skPaint(w, KIND_COPING, 0xc8bb9d, 0, 0);
            w.box(x - 0.28, 19.4, z - 0.28, x + 0.28, 20.8, z + 0.28, 0);
            w.frustum(x, 20.8, z, 0.7, 0.7, 0.02, 0.02, 1.5, 0);
        }
    }
    // spire
    skPaint(w, KIND_SLATE, 0x474b55, 0, 0);
    w.cylinder(tx, 19.9, 0.0, 2.55, 0.07, 15.4, 8, false, false, false, Math.PI / 8.0);
    skPaint(w, KIND_LEAD, 0x5a5e66, 0, 0);
    for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2.0 + Math.PI / 8.0;
        w.beam([tx + skCos(a) * 2.58, 19.9, skSin(a) * 2.58], [tx + skCos(a) * 0.08, 35.3, skSin(a) * 0.08], 0.1, 0.1, 0);
    }
    skPaint(w, KIND_IRON, 0x1c1c1c, 0, 0);
    w.beam([tx, 35.2, 0.0], [tx, 37.2, 0.0], 0.07, 0.07, 0);
    w.beam([tx - 0.55, 36.55, 0.0], [tx + 0.55, 36.55, 0.0], 0.06, 0.06, 0);
    skPaint(w, KIND_RUST, 0xb38a36, 0, 0);
    w.cylinder(tx, 35.35, 0.0, 0.2, 0.2, 0.3, 8, true, false, true, 0.0);
}
