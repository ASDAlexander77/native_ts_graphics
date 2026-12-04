// The Golden Line's locomotive cab and crew: a port of golden-line's src/train/cab.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)), with the
// three.js r187 curves it leans on (CatmullRomCurve3 'catmullrom', CurvePath, LineCurve3,
// QuadraticBezierCurve3, TubeGeometry over a path; MIT License, Copyright (c) 2010-2025 three.js authors)
// ported alongside so the meshes come out the same.
//
// The footplate and everything on it: the domed boiler backhead with its flanged pipes, small dim gauges
// and spoked handwheels, the recessed oval firehole with its sliding doors, the grimy walls, floor and
// roof underside, and the driver and fireman. It has its own material ('train-cab'), which lights all of
// this from the fire. Local frame: the locomotive's (origin on the rail head at mid length, +z forward,
// +x the sun side). The crew look forward, so the driver's side (right hand) is -x.
//
// Buckets carry CH_COLOR (3, the original's `color`), CH_SURF (4, the original's `cm`: roughness,
// metalness, flame (1 = fire in the hole, 2 = lumps on the bed), openness) and CH_UV (2, gauge faces in the
// lettering atlas; x < 0 means none).

import {
    Part, Bucket, Style, CH_COLOR, CH_SURF, CH_UV, AX_X, AX_Y, AX_Z,
    slab, slabS, cyl, lathe, tube, tubeFull, torus, sphere, rodBetween, rodBetween2, surface, polygon, ellipsePts,
    moulding, orient, fromRaw,
} from "./golden_line_traingeo";
import { RawGeometry } from "./golden_line_extrude";
import { belpaireSection, CAB_CUT, cabRoofY } from "./golden_line_loco";
import { TND_Rng, TND_mulberry32, coalLump } from "./golden_line_tender";
import { decalRect, DECAL_GAUGE0, DECAL_GAUGE1, DECAL_GAUGE2 } from "./golden_line_wheels";

/** The firehole in the backhead: centre x, y and half sizes rx, ry. The material lights the cab from just in front of it. */
export const CAB_FIREHOLE_X: number = 0.0;
export const CAB_FIREHOLE_Y: number = 2.02;
export const CAB_FIREHOLE_RX: number = 0.172;
export const CAB_FIREHOLE_RY: number = 0.118;
export const CAB_FIREHOLE: number[] = [0.0, 2.02, 0.172, 0.118];
export const CAB_FLOOR_Y: number = 1.562;
/** The point the fireman's upper body swings about. */
export const CAB_FIREMAN_PIVOT: number[] = [0.43, 2.3, -5.76];

const CAB_TAU: number = Math.PI * 2.0;
const CAB_FRONT_Z: number = -4.352;          // the inside of the spectacle plate

function CAB_min(a: number, b: number): number { return a < b ? a : b; }
function CAB_max(a: number, b: number): number { return a > b ? a : b; }
function CAB_hypot2(x: number, y: number): number { return Math.sqrt(x * x + y * y); }

/** The cab bucket layout: color (3), cm (4), uv (2). */
export function cabBucket(): Bucket {
    return new Bucket()
        .channel(CH_COLOR, 3, [0.01, 0.01, 0.01])
        .channel(CH_SURF, 4, [0.7, 0.0, 0.0, 1.0])     // roughness, metalness, flame, openness
        .channel(CH_UV, 2, [-1.0, -1.0]);              // gauge faces in the lettering atlas; x < 0 means none
}

function CAB_mat(color: number[], rough: number, metal: number, open: number, flame: number): Style {
    const s = new Style();
    s.vals[CH_COLOR] = color;
    s.vals[CH_SURF] = [rough, metal, flame, open];
    return s;
}

/** Everything in here has years of smoke, oil and coal dust on it: nothing is bright or clean. */
export class CabRecipes {
    wall: Style = CAB_mat([0.0052, 0.0092, 0.0068], 0.78, 0.0, 1.0, 0.0);
    plate: Style = CAB_mat([0.0105, 0.0095, 0.0088], 0.62, 0.35, 1.0, 0.0);
    flange: Style = CAB_mat([0.014, 0.012, 0.0105], 0.52, 0.55, 1.0, 0.0);
    iron: Style = CAB_mat([0.02, 0.017, 0.0145], 0.5, 0.6, 1.0, 0.0);
    castIron: Style = CAB_mat([0.012, 0.0108, 0.01], 0.66, 0.45, 1.0, 0.0);
    worn: Style = CAB_mat([0.13, 0.115, 0.098], 0.42, 0.9, 1.0, 0.0);
    copper: Style = CAB_mat([0.085, 0.036, 0.019], 0.52, 0.9, 1.0, 0.0);
    brass: Style = CAB_mat([0.125, 0.083, 0.031], 0.5, 0.88, 1.0, 0.0);
    rim: Style = CAB_mat([0.058, 0.02, 0.012], 0.55, 0.45, 1.0, 0.0);
    glass: Style = CAB_mat([0.004, 0.0045, 0.004], 0.07, 0.0, 1.0, 0.0);
    backing: Style = CAB_mat([0.055, 0.05, 0.04], 0.6, 0.0, 1.0, 0.0);
    dial: Style = CAB_mat([0.05, 0.045, 0.034], 0.2, 0.0, 1.0, 0.0);
    soot: Style = CAB_mat([0.0042, 0.0037, 0.0032], 0.97, 0.0, 0.55, 0.0);
    rib: Style = CAB_mat([0.0065, 0.0058, 0.005], 0.8, 0.25, 0.6, 0.0);
    wood: Style = CAB_mat([0.024, 0.0135, 0.0075], 0.86, 0.0, 1.0, 0.0);
    woodDark: Style = CAB_mat([0.011, 0.0065, 0.004], 0.9, 0.0, 1.0, 0.0);
    grip: Style = CAB_mat([0.016, 0.0075, 0.004], 0.45, 0.0, 1.0, 0.0);
    gap: Style = CAB_mat([0.0022, 0.002, 0.0018], 1.0, 0.0, 0.4, 0.0);
    coal: Style = CAB_mat([0.0075, 0.0072, 0.0072], 0.52, 0.05, 1.0, 0.0);
    scoop: Style = CAB_mat([0.0052, 0.0045, 0.004], 0.74, 0.3, 1.0, 0.0);
    firebrick: Style = CAB_mat([0.03, 0.012, 0.006], 0.95, 0.0, 0.1, 0.0);
    flame: Style = CAB_mat([0.02, 0.008, 0.003], 1.0, 0.0, 0.0, 1.0);
    embers: Style = CAB_mat([0.02, 0.008, 0.003], 1.0, 0.0, 0.0, 2.0);
    // the crew
    denim: Style = CAB_mat([0.0105, 0.0145, 0.027], 0.94, 0.0, 1.0, 0.0);
    denimDark: Style = CAB_mat([0.0075, 0.0095, 0.017], 0.94, 0.0, 1.0, 0.0);
    jacket: Style = CAB_mat([0.0095, 0.0095, 0.0115], 0.9, 0.0, 1.0, 0.0);
    shirt: Style = CAB_mat([0.05, 0.043, 0.033], 0.93, 0.0, 1.0, 0.0);
    skin: Style = CAB_mat([0.082, 0.049, 0.032], 0.74, 0.0, 1.0, 0.0);
    hair: Style = CAB_mat([0.014, 0.0085, 0.005], 0.75, 0.0, 1.0, 0.0);
    cloth: Style = CAB_mat([0.085, 0.008, 0.006], 0.9, 0.0, 1.0, 0.0);
    cap: Style = CAB_mat([0.0058, 0.006, 0.0075], 0.82, 0.0, 1.0, 0.0);
    boot: Style = CAB_mat([0.0075, 0.0055, 0.0042], 0.55, 0.0, 1.0, 0.0);
}
export const CAB_RECIPES: CabRecipes = new CabRecipes();

// ---------------------------------------------------------------- three.js curves (r187)

function CAB_normalize(v: number[]): number[] {
    const len = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    const s = 1.0 / (len !== 0.0 ? len : 1.0);
    v[0] = v[0] * s; v[1] = v[1] * s; v[2] = v[2] * s;
    return v;
}
function CAB_cross(a: number[], b: number[]): number[] {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function CAB_dot(a: number[], b: number[]): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function CAB_dist(a: number[], b: number[]): number {
    const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}
function CAB_clamp(v: number, lo: number, hi: number): number {
    return CAB_max(lo, CAB_min(hi, v));
}
// v.applyMatrix4(new Matrix4().makeRotationAxis(axis, angle))
function CAB_rotateAxis(v: number[], axis: number[], angle: number): void {
    const c = Math.cos(angle), s = Math.sin(angle), t = 1.0 - c;
    const x = axis[0], y = axis[1], z = axis[2];
    const tx = t * x, ty = t * y;
    const e0 = tx * x + c, e4 = tx * y - s * z, e8 = tx * z + s * y;
    const e1 = tx * y + s * z, e5 = ty * y + c, e9 = ty * z - s * x;
    const e2 = tx * z - s * y, e6 = ty * z + s * x, e10 = t * z * z + c;
    const vx = v[0], vy = v[1], vz = v[2];
    const w = 1.0 / (0.0 * vx + 0.0 * vy + 0.0 * vz + 1.0);
    v[0] = (e0 * vx + e4 * vy + e8 * vz + 0.0) * w;
    v[1] = (e1 * vx + e5 * vy + e9 * vz + 0.0) * w;
    v[2] = (e2 * vx + e6 * vy + e10 * vz + 0.0) * w;
}

const CAB_K_SPLINE: int = 0;   // CatmullRomCurve3, curveType 'catmullrom', open
const CAB_K_LINE: int = 1;     // LineCurve3
const CAB_K_QUAD: int = 2;     // QuadraticBezierCurve3
const CAB_K_PATH: int = 3;     // CurvePath

class CAB_Curve {
    kind: int = 0;
    pts: number[][] = [];
    kids: CAB_Curve[] = [];
    tension: number = 0.5;
    arc: number[] = [];
    sums: number[] = [];

    getPoint(t: number): number[] {
        const P = this.pts;
        if (this.kind === CAB_K_LINE) {
            if (t === 1.0) return [P[1][0], P[1][1], P[1][2]];
            return [(P[1][0] - P[0][0]) * t + P[0][0], (P[1][1] - P[0][1]) * t + P[0][1], (P[1][2] - P[0][2]) * t + P[0][2]];
        }
        if (this.kind === CAB_K_QUAD) {
            const k = 1.0 - t;
            const out: number[] = [0.0, 0.0, 0.0];
            for (let c = 0; c < 3; c++) out[c] = k * k * P[0][c] + 2.0 * (1.0 - t) * t * P[1][c] + t * t * P[2][c];
            return out;
        }
        if (this.kind === CAB_K_PATH) {
            const d = t * this.getLength();
            const lens = this.curveLengths();
            for (let i = 0; i < lens.length; i++) {
                if (lens[i] >= d) {
                    const diff = lens[i] - d;
                    const kid = this.kids[i];
                    const segLen = kid.getLength();
                    const u = segLen === 0.0 ? 0.0 : 1.0 - diff / segLen;
                    return kid.getPointAt(u);
                }
            }
            const last = this.kids[this.kids.length - 1];
            return last.getPoint(1.0);
        }
        // catmullrom spline, open
        const l: int = P.length;
        const p = (l - 1) * t;
        let ip: int = Math.floor(p);
        const ipf: number = ip;
        let weight = p - ipf;
        if (weight === 0.0 && ip === l - 1) { ip = l - 2; weight = 1.0; }
        let p0: number[] = [0.0, 0.0, 0.0];
        if (ip > 0) p0 = P[(ip - 1) % l];
        else p0 = [(P[0][0] - P[1][0]) + P[0][0], (P[0][1] - P[1][1]) + P[0][1], (P[0][2] - P[1][2]) + P[0][2]];
        const p1 = P[ip % l], p2 = P[(ip + 1) % l];
        let p3: number[] = [0.0, 0.0, 0.0];
        if (ip + 2 < l) p3 = P[(ip + 2) % l];
        else p3 = [(P[l - 1][0] - P[l - 2][0]) + P[l - 1][0], (P[l - 1][1] - P[l - 2][1]) + P[l - 1][1], (P[l - 1][2] - P[l - 2][2]) + P[l - 1][2]];
        const out: number[] = [0.0, 0.0, 0.0];
        const w2 = weight * weight, w3 = w2 * weight;
        for (let c = 0; c < 3; c++) {
            const x0 = p0[c], x1 = p1[c], x2 = p2[c], x3 = p3[c];
            const t0 = this.tension * (x2 - x0), t1 = this.tension * (x3 - x1);
            const c2 = -3.0 * x1 + 3.0 * x2 - 2.0 * t0 - t1;
            const c3 = 2.0 * x1 - 2.0 * x2 + t0 + t1;
            out[c] = x1 + t0 * weight + c2 * w2 + c3 * w3;
        }
        return out;
    }

    curveLengths(): number[] {
        if (this.sums.length === this.kids.length) return this.sums;
        const lens: number[] = [];
        let sum = 0.0;
        for (let i = 0; i < this.kids.length; i++) { sum += this.kids[i].getLength(); lens.push(sum); }
        this.sums = lens;
        return lens;
    }

    getLengths(): number[] {
        if (this.arc.length === 201) return this.arc;
        const cache: number[] = [0.0];
        let last = this.getPoint(0.0);
        let sum = 0.0;
        for (let p = 1; p <= 200; p++) {
            const current = this.getPoint(p / 200.0);
            sum += CAB_dist(current, last);
            cache.push(sum);
            last = current;
        }
        this.arc = cache;
        return cache;
    }

    getLength(): number {
        if (this.kind === CAB_K_PATH) {
            const lens = this.curveLengths();
            return lens[lens.length - 1];
        }
        const lengths = this.getLengths();
        return lengths[lengths.length - 1];
    }

    getUtoTmapping(u: number): number {
        const arcLengths = this.getLengths();
        let i: int = 0;
        const il: int = arcLengths.length;
        const target = u * arcLengths[il - 1];
        let low: int = 0;
        let high: int = il - 1;
        while (low <= high) {
            i = low + (high - low) / 2;
            const comparison = arcLengths[i] - target;
            if (comparison < 0.0) low = i + 1;
            else if (comparison > 0.0) high = i - 1;
            else { high = i; break; }
        }
        i = high;
        const ilf: number = il - 1;
        const fi: number = i;
        if (arcLengths[i] === target) return fi / ilf;
        const before = arcLengths[i];
        const after = arcLengths[i + 1];
        return (fi + (target - before) / (after - before)) / ilf;
    }

    getPointAt(u: number): number[] {
        if (this.kind === CAB_K_LINE) return this.getPoint(u);
        return this.getPoint(this.getUtoTmapping(u));
    }

    getTangent(t: number): number[] {
        if (this.kind === CAB_K_LINE) {
            const P = this.pts;
            return CAB_normalize([P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]]);
        }
        let t1 = t - 0.0001, t2 = t + 0.0001;
        if (t1 < 0.0) t1 = 0.0;
        if (t2 > 1.0) t2 = 1.0;
        const a = this.getPoint(t1), b = this.getPoint(t2);
        return CAB_normalize([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    }

    getTangentAt(u: number): number[] {
        if (this.kind === CAB_K_LINE) return this.getTangent(u);
        return this.getTangent(this.getUtoTmapping(u));
    }
}

function CAB_spline(points: number[][]): CAB_Curve {
    const c = new CAB_Curve();
    c.kind = CAB_K_SPLINE;
    for (let i = 0; i < points.length; i++) c.pts.push([points[i][0], points[i][1], points[i][2]]);
    return c;
}
function CAB_line(a: number[], b: number[]): CAB_Curve {
    const c = new CAB_Curve();
    c.kind = CAB_K_LINE;
    c.pts.push([a[0], a[1], a[2]]); c.pts.push([b[0], b[1], b[2]]);
    return c;
}
function CAB_quad(a: number[], b: number[], d: number[]): CAB_Curve {
    const c = new CAB_Curve();
    c.kind = CAB_K_QUAD;
    c.pts.push([a[0], a[1], a[2]]); c.pts.push([b[0], b[1], b[2]]); c.pts.push([d[0], d[1], d[2]]);
    return c;
}

/** new THREE.TubeGeometry(curve, n, radius, radial, false) as float32 data. */
function CAB_tubeGeometry(curve: CAB_Curve, segments: int, radius: number, radial: int): RawGeometry {
    const g = new RawGeometry();
    // Curve.computeFrenetFrames(segments, false)
    const tangents: number[][] = [], normals: number[][] = [], binormals: number[][] = [];
    for (let i = 0; i <= segments; i++) tangents.push(curve.getTangentAt(i / segments));
    let min: number = Number.MAX_VALUE;
    const tx = Math.abs(tangents[0][0]), ty = Math.abs(tangents[0][1]), tz = Math.abs(tangents[0][2]);
    let normal: number[] = [0.0, 0.0, 0.0];
    if (tx <= min) { min = tx; normal = [1.0, 0.0, 0.0]; }
    if (ty <= min) { min = ty; normal = [0.0, 1.0, 0.0]; }
    if (tz <= min) normal = [0.0, 0.0, 1.0];
    let vec = CAB_normalize(CAB_cross(tangents[0], normal));
    normals.push(CAB_cross(tangents[0], vec));
    binormals.push(CAB_cross(tangents[0], normals[0]));
    for (let i = 1; i <= segments; i++) {
        const prev = normals[i - 1];
        const ni: number[] = [prev[0], prev[1], prev[2]];
        vec = CAB_cross(tangents[i - 1], tangents[i]);
        const vlen = Math.sqrt(vec[0] * vec[0] + vec[1] * vec[1] + vec[2] * vec[2]);
        if (vlen > Number.EPSILON) {
            CAB_normalize(vec);
            const theta = Math.acos(CAB_clamp(CAB_dot(tangents[i - 1], tangents[i]), -1.0, 1.0));
            CAB_rotateAxis(ni, vec, theta);
        }
        normals.push(ni);
        binormals.push(CAB_cross(tangents[i], ni));
    }
    for (let i = 0; i <= segments; i++) {
        const P = curve.getPointAt(i / segments);
        const N = normals[i], B = binormals[i];
        for (let j = 0; j <= radial; j++) {
            const v = j / radial * Math.PI * 2.0;
            const sin = Math.sin(v);
            const cos = -Math.cos(v);
            const nn = CAB_normalize([cos * N[0] + sin * B[0], cos * N[1] + sin * B[1], cos * N[2] + sin * B[2]]);
            g.n.push(Math.fround(nn[0])); g.n.push(Math.fround(nn[1])); g.n.push(Math.fround(nn[2]));
            g.p.push(Math.fround(P[0] + radius * nn[0])); g.p.push(Math.fround(P[1] + radius * nn[1])); g.p.push(Math.fround(P[2] + radius * nn[2]));
        }
    }
    for (let i = 0; i <= segments; i++) {
        for (let j = 0; j <= radial; j++) { g.t.push(Math.fround(i / segments)); g.t.push(Math.fround(j / radial)); }
    }
    for (let j = 1; j <= segments; j++) {
        for (let i = 1; i <= radial; i++) {
            const a = (radial + 1) * (j - 1) + (i - 1);
            const b = (radial + 1) * j + (i - 1);
            const c = (radial + 1) * j + i;
            const d = (radial + 1) * (j - 1) + i;
            g.i.push(a); g.i.push(b); g.i.push(d);
            g.i.push(b); g.i.push(c); g.i.push(d);
        }
    }
    return g;
}

// ---------------------------------------------------------------- small builders

/** A run of straight pipe with properly bent elbows. */
function CAB_pipeRun(points: number[][], r: number, bend: number, radial: int): Part {
    const v = points;
    const path = new CAB_Curve();
    path.kind = CAB_K_PATH;
    let from: number[] = v[0];
    for (let i = 1; i < v.length - 1; i++) {
        const a = v[i - 1], b = v[i], c = v[i + 1];
        const d0 = CAB_dist(b, a), d1 = CAB_dist(c, b);
        const cut = CAB_min(bend, CAB_min(d0 * 0.45, d1 * 0.45));
        const al0 = cut / d0, al1 = cut / d1;
        const p0: number[] = [b[0] + (a[0] - b[0]) * al0, b[1] + (a[1] - b[1]) * al0, b[2] + (a[2] - b[2]) * al0];
        const p1: number[] = [b[0] + (c[0] - b[0]) * al1, b[1] + (c[1] - b[1]) * al1, b[2] + (c[2] - b[2]) * al1];
        path.kids.push(CAB_line(from, p0));
        path.kids.push(CAB_quad(p0, b, p1));
        from = p1;
    }
    path.kids.push(CAB_line(from, v[v.length - 1]));
    const n: int = CAB_max(8.0, Math.ceil(path.getLength() / 0.022));
    return fromRaw(CAB_tubeGeometry(path, n, r, radial));
}

/**
 * A smooth tapered body part swept along a spline through `points`, with rounded ends. `radii` has one
 * radius per point. The cross-section is `wide` across `right` and `deep` the other way.
 * (cab.js limb(points, radii, { seg, wide, deep, right, steps }); defaults 12, 1, 1, [1, 0, 0], 6.)
 */
export function cabLimb(points: number[][], radii: number[], seg: int, wide: number, deep: number, right: number[], steps: int): Part {
    const part = new Part();
    const curve = CAB_spline(points);
    const n: int = (points.length - 1) * steps;
    const rings: int[] = [];
    const side = CAB_normalize([right[0], right[1], right[2]]);
    const u: number[] = [0.0, 0.0, 0.0], w: number[] = [0.0, 0.0, 0.0];
    const radiusAt = (t: number): number => {
        const k = t * (radii.length - 1);
        let i: int = Math.floor(k);
        if (i > radii.length - 2) i = radii.length - 2;
        const fi: number = i;
        return radii[i] + (radii[i + 1] - radii[i]) * (k - fi);
    };
    const frame = (tangent: number[]): void => {
        const d = -(side[0] * tangent[0] + side[1] * tangent[1] + side[2] * tangent[2]);
        u[0] = side[0] + tangent[0] * d; u[1] = side[1] + tangent[1] * d; u[2] = side[2] + tangent[2] * d;
        CAB_normalize(u);
        const c = CAB_normalize(CAB_cross(tangent, u));
        w[0] = c[0]; w[1] = c[1]; w[2] = c[2];
    };
    const ring = (centre: number[], r: number): void => {
        const start = part.count();
        for (let j = 0; j <= seg; j++) {
            const a = (j / seg) * Math.PI * 2.0;
            const c = Math.cos(a) * wide * r, s = Math.sin(a) * deep * r;
            part.vert(centre[0] + u[0] * c + w[0] * s, centre[1] + u[1] * c + w[1] * s, centre[2] + u[2] * c + w[2] * s, 0.0, 1.0, 0.0, 0.0, 0.0);
        }
        rings.push(start);
    };
    // rounded cap, rings, rounded cap
    const cap = (t: number, dir: number, k0: int, kstep: int): void => {
        const p = curve.getPointAt(t), tangent = curve.getTangentAt(t);
        frame(tangent);
        const r = radiusAt(t);
        for (let q = 0; q < 3; q++) {
            const k = k0 + kstep * q;
            const a = (k / 3.0) * (Math.PI / 2.0);
            const sc = dir * Math.sin(a) * r * 0.75;
            ring([p[0] + tangent[0] * sc, p[1] + tangent[1] * sc, p[2] + tangent[2] * sc], CAB_max(0.002, Math.cos(a) * r));
        }
    };
    cap(0.0, -1.0, 3, -1);
    for (let i = 0; i <= n; i++) {
        const t = i / n;
        const p = curve.getPointAt(t);
        frame(curve.getTangentAt(t));
        ring(p, radiusAt(t));
    }
    cap(1.0, 1.0, 1, 1);
    for (let k = 0; k < rings.length - 1; k++) {
        const lo = rings[k], hi = rings[k + 1];
        for (let j = 0; j < seg; j++) part.quad(lo + j, lo + j + 1, hi + j + 1, hi + j);
    }
    part.computeNormals();
    // the sweep may come out inside out depending on which way it runs: face away from the spine
    const mid = curve.getPointAt(0.5);
    const half: int = Math.floor(n / 2);
    const first = rings[3 + half];
    const nx = part.n[first * 3], ny = part.n[first * 3 + 1], nz = part.n[first * 3 + 2];
    const out = (part.p[first * 3] - mid[0]) * nx + (part.p[first * 3 + 1] - mid[1]) * ny + (part.p[first * 3 + 2] - mid[2]) * nz;
    if (out < 0.0) part.flip();
    return part;
}

/** limb with the default options. */
function CAB_limb(points: number[][], radii: number[], right: number[]): Part {
    return cabLimb(points, radii, 12, 1.0, 1.0, right, 6);
}

function CAB_ellipsoid(rx: number, ry: number, rz: number, w: int, h: int): Part {
    return sphere(1.0, w, h).scale(rx, ry, rz);
}

// ---------------------------------------------------------------- the backhead surface

let CAB_OUTLINE: number[][] = [];

function CAB_outline(): number[][] {
    if (CAB_OUTLINE.length > 0) return CAB_OUTLINE;
    const pts: number[][] = [[0.775, 1.556]];
    for (let k = 0; k < belpaireSection.length; k++) {
        const x = belpaireSection[k][0] * 0.985, y = 1.55 + (belpaireSection[k][1] - 1.7) * 0.99;
        if (y > 1.6) pts.push([x, y]);
    }
    pts.push([-0.775, 1.556]);
    for (let k = 1; k < 12; k++) pts.push([-0.775 + (1.55 * k) / 12.0, 1.556]);
    CAB_OUTLINE = pts;
    return pts;
}

function CAB_edgeDistance(x: number, y: number): number {
    const O = CAB_outline();
    let best = 9.0;
    for (let i = 0; i < O.length; i++) {
        const ax = O[i][0], ay = O[i][1];
        const bx = O[(i + 1) % O.length][0], by = O[(i + 1) % O.length][1];
        const dx = bx - ax, dy = by - ay;
        let den = dx * dx + dy * dy;
        if (den === 0.0) den = 1.0;
        const t = CAB_max(0.0, CAB_min(1.0, ((x - ax) * dx + (y - ay) * dy) / den));
        best = CAB_min(best, CAB_hypot2(x - ax - dx * t, y - ay - dy * t));
    }
    return best;
}

/** Depth of the backhead at (x, y): a rounded flange rolling off the front wall, then a shallow dome. */
export function cabBackheadZ(x: number, y: number): number {
    const R = 0.12;
    const k = CAB_min(1.0, CAB_edgeDistance(x, y) / R);
    const flange = 0.125 * Math.sqrt(CAB_max(0.0, 1.0 - (1.0 - k) * (1.0 - k)));
    const qx = x / 0.95, qy = (y - 2.3) / 1.3;
    const dome = 0.055 * CAB_max(0.0, 1.0 - qx * qx - qy * qy);
    return CAB_FRONT_Z - flange - dome;
}

function CAB_backheadShell(): Part {
    const O = CAB_outline();
    const part = new Part();
    const cx = 0.0, cy = 2.35;
    const rings: number[] = [1.0, 0.993, 0.98, 0.962, 0.94, 0.915, 0.885, 0.85, 0.8, 0.73, 0.64, 0.54, 0.43, 0.32, 0.21, 0.1];
    const n: int = O.length;
    for (let q = 0; q < rings.length; q++) {
        const s = rings[q];
        for (let j = 0; j < n; j++) {
            const x = cx + (O[j][0] - cx) * s, y = cy + (O[j][1] - cy) * s;
            part.vert(x, y, cabBackheadZ(x, y), 0.0, 1.0, 0.0, 0.0, 0.0);
        }
    }
    const centre = part.vert(cx, cy, cabBackheadZ(cx, cy), 0.0, 1.0, 0.0, 0.0, 0.0);
    for (let k = 0; k < rings.length - 1; k++) {
        for (let j = 0; j < n; j++) {
            const a = k * n + j, b = k * n + ((j + 1) % n);
            part.quad(a, b, b + n, a + n);
        }
    }
    const last: int = (rings.length - 1) * n;
    for (let j = 0; j < n; j++) part.tri(last + j, last + ((j + 1) % n), centre);
    part.computeNormals();
    return orient(part, (x: number, y: number, z: number): number[] => [0.0, 0.0, -1.0]);
}

// ---------------------------------------------------------------- fittings

/** A bolted flange where something passes into the backhead. */
function CAB_flange(B: Bucket, x: number, y: number, r: number, proud: number, recipe: Style): void {
    const M = CAB_RECIPES;
    const z = cabBackheadZ(x, y);
    B.add(cyl(r, proud + 0.02, 14, AX_Z).at(x, y, z - proud / 2.0 + 0.01), recipe);
    B.add(cyl(r * 0.52, proud * 1.4, 10, AX_Z).at(x, y, z - proud * 0.9), M.iron);
    for (let k = 0; k < 4; k++) {
        const a = (k / 4.0) * Math.PI * 2.0 + Math.PI / 4.0;
        B.add(cyl(r * 0.14, 0.012, 6, AX_Z).at(x + Math.cos(a) * r * 0.74, y + Math.sin(a) * r * 0.74, z - proud - 0.004), M.iron);
    }
}

class CAB_Parts {
    parts: Part[] = [];
    styles: Style[] = [];
    push(p: Part, s: Style): void { this.parts.push(p); this.styles.push(s); }
}

/** A real handwheel: dished spokes, a rim, a hub and a square nut. Built facing -z, centred at its hub. */
function CAB_handwheel(R: number, spokes: int, thick: number, turn: number, rim: Style): CAB_Parts {
    const M = CAB_RECIPES;
    const out = new CAB_Parts();
    const tub: int = CAB_max(28.0, Math.round(R * 420.0));
    out.push(torus(R, thick, 8, tub, CAB_TAU), rim);
    for (let k = 0; k < spokes; k++) {
        const a = turn + (k / spokes) * Math.PI * 2.0;
        out.push(rodBetween2([0.0, 0.0, 0.02], [Math.cos(a) * (R - thick * 0.4), Math.sin(a) * (R - thick * 0.4), 0.0], thick * 0.62, 6, thick * 0.55), M.iron);
    }
    out.push(cyl(R * 0.2, 0.026, 12, AX_Z).at(0.0, 0.0, 0.016), M.iron);
    out.push(cyl(R * 0.1, 0.022, 6, AX_Z).at(0.0, 0.0, -0.006), M.worn);
    return out;
}

/** A valve on the backhead: flange, body with its gland nut, spindle and handwheel facing the crew. */
function CAB_valve(B: Bucket, x: number, y: number, R: number, spokes: int, turn: number, reach: number): number {
    const M = CAB_RECIPES;
    const z = cabBackheadZ(x, y);
    CAB_flange(B, x, y, R * 0.52 + 0.012, 0.014, M.flange);
    B.add(sphere(R * 0.36 + 0.012, 12, 10).at(x, y, z - reach * 0.38), M.brass);
    B.add(cyl(R * 0.2 + 0.006, reach * 0.3, 6, AX_Z).at(x, y, z - reach * 0.62), M.brass);
    B.add(cyl(R * 0.09 + 0.003, reach * 0.5, 8, AX_Z).at(x, y, z - reach * 0.78), M.worn);
    const hw = CAB_handwheel(R, spokes, CAB_max(0.0065, R * 0.12), turn, M.rim);
    for (let q = 0; q < hw.parts.length; q++) B.add(hw.parts[q].at(x, y, z - reach - 0.012), hw.styles[q]);
    return z - reach;
}

/** A small round gauge on a short stalk: iron case, thin dull bezel, a dim dial from the atlas. */
function CAB_gauge(B: Bucket, rect: number[], x: number, y: number, r: number, stand: number): number {
    const M = CAB_RECIPES;
    const z = cabBackheadZ(x, y) - stand;
    B.add(rodBetween([x, y - r * 0.5, cabBackheadZ(x, y - r * 0.5)], [x, y - r * 0.5, z + 0.02], 0.012, 8), M.brass);
    B.add(cyl(r + 0.009, 0.034, 24, AX_Z).at(x, y, z + 0.006), M.castIron);
    B.add(torus(r + 0.001, 0.0065, 8, 32, CAB_TAU).at(x, y, z - 0.013), M.brass);
    const u0 = rect[0], v0 = rect[1], u1 = rect[2], v1 = rect[3];
    const cu = (u0 + u1) / 2.0, cv = (v0 + v1) / 2.0, hu = ((u1 - u0) / 2.0) * 0.82, hv = ((v1 - v0) / 2.0) * 0.82;
    const face = polygon(ellipsePts(0.0, 0.0, r - 0.003, r - 0.003, 28), [], (a: number, b: number): number[] => [x - a, y + b, z - 0.0125], [0.0, 0.0, -1.0]);
    B.add(face, M.dial.withFn(CH_UV, (px: number, py: number, pz: number, nx: number, ny: number, nz: number, ta: number, tb: number): number[] =>
        [cu + ((x - px) / r) * hu, cv + ((py - y) / r) * hv]));
    return z;
}

// ---------------------------------------------------------------- the crew

/** Joint positions of a man; `look` is the way the head faces (a flat unit vector). */
export class CabPose {
    right: number[] = [1.0, 0.0, 0.0];
    look: number[] = [0.0, 0.0, 1.0];
    toes: number[][] = [];
    hips: number[][] = [];
    knees: number[][] = [];
    ankles: number[][] = [];
    waist: number[] = [];
    chest: number[] = [];
    upper: number[] = [];
    neck: number[] = [];
    head: number[] = [];
    shoulders: number[][] = [];
    elbows: number[][] = [];
    hands: number[][] = [];
}

export class CabDress {
    body: Style = new Style();
    legs: Style = new Style();
    sleeves: Style = new Style();
    collar: Style = new Style();
    cap: Style = new Style();
}

/**
 * A man in working clothes, from joint positions. Legs go into `B`; everything above the hips goes into
 * `U`, so that a man can bend while his boots stay planted.
 */
function CAB_man(B: Bucket, pose: CabPose, dress: CabDress, U: Bucket): void {
    const M = CAB_RECIPES;
    const right = pose.right, look = pose.look;
    const FY = CAB_FLOOR_Y;
    for (let s = 0; s < 2; s++) {
        const hip = pose.hips[s], knee = pose.knees[s], ankle = pose.ankles[s];
        const mid: number[] = [(hip[0] + knee[0]) / 2.0, (hip[1] + knee[1]) / 2.0, (hip[2] + knee[2]) / 2.0];
        B.add(CAB_limb([hip, mid, knee], [0.092, 0.08, 0.064], right), dress.legs);
        const calf: number[] = [knee[0] * 0.65 + ankle[0] * 0.35, knee[1] * 0.65 + ankle[1] * 0.35, knee[2] * 0.65 + ankle[2] * 0.35];
        B.add(CAB_limb([knee, calf, ankle], [0.067, 0.07, 0.052], right), dress.legs);
        // boot: ankle, then the foot running forward along the floor
        const dir = pose.toes.length > 0 ? pose.toes[s] : look;
        B.add(CAB_limb([[ankle[0], ankle[1] + 0.03, ankle[2]], [ankle[0], FY + 0.052, ankle[2] + 0.01]], [0.056, 0.058], right), M.boot);
        B.add(cabLimb([[ankle[0] - dir[0] * 0.035, FY + 0.048, ankle[2] - dir[2] * 0.035], [ankle[0] + dir[0] * 0.15, FY + 0.042, ankle[2] + dir[2] * 0.15]], [0.055, 0.047], 12, 1.0, 0.8, right, 6), M.boot);
    }
    const h0 = pose.hips[0], h1 = pose.hips[1];
    const hipMid: number[] = [(h0[0] + h1[0]) / 2.0, (h0[1] + h1[1]) / 2.0, (h0[2] + h1[2]) / 2.0];
    // pelvis and the seat of the overalls
    B.add(cabLimb([h0, h1], [0.108, 0.108], 12, 1.0, 0.95, [0.0, 1.0, 0.0], 6), dress.legs);
    // torso: waist, ribcage, shoulders, one smooth form flattened front to back
    U.add(cabLimb([hipMid, pose.waist, pose.chest, pose.upper], [0.15, 0.138, 0.176, 0.13], 18, 1.1, 0.74, right, 6), dress.body);
    // bib and braces read as a second layer on the chest
    U.add(cabLimb([pose.shoulders[0], pose.upper, pose.shoulders[1]], [0.074, 0.098, 0.074], 12, 1.0, 0.86, [0.0, 1.0, 0.0], 6), dress.body);
    for (let s = 0; s < 2; s++) {
        const sh = pose.shoulders[s], el = pose.elbows[s], hand = pose.hands[s];
        const mid: number[] = [(sh[0] + el[0]) / 2.0, (sh[1] + el[1]) / 2.0, (sh[2] + el[2]) / 2.0];
        U.add(CAB_limb([sh, mid, el], [0.07, 0.056, 0.047], right), dress.body);
        const fore: number[] = [el[0] * 0.6 + hand[0] * 0.4, el[1] * 0.6 + hand[1] * 0.4, el[2] * 0.6 + hand[2] * 0.4];
        const wrist: number[] = [el[0] * 0.12 + hand[0] * 0.88, el[1] * 0.12 + hand[1] * 0.88, el[2] * 0.12 + hand[2] * 0.88];
        U.add(CAB_limb([el, fore, wrist], [0.047, 0.045, 0.029], right), dress.sleeves);
        U.add(cabLimb([wrist, hand], [0.033, 0.039], 12, 1.1, 0.74, right, 6), M.skin);
    }
    // neck, collar, head and cap
    const h = pose.head;
    U.add(CAB_limb([pose.upper, pose.neck, [h[0], h[1] - 0.05, h[2]]], [0.072, 0.052, 0.05], right), M.skin);
    U.add(torus(0.062, 0.021, 8, 20, CAB_TAU).rx(Math.PI / 2.0).at(pose.neck[0], pose.neck[1] - 0.012, pose.neck[2]), dress.collar);
    const yaw = Math.atan2(look[0], look[2]);
    const place = (part: Part, dx: number, dy: number, dz: number): Part => part.at(dx, dy, dz).ry(yaw).at(h[0], h[1], h[2]);
    U.add(place(CAB_ellipsoid(0.087, 0.112, 0.1, 20, 16), 0.0, 0.0, 0.0), M.skin);
    U.add(place(CAB_ellipsoid(0.095, 0.085, 0.092, 16, 12), 0.0, 0.012, -0.02), M.hair);
    U.add(place(CAB_ellipsoid(0.018, 0.026, 0.026, 10, 8), 0.0, -0.008, 0.098), M.skin);      // nose
    for (let e = 0; e < 2; e++) {
        const s = e === 0 ? 1.0 : -1.0;
        U.add(place(CAB_ellipsoid(0.012, 0.028, 0.02, 8, 8), s * 0.088, -0.005, -0.008), M.skin);
    }
    // flat cap with a short stiff peak
    U.add(place(lathe([[0.0, -0.008], [0.096, -0.006], [0.112, 0.012], [0.108, 0.034], [0.084, 0.056], [0.044, 0.066], [0.0, 0.068]], 24, 0.9).rx(0.14), 0.0, 0.058, 0.006), dress.cap);
    U.add(place(CAB_ellipsoid(0.066, 0.01, 0.056, 16, 6).rx(0.22), 0.0, 0.052, 0.106), dress.cap);
}

function CAB_driverPose(): CabPose {
    const p = new CabPose();
    p.look = [-0.34, 0.0, 0.94];
    p.toes = [[-0.12, 0.0, 0.99], [-0.42, 0.0, 0.9]];
    p.hips = [[-0.65, 2.43, -5.27], [-0.83, 2.43, -5.3]];
    p.knees = [[-0.62, 2.02, -5.19], [-0.88, 2.01, -5.27]];
    p.ankles = [[-0.62, 1.66, -5.25], [-0.9, 1.66, -5.36]];
    p.waist = [-0.74, 2.6, -5.28];
    p.chest = [-0.75, 2.8, -5.23];
    p.upper = [-0.76, 2.93, -5.21];
    p.neck = [-0.77, 3.02, -5.19];
    p.head = [-0.79, 3.145, -5.15];
    p.shoulders = [[-0.57, 2.935, -5.22], [-0.95, 2.935, -5.19]];
    // inner hand up on the regulator, outer one resting on the cab side sill
    p.elbows = [[-0.47, 2.68, -5.08], [-1.09, 2.67, -5.3]];
    p.hands = [[-0.44, 2.8, -4.78], [-1.2, 2.53, -5.12]];
    return p;
}

/** The fireman, mid stroke: weight over the leading foot, shovel low toward the firehole. */
function CAB_firemanPose(): CabPose {
    const p = new CabPose();
    p.look = [-0.3, 0.0, 0.95];
    p.toes = [[-0.28, 0.0, 0.96], [0.2, 0.0, 0.98]];
    p.hips = [[0.33, 2.3, -5.72], [0.54, 2.31, -5.79]];
    p.knees = [[0.27, 1.98, -5.5], [0.62, 1.96, -5.82]];
    p.ankles = [[0.26, 1.66, -5.52], [0.62, 1.66, -5.99]];
    p.waist = [0.42, 2.45, -5.66];
    p.chest = [0.38, 2.62, -5.52];
    p.upper = [0.35, 2.72, -5.43];
    p.neck = [0.33, 2.8, -5.38];
    p.head = [0.31, 2.9, -5.31];
    p.shoulders = [[0.18, 2.7, -5.44], [0.53, 2.76, -5.48]];
    p.elbows = [[0.07, 2.4, -5.32], [0.64, 2.46, -5.52]];
    p.hands = [[0.13, 2.19, -5.13], [0.43, 2.39, -5.39]];
    return p;
}

// ---------------------------------------------------------------- the cab

export class CabMeshes {
    /** Everything that stays put: cab interior, backhead fittings, the driver, the fireman's legs. */
    body: Bucket = cabBucket();
    /** The fireman's upper body and his shovel; they swing about CAB_FIREMAN_PIVOT. */
    fireman: Bucket = cabBucket();
}

function CAB_scoop(u: number, v: number): number[] {
    const q = 2.0 * u - 1.0;
    const w = q * (0.085 + 0.022 * v);
    const lip = Math.pow(Math.abs(q), 3.0) * 0.03 * (1.0 - v * 0.5) + (v < 0.12 ? 0.03 * (1.0 - v / 0.12) : 0.0);
    return [0.075 - v * 0.062 + w * 0.97, 2.095 - v * 0.095 + lip, -4.975 + v * 0.215 - w * 0.24];
}

/** One pipe run of the backhead pipework, with its unions and saddle clips. */
function CAB_pipe(B: Bucket, pts: number[][], r: number, recipe: Style): void {
    const M = CAB_RECIPES;
    B.add(CAB_pipeRun(pts, r, 0.06, 8), recipe);
    // unions part way along the larger runs
    if (r > 0.015) {
        for (let i = 1; i <= 2; i++) {
            if (i + 1 >= pts.length) break;
            const a = pts[i], b = pts[i + 1];
            const m: number[] = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0, (a[2] + b[2]) / 2.0];
            const d = CAB_normalize([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
            B.add(rodBetween([m[0] - d[0] * 0.018, m[1] - d[1] * 0.018, m[2] - d[2] * 0.018], [m[0] + d[0] * 0.018, m[1] + d[1] * 0.018, m[2] + d[2] * 0.018], r * 1.34, 6), M.flange);
            // and a saddle clip screwed to the plate
            const cy = m[1] + d[1] * 0.1, cx = m[0] + d[0] * 0.1, cz = m[2] + d[2] * 0.1;
            if (cz < cabBackheadZ(cx, cy) - 0.02) B.add(rodBetween([cx, cy, cz], [cx, cy, cabBackheadZ(cx, cy)], 0.008, 6), M.iron);
            B.add(torus(r + 0.004, 0.005, 5, 14, CAB_TAU).rx(Math.PI / 2.0).at(cx, cy, cz), M.iron);
        }
    }
}

function CAB_off(x: number, y: number, d: number): number[] { return [x, y, cabBackheadZ(x, y) - d]; }
function CAB_into(x: number, y: number): number[] { return [x, y, cabBackheadZ(x, y) + 0.01]; }

export function buildCab(): CabMeshes {
    const M = CAB_RECIPES;
    const FY = CAB_FLOOR_Y;
    const out = new CabMeshes();
    const B = out.body;
    const rand: TND_Rng = TND_mulberry32(5107);
    const O = CAB_outline();

    // ---------------------------------------------------------------- floor: boards of uneven width under coal dust
    B.add(slabS(-1.31, 1.31, 1.5, FY - 0.008, -6.5, -4.34), M.gap);
    {
        let x = -1.29;
        while (x < 1.28) {
            const w = CAB_min(1.29 - x, 0.13 + rand.next() * 0.07);
            const tone = 0.62 + rand.next() * 0.6;
            let z = -6.49;
            while (z < -4.5) {
                const len = CAB_min(-4.47 - z, 0.7 + rand.next() * 1.3);
                const c = M.wood.color();
                const y1 = FY - rand.next() * 0.0016;
                const st = new Style();
                st.vals[CH_COLOR] = [c[0] * tone, c[1] * tone, c[2] * tone];
                st.vals[CH_SURF] = M.wood.surf();
                B.add(slab(x + 0.004, x + w - 0.002, FY - 0.02, y1, z, z + len - 0.004, 0.003, 1), st);
                z += len;
            }
            x += w;
        }
    }
    // the steel shovelling lip under the firehole, polished only where the shovel strikes it
    B.add(slab(-0.31, 0.31, FY - 0.004, FY + 0.006, -4.86, -4.5, 0.002, 1), M.iron);
    B.add(slab(-0.17, 0.17, FY, FY + 0.009, -4.9, -4.84, 0.003, 1), M.castIron);
    // coal dust, slack and the odd lump underfoot, thickest where it spills in from the tender
    for (let i = 0; i < 210; i++) {
        const back = rand.next() < 0.68;
        let x = 0.0, z = 0.0;
        if (back) {
            const r0 = rand.next();
            const r1 = rand.next();
            x = (r0 * 2.0 - 1.0) * 0.92 * (0.4 + 0.6 * r1);
        } else {
            x = (rand.next() * 2.0 - 1.0) * 0.55;
        }
        if (back) z = -6.46 + Math.pow(rand.next(), 2.2) * 1.1;
        else z = -4.62 - rand.next() * 0.6;
        const size = 0.008 + Math.pow(rand.next(), 3.0) * 0.045;
        B.add(coalLump(rand, size, 0.62).at(x, FY + size * 0.28, z), M.coal);
    }

    // ---------------------------------------------------------------- side walls inside
    const side: number[][] = [[-6.45, 1.6], [-4.34, 1.6]];
    for (let k = 0; k < CAB_CUT.length; k++) side.push(CAB_CUT[k]);
    for (let e = 0; e < 2; e++) {
        const s = e === 0 ? 1.0 : -1.0;
        B.add(polygon(side, [], (z: number, y: number): number[] => [s * 1.292, y, z], [-s, 0.0, 0.0]), M.wall);
        // the stiffening flat that runs round the inside of the cut-out, and its rivets
        const rib: number[][] = [];
        for (let k = 0; k < CAB_CUT.length; k++) {
            const z = CAB_CUT[k][0], y = CAB_CUT[k][1];
            rib.push([s * 1.272, y - 0.032, z + (y > 3.3 ? 0.0 : 0.016)]);
        }
        B.add(tubeFull(rib, 0.016, 6, 60, false), M.rib);
        B.add(slab(s * 1.262, s * 1.292, 2.16, 2.2, -6.43, -4.36, 0.004, 1), M.rib);
        for (let z = -6.3; z < -4.4; z += 0.16) B.add(sphere(0.011, 6, 4).at(s * 1.279, 1.72, z), M.iron);
        // a grab rail inside the doorway
        B.add(rodBetween([s * 1.25, 1.62, -6.38], [s * 1.25, 2.4, -6.38], 0.016, 8), M.worn);
        const gy: number[] = [1.66, 2.36];
        for (let q = 0; q < 2; q++) B.add(rodBetween([s * 1.25, gy[q], -6.38], [s * 1.292, gy[q], -6.38], 0.012, 6), M.iron);
        // the front wall beside the firebox, and the frames of its two round lookout windows
        B.add(torus(0.162, 0.014, 8, 32, CAB_TAU).at(s * 1.08, 3.1, -4.362), M.rib);
        for (let k = 0; k < 8; k++) {
            const a = (k / 8.0) * Math.PI * 2.0;
            B.add(sphere(0.01, 6, 4).at(s * 1.08 + Math.cos(a) * 0.188, 3.1 + Math.sin(a) * 0.188, -4.357), M.rib);
        }
        // the padded arm rest along the sill of the cut-out, worn leather on a wooden capping
        B.add(cabLimb([[s * 1.296, 2.468, -6.42], [s * 1.296, 2.474, -6.14], [s * 1.296, 2.492, -5.86], [s * 1.296, 2.525, -5.66]], [0.036, 0.043, 0.04, 0.024], 12, 0.9, 1.0, [1.0, 0.0, 0.0], 6), M.boot);
        // tip-up seat on its bracket
        B.add(slab(s * 1.04, s * 1.27, 2.14, 2.185, -6.12, -5.86, 0.016, 1), M.wood);
        B.add(rodBetween([s * 1.09, 2.14, -5.99], [s * 1.29, 1.9, -5.99], 0.014, 6), M.iron);
    }
    {
        const front: number[][] = [[-1.292, 1.6], [1.292, 1.6]];
        for (let i = 0; i <= 24; i++) { const x = 1.292 - (2.584 * i) / 24.0; front.push([x, cabRoofY(x) - 0.012]); }
        const spectacles: number[][][] = [ellipsePts(1.08, 3.1, 0.155, 0.155, 28), ellipsePts(-1.08, 3.1, 0.155, 0.155, 28)];
        B.add(polygon(front, spectacles, (x: number, y: number): number[] => [x, y, -4.346], [0.0, 0.0, -1.0]), M.wall);
        for (let e = 0; e < 2; e++) {
            const s = e === 0 ? 1.0 : -1.0;
            B.add(polygon(ellipsePts(s * 1.08, 3.1, 0.156, 0.156, 28), [], (x: number, y: number): number[] => [x, y, -4.332], [0.0, 0.0, -1.0]), M.glass);
        }
    }

    // ---------------------------------------------------------------- roof underside: soot, and two hoops
    B.add(surface((u: number, v: number): number[] => {
        const x = -1.385 + 2.77 * u;
        const z = -6.075 + 1.83 * v;
        const q = x / 1.39;
        return [x, 3.444 + 0.29 * CAB_max(0.0, 1.0 - q * q), z];
    }, 28, 8, (x: number, y: number, z: number): number[] => [0.0, -1.0, 0.0]), M.soot);
    const hoops: number[] = [-4.66, -5.38, -5.98];
    for (let h = 0; h < 3; h++) {
        const z = hoops[h];
        const pts: number[][] = [];
        for (let i = 0; i <= 20; i++) { const x = -1.27 + (2.54 * i) / 20.0; const q = x / 1.39; pts.push([x, 3.414 + 0.29 * CAB_max(0.0, 1.0 - q * q), z]); }
        B.add(tubeFull(pts, 0.019, 6, 40, false), M.rib);
    }
    const purlins: number[] = [-0.62, 0.0, 0.62];
    for (let h = 0; h < 3; h++) {
        const x = purlins[h];
        const q = x / 1.39;
        const y = 3.429 + 0.29 * (1.0 - q * q);
        B.add(rodBetween([x, y, -6.03], [x, y, -4.37], 0.009, 5), M.rib);
    }

    // ---------------------------------------------------------------- the backhead
    B.add(CAB_backheadShell(), M.plate);
    // rivets round the flange
    {
        let acc = 0.0;
        for (let i = 0; i < O.length; i++) {
            const ax = O[i][0], ay = O[i][1];
            const bx = O[(i + 1) % O.length][0], by = O[(i + 1) % O.length][1];
            const len = CAB_hypot2(bx - ax, by - ay);
            while (acc < len) {
                const x0 = ax + ((bx - ax) * acc) / len, y0 = ay + ((by - ay) * acc) / len;
                const dx = -x0, dy = 2.35 - y0;
                let l = CAB_hypot2(dx, dy);
                if (l === 0.0) l = 1.0;
                const x = x0 + (dx / l) * 0.135, y = y0 + (dy / l) * 0.135;
                if (y > 1.62) B.add(sphere(0.0125, 6, 4).at(x, y, cabBackheadZ(x, y)), M.flange);
                acc += 0.082;
            }
            acc -= len;
        }
    }
    // stay heads in rows across the shoulders of the firebox
    for (let row = 0; row < 3; row++) {
        for (let k = -5; k <= 5; k++) {
            const x = k * 0.112 + (row % 2) * 0.056, y = 3.16 - row * 0.1;
            if (CAB_edgeDistance(x, y) > 0.17 && (Math.abs(x) > 0.38 || row === 0)) B.add(sphere(0.014, 7, 5).at(x, y, cabBackheadZ(x, y)), M.castIron);
        }
    }
    // washout plugs in the corners, each an oval cover with a bridge bar
    const plugs: number[][] = [[-0.6, 1.76], [0.6, 1.76], [-0.55, 3.04], [0.55, 3.04]];
    for (let q = 0; q < 4; q++) {
        const x = plugs[q][0], y = plugs[q][1];
        const z = cabBackheadZ(x, y);
        B.add(cyl(0.056, 0.03, 18, AX_Z).at(0.0, 0.0, 0.0).scale(1.25, 1.0, 1.0).at(x, y, z - 0.008), M.castIron);
        B.add(slab(x - 0.075, x + 0.075, y - 0.013, y + 0.013, z - 0.038, z - 0.022, 0.006, 1), M.iron);
        B.add(cyl(0.015, 0.02, 6, AX_Z).at(x, y, z - 0.046), M.iron);
    }

    // ---------------------------------------------------------------- the firehole, recessed in a cast ring
    {
        const fx = CAB_FIREHOLE_X, fy = CAB_FIREHOLE_Y, rx = CAB_FIREHOLE_RX, ry = CAB_FIREHOLE_RY;
        const face = cabBackheadZ(fx, fy) - 0.004;
        const oval = (o: number): number[][] => ellipsePts(fx, fy, rx + o, ry + o, 40);
        // the glowing hole itself, set back at the plate
        B.add(polygon(oval(0.004), [], (x: number, y: number): number[] => [x, y, face - 0.002], [0.0, 0.0, -1.0]), M.flame);
        // a heap of burning lumps along the bottom of the opening, for depth
        for (let i = 0; i < 46; i++) {
            const t = rand.next() * 2.0 - 1.0;
            const x = fx + t * rx * 0.82;
            const top = fy - ry * 0.35 - Math.abs(t) * ry * 0.1;
            const tq = t * 0.82;
            const floor = fy - ry * Math.sqrt(1.0 - CAB_min(0.96, tq * tq)) + 0.012;
            const y = floor + rand.next() * CAB_max(0.0, top - floor);
            const size = 0.012 + rand.next() * 0.022;
            const lump = coalLump(rand, size, 0.8);
            B.add(lump.at(x, y, face - 0.012 - rand.next() * 0.022), M.embers);
        }
        // lining of the hole, and the ring that stands proud of it: the fire sits well back inside
        const map = (x: number, y: number, h: number): number[] => [x, y, face - h];
        B.add(moulding(oval, [[0.004, 0.062], [-0.006, 0.0]], map, [0.0, 0.0, -1.0]), M.firebrick);
        B.add(moulding(oval, [[0.082, 0.0], [0.074, 0.044], [0.05, 0.066], [0.018, 0.07], [0.004, 0.062]], map, [0.0, 0.0, -1.0]), M.castIron);
        for (let k = 0; k < 14; k++) {
            const a = (k / 14.0) * Math.PI * 2.0 + 0.2;
            B.add(sphere(0.012, 6, 4).at(fx + Math.cos(a) * (rx + 0.052), fy + Math.sin(a) * (ry + 0.052), face - 0.064), M.iron);
        }
        // two sliding doors run on bars above and below; they stand part open
        const bars: number[] = [fy + ry + 0.034, fy - ry - 0.034];
        for (let q = 0; q < 2; q++) { const y = bars[q]; B.add(slab(-0.36, 0.36, y - 0.011, y + 0.011, face - 0.098, face - 0.078, 0.004, 1), M.iron); }
        for (let e = 0; e < 2; e++) {
            const s = e === 0 ? 1.0 : -1.0, inner = e === 0 ? 0.088 : 0.112;
            const leaf: number[][] = [[inner, -0.122], [0.235, -0.122], [0.262, -0.05], [0.262, 0.05], [0.235, 0.122], [inner, 0.122], [inner + 0.022, 0.05], [inner + 0.022, -0.05]];
            B.add(polygon(leaf, [], (a: number, b: number): number[] => [fx + s * a, fy + b, face - 0.092], [0.0, 0.0, -1.0]), M.castIron);
            const edge: number[][] = [];
            for (let k = 0; k <= leaf.length; k++) { const p = leaf[k % leaf.length]; edge.push([fx + s * p[0], fy + p[1], face - 0.093]); }
            B.add(tubeFull(edge, 0.007, 5, 50, false), M.iron);
            B.add(rodBetween([fx + s * 0.19, fy, face - 0.094], [fx + s * 0.19, fy, face - 0.126], 0.009, 6), M.worn);
            B.add(sphere(0.017, 8, 6).at(fx + s * 0.19, fy, face - 0.128), M.worn);
            const dys: number[] = [-0.07, 0.07];
            for (let q = 0; q < 2; q++) B.add(cyl(0.012, 0.012, 6, AX_Z).at(fx + s * 0.205, fy + dys[q], face - 0.096), M.iron);
        }
        // the deflector hood over the hole and the flap it drops into
        const hood = surface((u: number, v: number): number[] => {
            const x = fx - 0.19 + 0.38 * u;
            const bq = 2.0 * u - 1.0;
            const bow = 1.0 - bq * bq;
            return [x, fy + ry + 0.072 + bow * 0.022 - v * 0.016, face - 0.02 - v * 0.105];
        }, 14, 3, (x: number, y: number, z: number): number[] => [0.0, 1.0, -0.2]);
        B.add(hood, M.iron);
        B.add(hood.clone().at(0.0, -0.007, 0.0).flip(), M.castIron);
        // the chain that works the doors
        B.add(tube([[fx + 0.19, fy + 0.02, face - 0.13], [fx + 0.27, fy - 0.12, face - 0.13], [fx + 0.36, fy - 0.1, face - 0.1], [fx + 0.4, fy - 0.2, face - 0.05]], 0.0055, 5), M.iron);
    }

    // ---------------------------------------------------------------- the warming shelf over the fire, with a tea can
    {
        const y = 2.315;
        const z = cabBackheadZ(0.0, y);
        B.add(slab(-0.24, 0.24, y - 0.012, y, z - 0.115, z + 0.004, 0.003, 1), M.iron);
        B.add(slab(-0.24, 0.24, y - 0.004, y + 0.024, z - 0.118, z - 0.108, 0.003, 1), M.iron);
        const xs: number[] = [-0.19, 0.19];
        for (let q = 0; q < 2; q++) { const x = xs[q]; B.add(rodBetween([x, y - 0.012, z - 0.09], [x, y - 0.085, cabBackheadZ(x, y - 0.085)], 0.009, 5), M.iron); }
        B.add(cyl(0.043, 0.105, 16, AX_Y).at(0.13, y + 0.053, z - 0.062), M.worn);
        B.add(cyl(0.046, 0.012, 16, AX_Y).at(0.13, y + 0.11, z - 0.062), M.castIron);
        B.add(torus(0.04, 0.004, 5, 20, Math.PI).at(0.13, y + 0.116, z - 0.062), M.iron);
        B.add(cyl(0.03, 0.062, 12, AX_Y).at(-0.14, y + 0.031, z - 0.06), M.copper);
    }

    // ---------------------------------------------------------------- steam turret across the top with its wheels
    {
        const y = 3.17;
        const z = cabBackheadZ(0.0, y) - 0.085;
        B.add(cyl(0.04, 0.6, 14, AX_X).at(0.0, y, z), M.brass);
        const ends: number[] = [-0.3, 0.3];
        for (let q = 0; q < 2; q++) B.add(sphere(0.047, 12, 8).at(ends[q], y, z), M.brass);
        const feet: number[] = [-0.17, 0.19];
        for (let q = 0; q < 2; q++) {
            const x = feet[q];
            B.add(rodBetween([x, y, z], [x, y, cabBackheadZ(x, y)], 0.03, 10), M.iron);
            CAB_flange(B, x, y, 0.052, 0.014, M.flange);
        }
        const wheels: number[] = [-0.24, -0.075, 0.095, 0.245];
        for (let k = 0; k < 4; k++) {
            const x = wheels[k];
            B.add(cyl(0.019, 0.05, 6, AX_Z).at(x, y, z - 0.045), M.brass);
            B.add(cyl(0.007, 0.05, 6, AX_Z).at(x, y, z - 0.085), M.worn);
            const hw = CAB_handwheel(0.04, 5, 0.0064, k * 0.7, M.rim);
            for (let q = 0; q < hw.parts.length; q++) B.add(hw.parts[q].at(x, y, z - 0.112), hw.styles[q]);
        }
        // main steam off the top, up through the cab front
        B.add(CAB_pipeRun([[0.0, y + 0.03, z], [0.0, 3.33, z], [0.1, 3.4, -4.4], [0.1, 3.42, -4.34]], 0.028, 0.05, 10), M.iron);
        B.add(torus(0.03, 0.008, 6, 16, CAB_TAU).rx(Math.PI / 2.0).at(0.0, y + 0.07, z), M.brass);
    }

    // ---------------------------------------------------------------- pipework, every end seated in a flange or a valve
    {
        const turretZ = cabBackheadZ(0.0, 3.17) - 0.085;
        // delivery to the two injector steam valves, then down into the footplate
        CAB_pipe(B, [[-0.31, 3.17, turretZ], CAB_off(-0.45, 3.15, 0.062), CAB_off(-0.5, 2.95, 0.048), CAB_off(-0.505, 2.47, 0.055), CAB_into(-0.505, 2.47)], 0.019, M.copper);
        CAB_pipe(B, [[0.31, 3.17, turretZ], CAB_off(0.46, 3.13, 0.062), CAB_off(0.505, 2.92, 0.048), CAB_off(0.5, 2.42, 0.055), CAB_into(0.5, 2.42)], 0.019, M.copper);
        CAB_pipe(B, [CAB_off(-0.5, 2.37, 0.05), CAB_off(-0.52, 2.2, 0.048), CAB_off(-0.43, 2.0, 0.048), CAB_off(-0.43, 1.74, 0.048), [-0.46, 1.55, cabBackheadZ(-0.46, 1.66) - 0.05]], 0.024, M.copper);
        CAB_pipe(B, [CAB_off(0.5, 2.32, 0.05), CAB_off(0.52, 2.16, 0.048), CAB_off(0.43, 1.96, 0.048), CAB_off(0.43, 1.74, 0.048), [0.47, 1.55, cabBackheadZ(0.47, 1.66) - 0.05]], 0.024, M.copper);
        // blower valve and its feed
        CAB_pipe(B, [[-0.17, 3.14, turretZ], CAB_off(-0.17, 3.02, 0.06), CAB_off(-0.36, 2.9, 0.048), CAB_off(-0.37, 2.67, 0.05), CAB_into(-0.37, 2.67)], 0.012, M.copper);
        // gauge pipes, small bore
        CAB_pipe(B, [[0.18, 3.19, turretZ], CAB_off(0.2, 3.1, 0.07), CAB_off(0.17, 3.03, 0.075)], 0.007, M.copper);
        CAB_pipe(B, [[-0.28, 3.15, turretZ], CAB_off(-0.38, 3.06, 0.06), CAB_off(-0.43, 2.99, 0.068)], 0.006, M.copper);
        CAB_pipe(B, [CAB_off(0.44, 2.72, 0.06), CAB_off(0.41, 2.64, 0.05), CAB_off(0.31, 2.62, 0.045), CAB_into(0.31, 2.62)], 0.006, M.copper);
        // a long sanding and brake pipe across the foot of the plate
        CAB_pipe(B, [CAB_into(-0.68, 1.88), CAB_off(-0.62, 1.88, 0.04), CAB_off(-0.52, 1.7, 0.035), CAB_off(0.52, 1.7, 0.035), CAB_off(0.62, 1.88, 0.04), CAB_into(0.68, 1.88)], 0.013, M.iron);
        // elbow flanges at the ends that go into the footplate
        const ex: number[] = [-0.46, 0.47];
        for (let q = 0; q < 2; q++) { const x = ex[q]; B.add(cyl(0.05, 0.03, 14, AX_Y).at(x, 1.575, cabBackheadZ(x, 1.66) - 0.05), M.flange); }
        const fl: number[][] = [[-0.68, 1.88], [0.68, 1.88], [0.31, 2.62], [-0.37, 2.67], [-0.505, 2.47], [0.5, 2.42]];
        for (let q = 0; q < fl.length; q++) CAB_flange(B, fl[q][0], fl[q][1], 0.03, 0.012, M.flange);
    }
    CAB_valve(B, -0.505, 2.42, 0.082, 6, 0.2, 0.12);
    CAB_valve(B, 0.5, 2.37, 0.082, 6, 0.75, 0.12);
    CAB_valve(B, -0.37, 2.63, 0.05, 5, 1.1, 0.095);

    // ---------------------------------------------------------------- gauges, small and dim
    CAB_gauge(B, decalRect(DECAL_GAUGE0), 0.17, 2.985, 0.062, 0.075);
    CAB_gauge(B, decalRect(DECAL_GAUGE1), -0.44, 2.945, 0.044, 0.075);
    CAB_gauge(B, decalRect(DECAL_GAUGE2), 0.44, 2.765, 0.037, 0.075);

    // ---------------------------------------------------------------- two water gauges with their cocks and guards
    const wgx: number[] = [-0.255, 0.275];
    for (let g = 0; g < 2; g++) {
        const x = wgx[g];
        const lo = 2.405, hi = 2.68;
        const z = CAB_min(cabBackheadZ(x, lo), cabBackheadZ(x, hi)) - 0.072;
        const ys: number[] = [lo, hi];
        for (let q = 0; q < 2; q++) {
            const y = ys[q];
            CAB_flange(B, x, y, 0.03, 0.012, M.flange);
            B.add(rodBetween([x, y, cabBackheadZ(x, y)], [x, y, z], 0.017, 8), M.brass);
            B.add(sphere(0.026, 10, 8).at(x, y, z), M.brass);
            const s = x > 0.0 ? 1.0 : (x < 0.0 ? -1.0 : 0.0);
            B.add(rodBetween([x, y, z], [x + s * 0.07, y - 0.012, z - 0.012], 0.0065, 6), M.worn);
            B.add(sphere(0.011, 8, 6).at(x + s * 0.072, y - 0.012, z - 0.012), M.castIron);
        }
        B.add(cyl(0.0095, hi - lo - 0.04, 10, AX_Y).at(x, (lo + hi) / 2.0, z), M.glass);
        B.add(slabS(x - 0.026, x + 0.026, lo + 0.035, hi - 0.035, z + 0.016, z + 0.021), M.backing);
        const dxs: number[] = [-0.028, 0.028];
        for (let q = 0; q < 2; q++) { const dx = dxs[q]; B.add(rodBetween([x + dx, lo + 0.02, z - 0.008], [x + dx, hi - 0.02, z - 0.008], 0.0042, 5), M.brass); }
        B.add(rodBetween([x, lo, z], [x, 2.05 + 0.2, z + 0.03], 0.006, 5), M.copper);
    }

    // ---------------------------------------------------------------- the regulator: stuffing box and long handle
    {
        const y = 2.9;
        const z = cabBackheadZ(0.0, y);
        B.add(cyl(0.075, 0.07, 20, AX_Z).at(0.0, y, z - 0.026), M.castIron);
        B.add(cyl(0.048, 0.05, 6, AX_Z).at(0.0, y, z - 0.072), M.brass);
        for (let k = 0; k < 8; k++) {
            const a = (k / 8.0) * Math.PI * 2.0;
            B.add(cyl(0.01, 0.016, 6, AX_Z).at(Math.cos(a) * 0.06, y + Math.sin(a) * 0.06, z - 0.066), M.iron);
        }
        const hz = z - 0.115;
        B.add(cyl(0.021, 0.06, 10, AX_Z).at(0.0, y, hz + 0.012), M.worn);
        B.add(tube([[0.13, y + 0.035, hz], [0.02, y + 0.004, hz], [-0.18, y - 0.045, hz - 0.01], [-0.34, y - 0.075, hz - 0.03], [-0.41, y - 0.09, hz - 0.05]], 0.016, 8), M.worn);
        B.add(rodBetween2([-0.405, y - 0.09, hz - 0.048], [-0.47, y - 0.105, hz - 0.115], 0.022, 10, 0.026), M.grip);
        B.add(sphere(0.027, 10, 8).at(-0.47, y - 0.105, hz - 0.115), M.grip);
    }

    // ---------------------------------------------------------------- driver's side: screw reverser and brake valve
    {
        // the reverser pedestal against the right-hand side, its wheel turned inward
        B.add(slab(-1.28, -1.13, FY, 2.2, -4.83, -4.65, 0.04, 2), M.castIron);
        B.add(slab(-1.29, -1.2, 2.18, 2.26, -4.95, -4.55, 0.012, 1), M.iron);
        B.add(cyl(0.035, 0.14, 10, AX_X).at(-1.1, 2.3, -4.74), M.worn);
        const hw = CAB_handwheel(0.145, 6, 0.014, 0.35, M.iron);
        for (let q = 0; q < hw.parts.length; q++) B.add(hw.parts[q].ry(Math.PI / 2.0).at(-1.03, 2.3, -4.74), hw.styles[q]);
        B.add(rodBetween([-1.03, 2.425, -4.67], [-0.97, 2.425, -4.67], 0.013, 8), M.grip);
        // brake valve on its stand beside the firebox
        B.add(rodBetween([-0.9, FY, -4.6], [-0.9, 2.37, -4.6], 0.028, 10), M.castIron);
        B.add(cyl(0.055, 0.07, 16, AX_Y).at(-0.9, 2.4, -4.6), M.brass);
        B.add(rodBetween([-0.9, 2.44, -4.6], [-0.76, 2.47, -4.74], 0.012, 8), M.worn);
        B.add(sphere(0.022, 10, 8).at(-0.76, 2.47, -4.74), M.grip);
        B.add(CAB_pipeRun([[-0.9, 2.37, -4.6], [-0.98, 2.2, -4.5], [-1.06, 1.9, -4.46], [-1.06, 1.55, -4.46]], 0.016, 0.08, 7), M.iron);
        // damper handles by the floor
        const dx: number[] = [-0.78, -0.7];
        for (let q = 0; q < 2; q++) {
            const x = dx[q];
            B.add(rodBetween([x, FY, -4.62], [x, 1.98, -4.66], 0.011, 6), M.iron);
            B.add(torus(0.032, 0.007, 6, 16, CAB_TAU).at(x, 2.005, -4.662), M.worn);
        }
    }
    // ---------------------------------------------------------------- fireman's side: locker, lamp and irons
    {
        B.add(slab(0.98, 1.28, FY, 2.06, -4.82, -4.44, 0.02, 2), M.woodDark);
        B.add(slab(0.965, 1.285, 2.06, 2.09, -4.84, -4.43, 0.008, 1), M.wood);
        B.add(slab(0.968, 0.985, 1.87, 1.9, -4.66, -4.6, 0.004, 1), M.brass);
        B.add(cyl(0.05, 0.16, 14, AX_Y).at(1.12, 2.17, -4.62), M.worn);
        B.add(rodBetween([1.12, 2.22, -4.62], [1.02, 2.31, -4.66], 0.008, 6), M.worn);
        // fire irons stood in the corner
        const irons: number[][] = [[1.2, -4.94, 0.03], [1.23, -5.03, -0.02]];
        for (let q = 0; q < 2; q++) {
            const x = irons[q][0], z = irons[q][1], lean = irons[q][2];
            B.add(rodBetween([x - 0.03, FY, z + lean * 3.0], [x + 0.02, 2.96, z], 0.0095, 6), M.iron);
            B.add(torus(0.045, 0.0085, 6, 16, CAB_TAU).ry(Math.PI / 2.0).at(x + 0.022, 3.0, z), M.iron);
        }
        // a coat hung on its hook
        B.add(cabLimb([[-1.245, 2.97, -4.5], [-1.24, 2.78, -4.52], [-1.235, 2.45, -4.53]], [0.03, 0.09, 0.075], 12, 1.0, 0.42, [0.0, 0.0, 1.0], 6), M.jacket);
        B.add(sphere(0.018, 8, 6).at(-1.26, 3.0, -4.5), M.brass);
    }

    // ---------------------------------------------------------------- the driver
    {
        const d = new CabDress();
        d.body = M.jacket; d.legs = M.denimDark; d.sleeves = M.jacket; d.collar = M.shirt; d.cap = M.cap;
        CAB_man(B, CAB_driverPose(), d, B);
    }

    // ---------------------------------------------------------------- the fireman and his shovel (they move)
    const F = out.fireman;
    {
        const d = new CabDress();
        d.body = M.denim; d.legs = M.denim; d.sleeves = M.skin; d.collar = M.cloth; d.cap = M.cap;
        CAB_man(B, CAB_firemanPose(), d, F);
    }
    {
        const grip: number[] = [0.5, 2.43, -5.47], neck: number[] = [0.075, 2.1, -4.97];
        F.add(rodBetween(grip, neck, 0.018, 8), M.woodDark);
        F.add(torus(0.045, 0.011, 6, 16, CAB_TAU).ry(0.7).at(grip[0] + 0.03, grip[1] + 0.025, grip[2] - 0.035), M.woodDark);
        // the scoop: a shallow tray with raised sides, tipped toward the hole
        const tray = surface((u: number, v: number): number[] => CAB_scoop(u, v), 10, 8, (x: number, y: number, z: number): number[] => [0.0, 1.0, 0.3]);
        F.add(tray, M.scoop);
        F.add(tray.clone().at(0.0, -0.006, 0.0).flip(), M.scoop);
        for (let i = 0; i < 16; i++) {
            const su = 0.2 + rand.next() * 0.6;
            const sv = 0.15 + rand.next() * 0.7;
            const p = CAB_scoop(su, sv);
            const size = 0.016 + rand.next() * 0.022;
            F.add(coalLump(rand, size, 0.72).at(p[0], p[1] + 0.018, p[2]), M.coal);
        }
    }

    return out;
}
