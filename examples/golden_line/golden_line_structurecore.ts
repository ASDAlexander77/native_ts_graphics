// The Golden Line's structures without a graphics API: a port of the streaming and packing parts of golden-line's
// src/structures/index.js, trackway.js and lineside.js (github.com/StarKnightt/golden-line, MIT License,
// Copyright (c) 2026 Prasenjit (StarKnightt)). Per streamed chunk: the ballast and rails (one mesh), a slot of
// sleepers with their baseplates, and the lineside items planned for it (its farm among them); about the
// camera, a window of loose stones; instanced pools re-packed with whatever lineside items lie within reach of
// the camera; the telegraph wires; and per streamed segment, its viaduct or river bridge, or its tunnel (both
// portals with their planting, and the bore, built a stage a frame), or its town (town.js). Shared by the
// Donut renderer (golden_line_structures.ts) and the NRI one (examples/golden_line_nri/golden_line_nri_structures.ts).
//
// The core names meshes by integer ids and leaves the buffers to the renderer: it queues the meshes to make
// (takeMeshes) and to free (takeFreed) and the writes into the instance pool, the wires and the signs
// (takeWrites), and fills a draw list per pass (drawMain, drawShadows, drawWires, drawGlow) that the renderer
// replays in order, each entry a pipeline kind, a mesh, its index and instance counts and four push constants.
//
// Imported with `import { StructureCore } from "./golden_line_structurecore";` (from examples/golden_line/).

import { World, TerrainMesh, smoothstep, hypot2, CHUNK_LEN, SEG_TUNNEL, SEG_VIADUCT, SEG_RIVER, SEG_TOWN, LINE_TUNNEL } from "./golden_line_world";
import { BridgeBuilder } from "./golden_line_bridges";
import { buildLining } from "./golden_line_tunnel";
import { PtBuilder, portalBuilder } from "./golden_line_portal";
import { TownBuilder } from "./golden_line_station";
import { sgLayout, SG_FLOATS } from "./golden_line_signs";
import { hsHousePrefab, HS_HOUSE_COUNT } from "./golden_line_houses";
import { SkWriter, SkGround, skBuildGround, skComposeInto } from "./golden_line_structkit";
import {
    twSleeperPrefab, twFittingsPrefab, twStonePrefab, twBuildRibbon, twFillSleepers, twFillStoneCell,
    TW_SLEEPERS_PER_SLOT, TW_CELL, TW_CELLS, TW_PER_CELL,
} from "./golden_line_trackway";
import {
    LsPlanner, LsItems, LsFarmSite, lsPolePrefab, lsFencePostPrefab, lsFenceRailPrefab, lsMilepostPrefab, lsBalePrefab,
    lsToePrefab, lsGritPrefab, lsWallPrefab, lsWallFarPrefab,
} from "./golden_line_lineside";

export const ST_BUILT_FLOATS: int = 15;     // position, normal, uv, colour, info
export const ST_TRACK_FLOATS: int = 14;     // position, normal, uv, track, side
export const ST_SLOTS: int = 40;            // sleeper slots: more than the chunks ever streamed at once
export const ST_WIRE_CAP: int = 360;
const ST_TUNNEL_CROWN = 8.0;         // config.js's TUNNEL_SPRING + TUNNEL_HALF_W
const ST_SEG_BEHIND = 1300.0;        // streamer.js's segment range about the camera
const ST_SEG_AHEAD = 2700.0;
export const ST_LEAF_FLOATS: int = 10;      // position, normal, uv, two extras (ivy, scrub, turf)
export const ST_BANK_FLOATS: int = 12;      // position, normal, uv, four extras (the long bank grass)
export const ST_IVY_SIZE: int = 256;
export const ST_IVY_LEVELS: int = 9;
export const ST_PLAIN_FLOATS: int = 8;      // position, normal, uv (the name boards, the pools of lamp light)
export const ST_TOWN_SLOTS: int = 3;        // index.js's three sign canvases: towns built at once
const ST_TOWN_HOUSES: int = 48;      // town.js's PER_VARIANT: a town's houses of one variant
const ST_TOWN_FINE = 950.0;          // town.js's FINE_DETAIL: small things hidden beyond this from the town
// StructureGlobals (golden_line_structures.hlsl), floats
export const ST_GLOBAL_FLOATS: int = 12;
// the wires' strip: 12 segments, two vertices across at each joint (lineside.js)
export const ST_WIRE_INDICES: int = 72;

// a town's pieces
const TP_BUILT: int = 0;
const TP_FINE: int = 1;              // the station furniture, gardens, street lamps and churchyard
const TP_SIGN: int = 2;
const TP_POOL: int = 3;

// a tunnel's pieces
const TK_LINING: int = 0;
const TK_END: int = 1;
const TK_MASONRY: int = 2;
const TK_IVY: int = 3;
const TK_TURF: int = 4;
const TK_SCRUB: int = 5;
const TK_BANK: int = 6;

// prefabs (their meshes are ids 0 .. PF_COUNT - 1)
const PF_SLEEPER: int = 0;
const PF_FITTINGS: int = 1;
const PF_STONE: int = 2;
const PF_POLE: int = 3;
const PF_POST: int = 4;
const PF_RAIL: int = 5;
const PF_MILE: int = 6;
const PF_BALE: int = 7;
const PF_BALE_OLD: int = 8;
const PF_TOE: int = 9;
const PF_GRIT: int = 10;
const PF_WALL: int = 11;
const PF_WALL_FAR: int = 12;
const PF_FARM0: int = 13;             // the six house prefabs (golden_line_houses.ts)
export const PF_COUNT: int = 19;
// the wires' index buffer (no vertices): the mesh after the prefabs
export const ST_WIRE_MESH: int = PF_COUNT;

// materials (the push constant's z)
const MAT_BUILT = 0.0;
const MAT_STRAW = 1.0;
const MAT_GRIT = 2.0;

// lineside item kinds (LsItems' lists)
export const LS_POLES: int = 0;
export const LS_POSTS: int = 1;
export const LS_RAILS: int = 2;
export const LS_MILES: int = 3;
export const LS_BALES: int = 4;
export const LS_OLD_BALES: int = 5;
export const LS_TOE: int = 6;
export const LS_WALLS: int = 7;
export const LS_FARM0: int = 8;          // farm0 .. farm5

// The pipelines a draw names (each renderer makes them from shaders/golden_line_structures.hlsl). The main
// pass's, with the water mirror's turned-round variants; the depth-only ones into the sun's cascades.
export const SP_TRACK: int = 0;           // track_vs, track_ps: back faces culled, counter-clockwise front
export const SP_TRACK_MIRROR: int = 1;    // (clockwise front)
export const SP_BUILT: int = 2;           // built_vs, built_ps
export const SP_BUILT_MIRROR: int = 3;
export const SP_TWO: int = 4;             // built_vs, built_ps, double sided
export const SP_MASONRY: int = 5;         // merged_vs, masonry_ps
export const SP_MASONRY_MIRROR: int = 6;
export const SP_MERGED: int = 7;          // merged_vs, built_ps
export const SP_MERGED_MIRROR: int = 8;
export const SP_LINING: int = 9;          // lining_vs, lining_ps
export const SP_IVY: int = 10;            // leaf_vs, ivy_ps, double sided
export const SP_TURF: int = 11;           // leaf_vs, turf_ps, pulled toward the eye
export const SP_STRAW: int = 12;          // bank_vs, strawbank_ps, double sided
export const SP_SIGN: int = 13;           // plain_vs, sign_ps, double sided
export const SP_GLOW: int = 14;           // plain_vs, glow_ps, additive, no depth writes
export const SP_WIRE: int = 15;           // wire_vs, wire_ps, no vertices, blended, no depth writes
export const SP_BUILT_SHADOW: int = 16;   // built_vs, front faces culled
export const SP_TWO_SHADOW: int = 17;     // built_vs, double sided
export const SP_TRACK_SHADOW: int = 18;   // track_shadow_vs (positions alone), front faces culled
export const SP_MERGED_SHADOW: int = 19;  // merged_vs, front faces culled
export const SP_LINING_SHADOW: int = 20;  // lining_vs, double sided
export const SP_IVY_SHADOW: int = 21;     // leaf_vs, ivy_shadow_ps, double sided
export const SP_COUNT: int = 22;

// What the buffers a write goes to.
export const SW_INSTANCES: int = 0;      // the instance pool (StructuredBuffer<float4>, 4 per instance)
export const SW_WIRES: int = 1;          // the wire spans (2 float4 each)
export const SW_SIGNS: int = 2;          // the towns' name boards (SG_FLOATS floats each)

/** A mesh to make: its id, its interleaved vertices (`floats` floats each; none: indices alone) and indices. */
@final
export class StMesh {
    @keeps("vertices", "indices")
    constructor(public id: int, public floats: int, public vertices: f32[], public indices: int[]) {
    }
}

/** A write into one of the renderer's buffers (SW_*), at byte `offset`. */
@final
export class StWrite {
    @keeps("data")
    constructor(public target: int, public offset: int, public data: f32[]) {
    }
}

/** A draw list: per entry, its pipeline (SP_*), mesh, index count, instance count and four push constants. */
@final
export class StDrawList {
    pipelines: int[] = [];
    meshes: int[] = [];
    indexCounts: int[] = [];
    instances: int[] = [];
    push: f32[] = [];

    clear(): void {
        this.pipelines = [];
        this.meshes = [];
        this.indexCounts = [];
        this.instances = [];
        this.push = [];
    }

    get length(): int {
        return this.pipelines.length;
    }

    add(pipeline: int, mesh: int, indexCount: int, instances: int, p0: number, p1: number, p2: number, p3: number): void {
        this.pipelines.push(pipeline);
        this.meshes.push(mesh);
        this.indexCounts.push(indexCount);
        this.instances.push(instances);
        this.push.push(<f32>p0);
        this.push.push(<f32>p1);
        this.push.push(<f32>p2);
        this.push.push(<f32>p3);
    }
}

/** A pool pair: items near the camera (which cast shadows in the original), the rest beyond. */
@final
class StRing {
    kind: int = 0;
    nearPrefab: int = 0;
    farPrefab: int = 0;
    capNear: int = 0;
    capFar: int = 0;
    near = 0.0;
    far = 0.0;
    material = 0.0;
    nearBase: int = 0;
    farBase: int = 0;
    nearCount: int = 0;
    farCount: int = 0;
}

/** One streamed chunk: its track mesh, its sleeper slot and its lineside items. */
@final
class StChunk {
    index: int = 0;
    z0 = 0.0;
    mesh: int = -1;
    indexCount: int = 0;
    slot: int = -1;
    sleepers: int = 0;
    items: LsItems;

    @keeps("items")
    constructor(items: LsItems) {
        this.items = items;
    }
}

/** One streamed segment's bridge: its pieces (masonry, or built iron) at zRef. */
@final
class StBridge {
    segIndex: int = 0;
    zRef = 0.0;
    // its span of the line (index.js's cullBridge: it casts within 750 m of it)
    a = 0.0;
    b = 0.0;
    meshes: int[] = [];
    counts: int[] = [];
    built: boolean[] = [];
}

/** One streamed segment's town (town.js's build): its station, church, gardens and lamps, and its houses. */
@final
class StTown {
    segIndex: int = 0;
    zRef = 0.0;
    slot: int = 0;
    focusX = 0.0;
    focusZ = 0.0;
    meshes: int[] = [];
    counts: int[] = [];
    kinds: int[] = [];
    houseCounts: int[] = [];
}

/**
 * One streamed segment's tunnel, built in stages (tunnel.js's buildTunnel): the way out's portal first,
 * then the bore, then the entrance's portal. A portal's planting carries the face it stands on.
 */
@final
class StTunnel {
    segIndex: int = 0;
    zRef = 0.0;
    a = 0.0;
    b = 0.0;
    stage: int = 0;
    meshes: int[] = [];
    counts: int[] = [];
    kinds: int[] = [];
    faceZ: number[] = [];
    faceOut: number[] = [];
}

/** Sort `order` (indices into keys) by ascending key, stably. */
function stSortBy(order: int[], keys: number[]): void {
    const n = order.length;
    const tmp: int[] = [];
    for (let i = 0; i < n; i++) {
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
                if (keys[order[b]] < keys[order[a]]) {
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

function stZeros(n: int): f32[] {
    const a: f32[] = [];
    for (let i = 0; i < n; i++) {
        a.push(<f32>0.0);
    }
    return a;
}

/** An instance as the shader reads it onto rows: three rows of the (column-major) matrix m, then the data. */
function stPushInstance(rows: f32[], m: f32[], d0: number, d1: number, d2: number, d3: number): void {
    for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 4; col++) {
            rows.push(m[col * 4 + row]);
        }
    }
    rows.push(<f32>d0);
    rows.push(<f32>d1);
    rows.push(<f32>d2);
    rows.push(<f32>d3);
}

/** A copy of the ints (a writer's indices, for a mesh to keep). */
function stCopyInts(a: int[]): int[] {
    const out: int[] = [];
    for (const v of a) {
        out.push(v);
    }
    return out;
}

/** A writer's vertices interleaved: positions, normals, uvs, then `stride` of its extra floats. */
function stInterleave(w: SkWriter, stride: int): f32[] {
    const vertices: f32[] = [];
    for (let v = 0; v < w.count; v++) {
        for (let q = 0; q < 3; q++) vertices.push(w.p[v * 3 + q]);
        for (let q = 0; q < 3; q++) vertices.push(w.n[v * 3 + q]);
        for (let q = 0; q < 2; q++) vertices.push(w.u[v * 2 + q]);
        for (let q = 0; q < stride; q++) vertices.push(w.x[v * stride + q]);
    }
    return vertices;
}

@final
export class StructureCore {
    private world: Shared<World>;
    private planner = new LsPlanner();

    // the mesh ids: the prefabs, the wires' indices, then whatever streams in
    private nextMesh: int = 0;
    private freshMeshes: StMesh[] = [];
    private freedMeshes: int[] = [];
    private writes: StWrite[] = [];

    // the instance pool: sleeper slots, the stone window, then the rings, then the towns' houses
    private slotFree: int[] = [];
    private stoneBase: int = 0;
    private rings: StRing[] = [];
    /** The instance pool's size (instances: 4 float4 each). */
    instanceTotal: int = 0;
    private prefabCounts: int[] = [];

    private chunks: StChunk[] = [];
    private bridges: StBridge[] = [];
    private towns: StTown[] = [];
    private townSlotFree: int[] = [];
    private townBase: int = 0;
    private tunnels: StTunnel[] = [];

    // the stone window: positions relative to stoneAnchor, which follows it
    private cellOwner: int[] = [];
    private stoneAnchor = 0.0;
    private stoneAnchored = false;
    private stonesVisible = false;
    private stoneMatrices: f32[] = [];
    private stoneData: f32[] = [];

    // packing
    private packX = 1e9;
    private packZ = 1e9;
    private dirty = true;
    // a stretch of the pole line a camera take leaves out (setClearPoles)
    private clearOn = false;
    // the tunnel take's extra exposure (main.js's frame.dazzle): the dark of a mouth stays dark under it
    dazzle = 0.0;
    private clearZ0 = 0.0;
    private clearZ1 = 0.0;
    private anchorZ = 0.0;
    private wireCount: int = 0;
    private wireAnchor = 0.0;

    // the nearest bore, and the eye in one
    private tunnelIn = 1e7;
    private tunnelOut = 1e7 + 1.0;
    private inside = 0.0;
    // the engine's lights (true positions), and whether it is in the nearest bore
    private cabX = 0.0;
    private cabY = -1000.0;
    private cabZ = 0.0;
    private headX = 0.0;
    private headY = -1000.0;
    private headZ = 0.0;
    private locoZ = -1e9;
    private lamps = 0.0;
    /** How dark the viewer's surroundings are for the eye, 0..1 (shots.js's eye.dark): set by tunnelFactor. */
    eyeDark = 0.0;

    /** StructureGlobals as the last update left them. */
    globals: f32[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    /** The draw list the last draw* call filled. */
    list = new StDrawList();
    private cameraX = 0.0;
    private cameraZ = 0.0;
    // (true positions: the camera's z with the origin added back)

    constructor(world: Shared<World>) {
        this.world = world;
        for (let i = 0; i < TW_CELLS; i++) {
            this.cellOwner.push(-2147483647);
        }
        // the instance pool
        for (let s = ST_SLOTS - 1; s >= 0; s--) {
            this.slotFree.push(s);
        }
        this.instanceTotal = ST_SLOTS * TW_SLEEPERS_PER_SLOT;
        this.stoneBase = this.instanceTotal;
        this.instanceTotal += TW_CELLS * TW_PER_CELL;
        // lineside.js's rings (capNear, capFar, near, far)
        this.addRing(LS_POLES, PF_POLE, PF_POLE, 24, 90, 190.0, 1500.0, MAT_BUILT);
        this.addRing(LS_POSTS, PF_POST, PF_POST, 220, 900, 110.0, 520.0, MAT_BUILT);
        this.addRing(LS_RAILS, PF_RAIL, PF_RAIL, 440, 1800, 110.0, 520.0, MAT_BUILT);
        this.addRing(LS_MILES, PF_MILE, PF_MILE, 0, 16, 0.0, 700.0, MAT_BUILT);
        this.addRing(LS_BALES, PF_BALE, PF_BALE, 48, 150, 170.0, 1100.0, MAT_STRAW);
        this.addRing(LS_OLD_BALES, PF_BALE_OLD, PF_BALE_OLD, 28, 90, 170.0, 1100.0, MAT_STRAW);
        this.addRing(LS_TOE, PF_TOE, PF_TOE, 0, 560, 0.0, 38.0, MAT_GRIT);
        this.addRing(LS_TOE, PF_GRIT, PF_GRIT, 0, 220, 0.0, 30.0, MAT_GRIT);
        this.addRing(LS_WALLS, PF_WALL, PF_WALL_FAR, 230, 1300, 150.0, 1100.0, MAT_BUILT);
        for (let v = 0; v < HS_HOUSE_COUNT; v++) {
            this.addRing(LS_FARM0 + v, PF_FARM0 + v, PF_FARM0 + v, 6, 24, 330.0, 2300.0, MAT_BUILT);
        }
        // the towns' houses: per town slot, the six variants' runs
        for (let t = ST_TOWN_SLOTS - 1; t >= 0; t--) {
            this.townSlotFree.push(t);
        }
        this.townBase = this.instanceTotal;
        this.instanceTotal += ST_TOWN_SLOTS * HS_HOUSE_COUNT * ST_TOWN_HOUSES;
        this.stoneMatrices = stZeros(TW_CELLS * TW_PER_CELL * 16);
        this.stoneData = stZeros(TW_CELLS * TW_PER_CELL * 4);

        // the prefabs, then the wires' strip
        for (let p = 0; p < PF_COUNT; p++) {
            const w = StructureCore.prefab(p);
            this.prefabCounts.push(w.idx.length);
            this.addMesh(stInterleave(w, 7), ST_BUILT_FLOATS, stCopyInts(w.idx));
        }
        const wireIndices: int[] = [];
        for (let i = 0; i < 12; i++) {
            const a = i * 2;
            wireIndices.push(a);
            wireIndices.push(a + 1);
            wireIndices.push(a + 2);
            wireIndices.push(a + 2);
            wireIndices.push(a + 1);
            wireIndices.push(a + 3);
        }
        this.addMesh([], 0, wireIndices);
    }

    private addRing(kind: int, nearPrefab: int, farPrefab: int, capNear: int, capFar: int, near: number, far: number, material: number): void {
        const r = new StRing();
        r.kind = kind;
        r.nearPrefab = nearPrefab;
        r.farPrefab = farPrefab;
        r.capNear = capNear;
        r.capFar = capFar;
        r.near = near;
        r.far = far;
        r.material = material;
        r.nearBase = this.instanceTotal;
        this.instanceTotal += capNear;
        r.farBase = this.instanceTotal;
        this.instanceTotal += capFar;
        this.rings.push(r);
    }

    private static prefab(p: int): SkWriter {
        if (p == PF_SLEEPER) return twSleeperPrefab();
        if (p == PF_FITTINGS) return twFittingsPrefab();
        if (p == PF_STONE) return twStonePrefab();
        if (p == PF_POLE) return lsPolePrefab();
        if (p == PF_POST) return lsFencePostPrefab();
        if (p == PF_RAIL) return lsFenceRailPrefab();
        if (p == PF_MILE) return lsMilepostPrefab();
        if (p == PF_BALE) return lsBalePrefab(false);
        if (p == PF_BALE_OLD) return lsBalePrefab(true);
        if (p == PF_TOE) return lsToePrefab();
        if (p == PF_GRIT) return lsGritPrefab();
        if (p == PF_WALL) return lsWallPrefab();
        if (p == PF_WALL_FAR) return lsWallFarPrefab();
        return hsHousePrefab(p - PF_FARM0);
    }

    // ---------------------------------------------------------------- the renderer's queues

    private addMesh(vertices: f32[], floats: int, indices: int[]): int {
        const id = this.nextMesh;
        this.nextMesh++;
        this.freshMeshes.push(new StMesh(id, floats, vertices, indices));
        return id;
    }

    private freeMesh(id: int): void {
        if (id >= 0) {
            this.freedMeshes.push(id);
        }
    }

    private write(target: int, offset: int, data: f32[]): void {
        if (data.length == 0) {
            return;
        }
        this.writes.push(new StWrite(target, offset, data));
    }

    /**
     * -rtx: whether mesh `id` is one placed alone (a viaduct's or a bridge's piece, a town's building: drawn once at
     * its zRef, ST_BUILT_FLOATS a vertex), which the reflection rays' scene holds (RtxStructures).
     */
    isPlacedMesh(id: int): boolean {
        for (const b of this.bridges) {
            if (b.meshes.indexOf(id) >= 0) {
                return true;
            }
        }
        for (const t of this.towns) {
            const p = t.meshes.indexOf(id);
            if (p >= 0) {
                return t.kinds[p] != TP_POOL && t.kinds[p] != TP_SIGN;
            }
        }
        return false;
    }

    /**
     * -rtx: the placed meshes (isPlacedMesh) this frame, each with its z in render space (zRef less originZ), appended
     * to meshes and zs.
     */
    rtxPlaced(meshes: int[], zs: number[], originZ: number): void {
        for (const b of this.bridges) {
            for (let k = 0; k < b.meshes.length; k++) {
                meshes.push(b.meshes[k]);
                zs.push(b.zRef - originZ);
            }
        }
        for (const t of this.towns) {
            for (let p = 0; p < t.meshes.length; p++) {
                if (t.kinds[p] != TP_POOL && t.kinds[p] != TP_SIGN) {
                    meshes.push(t.meshes[p]);
                    zs.push(t.zRef - originZ);
                }
            }
        }
    }

    /** The meshes to make since the last call. */
    takeMeshes(): StMesh[] {
        let out: StMesh[] = [];
        [out, this.freshMeshes] = [this.freshMeshes, out];
        return out;
    }

    /** The meshes no longer drawn since the last call. */
    takeFreed(): int[] {
        let out: int[] = [];
        [out, this.freedMeshes] = [this.freedMeshes, out];
        return out;
    }

    /** The buffer writes since the last call, in order. */
    takeWrites(): StWrite[] {
        let out: StWrite[] = [];
        [out, this.writes] = [this.writes, out];
        return out;
    }

    // ---------------------------------------------------------------- streaming

    /**
     * Where the director is about to send the train (true z; NaN: nowhere): its viaducts, bridges, tunnels and
     * towns are built ahead, a step a frame with the camera's, so that the cut finds them there.
     */
    elsewhereZ = NaN;
    /** When the frame's time for a build step runs out (Date.now()'s; NaN: never): no step past it unless `all`. */
    streamDeadline = NaN;

    // the tunnel portal being built a part a step (buildTunnelStage), for that tunnel's stage
    private portal: PtBuilder | null = null;
    private portalSeg: int = -1;
    private portalStage: int = -1;
    private portalComplete = false;
    // the bridge and the town being built a part a step (addBridge, addTown)
    private bridgeJob: BridgeBuilder | null = null;
    private bridgeJobSeg: int = -1;
    private bridgeJobComplete = false;
    private townJob: TownBuilder | null = null;
    private townJobSeg: int = -1;
    private townJobComplete = false;

    /** Build a streamed chunk's track, sleepers and lineside plan (index.js's addChunk). */
    addChunk(index: int, shared: Shared<TerrainMesh>, farm: LsFarmSite) {
        this.addChunkGround(index, shared, farm, skBuildGround(this.world.value.terrain, shared.value, index));
    }

    /** addChunk's, with the chunk's ground (skBuildGround) already worked out. */
    addChunkGround(index: int, shared: Shared<TerrainMesh>, farm: LsFarmSite, ground: SkGround) {
        this.planner.setFarm(farm);
        const terrain = this.world.value.terrain;
        const mesh = shared.value;
        const items = this.planner.planChunk(terrain, ground, mesh);
        const chunk = new StChunk(items);
        chunk.index = index;
        chunk.z0 = ground.z0;
        const w = twBuildRibbon(terrain, ground);
        chunk.indexCount = w.idx.length;
        chunk.mesh = this.addMesh(stInterleave(w, 6), ST_TRACK_FLOATS, stCopyInts(w.idx));
        // the sleepers, in a slot of the instance pool
        if (this.slotFree.length > 0) {
            const slot = this.slotFree[this.slotFree.length - 1];
            this.slotFree.pop();
            const matrices = stZeros(TW_SLEEPERS_PER_SLOT * 16);
            const data = stZeros(TW_SLEEPERS_PER_SLOT * 4);
            const n = twFillSleepers(terrain, ground, matrices, data);
            const rows = StructureCore.rows(matrices, data, n);
            if (n > 0) {
                this.write(SW_INSTANCES, slot * TW_SLEEPERS_PER_SLOT * 64, rows);
            }
            chunk.slot = slot;
            chunk.sleepers = n;
        }
        this.chunks.push(chunk);
        this.dirty = true;
    }

    removeChunk(index: int) {
        let kept = 0;
        for (let k = 0; k < this.chunks.length; k++) {
            if (this.chunks[k].index == index) {
                this.freeMesh(this.chunks[k].mesh);
                if (this.chunks[k].slot >= 0) {
                    this.slotFree.push(this.chunks[k].slot);
                }
                this.dirty = true;
            } else {
                if (kept != k) {
                    [this.chunks[kept], this.chunks[k]] = [this.chunks[k], this.chunks[kept]];
                }
                kept++;
            }
        }
        while (this.chunks.length > kept) {
            this.chunks.pop();
        }
    }

    /**
     * Keeps the viaducts, river bridges and tunnels of the segments about the camera (index.js's addSegment
     * and removeSegment, at the streamer's range): at most one build step a frame, nearest first (a part of a
     * bridge, a town or a tunnel's portal, then its meshes, a tunnel's lining whole), while the frame's time
     * lasts (streamDeadline); all when `all`.
     */
    private streamSegments(camZ: number, all: boolean): void {
        const world = this.world.value;
        // (and about the place the director is about to send the train to, if any: those are kept, and built
        // a step a frame with the camera's, nearest to either first; `all` builds the camera's only)
        const elsewhereZ = this.elsewhereZ;
        const two = elsewhereZ == elsewhereZ;
        world.layout.ensure((two ? Math.max(camZ, elsewhereZ) : camZ) + ST_SEG_AHEAD + 900.0);
        const wanted = world.layout.inRange(camZ - ST_SEG_BEHIND, camZ + ST_SEG_AHEAD);
        const near = wanted.length;
        if (two) {
            for (const i of world.layout.inRange(elsewhereZ - ST_SEG_BEHIND, elsewhereZ + ST_SEG_AHEAD)) {
                let has = false;
                for (let k = 0; k < near; k++) {
                    if (wanted[k] == i) {
                        has = true;
                    }
                }
                if (!has) {
                    wanted.push(i);
                }
            }
        }
        let kept = 0;
        for (let k = 0; k < this.bridges.length; k++) {
            let keep = false;
            for (const i of wanted) {
                if (i == this.bridges[k].segIndex) {
                    keep = true;
                }
            }
            if (keep) {
                if (kept != k) {
                    [this.bridges[kept], this.bridges[k]] = [this.bridges[k], this.bridges[kept]];
                }
                kept++;
            } else {
                for (const id of this.bridges[k].meshes) {
                    this.freeMesh(id);
                }
            }
        }
        while (this.bridges.length > kept) {
            this.bridges.pop();
        }
        kept = 0;
        for (let k = 0; k < this.tunnels.length; k++) {
            let keep = false;
            for (const i of wanted) {
                if (i == this.tunnels[k].segIndex) {
                    keep = true;
                }
            }
            if (keep) {
                if (kept != k) {
                    [this.tunnels[kept], this.tunnels[k]] = [this.tunnels[k], this.tunnels[kept]];
                }
                kept++;
            } else {
                for (const id of this.tunnels[k].meshes) {
                    this.freeMesh(id);
                }
            }
        }
        while (this.tunnels.length > kept) {
            this.tunnels.pop();
        }
        kept = 0;
        for (let k = 0; k < this.towns.length; k++) {
            let keep = false;
            for (const i of wanted) {
                if (i == this.towns[k].segIndex) {
                    keep = true;
                }
            }
            if (keep) {
                if (kept != k) {
                    [this.towns[kept], this.towns[k]] = [this.towns[k], this.towns[kept]];
                }
                kept++;
            } else {
                for (const id of this.towns[k].meshes) {
                    this.freeMesh(id);
                }
                this.townSlotFree.push(this.towns[k].slot);
            }
        }
        while (this.towns.length > kept) {
            this.towns.pop();
        }
        let built = 0;
        for (;;) {
            let best = -1;
            let bestDistance = 1e30;
            for (let k = 0; k < (all ? near : wanted.length); k++) {
                const i = wanted[k];
                const seg = world.layout.segments[i];
                let have = false;
                if (seg.type == SEG_TUNNEL) {
                    for (const t of this.tunnels) {
                        if (t.segIndex == i && t.stage >= 3) {
                            have = true;
                        }
                    }
                } else if (seg.type == SEG_VIADUCT || seg.type == SEG_RIVER) {
                    for (const b of this.bridges) {
                        if (b.segIndex == i) {
                            have = true;
                        }
                    }
                } else if (seg.type == SEG_TOWN) {
                    for (const t of this.towns) {
                        if (t.segIndex == i) {
                            have = true;
                        }
                    }
                    // (with no sign left to letter, it waits for a town to go)
                    have = have || this.townSlotFree.length == 0;
                } else {
                    continue;
                }
                if (have) {
                    continue;
                }
                const distance = two && !all ? Math.min(Math.abs(seg.zc - camZ), Math.abs(seg.zc - elsewhereZ)) : Math.abs(seg.zc - camZ);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    best = i;
                }
            }
            if (best < 0 || (!all && built >= 1)) {
                return;
            }
            const deadline = this.streamDeadline;
            if (!all && deadline == deadline && Date.now() >= deadline) {
                return;
            }
            if (world.layout.segments[best].type == SEG_TUNNEL) {
                this.buildTunnelStage(best);
            } else if (world.layout.segments[best].type == SEG_TOWN) {
                this.addTown(best);
            } else {
                this.addBridge(best);
            }
            built++;
        }
    }

    /** The next stage of a tunnel: the way out's portal, the bore, then the entrance's portal. */
    private buildTunnelStage(segIndex: int): void {
        let k = -1;
        for (let q = 0; q < this.tunnels.length; q++) {
            if (this.tunnels[q].segIndex == segIndex) {
                k = q;
            }
        }
        if (k < 0) {
            const terrain = this.world.value.terrain;
            const f = terrain.tunnelSpan(terrain.layout.segments[segIndex]);
            const t = new StTunnel();
            t.segIndex = segIndex;
            t.a = f.spanA;
            t.b = f.spanB;
            t.zRef = Math.floor((f.spanA + f.spanB) / 2.0 + 0.5);
            this.tunnels.push(t);
            k = this.tunnels.length - 1;
        }
        const stage = this.tunnels[k].stage;
        const a = this.tunnels[k].a;
        const b = this.tunnels[k].b;
        const zRef = this.tunnels[k].zRef;
        if (stage == 1) {
            const lining = buildLining(this.world, a, b, zRef);
            for (let p = 0; p < lining.pieces.length; p++) {
                this.addTunnelPiece(k, lining.pieces[p], TK_LINING, 0.0, 0.0);
            }
            this.addTunnelPiece(k, lining.end, TK_END, 0.0, 0.0);
        } else {
            const zp = stage == 0 ? b : a;
            const out = stage == 0 ? 1.0 : -1.0;
            // (a part of the portal a step: the stage is done once the whole portal is)
            if (!this.portal || this.portalSeg != segIndex || this.portalStage != stage) {
                this.portalComplete = false;
                this.portal = portalBuilder(this.world, segIndex, zp, out, zRef);
                this.portalSeg = segIndex;
                this.portalStage = stage;
            }
            let job: PtBuilder | null = null;
            [job, this.portal] = [this.portal, job];
            if (!job) {
                return;
            }
            // (its meshes go in a step after the last part)
            if (!this.portalComplete) {
                this.portalComplete = job.step();
                this.portal = job;
                return;
            }
            const portal = job.takeResult();
            this.portalSeg = -1;
            this.portalComplete = false;
            this.addTunnelPiece(k, portal.masonry, TK_MASONRY, zp, out);
            this.addTunnelPiece(k, portal.ivy, TK_IVY, zp, out);
            this.addTunnelPiece(k, portal.turf, TK_TURF, zp, out);
            this.addTunnelPiece(k, portal.scrub, TK_SCRUB, zp, out);
            for (let p = 0; p < portal.banks.length; p++) {
                this.addTunnelPiece(k, portal.banks[p], TK_BANK, zp, out);
            }
        }
        this.tunnels[k].stage = stage + 1;
    }

    /** One of a tunnel's meshes (none if empty): positions, normals, uvs and the writer's values per vertex. */
    private addTunnelPiece(k: int, w: SkWriter, kind: int, faceZ: number, faceOut: number): void {
        if (w.idx.length == 0) {
            return;
        }
        const id = this.addMesh(stInterleave(w, w.stride), 8 + w.stride, stCopyInts(w.idx));
        const t = this.tunnels[k];
        t.meshes.push(id);
        t.counts.push(w.idx.length);
        t.kinds.push(kind);
        t.faceZ.push(faceZ);
        t.faceOut.push(faceOut);
    }

    private addBridge(segIndex: int): void {
        // (a part a step, the meshes a step after the last)
        if (!this.bridgeJob || this.bridgeJobSeg != segIndex) {
            this.bridgeJob = new BridgeBuilder(this.world, segIndex);
            this.bridgeJobSeg = segIndex;
            this.bridgeJobComplete = false;
        }
        let job: BridgeBuilder | null = null;
        [job, this.bridgeJob] = [this.bridgeJob, job];
        if (!job) {
            return;
        }
        if (!this.bridgeJobComplete) {
            this.bridgeJobComplete = job.step();
            this.bridgeJob = job;
            return;
        }
        this.bridgeJobSeg = -1;
        this.bridgeJobComplete = false;
        const build = job.take();
        const bridge = new StBridge();
        bridge.segIndex = segIndex;
        bridge.zRef = build.zRef;
        const span = this.world.value.terrain.bridgeSpan(this.world.value.terrain.layout.segments[segIndex]);
        bridge.a = span.spanA;
        bridge.b = span.spanB;
        for (let k = 0; k < build.pieces.length; k++) {
            const w = build.pieces[k];
            bridge.meshes.push(this.addMesh(stInterleave(w, 7), ST_BUILT_FLOATS, stCopyInts(w.idx)));
            bridge.counts.push(w.idx.length);
            bridge.built.push(build.built[k]);
        }
        this.bridges.push(bridge);
    }

    /** A town (built whole): its pieces, its name on its sign slot, and its houses into its slot's runs. */
    private addTown(segIndex: int): void {
        // (a part a step, the meshes a step after the last)
        if (!this.townJob || this.townJobSeg != segIndex) {
            this.townJob = new TownBuilder(this.world, segIndex);
            this.townJobSeg = segIndex;
            this.townJobComplete = false;
        }
        let job: TownBuilder | null = null;
        [job, this.townJob] = [this.townJob, job];
        if (!job) {
            return;
        }
        if (!this.townJobComplete) {
            this.townJobComplete = job.step();
            this.townJob = job;
            return;
        }
        this.townJobSeg = -1;
        this.townJobComplete = false;
        const build = job.take();
        const town = new StTown();
        town.segIndex = segIndex;
        town.zRef = build.zRef;
        town.slot = this.townSlotFree.pop();
        town.focusX = build.focusX;
        town.focusZ = build.focusZ;
        this.addTownPiece(town, build.stationPlatform, TP_BUILT);
        this.addTownPiece(town, build.stationFurniture, TP_FINE);
        this.addTownPiece(town, build.signs, TP_SIGN);
        this.addTownPiece(town, build.stationHouse, TP_BUILT);
        this.addTownPiece(town, build.stationYard, TP_BUILT);
        this.addTownPiece(town, build.church, TP_BUILT);
        this.addTownPiece(town, build.churchyard, TP_FINE);
        this.addTownPiece(town, build.gardens, TP_FINE);
        this.addTownPiece(town, build.streetLamps, TP_FINE);
        this.addTownPiece(town, build.pools, TP_POOL);
        const board: f32[] = [];
        for (let k = 0; k < SG_FLOATS; k++) {
            board.push(0.0);
        }
        sgLayout(build.name, board, 0);
        this.write(SW_SIGNS, town.slot * SG_FLOATS * 4, board);
        const m = stZeros(16);
        for (let v = 0; v < HS_HOUSE_COUNT; v++) {
            const items = build.houses(v);
            const n: int = Math.min(items.length, ST_TOWN_HOUSES);
            const rows: f32[] = [];
            for (let i = 0; i < n; i++) {
                const it = items[i];
                skComposeInto(m, 0, it.x, it.y, it.z, it.pitch, it.yaw, it.roll, it.sx, it.sy, it.sz);
                for (let row = 0; row < 3; row++) {
                    for (let col = 0; col < 4; col++) {
                        rows.push(m[col * 4 + row]);
                    }
                }
                rows.push(<f32>it.d0);
                rows.push(<f32>it.d1);
                rows.push(<f32>it.d2);
                rows.push(<f32>it.d3);
            }
            if (n > 0) {
                const base = this.townBase + (town.slot * HS_HOUSE_COUNT + v) * ST_TOWN_HOUSES;
                this.write(SW_INSTANCES, base * 64, rows);
            }
            town.houseCounts.push(n);
        }
        this.towns.push(town);
    }

    /** One of a town's meshes (none if empty): positions, normals, uvs and the writer's values per vertex. */
    private addTownPiece(town: StTown, w: SkWriter, kind: int): void {
        if (w.idx.length == 0) {
            return;
        }
        town.meshes.push(this.addMesh(stInterleave(w, w.stride), 8 + w.stride, stCopyInts(w.idx)));
        town.counts.push(w.idx.length);
        town.kinds.push(kind);
    }

    /** Instances as the shader reads them: three matrix rows and the data (column-major matrices in). */
    private static rows(matrices: f32[], data: f32[], n: int): f32[] {
        const out: f32[] = [];
        for (let i = 0; i < n; i++) {
            for (let r = 0; r < 3; r++) {
                for (let c = 0; c < 4; c++) {
                    out.push(matrices[i * 16 + c * 4 + r]);
                }
            }
            for (let k = 0; k < 4; k++) {
                out.push(data[i * 4 + k]);
            }
        }
        return out;
    }

    // ---------------------------------------------------------------- per frame

    /**
     * The frame's work: the tunnel state (globals), the segments streamed, the stone window and the re-packing
     * of the lineside pools (their meshes and writes queued). Camera in true world coordinates; forward: the
     * sign of its view along +z; all: do everything now (the first frame, a cut, a test).
     */
    update(originZ: number, camX: number, camY: number, camZ: number, forwardZ: number, interior: boolean, all: boolean) {
        this.cameraX = camX;
        this.cameraZ = camZ;
        this.inside = smoothstep(0.0, 0.06, this.tunnelFactor(camX, camY, camZ));
        // the engine lights the bore while it is in it (index.js's updateTunnelLight)
        const engine = this.locoZ > this.tunnelIn - 4.0 && this.locoZ < this.tunnelOut + 4.0 ? 1.0 : 0.0;
        const gl = this.globals;
        gl[0] = <f32>(this.tunnelIn - originZ);
        gl[1] = <f32>(this.tunnelOut - originZ);
        gl[2] = <f32>this.inside;
        // seen from daylight the dark inside a mouth goes down with the day outside
        gl[3] = <f32>(1.2 * (1.0 - 0.86 * this.lamps) / (1.0 + this.dazzle));
        gl[4] = <f32>this.cabX;
        gl[5] = <f32>this.cabY;
        gl[6] = <f32>(this.cabZ - originZ);
        gl[7] = <f32>engine;
        gl[8] = <f32>this.headX;
        gl[9] = <f32>this.headY;
        gl[10] = <f32>(this.headZ - originZ);
        gl[11] = 0.0;
        this.streamSegments(camZ, all);
        this.updateStones(camX, camY, camZ, forwardZ, interior, all);
        // re-pack when the camera has moved on, or the chunks changed
        if (this.dirty || all || hypot2(camX - this.packX, camZ - this.packZ) > 28.0) {
            this.dirty = false;
            this.packX = camX;
            this.packZ = camZ;
            this.anchorZ = Math.floor(camZ / 512.0 + 0.5) * 512.0;
            for (const r of this.rings) {
                this.packRing(r);
            }
            this.packWires();
        }
    }

    /**
     * The engine's firebox glow and headlamp (true world positions, from LOCO_ANCHORS), where its leading
     * vehicle is along the line, and how far the lamps are lit; before update.
     */
    setEngine(cab: number[], head: number[], locoZ: number, lamps: number): void {
        this.cabX = cab[0];
        this.cabY = cab[1];
        this.cabZ = cab[2];
        this.headX = head[0];
        this.headY = head[1];
        this.headZ = head[2];
        this.locoZ = locoZ;
        this.lamps = lamps;
    }

    /** How far the lamps are lit (the glow pools are drawn only after dark). */
    get lampsLit(): number {
        return this.lamps;
    }

    /**
     * How far a camera (true world position) is inside a bore, 0..1 (shots.js's insideTunnel), finding the
     * nearest bore on the way (index.js's updateTunnelLight).
     */
    tunnelFactor(camX: number, camY: number, camZ: number): number {
        const terrain = this.world.value.terrain;
        let best = 1e9;
        this.tunnelIn = 1e7;
        this.tunnelOut = 1e7 + 1.0;
        for (const i of terrain.layout.inRange(camZ - 900.0, camZ + 900.0)) {
            if (terrain.layout.segments[i].type != SEG_TUNNEL) {
                continue;
            }
            const f = terrain.tunnelSpan(terrain.layout.segments[i]);
            const a = f.spanA, b = f.spanB;
            const gap = camZ < a ? a - camZ : camZ > b ? camZ - b : 0.0;
            if (gap < best) {
                best = gap;
                this.tunnelIn = a;
                this.tunnelOut = b;
            }
        }
        let factor = 0.0;
        this.eyeDark = 0.0;
        if (terrain.lineStateAt(camZ) == LINE_TUNNEL) {
            const track = terrain.track;
            const dx = Math.abs(camX - track.X(camZ));
            const dy = camY - track.Y(camZ);
            if (dx <= 6.2 && dy <= ST_TUNNEL_CROWN + 0.5 && camZ > this.tunnelIn && camZ < this.tunnelOut) {
                // (unlike the light reaching the camera it stays at 1 right up to the mouth ahead)
                this.eyeDark = Math.min(smoothstep(0.0, 24.0, camZ - this.tunnelIn), smoothstep(-0.6, 1.8, this.tunnelOut - camZ));
                factor = smoothstep(0.0, 34.0, Math.min(camZ - this.tunnelIn, this.tunnelOut - camZ));
            }
        }
        return factor;
    }

    /** trackway.js's updateStones: a window of loose stones about a camera down close to the line. */
    private updateStones(camX: number, camY: number, camZ: number, forwardZ: number, interior: boolean, all: boolean): void {
        const terrain = this.world.value.terrain;
        const track = terrain.track;
        const lateral = Math.abs(camX - track.X(camZ)), above = camY - track.Y(camZ);
        if (lateral > 26.0 || above > 14.0 || above < -4.0 || interior) {
            this.stonesVisible = false;
            return;
        }
        this.stonesVisible = true;
        // look a little ahead of the camera, in whichever direction it faces
        const forward = forwardZ > 0.0 ? 1.0 : -1.0;
        const centre: int = Math.floor((track.sOfZ(camZ) + forward * 18.0) / TW_CELL);
        const first = centre - (TW_CELLS >> 1);
        const anchorZ = Math.floor(camZ / 256.0 + 0.5) * 256.0;
        if (!this.stoneAnchored || this.stoneAnchor != anchorZ) {
            this.stoneAnchored = true;
            this.stoneAnchor = anchorZ;
            for (let i = 0; i < TW_CELLS; i++) {
                this.cellOwner[i] = -2147483647;
            }
        }
        let written = 0;
        const budget = all ? TW_CELLS : 5;
        for (let c = first; c < first + TW_CELLS && written < budget; c++) {
            const slot = ((c % TW_CELLS) + TW_CELLS) % TW_CELLS;
            if (this.cellOwner[slot] == c) {
                continue;
            }
            this.cellOwner[slot] = c;
            twFillStoneCell(terrain, slot, c, anchorZ, this.stoneMatrices, this.stoneData);
            const rows: f32[] = [];
            for (let k = 0; k < TW_PER_CELL; k++) {
                const i = slot * TW_PER_CELL + k;
                for (let r = 0; r < 3; r++) {
                    for (let col = 0; col < 4; col++) {
                        rows.push(this.stoneMatrices[i * 16 + col * 4 + r]);
                    }
                }
                for (let q = 0; q < 4; q++) {
                    rows.push(this.stoneData[i * 4 + q]);
                }
            }
            this.write(SW_INSTANCES, (this.stoneBase + slot * TW_PER_CELL) * 64, rows);
            written++;
        }
    }

    /**
     * A composed camera take can ask for a stretch of the pole line [z0, z1] to be left out of its frame
     * (an empty list: none). A change re-packs the pools on the spot, where the cut hides it.
     */
    setClearPoles(range: number[]): void {
        const on = range.length == 2;
        const z0 = on ? range[0] : 0.0, z1 = on ? range[1] : 0.0;
        if (on != this.clearOn || z0 != this.clearZ0 || z1 != this.clearZ1) {
            this.clearOn = on;
            this.clearZ0 = z0;
            this.clearZ1 = z1;
            this.dirty = true;
        }
    }

    private cleared(z: number): boolean {
        return this.clearOn && z > this.clearZ0 && z < this.clearZ1;
    }

    /** lineside.js's packRing: the items within reach, nearest first, into the ring's near and far pools. */
    private packRing(r: StRing): void {
        const cx = this.cameraX, cz = this.cameraZ;
        const reach = r.far;
        const chunkOf: int[] = [];
        const itemOf: int[] = [];
        const dists: number[] = [];
        for (let c = 0; c < this.chunks.length; c++) {
            const z0 = this.chunks[c].z0;
            const dz = Math.max(Math.max(z0 - 260.0 - cz, cz - z0 - 460.0), 0.0);
            if (dz > reach) {
                continue;
            }
            const list = this.chunks[c].items.list(r.kind);
            for (let i = 0; i < list.length; i++) {
                if (r.kind == LS_POLES && this.cleared(list[i].z)) {
                    continue;
                }
                const dx = list[i].x - cx, ddz = list[i].z - cz;
                const dist = dx * dx + ddz * ddz;
                if (dist < reach * reach) {
                    chunkOf.push(c);
                    itemOf.push(i);
                    dists.push(dist);
                }
            }
        }
        const order: int[] = [];
        for (let k = 0; k < dists.length; k++) {
            order.push(k);
        }
        if (order.length > r.capNear + r.capFar || r.capNear > 0) {
            stSortBy(order, dists);
        }
        const nearRows: f32[] = [];
        const farRows: f32[] = [];
        let nearCount = 0;
        let farCount = 0;
        const nearLimit = r.near * r.near;
        const m = stZeros(16);
        for (const k of order) {
            const toNear = dists[k] < nearLimit && nearCount < r.capNear;
            if (!toNear && farCount >= r.capFar) {
                continue;
            }
            const it = this.chunks[chunkOf[k]].items.list(r.kind)[itemOf[k]];
            skComposeInto(m, 0, it.x, it.y, it.z - this.anchorZ, it.pitch, it.yaw, it.roll, it.sx, it.sy, it.sz);
            if (toNear) {
                stPushInstance(nearRows, m, it.d0, it.d1, it.d2, it.d3);
                nearCount++;
            } else {
                stPushInstance(farRows, m, it.d0, it.d1, it.d2, it.d3);
                farCount++;
            }
        }
        // (empty writes are dropped)
        this.write(SW_INSTANCES, r.nearBase * 64, nearRows);
        this.write(SW_INSTANCES, r.farBase * 64, farRows);
        r.nearCount = nearCount;
        r.farCount = farCount;
    }

    /** lineside.js's packWires: the spans within 420 m, nearest first. */
    private packWires(): void {
        const cx = this.cameraX, cz = this.cameraZ;
        const chunkOf: int[] = [];
        const itemOf: int[] = [];
        const dists: number[] = [];
        for (let c = 0; c < this.chunks.length; c++) {
            const wires = this.chunks[c].items.wires;
            for (let i = 0; i < wires.length; i++) {
                if (this.cleared(wires[i].az) || this.cleared(wires[i].bz)) {
                    continue;
                }
                const dx = wires[i].ax - cx, dz = wires[i].az - cz;
                const dist = dx * dx + dz * dz;
                if (dist < 420.0 * 420.0) {
                    chunkOf.push(c);
                    itemOf.push(i);
                    dists.push(dist);
                }
            }
        }
        const order: int[] = [];
        for (let k = 0; k < dists.length; k++) {
            order.push(k);
        }
        stSortBy(order, dists);
        const n = order.length < ST_WIRE_CAP ? order.length : ST_WIRE_CAP;
        this.wireAnchor = this.anchorZ;
        const out: f32[] = [];
        for (let i = 0; i < n; i++) {
            const span = this.chunks[chunkOf[order[i]]].items.wires[itemOf[order[i]]];
            out.push(<f32>span.ax);
            out.push(<f32>span.ay);
            out.push(<f32>(span.az - this.wireAnchor));
            out.push(<f32>span.sag);
            out.push(<f32>span.bx);
            out.push(<f32>span.by);
            out.push(<f32>(span.bz - this.wireAnchor));
            out.push(<f32>0.015);
        }
        if (n > 0) {
            this.write(SW_WIRES, 0, out);
        }
        this.wireCount = n;
    }

    // ---------------------------------------------------------------- draw lists

    private addPrefab(pipeline: int, prefab: int, base: int, count: int, zOffset: number, material: number): void {
        if (count <= 0) {
            return;
        }
        this.list.add(pipeline, prefab, this.prefabCounts[prefab], count, base, zOffset, material, 0.0);
    }

    /**
     * The track, the sleepers, the bridges, the towns, the tunnels (not in the mirror), the stones and the
     * lineside items (opaque), into `list`. mirror: into the water's mirror image.
     */
    drawMain(mirror: boolean, originZ: number) {
        const list = this.list;
        list.clear();
        const builtPipeline = mirror ? SP_BUILT_MIRROR : SP_BUILT;
        const trackPipeline = mirror ? SP_TRACK_MIRROR : SP_TRACK;
        const track = this.world.value.track;
        for (const chunk of this.chunks) {
            const dz = Math.max(Math.max(chunk.z0 - this.cameraZ, this.cameraZ - chunk.z0 - CHUNK_LEN), 0.0);
            const dx = Math.abs(this.cameraX - track.X(chunk.z0 + 100.0));
            const dist = hypot2(dz, Math.max(0.0, dx - 12.0));
            if (dist >= 2300.0) {
                continue;
            }
            list.add(trackPipeline, chunk.mesh, chunk.indexCount, 1, 0.0, chunk.z0 - originZ, 0.0, 0.0);
            if (chunk.slot >= 0 && dist < 400.0) {
                const base = chunk.slot * TW_SLEEPERS_PER_SLOT;
                this.addPrefab(builtPipeline, PF_SLEEPER, base, chunk.sleepers, chunk.z0 - originZ, MAT_BUILT);
                if (dist < 95.0) {
                    this.addPrefab(builtPipeline, PF_FITTINGS, base, chunk.sleepers, chunk.z0 - originZ, MAT_BUILT);
                }
            }
        }
        // the viaducts and bridges
        const masonryPipeline = mirror ? SP_MASONRY_MIRROR : SP_MASONRY;
        const mergedPipeline = mirror ? SP_MERGED_MIRROR : SP_MERGED;
        for (const b of this.bridges) {
            for (let k = 0; k < b.counts.length; k++) {
                list.add(b.built[k] ? mergedPipeline : masonryPipeline, b.meshes[k], b.counts[k], 1, 0.0, b.zRef - originZ, MAT_BUILT, 1.0);
            }
        }
        // the towns (town.js's update): the small things only within 950 m of the station
        for (const t of this.towns) {
            const near = hypot2(this.cameraX - t.focusX, this.cameraZ - t.focusZ) < ST_TOWN_FINE;
            for (let p = 0; p < t.counts.length; p++) {
                const kind = t.kinds[p];
                if (kind == TP_POOL || (!near && (kind == TP_FINE || kind == TP_SIGN))) {
                    continue;
                }
                list.add(kind == TP_SIGN ? SP_SIGN : mergedPipeline, t.meshes[p], t.counts[p], 1, 0.0, t.zRef - originZ,
                    kind == TP_SIGN ? t.slot : MAT_BUILT, 1.0);
            }
            for (let v = 0; v < HS_HOUSE_COUNT; v++) {
                const base = this.townBase + (t.slot * HS_HOUSE_COUNT + v) * ST_TOWN_HOUSES;
                this.addPrefab(builtPipeline, PF_FARM0 + v, base, t.houseCounts[v], t.zRef - originZ, MAT_BUILT);
            }
        }
        if (!mirror) {
            this.addTunnels(originZ);
        }
        if (this.stonesVisible && this.stoneAnchored) {
            this.addPrefab(builtPipeline, PF_STONE, this.stoneBase, TW_CELLS * TW_PER_CELL, this.stoneAnchor - originZ, MAT_BUILT);
        }
        for (const r of this.rings) {
            const pipeline = r.material == MAT_STRAW ? SP_TWO : builtPipeline;
            this.addPrefab(pipeline, r.nearPrefab, r.nearBase, r.nearCount, this.anchorZ - originZ, r.material);
            this.addPrefab(pipeline, r.farPrefab, r.farBase, r.farCount, this.anchorZ - originZ, r.material);
        }
    }

    /**
     * The tunnels (index.js's visibility rules): the bore within 1500 m, its dark end only from beyond the way
     * out, a portal's planting only from its own side; the masonry and ivy always.
     */
    private addTunnels(originZ: number): void {
        const camZ = this.cameraZ;
        for (const t of this.tunnels) {
            const gap = Math.max(Math.max(t.a - camZ, camZ - t.b), 0.0);
            for (let p = 0; p < t.counts.length; p++) {
                const kind = t.kinds[p];
                let visible = true;
                if (kind == TK_LINING) {
                    visible = gap < 1500.0;
                } else if (kind == TK_END) {
                    visible = camZ > t.b + 1.0 && gap < 700.0;
                } else if (kind == TK_TURF || kind == TK_SCRUB || kind == TK_BANK) {
                    const ahead = (camZ - t.faceZ[p]) * t.faceOut[p];
                    visible = ahead > -60.0 && ahead < 650.0;
                }
                if (!visible) {
                    continue;
                }
                const pipeline = kind == TK_LINING || kind == TK_END ? SP_LINING : kind == TK_MASONRY ? SP_MASONRY
                    : kind == TK_TURF ? SP_TURF : kind == TK_BANK ? SP_STRAW : SP_IVY;
                this.list.add(pipeline, t.meshes[p], t.counts[p], 1, 0.0, t.zRef - originZ, MAT_BUILT, 0.0);
            }
        }
    }

    /**
     * What of the structures casts into a sun cascade (depth only), by the original's rules: the track within
     * 170 m and its sleepers within 60 m (trackway.js), the bridges within 750 m (index.js's cullBridge), a
     * town within 420 m of its station (town.js), a bore's lining within 260 m and its portals' masonry and
     * ivy (index.js, tunnel.js), and the near ring of each lineside pool (lineside.js; the ballast toe and
     * grit have none). The same for every cascade.
     */
    drawShadows(originZ: number) {
        const list = this.list;
        list.clear();
        const track = this.world.value.track;
        const camZ = this.cameraZ;
        for (const chunk of this.chunks) {
            const dz = Math.max(Math.max(chunk.z0 - camZ, camZ - chunk.z0 - CHUNK_LEN), 0.0);
            const dx = Math.abs(this.cameraX - track.X(chunk.z0 + 100.0));
            const dist = hypot2(dz, Math.max(0.0, dx - 12.0));
            if (dist >= 170.0) {
                continue;
            }
            list.add(SP_TRACK_SHADOW, chunk.mesh, chunk.indexCount, 1, 0.0, chunk.z0 - originZ, 0.0, 0.0);
            if (chunk.slot >= 0 && dist < 60.0) {
                this.addPrefab(SP_BUILT_SHADOW, PF_SLEEPER, chunk.slot * TW_SLEEPERS_PER_SLOT, chunk.sleepers, chunk.z0 - originZ, MAT_BUILT);
            }
        }
        for (const b of this.bridges) {
            if (Math.max(Math.max(b.a - camZ, camZ - b.b), 0.0) >= 750.0) {
                continue;
            }
            for (let k = 0; k < b.counts.length; k++) {
                list.add(SP_MERGED_SHADOW, b.meshes[k], b.counts[k], 1, 0.0, b.zRef - originZ, MAT_BUILT, 1.0);
            }
        }
        for (const t of this.towns) {
            if (hypot2(this.cameraX - t.focusX, camZ - t.focusZ) >= 420.0) {
                continue;
            }
            for (let p = 0; p < t.counts.length; p++) {
                const kind = t.kinds[p];
                if (kind == TP_POOL || kind == TP_SIGN) {
                    continue;
                }
                list.add(SP_MERGED_SHADOW, t.meshes[p], t.counts[p], 1, 0.0, t.zRef - originZ, MAT_BUILT, 1.0);
            }
            for (let v = 0; v < HS_HOUSE_COUNT; v++) {
                const base = this.townBase + (t.slot * HS_HOUSE_COUNT + v) * ST_TOWN_HOUSES;
                this.addPrefab(SP_BUILT_SHADOW, PF_FARM0 + v, base, t.houseCounts[v], t.zRef - originZ, MAT_BUILT);
            }
        }
        for (const t of this.tunnels) {
            const gap = Math.max(Math.max(t.a - camZ, camZ - t.b), 0.0);
            for (let p = 0; p < t.counts.length; p++) {
                const kind = t.kinds[p];
                if (kind == TK_LINING && gap < 260.0) {
                    list.add(SP_LINING_SHADOW, t.meshes[p], t.counts[p], 1, 0.0, t.zRef - originZ, MAT_BUILT, 0.0);
                } else if (kind == TK_MASONRY) {
                    list.add(SP_MERGED_SHADOW, t.meshes[p], t.counts[p], 1, 0.0, t.zRef - originZ, MAT_BUILT, 0.0);
                } else if (kind == TK_IVY) {
                    list.add(SP_IVY_SHADOW, t.meshes[p], t.counts[p], 1, 0.0, t.zRef - originZ, MAT_BUILT, 0.0);
                }
            }
        }
        for (const r of this.rings) {
            this.addPrefab(r.material == MAT_STRAW ? SP_TWO_SHADOW : SP_BUILT_SHADOW, r.nearPrefab, r.nearBase, r.nearCount,
                this.anchorZ - originZ, r.material);
        }
    }

    /** The pools of lamp light the towns' lamps throw after dark (additive, after the sky), into `list`. */
    drawGlow(originZ: number) {
        const list = this.list;
        list.clear();
        if (this.lamps <= 0.0) {
            return;
        }
        for (const t of this.towns) {
            for (let p = 0; p < t.counts.length; p++) {
                if (t.kinds[p] != TP_POOL) {
                    continue;
                }
                list.add(SP_GLOW, t.meshes[p], t.counts[p], 1, 0.0, t.zRef - originZ, 0.0, 0.0);
            }
        }
    }

    /** The telegraph wires, blended after the sky (instanced over the wires' strip), into `list`. */
    drawWires(originZ: number) {
        const list = this.list;
        list.clear();
        if (this.wireCount == 0) {
            return;
        }
        list.add(SP_WIRE, ST_WIRE_MESH, ST_WIRE_INDICES, this.wireCount, 0.0, this.wireAnchor - originZ, 0.0, 0.0);
    }
}
