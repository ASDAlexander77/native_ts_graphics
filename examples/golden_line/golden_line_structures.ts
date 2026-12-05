// The Golden Line's structures on the GPU: a port of the streaming and drawing parts of golden-line's
// src/structures/index.js, trackway.js and lineside.js (github.com/StarKnightt/golden-line, MIT License,
// Copyright (c) 2026 Prasenjit (StarKnightt)). Per streamed chunk: the ballast and rails (one mesh), a slot
// of sleepers with their baseplates, and the lineside items planned for it (its farm among them); about the
// camera, a window of loose stones; instanced pools re-packed with whatever lineside items lie within reach
// of the camera; the telegraph wires; and per streamed segment, its viaduct or river bridge, or its tunnel
// (both portals with their planting, and the bore, built a stage a frame), lit inside by its mouths, its
// lamps and the engine, or its town (town.js: the station, the houses, the church, the gardens and the gas
// lamps with their pools of light after dark, built whole; its name board lettered in the shader).
// Geometry comes from golden_line_trackway.ts, golden_line_lineside.ts, golden_line_houses.ts,
// golden_line_bridges.ts, golden_line_tunnel.ts, golden_line_portal.ts and golden_line_station.ts, the
// surface textures from golden_line_surfaces.ts; shaders/golden_line_structures.hlsl draws it all.
//
// Not ported yet: structure shadows (the port has no shadow maps).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc, InputLayoutDesc } from "../../core/donut";
import { World, TerrainMesh, Terrain, smoothstep, hypot2, CHUNK_LEN, SEG_TUNNEL, SEG_VIADUCT, SEG_RIVER, SEG_TOWN, LINE_TUNNEL } from "./golden_line_world";
import { buildBridge } from "./golden_line_bridges";
import { buildLining, TN_STRIDE } from "./golden_line_tunnel";
import { buildPortal } from "./golden_line_portal";
import { buildTown } from "./golden_line_station";
import { sgLayout, SG_FLOATS, SG_ATLAS_W, SG_ATLAS_H, SG_ATLAS_LEVELS } from "./golden_line_signs";
import { hsHousePrefab, HS_HOUSE_COUNT } from "./golden_line_houses";
import { SkWriter, SkGround, SkItem, skBuildGround, skComposeInto } from "./golden_line_structkit";
import { surfaceLayer, surfaceChain, SURF_SIZE, SURF_LAYERS } from "./golden_line_surfaces";
import { MipLevel } from "./golden_line_textures";
import {
    twSleeperPrefab, twFittingsPrefab, twStonePrefab, twBuildRibbon, twFillSleepers, twFillStoneCell,
    TW_SLEEPERS_PER_SLOT, TW_CELL, TW_CELLS, TW_PER_CELL,
} from "./golden_line_trackway";
import {
    LsPlanner, LsItems, LsFarmSite, lsPolePrefab, lsFencePostPrefab, lsFenceRailPrefab, lsMilepostPrefab, lsBalePrefab,
    lsToePrefab, lsGritPrefab, lsWallPrefab, lsWallFarPrefab,
} from "./golden_line_lineside";

const ST_BUILT_FLOATS: int = 15;     // position, normal, uv, colour, info
const ST_TRACK_FLOATS: int = 14;     // position, normal, uv, track, side
const ST_SLOTS: int = 40;            // sleeper slots: more than the chunks ever streamed at once
const ST_WIRE_CAP: int = 360;
const ST_TUNNEL_CROWN = 8.0;         // config.js's TUNNEL_SPRING + TUNNEL_HALF_W
const ST_SEG_BEHIND = 1300.0;        // streamer.js's segment range about the camera
const ST_SEG_AHEAD = 2700.0;
const ST_LEAF_FLOATS: int = 10;      // position, normal, uv, two extras (ivy, scrub, turf)
const ST_BANK_FLOATS: int = 12;      // position, normal, uv, four extras (the long bank grass)
const ST_IVY_SIZE: int = 256;
const ST_IVY_LEVELS: int = 9;
const ST_PLAIN_FLOATS: int = 8;      // position, normal, uv (the name boards, the pools of lamp light)
const ST_TOWN_SLOTS: int = 3;        // index.js's three sign canvases: towns built at once
const ST_TOWN_HOUSES: int = 48;      // town.js's PER_VARIANT: a town's houses of one variant
const ST_TOWN_FINE = 950.0;          // town.js's FINE_DETAIL: small things hidden beyond this from the town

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

// prefabs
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
const PF_COUNT: int = 19;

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
    vertexBuffer: BufferHandle | null = null;
    indexBuffer: BufferHandle | null = null;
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
    vertexBuffers: BufferHandle[] = [];
    indexBuffers: BufferHandle[] = [];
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
    vertexBuffers: BufferHandle[] = [];
    indexBuffers: BufferHandle[] = [];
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
    vertexBuffers: BufferHandle[] = [];
    indexBuffers: BufferHandle[] = [];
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

@final
export class StructuresRenderer {
    // the sun's shadow cascades (golden_line_shadows.ts), read in register space 1 by every pipeline here
    private shadowLayout: BindingLayoutHandle | null = null;
    private shadowSet: BindingSet = new BindingSet(null);

    /** The shadow cascades' binding layout and set; before createPipelines. */
    setShadows(layout: BindingLayoutHandle, set: BindingSetHandle): void {
        this.shadowLayout = layout;
        this.shadowSet = new BindingSet(set);
    }

    private app: App;
    private world: Shared<World>;
    private planner = new LsPlanner();

    private builtVS: ShaderHandle | null = null;
    private builtPS: ShaderHandle | null = null;
    private trackVS: ShaderHandle | null = null;
    private trackPS: ShaderHandle | null = null;
    private wireVS: ShaderHandle | null = null;
    private wirePS: ShaderHandle | null = null;
    private mergedVS: ShaderHandle | null = null;
    private masonryPS: ShaderHandle | null = null;
    private liningVS: ShaderHandle | null = null;
    private trackShadowVS: ShaderHandle | null = null;
    private ivyShadowPS: ShaderHandle | null = null;
    private plainVS: ShaderHandle | null = null;
    private signPS: ShaderHandle | null = null;
    private glowPS: ShaderHandle | null = null;
    private liningPS: ShaderHandle | null = null;
    private leafVS: ShaderHandle | null = null;
    private bankVS: ShaderHandle | null = null;
    private ivyPS: ShaderHandle | null = null;
    private turfPS: ShaderHandle | null = null;
    private strawPS: ShaderHandle | null = null;
    private builtLayout: InputLayoutHandle | null = null;
    private trackLayout: InputLayoutHandle | null = null;
    private trackShadowLayout: InputLayoutHandle | null = null;
    private liningLayout: InputLayoutHandle | null = null;
    private plainLayout: InputLayoutHandle | null = null;
    private leafLayout: InputLayoutHandle | null = null;
    private bankLayout: InputLayoutHandle | null = null;
    private drawLayout: BindingLayoutHandle | null = null;
    private drawSet: BindingSet;
    private builtPipeline: GraphicsPipelineHandle | null = null;
    private builtMirrorPipeline: GraphicsPipelineHandle | null = null;
    private twoPipeline: GraphicsPipelineHandle | null = null;
    private trackPipeline: GraphicsPipelineHandle | null = null;
    private trackMirrorPipeline: GraphicsPipelineHandle | null = null;
    private wirePipeline: GraphicsPipelineHandle | null = null;
    private masonryPipeline: GraphicsPipelineHandle | null = null;
    private masonryMirrorPipeline: GraphicsPipelineHandle | null = null;
    private mergedPipeline: GraphicsPipelineHandle | null = null;
    private mergedMirrorPipeline: GraphicsPipelineHandle | null = null;
    private liningPipeline: GraphicsPipelineHandle | null = null;
    private ivyPipeline: GraphicsPipelineHandle | null = null;
    private turfPipeline: GraphicsPipelineHandle | null = null;
    private strawPipeline: GraphicsPipelineHandle | null = null;
    private signPipeline: GraphicsPipelineHandle | null = null;
    // into the sun's cascades (depth only; three draws a front-sided material's back faces there)
    private builtShadowPipeline: GraphicsPipelineHandle | null = null;
    private twoShadowPipeline: GraphicsPipelineHandle | null = null;
    private trackShadowPipeline: GraphicsPipelineHandle | null = null;
    private mergedShadowPipeline: GraphicsPipelineHandle | null = null;
    private liningShadowPipeline: GraphicsPipelineHandle | null = null;
    private ivyShadowPipeline: GraphicsPipelineHandle | null = null;
    private glowPipeline: GraphicsPipelineHandle | null = null;

    private textures: TextureHandle[] = [];
    private ivyTexture: TextureHandle | null = null;
    private glyphTexture: TextureHandle | null = null;
    private signBuffer: BufferHandle | null = null;
    private globalsBuffer: BufferHandle | null = null;
    private instanceBuffer: BufferHandle | null = null;
    private wireBuffer: BufferHandle | null = null;
    private wireIB: BufferHandle | null = null;
    private prefabVB: BufferHandle[] = [];
    private prefabIB: BufferHandle[] = [];
    private prefabCount: int[] = [];

    // the instance pool: sleeper slots, the stone window, then the rings
    private slotFree: int[] = [];
    private stoneBase: int = 0;
    private rings: StRing[] = [];
    private instanceTotal: int = 0;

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

    private pushConstants: f32[] = [0.0, 0.0, 0.0, 0.0];
    private globals: f32[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    private cameraX = 0.0;
    private cameraZ = 0.0;
    // (true positions: the camera's z with the origin added back)

    constructor(app: App, world: Shared<World>) {
        this.app = app;
        this.world = world;
        for (let i = 0; i < TW_CELLS; i++) {
            this.cellOwner.push(-2147483647);
        }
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

    init(sceneGlobals: BufferHandle, noise: TextureHandle, normal: TextureHandle, sh: BufferHandle, mediaDir: string): boolean {
        const app = this.app;
        const file = "golden_line_structures.hlsl";
        this.liningVS = app.createShader(file, "lining_vs", ShaderType.Vertex);
        this.trackShadowVS = app.createShader(file, "track_shadow_vs", ShaderType.Vertex);
        this.ivyShadowPS = app.createShader(file, "ivy_shadow_ps", ShaderType.Pixel);
        this.liningPS = app.createShader(file, "lining_ps", ShaderType.Pixel);
        this.leafVS = app.createShader(file, "leaf_vs", ShaderType.Vertex);
        this.bankVS = app.createShader(file, "bank_vs", ShaderType.Vertex);
        this.ivyPS = app.createShader(file, "ivy_ps", ShaderType.Pixel);
        this.turfPS = app.createShader(file, "turf_ps", ShaderType.Pixel);
        this.strawPS = app.createShader(file, "strawbank_ps", ShaderType.Pixel);
        if (!this.liningVS || !this.liningPS || !this.leafVS || !this.bankVS || !this.ivyPS || !this.turfPS || !this.strawPS) {
            return false;
        }
        this.plainVS = app.createShader(file, "plain_vs", ShaderType.Vertex);
        this.signPS = app.createShader(file, "sign_ps", ShaderType.Pixel);
        this.glowPS = app.createShader(file, "glow_ps", ShaderType.Pixel);
        if (!this.plainVS || !this.signPS || !this.glowPS) {
            return false;
        }
        this.builtVS = app.createShader(file, "built_vs", ShaderType.Vertex);
        this.builtPS = app.createShader(file, "built_ps", ShaderType.Pixel);
        this.trackVS = app.createShader(file, "track_vs", ShaderType.Vertex);
        this.trackPS = app.createShader(file, "track_ps", ShaderType.Pixel);
        this.wireVS = app.createShader(file, "wire_vs", ShaderType.Vertex);
        this.wirePS = app.createShader(file, "wire_ps", ShaderType.Pixel);
        this.mergedVS = app.createShader(file, "merged_vs", ShaderType.Vertex);
        this.masonryPS = app.createShader(file, "masonry_ps", ShaderType.Pixel);
        if (!this.builtVS || !this.builtPS || !this.trackVS || !this.trackPS || !this.wireVS || !this.wirePS
            || !this.mergedVS || !this.masonryPS) {
            return false;
        }
        const bs = ST_BUILT_FLOATS * 4;
        const builtDesc = InputLayoutDesc.create();
        builtDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, bs);
        builtDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, bs);
        builtDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, bs);
        builtDesc.addVertexAttribute("COLOR", Format.RGB32_FLOAT, 32, 0, bs);
        builtDesc.addVertexAttribute("INFO", Format.RGBA32_FLOAT, 44, 0, bs);
        this.builtLayout = app.createInputLayout(builtDesc, this.builtVS);
        const ts = ST_TRACK_FLOATS * 4;
        const trackDesc = InputLayoutDesc.create();
        trackDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ts);
        trackDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, ts);
        trackDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, ts);
        trackDesc.addVertexAttribute("TRACK", Format.RGBA32_FLOAT, 32, 0, ts);
        trackDesc.addVertexAttribute("SIDE", Format.RG32_FLOAT, 48, 0, ts);
        this.trackLayout = app.createInputLayout(trackDesc, this.trackVS);
        // (into the cascades the track is read for its positions alone)
        const trackShadowDesc = InputLayoutDesc.create();
        trackShadowDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ts);
        this.trackShadowLayout = app.createInputLayout(trackShadowDesc, this.trackShadowVS);
        const ls = (8 + TN_STRIDE) * 4;
        const liningDesc = InputLayoutDesc.create();
        liningDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ls);
        liningDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, ls);
        liningDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, ls);
        liningDesc.addVertexAttribute("LINE", Format.RGBA32_FLOAT, 32, 0, ls);
        liningDesc.addVertexAttribute("PART", Format.R32_FLOAT, 48, 0, ls);
        this.liningLayout = app.createInputLayout(liningDesc, this.liningVS);
        const ps = ST_PLAIN_FLOATS * 4;
        const plainDesc = InputLayoutDesc.create();
        plainDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ps);
        plainDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, ps);
        plainDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, ps);
        this.plainLayout = app.createInputLayout(plainDesc, this.plainVS);
        const fs = ST_LEAF_FLOATS * 4;
        const leafDesc = InputLayoutDesc.create();
        leafDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, fs);
        leafDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, fs);
        leafDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, fs);
        leafDesc.addVertexAttribute("EXTRA", Format.RG32_FLOAT, 32, 0, fs);
        this.leafLayout = app.createInputLayout(leafDesc, this.leafVS);
        const ks = ST_BANK_FLOATS * 4;
        const bankDesc = InputLayoutDesc.create();
        bankDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ks);
        bankDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, ks);
        bankDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, ks);
        bankDesc.addVertexAttribute("EXTRA", Format.RGBA32_FLOAT, 32, 0, ks);
        this.bankLayout = app.createInputLayout(bankDesc, this.bankVS);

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
        this.instanceBuffer = app.createStructuredBuffer(16, this.instanceTotal * 4, "StructureInstances");
        this.wireBuffer = app.createStructuredBuffer(16, ST_WIRE_CAP * 2, "TelegraphWires");
        this.globalsBuffer = app.createVolatileConstantBuffer(48, "StructureGlobals");
        this.stoneMatrices = stZeros(TW_CELLS * TW_PER_CELL * 16);
        this.stoneData = stZeros(TW_CELLS * TW_PER_CELL * 4);

        const commandList = app.createCommandList();
        commandList.open();
        // the prefabs
        for (let p = 0; p < PF_COUNT; p++) {
            const w = StructuresRenderer.prefab(p);
            this.uploadPrefab(commandList, w);
        }
        // the wire's strip: 12 segments, two vertices across at each joint (lineside.js)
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
        this.wireIB = app.createStaticIndexBuffer(commandList, Ref(wireIndices[0]), wireIndices.length * 4, "TelegraphWireIndices");
        // the surface layers: albedo then normal, each with its mips
        const albedoTextures: TextureHandle[] = [];
        const normalTextures: TextureHandle[] = [];
        for (let layer = 0; layer < SURF_LAYERS; layer++) {
            const albedo: u8[] = [];
            const normalBytes: u8[] = [];
            surfaceLayer(layer, albedo, normalBytes);
            albedoTextures.push(this.uploadSurface(commandList, surfaceChain(albedo), "StructureSurfaceAlbedo"));
            normalTextures.push(this.uploadSurface(commandList, surfaceChain(normalBytes), "StructureSurfaceNormal"));
        }
        for (const t of albedoTextures) {
            this.textures.push(t);
        }
        for (const t of normalTextures) {
            this.textures.push(t);
        }
        // The portals' ivy (textures.js's createIvyTexture, read back from the page with its mips laid out
        // beside it: the full level, then the rest stacked to its right), copied into one mipped texture.
        const ivyAtlas = app.loadTexture(commandList, mediaDir + "ivy.png", 1);
        const ivy = app.createTextureWithLevels(ST_IVY_SIZE, ST_IVY_SIZE, ST_IVY_LEVELS, Format.SRGBA8_UNORM, "PortalIvy");
        commandList.copyTextureRegion(ivy, 0, 0, 0, ivyAtlas, 0, 0, 0, ST_IVY_SIZE, ST_IVY_SIZE);
        let atlasY = 0;
        for (let level = 1; level < ST_IVY_LEVELS; level++) {
            const size = ST_IVY_SIZE >> level;
            commandList.copyTextureRegion(ivy, level, 0, 0, ivyAtlas, 0, ST_IVY_SIZE, atlasY, size, size);
            atlasY += size;
        }
        this.ivyTexture = ivy;
        // the name boards' lettering (golden_line_signs.ts), its mips laid out under the full level
        const glyphAtlas = app.loadTexture(commandList, mediaDir + "sign_glyphs.png", 0);
        const glyphs = app.createTextureWithLevels(SG_ATLAS_W, SG_ATLAS_H, SG_ATLAS_LEVELS, Format.RGBA8_UNORM, "SignGlyphs");
        commandList.copyTextureRegion(glyphs, 0, 0, 0, glyphAtlas, 0, 0, 0, SG_ATLAS_W, SG_ATLAS_H);
        let glyphX = 0;
        for (let level = 1; level < SG_ATLAS_LEVELS; level++) {
            const w = SG_ATLAS_W >> level, h = SG_ATLAS_H >> level;
            commandList.copyTextureRegion(glyphs, level, 0, 0, glyphAtlas, 0, glyphX, SG_ATLAS_H, w, h);
            glyphX += w;
        }
        this.glyphTexture = glyphs;
        this.signBuffer = app.createStructuredBuffer(16, ST_TOWN_SLOTS * 64, "TownSigns");
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();
        app.releaseResource(commandList.handle);
        app.releaseResource(ivyAtlas);
        app.releaseResource(glyphAtlas);

        const desc = BindingLayoutDesc.create();
        desc.layoutVolatileConstantBuffer(0);
        desc.layoutPushConstants(1, 16);
        desc.layoutVolatileConstantBuffer(2);
        desc.layoutTextureSRV(0);
        desc.layoutTextureSRV(1);
        desc.layoutStructuredBufferSRV(2);
        for (let t = 0; t < 16; t++) {
            desc.layoutTextureSRV(3 + t);
        }
        desc.layoutStructuredBufferSRV(19);
        desc.layoutStructuredBufferSRV(20);
        desc.layoutTextureSRV(21);
        desc.layoutStructuredBufferSRV(22);
        desc.layoutTextureSRV(23);
        desc.layoutSampler(0);
        desc.layoutSampler(1);
        // (descriptor set 0: the sun's shadow layout beside it is set 1, and NVRHI wants them alike)
        desc.setDescriptorSet(0);
        this.drawLayout = app.createBindingLayout(desc, ShaderType.All);
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, sceneGlobals);
        setDesc.bindPushConstants(1, 16);
        setDesc.bindEntireConstantBuffer(2, this.globalsBuffer);
        setDesc.bindTextureSRV(0, noise);
        setDesc.bindTextureSRV(1, normal);
        setDesc.bindStructuredBufferSRV(2, sh);
        for (let t = 0; t < 16; t++) {
            setDesc.bindTextureSRV(3 + t, this.textures[t]);
        }
        setDesc.bindStructuredBufferSRV(19, this.instanceBuffer);
        setDesc.bindStructuredBufferSRV(20, this.wireBuffer);
        setDesc.bindTextureSRV(21, this.ivyTexture);
        setDesc.bindStructuredBufferSRV(22, this.signBuffer);
        setDesc.bindTextureSRV(23, this.glyphTexture);
        setDesc.bindSampler(0, app.getCommonSampler(CommonSampler.LinearWrap));
        setDesc.bindSampler(1, app.getCommonSampler(CommonSampler.AnisotropicWrap));
        this.drawSet = app.createBindingSetForLayout(setDesc, this.drawLayout);
        return true;
    }

    private uploadSurface(commandList: CommandList, levels: MipLevel[], name: string): TextureHandle {
        const tex = this.app.createTextureWithLevels(SURF_SIZE, SURF_SIZE, levels.length, Format.RGBA8_UNORM, name);
        for (let level = 0; level < levels.length; level++) {
            const lv = levels[level];
            commandList.writeTextureLevel(tex, level, Ref(lv.data[0]), lv.width * 4);
        }
        return tex;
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

    private uploadPrefab(commandList: CommandList, w: SkWriter): void {
        const vertices: f32[] = [];
        for (let v = 0; v < w.count; v++) {
            for (let k = 0; k < 3; k++) vertices.push(w.p[v * 3 + k]);
            for (let k = 0; k < 3; k++) vertices.push(w.n[v * 3 + k]);
            for (let k = 0; k < 2; k++) vertices.push(w.u[v * 2 + k]);
            for (let k = 0; k < 7; k++) vertices.push(w.x[v * 7 + k]);
        }
        this.prefabVB.push(this.app.createStaticVertexBuffer(commandList, Ref(vertices[0]), vertices.length * 4, "StructurePrefab"));
        this.prefabIB.push(this.app.createStaticIndexBuffer(commandList, Ref(w.idx[0]), w.idx.length * 4, "StructurePrefabIndices"));
        this.prefabCount.push(w.idx.length);
    }

    createPipelines(framebuffer: FramebufferHandle) {
        const app = this.app;
        // prefabs are written outward-facing, counter-clockwise (three's front side); the mirror turns them round
        for (let k = 0; k < 3; k++) {
            const d = GraphicsPipelineDesc.create(this.builtVS, this.builtPS);
            d.setInputLayout(this.builtLayout);
            d.addBindingLayout(this.drawLayout);
            d.addBindingLayout(this.shadowLayout);
            d.setDepthState(1, 1, ComparisonFunc.Greater);
            d.setRasterState(k == 2 ? CullMode.None : CullMode.Back, FillMode.Solid, k == 1 ? 0 : 1);
            const pipeline = app.createGraphicsPipelineFromDesc(d, framebuffer);
            if (k == 0) {
                this.builtPipeline = pipeline;
            } else if (k == 1) {
                this.builtMirrorPipeline = pipeline;
            } else {
                this.twoPipeline = pipeline;
            }
        }
        for (let k = 0; k < 2; k++) {
            const d = GraphicsPipelineDesc.create(this.trackVS, this.trackPS);
            d.setInputLayout(this.trackLayout);
            d.addBindingLayout(this.drawLayout);
            d.addBindingLayout(this.shadowLayout);
            d.setDepthState(1, 1, ComparisonFunc.Greater);
            d.setRasterState(CullMode.Back, FillMode.Solid, k == 0 ? 1 : 0);
            const pipeline = app.createGraphicsPipelineFromDesc(d, framebuffer);
            if (k == 0) {
                this.trackPipeline = pipeline;
            } else {
                this.trackMirrorPipeline = pipeline;
            }
        }
        // the bridges: masonry, and merged built pieces (the girders), each also turned round for the mirror
        for (let k = 0; k < 4; k++) {
            const d = GraphicsPipelineDesc.create(this.mergedVS, k < 2 ? this.masonryPS : this.builtPS);
            d.setInputLayout(this.builtLayout);
            d.addBindingLayout(this.drawLayout);
            d.addBindingLayout(this.shadowLayout);
            d.setDepthState(1, 1, ComparisonFunc.Greater);
            d.setRasterState(CullMode.Back, FillMode.Solid, k % 2 == 0 ? 1 : 0);
            const pipeline = app.createGraphicsPipelineFromDesc(d, framebuffer);
            if (k == 0) {
                this.masonryPipeline = pipeline;
            } else if (k == 1) {
                this.masonryMirrorPipeline = pipeline;
            } else if (k == 2) {
                this.mergedPipeline = pipeline;
            } else {
                this.mergedMirrorPipeline = pipeline;
            }
        }
        // the tunnels (never in the water's mirror): the lining seen from inside, the ivy and scrub and the
        // bank grass from both sides, and the turf pulled toward the eye (three's polygon offset -1, -2;
        // reversed depth: a positive bias)
        const ld = GraphicsPipelineDesc.create(this.liningVS, this.liningPS);
        ld.setInputLayout(this.liningLayout);
        ld.addBindingLayout(this.drawLayout);
        ld.addBindingLayout(this.shadowLayout);
        ld.setDepthState(1, 1, ComparisonFunc.Greater);
        ld.setRasterState(CullMode.Back, FillMode.Solid, 1);
        this.liningPipeline = app.createGraphicsPipelineFromDesc(ld, framebuffer);
        const id = GraphicsPipelineDesc.create(this.leafVS, this.ivyPS);
        id.setInputLayout(this.leafLayout);
        id.addBindingLayout(this.drawLayout);
        id.addBindingLayout(this.shadowLayout);
        id.setDepthState(1, 1, ComparisonFunc.Greater);
        id.setRasterState(CullMode.None, FillMode.Solid, 1);
        this.ivyPipeline = app.createGraphicsPipelineFromDesc(id, framebuffer);
        const td = GraphicsPipelineDesc.create(this.leafVS, this.turfPS);
        td.setInputLayout(this.leafLayout);
        td.addBindingLayout(this.drawLayout);
        td.addBindingLayout(this.shadowLayout);
        td.setDepthState(1, 1, ComparisonFunc.Greater);
        td.setRasterState(CullMode.Back, FillMode.Solid, 1);
        td.setDepthBias(2, 0.0, 1.0);
        this.turfPipeline = app.createGraphicsPipelineFromDesc(td, framebuffer);
        const sd = GraphicsPipelineDesc.create(this.bankVS, this.strawPS);
        sd.setInputLayout(this.bankLayout);
        sd.addBindingLayout(this.drawLayout);
        sd.addBindingLayout(this.shadowLayout);
        sd.setDepthState(1, 1, ComparisonFunc.Greater);
        sd.setRasterState(CullMode.None, FillMode.Solid, 1);
        this.strawPipeline = app.createGraphicsPipelineFromDesc(sd, framebuffer);
        // the town's name boards (lit, both sides), and the pools of lamp light added over the ground
        // (three's polygon offset -2, -4; no depth writes)
        const nd = GraphicsPipelineDesc.create(this.plainVS, this.signPS);
        nd.setInputLayout(this.plainLayout);
        nd.addBindingLayout(this.drawLayout);
        nd.addBindingLayout(this.shadowLayout);
        nd.setDepthState(1, 1, ComparisonFunc.Greater);
        nd.setRasterState(CullMode.None, FillMode.Solid, 1);
        this.signPipeline = app.createGraphicsPipelineFromDesc(nd, framebuffer);
        const gd = GraphicsPipelineDesc.create(this.plainVS, this.glowPS);
        gd.setInputLayout(this.plainLayout);
        gd.addBindingLayout(this.drawLayout);
        gd.addBindingLayout(this.shadowLayout);
        gd.setDepthState(1, 0, ComparisonFunc.Greater);
        gd.setRasterState(CullMode.None, FillMode.Solid, 1);
        gd.setDepthBias(4, 0.0, 2.0);
        gd.setBlendState(true, BlendFactor.One, BlendFactor.One, BlendOp.Add, BlendFactor.Zero, BlendFactor.One, BlendOp.Add);
        this.glowPipeline = app.createGraphicsPipelineFromDesc(gd, framebuffer);
        // the wires: blended by their coverage, after the sky (they leave the depth alone)
        const wd = GraphicsPipelineDesc.create(this.wireVS, this.wirePS);
        wd.addBindingLayout(this.drawLayout);
        wd.addBindingLayout(this.shadowLayout);
        wd.setDepthState(1, 0, ComparisonFunc.Greater);
        wd.setRasterState(CullMode.None, FillMode.Solid, 1);
        wd.setBlendState(true, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add);
        this.wirePipeline = app.createGraphicsPipelineFromDesc(wd, framebuffer);
    }

    /** The depth-only pipelines that draw into the sun's cascades (any one of their framebuffers). */
    createShadowPipelines(framebuffer: FramebufferHandle) {
        this.builtShadowPipeline = this.shadowPipeline(this.builtVS, null, this.builtLayout, CullMode.Front, framebuffer);
        this.twoShadowPipeline = this.shadowPipeline(this.builtVS, null, this.builtLayout, CullMode.None, framebuffer);
        this.trackShadowPipeline = this.shadowPipeline(this.trackShadowVS, null, this.trackShadowLayout, CullMode.Front, framebuffer);
        this.mergedShadowPipeline = this.shadowPipeline(this.mergedVS, null, this.builtLayout, CullMode.Front, framebuffer);
        // (the lining: shadowSide DoubleSide; the ivy: double sided, alpha tested)
        this.liningShadowPipeline = this.shadowPipeline(this.liningVS, null, this.liningLayout, CullMode.None, framebuffer);
        this.ivyShadowPipeline = this.shadowPipeline(this.leafVS, this.ivyShadowPS, this.leafLayout, CullMode.None, framebuffer);
    }

    private shadowPipeline(vs: ShaderHandle | null, ps: ShaderHandle | null, layout: InputLayoutHandle | null, cull: CullMode,
        framebuffer: FramebufferHandle): GraphicsPipelineHandle | null {
        const d = GraphicsPipelineDesc.create(vs, ps);
        d.setInputLayout(layout);
        d.addBindingLayout(this.drawLayout);
        d.setDepthState(1, 1, ComparisonFunc.Less);
        d.setRasterState(cull, FillMode.Solid, 1);
        return this.app.createGraphicsPipelineFromDesc(d, framebuffer);
    }

    releasePipelines() {
        this.app.releaseResources([this.builtShadowPipeline, this.twoShadowPipeline, this.trackShadowPipeline,
            this.mergedShadowPipeline, this.liningShadowPipeline, this.ivyShadowPipeline]);
        this.builtShadowPipeline = null;
        this.twoShadowPipeline = null;
        this.trackShadowPipeline = null;
        this.mergedShadowPipeline = null;
        this.liningShadowPipeline = null;
        this.ivyShadowPipeline = null;
        this.app.releaseResources([this.builtPipeline, this.builtMirrorPipeline, this.twoPipeline, this.trackPipeline,
            this.trackMirrorPipeline, this.wirePipeline, this.masonryPipeline, this.masonryMirrorPipeline, this.mergedPipeline,
            this.mergedMirrorPipeline, this.liningPipeline, this.ivyPipeline, this.turfPipeline, this.strawPipeline,
            this.signPipeline, this.glowPipeline]);
        this.signPipeline = null;
        this.glowPipeline = null;
        this.liningPipeline = null;
        this.ivyPipeline = null;
        this.turfPipeline = null;
        this.strawPipeline = null;
        this.builtPipeline = null;
        this.builtMirrorPipeline = null;
        this.twoPipeline = null;
        this.trackPipeline = null;
        this.trackMirrorPipeline = null;
        this.wirePipeline = null;
        this.masonryPipeline = null;
        this.masonryMirrorPipeline = null;
        this.mergedPipeline = null;
        this.mergedMirrorPipeline = null;
    }

    // ---------------------------------------------------------------- streaming

    /** Build a streamed chunk's track, sleepers and lineside plan (index.js's addChunk). */
    addChunk(commandList: CommandList, index: int, shared: Shared<TerrainMesh>, farm: LsFarmSite) {
        this.planner.setFarm(farm);
        const terrain = this.world.value.terrain;
        const mesh = shared.value;
        const ground = skBuildGround(terrain, mesh, index);
        const items = this.planner.planChunk(terrain, ground, mesh);
        const chunk = new StChunk(items);
        chunk.index = index;
        chunk.z0 = ground.z0;
        const w = twBuildRibbon(terrain, ground);
        const vertices: f32[] = [];
        for (let v = 0; v < w.count; v++) {
            for (let k = 0; k < 3; k++) vertices.push(w.p[v * 3 + k]);
            for (let k = 0; k < 3; k++) vertices.push(w.n[v * 3 + k]);
            for (let k = 0; k < 2; k++) vertices.push(w.u[v * 2 + k]);
            for (let k = 0; k < 6; k++) vertices.push(w.x[v * 6 + k]);
        }
        chunk.vertexBuffer = this.app.createStaticVertexBuffer(commandList, Ref(vertices[0]), vertices.length * 4, "Trackway");
        chunk.indexBuffer = this.app.createStaticIndexBuffer(commandList, Ref(w.idx[0]), w.idx.length * 4, "TrackwayIndices");
        chunk.indexCount = w.idx.length;
        // the sleepers, in a slot of the instance pool
        if (this.slotFree.length > 0) {
            const slot = this.slotFree[this.slotFree.length - 1];
            this.slotFree.pop();
            const matrices = stZeros(TW_SLEEPERS_PER_SLOT * 16);
            const data = stZeros(TW_SLEEPERS_PER_SLOT * 4);
            const n = twFillSleepers(terrain, ground, matrices, data);
            const rows = StructuresRenderer.rows(matrices, data, n);
            if (n > 0) {
                commandList.writeBufferAt(this.instanceBuffer, slot * TW_SLEEPERS_PER_SLOT * 64, Ref(rows[0]), n * 64);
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
                this.app.releaseResources([this.chunks[k].vertexBuffer, this.chunks[k].indexBuffer]);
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
     * and removeSegment, at the streamer's range): at most one build step a frame, nearest first (a bridge
     * whole, a tunnel a stage at a time); all when `all`.
     */
    private streamSegments(commandList: CommandList, camZ: number, all: boolean): void {
        const world = this.world.value;
        world.layout.ensure(camZ + ST_SEG_AHEAD + 900.0);
        const wanted = world.layout.inRange(camZ - ST_SEG_BEHIND, camZ + ST_SEG_AHEAD);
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
                const b = this.bridges[k];
                for (let p = 0; p < b.counts.length; p++) {
                    this.app.releaseResources([b.vertexBuffers[p], b.indexBuffers[p]]);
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
                const t = this.tunnels[k];
                for (let p = 0; p < t.counts.length; p++) {
                    this.app.releaseResources([t.vertexBuffers[p], t.indexBuffers[p]]);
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
                const t = this.towns[k];
                for (let p = 0; p < t.counts.length; p++) {
                    this.app.releaseResources([t.vertexBuffers[p], t.indexBuffers[p]]);
                }
                this.townSlotFree.push(t.slot);
            }
        }
        while (this.towns.length > kept) {
            this.towns.pop();
        }
        let built = 0;
        for (;;) {
            let best = -1;
            let bestDistance = 1e30;
            for (const i of wanted) {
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
                const distance = Math.abs(seg.zc - camZ);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    best = i;
                }
            }
            if (best < 0 || (!all && built >= 1)) {
                return;
            }
            if (world.layout.segments[best].type == SEG_TUNNEL) {
                this.buildTunnelStage(commandList, best);
            } else if (world.layout.segments[best].type == SEG_TOWN) {
                this.addTown(commandList, best);
            } else {
                this.addBridge(commandList, best);
            }
            built++;
        }
    }

    /** The next stage of a tunnel: the way out's portal, the bore, then the entrance's portal. */
    private buildTunnelStage(commandList: CommandList, segIndex: int): void {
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
                this.addTunnelPiece(k, commandList, lining.pieces[p], TK_LINING, 0.0, 0.0);
            }
            this.addTunnelPiece(k, commandList, lining.end, TK_END, 0.0, 0.0);
        } else {
            const zp = stage == 0 ? b : a;
            const out = stage == 0 ? 1.0 : -1.0;
            const portal = buildPortal(this.world, segIndex, zp, out, zRef);
            this.addTunnelPiece(k, commandList, portal.masonry, TK_MASONRY, zp, out);
            this.addTunnelPiece(k, commandList, portal.ivy, TK_IVY, zp, out);
            this.addTunnelPiece(k, commandList, portal.turf, TK_TURF, zp, out);
            this.addTunnelPiece(k, commandList, portal.scrub, TK_SCRUB, zp, out);
            for (let p = 0; p < portal.banks.length; p++) {
                this.addTunnelPiece(k, commandList, portal.banks[p], TK_BANK, zp, out);
            }
        }
        this.tunnels[k].stage = stage + 1;
    }

    /** One of a tunnel's meshes (none if empty): positions, normals, uvs and the writer's values per vertex. */
    private addTunnelPiece(k: int, commandList: CommandList, w: SkWriter, kind: int, faceZ: number, faceOut: number): void {
        if (w.idx.length == 0) {
            return;
        }
        const stride = w.stride;
        const vertices: f32[] = [];
        for (let v = 0; v < w.count; v++) {
            for (let q = 0; q < 3; q++) vertices.push(w.p[v * 3 + q]);
            for (let q = 0; q < 3; q++) vertices.push(w.n[v * 3 + q]);
            for (let q = 0; q < 2; q++) vertices.push(w.u[v * 2 + q]);
            for (let q = 0; q < stride; q++) vertices.push(w.x[v * stride + q]);
        }
        const vb = this.app.createStaticVertexBuffer(commandList, Ref(vertices[0]), vertices.length * 4, "Tunnel");
        const ib = this.app.createStaticIndexBuffer(commandList, Ref(w.idx[0]), w.idx.length * 4, "TunnelIndices");
        const t = this.tunnels[k];
        t.vertexBuffers.push(vb);
        t.indexBuffers.push(ib);
        t.counts.push(w.idx.length);
        t.kinds.push(kind);
        t.faceZ.push(faceZ);
        t.faceOut.push(faceOut);
    }

    private addBridge(commandList: CommandList, segIndex: int): void {
        const build = buildBridge(this.world, segIndex);
        const bridge = new StBridge();
        bridge.segIndex = segIndex;
        bridge.zRef = build.zRef;
        const span = this.world.value.terrain.bridgeSpan(this.world.value.terrain.layout.segments[segIndex]);
        bridge.a = span.spanA;
        bridge.b = span.spanB;
        for (let k = 0; k < build.pieces.length; k++) {
            const w = build.pieces[k];
            const vertices: f32[] = [];
            for (let v = 0; v < w.count; v++) {
                for (let q = 0; q < 3; q++) vertices.push(w.p[v * 3 + q]);
                for (let q = 0; q < 3; q++) vertices.push(w.n[v * 3 + q]);
                for (let q = 0; q < 2; q++) vertices.push(w.u[v * 2 + q]);
                for (let q = 0; q < 7; q++) vertices.push(w.x[v * 7 + q]);
            }
            bridge.vertexBuffers.push(this.app.createStaticVertexBuffer(commandList, Ref(vertices[0]), vertices.length * 4, "Bridge"));
            bridge.indexBuffers.push(this.app.createStaticIndexBuffer(commandList, Ref(w.idx[0]), w.idx.length * 4, "BridgeIndices"));
            bridge.counts.push(w.idx.length);
            bridge.built.push(build.built[k]);
        }
        this.bridges.push(bridge);
    }

    /** A town (built whole): its pieces, its name on its sign slot, and its houses into its slot's runs. */
    private addTown(commandList: CommandList, segIndex: int): void {
        const build = buildTown(this.world, segIndex);
        const town = new StTown();
        town.segIndex = segIndex;
        town.zRef = build.zRef;
        town.slot = this.townSlotFree.pop();
        town.focusX = build.focusX;
        town.focusZ = build.focusZ;
        this.addTownPiece(commandList, town, build.stationPlatform, TP_BUILT);
        this.addTownPiece(commandList, town, build.stationFurniture, TP_FINE);
        this.addTownPiece(commandList, town, build.signs, TP_SIGN);
        this.addTownPiece(commandList, town, build.stationHouse, TP_BUILT);
        this.addTownPiece(commandList, town, build.stationYard, TP_BUILT);
        this.addTownPiece(commandList, town, build.church, TP_BUILT);
        this.addTownPiece(commandList, town, build.churchyard, TP_FINE);
        this.addTownPiece(commandList, town, build.gardens, TP_FINE);
        this.addTownPiece(commandList, town, build.streetLamps, TP_FINE);
        this.addTownPiece(commandList, town, build.pools, TP_POOL);
        const board: f32[] = [];
        for (let k = 0; k < SG_FLOATS; k++) {
            board.push(0.0);
        }
        sgLayout(build.name, board, 0);
        commandList.writeBufferAt(this.signBuffer, town.slot * SG_FLOATS * 4, Ref(board[0]), SG_FLOATS * 4);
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
                commandList.writeBufferAt(this.instanceBuffer, base * 64, Ref(rows[0]), n * 64);
            }
            town.houseCounts.push(n);
        }
        this.towns.push(town);
    }

    /** One of a town's meshes (none if empty): positions, normals, uvs and the writer's values per vertex. */
    private addTownPiece(commandList: CommandList, town: StTown, w: SkWriter, kind: int): void {
        if (w.idx.length == 0) {
            return;
        }
        const stride = w.stride;
        const vertices: f32[] = [];
        for (let v = 0; v < w.count; v++) {
            for (let q = 0; q < 3; q++) vertices.push(w.p[v * 3 + q]);
            for (let q = 0; q < 3; q++) vertices.push(w.n[v * 3 + q]);
            for (let q = 0; q < 2; q++) vertices.push(w.u[v * 2 + q]);
            for (let q = 0; q < stride; q++) vertices.push(w.x[v * stride + q]);
        }
        town.vertexBuffers.push(this.app.createStaticVertexBuffer(commandList, Ref(vertices[0]), vertices.length * 4, "Town"));
        town.indexBuffers.push(this.app.createStaticIndexBuffer(commandList, Ref(w.idx[0]), w.idx.length * 4, "TownIndices"));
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
     * The frame's work: the tunnel state, the stone window and the re-packing of the lineside pools.
     * Camera in true world coordinates; forward: the sign of its view along +z; all: do everything now
     * (the first frame, a cut, a test).
     */
    update(commandList: CommandList, originZ: number, camX: number, camY: number, camZ: number, forwardZ: number,
        interior: boolean, all: boolean) {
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
        commandList.writeBuffer(this.globalsBuffer, Ref(gl[0]), 48);
        this.streamSegments(commandList, camZ, all);
        this.updateStones(commandList, camX, camY, camZ, forwardZ, interior, all);
        // re-pack when the camera has moved on, or the chunks changed
        if (this.dirty || all || hypot2(camX - this.packX, camZ - this.packZ) > 28.0) {
            this.dirty = false;
            this.packX = camX;
            this.packZ = camZ;
            this.anchorZ = Math.floor(camZ / 512.0 + 0.5) * 512.0;
            for (const r of this.rings) {
                this.packRing(commandList, r);
            }
            this.packWires(commandList);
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
    private updateStones(commandList: CommandList, camX: number, camY: number, camZ: number, forwardZ: number,
        interior: boolean, all: boolean): void {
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
            commandList.writeBufferAt(this.instanceBuffer, (this.stoneBase + slot * TW_PER_CELL) * 64, Ref(rows[0]), TW_PER_CELL * 64);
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
    private packRing(commandList: CommandList, r: StRing): void {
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
            const d0 = it.d0, d1 = it.d1, d2 = it.d2, d3 = it.d3;
            const rows = toNear ? nearRows : farRows;
            for (let row = 0; row < 3; row++) {
                for (let col = 0; col < 4; col++) {
                    rows.push(m[col * 4 + row]);
                }
            }
            rows.push(<f32>d0);
            rows.push(<f32>d1);
            rows.push(<f32>d2);
            rows.push(<f32>d3);
            if (toNear) {
                nearCount++;
            } else {
                farCount++;
            }
        }
        if (nearCount > 0) {
            commandList.writeBufferAt(this.instanceBuffer, r.nearBase * 64, Ref(nearRows[0]), nearCount * 64);
        }
        if (farCount > 0) {
            commandList.writeBufferAt(this.instanceBuffer, r.farBase * 64, Ref(farRows[0]), farCount * 64);
        }
        r.nearCount = nearCount;
        r.farCount = farCount;
    }

    /** lineside.js's packWires: the spans within 420 m, nearest first. */
    private packWires(commandList: CommandList): void {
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
            commandList.writeBufferAt(this.wireBuffer, 0, Ref(out[0]), n * 32);
        }
        this.wireCount = n;
    }

    // ---------------------------------------------------------------- drawing

    private drawPrefab(frame: Frame, framebuffer: FramebufferHandle, pipeline: GraphicsPipelineHandle, prefab: int, base: int,
        count: int, zOffset: number, material: number, caster = false): void {
        if (count <= 0) {
            return;
        }
        const pc = this.pushConstants;
        frame.beginDrawToFramebuffer(pipeline, framebuffer);
        frame.drawAddBindingSet(this.drawSet);
        if (!caster) {
            frame.drawAddBindingSet(this.shadowSet);
        }
        frame.drawAddVertexBuffer(this.prefabVB[prefab], 0, 0);
        frame.drawSetIndexBuffer(this.prefabIB[prefab]);
        pc[0] = <f32>base;
        pc[1] = <f32>zOffset;
        pc[2] = <f32>material;
        pc[3] = 0.0;
        frame.drawIndexedInstancedWithPushConstants(this.prefabCount[prefab], count, Ref(pc[0]), 16);
    }

    /** The track, the sleepers, the stones and the lineside items (opaque). mirror: into the water's mirror image. */
    draw(frame: Frame, framebuffer: FramebufferHandle, mirror: boolean, originZ: number) {
        const builtPipeline = mirror ? this.builtMirrorPipeline : this.builtPipeline;
        const trackPipeline = mirror ? this.trackMirrorPipeline : this.trackPipeline;
        const twoPipeline = this.twoPipeline;
        if (!builtPipeline || !trackPipeline || !twoPipeline) {
            return;
        }
        const track = this.world.value.track;
        const pc = this.pushConstants;
        for (const chunk of this.chunks) {
            const dz = Math.max(Math.max(chunk.z0 - this.cameraZ, this.cameraZ - chunk.z0 - CHUNK_LEN), 0.0);
            const dx = Math.abs(this.cameraX - track.X(chunk.z0 + 100.0));
            const dist = hypot2(dz, Math.max(0.0, dx - 12.0));
            if (dist >= 2300.0) {
                continue;
            }
            frame.beginDrawToFramebuffer(trackPipeline, framebuffer);
            frame.drawAddBindingSet(this.drawSet);
            frame.drawAddBindingSet(this.shadowSet);
            frame.drawAddVertexBuffer(chunk.vertexBuffer, 0, 0);
            frame.drawSetIndexBuffer(chunk.indexBuffer);
            pc[0] = 0.0;
            pc[1] = <f32>(chunk.z0 - originZ);
            pc[2] = 0.0;
            pc[3] = 0.0;
            frame.drawIndexedWithPushConstants(chunk.indexCount, Ref(pc[0]), 16);
            if (chunk.slot >= 0 && dist < 400.0) {
                const base = chunk.slot * TW_SLEEPERS_PER_SLOT;
                this.drawPrefab(frame, framebuffer, builtPipeline, PF_SLEEPER, base, chunk.sleepers, chunk.z0 - originZ, MAT_BUILT);
                if (dist < 95.0) {
                    this.drawPrefab(frame, framebuffer, builtPipeline, PF_FITTINGS, base, chunk.sleepers, chunk.z0 - originZ, MAT_BUILT);
                }
            }
        }
        // the viaducts and bridges
        const masonryPipeline = mirror ? this.masonryMirrorPipeline : this.masonryPipeline;
        const mergedPipeline = mirror ? this.mergedMirrorPipeline : this.mergedPipeline;
        if (masonryPipeline && mergedPipeline) {
            for (const b of this.bridges) {
                for (let k = 0; k < b.counts.length; k++) {
                    frame.beginDrawToFramebuffer(b.built[k] ? mergedPipeline : masonryPipeline, framebuffer);
                    frame.drawAddBindingSet(this.drawSet);
                    frame.drawAddBindingSet(this.shadowSet);
                    frame.drawAddVertexBuffer(b.vertexBuffers[k], 0, 0);
                    frame.drawSetIndexBuffer(b.indexBuffers[k]);
                    pc[0] = 0.0;
                    pc[1] = <f32>(b.zRef - originZ);
                    pc[2] = <f32>MAT_BUILT;
                    pc[3] = 1.0;
                    frame.drawIndexedWithPushConstants(b.counts[k], Ref(pc[0]), 16);
                }
            }
        }
        if (mergedPipeline) {
            this.drawTowns(frame, framebuffer, builtPipeline, mergedPipeline, originZ);
        }
        if (!mirror) {
            this.drawTunnels(frame, framebuffer, originZ);
        }
        if (this.stonesVisible && this.stoneAnchored) {
            this.drawPrefab(frame, framebuffer, builtPipeline, PF_STONE, this.stoneBase, TW_CELLS * TW_PER_CELL,
                this.stoneAnchor - originZ, MAT_BUILT);
        }
        for (const r of this.rings) {
            const pipeline = r.material == MAT_STRAW ? twoPipeline : builtPipeline;
            this.drawPrefab(frame, framebuffer, pipeline, r.nearPrefab, r.nearBase, r.nearCount, this.anchorZ - originZ, r.material);
            this.drawPrefab(frame, framebuffer, pipeline, r.farPrefab, r.farBase, r.farCount, this.anchorZ - originZ, r.material);
        }
    }

    /**
     * What of the structures casts into a sun cascade (depth only), by the original's rules: the track within
     * 170 m and its sleepers within 60 m (trackway.js), the bridges within 750 m (index.js's cullBridge), a
     * town within 420 m of its station (town.js), a bore's lining within 260 m and its portals' masonry and
     * ivy (index.js, tunnel.js), and the near ring of each lineside pool (lineside.js; the ballast toe and
     * grit have none).
     */
    drawShadows(frame: Frame, framebuffer: FramebufferHandle, originZ: number) {
        const built = this.builtShadowPipeline;
        const two = this.twoShadowPipeline;
        const trackShadow = this.trackShadowPipeline;
        const merged = this.mergedShadowPipeline;
        const lining = this.liningShadowPipeline;
        const ivy = this.ivyShadowPipeline;
        if (!built || !two || !trackShadow || !merged || !lining || !ivy) {
            return;
        }
        const track = this.world.value.track;
        const camZ = this.cameraZ;
        for (const chunk of this.chunks) {
            const dz = Math.max(Math.max(chunk.z0 - camZ, camZ - chunk.z0 - CHUNK_LEN), 0.0);
            const dx = Math.abs(this.cameraX - track.X(chunk.z0 + 100.0));
            const dist = hypot2(dz, Math.max(0.0, dx - 12.0));
            if (dist >= 170.0) {
                continue;
            }
            this.drawPiece(frame, framebuffer, trackShadow, chunk.vertexBuffer, chunk.indexBuffer, chunk.indexCount,
                chunk.z0 - originZ, 0.0, 0.0);
            if (chunk.slot >= 0 && dist < 60.0) {
                this.drawPrefab(frame, framebuffer, built, PF_SLEEPER, chunk.slot * TW_SLEEPERS_PER_SLOT, chunk.sleepers,
                    chunk.z0 - originZ, MAT_BUILT, true);
            }
        }
        for (const b of this.bridges) {
            if (Math.max(Math.max(b.a - camZ, camZ - b.b), 0.0) >= 750.0) {
                continue;
            }
            for (let k = 0; k < b.counts.length; k++) {
                this.drawPiece(frame, framebuffer, merged, b.vertexBuffers[k], b.indexBuffers[k], b.counts[k], b.zRef - originZ,
                    MAT_BUILT, 1.0);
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
                this.drawPiece(frame, framebuffer, merged, t.vertexBuffers[p], t.indexBuffers[p], t.counts[p], t.zRef - originZ,
                    MAT_BUILT, 1.0);
            }
            for (let v = 0; v < HS_HOUSE_COUNT; v++) {
                const base = this.townBase + (t.slot * HS_HOUSE_COUNT + v) * ST_TOWN_HOUSES;
                this.drawPrefab(frame, framebuffer, built, PF_FARM0 + v, base, t.houseCounts[v], t.zRef - originZ, MAT_BUILT, true);
            }
        }
        for (const t of this.tunnels) {
            const gap = Math.max(Math.max(t.a - camZ, camZ - t.b), 0.0);
            for (let p = 0; p < t.counts.length; p++) {
                const kind = t.kinds[p];
                if (kind == TK_LINING && gap < 260.0) {
                    this.drawPiece(frame, framebuffer, lining, t.vertexBuffers[p], t.indexBuffers[p], t.counts[p],
                        t.zRef - originZ, MAT_BUILT, 0.0);
                } else if (kind == TK_MASONRY) {
                    this.drawPiece(frame, framebuffer, merged, t.vertexBuffers[p], t.indexBuffers[p], t.counts[p],
                        t.zRef - originZ, MAT_BUILT, 0.0);
                } else if (kind == TK_IVY) {
                    this.drawPiece(frame, framebuffer, ivy, t.vertexBuffers[p], t.indexBuffers[p], t.counts[p],
                        t.zRef - originZ, MAT_BUILT, 0.0);
                }
            }
        }
        for (const r of this.rings) {
            this.drawPrefab(frame, framebuffer, r.material == MAT_STRAW ? two : built, r.nearPrefab, r.nearBase, r.nearCount,
                this.anchorZ - originZ, r.material, true);
        }
    }

    /** One indexed piece into a cascade (the draw set alone). */
    private drawPiece(frame: Frame, framebuffer: FramebufferHandle, pipeline: GraphicsPipelineHandle, vb: BufferHandle | null,
        ib: BufferHandle | null, count: int, zOffset: number, material: number, flag: number): void {
        const pc = this.pushConstants;
        frame.beginDrawToFramebuffer(pipeline, framebuffer);
        frame.drawAddBindingSet(this.drawSet);
        frame.drawAddVertexBuffer(vb, 0, 0);
        frame.drawSetIndexBuffer(ib);
        pc[0] = 0.0;
        pc[1] = <f32>zOffset;
        pc[2] = <f32>material;
        pc[3] = <f32>flag;
        frame.drawIndexedWithPushConstants(count, Ref(pc[0]), 16);
    }

    /**
     * The tunnels (index.js's visibility rules): the bore within 1500 m, its dark end only from beyond the way
     * out, a portal's planting only from its own side; the masonry and ivy always.
     */
    private drawTunnels(frame: Frame, framebuffer: FramebufferHandle, originZ: number): void {
        const lining = this.liningPipeline;
        const masonry = this.masonryPipeline;
        const ivy = this.ivyPipeline;
        const turf = this.turfPipeline;
        const straw = this.strawPipeline;
        if (!lining || !masonry || !ivy || !turf || !straw) {
            return;
        }
        const camZ = this.cameraZ;
        const pc = this.pushConstants;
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
                const pipeline = kind == TK_LINING || kind == TK_END ? lining : kind == TK_MASONRY ? masonry
                    : kind == TK_TURF ? turf : kind == TK_BANK ? straw : ivy;
                frame.beginDrawToFramebuffer(pipeline, framebuffer);
                frame.drawAddBindingSet(this.drawSet);
                frame.drawAddBindingSet(this.shadowSet);
                frame.drawAddVertexBuffer(t.vertexBuffers[p], 0, 0);
                frame.drawSetIndexBuffer(t.indexBuffers[p]);
                pc[0] = 0.0;
                pc[1] = <f32>(t.zRef - originZ);
                pc[2] = <f32>MAT_BUILT;
                pc[3] = 0.0;
                frame.drawIndexedWithPushConstants(t.counts[p], Ref(pc[0]), 16);
            }
        }
    }

    /** The towns (town.js's update): the small things only within 950 m of the station. */
    private drawTowns(frame: Frame, framebuffer: FramebufferHandle, builtPipeline: GraphicsPipelineHandle,
        mergedPipeline: GraphicsPipelineHandle, originZ: number): void {
        const sign = this.signPipeline;
        if (!sign) {
            return;
        }
        const pc = this.pushConstants;
        for (const t of this.towns) {
            const near = hypot2(this.cameraX - t.focusX, this.cameraZ - t.focusZ) < ST_TOWN_FINE;
            for (let p = 0; p < t.counts.length; p++) {
                const kind = t.kinds[p];
                if (kind == TP_POOL || (!near && (kind == TP_FINE || kind == TP_SIGN))) {
                    continue;
                }
                frame.beginDrawToFramebuffer(kind == TP_SIGN ? sign : mergedPipeline, framebuffer);
                frame.drawAddBindingSet(this.drawSet);
                frame.drawAddBindingSet(this.shadowSet);
                frame.drawAddVertexBuffer(t.vertexBuffers[p], 0, 0);
                frame.drawSetIndexBuffer(t.indexBuffers[p]);
                pc[0] = 0.0;
                pc[1] = <f32>(t.zRef - originZ);
                pc[2] = kind == TP_SIGN ? <f32>t.slot : <f32>MAT_BUILT;
                pc[3] = 1.0;
                frame.drawIndexedWithPushConstants(t.counts[p], Ref(pc[0]), 16);
            }
            for (let v = 0; v < HS_HOUSE_COUNT; v++) {
                const base = this.townBase + (t.slot * HS_HOUSE_COUNT + v) * ST_TOWN_HOUSES;
                this.drawPrefab(frame, framebuffer, builtPipeline, PF_FARM0 + v, base, t.houseCounts[v], t.zRef - originZ, MAT_BUILT);
            }
        }
    }

    /** The pools of lamp light the towns' lamps throw after dark (additive, after the sky). */
    drawGlow(frame: Frame, framebuffer: FramebufferHandle, originZ: number) {
        const pipeline = this.glowPipeline;
        if (!pipeline || this.lamps <= 0.0) {
            return;
        }
        const pc = this.pushConstants;
        for (const t of this.towns) {
            for (let p = 0; p < t.counts.length; p++) {
                if (t.kinds[p] != TP_POOL) {
                    continue;
                }
                frame.beginDrawToFramebuffer(pipeline, framebuffer);
                frame.drawAddBindingSet(this.drawSet);
                frame.drawAddBindingSet(this.shadowSet);
                frame.drawAddVertexBuffer(t.vertexBuffers[p], 0, 0);
                frame.drawSetIndexBuffer(t.indexBuffers[p]);
                pc[0] = 0.0;
                pc[1] = <f32>(t.zRef - originZ);
                pc[2] = 0.0;
                pc[3] = 0.0;
                frame.drawIndexedWithPushConstants(t.counts[p], Ref(pc[0]), 16);
            }
        }
    }

    /** The telegraph wires, blended after the sky. */
    drawWires(frame: Frame, framebuffer: FramebufferHandle, originZ: number) {
        const pipeline = this.wirePipeline;
        if (!pipeline || this.wireCount == 0) {
            return;
        }
        const pc = this.pushConstants;
        frame.beginDrawToFramebuffer(pipeline, framebuffer);
        frame.drawAddBindingSet(this.drawSet);
        frame.drawAddBindingSet(this.shadowSet);
        pc[0] = 0.0;
        pc[1] = <f32>(this.wireAnchor - originZ);
        pc[2] = 0.0;
        pc[3] = 0.0;
        frame.drawSetIndexBuffer(this.wireIB);
        frame.drawIndexedInstancedWithPushConstants(72, this.wireCount, Ref(pc[0]), 16);
    }
}
