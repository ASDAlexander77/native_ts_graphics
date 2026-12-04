// The Golden Line's wheels, baked occlusion, consist constants and lettering atlas layout: a port of
// golden-line's src/train/wheels.js, occlusion.js, consist.js (constants) and the decal rectangles of
// textures.js (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// A wheelset is built around its axle (the x axis) and spins about it. Crank convention: at angle a a pin
// sits at y = -r sin a, z = r cos a, which is exactly a rotation about x by a applied to a pin that started
// straight ahead. Forward rolling increases the angle.

import {
    Part, Bucket, PAINT, Style, AX_X, lathe, toAxis, cyl, extrudeSide, CH_UV,
} from "./golden_line_traingeo";

// ---------------------------------------------------------------- consist.js constants

export const TRAIN_GAP: number = 0.5;
export const VT_LOCO: int = 0;
export const VT_TENDER: int = 1;
export const VT_COACH: int = 2;
/** loco, tender, then five coaches. */
export const CONSIST: int[] = [0, 1, 2, 2, 2, 2, 2];
/** length, pivotFront, pivotRear per vehicle type. */
export const VEHICLE_SPECS: number[][] = [[13.6, 2.9, 10.2], [7.4, 1.6, 5.8], [20.0, 3.4, 16.6]];

export const DRIVER_RADIUS: number = 0.97;
export const BOGIE_WHEEL_RADIUS: number = 0.48;
export const TENDER_WHEEL_RADIUS: number = 0.62;
export const COACH_WHEEL_RADIUS: number = 0.5;

// Points on the engine, in the locomotive's local frame.
export const ANCHOR_CHIMNEY: number[] = [0.0, 4.12, 4.85];
export const ANCHOR_HEADLAMP: number[] = [0.0, 1.95, 6.85];

// Coach body dimensions shared with the interior.
export const COACH_HALF_WIDTH: number = 1.40;
export const COACH_INNER_HALF: number = 1.31;
export const COACH_FLOOR_Y: number = 1.28;
export const COACH_SILL_Y: number = 2.04;
export const COACH_HEAD_Y: number = 2.98;
export const COACH_CANTRAIL_Y: number = 3.34;
export const COACH_ROOF_Y: number = 3.92;
export const COACH_SALOON_HALF: number = 7.55;
export const COACH_BODY_HALF: number = 9.85;
export const COACH_WINDOW_WIDTH: number = 1.5;
export const COACH_WINDOW_CENTRES: number[] = [-6.3, -4.2, -2.1, 0.0, 2.1, 4.2, 6.3];

// ---------------------------------------------------------------- lettering atlas (textures.js)

export const DECAL_W: number = 2048.0;
export const DECAL_H: number = 1024.0;
export const NAME_ROW_PX: number = 104.0;
export const NAME_ROW_V: number = 104.0 / 1024.0;

export const DECAL_LETTERBOARD: int = 0;
export const DECAL_NAME: int = 1;
export const DECAL_CREST: int = 2;
export const DECAL_LOCO_PLATE: int = 3;
export const DECAL_SMOKE_PLATE: int = 4;
export const DECAL_NAMEPLATE: int = 5;
export const DECAL_BUFFER_NUM: int = 6;
export const DECAL_CLASS_ONE: int = 7;
export const DECAL_GAUGE0: int = 8;
export const DECAL_GAUGE1: int = 9;
export const DECAL_GAUGE2: int = 10;
/** Pixel rectangles [x, y, w, h] in the 2048 x 1024 lettering atlas. */
export const DECAL_PX: number[][] = [
    [0.0, 0.0, 1280.0, 96.0], [0.0, 112.0, 760.0, 96.0], [1296.0, 0.0, 384.0, 384.0], [1696.0, 0.0, 256.0, 112.0],
    [1696.0, 128.0, 256.0, 80.0], [800.0, 640.0, 768.0, 96.0], [800.0, 760.0, 256.0, 96.0], [1100.0, 760.0, 96.0, 128.0],
    [800.0, 894.0, 128.0, 128.0], [936.0, 894.0, 128.0, 128.0], [1072.0, 894.0, 128.0, 128.0],
];
/** Texture rectangle [u0, v0, u1, v1] (v up) of a decal. */
export function decalRect(k: int): number[] {
    const r = DECAL_PX[k];
    return [r[0] / DECAL_W, 1.0 - (r[1] + r[3]) / DECAL_H, (r[0] + r[2]) / DECAL_W, 1.0 - r[1] / DECAL_H];
}

// ---------------------------------------------------------------- wheels.js

export const RAIL_X: number = 0.752;

function wheelRing(profile: number[][], seg: int): Part {
    return toAxis(lathe(profile, seg, 0.55), AX_X);
}

function putSide(bucket: Bucket, part: Part, style: Style, side: number): void {
    bucket.add(side < 0.0 ? part.mirrorX() : part, style);
}

function tyre(bucket: Bucket, R: number, seg: int, side: number): void {
    // flange and tread (the flange runs just inside the rail head)
    putSide(bucket, wheelRing([[R - 0.085, 0.682], [R + 0.03, 0.688], [R + 0.032, 0.7], [R + 0.006, 0.714]], seg), PAINT.tyre, side);
    putSide(bucket, wheelRing([[R + 0.006, 0.714], [R, 0.724], [R - 0.004, 0.822]], seg), PAINT.tread, side);
    putSide(bucket, wheelRing([[R - 0.004, 0.822], [R - 0.016, 0.838]], seg), PAINT.rail, side);    // the worn chamfer
    putSide(bucket, wheelRing([[R - 0.016, 0.838], [R - 0.02, 0.841]], seg), PAINT.black, side);
    putSide(bucket, wheelRing([[R - 0.02, 0.841], [R - 0.07, 0.842], [R - 0.092, 0.826], [R - 0.098, 0.7], [R - 0.085, 0.682]], seg), PAINT.black, side);
}

/** A flat shape drawn in the wheel plane, [z, y], between two axial positions. */
function plateX(bucket: Bucket, pts: number[][], x0: number, x1: number, angle: number, side: number, style: Style, bevel: number): void {
    const part = extrudeSide(pts, x0, x1, bevel, 1);
    part.rx(angle);
    putSide(bucket, part, style, side);
}

/**
 * One spoked wheel on the +x side (side = 1) or -x side. With a crank (crankR > 0): its angle, radius
 * and the x the pin reaches out to; balance is the half angle of the crescent weight opposite the crank.
 */
export function spokedWheel(bucket: Bucket, R: number, side: number, spokes: int, hasCrank: boolean, crankAngle: number, crankR: number, pinTo: number, balance: number, seg: int, paint: Style): void {
    tyre(bucket, R, seg, side);
    const rim = R - 0.092;
    putSide(bucket, wheelRing([[rim + 0.006, 0.822], [rim - 0.028, 0.805], [rim - 0.035, 0.74], [rim + 0.006, 0.725]], seg), paint, side);
    const r0 = R * 0.14, r1 = rim - 0.015;
    const w0 = R > 0.8 ? 0.085 : 0.07, w1 = R > 0.8 ? 0.058 : 0.048;
    const phase = hasCrank ? crankAngle : 0.0;
    for (let k = 0; k < spokes; k++) {
        const a = phase + ((k + 0.5) / spokes) * Math.PI * 2.0;
        plateX(bucket, [[-w0 / 2.0, r0], [w0 / 2.0, r0], [w1 / 2.0, r1], [-w1 / 2.0, r1]], 0.742, 0.806, a, side, paint, 0.012);
    }
    const hub = R > 0.8 ? 0.19 : R * 0.27;
    putSide(bucket, wheelRing([[0.0, 0.7], [hub, 0.7], [hub, 0.81], [hub * 0.82, 0.85], [hub * 0.56, 0.857], [0.0, 0.857]], 24), paint, side);
    putSide(bucket, wheelRing([[0.062, 0.857], [0.056, 0.878], [0.03, 0.884], [0.0, 0.884]], 14), PAINT.iron, side);
    if (hasCrank) {
        // teardrop web from the hub out to the crank pin
        const pts: number[][] = [];
        const rh = hub * 0.92, rp = 0.1;
        const beta = Math.acos((rh - rp) / crankR);
        for (let k = 0; k <= 8; k++) { const a = -beta + (2.0 * beta * k) / 8.0; pts.push([crankR + Math.cos(a) * rp, Math.sin(a) * rp]); }
        for (let k = 0; k <= 14; k++) { const a = beta + ((Math.PI * 2.0 - 2.0 * beta) * k) / 14.0; pts.push([Math.cos(a) * rh, Math.sin(a) * rh]); }
        plateX(bucket, pts, 0.78, 0.882, crankAngle, side, paint, 0.012);
        const pin1 = cyl(0.05, pinTo - 0.86, 14, AX_X).at((pinTo + 0.86) / 2.0, 0.0, 0.0);
        pin1.at(0.0, 0.0, crankR).rx(crankAngle);
        putSide(bucket, pin1, PAINT.steel, side);
        const pin2 = wheelRing([[0.0, pinTo], [0.068, pinTo], [0.062, pinTo + 0.025], [0.02, pinTo + 0.032], [0.0, pinTo + 0.032]], 6);
        pin2.at(0.0, 0.0, crankR).rx(crankAngle);
        putSide(bucket, pin2, PAINT.steel, side);
    }
    if (balance > 0.0) {
        const pts: number[][] = [];
        const ro = rim - 0.004;
        for (let k = 0; k <= 14; k++) {
            const a = Math.PI - balance + (2.0 * balance * k) / 14.0;
            pts.push([Math.cos(a) * ro, -Math.sin(a) * ro]);
        }
        const a0 = pts[0], b0 = pts[pts.length - 1];
        for (let k = 13; k >= 1; k--) {
            const t = k / 14.0, bow = 1.0 - 4.0 * (t - 0.5) * (t - 0.5);
            pts.push([a0[0] + (b0[0] - a0[0]) * t + 0.075 * bow * R, a0[1] + (b0[1] - a0[1]) * t]);
        }
        plateX(bucket, pts, 0.762, 0.836, hasCrank ? crankAngle : 0.0, side, paint, 0.007);
    }
}

/** Dished disc wheel with a bolted boss, as used under the coaches. */
export function discWheel(bucket: Bucket, R: number, side: number, seg: int): void {
    tyre(bucket, R, seg, side);
    putSide(bucket, wheelRing([[R - 0.094, 0.822], [R - 0.115, 0.79], [R - 0.2, 0.772], [0.16, 0.8], [0.13, 0.812]], seg), PAINT.gear, side);
    putSide(bucket, wheelRing([[0.12, 0.73], [R - 0.094, 0.71]], seg), PAINT.matte, side);
    putSide(bucket, wheelRing([[0.13, 0.812], [0.105, 0.852], [0.07, 0.862], [0.06, 0.895], [0.0, 0.9]], 16), PAINT.gear, side);
    for (let k = 0; k < 8; k++) {
        const a = (k / 8.0) * Math.PI * 2.0;
        putSide(bucket, cyl(0.021, 0.03, 6, AX_X).at(0.8, Math.sin(a) * 0.215, Math.cos(a) * 0.215), PAINT.iron, side);
    }
    // two pale balance dabs so the spin can be seen
    putSide(bucket, cyl(0.032, 0.012, 8, AX_X).at(0.792, 0.29, 0.0), PAINT.iron, side);
}

export function axle(bucket: Bucket): void {
    bucket.add(cyl(0.068, 1.42, 10, AX_X), PAINT.iron);
}

// ---------------------------------------------------------------- occlusion.js
// Occlusion under the bodies, baked into the finished paint bucket. The material reads it from uv.y
// wherever a vertex carries no lettering (uv.x < 0).

function soft(a: number, b: number, x: number): number {
    const t = Math.max(0.0, Math.min(1.0, (x - a) / (b - a)));
    return t * t * (3.0 - 2.0 * t);
}
function signOr1(x: number): number {
    if (x > 0.0) return 1.0;
    if (x < 0.0) return -1.0;
    return 0.0;
}

export type ShadeFn = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => number;

function bake(bucket: Bucket, shade: ShadeFn): void {
    const p = bucket.pos, n = bucket.nor, uv = bucket.data(CH_UV);
    for (let i = 0, k = 0; i < p.length; i += 3, k += 2) {
        if (Math.fround(uv[k]) >= 0.0) continue;    // lettered: uv.y is part of the lettering
        uv[k + 1] = Math.fround(uv[k + 1]) * shade(Math.fround(p[i]), Math.fround(p[i + 1]), Math.fround(p[i + 2]), Math.fround(n[i]), Math.fround(n[i + 1]), Math.fround(n[i + 2]));
    }
}

/**
 * A vehicle body in its own frame. `deck` is the height of the footplate or solebar that shades what is
 * below it; `endAt` is how far from the middle the open ends begin.
 */
export function occludeBody(bucket: Bucket, deck: number, endAt: number): void {
    bake(bucket, (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
        const below = soft(deck, deck - 0.46, y);
        const inner = soft(1.4, 0.78, Math.abs(x));
        let ao = 1.0 - below * (0.34 + 0.48 * inner);
        if (ny < -0.45 && y < deck + 0.02) ao *= 0.62;  // undersides see only the ballast
        // the open ends: whatever faces fore or aft out there is lit like any other outside face
        const open = soft(endAt - 0.45, endAt, Math.abs(z)) * soft(0.2, 0.75, nz * signOr1(z)) * soft(0.75, 1.05, y);
        return ao + (1.0 - ao) * open;
    });
}

/** The boiler's own shade on whatever sits between it and the running plate. */
export function occludeBoiler(bucket: Bucket): void {
    bake(bucket, (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
        if (y < 1.62 || y > 2.3 || z < -4.3 || z > 5.5) return 1.0;
        return 1.0 - 0.36 * soft(2.3, 1.7, y) * soft(0.98, 0.55, Math.abs(x));
    });
}

/** A wheelset about its own axle: only what is the same all the way round, so it may spin. */
export function occludeWheels(bucket: Bucket, radius: number): void {
    bake(bucket, (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
        const ax = Math.abs(x);
        const inner = soft(0.87, 0.7, ax);
        const hubward = soft(radius * 0.95, radius * 0.35, Math.sqrt(y * y + z * z));
        let ao = 0.86 - 0.5 * inner - 0.12 * hubward * inner;
        const sx = x === 0.0 ? 1.0 : signOr1(x);
        if (nx * sx < -0.5) ao *= 0.6;    // faces looking inward between the frames
        return Math.max(0.22, ao);
    });
}

/** A coach bogie, built about its pivot at rail level. */
export function occludeBogie(bucket: Bucket): void {
    bake(bucket, (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
        const inner = soft(1.2, 0.8, Math.abs(x));
        const high = soft(0.35, 0.9, y);                // the body hangs just above
        let ao = 0.82 - 0.46 * inner - 0.16 * high;
        if (ny < -0.45) ao *= 0.65;
        return Math.max(0.2, ao);
    });
}
