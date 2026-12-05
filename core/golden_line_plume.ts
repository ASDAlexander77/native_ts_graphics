// The Golden Line's steam: a port of golden-line's src/effects/plume.js (github.com/StarKnightt/golden-line,
// MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)), with the bits of src/train/consist.js it reads
// (the engine's pose, a vehicle's bounce and roll, three.js r187's basis -> quaternion -> applyQuaternion
// maths; MIT License, Copyright (c) 2010-2025 three.js authors) and fdlibm's tanh/expm1 (as V8 computes them).
//
// Puffs are born in true world space at the chimney (and cylinder cocks and safety valves), so they hang in
// the air and trail behind the moving train. Their motion is closed-form in age, which lets a camera cut
// rebuild the whole history in one step. All on the CPU: data in (a PlumeFrame, the light direction), data out
// (the five float4 per drawn puff the smoke shader reads, the draw list the field splat reads, the sun map the
// ground shadow reads). Computes in doubles as the JavaScript does (the Float32Array maps rounded where it
// stores them), so the same frames give the same puffs (checked against the original's dumps).
//
// The original's drone and inspect shots (frame.shotId) are not ported: frame.aerialShot stands for "the shot
// is the drone or the inspect camera", which our app never sets, so `aerial` stays 0.
//
// Imported with `import { Plume, PlumeFrame } from "../core/golden_line_plume";` (from examples/).

import { World, Track, SEG_TUNNEL, Rng, smoothstep, saturate, lerp, hypot2, hypot3, toInt32 } from "./golden_line_world";
import { skSin, skCos, skExp } from "./golden_line_structkit";
import { CONSIST, VEHICLE_SPECS, TRAIN_GAP, DRIVER_RADIUS, ANCHOR_CHIMNEY, ANCHOR_HEADLAMP } from "./golden_line_wheels";

export const PLUME_CAPACITY: int = 1900;
/** Floats per drawn puff in write()'s output: pos, sprite, light, shape, macro (one float4 each). */
export const PLUME_FLOATS: int = 20;
/** Numbers per drawn puff in drawList: px, py, pz, r, mass, drawEro, brk, sun, belly. */
export const PLUME_DRAW_STRIDE: int = 9;
/** The side of the sun map (cells). */
export const PLUME_GRID: int = 72;

const PLM_CORE: int = 0;
const PLM_KNUCKLE: int = 1;
const PLM_COCK: int = 2;
const PLM_VALVE: int = 3;
const PLM_BURST: int = 4;
const PLM_JET: int = 5;
const PLM_WISP: int = 6;
const PLM_SWELL: int = 7;
const PLM_MOUTH: int = 8;
const PLM_RISE_TIME = 2.6;              // seconds over which the heat of the exhaust is spent
const PLM_HISTORY = 7.2;                // seconds of the past rebuilt after a jump
const PLM_LINGER = 1.5;                 // how much longer the trail shows in a distant view
const PLM_SUBSTEP = 1.0 / 240.0;
const PLM_WIND_X = 0.85;                // a light breeze toward the sun side and back down the line
const PLM_WIND_Z = -0.7;
// puff-atlas.js
const PLM_ATLAS_VARIANTS: int = 16;
const PLM_WISPY_FIRST: int = 12;        // variants 12..15 are torn shreds, used for the thinning tail
// world/config.js
const PLM_TUNNEL_HALF_W = 5.0;
const PLM_TUNNEL_SPRING = 3.0;          // wall height before the semicircular arch starts
// consist.js's LOCO_ANCHORS not in golden_line_wheels.ts
const PLM_SAFETY_VALVES: number[] = [0.0, 3.98, -0.9];
const PLM_COCK_LEFT: number[] = [1.12, 0.55, 5.3];
const PLM_COCK_RIGHT: number[] = [-1.12, 0.55, 5.3];
const PLM_CAB_GLOW: number[] = [0.0, 2.45, -4.9];   // firebox light inside the cab
// the plume's centre line
const PLM_BINS: int = 40;
const PLM_AGE_SPAN = 5.5;
// the land's shadow on the steam
const PLM_PROBES: int = 6;
const PLM_PROBE_SPACING = 22.0;
const PLM_REACH: number[] = [9.0, 18.0, 34.0, 64.0, 120.0, 230.0, 420.0, 760.0];

function plmClamp(v: number, a: number, b: number): number {
    return v < a ? a : v > b ? b : v;
}

// x >>> n of the int32 x (n > 0), as an int32.
function plmUshr(x: int, n: int): int {
    return (x >> n) & ((1 << (32 - n)) - 1);
}

// The unsigned 32 bits of h, as a double.
function plmUnsigned(h: int): number {
    const d: number = h;
    return d < 0.0 ? d + 4294967296.0 : d;
}

/** plume.js's hash(i, k): Math.imul and >>> on int32. */
function plmHash(i: number, k: int): number {
    let x: int = Math.imul(toInt32(i + 1.0) ^ Math.imul(k, 374761393), -1640531535);   // 2654435761
    x = x ^ plmUshr(x, 15);
    x = Math.imul(x, -2048144777);                                                      // 2246822519
    x = x ^ plmUshr(x, 13);
    return plmUnsigned(x) / 4294967296.0;
}

function plmGulpSize(i: number): number {
    const big = plmHash(i, 1);
    return 0.62 + 0.46 * plmHash(i, 2) + 0.56 * big * big * big;
}

function plmGulpDensity(i: number): number {
    return plmHash(i, 7) < 0.13 ? 0.68 : 0.86 + 0.26 * plmHash(i, 8);
}

/** JavaScript's Math.round (halves toward +infinity). */
function plmRound(x: number): number {
    const r = Math.floor(x);
    return x - r >= 0.5 ? r + 1.0 : r;
}

// ---------------------------------------------------------------- fdlibm tanh (V8's ieee754::tanh)
// fdlibm: "Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved. Developed at SunPro, a Sun
// Microsystems, Inc. business. Permission to use, copy, modify, and distribute this software is freely granted,
// provided that this notice is preserved." tslang's Math.tanh differs from V8's in the last bit for about one
// input in eight.

/** The high 32 bits of |v| (exponent and the top 20 bits of the mantissa), v finite (structkit's skHiWord). */
function plmHiWord(v: number): int {
    const a = Math.abs(v);
    if (a == 0.0) {
        return 0;
    }
    if (a > 1.7976931348623157e308) {
        return 0x7ff00000;
    }
    if (a < 2.2250738585072014e-308) {
        const m: int = Math.floor(a / 2.2250738585072014e-308 * 1048576.0);
        return m;
    }
    let e: int = Math.floor(Math.log2(a));
    let p = Math.pow(2.0, e);
    if (p > a) {
        e--;
        p *= 0.5;
    } else if (p * 2.0 <= a) {
        e++;
        p *= 2.0;
    }
    const m: int = Math.floor((a / p - 1.0) * 1048576.0);
    return ((e + 1023) << 20) | m;
}

/** fdlibm's expm1, for |x| < 56 ln 2 (all tanh asks of it). */
function plmExpm1(x0: number): number {
    const LN2_HI = 6.93147180369123816490e-01;
    const LN2_LO = 1.90821492927058770002e-10;
    const INVLN2 = 1.44269504088896338700e+00;
    const Q1 = -3.33333333333331316428e-02;
    const Q2 = 1.58730158725481460165e-03;
    const Q3 = -7.93650757867487942473e-05;
    const Q4 = 4.00821782732936239552e-06;
    const Q5 = -2.01099218183624371326e-07;
    let x = x0;
    const neg = x < 0.0;
    const hx = plmHiWord(x);
    let k: int = 0;
    let c = 0.0;
    if (hx > 0x3fd62e42) {             // |x| > 0.5 ln2
        let hi = 0.0;
        let lo = 0.0;
        if (hx < 0x3ff0a2b2) {         // and |x| < 1.5 ln2
            if (!neg) {
                hi = x - LN2_HI;
                lo = LN2_LO;
                k = 1;
            } else {
                hi = x + LN2_HI;
                lo = -LN2_LO;
                k = -1;
            }
        } else {
            // (int) (invln2 * x + (xsb == 0 ? 0.5 : -0.5)): truncated toward zero
            const kf = INVLN2 * x + (neg ? -0.5 : 0.5);
            k = kf < 0.0 ? -Math.floor(-kf) : Math.floor(kf);
            const t: number = k;
            hi = x - t * LN2_HI;
            lo = t * LN2_LO;
        }
        x = hi - lo;
        c = (hi - x) - lo;
    } else if (hx < 0x3c900000) {      // |x| < 2^-54
        return x;
    }
    const hfx = 0.5 * x;
    const hxs = x * hfx;
    const r1 = 1.0 + hxs * (Q1 + hxs * (Q2 + hxs * (Q3 + hxs * (Q4 + hxs * Q5))));
    const t = 3.0 - r1 * hfx;
    let e = hxs * ((r1 - t) / (6.0 - x * t));
    if (k == 0) {
        return x - (x * e - hxs);
    }
    const twopk = Math.pow(2.0, k);
    e = (x * (e - c) - c);
    e -= hxs;
    if (k == -1) {
        return 0.5 * (x - e) - 0.5;
    }
    if (k == 1) {
        if (x < -0.25) {
            return -2.0 * (e - (x + 0.5));
        }
        return 1.0 + 2.0 * (x - e);
    }
    if (k <= -2 || k > 56) {
        let y = 1.0 - (e - x);
        y = y * twopk;
        return y - 1.0;
    }
    if (k < 20) {
        const t1 = 1.0 - Math.pow(2.0, -k);
        return (t1 - (e - x)) * twopk;
    }
    let y = x - (e + Math.pow(2.0, -k));
    y += 1.0;
    return y * twopk;
}

function plmTanh(x: number): number {
    if (x != x) {
        return x;
    }
    const ax = Math.abs(x);
    let z = 0.0;
    if (ax < 22.0) {
        if (ax < 3.725290298461914e-9) {    // 2^-28
            return x;
        }
        if (ax >= 1.0) {
            const t = plmExpm1(2.0 * ax);
            z = 1.0 - 2.0 / (t + 2.0);
        } else {
            const t = plmExpm1(-2.0 * ax);
            z = -t / (t + 2.0);
        }
    } else {
        z = 1.0;
    }
    return x >= 0.0 ? z : -z;
}

// ---------------------------------------------------------------- sorting

/**
 * Sort `order` (puff indices) by descending key, stably: Array.prototype.sort with (a, b) => b.key - a.key.
 * `tmp` is scratch, at least as long as order.
 */
function plmSortDescending(order: int[], keys: number[], tmp: int[]): void {
    const n = order.length;
    while (tmp.length < n) {
        tmp.push(0);
    }
    for (let width = 1; width < n; width *= 2) {
        for (let lo = 0; lo < n; lo += 2 * width) {
            const mid = lo + width < n ? lo + width : n;
            const hi = lo + 2 * width < n ? lo + 2 * width : n;
            let a = lo;
            let b = mid;
            let k = lo;
            while (a < mid && b < hi) {
                if (keys[order[b]] > keys[order[a]]) {
                    tmp[k] = order[b];
                    b++;
                } else {
                    tmp[k] = order[a];
                    a++;
                }
                k++;
            }
            while (a < mid) {
                tmp[k] = order[a];
                a++;
                k++;
            }
            while (b < hi) {
                tmp[k] = order[b];
                b++;
                k++;
            }
        }
        for (let i = 0; i < n; i++) {
            order[i] = tmp[i];
        }
    }
}

// ---------------------------------------------------------------- the train (consist.js)

/** A point on the line: track.js's frameAt, the fields the plume reads. */
class PlmFrame {
    x = 0.0;
    y = 0.0;
    z = 0.0;
    curvature = 0.0;
}

function plmFrameAt(track: Track, s: number, out: PlmFrame): void {
    const z = track.zOfS(s);
    const dx = track.slopeX(z);
    out.x = track.X(z);
    out.y = track.Y(z);
    out.z = z;
    const k = (track.slopeX(z + 6.0) - track.slopeX(z - 6.0)) / 12.0;
    out.curvature = k / Math.pow(1.0 + dx * dx, 1.5);
}

/** One vehicle as consist.js's update places it: position (true world) and quaternion. */
class PlmVehicle {
    index: int = 0;
    front = 0.0;
    length = 0.0;
    pivotFront = 0.0;
    pivotRear = 0.0;
    x = 0.0;
    y = 0.0;
    z = 0.0;
    qx = 0.0;
    qy = 0.0;
    qz = 0.0;
    qw = 1.0;

    setSpec(index: int, front: number, spec: number[]) {
        this.index = index;
        this.front = front;
        this.length = spec[0];
        this.pivotFront = spec[1];
        this.pivotRear = spec[2];
    }

    place(track: Track, sFront: number, time: number, speed: number, a: PlmFrame, b: PlmFrame) {
        const life = Math.min(1.0, speed / 14.0);
        plmFrameAt(track, sFront - this.front - this.pivotFront, a);
        plmFrameAt(track, sFront - this.front - this.pivotRear, b);
        const t = (this.length / 2.0 - this.pivotFront) / (this.pivotRear - this.pivotFront);
        this.x = a.x + (b.x - a.x) * t;
        this.y = a.y + (b.y - a.y) * t;
        this.z = a.z + (b.z - a.z) * t;
        // z.set(a - b).normalize(): three divides by multiplying with 1 / length
        let zx = a.x - b.x, zy = a.y - b.y, zz = a.z - b.z;
        let zl = Math.sqrt(zx * zx + zy * zy + zz * zz);
        if (zl == 0.0) zl = 1.0;
        const zi = 1.0 / zl;
        zx *= zi; zy *= zi; zz *= zi;
        // x.crossVectors(up, z).normalize()
        let xx = 1.0 * zz - 0.0 * zy, xy = 0.0 * zx - 0.0 * zz, xz = 0.0 * zy - 1.0 * zx;
        let xl = Math.sqrt(xx * xx + xy * xy + xz * xz);
        if (xl == 0.0) xl = 1.0;
        const xi = 1.0 / xl;
        xx *= xi; xy *= xi; xz *= xi;
        // y.crossVectors(z, x)
        const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
        // makeBasis(x, y, z), then Quaternion.setFromRotationMatrix
        const m11 = xx, m12 = yx, m13 = zx;
        const m21 = xy, m22 = yy, m23 = zy;
        const m31 = xz, m32 = yz, m33 = zz;
        const trace = m11 + m22 + m33;
        let qx = 0.0, qy = 0.0, qz = 0.0, qw = 1.0;
        if (trace > 0.0) {
            const s = 0.5 / Math.sqrt(trace + 1.0);
            qw = 0.25 / s;
            qx = (m32 - m23) * s;
            qy = (m13 - m31) * s;
            qz = (m21 - m12) * s;
        } else if (m11 > m22 && m11 > m33) {
            const s = 2.0 * Math.sqrt(1.0 + m11 - m22 - m33);
            qw = (m32 - m23) / s;
            qx = 0.25 * s;
            qy = (m12 + m21) / s;
            qz = (m13 + m31) / s;
        } else if (m22 > m33) {
            const s = 2.0 * Math.sqrt(1.0 + m22 - m11 - m33);
            qw = (m13 - m31) / s;
            qx = (m12 + m21) / s;
            qy = 0.25 * s;
            qz = (m23 + m32) / s;
        } else {
            const s = 2.0 * Math.sqrt(1.0 + m33 - m11 - m22);
            qw = (m21 - m12) / s;
            qx = (m13 + m31) / s;
            qy = (m23 + m32) / s;
            qz = 0.25 * s;
        }
        const curvature = (a.curvature + b.curvature) / 2.0;
        // Carriages never ride perfectly still: a slow roll, a quicker shudder and a little bounce.
        const phase = this.index * 2.37;
        const roll = life * (0.0042 * skSin(time * 2.1 + phase) + 0.0017 * skSin(time * 7.3 + phase * 3.0))
            - curvature * Math.min(speed * speed, 600.0) * 0.012;
        // q.setFromAxisAngle((0, 0, 1), roll), then quaternion.multiply(q)
        const half = roll / 2.0;
        const rs = skSin(half);
        const bx = 0.0 * rs, by = 0.0 * rs, bz = 1.0 * rs, bw = skCos(half);
        this.qx = qx * bw + qw * bx + qy * bz - qz * by;
        this.qy = qy * bw + qw * by + qz * bx - qx * bz;
        this.qz = qz * bw + qw * bz + qx * by - qy * bx;
        this.qw = qw * bw - qx * bx - qy * by - qz * bz;
        this.y += life * (0.007 * skSin(time * 9.4 + phase) + 0.004 * skSin(time * 15.7 + phase * 5.0));
    }

    /** A point given in this vehicle's frame, in true world metres (localToWorld: applyQuaternion, add). */
    toWorld(lx: number, ly: number, lz: number, out: number[]) {
        const qx = this.qx, qy = this.qy, qz = this.qz, qw = this.qw;
        const tx = 2.0 * (qy * lz - qz * ly);
        const ty = 2.0 * (qz * lx - qx * lz);
        const tz = 2.0 * (qx * ly - qy * lx);
        out[0] = lx + qw * tx + qy * tz - qz * ty + this.x;
        out[1] = ly + qw * ty + qz * tx - qx * tz + this.y;
        out[2] = lz + qw * tz + qx * ty - qy * tx + this.z;
    }
}

// ---------------------------------------------------------------- data in, data out

/** What the plume needs to know of a frame. */
@final
export class PlumeFrame {
    time = 0.0;
    dt = 0.0;
    sFront = 0.0;                 // the engine's front buffer, metres along the line
    speed = 0.0;
    camX = 0.0;                   // the camera in true world (z not origin-shifted)
    camY = 0.0;
    camZ = 0.0;
    // the camera's right, up and forward (its matrixWorld's columns 0, 1 and minus 2)
    rightX = 1.0;
    rightY = 0.0;
    rightZ = 0.0;
    upX = 0.0;
    upY = 1.0;
    upZ = 0.0;
    forwardX = 0.0;
    forwardY = 0.0;
    forwardZ = 1.0;
    cut: int = 0;                 // counts the camera's cuts
    aerialShot = false;           // the drone or inspect shot (never, in our app)
    interior = false;             // the camera rides inside the train
    tunnelFactor = 0.0;           // how deep the camera is in a bore
    originZ = 0.0;                // the floating origin
}

/**
 * The plume's opacity map toward the sun, which doubles as its shadow on the ground (ground-shadow.js): a GRID x
 * GRID map over the plane (e1, e2) through ref; cell (u, v) is at ref + e1 (umin + (u - 1) cell) + e2 (vmin +
 * (v - 1) cell). data is the opacity gathered, height the opacity-weighted height above ref.y.
 */
@final
export class PlumeSunMap {
    size: int = PLUME_GRID;
    data: f32[] = [];
    height: f32[] = [];
    ref: number[] = [0.0, 0.0, 0.0];
    e1: number[] = [1.0, 0.0, 0.0];
    e2: number[] = [0.0, 1.0, 0.0];
    umin = 0.0;
    vmin = 0.0;
    cell = 1.0;
    valid = false;
}

/** One puff of steam. */
class PlmPuff {
    alive = false;
    kind: int = 0;
    birth = 0.0;
    life = 1.0;
    x = 0.0;
    y = 0.0;
    z = 0.0;
    vx = 0.0;
    vy = 0.0;
    vz = 0.0;
    wx = 0.0;
    wz = 0.0;
    th = 0.4;
    tv = 0.6;
    buoy = 1.0;
    r0 = 0.3;
    rg = 3.0;
    tg = 1.5;
    rl = 0.2;
    ox = 0.0;
    oy = 0.0;
    oz = 0.0;
    phase = 0.0;
    rate = 1.0;
    rot = 0.0;
    spin = 0.0;
    variant: int = 0;
    alpha = 1.0;
    soot = 0.0;
    insideAtBirth = false;
    streakX = 0.0;
    streakY = 0.0;
    streakZ = 0.0;
    // evaluated every frame
    px = 0.0;
    py = 0.0;
    pz = 0.0;
    r = 0.0;
    a = 0.0;
    ero = 0.0;
    brk = 0.0;
    sootNow = 0.0;
    stretch = 0.0;
    sx = 0.0;
    sy = 0.0;
    sz = 0.0;
    tau = 0.0;
    open = 1.0;
    day = 1.0;
    glow = 0.0;
    drawAlpha = 0.0;
    drawEro = 0.0;
    su = 0.0;
    sv = 0.0;
    tauUp = 0.0;
    age = 0.0;
    sun = 1.0;
    belly = 1.0;
    mx = 0.0;
    my = 0.0;
    mz = 0.0;
    mass = 0.0;
    lowShade = 1.0;
    lastDraw: int = -2;
    sunEase = 1.0;
    bellyEase = 1.0;
}

/** The engine's steam (createPlume). */
@final
export class Plume {
    private world: Shared<World>;
    private rand = new Rng(1927);
    // The extra billows of the high chase view draw on their own stream, so every other puff (and with it
    // every low view of the plume) comes out the same whether or not they are shown.
    private swellRand = new Rng(6201);
    private puffs: PlmPuff[] = [];
    private cursor: int = 0;
    private acc: number[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    private burst = 0.0;                    // seconds left of the extra push out of a tunnel mouth
    private beat = 0.0;                     // metres of travel per exhaust beat (4 per revolution)
    private chimneyBack = 0.0;              // chimney behind the buffers
    // billows
    private billowSize = 1.0;
    private billowOx = 0.0;
    private billowOy = 0.0;
    private billowOz = 0.0;
    private billowLife = 1.0;
    private billowDens = 1.0;
    private billowPhase = 0.0;
    // locomotive pose at any distance
    private fa = new PlmFrame();
    private fb = new PlmFrame();
    private poseX = 0.0;
    private poseY = 0.0;
    private poseZ = 0.0;
    private poseFx = 0.0;
    private poseFy = 0.0;
    private poseFz = 1.0;
    private poseLx = 1.0;
    private poseLy = 0.0;
    private poseLz = 0.0;
    private poseUx = 0.0;
    private poseUy = 1.0;
    private poseUz = 0.0;
    private poseMid = 0.0;
    private anchor: number[] = [0.0, 0.0, 0.0];
    // the train (consist.js), placed for each frame from its sFront, time and speed
    private engine = new PlmVehicle();
    private last = new PlmVehicle();
    private ca = new PlmFrame();
    private cb = new PlmFrame();
    // tunnels near the train: per span its entry z, exit z and the arc length at the way out
    private spans: number[] = [];
    private spanKey = -1e9;
    // the engine's state between frames
    private hasPrev = false;
    private prevS = 0.0;
    private prevSpeed = 18.0;
    private accel = 0.0;
    private effort = 0.65;
    private working = 0.0;
    private wasInTunnel = false;
    // evaluation
    private alive: int[] = [];
    private distant = 0.0;                  // 0 for near cameras .. 1 for the wide valley views
    // The high chase view: the drone looking down on the train sees the exhaust swell into a body two to
    // three times as tall as the coaches, drifting off to the side away from it. Only the drone (and the
    // tool camera) can bring this on, so every view from rail height keeps the plume it was composed with.
    private aerialNow = 0.0;                // 0 .. 1
    private driftX = 1.0;                   // which way along x the swollen tail drifts, -1 .. 1
    private viewCut: int = -1;
    private point: number[] = [0.0, 0.0, 0.0];
    // the centre line
    private spW: number[] = [];
    private spX: number[] = [];
    private spY: number[] = [];
    private spZ: number[] = [];
    private spS: number[] = [];
    private spR: number[] = [];
    private spQ: number[] = [];
    private scratch: number[] = [];
    // self shadow
    private grid: f32[] = [];
    private heights: f32[] = [];
    private sorted: int[] = [];
    private sortKeys: number[] = [];
    private sortTmp: int[] = [];
    // hill and cutting shadow
    private lit: f32[] = [];
    private litZ = 0.0;
    // draw list
    private drawOrder: int[] = [];
    private drawCount: int = 0;             // numbers the draws, to know which puffs were lit on the last one

    /** The finished sun-facing map (also the plume's shadow on the ground). */
    sunMap = new PlumeSunMap();
    /** Per drawn puff, back to front, PLUME_DRAW_STRIDE numbers: px, py, pz, r, mass, drawEro, brk, sun, belly. */
    drawList: number[] = [];
    /** How many puffs the last write() drew. */
    drawn: int = 0;

    constructor(world: Shared<World>) {
        this.world = world;
        for (let i = 0; i < PLUME_CAPACITY; i++) {
            this.puffs.push(new PlmPuff());
            this.sortKeys.push(0.0);
        }
        const loco = VEHICLE_SPECS[0];
        this.beat = (DRIVER_RADIUS * Math.PI) / 2.0;
        this.chimneyBack = loco[0] / 2.0 - ANCHOR_CHIMNEY[2];
        this.poseMid = (loco[0] / 2.0 - loco[1]) / (loco[2] - loco[1]);
        // the consist's first and last vehicles
        let offset = 0.0;
        for (let k = 0; k < CONSIST.length; k++) {
            const spec = VEHICLE_SPECS[CONSIST[k]];
            if (k == 0) {
                this.engine.setSpec(k, offset, spec);
            } else if (k == CONSIST.length - 1) {
                this.last.setSpec(k, offset, spec);
            }
            offset += spec[0] + TRAIN_GAP;
        }
        for (let i = 0; i < PLM_BINS; i++) {
            this.spW.push(0.0);
            this.spX.push(0.0);
            this.spY.push(0.0);
            this.spZ.push(0.0);
            this.spS.push(0.0);
            this.spR.push(0.0);
            this.spQ.push(0.0);
            this.scratch.push(0.0);
        }
        for (let i = 0; i < PLUME_GRID * PLUME_GRID; i++) {
            this.grid.push(<f32>0.0);
            this.heights.push(<f32>0.0);
            this.sunMap.data.push(<f32>0.0);
            this.sunMap.height.push(<f32>0.0);
        }
        for (let i = 0; i < PLM_PROBES; i++) {
            this.lit.push(<f32>1.0);
        }
    }

    /** The puffs evaluated by the last evaluate(). */
    get aliveCount(): int {
        return this.alive.length;
    }

    /** How far the high chase view's swollen plume has come on, 0 .. 1. */
    get aerial(): number {
        return this.aerialNow;
    }

    private range(a: number, b: number): number {
        return a + (b - a) * this.rand.next();
    }

    private swellRange(a: number, b: number): number {
        return a + (b - a) * this.swellRand.next();
    }

    // -------------------------------------------------------------- billows
    // The exhaust leaves in uneven gulps. Each gulp has its own size, its own place off the centre line and its
    // own staying power, and runs smoothly into the next. That gives the plume lumps on a larger scale than the
    // puffs, without breaking it into a string of separate balls, and weak stretches that die first, where the
    // trail tears apart.
    private setBillow(phase: number) {
        const i = Math.floor(phase), t = phase - i;
        const f = t * t * (3.0 - 2.0 * t), j = i + 1.0;
        this.billowSize = lerp(plmGulpSize(i), plmGulpSize(j), f);
        this.billowOx = (lerp(plmHash(i, 3), plmHash(j, 3), f) - 0.5) * 1.2;
        this.billowOy = (lerp(plmHash(i, 4), plmHash(j, 4), f) - 0.47) * 0.76;
        this.billowOz = (lerp(plmHash(i, 5), plmHash(j, 5), f) - 0.5) * 0.7;
        this.billowLife = 0.74 + 0.48 * lerp(plmHash(i, 6), plmHash(j, 6), f);
        this.billowDens = lerp(plmGulpDensity(i), plmGulpDensity(j), f);
    }

    // -------------------------------------------------------------- locomotive pose at any distance
    private locoPose(sFront: number) {
        const track = this.world.value.track;
        const fa = this.fa, fb = this.fb;
        plmFrameAt(track, sFront - VEHICLE_SPECS[0][1], fa);
        plmFrameAt(track, sFront - VEHICLE_SPECS[0][2], fb);
        const mid = this.poseMid;
        this.poseX = fa.x + (fb.x - fa.x) * mid;
        this.poseY = fa.y + (fb.y - fa.y) * mid;
        this.poseZ = fa.z + (fb.z - fa.z) * mid;
        let fx = fa.x - fb.x, fy = fa.y - fb.y, fz = fa.z - fb.z;
        let n = hypot3(fx, fy, fz);
        if (n == 0.0) n = 1.0;
        fx /= n; fy /= n; fz /= n;
        let lx = fz, lz = -fx;                            // up x forward
        let m = hypot2(lx, lz);
        if (m == 0.0) m = 1.0;
        lx /= m; lz /= m;
        this.poseFx = fx; this.poseFy = fy; this.poseFz = fz;
        this.poseLx = lx; this.poseLy = 0.0; this.poseLz = lz;
        this.poseUx = fy * lz; this.poseUy = fz * lx - fx * lz; this.poseUz = -fy * lx;
    }

    private anchorAt(local: number[]) {
        this.anchor[0] = this.poseX + this.poseLx * local[0] + this.poseUx * local[1] + this.poseFx * local[2];
        this.anchor[1] = this.poseY + this.poseLy * local[0] + this.poseUy * local[1] + this.poseFy * local[2];
        this.anchor[2] = this.poseZ + this.poseLz * local[0] + this.poseUz * local[1] + this.poseFz * local[2];
    }

    // -------------------------------------------------------------- tunnels near the train
    private refreshSpans(z: number) {
        if (Math.abs(z - this.spanKey) < 60.0) return;
        this.spanKey = z;
        this.spans.length = 0;
        const world = this.world.value;
        const segs = world.layout.inRange(z - 900.0, z + 700.0);
        for (let k = 0; k < segs.length; k++) {
            if (world.layout.segments[segs[k]].type != SEG_TUNNEL) continue;
            const f = world.terrain.tunnelSpan(world.layout.segments[segs[k]]);
            const a = f.spanA, b = f.spanB;
            this.spans.push(a);
            this.spans.push(b);
            this.spans.push(world.track.sOfZ(b));     // third: arc length at the way out
        }
    }

    /** The span (index, stride 3) z is in, within margin, or -1. */
    private spanAt(z: number, margin: number): int {
        for (let i = 0; i < this.spans.length; i += 3) {
            if (z > this.spans[i] - margin && z < this.spans[i + 1] + margin) return i;
        }
        return -1;
    }

    // -------------------------------------------------------------- birth
    private alloc(): int {
        const k = this.cursor;
        this.cursor = (this.cursor + 1) % PLUME_CAPACITY;
        this.puffs[k].lastDraw = -2;
        return k;
    }

    /**
     * A billow of the high chase view. Its offsets are a place in the plume's cross-section (a unit disc), not a
     * multiple of its own size, so it fills out the swelling tube whatever its scale.
     */
    private spawnSwell(birth: number, sFront: number, speed: number, effort: number, beat: number) {
        const k = this.alloc();
        this.locoPose(sFront);
        const noise = this.world.value.noise;
        const p = this.puffs[k];
        p.alive = true; p.kind = PLM_SWELL; p.birth = birth;
        p.rot = this.swellRange(0.0, Math.PI * 2.0);
        p.spin = this.swellRange(-0.28, 0.28);
        p.phase = this.swellRange(0.0, 100.0);
        p.rate = this.swellRange(0.6, 1.2);
        const s1 = noise.noise1(birth * 2.3, 71.0), s3 = noise.noise1(birth * 1.7, 73.0), huge = noise.noise1(birth * 0.42, 75.0);
        const wind = 1.0 + 0.35 * noise.noise1(birth * 0.23, 76.0);
        p.wx = PLM_WIND_X * wind + 0.35 * huge;
        p.wz = PLM_WIND_Z * wind + 0.3 * s3;
        // A wide spread of lifetimes, so the tail thins out in stages instead of stopping at a rounded end.
        p.life = this.swellRange(2.9, 4.8) * this.billowLife * (1.0 - 0.3 * smoothstep(19.0, 36.0, speed));
        // Three clearly different sizes: a few great domes, middling billows and many small heads.
        const pick = this.swellRand.next();
        const size = pick < 0.17 ? this.swellRange(2.3, 3.0) : pick < 0.52 ? this.swellRange(1.35, 1.95) : this.swellRange(0.6, 1.1);
        const small = pick >= 0.52;
        p.r0 = 0.24;
        p.rg = size * (0.9 + 0.18 * this.billowSize);
        p.tg = this.swellRange(1.1, 1.9);
        p.rl = this.swellRange(0.06, 0.16);
        p.th = this.swellRange(0.38, 0.52);
        p.tv = this.swellRange(0.5, 0.68);
        p.buoy = this.swellRange(0.48, 0.76) + 0.2 * s1 + 0.2 * this.billowOy;
        const fwd = speed * this.swellRange(0.83, 0.92);
        const up = (5.4 + 2.2 * effort) * (0.84 + 0.32 * beat) * this.swellRange(0.92, 1.08);
        const out = this.swellRange(-0.5, 0.5);
        // Small heads ride on the skin of the tube, the great domes sit nearer its middle.
        const a = this.swellRand.next() * Math.PI * 2.0;
        const reach = small ? this.swellRange(0.55, 0.9) : this.swellRange(0.15, 0.7);
        p.ox = skCos(a) * reach + this.billowOx * 0.4;
        p.oy = skSin(a) * reach * 0.9 + this.billowOy * 0.5;
        p.oz = this.swellRange(-0.55, 0.55);
        const variant: int = Math.floor(this.swellRand.next() * PLM_WISPY_FIRST);
        p.variant = variant;
        if (this.swellRand.next() < 0.5) p.variant = -(p.variant + 1);
        p.alpha = (small ? this.swellRange(0.7, 0.9) : this.swellRange(0.62, 0.82)) * this.billowDens;
        p.soot = saturate(0.02 + this.swellRange(0.0, 0.07));
        this.anchorAt(ANCHOR_CHIMNEY);
        p.x = this.anchor[0] + this.swellRange(-0.15, 0.15);
        p.y = this.anchor[1] + this.swellRange(0.16, 0.3);
        p.z = this.anchor[2] + this.swellRange(-0.15, 0.15);
        p.vx = this.poseFx * fwd + this.poseLx * out;
        p.vy = this.poseFy * fwd + up;
        p.vz = this.poseFz * fwd + this.poseLz * out;
        p.streakX = this.poseFx * speed; p.streakY = this.poseFy * speed; p.streakZ = this.poseFz * speed;
        const span = this.spanAt(p.z, 0.0);
        p.insideAtBirth = span >= 0;
        if (span >= 0) {
            p.life *= 0.8; p.wx *= 0.2; p.wz *= 0.2;
        }
    }

    /**
     * Smoke the engine has left filling the bore, dragged out after it: it spills from under the crown of the
     * way out, rolls up the face of the portal and thins in the open air.
     */
    private spawnMouth(birth: number, span: int, speed: number) {
        const k = this.alloc();
        const track = this.world.value.track;
        const p = this.puffs[k];
        p.alive = true; p.kind = PLM_MOUTH; p.birth = birth;
        p.rot = this.swellRange(0.0, Math.PI * 2.0);
        p.spin = this.swellRange(-0.45, 0.45);
        p.phase = this.swellRange(0.0, 100.0);
        p.rate = this.swellRange(0.8, 1.5);
        p.wx = PLM_WIND_X * 0.7; p.wz = 0.15;
        p.life = this.swellRange(2.4, 4.8);
        p.r0 = this.swellRange(0.45, 0.75);
        const big = this.swellRand.next() < 0.2;
        p.rg = big ? this.swellRange(1.6, 2.3) : this.swellRange(0.45, 1.2);
        p.tg = this.swellRange(1.0, 1.8);
        p.rl = this.swellRange(0.08, 0.2);
        p.th = this.swellRange(0.8, 1.5);
        p.tv = 0.8;
        p.buoy = this.swellRange(1.7, 3.7);          // warm and trapped until now: it rolls up the face of the portal
        const z = this.spans[span + 1] - this.swellRange(1.2, 6.5);
        const d0 = this.swellRange(-1.0, 1.0);
        const d = d0 * this.swellRange(0.5, 4.0);
        const crown = PLM_TUNNEL_SPRING + Math.sqrt(Math.max(0.0, PLM_TUNNEL_HALF_W * PLM_TUNNEL_HALF_W - d * d));
        p.x = track.X(z) + d;
        p.y = track.Y(z) + crown - this.swellRange(1.1, 2.2);
        p.z = z;
        const outward = this.swellRange(2.2, 5.2) * (0.55 + 0.45 * Math.min(1.0, speed / 18.0));
        p.vx = d * this.swellRange(0.1, 0.55);
        p.vy = this.swellRange(0.1, 1.9);
        p.vz = outward;
        p.ox = this.swellRange(-0.35, 0.35); p.oy = this.swellRange(-0.25, 0.35); p.oz = this.swellRange(-0.3, 0.3);
        if (this.swellRand.next() < 0.45) {
            const v: int = Math.floor(this.swellRand.next() * (PLM_ATLAS_VARIANTS - PLM_WISPY_FIRST));
            p.variant = PLM_WISPY_FIRST + v;
        } else {
            const v: int = Math.floor(this.swellRand.next() * PLM_WISPY_FIRST);
            p.variant = v;
        }
        if (this.swellRand.next() < 0.5) p.variant = -(p.variant + 1);
        p.alpha = this.swellRange(0.34, 0.58);
        p.soot = this.swellRange(0.22, 0.42);
        p.streakX = 0.0; p.streakY = 0.0; p.streakZ = 0.0;
        p.insideAtBirth = true;
    }

    private spawn(kind: int, birth: number, sFront: number, speed: number, effort: number, beat: number, side: number) {
        const k = this.alloc();
        this.locoPose(sFront);
        const noise = this.world.value.noise;
        const p = this.puffs[k];
        p.alive = true; p.kind = kind; p.birth = birth;
        p.rot = this.range(0.0, Math.PI * 2.0);
        p.spin = this.range(-0.35, 0.35);
        p.phase = this.range(0.0, 100.0);
        p.rate = this.range(0.7, 1.4);
        // Coherent in birth time, so neighbouring puffs swell and wander together: the big lumps of the plume.
        const s1 = noise.noise1(birth * 2.3, 71.0), s2 = noise.noise1(birth * 2.1, 72.0), s3 = noise.noise1(birth * 1.7, 73.0);
        const big = noise.noise1(birth * 0.9, 74.0), huge = noise.noise1(birth * 0.42, 75.0);
        const wind = 1.0 + 0.35 * noise.noise1(birth * 0.23, 76.0);
        p.wx = PLM_WIND_X * wind + 0.35 * huge;
        p.wz = PLM_WIND_Z * wind + 0.3 * s3;
        // 0 the chimney, 1 a cylinder cock, 2 the safety valves
        let anchor: int = 0;
        let fwd = 0.0, up = 0.0, out = 0.0, jitter = 0.1;

        if (kind == PLM_CORE || kind == PLM_BURST) {
            const swell = (1.0 + 0.16 * big + 0.12 * huge) * this.billowSize;
            p.life = this.range(2.8, 4.1) * this.billowLife * (kind == PLM_BURST ? 0.85 : 1.0);
            p.r0 = this.range(0.27, 0.35);
            p.rg = this.range(1.25, 1.9) * swell * (0.85 + 0.2 * effort);
            p.tg = this.range(1.15, 1.6);
            p.rl = this.range(0.07, 0.14);
            p.th = this.range(0.34, 0.52);
            p.tv = this.range(0.5, 0.68);
            p.buoy = this.range(0.48, 0.76) + 0.22 * s1 + 0.2 * this.billowOy;
            fwd = speed * this.range(0.84, 0.93);
            up = (5.4 + 2.2 * effort) * (0.84 + 0.32 * beat) * this.range(0.92, 1.08) * (1.0 + 0.1 * big + 0.12 * this.billowOy);
            out = this.range(-0.5, 0.5);
            p.ox = this.billowOx * 0.9 + s1 * 0.2 + this.range(-0.28, 0.28);
            p.oy = this.billowOy * 0.85 + s2 * 0.18 + this.range(-0.22, 0.22);
            p.oz = this.billowOz * 0.8 + s3 * 0.2 + this.range(-0.55, 0.55);
            const variant: int = Math.floor(this.rand.next() * PLM_WISPY_FIRST);
            p.variant = variant;
            p.alpha = this.range(0.74, 0.9) * this.billowDens;
            // Patches of warmer, dirtier and cleaner steam roll out together.
            p.soot = saturate(0.03 + 0.2 * Math.max(0.0, noise.noise1(birth * 1.3, 77.0)) * effort
                + 0.08 * Math.max(0.0, noise.noise1(birth * 3.4, 78.0)) + this.range(0.0, 0.07));
            if (kind == PLM_BURST) {
                // The bore's stale smoke dragged out with the engine: thinner, greyer, spreading wide.
                p.buoy += 0.5; up *= 0.8; p.rg *= 1.2; out = this.range(-2.4, 2.4);
                p.alpha *= 0.6; p.soot = saturate(p.soot + 0.16);
            }
        } else if (kind == PLM_KNUCKLE) {
            // Smaller billows riding on the skin of the main mass: the cauliflower surface.
            const a = this.rand.next() * Math.PI * 2.0;
            const c = this.range(-0.65, 0.9), r = Math.sqrt(1.0 - c * c);
            p.life = this.range(1.8, 3.2) * this.billowLife;
            p.r0 = this.range(0.15, 0.24);
            const skin = this.rand.next();
            p.rg = (0.4 + 1.15 * skin * skin) * this.billowSize * (1.0 + 0.14 * big);
            p.tg = this.range(0.95, 1.5);
            p.rl = this.range(0.05, 0.12);
            p.th = this.range(0.36, 0.52);
            p.tv = this.range(0.5, 0.68);
            p.buoy = this.range(0.48, 0.78) + 0.22 * s1 + 0.2 * this.billowOy;
            fwd = speed * this.range(0.83, 0.93);
            up = (5.4 + 2.2 * effort) * (0.84 + 0.32 * beat) * this.range(0.9, 1.08) * (1.0 + 0.1 * big + 0.12 * this.billowOy);
            out = this.range(-0.7, 0.7);
            const reach = this.range(0.85, 1.35);
            p.ox = this.billowOx * 0.9 + skCos(a) * r * reach;
            p.oy = this.billowOy * 0.85 + c * reach * 0.82;
            p.oz = this.billowOz * 0.9 + skSin(a) * r * reach;
            const variant: int = Math.floor(this.rand.next() * PLM_WISPY_FIRST);
            p.variant = variant;
            p.alpha = this.range(0.6, 0.82) * this.billowDens;
            p.soot = saturate(0.03 + this.range(0.0, 0.08));
            jitter = 0.16;
        } else if (kind == PLM_WISP) {
            // Torn shreds pulled off the flanks and belly where the plume breaks up. They stay hidden inside the
            // young exhaust and only show once the mass starts to come apart.
            const a = this.rand.next() * Math.PI * 2.0;
            const c = this.range(-0.8, 0.45), r = Math.sqrt(1.0 - c * c);
            p.life = this.range(2.2, 4.0) * this.billowLife;
            p.r0 = 0.18;
            p.rg = this.range(0.75, 1.45);
            p.tg = this.range(1.1, 1.8);
            p.rl = this.range(0.14, 0.3);
            p.th = this.range(0.36, 0.56);
            p.tv = this.range(0.5, 0.7);
            p.buoy = this.range(0.3, 0.8);
            fwd = speed * this.range(0.8, 0.93);
            up = (5.2 + 2.1 * effort) * this.range(0.78, 1.04);
            out = this.range(-1.3, 1.3);
            const reach = this.range(0.9, 1.5);
            p.ox = this.billowOx + skCos(a) * r * reach;
            p.oy = this.billowOy * 0.6 + c * reach * 0.8;
            p.oz = this.billowOz + skSin(a) * r * reach;
            const variant: int = Math.floor(this.rand.next() * (PLM_ATLAS_VARIANTS - PLM_WISPY_FIRST));
            p.variant = PLM_WISPY_FIRST + variant;
            p.alpha = this.range(0.5, 0.72);
            p.soot = saturate(0.04 + this.range(0.0, 0.1));
            jitter = 0.2;
        } else if (kind == PLM_JET) {
            // The hard blast at the lip: small, dense and fast, gone within a few metres.
            p.life = this.range(0.55, 0.9);
            p.r0 = this.range(0.25, 0.3); p.rg = this.range(0.6, 0.92); p.tg = 0.42; p.rl = 0.26;
            p.th = this.range(0.36, 0.5); p.tv = this.range(0.5, 0.66); p.buoy = this.range(0.55, 0.85);
            fwd = speed * this.range(0.87, 0.94);
            up = (5.9 + 2.4 * effort) * (0.88 + 0.26 * beat) * this.range(0.88, 1.06);
            out = this.range(-0.3, 0.3);
            p.ox = this.range(-0.22, 0.22); p.oy = this.range(-0.22, 0.22); p.oz = this.range(-0.22, 0.22);
            const variant: int = Math.floor(this.rand.next() * PLM_WISPY_FIRST);
            p.variant = variant;
            p.alpha = this.range(0.86, 0.98);
            p.soot = saturate(0.2 + this.range(0.0, 0.12) + 0.14 * Math.max(0.0, effort - 0.6));
            jitter = 0.045;
        } else if (kind == PLM_COCK) {
            // Cylinder drain cocks: hard flat jets either side that bloom and vanish.
            anchor = 1;
            p.life = this.range(0.6, 2.1);
            p.r0 = 0.07; p.rg = this.range(0.3, 0.85); p.tg = 0.5; p.rl = this.range(0.2, 0.55);
            p.th = this.range(0.22, 0.62); p.tv = 0.5; p.buoy = this.range(0.2, 1.9);
            fwd = speed * this.range(0.6, 0.98) + this.range(-1.0, 4.5);
            up = this.range(-1.5, 0.9);
            const r1 = this.rand.next();
            const r2 = this.rand.next();
            const spread = 11.0 * r1 * r2;
            out = side * (2.5 + spread + this.range(0.0, 1.5));
            p.ox = this.range(-0.5, 0.5); p.oy = this.range(-0.15, 0.5); p.oz = this.range(-0.5, 0.5);
            if (this.rand.next() < 0.4) {
                const v: int = Math.floor(this.rand.next() * (PLM_ATLAS_VARIANTS - PLM_WISPY_FIRST));
                p.variant = PLM_WISPY_FIRST + v;
            } else {
                const v: int = Math.floor(this.rand.next() * PLM_WISPY_FIRST);
                p.variant = v;
            }
            p.alpha = this.range(0.2, 0.42);
            p.soot = 0.0;
            jitter = 0.16;
        } else {
            // Safety valves: a short, hot, very white feather of steam above the firebox. It condenses and is
            // gone within a couple of metres, so it never hangs about as a faint ball of its own.
            anchor = 2;
            p.life = this.range(0.13, 0.23);
            p.r0 = 0.13; p.rg = this.range(0.24, 0.42); p.tg = 0.4; p.rl = 0.2;
            p.th = this.range(0.3, 0.4); p.tv = 0.3; p.buoy = this.range(0.5, 0.9);
            fwd = speed * this.range(0.86, 0.95);
            up = this.range(3.4, 5.0);
            out = this.range(-0.5, 0.5);
            p.ox = this.range(-0.3, 0.3); p.oy = this.range(-0.3, 0.3); p.oz = this.range(-0.3, 0.3);
            if (this.rand.next() < 0.5) {
                const v: int = Math.floor(this.rand.next() * (PLM_ATLAS_VARIANTS - PLM_WISPY_FIRST));
                p.variant = PLM_WISPY_FIRST + v;
            } else {
                const v: int = Math.floor(this.rand.next() * PLM_WISPY_FIRST);
                p.variant = v;
            }
            p.alpha = this.range(0.34, 0.5);
            p.soot = 0.0;
            jitter = 0.05;
        }
        // Hot steam spreads upward and sideways far more readily than it sags.
        if ((kind == PLM_CORE || kind == PLM_KNUCKLE) && p.oy < 0.0) p.oy *= 0.55;
        // No lone ball may pop out of the top: anything reaching far above the rest is drawn back in.
        if ((kind == PLM_CORE || kind == PLM_KNUCKLE || kind == PLM_WISP) && p.oy > 0.6) p.oy = 0.6 + (p.oy - 0.6) * 0.2;
        // At speed the slipstream shreds the plume sooner, and each puff is smeared wider.
        const fast = smoothstep(19.0, 36.0, speed);
        if (kind == PLM_CORE || kind == PLM_KNUCKLE || kind == PLM_WISP) {
            p.life *= 1.0 - 0.3 * fast; p.rg *= 1.0 + 0.2 * fast; p.th *= 1.0 - 0.12 * fast;
            const tight = 1.0 - 0.34 * fast;
            p.ox *= tight; p.oy *= tight; p.oz *= tight;
        }
        if (this.rand.next() < 0.5) p.variant = -(p.variant + 1);      // mirrored copies double the library
        if (anchor == 0) {
            this.anchorAt(ANCHOR_CHIMNEY);
        } else if (anchor == 2) {
            this.anchorAt(PLM_SAFETY_VALVES);
        } else if (side > 0.0) {
            this.anchorAt(PLM_COCK_LEFT);
        } else {
            this.anchorAt(PLM_COCK_RIGHT);
        }
        p.x = this.anchor[0] + this.range(-jitter, jitter);
        // The blast starts right on the lip so it is joined to the chimney; the broader puffs start just clear.
        p.y = this.anchor[1] + (kind == PLM_JET ? this.range(0.02, 0.1) : anchor == 0 ? this.range(0.16, 0.3) : this.range(-0.04, 0.12));
        p.z = this.anchor[2] + this.range(-jitter, jitter);
        p.vx = this.poseFx * fwd + this.poseLx * out;
        p.vy = this.poseFy * fwd + up;
        p.vz = this.poseFz * fwd + this.poseLz * out;
        // Velocity of the emitter, for stretching young puffs along the line of the jet.
        p.streakX = this.poseFx * speed; p.streakY = this.poseFy * speed; p.streakZ = this.poseFz * speed;
        const span = this.spanAt(p.z, 0.0);
        p.insideAtBirth = span >= 0;
        if (span >= 0) {
            p.life *= 0.8; p.wx *= 0.2; p.wz *= 0.2;
        }
    }

    // -------------------------------------------------------------- emission
    /** One substep of the emitters at absolute time t with the engine front at arc length s. */
    private emit(t: number, s: number, speed: number, effort: number, working: number, h: number) {
        const noise = this.world.value.noise;
        const acc = this.acc;
        const frac = ((s / this.beat) % 1.0 + 1.0) % 1.0;
        const chuff = Math.floor(s / this.beat);
        const lump = Math.max(0.0, skCos((frac - 0.22) * Math.PI * 2.0));
        const beat = lump * lump;                              // mean about 0.25
        // At a crawl each beat is a separate ball; at speed they merge into a rolling column.
        const pulseDepth = lerp(0.85, 0.34, smoothstep(4.0, 20.0, speed)) * (1.0 - 0.55 * smoothstep(21.0, 34.0, speed));
        const pulse = 1.0 - pulseDepth + pulseDepth * beat * 4.0;
        // ((chuff * 2654435761) >>> 0): the product in doubles (exact), then ToUint32
        const product = chuff * 2654435761.0;
        const strength = 0.78 + 0.22 * ((product - 4294967296.0 * Math.floor(product / 4294967296.0)) / 4294967296.0);

        // Gulps of exhaust: about four a second at speed. Most of each gulp's steam leaves in its middle.
        this.billowPhase += h * lerp(1.7, 2.5, smoothstep(3.0, 17.0, speed)) * (1.0 + 0.4 * noise.noise1(t * 1.9, 91.0));
        this.setBillow(this.billowPhase);
        const swell = skSin((this.billowPhase % 1.0) * Math.PI);
        const gulp = 0.87 + 0.26 * swell * swell;

        const pace = 12.0 + 1.5 * Math.min(speed, 36.0);
        acc[PLM_CORE] += pace * pulse * gulp * (0.7 + 0.3 * effort) * strength * h;
        acc[PLM_KNUCKLE] += pace * 1.08 * pulse * gulp * (0.75 + 0.25 * effort) * h;
        acc[PLM_JET] += (20.0 + 1.7 * Math.min(speed, 36.0)) * (0.7 + beat * 1.2) * h;
        acc[PLM_WISP] += (9.0 + 0.7 * Math.min(speed, 36.0)) * h;
        if (this.burst > 0.0) acc[PLM_BURST] += 16.0 * h;
        // The bore breathes out behind the engine for a few seconds after the chimney has cleared it.
        for (let i = 0; i < this.spans.length; i += 3) {
            const since = (s - this.chimneyBack - this.spans[i + 2]) / Math.max(speed, 6.0);
            if (since < -0.3 || since > 6.0) continue;
            acc[PLM_MOUTH] += 34.0 * smoothstep(-0.3, 0.25, since) * (0.28 + 0.72 * skExp(-since / 2.2))
                * (1.0 - smoothstep(4.4, 6.0, since)) * (0.55 + 0.9 * Math.max(0.0, noise.noise1(t * 1.7, 93.0) + 0.45)) * h;
            while (acc[PLM_MOUTH] >= 1.0) {
                acc[PLM_MOUTH] -= 1.0;
                this.spawnMouth(t, i, speed);
            }
        }
        acc[PLM_SWELL] += (6.0 + 0.85 * Math.min(speed, 24.0)) * (0.75 + pulse * 0.25) * h;
        while (acc[PLM_SWELL] >= 1.0) {
            acc[PLM_SWELL] -= 1.0;
            this.spawnSwell(t, s, speed, effort * strength, beat);
        }
        while (acc[PLM_WISP] >= 1.0) {
            acc[PLM_WISP] -= 1.0;
            this.spawn(PLM_WISP, t, s, speed, effort * strength, beat, 1.0);
        }
        while (acc[PLM_JET] >= 1.0) {
            acc[PLM_JET] -= 1.0;
            this.spawn(PLM_JET, t, s, speed, effort * strength, beat, 1.0);
        }
        while (acc[PLM_CORE] >= 1.0) {
            acc[PLM_CORE] -= 1.0;
            this.spawn(PLM_CORE, t, s, speed, effort * strength, beat, 1.0);
        }
        while (acc[PLM_KNUCKLE] >= 1.0) {
            acc[PLM_KNUCKLE] -= 1.0;
            this.spawn(PLM_KNUCKLE, t, s, speed, effort * strength, beat, 1.0);
        }
        while (acc[PLM_BURST] >= 1.0) {
            acc[PLM_BURST] -= 1.0;
            this.spawn(PLM_BURST, t, s, speed, effort, beat, 1.0);
        }

        // Drain cocks blow when starting, creeping or pulling hard; the two cylinders alternate.
        if (working > 0.02) {
            const sideBeat = chuff % 2.0 == 0.0 ? 1.0 : -1.0;
            acc[PLM_COCK] += 112.0 * working * (0.65 + beat * 1.4) * h;
            while (acc[PLM_COCK] >= 1.0) {
                acc[PLM_COCK] -= 1.0;
                const side = this.rand.next() < 0.72 ? sideBeat : -sideBeat;
                this.spawn(PLM_COCK, t, s, speed, effort, beat, side);
            }
        }
        // The safety valves lift now and then, longer when the engine is standing with a full head of steam.
        const cycle = ((t / 21.0 + 0.13) % 1.0 + 1.0) % 1.0;
        const share = speed < 5.0 ? 0.55 : 0.36;
        if (cycle < share) {
            const ease = smoothstep(0.0, 0.04, cycle) * smoothstep(share, share - 0.05, cycle);
            acc[PLM_VALVE] += 64.0 * ease * h;
            while (acc[PLM_VALVE] >= 1.0) {
                acc[PLM_VALVE] -= 1.0;
                this.spawn(PLM_VALVE, t, s, speed, effort, beat, 1.0);
            }
        }
    }

    private effortFor(speed: number, accel: number, s: number): number {
        const track = this.world.value.track;
        const z = track.zOfS(s);
        const climb = (track.Y(z + 4.0) - track.Y(z - 4.0)) / 8.0;
        return plmClamp(0.66 + accel * 0.2 + climb * 26.0 + (speed - 18.0) * 0.008, 0.3, 1.3);
    }

    private cocksFor(speed: number, accel: number): number {
        return Math.max(speed < 0.2 ? 0.28 : smoothstep(8.5, 3.0, speed), saturate((accel - 0.6) / 2.4));
    }

    /** Rebuild the recent past as if the engine had been running steadily up to this moment (after a jump). */
    reset(frame: PlumeFrame) {
        for (let i = 0; i < PLUME_CAPACITY; i++) this.puffs[i].alive = false;
        this.cursor = 0;
        for (let i = 0; i < this.acc.length; i++) this.acc[i] = 0.0;
        this.burst = 0.0;
        const sFront = frame.sFront, speed = frame.speed, time = frame.time;
        this.billowPhase = Math.max(0.0, time - PLM_HISTORY) * 2.5;
        const effort = this.effortFor(speed, 0.0, sFront);
        const working = this.cocksFor(speed, 0.0);
        this.refreshSpans(this.world.value.track.zOfS(sFront));
        // -1 nothing seen yet, 0 outside, 1 inside
        let wasInside: int = -1;
        let tick: int = 0;
        for (let back = PLM_HISTORY; back > 0.0; back -= PLM_SUBSTEP) {
            const s = sFront - speed * back;
            if (tick % 12 == 0) {
                const inside = this.spanAt(this.world.value.track.zOfS(s - this.chimneyBack), 0.0) >= 0;
                if (wasInside == 1 && !inside) this.burst = 1.3;
                wasInside = inside ? 1 : 0;
            }
            tick++;
            this.burst = Math.max(0.0, this.burst - PLM_SUBSTEP);
            this.emit(time - back, s, speed, effort, working, PLM_SUBSTEP);
        }
        this.wasInTunnel = wasInside == 1;
        this.hasPrev = true;
        this.prevS = sFront; this.prevSpeed = speed;
        this.accel = 0.0; this.effort = effort; this.working = working;
    }

    /** Emits the steam of the time since the last frame (or rebuilds it all after a jump of more than 25 m). */
    advance(frame: PlumeFrame) {
        const dt = frame.dt, sFront = frame.sFront, speed = frame.speed, time = frame.time;
        this.refreshSpans(this.world.value.track.zOfS(sFront));
        if (!this.hasPrev || Math.abs(sFront - this.prevS) > 25.0) {
            this.reset(frame);
            return;
        }
        if (dt <= 0.0) return;
        const accel = (speed - this.prevSpeed) / dt;
        this.accel += (accel - this.accel) * (1.0 - skExp(-dt * 3.0));
        this.effort += (this.effortFor(speed, this.accel, sFront) - this.effort) * (1.0 - skExp(-dt * 1.6));
        const target = this.cocksFor(speed, this.accel);
        this.working += (target - this.working) * (1.0 - skExp(-dt * (target > this.working ? 5.0 : 1.1)));

        const inside = this.spanAt(this.world.value.track.zOfS(sFront - this.chimneyBack), 0.0) >= 0;
        if (this.wasInTunnel && !inside) this.burst = 1.3;
        this.wasInTunnel = inside;
        this.burst = Math.max(0.0, this.burst - dt);

        const steps: int = Math.min(24.0, Math.max(1.0, Math.ceil(dt / PLM_SUBSTEP)));
        const h = dt / steps;
        const s0 = this.prevS, t0 = time - dt;
        for (let i = 1; i <= steps; i++) {
            const f = <number>i / steps;
            this.emit(t0 + dt * f, s0 + (sFront - s0) * f, speed, this.effort, this.working, h);
        }
        this.prevS = sFront; this.prevSpeed = speed;
    }

    // -------------------------------------------------------------- evaluation
    /** The train as consist.js's update places it for this frame: the engine and the last coach. */
    private placeTrain(frame: PlumeFrame) {
        const track = this.world.value.track;
        this.engine.place(track, frame.sFront, frame.time, frame.speed, this.ca, this.cb);
        this.last.place(track, frame.sFront, frame.time, frame.speed, this.ca, this.cb);
    }

    private watchView(frame: PlumeFrame, farOff: number) {
        const track = this.world.value.track;
        const engine = this.engine;
        let want = 0.0;
        if (frame.aerialShot && !frame.interior) {
            const flat = hypot2(frame.camX - engine.x, frame.camZ - engine.z);
            want = smoothstep(6.0, 10.5, frame.camY - track.Y(frame.camZ)) * smoothstep(15.0, 28.0, flat) * (1.0 - farOff);
            // Close to a bore the cutting and the portal must stay readable.
            for (let i = 0; i < this.spans.length; i += 3) {
                if (engine.z > this.spans[i] - 90.0 && engine.z < this.spans[i + 1] + 45.0) want = 0.0;
            }
        }
        // Away from the camera: the swelling tail must never roll over the train it came from
        // (consist.pointAlong(sFront, 20, 0, 0): the line 20 m behind the front buffer).
        const noseX = track.X(track.zOfS(frame.sFront - 20.0));
        const away = plmClamp((noseX - frame.camX) / 8.0, -1.0, 1.0);
        if (frame.cut != this.viewCut) {
            this.viewCut = frame.cut;
            this.aerialNow = want;
            this.driftX = away >= 0.0 ? 1.0 : -1.0;
        } else {
            // Within a shot it only ever eases, over seconds, as the drone climbs or swings.
            const k = 1.0 - skExp(-Math.max(frame.dt, 0.0) / 2.6);
            this.aerialNow += (want - this.aerialNow) * k;
            this.driftX += (away - this.driftX) * k * 0.5;
        }
    }

    /** Where every live puff is this frame, how big, how dense and how lit by the tunnels and lamps. */
    evaluate(frame: PlumeFrame, lamps: number) {
        this.placeTrain(frame);
        const time = frame.time;
        this.alive.length = 0;
        const tail = this.last.z - 11.0;
        this.engine.toWorld(PLM_CAB_GLOW[0], PLM_CAB_GLOW[1], PLM_CAB_GLOW[2], this.point);
        const cabX = this.point[0], cabY = this.point[1], cabZ = this.point[2];
        this.engine.toWorld(ANCHOR_HEADLAMP[0], ANCHOR_HEADLAMP[1], ANCHOR_HEADLAMP[2], this.point);
        const lampX = this.point[0], lampY = this.point[1], lampZ = this.point[2];
        this.locoPose(frame.sFront);
        const roofZ = this.poseZ - 1.5;
        const trailStretch = smoothstep(2.0, 9.0, frame.speed);
        // From far off, the thinned end of the trail still reads as a pale line against the land (we see through
        // far more of it per pixel), so a distant camera is shown more of it.
        const farOff = smoothstep(130.0, 270.0, hypot3(this.engine.x - frame.camX, this.engine.y - frame.camY, this.engine.z - frame.camZ));
        const persist = lerp(1.0, PLM_LINGER, farOff);
        this.distant = farOff;
        this.watchView(frame, farOff);
        const distant = this.distant, aerial = this.aerialNow, driftX = this.driftX;
        const world = this.world.value;
        const track = world.track;
        const noise = world.noise;
        // Is the camera still looking out through a tunnel mouth? (frame.tunnelFactor measures depth and has all
        // but gone by the portal, which is just when the plume stands against the blinding exit.)
        let bore = 0.0;
        const around = this.spans.length > 0 ? this.spanAt(frame.camZ, 0.0) : -1;
        if (around >= 0 && Math.abs(frame.camX - track.X(frame.camZ)) < PLM_TUNNEL_HALF_W + 1.0
            && frame.camY - track.Y(frame.camZ) < PLM_TUNNEL_SPRING + PLM_TUNNEL_HALF_W) {
            bore = smoothstep(0.0, 5.0, Math.min(frame.camZ - this.spans[around], this.spans[around + 1] - frame.camZ));
        }

        for (let i = 0; i < PLUME_CAPACITY; i++) {
            const p = this.puffs[i];
            if (!p.alive) continue;
            const age = time - p.birth;
            if (age >= p.life * PLM_LINGER) {
                p.alive = false;
                continue;
            }
            if (p.kind == PLM_SWELL && aerial < 0.02) continue;
            const kind = p.kind;
            const long = kind == PLM_CORE || kind == PLM_KNUCKLE || kind == PLM_WISP || kind == PLM_SWELL;
            const span0 = long ? p.life * Math.min(PLM_LINGER, persist + 0.48 * aerial) : p.life;
            if (age < 0.0 || age >= span0) continue;
            const u = age / span0;
            const eh = skExp(-age / p.th), ev = skExp(-age / p.tv);
            const kh = p.th * (1.0 - eh), kv = p.tv * (1.0 - ev);
            let x = p.x + p.wx * age + (p.vx - p.wx) * kh;
            let y = p.y + p.buoy * PLM_RISE_TIME * (1.0 - skExp(-age / PLM_RISE_TIME)) + 0.05 * age + (p.vy - p.buoy) * kv;
            let z = p.z + p.wz * age + (p.vz - p.wz) * kh;
            const body = kind == PLM_CORE || kind == PLM_KNUCKLE || kind == PLM_BURST || kind == PLM_SWELL;
            let r = p.r0 + p.rg * (1.0 - skExp(-age / p.tg)) + p.rl * age;
            // Steam that is evaporating shrinks as well as fades, so the trail narrows into separate rags rather
            // than growing into broad faint sheets. The blast at the lip shrinks sooner: a fading card that kept
            // its size would hang beside the plume as a see-through disc.
            const waste = body || kind == PLM_WISP ? 1.0 - 0.36 * smoothstep(0.55, 1.0, u)
                : kind == PLM_JET ? 1.0 - 0.46 * smoothstep(0.42, 0.95, u) : 1.0;
            // How far this puff has swollen toward the big chase-view plume.
            const swollen = aerial > 0.0 && (body || kind == PLM_WISP) ? aerial * smoothstep(0.25, 2.1, age) : 0.0;

            // Billows wander from the centre line as they age, and keep slowly rolling.
            const spread = smoothstep(0.08, 1.5, age);
            const roll = age * p.rate;
            const churn = 0.16 * spread;
            if (kind == PLM_SWELL) {
                const tube = 0.35 + 4.7 * (1.0 - skExp(-age / 1.9));
                x += tube * p.ox * spread + r * churn * skSin(roll * 1.9 + p.phase);
                y += tube * p.oy * spread * 0.82 + r * churn * 0.8 * skSin(roll * 2.4 + p.phase * 1.7);
                z += tube * p.oz * spread + r * churn * skSin(roll * 1.6 + p.phase * 2.3);
            } else {
                const wide = 1.0 + 0.45 * swollen;
                x += r * (p.ox * spread * 0.76 * wide + churn * skSin(roll * 1.9 + p.phase));
                y += r * (p.oy * spread * 0.6 * wide + churn * 0.8 * skSin(roll * 2.4 + p.phase * 1.7));
                z += r * (p.oz * spread * 0.76 + churn * skSin(roll * 1.6 + p.phase * 2.3));
            }
            r *= waste;
            // The wide views also see a fuller, taller trail, or at 300 m it shrinks to a chalk line. The change
            // comes with the cut to that camera, so it is never seen happening.
            if (distant > 0.0) {
                r *= 1.0 + 0.42 * distant * smoothstep(0.1, 1.4, age);
                y += 1.7 * distant * (1.0 - skExp(-age / 1.3));
            }
            if (aerial > 0.0 && (body || kind == PLM_WISP || kind == PLM_JET)) {
                // Higher, fatter, and carried off to the side as it ages.
                r *= 1.0 + (kind == PLM_SWELL ? 0.0 : 0.45) * swollen;
                y += aerial * 2.4 * (1.0 - skExp(-age / 1.5));
                const late = Math.max(0.0, age - 0.5);
                x += aerial * driftX * (3.1 * late * late) / (late + 1.5);
                // The breeze is never even: the big body wanders sideways and up and down in long slow bends,
                // coherent with birth time so that neighbours bend together and it stays one trail.
                const bend = aerial * smoothstep(0.8, 3.2, age);
                if (bend > 0.0) {
                    x += bend * 2.6 * noise.noise1(p.birth * 0.62, 81.0);
                    y += bend * 1.35 * noise.noise1(p.birth * 0.74, 82.0);
                }
            }

            // Mass spreads thinner as it swells, then tears away into nothing. "ero" eats into each puff's edges;
            // "brk" lets the large-scale noise in the shader rip whole holes through the trail.
            let a = 0.0, ero = 0.0, brk = 0.0;
            if (kind == PLM_SWELL) {
                // Grows out of the young exhaust (never seen arriving), swells, then tears and thins away.
                a = p.alpha * aerial * smoothstep(0.22, 0.85, age) * (1.0 - smoothstep(0.7, 1.0, u));
                ero = 0.06 + 0.22 * smoothstep(0.9, 2.6, age) + 0.62 * smoothstep(0.5, 0.97, u);
                brk = 0.7 * smoothstep(0.45, 0.88, u);
            } else if (body) {
                const held = Math.max(distant, 0.8 * aerial);   // the big view keeps its tail full for longer
                a = p.alpha * smoothstep(0.0, 0.035, age) * (1.0 - smoothstep(0.52, 1.0, u)) * lerp(1.0, lerp(0.6, 0.86, aerial), smoothstep(1.0, 3.0, age))
                    * (1.0 - 0.4 * smoothstep(2.0, 3.4, age) * (1.0 - held));
                ero = 0.05 + 0.3 * smoothstep(0.35, 1.9, age) + 0.62 * smoothstep(0.44, 0.98, u);
                brk = smoothstep(0.65, 2.3, age) * (1.0 - 0.45 * aerial * (1.0 - smoothstep(0.5, 0.85, u)));
            } else if (kind == PLM_MOUTH) {
                a = p.alpha * smoothstep(0.0, 0.55, age) * (1.0 - smoothstep(0.55, 1.0, u));
                ero = 0.14 + 0.24 * smoothstep(0.8, 2.6, age) + 0.5 * smoothstep(0.55, 0.98, u);
                brk = 0.3 + 0.45 * smoothstep(0.8, 2.6, age);
            } else if (kind == PLM_WISP) {
                a = p.alpha * smoothstep(0.5, 1.3, age) * (1.0 - smoothstep(0.52, 1.0, u));
                ero = 0.26 + 0.34 * smoothstep(1.2, 3.2, age) + 0.36 * smoothstep(0.5, 1.0, u);
                brk = 0.42 + 0.5 * smoothstep(1.0, 3.0, age);
            } else if (kind == PLM_JET) {
                // The lip must never show a gap, so the blast is solid from its first instant.
                a = p.alpha * smoothstep(-0.012, 0.012, age) * (1.0 - smoothstep(0.5, 1.0, u));
                ero = 0.02 + 0.5 * smoothstep(0.5, 1.0, u);
            } else {
                a = p.alpha * smoothstep(0.0, kind == PLM_VALVE ? 0.02 : 0.035, age) * (1.0 - smoothstep(kind == PLM_VALVE ? 0.15 : 0.45, 1.0, u));
                ero = kind == PLM_VALVE ? 0.04 + 0.86 * smoothstep(0.2, 0.95, u) : 0.2 + 0.7 * smoothstep(0.15, 0.95, u);
                // The drain-cock jets break into shreds as they spread, so none is left behind as a soft disc.
                if (kind == PLM_COCK) {
                    brk = 0.85 * smoothstep(0.2, 0.75, u);
                    a *= 1.0 - 0.3 * smoothstep(0.35, 0.8, u);
                }
            }
            // The far end of the big plume thins out into a ragged veil, never left as a rounded cap. (Torn much
            // harder than this, the end turns into a sprinkle of bright flecks.)
            if (swollen > 0.0 && kind != PLM_WISP) {
                const old = aerial * smoothstep(3.3, 5.4, age);
                ero += 0.12 * old;
                brk += (1.0 - brk) * 0.3 * old;
                a *= 1.0 - 0.42 * old;
            }
            const tear = smoothstep(0.4, 1.0, u);
            if (tear > 0.0) {
                x += r * tear * 0.8 * skSin(p.phase * 3.1);
                y += r * tear * 0.45 * skSin(p.phase * 5.3);
                z += r * tear * 0.8 * skSin(p.phase * 7.7);
            }

            // ---- tunnels: stay under the arch, go dark, splash against a portal face
            // The arch takes hold gradually across the first metres inside a portal, so that nothing jumps as it
            // drifts through the mouth in either direction.
            let day = 1.0;
            const open = plmClamp(0.86 + (p.oy * 0.44 + (kind == PLM_KNUCKLE ? 0.04 : 0.0)) * spread, 0.48, 1.16);
            let inside = 0.0;
            const near = this.spans.length > 0 ? this.spanAt(z, 4.0) : -1;
            if (near >= 0) {
                const enter = this.spans[near], leave = this.spans[near + 1];
                // Steam made outside, above the arch, must stay in front of the stone of that portal.
                if (!p.insideAtBirth) {
                    const high = y - track.Y(z) - (PLM_TUNNEL_SPRING + 2.5);
                    if (high > 0.0) {
                        const lift = smoothstep(0.0, 1.6, high);
                        if (p.z <= enter && z > enter - r * 0.8 && z < enter + 14.0) {
                            const over = z - (enter - r * 0.8);
                            z -= over * lift;
                            y += age * 1.2 * lift * smoothstep(0.0, 2.5, over);
                        } else if (p.z >= leave && z < leave + r * 0.6 && z > leave - 14.0) {
                            const over = leave + r * 0.6 - z;
                            z += over * lift;
                            y += age * 0.8 * lift * smoothstep(0.0, 2.5, over);
                        }
                    }
                }
                const deep = Math.min(z - enter, leave - z);
                inside = smoothstep(-0.5, 2.8, deep);
                // Steam that came from the bore (or low enough to go into it) is held under the arch. The ceiling
                // lifts with distance out from the mouth, so it rolls out and curls up the face of the portal
                // without ever passing through the stone, and with no jump where it crosses the portal plane.
                const held = p.insideAtBirth || y - track.Y(z) < PLM_TUNNEL_SPRING + 2.5;
                if (held && deep > -5.0) {
                    const rIn = Math.min(r, p.insideAtBirth ? 2.3 : 1.8);
                    r += (rIn - r) * inside;
                    const cx = track.X(z), cy = track.Y(z);
                    let d = x - cx, hgt = y - cy;
                    const maxD = Math.max(0.4, PLM_TUNNEL_HALF_W - rIn * 0.75 - 0.25);
                    d += (maxD * plmTanh(d / maxD) - d) * inside;
                    const across = Math.min(Math.abs(d), maxD);
                    const arch = PLM_TUNNEL_SPRING + Math.sqrt(Math.max(0.0, PLM_TUNNEL_HALF_W * PLM_TUNNEL_HALF_W - across * across));
                    const rise = Math.max(0.0, -deep);
                    const ceil = arch - r * 0.62 - 0.15 + rise * 1.7 + rise * rise * 0.35;
                    const knee = ceil - 0.9;
                    if (hgt > knee) {
                        // What cannot rise any further is turned aside: it rolls outward and down round the arch.
                        const spill = Math.min(hgt - knee, 3.0) * 0.45 * (p.ox >= 0.0 ? 1.0 : -1.0) * inside;
                        d = plmClamp(d + spill, -maxD - rise, maxD + rise);
                        hgt = knee + 0.9 * (1.0 - skExp(-(hgt - knee) / 0.9));
                    }
                    x = cx + d;
                    y = cy + Math.max(hgt, 0.6 * inside + Math.min(hgt, 0.6) * (1.0 - inside));
                }
                if (inside > 0.0) {
                    // Daylight dies quickly beyond the mouth, so steam breaking out of the dark brightens as it goes.
                    day = 1.0 - inside * (1.0 - (0.1 + 0.9 * skExp(-Math.max(0.0, deep) / 2.6)));
                    a *= 1.0 - 0.2 * inside;
                    // Rolling along the roof, the older steam is torn into rags; smooth lobes would hang there like
                    // wet cloth.
                    brk = lerp(brk, Math.max(brk * 0.7, 0.6 * smoothstep(0.45, 1.4, age)), inside);
                }
            }

            // Keep the trailing plume above the carriage roofs rather than inside the saloons.
            if (inside < 1.0 && kind != PLM_COCK && z < roofZ && z > tail && age > 0.35) {
                const lateral = Math.abs(x - track.X(z));
                // eased in with age and toward the open air: applied all at once it made young puffs hop
                const keep = smoothstep(2.4 + r, 1.4 + r * 0.4, lateral) * smoothstep(0.35, 0.8, age) * (1.0 - inside);
                if (keep > 0.0) {
                    const floor = track.Y(z) + 4.1 + r * 0.5;
                    if (y < floor) y += (floor - y) * keep;
                }
            }

            // The bore's breath lies in the shadow of its own arch low down and catches the sun as it rolls up.
            let lowShade = 1.0;
            if (kind == PLM_MOUTH) {
                const up = smoothstep(4.6, 9.2, y - track.Y(z));
                lowShade = 0.2 + 0.8 * up;
                day = Math.min(day, 0.3 + 0.7 * up);
            }

            // Steam hanging in the dark is a soft see-through haze: torn rags there read as scraps of paper.
            if (day < 1.0) {
                const dim = 1.0 - day;
                brk *= 1.0 - 0.8 * dim;
                ero *= 1.0 - 0.35 * dim;
                if (kind != PLM_JET) a *= 1.0 - 0.22 * dim;
            }

            // Warm light: the open firebox under the young exhaust and the cab, and the headlamp on low steam.
            let glow = 0.0;
            if (lamps > 0.01) {
                const dc = hypot3(x - cabX, y - cabY - 1.2, z - cabZ);
                const dl = hypot3(x - lampX, y - lampY, z - lampZ);
                glow = lamps * (skExp(-age * 11.0) * 0.46 + smoothstep(4.6, 0.8, dc) * 0.3 + smoothstep(4.5, 0.6, dl) * 0.18);
                if (kind == PLM_VALVE) glow *= 0.22;
                else if (kind == PLM_COCK) glow *= 0.55;
                glow *= 1.0 + 0.5 * inside;
            }

            p.px = x; p.py = y; p.pz = z; p.r = r; p.a = a; p.ero = saturate(ero); p.brk = saturate(brk); p.age = age;
            p.day = day; p.open = open; p.glow = glow; p.lowShade = lowShade;
            // Fresh exhaust is a darker, smokier grey for the first moments out of the chimney.
            p.sootNow = body || kind == PLM_JET ? p.soot + 0.2 * skExp(-age * 2.2) : p.soot;
            // Seen from inside the bore against the blinding mouth, the dense blast at the lip stands dark.
            if (bore > 0.0 && (body || kind == PLM_JET)) p.sootNow += 0.5 * bore * skExp(-age * 2.0);

            // Direction of the visible streak: how the line of puffs runs at this age.
            const vx = p.wx + (p.vx - p.wx) * eh, vz = p.wz + (p.vz - p.wz) * eh;
            const vy = p.buoy * skExp(-age / PLM_RISE_TIME) + 0.05 + (p.vy - p.buoy) * ev;
            p.sx = p.streakX - vx; p.sy = p.streakY - vy; p.sz = p.streakZ - vz;
            if (kind == PLM_MOUTH) p.stretch = 0.22;
            else if (kind == PLM_COCK) p.stretch = 1.25 * skExp(-age / 0.5);
            else if (kind == PLM_WISP) p.stretch = 0.5 * trailStretch;
            else p.stretch = (kind == PLM_JET ? 0.8 : 0.45) * skExp(-age / 0.42) + 0.16 * smoothstep(1.5, 3.4, age) * trailStretch;
            // Far off, the old end is drawn out along the line so that it stays a trail, not a row of dots.
            if (distant > 0.0) p.stretch += 0.75 * distant * smoothstep(1.2, 3.0, age) * trailStretch;
            // The torn end of the big plume is drawn out the same way, into veils rather than loose balls.
            if (aerial > 0.0) p.stretch += 0.65 * aerial * smoothstep(2.6, 4.6, age) * trailStretch;
            this.alive.push(i);
        }
    }

    // -------------------------------------------------------------- the centre line of the plume
    // A smooth spine through the puffs, by age, with the radius of the tube around it. Each puff learns where it
    // sits across that tube, so the shader can light the whole plume as one rounded body (lit flank, shaded
    // flank, heavy grey belly) instead of as a heap of separately lit balls.
    private blur(a: number[]) {
        const scratch = this.scratch;
        for (let pass = 0; pass < 3; pass++) {
            for (let i = 0; i < PLM_BINS; i++) scratch[i] = a[i];
            for (let i = 0; i < PLM_BINS; i++) {
                a[i] = scratch[i] * 0.5 + (scratch[i > 0 ? i - 1 : 0] + scratch[i < PLM_BINS - 1 ? i + 1 : PLM_BINS - 1]) * 0.25;
            }
        }
    }

    private spine() {
        const spW = this.spW, spX = this.spX, spY = this.spY, spZ = this.spZ, spS = this.spS, spR = this.spR, spQ = this.spQ;
        for (let i = 0; i < PLM_BINS; i++) {
            spW[i] = 0.0; spX[i] = 0.0; spY[i] = 0.0; spZ[i] = 0.0; spS[i] = 0.0; spQ[i] = 0.0;
        }
        if (this.alive.length == 0) return;
        const aerial = this.aerialNow;
        const ref = this.puffs[this.alive[0]];
        const ox = ref.px, oy = ref.py, oz = ref.pz;
        for (let k = 0; k < this.alive.length; k++) {
            const p = this.puffs[this.alive[k]];
            if (!plmInSpine(p.kind)) continue;
            const f = plmBinOf(p.age);
            const i: int = Math.floor(f);
            const t = f - i;
            const w = p.a * (0.12 + p.r * p.r);
            const x = p.px - ox, y = p.py - oy, z = p.pz - oz;
            spW[i] += w * (1.0 - t); spX[i] += x * w * (1.0 - t); spY[i] += y * w * (1.0 - t); spZ[i] += z * w * (1.0 - t);
            spW[i + 1] += w * t; spX[i + 1] += x * w * t; spY[i + 1] += y * w * t; spZ[i + 1] += z * w * t;
        }
        this.blur(spW); this.blur(spX); this.blur(spY); this.blur(spZ);
        let first: int = -1;
        for (let i = 0; i < PLM_BINS; i++) {
            if (spW[i] > 1e-6) {
                spX[i] /= spW[i]; spY[i] /= spW[i]; spZ[i] /= spW[i];
                if (first < 0) {
                    first = i;
                    for (let j = 0; j < i; j++) {
                        spX[j] = spX[i]; spY[j] = spY[i]; spZ[j] = spZ[i];
                    }
                }
            } else if (i > 0) {
                spX[i] = spX[i - 1]; spY[i] = spY[i - 1]; spZ[i] = spZ[i - 1];
            }
        }
        for (let k = 0; k < this.alive.length; k++) {
            const p = this.puffs[this.alive[k]];
            if (!plmInSpine(p.kind)) continue;
            const f = plmBinOf(p.age);
            const i: int = Math.floor(f);
            const t = f - i;
            const dx = p.px - ox - (spX[i] + (spX[i + 1] - spX[i]) * t);
            const dy = p.py - oy - (spY[i] + (spY[i + 1] - spY[i]) * t);
            const dz = p.pz - oz - (spZ[i] + (spZ[i + 1] - spZ[i]) * t);
            const w = p.a * (0.12 + p.r * p.r);
            const q = w * (dx * dx + dy * dy + dz * dz + 0.25 * p.r * p.r);
            spQ[i] += q * (1.0 - t); spQ[i + 1] += q * t;
            spS[i] += w * (1.0 - t); spS[i + 1] += w * t;
        }
        this.blur(spQ); this.blur(spS);
        for (let i = 0; i < PLM_BINS; i++) spR[i] = spS[i] > 1e-6 ? Math.sqrt(spQ[i] / spS[i]) * 1.3 + 0.25 : 1.0;
        for (let k = 0; k < this.alive.length; k++) {
            const p = this.puffs[this.alive[k]];
            if (p.kind == PLM_COCK || p.kind == PLM_VALVE || p.kind == PLM_MOUTH) {
                p.mx = 0.0; p.my = 0.12; p.mz = 0.0;
                continue;
            }
            const f = plmBinOf(p.age);
            const i: int = Math.floor(f);
            const t = f - i;
            const R = spR[i] + (spR[i + 1] - spR[i]) * t;
            let mx = (p.px - ox - (spX[i] + (spX[i + 1] - spX[i]) * t)) / R;
            let my = (p.py - oy - (spY[i] + (spY[i + 1] - spY[i]) * t)) / R;
            let mz = (p.pz - oz - (spZ[i] + (spZ[i + 1] - spZ[i]) * t)) / R;
            // A lump that has climbed well clear of the rest would read as a ball on its own: bring it down and
            // let it thin. Only the older trail needs this; the young jet is narrow anyway.
            const over = my - 0.46 - 0.26 * aerial - (0.22 * p.r) / R;  // the big view wants its towering heads
            if (over > 0.0 && p.age > 0.65) {
                const w = smoothstep(0.65, 1.3, p.age);
                const pull = over * 0.78 * w;
                p.py -= pull * R;
                my -= pull;
                p.a *= 1.0 - 0.34 * saturate(over * 1.7) * w;
                p.r *= 1.0 - 0.1 * saturate(over * 1.7) * w;
            }
            // The same underneath: a lobe sagging below the rest is tucked back and torn to rags, or it would hang
            // over the country as a pale pane.
            const under = -my - 0.22 - 0.3 * aerial - (0.08 * p.r) / R;
            if (under > 0.0 && p.age > 0.75) {
                const w = smoothstep(0.75, 1.35, p.age);
                const pull = under * 0.7 * w;
                p.py += pull * R;
                my += pull;
                const ragged = saturate(under * 2.4) * w;
                p.a *= 1.0 - 0.68 * ragged;
                p.r *= 1.0 - 0.24 * ragged;
                p.ero = saturate(p.ero + 0.24 * ragged);
                p.brk = saturate(p.brk + 0.6 * ragged);
            }
            const len = hypot3(mx, my, mz);
            if (len > 1.25) {
                mx *= 1.25 / len; my *= 1.25 / len; mz *= 1.25 / len;
            }
            p.mx = mx; p.my = my; p.mz = mz;
        }
    }

    // -------------------------------------------------------------- plume-scale self shadow
    /**
     * A one-slice-at-a-time opacity shadow map along L: walking away from the light, each puff reads the cover
     * gathered so far (into tau toward the sun, tauUp toward the zenith) and then adds its own. The pass toward
     * the sun keeps its map in sunMap.
     */
    private opacityPass(lx: number, ly: number, lz: number, toSun: boolean) {
        let e1x = lz, e1z = -lx;
        let m = hypot2(e1x, e1z);
        if (m < 1e-3) {
            e1x = 1.0; e1z = 0.0; m = 1.0;
        }
        e1x /= m; e1z /= m;
        const e2x = ly * e1z, e2y = lz * e1x - lx * e1z, e2z = -ly * e1x;
        const ref = this.puffs[this.alive[0]];
        const rx = ref.px, ry = ref.py, rz = ref.pz;
        let umin = 1e9, umax = -1e9, vmin = 1e9, vmax = -1e9;
        this.sorted.length = 0;
        const sorted = this.sorted;
        for (let k = 0; k < this.alive.length; k++) {
            const i = this.alive[k];
            const p = this.puffs[i];
            const dx = p.px - rx, dy = p.py - ry, dz = p.pz - rz;
            p.su = dx * e1x + dz * e1z;
            p.sv = dx * e2x + dy * e2y + dz * e2z;
            this.sortKeys[i] = dx * lx + dy * ly + dz * lz;
            if (p.su < umin) umin = p.su;
            if (p.su > umax) umax = p.su;
            if (p.sv < vmin) vmin = p.sv;
            if (p.sv > vmax) vmax = p.sv;
            sorted.push(i);
        }
        plmSortDescending(sorted, this.sortKeys, this.sortTmp);
        // A margin of a few metres round the puffs keeps their whole footprint on the map.
        umin -= 4.0; umax += 4.0; vmin -= 4.0; vmax += 4.0;
        const cell = Math.max(0.6, Math.max(umax - umin, vmax - vmin) / (PLUME_GRID - 3));
        const grid = this.grid, heights = this.heights;
        const G = PLUME_GRID;
        for (let i = 0; i < G * G; i++) grid[i] = <f32>0.0;
        if (toSun) {
            for (let i = 0; i < G * G; i++) heights[i] = <f32>0.0;
        }
        const aerial = this.aerialNow;
        for (let n = 0; n < sorted.length; n++) {
            const p = this.puffs[sorted[n]];
            const gu = (p.su - umin) / cell + 1.0, gv = (p.sv - vmin) / cell + 1.0;
            const iu: int = Math.min(<number>(G - 2), Math.max(0.0, Math.floor(gu)));
            const iv: int = Math.min(<number>(G - 2), Math.max(0.0, Math.floor(gv)));
            const fu = plmClamp(gu - iu, 0.0, 1.0), fv = plmClamp(gv - iv, 0.0, 1.0);
            const k = iv * G + iu;
            const g00: number = grid[k], g01: number = grid[k + 1], g10: number = grid[k + G], g11: number = grid[k + G + 1];
            const cover = (g00 * (1.0 - fu) + g01 * fu) * (1.0 - fv) + (g10 * (1.0 - fu) + g11 * fu) * fv;
            if (toSun) p.tau = cover;
            else p.tauUp = cover;
            const R = Math.max(1.1, (p.r * 0.9) / cell);
            // A big white body in open sun is lit deep by its own scattering, so it shades itself less.
            const weight = p.a * (p.kind == PLM_CORE || p.kind == PLM_BURST ? 0.17 : p.kind == PLM_KNUCKLE ? 0.1 : 0.05)
                * smoothstep(0.25, 1.4, p.r) * (1.0 - 0.26 * aerial);
            const u0: int = Math.max(0.0, Math.ceil(gu - R)), u1: int = Math.min(<number>(G - 1), Math.floor(gu + R));
            const v0: int = Math.max(0.0, Math.ceil(gv - R)), v1: int = Math.min(<number>(G - 1), Math.floor(gv + R));
            const inv = 1.0 / (R * R);
            const lift = p.py - ry;
            for (let v = v0; v <= v1; v++) {
                for (let uu = u0; uu <= u1; uu++) {
                    const du = uu - gu, dv = v - gv;
                    const q = (du * du + dv * dv) * inv;
                    if (q < 1.0) {
                        const c = v * G + uu;
                        const g: number = grid[c];
                        grid[c] = <f32>(g + weight * (1.0 - q));
                        if (toSun) {
                            const hh: number = heights[c];
                            heights[c] = <f32>(hh + weight * (1.0 - q) * lift);
                        }
                    }
                }
            }
        }
        if (toSun) {
            const keep = this.sunMap;
            for (let i = 0; i < G * G; i++) {
                keep.data[i] = grid[i];
                keep.height[i] = heights[i];
            }
            keep.ref[0] = rx; keep.ref[1] = ry; keep.ref[2] = rz;
            keep.e1[0] = e1x; keep.e1[1] = 0.0; keep.e1[2] = e1z;
            keep.e2[0] = e2x; keep.e2[1] = e2y; keep.e2[2] = e2z;
            keep.umin = umin; keep.vmin = vmin; keep.cell = cell;
        }
    }

    /** The plume's own shading: its centre line, then its cover toward the sun (lx, ly, lz) and the zenith. */
    shade(lx: number, ly: number, lz: number) {
        this.sunMap.valid = this.alive.length > 0;
        if (this.alive.length == 0) return;
        this.spine();
        this.opacityPass(lx, ly, lz, true);          // toward the sun: lit face against shaded face
        this.opacityPass(0.0, 1.0, 0.0, false);      // toward the zenith: bright crown, heavy grey belly
    }

    // -------------------------------------------------------------- hill and cutting shadow
    /**
     * The land's own shadow on the steam, probed at a few points down the trail (cheap, and smoothed by ease):
     * before evaluate().
     */
    probeSun(frame: PlumeFrame, lx: number, ly: number, lz: number, ease: number) {
        this.placeTrain(frame);
        const world = this.world.value;
        const track = world.track;
        const front = this.engine.z + 5.0;
        this.litZ = front;
        let flat = hypot2(lx, lz);
        if (flat == 0.0) flat = 1.0;
        const sx = lx / flat, sz = lz / flat, rise = Math.max(ly, 0.02) / flat;
        for (let i = 0; i < PLM_PROBES; i++) {
            const z = front - i * PLM_PROBE_SPACING;
            const x = track.X(z), y = track.Y(z) + (i == 0 ? 6.0 : 9.0);
            let open = 1.0;
            for (let k = 0; k < PLM_REACH.length && open > 0.01; k++) {
                const d = PLM_REACH[k];
                const margin = y + rise * d - world.terrain.height(x + sx * d, z + sz * d, false);
                open = Math.min(open, smoothstep(-2.5, 2.5 + d * 0.02, margin));
            }
            const l: number = this.lit[i];
            this.lit[i] = <f32>(l + (open - l) * ease);
        }
    }

    private sunOn(px: number, py: number, pz: number): number {
        const f = plmClamp((this.litZ - pz) / PLM_PROBE_SPACING, 0.0, PLM_PROBES - 1.001);
        const i: int = Math.floor(f);
        const l0: number = this.lit[i], l1: number = this.lit[i + 1];
        const v = l0 + (l1 - l0) * (f - i);
        // Higher steam pokes back out of the shadow first.
        return saturate(v + Math.max(0.0, py - this.world.value.track.Y(pz) - 10.0) * 0.12);
    }

    // -------------------------------------------------------------- draw list
    /**
     * Fills `out` (grown as needed) with PLUME_FLOATS floats per drawn puff, back to front, and drawList with
     * the same puffs; returns how many. Per puff, five float4:
     *   pos    x, y, z - originZ, radius
     *   sprite rotation, atlas variant (negative: mirrored), alpha, erosion
     *   light  sun, sky (open and belly), day, glow
     *   shape  streak direction on screen (x, y), stretch, round(land's shadow * 31) + soot * 0.96
     *   macro  place across the plume's tube (x, y, z), break-up
     */
    write(frame: PlumeFrame, out: f32[]): int {
        this.drawCount++;
        // The self-shadow map jumps a step whenever two puffs change places toward the sun. Each puff's light is
        // eased over a few frames, so that never shows as flicker. A held frame keeps it as it is.
        const ease = 1.0 - skExp(-Math.max(frame.dt, 0.0) * 14.0);
        const rx = frame.rightX, ry = frame.rightY, rz = frame.rightZ, ux = frame.upX, uy = frame.upY, uz = frame.upZ;
        const fx = frame.forwardX, fy = frame.forwardY, fz = frame.forwardZ;
        const insideCam = frame.tunnelFactor;
        const distant = this.distant, aerial = this.aerialNow;
        this.drawOrder.length = 0;
        const order = this.drawOrder;
        for (let k = 0; k < this.alive.length; k++) {
            const i = this.alive[k];
            const p = this.puffs[i];
            const dx = p.px - frame.camX, dy = p.py - frame.camY, dz = p.pz - frame.camZ;
            const depth = dx * fx + dy * fy + dz * fz;
            if (depth < -p.r) continue;
            const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
            // Never let a puff fill the lens: fade as the camera closes in, and by apparent size.
            let fade = smoothstep(p.r * 0.7 + 0.9, p.r * 2.1 + 4.2, dist);
            fade *= 1.0 - 0.7 * smoothstep(0.42, 0.95, p.r / Math.max(dist, 0.1));
            // Riding through the bore, only the broad old steam is thinned: the fresh blast at the chimney stays
            // solid, or the plume would seem to start in mid air.
            if (insideCam > 0.02) fade *= lerp(1.0, 0.14 + 0.56 * smoothstep(6.5, 22.0, dist), insideCam * smoothstep(0.55, 1.7, p.r));
            let a = p.a * fade;
            a = Math.min(0.97, a * (1.0 + (p.kind == PLM_WISP ? 1.1 : 0.6) * distant));
            if (frame.interior) a *= smoothstep(6.0, 16.0, dist);
            // Faint leftovers are dropped outright, sooner the older they are: a broad card at a tenth of full
            // strength reads as a ghost sheet, not as steam.
            const floor = (0.03 + 0.12 * p.brk) * (1.0 - 0.75 * distant) * (1.0 - 0.55 * aerial);
            if (a < floor && !(p.kind == PLM_JET && a > 0.006)) continue;
            p.drawAlpha = a * (p.kind == PLM_JET ? 1.0 : smoothstep(floor, floor * 2.6, a));
            // How much steam is really there, whatever has been thinned for the lens: this is what the field counts,
            // or a plume faded in front of the camera would be taken for all thin edge and glow.
            p.mass = Math.max(p.drawAlpha, p.a * 0.8);
            // Steam thinned for the lens breaks into wisps, instead of turning into see-through discs.
            p.drawEro = saturate((p.ero + (1.0 - fade) * 0.45) * (1.0 - 0.35 * distant));
            this.sortKeys[i] = depth;
            order.push(i);
        }
        plmSortDescending(order, this.sortKeys, this.sortTmp);

        const n = order.length;
        while (out.length < n * PLUME_FLOATS) out.push(<f32>0.0);
        this.drawList.length = 0;
        const list = this.drawList;
        const originZ = frame.originZ;
        for (let d = 0; d < n; d++) {
            const p = this.puffs[order[d]];
            const o = d * PLUME_FLOATS;
            out[o] = <f32>p.px; out[o + 1] = <f32>p.py; out[o + 2] = <f32>(p.pz - originZ); out[o + 3] = <f32>p.r;
            out[o + 4] = <f32>(p.rot + p.spin * p.age);
            out[o + 5] = <f32>p.variant;
            out[o + 6] = <f32>p.drawAlpha;
            out[o + 7] = <f32>p.drawEro;
            // The floor stands for light scattered many times inside the steam.
            const open = this.sunOn(p.px, p.py, p.pz);                 // the land between this puff and the sun
            const bellyNow = skExp(-p.tauUp * 0.75);
            const sunNow = (0.13 + 0.87 * skExp(-p.tau * 0.8)) * (0.76 + 0.24 * bellyNow) * (0.24 + 0.76 * open) * p.lowShade;
            const k = p.lastDraw == this.drawCount - 1 ? ease : 1.0;    // new, or back in view: no history to ease from
            p.lastDraw = this.drawCount;
            p.sunEase += (sunNow - p.sunEase) * k;
            p.bellyEase += (bellyNow - p.bellyEase) * k;
            const sun = p.sunEase, belly = p.bellyEase;
            p.sun = sun;
            p.belly = belly;
            out[o + 8] = <f32>sun;
            out[o + 9] = <f32>(p.open * (0.52 + 0.56 * belly) * (1.0 + 0.5 * distant + 0.2 * aerial));
            out[o + 10] = <f32>p.day;
            out[o + 11] = <f32>p.glow;
            const sx = p.sx * rx + p.sy * ry + p.sz * rz, sy = p.sx * ux + p.sy * uy + p.sz * uz;
            const sl = hypot2(sx, sy);
            let full = hypot3(p.sx, p.sy, p.sz);
            if (full == 0.0) full = 1.0;
            out[o + 12] = <f32>(sl > 1e-4 ? sx / sl : 1.0);
            out[o + 13] = <f32>(sl > 1e-4 ? sy / sl : 0.0);
            out[o + 14] = <f32>(p.stretch * (sl / full));
            // Two values in one float: whole part = the land's shadow in 31 steps, fraction = soot.
            out[o + 15] = <f32>(plmRound(open * 31.0) + saturate(p.sootNow) * 0.96);
            out[o + 16] = <f32>p.mx;
            out[o + 17] = <f32>p.my;
            out[o + 18] = <f32>p.mz;
            out[o + 19] = <f32>(p.brk * (1.0 - 0.7 * distant));
            list.push(p.px); list.push(p.py); list.push(p.pz); list.push(p.r); list.push(p.mass);
            list.push(p.drawEro); list.push(p.brk); list.push(p.sun); list.push(p.belly);
        }
        this.drawn = n;
        return n;
    }
}

function plmBinOf(age: number): number {
    return Math.sqrt(plmClamp(age / PLM_AGE_SPAN, 0.0, 1.0)) * (PLM_BINS - 1.001);
}

function plmInSpine(kind: int): boolean {
    return kind == PLM_CORE || kind == PLM_KNUCKLE || kind == PLM_BURST || kind == PLM_JET || kind == PLM_SWELL;
}
