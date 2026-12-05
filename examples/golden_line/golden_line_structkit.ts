// The Golden Line's structures: the shared kit. A port of golden-line's src/structures/writer.js (the
// mesh writer), util.js (points beside the line, the baked skyline, ground lookups), instances.js,
// buildkit.js's paint, materials.js's KIND table, world/chunk.js's ground strip (the part the
// structures read: heights and the baked skyline) and structures/index.js's sunlitCutting
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)), with the
// three.js r187 matrix and quaternion arithmetic they lean on (Matrix4, Matrix3.getNormalMatrix,
// Quaternion.setFromEuler 'YXZ'; MIT License, Copyright (c) 2010-2025 three.js authors) ported alongside,
// so the meshes come out the same to the bit.
//
// Positions, normals and uvs are float32 as the original's typed arrays hold them (orientedTri reads the
// rounded values back). Matrices are three's: 16 doubles, column major.

import {
    Terrain, Track, TerrainMesh, hypot2, hypot3, linearFromHex, smoothstep, terrainColumns,
    SUN_DIR_X, SUN_DIR_Z, SEG_TUNNEL, LINE_BRIDGE, CHUNK_LEN,
} from "./golden_line_world";

// ---------------------------------------------------------------- materials.js's KIND
export const KIND_PLASTER: int = 0;
export const KIND_BRICK: int = 1;
export const KIND_ASHLAR: int = 2;
export const KIND_SLATE: int = 3;
export const KIND_TILE: int = 4;
export const KIND_PAINT: int = 5;
export const KIND_GLASS: int = 6;
export const KIND_IRON: int = 7;
export const KIND_TIMBER: int = 8;
export const KIND_SLEEPER: int = 9;
export const KIND_RUST: int = 10;
export const KIND_LAMP: int = 11;
export const KIND_PAVING: int = 12;
export const KIND_WHITE: int = 13;
export const KIND_STONE: int = 14;
export const KIND_STRAW: int = 15;
export const KIND_SIGNAL: int = 16;
export const KIND_COPING: int = 17;
export const KIND_GRAVEL: int = 18;
export const KIND_LEAD: int = 19;
export const KIND_COUNT: int = 20;

// config.js
export const RAIL_CENTRE = 1.435 / 2.0 + 0.07 / 2.0;
export const SLEEPER_TOP = -0.17;       // relative to rail head
export const GROUND_HALF_D = 128.0;
export const GROUND_COLS: int = 257;    // 1 m spacing laterally
export const GROUND_ROW_STEP = 2.0;     // metres along the line
export const GROUND_ROWS: int = 101;    // CHUNK_LEN / GROUND_ROW_STEP + 1

// hexa's skip flags (writer.js's { top, bottom, side0..side3 })
export const SKIP_TOP: int = 1;
export const SKIP_BOTTOM: int = 2;
export const SKIP_SIDE0: int = 4;

// ---------------------------------------------------------------- three.js r187 arithmetic

function skF32(v: number): number {
    const f: f32 = v;
    const back: number = f;
    return back;
}

/** Matrix4.makeRotationY(yaw).setPosition(x, y, z), column major. */
export function skMatRotY(yaw: number, x: number, y: number, z: number): number[] {
    const c = skCos(yaw), s = skSin(yaw);
    return [c, 0.0, -s, 0.0, 0.0, 1.0, 0.0, 0.0, s, 0.0, c, 0.0, x, y, z, 1.0];
}

/** Matrix4.multiplyMatrices(a, b) into out. */
function skMatMul(out: number[], ae: number[], be: number[]): void {
    const a11 = ae[0], a12 = ae[4], a13 = ae[8], a14 = ae[12];
    const a21 = ae[1], a22 = ae[5], a23 = ae[9], a24 = ae[13];
    const a31 = ae[2], a32 = ae[6], a33 = ae[10], a34 = ae[14];
    const a41 = ae[3], a42 = ae[7], a43 = ae[11], a44 = ae[15];
    const b11 = be[0], b12 = be[4], b13 = be[8], b14 = be[12];
    const b21 = be[1], b22 = be[5], b23 = be[9], b24 = be[13];
    const b31 = be[2], b32 = be[6], b33 = be[10], b34 = be[14];
    const b41 = be[3], b42 = be[7], b43 = be[11], b44 = be[15];
    out[0] = a11 * b11 + a12 * b21 + a13 * b31 + a14 * b41;
    out[4] = a11 * b12 + a12 * b22 + a13 * b32 + a14 * b42;
    out[8] = a11 * b13 + a12 * b23 + a13 * b33 + a14 * b43;
    out[12] = a11 * b14 + a12 * b24 + a13 * b34 + a14 * b44;
    out[1] = a21 * b11 + a22 * b21 + a23 * b31 + a24 * b41;
    out[5] = a21 * b12 + a22 * b22 + a23 * b32 + a24 * b42;
    out[9] = a21 * b13 + a22 * b23 + a23 * b33 + a24 * b43;
    out[13] = a21 * b14 + a22 * b24 + a23 * b34 + a24 * b44;
    out[2] = a31 * b11 + a32 * b21 + a33 * b31 + a34 * b41;
    out[6] = a31 * b12 + a32 * b22 + a33 * b32 + a34 * b42;
    out[10] = a31 * b13 + a32 * b23 + a33 * b33 + a34 * b43;
    out[14] = a31 * b14 + a32 * b24 + a33 * b34 + a34 * b44;
    out[3] = a41 * b11 + a42 * b21 + a43 * b31 + a44 * b41;
    out[7] = a41 * b12 + a42 * b22 + a43 * b32 + a44 * b42;
    out[11] = a41 * b13 + a42 * b23 + a43 * b33 + a44 * b43;
    out[15] = a41 * b14 + a42 * b24 + a43 * b34 + a44 * b44;
}

/** Matrix3.getNormalMatrix(m4) into out (9, column major): the inverse transpose of the upper 3x3. */
function skNormalMatrix(out: number[], me: number[]): void {
    const n11 = me[0], n21 = me[1], n31 = me[2];
    const n12 = me[4], n22 = me[5], n32 = me[6];
    const n13 = me[8], n23 = me[9], n33 = me[10];
    const t11 = n33 * n22 - n32 * n23;
    const t12 = n32 * n13 - n33 * n12;
    const t13 = n23 * n12 - n22 * n13;
    const det = n11 * t11 + n21 * t12 + n31 * t13;
    if (det == 0.0) {
        for (let k = 0; k < 9; k++) {
            out[k] = 0.0;
        }
        return;
    }
    const detInv = 1.0 / det;
    // the inverse (column major) ...
    const i0 = t11 * detInv;
    const i1 = (n31 * n23 - n33 * n21) * detInv;
    const i2 = (n32 * n21 - n31 * n22) * detInv;
    const i3 = t12 * detInv;
    const i4 = (n33 * n11 - n31 * n13) * detInv;
    const i5 = (n31 * n12 - n32 * n11) * detInv;
    const i6 = t13 * detInv;
    const i7 = (n21 * n13 - n23 * n11) * detInv;
    const i8 = (n22 * n11 - n21 * n12) * detInv;
    // ... transposed
    out[0] = i0; out[1] = i3; out[2] = i6;
    out[3] = i1; out[4] = i4; out[5] = i7;
    out[6] = i2; out[7] = i5; out[8] = i8;
}

/**
 * Matrix4.compose of a position, the quaternion of Euler (pitch, yaw, roll) in order 'YXZ' and a scale,
 * written as float32 into dst at offset (Matrix4.toArray into an instanceMatrix).
 */
export function skComposeInto(dst: f32[], offset: int, px: number, py: number, pz: number,
    pitch: number, yaw: number, roll: number, sx: number, sy: number, sz: number): void {
    const c1 = skCos(pitch / 2.0), c2 = skCos(yaw / 2.0), c3 = skCos(roll / 2.0);
    const s1 = skSin(pitch / 2.0), s2 = skSin(yaw / 2.0), s3 = skSin(roll / 2.0);
    const x = s1 * c2 * c3 + c1 * s2 * s3;
    const y = c1 * s2 * c3 - s1 * c2 * s3;
    const z = c1 * c2 * s3 - s1 * s2 * c3;
    const w = c1 * c2 * c3 + s1 * s2 * s3;
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    dst[offset] = (1.0 - (yy + zz)) * sx;
    dst[offset + 1] = (xy + wz) * sx;
    dst[offset + 2] = (xz - wy) * sx;
    dst[offset + 3] = 0.0;
    dst[offset + 4] = (xy - wz) * sy;
    dst[offset + 5] = (1.0 - (xx + zz)) * sy;
    dst[offset + 6] = (yz + wx) * sy;
    dst[offset + 7] = 0.0;
    dst[offset + 8] = (xz + wy) * sz;
    dst[offset + 9] = (yz - wx) * sz;
    dst[offset + 10] = (1.0 - (xx + yy)) * sz;
    dst[offset + 11] = 0.0;
    dst[offset + 12] = px;
    dst[offset + 13] = py;
    dst[offset + 14] = pz;
    dst[offset + 15] = 1.0;
}

// ---------------------------------------------------------------- V8's libm
// Math.atan, atan2, sin and cos as V8 computes them (fdlibm, src/base/ieee754.cc; Copyright (C) 1993 by
// Sun Microsystems, Inc.: "Permission to use, copy, modify, and distribute this software is freely granted,
// provided that this notice is preserved."). tslang's own differ in the last bit for a few percent of all
// inputs. fdlibm reads the high word of a double; here it is rebuilt from the value (skHiWord), exactly.

/** The high 32 bits of |v| (exponent and the top 20 bits of the mantissa), v finite. */
function skHiWord(v: number): int {
    const a = Math.abs(v);
    if (a == 0.0) {
        return 0;
    }
    if (a > 1.7976931348623157e308) {
        return 0x7ff00000;
    }
    if (a < 2.2250738585072014e-308) {
        // subnormal: no exponent bits, the top 20 of the 52 fraction bits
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

/** The double whose high word is h and low word 0 (h of a normal, positive value). */
function skFromHiWord(h: int): number {
    const e: int = (h >> 20) - 1023;
    const m: int = h & 0xfffff;
    return Math.pow(2.0, e) * (1.0 + m / 1048576.0);
}

function skAtanHi(id: int): number {
    return id == 0 ? 4.63647609000806093515e-01 : id == 1 ? 7.85398163397448278999e-01
        : id == 2 ? 9.82793723247329054082e-01 : 1.57079632679489655800e+00;
}
function skAtanLo(id: int): number {
    return id == 0 ? 2.26987774529616870924e-17 : id == 1 ? 3.06161699786838301793e-17
        : id == 2 ? 1.39033110312309984516e-17 : 6.12323399573676603587e-17;
}

/** Math.atan as V8 computes it. */
export function skAtan(x0: number): number {
    let x = x0;
    if (x != x) {
        return x + x;
    }
    const neg = x < 0.0;
    const ix = skHiWord(x);
    let id: int = -1;
    if (ix >= 0x44100000) {
        return neg ? -skAtanHi(3) - skAtanLo(3) : skAtanHi(3) + skAtanLo(3);
    }
    if (ix < 0x3fdc0000) {
        if (ix < 0x3e400000) {
            return x;
        }
    } else {
        x = Math.abs(x);
        if (ix < 0x3ff30000) {
            if (ix < 0x3fe60000) {
                id = 0;
                x = (2.0 * x - 1.0) / (2.0 + x);
            } else {
                id = 1;
                x = (x - 1.0) / (x + 1.0);
            }
        } else if (ix < 0x40038000) {
            id = 2;
            x = (x - 1.5) / (1.0 + 1.5 * x);
        } else {
            id = 3;
            x = -1.0 / x;
        }
    }
    const z = x * x;
    const w = z * z;
    const s1 = z * (3.33333333333329318027e-01 + w * (1.42857142725034663711e-01 + w * (9.09088713343650656196e-02
        + w * (6.66107313738753120669e-02 + w * (4.97687799461593236017e-02 + w * 1.62858201153657823623e-02)))));
    const s2 = w * (-1.99999999998764832476e-01 + w * (-1.11111104054623557880e-01 + w * (-7.69187620504482999495e-02
        + w * (-5.83357013379057348645e-02 + w * -3.65315727442169155270e-02))));
    if (id < 0) {
        return x - x * (s1 + s2);
    }
    const r = skAtanHi(id) - ((x * (s1 + s2) - skAtanLo(id)) - x);
    return neg ? -r : r;
}

/** Math.asin as V8 computes it (fdlibm's __ieee754_asin). */
export function skAsin(x: number): number {
    const PIO2_HI = 1.57079632679489655800e+00;
    const PIO2_LO = 6.12323399573676603587e-17;
    const PIO4_HI = 7.85398163397448278999e-01;
    if (x != x) {
        return x;
    }
    const neg = x < 0.0;
    const ax = Math.abs(x);
    if (ax >= 1.0) {
        return ax == 1.0 ? x * PIO2_HI + x * PIO2_LO : (x - x) / (x - x);
    }
    const ix = skHiWord(x);
    if (ix < 0x3fe00000) {
        if (ix < 0x3e400000) {
            return x;
        }
        const t = x * x;
        const p = skAsinP(t);
        const q = skAsinQ(t);
        const w = p / q;
        return x + x * w;
    }
    const w0 = 1.0 - ax;
    let t = w0 * 0.5;
    let p = skAsinP(t);
    let q = skAsinQ(t);
    const s = Math.sqrt(t);
    if (ix >= 0x3fef3333) {
        const w = p / q;
        t = PIO2_HI - (2.0 * (s + s * w) - PIO2_LO);
    } else {
        const w = skFromHiWord(skHiWord(s));
        const c = (t - w * w) / (s + w);
        const r = p / q;
        p = 2.0 * s * r - (PIO2_LO - 2.0 * c);
        q = PIO4_HI - 2.0 * w;
        t = PIO4_HI - (p - q);
    }
    return neg ? -t : t;
}

function skAsinP(t: number): number {
    return t * (1.66666666666666657415e-01 + t * (-3.25565818622400915405e-01 + t * (2.01212532134862925881e-01
        + t * (-4.00555345006794114027e-02 + t * (7.91534994289814532176e-04 + t * 3.47933107596021167570e-05)))));
}
function skAsinQ(t: number): number {
    return 1.0 + t * (-2.40339491173441421878e+00 + t * (2.02094576023350569471e+00
        + t * (-6.88283971605453293030e-01 + t * 7.70381505559019352791e-02)));
}

function skSignBit(v: number): boolean {
    return v < 0.0 || (v == 0.0 && 1.0 / v < 0.0);
}

/** Math.atan2 as V8 computes it. */
export function skAtan2(y: number, x: number): number {
    const PI_O_4 = 7.8539816339744827900e-01;
    const PI_O_2 = 1.5707963267948965580e+00;
    const PI = 3.1415926535897931160e+00;
    const PI_LO = 1.2246467991473531772e-16;
    if (x != x || y != y) {
        return x + y;
    }
    if (x == 1.0) {
        return skAtan(y);
    }
    let m: int = (skSignBit(y) ? 1 : 0) | (skSignBit(x) ? 2 : 0);
    if (y == 0.0) {
        return m == 0 || m == 1 ? y : m == 2 ? PI + 1e-300 : -PI - 1e-300;
    }
    if (x == 0.0) {
        return m == 1 || m == 3 ? -PI_O_2 - 1e-300 : PI_O_2 + 1e-300;
    }
    const ix = skHiWord(x), iy = skHiWord(y);
    if (ix == 0x7ff00000) {
        if (iy == 0x7ff00000) {
            return m == 0 ? PI_O_4 + 1e-300 : m == 1 ? -PI_O_4 - 1e-300 : m == 2 ? 3.0 * PI_O_4 + 1e-300 : -3.0 * PI_O_4 - 1e-300;
        }
        return m == 0 ? 0.0 : m == 1 ? -0.0 : m == 2 ? PI + 1e-300 : -PI - 1e-300;
    }
    if (iy == 0x7ff00000) {
        return m == 1 || m == 3 ? -PI_O_2 - 1e-300 : PI_O_2 + 1e-300;
    }
    const k: int = (iy - ix) >> 20;
    let z = 0.0;
    if (k > 60) {
        z = PI_O_2 + 0.5 * PI_LO;
        m = m & 1;
    } else if (x < 0.0 && k < -60) {
        z = 0.0;
    } else {
        z = skAtan(Math.abs(y / x));
    }
    if (m == 0) {
        return z;
    }
    if (m == 1) {
        return -z;
    }
    if (m == 2) {
        return PI - (z - PI_LO);
    }
    return (z - PI_LO) - PI;
}

function skKernelSin(x: number, y: number, iy: int): number {
    if (skHiWord(x) < 0x3e400000) {
        return x;
    }
    const z = x * x;
    const v = z * x;
    const r = 8.33333333332248946124e-03 + z * (-1.98412698298579493134e-04 + z * (2.75573137070700676789e-06
        + z * (-2.50507602534068634195e-08 + z * 1.58969099521155010221e-10)));
    if (iy == 0) {
        return x + v * (-1.66666666666666324348e-01 + z * r);
    }
    return x - ((z * (0.5 * y - v * r) - y) - v * -1.66666666666666324348e-01);
}

function skKernelCos(x: number, y: number): number {
    const ix = skHiWord(x);
    if (ix < 0x3e400000) {
        return 1.0;
    }
    const z = x * x;
    const r = z * (4.16666666666666019037e-02 + z * (-1.38888888888741095749e-03 + z * (2.48015872894767294178e-05
        + z * (-2.75573143513906633035e-07 + z * (2.08757232129817482790e-09 + z * -1.13596475577881948265e-11)))));
    if (ix < 0x3fd33333) {
        return 1.0 - (0.5 * z - (z * r - x * y));
    }
    const qx = ix > 0x3fe90000 ? 0.28125 : skFromHiWord(ix - 0x00200000);
    const hz = 0.5 * z - qx;
    const a = 1.0 - qx;
    return a - (hz - (z * r - x * y));
}

function skNpio2Hw(i: int): int {
    const t: int[] = [0x3FF921FB, 0x400921FB, 0x4012D97C, 0x401921FB, 0x401F6A7A, 0x4022D97C, 0x4025FDBB, 0x402921FB,
        0x402C463A, 0x402F6A7A, 0x4031475C, 0x4032D97C, 0x40346B9C, 0x4035FDBB, 0x40378FDB, 0x403921FB,
        0x403AB41B, 0x403C463A, 0x403DD85A, 0x403F6A7A, 0x40407E4C, 0x4041475C, 0x4042106C, 0x4042D97C,
        0x4043A28C, 0x40446B9C, 0x404534AC, 0x4045FDBB, 0x4046C6CB, 0x40478FDB, 0x404858EB, 0x404921FB];
    return t[i];
}

/**
 * fdlibm's __ieee754_rem_pio2 for |x| <= 2^19 pi/2: x - n pi/2 into y[0] + y[1], returns n; for larger |x|
 * (never met here) it gives up and returns 0x7fffffff.
 */
function skRemPio2(x: number, y: number[]): int {
    const INVPIO2 = 6.36619772367581382433e-01;
    const PIO2_1 = 1.57079632673412561417e+00;
    const PIO2_1T = 6.07710050650619224932e-11;
    const PIO2_2 = 6.07710050630396597660e-11;
    const PIO2_2T = 2.02226624879595063154e-21;
    const PIO2_3 = 2.02226624871116645580e-21;
    const PIO2_3T = 8.47842766036889956997e-32;
    const ix = skHiWord(x);
    if (ix <= 0x3fe921fb) {
        y[0] = x;
        y[1] = 0.0;
        return 0;
    }
    if (ix < 0x4002d97c) {
        if (x > 0.0) {
            let z = x - PIO2_1;
            if (ix != 0x3ff921fb) {
                y[0] = z - PIO2_1T;
                y[1] = (z - y[0]) - PIO2_1T;
            } else {
                z -= PIO2_2;
                y[0] = z - PIO2_2T;
                y[1] = (z - y[0]) - PIO2_2T;
            }
            return 1;
        }
        let z = x + PIO2_1;
        if (ix != 0x3ff921fb) {
            y[0] = z + PIO2_1T;
            y[1] = (z - y[0]) + PIO2_1T;
        } else {
            z += PIO2_2;
            y[0] = z + PIO2_2T;
            y[1] = (z - y[0]) + PIO2_2T;
        }
        return -1;
    }
    if (ix > 0x413921fb) {
        return 0x7fffffff;
    }
    let t = Math.abs(x);
    const n: int = Math.floor(t * INVPIO2 + 0.5);
    const fn: number = n;
    let r = t - fn * PIO2_1;
    let w = fn * PIO2_1T;
    if (n < 32 && ix != skNpio2Hw(n - 1)) {
        y[0] = r - w;
    } else {
        const j = ix >> 20;
        y[0] = r - w;
        let i = j - (skHiWord(y[0]) >> 20);
        if (i > 16) {
            t = r;
            w = fn * PIO2_2;
            r = t - w;
            w = fn * PIO2_2T - ((t - r) - w);
            y[0] = r - w;
            i = j - (skHiWord(y[0]) >> 20);
            if (i > 49) {
                t = r;
                w = fn * PIO2_3;
                r = t - w;
                w = fn * PIO2_3T - ((t - r) - w);
                y[0] = r - w;
            }
        }
    }
    y[1] = (r - y[0]) - w;
    if (x < 0.0) {
        y[0] = -y[0];
        y[1] = -y[1];
        return -n;
    }
    return n;
}

/** Math.sin as V8 computes it (|x| up to 2^19 pi/2; beyond, tslang's own). */
export function skSin(x: number): number {
    if (x != x) {
        return x;
    }
    if (skHiWord(x) <= 0x3fe921fb) {
        return skKernelSin(x, 0.0, 0);
    }
    if (skHiWord(x) >= 0x7ff00000) {
        return x - x;
    }
    const y: number[] = [0.0, 0.0];
    const n = skRemPio2(x, y);
    if (n == 0x7fffffff) {
        return Math.sin(x);
    }
    const q = n & 3;
    return q == 0 ? skKernelSin(y[0], y[1], 1) : q == 1 ? skKernelCos(y[0], y[1])
        : q == 2 ? -skKernelSin(y[0], y[1], 1) : -skKernelCos(y[0], y[1]);
}

/** Math.cos as V8 computes it (|x| up to 2^19 pi/2; beyond, tslang's own). */
export function skCos(x: number): number {
    if (x != x) {
        return x;
    }
    if (skHiWord(x) <= 0x3fe921fb) {
        return skKernelCos(x, 0.0);
    }
    if (skHiWord(x) >= 0x7ff00000) {
        return x - x;
    }
    const y: number[] = [0.0, 0.0];
    const n = skRemPio2(x, y);
    if (n == 0x7fffffff) {
        return Math.cos(x);
    }
    const q = n & 3;
    return q == 0 ? skKernelCos(y[0], y[1]) : q == 1 ? -skKernelSin(y[0], y[1], 1)
        : q == 2 ? -skKernelCos(y[0], y[1]) : skKernelSin(y[0], y[1], 1);
}

/** v with the low 32 bits of its mantissa cleared (fdlibm's SET_LOW_WORD(v, 0)), v finite and normal or 0. */
function skClearLow(v: number): number {
    if (v == 0.0) {
        return v;
    }
    const t = skFromHiWord(skHiWord(v));
    return v < 0.0 ? -t : t;
}

/** fdlibm's __kernel_tan: tan(x + y) for |x| <= pi/4 (iy 1), or -1 / tan(x + y) (iy -1). */
function skKernelTan(x0: number, y0: number, iy: int): number {
    const PIO4 = 7.85398163397448278999e-01;
    const PIO4LO = 3.06161699786838301793e-17;
    let x = x0;
    let y = y0;
    const neg = x < 0.0;
    const ix = skHiWord(x);
    if (ix < 0x3e300000) {
        if (x == 0.0 && iy == -1) {
            return 1.0 / Math.abs(x);
        }
        if (iy == 1) {
            return x;
        }
        const w0 = x + y;
        const z0 = skClearLow(w0);
        const v0 = y - (z0 - x);
        const a0 = -1.0 / w0;
        const t0 = skClearLow(a0);
        const s0 = 1.0 + t0 * z0;
        return t0 + a0 * (s0 + t0 * v0);
    }
    const big = ix >= 0x3fe59428;
    if (big) {
        if (neg) {
            x = -x;
            y = -y;
        }
        const z1 = PIO4 - x;
        const w1 = PIO4LO - y;
        x = z1 + w1;
        y = 0.0;
    }
    const z = x * x;
    let w = z * z;
    let r = 1.33333333333201242699e-01 + w * (2.18694882948595424599e-02 + w * (3.59207910759131235356e-03
        + w * (5.88041240820264096874e-04 + w * (7.81794442939557092300e-05 + w * -1.85586374855275456654e-05))));
    let v = z * (5.39682539762260521377e-02 + w * (8.86323982359930005737e-03 + w * (1.45620945432529025516e-03
        + w * (2.46463134818469906812e-04 + w * (7.14072491382608190305e-05 + w * 2.59073051863633712884e-05)))));
    let s = z * x;
    r = y + z * (s * (r + v) + y);
    r += 3.33333333333334091986e-01 * s;
    w = x + r;
    if (big) {
        const fv: number = iy;
        const res = fv - 2.0 * (x - (w * w / (w + fv) - r));
        return neg ? -res : res;
    }
    if (iy == 1) {
        return w;
    }
    const zz = skClearLow(w);
    v = r - (zz - x);
    const a = -1.0 / w;
    const t = skClearLow(a);
    s = 1.0 + t * zz;
    return t + a * (s + t * v);
}

/** Math.tan as V8 computes it (|x| up to 2^19 pi/2; beyond, tslang's own). */
export function skTan(x: number): number {
    if (x != x) {
        return x;
    }
    if (skHiWord(x) <= 0x3fe921fb) {
        return skKernelTan(x, 0.0, 1);
    }
    if (skHiWord(x) >= 0x7ff00000) {
        return x - x;
    }
    const y: number[] = [0.0, 0.0];
    const n = skRemPio2(x, y);
    if (n == 0x7fffffff) {
        return Math.tan(x);
    }
    return skKernelTan(y[0], y[1], 1 - ((n & 1) << 1));
}

/** Math.exp as V8 computes it (fdlibm's __ieee754_exp, V8's variant with exp(1) == E). */
export function skExp(x0: number): number {
    const LN2_HI = 6.93147180369123816490e-01;
    const LN2_LO = 1.90821492927058770002e-10;
    const INVLN2 = 1.44269504088896338700e+00;
    let x = x0;
    if (x != x) {
        return x + x;
    }
    if (x > 7.09782712893383973096e+02) {
        return Infinity;
    }
    if (x < -7.45133219101941108420e+02) {
        return 0.0;
    }
    const neg = x < 0.0;
    const hx = skHiWord(x);
    let hi = 0.0;
    let lo = 0.0;
    let k: int = 0;
    if (hx > 0x3fd62e42) {
        if (hx < 0x3ff0a2b2) {
            if (x == 1.0) {
                return 2.718281828459045;
            }
            hi = neg ? x + LN2_HI : x - LN2_HI;
            lo = neg ? -LN2_LO : LN2_LO;
            k = neg ? -1 : 1;
        } else {
            // (int) (invln2 * x + halF[xsb]): truncated toward zero
            const kf = INVLN2 * x + (neg ? -0.5 : 0.5);
            k = kf < 0.0 ? -Math.floor(-kf) : Math.floor(kf);
            const t: number = k;
            hi = x - t * LN2_HI;
            lo = t * LN2_LO;
        }
        x = hi - lo;
    } else if (hx < 0x3e300000) {
        return 1.0 + x;
    }
    const t = x * x;
    const c = x - t * (1.66666666666666019037e-01 + t * (-2.77777777770155933842e-03 + t * (6.61375632143793436117e-05
        + t * (-1.65339022054652515390e-06 + t * 4.13813679705723846039e-08))));
    if (k == 0) {
        return 1.0 - ((x * c) / (c - 2.0) - x);
    }
    const y = 1.0 - ((lo - (x * c) / (2.0 - c)) - hi);
    if (k >= -1021) {
        if (k == 1024) {
            return y * 2.0 * 8.988465674311579539e307;
        }
        return y * Math.pow(2.0, k);
    }
    return y * Math.pow(2.0, k + 1000) * 9.33263618503218878990e-302;
}

/** Linear colour triple from an sRGB hex (materials.js's rgb = math.js's lin). */
export function skRgb(hex: int): number[] {
    const c: number[] = [0.0, 0.0, 0.0];
    linearFromHex(hex, c, 0);
    return c;
}

// ---------------------------------------------------------------- writer.js

/** UVs in metres from a position and its face normal: courses stay level on every wall (planarUV). */
function skPlanarU(px: number, py: number, pz: number, nx: number, ny: number, nz: number): number {
    if (Math.abs(ny) > 0.72) {
        return px;
    }
    let l = hypot2(nx, nz);
    if (l == 0.0) {
        l = 1.0;
    }
    const tx = nz / l, tz = -nx / l;
    return px * tx + pz * tz;
}
function skPlanarV(px: number, py: number, pz: number, nx: number, ny: number, nz: number): number {
    return Math.abs(ny) > 0.72 ? pz : py;
}

/**
 * A small mesh compiler (writer.js's Writer): positions, normals, uvs and `stride` extra floats per
 * vertex (aColor + aInfo for built things, aTrack + aSide for the track), indexed triangles.
 * Faces are oriented from the intended normal, so winding can never be wrong.
 */
@final
export class SkWriter {
    p: f32[] = [];
    n: f32[] = [];
    u: f32[] = [];
    x: f32[] = [];
    idx: int[] = [];
    stride: int;
    cur: number[] = [];
    count: int = 0;
    // the current frame: none, or a matrix and its normal matrix
    private hasMatrix = false;
    private m: number[] = [];
    private nm: number[] = [];
    // saved frames: 16 numbers and a flag each
    private stack: number[] = [];
    private stackHas: boolean[] = [];
    private scratch: number[] = [];

    constructor(stride: int) {
        this.stride = stride;
        for (let i = 0; i < stride; i++) {
            this.cur.push(0.0);
        }
        for (let i = 0; i < 16; i++) {
            this.m.push(0.0);
            this.scratch.push(0.0);
        }
        for (let i = 0; i < 9; i++) {
            this.nm.push(0.0);
        }
    }

    /** Current value of extra k for everything written next. */
    set(k: int, v: number): void {
        this.cur[k] = v;
    }

    /** Push a frame: the current one times `matrix` (16, column major). */
    push(matrix: number[]): void {
        for (let k = 0; k < 16; k++) {
            this.stack.push(this.m[k]);
        }
        this.stackHas.push(this.hasMatrix);
        if (this.hasMatrix) {
            for (let k = 0; k < 16; k++) {
                this.scratch[k] = this.m[k];
            }
            skMatMul(this.m, this.scratch, matrix);
        } else {
            for (let k = 0; k < 16; k++) {
                this.m[k] = matrix[k];
            }
        }
        this.hasMatrix = true;
        skNormalMatrix(this.nm, this.m);
    }

    pop(): void {
        const base = this.stack.length - 16;
        for (let k = 0; k < 16; k++) {
            this.m[k] = this.stack[base + k];
        }
        for (let k = 0; k < 16; k++) {
            this.stack.pop();
        }
        const has = this.stackHas[this.stackHas.length - 1];
        this.stackHas.pop();
        this.hasMatrix = has;
        if (has) {
            skNormalMatrix(this.nm, this.m);
        }
    }

    /** Translate (and turn about Y) the local frame. */
    at(x: number, y: number, z: number, yaw: number): void {
        this.push(skMatRotY(yaw, x, y, z));
    }

    /** Add one vertex with the current extras. */
    vert(px: number, py: number, pz: number, nx: number, ny: number, nz: number, u: number, v: number): int {
        return this.vertWith(px, py, pz, nx, ny, nz, u, v, this.cur, 0);
    }

    /** Add one vertex with the extras at vals[vo...] (writer.js's `vals` override). */
    vertWith(px: number, py: number, pz: number, nx: number, ny: number, nz: number, u: number, v: number,
        vals: number[], vo: int): int {
        if (this.hasMatrix) {
            const e = this.m;
            const w = 1.0 / (e[3] * px + e[7] * py + e[11] * pz + e[15]);
            const ax = (e[0] * px + e[4] * py + e[8] * pz + e[12]) * w;
            const ay = (e[1] * px + e[5] * py + e[9] * pz + e[13]) * w;
            const az = (e[2] * px + e[6] * py + e[10] * pz + e[14]) * w;
            px = ax;
            py = ay;
            pz = az;
            const q = this.nm;
            let bx = q[0] * nx + q[3] * ny + q[6] * nz;
            let by = q[1] * nx + q[4] * ny + q[7] * nz;
            let bz = q[2] * nx + q[5] * ny + q[8] * nz;
            let l = Math.sqrt(bx * bx + by * by + bz * bz);
            if (l == 0.0) {
                l = 1.0;
            }
            const inv = 1.0 / l;
            bx *= inv;
            by *= inv;
            bz *= inv;
            nx = bx;
            ny = by;
            nz = bz;
        }
        this.push3(this.p, px, py, pz);
        this.push3(this.n, nx, ny, nz);
        const fu: f32 = u;
        const fv: f32 = v;
        this.u.push(fu);
        this.u.push(fv);
        for (let k = 0; k < this.stride; k++) {
            const f: f32 = vals[vo + k];
            this.x.push(f);
        }
        const id = this.count;
        this.count++;
        return id;
    }

    private push3(list: f32[], a: number, b: number, c: number): void {
        const fa: f32 = a;
        const fb: f32 = b;
        const fc: f32 = c;
        list.push(fa);
        list.push(fb);
        list.push(fc);
    }

    /** A vertex position or normal component as the typed array holds it. */
    pAt(i: int): number {
        const v: number = this.p[i];
        return v;
    }
    nAt(i: int): number {
        const v: number = this.n[i];
        return v;
    }

    tri(a: int, b: int, c: int): void {
        this.idx.push(a);
        this.idx.push(b);
        this.idx.push(c);
    }

    /** Index a triangle so that its front face agrees with the vertex normals. */
    orientedTri(a: int, b: int, c: int): void {
        const ax = this.pAt(b * 3) - this.pAt(a * 3), ay = this.pAt(b * 3 + 1) - this.pAt(a * 3 + 1), az = this.pAt(b * 3 + 2) - this.pAt(a * 3 + 2);
        const bx = this.pAt(c * 3) - this.pAt(a * 3), by = this.pAt(c * 3 + 1) - this.pAt(a * 3 + 1), bz = this.pAt(c * 3 + 2) - this.pAt(a * 3 + 2);
        const cx = ay * bz - az * by;
        const cy = az * bx - ax * bz;
        const cz = ax * by - ay * bx;
        const nx = this.nAt(a * 3) + this.nAt(b * 3) + this.nAt(c * 3);
        const ny = this.nAt(a * 3 + 1) + this.nAt(b * 3 + 1) + this.nAt(c * 3 + 1);
        const nz = this.nAt(a * 3 + 2) + this.nAt(b * 3 + 2) + this.nAt(c * 3 + 2);
        if (cx * nx + cy * ny + cz * nz >= 0.0) {
            this.tri(a, b, c);
        } else {
            this.tri(a, c, b);
        }
    }

    orientedQuad(a: int, b: int, c: int, d: int): void {
        this.orientedTri(a, b, c);
        this.orientedTri(a, c, d);
    }

    /**
     * Quad q (12: four corners in order round the edge). ns: 12 (a normal per corner), 3 (one normal) or
     * empty (from the corners). uvs: 8 or empty (planar metres). vals: stride * 4 extras per corner or empty.
     */
    quad(q: number[], ns: number[], uvs: number[], vals: number[]): void {
        const nn: number[] = [];
        if (ns.length == 0) {
            const ax = q[3] - q[0], ay = q[4] - q[1], az = q[5] - q[2];
            const bx = q[9] - q[0], by = q[10] - q[1], bz = q[11] - q[2];
            let cx = ay * bz - az * by;
            let cy = az * bx - ax * bz;
            let cz = ax * by - ay * bx;
            let l = Math.sqrt(cx * cx + cy * cy + cz * cz);
            if (l == 0.0) {
                l = 1.0;
            }
            const inv = 1.0 / l;
            cx *= inv;
            cy *= inv;
            cz *= inv;
            for (let i = 0; i < 4; i++) {
                nn.push(cx);
                nn.push(cy);
                nn.push(cz);
            }
        } else if (ns.length == 3) {
            for (let i = 0; i < 4; i++) {
                nn.push(ns[0]);
                nn.push(ns[1]);
                nn.push(ns[2]);
            }
        } else {
            for (let i = 0; i < 12; i++) {
                nn.push(ns[i]);
            }
        }
        const first = this.count;
        for (let i = 0; i < 4; i++) {
            const px = q[i * 3], py = q[i * 3 + 1], pz = q[i * 3 + 2];
            const nx = nn[i * 3], ny = nn[i * 3 + 1], nz = nn[i * 3 + 2];
            let u = 0.0;
            let v = 0.0;
            if (uvs.length > 0) {
                u = uvs[i * 2];
                v = uvs[i * 2 + 1];
            } else {
                u = skPlanarU(px, py, pz, nx, ny, nz);
                v = skPlanarV(px, py, pz, nx, ny, nz);
            }
            if (vals.length > 0) {
                this.vertWith(px, py, pz, nx, ny, nz, u, v, vals, i * this.stride);
            } else {
                this.vert(px, py, pz, nx, ny, nz, u, v);
            }
        }
        this.orientedQuad(first, first + 1, first + 2, first + 3);
    }

    /** Flat convex polygon (points: 3 per corner), fan triangulated. uvs: 2 per corner or empty. */
    poly(points: number[], nx: number, ny: number, nz: number, uvs: number[]): void {
        const count: int = points.length / 3;
        const first = this.count;
        for (let i = 0; i < count; i++) {
            const px = points[i * 3], py = points[i * 3 + 1], pz = points[i * 3 + 2];
            let u = 0.0;
            let v = 0.0;
            if (uvs.length > 0) {
                u = uvs[i * 2];
                v = uvs[i * 2 + 1];
            } else {
                u = skPlanarU(px, py, pz, nx, ny, nz);
                v = skPlanarV(px, py, pz, nx, ny, nz);
            }
            this.vert(px, py, pz, nx, ny, nz, u, v);
        }
        for (let i = 1; i < count - 1; i++) {
            this.orientedTri(first, first + i, first + i + 1);
        }
    }

    /** poly with the extras of each corner from vals (stride per corner). */
    polyVals(points: number[], nx: number, ny: number, nz: number, uvs: number[], vals: number[]): void {
        const count: int = points.length / 3;
        const first = this.count;
        for (let i = 0; i < count; i++) {
            const px = points[i * 3], py = points[i * 3 + 1], pz = points[i * 3 + 2];
            this.vertWith(px, py, pz, nx, ny, nz, uvs[i * 2], uvs[i * 2 + 1], vals, i * this.stride);
        }
        for (let i = 1; i < count - 1; i++) {
            this.orientedTri(first, first + i, first + i + 1);
        }
    }

    /** Hexahedron from 8 corners: b = bottom ring (12), t = top ring (12) in matching order. */
    hexa(b: number[], t: number[], skip: int): void {
        const centre: number[] = [0.0, 0.0, 0.0];
        for (let i = 0; i < 4; i++) {
            for (let k = 0; k < 3; k++) {
                centre[k] += (b[i * 3 + k] + t[i * 3 + k]) / 8.0;
            }
        }
        const q: number[] = [];
        for (let k = 0; k < 12; k++) {
            q.push(t[k]);
        }
        this.face(q, centre, (skip & SKIP_TOP) != 0);
        for (let k = 0; k < 12; k++) {
            q[k] = b[k];
        }
        this.face(q, centre, (skip & SKIP_BOTTOM) != 0);
        for (let i = 0; i < 4; i++) {
            const j = (i + 1) % 4;
            for (let k = 0; k < 3; k++) {
                q[k] = b[i * 3 + k];
                q[3 + k] = b[j * 3 + k];
                q[6 + k] = t[j * 3 + k];
                q[9 + k] = t[i * 3 + k];
            }
            this.face(q, centre, (skip & (SKIP_SIDE0 << i)) != 0);
        }
    }

    private face(q: number[], centre: number[], skipped: boolean): void {
        if (skipped) {
            return;
        }
        const ax = q[6] - q[0], ay = q[7] - q[1], az = q[8] - q[2];
        const bx = q[9] - q[3], by = q[10] - q[4], bz = q[11] - q[5];
        let cx = ay * bz - az * by;
        let cy = az * bx - ax * bz;
        let cz = ax * by - ay * bx;
        let l = Math.sqrt(cx * cx + cy * cy + cz * cz);
        if (l == 0.0) {
            l = 1.0;
        }
        const inv = 1.0 / l;
        cx *= inv;
        cy *= inv;
        cz *= inv;
        const mx = (q[0] + q[3] + q[6] + q[9]) / 4.0 - centre[0];
        const my = (q[1] + q[4] + q[7] + q[10]) / 4.0 - centre[1];
        const mz = (q[2] + q[5] + q[8] + q[11]) / 4.0 - centre[2];
        const s = cx * mx + cy * my + cz * mz < 0.0 ? -1.0 : 1.0;
        const none: number[] = [];
        this.quad(q, [cx * s, cy * s, cz * s], none, none);
    }

    /** Axis-aligned box from min to max corner (in the current local frame). */
    box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, skip: int): void {
        this.hexa([x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1],
            [x0, y1, z0, x1, y1, z0, x1, y1, z1, x0, y1, z1], skip);
    }

    /** Box centred at (cx, cy, cz). */
    cube(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, skip: int): void {
        this.box(cx - sx / 2.0, cy - sy / 2.0, cz - sz / 2.0, cx + sx / 2.0, cy + sy / 2.0, cz + sz / 2.0, skip);
    }

    /** A box whose top is smaller than its base. */
    frustum(cx: number, y0: number, cz: number, bx: number, bz: number, tx: number, tz: number, h: number, skip: int): void {
        this.hexa(
            [cx - bx / 2.0, y0, cz - bz / 2.0, cx + bx / 2.0, y0, cz - bz / 2.0, cx + bx / 2.0, y0, cz + bz / 2.0, cx - bx / 2.0, y0, cz + bz / 2.0],
            [cx - tx / 2.0, y0 + h, cz - tz / 2.0, cx + tx / 2.0, y0 + h, cz - tz / 2.0, cx + tx / 2.0, y0 + h, cz + tz / 2.0, cx - tx / 2.0, y0 + h, cz + tz / 2.0],
            skip);
    }

    /** A beam of square-ish section between two points. */
    beam(a: number[], b: number[], w: number, h: number, skip: int): void {
        let dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
        let l = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (l == 0.0) {
            l = 1.0;
        }
        let inv = 1.0 / l;
        dx *= inv;
        dy *= inv;
        dz *= inv;
        const rx = Math.abs(dy) > 0.95 ? 1.0 : 0.0;
        const ry = Math.abs(dy) > 0.95 ? 0.0 : 1.0;
        const rz = 0.0;
        // s = dir x ref, normalised, times w / 2
        let sx = dy * rz - dz * ry;
        let sy = dz * rx - dx * rz;
        let sz = dx * ry - dy * rx;
        l = Math.sqrt(sx * sx + sy * sy + sz * sz);
        if (l == 0.0) {
            l = 1.0;
        }
        inv = 1.0 / l;
        sx *= inv;
        sy *= inv;
        sz *= inv;
        sx *= w / 2.0;
        sy *= w / 2.0;
        sz *= w / 2.0;
        // t = s x dir, normalised, times h / 2
        let tx = sy * dz - sz * dy;
        let ty = sz * dx - sx * dz;
        let tz = sx * dy - sy * dx;
        l = Math.sqrt(tx * tx + ty * ty + tz * tz);
        if (l == 0.0) {
            l = 1.0;
        }
        inv = 1.0 / l;
        tx *= inv;
        ty *= inv;
        tz *= inv;
        tx *= h / 2.0;
        ty *= h / 2.0;
        tz *= h / 2.0;
        const ra: number[] = [];
        const rb: number[] = [];
        skBeamRing(ra, a, sx, sy, sz, tx, ty, tz);
        skBeamRing(rb, b, sx, sy, sz, tx, ty, tz);
        this.hexa(ra, rb, skip);
    }

    /** Vertical cylinder / cone. */
    cylinder(cx: number, y0: number, cz: number, r0: number, r1: number, h: number, seg: int,
        cap: boolean, capBottom: boolean, smooth: boolean, phase: number): void {
        const slope = (r0 - r1) / (h != 0.0 ? h : 1.0);
        const ring: number[] = [];
        for (let i = 0; i <= seg; i++) {
            const a = (i / seg) * Math.PI * 2.0 + phase;
            ring.push(skCos(a));
            ring.push(skSin(a));
        }
        const circ = Math.PI * (r0 + r1);
        const none: number[] = [];
        for (let i = 0; i < seg; i++) {
            const c0 = ring[i * 2], s0 = ring[i * 2 + 1], c1 = ring[i * 2 + 2], s1 = ring[i * 2 + 3];
            let n0x = c0, n0z = s0, n1x = c1, n1z = s1;
            if (!smooth) {
                const mx = c0 + c1, mz = s0 + s1;
                let l = hypot2(mx, mz);
                if (l == 0.0) {
                    l = 1.0;
                }
                n0x = mx / l;
                n0z = mz / l;
                n1x = n0x;
                n1z = n0z;
            }
            const l0 = hypot3(n0x, slope, n0z), l1 = hypot3(n1x, slope, n1z);
            const a0x = n0x / l0, a0y = slope / l0, a0z = n0z / l0;
            const a1x = n1x / l1, a1y = slope / l1, a1z = n1z / l1;
            const u0 = (i / seg) * circ, u1 = ((i + 1) / seg) * circ;
            this.quad(
                [cx + c0 * r0, y0, cz + s0 * r0, cx + c1 * r0, y0, cz + s1 * r0,
                    cx + c1 * r1, y0 + h, cz + s1 * r1, cx + c0 * r1, y0 + h, cz + s0 * r1],
                [a0x, a0y, a0z, a1x, a1y, a1z, a1x, a1y, a1z, a0x, a0y, a0z],
                [u0, y0, u1, y0, u1, y0 + h, u0, y0 + h], none);
        }
        if (cap) {
            this.disc(ring, seg, cx, cz, y0 + h, r1, 1.0);
        }
        if (capBottom) {
            this.disc(ring, seg, cx, cz, y0, r0, -1.0);
        }
    }

    private disc(ring: number[], seg: int, cx: number, cz: number, y: number, r: number, up: number): void {
        if (r < 1e-3) {
            return;
        }
        const pts: number[] = [];
        for (let i = 0; i < seg; i++) {
            pts.push(cx + ring[i * 2] * r);
            pts.push(y);
            pts.push(cz + ring[i * 2 + 1] * r);
        }
        const none: number[] = [];
        this.poly(pts, 0.0, up, 0.0, none);
    }

    /** cylinder(cx, y0, cz, r0, r1, h, seg, { smooth: false }) etc.: the common forms. */
    cyl(cx: number, y0: number, cz: number, r0: number, r1: number, h: number, seg: int): void {
        this.cylinder(cx, y0, cz, r0, r1, h, seg, true, false, true, 0.0);
    }
}

function skBeamRing(out: number[], p: number[], sx: number, sy: number, sz: number, tx: number, ty: number, tz: number): void {
    out.push(p[0] - sx - tx); out.push(p[1] - sy - ty); out.push(p[2] - sz - tz);
    out.push(p[0] + sx - tx); out.push(p[1] + sy - ty); out.push(p[2] + sz - tz);
    out.push(p[0] + sx + tx); out.push(p[1] + sy + ty); out.push(p[2] + sz + tz);
    out.push(p[0] - sx + tx); out.push(p[1] - sy + ty); out.push(p[2] - sz + tz);
}

// ---------------------------------------------------------------- buildkit.js

/** Writer for built things: aColor (3) and aInfo (4: kind, id, mode, horizon). */
export function skBuiltWriter(): SkWriter {
    return new SkWriter(7);
}

/** Select surface kind and colour for what follows. mode: instance palette (1 render 2 brick 3 roof 4 paint 5 sleeper). */
export function skPaint(w: SkWriter, kind: int, hex: int, id: int, mode: int): void {
    const c = skRgb(hex);
    w.cur[0] = c[0];
    w.cur[1] = c[1];
    w.cur[2] = c[2];
    w.cur[3] = kind;
    w.cur[4] = id;
    w.cur[5] = mode;
}

// ---------------------------------------------------------------- util.js

/** Frame of the line at depth z: centre, rail height, unit lateral (toward +x), heading and slope. */
@final
export class SkLine {
    z = 0.0;
    x = 0.0;
    y = 0.0;
    sx = 0.0;
    sz = 0.0;
    heading = 0.0;
    slopeY = 0.0;
}

export function skLineAt(track: Track, z: number, out: SkLine): void {
    const dx = track.slopeX(z);
    const hl = hypot2(dx, 1.0);
    out.z = z;
    out.x = track.X(z);
    out.y = track.Y(z);
    out.sx = 1.0 / hl;
    out.sz = -dx / hl;
    out.heading = skAtan2(dx, 1.0);
    out.slopeY = track.slopeY(z);
}

/** Tangent of the highest skyline toward the sun, as the terrain bakes it. */
export function skHorizonTan(terrain: Terrain, x: number, y: number, z: number): number {
    let best = -0.2;
    for (let k = 0; k < 10; k++) {
        const t = skHorizonStep(k);
        const h = terrain.naturalRaw(x + SUN_DIR_X * t, z + SUN_DIR_Z * t, false);
        const s = (h - y - 2.2) / t;
        if (s > best) {
            best = s;
        }
    }
    return best;
}

function skHorizonStep(k: int): number {
    return k == 0 ? 10.0 : k == 1 ? 24.0 : k == 2 ? 44.0 : k == 3 ? 72.0 : k == 4 ? 110.0
        : k == 5 ? 170.0 : k == 6 ? 260.0 : k == 7 ? 380.0 : k == 8 ? 560.0 : 740.0;
}

/** 0 outside, rising to 1 a few metres inside a tunnel. */
export function skTunnelDepth(terrain: Terrain, z: number): number {
    for (const i of terrain.near(z)) {
        if (terrain.layout.segments[i].type != SEG_TUNNEL) {
            continue;
        }
        const f = terrain.tunnelSpan(terrain.layout.segments[i]);
        const a = f.spanA, b = f.spanB;
        if (z > a && z < b) {
            return smoothstep(0.0, 13.0, Math.min(z - a, b - z));
        }
    }
    return 0.0;
}

export function skOnBridge(terrain: Terrain, z: number): boolean {
    return terrain.lineStateAt(z) == LINE_BRIDGE;
}

// ---------------------------------------------------------------- chunk.js's ground strip

/**
 * Heights and the baked skyline on a regular strip along the line (|d| <= 128, every 2 m), as chunk.js's
 * buildGround makes them (data[0] and albedo[3]), with sunlitCutting applied.
 */
@final
export class SkGround {
    index: int = 0;
    z0 = 0.0;
    heights: f32[] = [];
    horizons: f32[] = [];

    private read(horizon: boolean, d: number, z: number): number {
        const u = Math.min(GROUND_COLS - 1.001, Math.max(0.0, d + GROUND_HALF_D));
        const v = Math.min(GROUND_ROWS - 1.001, Math.max(0.0, (z - this.z0) / GROUND_ROW_STEP));
        const i: int = Math.floor(u);
        const j: int = Math.floor(v);
        const fu = u - i, fv = v - j;
        const a = this.at(horizon, i, j), b = this.at(horizon, i + 1, j);
        const c = this.at(horizon, i, j + 1), e = this.at(horizon, i + 1, j + 1);
        const top = a + (b - a) * fu;
        const bot = c + (e - c) * fu;
        return top + (bot - top) * fv;
    }

    private at(horizon: boolean, i: int, j: int): number {
        const v: number = horizon ? this.horizons[j * GROUND_COLS + i] : this.heights[j * GROUND_COLS + i];
        return v;
    }

    height(d: number, z: number): number {
        return this.read(false, d, z);
    }

    horizon(d: number, z: number): number {
        return this.read(true, d, z);
    }
}

/** chunk.js's horizonAt: the terrain mesh's baked skyline at any (d, z) of the chunk. */
function skMeshHorizon(mesh: TerrainMesh, columns: number[], d: number, z: number): number {
    const nc = columns.length;
    const nr = mesh.rowZ.length;
    const z0 = mesh.z0;
    const ROW_STEP = 2.5;
    let j: int = Math.floor((z - z0) / ROW_STEP);
    if (j < 0) {
        j = 0;
    }
    if (j > nr - 2) {
        j = nr - 2;
    }
    while (j > 0 && mesh.rowZ[j] > z) {
        j--;
    }
    while (j < nr - 2 && mesh.rowZ[j + 1] < z) {
        j++;
    }
    let lo = 0;
    let hi = nc - 1;
    while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (columns[m] <= d) {
            lo = m;
        } else {
            hi = m;
        }
    }
    const cw = columns[hi] - columns[lo];
    const tx = Math.min(1.0, Math.max(0.0, (d - columns[lo]) / (cw != 0.0 ? cw : 1.0)));
    const rh = mesh.rowZ[j + 1] - mesh.rowZ[j];
    const tz = Math.min(1.0, Math.max(0.0, (z - mesh.rowZ[j]) / (rh != 0.0 ? rh : 1.0)));
    const e = mesh.extra;
    const a: number = e[(j * nc + lo) * 4 + 3];
    const b: number = e[(j * nc + hi) * 4 + 3];
    const c: number = e[((j + 1) * nc + lo) * 4 + 3];
    const f: number = e[((j + 1) * nc + hi) * 4 + 3];
    const top = a + (b - a) * tx;
    const bot = c + (f - c) * tx;
    return top + (bot - top) * tz;
}

function skCutStep(k: int): number {
    const steps: number[] = [3.0, 5.0, 7.0, 9.0, 11.0, 14.0, 17.0, 20.0, 24.0, 29.0, 36.0, 44.0, 52.0, 62.0, 72.0, 98.0,
        130.0, 170.0, 220.0, 285.0, 365.0, 465.0, 590.0, 740.0];
    return steps[k];
}

/** The ground strip of chunk `index` from its terrain mesh (buildGround's heights and skyline, then sunlitCutting). */
export function skBuildGround(terrain: Terrain, mesh: TerrainMesh, index: int): SkGround {
    const g = new SkGround();
    const z0 = mesh.z0;
    g.index = index;
    g.z0 = z0;
    const columns = terrainColumns();
    const step = (2.0 * GROUND_HALF_D) / (GROUND_COLS - 1);
    for (let j = 0; j < GROUND_ROWS; j++) {
        const z = z0 + j * GROUND_ROW_STEP;
        const cx = terrain.track.X(z);
        for (let i = 0; i < GROUND_COLS; i++) {
            const d = -GROUND_HALF_D + i * step;
            const h: f32 = terrain.height(cx - GROUND_HALF_D + i * step, z, true);
            g.heights.push(h);
            const s: f32 = skMeshHorizon(mesh, columns, d, z);
            g.horizons.push(s);
        }
    }
    // sunlitCutting: just beyond a tunnel's way out the skyline is measured again over the ground as it stands
    for (const si of terrain.layout.inRange(z0 - 100.0, z0 + 260.0)) {
        if (terrain.layout.segments[si].type != SEG_TUNNEL) {
            continue;
        }
        const exit = terrain.tunnelSpan(terrain.layout.segments[si]).spanB;
        for (let j = 0; j < GROUND_ROWS; j++) {
            const z = z0 + j * GROUND_ROW_STEP;
            if (z <= exit || z > exit + 40.0) {
                continue;
            }
            const x = terrain.track.X(z), y = terrain.height(x, z, false);
            let skyline = -0.2;
            for (let k = 0; k < 24; k++) {
                const t = skCutStep(k);
                const rise = terrain.height(x + SUN_DIR_X * t, z + SUN_DIR_Z * t, false) - y - 2.2;
                skyline = Math.max(skyline, rise / t);
            }
            for (let i = 126; i <= 130; i++) {
                const o = j * GROUND_COLS + i;
                const old: number = g.horizons[o];
                const nv: f32 = Math.min(old, skyline);
                g.horizons[o] = nv;
            }
        }
    }
    return g;
}

/** The start of chunk `index`. */
export function skChunkZ0(index: int): number {
    return index * CHUNK_LEN;
}

// ---------------------------------------------------------------- instances.js

/**
 * One instance of a prefab: placement (Euler YXZ pitch, yaw, roll; scale) and its per-instance data
 * (seed, horizon tangent, tunnel depth, tint). fillInstances' defaults: no turn, unit scale, d1 -0.2.
 */
@final
export class SkItem {
    x = 0.0;
    y = 0.0;
    z = 0.0;
    yaw = 0.0;
    pitch = 0.0;
    roll = 0.0;
    sx = 1.0;
    sy = 1.0;
    sz = 1.0;
    d0 = 0.0;
    d1 = -0.2;
    d2 = 0.0;
    d3 = 0.0;
    // packing: squared distance to the camera
    dist = 0.0;
}

/** fillInstances: the item's matrix (z reduced by zOffset) and data into float32 arrays at slot i. */
export function skFillInstance(matrices: f32[], data: f32[], i: int, it: SkItem, zOffset: number): void {
    skComposeInto(matrices, i * 16, it.x, it.y, it.z - zOffset, it.pitch, it.yaw, it.roll, it.sx, it.sy, it.sz);
    data[i * 4] = it.d0;
    data[i * 4 + 1] = it.d1;
    data[i * 4 + 2] = it.d2;
    data[i * 4 + 3] = it.d3;
}
