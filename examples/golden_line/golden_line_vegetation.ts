// The Golden Line's trees on the GPU: a port of golden-line's src/vegetation/trees.js, impostor.js,
// palette.js and ground.js (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026
// Prasenjit (StarKnightt)). The trees themselves come from examples/golden_line/golden_line_trees.ts, their meshes
// from examples/golden_line/golden_line_treegen.ts and their textures from examples/golden_line/golden_line_textures.ts; the shaders
// are shaders/golden_line_trees.hlsl.
//
// Imported with `import { TreeRenderer } from "./golden_line_vegetation";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc, InputLayoutDesc } from "../../core/donut";
import { World, TerrainMesh, terrainColumns, deg, hypot2, SEG_VIADUCT, SEG_RIVER, SEG_TUNNEL, SUN_DIR_X, SUN_DIR_Z } from "./golden_line_world";
import { buildTrees, TREE_TYPES, TREE_STRIDE, TREE_BUSH } from "./golden_line_trees";
import { LsFarmSite, lsSiteFarm } from "./golden_line_lineside";
import { Geo, Prototype, buildPrototype, PROTO_COUNT } from "./golden_line_treegen";
import { MipLevel, CoverageCell, coverageChain, barkChain, foliageChain, BARK_SIZE, FOLIAGE_SIZE } from "./golden_line_textures";

// Instance colours (linear albedo) per prototype: eight leaf colours (A darker, B lighter and yellower,
// in three pairs blended by the tree's tint, then the autumn pair) and the bark's.
const VEG_PALETTES: number[] = [
    // spruceA
    0.011, 0.026, 0.017, 0.034, 0.061, 0.031, 0.016, 0.032, 0.015, 0.052, 0.076, 0.029, 0.025, 0.038, 0.012, 0.071, 0.085, 0.027, 0.044, 0.032, 0.012, 0.11, 0.076, 0.026,
    0.07, 0.052, 0.038,
    // spruceB
    0.013, 0.029, 0.021, 0.042, 0.069, 0.043, 0.019, 0.036, 0.018, 0.056, 0.084, 0.033, 0.028, 0.043, 0.012, 0.082, 0.096, 0.028, 0.05, 0.036, 0.012, 0.125, 0.085, 0.025,
    0.07, 0.052, 0.038,
    // pineA
    0.019, 0.038, 0.029, 0.056, 0.083, 0.046, 0.027, 0.047, 0.025, 0.081, 0.102, 0.041, 0.036, 0.052, 0.019, 0.11, 0.118, 0.037, 0.065, 0.052, 0.018, 0.15, 0.115, 0.036,
    0.3, 0.115, 0.034,
    // pineB
    0.021, 0.041, 0.027, 0.064, 0.091, 0.044, 0.03, 0.05, 0.022, 0.09, 0.11, 0.039, 0.042, 0.058, 0.018, 0.125, 0.128, 0.036, 0.07, 0.055, 0.018, 0.16, 0.12, 0.036,
    0.23, 0.1, 0.036,
    // oak
    0.028, 0.05, 0.008, 0.092, 0.128, 0.018, 0.052, 0.067, 0.008, 0.165, 0.172, 0.022, 0.09, 0.078, 0.009, 0.27, 0.2, 0.025, 0.14, 0.055, 0.007, 0.37, 0.16, 0.018,
    0.09, 0.07, 0.048,
    // beech
    0.02, 0.046, 0.01, 0.068, 0.116, 0.02, 0.044, 0.07, 0.01, 0.135, 0.178, 0.025, 0.1, 0.092, 0.01, 0.29, 0.228, 0.025, 0.22, 0.115, 0.009, 0.52, 0.28, 0.02,
    0.1, 0.08, 0.058,
    // poplar
    0.033, 0.057, 0.012, 0.105, 0.14, 0.025, 0.062, 0.074, 0.01, 0.185, 0.185, 0.025, 0.115, 0.098, 0.012, 0.33, 0.245, 0.025, 0.26, 0.17, 0.009, 0.56, 0.38, 0.02,
    0.095, 0.075, 0.052,
    // birch
    0.07, 0.092, 0.012, 0.195, 0.215, 0.03, 0.145, 0.132, 0.012, 0.39, 0.315, 0.025, 0.25, 0.172, 0.009, 0.57, 0.4, 0.02, 0.31, 0.185, 0.006, 0.69, 0.45, 0.015,
    0.16, 0.145, 0.12,
    // bush
    0.022, 0.039, 0.008, 0.082, 0.11, 0.02, 0.046, 0.057, 0.008, 0.14, 0.145, 0.022, 0.082, 0.07, 0.01, 0.235, 0.172, 0.025, 0.095, 0.03, 0.007, 0.235, 0.083, 0.014,
    0.055, 0.04, 0.027,
    // bracken
    0.075, 0.048, 0.012, 0.2, 0.13, 0.025, 0.12, 0.05, 0.008, 0.31, 0.13, 0.018, 0.042, 0.056, 0.01, 0.125, 0.135, 0.022, 0.175, 0.075, 0.008, 0.42, 0.2, 0.02,
    0.06, 0.042, 0.027,
];
// The share of each prototype's crowns in autumn colours.
const VEG_AUTUMN: number[] = [0.02, 0.025, 0.03, 0.03, 0.09, 0.07, 0.13, 0.45, 0.08, 0.3];
// Per tree species (spruce, Scots pine, oak / beech, poplar / birch, bush / bracken): its first
// prototype, and the share that takes the second.
const VEG_SPECIES_FIRST: int[] = [0, 2, 4, 6, 8];
const VEG_SPECIES_SHARE: number[] = [0.5, 0.3, 0.45, 0.42, 0.22];

const VEG_SLOTS: int = 48;
const VEG_SLOT_CAP: int = 6144;
const VEG_LATERAL_BIAS = 2600.0;

// The impostor atlas: eight headings per prototype, each a 128 x 192 cell, shot at twice that.
const VEG_VIEWS: int = 8;
const VEG_CELL_W: int = 128;
const VEG_CELL_H: int = 192;
const VEG_SS: int = 2;
const VEG_ELEVATION = deg(9.0);

// Culling buckets (as in the shader): near[10], mid band 0 [10], mid band 1 [10], far bands 0..2, the
// casters of cascades 0..3 [10 each].
const VEG_BUCKETS: int = 7 * PROTO_COUNT + 3;
const VEG_B_NEAR: int = 0;
const VEG_B_MID: int = PROTO_COUNT;
const VEG_B_FAR: int = 3 * PROTO_COUNT;
const VEG_B_SHADOW: int = 3 * PROTO_COUNT + 3;
// Draws: per prototype near wood, near leaves, mid band 0, mid band 1; then the far bands; then per
// cascade, per prototype, its casters.
const VEG_DRAWS: int = 8 * PROTO_COUNT + 3;
const VEG_D_SHADOW: int = 4 * PROTO_COUNT + 3;
// The view-depth slices the four cascades cover, widened by their cross-fade margins (trees.js's SLICES).
// (the scene globals' camera axes and key light, golden_line.ts's G_CAMERA_RIGHT, _UP, _FORWARD, G_LIGHT_DIR)
const G_RIGHT: int = 20;
const G_UP: int = 24;
const G_FORWARD: int = 28;
const G_LIGHT: int = 36;
const VEG_SLICES: number[] = [0.0, 19.0, 15.0, 68.0, 56.0, 218.0, 180.0, 660.0];

// Vertex: position, normal (3 floats each), uv (2), data (4), colour (3).
const VEG_VERTEX_FLOATS: int = 15;

// struct TreeGlobals: six planes, the camera and level-of-detail scale, the wind, the cascades' slices, the sun.
// The viewpoints trees are kept out of (trees.js's CLEARANCE): none, the viaduct, beside the rails, the drone.
export const VEG_CLEAR_NONE: int = 0;
export const VEG_CLEAR_BRIDGE: int = 1;
export const VEG_CLEAR_TRACKSIDE: int = 2;
export const VEG_CLEAR_DRONE: int = 3;
const VEG_GLOBAL_FLOATS: int = 60;          // TreeGlobals (shaders/golden_line_trees.hlsl)

const MODE_BARK: int = 0;
const MODE_NEAR: int = 1;
const MODE_MID: int = 2;

function bucketCap(b: int): int {
    if (b >= VEG_B_SHADOW) {
        const c = Math.floor((b - VEG_B_SHADOW) / PROTO_COUNT);
        return c == 0 ? 220 : c == 1 ? 520 : c == 2 ? 1200 : 3600;
    }
    if (b < VEG_B_MID) {
        return 420;
    }
    if (b < 2 * PROTO_COUNT) {
        return 900;
    }
    if (b < VEG_B_FAR) {
        return 1400;
    }
    return b == VEG_B_FAR ? 14000 : b == VEG_B_FAR + 1 ? 22000 : 30000;
}

// Reads heights back from a chunk's terrain mesh, so trees stand on exactly what is drawn (ground.js).
// The mesh is given again to each read: this keeps only its rows' z and the columns.
@final
export class TerrainHeights {
    private columns: number[];
    private rowZ: number[] = [];
    private nc: int;
    private nr: int;

    constructor(mesh: TerrainMesh) {
        this.columns = terrainColumns();
        this.nc = this.columns.length;
        this.nr = mesh.vertexCount / this.nc;
        for (let j = 0; j < this.nr; j++) {
            this.rowZ.push(mesh.position[j * this.nc * 3 + 2]);
        }
    }

    private static last(list: number[], v: number, n: int): int {
        let lo = 0;
        let hi = n - 1;
        while (hi - lo > 1) {
            const m = (lo + hi) >> 1;
            if (list[m] <= v) {
                lo = m;
            } else {
                hi = m;
            }
        }
        return lo;
    }

    private at(mesh: TerrainMesh, r: int, c: int): number {
        return mesh.position[(r * this.nc + c) * 3 + 1];
    }

    // Height at lateral offset d from the line and chunk-local z, on the mesh this was made from.
    height(mesh: TerrainMesh, d: number, zl: number): number {
        const i = TerrainHeights.last(this.columns, d, this.nc);
        const j = TerrainHeights.last(this.rowZ, zl, this.nr);
        const cw = this.columns[i + 1] - this.columns[i];
        const rh = this.rowZ[j + 1] - this.rowZ[j];
        const u = Math.max(0.0, Math.min(1.0, (d - this.columns[i]) / (cw != 0.0 ? cw : 1.0)));
        const v = Math.max(0.0, Math.min(1.0, (zl - this.rowZ[j]) / (rh != 0.0 ? rh : 1.0)));
        if (u + v <= 1.0) {
            const a = this.at(mesh, j, i);
            return a + (this.at(mesh, j, i + 1) - a) * u + (this.at(mesh, j + 1, i) - a) * v;
        }
        const q = this.at(mesh, j + 1, i + 1);
        return q + (this.at(mesh, j + 1, i) - q) * (1.0 - u) + (this.at(mesh, j, i + 1) - q) * (1.0 - v);
    }

    // The baked skyline tangent at lateral offset d and chunk-local z (chunk.js's horizonAt), on the mesh this
    // was made from.
    horizon(mesh: TerrainMesh, d: number, zl: number): number {
        const i = TerrainHeights.last(this.columns, d, this.nc);
        const j = TerrainHeights.last(this.rowZ, zl, this.nr);
        const cw = this.columns[i + 1] - this.columns[i];
        const rh = this.rowZ[j + 1] - this.rowZ[j];
        const u = Math.max(0.0, Math.min(1.0, (d - this.columns[i]) / (cw != 0.0 ? cw : 1.0)));
        const v = Math.max(0.0, Math.min(1.0, (zl - this.rowZ[j]) / (rh != 0.0 ? rh : 1.0)));
        const e = mesh.extra;
        const nc = this.nc;
        const h00: number = e[(j * nc + i) * 4 + 3];
        const h01: number = e[(j * nc + i + 1) * 4 + 3];
        const h10: number = e[((j + 1) * nc + i) * 4 + 3];
        const h11: number = e[((j + 1) * nc + i + 1) * 4 + 3];
        const a = h00 + (h01 - h00) * u;
        const b = h10 + (h11 - h10) * u;
        return a + (b - a) * v;
    }
}

// The view frustum's six planes from worldToClip (by rows, reversed depth: 0 <= z <= w), normalised,
// into out[0 .. 23]: inside where dot(xyz, p) + w > 0.
export function frustumPlanes(worldToClip: f32[], out: f32[]) {
    const m: number[] = [];
    for (let i = 0; i < 16; i++) {
        m.push(worldToClip[i]);
    }
    for (let k = 0; k < 6; k++) {
        let px = 0.0;
        let py = 0.0;
        let pz = 0.0;
        let pw = 0.0;
        const row = k < 2 ? 0 : k < 4 ? 1 : 2;
        const sign = (k & 1) == 0 ? 1.0 : -1.0;
        if (k == 4) {
            px = m[8];
            py = m[9];
            pz = m[10];
            pw = m[11];
        } else {
            const r = k == 5 ? 2 : row;
            const s2 = k == 5 ? -1.0 : sign;
            px = m[12] + s2 * m[r * 4];
            py = m[13] + s2 * m[r * 4 + 1];
            pz = m[14] + s2 * m[r * 4 + 2];
            pw = m[15] + s2 * m[r * 4 + 3];
        }
        const len = Math.sqrt(px * px + py * py + pz * pz);
        out[k * 4] = <f32>(px / len);
        out[k * 4 + 1] = <f32>(py / len);
        out[k * 4 + 2] = <f32>(pz / len);
        out[k * 4 + 3] = <f32>(pw / len);
    }
}

/**
 * terrainfix.js's clearSites: the trees standing where a tunnel's portal, a bridge's abutment or the chunk's
 * farm yard goes are removed (shrunk to nothing): the planter knows nothing of them.
 */
function vegClearSites(world: World, data: number[], z0: number, yard: LsFarmSite): void {
    const sites: number[] = [];   // zFrom, zTo, half width
    for (const i of world.layout.inRange(z0 - 600.0, z0 + 800.0)) {
        const seg = world.layout.segments[i];
        if (seg.type == SEG_TUNNEL) {
            const f = world.terrain.tunnelSpan(seg);
            const a = f.spanA, b = f.spanB;
            sites.push(a - 15.0);
            sites.push(a + 5.0);
            sites.push(12.6);
            sites.push(b - 5.0);
            sites.push(b + 15.0);
            sites.push(12.6);
        } else if (seg.type == SEG_VIADUCT || seg.type == SEG_RIVER) {
            const f = world.terrain.bridgeSpan(seg);
            const a = f.spanA, b = f.spanB;
            sites.push(a - 9.0);
            sites.push(a + 7.0);
            sites.push(11.5);
            sites.push(b - 7.0);
            sites.push(b + 9.0);
            sites.push(11.5);
        }
    }
    if (sites.length == 0 && !yard.ok) {
        return;
    }
    const track = world.track;
    for (let i = 0; i < data.length; i += TREE_STRIDE) {
        const x = data[i], z = data[i + 2] + z0;
        let out = false;
        for (let k = 0; k < sites.length; k += 3) {
            if (z > sites[k] && z < sites[k + 1] && Math.abs(x - track.X(z)) < sites[k + 2]) {
                out = true;
                break;
            }
        }
        if (!out && yard.ok) {
            const dx = x - yard.x, dz = z - yard.z;
            const along = dx * yard.rx + dz * yard.rz, ahead = dx * yard.fx + dz * yard.fz;
            out = along > -24.0 && along < 25.0 && ahead > -10.0 && ahead < 30.0;
        }
        if (out) {
            data[i + 3] = 0.001;
        }
    }
}

/**
 * structures/index.js's clearExitGlade: beyond every tunnel's way out the lineside timber is cut back, a
 * swathe along the low sun's path for it to strike the engine as it breaks out and a wide lane beside the
 * line on that side; on the far side only the bushes crowding the track. ranges: per cell and species,
 * the first tree and the count.
 */
function vegClearExitGlade(world: World, data: number[], ranges: int[], cells: int, z0: number): void {
    const exits: number[] = [];
    for (const i of world.layout.inRange(z0 - 900.0, z0 + 500.0)) {
        const seg = world.layout.segments[i];
        if (seg.type == SEG_TUNNEL) {
            exits.push(world.terrain.tunnelSpan(seg).spanB);
        }
    }
    if (exits.length == 0) {
        return;
    }
    const track = world.track;
    const along = SUN_DIR_Z / SUN_DIR_X;   // metres up the line per metre toward the sun's side
    for (let cell = 0; cell < cells; cell++) {
        for (let type = 0; type < TREE_TYPES; type++) {
            const start = ranges[cell * TREE_TYPES * 2 + type * 2];
            const count = ranges[cell * TREE_TYPES * 2 + type * 2 + 1];
            const low = type == TREE_BUSH;
            for (let i = start * TREE_STRIDE; i < (start + count) * TREE_STRIDE; i += TREE_STRIDE) {
                const z = data[i + 2] + z0;
                const d = data[i] - track.X(z);
                const ragged = (data[i + 6] - 0.5) * 9.0;   // an uneven edge, never a ruled one
                for (const exit of exits) {
                    const ahead = z - exit + ragged;
                    const side = d > 0.0 ? d < (low ? 16.0 : 31.0) + ragged : low && d > -14.0 - ragged;
                    const lane = side && ahead > 3.0 && ahead < 200.0;
                    const sunward = ahead - along * d;
                    const swathe = !low && d > 0.0 && d < 70.0 + ragged && sunward > 12.0 && sunward < 190.0;
                    if (lane || swathe) {
                        data[i + 3] = 0.001;
                        break;
                    }
                }
            }
        }
    }
}

function vegCopySite(dst: LsFarmSite, src: LsFarmSite): void {
    dst.ok = src.ok;
    dst.attempt = src.attempt;
    dst.x = src.x;
    dst.z = src.z;
    dst.base = src.base;
    dst.rx = src.rx;
    dst.rz = src.rz;
    dst.fx = src.fx;
    dst.fz = src.fz;
}

@final
class TreeSlot {
    constructor(public index: int, public z0: number, public slot: int, public count: int) {
    }
}

// Where each prototype's meshes sit in the shared buffers.
@final
class MeshRange {
    constructor(public firstIndex: int, public indexCount: int) {
    }
}

@final
export class TreeRenderer {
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
    // keepViewOpen's latch: where the rule was set up, and for which cut
    private latchCut: int = -1;
    private latchX = 0.0;
    private latchY = 0.0;
    private latchZ = 0.0;
    private latchSlope = 0.0;
    private latchOffset = 1.0;
    private latchHeight = 0.0;
    // the last chunk's farm, sited on its trees before any were cleared (for the lineside planner)
    private farm = new LsFarmSite();
    private protos: Prototype[] = [];
    private wood: MeshRange[] = [];
    private leaf: MeshRange[] = [];
    private mid: MeshRange[] = [];
    // per cascade, per prototype: its casters
    private casters: MeshRange[] = [];
    private quad: MeshRange;

    private treeVS: ShaderHandle;
    private leafPS: ShaderHandle;
    private barkPS: ShaderHandle;
    private impostorVS: ShaderHandle;
    private impostorPS: ShaderHandle;
    private shadowVS: ShaderHandle | null = null;
    private casterLayout: InputLayoutHandle | null = null;
    private outlineLayout: InputLayoutHandle | null = null;
    private farShadowVS: ShaderHandle | null = null;
    private inputLayout: InputLayoutHandle;
    private impostorLayout: InputLayoutHandle;
    private drawLayout: BindingLayoutHandle;
    private drawSet: BindingSet;
    private cullSet: BindingSet;
    private cullPipeline: ComputePipelineHandle;
    private finalizePipeline: ComputePipelineHandle;

    private vertexBuffer: BufferHandle;
    private indexBuffer: BufferHandle;
    private treeBuffer: BufferHandle;
    private slotBuffer: BufferHandle;
    private protoBuffer: BufferHandle;
    private visibleBuffer: BufferHandle;
    private counterBuffer: BufferHandle;
    private argsBuffer: BufferHandle;
    private globalsBuffer: BufferHandle;
    private foliage: TextureHandle;
    private bark: TextureHandle;
    private impostorAlbedo: TextureHandle;
    private impostorNormal: TextureHandle;

    private barkPipeline: GraphicsPipelineHandle | null = null;
    private leafPipeline: GraphicsPipelineHandle | null = null;
    private impostorPipeline: GraphicsPipelineHandle | null = null;
    private shadowPipeline: GraphicsPipelineHandle | null = null;
    private farShadowPipeline: GraphicsPipelineHandle | null = null;

    private slots: TreeSlot[] = [];
    private free: int[] = [];
    private bucketOffsets: int[] = [];
    private zeros: int[] = [];
    private slotInfo: f32[] = [];
    private globals: f32[] = [];
    private push: int[] = [0, 0, 0, 0];
    // The trees the culling sees (for the example's tests).
    treeCount: int = 0;

    constructor(app: App, world: Shared<World>) {
        this.app = app;
        this.world = world;
        for (let i = 0; i < VEG_SLOTS; i++) {
            this.free.push(VEG_SLOTS - 1 - i);
        }
        let total = 0;
        for (let b = 0; b < VEG_BUCKETS; b++) {
            this.bucketOffsets.push(total);
            total += bucketCap(b);
            this.zeros.push(0);
        }
        for (let i = 0; i < VEG_SLOTS * 4; i++) {
            this.slotInfo.push(<f32>0.0);
        }
        for (let i = 0; i < VEG_GLOBAL_FLOATS; i++) {
            this.globals.push(<f32>0.0);
        }
        this.globals[58] = <f32>1.0;            // clearB: no rule (0, 0, 1, 0)
        this.quad = new MeshRange(0, 0);
    }

    // The prototypes, textures and impostors, and everything the culling and drawing use. sceneGlobals
    // is golden_line.hlsl's Globals (b0); noise, slopes and sky harmonics its t0 .. t2.
    init(sceneGlobals: BufferHandle, noise: TextureHandle, slopes: TextureHandle, sh: BufferHandle): boolean {
        const app = this.app;
        const file = "golden_line_trees.hlsl";
        this.treeVS = app.createShader(file, "tree_vs", ShaderType.Vertex);
        this.leafPS = app.createShader(file, "leaf_ps", ShaderType.Pixel);
        this.barkPS = app.createShader(file, "bark_ps", ShaderType.Pixel);
        this.impostorVS = app.createShader(file, "impostor_vs", ShaderType.Vertex);
        this.shadowVS = app.createShader(file, "tree_shadow_vs", ShaderType.Vertex);
        this.farShadowVS = app.createShader(file, "tree_far_shadow_vs", ShaderType.Vertex);
        this.impostorPS = app.createShader(file, "impostor_ps", ShaderType.Pixel);
        const cullCS = app.createShaderWithDefine(file, "cull_cs", ShaderType.Compute, "TREES_CULL", "1");
        const finalizeCS = app.createShaderWithDefine(file, "finalize_cs", ShaderType.Compute, "TREES_CULL", "1");
        const captureLeafVS = app.createShader(file, "capture_leaf_vs", ShaderType.Vertex);
        const captureWoodVS = app.createShader(file, "capture_wood_vs", ShaderType.Vertex);
        const captureLeafPS = app.createShader(file, "capture_leaf_ps", ShaderType.Pixel);
        const captureWoodPS = app.createShader(file, "capture_wood_ps", ShaderType.Pixel);
        if (!this.treeVS || !this.leafPS || !this.barkPS || !this.impostorVS || !this.impostorPS || !cullCS || !finalizeCS
            || !captureLeafVS || !captureWoodVS || !captureLeafPS || !captureWoodPS) {
            return false;
        }

        const stride = VEG_VERTEX_FLOATS * 4;
        const layoutDesc = InputLayoutDesc.create();
        layoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
        layoutDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, stride);
        layoutDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, stride);
        layoutDesc.addVertexAttribute("DATA", Format.RGBA32_FLOAT, 32, 0, stride);
        layoutDesc.addVertexAttribute("COLOR", Format.RGB32_FLOAT, 48, 0, stride);
        this.inputLayout = app.createInputLayout(layoutDesc, this.treeVS);
        const impostorLayoutDesc = InputLayoutDesc.create();
        impostorLayoutDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, stride);
        this.impostorLayout = app.createInputLayout(impostorLayoutDesc, this.impostorVS);
        // the casters: the position and the flutter data; the outlines: the position alone
        const casterLayoutDesc = InputLayoutDesc.create();
        casterLayoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
        casterLayoutDesc.addVertexAttribute("DATA", Format.RGBA32_FLOAT, 32, 0, stride);
        this.casterLayout = app.createInputLayout(casterLayoutDesc, this.shadowVS);
        const outlineLayoutDesc = InputLayoutDesc.create();
        outlineLayoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
        this.outlineLayout = app.createInputLayout(outlineLayoutDesc, this.farShadowVS);

        // The prototypes' meshes, all in one vertex and one index buffer (indices absolute).
        const vertices: f32[] = [];
        const indices: int[] = [];
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.protos.push(buildPrototype(p));
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.wood.push(TreeRenderer.append(this.protos[p].wood, vertices, indices));
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.leaf.push(TreeRenderer.append(this.protos[p].leaf, vertices, indices));
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.mid.push(TreeRenderer.append(this.protos[p].mid, vertices, indices));
        }
        // The shadow casters: per cascade, per prototype (the last a flat silhouette: position only).
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.casters.push(TreeRenderer.append(this.protos[p].caster, vertices, indices));
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.casters.push(TreeRenderer.append(this.protos[p].casterFar, vertices, indices));
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.casters.push(TreeRenderer.append(this.protos[p].casterCoarse, vertices, indices));
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            const sil = this.protos[p].silhouette;
            const first: int = vertices.length / VEG_VERTEX_FLOATS;
            const n: int = sil.pos.length / 3;
            for (let v = 0; v < n; v++) {
                for (let k = 0; k < VEG_VERTEX_FLOATS; k++) {
                    vertices.push(k < 3 ? <f32>sil.pos[v * 3 + k] : <f32>0.0);
                }
            }
            const start = indices.length;
            for (const i of sil.idx) {
                indices.push(first + i);
            }
            this.casters.push(new MeshRange(start, sil.idx.length));
        }
        // The impostor quad (three's PlaneGeometry(1, 1) raised to stand on y = 0): only its uv is read.
        const base: int = vertices.length / VEG_VERTEX_FLOATS;
        for (let k = 0; k < 4; k++) {
            const qx = (k & 1) != 0 ? 0.5 : -0.5;
            const qy = (k & 2) != 0 ? 0.0 : 1.0;
            const floats: number[] = [qx, qy, 0.0, 0.0, 0.0, 1.0, qx + 0.5, qy, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
            for (let i = 0; i < VEG_VERTEX_FLOATS; i++) {
                vertices.push(<f32>floats[i]);
            }
        }
        this.quad = new MeshRange(indices.length, 6);
        const quadIndices: int[] = [0, 2, 1, 2, 3, 1];
        for (let i = 0; i < 6; i++) {
            indices.push(base + quadIndices[i]);
        }

        // Per prototype: dims, impostor frame; then the palettes.
        const protoInfo: f32[] = [];
        for (let p = 0; p < PROTO_COUNT; p++) {
            const proto = this.protos[p];
            TreeRenderer.push4(protoInfo, proto.height, proto.radius, 0.0, VEG_AUTUMN[p]);
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            const proto = this.protos[p];
            const halfW = proto.radius * 1.03;
            const halfH = proto.height * 0.5 * Math.cos(VEG_ELEVATION) + proto.radius * Math.sin(VEG_ELEVATION) * 0.8 + 0.15;
            TreeRenderer.push4(protoInfo, halfW, halfH, proto.height * 0.5, 0.0);
        }
        for (let i = 0; i < PROTO_COUNT * 9; i++) {
            TreeRenderer.push4(protoInfo, VEG_PALETTES[i * 3], VEG_PALETTES[i * 3 + 1], VEG_PALETTES[i * 3 + 2], 0.0);
        }

        // The draws' fixed arguments; the culling writes their instance counts.
        const args: int[] = [];
        for (let d = 0; d < VEG_DRAWS; d++) {
            const range = this.drawRange(d);
            args.push(range.indexCount);
            args.push(0);
            args.push(range.firstIndex);
            args.push(0);
            args.push(0);
        }
        // The capture's parts: per prototype for the leaves, then the wood: first index, index count,
        // where it starts in the draw.
        const parts: int[] = [];
        let leafTotal = 0;
        for (let p = 0; p < PROTO_COUNT; p++) {
            TreeRenderer.pushPart(parts, this.leaf[p], leafTotal);
            leafTotal += this.leaf[p].indexCount;
        }
        let woodTotal = 0;
        for (let p = 0; p < PROTO_COUNT; p++) {
            TreeRenderer.pushPart(parts, this.wood[p], woodTotal);
            woodTotal += this.wood[p].indexCount;
        }

        const foliageLevels = foliageChain();
        const barkLevels = barkChain();

        const commandList = app.createCommandList();
        commandList.open();
        this.vertexBuffer = app.createStaticRawVertexBuffer(commandList, Ref(vertices[0]), vertices.length * 4, "TreeVertices");
        this.indexBuffer = app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, "TreeIndices");
        const rawIndices = app.createStaticShaderBuffer(commandList, Ref(indices[0]), indices.length * 4, 0, "TreeIndicesRaw");
        this.protoBuffer = app.createStaticShaderBuffer(commandList, Ref(protoInfo[0]), protoInfo.length * 4, 16, "TreeProtos");
        const partBuffer = app.createStaticShaderBuffer(commandList, Ref(parts[0]), parts.length * 4, 16, "TreeCaptureParts");
        this.foliage = TreeRenderer.upload(app, commandList, foliageLevels, "Foliage");
        this.bark = TreeRenderer.upload(app, commandList, barkLevels, "Bark");
        this.argsBuffer = app.createDrawIndexedIndirectBuffer(VEG_DRAWS, "TreeDraws");
        commandList.writeBuffer(this.argsBuffer, Ref(args[0]), args.length * 4);
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();

        const clamp = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Clamp, 0.0, 0.0, 1000.0, 4.0);
        const wrap = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Wrap, 0.0, 0.0, 1000.0, 4.0);

        // The impostor photographs.
        const captureLayoutDesc = BindingLayoutDesc.create();
        captureLayoutDesc.layoutTextureSRV(6);
        captureLayoutDesc.layoutTextureSRV(7);
        captureLayoutDesc.layoutStructuredBufferSRV(10);
        captureLayoutDesc.layoutRawBufferSRV(11);
        captureLayoutDesc.layoutRawBufferSRV(12);
        captureLayoutDesc.layoutStructuredBufferSRV(13);
        captureLayoutDesc.layoutSampler(0);
        captureLayoutDesc.layoutSampler(1);
        const captureLayout = app.createBindingLayout(captureLayoutDesc, ShaderType.All);
        const captureSetDesc = BindingSetDesc.create();
        captureSetDesc.bindTextureSRV(6, this.foliage);
        captureSetDesc.bindTextureSRV(7, this.bark);
        captureSetDesc.bindStructuredBufferSRV(10, this.protoBuffer);
        captureSetDesc.bindRawBufferSRV(11, this.vertexBuffer);
        captureSetDesc.bindRawBufferSRV(12, rawIndices);
        captureSetDesc.bindStructuredBufferSRV(13, partBuffer);
        captureSetDesc.bindSampler(0, wrap);
        captureSetDesc.bindSampler(1, clamp);
        const captureSet = app.createBindingSetForLayout(captureSetDesc, captureLayout);
        this.capture(commandList, captureLayout, captureSet, captureLeafVS, captureWoodVS, captureLeafPS, captureWoodPS,
            leafTotal, woodTotal);
        app.releaseResources([captureLeafVS, captureWoodVS, captureLeafPS, captureWoodPS, rawIndices, partBuffer]);
        app.releaseResource(commandList.handle);

        // Every tree, its slot's place, the lists the culling fills.
        this.treeBuffer = app.createStructuredBuffer(16, VEG_SLOTS * VEG_SLOT_CAP * 2, "Trees");
        this.slotBuffer = app.createStructuredBuffer(16, VEG_SLOTS, "TreeSlots");
        let visibleTotal = 0;
        for (let b = 0; b < VEG_BUCKETS; b++) {
            visibleTotal += bucketCap(b);
        }
        this.visibleBuffer = app.createRWStructuredBuffer(4, visibleTotal, "TreesVisible");
        this.counterBuffer = app.createRWStructuredBuffer(4, VEG_BUCKETS, "TreeCounters");
        this.globalsBuffer = app.createVolatileConstantBuffer(VEG_GLOBAL_FLOATS * 4, "TreeGlobals");

        const cullLayoutDesc = BindingLayoutDesc.create();
        cullLayoutDesc.layoutVolatileConstantBuffer(2);
        cullLayoutDesc.layoutStructuredBufferSRV(3);
        cullLayoutDesc.layoutStructuredBufferSRV(4);
        cullLayoutDesc.layoutStructuredBufferSRV(10);
        cullLayoutDesc.layoutStructuredBufferUAV(0);
        cullLayoutDesc.layoutStructuredBufferUAV(1);
        cullLayoutDesc.layoutRawBufferUAV(2);
        const cullLayout = app.createBindingLayout(cullLayoutDesc, ShaderType.Compute);
        const cullSetDesc = BindingSetDesc.create();
        cullSetDesc.bindEntireConstantBuffer(2, this.globalsBuffer);
        cullSetDesc.bindStructuredBufferSRV(3, this.treeBuffer);
        cullSetDesc.bindStructuredBufferSRV(4, this.slotBuffer);
        cullSetDesc.bindStructuredBufferSRV(10, this.protoBuffer);
        cullSetDesc.bindStructuredBufferUAV(0, this.visibleBuffer);
        cullSetDesc.bindStructuredBufferUAV(1, this.counterBuffer);
        cullSetDesc.bindRawBufferUAV(2, this.argsBuffer);
        this.cullSet = app.createBindingSetForLayout(cullSetDesc, cullLayout);
        this.cullPipeline = app.createComputePipelineWithLayout(cullCS, cullLayout);
        this.finalizePipeline = app.createComputePipelineWithLayout(finalizeCS, cullLayout);

        const drawLayoutDesc = BindingLayoutDesc.create();
        drawLayoutDesc.layoutVolatileConstantBuffer(0);
        drawLayoutDesc.layoutPushConstants(1, 16);
        drawLayoutDesc.layoutVolatileConstantBuffer(2);
        for (let t = 0; t < 2; t++) {
            drawLayoutDesc.layoutTextureSRV(t);
        }
        drawLayoutDesc.layoutStructuredBufferSRV(2);
        drawLayoutDesc.layoutStructuredBufferSRV(3);
        drawLayoutDesc.layoutStructuredBufferSRV(4);
        drawLayoutDesc.layoutStructuredBufferSRV(5);
        for (let t = 6; t < 10; t++) {
            drawLayoutDesc.layoutTextureSRV(t);
        }
        drawLayoutDesc.layoutStructuredBufferSRV(10);
        drawLayoutDesc.layoutSampler(0);
        drawLayoutDesc.layoutSampler(1);
        // (descriptor set 0: the sun's shadow layout beside it is set 1, and NVRHI wants them alike)
        drawLayoutDesc.setDescriptorSet(0);
        this.drawLayout = app.createBindingLayout(drawLayoutDesc, ShaderType.All);
        const drawSetDesc = BindingSetDesc.create();
        drawSetDesc.bindEntireConstantBuffer(0, sceneGlobals);
        drawSetDesc.bindPushConstants(1, 16);
        drawSetDesc.bindEntireConstantBuffer(2, this.globalsBuffer);
        drawSetDesc.bindTextureSRV(0, noise);
        drawSetDesc.bindTextureSRV(1, slopes);
        drawSetDesc.bindStructuredBufferSRV(2, sh);
        drawSetDesc.bindStructuredBufferSRV(3, this.treeBuffer);
        drawSetDesc.bindStructuredBufferSRV(4, this.slotBuffer);
        drawSetDesc.bindStructuredBufferSRV(5, this.visibleBuffer);
        drawSetDesc.bindTextureSRV(6, this.foliage);
        drawSetDesc.bindTextureSRV(7, this.bark);
        drawSetDesc.bindTextureSRV(8, this.impostorAlbedo);
        drawSetDesc.bindTextureSRV(9, this.impostorNormal);
        drawSetDesc.bindStructuredBufferSRV(10, this.protoBuffer);
        drawSetDesc.bindSampler(0, wrap);
        drawSetDesc.bindSampler(1, clamp);
        this.drawSet = app.createBindingSetForLayout(drawSetDesc, this.drawLayout);
        return true;
    }

    private drawRange(d: int): MeshRange {
        if (d >= VEG_D_SHADOW) {
            return this.casters[d - VEG_D_SHADOW];
        }
        if (d >= 4 * PROTO_COUNT) {
            return this.quad;
        }
        const p = d >> 2;
        const k = d & 3;
        return k == 0 ? this.wood[p] : k == 1 ? this.leaf[p] : this.mid[p];
    }

    private drawBucket(d: int): int {
        if (d >= VEG_D_SHADOW) {
            return VEG_B_SHADOW + d - VEG_D_SHADOW;
        }
        if (d >= 4 * PROTO_COUNT) {
            return VEG_B_FAR + d - 4 * PROTO_COUNT;
        }
        const p = d >> 2;
        const k = d & 3;
        return k < 2 ? VEG_B_NEAR + p : k == 2 ? VEG_B_MID + p : VEG_B_MID + PROTO_COUNT + p;
    }

    private static append(geo: Geo, vertices: f32[], indices: int[]): MeshRange {
        const base: int = vertices.length / VEG_VERTEX_FLOATS;
        for (let v = 0; v < geo.n; v++) {
            for (let k = 0; k < 3; k++) {
                vertices.push(<f32>geo.pos[v * 3 + k]);
            }
            for (let k = 0; k < 3; k++) {
                vertices.push(<f32>geo.nor[v * 3 + k]);
            }
            for (let k = 0; k < 2; k++) {
                vertices.push(<f32>geo.uv[v * 2 + k]);
            }
            for (let k = 0; k < 4; k++) {
                vertices.push(<f32>geo.data[v * 4 + k]);
            }
            for (let k = 0; k < 3; k++) {
                vertices.push(<f32>geo.col[v * 3 + k]);
            }
        }
        const first = indices.length;
        for (const i of geo.idx) {
            indices.push(base + i);
        }
        return new MeshRange(first, geo.idx.length);
    }

    private static push4(out: f32[], x: number, y: number, z: number, w: number) {
        out.push(<f32>x);
        out.push(<f32>y);
        out.push(<f32>z);
        out.push(<f32>w);
    }

    private static pushPart(out: int[], range: MeshRange, start: int) {
        out.push(range.firstIndex);
        out.push(range.indexCount);
        out.push(start);
        out.push(0);
    }

    private static upload(app: App, commandList: CommandList, levels: MipLevel[], name: string): TextureHandle {
        const texture = app.createTextureWithLevels(levels[0].width, levels[0].height, levels.length, Format.RGBA8_UNORM, name);
        for (let level = 0; level < levels.length; level++) {
            const lv = levels[level];
            commandList.writeTextureLevel(texture, level, Ref(lv.data[0]), lv.width * 4);
        }
        return texture;
    }

    // Photographs every near prototype from eight headings (impostor.js): albedo (leaf luminance / 2,
    // yellowness, bark flag) and tree-space normals, supersampled twice, box-filtered so alpha is
    // the true coverage, then given coverage-keeping levels.
    private capture(commandList: CommandList, layout: BindingLayoutHandle, set: BindingSet, leafVS: ShaderHandle,
        woodVS: ShaderHandle, leafPS: ShaderHandle, woodPS: ShaderHandle, leafTotal: int, woodTotal: int) {
        const app = this.app;
        const W: int = VEG_CELL_W * VEG_VIEWS * VEG_SS;
        const H: int = VEG_CELL_H * PROTO_COUNT * VEG_SS;
        const albedoTarget = app.createRenderTargetTexture(W, H, Format.RGBA8_UNORM, "ImpostorCaptureAlbedo");
        const normalTarget = app.createRenderTargetTexture(W, H, Format.RGBA8_UNORM, "ImpostorCaptureNormal");
        const depth = app.createDepthTexture(W, H, Format.D32, 0.0, "ImpostorCaptureDepth");
        const framebuffer = app.createFramebufferWithTwoTargets(albedoTarget, normalTarget, depth);
        const leafDesc = GraphicsPipelineDesc.create(leafVS, leafPS);
        leafDesc.addBindingLayout(layout);
        leafDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        leafDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        const leafPipeline = app.createGraphicsPipelineFromDesc(leafDesc, framebuffer);
        const woodDesc = GraphicsPipelineDesc.create(woodVS, woodPS);
        woodDesc.addBindingLayout(layout);
        woodDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        woodDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        const woodPipeline = app.createGraphicsPipelineFromDesc(woodDesc, framebuffer);

        commandList.open();
        commandList.clearTextureFloat(albedoTarget, 0.0, 0.0, 0.0, 0.0);
        commandList.clearTextureFloat(normalTarget, 0.0, 0.0, 0.0, 0.0);
        commandList.clearDepth(depth, 0.0);
        commandList.draw(leafPipeline, framebuffer, set, leafTotal * VEG_VIEWS);
        commandList.draw(woodPipeline, framebuffer, set, woodTotal * VEG_VIEWS);
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();

        let albedoBig: u8[] = [];
        let normalBig: u8[] = [];
        for (let i = 0; i < W * H * 4; i++) {
            albedoBig.push(0);
            normalBig.push(0);
        }
        app.readTextureLevel(albedoTarget, 0, Ref(albedoBig[0]), W * H * 4);
        app.readTextureLevel(normalTarget, 0, Ref(normalBig[0]), W * H * 4);
        app.releaseResources([leafPipeline, woodPipeline, framebuffer, albedoTarget, normalTarget, depth]);

        const w: int = W / VEG_SS;
        const h: int = H / VEG_SS;
        let albedo: u8[] = [];
        let normal: u8[] = [];
        for (let i = 0; i < w * h * 4; i++) {
            albedo.push(0);
            normal.push(0);
        }
        const sum: int[] = [0, 0, 0, 0, 0, 0];
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let n = 0;
                for (let k = 0; k < 6; k++) {
                    sum[k] = 0;
                }
                for (let k = 0; k < VEG_SS * VEG_SS; k++) {
                    const o = ((y * VEG_SS + (k >> 1)) * W + x * VEG_SS + (k & 1)) * 4;
                    if (albedoBig[o + 3] < 128) {
                        continue;
                    }
                    n++;
                    for (let c = 0; c < 3; c++) {
                        sum[c] += albedoBig[o + c];
                        sum[3 + c] += normalBig[o + c];
                    }
                }
                const o = (y * w + x) * 4;
                if (n > 0) {
                    for (let c = 0; c < 3; c++) {
                        albedo[o + c] = <u8>(<int>(sum[c] / n));
                        normal[o + c] = <u8>(<int>(sum[3 + c] / n));
                    }
                } else {
                    normal[o] = 128;
                    normal[o + 1] = 200;
                    normal[o + 2] = 128;
                }
                albedo[o + 3] = <u8>(<int>((n / (VEG_SS * VEG_SS)) * 255.0));
                normal[o + 3] = albedo[o + 3];
            }
        }
        const cells: CoverageCell[] = [];
        for (let row = 0; row < PROTO_COUNT; row++) {
            for (let view = 0; view < VEG_VIEWS; view++) {
                cells.push(new CoverageCell(view * VEG_CELL_W, row * VEG_CELL_H, VEG_CELL_W, VEG_CELL_H));
            }
        }
        const albedoLevels = coverageChain(albedo, w, h, cells, 6, 0.45);
        const normalLevels = coverageChain(normal, w, h, cells, 6, 0.45);
        commandList.open();
        this.impostorAlbedo = TreeRenderer.upload(app, commandList, albedoLevels, "ImpostorAlbedo");
        this.impostorNormal = TreeRenderer.upload(app, commandList, normalLevels, "ImpostorNormal");
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();
    }

    // The pipelines that draw into the scene's framebuffer (made again when it is).
    createPipelines(framebuffer: FramebufferHandle) {
        const app = this.app;
        const barkDesc = GraphicsPipelineDesc.create(this.treeVS, this.barkPS);
        barkDesc.setInputLayout(this.inputLayout);
        barkDesc.addBindingLayout(this.drawLayout);
        barkDesc.addBindingLayout(this.shadowLayout);
        barkDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        barkDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        this.barkPipeline = app.createGraphicsPipelineFromDesc(barkDesc, framebuffer);
        const leafDesc = GraphicsPipelineDesc.create(this.treeVS, this.leafPS);
        leafDesc.setInputLayout(this.inputLayout);
        leafDesc.addBindingLayout(this.drawLayout);
        leafDesc.addBindingLayout(this.shadowLayout);
        leafDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        leafDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        this.leafPipeline = app.createGraphicsPipelineFromDesc(leafDesc, framebuffer);
        const impostorDesc = GraphicsPipelineDesc.create(this.impostorVS, this.impostorPS);
        impostorDesc.setInputLayout(this.impostorLayout);
        impostorDesc.addBindingLayout(this.drawLayout);
        impostorDesc.addBindingLayout(this.shadowLayout);
        impostorDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        impostorDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        this.impostorPipeline = app.createGraphicsPipelineFromDesc(impostorDesc, framebuffer);
    }

    // The depth-only pipelines that draw the casters into the sun's cascades (double sided).
    createShadowPipelines(framebuffer: FramebufferHandle) {
        for (let k = 0; k < 2; k++) {
            const d = GraphicsPipelineDesc.create(k == 0 ? this.shadowVS : this.farShadowVS, null);
            d.setInputLayout(k == 0 ? this.casterLayout : this.outlineLayout);
            d.addBindingLayout(this.drawLayout);
            d.setDepthState(1, 1, ComparisonFunc.Less);
            d.setRasterState(CullMode.None, FillMode.Solid, 1);
            const pipeline = this.app.createGraphicsPipelineFromDesc(d, framebuffer);
            if (k == 0) {
                this.shadowPipeline = pipeline;
            } else {
                this.farShadowPipeline = pipeline;
            }
        }
    }

    // The trees that cast into cascade i (culled with the frame's view, cull's caster lists).
    drawShadows(frame: Frame, framebuffer: FramebufferHandle, i: int) {
        const pipeline = i == 3 ? this.farShadowPipeline : this.shadowPipeline;
        if (!pipeline) {
            return;
        }
        frame.beginDrawToFramebuffer(pipeline, framebuffer);
        frame.drawAddBindingSet(this.drawSet);
        frame.drawAddVertexBuffer(this.vertexBuffer, 0, 0);
        frame.drawSetIndexBuffer(this.indexBuffer);
        frame.drawSetIndirectBuffer(this.argsBuffer);
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.drawOne(frame, VEG_D_SHADOW + i * PROTO_COUNT + p, MODE_NEAR);
        }
    }

    releasePipelines() {
        this.app.releaseResources([this.shadowPipeline, this.farShadowPipeline]);
        this.shadowPipeline = null;
        this.farShadowPipeline = null;
        this.app.releaseResources([this.barkPipeline, this.leafPipeline, this.impostorPipeline]);
        this.barkPipeline = null;
        this.leafPipeline = null;
        this.impostorPipeline = null;
    }

    hasChunk(index: int): boolean {
        for (const s of this.slots) {
            if (s.index == index) {
                return true;
            }
        }
        return false;
    }

    // Plants chunk `index`'s trees (trees.js's addChunk) on its terrain mesh.
    /** The farm sited by the last addChunk (none if it planted nothing), for the lineside planner. */
    farmSite(): LsFarmSite {
        const f = new LsFarmSite();
        vegCopySite(f, this.farm);
        return f;
    }

    addChunk(commandList: CommandList, index: int, mesh: TerrainMesh) {
        this.removeChunk(index);
        this.farm.ok = false;
        if (this.free.length == 0) {
            return;
        }
        const slot = this.free.pop();
        const world = this.world.value;
        const trees = buildTrees(this.world, index);
        // the farm is sited at once, so that its yard can be cleared before anything is planted there
        const site = lsSiteFarm(world.terrain, index, mesh.z0, trees.data);
        vegCopySite(this.farm, site);
        vegClearSites(world, trees.data, mesh.z0, site);
        vegClearExitGlade(world, trees.data, trees.ranges, trees.cellCount, mesh.z0);
        const source = trees.data;
        const heights = new TerrainHeights(mesh);
        const z0 = mesh.z0;
        let out: f32[] = [];
        let count = 0;
        const cells = trees.cellCount;
        for (let cell = 0; cell < cells; cell++) {
            for (let species = 0; species < TREE_TYPES; species++) {
                const start = trees.ranges[cell * TREE_TYPES * 2 + species * 2];
                const n = trees.ranges[cell * TREE_TYPES * 2 + species * 2 + 1];
                const first = VEG_SPECIES_FIRST[species];
                const share = VEG_SPECIES_SHARE[species];
                for (let i = start; i < start + n && count < VEG_SLOT_CAP; i++) {
                    const o = i * TREE_STRIDE;
                    const x = source[o];
                    const zl = source[o + 2];
                    let scale = source[o + 3];
                    const seed = source[o + 6];
                    const proto: int = first + ((seed * 91.73) % 1.0 < share ? 1 : 0);
                    const z = z0 + zl;
                    const offset = x - world.track.X(z);
                    const d = Math.abs(offset);
                    // Plant on the triangles that are actually drawn: far out they sit well below the planting heights.
                    const y = Math.min(source[o + 1] + 0.1, heights.height(mesh, offset, zl)) - 0.12 - (d > 300.0 ? 0.35 * scale : 0.0);
                    // Crowns of trees beside the line must stay clear of the carriages.
                    const p = this.protos[proto];
                    if (d < 16.0 && y + p.height * scale > world.track.Y(z) - 1.0) {
                        scale = Math.min(scale, Math.max(0.34, (d - 3.4) / (p.radius * 1.08)));
                    }
                    out.push(<f32>x);
                    out.push(<f32>y);
                    out.push(<f32>zl);
                    out.push(<f32>scale);
                    const packed = Math.floor((Math.max(-2599.0, Math.min(2599.0, offset)) + VEG_LATERAL_BIAS) * 2.0);
                    out.push(<f32>(packed * 8.0 + (source[o + 4] % (Math.PI * 2.0))));
                    out.push(<f32>source[o + 5]);
                    out.push(<f32>(proto + ((seed * 17.31) % 1.0) * 0.985));
                    out.push(<f32>source[o + 7]);
                    count++;
                }
            }
        }
        if (count > 0) {
            commandList.writeBufferAt(this.treeBuffer, slot * VEG_SLOT_CAP * 32, Ref(out[0]), count * 32);
        }
        this.slots.push(new TreeSlot(index, z0, slot, count));
    }

    removeChunk(index: int) {
        // The other slots stay, in order, compacted in place.
        const slots = this.slots;
        let keptCount = 0;
        for (let i = 0; i < slots.length; i++) {
            const s = slots[i];
            if (s.index == index) {
                this.free.push(s.slot);
            } else {
                if (keptCount != i) {
                    [slots[keptCount], slots[i]] = [slots[i], slots[keptCount]];
                }
                keptCount++;
            }
        }
        while (slots.length > keptCount) {
            slots.pop();
        }
    }

    /**
     * The rule that keeps a viewpoint open (trees.js's CLEARANCE and keepViewOpen): a tree that would wall
     * off the view grows only as high as the sight line allows. rule: VEG_CLEAR_NONE, _BRIDGE, _TRACKSIDE
     * or _DRONE; the camera in true world, which way it looks (its forward's y), its vertical field of
     * view (degrees), its render-space x and z; cut: the shots so far, jumped: the train was sent on.
     */
    keepViewOpen(rule: int, cut: int, jumped: boolean, eyeX: number, eyeY: number, eyeZ: number, forwardY: number,
        fovDeg: number, originZ: number, camX: number, camZ: number) {
        const g = this.globals;
        if (rule == VEG_CLEAR_NONE) {
            g[56] = <f32>0.0;
            g[57] = <f32>0.0;
            g[58] = <f32>1.0;
            g[59] = <f32>0.0;
            this.latchCut = -1;
            return;
        }
        const track = this.world.value.track;
        const radial = rule != VEG_CLEAR_DRONE;
        const reach = rule == VEG_CLEAR_BRIDGE ? 190.0 : rule == VEG_CLEAR_TRACKSIDE ? 8.5 : 520.0;
        const below = rule == VEG_CLEAR_BRIDGE ? 0.22 : -0.1;
        const lift = rule == VEG_CLEAR_TRACKSIDE ? 0.6 : 0.0;
        const rail = track.Y(eyeZ);
        // A new shot, or a trackside camera that has set itself up again further down the line.
        const moved = radial && hypot2(eyeX - this.latchX, eyeZ - this.latchZ) > 60.0;
        if (this.latchCut != cut || jumped || moved) {
            this.latchCut = cut;
            this.latchX = eyeX;
            this.latchZ = eyeZ;
            this.latchY = eyeY + lift;
            if (radial) {
                const pitch = Math.asin(Math.max(-1.0, Math.min(1.0, forwardY)));
                this.latchSlope = Math.tan(pitch - deg(fovDeg) * below);
            }
            const offset = eyeX - track.X(eyeZ);
            this.latchOffset = Math.abs(offset) < 8.0 ? (offset < 0.0 ? -8.0 : 8.0) : offset;
            this.latchHeight = eyeY - rail;
        }
        if (radial) {
            g[52] = <f32>this.latchX;
            g[53] = <f32>(this.latchZ - originZ);
            g[54] = <f32>this.latchSlope;
            g[55] = <f32>this.latchY;
            g[56] = <f32>1.0;
            g[57] = <f32>reach;
            g[58] = <f32>1.0;
            g[59] = <f32>0.0;
        } else {
            // Distance is measured from the flying camera, but only far out, where it cannot be seen to matter.
            g[52] = <f32>camX;
            g[53] = <f32>camZ;
            g[54] = <f32>0.0;
            g[55] = <f32>(rail + this.latchHeight);
            g[56] = <f32>2.0;
            g[57] = <f32>reach;
            g[58] = <f32>this.latchOffset;
            g[59] = <f32>rail;
        }
    }

    // Sorts the trees into the frame's draw lists. worldToClip is golden_line.hlsl's (by rows, render
    // space); camera in render space; fovY in radians; time in seconds.
    cull(commandList: CommandList, originZ: number, worldToClip: f32[], cx: number, cy: number, cz: number, fovY: number, time: number) {
        for (let i = 0; i < VEG_SLOTS * 4; i++) {
            this.slotInfo[i] = <f32>0.0;
        }
        let total = 0;
        for (const s of this.slots) {
            this.slotInfo[s.slot * 4] = <f32>(s.z0 - originZ);
            this.slotInfo[s.slot * 4 + 1] = <f32>s.count;
            total += s.count;
        }
        this.treeCount = total;
        const g = this.globals;
        frustumPlanes(worldToClip, g);
        // Narrow lenses magnify distant trees, so they keep detail further out.
        const tanHalf = Math.tan(fovY / 2.0);
        const lodScale = Math.max(0.68, Math.min(1.3, tanHalf / Math.tan(deg(21.0))));
        g[24] = <f32>cx;
        g[25] = <f32>cy;
        g[26] = <f32>cz;
        g[27] = <f32>lodScale;
        const wl = Math.sqrt(0.86 * 0.86 + 0.51 * 0.51);
        g[28] = <f32>(0.86 / wl);
        g[29] = <f32>(0.51 / wl);
        g[30] = <f32>(time % 4096.0);
        g[31] = <f32>1.0;
        // Each cascade's slice of the view as a sphere (trees.js's update): the view's axes as
        // updateConstants writes them (right and up scaled by the half-angles' tangents).
        const fx = worldToClip[G_FORWARD], fy = worldToClip[G_FORWARD + 1], fz = worldToClip[G_FORWARD + 2];
        let k2 = 0.0;
        for (let k = 0; k < 3; k++) {
            k2 += worldToClip[G_RIGHT + k] * worldToClip[G_RIGHT + k] + worldToClip[G_UP + k] * worldToClip[G_UP + k];
        }
        for (let i = 0; i < 4; i++) {
            const d0 = VEG_SLICES[i * 2], d1 = VEG_SLICES[i * 2 + 1];
            const along = Math.min(d1, ((d0 + d1) * (1.0 + k2)) / 2.0);
            const r = Math.sqrt((d1 - along) * (d1 - along) + d1 * d1 * k2) + 3.0;
            g[32 + i * 4] = <f32>(cx + fx * along);
            g[33 + i * 4] = <f32>(cy + fy * along);
            g[34 + i * 4] = <f32>(cz + fz * along);
            g[35 + i * 4] = <f32>r;
        }
        const lx = worldToClip[G_LIGHT], ly = worldToClip[G_LIGHT + 1], lz = worldToClip[G_LIGHT + 2];
        g[48] = <f32>-lx;
        g[49] = <f32>-ly;
        g[50] = <f32>-lz;
        g[51] = <f32>Math.max(0.035, ly / Math.max(0.05, Math.sqrt(lx * lx + lz * lz)));

        commandList.writeBuffer(this.slotBuffer, Ref(this.slotInfo[0]), VEG_SLOTS * 16);
        commandList.writeBuffer(this.counterBuffer, Ref(this.zeros[0]), VEG_BUCKETS * 4);
        commandList.writeBuffer(this.globalsBuffer, Ref(g[0]), VEG_GLOBAL_FLOATS * 4);
        commandList.dispatch(this.cullPipeline, this.cullSet, (VEG_SLOTS * VEG_SLOT_CAP) / 64, 1, 1);
        commandList.dispatch(this.finalizePipeline, this.cullSet, Math.floor((VEG_DRAWS + 63) / 64), 1, 1);
    }

    // The frame's trees: bark and leaves near (unless `near` is false: the water's mirror leaves them
    // out), merged cards in the middle distance, impostors beyond.
    draw(frame: Frame, framebuffer: FramebufferHandle, near: boolean) {
        const bark = this.barkPipeline;
        const leaf = this.leafPipeline;
        const impostor = this.impostorPipeline;
        if (!bark || !leaf || !impostor) {
            return;
        }
        if (near) {
            this.begin(frame, bark, framebuffer);
            for (let p = 0; p < PROTO_COUNT; p++) {
                this.drawOne(frame, p * 4, MODE_BARK);
            }
        }
        this.begin(frame, leaf, framebuffer);
        if (near) {
            for (let p = 0; p < PROTO_COUNT; p++) {
                this.drawOne(frame, p * 4 + 1, MODE_NEAR);
            }
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.drawOne(frame, p * 4 + 2, MODE_MID);
            this.drawOne(frame, p * 4 + 3, MODE_MID);
        }
        this.begin(frame, impostor, framebuffer);
        for (let band = 0; band < 3; band++) {
            this.drawOne(frame, 4 * PROTO_COUNT + band, MODE_MID);
        }
    }

    private begin(frame: Frame, pipeline: GraphicsPipelineHandle, framebuffer: FramebufferHandle) {
        frame.beginDrawToFramebuffer(pipeline, framebuffer);
        frame.drawAddBindingSet(this.drawSet);
        frame.drawAddBindingSet(this.shadowSet);
        frame.drawAddVertexBuffer(this.vertexBuffer, 0, 0);
        frame.drawSetIndexBuffer(this.indexBuffer);
        frame.drawSetIndirectBuffer(this.argsBuffer);
    }

    private drawOne(frame: Frame, d: int, mode: int) {
        this.push[0] = this.bucketOffsets[this.drawBucket(d)];
        this.push[1] = mode;
        frame.drawIndexedIndirectWithPushConstants(d * 20, 1, Ref(this.push[0]), 16);
    }
}
