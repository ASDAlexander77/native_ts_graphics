// The Golden Line's crimson lake coach: a port of golden-line's src/train/coach.js (buildCoach and its
// exported helpers; github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// One body shared by all five (the window openings are real holes through it), glass panes as separate
// meshes, and bogies and wheelsets that are instanced along the train.
// Local frame as consist.js: origin on the rail head at mid length, +z forward, +x the sun side.

import {
    Part, Bucket, Style, PAINT, CH_SURF, CH_UV, CH_COLOR, CH_PANEL, CH_GL, AX_X, AX_Y, AX_Z,
    slab, box, cyl, lathe7, toAxis, tubeFull, tube, torus, sphere, rodBetween, surface, polygon, strip, roundedRect,
    ellipsePts, moulding, extrudeSideFull, paintBucket, lampBucket,
} from "./golden_line_traingeo";
import {
    discWheel, axle, COACH_WHEEL_RADIUS, COACH_HALF_WIDTH, COACH_BODY_HALF, COACH_SILL_Y, COACH_HEAD_Y,
    COACH_WINDOW_WIDTH, COACH_CANTRAIL_Y, COACH_WINDOW_CENTRES, decalRect, DECAL_LETTERBOARD, DECAL_NAME,
    DECAL_CREST, DECAL_CLASS_ONE,
} from "./golden_line_wheels";
import { buffer } from "./golden_line_tender";

const COACH_HALF: number = COACH_HALF_WIDTH;          // 1.40
const COACH_END: number = COACH_BODY_HALF;            // 9.85
const COACH_WIN_CY: number = (COACH_SILL_Y + COACH_HEAD_Y) / 2.0;
const COACH_WIN_H: number = COACH_HEAD_Y - COACH_SILL_Y;
const COACH_BOTTOM: number = 1.18;

export const WINDOW_RADIUS: number = 0.1;
export const OVAL_Z: number = 7.63;
export const OVAL_Y: number = 2.56;
export const OVAL_RX: number = 0.215;
export const OVAL_RY: number = 0.31;
export const DOOR_Z: number = 8.56;
export const DOOR_HALF: number = 0.39;
export const CANTRAIL: number = COACH_CANTRAIL_Y;

/** coach.js's OVAL { z, y, rx, ry } and DOOR { z, half }. */
export class CoachOval {
    z: number = 7.63;
    y: number = 2.56;
    rx: number = 0.215;
    ry: number = 0.31;
}
export class CoachDoor {
    z: number = 8.56;
    half: number = 0.39;
}
export const OVAL: CoachOval = new CoachOval();
export const DOOR: CoachDoor = new CoachDoor();

/** Outer half width at height y: the lower panels tuck under. */
export function sideX(y: number): number {
    return COACH_HALF - (y < 1.96 ? 0.075 * Math.pow((1.96 - y) / 0.78, 1.7) : 0.0);
}

/** windowOutline(zk, grow = 0, cs = 6) */
export function windowOutline(zk: number, grow: number, cs: int): number[][] {
    return roundedRect(zk, COACH_WIN_CY, COACH_WINDOW_WIDTH + grow * 2.0, COACH_WIN_H + grow * 2.0, WINDOW_RADIUS + grow, cs);
}
function COACH_ovalOutline(z: number, grow: number): number[][] {
    return ellipsePts(z, OVAL_Y, OVAL_RX + grow, OVAL_RY + grow, 36);
}
function COACH_doorLight(zd: number, grow: number): number[][] {
    return roundedRect(zd, 2.57, 0.5 + grow * 2.0, 0.72 + grow * 2.0, 0.14 + grow, 6);
}

function COACH_roofProfile(): number[][] {
    const half: number[][] = [[1.418, 3.322], [1.428, 3.36], [1.408, 3.42], [1.366, 3.535], [1.245, 3.678], [1.03, 3.792], [0.73, 3.868], [0.38, 3.91], [0.0, 3.922]];
    const out: number[][] = [];
    for (let k = 0; k < half.length; k++) out.push([half[k][0], half[k][1]]);
    for (let k = half.length - 2; k >= 0; k--) out.push([-half[k][0], half[k][1]]);
    return out;
}
const COACH_ROOF_PROFILE: number[][] = COACH_roofProfile();

/** The roof rolls down into a dome over the last 70 cm. */
function COACH_domeAt(z: number): number {
    const k = Math.max(0.0, (Math.abs(z) - 9.15) / 0.7);
    return 1.0 - 0.4 * k * k;
}
function COACH_roofPoint(i: int, z: number, lift: number): number[] {
    const x = COACH_ROOF_PROFILE[i][0], y = COACH_ROOF_PROFILE[i][1];
    return [x, y > CANTRAIL ? CANTRAIL + (y - CANTRAIL) * COACH_domeAt(z) + lift : y + lift, z];
}
function COACH_roofY(x: number, z: number): number {
    const ax = Math.abs(x);
    for (let i = 0; i < 8; i++) {
        const x0 = COACH_ROOF_PROFILE[i][0], y0 = COACH_ROOF_PROFILE[i][1];
        const x1 = COACH_ROOF_PROFILE[i + 1][0], y1 = COACH_ROOF_PROFILE[i + 1][1];
        let d = x0 - x1;
        if (d === 0.0) d = 1.0;
        if (ax <= x0 && ax >= x1) return CANTRAIL + (y0 + ((x0 - ax) / d) * (y1 - y0) - CANTRAIL) * COACH_domeAt(z);
    }
    return CANTRAIL;
}

// ---------------------------------------------------------------- side helpers

/** A stretch of side wall that follows the tumblehome (rows 0 = coach.js's default). */
function COACH_wall(B: Bucket, s: number, z0: number, z1: number, y0: number, y1: number, st: Style, off: number, rows: int): void {
    const ny: int = rows > 0 ? rows : (y0 < 1.96 ? 8 : 1);
    B.add(surface((u: number, v: number): number[] => {
        const y = y0 + (y1 - y0) * v;
        return [s * (sideX(y) + off), y, z0 + (z1 - z0) * u];
    }, 1, ny, (x: number, y: number, z: number): number[] => [s, 0.0, 0.0]), st);
}
function COACH_panel(cz: number, cy: number, hw: number, hh: number): Style {
    return PAINT.crimson.withFn(CH_PANEL, (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => [z - cz, y - cy, hw, -hh]);
}
/** Wall with a lined panel: gold double line inset in the given stretch. */
function COACH_panelled(B: Bucket, s: number, z0: number, z1: number, y0: number, y1: number, cz: number, cy: number, hw: number, hh: number): void {
    COACH_wall(B, s, z0, z1, y0, y1, COACH_panel(cz, cy, hw, hh), 0.0, 0);
}
function COACH_loopAt(loop: number[][], x: number): number[][] {
    const out: number[][] = [];
    for (let k = 0; k < loop.length; k++) out.push([x, loop[k][1], loop[k][0]]);
    return out;
}

function COACH_window(B: Bucket, s: number, zk: number): void {
    const out: number[] = [s, 0.0, 0.0];
    const C = PAINT.crimson;
    B.add(polygon([[zk - 0.8, 2.02], [zk + 0.8, 2.02], [zk + 0.8, 3.02], [zk - 0.8, 3.02]], [windowOutline(zk, 0.0, 6)],
        (z: number, y: number): number[] => [s * COACH_HALF, y, z], out), C);
    B.add(strip(COACH_loopAt(windowOutline(zk, 0.0, 6), s * COACH_HALF), COACH_loopAt(windowOutline(zk, 0.0, 6), s * 1.352),
        (x: number, y: number, z: number): number[] => [0.0, COACH_WIN_CY - y, zk - z]), PAINT.crimsonDark);
    // cream surround with a gilt bead
    B.add(moulding((o: number): number[][] => windowOutline(zk, o, 6), [[0.056, 0.0], [0.047, 0.016], [0.016, 0.018], [0.006, 0.007]],
        (z: number, y: number, h: number): number[] => [s * (COACH_HALF + h), y, z], out), PAINT.cream);
    B.add(moulding((o: number): number[][] => windowOutline(zk, o, 6), [[0.006, 0.007], [-0.007, 0.012], [-0.017, -0.002]],
        (z: number, y: number, h: number): number[] => [s * (COACH_HALF + h), y, z], out), PAINT.gold);
    // toplights: a transom, a mullion and two small rounded lights above
    B.add(slab(s * 1.354, s * 1.396, 2.728, 2.77, zk - 0.752, zk + 0.752, 0.01, 1), PAINT.cream);
    B.add(slab(s * 1.356, s * 1.392, 2.76, COACH_HEAD_Y, zk - 0.022, zk + 0.022, 0.008, 1), PAINT.cream);
    B.add(slab(s * 1.36, s * 1.386, COACH_SILL_Y - 0.008, 2.735, zk - 0.017, zk + 0.017, 0.006, 1), PAINT.timber);
    for (let q = 0; q < 2; q++) {
        const dz = q === 0 ? -0.375 : 0.375;
        B.add(moulding((o: number): number[][] => roundedRect(zk + dz, 2.872, 0.64 + o * 2.0, 0.15 + o * 2.0, 0.055 + o, 4),
            [[0.045, -0.004], [0.03, 0.006], [0.0, 0.002]], (z: number, y: number, h: number): number[] => [s * (1.378 + h), y, z], out), PAINT.cream);
    }
    // a brass drop handle on the surround under the pane (kept below the opening, or it floats in the view)
    B.add(slab(s * 1.4, s * 1.424, 1.993, 2.012, zk - 0.07, zk + 0.07, 0.006, 1), PAINT.brass);
}

function COACH_ovalWindow(B: Bucket, s: number, e: number): void {
    const out: number[] = [s, 0.0, 0.0];
    const zo = e * OVAL_Z;
    const a = e > 0.0 ? 7.1 : -(DOOR_Z - DOOR_HALF);
    const b = e > 0.0 ? DOOR_Z - DOOR_HALF : -7.1;
    B.add(polygon([[a, 2.02], [b, 2.02], [b, 3.02], [a, 3.02]], [COACH_ovalOutline(zo, 0.0)],
        (z: number, y: number): number[] => [s * COACH_HALF, y, z], out), PAINT.crimson);
    B.add(strip(COACH_loopAt(COACH_ovalOutline(zo, 0.0), s * COACH_HALF), COACH_loopAt(COACH_ovalOutline(zo, 0.0), s * 1.352),
        (x: number, y: number, z: number): number[] => [0.0, OVAL_Y - y, zo - z]), PAINT.crimsonDark);
    B.add(moulding((o: number): number[][] => COACH_ovalOutline(zo, o), [[0.062, 0.0], [0.05, 0.018], [0.018, 0.02], [0.006, 0.008]],
        (z: number, y: number, h: number): number[] => [s * (COACH_HALF + h), y, z], out), PAINT.cream);
    B.add(moulding((o: number): number[][] => COACH_ovalOutline(zo, o), [[0.006, 0.008], [-0.008, 0.013], [-0.018, -0.002]],
        (z: number, y: number, h: number): number[] => [s * (COACH_HALF + h), y, z], out), PAINT.gold);
    const c = e > 0.0 ? DOOR_Z + DOOR_HALF : -COACH_END;
    const d = e > 0.0 ? COACH_END : -(DOOR_Z + DOOR_HALF);
    COACH_wall(B, s, c, d, 2.02, 3.02, PAINT.crimson, 0.0, 0);
}

function COACH_door(B: Bucket, s: number, e: number): void {
    const out: number[] = [s, 0.0, 0.0];
    const C = PAINT.crimson;
    const zd = e * DOOR_Z;
    const z0 = zd - DOOR_HALF + 0.014, z1 = zd + DOOR_HALF - 0.014;
    const rec = -0.02;
    B.add(surface((u: number, v: number): number[] => {
        const y = COACH_BOTTOM + 0.01 + (2.02 - COACH_BOTTOM - 0.01) * v;
        return [s * (sideX(y) + rec), y, z0 + (z1 - z0) * u];
    }, 1, 8, (x: number, y: number, z: number): number[] => [s, 0.0, 0.0]), COACH_panel(zd, 1.575, 0.27, 0.3));
    B.add(polygon([[z0, 2.02], [z1, 2.02], [z1, 3.155], [z0, 3.155]], [COACH_doorLight(zd, 0.0)],
        (z: number, y: number): number[] => [s * (COACH_HALF + rec), y, z], out), C);
    B.add(moulding((o: number): number[][] => COACH_doorLight(zd, o), [[0.04, 0.0], [0.032, 0.016], [0.006, 0.012], [-0.012, -0.004]],
        (z: number, y: number, h: number): number[] => [s * (COACH_HALF + rec + h), y, z], out), PAINT.cream);
    // droplight sash bar with its leather pull slot
    B.add(slab(s * 1.352, s * 1.372, 2.69, 2.712, zd - 0.25, zd + 0.25, 0.006, 1), PAINT.timber);
    // shadow gap all round the leaf
    COACH_wall(B, s, zd - DOOR_HALF, z0, COACH_BOTTOM, 3.17, PAINT.matte, -0.026, 8);
    COACH_wall(B, s, z1, zd + DOOR_HALF, COACH_BOTTOM, 3.17, PAINT.matte, -0.026, 8);
    COACH_wall(B, s, zd - DOOR_HALF, zd + DOOR_HALF, 3.155, 3.17, PAINT.matte, -0.024, 1);
    for (let q = 0; q < 2; q++) {
        const a = q === 0 ? zd - DOOR_HALF : zd + DOOR_HALF;
        B.add(surface((u: number, v: number): number[] => {
            const y = COACH_BOTTOM + (3.17 - COACH_BOTTOM) * v;
            return [s * (sideX(y) - 0.028 * u), y, a];
        }, 1, 8, (x: number, y: number, z: number): number[] => [0.0, 0.0, zd - a]), PAINT.crimsonDark);
    }
    // brass: lever handle, commode rails, hinges
    const hz = zd - e * 0.27;
    B.add(cyl(0.017, 0.06, 8, AX_X).at(s * 1.405, 2.075, hz), PAINT.brass);
    B.add(rodBetween([s * 1.437, 2.075, hz - 0.015], [s * 1.437, 2.075, hz + e * 0.12], 0.0165, 8), PAINT.brass);
    B.add(sphere(0.026, 10, 8).at(s * 1.437, 2.075, hz - e * 0.012), PAINT.brass);
    for (let q = 0; q < 2; q++) {
        const rz = q === 0 ? zd - DOOR_HALF - 0.075 : zd + DOOR_HALF + 0.075;
        B.add(tubeFull([[s * 1.398, 1.46, rz], [s * 1.455, 1.52, rz], [s * 1.462, 2.1, rz], [s * 1.462, 2.62, rz], [s * 1.4, 2.7, rz]], 0.0185, 8, 40, false), PAINT.brass);
    }
    const hinges: number[] = [1.5, 2.25, 2.98];
    for (let q = 0; q < 3; q++) {
        const y = hinges[q];
        B.add(cyl(0.016, 0.09, 8, AX_Y).at(s * (sideX(y) - 0.004), y, zd + e * (DOOR_HALF - 0.02)), PAINT.brass);
    }
    // footboards
    const boards: number[][] = [[0.99, 1.4], [0.62, 1.47]];
    for (let q = 0; q < 2; q++) {
        const y = boards[q][0], reach = boards[q][1];
        B.add(slab(s * 1.16, s * reach, y, y + 0.04, zd - 0.4, zd + 0.4, 0.012, 1), PAINT.black);
        for (let w = 0; w < 2; w++) {
            const dz = w === 0 ? -0.33 : 0.33;
            B.add(rodBetween([s * 1.2, 1.12, zd + dz], [s * (reach - 0.07), y + 0.02, zd + dz], 0.016, 5), PAINT.black);
        }
    }
}

function COACH_decal(B: Bucket, s: number, zc: number, yc: number, w: number, h: number, which: int, st: Style, off: number): void {
    const r = decalRect(which);
    const u0 = r[0], v0 = r[1], u1 = r[2], v1 = r[3];
    const named = which === DECAL_NAME ? 2.0 : 0.0;
    B.add(surface((u: number, v: number): number[] => {
        const y = yc - h / 2.0 + h * v;
        return [s * (sideX(y) + off), y, zc + s * (w / 2.0 - w * u)];
    }, 1, 4, (x: number, y: number, z: number): number[] => [s, 0.0, 0.0]),
        st.withFn(CH_UV, (x: number, y: number, z: number, nx: number, ny: number, nz: number, a: number, b: number): number[] => [u0 + (u1 - u0) * a + named, v0 + (v1 - v0) * b]));
}

function COACH_side(B: Bucket, s: number): void {
    const C = PAINT.crimson;
    const centres = COACH_WINDOW_CENTRES;
    const ends: number[] = [1.0, -1.0];

    // ---- lower panels
    for (let q = 0; q < centres.length; q++) {
        const zk = centres[q];
        COACH_panelled(B, s, zk - 0.8, zk + 0.8, COACH_BOTTOM, 2.02, zk, 1.575, 0.725, 0.3);
    }
    for (let k = 0; k < 6; k++) {
        const a = centres[k] + 0.8;
        COACH_panelled(B, s, a, a + 0.5, COACH_BOTTOM, 2.02, a + 0.25, 1.575, 0.17, 0.3);
    }
    for (let q = 0; q < 2; q++) {
        const e = ends[q];
        let a = e > 0.0 ? 7.1 : -(DOOR_Z - DOOR_HALF);
        let b = e > 0.0 ? DOOR_Z - DOOR_HALF : -7.1;
        COACH_panelled(B, s, a, b, COACH_BOTTOM, 2.02, (a + b) / 2.0, 1.575, (b - a) / 2.0 - 0.09, 0.3);
        a = e > 0.0 ? DOOR_Z + DOOR_HALF : -COACH_END;
        b = e > 0.0 ? COACH_END : -(DOOR_Z + DOOR_HALF);
        COACH_panelled(B, s, a, b, COACH_BOTTOM, 2.02, (a + b) / 2.0, 1.575, (b - a) / 2.0 - 0.09, 0.3);
    }

    // ---- the window band: one cell per opening so the holes are true rounded rectangles
    for (let q = 0; q < centres.length; q++) COACH_window(B, s, centres[q]);
    for (let k = 0; k < 6; k++) {
        const a = centres[k] + 0.8;
        COACH_wall(B, s, a, a + 0.5, 2.02, 3.02, COACH_panel(a + 0.25, 2.52, 0.165, 0.43), 0.0, 0);
    }
    for (let q = 0; q < 2; q++) COACH_ovalWindow(B, s, ends[q]);

    // ---- fascia above the windows, with the lined letterboard
    COACH_wall(B, s, -(DOOR_Z - DOOR_HALF), 0.0, 3.02, CANTRAIL, COACH_panel(-4.62, 3.178, 2.62, 0.103), 0.0, 1);
    COACH_wall(B, s, 0.0, DOOR_Z - DOOR_HALF, 3.02, CANTRAIL, COACH_panel(4.62, 3.178, 2.62, 0.103), 0.0, 1);
    for (let q = 0; q < 2; q++) {
        const e = ends[q];
        const zd = e * DOOR_Z;
        COACH_wall(B, s, zd - DOOR_HALF, zd + DOOR_HALF, 3.17, CANTRAIL, C, 0.0, 0);
        const c = e > 0.0 ? DOOR_Z + DOOR_HALF : -COACH_END;
        const d = e > 0.0 ? COACH_END : -(DOOR_Z + DOOR_HALF);
        COACH_wall(B, s, c, d, 3.02, CANTRAIL, C, 0.0, 0);
    }

    // ---- mouldings: waist, cantrail and the bottom edge
    const mould: number[][] = [[1.972, 2.016, 0.012], [3.31, 3.348, 0.016], [COACH_BOTTOM - 0.012, COACH_BOTTOM + 0.04, 0.012]];
    for (let q = 0; q < 3; q++) {
        const y0 = mould[q][0], y1 = mould[q][1], proud = mould[q][2];
        const st = q === 0 ? PAINT.crimsonDark : PAINT.black;
        B.add(slab(s * (sideX(y0) - 0.012), s * (sideX(y1) + proud), y0, y1, -COACH_END, COACH_END, 0.008, 1), st);
    }
    for (let q = 0; q < 2; q++) {
        const y = q === 0 ? 1.968 : 2.02;
        B.add(slab(s * 1.404, s * 1.4155, y - 0.0035, y + 0.0035, -COACH_END, COACH_END, 0.0, 2), PAINT.bead);
    }
    // the bead under the eaves picks up the light from the windows after dark
    B.add(slab(s * 1.41, s * 1.4215, 3.301, 3.317, -COACH_END, COACH_END, 0.0, 2), PAINT.bead.with(CH_SURF, [0.74, 0.25, -0.42, -1.0]));

    // ---- doors, set back into the side
    for (let q = 0; q < 2; q++) COACH_door(B, s, ends[q]);

    // ---- lettering, arms and class numerals
    COACH_decal(B, s, 0.0, 3.178, 3.05, 0.229, DECAL_LETTERBOARD, C, 0.005);
    COACH_decal(B, s, 0.0, 1.575, 1.34, 0.169, DECAL_NAME, C, 0.005);
    COACH_decal(B, s, -4.2, 1.575, 0.44, 0.44, DECAL_CREST, C, 0.005);
    COACH_decal(B, s, 4.2, 1.575, 0.44, 0.44, DECAL_CREST, C, 0.005);
    for (let q = 0; q < 2; q++) COACH_decal(B, s, ends[q] * DOOR_Z, 1.575, 0.17, 0.227, DECAL_CLASS_ONE, C, -0.014);
}

// ---------------------------------------------------------------- roof

const COACH_ROOF_ZS: number[] = [-9.85, -9.7, -9.52, -9.34, -9.15, -6.6, -3.3, 0.0, 3.3, 6.6, 9.15, 9.34, 9.52, 9.7, 9.85];

function COACH_vent(B: Bucket, x: number, z: number): void {
    const y = COACH_roofY(x, z);
    B.add(cyl(0.05, 0.05, 10, AX_Y).at(x, y + 0.012, z), PAINT.roofDark);
    B.add(lathe7([[0.0, -0.22], [0.034, -0.19], [0.064, -0.11], [0.072, 0.0], [0.05, 0.13], [0.018, 0.2], [0.0, 0.215]], 14).axis(AX_Z).scale(1.0, 0.72, 1.0).at(x, y + 0.074, z), PAINT.roof);
    B.add(torus(0.073, 0.008, 4, 18, Math.PI * 2.0).scale(1.0, 0.72, 1.0).at(x, y + 0.074, z), PAINT.roofDark);
    for (let q = 0; q < 2; q++) {
        const s = q === 0 ? 1.0 : -1.0;
        B.add(box(0.2, 0.05, 0.3, 0.022, 2).at(s * 0.72, COACH_roofY(0.72, z + 1.05) + 0.008, z + 1.05), PAINT.roof);
    }
}

function COACH_roof(B: Bucket): void {
    const np: int = COACH_ROOF_PROFILE.length;
    const nz: int = COACH_ROOF_ZS.length;
    B.add(surface((u: number, v: number): number[] => {
        const i: int = Math.round(u * (np - 1));
        const j: int = Math.round(v * (nz - 1));
        return COACH_roofPoint(i, COACH_ROOF_ZS[j], 0.0);
    }, np - 1, nz - 1, (x: number, y: number, z: number): number[] => [x * 0.4, y - 3.0, 0.0]), PAINT.roof);
    // rain strips, canvas seams and the ventilators
    for (let q = 0; q < 2; q++) {
        const s = q === 0 ? 1.0 : -1.0;
        B.add(rodBetween([s * 1.426, 3.372, -9.3], [s * 1.426, 3.372, 9.3], 0.02, 6), PAINT.strip);
        const pts: number[][] = [];
        for (let k = 0; k < nz; k++) pts.push([s * 1.13, COACH_roofY(1.13, COACH_ROOF_ZS[k]) + 0.008, COACH_ROOF_ZS[k]]);
        B.add(tubeFull(pts, 0.016, 5, 120, false), PAINT.roofDark);
    }
    for (let k = -4; k <= 4; k++) {
        const z = k * 2.1 + 1.05;
        if (Math.abs(z) > 9.0) continue;
        const pts: number[][] = [];
        for (let i = 1; i < np - 1; i++) pts.push(COACH_roofPoint(i, z, 0.002));
        B.add(tubeFull(pts, 0.011, 4, 40, false), PAINT.roof);
    }
    // low torpedo ventilators and flat shell ventilators between them
    for (let k = -3; k <= 3; k++) COACH_vent(B, k % 2 !== 0 ? 0.3 : -0.3, k * 2.1 + 0.1);
    for (let q = 0; q < 2; q++) {
        const z = q === 0 ? -8.55 : 8.55;
        B.add(box(0.7, 0.07, 0.46, 0.03, 2).at(0.0, COACH_roofY(0.3, z) + 0.025, z), PAINT.roof);
        B.add(cyl(0.1, 0.06, 14, AX_Y).at(0.62, COACH_roofY(0.62, z) + 0.03, z * 0.96), PAINT.roofDark);
    }
}

// ---------------------------------------------------------------- ends and corridor connections

function COACH_ribLoop(i: int, e: number): number[][] {
    const big = i % 2 === 0;
    const rr = roundedRect(0.0, 2.27, big ? 1.2 : 1.09, big ? 2.14 : 2.03, 0.14, 4);
    const out: number[][] = [];
    const z = e * (COACH_END + (i / 8.0) * 0.4);
    for (let k = 0; k < rr.length; k++) out.push([rr[k][0], rr[k][1], z]);
    return out;
}

function COACH_end(B: Bucket, e: number): void {
    const outline: number[][] = [];
    for (let k = 0; k <= 10; k++) { const y = COACH_BOTTOM + ((CANTRAIL - COACH_BOTTOM) * k) / 10.0; outline.push([sideX(y), y]); }
    for (let i = 0; i < COACH_ROOF_PROFILE.length; i++) {
        const p = COACH_roofPoint(i, COACH_END, 0.0);
        if (p[1] > CANTRAIL + 0.005) outline.push([p[0], p[1]]);
    }
    for (let k = 10; k >= 0; k--) { const y = COACH_BOTTOM + ((CANTRAIL - COACH_BOTTOM) * k) / 10.0; outline.push([-sideX(y), y]); }
    B.add(polygon(outline, [], (x: number, y: number): number[] => [x, y, e * COACH_END], [0.0, 0.0, e]), PAINT.crimsonDark);
    for (let i = 0; i < 8; i++) {
        B.add(strip(COACH_ribLoop(i, e), COACH_ribLoop(i + 1, e), (x: number, y: number, z: number): number[] => [x, y - 2.27, 0.0]), PAINT.matte);
    }
    B.add(polygon(roundedRect(0.0, 2.27, 1.2, 2.14, 0.14, 4), [roundedRect(0.0, 2.2, 0.76, 1.86, 0.1, 4)],
        (x: number, y: number): number[] => [x, y, e * (COACH_END + 0.4)], [0.0, 0.0, e]), PAINT.black);
    B.add(polygon(roundedRect(0.0, 2.2, 0.76, 1.86, 0.1, 4), [],
        (x: number, y: number): number[] => [x, y, e * (COACH_END + 0.3)], [0.0, 0.0, e]), PAINT.roofDark);
    // end steps, hand irons and pipes
    for (let q = 0; q < 2; q++) {
        const x = q === 0 ? -1.05 : 1.05;
        B.add(rodBetween([x - 0.12, 1.5, e * (COACH_END + 0.06)], [x - 0.12, 3.35, e * (COACH_END + 0.06)], 0.017, 6), PAINT.black);
        B.add(rodBetween([x + 0.12, 1.5, e * (COACH_END + 0.06)], [x + 0.12, 3.35, e * (COACH_END + 0.06)], 0.017, 6), PAINT.black);
        for (let k = 0; k < 7; k++) B.add(rodBetween([x - 0.12, 1.65 + k * 0.26, e * (COACH_END + 0.06)], [x + 0.12, 1.65 + k * 0.26, e * (COACH_END + 0.06)], 0.012, 4), PAINT.black);
    }
    B.add(slab(-1.32, 1.32, 0.96, 1.2, e * (COACH_END - 0.14), e * (COACH_END + 0.02), 0.012, 1), PAINT.black);
    for (let q = 0; q < 2; q++) buffer(B, q === 0 ? -0.88 : 0.88, 1.07, e * (COACH_END + 0.02), e * 10.245, PAINT.black);
    B.add(slab(-0.05, 0.05, 1.0, 1.14, e * COACH_END, e * 10.2, 0.02, 2), PAINT.gear);
    for (let q = 0; q < 2; q++) {
        const x = q === 0 ? -0.34 : 0.34;
        B.add(tube([[x, 0.98, e * 9.9], [x * 1.05, 0.72, e * 10.08], [x * 0.7, 0.7, e * 10.22]], 0.032, 7), PAINT.matte);
    }
}

function COACH_underframe(B: Bucket): void {
    B.add(slab(-1.3, 1.3, 1.17, 1.22, -COACH_END + 0.02, COACH_END - 0.02, 0.0, 2), PAINT.matte);
    for (let q = 0; q < 2; q++) {
        const s = q === 0 ? 1.0 : -1.0;
        B.add(slab(s * 1.18, s * 1.29, 1.025, 1.19, -9.76, 9.76, 0.012, 1), PAINT.black);
        B.add(slab(s * 1.16, s * 1.31, 1.02, 1.045, -9.76, 9.76, 0.0, 2), PAINT.gear);
        for (let k = -18; k <= 18; k++) B.add(sphere(0.014, 5, 4).at(s * 1.296, 1.11, k * 0.52), PAINT.gear);
        // truss rods on their queen posts
        const rod: number[][] = [[s * 1.06, 1.08, -4.9], [s * 1.06, 0.6, -2.0], [s * 1.06, 0.6, 2.0], [s * 1.06, 1.08, 4.9]];
        for (let i = 0; i < 3; i++) B.add(rodBetween(rod[i], rod[i + 1], 0.024, 6), PAINT.gear);
        for (let w = 0; w < 2; w++) {
            const z = w === 0 ? -2.0 : 2.0;
            B.add(rodBetween([s * 1.06, 1.04, z], [s * 1.06, 0.58, z], 0.035, 8), PAINT.gear);
        }
    }
    for (let q = 0; q < 2; q++) {
        const s = q === 0 ? 1.0 : -1.0;
        B.add(slab(s * 0.52, s * 1.14, 0.62, 0.99, 0.35, 1.7, 0.05, 2), PAINT.black);
        const zs: number[] = [0.55, 1.02, 1.5];
        for (let w = 0; w < 3; w++) B.add(slab(s * 1.13, s * 1.15, 0.67, 0.94, zs[w] - 0.15, zs[w] + 0.15, 0.008, 1), PAINT.gear);
        B.add(cyl(0.2, 1.5, 18, AX_Z).at(s * 0.72, 0.8, -1.35), PAINT.black);
        const rings: number[] = [-1.9, -1.35, -0.8];
        for (let w = 0; w < 3; w++) B.add(torus(0.204, 0.015, 5, 24, Math.PI * 2.0).at(s * 0.72, 0.8, rings[w]), PAINT.gear);
        B.add(slab(s * 0.6, s * 0.84, 0.96, 1.18, -1.75, -0.95, 0.0, 2), PAINT.gear);
    }
    B.add(cyl(0.17, 0.5, 16, AX_X).at(0.0, 0.82, -3.2), PAINT.black);
    B.add(slab(-0.45, 0.45, 0.7, 1.0, 2.55, 3.35, 0.06, 2), PAINT.black);
    B.add(rodBetween([0.35, 0.93, -4.6], [0.35, 0.93, 4.6], 0.03, 6), PAINT.gear);
    B.add(rodBetween([-0.35, 0.99, -9.6], [-0.35, 0.99, 9.6], 0.038, 6), PAINT.matte);
}

// ---------------------------------------------------------------- glass, bogie, wheelset, tail lamp

function COACH_pane(bucket: Bucket, s: number, z0: number, z1: number, y0: number, y1: number, x: number, info: number[]): void {
    bucket.add(surface((u: number, v: number): number[] => [s * x, y0 + (y1 - y0) * v, z0 + (z1 - z0) * u], 1, 1,
        (px: number, py: number, pz: number): number[] => [s, 0.0, 0.0]), new Style().with(CH_GL, info));
}

function COACH_put(b: Bucket, s: number, part: Part, st: Style): void {
    if (s > 0.0) b.add(part, st);
    else b.add(part.mirrorX(), st);
}

function COACH_bogieSpring(b: Bucket, s: number): void {
    // laminated bolster spring under the middle of the side frame
    for (let k = 0; k < 6; k++) {
        const half = 0.56 - k * 0.065;
        COACH_put(b, s, surface((u: number, v: number): number[] => {
            const z = -half + 2.0 * half * u;
            return [1.04 + 0.08 * v, 0.46 - k * 0.026 + 0.09 * Math.pow(z / 0.56, 2.0), z];
        }, 12, 1, (x: number, y: number, z: number): number[] => [0.0, 1.0, 0.0]), PAINT.spring);
        COACH_put(b, s, surface((u: number, v: number): number[] => {
            const z = -half + 2.0 * half * u;
            return [1.12, 0.46 - k * 0.026 + 0.09 * Math.pow(z / 0.56, 2.0) - 0.021 * v, z];
        }, 12, 1, (x: number, y: number, z: number): number[] => [1.0, 0.0, 0.0]), PAINT.spring);
    }
}

function COACH_bogie(): Bucket {
    const b = paintBucket();
    for (let q = 0; q < 2; q++) {
        const s = q === 0 ? 1.0 : -1.0;
        COACH_put(b, s, extrudeSideFull([[-1.72, 0.64], [-1.56, 0.56], [-0.95, 0.56], [-0.72, 0.5], [0.72, 0.5], [0.95, 0.56], [1.56, 0.56], [1.72, 0.64], [1.72, 0.82], [-1.72, 0.82]], 0.965, 1.02,
            0.008, 1, [roundedRect(0.0, 0.68, 1.1, 0.12, 0.055, 4)]), PAINT.black);
        COACH_put(b, s, slab(0.95, 1.05, 0.8, 0.835, -1.74, 1.74, 0.01, 1), PAINT.gear);
        for (let w = 0; w < 2; w++) {
            const za = w === 0 ? -1.2 : 1.2;
            COACH_put(b, s, slab(0.93, 1.11, 0.37, 0.63, za - 0.14, za + 0.14, 0.04, 2), PAINT.gear);
            COACH_put(b, s, cyl(0.083, 0.06, 18, AX_X).at(1.12, 0.5, za), PAINT.black);
            COACH_put(b, s, cyl(0.03, 0.03, 8, AX_X).at(1.155, 0.5, za), PAINT.iron);
            for (let d = 0; d < 2; d++) {
                const dz = d === 0 ? -0.25 : 0.25;
                for (let k = 0; k < 4; k++) COACH_put(b, s, torus(0.062, 0.017, 4, 10, Math.PI * 2.0).rx(Math.PI / 2.0).at(1.065, 0.55 + k * 0.055, za + dz), PAINT.spring);
                COACH_put(b, s, slab(1.0, 1.13, 0.5, 0.535, za + dz - 0.08, za + dz + 0.08, 0.0, 2), PAINT.black);
            }
            // brake blocks
            for (let d = 0; d < 2; d++) {
                const e = d === 0 ? -1.0 : 1.0;
                COACH_put(b, s, slab(0.7, 0.82, 0.3, 0.68, za + e * 0.53, za + e * 0.61, 0.02, 2), PAINT.gear);
                COACH_put(b, s, rodBetween([0.76, 0.66, za + e * 0.57], [0.8, 0.8, za + e * 0.5], 0.02, 5), PAINT.gear);
            }
        }
        COACH_bogieSpring(b, s);
        COACH_put(b, s, slab(1.03, 1.14, 0.27, 0.5, -0.07, 0.07, 0.015, 2), PAINT.black);
        COACH_put(b, s, slab(1.06, 1.22, 0.25, 0.29, -0.62, 0.62, 0.012, 1), PAINT.black);
    }
    b.add(slab(-0.97, 0.97, 0.62, 0.84, -0.24, 0.24, 0.04, 2), PAINT.gear);
    const zs: number[] = [-1.68, 1.68, -0.62, 0.62];
    for (let q = 0; q < 4; q++) b.add(slab(-0.97, 0.97, 0.66, 0.78, zs[q] - 0.04, zs[q] + 0.04, 0.0, 2), PAINT.gear);
    b.add(cyl(0.3, 0.26, 20, AX_Y).at(0.0, 0.92, 0.0), PAINT.black);
    return b;
}

/** Tail lamp for the last coach (rear is -z). */
export class CoachTail {
    body: Bucket = new Bucket();
    lens: Bucket = new Bucket();
    position: number[] = [];
}

export class CoachMeshes {
    body: Bucket = new Bucket();
    saloonGlass: Bucket = new Bucket();
    endGlass: Bucket = new Bucket();
    bogie: Bucket = new Bucket();
    wheelset: Bucket = new Bucket();
    tail: CoachTail = new CoachTail();
}

export function buildCoach(): CoachMeshes {
    const B = paintBucket();
    COACH_side(B, 1.0);
    COACH_side(B, -1.0);
    COACH_roof(B);
    COACH_end(B, 1.0);
    COACH_end(B, -1.0);
    COACH_underframe(B);

    // ------------------------------------------------------------ glass
    const saloonGlass = new Bucket().channel(CH_GL, 4, [0.0, 0.0, 0.0, 0.0]);
    const endGlass = new Bucket().channel(CH_GL, 4, [0.0, 0.0, 0.0, 0.0]);
    let id = 0.0;
    for (let q = 0; q < 2; q++) {
        const s = q === 0 ? 1.0 : -1.0;
        for (let k = 0; k < COACH_WINDOW_CENTRES.length; k++) {
            const zk = COACH_WINDOW_CENTRES[k];
            id += 1.0;
            COACH_pane(saloonGlass, s, zk - 0.768, zk + 0.768, COACH_SILL_Y - 0.016, COACH_HEAD_Y + 0.016, 1.357, [zk, 0.0, id, 0.0]);
        }
        for (let w = 0; w < 2; w++) {
            const e = w === 0 ? 1.0 : -1.0;
            id += 1.0;
            COACH_pane(endGlass, s, e * OVAL_Z - 0.24, e * OVAL_Z + 0.24, OVAL_Y - 0.34, OVAL_Y + 0.34, 1.356, [e * OVAL_Z, 2.0, id, 0.0]);
            id += 1.0;
            COACH_pane(endGlass, s, e * DOOR_Z - 0.29, e * DOOR_Z + 0.29, 2.18, 2.96, 1.362, [e * DOOR_Z, 1.0, id, 0.0]);
        }
    }

    const wheelset = paintBucket();
    discWheel(wheelset, COACH_WHEEL_RADIUS, 1.0, 36);
    discWheel(wheelset, COACH_WHEEL_RADIUS, -1.0, 36);
    axle(wheelset);

    const tail = new CoachTail();
    {
        const b = paintBucket();
        const x = -0.92, y = 1.62, z = -COACH_END - 0.1;
        b.add(box(0.19, 0.24, 0.14, 0.04, 2).at(x, y, z), PAINT.black);
        b.add(cyl(0.05, 0.08, 10, AX_Y).at(x, y + 0.16, z), PAINT.black);
        b.add(cyl(0.07, 0.02, 12, AX_Y).at(x, y + 0.21, z), PAINT.black);
        b.add(torus(0.075, 0.013, 6, 20, Math.PI * 2.0).at(x, y, z - 0.076), PAINT.red);
        b.add(rodBetween([x, y - 0.1, z + 0.06], [x, y - 0.1, -COACH_END], 0.022, 6), PAINT.black);
        const l = lampBucket();
        l.add(lathe7([[0.072, 0.0], [0.056, 0.026], [0.03, 0.04], [0.0, 0.044]], 20).axis(AX_Z).ry(Math.PI).at(x, y, z - 0.07), new Style().with(CH_COLOR, [9.0, 0.28, 0.09]));
        tail.body = b;
        tail.lens = l;
        tail.position = [x, y, z - 0.13];
    }

    const out = new CoachMeshes();
    out.body = B;
    out.saloonGlass = saloonGlass;
    out.endGlass = endGlass;
    out.bogie = COACH_bogie();
    out.wheelset = wheelset;
    out.tail = tail;
    return out;
}

// ---------------------------------------------------------------- shadow stand-in

/** buildCoachShadow(false): the side walls are solid. */
export const COACH_SHADOW_SOLID: int = 0;
/** buildCoachShadow(true): the side walls have the rounded window holes and glazing bars. */
export const COACH_SHADOW_OPEN: int = 1;
/** buildCoachShadow('seated'): the saloon's sides are left out altogether. */
export const COACH_SHADOW_SEATED: int = 2;

/** A flat strip of side wall at x, from z0 to z1 and y0 to y1, facing outwards (s). */
function COACH_shadowQuad(b: Bucket, s: number, x: number, z0: number, z1: number, y0: number, y1: number): void {
    b.add(polygon([[z0, y0], [z1, y0], [z1, y1], [z0, y1]], [], (z: number, y: number): number[] => [x, y, z], [s, 0.0, 0.0]), new Style());
}

/**
 * Low-poly stand-in that casts a coach's shadow (positions only: it is drawn depth-only). It sits just
 * inside the visible surfaces. COACH_SHADOW_OPEN gives the side walls the rounded window holes and glazing
 * bars. COACH_SHADOW_SEATED leaves the saloon's sides out altogether: it is used while the camera sits
 * inside, where the window-shaped light is computed in the saloon's own materials and the shadow map must
 * only add trees, poles and furniture.
 */
export function buildCoachShadow(kind: int): Bucket {
    const b = new Bucket();
    for (let q = 0; q < 2; q++) {
        const s = q === 0 ? 1.0 : -1.0;
        const x = s * 1.368;
        if (kind === COACH_SHADOW_SEATED) {
            COACH_shadowQuad(b, s, x, -9.8, 9.8, 1.2, 1.26);
            COACH_shadowQuad(b, s, x, -9.8, 9.8, 3.3, 3.36);
        } else if (kind === COACH_SHADOW_OPEN) {
            COACH_shadowQuad(b, s, x, -9.8, 9.8, 1.2, 2.02);
            COACH_shadowQuad(b, s, x, -9.8, 9.8, 3.02, 3.36);
            COACH_shadowQuad(b, s, x, -9.8, -7.1, 2.02, 3.02);
            COACH_shadowQuad(b, s, x, 7.1, 9.8, 2.02, 3.02);
            // the piers between the windows
            for (let k = 0; k < 6; k++) COACH_shadowQuad(b, s, x, COACH_WINDOW_CENTRES[k] + 0.8, COACH_WINDOW_CENTRES[k] + 1.3, 2.02, 3.02);
            for (let k = 0; k < COACH_WINDOW_CENTRES.length; k++) {
                const zk = COACH_WINDOW_CENTRES[k];
                b.add(polygon([[zk - 0.8, 2.02], [zk + 0.8, 2.02], [zk + 0.8, 3.02], [zk - 0.8, 3.02]], [windowOutline(zk, 0.0, 4)],
                    (z: number, y: number): number[] => [x, y, z], [s, 0.0, 0.0]), new Style());
                // glazing bars: the transom and the two mullions above and below it
                b.add(slab(s * 1.352, s * 1.384, 2.73, 2.768, zk - 0.752, zk + 0.752, 0.0, 2), new Style());
                b.add(slab(s * 1.354, s * 1.382, 2.76, COACH_HEAD_Y, zk - 0.02, zk + 0.02, 0.0, 2), new Style());
                b.add(slab(s * 1.354, s * 1.382, COACH_SILL_Y - 0.008, 2.735, zk - 0.018, zk + 0.018, 0.0, 2), new Style());
            }
        } else {
            COACH_shadowQuad(b, s, x, -9.8, 9.8, 1.2, 3.36);
        }
        // steps, solebar, underframe boxes and rodding, bogie frames and wheels
        for (let w = 0; w < 2; w++) {
            const e = w === 0 ? 1.0 : -1.0;
            b.add(slab(s * 1.16, s * 1.38, 0.96, 1.0, e * DOOR_Z - 0.38, e * DOOR_Z + 0.38, 0.0, 2), new Style());
        }
        b.add(slab(s * 1.18, s * 1.28, 1.04, 1.18, -9.7, 9.7, 0.0, 2), new Style());
        b.add(slab(s * 0.55, s * 1.12, 0.64, 0.97, 0.38, 1.68, 0.0, 2), new Style());
        b.add(rodBetween([s * 0.72, 0.8, -2.1], [s * 0.72, 0.8, -0.6], 0.19, 8), new Style());
        b.add(rodBetween([s * 1.06, 0.6, -2.0], [s * 1.06, 0.6, 2.0], 0.022, 4), new Style());
        for (let g = 0; g < 2; g++) {
            const zb = g === 0 ? -6.6 : 6.6;
            b.add(slab(s * 0.97, s * 1.02, 0.52, 0.8, zb - 1.68, zb + 1.68, 0.0, 2), new Style());
            b.add(slab(s * 1.0, s * 1.1, 0.27, 0.45, zb - 0.5, zb + 0.5, 0.0, 2), new Style());
            for (let a = 0; a < 2; a++) {
                const za = a === 0 ? -1.2 : 1.2;
                b.add(cyl(COACH_WHEEL_RADIUS - 0.02, 0.09, 14, AX_X).at(s * 0.775, COACH_WHEEL_RADIUS, zb + za), new Style());
            }
        }
    }
    // roof, floor, ends and corridor connections
    const roof: number[][] = [[1.37, 3.35], [1.34, 3.5], [1.0, 3.75], [0.4, 3.87], [-0.4, 3.87], [-1.0, 3.75], [-1.34, 3.5], [-1.37, 3.35]];
    const nr: int = roof.length;
    b.add(surface((u: number, v: number): number[] => {
        const i: int = Math.round(u * (nr - 1));
        return [roof[i][0], roof[i][1], -9.78 + 19.56 * v];
    }, nr - 1, 1, (x: number, y: number, z: number): number[] => [x * 0.4, 1.0, 0.0]), new Style());
    b.add(slab(-1.3, 1.3, 1.17, 1.2, -9.8, 9.8, 0.0, 2), new Style());
    for (let w = 0; w < 2; w++) {
        const e = w === 0 ? 1.0 : -1.0;
        b.add(polygon([[-1.34, 1.2], [1.34, 1.2], [1.34, 3.4], [0.8, 3.7], [-0.8, 3.7], [-1.34, 3.4]], [],
            (x: number, y: number): number[] => [x, y, e * 9.78], [0.0, 0.0, e]), new Style());
        b.add(slab(-0.54, 0.54, 1.3, 3.26, e * 9.8, e * 10.22, 0.0, 2), new Style());
        for (let c = 0; c < 2; c++) {
            const x = c === 0 ? -0.88 : 0.88;
            b.add(rodBetween([x, 1.07, e * 9.8], [x, 1.07, e * 10.22], 0.1, 6), new Style());
        }
    }
    return b;
}
