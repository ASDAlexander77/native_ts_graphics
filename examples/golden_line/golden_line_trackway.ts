// The Golden Line's permanent way: a port of golden-line's src/structures/trackway.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
// Per 200 m chunk a ragged ballast shoulder and two flat-bottomed rails with fishplates every rail
// length (one mesh), timber sleepers with baseplates (instanced), and a window of loose crushed stones
// around any camera that gets down close to the line. Geometry only: golden_line_structures.ts draws it.

import { Terrain, Track, hashFloat, hypot2, CHUNK_LEN } from "./golden_line_world";
import {
    SkWriter, SkGround, SkLine, skBuiltWriter, skPaint, skLineAt, skHorizonTan, skTunnelDepth, skOnBridge,
    skMatRotY, skComposeInto, skAtan, RAIL_CENTRE, SLEEPER_TOP, SKIP_TOP, SKIP_BOTTOM,
    KIND_SLEEPER, KIND_RUST, KIND_STONE,
} from "./golden_line_structkit";

export const TW_SLEEPER_SPACING = 0.65;
export const TW_SLEEPERS_PER_SLOT: int = 340;
const BALLAST_STEP = 1.25;
const RAIL_STEP = 2.5;
export const TW_RAIL_JOINT = 18.3;      // train/consist.js's RAIL_JOINT

// loose stones near the camera
export const TW_CELL = 2.0;             // metres of line per cell
export const TW_CELLS: int = 34;
export const TW_PER_CELL: int = 150;

// ballast cross-section (d, height relative to the rail head), toe to toe
const SECTION_COLS: int = 12;
function twSectionD(i: int): number {
    const v: number[] = [-3.25, -2.74, -2.24, -1.82, -1.36, -0.45, 0.45, 1.36, 1.82, 2.24, 2.74, 3.25];
    return v[i];
}
function twSectionY(i: int): number {
    const v: number[] = [-0.87, -0.742, -0.50, -0.278, -0.222, -0.214, -0.214, -0.222, -0.278, -0.50, -0.742, -0.87];
    return v[i];
}
function twJitterD(i: int): number {
    const v: number[] = [0.46, 0.34, 0.2, 0.1, 0.03, 0.0, 0.0, 0.03, 0.1, 0.2, 0.34, 0.46];
    return v[i];
}
function twJitterY(i: int): number {
    const v: number[] = [0.02, 0.075, 0.07, 0.035, 0.008, 0.006, 0.006, 0.008, 0.035, 0.07, 0.075, 0.02];
    return v[i];
}

export function twBallastHeightAt(d: number): number {
    for (let i = 0; i < SECTION_COLS - 1; i++) {
        const a = twSectionD(i), ya = twSectionY(i), b = twSectionD(i + 1), yb = twSectionY(i + 1);
        if (d >= a && d <= b) {
            return ya + ((yb - ya) * (d - a)) / (b - a);
        }
    }
    return -0.87;
}

// flat-bottomed rail, half profile (x from the rail centre, y from the running surface)
const PROFILE_N: int = 11;
function twProfile(i: int, k: int): number {
    const v: number[] = [
        0.0, 0.0, 0.021, -0.0012, 0.0315, -0.0052, 0.0362, -0.0135, 0.0362, -0.040, 0.021, -0.050,
        0.0095, -0.059, 0.0085, -0.128, 0.022, -0.141, 0.068, -0.1495, 0.070, -0.159,
    ];
    return v[i * 2 + k];
}

/** One strip of a rail's section: from a to b, its kind and the normals at its two edges. */
@final
class RailSeg {
    ax = 0.0;
    ay = 0.0;
    bx = 0.0;
    by = 0.0;
    kind: int = 0;
    nax = 0.0;
    nay = 0.0;
    nbx = 0.0;
    nby = 0.0;
    i: int = 0;
    sign = 0.0;
    flatX = 0.0;
    flatY = 0.0;
    hasFlat = false;
}

function twAvg(ux: number, uy: number, vx: number, vy: number, out: number[]): void {
    const x = ux + vx, y = uy + vy;
    let l = hypot2(x, y);
    if (l == 0.0) {
        l = 1.0;
    }
    out[0] = x / l;
    out[1] = y / l;
}

/** The strips of one rail; inner: the sign of local x on its gauge face. */
function twRailSegments(inner: number): RailSeg[] {
    const segs: RailSeg[] = [];
    for (let si = 0; si < 2; si++) {
        const sign = si == 0 ? 1.0 : -1.0;
        for (let i = 0; i < PROFILE_N - 1; i++) {
            const s = new RailSeg();
            s.ax = twProfile(i, 0) * sign;
            s.ay = twProfile(i, 1);
            s.bx = twProfile(i + 1, 0) * sign;
            s.by = twProfile(i + 1, 1);
            // the rounded crown is worn bright; the gauge face is polished by the flanges, the outer face
            // weathered; 6: the thin web, always in the shade of the head
            let kind: int = i >= 4 && i <= 6 ? 6 : 2;
            if (i < 3) {
                kind = 1;
            } else if (i == 3) {
                kind = sign == inner ? 4 : 5;
            }
            const dx = s.bx - s.ax, dy = s.by - s.ay;
            let l = hypot2(dx, dy);
            if (l == 0.0) {
                l = 1.0;
            }
            let nx = -dy / l, ny = dx / l;
            if (nx * sign < 0.0 || (Math.abs(nx) < 1e-6 && ny < 0.0)) {
                nx = -nx;
                ny = -ny;
            }
            if (i == 0) {
                ny = Math.abs(ny);
            }
            s.kind = kind;
            s.nax = nx;
            s.nay = ny;
            s.nbx = nx;
            s.nby = ny;
            s.i = i;
            s.sign = sign;
            segs.push(s);
        }
    }
    // round the crown: average normals across the first three segments of each side
    const avg: number[] = [0.0, 0.0];
    for (let q = 0; q < segs.length; q++) {
        if (segs[q].i > 2) {
            continue;
        }
        const i = segs[q].i, sign = segs[q].sign;
        const flatX = segs[q].nax, flatY = segs[q].nay;
        if (i == 0) {
            segs[q].nax = 0.0;
            segs[q].nay = 1.0;
        } else {
            const p = twFindSeg(segs, sign, i - 1);
            const px = segs[p].hasFlat ? segs[p].flatX : segs[p].nbx;
            const py = segs[p].hasFlat ? segs[p].flatY : segs[p].nby;
            twAvg(flatX, flatY, px, py, avg);
            segs[q].nax = avg[0];
            segs[q].nay = avg[1];
        }
        const nxt = twFindSeg(segs, sign, i + 1);
        if (nxt >= 0 && i < 2) {
            twAvg(flatX, flatY, segs[nxt].nax, segs[nxt].nay, avg);
            segs[q].nbx = avg[0];
            segs[q].nby = avg[1];
        } else {
            segs[q].nbx = flatX;
            segs[q].nby = flatY;
        }
        segs[q].flatX = flatX;
        segs[q].flatY = flatY;
        segs[q].hasFlat = true;
    }
    return segs;
}

function twFindSeg(segs: RailSeg[], sign: number, i: int): int {
    for (let q = 0; q < segs.length; q++) {
        if (segs[q].sign == sign && segs[q].i == i) {
            return q;
        }
    }
    return -1;
}

// ---------------------------------------------------------------- prefabs

export function twSleeperPrefab(): SkWriter {
    const w = skBuiltWriter();
    const top = SLEEPER_TOP, bottom = SLEEPER_TOP - 0.135;
    skPaint(w, KIND_SLEEPER, 0x3d3027, 0, 5);
    w.hexa(twRing(1.28, 0.128, bottom), twRing(1.28, 0.128, top - 0.022), SKIP_TOP | SKIP_BOTTOM);
    w.hexa(twRing(1.28, 0.128, top - 0.022), twRing(1.263, 0.106, top), SKIP_BOTTOM);
    return w;
}

function twRing(hx: number, hz: number, y: number): number[] {
    return [-hx, y, -hz, hx, y, -hz, hx, y, hz, -hx, y, hz];
}

export function twFittingsPrefab(): SkWriter {
    const w = skBuiltWriter();
    const top = SLEEPER_TOP;
    for (let r = 0; r < 2; r++) {
        const rail = r == 0 ? -RAIL_CENTRE : RAIL_CENTRE;
        skPaint(w, KIND_RUST, 0x4a2f20, 0, 0);
        w.cube(rail, top + 0.0045, 0.0, 0.34, 0.013, 0.19, SKIP_BOTTOM);
        for (let si = 0; si < 2; si++) {
            const side = si == 0 ? -1.0 : 1.0;
            // the sprung clip bearing on the rail foot, and its two coach screws
            w.cube(rail + side * 0.087, top + 0.024, 0.0, 0.045, 0.028, 0.085, SKIP_BOTTOM);
            for (let zi = 0; zi < 2; zi++) {
                const z = zi == 0 ? -0.055 : 0.055;
                w.cylinder(rail + side * 0.132, top + 0.008, z, 0.019, 0.017, 0.02, 6, true, false, false, 0.0);
                w.cylinder(rail + side * 0.132, top + 0.028, z, 0.01, 0.008, 0.016, 5, true, false, false, 0.0);
            }
        }
    }
    return w;
}

/** A lopsided octahedron: a broken chip of granite. */
export function twStonePrefab(): SkWriter {
    const w = skBuiltWriter();
    skPaint(w, KIND_STONE, 0x82776a, 0, 0);
    const v: number[] = [1.05, 0.05, 0.1, -0.9, -0.05, -0.12, 0.12, 0.66, -0.08, -0.05, -0.6, 0.05, 0.1, 0.08, 0.86, -0.14, -0.02, -0.98];
    const faces: int[] = [0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5];
    for (let f = 0; f < 8; f++) {
        const a = faces[f * 3], b = faces[f * 3 + 1], c = faces[f * 3 + 2];
        const e1x = v[b * 3] - v[a * 3], e1y = v[b * 3 + 1] - v[a * 3 + 1], e1z = v[b * 3 + 2] - v[a * 3 + 2];
        const e2x = v[c * 3] - v[a * 3], e2y = v[c * 3 + 1] - v[a * 3 + 1], e2z = v[c * 3 + 2] - v[a * 3 + 2];
        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        let l = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (l == 0.0) {
            l = 1.0;
        }
        const inv = 1.0 / l;
        nx *= inv;
        ny *= inv;
        nz *= inv;
        const cx = v[a * 3] + v[b * 3] + v[c * 3];
        const cy = v[a * 3 + 1] + v[b * 3 + 1] + v[c * 3 + 1];
        const cz = v[a * 3 + 2] + v[b * 3 + 2] + v[c * 3 + 2];
        if (nx * cx + ny * cy + nz * cz < 0.0) {
            nx = -nx;
            ny = -ny;
            nz = -nz;
        }
        w.poly([v[a * 3], v[a * 3 + 1], v[a * 3 + 2], v[b * 3], v[b * 3 + 1], v[b * 3 + 2], v[c * 3], v[c * 3 + 1], v[c * 3 + 2]],
            nx, ny, nz,
            [v[a * 3] * 0.05, v[a * 3 + 2] * 0.05, v[b * 3] * 0.05, v[b * 3 + 2] * 0.05, v[c * 3] * 0.05, v[c * 3 + 1] * 0.05]);
    }
    return w;
}

// ---------------------------------------------------------------- the ribbon of a chunk

/** Append one vertex of the ribbon: aTrack (kind, horizon, tunnel, d) and aSide (ox, oz). */
function twPush(w: SkWriter, x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number,
    kind: number, horizon: number, tunnel: number, d: number, ox: number, oz: number): void {
    w.cur[0] = kind;
    w.cur[1] = horizon;
    w.cur[2] = tunnel;
    w.cur[3] = d;
    w.cur[4] = ox;
    w.cur[5] = oz;
    // (the ribbon is written with no frame pushed: vert stores the values as given)
    w.vert(x, y, z, nx, ny, nz, u, v);
}

function twHorizonAt(keys: number[], z0: number, z: number): number {
    const f = Math.min(9.999, Math.max(0.0, ((z - z0) / CHUNK_LEN) * 10.0));
    const k: int = Math.floor(f);
    return keys[k] + (keys[k + 1] - keys[k]) * (f - k);
}

/** Baked skyline at rail level every 20 m; on bridges the ground strip below does not apply. */
function twHorizonKeys(terrain: Terrain, g: SkGround): number[] {
    const keys: number[] = [];
    const track = terrain.track;
    for (let k = 0; k <= 10; k++) {
        const z = g.z0 + (k / 10.0) * CHUNK_LEN;
        keys.push(skOnBridge(terrain, z) ? skHorizonTan(terrain, track.X(z), track.Y(z), z) : g.horizon(0.0, z));
    }
    return keys;
}

/** The ballast and rails of a chunk, chunk-local z: aTrack (4) + aSide (2) per vertex. */
export function twBuildRibbon(terrain: Terrain, g: SkGround): SkWriter {
    const track = terrain.track;
    const z0 = g.z0;
    const rows: int = Math.floor(CHUNK_LEN / BALLAST_STEP + 0.5) + 1;
    const s0 = track.sOfZ(z0);
    const sBase = Math.floor(s0 / 65.0) * 65.0;
    const sJoint = Math.floor(s0 / TW_RAIL_JOINT) * TW_RAIL_JOINT;
    const keys = twHorizonKeys(terrain, g);

    const w = new SkWriter(6);
    const cols = SECTION_COLS;
    const firstIndex = w.count;
    const ringD: number[] = [];
    const ringY: number[] = [];
    for (let i = 0; i < cols; i++) {
        ringD.push(0.0);
        ringY.push(0.0);
    }
    const f = new SkLine();
    for (let j = 0; j < rows; j++) {
        const z = z0 + j * BALLAST_STEP;
        skLineAt(track, z, f);
        const s = track.sOfZ(z);
        const absRow: int = Math.floor(z / BALLAST_STEP + 0.5);
        const horizon = twHorizonAt(keys, z0, z);
        const tunnel = skTunnelDepth(terrain, z);
        for (let i = 0; i < cols; i++) {
            ringD[i] = twSectionD(i) + (hashFloat(absRow, i, 71) - 0.5) * twJitterD(i);
            ringY[i] = twSectionY(i) + (hashFloat(absRow, i, 72) - 0.5) * twJitterY(i);
        }
        for (let i = 0; i < cols; i++) {
            const ia = i - 1 < 0 ? 0 : i - 1, ib = i + 1 > cols - 1 ? cols - 1 : i + 1;
            const dd = ringD[ib] - ringD[ia], dy = ringY[ib] - ringY[ia];
            let l = hypot2(dd, dy);
            if (l == 0.0) {
                l = 1.0;
            }
            const nd = -dy / l, ny = dd / l;
            const d = ringD[i], y = ringY[i];
            twPush(w, f.x + f.sx * d, f.y + y, z - z0 + f.sz * d, f.sx * nd, ny, f.sz * nd, s - sBase, d, 0.0, horizon, tunnel, d, 0.0, 0.0);
        }
    }
    for (let j = 0; j < rows - 1; j++) {
        for (let i = 0; i < cols - 1; i++) {
            const a = firstIndex + j * cols + i, b = a + cols, c = a + 1, e = b + 1;
            w.tri(a, b, c);
            w.tri(c, b, e);
        }
    }

    // rails
    const railRows: int = Math.floor(CHUNK_LEN / RAIL_STEP + 0.5) + 1;
    const rx: number[] = [], ry: number[] = [], rz: number[] = [], rsx: number[] = [], rsz: number[] = [];
    const rs: number[] = [], rh: number[] = [], rt: number[] = [];
    for (let j = 0; j < railRows; j++) {
        const z = z0 + j * RAIL_STEP;
        skLineAt(track, z, f);
        rx.push(f.x);
        ry.push(f.y);
        rz.push(f.z);
        rsx.push(f.sx);
        rsz.push(f.sz);
        rs.push(track.sOfZ(z) - sJoint);
        rh.push(twHorizonAt(keys, z0, z));
        rt.push(skTunnelDepth(terrain, z));
    }
    for (let r = 0; r < 2; r++) {
        const centre = r == 0 ? -RAIL_CENTRE : RAIL_CENTRE;
        // rail at -x: gauge face toward +x
        const segs = twRailSegments(r == 0 ? 1.0 : -1.0);
        for (let q = 0; q < segs.length; q++) {
            const start = w.count;
            const vLen = segs[q].i * 0.03;
            for (let j = 0; j < railRows; j++) {
                for (let end = 0; end < 2; end++) {
                    const px = end == 1 ? segs[q].bx : segs[q].ax, py = end == 1 ? segs[q].by : segs[q].ay;
                    const nx = end == 1 ? segs[q].nbx : segs[q].nax, ny = end == 1 ? segs[q].nby : segs[q].nay;
                    const d = centre + px;
                    twPush(w, rx[j] + rsx[j] * d, ry[j] + py, rz[j] - z0 + rsz[j] * d, rsx[j] * nx, ny, rsz[j] * nx, rs[j], vLen + end * 0.03,
                        segs[q].kind, rh[j], rt[j], d, rsx[j] * px, rsz[j] * px);
                }
            }
            // choose the winding once for the whole strip from its first quad
            const before = w.idx.length;
            w.orientedTri(start, start + 2, start + 1);
            const flipped = w.idx[before + 1] != start + 2;
            for (let k = 0; k < 3; k++) {
                w.idx.pop();
            }
            for (let j = 0; j < railRows - 1; j++) {
                const a = start + j * 2, b = a + 2;
                if (!flipped) {
                    w.tri(a, b, a + 1);
                    w.tri(a + 1, b, b + 1);
                } else {
                    w.tri(a, a + 1, b);
                    w.tri(a + 1, b + 1, b);
                }
            }
        }
    }

    // fishplates and bolts at every joint
    const s1 = track.sOfZ(z0 + CHUNK_LEN);
    for (let k: int = Math.ceil(s0 / TW_RAIL_JOINT); k * TW_RAIL_JOINT < s1; k++) {
        const z = track.zOfS(k * TW_RAIL_JOINT);
        skLineAt(track, z, f);
        const horizon = twHorizonAt(keys, z0, z), tunnel = skTunnelDepth(terrain, z);
        w.push(skMatRotY(f.heading, f.x, f.y, z - z0));
        for (let r = 0; r < 2; r++) {
            const centre = r == 0 ? -RAIL_CENTRE : RAIL_CENTRE;
            for (let si = 0; si < 2; si++) {
                const side = si == 0 ? -1.0 : 1.0;
                w.cur[0] = 3.0;
                w.cur[1] = horizon;
                w.cur[2] = tunnel;
                w.cur[3] = centre;
                w.cur[4] = 0.0;
                w.cur[5] = 0.0;
                const x = centre + side * 0.0185;
                w.cube(x, -0.0945, 0.0, 0.017, 0.07, 0.46, 0);
                for (let b = 0; b < 4; b++) {
                    const dz = b == 0 ? -0.165 : b == 1 ? -0.062 : b == 2 ? 0.062 : 0.165;
                    w.cube(centre + side * 0.033, -0.094, dz, 0.016, 0.03, 0.03, 0);
                }
            }
        }
        w.pop();
    }
    return w;
}

// ---------------------------------------------------------------- sleepers

/**
 * The sleepers of a chunk: their matrices (16 floats each, chunk-local z) and data (seed, horizon,
 * tunnel, tint) into float32 arrays sized for TW_SLEEPERS_PER_SLOT. Returns how many.
 */
export function twFillSleepers(terrain: Terrain, g: SkGround, matrices: f32[], data: f32[]): int {
    const track = terrain.track;
    const z0 = g.z0;
    const s0 = track.sOfZ(z0), s1 = track.sOfZ(z0 + CHUNK_LEN);
    let n = 0;
    let horizon = 0.0;
    let lastKey = -1;
    const f = new SkLine();
    for (let k: int = Math.ceil(s0 / TW_SLEEPER_SPACING); k * TW_SLEEPER_SPACING < s1 && n < TW_SLEEPERS_PER_SLOT; k++) {
        const z = track.zOfS(k * TW_SLEEPER_SPACING);
        skLineAt(track, z, f);
        const key: int = Math.floor((z - z0) / 20.0);
        if (key != lastKey) {
            lastKey = key;
            horizon = skOnBridge(terrain, z) ? skHorizonTan(terrain, f.x, f.y, z) : g.horizon(0.0, z);
        }
        const r1 = hashFloat(k, 81, 0), r2 = hashFloat(k, 82, 0), r3 = hashFloat(k, 83, 0);
        skComposeInto(matrices, n * 16, f.x, f.y + (r3 - 0.5) * 0.008, z - z0,
            -skAtan(f.slopeY), f.heading + (r1 - 0.5) * 0.034, (r2 - 0.5) * 0.006, 1.0, 1.0, 1.0);
        data[n * 4] = hashFloat(k, 84, 0);
        data[n * 4 + 1] = horizon;
        data[n * 4 + 2] = skTunnelDepth(terrain, z);
        data[n * 4 + 3] = r1;
        n++;
    }
    return n;
}

// ---------------------------------------------------------------- loose stones

/** Fill cell `cell` of the stone window into slot `slotIndex`, positions relative to anchorZ. */
export function twFillStoneCell(terrain: Terrain, slotIndex: int, cell: int, anchorZ: number, matrices: f32[], data: f32[]): void {
    const track = terrain.track;
    const base = slotIndex * TW_PER_CELL;
    const sStart = cell * TW_CELL;
    const z = track.zOfS(sStart + TW_CELL * 0.5);
    const tunnel = skTunnelDepth(terrain, z);
    const bridge = skOnBridge(terrain, z);
    const f0 = new SkLine();
    const f1 = new SkLine();
    skLineAt(track, track.zOfS(sStart), f0);
    skLineAt(track, track.zOfS(sStart + TW_CELL), f1);
    const horizon = skHorizonTan(terrain, f0.x, f0.y, f0.z);
    for (let k = 0; k < TW_PER_CELL; k++) {
        const t = hashFloat(cell, k, 1);
        // most stones lie on the shoulders; some sit in the cribs between sleepers
        const crib = k < TW_PER_CELL * 0.27;
        let d = 0.0;
        let s = sStart + t * TW_CELL;
        if (crib) {
            const bay = Math.floor(s / TW_SLEEPER_SPACING);
            s = (bay + 0.5 + (hashFloat(cell, k, 2) - 0.5) * 0.46) * TW_SLEEPER_SPACING;
            d = (hashFloat(cell, k, 3) - 0.5) * 2.6;
        } else {
            const wing = hashFloat(cell, k, 4) < 0.5 ? -1.0 : 1.0;
            d = wing * (1.33 + Math.pow(hashFloat(cell, k, 3), 1.15) * (bridge ? 1.6 : 1.95));
        }
        const u = (s - sStart) / TW_CELL;
        const x = f0.x + (f1.x - f0.x) * u, y = f0.y + (f1.y - f0.y) * u, zz = f0.z + (f1.z - f0.z) * u;
        const h5 = hashFloat(cell, k, 5);
        const radius = 0.017 + h5 * h5 * 0.034;
        const ground = twBallastHeightAt(d);
        const yy = Math.max(ground, Math.abs(d) > 2.8 ? -0.79 : -9.0) + radius * (crib ? 0.1 : 0.28);
        skComposeInto(matrices, (base + k) * 16, x + f0.sx * d, y + yy, zz + f0.sz * d - anchorZ,
            (hashFloat(cell, k, 6) - 0.5) * 1.1, hashFloat(cell, k, 7) * Math.PI * 2.0, (hashFloat(cell, k, 8) - 0.5) * 1.1,
            radius * (0.8 + hashFloat(cell, k, 9) * 0.5), radius * (0.62 + hashFloat(cell, k, 10) * 0.5), radius * (0.8 + hashFloat(cell, k, 11) * 0.5));
        data[(base + k) * 4] = hashFloat(cell, k, 12);
        data[(base + k) * 4 + 1] = horizon;
        data[(base + k) * 4 + 2] = tunnel;
        data[(base + k) * 4 + 3] = hashFloat(cell, k, 13);
    }
}
