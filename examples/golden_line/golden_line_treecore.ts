// The Golden Line's trees, what their renderers share with nothing of a graphics API: the palettes,
// the culling buckets and draws, the planting (trees.js's addChunk, terrainfix.js's clearSites,
// structures/index.js's clearExitGlade), the rule that keeps a viewpoint open, and the impostor
// capture's filtering. A port of golden-line's src/vegetation/trees.js, impostor.js, palette.js and
// ground.js (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit
// (StarKnightt)). Drawn by golden_line_vegetation.ts (Donut) and examples/golden_line_nri (NRI).

import { World, TerrainMesh, terrainColumns, deg, hypot2, SEG_VIADUCT, SEG_RIVER, SEG_TUNNEL, SUN_DIR_X, SUN_DIR_Z } from "./golden_line_world";
import { buildTrees, TreeChunk, TREE_TYPES, TREE_STRIDE, TREE_BUSH } from "./golden_line_trees";
import { LsFarmSite, lsSiteFarm } from "./golden_line_lineside";
import { Geo, Prototype, buildPrototype, PROTO_COUNT } from "./golden_line_treegen";
import { MipLevel, CoverageCell, coverageChain } from "./golden_line_textures";

// Instance colours (linear albedo) per prototype: eight leaf colours (A darker, B lighter and yellower,
// in three pairs blended by the tree's tint, then the autumn pair) and the bark's.
export const VEG_PALETTES: number[] = [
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
export const VEG_AUTUMN: number[] = [0.02, 0.025, 0.03, 0.03, 0.09, 0.07, 0.13, 0.45, 0.08, 0.3];
// Per tree species (spruce, Scots pine, oak / beech, poplar / birch, bush / bracken): its first
// prototype, and the share that takes the second.
export const VEG_SPECIES_FIRST: int[] = [0, 2, 4, 6, 8];
export const VEG_SPECIES_SHARE: number[] = [0.5, 0.3, 0.45, 0.42, 0.22];

export const VEG_SLOTS: int = 48;
export const VEG_SLOT_CAP: int = 6144;
export const VEG_LATERAL_BIAS = 2600.0;

// The impostor atlas: eight headings per prototype, each a 128 x 192 cell, shot at twice that.
export const VEG_VIEWS: int = 8;
export const VEG_CELL_W: int = 128;
export const VEG_CELL_H: int = 192;
export const VEG_SS: int = 2;
export const VEG_ELEVATION = deg(9.0);
// The capture's size: every heading of every prototype, supersampled.
export const VEG_CAPTURE_W: int = VEG_CELL_W * VEG_VIEWS * VEG_SS;
export const VEG_CAPTURE_H: int = VEG_CELL_H * PROTO_COUNT * VEG_SS;

// Culling buckets (as in the shader): near[10], mid band 0 [10], mid band 1 [10], far bands 0..2, the
// casters of cascades 0..3 [10 each].
export const VEG_BUCKETS: int = 7 * PROTO_COUNT + 3;
export const VEG_B_NEAR: int = 0;
export const VEG_B_MID: int = PROTO_COUNT;
export const VEG_B_FAR: int = 3 * PROTO_COUNT;
export const VEG_B_SHADOW: int = 3 * PROTO_COUNT + 3;
// Draws: per prototype near wood, near leaves, mid band 0, mid band 1; then the far bands; then per
// cascade, per prototype, its casters.
export const VEG_DRAWS: int = 8 * PROTO_COUNT + 3;
export const VEG_D_SHADOW: int = 4 * PROTO_COUNT + 3;
// The view-depth slices the four cascades cover, widened by their cross-fade margins (trees.js's SLICES).
// (the scene globals' camera axes and key light, golden_line.ts's G_CAMERA_RIGHT, _UP, _FORWARD, G_LIGHT_DIR)
export const G_RIGHT: int = 20;
export const G_UP: int = 24;
export const G_FORWARD: int = 28;
export const G_LIGHT: int = 36;
export const VEG_SLICES: number[] = [0.0, 19.0, 15.0, 68.0, 56.0, 218.0, 180.0, 660.0];

// Vertex: position, normal (3 floats each), uv (2), data (4), colour (3).
export const VEG_VERTEX_FLOATS: int = 15;

// struct TreeGlobals: six planes, the camera and level-of-detail scale, the wind, the cascades' slices, the sun.
// The viewpoints trees are kept out of (trees.js's CLEARANCE): none, the viaduct, beside the rails, the drone.
export const VEG_CLEAR_NONE: int = 0;
export const VEG_CLEAR_BRIDGE: int = 1;
export const VEG_CLEAR_TRACKSIDE: int = 2;
export const VEG_CLEAR_DRONE: int = 3;
export const VEG_GLOBAL_FLOATS: int = 60;          // TreeGlobals (shaders/golden_line_trees.hlsl)

export const MODE_BARK: int = 0;
export const MODE_NEAR: int = 1;
export const MODE_MID: int = 2;

export function bucketCap(b: int): int {
    if (b >= VEG_B_SHADOW) {
        const c = Math.floor((b - VEG_B_SHADOW) / PROTO_COUNT);
        return c == 0 ? 220 : c == 1 ? 520 : c == 2 ? 2000 : 8000;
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
    return b == VEG_B_FAR ? 14000 : b == VEG_B_FAR + 1 ? 22000 : 48000;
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
export function vegClearSites(world: World, data: number[], z0: number, yard: LsFarmSite): void {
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
export function vegClearExitGlade(world: World, data: number[], ranges: int[], cells: int, z0: number): void {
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

export function vegCopySite(dst: LsFarmSite, src: LsFarmSite): void {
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
export class TreeSlot {
    constructor(public index: int, public z0: number, public slot: int, public count: int) {
    }
}

// Where each prototype's meshes sit in the shared buffers.
@final
export class MeshRange {
    constructor(public firstIndex: int, public indexCount: int) {
    }
}

// The prototypes' meshes in one vertex and one index buffer (indices absolute), the prototypes'
// constants, the draws' fixed indirect arguments and the impostor capture's parts.
@final
export class TreeMeshes {
    vertices: f32[] = [];
    indices: int[] = [];
    protoInfo: f32[] = [];
    args: int[] = [];
    parts: int[] = [];
    leafTotal: int = 0;
    woodTotal: int = 0;
}

// A chunk's trees as planted (TreeCore.plant): its slot, and the trees (32 bytes each) to write at
// slot * VEG_SLOT_CAP * 32 in the trees buffer.
@final
export class PlantedTrees {
    @keeps("data")
    constructor(public slot: int, public data: f32[], public count: int) {
    }
}

// The impostor atlas' two textures, every level, after the capture is box-filtered.
@final
export class ImpostorLevels {
    @keeps("albedo", "normal")
    constructor(public albedo: MipLevel[], public normal: MipLevel[]) {
    }
}

// What the tree renderers share, with nothing of a graphics API: the prototypes and their meshes,
// the chunks' slots and their planting, the rule that keeps a viewpoint open, the culling's inputs
// (slot table, TreeGlobals) and the draws' buckets; the Donut renderer (golden_line_vegetation.ts)
// and the NRI one (examples/golden_line_nri) upload and draw what this makes.
@final
export class TreeCore {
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

    private slots: TreeSlot[] = [];
    private free: int[] = [];
    readonly bucketOffsets: int[] = [];
    readonly zeros: int[] = [];
    readonly slotInfo: f32[] = [];
    readonly globals: f32[] = [];
    // a draw's push constants (TreeDraw: the bucket's first visible entry, the mode)
    readonly push: int[] = [0, 0, 0, 0];
    // The trees the culling sees (for the example's tests).
    treeCount: int = 0;

    constructor(world: Shared<World>) {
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

    // The visible list's length: every bucket's capacity.
    static visibleTotal(): int {
        let total = 0;
        for (let b = 0; b < VEG_BUCKETS; b++) {
            total += bucketCap(b);
        }
        return total;
    }

    // Builds the prototypes and everything the buffers are made from.
    buildMeshes(): TreeMeshes {
        const m = new TreeMeshes();
        const vertices = m.vertices;
        const indices = m.indices;
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.protos.push(buildPrototype(p));
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.wood.push(TreeCore.append(this.protos[p].wood, vertices, indices));
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.leaf.push(TreeCore.append(this.protos[p].leaf, vertices, indices));
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.mid.push(TreeCore.append(this.protos[p].mid, vertices, indices));
        }
        // The shadow casters: per cascade, per prototype (the last a flat silhouette: position only).
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.casters.push(TreeCore.append(this.protos[p].caster, vertices, indices));
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.casters.push(TreeCore.append(this.protos[p].casterFar, vertices, indices));
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.casters.push(TreeCore.append(this.protos[p].casterCoarse, vertices, indices));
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
        const protoInfo = m.protoInfo;
        for (let p = 0; p < PROTO_COUNT; p++) {
            const proto = this.protos[p];
            TreeCore.push4(protoInfo, proto.height, proto.radius, 0.0, VEG_AUTUMN[p]);
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            const proto = this.protos[p];
            const halfW = proto.radius * 1.03;
            const halfH = proto.height * 0.5 * Math.cos(VEG_ELEVATION) + proto.radius * Math.sin(VEG_ELEVATION) * 0.8 + 0.15;
            TreeCore.push4(protoInfo, halfW, halfH, proto.height * 0.5, 0.0);
        }
        for (let i = 0; i < PROTO_COUNT * 9; i++) {
            TreeCore.push4(protoInfo, VEG_PALETTES[i * 3], VEG_PALETTES[i * 3 + 1], VEG_PALETTES[i * 3 + 2], 0.0);
        }

        // The draws' fixed arguments; the culling writes their instance counts.
        for (let d = 0; d < VEG_DRAWS; d++) {
            const range = this.drawRange(d);
            m.args.push(range.indexCount);
            m.args.push(0);
            m.args.push(range.firstIndex);
            m.args.push(0);
            m.args.push(0);
        }
        // The capture's parts: per prototype for the leaves, then the wood: first index, index count,
        // where it starts in the draw.
        for (let p = 0; p < PROTO_COUNT; p++) {
            TreeCore.pushPart(m.parts, this.leaf[p], m.leafTotal);
            m.leafTotal += this.leaf[p].indexCount;
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            TreeCore.pushPart(m.parts, this.wood[p], m.woodTotal);
            m.woodTotal += this.wood[p].indexCount;
        }
        return m;
    }

    /**
     * -rtx (golden_line_rtxtrees.ts): a prototype's mesh in the index buffer, out[0] its first index and out[1] its
     * index count: kind 0 its wood, 1 its leaves, 2 its far caster (solid, cascade 1's).
     */
    rtxRange(kind: int, p: int, out: int[]) {
        const r = kind == 0 ? this.wood[p] : kind == 1 ? this.leaf[p] : this.casters[PROTO_COUNT + p];
        out[0] = r.firstIndex;
        out[1] = r.indexCount;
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

    drawBucket(d: int): int {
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

    // Draw d's push constants into this.push.
    setPush(d: int, mode: int) {
        this.push[0] = this.bucketOffsets[this.drawBucket(d)];
        this.push[1] = mode;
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

    // The impostor capture (albedo and normal, RGBA8, VEG_CAPTURE_W x VEG_CAPTURE_H) box-filtered so
    // alpha is the true coverage, then given coverage-keeping levels (impostor.js).
    static impostorLevels(albedoBig: u8[], normalBig: u8[]): ImpostorLevels {
        const W: int = VEG_CAPTURE_W;
        const w: int = W / VEG_SS;
        const h: int = VEG_CAPTURE_H / VEG_SS;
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
        return new ImpostorLevels(coverageChain(albedo, w, h, cells, 6, 0.45), coverageChain(normal, w, h, cells, 6, 0.45));
    }

    hasChunk(index: int): boolean {
        for (const s of this.slots) {
            if (s.index == index) {
                return true;
            }
        }
        return false;
    }

    /** The farm sited by the last plant (none if it planted nothing), for the lineside planner. */
    farmSite(): LsFarmSite {
        const f = new LsFarmSite();
        vegCopySite(f, this.farm);
        return f;
    }

    // Plants chunk `index`'s trees (trees.js's addChunk) on its terrain mesh; null when no slot is free.
    plant(index: int, mesh: TerrainMesh): PlantedTrees | null {
        return this.plantBuilt(index, mesh, buildTrees(this.world, index));
    }

    // plant's, with the chunk's trees already built (buildTrees, or a TreeBuilder spread over frames).
    plantBuilt(index: int, mesh: TerrainMesh, trees: TreeChunk): PlantedTrees | null {
        this.removeChunk(index);
        this.farm.ok = false;
        if (this.free.length == 0) {
            return null;
        }
        const slot = this.free.pop();
        const world = this.world.value;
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
        this.slots.push(new TreeSlot(index, z0, slot, count));
        return new PlantedTrees(slot, out, count);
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

    // The culling's inputs for the frame (slotInfo, globals). worldToClip is golden_line.hlsl's Globals
    // (by rows, render space); camera in render space; fovY in radians; time in seconds.
    prepareCull(originZ: number, worldToClip: f32[], cx: number, cy: number, cz: number, fovY: number, time: number) {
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
    }
}
