// The Golden Line's 4-6-0 express engine, outside only: a port of golden-line's src/train/loco.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
// Brunswick green, copper-capped chimney, brass bonnet and dome, outside cylinders with a true
// slider-crank drive, the two sides quartered at 90 degrees.
// Local frame: origin on the rail head at mid length, +z forward, +x the engine's left (sun side).

import {
    Part, Bucket, Style, PAINT, CH_COLOR, CH_SURF, CH_PANEL, CH_UV, AX_X, AX_Y, AX_Z,
    slab, slabS, cyl, lathe, toAxis, tube, tubeFull, torus, sphere, rodBetween, rodBetween2, surface, polygon,
    strip, stripFull, roundedRect, ellipsePts, extrudeSide, extrudeSideFull, extrude, moulding,
    lined, coordZY, coordXY, paintBucket, lampBucket,
} from "./golden_line_traingeo";
import {
    spokedWheel, axle, DRIVER_RADIUS, BOGIE_WHEEL_RADIUS, ANCHOR_CHIMNEY, ANCHOR_HEADLAMP, decalRect,
    DECAL_NAMEPLATE, DECAL_SMOKE_PLATE, DECAL_LOCO_PLATE, DECAL_BUFFER_NUM,
} from "./golden_line_wheels";

export const CRANK: number = 0.34;
export const MAIN_ROD: number = 4.0;
export const DRIVERS: number[] = [1.25, -0.95, -3.15];
export const MAIN_AXLE: number = -0.95;
export const BOGIE: number[] = [4.92, 2.88];
export const AY: number = DRIVER_RADIUS;          // driving axle height, also the cylinder centre line
export const CONNECTING_X: number = 1.025;
export const LEFT_PHASE: number = 0.0;
export const RIGHT_PHASE: number = Math.PI / 2.0; // the right-hand crank leads by a quarter turn

const LOCO_CYL_X: number = 1.12;
const LOCO_BOILER_Y: number = 2.62;
const LOCO_COUPLING_X: number = 0.935;

// consist.js LOCO_ANCHORS not carried by golden_line_wheels.ts
const LOCO_SAFETY_VALVES: number[] = [0.0, 3.98, -0.9];
const LOCO_WHISTLE: number[] = [0.3, 3.95, -2.35];
const LOCO_COCK_Z: number = 5.3;    // LOCO_ANCHORS.cylinderCocks[0][2]

function locoAlong(profile: number[][], seg: int, crease: number): Part {
    return lathe(profile, seg, crease).axis(AX_Z);
}
function locoAlong48(profile: number[][]): Part { return locoAlong(profile, 48, 0.6); }
function locoUp(profile: number[][], seg: int): Part { return lathe(profile, seg, 0.6); }

/** Warm spill from the front lamps after dark. */
function lampLit(recipe: Style, k: number): Style {
    const sv = recipe.surf();
    const rough = sv[0], metal = sv[1], clear = sv[3];
    return recipe.withFn(CH_SURF, (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => {
        let sum = 0.0;
        const L: number[][] = [[0.0, 1.95, 6.9, 0.55], [1.02, 1.47, 6.52, 0.45], [-1.02, 1.47, 6.52, 0.45]];
        for (let q = 0; q < 3; q++) {
            const dx = x - L[q][0], dy = y - L[q][1], dz = z - L[q][2];
            const d2 = dx * dx + dy * dy + dz * dz;
            sum += L[q][3] / (0.12 + d2 * 3.2);
        }
        return [rough, metal, -Math.min(3.2, k * sum * 1.9), clear];
    });
}

/** Resample a polyline into n equal-length steps. */
function locoResample(pts: number[][], n: int): number[][] {
    const len: number[] = [0.0];
    for (let i = 1; i < pts.length; i++) {
        const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1];
        len.push(len[i - 1] + Math.sqrt(dx * dx + dy * dy));
    }
    const total = len[len.length - 1];
    const out: number[][] = [];
    let j = 1;
    for (let k = 0; k <= n; k++) {
        const s = (total * k) / n;
        while (j < pts.length - 1 && len[j] < s) j++;
        let dl = len[j] - len[j - 1];
        if (dl === 0.0) dl = 1.0;
        const t = (s - len[j - 1]) / dl;
        out.push([pts[j - 1][0] + (pts[j][0] - pts[j - 1][0]) * t, pts[j - 1][1] + (pts[j][1] - pts[j - 1][1]) * t]);
    }
    return out;
}

function locoBoilerRadius(z: number): number {
    return 0.765 + 0.06 * Math.min(1.0, Math.max(0.0, (3.75 - z) / 4.8));
}
function locoRoundSection(r: number): number[][] {
    const pts: number[][] = [];
    for (let k = 0; k <= 80; k++) {
        const a = -1.07 + ((Math.PI + 2.14) * k) / 80.0;
        pts.push([Math.cos(a) * r, LOCO_BOILER_Y + Math.sin(a) * r]);
    }
    return locoResample(pts, 56);
}
const LOCO_BELPAIRE_HALF: number[][] = [
    [0.78, 1.7], [0.845, 2.15], [0.875, 2.7], [0.872, 3.02], [0.855, 3.2], [0.81, 3.33], [0.73, 3.42], [0.6, 3.475],
    [0.36, 3.51], [0.0, 3.525],
];
function locoBelpaire(): number[][] {
    const full: number[][] = [];
    for (let k = 0; k < LOCO_BELPAIRE_HALF.length; k++) full.push([LOCO_BELPAIRE_HALF[k][0], LOCO_BELPAIRE_HALF[k][1]]);
    for (let k = LOCO_BELPAIRE_HALF.length - 2; k >= 0; k--) full.push([-LOCO_BELPAIRE_HALF[k][0], LOCO_BELPAIRE_HALF[k][1]]);
    return locoResample(full, 56);
}
/** Cross-section of the Belpaire firebox, lower right over to lower left (57 points). */
export const belpaireSection: number[][] = locoBelpaire();

/** The cab side above the doorway sill, as [z, y] from the front corner back to the open end. */
export const CAB_CUT: number[][] = [[-4.34, 3.46], [-5.08, 3.46], [-5.115, 3.2], [-5.17, 2.84], [-5.3, 2.6], [-5.52, 2.49], [-5.86, 2.455], [-6.45, 2.455]];
/** Height of the top edge of the spectacle plate at x. */
export function cabRoofY(x: number): number {
    const q = x / 1.33;
    return 3.46 + 0.285 * (1.0 - q * q);
}

export class LocoRod {
    s: number = 1.0;
    phase: number = 0.0;
    coupling: Bucket = new Bucket();
    connecting: Bucket = new Bucket();
    crosshead: Bucket = new Bucket();
}

export class LocoMeshes {
    body: Bucket = new Bucket();
    lamps: Bucket = new Bucket();
    driver: Bucket = new Bucket();
    driverMain: Bucket = new Bucket();
    bogie: Bucket = new Bucket();
    rods: LocoRod[] = [];
}

/** Paint and part helpers bound to the body bucket. */
class LocoBuilder {

    /** A flat lettered plate. corners: bottom-left, bottom-right, top-right, top-left as seen. */
    plate(B: Bucket, Lm: Bucket, bl: number[], br: number[], tr: number[], tl: number[], decal: int, recipe: Style): void {
        const r = decalRect(decal);
        const u0 = r[0], v0 = r[1], u1 = r[2], v1 = r[3];
        const ux = br[0] - bl[0], uy = br[1] - bl[1], uz = br[2] - bl[2];
        const wx = tl[0] - bl[0], wy = tl[1] - bl[1], wz = tl[2] - bl[2];
        let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (l > 0.0) { nx /= l; ny /= l; nz /= l; }
        const b0 = bl[0], b1 = bl[1], b2 = bl[2];
        const part = surface((a: number, b: number): number[] => [b0 + ux * a + wx * b, b1 + uy * a + wy * b, b2 + uz * a + wz * b], 1, 1,
            (x: number, y: number, z: number): number[] => [nx, ny, nz]);
        const style = recipe.withFn(CH_UV, (x: number, y: number, z: number, px: number, py: number, pz: number, a: number, b: number): number[] =>
            [u0 + (u1 - u0) * a, v0 + (v1 - v0) * b]);
        B.add(part, style);
    }
    /** A plate on either flank, reading the right way round. */
    flankPlate(B: Bucket, Lm: Bucket, side: number, x: number, zc: number, yc: number, w: number, h: number, decal: int, recipe: Style): void {
        const z0 = zc + side * (w / 2.0), z1 = zc - side * (w / 2.0);
        this.plate(B, Lm, [side * x, yc - h / 2.0, z0], [side * x, yc - h / 2.0, z1], [side * x, yc + h / 2.0, z1], [side * x, yc + h / 2.0, z0], decal, recipe);
    }
    /** Add on the +x side as is, on the -x side mirrored. */
    put(B: Bucket, Lm: Bucket, s: number, part: Part, recipe: Style): void {
        if (s > 0.0) B.add(part, recipe);
        else B.add(part.mirrorX(), recipe);
    }
    whistle(B: Bucket, Lm: Bucket, x: number, y: number, z: number, s: number): void {
        B.add(cyl(0.024 * s, y - 0.2 - 3.46, 8, AX_Y).at(x, (3.46 + y - 0.2) / 2.0, z), PAINT.brass);
        B.add(sphere(0.047 * s, 12, 8).at(x, y - 0.235, z), PAINT.brass);
        B.add(locoUp([[0.0, y - 0.2], [0.058 * s, y - 0.195], [0.06 * s, y - 0.17], [0.03 * s, y - 0.157], [0.048 * s, y - 0.146], [0.052 * s, y - 0.05], [0.044 * s, y - 0.018], [0.016 * s, y - 0.004], [0.0, y]], 16).at(x, 0.0, z), PAINT.brass);
        B.add(rodBetween([x, y - 0.235, z], [x * 0.5, y - 0.24, z - 0.3], 0.011 * s, 5), PAINT.brass);
    }

    frames(B: Bucket, Lm: Bucket): void {
        const outline: number[][] = [[-6.4, 0.96], [-4.5, 0.96], [-4.3, 0.7], [-3.5, 0.7], [-3.45, 1.12], [-2.85, 1.12], [-2.8, 0.7],
            [-1.3, 0.7], [-1.25, 1.12], [-0.65, 1.12], [-0.6, 0.7], [0.9, 0.7], [0.95, 1.12], [1.55, 1.12], [1.6, 0.7],
            [2.5, 0.7], [2.62, 0.9], [5.5, 0.9], [6.36, 1.0], [6.36, 1.56], [-4.3, 1.56], [-4.36, 1.49], [-6.4, 1.49]];
        const holes: number[][][] = [ellipsePts(0.12, 1.12, 0.3, 0.17, 18), ellipsePts(-2.05, 1.12, 0.3, 0.17, 18), ellipsePts(-5.1, 1.26, 0.28, 0.14, 18)];
        B.pair(extrudeSideFull(outline, 0.575, 0.625, 0.0, 1, holes), PAINT.black);
        B.add(slabS(-0.5, 0.5, 1.2, 1.72, -4.3, 5.4), PAINT.matte);
        const zs: number[] = [5.5, 2.3, 0.15, -2.05, -4.3, -6.2];
        for (let q = 0; q < zs.length; q++) { const z = zs[q]; B.add(slabS(-0.58, 0.58, 0.82, 1.2, z - 0.05, z + 0.05), PAINT.gear); }
        // brake gear: blocks bearing on the trailing side of each driver, hangers and the pull rod
        for (let d = 0; d < 3; d++) {
            const zd = DRIVERS[d];
            const r = DRIVER_RADIUS + 0.055;
            for (let si = 0; si < 2; si++) {
                const sgn = si === 0 ? 1.0 : -1.0;
                const pts: number[][] = [];
                for (let k = 0; k <= 8; k++) { const a = -0.62 + (k / 8.0) * 0.62; pts.push([zd - Math.cos(a) * r, AY + Math.sin(a) * r]); }
                for (let k = 8; k >= 0; k--) { const a = -0.62 + (k / 8.0) * 0.62; pts.push([zd - Math.cos(a) * (r + 0.085), AY + Math.sin(a) * (r + 0.085)]); }
                const shoe = extrudeSide(pts, 0.72, 0.82, 0.012, 1);
                B.add(sgn > 0.0 ? shoe : shoe.mirrorX(), PAINT.gear);
                B.add(rodBetween([sgn * 0.69, 1.56, zd - 1.02], [sgn * 0.7, 0.42, zd - 0.86], 0.025, 6), PAINT.gear);
                B.add(rodBetween([sgn * 0.62, 0.42, zd - 0.86], [sgn * 0.62, 0.36, zd + 1.3], 0.018, 5), PAINT.iron);
            }
            B.add(rodBetween([-0.72, 0.42, zd - 0.86], [0.72, 0.42, zd - 0.86], 0.03, 6), PAINT.gear);
        }
        // sand pipes ahead of the leading driver
        for (let si = 0; si < 2; si++) {
            const sgn = si === 0 ? 1.0 : -1.0;
            B.add(tube([[sgn * 0.66, 1.56, 2.52], [sgn * 0.74, 1.1, 2.34], [sgn * 0.76, 0.45, 2.12], [sgn * 0.76, 0.1, 2.03]], 0.028, 6), PAINT.iron);
            B.add(slab(sgn * 0.62, sgn * 0.98, 1.34, 1.56, 2.34, 2.6, 0.04, 2), PAINT.black);
        }
    }

    runningPlate(B: Bucket, Lm: Bucket): void {
        B.add(slab(-1.36, 1.36, 1.578, 1.628, -4.36, 5.56, 0.008, 1), PAINT.plate);
        const valance = lined(PAINT.black, coordZY, 0.6, 1.525, 4.9, 0.042);
        B.pair2(slabS(1.338, 1.362, 1.458, 1.592, -4.36, 5.56), valance, lined(PAINT.black, coordZY, 0.6, 1.525, 4.9, 0.042));
        // the plate sweeps down to the buffer beam
        const drop: number[][] = [[5.54, 1.628], [5.74, 1.605], [5.9, 1.51], [6.0, 1.38], [6.14, 1.325], [6.37, 1.322]];
        const outA: number[][] = [], outB: number[][] = [];
        for (let k = 0; k < drop.length; k++) { outA.push([drop[k][0], drop[k][1]]); outB.push([drop[k][0], drop[k][1]]); }
        for (let k = drop.length - 1; k >= 0; k--) { outA.push([drop[k][0], drop[k][1] - 0.052]); outB.push([drop[k][0], drop[k][1] - 0.13]); }
        B.add(extrudeSide(outA, -1.36, 1.36, 0.006, 1), lampLit(PAINT.black, 0.3));
        B.pair(extrudeSide(outB, 1.338, 1.364, 0.0, 1), PAINT.black);
        // crew steps below the cab
        const steps: number[][] = [[0.46, 0.5], [0.93, 0.44]];
        for (let q = 0; q < 2; q++) {
            const y = steps[q][0], w = steps[q][1];
            B.pair(slab(1.1, 1.38, y, y + 0.04, -5.98 - w / 2.0, -5.98 + w / 2.0, 0.012, 1), PAINT.plate);   // trodden chequer plate
            B.pair(slabS(1.36, 1.385, y - 0.035, y + 0.05, -5.98 - w / 2.0, -5.98 + w / 2.0), PAINT.red);
        }
        const zs: number[] = [-5.74, -6.22];
        for (let q = 0; q < 2; q++) { const z = zs[q]; B.pair(rodBetween([1.2, 1.5, z], [1.26, 0.46, z], 0.024, 6), PAINT.black); }
    }

    splashers(B: Bucket, Lm: Bucket): void {
        const R = DRIVER_RADIUS + 0.095;
        const a0 = Math.asin((1.625 - AY) / R);
        for (let k = 0; k < 3; k++) {
            const zd = DRIVERS[k];
            const arc: number[][] = [];
            for (let i = 0; i <= 26; i++) { const a = a0 + ((Math.PI - 2.0 * a0) * i) / 26.0; arc.push([zd + Math.cos(a) * R, AY + Math.sin(a) * R]); }
            for (let si = 0; si < 2; si++) {
                const s = si === 0 ? 1.0 : -1.0;
                const face = extrudeSide(arc, 0.896, 0.936, 0.008, 1);
                B.add(s > 0.0 ? face : face.mirrorX(), PAINT.green);
                B.add(surface((u: number, v: number): number[] => {
                    const a = a0 + (Math.PI - 2.0 * a0) * u;
                    return [s * (0.62 + 0.3 * v), AY + Math.sin(a) * R, zd + Math.cos(a) * R];
                }, 26, 1, (x: number, y: number, z: number): number[] => [0.0, y - AY, z - zd]), PAINT.black);
                const bead: number[][] = [];
                for (let i = 0; i < arc.length; i++) bead.push([s * 0.942, arc[i][1], arc[i][0]]);
                B.add(tubeFull(bead, 0.019, 7, 60, false), PAINT.agedBrass);
                B.add(rodBetween([s * 0.942, 1.633, zd - Math.cos(a0) * R], [s * 0.942, 1.633, zd + Math.cos(a0) * R], 0.013, 6), PAINT.agedBrass);
                if (k === 1) {
                    B.add(slab(s * 0.93, s * 0.953, 1.722, 1.902, zd - 0.665, zd + 0.665, 0.006, 1), PAINT.agedBrass);
                    this.flankPlate(B, Lm, s, 0.9545, zd, 1.812, 1.3, 0.163, DECAL_NAMEPLATE, PAINT.black);
                }
            }
        }
    }

    cylinders(B: Bucket, Lm: Bucket): void {
        const CX = LOCO_CYL_X;
        for (let si = 0; si < 2; si++) {
            const s = si === 0 ? 1.0 : -1.0;
            this.put(B, Lm, s, locoAlong([[0.0, 4.1], [0.255, 4.1], [0.255, 4.14], [0.298, 4.15], [0.298, 4.19], [0.282, 4.2], [0.282, 5.16], [0.298, 5.17], [0.298, 5.215], [0.255, 5.23], [0.0, 5.23]], 30, 0.4).at(CX, AY, 0.0),
                PAINT.black);
            this.put(B, Lm, s, locoAlong([[0.286, 4.24], [0.292, 4.245], [0.292, 5.115], [0.286, 5.12]], 30, 0.6).at(CX, AY, 0.0),
                PAINT.green.withFn(CH_PANEL, (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => [z - 4.68, 0.0, 0.39, 8.0]));
            // front cover: flat, oily black, a raised joint ring inside its bolt circle (no convex mirror)
            this.put(B, Lm, s, locoAlong([[0.186, 5.23], [0.182, 5.243], [0.15, 5.246], [0.144, 5.238], [0.062, 5.238], [0.056, 5.252], [0.0, 5.254]], 28, 0.35).at(CX, AY, 0.0), PAINT.dull);
            this.put(B, Lm, s, torus(0.246, 0.006, 5, 40, Math.PI * 2.0).at(CX, AY, 5.231), PAINT.gear);
            for (let k = 0; k < 12; k++) {
                const a = (k / 12.0) * Math.PI * 2.0 + 0.26;
                this.put(B, Lm, s, cyl(0.017, 0.028, 6, AX_Z).at(CX + Math.cos(a) * 0.215, AY + Math.sin(a) * 0.215, 5.237), PAINT.buffer);
            }
            // piston gland
            this.put(B, Lm, s, cyl(0.085, 0.08, 14, AX_Z).at(CX, AY, 4.075), PAINT.steel);
            // steam chest and valve covers
            this.put(B, Lm, s, slab(0.74, 1.35, 1.2, 1.56, 4.18, 5.2, 0.07, 2), PAINT.black);
            this.put(B, Lm, s, cyl(0.125, 0.09, 18, AX_Z).at(1.06, 1.36, 5.23), PAINT.dull);
            this.put(B, Lm, s, cyl(0.05, 0.07, 10, AX_Z).at(1.06, 1.36, 5.3), PAINT.gear);
            // drain cocks: the anchors are where the steam blows from
            const cocks: number[][] = [[5.13, LOCO_COCK_Z], [4.34, 4.24]];
            for (let q = 0; q < 2; q++) {
                const z0 = cocks[q][0], z1 = cocks[q][1];
                this.put(B, Lm, s, rodBetween([CX, AY - 0.28, z0], [CX, 0.55, z1], 0.021, 7), PAINT.copper);
                this.put(B, Lm, s, sphere(0.036, 8, 6).at(CX, 0.648, (z0 + z1) / 2.0), PAINT.brass);
                this.put(B, Lm, s, torus(0.022, 0.008, 5, 10, Math.PI * 2.0).at(CX, 0.55, z1), PAINT.brass);
            }
            this.put(B, Lm, s, rodBetween([CX - 0.02, 0.65, 5.18], [0.72, 0.84, 2.6], 0.011, 4), PAINT.iron);
            // slide bars and the motion bracket that carries their far end
            const dys: number[] = [-0.158, 0.158];
            for (let q = 0; q < 2; q++) {
                const dy = dys[q];
                this.put(B, Lm, s, slab(CX - 0.03, CX + 0.07, AY + dy - 0.022, AY + dy + 0.022, 2.52, 4.12, 0.008, 1), PAINT.steel);
            }
            this.put(B, Lm, s, slab(0.6, 1.2, AY + 0.17, AY + 0.31, 2.44, 2.55, 0.02, 2), PAINT.black);
            this.put(B, Lm, s, slab(0.6, 0.72, AY - 0.3, AY + 0.31, 2.45, 2.54, 0.02, 2), PAINT.black);
            // mechanical lubricator on the running plate and its oil pipes
            this.put(B, Lm, s, slab(1.0, 1.24, 1.628, 1.8, 4.32, 4.62, 0.025, 2), PAINT.black);
            this.put(B, Lm, s, cyl(0.03, 0.05, 8, AX_Y).at(1.12, 1.82, 4.47), PAINT.brass);
            this.put(B, Lm, s, tube([[1.12, 1.72, 4.62], [1.1, 1.66, 4.85], [0.98, 1.6, 4.95]], 0.012, 5), PAINT.copper);
            // steam pipe dropping from the smokebox into the steam chest
            this.put(B, Lm, s, tube([[0.7, 2.2, 4.72], [0.9, 1.95, 4.72], [0.98, 1.7, 4.72], [0.98, 1.54, 4.72]], 0.115, 12), PAINT.black);
            this.put(B, Lm, s, torus(0.118, 0.014, 6, 18, Math.PI * 2.0).rx(Math.PI / 2.0).at(0.98, 1.64, 4.72), PAINT.black);
        }
    }

    bogieFrame(B: Bucket, Lm: Bucket): void {
        for (let si = 0; si < 2; si++) {
            const s = si === 0 ? 1.0 : -1.0;
            this.put(B, Lm, s, extrudeSide([[2.5, 0.55], [2.7, 0.4], [3.35, 0.44], [3.55, 0.62], [4.25, 0.62], [4.45, 0.44], [5.1, 0.4], [5.3, 0.55], [5.25, 0.72], [2.55, 0.72]], 0.575, 0.625, 0.01, 1), PAINT.black);
            for (let k = 0; k < 5; k++) this.put(B, Lm, s, slab(0.63, 0.665, 0.4 - k * 0.026, 0.42 - k * 0.026, 3.52 + k * 0.05, 4.28 - k * 0.05, 0.006, 1), PAINT.gear);
            this.put(B, Lm, s, slab(0.62, 0.67, 0.28, 0.56, 3.84, 3.96, 0.015, 2), PAINT.gear);
        }
        B.add(slab(-0.62, 0.62, 0.52, 0.8, 3.7, 4.1, 0.04, 2), PAINT.black);
    }

    smokebox(B: Bucket, Lm: Bucket): void {
        const BY = LOCO_BOILER_Y;
        B.add(locoAlong([[0.8, 3.68], [0.832, 3.7], [0.832, 5.76], [0.815, 5.79], [0.72, 5.8]], 56, 0.6).at(0.0, BY, 0.0), PAINT.satin);
        const rings: number[] = [3.74, 5.72];
        for (let q = 0; q < 2; q++) B.add(torus(0.834, 0.017, 6, 64, Math.PI * 2.0).at(0.0, BY, rings[q]), PAINT.black);
        for (let k = 0; k < 36; k++) {
            const a = (k / 36.0) * Math.PI * 2.0;
            B.add(sphere(0.011, 5, 4).at(Math.cos(a) * 0.834, BY + Math.sin(a) * 0.834, 5.66), PAINT.satin);
        }
        const door: number[][] = [[0.73, 5.79], [0.715, 5.825], [0.68, 5.84], [0.665, 5.875], [0.55, 5.925], [0.38, 5.962], [0.2, 5.982], [0.0, 5.99]];
        B.add(locoAlong(door, 56, 0.5).at(0.0, BY, 0.0), lampLit(PAINT.black, 0.25));
        B.add(torus(0.71, 0.016, 6, 56, Math.PI * 2.0).at(0.0, BY, 5.828), lampLit(PAINT.black, 0.35));
        const dys: number[] = [0.3, -0.3];
        for (let q = 0; q < 2; q++) {
            const dy = dys[q];
            const pts: number[][] = [];
            for (let i = 0; i <= 12; i++) { const x = -0.64 + (0.98 * i) / 12.0; pts.push([x, BY + dy, locoFaceZ(door, x, dy) + 0.016]); }
            B.add(tubeFull(pts, 0.021, 6, 24, false), PAINT.satin);
            B.add(cyl(0.045, 0.2, 10, AX_Y).at(-0.66, BY + dy, 5.86), PAINT.black);
        }
        B.add(cyl(0.08, 0.05, 20, AX_Z).at(0.0, BY, 6.005), PAINT.black);
        B.add(torus(0.062, 0.011, 6, 20, Math.PI * 2.0).at(0.0, BY, 6.03), PAINT.steel);
        const darts: number[][] = [[-0.12, 6.05], [-1.08, 6.075]];
        for (let q = 0; q < 2; q++) {
            const a = darts[q][0], z = darts[q][1];
            const tip: number[] = [Math.cos(a) * 0.25, BY + Math.sin(a) * 0.25, z + 0.006];
            B.add(rodBetween2([0.0, BY, z], tip, 0.021, 8, 0.015), PAINT.steel);
            B.add(sphere(0.03, 10, 8).at(tip[0], tip[1], tip[2]), PAINT.steel);
            B.add(cyl(0.032, 0.03, 10, AX_Z).at(0.0, BY, z), PAINT.steel);
        }
        B.add(sphere(0.026, 10, 8).at(0.0, BY, 6.095), PAINT.brass);
        B.add(slab(-0.25, 0.25, 2.99, 3.15, 5.9, 5.955, 0.008, 1), PAINT.agedBrass);
        this.plate(B, Lm, [-0.235, 2.997, 5.958], [0.235, 2.997, 5.958], [0.235, 3.143, 5.958], [-0.235, 3.143, 5.958], DECAL_SMOKE_PLATE, PAINT.black);
        // saddle between the frames
        B.add(extrude([[-0.66, 1.62], [0.66, 1.62], [0.58, 1.8], [0.62, 2.1], [-0.62, 2.1], [-0.58, 1.8]], 1.15, 0.03, 1).at(0.0, 0.0, 4.75), lampLit(PAINT.black, 0.3));
        // lamp irons over the door
        const xs: number[] = [-0.5, 0.5];
        for (let q = 0; q < 2; q++) { const x = xs[q]; B.add(slabS(x - 0.02, x + 0.02, 3.2, 3.34, 5.84, 5.87), PAINT.black); }
    }

    chimney(B: Bucket, Lm: Bucket): void {
        const top = ANCHOR_CHIMNEY[1], z = ANCHOR_CHIMNEY[2];
        B.add(locoUp([[0.42, 3.39], [0.35, 3.44], [0.285, 3.49], [0.245, 3.56], [0.222, 3.66], [0.208, 3.93]], 28).at(0.0, 0.0, z), PAINT.black);
        // weathered copper: brown, with soot laid thickest round the lip and blown back over the rear half
        const cc = PAINT.capCopper.color();
        const c0 = cc[0], c1 = cc[1], c2 = cc[2];
        const sooted = PAINT.capCopper.withFn(CH_COLOR, (x: number, y: number, zz: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => {
            const lip = Math.max(0.0, Math.min(1.0, (y - 4.03) / 0.08));
            const lee = Math.max(0.0, Math.min(1.0, (z - zz) / 0.28 + 0.25));
            const blot = 0.5 + 0.5 * Math.sin(x * 31.0 + y * 57.0) * Math.sin(zz * 27.0 - y * 23.0);
            const k = Math.min(0.9, 0.2 + 0.16 * blot + lip * (0.42 + 0.3 * blot) + lee * 0.3);
            return [c0 * (1.0 - k) + 0.009 * k, c1 * (1.0 - k) + 0.008 * k, c2 * (1.0 - k) + 0.0075 * k];
        });
        B.add(locoUp([[0.208, 3.93], [0.228, 3.945], [0.226, 3.975], [0.216, 3.995], [0.226, 4.03], [0.256, 4.062], [0.29, 4.076], [0.296, 4.096], [0.28, top - 0.008], [0.24, top], [0.205, top - 0.006]], 32).at(0.0, 0.0, z), sooted);
        B.add(locoUp([[0.205, top - 0.006], [0.186, 4.03], [0.0, 4.03]], 24).at(0.0, 0.0, z), PAINT.matte);
    }

    boiler(B: Bucket, Lm: Bucket): void {
        const BY = LOCO_BOILER_Y;
        const prof: number[][] = [];
        for (let i = 0; i < 13; i++) { const z = -1.72 + (i / 12.0) * 5.44; prof.push([locoBoilerRadius(z), z]); }
        B.add(locoAlong(prof, 64, 0.4).at(0.0, BY, 0.0), locoSoot(PAINT.green));
        const bands: number[] = [3.66, 2.38, 0.58, -0.28, -1.62];
        for (let q = 0; q < bands.length; q++) {
            const zb = bands[q];
            const r = locoBoilerRadius(zb) + 0.011;
            B.add(locoAlong([[r - 0.012, zb - 0.058], [r, zb - 0.048], [r + 0.001, zb + 0.048], [r - 0.012, zb + 0.058]], 64, 0.6).at(0.0, BY, 0.0),
                locoPanelBand(zb, 0.026));
        }
        // firebox: round at the boiler joint, square shouldered further back
        const joint = locoRoundSection(locoBoilerRadius(-1.72));
        const zs: number[] = [-4.36, -2.45, -2.3, -2.15, -2.0, -1.86, -1.72];
        const mixAt: number[] = [1.0, 1.0, 0.94, 0.74, 0.44, 0.14, 0.0];
        B.add(surface((u: number, v: number): number[] => {
            const k: int = Math.round(v * 6.0);
            const i: int = Math.round(u * 56.0);
            const m = mixAt[k];
            return [joint[i][0] + (belpaireSection[i][0] - joint[i][0]) * m, joint[i][1] + (belpaireSection[i][1] - joint[i][1]) * m, zs[k]];
        }, 56, 6, (x: number, y: number, z: number): number[] => [x, y - 2.45, 0.0]), locoSoot(PAINT.green));
        // the cladding band at the front of the firebox, and washout plugs
        const fb: number[] = [-2.46, -3.42];
        for (let q = 0; q < 2; q++) {
            const zb = fb[q];
            B.add(stripFull(locoBelLoop(zb, -0.045, 0.012), locoBelLoop(zb, 0.045, 0.012), (x: number, y: number, z: number): number[] => [x, y - 2.45, 0.0], false, true),
                locoPanelBand(zb, 0.024));
        }
        const plugs: number[] = [-2.75, -3.15, -3.75, -4.05];
        for (let si = 0; si < 2; si++) {
            const s = si === 0 ? 1.0 : -1.0;
            for (let q = 0; q < 4; q++) B.add(cyl(0.05, 0.045, 12, AX_X).rz(-s * 0.62).at(s * 0.76, 3.37, plugs[q]), PAINT.green);
        }
    }

    fittings(B: Bucket, Lm: Bucket): void {
        const vy = LOCO_SAFETY_VALVES[1], vz = LOCO_SAFETY_VALVES[2];
        B.add(locoUp([[0.4, 3.37], [0.345, 3.43], [0.262, 3.475], [0.214, 3.535], [0.19, 3.63], [0.182, 3.74], [0.192, 3.83], [0.214, 3.885], [0.218, 3.905], [0.2, 3.93], [0.15, 3.945], [0.0, 3.95]], 40).at(0.0, 0.0, vz), PAINT.brass);
        const vxs: number[] = [-0.075, 0.075];
        for (let q = 0; q < 2; q++) {
            const x = vxs[q];
            B.add(cyl(0.036, vy - 3.9, 12, AX_Y).at(x, (vy + 3.9) / 2.0, vz), PAINT.brass);
            B.add(torus(0.032, 0.008, 5, 12, Math.PI * 2.0).rx(Math.PI / 2.0).at(x, vy - 0.006, vz), PAINT.steel);
        }
        // the polished dome
        B.add(locoUp([[0.47, 3.33], [0.39, 3.43], [0.34, 3.49], [0.318, 3.57], [0.312, 3.68], [0.297, 3.755], [0.255, 3.828], [0.178, 3.885], [0.09, 3.912], [0.0, 3.92]], 44).at(0.0, 0.0, 1.45), PAINT.brass);
        // whistle at its anchor, with a smaller shrill one beside it
        const wx = LOCO_WHISTLE[0], wy = LOCO_WHISTLE[1], wz = LOCO_WHISTLE[2];
        this.whistle(B, Lm, wx, wy, wz, 1.3);
        this.whistle(B, Lm, -0.15, wy - 0.07, wz - 0.12, 0.95);
        // handrails with their knobs, carried round over the smokebox door
        const railZ: number[] = [-1.6, -0.4, 0.9, 2.3, 3.7, 4.6, 5.5];
        const knobZ: number[] = [-3.9, -2.75, -1.5, -0.55, 0.45, 1.5, 2.65, 3.45, 4.35, 5.35];
        for (let si = 0; si < 2; si++) {
            const s = si === 0 ? 1.0 : -1.0;
            const pts: number[][] = [[0.968, 2.94, -4.3], [0.968, 2.94, -3.2], [0.965, 2.94, -2.3]];
            for (let q = 0; q < railZ.length; q++) pts.push([locoRailX(railZ[q]), 2.94, railZ[q]]);
            pts.push([0.74, 3.07, 5.82]); pts.push([0.46, 3.31, 5.9]); pts.push([0.2, 3.405, 5.915]); pts.push([0.0, 3.425, 5.92]);
            const sp: number[][] = [];
            for (let q = 0; q < pts.length; q++) sp.push([s * pts[q][0], pts[q][1], pts[q][2]]);
            B.add(tubeFull(sp, 0.0225, 8, 150, false), PAINT.rail);
            for (let q = 0; q < knobZ.length; q++) {
                const z = knobZ[q];
                const x = locoRailX(z);
                B.add(rodBetween([s * (x - 0.1), 2.935, z], [s * x, 2.94, z], 0.019, 6), PAINT.gear);
                B.add(sphere(0.029, 10, 8).at(s * x, 2.94, z), PAINT.rail);
            }
        }
        // top feed clacks and their delivery pipes
        for (let si = 0; si < 2; si++) {
            const s = si === 0 ? 1.0 : -1.0;
            B.add(sphere(0.085, 14, 10).at(s * 0.6, 3.16, 2.05), PAINT.brass);
            B.add(cyl(0.05, 0.1, 12, AX_X).at(s * 0.65, 3.17, 2.05), PAINT.brass);
            B.add(tube([[s * 0.65, 3.14, 2.05], [s * 0.775, 2.9, 2.04], [s * 0.827, 2.62, 2.02], [s * 0.79, 2.32, 2.0], [s * 0.7, 2.08, 1.98], [s * 0.66, 1.9, 1.97]], 0.026, 8), PAINT.copper);
        }
        // ejector pipe along the left, reversing rod along the right
        B.add(tube([[0.93, 2.5, -4.298], [0.9, 2.46, -1.9], [0.835, 2.44, -0.5], [0.81, 2.44, 2.0], [0.8, 2.48, 3.9], [0.78, 2.7, 4.2]], 0.045, 9), PAINT.black);
        B.add(tube([[-1.02, 2.3, -4.298], [-0.98, 1.95, -3.2], [-0.92, 1.9, -1.7], [-0.66, 1.78, -0.1]], 0.028, 7), PAINT.steel);
        // injectors and pipes slung below the cab
        for (let si = 0; si < 2; si++) {
            const s = si === 0 ? 1.0 : -1.0;
            B.add(cyl(0.085, 0.42, 12, AX_Z).at(s * 1.08, 0.86, -4.7), PAINT.iron);
            B.add(tube([[s * 1.08, 0.86, -4.5], [s * 1.06, 0.8, -4.2], [s * 0.7, 0.95, -4.0], [s * 0.66, 1.5, -3.9]], 0.035, 7), PAINT.copper);
            B.add(tube([[s * 1.12, 0.84, -4.92], [s * 1.18, 0.62, -5.5], [s * 1.05, 0.55, -6.45], [s * 0.7, 0.6, -6.75]], 0.045, 8), PAINT.black);
        }
    }

    cab(B: Bucket, Lm: Bucket): void {
        const side: number[][] = [[-6.45, 1.6], [-4.34, 1.6]];
        for (let k = 0; k < CAB_CUT.length; k++) side.push([CAB_CUT[k][0], CAB_CUT[k][1]]);
        const sideIn: number[][] = [], sideOut: number[][] = [];
        for (let k = 0; k < side.length; k++) { sideIn.push([1.292, side[k][1], side[k][0]]); sideOut.push([1.326, side[k][1], side[k][0]]); }
        const door: number[][] = [[-7.5, 1.585], [-6.46, 1.585], [-6.46, 2.4], [-6.56, 2.44], [-7.4, 2.44], [-7.5, 2.36]];
        const doorTop: number[][] = [[-7.5, 2.36], [-7.43, 2.425], [-7.36, 2.438], [-6.98, 2.438], [-6.6, 2.438], [-6.53, 2.425], [-6.46, 2.4]];
        for (let si = 0; si < 2; si++) {
            const s = si === 0 ? 1.0 : -1.0;
            this.put(B, Lm, s, polygon(side, [], (z: number, y: number): number[] => [1.326, y, z], [1.0, 0.0, 0.0]), lined(PAINT.green, coordZY, -5.39, 2.03, 0.98, 0.35));
            this.put(B, Lm, s, strip(sideIn, sideOut, (x: number, y: number, z: number): number[] => [0.0, y - 2.2, z + 5.3]), PAINT.black);
            const bead: number[][] = [];
            for (let k = 0; k < CAB_CUT.length; k++) {
                const z = CAB_CUT[k][0], y = CAB_CUT[k][1];
                bead.push([s * 1.318, y + 0.01, z - (y > 3.3 ? 0.0 : 0.012)]);
            }
            B.add(tubeFull(bead, 0.022, 8, 70, false), PAINT.bead2);
            // side window and its brass surround
            // the fire shows faintly through the cab side window once the light has gone
            this.put(B, Lm, s, polygon(locoCabWin(0.0), [], (z: number, y: number): number[] => [1.329, y, z], [1.0, 0.0, 0.0]), PAINT.glass.with(CH_SURF, [0.12, 0.0, 0.7, 0.5]));
            this.put(B, Lm, s, moulding(locoCabWin, [[0.026, 0.0], [0.019, 0.012], [0.006, 0.012], [0.0, 0.003]], (z: number, y: number, h: number): number[] => [1.328 + h, y, z], [1.0, 0.0, 0.0]), PAINT.agedBrass);
            // cab handrails at the doorway: steel, browned except where hands have worn it
            B.add(rodBetween([s * 1.335, 1.66, -6.46], [s * 1.335, 3.12, -6.46], 0.022, 8), PAINT.grab);
            const ys: number[] = [1.68, 2.42, 3.1];
            for (let q = 0; q < 3; q++) B.add(rodBetween([s * 1.29, ys[q], -6.43], [s * 1.335, ys[q], -6.46], 0.016, 6), PAINT.gear);
            // lower valance below the footplate
            B.add(slab(s * 1.3, s * 1.345, 1.13, 1.6, -5.68, -4.34, 0.012, 1), lined(PAINT.black, coordZY, -5.01, 1.365, 0.63, 0.19));
            this.flankPlate(B, Lm, s, 1.3345, -5.43, 2.05, 0.66, 0.289, DECAL_LOCO_PLATE, PAINT.black);
            // the half doors across the gap to the tender: they close the daylight out of the coupling
            this.put(B, Lm, s, polygon(door, [], (z: number, y: number): number[] => [1.272, y, z], [1.0, 0.0, 0.0]), lined(PAINT.green, coordZY, -6.98, 2.01, 0.43, 0.35));
            this.put(B, Lm, s, polygon(door, [], (z: number, y: number): number[] => [1.258, y, z], [-1.0, 0.0, 0.0]), PAINT.shade);
            const dt: number[][] = [];
            for (let k = 0; k < doorTop.length; k++) dt.push([s * 1.265, doorTop[k][1], doorTop[k][0]]);
            B.add(tubeFull(dt, 0.015, 7, 48, false), PAINT.strip);
            const hy: number[] = [1.74, 2.26];
            for (let q = 0; q < 2; q++) B.add(cyl(0.022, 0.1, 8, AX_Y).at(s * 1.282, hy[q], -6.485), PAINT.gear);
        }
        // spectacle plate, front face
        const front: number[][] = [[-1.33, 1.6], [1.33, 1.6]];
        for (let i = 0; i <= 24; i++) { const x = 1.33 - (2.66 * i) / 24.0; front.push([x, cabRoofY(x)]); }
        const spectacles: number[][][] = [ellipsePts(1.08, 3.1, 0.158, 0.158, 28), ellipsePts(-1.08, 3.1, 0.158, 0.158, 28)];
        B.add(polygon(front, spectacles, (x: number, y: number): number[] => [x, y, -4.3], [0.0, 0.0, 1.0]), PAINT.green);
        const sxs: number[] = [1.08, -1.08];
        for (let q = 0; q < 2; q++) {
            const sx = sxs[q];
            B.add(torus(0.166, 0.013, 8, 32, Math.PI * 2.0).at(sx, 3.1, -4.294), PAINT.rail);
            B.add(polygon(ellipsePts(sx, 3.1, 0.157, 0.157, 28), [], (x: number, y: number): number[] => [x, y, -4.312], [0.0, 0.0, 1.0]), PAINT.glass);
        }
        // roof, with rain strips
        B.add(surface((u: number, v: number): number[] => {
            const x = -1.39 + 2.78 * u;
            const z = -6.08 + 1.84 * v;
            const q = x / 1.39;
            return [x, 3.452 + 0.29 * Math.max(0.0, 1.0 - q * q) + 0.035, z];
        }, 28, 3, (x: number, y: number, z: number): number[] => [0.0, 1.0, 0.0]), PAINT.roof);
        const ez: number[] = [-6.08, -4.24];
        for (let e = 0; e < 2; e++) {
            const z = ez[e];
            const edge: number[][] = [];
            for (let i = 0; i <= 20; i++) { const x = -1.39 + (2.78 * i) / 20.0; const q = x / 1.39; edge.push([x, 3.466 + 0.29 * Math.max(0.0, 1.0 - q * q), z]); }
            B.add(tubeFull(edge, 0.027, 6, 40, false), PAINT.black);
        }
        for (let si = 0; si < 2; si++) {
            const s = si === 0 ? 1.0 : -1.0;
            B.add(rodBetween([s * 1.39, 3.47, -6.08], [s * 1.39, 3.47, -4.24], 0.028, 6), PAINT.black);
        }

        // rear drag beam, and the drawgear that couples the engine to its tender
        B.add(slab(-1.3, 1.3, 1.0, 1.5, -6.58, -6.42, 0.02, 2), PAINT.shade);
        B.add(slab(-1.25, 1.25, 1.568, 1.584, -7.04, -6.42, 0.004, 1), PAINT.plate);
        B.add(slab(-1.25, 1.25, 1.558, 1.572, -7.58, -7.02, 0.004, 1), PAINT.plate);
        const pins: number[] = [-1.16, -0.4, 0.4, 1.16];
        for (let q = 0; q < 4; q++) B.add(cyl(0.02, 0.18, 8, AX_X).at(pins[q], 1.575, -6.45), PAINT.gear);
        B.add(slab(-1.2, 1.2, 1.38, 1.55, -7.56, -6.56, 0.01, 1), PAINT.shade);
        B.add(slab(-0.5, 0.5, 0.9, 1.4, -7.58, -6.56, 0.02, 2), PAINT.shade);
        B.add(slab(-0.11, 0.11, 0.98, 1.1, -7.62, -6.5, 0.02, 1), PAINT.shade);
        const bx: number[] = [-0.84, 0.84];
        for (let q = 0; q < 2; q++) {
            const x = bx[q];
            B.add(cyl(0.09, 0.62, 14, AX_Z).at(x, 1.14, -6.86), PAINT.shade);
            B.add(cyl(0.15, 0.06, 18, AX_Z).at(x, 1.14, -7.18), PAINT.buffer);
            B.add(tubeFull([[x * 0.62, 1.02, -6.52], [x * 0.6, 0.62, -6.78], [x * 0.58, 0.56, -7.1], [x * 0.6, 0.78, -7.42], [x * 0.62, 1.02, -7.58]], 0.042, 8, 30, false), PAINT.matte);
        }
    }

    bufferBeam(B: Bucket, Lm: Bucket): void {
        const beam = lined(lampLit(PAINT.beam, 0.026), coordXY, 0.0, 1.13, 1.268, 0.135);
        B.add(slab(-1.335, 1.335, 0.935, 1.325, 6.34, 6.475, 0.012, 1), beam);
        this.plate(B, Lm, [0.19, 1.048, 6.478], [0.65, 1.048, 6.478], [0.65, 1.192, 6.478], [0.19, 1.192, 6.478], DECAL_BUFFER_NUM, lampLit(PAINT.beam, 0.026));
        // bolt heads along the top and bottom of the beam
        const by: number[] = [0.958, 1.303];
        for (let k = -12; k <= 12; k++) for (let q = 0; q < 2; q++) B.add(sphere(0.012, 6, 4).at(k * 0.108, by[q], 6.476), PAINT.dull);
        const bolts: number[][] = [[-0.12, -0.12], [0.12, -0.12], [-0.12, 0.12], [0.12, 0.12]];
        const hangerX: number[] = [1.062, 1.318];
        const ironBolts: number[][] = [[1.06, 6.31], [1.22, 6.3], [0.66, 6.12], [0.94, 6.1]];
        for (let si = 0; si < 2; si++) {
            const s = si === 0 ? 1.0 : -1.0;
            const x = s * 0.9;
            B.add(slab(x - 0.17, x + 0.17, 0.96, 1.3, 6.47, 6.505, 0.015, 1), lampLit(PAINT.black, 0.4));
            for (let q = 0; q < 4; q++) B.add(sphere(0.022, 6, 5).at(x + bolts[q][0], 1.13 + bolts[q][1], 6.51), PAINT.iron);
            B.add(locoAlong([[0.135, 6.5], [0.108, 6.54], [0.098, 6.62], [0.114, 6.63], [0.114, 6.655], [0.07, 6.66]], 24, 0.6).at(x, 1.13, 0.0), lampLit(PAINT.buffer, 0.4));
            B.add(cyl(0.062, 0.12, 14, AX_Z).at(x, 1.13, 6.7), PAINT.iron);
            // dark forged head, flat faced, with the greasy patch where the next vehicle bears on it
            B.add(locoAlong([[0.062, 6.735], [0.22, 6.74], [0.228, 6.756], [0.222, 6.768]], 36, 0.6).at(x, 1.13, 0.0), PAINT.buffer);
            B.add(locoAlong([[0.222, 6.768], [0.196, 6.782]], 36, 0.6).at(x, 1.13, 0.0), PAINT.buffer);
            B.add(locoAlong([[0.196, 6.782], [0.12, 6.788], [0.116, 6.787]], 36, 0.6).at(x, 1.13, 0.0), PAINT.buffer);
            B.add(locoAlong([[0.116, 6.787], [0.1, 6.789], [0.0, 6.791]], 36, 0.6).at(x, 1.13, 0.0), PAINT.bufferWorn);
            // marker lamp on its iron
            B.add(slabS(s * 0.98, s * 1.06, 1.32, 1.37, 6.38, 6.46), PAINT.black);
            B.add(locoAlong([[0.0, 6.36], [0.072, 6.37], [0.078, 6.5], [0.066, 6.512]], 18, 0.6).at(s * 1.02, 1.455, 0.0), PAINT.black);
            B.add(cyl(0.028, 0.05, 8, AX_Y).at(s * 1.02, 1.55, 6.43), PAINT.black);
            B.add(torus(0.064, 0.0065, 6, 24, Math.PI * 2.0).at(s * 1.02, 1.455, 6.51), PAINT.gear);
            Lm.add(locoAlong([[0.061, 6.508], [0.057, 6.522], [0.048, 6.533], [0.034, 6.542], [0.018, 6.547], [0.0, 6.549]], 24, 0.6).at(s * 1.02, 1.455, 0.0), new Style().with(CH_COLOR, [3.4, 2.25, 1.0]));
            // guard irons and front steps
            B.add(tube([[s * 0.76, 0.95, 5.63], [s * 0.76, 0.5, 5.67], [s * 0.76, 0.22, 5.6], [s * 0.76, 0.12, 5.52]], 0.03, 6), PAINT.black);
            const ty: number[] = [0.62, 0.9];
            for (let q = 0; q < 2; q++) B.add(slab(s * 1.04, s * 1.34, ty[q], ty[q] + 0.035, 6.0, 6.36, 0.01, 1), PAINT.black);
            for (let h = 0; h < 2; h++) {
                const xh = hangerX[h];
                const iron = extrudeSide([[6.02, 0.6], [6.24, 0.6], [6.32, 0.86], [6.375, 0.97], [6.375, 1.29], [6.16, 1.3], [6.12, 1.02], [6.02, 0.9]], s * xh - 0.016, s * xh + 0.016, 0.006, 1);
                B.add(iron, PAINT.black);
                for (let q = 0; q < 4; q++) B.add(sphere(0.018, 6, 4).at(s * (xh + (xh > 1.2 ? 0.018 : -0.018)), ironBolts[q][0], ironBolts[q][1]), PAINT.iron);
            }
            // a short gusset under the beam and a tie bar behind the lower tread hold the pair square
            B.add(slab(s * 1.07, s * 1.31, 1.08, 1.285, 6.19, 6.215, 0.004, 1), PAINT.black);
            B.add(rodBetween([s * 1.062, 0.66, 6.06], [s * 1.318, 0.66, 6.06], 0.017, 6), PAINT.black);
        }
        // draw hook, screw coupling and vacuum pipe
        B.add(extrudeSide([[6.46, 1.05], [6.58, 1.05], [6.66, 1.09], [6.68, 1.17], [6.62, 1.2], [6.6, 1.14], [6.55, 1.11], [6.46, 1.2]], -0.035, 0.035, 0.012, 1), lampLit(PAINT.black, 0.3));
        const links: number[][] = [[1.03, 6.62], [0.94, 6.62], [0.86, 6.6]];
        for (let q = 0; q < 3; q++) B.add(torus(0.055, 0.014, 6, 14, Math.PI * 2.0).ry(Math.PI / 2.0).at(0.0, links[q][0], links[q][1]), PAINT.iron);
        B.add(tube([[-0.36, 1.0, 6.46], [-0.38, 1.16, 6.56], [-0.4, 1.4, 6.57], [-0.46, 1.5, 6.53], [-0.52, 1.38, 6.52], [-0.52, 1.22, 6.53]], 0.033, 9), PAINT.matte);
        B.add(tube([[-0.2, 0.97, 6.46], [-0.22, 0.77, 6.55], [-0.29, 0.69, 6.53], [-0.35, 0.8, 6.49]], 0.028, 8), PAINT.matte);
    }

    headlamp(B: Bucket, Lm: Bucket): void {
        const hx = ANCHOR_HEADLAMP[0], hy = ANCHOR_HEADLAMP[1], hz = ANCHOR_HEADLAMP[2];
        B.add(locoAlong([[0.0, 6.6], [0.1, 6.61], [0.152, 6.655], [0.168, 6.69], [0.168, hz - 0.035], [0.182, hz - 0.03], [0.182, hz - 0.004], [0.156, hz - 0.002]], 36, 0.6).at(hx, hy, 0.0), PAINT.black);
        B.add(torus(0.155, 0.01, 8, 44, Math.PI * 2.0).at(hx, hy, hz - 0.004), PAINT.agedBrass);
        B.add(locoUp([[0.06, 0.0], [0.058, 0.07], [0.085, 0.085], [0.07, 0.11], [0.0, 0.13]], 16).at(hx, hy + 0.15, 6.72), PAINT.black);
        B.add(torus(0.07, 0.011, 6, 18, Math.PI).at(hx, hy + 0.24, 6.72), PAINT.gear);
        // a short solid pedestal bolted down on the beam: broad foot, two webbed cheeks and a saddle under the lamp
        B.add(slab(-0.23, 0.23, 1.318, 1.356, 6.3, 6.7, 0.01, 1), lampLit(PAINT.black, 0.3));
        const cz: number[] = [6.34, 6.68];
        for (let si = 0; si < 2; si++) {
            const s = si === 0 ? 1.0 : -1.0;
            const cheek = extrudeSide([[6.32, 1.35], [6.66, 1.35], [6.72, 1.56], [6.76, hy - 0.17], [6.58, hy - 0.17], [6.44, 1.6]], 0.082, 0.128, 0.012, 1);
            B.add(s > 0.0 ? cheek : cheek.mirrorX(), lampLit(PAINT.black, 0.3));
            for (let q = 0; q < 2; q++) B.add(sphere(0.018, 6, 4).at(s * 0.19, 1.36, cz[q]), PAINT.iron);
        }
        B.add(slab(-0.11, 0.11, 1.35, 1.66, 6.5, 6.64, 0.02, 1), lampLit(PAINT.black, 0.3));
        B.add(slab(-0.17, 0.17, hy - 0.19, hy - 0.155, 6.56, 6.8, 0.012, 1), PAINT.black);
        B.add(extrude([[-0.17, -0.155], [0.17, -0.155], [0.15, -0.1], [0.07, -0.15], [-0.07, -0.15], [-0.15, -0.1]], 0.05, 0.006, 1).at(hx, hy, 6.7), PAINT.black);
        Lm.add(locoAlong([[0.15, hz - 0.006], [0.14, hz + 0.017], [0.12, hz + 0.036], [0.09, hz + 0.052], [0.05, hz + 0.062], [0.0, hz + 0.065]], 44, 0.6).at(hx, hy, 0.0), new Style().with(CH_COLOR, [15.0, 11.2, 6.0]));
    }
}

function locoFaceZ(door: number[][], x: number, y: number): number {
    const r = Math.sqrt(x * x + y * y);
    for (let i = 3; i < door.length - 1; i++) {
        const r0 = door[i][0], z0 = door[i][1], r1 = door[i + 1][0], z1 = door[i + 1][1];
        if (r <= r0 && r >= r1) return z0 + ((r0 - r) / (r0 - r1)) * (z1 - z0);
    }
    return 5.87;
}

function locoSoot(recipe: Style): Style {
    const c = recipe.color();
    const c0 = c[0], c1 = c[1], c2 = c[2];
    return recipe.withFn(CH_COLOR, (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => {
        const k = 1.0 - 0.55 * Math.max(0.0, Math.min(1.0, (y - 3.0) / 0.4)) * Math.max(0.0, 1.0 - Math.abs(z - 3.6) / 2.6);
        return [c0 * k + (1.0 - k) * 0.006, c1 * k + (1.0 - k) * 0.006, c2 * k + (1.0 - k) * 0.006];
    });
}

function locoPanelBand(zb: number, half: number): Style {
    return PAINT.green.withFn(CH_PANEL, (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number[] => [z - zb, 0.0, half, 9.0]);
}

function locoBelLoop(zb: number, dz: number, grow: number): number[][] {
    const out: number[][] = [];
    for (let k = 0; k < belpaireSection.length; k++) {
        out.push([belpaireSection[k][0] * (1.0 + grow), 2.45 + (belpaireSection[k][1] - 2.45) * (1.0 + grow), zb + dz]);
    }
    return out;
}

function locoRailX(z: number): number {
    if (z > -1.9) {
        const m = Math.max(locoBoilerRadius(z), z > 3.7 ? 0.832 : 0.0);
        return Math.sqrt(Math.max(0.1, m * m - 0.1)) + 0.085;
    }
    return 0.965;
}

function locoCabWin(o: number): number[][] {
    return roundedRect(-4.72, 3.07, 0.42 + o * 2.0, 0.4 + o * 2.0, 0.09 + o, 6);
}

function locoDriver(main: boolean): Bucket {
    const b = paintBucket();
    spokedWheel(b, DRIVER_RADIUS, 1.0, 18, true, LEFT_PHASE, CRANK, main ? 1.082 : 0.985, main ? 0.74 : 0.56, 64, PAINT.gear);
    spokedWheel(b, DRIVER_RADIUS, -1.0, 18, true, RIGHT_PHASE, CRANK, main ? 1.082 : 0.985, main ? 0.74 : 0.56, 64, PAINT.gear);
    axle(b);
    return b;
}

function locoBogie(): Bucket {
    const b = paintBucket();
    spokedWheel(b, BOGIE_WHEEL_RADIUS, 1.0, 9, false, 0.0, 0.0, 0.0, 0.0, 40, PAINT.gear);
    spokedWheel(b, BOGIE_WHEEL_RADIUS, -1.0, 9, false, 0.0, 0.0, 0.0, 0.0, 40, PAINT.gear);
    axle(b);
    return b;
}

/** Coupling rod: all three pins move on equal circles, so it only translates. */
function locoCoupling(s: number): Bucket {
    const b = paintBucket();
    const x = s * LOCO_COUPLING_X;
    const z0 = DRIVERS[2], z1 = DRIVERS[0];
    b.add(slab(x - 0.026, x + 0.026, AY - 0.058, AY + 0.058, z0, z1, 0.016, 2), PAINT.steel);
    b.add(slab(x + s * 0.022, x + s * 0.0285, AY - 0.026, AY + 0.026, z0 + 0.16, z1 - 0.16, 0.002, 1), PAINT.iron);
    for (let k = 0; k < 3; k++) {
        const z = DRIVERS[k];
        b.add(cyl(0.103, 0.07, 22, AX_X).at(x, AY, z), PAINT.steel);
        b.add(torus(0.06, 0.012, 6, 20, Math.PI * 2.0).ry(Math.PI / 2.0).at(x + s * 0.037, AY, z), PAINT.brass);
        b.add(cyl(0.022, 0.05, 6, AX_Y).at(x, AY + 0.115, z), PAINT.brass);
    }
    return b;
}

/** Connecting rod, drawn along +z from the big end. */
function locoConnecting(s: number): Bucket {
    const b = paintBucket();
    const taper: number[][] = [[0.0, -0.088], [MAIN_ROD, -0.062], [MAIN_ROD, 0.062], [0.0, 0.088]];
    b.add(extrudeSide(taper, -0.03, 0.03, 0.014, 1), PAINT.steel);
    const flute: number[][] = [[0.3, -0.036], [MAIN_ROD - 0.25, -0.022], [MAIN_ROD - 0.25, 0.022], [0.3, 0.036]];
    b.add(extrudeSide(flute, s * 0.027, s * 0.0325, 0.0, 1), PAINT.iron);
    b.add(cyl(0.128, 0.075, 24, AX_X), PAINT.steel);
    b.add(torus(0.07, 0.015, 6, 22, Math.PI * 2.0).ry(Math.PI / 2.0).at(s * 0.04, 0.0, 0.0), PAINT.brass);
    b.add(slab(-0.036, 0.036, -0.07, 0.07, 0.09, 0.22, 0.016, 1), PAINT.steel);
    b.add(cyl(0.082, 0.07, 20, AX_X).at(0.0, 0.0, MAIN_ROD), PAINT.steel);
    b.add(cyl(0.03, 0.09, 10, AX_X).at(s * 0.012, 0.0, MAIN_ROD), PAINT.iron);
    b.add(cyl(0.02, 0.05, 6, AX_Y).at(0.0, 0.135, 0.0), PAINT.brass);
    return b;
}

/** Crosshead and piston rod, origin at the gudgeon pin. */
function locoCrosshead(s: number): Bucket {
    const b = paintBucket();
    const x = s * LOCO_CYL_X;
    const dys: number[] = [-0.112, 0.112];
    for (let q = 0; q < 2; q++) { const dy = dys[q]; b.add(slab(x - 0.03, x + 0.072, dy - 0.022, dy + 0.022, -0.2, 0.2, 0.008, 1), PAINT.steel); }
    b.add(slab(x + s * 0.002, x + s * 0.068, -0.1, 0.1, -0.13, 0.16, 0.02, 2), PAINT.iron);
    b.add(cyl(0.055, 0.2, 14, AX_X).at(x - s * 0.03, 0.0, 0.0), PAINT.steel);
    b.add(cyl(0.03, 0.03, 8, AX_X).at(x + s * 0.078, 0.0, 0.0), PAINT.brass);
    b.add(cyl(0.07, 0.16, 14, AX_Z).at(x, 0.0, 0.2), PAINT.iron);
    b.add(cyl(0.043, 1.4, 14, AX_Z).at(x, 0.0, 0.96), PAINT.steel);
    return b;
}

/** The engine's meshes, as golden-line's buildLoco returns them (before the occlusion bake). */
export function buildLoco(): LocoMeshes {
    const lb = new LocoBuilder();
    const B = paintBucket();
    const Lm = lampBucket();
    lb.frames(B, Lm);
    lb.runningPlate(B, Lm);
    lb.splashers(B, Lm);
    lb.cylinders(B, Lm);
    lb.bogieFrame(B, Lm);
    lb.smokebox(B, Lm);
    lb.chimney(B, Lm);
    lb.boiler(B, Lm);
    lb.fittings(B, Lm);
    lb.cab(B, Lm);
    lb.bufferBeam(B, Lm);
    lb.headlamp(B, Lm);

    const out = new LocoMeshes();
    out.body = B;
    out.lamps = Lm;
    out.driver = locoDriver(false);
    out.driverMain = locoDriver(true);
    out.bogie = locoBogie();
    for (let k = 0; k < 2; k++) {
        const rod = new LocoRod();
        rod.s = k === 0 ? 1.0 : -1.0;
        rod.phase = k === 0 ? LEFT_PHASE : RIGHT_PHASE;
        rod.coupling = locoCoupling(rod.s);
        rod.connecting = locoConnecting(rod.s);
        rod.crosshead = locoCrosshead(rod.s);
        out.rods.push(rod);
    }
    return out;
}
