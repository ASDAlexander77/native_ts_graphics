// The Golden Line's station town: the country station and the market town round it. A port of the
// geometry of golden-line's src/structures/station.js and src/structures/town.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// The station: a stone-edged platform, a brick station house with a canopy on cast-iron columns and its
// saw-tooth valance, running-in boards, benches and luggage, gas lamps, water tower, signal box, semaphore
// signals and the gated level crossing. Heights are measured from the rail. The town: houses on their
// streets (instanced prefabs, golden_line_houses.ts), the church and its churchyard, garden walls and
// fences, gas street lamps and the warm pools of light they throw after dark.
//
// buildTown writes each of the original's emitted meshes into its own writer, in the same order and to
// the bit, at the original's zRef; the house instances come out as town.js lists them.

import { World, TownPlan, hashFloat, hypot2, toInt32, LAMP_PLATFORM, LAMP_STREET } from "./golden_line_world";
import {
    SkWriter, SkItem, skBuiltWriter, skPaint, skHorizonTan, skSin, skCos, skTan,
    SKIP_TOP, SKIP_BOTTOM, SKIP_SIDE0,
    KIND_PLASTER, KIND_BRICK, KIND_ASHLAR, KIND_SLATE, KIND_PAINT, KIND_GLASS, KIND_IRON, KIND_TIMBER, KIND_RUST, KIND_LAMP,
    KIND_PAVING, KIND_WHITE, KIND_SIGNAL, KIND_COPING, KIND_GRAVEL, KIND_LEAD,
} from "./golden_line_structkit";
import {
    HsFrame, HsRoof, HS_SASH, HS_SMALL, hsQuad, hsPanel, hsRelief, hsWindowStone, hsDoorStone, hsWalls, hsQuoins,
    hsGableRoof, hsHipRoof, hsChimneyEx, hsLeanTo, hsClockFace, hsWriteChurch,
} from "./golden_line_houses";

/** Platform height above the rail. */
export const SN_PLATFORM_Y = 0.92;
const SN_DEG = Math.PI / 180.0;
const SN_IRON_GREEN: int = 0x24402f;
const SN_CREAM: int = 0xdfd3b2;
const SN_STONE_DEFAULT: int = 0xcfc3a6;

// garden boundaries (wallRun's types)
const SN_STONE: int = 0;
const SN_BRICK: int = 1;
const SN_PICKET: int = 2;
const SN_PALING: int = 3;

// what place() puts down
const SN_WATER_TOWER: int = 0;
const SN_WATER_CRANE: int = 1;
const SN_SIGNAL_BOX: int = 2;
const SN_KEEPER_HUT: int = 3;

/**
 * A finished station town, at zRef: one writer per mesh the original emits (built writers, but the signs
 * and the pools of lamp light, which carry position, normal and uv only), and the houses as instances of
 * the six prefabs (houses(v)).
 */
@final
export class TownBuild {
    name = "";
    zRef = 0.0;
    // the town's centre (record.focus)
    focusX = 0.0;
    focusZ = 0.0;
    stationPlatform: SkWriter = skBuiltWriter();
    stationFurniture: SkWriter = skBuiltWriter();
    // the running-in boards' lettered quads (station-signs)
    signs: SkWriter = new SkWriter(0);
    stationHouse: SkWriter = skBuiltWriter();
    stationYard: SkWriter = skBuiltWriter();
    church: SkWriter = skBuiltWriter();
    churchyard: SkWriter = skBuiltWriter();
    gardens: SkWriter = skBuiltWriter();
    streetLamps: SkWriter = skBuiltWriter();
    // the pools of lamp light (lamp-pools; empty if there are none)
    pools: SkWriter = new SkWriter(0);
    house0: SkItem[] = [];
    house1: SkItem[] = [];
    house2: SkItem[] = [];
    house3: SkItem[] = [];
    house4: SkItem[] = [];
    house5: SkItem[] = [];

    /** The instances of house prefab v (hsHousePrefab(v)). */
    @lends("this")
    houses(v: int): SkItem[] {
        if (v == 0) return this.house0;
        if (v == 1) return this.house1;
        if (v == 2) return this.house2;
        if (v == 3) return this.house3;
        if (v == 4) return this.house4;
        return this.house5;
    }
}

/** The town plan (copied out of the terrain's), the station's dimensions and the line about it. */
@final
class SnCtx {
    world: Shared<World>;
    name = "";
    seed: int = 0;
    zc = 0.0;
    S: int = 1;
    zRef = 0.0;
    // streets (d, z0, z1, width), lanes (z, d0, d1, width), houses (d, z, variant, yaw, scale, tint), lamps (d, z, kind)
    streets: number[] = [];
    lanes: number[] = [];
    houses: number[] = [];
    lamps: number[] = [];
    churchD = 0.0;
    churchZ = 0.0;
    churchYaw = 0.0;
    // the station (planTown's station)
    platformLen = 92.0;
    platformInner = 2.35;
    platformOuter = 7.6;
    buildingD = 0.0;
    buildingZ = 0.0;
    towerD = 0.0;
    towerZ = 0.0;
    boxD = 0.0;
    boxZ = 0.0;
    crossingZ = 0.0;
    horizon = 0.0;
    // the church as placed
    cx = 0.0;
    cy = 0.0;
    churchHorizon = 0.0;
    churchTurn = 0.0;
    // pools of lamp light: x, y, z (mesh coords), radius, flat (1) or on the ground (0)
    pools: number[] = [];

    constructor(world: Shared<World>, segIndex: int) {
        this.world = world;
        const seg = world.value.layout.segments[segIndex];
        this.seed = toInt32(seg.seed);
        const plan = world.value.terrain.features(seg).plan;
        if (plan == null) {
            return;
        }
        const zc = plan.zc;
        const side = plan.side;
        this.name = plan.name;
        this.zc = zc;
        this.S = side;
        this.zRef = snRound(zc);
        for (const s of plan.streets) {
            this.streets.push(s.d);
            this.streets.push(s.z0);
            this.streets.push(s.z1);
            this.streets.push(s.width);
        }
        for (const l of plan.lanes) {
            this.lanes.push(l.z);
            this.lanes.push(l.d0);
            this.lanes.push(l.d1);
            this.lanes.push(l.width);
        }
        for (const h of plan.houses) {
            const variant: number = h.variant;
            this.houses.push(h.d);
            this.houses.push(h.z);
            this.houses.push(variant);
            this.houses.push(h.yaw);
            this.houses.push(h.scale);
            this.houses.push(h.tint);
        }
        for (const l of plan.lamps) {
            const kind: number = l.kind;
            this.lamps.push(l.d);
            this.lamps.push(l.z);
            this.lamps.push(kind);
        }
        this.churchD = plan.churchD;
        this.churchZ = plan.churchZ;
        this.churchYaw = plan.churchYaw;
        this.buildingD = side * 12.4;
        this.buildingZ = zc - 6.0;
        this.towerD = -side * 8.5;
        this.towerZ = zc + 58.0;
        this.boxD = -side * 7.2;
        this.boxZ = zc - 66.0;
        this.crossingZ = zc + 118.0;
    }

    X(z: number): number {
        return this.world.value.track.X(z);
    }

    Y(z: number): number {
        return this.world.value.track.Y(z);
    }

    height(x: number, z: number): number {
        return this.world.value.terrain.height(x, z, true);
    }

    heightRaw(x: number, z: number): number {
        return this.world.value.terrain.height(x, z, false);
    }

    horizonTan(x: number, y: number, z: number): number {
        return skHorizonTan(this.world.value.terrain, x, y, z);
    }

    /** mesh coords from (d, height above rail, true z) */
    P(d: number, y: number, z: number): number[] {
        return [this.X(z) + d, this.Y(z) + y, z - this.zRef];
    }

    groundRel(d: number, z: number): number {
        return this.height(this.X(z) + d, z) - this.Y(z);
    }

    /** A ground point (x, y, true z) at offset d from the line. */
    point(d: number, z: number): number[] {
        const x = this.X(z) + d;
        return [x, this.height(x, z), z];
    }

    /** A churchyard point (x, y, true z) from the church's local (lx, lz). */
    yard(lx: number, lz: number): number[] {
        const cos = skCos(this.churchTurn), sin = skSin(this.churchTurn);
        const x = this.cx + lx * cos + lz * sin, z = this.churchZ - lx * sin + lz * cos;
        return [x, this.height(x, z), z];
    }

    onLane(d: number, z: number): boolean {
        const n: int = this.lanes.length / 4;
        for (let k = 0; k < n; k++) {
            const lz = this.lanes[k * 4], d0 = this.lanes[k * 4 + 1], d1 = this.lanes[k * 4 + 2], width = this.lanes[k * 4 + 3];
            if (Math.abs(z - lz) < width / 2.0 + 0.9 && d > snMin(d0, d1) - 1.0 && d < snMax(d0, d1) + 1.0) {
                return true;
            }
        }
        return false;
    }

    pool(x: number, y: number, z: number, r: number, flat: boolean): void {
        this.pools.push(x);
        this.pools.push(y);
        this.pools.push(z);
        this.pools.push(r);
        this.pools.push(flat ? 1.0 : 0.0);
    }
}

/** Builds segment segIndex's station and town (the segment must be a town). */
export function buildTown(world: Shared<World>, segIndex: int): TownBuild {
    const builder = new TownBuilder(world, segIndex);
    while (!builder.step()) {
    }
    return builder.take();
}

/** buildTown's town a part a step (in its order), to spread it over frames. */
@final
export class TownBuilder {
    private b = new TownBuild();
    private c: SnCtx;
    private part = 0;

    constructor(world: Shared<World>, segIndex: int) {
        this.c = new SnCtx(world, segIndex);
    }

    /** One part; true once the town is complete. */
    step(): boolean {
        const b = this.b;
        const c = this.c;
        const part = this.part;
        if (part == 0) {
            b.name = c.name;
            b.zRef = c.zRef;
            b.focusZ = c.zc;
            b.focusX = c.X(c.zc);
            c.horizon = c.horizonTan(c.X(c.zc), c.Y(c.zc) + 4.0, c.zc);
            snPlatform(c, b.stationPlatform);
        } else if (part == 1) {
            snFurniture(c, b.stationFurniture);
            snBoards(c, b.stationFurniture, b.signs);
        } else if (part == 2) {
            snStationHouse(c, b.stationHouse);
        } else if (part == 3) {
            snYard(c, b.stationYard);
        } else if (part < 10) {
            snHouseItems(c, b.houses(part - 4), part - 4);
        } else if (part == 10) {
            snChurch(c, b.church);
        } else if (part == 11) {
            snChurchyard(c, b.churchyard);
        } else if (part == 12) {
            snGardens(c, b.gardens);
        } else if (part == 13) {
            snStreetLamps(c, b.streetLamps);
            snPools(c, b.pools);
        }
        this.part++;
        return this.part >= 14;
    }

    /** The finished town, given up. */
    take(): TownBuild {
        let b = new TownBuild();
        [b, this.b] = [this.b, b];
        return b;
    }
}

// ---------------------------------------------------------------- station.js

/** setHorizon: the baked skyline tangent of what follows. */
function snHorizon(w: SkWriter, h: number): void {
    w.cur[6] = h;
}

function snStationQuad(c: SnCtx, w: SkWriter, za: number, zb: number, d0: number, d1: number, y0: number, y1: number,
    n0: number, n1: number, n2: number): void {
    const S = c.S;
    const n = snMax(1.0, Math.ceil((zb - za) / 4.0));
    for (let i = 0; i < n; i++) {
        const a = za + ((zb - za) * i) / n, b = za + ((zb - za) * (i + 1)) / n;
        const q0 = c.P(S * d0, y0, a), q1 = c.P(S * d0, y0, b), q2 = c.P(S * d1, y1, b), q3 = c.P(S * d1, y1, a);
        const uvs: number[] = Math.abs(n1) > 0.7 ? [a * 1.0, d0, b * 1.0, d0, b * 1.0, d1, a * 1.0, d1] : [a, y0, b, y0, b, y1, a, y1];
        hsQuad(w, q0, q1, q2, q3, [n0, n1, n2], uvs);
    }
}

function snPlatform(c: SnCtx, w: SkWriter): void {
    const S = c.S;
    const zc = c.zc;
    snHorizon(w, c.horizon);
    const bz = c.buildingZ;
    const half = c.platformLen / 2.0;
    const z0 = zc - half, z1 = zc + half;
    const inner = c.platformInner, outer = c.platformOuter;
    const Y = SN_PLATFORM_Y;
    // coping stones along the edge, each a separate slab, with the painted white line
    for (let z = z0; z < z1 - 0.05; z += 1.22) {
        const zb = snMin(z1, z + 1.2);
        skPaint(w, KIND_COPING, 0xaca492, 0, 0);
        const a0 = c.P(S * (inner - 0.09), Y - 0.15, z), a1 = c.P(S * (inner + 0.52), Y - 0.15, z);
        const a2 = c.P(S * (inner + 0.52), Y - 0.15, zb), a3 = c.P(S * (inner - 0.09), Y - 0.15, zb);
        const b0 = c.P(S * (inner - 0.09), Y, z), b1 = c.P(S * (inner + 0.52), Y, z);
        const b2 = c.P(S * (inner + 0.52), Y, zb), b3 = c.P(S * (inner - 0.09), Y, zb);
        w.hexa(snCat4(a0, a1, a2, a3), snCat4(b0, b1, b2, b3), 0);
    }
    skPaint(w, KIND_WHITE, 0xe9e4d4, 0, 0);
    snStationQuad(c, w, z0, z1, inner - 0.05, inner + 0.08, Y + 0.018, Y + 0.018, 0.0, 1.0, 0.0);
    skPaint(w, KIND_BRICK, 0x5e3a2c, 0, 0);
    snStationQuad(c, w, z0, z1, inner + 0.07, inner + 0.07, -0.95, Y - 0.14, -S, 0.0, 0.0);
    skPaint(w, KIND_PAVING, 0x8f8676, 0, 0);
    snStationQuad(c, w, z0, z1, inner + 0.5, outer, Y - 0.004, Y - 0.004, 0.0, 1.0, 0.0);
    skPaint(w, KIND_BRICK, 0x8a4c36, 0, 0);
    const buildingFront = Math.abs(c.buildingD) - 3.75;
    snStationQuad(c, w, z0, bz - 13.0, outer, outer, -1.2, Y, S, 0.0, 0.0);
    snStationQuad(c, w, bz + 13.0, z1, outer, outer, -1.2, Y, S, 0.0, 0.0);
    // the paving runs back to the doors of the station house
    skPaint(w, KIND_PAVING, 0x8f8676, 0, 0);
    snStationQuad(c, w, bz - 13.0, bz + 13.0, outer - 0.01, buildingFront + 0.35, Y - 0.006, Y - 0.006, 0.0, 1.0, 0.0);
    skPaint(w, KIND_BRICK, 0x8a4c36, 0, 0);
    for (let k = 0; k < 2; k++) {
        const zz = k == 0 ? bz - 13.0 : bz + 13.0;
        const nz = k == 0 ? -1.0 : 1.0;
        hsQuad(w, c.P(S * outer, -1.2, zz), c.P(S * (buildingFront + 0.35), -1.2, zz), c.P(S * (buildingFront + 0.35), Y, zz), c.P(S * outer, Y, zz),
            [0.0, 0.0, nz], []);
    }
    // ramps at either end
    for (let k = 0; k < 2; k++) {
        const end = k == 0 ? z0 : z1;
        const dir = k == 0 ? -1.0 : 1.0;
        const far = end + dir * 7.5;
        const low = snMax(-0.62, snMin(-0.45, c.groundRel(S * 5, far)));
        skPaint(w, KIND_PAVING, 0x7f776a, 0, 0);
        hsQuad(w, c.P(S * inner, Y - 0.005, end), c.P(S * outer, Y - 0.005, end), c.P(S * outer, low, far), c.P(S * inner, low, far),
            [0.0, 0.985, dir * 0.17], []);
        skPaint(w, KIND_BRICK, 0x77432f, 0, 0);
        for (let m = 0; m < 2; m++) {
            const d = m == 0 ? inner : outer;
            const n = m == 0 ? -S : S;
            const none: number[] = [];
            w.poly(snCat4(c.P(S * d, -1.2, end), c.P(S * d, Y - 0.01, end), c.P(S * d, low, far), c.P(S * d, -1.2, far)), n, 0.0, 0.0, none);
        }
    }
}

/** The fence behind the platform, then the furniture: benches, trolley, churns, flower tubs, gas lamps. */
function snFurniture(c: SnCtx, w: SkWriter): void {
    const S = c.S;
    const zc = c.zc;
    snHorizon(w, c.horizon);
    const bz = c.buildingZ;
    const half = c.platformLen / 2.0;
    const z0 = zc - half, z1 = zc + half;
    const outer = c.platformOuter;
    const Y = SN_PLATFORM_Y;
    // ---- fence behind the platform ----
    skPaint(w, KIND_WHITE, 0xd8d1bc, 0, 0);
    for (let k = 0; k < 2; k++) {
        const a = k == 0 ? z0 : bz + 13.2, b = k == 0 ? bz - 13.2 : z1;
        for (let z = a + 0.1; z < b; z += 0.19) {
            const p = c.P(S * (outer - 0.12), Y, z);
            w.box(p[0] - 0.012, p[1], p[2] - 0.045, p[0] + 0.012, p[1] + 0.98, p[2] + 0.045, SKIP_BOTTOM | SKIP_SIDE0 | (SKIP_SIDE0 << 2));
            const none: number[] = [];
            w.poly([p[0], p[1] + 0.98, p[2] - 0.045, p[0], p[1] + 0.98, p[2] + 0.045, p[0], p[1] + 1.08, p[2]], -S, 0.0, 0.0, none);
        }
        for (let z = a; z < b - 0.5; z += 2.4) {
            const e = snMin(b, z + 2.4);
            for (let m = 0; m < 2; m++) {
                const h = m == 0 ? 0.3 : 0.78;
                w.beam(c.P(S * (outer - 0.085), Y + h, z), c.P(S * (outer - 0.085), Y + h, e), 0.03, 0.07, 0);
            }
            w.beam(c.P(S * (outer - 0.07), Y, z), c.P(S * (outer - 0.07), Y + 1.12, z), 0.1, 0.1, 0);
        }
    }

    // ---- furniture ----
    for (let k = 0; k < 4; k++) {
        const z = k == 0 ? zc - 37.0 : k == 1 ? zc - 27.5 : k == 2 ? zc + 15.0 : zc + 31.0;
        const p = c.P(S * 6.9, Y, z);
        w.at(p[0], p[1], p[2], S > 0 ? Math.PI : 0.0);
        snBench(w);
        w.pop();
    }
    const t = c.P(S * 5.5, Y, bz + 15.5);
    w.at(t[0], t[1], t[2], 0.08);
    snTrolley(w);
    w.pop();
    for (let i = 0; i < 5; i++) {
        const p = c.P(S * (6.55 + (i % 2) * 0.46), Y, zc + 36.0 + i * 0.36);
        snChurn(w, p[0], p[1], p[2]);
    }
    // flower tubs along the fence
    for (let m = 0; m < 5; m++) {
        const z = m == 0 ? zc - 41.0 : m == 1 ? zc - 32.0 : m == 2 ? zc + 20.0 : m == 3 ? zc + 26.0 : zc + 41.0;
        const p = c.P(S * 7.05, Y, z);
        skPaint(w, KIND_TIMBER, 0x55391f, 0, 0);
        w.cyl(p[0], p[1], p[2], 0.28, 0.35, 0.42, 9);
        skPaint(w, KIND_PLASTER, 0x2f4a1e, 0, 0);
        w.cylinder(p[0], p[1] + 0.4, p[2], 0.33, 0.16, 0.24, 7, true, false, false, 0.0);
        for (let k = 0; k < 11; k++) {
            skPaint(w, KIND_PAINT, k % 3 == 0 ? 0xc0301f : k % 3 == 1 ? 0xd9a62a : 0xd8d4c4, 0, 0);
            const a = k * 2.4, r = 0.07 + (k % 4) * 0.065;
            w.cube(p[0] + skCos(a) * r, p[1] + 0.66 - r * 0.38, p[2] + skSin(a) * r, 0.065, 0.05, 0.065, 0);
        }
    }
    // gas lamps along the platform, clear of the canopy
    const n: int = c.lamps.length / 3;
    for (let k = 0; k < n; k++) {
        const ld = c.lamps[k * 3], lz = c.lamps[k * 3 + 1];
        const kind: int = c.lamps[k * 3 + 2];
        if (kind != LAMP_PLATFORM || (lz > bz - 14.5 && lz < bz + 13.5)) {
            continue;
        }
        const p = c.P(ld, Y, lz);
        snWriteLamp(w, p[0], p[1], p[2], 2.85);
        const g = c.P(ld - S * 0.9, Y + 0.025, lz);
        c.pool(g[0], g[1], g[2], 3.1, true);
    }
}

/** The running-in boards: their lettered faces into `signs`, their frames and posts into w. */
function snBoards(c: SnCtx, w: SkWriter, signs: SkWriter): void {
    const S = c.S;
    const zc = c.zc;
    const bz = c.buildingZ;
    const Y = SN_PLATFORM_Y;
    const buildingFront = Math.abs(c.buildingD) - 3.75;
    const facing = S > 0 ? -Math.PI / 2.0 : Math.PI / 2.0;
    for (let k = 0; k < 2; k++) {
        const z = k == 0 ? zc - 33.0 : zc + 24.0;
        const cc = c.P(S * 6.75, Y + 1.78, z);
        snBoard(w, signs, cc, facing, 3.7, 0.69);
        skPaint(w, KIND_PAINT, 0xded5bb, 0, 0);
        for (let m = 0; m < 2; m++) {
            const o = m == 0 ? -1.55 : 1.55;
            w.beam(c.P(S * 6.82, Y, z + o), c.P(S * 6.82, Y + 2.22, z + o), 0.11, 0.11, 0);
            const top = c.P(S * 6.82, Y + 2.22, z + o);
            w.cyl(top[0], top[1], z + o - c.zRef, 0.075, 0.01, 0.14, 8);
        }
    }
    // a board on the station house under the canopy and one over the cross wing doors
    snBoard(w, signs, c.P(S * (buildingFront - 0.04), Y + 2.95, bz - 7.9), facing, 3.0, 0.55);
    snBoard(w, signs, c.P(S * (buildingFront - 0.39), Y + 3.18, bz + 8.5), facing, 3.0, 0.52);
}

function snBoard(w: SkWriter, signs: SkWriter, centre: number[], yaw: number, width: number, height: number): void {
    const F = new HsFrame(centre[0], centre[1], centre[2], yaw);
    hsQuad(signs, F.at(-width / 2.0, -height / 2.0, 0.082), F.at(width / 2.0, -height / 2.0, 0.082), F.at(width / 2.0, height / 2.0, 0.082),
        F.at(-width / 2.0, height / 2.0, 0.082), F.normal(), [0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0]);
    skPaint(w, KIND_PAINT, 0x1f3528, 0, 0);
    hsRelief(w, F, -width / 2.0 - 0.07, -height / 2.0 - 0.07, width / 2.0 + 0.07, height / 2.0 + 0.07, -0.05, 0.045);
}

function snStationHouse(c: SnCtx, w: SkWriter): void {
    snHorizon(w, c.horizon);
    const origin = c.P(c.buildingD, SN_PLATFORM_Y, c.buildingZ);
    const yaw = c.S > 0 ? 0.0 : Math.PI;
    w.at(origin[0], origin[1], origin[2], yaw);
    const lanterns = snWriteStationHouse(w);
    w.pop();
    const n: int = lanterns.length / 3;
    for (let k = 0; k < n; k++) {
        const lx = lanterns[k * 3], lz = lanterns[k * 3 + 2];
        const cs = skCos(yaw);
        c.pool(origin[0] + lx * cs, origin[1] + 0.03, origin[2] + lz * cs, 3.4, true);
    }
}

/** place(): something standing on the ground at offset d, turned, with its own skyline. */
function snPlace(c: SnCtx, w: SkWriter, d: number, z: number, what: int, turn: number): void {
    const x = c.X(z) + d;
    const y = c.height(x, z);
    snHorizon(w, c.horizonTan(x, y + 4.0, z));
    w.at(x, y, z - c.zRef, turn);
    if (what == SN_WATER_TOWER) {
        snWaterTower(w);
    } else if (what == SN_WATER_CRANE) {
        snWaterCrane(w);
    } else if (what == SN_SIGNAL_BOX) {
        snSignalBox(w);
    } else {
        snKeeperHut(w, c.S);
    }
    w.pop();
}

/** Water tower, water crane, signal box, signals and the level crossing. */
function snYard(c: SnCtx, w: SkWriter): void {
    const S = c.S;
    const zc = c.zc;
    snPlace(c, w, c.towerD, c.towerZ, SN_WATER_TOWER, c.towerD > 0.0 ? 0.0 : Math.PI);
    // the crane column stands clear of the loading gauge; its arm swings parked along the line
    snPlace(c, w, snSign(c.towerD) * 4.35, c.towerZ - 5.5, SN_WATER_CRANE, c.towerD > 0.0 ? 0.0 : Math.PI);
    snPlace(c, w, c.boxD, c.boxZ, SN_SIGNAL_BOX, c.boxD > 0.0 ? Math.PI : 0.0);
    // signals on the driver's side, clear of the platform
    for (let k = 0; k < 3; k++) {
        const z = k == 0 ? zc - 112.0 : k == 1 ? zc + 78.0 : zc + 150.0;
        const clear = k != 2;
        const d = 3.95;
        const y = c.Y(z) - 0.7;
        snHorizon(w, c.horizon);
        snSignal(w, c.X(z) + d, y, z - c.zRef, clear, 7.2, 1.0);
    }

    // ---- level crossing ----
    const cz = c.crossingZ;
    snHorizon(w, c.horizonTan(c.X(cz), c.Y(cz) + 1.0, cz));
    const roadHalf = 2.5;
    // timber baulks between and beside the rails, leaving the flangeways open
    for (let k = 0; k < 3; k++) {
        const da = k == 0 ? -0.64 : k == 1 ? -3.3 : 0.87, db = k == 0 ? 0.64 : k == 1 ? -0.87 : 3.3;
        const planks = snRound((db - da) / 0.27);
        for (let i = 0; i < planks; i++) {
            const a = da + ((db - da) * i) / planks, b = da + ((db - da) * (i + 1)) / planks - 0.02;
            skPaint(w, KIND_TIMBER, i % 3 == 0 ? 0x52463a : 0x463a2e, 0, 0);
            w.hexa(snCat4(c.P(a, -0.2, cz - roadHalf), c.P(b, -0.2, cz - roadHalf), c.P(b, -0.2, cz + roadHalf), c.P(a, -0.2, cz + roadHalf)),
                snCat4(c.P(a, -0.012, cz - roadHalf), c.P(b, -0.012, cz - roadHalf), c.P(b, -0.012, cz + roadHalf), c.P(a, -0.012, cz + roadHalf)),
                SKIP_BOTTOM);
        }
    }
    // road ramps down to the lane on either side
    for (let m = 0; m < 2; m++) {
        const s: int = m == 0 ? -1 : 1;
        const levels: number[] = [3.3, 4.3, 5.8, 7.6, 9.6];
        for (let i = 0; i < levels.length - 1; i++) {
            const ya = snRampHeight(c, s, levels[i], i, cz), yb = snRampHeight(c, s, levels[i + 1], i + 1, cz);
            skPaint(w, KIND_GRAVEL, 0x9a8a6e, 0, 0);
            hsQuad(w, c.P(s * levels[i], ya, cz - roadHalf), c.P(s * levels[i], ya, cz + roadHalf), c.P(s * levels[i + 1], yb, cz + roadHalf),
                c.P(s * levels[i + 1], yb, cz - roadHalf), [0.0, 1.0, 0.0], []);
            for (let k = 0; k < 2; k++) {
                const e: int = k == 0 ? -1 : 1;
                hsQuad(w, c.P(s * levels[i], -0.9, cz + e * roadHalf), c.P(s * levels[i + 1], -0.9, cz + e * roadHalf),
                    c.P(s * levels[i + 1], yb, cz + e * roadHalf), c.P(s * levels[i], ya, cz + e * roadHalf), [0.0, 0.0, e], []);
            }
        }
        const gx = c.X(cz) + s * 3.85;
        snGate(w, gx, c.Y(cz) - 0.1, cz - roadHalf + 0.05 - c.zRef, cz + roadHalf - 0.05 - c.zRef);
        snWriteLamp(w, c.X(cz) + s * 4.6, c.Y(cz) - 0.45, cz - s * (roadHalf + 0.9) - c.zRef, 2.7);
        c.pool(c.X(cz) + s * 4.6, c.Y(cz) - 0.02, cz - s * (roadHalf + 0.9) - c.zRef, 3.0, true);
    }
    // the crossing keeper's hut
    snPlace(c, w, S * 6.9, cz + 5.6, SN_KEEPER_HUT, 0.0);
}

function snRampHeight(c: SnCtx, s: int, d: number, k: int, cz: number): number {
    if (k == 0) {
        return -0.025;
    }
    if (k == 4) {
        return c.groundRel(s * d, cz) + 0.02;
    }
    return snMax(c.groundRel(s * d, cz) + 0.06, -0.03 - (d - 3.3) * 0.13);
}

// ---------------------------------------------------------------- town.js

function snHouseItems(c: SnCtx, list: SkItem[], v: int): void {
    const n: int = c.houses.length / 6;
    for (let i = 0; i < n; i++) {
        const variant: int = c.houses[i * 6 + 2];
        if (variant != v) {
            continue;
        }
        const hd = c.houses[i * 6], hz = c.houses[i * 6 + 1], scale = c.houses[i * 6 + 4];
        const x = c.X(hz) + hd;
        const y = c.height(x, hz) - 0.04;
        const it = new SkItem();
        it.x = x;
        it.y = y;
        it.z = hz - c.zRef;
        it.yaw = c.houses[i * 6 + 3];
        it.sx = scale;
        it.sy = scale * (0.96 + hashFloat(i, 5, 0) * 0.1);
        it.sz = scale;
        it.d0 = hashFloat(c.seed, i, 1);
        it.d1 = c.horizonTan(x, y + 4.0, hz);
        it.d2 = 0.0;
        it.d3 = c.houses[i * 6 + 5];
        list.push(it);
    }
}

function snChurch(c: SnCtx, w: SkWriter): void {
    c.cx = c.X(c.churchZ) + c.churchD;
    c.cy = c.height(c.cx, c.churchZ) - 0.02;
    c.churchHorizon = c.horizonTan(c.cx, c.cy + 9.0, c.churchZ);
    snHorizon(w, c.churchHorizon);
    c.churchTurn = c.churchYaw + (c.churchD < 0.0 ? Math.PI : 0.0);
    w.at(c.cx, c.cy, c.churchZ - c.zRef, c.churchTurn);
    hsWriteChurch(w);
    w.pop();
}

/** Gravestones in loose rows, and the churchyard wall. */
function snChurchyard(c: SnCtx, w: SkWriter): void {
    snHorizon(w, c.churchHorizon);
    for (let i = 0; i < 46; i++) {
        const lx = -13.0 + hashFloat(i, 11, 0) * 29.0;
        const lz = (hashFloat(i, 12, 0) < 0.7 ? 1.0 : -1.0) * (7.6 + Math.floor(hashFloat(i, 13, 0) * 3.0) * 1.7);
        if (lx > -5.6 && lx < -0.9 && lz > 0.0 && lz < 11.0) {
            continue;
        }
        const p = c.yard(lx, lz);
        skPaint(w, KIND_COPING, hashFloat(i, 14, 0) < 0.3 ? 0x77756c : 0x9c968a, 0, 0);
        w.at(p[0], p[1], p[2] - c.zRef, c.churchTurn + Math.PI / 2.0 + (hashFloat(i, 15, 0) - 0.5) * 0.25);
        const h = 0.55 + hashFloat(i, 16, 0) * 0.5, wide = 0.45 + hashFloat(i, 17, 0) * 0.22;
        if (hashFloat(i, 18, 0) < 0.12) {
            w.box(-0.07, -0.2, -0.06, 0.07, h + 0.45, 0.06, 0);
            w.box(-0.3, h + 0.05, -0.06, 0.3, h + 0.2, 0.06, 0);
        } else {
            w.box(-wide / 2.0, -0.2, -0.065, wide / 2.0, h, 0.065, 0);
            w.frustum(0.0, h, 0.0, wide, 0.13, wide * 0.45, 0.13, 0.14, 0);
        }
        w.pop();
    }
    const ring: number[] = [-15.5, 12.5, 18.5, 12.5, 18.5, -12.5, -15.5, -12.5];
    for (let k = 0; k < 4; k++) {
        const j = (k + 1) % 4;
        const a0 = ring[k * 2], a1 = ring[k * 2 + 1], b0 = ring[j * 2], b1 = ring[j * 2 + 1];
        const len = hypot2(b0 - a0, b1 - a1);
        const n = Math.ceil(len / 2.4);
        for (let i = 0; i < n; i++) {
            if (k == 0 && Math.abs(a0 + ((b0 - a0) * (i + 0.5)) / n + 3.25) < 1.8) {
                continue;   // the lych gate
            }
            const p = c.yard(a0 + ((b0 - a0) * i) / n, a1 + ((b1 - a1) * i) / n);
            const q = c.yard(a0 + ((b0 - a0) * (i + 1)) / n, a1 + ((b1 - a1) * (i + 1)) / n);
            snWallRun(w, p, q, c.zRef, SN_STONE, 1.05);
        }
    }
}

/** Garden walls and fences, flagged paths and side boundaries. */
function snGardens(c: SnCtx, w: SkWriter): void {
    snHorizon(w, c.horizonTan(c.X(c.zc) + c.S * 40, c.Y(c.zc) + 2.0, c.zc));
    const n: int = c.houses.length / 6;
    const ns: int = c.streets.length / 4;
    for (let i = 0; i < n; i++) {
        const hd = c.houses[i * 6], hz = c.houses[i * 6 + 1];
        let found = -1;
        for (let k = 0; k < ns; k++) {
            const sd = c.streets[k * 4], sz0 = c.streets[k * 4 + 1], sz1 = c.streets[k * 4 + 2], sw = c.streets[k * 4 + 3];
            if (Math.abs(hd - sd) < sw / 2.0 + 9.5 && hz > sz0 - 4.0 && hz < sz1 + 4.0) {
                found = k;
                break;
            }
        }
        if (found < 0) {
            continue;
        }
        const streetD = c.streets[found * 4], streetW = c.streets[found * 4 + 3];
        const face = snSign(hd - streetD);
        const front = streetD + face * (streetW / 2.0 + 1.25);
        const roll = hashFloat(c.seed, i, 21);
        const type = roll < 0.4 ? SN_STONE : roll < 0.62 ? SN_BRICK : roll < 0.84 ? SN_PICKET : SN_PALING;
        const height = type == SN_PICKET ? 0.92 : type == SN_PALING ? 1.12 : 0.88;
        const span = 4.4;
        for (let z = hz - span; z < hz + span - 0.2; z += 1.85) {
            const zb = snMin(hz + span, z + 1.85);
            if (Math.abs((z + zb) / 2.0 - hz) < 0.95 || c.onLane(front, (z + zb) / 2.0)) {
                continue;
            }
            snWallRun(w, c.point(front, z), c.point(front, zb), c.zRef, type, height);
        }
        // a flagged path from the gate to the door
        const door = hd - face * 3.0;
        skPaint(w, KIND_PAVING, 0x8d8474, 0, 0);
        const a = c.point(front, hz - 0.55), b = c.point(front, hz + 0.55), cc = c.point(door, hz + 0.55), e = c.point(door, hz - 0.55);
        hsQuad(w, [a[0], a[1] + 0.045, a[2] - c.zRef], [b[0], b[1] + 0.045, b[2] - c.zRef], [cc[0], cc[1] + 0.045, cc[2] - c.zRef],
            [e[0], e[1] + 0.045, e[2] - c.zRef], [0.0, 1.0, 0.0], []);
        // side boundaries running back past the house
        if (roll > 0.3) {
            const back = hd + face * 4.6;
            for (let k = 0; k < 5; k++) {
                const da = front + ((back - front) * k) / 5, db = front + ((back - front) * (k + 1)) / 5;
                if (!c.onLane((da + db) / 2.0, hz + span)) {
                    snWallRun(w, c.point(da, hz + span), c.point(db, hz + span), c.zRef, roll > 0.65 ? SN_PALING : SN_STONE, 0.95);
                }
            }
        }
    }
}

function snStreetLamps(c: SnCtx, w: SkWriter): void {
    snHorizon(w, c.horizonTan(c.X(c.zc), c.Y(c.zc) + 4.0, c.zc));
    const n: int = c.lamps.length / 3;
    for (let k = 0; k < n; k++) {
        const ld = c.lamps[k * 3], lz = c.lamps[k * 3 + 1];
        const kind: int = c.lamps[k * 3 + 2];
        if (kind != LAMP_STREET || c.onLane(ld, lz)) {
            continue;
        }
        const p = c.point(ld, lz);
        snWriteLamp(w, p[0], p[1], p[2] - c.zRef, 3.45);
        c.pool(p[0], p[1], p[2] - c.zRef, 4.6, false);
    }
}

/** The pools of lamp light: a quad on a flat floor, else a 2 x 2 grid draped over the ground. */
function snPools(c: SnCtx, glow: SkWriter): void {
    const count: int = c.pools.length / 5;
    for (let k = 0; k < count; k++) {
        const px = c.pools[k * 5], py = c.pools[k * 5 + 1], pz = c.pools[k * 5 + 2], pr = c.pools[k * 5 + 3];
        const flat = c.pools[k * 5 + 4] != 0.0;
        const N: int = flat ? 1 : 2;
        const gp: number[] = [];
        const guv: number[] = [];
        for (let b = 0; b <= N; b++) {
            for (let a = 0; a <= N; a++) {
                const u = a / N, v = b / N;
                const x = px + (u - 0.5) * 2.0 * pr, z = pz + (v - 0.5) * 2.0 * pr;
                const y = flat ? py : c.heightRaw(x, z + c.zRef) + 0.1;
                gp.push(x);
                gp.push(y);
                gp.push(z);
                guv.push(u);
                guv.push(v);
            }
        }
        for (let j = 0; j < N; j++) {
            for (let i = 0; i < N; i++) {
                const at = j * (N + 1) + i;
                const q0 = at, q1 = at + 1, q2 = at + N + 2, q3 = at + N + 1;
                const none: number[] = [];
                glow.quad([gp[q0 * 3], gp[q0 * 3 + 1], gp[q0 * 3 + 2], gp[q1 * 3], gp[q1 * 3 + 1], gp[q1 * 3 + 2],
                    gp[q2 * 3], gp[q2 * 3 + 1], gp[q2 * 3 + 2], gp[q3 * 3], gp[q3 * 3 + 1], gp[q3 * 3 + 2]], [0.0, 1.0, 0.0],
                    [guv[q0 * 2], guv[q0 * 2 + 1], guv[q1 * 2], guv[q1 * 2 + 1], guv[q2 * 2], guv[q2 * 2 + 1], guv[q3 * 2], guv[q3 * 2 + 1]], none);
            }
        }
    }
}

/** A short run of garden wall or fence between two ground points [x, y, zTrue]. */
function snWallRun(w: SkWriter, a: number[], b: number[], zRef: number, type: int, height: number): void {
    const dx = b[0] - a[0], dz = b[2] - a[2];
    const len = hypot2(dx, dz);
    if (len < 0.1) {
        return;
    }
    const tx = dx / len, tz = dz / len, nx = -tz, nz = tx;
    if (type == SN_STONE || type == SN_BRICK) {
        skPaint(w, type == SN_STONE ? KIND_ASHLAR : KIND_BRICK, type == SN_STONE ? 0x948a77 : 0x8a4a36, 0, 0);
        snPrism(w, a, b, dx, dz, nx, nz, zRef, 0.15, -0.35, height);
        skPaint(w, KIND_COPING, 0xa49b88, 0, 0);
        snPrism(w, a, b, dx, dz, nx, nz, zRef, 0.2, height, height + 0.1);
    } else {
        const picket = type == SN_PICKET;
        skPaint(w, picket ? KIND_WHITE : KIND_TIMBER, picket ? 0xdcd5c0 : 0x6a563e, 0, 0);
        const pitch = picket ? 0.17 : 0.24;
        const half = picket ? 0.035 : 0.075;
        for (let s = pitch / 2.0; s < len; s += pitch) {
            const t = s / len;
            const lean = hashFloat(snRoundInt(a[2] * 10.0), snRoundInt(s * 100.0), 0) * 0.07;
            w.beam(snRunAt(a, b, dx, dz, nx, nz, zRef, t, 0.0, -0.1), snRunAt(a, b, dx, dz, nx, nz, zRef, t, lean * 0.3, height - lean), half * 1.6, 0.025, 0);
        }
        for (let k = 0; k < 2; k++) {
            const h = k == 0 ? height * 0.28 : height * 0.76;
            w.beam(snRunAt(a, b, dx, dz, nx, nz, zRef, 0.0, 0.03, h), snRunAt(a, b, dx, dz, nx, nz, zRef, 1.0, 0.03, h), 0.03, 0.065, 0);
        }
        w.beam(snRunAt(a, b, dx, dz, nx, nz, zRef, 0.0, 0.05, -0.2), snRunAt(a, b, dx, dz, nx, nz, zRef, 0.0, 0.05, height + 0.1), 0.09, 0.09, 0);
    }
}

function snRunAt(a: number[], b: number[], dx: number, dz: number, nx: number, nz: number, zRef: number, t: number, side: number, y: number): number[] {
    return [a[0] + dx * t + nx * side, a[1] + (b[1] - a[1]) * t + y, a[2] + dz * t - zRef + nz * side];
}

function snRunPut(out: number[], a: number[], b: number[], dx: number, dz: number, nx: number, nz: number, zRef: number, t: number, side: number, y: number): void {
    out.push(a[0] + dx * t + nx * side);
    out.push(a[1] + (b[1] - a[1]) * t + y);
    out.push(a[2] + dz * t - zRef + nz * side);
}

function snPrism(w: SkWriter, a: number[], b: number[], dx: number, dz: number, nx: number, nz: number, zRef: number, half: number, y0: number, y1: number): void {
    const lo: number[] = [];
    snRunPut(lo, a, b, dx, dz, nx, nz, zRef, 0.0, -half, y0);
    snRunPut(lo, a, b, dx, dz, nx, nz, zRef, 1.0, -half, y0);
    snRunPut(lo, a, b, dx, dz, nx, nz, zRef, 1.0, half, y0);
    snRunPut(lo, a, b, dx, dz, nx, nz, zRef, 0.0, half, y0);
    const hi: number[] = [];
    snRunPut(hi, a, b, dx, dz, nx, nz, zRef, 0.0, -half, y1);
    snRunPut(hi, a, b, dx, dz, nx, nz, zRef, 1.0, -half, y1);
    snRunPut(hi, a, b, dx, dz, nx, nz, zRef, 1.0, half, y1);
    snRunPut(hi, a, b, dx, dz, nx, nz, zRef, 0.0, half, y1);
    w.hexa(lo, hi, 0);
}

// ---------------------------------------------------------------- station.js's pieces

/** A cast-iron gas lamp. */
export function snWriteLamp(w: SkWriter, x: number, y: number, z: number, height: number): void {
    skPaint(w, KIND_IRON, 0x1d2b22, 0, 0);
    w.cyl(x, y - 0.3, z, 0.16, 0.12, 0.75, 8);
    w.cylinder(x, y + 0.45, z, 0.065, 0.045, height - 0.45, 8, false, false, true, 0.0);
    w.cyl(x, y + height * 0.62, z, 0.075, 0.075, 0.09, 8);
    w.beam([x - 0.32, y + height - 0.22, z], [x + 0.32, y + height - 0.22, z], 0.035, 0.035, 0);
    w.cyl(x, y + height, z, 0.09, 0.13, 0.07, 6);
    skPaint(w, KIND_LAMP, 0xcdbf9a, 0, 0);
    w.cylinder(x, y + height + 0.07, z, 0.12, 0.215, 0.36, 4, false, false, false, Math.PI / 4.0);
    skPaint(w, KIND_IRON, 0x1d2b22, 0, 0);
    for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2.0 + Math.PI / 4.0;
        w.beam([x + skCos(a) * 0.12, y + height + 0.07, z + skSin(a) * 0.12], [x + skCos(a) * 0.215, y + height + 0.43, z + skSin(a) * 0.215], 0.022, 0.022, 0);
    }
    w.cylinder(x, y + height + 0.43, z, 0.29, 0.07, 0.17, 4, true, false, false, Math.PI / 4.0);
    w.cyl(x, y + height + 0.6, z, 0.045, 0.012, 0.18, 6);
}

function snBench(w: SkWriter): void {
    // local: seat faces +X, length along Z
    skPaint(w, KIND_IRON, 0x1c2a22, 0, 0);
    for (let k = 0; k < 2; k++) {
        const z = k == 0 ? -0.82 : 0.82;
        w.beam([-0.22, 0.0, z], [-0.26, 0.92, z], 0.07, 0.05, 0);
        w.beam([0.27, 0.0, z], [0.23, 0.62, z], 0.06, 0.05, 0);
        w.beam([-0.24, 0.42, z], [0.27, 0.42, z], 0.06, 0.05, 0);
        w.beam([-0.22, 0.64, z], [0.25, 0.62, z], 0.075, 0.06, 0);
    }
    skPaint(w, KIND_TIMBER, 0x8a5a34, 0, 0);
    for (let k = 0; k < 3; k++) {
        const x = k == 0 ? -0.14 : k == 1 ? 0.03 : 0.2;
        w.cube(x, 0.455, 0.0, 0.14, 0.035, 1.82, 0);
    }
    w.cube(-0.245, 0.66, 0.0, 0.032, 0.115, 1.82, 0);
    w.cube(-0.262, 0.8, 0.0, 0.032, 0.115, 1.82, 0);
}

function snTrunk(w: SkWriter, x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: int): void {
    skPaint(w, KIND_PAINT, hex, 0, 0);
    w.cube(x, y + sy / 2.0, z, sx, sy, sz, 0);
    skPaint(w, KIND_TIMBER, 0x2a1c12, 0, 0);
    for (let k = 0; k < 2; k++) {
        const dz = k == 0 ? -sz * 0.3 : sz * 0.3;
        w.cube(x, y + sy / 2.0, z + dz, sx + 0.012, sy + 0.012, 0.045, 0);
    }
    skPaint(w, KIND_IRON, 0x9a7a3a, 0, 0);
    for (let k = 0; k < 2; k++) {
        const dz = k == 0 ? -sz * 0.48 : sz * 0.48;
        w.cube(x, y + sy, z + dz, sx + 0.016, 0.03, 0.05, 0);
    }
}

function snTrolley(w: SkWriter): void {
    skPaint(w, KIND_TIMBER, 0x6a4a30, 0, 0);
    w.cube(0.0, 0.52, 0.0, 0.85, 0.07, 1.9, 0);
    for (let k = 0; k < 2; k++) {
        const z = k == 0 ? -0.95 : 0.95;
        w.beam([-0.36, 0.52, z], [-0.36, 1.02, z], 0.05, 0.05, 0);
        w.beam([0.36, 0.52, z], [0.36, 1.02, z], 0.05, 0.05, 0);
        w.beam([-0.4, 1.0, z], [0.4, 1.0, z], 0.05, 0.05, 0);
    }
    skPaint(w, KIND_IRON, 0x17181a, 0, 0);
    for (let m = 0; m < 2; m++) {
        const x = m == 0 ? -0.45 : 0.45;
        for (let k = 0; k < 2; k++) {
            const z = k == 0 ? -0.65 : 0.65;
            w.at(x, 0.22, z, 0.0);
            const pts: number[] = [];
            for (let i = 0; i < 12; i++) {
                const a = (i / 12) * Math.PI * 2.0;
                pts.push(0.0);
                pts.push(skSin(a) * 0.22);
                pts.push(skCos(a) * 0.22);
            }
            const none: number[] = [];
            w.poly(pts, x > 0.0 ? 1.0 : -1.0, 0.0, 0.0, none);
            w.pop();
        }
    }
    w.beam([0.0, 0.52, 0.95], [0.0, 0.85, 1.65], 0.045, 0.045, 0);
    snTrunk(w, 0.0, 0.56, -0.45, 0.62, 0.4, 0.82, 0x4d2a1a);
    snTrunk(w, 0.02, 0.56, 0.45, 0.58, 0.34, 0.72, 0x25382c);
    snTrunk(w, -0.03, 0.96, -0.42, 0.48, 0.22, 0.6, 0x7a5a34);
}

function snChurn(w: SkWriter, x: number, y: number, z: number): void {
    skPaint(w, KIND_IRON, 0x8e908c, 0, 0);
    w.cylinder(x, y, z, 0.2, 0.2, 0.48, 10, false, false, true, 0.0);
    w.cylinder(x, y + 0.48, z, 0.2, 0.11, 0.16, 10, false, false, true, 0.0);
    w.cyl(x, y + 0.64, z, 0.11, 0.13, 0.09, 10);
    w.cylinder(x, y + 0.16, z, 0.212, 0.212, 0.035, 10, false, false, true, 0.0);
}

function snValanceAt(out: number[], a: number[], b: number[], n0: number, n2: number, t: number, dy: number, push: number): void {
    out.push(a[0] + (b[0] - a[0]) * t + n0 * push);
    out.push(a[1] + (b[1] - a[1]) * t - dy);
    out.push(a[2] + (b[2] - a[2]) * t + n2 * push);
}

/** A saw-tooth valance of pointed boards hanging below an eaves line from a to b (normal (n0, 0, n2)). */
function snValance(w: SkWriter, a: number[], b: number[], n0: number, n2: number): void {
    const depth = 0.46;
    const len = hypot2(b[0] - a[0], b[2] - a[2]);
    const count = snMax(1.0, snRound(len / 0.2));
    skPaint(w, KIND_WHITE, 0xe9e3cf, 0, 0);
    for (let i = 0; i < count; i++) {
        const t0 = (i + 0.04) / count, t1 = (i + 0.96) / count, tm = (i + 0.5) / count;
        for (let k = 0; k < 2; k++) {
            const push = k == 0 ? 0.012 : -0.012;
            const nx = k == 0 ? n0 : -n0, nz = k == 0 ? n2 : -n2;
            const pts: number[] = [];
            snValanceAt(pts, a, b, n0, n2, t0, 0.0, push);
            snValanceAt(pts, a, b, n0, n2, t1, 0.0, push);
            snValanceAt(pts, a, b, n0, n2, t1, depth * 0.7, push);
            snValanceAt(pts, a, b, n0, n2, tm, depth, push);
            snValanceAt(pts, a, b, n0, n2, t0, depth * 0.7, push);
            w.poly(pts, nx, 0.0, nz, [t0 * len, 0.0, t1 * len, 0.0, t1 * len, -depth * 0.7, tm * len, -depth, t0 * len, -depth * 0.7]);
        }
    }
    skPaint(w, KIND_PAINT, SN_IRON_GREEN, 0, 0);
    w.beam([a[0], a[1] + 0.07, a[2]], [b[0], b[1] + 0.07, b[2]], 0.07, 0.2, 0);
}

/** The station house's roofs: slate, mode 0, brick gables, finials, cream bargeboards. */
function snHouseRoof(cx: number, cz: number, sx: number, sz: number, eaves: number, pitch: number, alongX: boolean, over: number, verge: number,
    brick: int): HsRoof {
    const r = new HsRoof(cx, cz, sx, sz, eaves, pitch);
    r.alongX = alongX;
    r.over = over;
    r.verge = verge;
    r.colour = 0x4d545f;
    r.mode = 0;
    r.gable(KIND_BRICK, brick, 0);
    r.finial = true;
    r.barge = SN_CREAM;
    return r;
}

/** A spandrel bracket of a canopy column. */
function snArc(w: SkWriter, colX: number, top: number, z: number, dx: number, dz: number, reach: number): void {
    const halfD = 3.75, edgeX = -8.15, high = 3.78, low = 3.22;
    const prev: number[] = [0.0, 0.0, 0.0];
    for (let k = 0; k <= 6; k++) {
        const a = (k / 6) * (Math.PI / 2.0);
        const r = reach * (1.0 - skCos(a));
        const p: number[] = [colX + dx * r, top - 0.95 + skSin(a) * 0.8 + (dx * r * (high - low)) / (-halfD - edgeX), z + dz * r];
        if (k > 0) {
            w.beam(prev, p, 0.045, 0.06, 0);
        }
        prev[0] = p[0];
        prev[1] = p[1];
        prev[2] = p[2];
    }
    w.beam([colX + dx * 0.05, top - 0.5, z + dz * 0.05], [colX + dx * reach * 0.5, top - 0.18, z + dz * reach * 0.5], 0.03, 0.03, 0);
    w.beam([colX + dx * reach * 0.28, top - 0.52, z + dz * reach * 0.28], [colX + dx * reach * 0.28, top - 0.14, z + dz * reach * 0.28], 0.025, 0.025, 0);
}

function snRoofAt(x: number): number {
    const halfD = 3.75, edgeX = -8.15, high = 3.78, low = 3.22;
    return low + ((x - edgeX) / (-halfD - edgeX)) * (high - low);
}

/**
 * The station house, written in its own frame: +X away from the line, +Z along it, y = 0 at platform level.
 * Returns the positions (local, 3 each) of the lanterns under the canopy.
 */
function snWriteStationHouse(w: SkWriter): number[] {
    const brick: int = 0x9c543b, stone: int = 0xcdbf9d;
    const halfD = 3.75;
    const DOWN = -2.1;
    // main range
    skPaint(w, KIND_BRICK, brick, 0, 0);
    hsWalls(w, 0.0, -3.5, halfD * 2.0, 17.0, 0.0, 4.25);
    skPaint(w, KIND_ASHLAR, 0x8f8574, 0, 0);
    w.box(-halfD - 0.08, DOWN, -12.08, halfD + 0.08, 0.34, 5.0, SKIP_BOTTOM);
    hsQuoins(w, 0.0, -3.5, halfD * 2.0, 17.0, 0.36, 4.2, stone);
    hsGableRoof(w, snHouseRoof(0.0, -3.5, halfD * 2.0, 17.0, 4.25, 39.0 * SN_DEG, false, 0.35, 0.3, brick));
    // the station master's cross wing, two storeys, gable to the line
    skPaint(w, KIND_BRICK, brick, 0, 0);
    w.box(-4.1, 0.0, 5.0, halfD, 6.0, 12.0, SKIP_TOP | SKIP_BOTTOM);
    skPaint(w, KIND_ASHLAR, 0x8f8574, 0, 0);
    w.box(-4.18, DOWN, 4.92, halfD + 0.08, 0.34, 12.08, SKIP_BOTTOM);
    hsQuoins(w, -0.175, 8.5, 7.85, 7.0, 0.36, 5.95, stone);
    skPaint(w, KIND_COPING, stone, 0, 0);
    w.box(-4.17, 3.3, 4.93, halfD + 0.07, 3.47, 12.07, 0);
    const wingRidge = hsGableRoof(w, snHouseRoof(-0.175, 8.5, 7.85, 7.0, 6.0, 43.0 * SN_DEG, true, 0.35, 0.42, brick));

    // platform front of the main range
    const front = new HsFrame(-halfD, 0.0, -3.5, -Math.PI / 2.0);     // u runs toward +Z
    let id: int = 1;
    for (let k = 0; k < 4; k++) {
        const z = k == 0 ? -10.2 : k == 1 ? -7.6 : k == 2 ? -2.2 : 3.0;
        hsWindowStone(w, front, z + 3.5, 0.95, 1.15, 1.9, HS_SASH, id++, true, 0xe6e0cf, stone);
    }
    for (let k = 0; k < 2; k++) {
        const z = k == 0 ? -5.0 : 0.4, width = k == 0 ? 1.15 : 1.7;
        id += 2;
        hsDoorStone(w, front, z + 3.5, 0.02, width, 2.45, id, 0x5a1f22, 0, true, false, stone);
    }
    // cross wing front
    const wing = new HsFrame(-4.1, 0.0, 8.5, -Math.PI / 2.0);
    hsWindowStone(w, wing, -1.55, 0.95, 1.2, 1.9, HS_SASH, 12, true, 0xe6e0cf, stone);
    hsWindowStone(w, wing, 1.55, 0.95, 1.2, 1.9, HS_SASH, 13, true, 0xe6e0cf, stone);
    hsWindowStone(w, wing, -1.55, 3.95, 1.05, 1.5, HS_SASH, 14, true, 0xe6e0cf, stone);
    hsWindowStone(w, wing, 1.55, 3.95, 1.05, 1.5, HS_SASH, 15, true, 0xe6e0cf, stone);
    hsClockFace(w, wing, 0.0, 7.0, 0.46);
    // back of the house, facing the town
    const back = new HsFrame(halfD, 0.0, 0.0, Math.PI / 2.0);           // u runs toward -Z
    for (let k = 0; k < 6; k++) {
        const z = k == 0 ? -10.0 : k == 1 ? -6.8 : k == 2 ? -0.6 : k == 3 ? 2.6 : k == 4 ? 7.0 : 10.0;
        hsWindowStone(w, back, -z, 1.0, 1.05, 1.7, HS_SASH, id++, true, 0xe6e0cf, stone);
    }
    for (let k = 0; k < 2; k++) {
        const z = k == 0 ? 7.0 : 10.0;
        hsWindowStone(w, back, -z, 3.95, 1.0, 1.45, HS_SASH, id++, true, 0xe6e0cf, stone);
    }
    hsDoorStone(w, back, 3.7, 0.02, 1.4, 2.4, 30, 0x233a2e, 0, true, true, stone);
    skPaint(w, KIND_COPING, 0xa79d88, 0, 0);
    for (let k = 0; k < 7; k++) {
        w.box(halfD + 0.1 + k * 0.29, DOWN, -4.7, halfD + 0.39 + k * 0.29, -0.03 - k * 0.22, -2.7, SKIP_BOTTOM);
    }
    // ends
    const south = new HsFrame(0.0, 0.0, -12.0, Math.PI);
    hsWindowStone(w, south, -1.7, 1.0, 1.05, 1.75, HS_SASH, 40, true, 0xe6e0cf, stone);
    hsWindowStone(w, south, 1.7, 1.0, 1.05, 1.75, HS_SASH, 41, true, 0xe6e0cf, stone);
    hsWindowStone(w, south, 0.0, 4.6, 0.8, 1.0, HS_SMALL, 42, true, 0xe6e0cf, stone);
    const north = new HsFrame(-0.175, 0.0, 12.0, 0.0);
    hsWindowStone(w, north, -1.8, 1.0, 1.05, 1.75, HS_SASH, 43, true, 0xe6e0cf, stone);
    hsWindowStone(w, north, 1.8, 3.95, 1.0, 1.45, HS_SASH, 44, true, 0xe6e0cf, stone);
    // chimneys
    for (let k = 0; k < 2; k++) {
        const z = k == 0 ? -9.4 : -1.4;
        hsChimneyEx(w, 0.0, 4.25 + halfD * skTan(39.0 * SN_DEG) - 0.35, z, true, 1.35, 0.6, 1.55, 4, 0x8d4a34);
    }
    hsChimneyEx(w, 1.9, wingRidge - 0.3, 8.5, false, 1.25, 0.6, 1.5, 3, 0x8d4a34);

    // ---- the platform canopy ----
    const edgeX = -8.15, high = 3.78, low = 3.22, z0 = -12.7, z1 = 4.75;
    hsLeanTo(w, [-halfD, high, z0], [-halfD, high, z1], [edgeX, low, z1], [edgeX, low, z0], KIND_LEAD, 0x555c64, 0);
    snValance(w, [edgeX, low - 0.02, z0], [edgeX, low - 0.02, z1], -1.0, 0.0);
    for (let k = 0; k < 2; k++) {
        const z = k == 0 ? z0 : z1;
        const s = k == 0 ? -1.0 : 1.0;
        snValance(w, [edgeX, low - 0.02, z], [-halfD - 0.05, high - 0.02, z], 0.0, s);
    }
    const lanterns: number[] = [];
    const colX = -7.55;
    for (let k = 0; k < 5; k++) {
        const z = k == 0 ? -11.6 : k == 1 ? -7.55 : k == 2 ? -3.5 : k == 3 ? 0.55 : 4.2;
        const top = snRoofAt(colX) - 0.2;
        skPaint(w, KIND_IRON, SN_IRON_GREEN, 0, 0);
        w.cyl(colX, 0.0, z, 0.15, 0.12, 0.5, 8);
        w.cylinder(colX, 0.5, z, 0.075, 0.058, top - 0.7, 10, false, false, true, 0.0);
        w.cyl(colX, top - 0.32, z, 0.1, 0.13, 0.14, 8);
        w.cyl(colX, 1.15, z, 0.092, 0.092, 0.07, 8);
        skPaint(w, KIND_PAINT, SN_CREAM, 0, 0);
        w.cyl(colX, top - 0.18, z, 0.085, 0.085, 0.06, 8);
        // timber cross beam back to the wall and the pierced spandrel brackets
        skPaint(w, KIND_PAINT, SN_IRON_GREEN, 0, 0);
        w.beam([edgeX + 0.15, snRoofAt(edgeX + 0.15) - 0.1, z], [-halfD, high - 0.1, z], 0.11, 0.16, 0);
        snArc(w, colX, top, z, 1.0, 0.0, 1.05);
        snArc(w, colX, top, z, 0.0, 1.0, 0.9);
        snArc(w, colX, top, z, 0.0, -1.0, 0.9);
    }
    skPaint(w, KIND_PAINT, SN_IRON_GREEN, 0, 0);
    w.beam([colX, snRoofAt(colX) - 0.2, z0 + 0.1], [colX, snRoofAt(colX) - 0.2, z1 - 0.1], 0.13, 0.18, 0);
    for (let k = 0; k < 2; k++) {
        const z = k == 0 ? -9.6 : -1.45;
        skPaint(w, KIND_IRON, 0x1d1d1d, 0, 0);
        w.beam([-5.9, snRoofAt(-5.9) - 0.1, z], [-5.9, 2.92, z], 0.02, 0.02, 0);
        skPaint(w, KIND_LAMP, 0xd8c9a0, 0, 0);
        w.frustum(-5.9, 2.58, z, 0.22, 0.22, 0.34, 0.34, 0.3, 0);
        skPaint(w, KIND_IRON, 0x1d2b22, 0, 0);
        w.frustum(-5.9, 2.88, z, 0.46, 0.46, 0.1, 0.1, 0.13, 0);
        lanterns.push(-5.9);
        lanterns.push(2.7);
        lanterns.push(z);
    }
    // double-faced platform clock hanging at the end of the canopy
    skPaint(w, KIND_IRON, 0x1d1d1d, 0, 0);
    w.beam([-6.4, snRoofAt(-6.4) - 0.1, 2.35], [-6.4, 2.95, 2.35], 0.035, 0.035, 0);
    w.cube(-6.4, 2.68, 2.35, 0.16, 0.6, 0.6, 0);
    hsClockFace(w, new HsFrame(-6.48, 0.0, 2.35, -Math.PI / 2.0), 0.0, 2.68, 0.25);
    hsClockFace(w, new HsFrame(-6.32, 0.0, 2.35, Math.PI / 2.0), 0.0, 2.68, 0.25);
    // benches and fire buckets against the wall
    for (let k = 0; k < 2; k++) {
        const z = k == 0 ? -8.9 : -1.0;
        w.at(-halfD - 0.42, 0.0, z, Math.PI);
        snBench(w);
        w.pop();
    }
    skPaint(w, KIND_TIMBER, 0x33271c, 0, 0);
    hsRelief(w, front, 5.2 + 0.2, 1.35, 5.2 + 1.5, 1.45, 0.0, 0.12);
    skPaint(w, KIND_PAINT, 0xa32a1e, 0, 0);
    for (let i = 0; i < 3; i++) {
        const p = front.at(5.65 + i * 0.4, 0.0, 0.18);
        w.cyl(p[0], 1.0, p[2], 0.11, 0.15, 0.3, 9);
    }
    // enamel advertisement panels
    for (let k = 0; k < 2; k++) {
        const u = k == 0 ? -3.95 + 0.0 : -1.15 + 3.5 - 0.1;
        const hex: int = k == 0 ? 0x1e3a6a : 0x8a2a20;
        skPaint(w, KIND_PAINT, 0xe5dcc0, 0, 0);
        hsRelief(w, front, u - 0.36, 1.2, u + 0.36, 2.35, 0.0, 0.03);
        skPaint(w, KIND_PAINT, hex, 0, 0);
        hsPanel(w, front, u - 0.31, 1.25, u + 0.31, 2.3, 0.06);
        skPaint(w, KIND_PAINT, 0xe8d9a8, 0, 0);
        hsPanel(w, front, u - 0.22, 1.9, u + 0.22, 2.08, 0.085);
        hsPanel(w, front, u - 0.24, 1.45, u + 0.24, 1.53, 0.085);
    }
    return lanterns;
}

function snWaterTower(w: SkWriter): void {
    // local: y = 0 on the ground, the track lies toward -X
    skPaint(w, KIND_BRICK, 0x8e4c36, 0, 0);
    w.frustum(0.0, -1.0, 0.0, 4.3, 4.3, 3.9, 3.9, 5.2, 0);
    skPaint(w, KIND_COPING, 0xbcae8e, 0, 0);
    w.cube(0.0, 4.32, 0.0, 4.3, 0.24, 4.3, 0);
    w.cube(0.0, 0.1, 0.0, 4.42, 0.3, 4.42, 0);
    const F = new HsFrame(-2.0, 0.0, 0.0, -Math.PI / 2.0);
    hsDoorStone(w, F, 0.0, 0.0, 1.0, 2.0, 70, 0x2c4a38, 0, false, false, SN_STONE_DEFAULT);
    for (let k = 0; k < 3; k++) {
        const yaw = k == 0 ? 0.0 : k == 1 ? Math.PI : Math.PI / 2.0;
        const ox = k == 2 ? 2.02 : 0.0, oz = k == 0 ? 2.02 : k == 1 ? -2.02 : 0.0;
        hsWindowStone(w, new HsFrame(ox, 0.0, oz, yaw), 0.0, 1.9, 0.8, 1.15, HS_SMALL, 71, true, 0xe6e0cf, SN_STONE_DEFAULT);
    }
    // the riveted tank
    skPaint(w, KIND_IRON, 0x39443e, 0, 0);
    w.cube(0.0, 5.62, 0.0, 4.7, 2.35, 4.7, 0);
    skPaint(w, KIND_IRON, 0x2a322e, 0, 0);
    for (let k = 0; k < 3; k++) {
        const y = k == 0 ? 4.5 : k == 1 ? 5.62 : 6.75;
        w.cube(0.0, y, 0.0, 4.86, 0.11, 4.86, 0);
    }
    for (let k = -2; k <= 2; k++) {
        const t = k * 1.17;
        for (let m = 0; m < 2; m++) {
            const s = m == 0 ? -2.38 : 2.38;
            w.cube(t, 5.62, s, 0.09, 2.35, 0.09, 0);
            w.cube(s, 5.62, t, 0.09, 2.35, 0.09, 0);
        }
    }
    skPaint(w, KIND_RUST, 0x6a432c, 0, 0);
    w.cube(0.0, 6.83, 0.0, 4.6, 0.06, 4.6, 0);
    skPaint(w, KIND_IRON, 0x2a322e, 0, 0);
    for (let k = 0; k < 2; k++) {
        const y = k == 0 ? 6.9 : 7.25;
        for (let m = 0; m < 2; m++) {
            const s = m == 0 ? -2.3 : 2.3;
            w.beam([-2.3, y + 0.2, s], [2.3, y + 0.2, s], 0.035, 0.035, 0);
            w.beam([s, y + 0.2, -2.3], [s, y + 0.2, 2.3], 0.035, 0.035, 0);
        }
    }
}

/** The water crane beside the line: column, swinging arm and leather hose. The track lies toward -X. */
function snWaterCrane(w: SkWriter): void {
    skPaint(w, KIND_IRON, 0x23282a, 0, 0);
    w.cyl(0.0, -0.8, 0.0, 0.3, 0.2, 1.4, 10);
    w.cyl(0.0, 0.6, 0.0, 0.17, 0.14, 3.45, 10);
    w.cyl(0.0, 4.05, 0.0, 0.21, 0.21, 0.18, 10);
    w.beam([0.0, 4.14, 0.0], [0.05, 4.14, 1.7], 0.18, 0.18, 0);
    w.beam([0.0, 4.9, 0.0], [0.03, 4.2, 1.35], 0.04, 0.04, 0);
    w.cyl(0.0, 4.2, 0.0, 0.06, 0.03, 0.75, 8);
    skPaint(w, KIND_RUST, 0x4a3222, 0, 0);
    w.beam([0.05, 4.1, 1.62], [0.0, 2.75, 1.72], 0.2, 0.2, 0);
    w.cyl(0.0, 2.55, 1.72, 0.13, 0.11, 0.22, 9);
    skPaint(w, KIND_PAINT, 0xb8301f, 0, 0);
    w.cube(-0.18, 1.35, 0.0, 0.06, 0.42, 0.42, 0);
}

function snSignalBox(w: SkWriter): void {
    // local: length along Z, the railway toward +X, y = 0 on the ground
    skPaint(w, KIND_BRICK, 0x8f4d37, 0, 0);
    hsWalls(w, 0.0, 0.0, 3.8, 6.8, -1.0, 2.75);
    skPaint(w, KIND_COPING, 0xbcae8e, 0, 0);
    w.cube(0.0, 2.82, 0.0, 4.0, 0.16, 7.0, 0);
    const F = new HsFrame(1.9, 0.0, 0.0, Math.PI / 2.0);
    for (let k = 0; k < 3; k++) {
        const u = k == 0 ? -2.0 : k == 1 ? 0.0 : 2.0;
        const wid: int = k == 0 ? 78 : k == 1 ? 80 : 82;
        hsWindowStone(w, F, u, 0.75, 0.85, 1.05, HS_SMALL, wid, true, 0xe6e0cf, SN_STONE_DEFAULT);
    }
    hsDoorStone(w, new HsFrame(0.0, 0.0, 3.4, 0.0), -0.7, 0.0, 0.9, 1.95, 85, SN_IRON_GREEN, 0, false, false, SN_STONE_DEFAULT);
    // operating floor: a timber dado and a band of glass the whole way round
    skPaint(w, KIND_PAINT, SN_CREAM, 0, 0);
    hsWalls(w, 0.0, 0.0, 3.9, 6.9, 2.9, 3.78);
    const id: int = 90;
    for (let k = 0; k < 4; k++) {
        const W = k == 0 ? new HsFrame(1.95, 0.0, 0.0, Math.PI / 2.0) : k == 1 ? new HsFrame(-1.95, 0.0, 0.0, -Math.PI / 2.0)
            : k == 2 ? new HsFrame(0.0, 0.0, 3.45, 0.0) : new HsFrame(0.0, 0.0, -3.45, Math.PI);
        const width = k < 2 ? 6.9 : 3.9;
        const panes: int = k < 2 ? 8 : 4;
        skPaint(w, KIND_PAINT, SN_IRON_GREEN, 0, 0);
        for (let u = -width / 2.0 + 0.2; u < width / 2.0; u += 0.42) {
            hsRelief(w, W, u, 2.95, u + 0.05, 3.72, 0.0, 0.025);
        }
        hsRelief(w, W, -width / 2.0 - 0.04, 3.74, width / 2.0 + 0.04, 3.88, 0.0, 0.1);
        const pw = width / panes;
        for (let i = 0; i < panes; i++) {
            const u = -width / 2.0 + (i + 0.5) * pw;
            skPaint(w, KIND_GLASS, 0x2c363e, id, 0);
            hsPanel(w, W, u - pw / 2.0, 3.88, u + pw / 2.0, 5.2, -0.02);
            skPaint(w, KIND_PAINT, 0xe9e2cc, 0, 0);
            hsRelief(w, W, u - pw / 2.0, 3.88, u - pw / 2.0 + 0.055, 5.2, -0.03, 0.04);
            hsRelief(w, W, u - 0.016, 3.88, u + 0.016, 5.2, -0.03, 0.012);
            hsRelief(w, W, u - pw / 2.0, 4.72, u + pw / 2.0, 4.765, -0.03, 0.02);
        }
        skPaint(w, KIND_PAINT, SN_CREAM, 0, 0);
        hsRelief(w, W, -width / 2.0 - 0.05, 5.2, width / 2.0 + 0.05, 5.42, -0.1, 0.06);
        // the signalman's lever frame, glimpsed through the glass
    }
    skPaint(w, KIND_PAINT, 0x3a332a, 0, 0);
    w.cube(0.0, 3.45, 0.0, 3.6, 0.1, 6.6, 0);
    hsHipRoof(w, 0.0, 0.0, 4.0, 7.0, 5.42, 31.0 * SN_DEG, 0.55, KIND_SLATE, 0x4e545e, 0);
    skPaint(w, KIND_PAINT, SN_CREAM, 0, 0);
    for (let k = 0; k < 2; k++) {
        const z = k == 0 ? -1.5 : 1.5;
        w.beam([0.0, 6.4, z], [0.0, 7.45, z], 0.07, 0.07, 0);
    }
    // walkway with a handrail, and the outside stair
    skPaint(w, KIND_TIMBER, 0x6a5a46, 0, 0);
    w.box(1.95, 3.02, -3.9, 2.6, 3.14, 3.9, 0);
    skPaint(w, KIND_PAINT, 0xe9e2cc, 0, 0);
    for (let z = -3.8; z <= 3.81; z += 0.95) {
        w.beam([2.55, 3.1, z], [2.55, 4.02, z], 0.045, 0.045, 0);
    }
    w.beam([2.55, 4.0, -3.85], [2.55, 4.0, 3.85], 0.05, 0.05, 0);
    for (let k = 0; k < 14; k++) {
        skPaint(w, KIND_TIMBER, 0x5c4c39, 0, 0);
        w.cube(-0.2, 3.0 - k * 0.215, -3.95 - k * 0.25, 1.0, 0.06, 0.3, 0);
    }
    skPaint(w, KIND_PAINT, 0xe9e2cc, 0, 0);
    for (let m = 0; m < 2; m++) {
        const x = m == 0 ? -0.72 : 0.32;
        w.beam([x, 4.0, -3.9], [x, 1.1, -7.3], 0.05, 0.05, 0);
        w.beam([x, 3.05, -3.9], [x, 0.05, -7.4], 0.09, 0.16, 0);
        for (let k = 0; k < 4; k++) {
            w.beam([x, 3.0 - k * 0.75, -3.95 - k * 0.88], [x, 3.95 - k * 0.75, -3.95 - k * 0.88], 0.04, 0.04, 0);
        }
    }
}

function snSignalAt(out: number[], pivot: number[], dir0: number, dir1: number, up0: number, up1: number, r: number, h: number, dz: number): void {
    out.push(pivot[0] + dir0 * r + up0 * h);
    out.push(pivot[1] + dir1 * r + up1 * h);
    out.push(pivot[2] + dz);
}

/** An upper-quadrant semaphore. The arm is raised when `clear`. Faces -Z (toward oncoming trains). */
export function snSignal(w: SkWriter, x: number, y: number, z: number, clear: boolean, height: number, side: number): void {
    skPaint(w, KIND_IRON, 0x1b1b1b, 0, 0);
    w.frustum(x, y - 0.6, z, 0.42, 0.42, 0.3, 0.3, 1.9, 0);
    skPaint(w, KIND_WHITE, 0xe4ddc8, 0, 0);
    w.frustum(x, y + 1.3, z, 0.28, 0.28, 0.16, 0.16, height - 1.3, 0);
    skPaint(w, KIND_IRON, 0x202020, 0, 0);
    w.cyl(x, y + height, z, 0.13, 0.02, 0.42, 8);
    w.cyl(x, y + height + 0.42, z, 0.07, 0.07, 0.14, 8);
    // arm, pivoting near the top, reaching away from the track
    const pivot: number[] = [x, y + height - 0.55, z - 0.13];
    const a = clear ? 43.0 * SN_DEG : 0.0;
    const dir0 = side * skCos(a), dir1 = skSin(a);
    const up0 = -side * skSin(a), up1 = skCos(a);
    for (let s = 0; s < 2; s++) {
        const r0 = s == 0 ? 0.18 : 1.28, r1 = s == 0 ? 1.72 : 1.5;
        const dz = s == 0 ? 0.0 : 0.004;
        skPaint(w, KIND_PAINT, s == 0 ? 0xb4271c : 0xe8e2cd, 0, 0);
        for (let k = 0; k < 2; k++) {
            const push = k == 0 ? -0.02 - dz : 0.02 + dz;
            const n = k == 0 ? -1.0 : 1.0;
            const pts: number[] = [];
            snSignalAt(pts, pivot, dir0, dir1, up0, up1, r0, -0.15, push);
            snSignalAt(pts, pivot, dir0, dir1, up0, up1, r1, -0.15, push);
            snSignalAt(pts, pivot, dir0, dir1, up0, up1, r1, 0.15, push);
            snSignalAt(pts, pivot, dir0, dir1, up0, up1, r0, 0.15, push);
            const none: number[] = [];
            w.poly(pts, 0.0, 0.0, n, none);
        }
    }
    skPaint(w, KIND_IRON, 0x1c1c1c, 0, 0);
    const b0: number[] = [];
    snSignalAt(b0, pivot, dir0, dir1, up0, up1, -0.34, -0.06, 0.0);
    const b1: number[] = [];
    snSignalAt(b1, pivot, dir0, dir1, up0, up1, 0.2, 0.0, 0.0);
    w.beam(b0, b1, 0.09, 0.16, 0);
    skPaint(w, KIND_SIGNAL, clear ? 0x23c46a : 0xe02818, 0, 0);
    w.cube(x - side * 0.02, y + height - 0.55, z - 0.19, 0.17, 0.19, 0.03, 0);
    skPaint(w, KIND_WHITE, 0xd9d2bd, 0, 0);
    w.cube(x - side * 0.25, y + height - 0.55, z, 0.24, 0.3, 0.24, 0);
    // ladder, finial lamp stage and operating wire pulley
    skPaint(w, KIND_IRON, 0x262626, 0, 0);
    for (let k = 0; k < 2; k++) {
        const o = k == 0 ? -0.16 : 0.16;
        w.beam([x + o, y, z + 0.95], [x + o, y + height - 0.9, z + 0.16], 0.03, 0.03, 0);
    }
    for (let h = 0.3; h < height - 1.0; h += 0.3) {
        const t = h / (height - 0.9);
        w.beam([x - 0.16, y + h, z + 0.95 - t * 0.79], [x + 0.16, y + h, z + 0.95 - t * 0.79], 0.022, 0.022, 0);
    }
    w.cube(x, y + height - 1.05, z + 0.2, 0.62, 0.04, 0.46, 0);
}

/** A white five-bar crossing gate spanning z0..z1 at lateral position x. */
function snGate(w: SkWriter, x: number, y: number, z0: number, z1: number): void {
    skPaint(w, KIND_WHITE, 0xe8e2ce, 0, 0);
    for (let k = 0; k < 2; k++) {
        const z = k == 0 ? z0 - 0.16 : z1 + 0.16;
        w.cube(x, y + 0.6, z, 0.2, 1.75, 0.2, 0);
        w.frustum(x, y + 1.47, z, 0.24, 0.24, 0.02, 0.02, 0.17, 0);
    }
    const mid = (z0 + z1) / 2.0;
    for (let k = 0; k < 2; k++) {
        const a = k == 0 ? z0 : mid + 0.04, b = k == 0 ? mid - 0.04 : z1;
        for (let m = 0; m < 5; m++) {
            const h = m == 0 ? 0.22 : m == 1 ? 0.45 : m == 2 ? 0.68 : m == 3 ? 0.92 : 1.18;
            w.cube(x, y + h, (a + b) / 2.0, 0.06, 0.09, b - a, 0);
        }
        for (let m = 0; m < 3; m++) {
            const z = m == 0 ? a + 0.05 : m == 1 ? (a + b) / 2.0 : b - 0.05;
            w.cube(x, y + 0.7, z, 0.09, 1.06, 0.09, 0);
        }
        w.beam([x, y + 0.24, a + 0.1], [x, y + 1.14, b - 0.1], 0.04, 0.07, 0);
    }
    // red target and lamp
    skPaint(w, KIND_PAINT, 0xb4271c, 0, 0);
    for (let k = 0; k < 2; k++) {
        const n = k == 0 ? -0.075 : 0.075;
        const pts: number[] = [];
        for (let i = 0; i < 18; i++) {
            const a = (i / 18) * Math.PI * 2.0;
            pts.push(x + n);
            pts.push(y + 0.74 + skSin(a) * 0.36);
            pts.push(mid + skCos(a) * 0.36);
        }
        const none: number[] = [];
        w.poly(pts, snSign(n), 0.0, 0.0, none);
    }
    skPaint(w, KIND_IRON, 0x1b1b1b, 0, 0);
    w.cube(x, y + 1.36, mid, 0.18, 0.2, 0.18, 0);
    skPaint(w, KIND_SIGNAL, 0xe02818, 0, 0);
    for (let k = 0; k < 2; k++) {
        const n = k == 0 ? -0.1 : 0.1;
        w.cube(x + n, y + 1.37, mid, 0.02, 0.11, 0.11, 0);
    }
}

/** The crossing keeper's hut (S: the station's side). */
function snKeeperHut(w: SkWriter, S: int): void {
    skPaint(w, KIND_BRICK, 0x93513a, 0, 0);
    hsWalls(w, 0.0, 0.0, 2.6, 3.0, -0.8, 2.35);
    hsWindowStone(w, new HsFrame(-S * 1.3, 0.0, 0.0, -S * Math.PI / 2.0), 0.0, 0.95, 0.9, 1.0, HS_SMALL, 66, true, 0xe6e0cf, SN_STONE_DEFAULT);
    hsDoorStone(w, new HsFrame(0.0, 0.0, -1.5, Math.PI), 0.0, 0.0, 0.85, 1.85, 67, SN_IRON_GREEN, 0, false, false, SN_STONE_DEFAULT);
    const r = new HsRoof(0.0, 0.0, 2.6, 3.0, 2.35, 40.0 * SN_DEG);
    r.alongX = false;
    r.over = 0.25;
    r.verge = 0.22;
    r.mode = 0;
    r.gable(KIND_BRICK, 0x93513a, 0);
    r.finial = true;
    r.gutter = false;
    const ridge = hsGableRoof(w, r);
    hsChimneyEx(w, 0.6, ridge - 0.35, 0.7, true, 0.45, 0.45, 0.75, 1, 0x8c4a33);
}

// ---------------------------------------------------------------- small helpers

function snCat4(a: number[], b: number[], c: number[], d: number[]): number[] {
    return [a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]];
}

/** Math.round */
function snRound(x: number): number {
    return Math.floor(x + 0.5);
}

function snRoundInt(x: number): int {
    const i: int = Math.floor(x + 0.5);
    return i;
}

function snSign(x: number): number {
    return x > 0.0 ? 1.0 : x < 0.0 ? -1.0 : 0.0;
}

function snMin(a: number, b: number): number {
    return a < b ? a : b;
}

function snMax(a: number, b: number): number {
    return a > b ? a : b;
}
