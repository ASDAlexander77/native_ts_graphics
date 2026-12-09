// The Golden Line's tunnel portals. A port of the portal half of golden-line's src/structures/tunnel.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)): cut-stone
// portals set exactly into the cut in the terrain mesh, battered wing walls that face the sides of the
// approach cutting, rock breaking out of the cutting, ivy, turf, scrub and the long grass of its banks.
// The rocks are three.js r187's IcosahedronGeometry(1, 1) (MIT License, Copyright (c) 2010-2025 three.js
// authors), its triangles rebuilt here as PolyhedronGeometry makes them.
//
// Everything is authored in (lateral u, height v, distance ww out of the face) and bent onto the line as
// it is written; the meshes come out as the original's do, in the same order, to the bit.

import { World, hashFloat, hypot2, hypot3, toInt32, linearFromHex, terrainColumns } from "./golden_line_world";
import { SkWriter, skHorizonTan, skSin, skCos, skExp } from "./golden_line_structkit";

const PT_R = 5.0;               // TUNNEL_HALF_W
const PT_SPRING = 3.0;          // TUNNEL_SPRING
const PT_FRONT = 0.55;          // facade front, metres out from the cut
const PT_BACK = -1.05;          // facade back, buried in the hill
const PT_EDGE = 9.95;           // half width; the terrain mesh is cut within 9 m of the line
const PT_PORTAL_WALL = 0.3;     // a wall like any other to the masonry shader, with fainter lime runs
const PT_WARMTH = 0.78;
const PT_LIFT = 0.24;
const PT_UNSET = NaN;

/** The portal's meshes: masonry (aStone 4 + aWall 3), ivy and scrub (aLeaf 2), turf (aTurf 2), two banks of grass (aStraw 4). */
@final
export class PortalBuild {
    masonry: SkWriter = new SkWriter(7);
    ivy: SkWriter = new SkWriter(2);
    turf: SkWriter = new SkWriter(2);
    scrub: SkWriter = new SkWriter(2);
    // s = -1, then s = +1
    banks: SkWriter[] = [];
}

/** Builds the portal at zp (out = -1: the way in at spanA, +1: the way out at spanB) of tunnel segment segIndex. */
export function buildPortal(world: Shared<World>, segIndex: int, zp: number, out: number, zRef: number): PortalBuild {
    const b = new PtBuilder(world, segIndex, zp, out, zRef);
    return b.build();
}

/** The portal buildPortal builds, a part a step (PtBuilder.step), so that it can be spread over frames. */
export function portalBuilder(world: Shared<World>, segIndex: int, zp: number, out: number, zRef: number): PtBuilder {
    return new PtBuilder(world, segIndex, zp, out, zRef);
}

// the lateral stations of the terrain mesh near the line (world/chunk.js)
function ptTerrainCol(i: int): number {
    return i == 0 ? 3.1 : i == 1 ? 3.8 : i == 2 ? 4.6 : i == 3 ? 5.5 : i == 4 ? 6.6 : i == 5 ? 7.8 : i == 6 ? 9.0 : 10.15;
}
const PT_COLS: int = 8;

function ptRound(x: number): int {
    const r: int = Math.floor(x + 0.5);
    return r;
}

/** JavaScript's `x || d` of a number. */
function ptOr(x: number, d: number): number {
    return x == 0.0 || x != x ? d : x;
}

function ptSet(x: number): boolean {
    return x == x;
}

function ptF32(v: number): number {
    const f: f32 = v;
    const back: number = f;
    return back;
}

function ptLiftAt(ww: number): number {
    return PT_LIFT * Math.min(1.0, (19.5 - ww) / 4.0);
}

/** Height of the wing-wall coping `ww` metres out from a portal; past the walls' end there is none. */
function ptCopingAt(ww: number): number {
    return ww < 19.6 ? 11.3 - 10.2 * Math.pow(Math.min(1.0, Math.max(0.0, ww / 18.5)), 0.9) : -9.0;
}

/** The colours of late-summer grass (STRAWS): set k's pair p, root (end 0) or tip (end 1), linear, into out. */
function ptStrawCount(set: int): int {
    return set == 0 ? 3 : 2;
}
function ptStrawHex(set: int, pair: int, end: int): int {
    const hex: int[] = [
        0x4a3b16, 0xd9b766, 0x55461a, 0xc9a04a, 0x453513, 0xe4c880,     // straw
        0x33230d, 0x9c6a2c, 0x2e200c, 0x835523, 0, 0,                   // rust-brown bracken
        0x222a0c, 0x7d7e30, 0x1d240b, 0x66702a, 0, 0,                   // what is still green
        0x152008, 0x4f6a22, 0x101a07, 0x3f5a1e, 0, 0,                   // rank grass in the damp
    ];
    return hex[set * 6 + pair * 2 + end];
}

/** The data() options: NaN where the original leaves a field out. */
@final
class PtOpt {
    part = PT_UNSET;
    ledge = PT_UNSET;
    ao = PT_UNSET;
    soot = PT_UNSET;
    warm = PT_UNSET;
    sky = PT_UNSET;

    copy(): PtOpt {
        const o = new PtOpt();
        o.part = this.part;
        o.ledge = this.ledge;
        o.ao = this.ao;
        o.soot = this.soot;
        o.warm = this.warm;
        o.sky = this.sky;
        return o;
    }
}

function ptO(part: number, ledge: number, ao: number, soot: number, warm: number): PtOpt {
    const o = new PtOpt();
    o.part = part;
    o.ledge = ledge;
    o.ao = ao;
    o.soot = soot;
    o.warm = warm;
    return o;
}

/** A point on a batter (batter().at): position and outward normal in (lateral, height, out) terms. */
@final
class PtAt {
    u = 0.0;
    v = 0.0;
    ww = 0.0;
    nu = 0.0;
    nv = 0.0;
}

/** The face of a wing wall as a surface (batter): its rows, each eight points (u, v) at ww out. */
@final
class PtFace {
    s = 0.0;
    ww: number[] = [];
    u: number[] = [];
    v: number[] = [];
    private pu: number[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    private pv: number[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];

    get last(): number {
        return this.ww[this.ww.length - 1];
    }

    private profile(ww: number): void {
        const rows = this.ww.length;
        let j = 0;
        while (j < rows - 2 && this.ww[j + 1] < ww) {
            j++;
        }
        const aw = this.ww[j], bw = this.ww[j + 1];
        const t = Math.min(1.0, Math.max(0.0, (ww - aw) / ptOr(bw - aw, 1.0)));
        for (let i = 0; i < PT_COLS; i++) {
            const u = this.u[j * PT_COLS + i], v = this.v[j * PT_COLS + i];
            this.pu[i] = u + (this.u[(j + 1) * PT_COLS + i] - u) * t;
            this.pv[i] = v + (this.v[(j + 1) * PT_COLS + i] - v) * t + ptLiftAt(ww);
        }
    }

    private measure(): number {
        let sum = 0.0;
        for (let i = 1; i < PT_COLS; i++) {
            sum = sum + hypot2(this.pu[i] - this.pu[i - 1], this.pv[i] - this.pv[i - 1]);
        }
        return sum;
    }

    length(ww: number): number {
        this.profile(ww);
        return this.measure();
    }

    at(ww: number, q: number): PtAt {
        this.profile(ww);
        const pu = this.pu, pv = this.pv;
        let left = this.measure() * Math.min(1.0, Math.max(0.0, q));
        let i = 1;
        let seg = 0.0;
        for (; i < PT_COLS - 1; i++) {
            seg = hypot2(pu[i] - pu[i - 1], pv[i] - pv[i - 1]);
            if (left <= seg) {
                break;
            }
            left -= seg;
        }
        seg = ptOr(hypot2(pu[i] - pu[i - 1], pv[i] - pv[i - 1]), 1e-6);
        const t = Math.min(1.0, left / seg);
        const du = ptOr(pu[i] - pu[i - 1], 1e-6), dv = pv[i] - pv[i - 1];
        const l = hypot2(du, dv);
        const s = this.s;
        const r = new PtAt();
        r.u = s * (pu[i - 1] + du * t);
        r.v = pv[i - 1] + dv * t;
        r.ww = ww;
        r.nu = (-s * dv) / l;
        r.nv = du / l;
        return r;
    }
}

/** The skyline toward the sun along the cutting (skyline), sampled at ww = 14, 22, 30, 39, 48. */
@final
class PtSky {
    private sky: number[] = [];

    constructor(world: Shared<World>, zp: number, out: number) {
        const w = world.value;
        for (let k = 0; k < 5; k++) {
            const z = zp + out * ptSkyStep(k);
            this.sky.push(skHorizonTan(w.terrain, w.track.X(z), w.track.Y(z) + 3.0, z));
        }
    }

    at(ww: number): number {
        let k = 0;
        while (k < 3 && ww > ptSkyStep(k + 1)) {
            k++;
        }
        const a = ptSkyStep(k), b = ptSkyStep(k + 1);
        return this.sky[k] + (this.sky[k + 1] - this.sky[k]) * Math.min(1.0, Math.max(0.0, (ww - a) / (b - a)));
    }
}

function ptSkyStep(k: int): number {
    return k == 0 ? 14.0 : k == 1 ? 22.0 : k == 2 ? 30.0 : k == 3 ? 39.0 : 48.0;
}

/** Height (above the rail beside it) of the terrain as its mesh draws it (drawnGround), d metres from the line at z. */
@final
class PtGround {
    private world: Shared<World>;
    private columns: number[] = [];

    constructor(world: Shared<World>) {
        this.world = world;
        this.columns = terrainColumns();
    }

    private corner(row: number, i: int): number {
        const w = this.world.value;
        const z = row * 2.5;
        return w.terrain.height(w.track.X(z) + this.columns[i], z, true);
    }

    at(d: number, z: number): number {
        const cols = this.columns;
        let i = 0;
        while (i < cols.length - 2 && cols[i + 1] < d) {
            i++;
        }
        const u = Math.min(1.0, Math.max(0.0, (d - cols[i]) / (cols[i + 1] - cols[i])));
        const row = Math.floor(z / 2.5), v = z / 2.5 - row;
        const c00 = this.corner(row, i), c01 = this.corner(row, i + 1);
        const near = c00 + (c01 - c00) * u;
        const c10 = this.corner(row + 1.0, i), c11 = this.corner(row + 1.0, i + 1);
        const far = c10 + (c11 - c10) * u;
        return near + (far - near) * v - this.world.value.track.Y(z);
    }
}

/** three's IcosahedronGeometry(1, 1): its 80 triangles' corners (720 numbers), as float32 holds them. */
function ptRockFaces(): number[] {
    const t = (1.0 + Math.sqrt(5.0)) / 2.0;
    const vs: number[] = [
        -1.0, t, 0.0, 1.0, t, 0.0, -1.0, -t, 0.0, 1.0, -t, 0.0,
        0.0, -1.0, t, 0.0, 1.0, t, 0.0, -1.0, -t, 0.0, 1.0, -t,
        t, 0.0, -1.0, t, 0.0, 1.0, -t, 0.0, -1.0, -t, 0.0, 1.0,
    ];
    const ids: int[] = [
        0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
        1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
        3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
        4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
    ];
    const buf: number[] = [];
    const cols: int = 2;
    for (let f = 0; f < ids.length; f += 3) {
        const a = ids[f] * 3, b = ids[f + 1] * 3, c = ids[f + 2] * 3;
        // v[i][j] at slot (i * 3 + j) * 3
        const grid: number[] = [];
        for (let k = 0; k < 27; k++) {
            grid.push(0.0);
        }
        for (let i = 0; i <= cols; i++) {
            const al = i / cols;
            let ajx = vs[a], ajy = vs[a + 1], ajz = vs[a + 2];
            ajx += (vs[c] - ajx) * al;
            ajy += (vs[c + 1] - ajy) * al;
            ajz += (vs[c + 2] - ajz) * al;
            let bjx = vs[b], bjy = vs[b + 1], bjz = vs[b + 2];
            bjx += (vs[c] - bjx) * al;
            bjy += (vs[c + 1] - bjy) * al;
            bjz += (vs[c + 2] - bjz) * al;
            const rows = cols - i;
            for (let j = 0; j <= rows; j++) {
                const o = (i * 3 + j) * 3;
                if (j == 0 && i == cols) {
                    grid[o] = ajx;
                    grid[o + 1] = ajy;
                    grid[o + 2] = ajz;
                } else {
                    const be = j / rows;
                    let x = ajx, y = ajy, z = ajz;
                    x += (bjx - x) * be;
                    y += (bjy - y) * be;
                    z += (bjz - z) * be;
                    grid[o] = x;
                    grid[o + 1] = y;
                    grid[o + 2] = z;
                }
            }
        }
        for (let i = 0; i < cols; i++) {
            for (let j = 0; j < 2 * (cols - i) - 1; j++) {
                const k: int = Math.floor(j / 2);
                if (j % 2 == 0) {
                    ptPushGrid(buf, grid, i, k + 1);
                    ptPushGrid(buf, grid, i + 1, k);
                    ptPushGrid(buf, grid, i, k);
                } else {
                    ptPushGrid(buf, grid, i, k + 1);
                    ptPushGrid(buf, grid, i + 1, k + 1);
                    ptPushGrid(buf, grid, i + 1, k);
                }
            }
        }
    }
    // applyRadius: normalize().multiplyScalar(1), then the Float32BufferAttribute
    for (let i = 0; i < buf.length; i += 3) {
        const x = buf[i], y = buf[i + 1], z = buf[i + 2];
        const len = ptOr(Math.sqrt(x * x + y * y + z * z), 1.0);
        const inv = 1.0 / len;
        buf[i] = ptF32(x * inv * 1.0);
        buf[i + 1] = ptF32(y * inv * 1.0);
        buf[i + 2] = ptF32(z * inv * 1.0);
    }
    return buf;
}

function ptPushGrid(buf: number[], grid: number[], i: int, j: int): void {
    const o = (i * 3 + j) * 3;
    buf.push(grid[o]);
    buf.push(grid[o + 1]);
    buf.push(grid[o + 2]);
}

@final
export class PtBuilder {
    private world: Shared<World>;
    private zp: number;
    private out: number;
    private zRef: number;
    private seedC: int;
    private saltR: int;
    private horizonLow = 0.0;
    private horizonHigh = 0.0;
    // the masonry writer, in an array so that the finished one can be moved out
    private masonry: SkWriter[] = [new SkWriter(7)];
    private rockFaces: number[] = [];
    private faceM = new PtFace();
    private faceP = new PtFace();
    private ground: PtGround;
    private sky: PtSky;
    // the stateful rand() of ivy, scrub and banks: hashFloat(++seqN, seqK, seedC)
    private seqN: int = 0;
    private seqK: int = 0;

    constructor(world: Shared<World>, segIndex: int, zp: number, out: number, zRef: number) {
        this.world = world;
        this.zp = zp;
        this.out = out;
        this.zRef = zRef;
        const w = this.world.value;
        const seg = w.layout.segments[segIndex];
        this.seedC = toInt32(seg.seed) & 0xffff;
        this.saltR = out > 0.0 ? 500 : 0;
        const fz = zp + out * 2.0;
        const fx = w.track.X(fz), fy = w.track.Y(fz);
        this.horizonLow = skHorizonTan(w.terrain, fx, fy + 5.0, zp + out * 3.0);
        this.horizonHigh = skHorizonTan(w.terrain, fx, fy + 12.5, zp + out * 2.0);
        this.rockFaces = ptRockFaces();
        this.faceM.s = -1.0;
        this.faceP.s = 1.0;
        this.ground = new PtGround(this.world);
        this.sky = new PtSky(this.world, zp, out);
    }

    @lends("this")
    private get w(): SkWriter {
        return this.masonry[0];
    }

    private rand(i: int, k: int): number {
        return hashFloat(i, k + this.saltR, this.seedC);
    }

    private next(): number {
        this.seqN++;
        return hashFloat(this.seqN, this.seqK, this.seedC);
    }

    private gauss(): number {
        const a = this.next();
        const b = this.next();
        const c = this.next();
        return a + b + c - 1.5;
    }

    private X(z: number): number {
        return this.world.value.track.X(z);
    }

    private Y(z: number): number {
        return this.world.value.track.Y(z);
    }

    private height(x: number, z: number, detail: boolean): number {
        return this.world.value.terrain.height(x, z, detail);
    }

    /** P: (lateral u, height v, distance ww out of the face) -> local mesh coordinates, bent with the line, appended to q. */
    private pushP(q: number[], u: number, v: number, ww: number): void {
        const z = this.zp + this.out * ww;
        q.push(this.X(z) + u);
        q.push(this.Y(z) + v);
        q.push(z - this.zRef);
    }

    private sootAt(u: number, v: number): number {
        const du = u / 3.4, dv = (v - 9.1) / 2.6;
        return Math.min(1.0, skExp(-(du * du + dv * dv)) * 1.25);
    }

    /** data(u, v, o): aStone then aWall, appended to vals. */
    private data(vals: number[], u: number, v: number, o: PtOpt): void {
        vals.push(Math.max(0.0, (ptSet(o.ledge) ? o.ledge : 10.4) - v));
        vals.push(Math.max(0.0, v + 0.9));
        vals.push(ptSet(o.ao) ? o.ao : 1.0);
        vals.push(ptSet(o.soot) ? o.soot : this.sootAt(u, v));
        vals.push(ptSet(o.warm) ? o.warm : PT_WARMTH);
        vals.push(ptSet(o.sky) ? o.sky
            : this.horizonLow + (this.horizonHigh - this.horizonLow) * Math.min(1.0, Math.max(0.0, (v - 5.0) / 7.5)));
        vals.push(ptSet(o.part) ? o.part : 0.0);
    }

    /** quad from (u, v, w) corners (c: 12); uvs: 8, or empty for the original's default. */
    private quad(c: number[], nx: number, ny: number, nz: number, o: PtOpt, uvs: number[]): void {
        const q: number[] = [];
        const vals: number[] = [];
        const uv: number[] = [];
        for (let i = 0; i < 4; i++) {
            const u = c[i * 3], v = c[i * 3 + 1], ww = c[i * 3 + 2];
            this.pushP(q, u, v, ww);
            this.data(vals, u, v, o);
            if (uvs.length > 0) {
                uv.push(uvs[i * 2]);
                uv.push(uvs[i * 2 + 1]);
            } else if (Math.abs(ny) > 0.72) {
                uv.push(u);
                uv.push(ww);
            } else {
                uv.push(Math.abs(nz) > 0.7 ? u : ww);
                uv.push(v);
            }
        }
        this.w.quad(q, [nx, ny, nz], uv, vals);
    }

    /** The chamfer quads of a stone: uvs from the corners' (u, v) and the stone's shift. */
    private chamfer(c: number[], nx: number, ny: number, nz: number, o: PtOpt, sh0: number, sh1: number): void {
        const uvs: number[] = [];
        for (let i = 0; i < 4; i++) {
            uvs.push(c[i * 3] + sh0);
            uvs.push(c[i * 3 + 1] + sh1);
        }
        this.quad(c, nx, ny, nz, o, uvs);
    }

    /** A dressed block spanning u0..u1, v0..v1, standing out to w1 from w0. Each gets its own patch of stone. */
    private stone(u0: number, u1: number, v0: number, v1: number, w0: number, w1: number, o: PtOpt, bevel: number): void {
        const out = this.out;
        const k: int = Math.floor(this.rand(ptRound(u0 * 91.0 + v0 * 7.0), ptRound(w1 * 13.0)) * 997.0);
        const sh0 = (k % 31) * 1.37, sh1 = (k % 17) * 0.91;
        const opts = o.copy();
        if (!ptSet(opts.part)) {
            opts.part = 1.0;
        }
        if (!ptSet(opts.ao)) {
            opts.ao = 0.9 + ((k % 11) / 11.0) * 0.18;
        }
        const fu0 = u0 + bevel, fu1 = u1 - bevel, fv0 = v0 + bevel, fv1 = v1 - bevel, wf = w1, wb = w1 - bevel;
        this.quad([fu0, fv0, wf, fu1, fv0, wf, fu1, fv1, wf, fu0, fv1, wf], 0.0, 0.0, out, opts,
            [fu0 + sh0, fv0 + sh1, fu1 + sh0, fv0 + sh1, fu1 + sh0, fv1 + sh1, fu0 + sh0, fv1 + sh1]);
        // chamfered margins catch the low sun and cast the thin shadow lines of real ashlar
        this.chamfer([u0, v0, wb, u1, v0, wb, fu1, fv0, wf, fu0, fv0, wf], 0.0, -0.7, out * 0.7, opts, sh0, sh1);
        this.chamfer([fu0, fv1, wf, fu1, fv1, wf, u1, v1, wb, u0, v1, wb], 0.0, 0.7, out * 0.7, opts, sh0, sh1);
        this.chamfer([u0, v0, wb, fu0, fv0, wf, fu0, fv1, wf, u0, v1, wb], -0.7, 0.0, out * 0.7, opts, sh0, sh1);
        this.chamfer([fu1, fv0, wf, u1, v0, wb, u1, v1, wb, fu1, fv1, wf], 0.7, 0.0, out * 0.7, opts, sh0, sh1);
        if (wb - w0 > 0.005) {
            this.quad([u0, v0, w0, u1, v0, w0, u1, v0, wb, u0, v0, wb], 0.0, -1.0, 0.0, opts, []);
            const top = opts.copy();
            top.part = ptSet(o.part) ? o.part : 2.0;
            this.quad([u0, v1, w0, u1, v1, w0, u1, v1, wb, u0, v1, wb], 0.0, 1.0, 0.0, top, []);
            this.quad([u0, v0, w0, u0, v0, wb, u0, v1, wb, u0, v1, w0], -1.0, 0.0, 0.0, opts, []);
            this.quad([u1, v0, w0, u1, v0, wb, u1, v1, wb, u1, v1, w0], 1.0, 0.0, 0.0, opts, []);
        }
    }

    private wallStrip(u0: number, v0: number, u1: number, v1: number): void {
        const rows: number[] = [0.0, 0.34, 0.68, 1.0];
        const WALL_TOP = 10.5;
        for (let r = 0; r < 3; r++) {
            const a0 = v0 + (WALL_TOP - v0) * rows[r], a1 = v1 + (WALL_TOP - v1) * rows[r];
            const b1 = v1 + (WALL_TOP - v1) * rows[r + 1], b0 = v0 + (WALL_TOP - v0) * rows[r + 1];
            this.quad([u0, a0, PT_FRONT, u1, a1, PT_FRONT, u1, b1, PT_FRONT, u0, b0, PT_FRONT], 0.0, 0.0, this.out,
                ptO(PT_PORTAL_WALL, 10.4, PT_UNSET, PT_UNSET, PT_UNSET), []);
        }
    }

    build(): PortalBuild {
        while (!this.step()) {
        }
        return this.takeResult();
    }

    private part = 0;
    private result = new PortalBuild();
    // the bank being built a half at a time
    private bankWriter = new SkWriter(4);

    private takeBank(): SkWriter {
        let w = new SkWriter(4);
        [w, this.bankWriter] = [this.bankWriter, w];
        return w;
    }

    /** One part of the portal, in build's order; true once it is complete. */
    step(): boolean {
        const result = this.result;
        switch (this.part) {
        case 0:
            this.buildFacade();
            break;
        case 1:
            this.buildWings();
            break;
        case 2:
            this.buildRelief();
            break;
        case 3:
            this.buildRocks();
            break;
        case 4:
            this.buildMouth();
            break;
        case 5:
        case 6:
        case 7:
        case 8:
        case 9:
        case 10:
            // (buildFallen a side and kind at a time)
            this.buildFallenPart(this.part < 8 ? 0 : 1, (this.part - 5) % 3);
            break;
        case 11:
            result.masonry = this.masonry.shift();
            result.ivy = this.buildIvy();
            break;
        case 12:
            result.turf = this.buildTurf();
            break;
        case 13:
            result.scrub = this.buildScrub();
            break;
        case 14:
        case 16: {
            // (a bank a half at a time: s = -1, then s = +1)
            const side = this.part == 14 ? -1.0 : 1.0;
            this.beginBanks(side);
            this.bankRange(this.bankWriter, side, 0, (this.bankCount() >> 1));
            break;
        }
        case 15:
        case 17: {
            const side = this.part == 15 ? -1.0 : 1.0;
            this.bankRange(this.bankWriter, side, (this.bankCount() >> 1), this.bankCount());
            result.banks.push(this.takeBank());
            break;
        }
        }
        this.part++;
        return this.part >= 18;
    }

    /** The finished portal, given up. */
    takeResult(): PortalBuild {
        let result = new PortalBuild();
        [result, this.result] = [this.result, result];
        return result;
    }

    // ---- the wall with its arched mouth, voussoirs, quoins, pilasters, cornice and parapet ----
    private buildFacade(): void {
        const out = this.out;
        const R = PT_R, SPRING = PT_SPRING, FRONT = PT_FRONT, BACK = PT_BACK, EDGE = PT_EDGE;
        const cu: number[] = [-EDGE];
        const cv: number[] = [-1.6];
        const SEG: int = 30;
        for (let i = 0; i <= SEG; i++) {
            const t = Math.PI - (i / SEG) * Math.PI;
            cu.push(R * skCos(t));
            cv.push(SPRING + R * skSin(t));
        }
        this.wallStrip(-EDGE, -1.6, -7.4, -1.6);
        this.wallStrip(-7.4, -1.6, -R, -1.6);
        for (let i = 1; i < cu.length - 1; i++) {
            this.wallStrip(cu[i], cv[i], cu[i + 1], cv[i + 1]);
        }
        this.wallStrip(R, -1.6, 7.4, -1.6);
        this.wallStrip(7.4, -1.6, EDGE, -1.6);

        // reveal through the thickness of the wall, soot-black inside
        const ou: number[] = [-R];
        const ov: number[] = [-1.6];
        for (let i = 1; i < cu.length; i++) {
            ou.push(cu[i]);
            ov.push(cv[i]);
        }
        ou.push(R);
        ov.push(-1.6);
        let arc = 0.0;
        for (let i = 0; i < ou.length - 1; i++) {
            const u0 = ou[i], v0 = ov[i], u1 = ou[i + 1], v1 = ov[i + 1];
            const len = hypot2(u1 - u0, v1 - v0);
            if (len < 1e-4) {
                continue;
            }
            let nu = v1 - v0, nv = -(u1 - u0);
            if (nu * -((u0 + u1) / 2.0) + nv * (2.2 - (v0 + v1) / 2.0) < 0.0) {
                nu = -nu;
                nv = -nv;
            }
            const l = hypot2(nu, nv);
            for (let p = 0; p < 2; p++) {
                const wa = p == 0 ? BACK : -0.3, wb = p == 0 ? -0.3 : FRONT;
                const ao = p == 0 ? 0.45 : 0.8, soot = p == 0 ? 0.75 : 0.32;
                this.quad([u0, v0, wa, u1, v1, wa, u1, v1, wb, u0, v0, wb], nu / l, nv / l, 0.0,
                    ptO(5.0, PT_UNSET, ao, soot, PT_UNSET), [wa, arc, wa, arc + len, wb, arc + len, wb, arc]);
            }
            arc += len;
        }

        // ---- voussoirs, keystone and hood mould ----
        const COUNT: int = 29;
        for (let i = 0; i < COUNT; i++) {
            const key = i == (COUNT - 1) / 2;
            const gap = 0.0035;
            const t0 = Math.PI - (i / COUNT) * Math.PI - gap, t1 = Math.PI - ((i + 1) / COUNT) * Math.PI + gap;
            const r0 = R - 0.005;
            const r1 = key ? R + 1.5 : R + (i % 2 != 0 ? 0.98 : 1.14);
            const proud = FRONT + (key ? 0.33 : 0.26 + this.rand(i, 3) * 0.05);
            const ax = r0 * skCos(t0), ay = SPRING + r0 * skSin(t0);
            const bx = r0 * skCos(t1), by = SPRING + r0 * skSin(t1);
            const cx = r1 * skCos(t1), cy = SPRING + r1 * skSin(t1);
            const dx = r1 * skCos(t0), dy = SPRING + r1 * skSin(t0);
            const ring: number[] = [ax, ay, bx, by, cx, cy, dx, dy];
            const shift = this.rand(i, 9) * 30.0;
            const sm = skSin((t0 + t1) / 2.0);
            const o = ptO(1.0, PT_UNSET, 0.9 + this.rand(i, 5) * 0.2, this.sootAt(0.0, 7.5 + sm * 1.4) * 0.7 * sm, PT_UNSET);
            // chamfered face
            const mx = (ax + bx + cx + dx) / 4.0, my = (ay + by + cy + dy) / 4.0;
            const face: number[] = [];
            for (let k = 0; k < 4; k++) {
                const x = ring[k * 2], y = ring[k * 2 + 1];
                const ddx = mx - x, ddy = my - y, l = hypot2(ddx, ddy);
                face.push(x + (ddx / l) * 0.065);
                face.push(y + (ddy / l) * 0.065);
            }
            this.quad([face[0], face[1], proud, face[2], face[3], proud, face[4], face[5], proud, face[6], face[7], proud], 0.0, 0.0, out, o,
                [face[0] + shift, face[1] + shift * 0.31, face[2] + shift, face[3] + shift * 0.31,
                    face[4] + shift, face[5] + shift * 0.31, face[6] + shift, face[7] + shift * 0.31]);
            for (let k = 0; k < 4; k++) {
                const k1 = (k + 1) % 4;
                const p0x = ring[k * 2], p0y = ring[k * 2 + 1], p1x = ring[k1 * 2], p1y = ring[k1 * 2 + 1];
                const q0x = face[k * 2], q0y = face[k * 2 + 1], q1x = face[k1 * 2], q1y = face[k1 * 2 + 1];
                let nx = (p0x + p1x) / 2.0 - mx, ny = (p0y + p1y) / 2.0 - my;
                const l = hypot2(nx, ny);
                nx /= l;
                ny /= l;
                this.quad([p0x, p0y, proud - 0.05, p1x, p1y, proud - 0.05, q1x, q1y, proud, q0x, q0y, proud], nx * 0.7, ny * 0.7, out * 0.7, o,
                    [p0x + shift, p0y + shift * 0.31, p1x + shift, p1y + shift * 0.31, q1x + shift, q1y + shift * 0.31, q0x + shift, q0y + shift * 0.31]);
                this.quad([p0x, p0y, FRONT - 0.03, p1x, p1y, FRONT - 0.03, p1x, p1y, proud - 0.05, p0x, p0y, proud - 0.05], nx, ny, 0.0, o,
                    [p0x + shift, p0y + shift * 0.31, p1x + shift, p1y + shift * 0.31, p1x + shift, p1y + shift * 0.31, p0x + shift, p0y + shift * 0.31]);
            }
        }
        // hood mould: a slim projecting rib that throws a crisp curved shadow over the ring
        const HOOD: int = 36;
        for (let i = 0; i < HOOD; i++) {
            const t0 = Math.PI - (i / HOOD) * Math.PI, t1 = Math.PI - ((i + 1) / HOOD) * Math.PI;
            const ra = R + 1.22, rb = R + 1.44;
            const ax = ra * skCos(t0), ay = SPRING + ra * skSin(t0);
            const bx = ra * skCos(t1), by = SPRING + ra * skSin(t1);
            const cx = rb * skCos(t1), cy = SPRING + rb * skSin(t1);
            const dx = rb * skCos(t0), dy = SPRING + rb * skSin(t0);
            const proud = FRONT + 0.3;
            const o = ptO(2.0, PT_UNSET, PT_UNSET, this.sootAt(0.0, 8.5) * Math.max(0.0, skSin(t0)) * 0.5, PT_UNSET);
            this.quad([ax, ay, proud, bx, by, proud, cx, cy, proud - 0.04, dx, dy, proud - 0.04], 0.0, 0.0, out, o, []);
            const tm = (t0 + t1) / 2.0;
            this.quad([dx, dy, proud - 0.04, cx, cy, proud - 0.04, cx, cy, FRONT, dx, dy, FRONT], skCos(tm), skSin(tm), 0.0, o, []);
            const o2 = o.copy();
            o2.ao = 0.7;
            this.quad([ax, ay, FRONT, bx, by, FRONT, bx, by, proud, ax, ay, proud], -skCos(tm), -skSin(tm), 0.0, o2, []);
        }

        // ---- jamb quoins and impost blocks ----
        for (let si = 0; si < 2; si++) {
            const s = si == 0 ? -1.0 : 1.0;
            let v = -1.6;
            for (let k = 0; v < SPRING - 0.4; k++) {
                const h = Math.min(0.56, SPRING - 0.36 - v);
                const x0 = R + 0.004, x1 = R + (k % 2 != 0 ? 0.86 : 1.28);
                this.stone(s > 0.0 ? x0 : -x1, s > 0.0 ? x1 : -x0, v, v + h - 0.016, FRONT - 0.03, FRONT + 0.24 + this.rand(k, 21) * 0.04,
                    new PtOpt(), 0.035);
                v += h;
            }
            const i0 = R + 0.03, i1 = R + 1.46;
            this.stone(s > 0.0 ? i0 : -i1, s > 0.0 ? i1 : -i0, SPRING - 0.36, SPRING + 0.04, FRONT - 0.03, FRONT + 0.34,
                ptO(2.0, SPRING, 0.72, PT_UNSET, PT_UNSET), 0.07);
        }

        // ---- flanking pilasters with rusticated courses, caps and pyramids ----
        for (let si = 0; si < 2; si++) {
            const s = si == 0 ? -1.0 : 1.0;
            const P0 = 6.62, P1 = 8.42;
            let v = -1.6;
            for (let k = 0; v < 10.2; k++) {
                const h = Math.min(0.62, 10.22 - v);
                if (h < 0.15) {
                    break;
                }
                const grow = k % 2 != 0 ? 0.0 : 0.09;
                const x0 = P0 - grow, x1 = P1 + grow;
                this.stone(s > 0.0 ? x0 : -x1, s > 0.0 ? x1 : -x0, v, v + h - 0.03, FRONT - 0.03, FRONT + 0.62 + grow,
                    ptO(PT_UNSET, 10.2, PT_UNSET, PT_UNSET, PT_UNSET), 0.05);
                const y0 = P0 + 0.05, y1 = P1 - 0.05;
                const c0 = s > 0.0 ? y0 : -y1, c1 = s > 0.0 ? y1 : -y0;
                this.quad([c0, v + h - 0.03, FRONT + 0.52, c1, v + h - 0.03, FRONT + 0.52, c1, v + h, FRONT + 0.52, c0, v + h, FRONT + 0.52],
                    0.0, 0.0, out, ptO(1.0, PT_UNSET, 0.62, PT_UNSET, PT_UNSET), []);
                v += h;
            }
            const ka = P0 - 0.2, kb = P1 + 0.2;
            this.stone(s > 0.0 ? ka : -kb, s > 0.0 ? kb : -ka, 10.2, 10.5, BACK, FRONT + 0.86,
                ptO(2.0, 10.5, PT_UNSET, PT_UNSET, PT_UNSET), 0.035);
            const da = P0 - 0.05, db = P1 + 0.05;
            this.stone(s > 0.0 ? da : -db, s > 0.0 ? db : -da, 11.0, 13.62, BACK - 0.1, FRONT + 0.58,
                ptO(0.0, 13.6, PT_UNSET, PT_UNSET, PT_WARMTH), 0.04);
            const ea = P0 + 0.3, eb = P1 - 0.3;
            this.stone(s > 0.0 ? ea : -eb, s > 0.0 ? eb : -ea, 11.35, 13.2, FRONT + 0.5, FRONT + 0.66,
                ptO(PT_UNSET, 13.6, PT_UNSET, PT_UNSET, PT_UNSET), 0.035);
            const ca = P0 - 0.24, cb = P1 + 0.24;
            const c0 = s > 0.0 ? ca : -cb, c1 = s > 0.0 ? cb : -ca;
            this.stone(c0, c1, 13.62, 13.9, BACK - 0.28, FRONT + 0.84, ptO(2.0, 13.9, PT_UNSET, PT_UNSET, PT_UNSET), 0.035);
            // pyramid cap stone
            const cu0 = (c0 + c1) / 2.0, hu = (c1 - c0) / 2.0 - 0.2, wm = (BACK - 0.28 + FRONT + 0.84) / 2.0;
            const hw = (FRONT + 0.84 - BACK + 0.28) / 2.0 - 0.2;
            const corners: number[] = [cu0 - hu, 13.9, wm - hw, cu0 + hu, 13.9, wm - hw, cu0 + hu, 13.9, wm + hw, cu0 - hu, 13.9, wm + hw];
            for (let k = 0; k < 4; k++) {
                const k1 = (k + 1) % 4;
                const p0u = corners[k * 3], p0v = corners[k * 3 + 1], p0w = corners[k * 3 + 2];
                const p1u = corners[k1 * 3], p1v = corners[k1 * 3 + 1], p1w = corners[k1 * 3 + 2];
                const n0 = (p0u + p1u) / 2.0 - cu0, n2 = ((p0w + p1w) / 2.0 - wm) * out;
                const l = hypot3(n0, 0.8, n2);
                this.quad([p0u, p0v, p0w, p1u, p1v, p1w, cu0, 14.55, wm, cu0, 14.55, wm], n0 / l, 0.8 / l, n2 / l,
                    ptO(2.0, PT_UNSET, PT_UNSET, 0.15, PT_UNSET), [0.0, 0.0, 1.4, 0.0, 0.7, 0.9, 0.7, 0.9]);
            }
        }

        // ---- dentils and cornice ----
        for (let u = -6.2; u <= 6.2; u += 0.42) {
            this.stone(u - 0.11, u + 0.11, 10.22, 10.46, FRONT - 0.02, FRONT + 0.3,
                ptO(1.0, PT_UNSET, PT_UNSET, this.sootAt(u, 10.3), PT_UNSET), 0.02);
        }
        for (let c = 0; c < 3; c++) {
            const v0 = c == 0 ? 10.46 : c == 1 ? 10.62 : 10.84;
            const v1 = c == 0 ? 10.62 : c == 1 ? 10.84 : 11.0;
            const proud = c == 0 ? 0.3 : c == 1 ? 0.56 : 0.74;
            for (let k = 0; k < 11; k++) {
                const u0 = -EDGE - 0.1 + (k * (EDGE * 2.0 + 0.2)) / 11.0, u1 = u0 + (EDGE * 2.0 + 0.2) / 11.0 - 0.018;
                this.stone(u0, u1, v0, v1, BACK + 0.3, FRONT + proud,
                    ptO(2.0, v1, PT_UNSET, this.sootAt((u0 + u1) / 2.0, v0) * 0.8, PT_UNSET), 0.025);
            }
        }
        // parapet wall (front, back and top), coping, and the stepped centrepiece with its date stone
        for (let k = 0; k < 8; k++) {
            const u0 = -EDGE + (k * EDGE * 2.0) / 8.0, u1 = u0 + (EDGE * 2.0) / 8.0;
            this.quad([u0, 11.0, FRONT - 0.04, u1, 11.0, FRONT - 0.04, u1, 12.9, FRONT - 0.04, u0, 12.9, FRONT - 0.04], 0.0, 0.0, out,
                ptO(PT_UNSET, 12.9, PT_UNSET, PT_UNSET, PT_UNSET), []);
            this.quad([u0, 9.8, BACK, u1, 9.8, BACK, u1, 12.9, BACK, u0, 12.9, BACK], 0.0, 0.0, -out,
                ptO(PT_UNSET, 12.9, PT_UNSET, 0.0, PT_UNSET), []);
            this.stone(u0 + 0.01, u1 - 0.01, 12.9, 13.2, BACK - 0.24, FRONT + 0.2, ptO(2.0, 13.2, PT_UNSET, 0.1, PT_UNSET), 0.04);
        }
        this.stone(-2.5, 2.5, 13.2, 13.56, BACK - 0.1, FRONT + 0.14, ptO(2.0, 13.56, PT_UNSET, PT_UNSET, PT_UNSET), 0.035);
        this.stone(-1.3, 1.3, 13.56, 13.92, BACK + 0.1, FRONT + 0.08, ptO(2.0, 13.92, PT_UNSET, PT_UNSET, PT_UNSET), 0.035);
        this.stone(-1.9, 1.9, 11.28, 12.62, FRONT - 0.05, FRONT + 0.16, ptO(1.0, 12.9, PT_UNSET, PT_UNSET, PT_UNSET), 0.09);
        this.stone(-1.58, 1.58, 11.46, 12.44, FRONT + 0.1, FRONT + 0.2, ptO(1.0, PT_UNSET, 0.82, PT_UNSET, PT_UNSET), 0.03);
        // side walls and ends
        for (let si = 0; si < 2; si++) {
            const s = si == 0 ? -1.0 : 1.0;
            const u = s * EDGE;
            this.quad([u, -1.6, BACK, u, -1.6, FRONT, u, 12.9, FRONT, u, 12.9, BACK], s, 0.0, 0.0,
                ptO(PT_UNSET, 12.9, PT_UNSET, 0.0, PT_UNSET), []);
        }
        this.quad([-EDGE, 10.4, BACK, EDGE, 10.4, BACK, EDGE, 10.4, FRONT, -EDGE, 10.4, FRONT], 0.0, 1.0, 0.0,
            ptO(2.0, PT_UNSET, PT_UNSET, PT_UNSET, PT_UNSET), []);
    }

    // ---- wing walls: stone-faced batters lying exactly on the sides of the cutting ----
    private buildWings(): void {
        const zp = this.zp, out = this.out;
        const stations: number[] = [zp + out * 0.02];
        const first = out > 0.0 ? Math.ceil((zp + 0.45) / 2.5) * 2.5 : Math.floor((zp - 0.45) / 2.5) * 2.5;
        for (let z = first; Math.abs(z - zp) < 19.5; z += out * 2.5) {
            stations.push(z);
        }
        const colV: number[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        for (let si = 0; si < 2; si++) {
            const s = si == 0 ? -1.0 : 1.0;
            const face = si == 0 ? this.faceM : this.faceP;
            for (const z of stations) {
                const ww = (z - zp) * out;
                const sample = ww < 0.1 ? zp + out * 0.3 : z;   // the terrain's own portal row samples just clear of the face
                const x = this.X(z), y = this.Y(z);
                const limit = 11.3 - 10.2 * Math.pow(Math.min(1.0, Math.max(0.0, ww / 18.5)), 0.9);
                // the last station lies between two mesh columns: take the mesh's straight line there, not the curve
                for (let i = 0; i < PT_COLS; i++) {
                    if (i < PT_COLS - 1) {
                        colV[i] = this.height(x + s * ptTerrainCol(i), sample, true) - y;
                    } else {
                        const m9 = this.height(x + s * 9.0, sample, true) - y;
                        const m10 = this.height(x + s * 10.4, sample, true) - y;
                        colV[i] = m9 + (m10 - m9) * ((ptTerrainCol(i) - 9.0) / 1.4);
                    }
                }
                face.ww.push(ww);
                let prevU = 3.38;
                let prevV = ptMeshV(colV, 3.38);
                face.u.push(3.38);
                face.v.push(prevV);
                let stopped = false;
                for (let c = 1; c < PT_COLS; c++) {
                    if (stopped) {
                        face.u.push(face.u[face.u.length - 1]);
                        face.v.push(face.v[face.v.length - 1]);
                        continue;
                    }
                    const cc = ptTerrainCol(c);
                    const v = ptMeshV(colV, cc);
                    if (v > limit) {
                        const t = Math.min(1.0, Math.max(0.0, (limit - prevV) / Math.max(0.01, v - prevV)));
                        face.u.push(prevU + (cc - prevU) * t);
                        face.v.push(prevV + (v - prevV) * t);
                        stopped = true;
                    } else {
                        face.u.push(cc);
                        face.v.push(v);
                        prevU = cc;
                        prevV = v;
                    }
                }
            }
            const rows = face.ww.length;
            for (let j = 0; j < rows - 1; j++) {
                const aw = face.ww[j], bw = face.ww[j + 1];
                const la = ptLiftAt(aw), lb = ptLiftAt(bw);
                const A = j * PT_COLS, B = (j + 1) * PT_COLS;
                for (let i = 0; i < PT_COLS - 1; i++) {
                    const c: number[] = [s * face.u[A + i], face.v[A + i] + la, aw, s * face.u[A + i + 1], face.v[A + i + 1] + la, aw,
                        s * face.u[B + i + 1], face.v[B + i + 1] + lb, bw, s * face.u[B + i], face.v[B + i] + lb, bw];
                    if (Math.abs(c[3] - c[0]) < 0.01 && Math.abs(c[6] - c[9]) < 0.01) {
                        continue;
                    }
                    const du = ptOr(face.u[A + i + 1] - face.u[A + i], 1.0), dv = face.v[A + i + 1] - face.v[A + i];
                    const l = hypot2(du, dv);
                    const uvs: number[] = [];
                    for (let k = 0; k < 4; k++) {
                        uvs.push(c[k * 3 + 2]);
                        uvs.push(hypot2(Math.abs(c[k * 3]) - 3.38, c[k * 3 + 1] + 0.7));
                    }
                    this.quad(c, (-s * dv) / l, du / l, 0.0, ptO(4.0, 90.0, 0.92, 0.0, 0.42), uvs);
                }
                // toe kerb and coping stones along the two edges
                const t0u = s * face.u[A], t0v = face.v[A] + la, t1u = s * face.u[B], t1v = face.v[B] + lb;
                // (dark rough footing: dressed pale, it ran along the foot of the wall like a plank)
                this.quad([t0u, t0v - 0.9, aw, t1u, t1v - 0.9, bw, t1u, t1v, bw, t0u, t0v, aw], -s, 0.0, 0.0,
                    ptO(7.0, 90.0, 0.42, 0.25, 0.3), []);
                const q0u = s * face.u[A + PT_COLS - 1], q0v = face.v[A + PT_COLS - 1] + la, q0w = aw;
                const q1u = s * face.u[B + PT_COLS - 1], q1v = face.v[B + PT_COLS - 1] + lb, q1w = bw;
                const H = 0.3, WD = 0.58;
                const STONES: int = Math.max(1, ptRound(Math.abs(bw - aw) / 0.72));
                for (let n = 0; n < STONES; n++) {
                    const key = j * 53 + n + (s > 0.0 ? 900 : 0);
                    const f0 = n / STONES + 0.012, f1 = (n + 1) / STONES - 0.012;
                    const a0 = q0u + (q1u - q0u) * f0, a1 = q0v + (q1v - q0v) * f0, a2 = q0w + (q1w - q0w) * f0;
                    const b0 = q0u + (q1u - q0u) * f1, b1 = q0v + (q1v - q0v) * f1, b2 = q0w + (q1w - q0w) * f1;
                    const sit = (this.rand(key, 81) - 0.5) * 0.09, proud = (this.rand(key, 82) - 0.5) * 0.08;
                    const o = ptO(7.0, 90.0, 0.75 + this.rand(key, 83) * 0.45, 0.0, PT_UNSET);
                    const lowA0 = a0 - s * (WD * 0.32 + proud), lowA1 = a1 - 0.1;
                    const lowB0 = b0 - s * (WD * 0.32 + proud), lowB1 = b1 - 0.1;
                    const hiA0 = lowA0 + s * 0.06, hiA1 = a1 + H + sit;
                    const hiB0 = lowB0 + s * 0.06, hiB1 = b1 + H + sit;
                    const backA0 = a0 + s * WD, backA1 = a1 + H + sit - 0.05;
                    const backB0 = b0 + s * WD, backB1 = b1 + H + sit - 0.05;
                    this.quad([lowA0, lowA1, a2, lowB0, lowB1, b2, hiB0, hiB1, b2, hiA0, hiA1, a2], -s, 0.25, 0.0, o, []);
                    this.quad([hiA0, hiA1, a2, hiB0, hiB1, b2, backB0, backB1, b2, backA0, backA1, a2], 0.0, 1.0, 0.0, o, []);
                    this.quad([backA0, backA1, a2, backB0, backB1, b2, backB0, backB1 - 1.3, b2, backA0, backA1 - 1.3, a2], s, 0.0, 0.0, o, []);
                    this.quad([lowA0, lowA1, a2, hiA0, hiA1, a2, backA0, backA1, a2, backA0, lowA1, a2], 0.0, 0.0, -out, o, []);
                    this.quad([lowB0, lowB1, b2, hiB0, hiB1, b2, backB0, backB1, b2, backB0, lowB1, b2], 0.0, 0.0, out, o, []);
                }
            }
        }
    }

    // ---- relief: rock-faced courses and buttresses standing proud of the batters ----
    private buildRelief(): void {
        for (let si = 0; si < 2; si++) {
            const s = si == 0 ? -1.0 : 1.0;
            const face = si == 0 ? this.faceM : this.faceP;
            const rows = face.ww.length;
            for (let j = 0; j < rows - 1; j++) {
                const from = face.ww[j], to = face.ww[j + 1];
                const slope = face.length((from + to) / 2.0);
                if (slope < 0.5) {
                    continue;
                }
                const courses: int = Math.max(1, ptRound(slope / 0.36));
                for (let k = 0; k < courses; k++) {
                    let a0 = from;
                    for (let n = 0; a0 < to - 0.02; n++) {
                        const key = j * 977 + k * 31 + n + (s > 0.0 ? 5000 : 0);
                        let a1 = Math.min(to, a0 + 0.3 + this.rand(key, 41) * this.rand(key, 45) * 1.05);
                        if (to - a1 < 0.22) {
                            a1 = to;
                        }
                        // most stones sit nearly flush; here and there a through-stone stands well out and throws a shadow
                        const depth = 0.02 + Math.pow(this.rand(key, 42), 3.0) * 0.095;
                        const rise = (this.rand(key, 46) - 0.5) * 0.28;       // beds wander: rubble is never ruled
                        this.roughStone(face, a0 + 0.012, a1 - 0.012, (k + 0.04 + rise) / courses, (k + 0.96 + rise * 0.6) / courses, depth,
                            key, 50, false, ptO(7.0, 90.0, 0.66 + this.rand(key, 43) * 0.5, 0.0, 0.28 + this.rand(key, 44) * 0.5));
                        a0 = a1;
                    }
                }
            }
            // two raking buttresses of big dressed blocks hold each batter
            for (let b = 0; b < 2; b++) {
                const at = b == 0 ? 6.4 : 13.2, half = b == 0 ? 0.46 : 0.38;
                const slope = face.length(at);
                if (slope < 0.9) {
                    continue;
                }
                const courses: int = Math.max(2, ptRound(slope / 0.46));
                for (let k = 0; k < courses; k++) {
                    const key = ptRound(at * 10.0) * 100 + k + (s > 0.0 ? 7000 : 0);
                    const wide = half * (k % 2 != 0 ? 0.62 : 0.9) * (0.75 + this.rand(key, 62) * 0.6);
                    const off = (this.rand(key, 63) - 0.5) * 0.3;
                    const depth = 0.16 - 0.08 * (k / courses);
                    this.roughStone(face, at + off - wide, at + off + wide, (k + 0.04) / courses, (k + 0.96) / courses, depth,
                        key, 60, true, ptO(7.0, 90.0, 0.72 + this.rand(key, 61) * 0.5, 0.0, 0.45));
                }
            }
        }
    }

    /** roughStone's rand(n): rand(key, base + n), or for the buttresses 0.5 + (rand(key, base + n) - 0.5) * 0.8. */
    private stoneRand(key: int, base: int, dressed: boolean, n: int): number {
        const r = this.rand(key, base + n);
        return dressed ? 0.5 + (r - 0.5) * 0.8 : r;
    }

    /** One rock-faced stone bedded on a batter: a tilted, bevelled face `depth` metres proud, with its sides. */
    private roughStone(face: PtFace, w0: number, w1: number, q0: number, q1: number, depth: number,
        key: int, base: int, dressed: boolean, o: PtOpt): void {
        const b0 = face.at(w0, q0), b1 = face.at(w1, q0), b2 = face.at(w1, q1), b3 = face.at(w0, q1);
        const bu: number[] = [b0.u, b1.u, b2.u, b3.u];
        const bv: number[] = [b0.v, b1.v, b2.v, b3.v];
        const bw: number[] = [b0.ww, b1.ww, b2.ww, b3.ww];
        const bnu: number[] = [b0.nu, b1.nu, b2.nu, b3.nu];
        const bnv: number[] = [b0.nv, b1.nv, b2.nv, b3.nv];
        const tiltA = (this.stoneRand(key, base, dressed, 0) - 0.5) * 0.028, tiltB = (this.stoneRand(key, base, dressed, 1) - 0.5) * 0.028;
        const lift: number[] = [Math.max(0.015, depth + tiltA), Math.max(0.015, depth - tiltB), Math.max(0.015, depth - tiltA),
            Math.max(0.015, depth + tiltB)];
        const mid0 = (0.0 + bu[0] + bu[1] + bu[2] + bu[3]) / 4.0;
        const mid1 = (0.0 + bv[0] + bv[1] + bv[2] + bv[3]) / 4.0;
        const mid2 = (0.0 + bw[0] + bw[1] + bw[2] + bw[3]) / 4.0;
        const top: number[] = [];
        for (let i = 0; i < 4; i++) {
            const pull = 0.08 + this.stoneRand(key, base, dressed, 2 + i) * 0.16;
            top.push(bu[i] + bnu[i] * lift[i] + (mid0 - bu[i]) * pull);
            top.push(bv[i] + bnv[i] * lift[i] + (mid1 - bv[i]) * pull);
            top.push(bw[i] + (mid2 - bw[i]) * pull * 0.6);
        }
        const foot: number[] = [];
        for (let i = 0; i < 4; i++) {
            foot.push(bu[i]);
            foot.push(bv[i]);
            foot.push(bw[i]);
        }
        const sh0 = this.stoneRand(key, base, dressed, 8) * 17.0, sh1 = this.stoneRand(key, base, dressed, 9) * 11.0;
        const centre: number[] = [];
        this.pushP(centre, mid0 - bnu[0] * 0.25, mid1 - bnv[0] * 0.25, mid2);
        this.roughQuad(top, centre, sh0, sh1, o);
        for (let k = 0; k < 4; k++) {
            const k1 = (k + 1) % 4;
            this.roughQuad([foot[k * 3], foot[k * 3 + 1], foot[k * 3 + 2], foot[k1 * 3], foot[k1 * 3 + 1], foot[k1 * 3 + 2],
                top[k1 * 3], top[k1 * 3 + 1], top[k1 * 3 + 2], top[k * 3], top[k * 3 + 1], top[k * 3 + 2]], centre, sh0, sh1, o);
        }
    }

    private roughQuad(pts: number[], centre: number[], sh0: number, sh1: number, o: PtOpt): void {
        const wd: number[] = [];
        const vals: number[] = [];
        for (let i = 0; i < 4; i++) {
            this.pushP(wd, pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]);
            this.data(vals, pts[i * 3], pts[i * 3 + 1], o);
        }
        // the true normal of the stone's own face, turned to look away from the batter
        const ax = wd[6] - wd[0], ay = wd[7] - wd[1], az = wd[8] - wd[2];
        const bx = wd[9] - wd[3], by = wd[10] - wd[4], bz = wd[11] - wd[5];
        let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        const ox = (0.0 + wd[0] + wd[3] + wd[6] + wd[9]) / 4.0 - centre[0];
        const oy = (0.0 + wd[1] + wd[4] + wd[7] + wd[10]) / 4.0 - centre[1];
        const oz = (0.0 + wd[2] + wd[5] + wd[8] + wd[11]) / 4.0 - centre[2];
        const l = ptOr(hypot3(nx, ny, nz), 1.0);
        const flip = nx * ox + ny * oy + nz * oz < 0.0 ? -1.0 : 1.0;
        nx *= flip / l;
        ny *= flip / l;
        nz *= flip / l;
        // flatten: coordinates in the plane of one face, so that no side of a stone ever smears its texture
        let tx = wd[3] - wd[0], ty = wd[4] - wd[1], tz = wd[5] - wd[2];
        const tl = ptOr(hypot3(tx, ty, tz), 1.0);
        tx /= tl;
        ty /= tl;
        tz /= tl;
        const ex = ny * tz - nz * ty, ey = nz * tx - nx * tz, ez = nx * ty - ny * tx;
        const uvs: number[] = [];
        for (let i = 0; i < 4; i++) {
            const dx = wd[i * 3] - wd[0], dy = wd[i * 3 + 1] - wd[1], dz = wd[i * 3 + 2] - wd[2];
            uvs.push(dx * tx + dy * ty + dz * tz + sh0);
            uvs.push(dx * ex + dy * ey + dz * ez + sh1);
        }
        this.w.quad(wd, [nx, ny, nz], uvs, vals);
    }

    /** A weathered lump of the local stone (rock): rand(n) = rand(rb + n, rk). */
    private rock(cu: number, cv: number, cww: number, radius: number, rb: int, rk: int, sky: number): void {
        const sx = 0.8 + this.rand(rb + 1, rk) * 0.55, sy = 0.55 + this.rand(rb + 2, rk) * 0.4, sw = 0.9 + this.rand(rb + 3, rk) * 0.9;
        const lean = (this.rand(rb + 4, rk) - 0.5) * 0.8;
        const o = ptO(7.0, 90.0, 0.82, 0.0, 0.5);
        o.sky = sky;
        const faces = this.rockFaces;
        const mid: number[] = [];
        this.pushP(mid, cu, cv, cww);
        for (let f = 0; f < faces.length; f += 9) {
            const pts: number[] = [];
            for (let c = 0; c < 3; c++) {
                const x = faces[f + c * 3], y = faces[f + c * 3 + 1], z = faces[f + c * 3 + 2];
                // the same corner must move the same way in every triangle that shares it
                const key: int = ptRound((x * 31.0 + 53.0) * 7.0) * 131 + ptRound((y * 29.0 + 47.0) * 5.0) * 17 + ptRound((z * 37.0 + 41.0) * 3.0);
                const broad = skSin(x * 3.1 + this.rand(rb + 5, rk) * 6.28) * skSin(y * 2.7 + this.rand(rb + 6, rk) * 6.28)
                    * skSin(z * 3.5 + this.rand(rb + 7, rk) * 6.28);
                const k = 0.86 + broad * 0.34 + this.rand(rb + 10 + (key % 977), rk) * 0.24;
                pts.push(cu + x * radius * sx * k);
                pts.push(cv + (y * sy + x * lean * 0.35) * radius * k);
                pts.push(cww + z * radius * sw * k);
            }
            const wd: number[] = [];
            const vals: number[] = [];
            for (let c = 0; c < 3; c++) {
                this.pushP(wd, pts[c * 3], pts[c * 3 + 1], pts[c * 3 + 2]);
                this.data(vals, pts[c * 3], pts[c * 3 + 1], o);
            }
            const ax = wd[3] - wd[0], ay = wd[4] - wd[1], az = wd[5] - wd[2];
            const bx = wd[6] - wd[0], by = wd[7] - wd[1], bz = wd[8] - wd[2];
            let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
            const flip = nx * (wd[0] - mid[0]) + ny * (wd[1] - mid[1]) + nz * (wd[2] - mid[2]) < 0.0 ? -1.0 : 1.0;
            const l = ptOr(hypot3(nx, ny, nz), 1.0) * flip;
            nx /= l;
            ny /= l;
            nz /= l;
            const flat = Math.abs(ny) > 0.72;
            const uvs: number[] = [];
            for (let c = 0; c < 3; c++) {
                const u = pts[c * 3], v = pts[c * 3 + 1], ww = pts[c * 3 + 2];
                if (flat) {
                    uvs.push(ww);
                    uvs.push(u);
                } else {
                    uvs.push(Math.abs(nx) > 0.6 ? ww : u);
                    uvs.push(v);
                }
            }
            this.w.polyVals(wd, nx, ny, nz, uvs, vals);
        }
    }

    // ---- rock breaking out of the cutting beyond the ends of the wing walls ----
    private buildRocks(): void {
        const zp = this.zp, out = this.out;
        for (let si = 0; si < 2; si++) {
            const s = si == 0 ? -1.0 : 1.0;
            // none on the side of the way out that the exit shot stands on: close to, they read as lumps
            const count = out > 0.0 ? (s > 0.0 ? 0 : 22) : 9;
            for (let i = 0; i < count; i++) {
                const key = i + (s > 0.0 ? 300 : 0);
                const ww = 18.4 + Math.pow(this.rand(key, 71), 1.2) * 22.0;
                const z = zp + out * ww;
                const u = 3.75 + this.rand(key, 72) * 4.2;
                // (smaller and fewer at the way out, which the exit shot looks at: big ones read as set-down lumps)
                if (out > 0.0 && i % 2 != 0) {
                    continue;
                }
                const r73 = this.rand(key, 73);
                const radius = (0.28 + r73 * r73 * 0.85) * (out > 0.0 ? 0.7 : 1.0);
                const ground = this.ground.at(s * u, z);
                if (ground < 0.25) {
                    continue;                        // only where there is still a slope to break out of
                }
                this.rock(s * u, ground - radius * 0.56, ww, radius, key * 97, 74, this.sky.at(ww));
            }
        }
    }

    // ---- where the slopes of the cutting run into the mouth they are walled in coursed stone ----
    private buildMouth(): void {
        const zp = this.zp, out = this.out, zRef = this.zRef;
        for (let si = 0; si < 2; si++) {
            const s = si == 0 ? -1.0 : 1.0;
            const z = zp + out * 0.3;
            const x = this.X(zp + out * 0.02), y = this.Y(zp + out * 0.02);
            const sx = this.X(z);
            const pu: number[] = [3.1, 3.8, 4.6, 5.5];
            const pv: number[] = [];
            for (let i = 0; i < 4; i++) {
                pv.push(this.height(sx + s * pu[i], z, true) - this.Y(z) + 0.2);
            }
            for (let i = 0; i < 3; i++) {
                const u0 = pu[i], v0 = pv[i], u1 = pu[i + 1], v1 = pv[i + 1];
                const cu: number[] = [u0, u1, u1, u0];
                const cvv: number[] = [-1.7, -1.7, v1, Math.max(-1.6, v0)];
                const q: number[] = [];
                const uvs: number[] = [];
                const vals: number[] = [];
                const wo = ptO(0.0, Math.max(v0, v1), 0.4, 0.55, PT_UNSET);
                for (let k = 0; k < 4; k++) {
                    q.push(x + s * cu[k]);
                    q.push(y + cvv[k]);
                    q.push(zp + out * 0.015 - zRef);
                    uvs.push(cu[k]);
                    uvs.push(cvv[k]);
                    this.data(vals, cu[k], cvv[k], wo);
                }
                this.w.quad(q, [0.0, 0.0, -out], uvs, vals);
                // courses of rough stone stand out from it, each stopping short of the slope above
                let c = 0;
                for (let base = -1.1; base < Math.max(v0, v1) - 0.1; base += 0.3) {
                    for (let cu0 = u0 + (c % 2) * 0.16; cu0 < u1 - 0.1; cu0 += 0.34) {
                        const key = c * 71 + ptRound(cu0 * 53.0) + (s > 0.0 ? 4000 : 0);
                        const cw = Math.min(u1 - cu0, 0.24 + this.rand(key, 91) * 0.14);
                        const roof = v0 + (v1 - v0) * ((cu0 + cw / 2.0 - u0) / (u1 - u0)) - 0.06;
                        const top = Math.min(base + 0.27, roof);
                        if (top - base < 0.08) {
                            continue;
                        }
                        const stand = 0.02 + this.rand(key, 92) * 0.09;
                        const ov: number[] = [];
                        this.data(ov, cu0, top, ptO(7.0, 90.0, 0.5 + this.rand(key, 93) * 0.4, 0.15, PT_UNSET));
                        const fc: number[] = [cu0 + 0.03, base + 0.03, cu0 + cw - 0.03, base + 0.03, cu0 + cw - 0.03, top - 0.03, cu0 + 0.03, top - 0.03];
                        const ft: number[] = [cu0 + 0.008, base + 0.008, cu0 + cw - 0.008, base + 0.008, cu0 + cw - 0.008, top - 0.008, cu0 + 0.008, top - 0.008];
                        const fq: number[] = [];
                        for (let k = 0; k < 4; k++) {
                            ptAt(fq, x, y, s, zp, out, zRef, fc[k * 2], fc[k * 2 + 1], stand);
                        }
                        this.w.quad(fq, [0.0, 0.0, -out], [fc[0], fc[1], fc[2], fc[3], fc[4], fc[5], fc[6], fc[7]], ptRepeat4(ov));
                        for (let e = 0; e < 4; e++) {
                            const e1 = (e + 1) % 4;
                            const n0 = e == 1 ? 1.0 : e == 3 ? -1.0 : 0.0, n1 = e == 0 ? -1.0 : e == 2 ? 1.0 : 0.0;
                            const eq: number[] = [];
                            ptAt(eq, x, y, s, zp, out, zRef, ft[e * 2], ft[e * 2 + 1], 0.0);
                            ptAt(eq, x, y, s, zp, out, zRef, ft[e1 * 2], ft[e1 * 2 + 1], 0.0);
                            ptAt(eq, x, y, s, zp, out, zRef, fc[e1 * 2], fc[e1 * 2 + 1], stand);
                            ptAt(eq, x, y, s, zp, out, zRef, fc[e * 2], fc[e * 2 + 1], stand);
                            this.w.quad(eq, [s * n0 * 0.7, n1 * 0.7, -out * 0.7],
                                [ft[e * 2], ft[e * 2 + 1], ft[e1 * 2], ft[e1 * 2 + 1], fc[e1 * 2], fc[e1 * 2 + 1], fc[e * 2], fc[e * 2 + 1]], ptRepeat4(ov));
                        }
                    }
                    c++;
                }
                // a weathered coping rides the top of the wedge, down into the toe of the slope
                const top0 = Math.max(-1.6, v0), top1 = v1;
                const along = ptOr(hypot2(u1 - u0, top1 - top0), 1.0);
                const nu = -(top1 - top0) / along, nv = (u1 - u0) / along;
                const STONES: int = Math.max(1, ptRound(along / 0.42));
                for (let n = 0; n < STONES; n++) {
                    const key = i * 31 + n + (s > 0.0 ? 6000 : 5500);
                    const f0 = n / STONES + 0.02, f1 = (n + 1) / STONES - 0.02;
                    const ua = u0 + (u1 - u0) * f0, ub = u0 + (u1 - u0) * f1;
                    const va = top0 + (top1 - top0) * f0, vb = top0 + (top1 - top0) * f1;
                    const high = 0.07 + this.rand(key, 99) * 0.1, deep = -0.4 - this.rand(key, 100) * 0.07;
                    const ov: number[] = [];
                    this.data(ov, ua, va, ptO(7.0, 90.0, 0.62 + this.rand(key, 101) * 0.5, 0.12, PT_UNSET));
                    const shift = this.rand(key, 102) * 9.0;
                    const q1: number[] = [];
                    ptLip(q1, x, y, s, zp, out, zRef, ua, va + high, deep);
                    ptLip(q1, x, y, s, zp, out, zRef, ub, vb + high * 0.8, deep);
                    ptLip(q1, x, y, s, zp, out, zRef, ub, vb + high * 0.8, 0.12);
                    ptLip(q1, x, y, s, zp, out, zRef, ua, va + high, 0.12);
                    this.w.quad(q1, [s * nu, nv, 0.0], [shift, 0.0, shift + 0.42, 0.0, shift + 0.42, 0.5, shift, 0.5], ptRepeat4(ov));
                    const q2: number[] = [];
                    ptLip(q2, x, y, s, zp, out, zRef, ua, va - 0.12, deep);
                    ptLip(q2, x, y, s, zp, out, zRef, ub, vb - 0.12, deep);
                    ptLip(q2, x, y, s, zp, out, zRef, ub, vb + high * 0.8, deep);
                    ptLip(q2, x, y, s, zp, out, zRef, ua, va + high, deep);
                    this.w.quad(q2, [0.0, 0.0, -out], [shift, 0.0, shift + 0.42, 0.0, shift + 0.42, 0.24, shift, 0.24], ptRepeat4(ov));
                    for (let e = 0; e < 2; e++) {
                        const uu = e == 0 ? ua : ub, vv = e == 0 ? va : vb, h = e == 0 ? high : high * 0.8;
                        const q3: number[] = [];
                        ptLip(q3, x, y, s, zp, out, zRef, uu, vv - 0.12, deep);
                        ptLip(q3, x, y, s, zp, out, zRef, uu, vv - 0.12, 0.12);
                        ptLip(q3, x, y, s, zp, out, zRef, uu, vv + h, 0.12);
                        ptLip(q3, x, y, s, zp, out, zRef, uu, vv + h, deep);
                        this.w.quad(q3, [s * (uu == ua ? -1.0 : 1.0), 0.0, 0.0], [shift, 0.0, shift + 0.5, 0.0, shift + 0.5, 0.2, shift, 0.2], ptRepeat4(ov));
                    }
                }
            }
        }
    }

    // ---- fallen stone at the foot of the batters and along the open cutting ----
    // One side's (si 0: s = -1) loose stones of one kind: 0 at the portal's foot, 1 banked along the wing
    // wall's footing, 2 along the foot of the open cutting (buildFallen's, in its order).
    private buildFallenPart(si: int, kind: int): void {
        const zp = this.zp, out = this.out;
        {
            const s = si == 0 ? -1.0 : 1.0;
            for (let i = 0; i < (kind == 0 ? 17 : 0); i++) {
                const key = i + (s > 0.0 ? 800 : 700);
                const ww = 0.62 + Math.pow(this.rand(key, 95), 1.6) * 1.9;
                const u = 2.95 + this.rand(key, 96) * 1.75;
                const r97 = this.rand(key, 97);
                const radius = 0.06 + r97 * r97 * 0.17;
                const toe = this.ground.at(s * u, zp + out * ww);
                if (ww >= 0.95 && toe > -0.25) {
                    continue;            // that is up the batter: fallen stone lies at its foot
                }
                const rest = ww < 0.95 ? -0.6 : Math.max(toe, -0.78);
                this.rock(s * u, rest + radius * 0.14, ww, radius, key * 83, 98, this.sky.at(ww));
            }
            // fallen stone banked against the footing of the wing wall, all the way along it
            const along: int = kind != 1 ? 0 : out > 0.0 ? 66 : 30;
            for (let i = 0; i < along; i++) {
                const key = i + (s > 0.0 ? 1800 : 1600);
                const ww = 1.1 + ((i + this.rand(key, 121)) / along) * 17.5;
                const u = 3.14 + this.rand(key, 122) * 0.3;
                const r123 = this.rand(key, 123);
                const radius = 0.06 + r123 * r123 * 0.14;
                this.rock(s * u, this.ground.at(s * u, zp + out * ww) + radius * 0.12, ww, radius, key * 91, 124, this.sky.at(ww));
            }
            // and along the foot of the open cutting beyond them, where the slope sheds its stones into the drain
            const foot: int = kind != 2 ? 0 : out > 0.0 ? 64 : 22;
            for (let i = 0; i < foot; i++) {
                const key = i + (s > 0.0 ? 1400 : 1200);
                const ww = 17.5 + this.rand(key, 111) * 29.0;
                const u = 3.4 + Math.pow(this.rand(key, 112), 1.7) * 1.5;
                const radius = 0.05 + Math.pow(this.rand(key, 113), 3.0) * 0.2;
                const g = this.ground.at(s * u, zp + out * ww);
                if (g < -0.85) {
                    continue;
                }
                this.rock(s * u, g + radius * 0.1, ww, radius, key * 89, 114, this.sky.at(ww));
            }
        }
    }

    // ---- ivy: creepers spilling over the parapet and down the pilasters, and scrub crowding the top of the face ----
    private ivyCard(w: SkWriter, u: number, v: number, ww: number, size: number, tint: number, tiltU: number, tiltV: number, roll: number): void {
        // three's Vector3 arithmetic: normalize() multiplies by 1 / length()
        let nx = tiltU, ny = tiltV, nz = 1.0;
        let inv = 1.0 / ptOr(Math.sqrt(nx * nx + ny * ny + nz * nz), 1.0);
        nx *= inv;
        ny *= inv;
        nz *= inv;
        let rx = 1.0 + nx * -nx, ry = 0.0 + ny * -nx, rz = 0.0 + nz * -nx;
        inv = 1.0 / ptOr(Math.sqrt(rx * rx + ry * ry + rz * rz), 1.0);
        rx *= inv;
        ry *= inv;
        rz *= inv;
        const ux = ny * rz - nz * ry, uy = nz * rx - nx * rz, uz = nx * ry - ny * rx;
        const c = skCos(roll), s = skSin(roll);
        const half = size / 2.0;
        const axx = (rx * c + ux * s) * half, axy = (ry * c + uy * s) * half, axz = (rz * c + uz * s) * half;
        const ayx = (ux * c + rx * -s) * half, ayy = (uy * c + ry * -s) * half, ayz = (uz * c + rz * -s) * half;
        const q: number[] = [];
        for (let k = 0; k < 4; k++) {
            const i = k == 0 || k == 3 ? -1.0 : 1.0, j = k < 2 ? -1.0 : 1.0;
            this.pushP(q, u + axx * i + ayx * j, v + axy * i + ayy * j, ww + axz * i + ayz * j);
        }
        const h = this.horizonHigh;
        w.quad(q, [nx, ny, nz * this.out], [0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0], [tint, h, tint, h, tint, h, tint, h]);
    }

    private clump(w: SkWriter, u: number, v: number, ww: number, ru: number, rv: number, count: int, tint: number): void {
        for (let i = 0; i < count; i++) {
            const du = this.gauss() * ru;
            const dv = this.gauss() * rv;
            const depth = Math.max(0.0, 1.0 - hypot2(du / (ru * 1.4), dv / (rv * 1.4)));
            const a = this.next(), b = this.next(), c = this.next(), d = this.next(), e = this.next(), f = this.next();
            this.ivyCard(w, u + du, v + dv, ww + depth * 0.34 + a * 0.14, 0.36 + b * 0.42, tint + (c - 0.5) * 0.5,
                (d - 0.5) * 1.3, (e - 0.28) * 1.1, (f - 0.5) * 1.8);
        }
    }

    /** A loose spray of small leaves: for growth the exit shot passes close by, where `clump` reads as a ball. */
    private spray(w: SkWriter, u: number, v: number, ww: number, ru: number, rv: number, count: int, tint: number): void {
        for (let i = 0; i < count; i++) {
            const gu = this.gauss();
            const gv = this.gauss();
            const gw = this.gauss();
            const a = this.next(), b = this.next(), c = this.next(), d = this.next(), e = this.next(), f = this.next();
            this.ivyCard(w, u + gu * ru, v + gv * rv, ww + gw * ru * 1.8 + a * 0.1, 0.13 + b * 0.17, tint + (c - 0.5) * 0.5,
                (d - 0.5) * 1.9, (e - 0.3) * 1.6, (f - 0.5) * 3.0);
        }
    }

    private buildIvy(): SkWriter {
        const w = new SkWriter(2);
        const zp = this.zp, out = this.out, FRONT = PT_FRONT, BACK = PT_BACK;
        this.seqN = 0;
        this.seqK = out > 0.0 ? 7 : 3;
        const heavy = this.next() < 0.5 ? -1.0 : 1.0;
        // a curtain of ivy climbing one pilaster, thinner growth on the other
        for (let k = 0; k < 16; k++) {
            const v = 5.5 + k * 0.55;
            const g = this.gauss();
            const r = this.next();
            this.clump(w, heavy * (8.5 + g * 0.5 + skSin(k * 0.9) * 0.35), v, FRONT + 0.66, 0.5 + 0.25 * skSin(k * 1.7), 0.4, 24, 0.35 + r * 0.3);
        }
        this.clump(w, heavy * 7.5, 13.7, FRONT + 0.8, 0.8, 0.35, 50, 0.55);
        this.clump(w, heavy * 9.3, 12.8, FRONT + 0.3, 0.7, 0.9, 60, 0.4);
        this.clump(w, -heavy * 9.2, 10.6, FRONT + 0.35, 0.65, 1.0, 55, 0.3);
        // trails hanging over the coping
        for (let t = 0; t < 11; t++) {
            const u = (this.next() - 0.5) * 19.0;
            if (Math.abs(u) < 2.4) {
                continue;
            }
            const len = 0.7 + this.next() * 2.1;
            for (let v = 13.28; v > 13.28 - len; v -= 0.24) {
                const g = this.gauss();
                this.clump(w, u + g * 0.14 + skSin(v * 2.1 + t) * 0.12, v, FRONT + (v > 12.9 ? 0.24 : v > 11.0 ? 0.04 : 0.62), 0.17, 0.1, 4, 0.5);
            }
        }
        // scrub and bramble standing along the top of the wall, hiding the edge where the hill begins
        for (let u = -11.5; u <= 11.5; u += 0.75) {
            const size = 0.45 + this.next() * 0.75;
            if (Math.abs(u) < 2.2) {
                continue;
            }
            const g = this.gauss();
            const a = this.next(), b = this.next(), c = this.next();
            this.clump(w, u + g * 0.2, 12.7 + a * 0.55 + size * 0.3, BACK - 0.55 - b * 0.5, size * 0.62, size * 0.42,
                ptRound(12.0 + size * 12.0), 0.15 + c * 0.6);
        }
        // small ferns rooted in a few joints of the pitching, lying close against the slope
        for (let si = 0; si < 2; si++) {
            const s = si == 0 ? -1.0 : 1.0;
            for (let i = 0; i < 20; i++) {
                const ww = 0.8 + this.next() * 14.0;
                const u = 3.8 + this.next() * 5.4;
                const z = zp + out * ww;
                const limit = 11.3 - 10.2 * Math.pow(Math.min(1.0, Math.max(0.0, ww / 18.5)), 0.9);
                const v = this.height(this.X(z) + s * u, z, true) - this.Y(z) + 0.25;
                if (v > limit - 0.4) {
                    continue;
                }
                const slope = ((this.height(this.X(z) + s * (u + 0.4), z, true) - this.Y(z))
                    - (this.height(this.X(z) + s * (u - 0.4), z, true) - this.Y(z))) / 0.8;
                const sprigs: int = 3 + Math.floor(this.next() * 6.0);
                for (let k = 0; k < sprigs; k++) {
                    const du = this.gauss() * 0.22;
                    const a = this.next();
                    const g = this.gauss();
                    const b = this.next(), c = this.next(), d = this.next(), e = this.next(), f = this.next();
                    this.ivyCard(w, s * (u + du), v + du * slope + 0.05 + a * 0.08, ww + g * 0.3, 0.16 + b * 0.2,
                        0.45 + c * 0.6, -s * (0.8 + d * 0.8), 0.9 + e * 0.6, (f - 0.5) * 3.0);
                }
            }
        }
        // along the copings of the wing walls
        for (let si = 0; si < 2; si++) {
            const s = si == 0 ? -1.0 : 1.0;
            for (let ww = 1.5; ww < 15.0; ww += 1.6) {
                if (this.next() < 0.35) {
                    continue;
                }
                const z = zp + out * ww;
                const limit = 11.3 - 10.2 * Math.pow(Math.min(1.0, Math.max(0.0, ww / 18.5)), 0.9);
                let u = 3.6;
                while (u < 10.2 && this.height(this.X(z) + s * u, z, false) - this.Y(z) < limit) {
                    u += 0.5;
                }
                const tone = 0.15 + this.next() * 0.5;
                for (let k = 0; k < 3; k++) {
                    const g0 = this.gauss();
                    const a = this.next();
                    const g1 = this.gauss();
                    const b = this.next(), c = this.next(), d = this.next();
                    this.spray(w, s * (u + 0.5) + g0 * 0.3, limit + 0.2 + a * 0.16, ww + g1 * 0.9,
                        0.14 + b * 0.18, 0.06 + c * 0.08, 5 + Math.floor(d * 8.0), tone);
                }
            }
        }
        // curtains of ivy slumping over those copings and creeping down the stonework, broad at the head and
        // tailing away, with brambles heaped on top that overhang the cutting
        for (let si = 0; si < 2; si++) {
            const s = si == 0 ? -1.0 : 1.0;
            const face = si == 0 ? this.faceM : this.faceP;
            for (let ww = 1.1 + this.next(); ww < Math.min(17.0, face.last - 1.0); ww += 1.5 + this.next() * 2.1) {
                if (face.length(ww) < 1.4) {
                    continue;
                }
                const slope = face.length(ww);
                const r0 = this.next();
                const r1 = this.next();
                const drop = Math.min(slope * 0.72, 0.9 + r0 * r1 * 4.6);
                const tint = 0.2 + this.next() * 0.65;
                for (let down = 0.0; down < drop; down += 0.26) {
                    const t = down / drop;
                    const g = this.gauss();
                    const p = face.at(ww + skSin(down * 2.3 + ww) * 0.22 + g * 0.1, 1.0 - down / slope);
                    const spread = (1.0 - t * 0.75) * (0.46 + 0.26 * skSin(down * 3.1 + ww * 2.0));
                    // thin and ragged at the head, where too many leaves in one place bunch into a ball
                    const leaves: int = ptRound(8.0 * (1.0 - t * 0.55) * Math.min(1.0, 0.25 + down * 0.7));
                    for (let k = 0; k < leaves; k++) {
                        const across = this.gauss() * spread;
                        const out2 = 0.08 + this.next() * 0.14;
                        const gv = this.gauss();
                        const b = this.next(), c = this.next(), d = this.next(), e = this.next(), f = this.next();
                        this.ivyCard(w, p.u + p.nu * out2, p.v + p.nv * out2 + gv * 0.1, p.ww + across, 0.15 + b * 0.22 * (1.0 - t * 0.4),
                            tint + (c - 0.5) * 0.4, p.nu * (1.6 + d), p.nv * (1.2 + e), (f - 0.5) * 2.4);
                    }
                }
                if (this.next() < 0.62) {
                    // a few loose sprays along the lip, each trailing over the edge: never one round bush
                    const lip = face.at(ww, 1.0);
                    for (let k = 0; k < 3; k++) {
                        const along = ww + this.gauss() * 1.3;
                        const hang = this.next() * 0.45;
                        const a = this.next(), b = this.next(), c = this.next(), d = this.next();
                        this.spray(w, lip.u - s * (0.02 + hang * 0.2), lip.v + 0.1 + a * 0.12 - hang * 0.3, along,
                            0.1 + b * 0.14, 0.05 + c * 0.07, 4 + Math.floor(d * 7.0), tint * 0.6);
                    }
                }
            }
        }
        return w;
    }

    /**
     * A skin of rough turf laid exactly on the slopes of the cutting, on the terrain mesh's own rows, columns
     * and diagonals, a finger's width above it, with its texture measured down the slope.
     */
    private buildTurf(): SkWriter {
        const w = new SkWriter(2);
        const zp = this.zp, out = this.out, zRef = this.zRef;
        const rz: number[] = [zp + out * 0.02];
        const rs: number[] = [zp + out * 0.3];
        const first = out > 0.0 ? Math.ceil((zp + 0.45) / 2.5) * 2.5 : Math.floor((zp - 0.45) / 2.5) * 2.5;
        for (let z = first; Math.abs(z - zp) < 52.0; z += out * 2.5) {
            rz.push(z);
            rs.push(z);
        }
        const columns: number[] = [];
        for (const c of terrainColumns()) {
            if (c >= 3.05 && c <= 14.0) {
                columns.push(c);
            }
        }
        const nr = rz.length, nc = columns.length;
        for (let si = 0; si < 2; si++) {
            const s = si == 0 ? -1.0 : 1.0;
            // grid: (x, height, z) per row and column
            const grid: number[] = [];
            for (let r = 0; r < nr; r++) {
                const x = this.X(rz[r]);
                for (let c = 0; c < nc; c++) {
                    grid.push(x + s * columns[c]);
                    grid.push(this.height(x + s * columns[c], rs[r], true));
                    grid.push(rz[r]);
                }
            }
            // vertices: p 3, n 3, uv 2, cover, sky
            const vs: number[] = [];
            for (let r = 0; r < nr; r++) {
                let slant = 0.0;
                const ww = Math.abs(rz[r] - zp);
                for (let c = 0; c < nc; c++) {
                    const p = (r * nc + c) * 3;
                    if (c > 0) {
                        slant += hypot2(grid[p] - grid[p - 3], grid[p + 1] - grid[p - 2]);
                    }
                    const a = (r * nc + Math.max(0, c - 1)) * 3, b = (r * nc + Math.min(nc - 1, c + 1)) * 3;
                    const near = (Math.max(0, r - 1) * nc + c) * 3, far = (Math.min(nr - 1, r + 1) * nc + c) * 3;
                    const rise = Math.abs(grid[b + 1] - grid[a + 1]) / Math.max(0.1, Math.abs(grid[b] - grid[a]));
                    // across the line crossed with along it, turned to face up
                    const ux = grid[b] - grid[a], uy = grid[b + 1] - grid[a + 1], uz = grid[b + 2] - grid[a + 2];
                    const vx = grid[far] - grid[near], vy = grid[far + 1] - grid[near + 1], vz = grid[far + 2] - grid[near + 2];
                    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
                    const l = ptOr(hypot3(nx, ny, nz), 1.0) * (ny < 0.0 ? -1.0 : 1.0);
                    nx /= l;
                    ny /= l;
                    nz /= l;
                    // (ragged along the foot too, where it meets the cinders)
                    const cover = Math.min(c > 0 ? 1.0 : 0.22, Math.max(0.0, (rise - 0.07) / 0.28)) * Math.min(1.0, Math.max(0.0, (50.0 - ww) / 8.0));
                    vs.push(grid[p]);
                    vs.push(grid[p + 1] + 0.025);
                    vs.push(grid[p + 2] - zRef);
                    vs.push(nx);
                    vs.push(ny);
                    vs.push(nz);
                    vs.push(rz[r] - zp);
                    vs.push(slant);
                    vs.push(cover);
                    vs.push(this.sky.at(ww));
                }
            }
            for (let r = 0; r < nr - 1; r++) {
                for (let c = 0; c < nc - 1; c++) {
                    const cs: int[] = [r * nc + c, (r + 1) * nc + c, (r + 1) * nc + c + 1, r * nc + c + 1];
                    let all = true;
                    for (let k = 0; k < 4; k++) {
                        if (vs[cs[k] * 10 + 8] > 0.02) {
                            all = false;
                        }
                    }
                    if (all) {
                        continue;
                    }
                    const ids: int[] = [];
                    for (let k = 0; k < 4; k++) {
                        const o = cs[k] * 10;
                        ids.push(w.vertWith(vs[o], vs[o + 1], vs[o + 2], vs[o + 3], vs[o + 4], vs[o + 5], vs[o + 6], vs[o + 7], vs, o + 8));
                    }
                    // the same diagonal as the terrain's: from the next row to the next column outward on the +x side
                    if (s > 0.0) {
                        w.orientedTri(ids[0], ids[1], ids[3]);
                        w.orientedTri(ids[3], ids[1], ids[2]);
                    } else {
                        w.orientedTri(ids[0], ids[1], ids[2]);
                        w.orientedTri(ids[0], ids[2], ids[3]);
                    }
                }
            }
        }
        return w;
    }

    /** A card of leaves at (u, v, ww) facing (nu, nv, nw) in (lateral, height, out) terms (buildScrub's card). */
    private scrubCard(w: SkWriter, leaf: number[], u: number, v: number, ww: number, size: number,
        nu: number, nv: number, nw: number, roll: number): void {
        let nx = nu, ny = nv, nz = nw;
        let inv = 1.0 / ptOr(Math.sqrt(nx * nx + ny * ny + nz * nz), 1.0);
        nx *= inv;
        ny *= inv;
        nz *= inv;
        // right = world up (0, 1, 0) x normal
        let rx = 1.0 * nz - 0.0 * ny, ry = 0.0 * nx - 0.0 * nz, rz = 0.0 * ny - 1.0 * nx;
        if (rx * rx + ry * ry + rz * rz < 1e-4) {
            rx = 1.0;
            ry = 0.0;
            rz = 0.0;
        }
        inv = 1.0 / ptOr(Math.sqrt(rx * rx + ry * ry + rz * rz), 1.0);
        rx *= inv;
        ry *= inv;
        rz *= inv;
        const ux = ny * rz - nz * ry, uy = nz * rx - nx * rz, uz = nx * ry - ny * rx;
        const c = skCos(roll) * size * 0.5, s = skSin(roll) * size * 0.5;
        const ax = rx * c + ux * s, ay = ry * c + uy * s, aw = rz * c + uz * s;
        const bx = ux * c - rx * s, by = uy * c - ry * s, bw = uz * c - rz * s;
        const q: number[] = [];
        this.pushP(q, u - ax - bx, v - ay - by, ww - aw - bw);
        this.pushP(q, u + ax - bx, v + ay - by, ww + aw - bw);
        this.pushP(q, u + ax + bx, v + ay + by, ww + aw + bw);
        this.pushP(q, u - ax + bx, v - ay + by, ww - aw + bw);
        w.quad(q, [nx, ny, nz * this.out], [0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0],
            [leaf[0], leaf[1], leaf[0], leaf[1], leaf[0], leaf[1], leaf[0], leaf[1]]);
    }

    /**
     * Brambles, hazel and birch scrub heaped over the cutting: lumpy mounds of small leaf sprays, green, going
     * to gold and rust. None stands close by where the exit shot swings out on the sun side.
     */
    private buildScrub(): SkWriter {
        const w = new SkWriter(2);
        const zp = this.zp, out = this.out;
        this.seqN = 0;
        this.seqK = out > 0.0 ? 61 : 53;
        const leaf: number[] = [0.0, 0.0];
        const COUNT: int = out > 0.0 ? 110 : 30;
        for (let i = 0; i < COUNT; i++) {
            const s = this.next() < 0.5 ? -1.0 : 1.0;
            const ww = 9.0 + this.next() * 40.0;
            const u = 4.4 + this.next() * 7.0;
            if (out > 0.0 && s > 0.0 && ww > 31.0 && u < 9.0) {
                continue;
            }
            const z = zp + out * ww;
            const base = this.ground.at(s * u, z);
            if (base < -0.4 || base < ptCopingAt(ww) + 0.25) {
                continue;
            }
            const slope = this.ground.at(s * (u + 0.5), z) - this.ground.at(s * (u - 0.5), z);
            const r0 = this.next();
            const r1 = this.next();
            const radius = 0.3 + r0 * r1 * 0.8;
            // green, with drifts already turning
            const turn = skSin(ww * 0.43 + s * 1.7) + (this.next() - 0.5) * 1.1;
            const tone = turn > 0.95 ? 1.25 + this.next() * 0.5 : turn > 0.35 ? 0.75 + this.next() * 0.3 : 0.05 + this.next() * 0.4;
            leaf[1] = this.sky.at(ww);
            const lobes: int = 3 + Math.floor(this.next() * 3.0);
            for (let lobe = 0; lobe < lobes; lobe++) {
                const lu = s * u + (this.next() - 0.5) * radius * 1.7;
                const lw = ww + (this.next() - 0.5) * radius * 2.2;
                const r = radius * (0.45 + this.next() * 0.45);
                const lv = base + (lu - s * u) * s * slope + r * (0.35 + this.next() * 0.55);
                const leaves: int = ptRound(14.0 + r * 34.0);
                for (let k = 0; k < leaves; k++) {
                    const a = this.next() * Math.PI * 2.0;
                    const y = this.next() * 1.7 - 0.7;
                    const ring = Math.sqrt(Math.max(0.0, 1.0 - Math.min(1.0, y * y)));
                    const du = skCos(a) * ring, dw = skSin(a) * ring;
                    const shell = 0.62 + this.next() * 0.55;                      // ragged: some sprays stand well proud
                    leaf[0] = tone + (this.next() - 0.5) * 0.3 + Math.max(0.0, y) * 0.12;
                    const b = this.next(), c = this.next(), d = this.next(), e = this.next(), f = this.next();
                    this.scrubCard(w, leaf, lu + du * r * shell, lv + y * r * shell * 0.85, lw + dw * r * shell, 0.17 + b * 0.17,
                        du + (c - 0.5) * 0.9, y * 0.7 + 0.45 + (d - 0.5) * 0.7, dw + (e - 0.5) * 0.9, (f - 0.5) * 3.0);
                }
            }
        }
        return w;
    }

    /**
     * The banks of the cutting beyond the wing walls (side s): tufts of long dead grass, bracken and a little
     * green hanging down them, over the skin of rough turf.
     */
    private buildBanks(s: number): SkWriter {
        const w = new SkWriter(4);
        this.beginBanks(s);
        this.bankRange(w, s, 0, this.bankCount());
        return w;
    }

    // A bank's tufts (buildBanks's, BANK on the batter then TOE at its foot).
    private bankCount(): int {
        return this.out > 0.0 ? 1550 + 500 : 450 + 150;
    }

    // The bank of side s's rand() sequence, from its start.
    private beginBanks(s: number): void {
        this.seqN = 0;
        this.seqK = (this.out > 0.0 ? 17 : 13) + (s > 0.0 ? 40 : 0);
    }

    // Tufts [from, to) of side s's bank into w (the rand() sequence carried on from the last range).
    private bankRange(w: SkWriter, s: number, from: int, to: int): void {
        const zp = this.zp, out = this.out;
        const root: number[] = [0.0, 0.0, 0.0, 0.0];
        const mid: number[] = [0.0, 0.0, 0.0, 0.0];
        const tip: number[] = [0.0, 0.0, 0.0, 0.0];
        const c0: number[] = [0.0, 0.0, 0.0];
        const c1: number[] = [0.0, 0.0, 0.0];
        const q: number[] = [];
        // The exit shot looks straight down this cutting from a few yards off, so at the way out it is thickly grown.
        const BANK: int = out > 0.0 ? 1550 : 450;
        const TOE: int = out > 0.0 ? 500 : 150;      // short stuff down to the cinders, where bare slope showed as sand
        for (let i = from; i < to && i < BANK + TOE; i++) {
            const toe = i >= BANK;
            const ww = toe ? 15.0 + this.next() * 33.0 : 8.0 + this.next() * 39.0;
            let u = 0.0;
            if (toe) {
                const a = this.next();
                const b = this.next();
                u = 3.35 + a * b * 2.8;
            } else {
                const a = this.next();
                const b = this.next();
                const c = this.next();
                u = 3.7 + a * b * 3.0 + c * 4.6;
            }
            const ground = this.ground.at(s * u, zp + out * ww);
            if (ground < (toe ? -0.8 : -0.55) || ground < ptCopingAt(ww) + 0.12) {
                continue;   // under a coping the face is stone
            }
            const slope = (this.ground.at(s * (u + 0.4), zp + out * ww) - this.ground.at(s * (u - 0.4), zp + out * ww)) / 0.8;
            if (slope < (toe ? 0.04 : 0.16)) {
                continue;           // the banks only, not the open ground past them
            }
            // species keep together in drifts
            const drift = skSin(ww * 0.71 + s * 2.0) + skSin(u * 1.9 + ww * 0.23) + (this.next() - 0.5) * 0.9;
            const set: int = drift > 0.95 ? 1 : drift < -0.6 ? (this.next() < 0.5 ? 2 : 3) : 0;
            const pair: int = Math.floor(this.next() * ptStrawCount(set));
            linearFromHex(ptStrawHex(set, pair, 0), c0, 0);
            linearFromHex(ptStrawHex(set, pair, 1), c1, 0);
            // here and there a big tussock; and nothing tall where the exit shot passes close by
            const big = this.next() < 0.14 ? 1.55 : 1.0;
            const long = toe ? 0.14 + this.next() * 0.2 : (0.24 + this.next() * 0.34) * (s > 0.0 && ww > 32.0 && u < 7.0 ? 0.75 : big);
            const blades: int = 7 + Math.floor(this.next() * 4.0);
            const horizon = this.sky.at(ww);
            const shade = 0.74 + this.next() * 0.5;
            for (let c = 0; c < 3; c++) {
                root[c] = c0[c] * shade * 0.7;
                tip[c] = c1[c] * shade;
                mid[c] = c0[c] * shade + (c1[c] - c0[c]) * shade * 0.55;
            }
            root[3] = horizon;
            mid[3] = horizon;
            tip[3] = horizon;
            for (let k = 0; k < blades; k++) {
                const du = (this.next() - 0.5) * 0.3;
                const dw = (this.next() - 0.5) * 0.4;
                const rootU = s * (u + du), rootV = ground + du * slope - 0.03, rootW = ww + dw;
                const length = long * (0.6 + this.next() * 0.75);
                // each blade springs up and then arches over down the slope, toward the line
                const spread = (this.next() - 0.5) * 1.3;
                const fall = 0.1 + this.next() * 0.7;
                const midU = rootU - s * length * 0.24 * fall, midW = rootW + spread * length * 0.42, midV = rootV + length * 0.58;
                const tipU = rootU - s * length * 0.6 * fall, tipW = rootW + spread * length * 0.9, tipV = rootV + length * (1.0 - fall * 0.72);
                const wide = 0.022 + this.next() * 0.024;
                const nx = -s * 0.45, ny = 0.85, nz = 0.28 * Math.sign(ptOr(spread, 1.0));
                q.length = 0;
                this.pushP(q, rootU, rootV, rootW - wide);
                this.pushP(q, rootU, rootV, rootW + wide);
                this.pushP(q, midU, midV, midW + wide * 0.62);
                this.pushP(q, midU, midV, midW - wide * 0.62);
                this.pushP(q, tipU, tipV, tipW);
                const first = w.vertWith(q[0], q[1], q[2], nx, ny, nz, 0.0, 0.0, root, 0);
                w.vertWith(q[3], q[4], q[5], nx, ny, nz, 1.0, 0.0, root, 0);
                w.vertWith(q[6], q[7], q[8], nx, ny, nz, 1.0, 0.55, mid, 0);
                w.vertWith(q[9], q[10], q[11], nx, ny, nz, 0.0, 0.55, mid, 0);
                w.vertWith(q[12], q[13], q[14], nx, ny, nz, 0.5, 1.0, tip, 0);
                w.orientedQuad(first, first + 1, first + 2, first + 3);
                w.orientedTri(first + 3, first + 2, first + 4);
            }
        }
    }
}

/** meshV: the terrain mesh's column heights colV, followed column by column, at u. */
function ptMeshV(colV: number[], u: number): number {
    let i = 0;
    while (i < PT_COLS - 2 && ptTerrainCol(i + 1) < u) {
        i++;
    }
    const t = (u - ptTerrainCol(i)) / (ptTerrainCol(i + 1) - ptTerrainCol(i));
    return colV[i] + (colV[i + 1] - colV[i]) * t;
}

/** The mouth walls' points: (x + s u, y + v, zp + out (0.012 - depth) - zRef), appended to q. */
function ptAt(q: number[], x: number, y: number, s: number, zp: number, out: number, zRef: number, uu: number, vv: number, depth: number): void {
    q.push(x + s * uu);
    q.push(y + vv);
    q.push(zp + out * (0.012 - depth) - zRef);
}

/** The mouth copings' points (lip): (x + s u, y + v, zp + out ww - zRef), appended to q. */
function ptLip(q: number[], x: number, y: number, s: number, zp: number, out: number, zRef: number, uu: number, vv: number, ww: number): void {
    q.push(x + s * uu);
    q.push(y + vv);
    q.push(zp + out * ww - zRef);
}

/** One corner's extras, repeated for all four. */
function ptRepeat4(v: number[]): number[] {
    const r: number[] = [];
    for (let k = 0; k < 4; k++) {
        for (const x of v) {
            r.push(x);
        }
    }
    return r;
}
