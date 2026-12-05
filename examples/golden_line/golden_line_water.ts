// The Golden Line's water: a port of golden-line's src/water (index.js, geometry.js, ripples.js,
// reflection.js) and chunk.js's buildWater (github.com/StarKnightt/golden-line, MIT License, Copyright
// (c) 2026 Prasenjit (StarKnightt)). Lakes, rivers and the valley rivers under the viaducts share one
// material (shaders/golden_line_water.hlsl) and one planar mirror, which the example draws.
//
// Imported with `import { WaterRenderer } from "./golden_line_water";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc, InputLayoutDesc } from "../../core/donut";
import {
    World, Segment, Feature, Rng, terrainColumns, hypot2, toInt32, SEG_LAKE, SEG_RIVER, SEG_VIADUCT, SUN_DIR_X, SUN_DIR_Z,
} from "./golden_line_world";
import { toF32 } from "./golden_line_trees";

// --- A map from numbers to numbers (open addressing), for the caches keyed by grid cells -------------

@final
class NumberMap {
    keys: number[] = [];
    values: number[] = [];
    used: boolean[] = [];
    count: int = 0;
    private mask: int;

    constructor(capacityLog2: int) {
        const n: int = 1 << capacityLog2;
        this.mask = n - 1;
        for (let i = 0; i < n; i++) {
            this.keys.push(0.0);
            this.values.push(0.0);
            this.used.push(false);
        }
    }

    private slot(key: number): int {
        let h: int = toInt32(key * 2654435761.0) ^ toInt32(key / 4096.0);
        let i: int = h & this.mask;
        while (this.used[i] && this.keys[i] != key) {
            i = (i + 1) & this.mask;
        }
        return i;
    }

    has(key: number): boolean {
        return this.used[this.slot(key)];
    }

    get(key: number): number {
        return this.values[this.slot(key)];
    }

    set(key: number, value: number) {
        if ((this.count + 1) * 2 > this.mask) {
            this.grow();
        }
        const i = this.slot(key);
        if (!this.used[i]) {
            this.used[i] = true;
            this.keys[i] = key;
            this.count++;
        }
        this.values[i] = value;
    }

    private grow() {
        const keys = this.keys;
        const values = this.values;
        const used = this.used;
        const n: int = (this.mask + 1) * 2;
        this.mask = n - 1;
        this.keys = [];
        this.values = [];
        this.used = [];
        this.count = 0;
        for (let i = 0; i < n; i++) {
            this.keys.push(0.0);
            this.values.push(0.0);
            this.used.push(false);
        }
        for (let i = 0; i < used.length; i++) {
            if (used[i]) {
                const j = this.slot(keys[i]);
                this.used[j] = true;
                this.keys[j] = keys[i];
                this.values[j] = values[i];
                this.count++;
            }
        }
    }
}

function cellKey(i: number, j: number): number {
    return (i + 1048576.0) * 4194304.0 + (j + 1048576.0);
}

function wlerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

function wsmooth(a: number, b: number, v: number): number {
    const t = Math.min(1.0, Math.max(0.0, (v - a) / (b - a)));
    return t * t * (3.0 - 2.0 * t);
}

// --- The streamed water data (chunk.js's buildWater) ---------------------------------------------

export const WATER_LAKE: int = 0;
export const WATER_RIVER: int = 1;
export const WATER_VIADUCT: int = 2;

// A water segment's source grid (chunk.js's buildWater): positions relative to its centre z, the depth
// below the water at each vertex, the current's direction and the grid's triangles (the reeds read
// them to find the shore).
@final
export class WaterSource {
    position: number[] = [];
    depth: number[] = [];
    flow: number[] = [];
    indices: int[] = [];
    seed = 0.0;

    constructor(public segIndex: int, public type: int, public level: number, public zRef: number) {
    }

    // The grid's quads, nu x nv cells, leaving out those well above the water and (lakes) far outside.
    triangulate(world: World, nu: int, nv: int, lake: Feature | null) {
        const row = nu + 1;
        const dd = this.depth;
        for (let j = 0; j < nv; j++) {
            for (let i = 0; i < nu; i++) {
                const a = j * row + i;
                const b = a + row;
                const c = a + 1;
                const d = b + 1;
                if (Math.max(Math.max(dd[a], dd[b]), Math.max(dd[c], dd[d])) < -0.45) {
                    continue;
                }
                if (lake && world.terrain.lakeQ(lake as Feature, this.position[a * 3], this.position[a * 3 + 2] + this.zRef) >= 1.14) {
                    continue;
                }
                this.indices.push(a);
                this.indices.push(b);
                this.indices.push(c);
                this.indices.push(c);
                this.indices.push(b);
                this.indices.push(d);
            }
        }
    }
}

function buildWaterSource(world: World, seg: Segment): WaterSource | null {
    const terrain = world.terrain;
    const f = terrain.features(seg);
    let type = -1;
    if (seg.type == SEG_LAKE) {
        type = WATER_LAKE;
    } else if (seg.type == SEG_RIVER) {
        type = WATER_RIVER;
    } else if (seg.type == SEG_VIADUCT) {
        type = WATER_VIADUCT;
    }
    if (type < 0) {
        return null;
    }
    const src = new WaterSource(seg.index, type, f.level, seg.zc);
    src.seed = seg.seed;
    if (type == WATER_LAKE) {
        const x0 = f.fx - f.rx * 1.45;
        const x1 = f.fx + f.rx * 1.45;
        const z0 = f.fz - f.rz * 1.45;
        const z1 = f.fz + f.rz * 1.45;
        const nu: int = Math.ceil((x1 - x0) / 4.0);
        const nv: int = Math.ceil((z1 - z0) / 4.0);
        for (let j = 0; j <= nv; j++) {
            for (let i = 0; i <= nu; i++) {
                const x = x0 + ((x1 - x0) * i) / nu;
                const z = z0 + ((z1 - z0) * j) / nv;
                src.position.push(x);
                src.position.push(f.level);
                src.position.push(z - src.zRef);
                src.depth.push(f.level - terrain.height(x, z, true));
                src.flow.push(0.25);
                src.flow.push(0.1);
            }
        }
        src.triangulate(world, nu, nv, f);
    } else if (type == WATER_RIVER) {
        const reach = 1080.0;
        const nu: int = Math.ceil((reach * 2.0) / 5.0);
        for (let j = 0; j <= 12; j++) {
            for (let i = 0; i <= nu; i++) {
                const x = f.fx - reach + (reach * 2.0 * i) / nu;
                const half = terrain.riverWidth(seg, f, x) + 8.0;
                const sl = terrain.riverSlope(seg, f, x);
                const z = terrain.riverZ(seg, f, x) + ((j / 12.0) * 2.0 - 1.0) * half * Math.sqrt(1.0 + sl * sl);
                const l = hypot2(1.0, sl);
                src.position.push(x);
                src.position.push(f.level);
                src.position.push(z - src.zRef);
                src.depth.push(f.level - terrain.height(x, z, true));
                src.flow.push(1.0 / l);
                src.flow.push(sl / l);
            }
        }
        src.triangulate(world, nu, 12, null);
    } else {
        const reach = 1150.0;
        const nu: int = Math.ceil((reach * 2.0) / 6.0);
        for (let j = 0; j <= 8; j++) {
            for (let i = 0; i <= nu; i++) {
                const x = f.fx - reach + (reach * 2.0 * i) / nu;
                const z = terrain.valleyRiverZ(seg, f, x) + ((j / 8.0) * 2.0 - 1.0) * 17.0;
                const sl = (terrain.valleyRiverZ(seg, f, x + 3.0) - terrain.valleyRiverZ(seg, f, x - 3.0)) / 6.0;
                const l = hypot2(1.0, sl);
                src.position.push(x);
                src.position.push(f.level);
                src.position.push(z - src.zRef);
                src.depth.push(f.level - terrain.height(x, z, true));
                src.flow.push(1.0 / l);
                src.flow.push(sl / l);
            }
        }
        src.triangulate(world, nu, 8, null);
    }
    return src;
}

// --- The drawn mesh (geometry.js) -------------------------------------------------------------------

const WATER_ROW = 2.5;
const SHORE_EDGE = 1.8;
const HORIZON_CELL = 48.0;
const WATER_HORIZON_STEPS: number[] = [12.0, 22.0, 36.0, 55.0, 80.0, 112.0, 155.0, 210.0, 280.0, 370.0, 480.0, 620.0, 780.0];
const SAMPLE_CELL = 12.0;
const RIBBON: int = 14;
const EXTEND: int = 12;
const MAX_SPREAD = 108.0;

@final
class GroundRow {
    h: number[] = [];

    constructor(public x: number, public z: number, n: int) {
        for (let i = 0; i < n; i++) {
            this.h.push(NaN);
        }
    }
}

// Height of the rendered terrain mesh at (x, z), reproducing its triangulation.
@final
class GroundSampler {
    private columns: number[];
    private rows: GroundRow[] = [];
    private rowKeys: int[] = [];
    private lookup: NumberMap;

    constructor(private world: Shared<World>) {
        this.columns = terrainColumns();
        this.lookup = new NumberMap(12);
    }

    private row(k: int): GroundRow {
        if (this.lookup.has(k)) {
            const at: int = this.lookup.get(k);
            return this.rows[at];
        }
        const z = k * WATER_ROW;
        const r = new GroundRow(this.world.value.track.X(z), z, this.columns.length);
        this.lookup.set(k, this.rows.length);
        this.rows.push(r);
        return r;
    }

    private vertex(r: GroundRow, i: int): number {
        let h = r.h[i];
        if (h != h) {
            h = this.world.value.terrain.height(r.x + this.columns[i], r.z, true);
            r.h[i] = h;
        }
        return h;
    }

    sample(x: number, z: number): number {
        const cols = this.columns;
        const nc = cols.length;
        const k: int = Math.floor(z / WATER_ROW);
        const t = z / WATER_ROW - k;
        const r0 = this.row(k);
        const r1 = this.row(k + 1);
        const d = x - wlerp(r0.x, r1.x, t);
        let lo = 0;
        let hi = nc - 1;
        while (hi - lo > 1) {
            const m = (lo + hi) >> 1;
            if (cols[m] <= d) {
                lo = m;
            } else {
                hi = m;
            }
        }
        const u = Math.min(1.0, Math.max(0.0, (d - cols[lo]) / (cols[hi] - cols[lo])));
        if (u + t <= 1.0) {
            const a = this.vertex(r0, lo);
            return a + (this.vertex(r0, hi) - a) * u + (this.vertex(r1, lo) - a) * t;
        }
        const e = this.vertex(r1, hi);
        return e + (this.vertex(r1, lo) - e) * (1.0 - u) + (this.vertex(r0, hi) - e) * (1.0 - t);
    }
}

// Tangent of the skyline toward the sun seen from the water, on a coarse cached grid (hill shadows).
@final
class HorizonSampler {
    private cache: NumberMap;

    constructor(private world: Shared<World>, private level: number) {
        this.cache = new NumberMap(10);
    }

    private corner(i: number, j: number): number {
        const key = cellKey(i, j);
        if (this.cache.has(key)) {
            return this.cache.get(key);
        }
        const x = i * HORIZON_CELL;
        const z = j * HORIZON_CELL;
        let v = -0.2;
        for (const t of WATER_HORIZON_STEPS) {
            const h = this.world.value.terrain.naturalRaw(x + SUN_DIR_X * t, z + SUN_DIR_Z * t, false);
            v = Math.max(v, (h - this.level - 1.2) / t);
        }
        this.cache.set(key, v);
        return v;
    }

    at(x: number, z: number): number {
        const fx = x / HORIZON_CELL;
        const fz = z / HORIZON_CELL;
        const i = Math.floor(fx);
        const j = Math.floor(fz);
        return wlerp(wlerp(this.corner(i, j), this.corner(i + 1.0, j), fx - i),
            wlerp(this.corner(i, j + 1.0), this.corner(i + 1.0, j + 1.0), fx - i), fz - j);
    }
}

@final
class Lattice {
    x: number[] = [];
    z: number[] = [];
    fx: number[] = [];
    fz: number[] = [];
    fade: number[] = [];
    cols: int = 0;
    rows: int = 0;
}

// The lake data's own 4 m grid, in true world coordinates.
function lakeLattice(src: WaterSource): Lattice {
    const p = src.position;
    const count: int = p.length / 3;
    let cols = 1;
    while (cols < count && Math.abs(p[cols * 3 + 2] - p[2]) < 1e-3) {
        cols++;
    }
    const l = new Lattice();
    l.cols = cols;
    l.rows = count / cols;
    for (let i = 0; i < count; i++) {
        l.x.push(p[i * 3]);
        l.z.push(p[i * 3 + 2] + src.zRef);
        l.fx.push(src.flow[i * 2]);
        l.fz.push(src.flow[i * 2 + 1]);
        l.fade.push(1.0);
    }
    return l;
}

// The river ribbon, re-sampled across, then spread sideways into any hollow that lies below the water
// line until real ground rises out of the water again.
function riverLattice(src: WaterSource, ground: GroundSampler, world: World): Lattice {
    const p = src.position;
    const across: int = src.type == WATER_VIADUCT ? 9 : 13;
    const cols: int = p.length / 3 / across;
    const level = src.level;
    const edgeX: number[] = [];
    const z0: number[] = [];
    const z1: number[] = [];
    const flowX: number[] = [];
    const flowZ: number[] = [];
    // per side (0: toward -z, 1: toward +z)
    const spread: number[] = [];
    const open: number[] = [];
    for (let i = 0; i < cols * 2; i++) {
        spread.push(0.0);
        open.push(0.0);
    }
    for (let i = 0; i < cols; i++) {
        const lo = i * 3;
        const hi = ((across - 1) * cols + i) * 3;
        edgeX.push(p[lo]);
        z0.push(p[lo + 2] + src.zRef);
        z1.push(p[hi + 2] + src.zRef);
        flowX.push(src.flow[i * 2]);
        flowZ.push(src.flow[i * 2 + 1]);
        for (let side = 0; side < 2; side++) {
            const from = side == 1 ? z1[i] : z0[i];
            const dir = side == 1 ? 1.0 : -1.0;
            if (level - ground.sample(edgeX[i], from) < -0.15) {
                continue;
            }
            let reach = 6.0;
            for (; reach <= MAX_SPREAD; reach += 6.0) {
                if (level - ground.sample(edgeX[i], from + dir * reach) < -0.3) {
                    break;
                }
            }
            if (reach > MAX_SPREAD) {
                reach = MAX_SPREAD;
                open[side * cols + i] = 1.0;
            }
            spread[side * cols + i] = reach;
        }
    }
    // Neighbouring columns share their reach so the widened bank has no teeth.
    const widened: number[] = [];
    for (let side = 0; side < 2; side++) {
        const grown: number[] = [];
        for (let i = 0; i < cols; i++) {
            let m = -1e9;
            for (let k = Math.max(0, i - 2); k < Math.min(cols, i + 3); k++) {
                m = Math.max(m, spread[side * cols + k]);
            }
            grown.push(m);
        }
        for (let i = 0; i < cols; i++) {
            widened.push((grown[Math.max(0, i - 1)] + grown[i] + grown[Math.min(cols - 1, i + 1)]) / 3.0);
        }
    }
    // Judge each end where it really lands; where the outermost row is still under water, let the
    // sheet die away softly.
    for (let side = 0; side < 2; side++) {
        const dir = side == 1 ? 1.0 : -1.0;
        for (let i = 0; i < cols; i++) {
            const w = widened[side * cols + i];
            if (w < 0.5) {
                continue;
            }
            if (level - ground.sample(edgeX[i], (side == 1 ? z1[i] : z0[i]) + dir * w) > -0.2) {
                open[side * cols + i] = 1.0;
            }
        }
    }

    const l = new Lattice();
    l.cols = cols;
    l.rows = RIBBON + 1 + EXTEND * 2;
    for (let v = 0; v < l.rows * cols; v++) {
        l.x.push(0.0);
        l.z.push(0.0);
        l.fx.push(0.0);
        l.fz.push(0.0);
        l.fade.push(0.0);
    }
    for (let i = 0; i < cols; i++) {
        const d = Math.abs(edgeX[i] - world.track.X((z0[i] + z1[i]) / 2.0));
        const endFade = wsmooth(1075.0, 930.0, d);
        const openAt: number[] = [];
        for (let side = 0; side < 2; side++) {
            let sum = 0.0;
            let n = 0;
            for (let k = Math.max(0, i - 3); k <= Math.min(cols - 1, i + 3); k++) {
                sum += open[side * cols + k];
                n++;
            }
            openAt.push(Math.max(open[side * cols + i], sum / n));
        }
        for (let j = 0; j < l.rows; j++) {
            const v = j * cols + i;
            let zz = 0.0;
            let a = 1.0;
            if (j < EXTEND) {
                const k = (EXTEND - j) / EXTEND;
                zz = z0[i] - widened[i] * k;
                a = 1.0 - openAt[0] * wsmooth(0.25, 1.0, k);
            } else if (j > EXTEND + RIBBON) {
                const k = (j - EXTEND - RIBBON) / EXTEND;
                zz = z1[i] + widened[cols + i] * k;
                a = 1.0 - openAt[1] * wsmooth(0.25, 1.0, k);
            } else {
                zz = wlerp(z0[i], z1[i], (j - EXTEND) / RIBBON);
            }
            l.x[v] = edgeX[i];
            l.z[v] = zz;
            l.fx[v] = flowX[i];
            l.fz[v] = flowZ[i];
            l.fade[v] = a * endFade;
        }
    }
    return l;
}

// One water body's mesh: per vertex x, level, z (relative to zRef), then depth, flow x, flow z and
// the skyline tangent, then the fade (8 floats); the visible sample points for the mirror's choice.
@final
class WaterMesh {
    vertices: f32[] = [];
    indices: int[] = [];
    samples: number[] = [];
    box: number[] = [1e9, 1e9, -1e9, -1e9];
    count: int = 0;
}

const WATER_VERTEX_FLOATS: int = 8;

@final
class MeshBuilder {
    mesh = new WaterMesh();
    private sampleCells: NumberMap;

    private latticeIndex: int[] = [];

    constructor(private level: number, private zRef: number, private horizon: HorizonSampler, private lattice: Lattice,
        private depth: number[]) {
        this.sampleCells = new NumberMap(10);
        for (let v = 0; v < lattice.cols * lattice.rows; v++) {
            this.latticeIndex.push(-1);
        }
    }

    // A lattice vertex, pushed once.
    shared(v: int): int {
        if (this.latticeIndex[v] < 0) {
            const l = this.lattice;
            this.latticeIndex[v] = this.push(l.x[v], l.z[v], this.depth[v], l.fx[v], l.fz[v], l.fade[v]);
        }
        return this.latticeIndex[v];
    }

    depthOf(v: int): number {
        return this.mesh.vertices[v * WATER_VERTEX_FLOATS + 3];
    }

    push(x: number, z: number, d: number, fx: number, fz: number, a: number): int {
        const m = this.mesh;
        const index = m.count;
        m.vertices.push(<f32>x);
        m.vertices.push(<f32>this.level);
        m.vertices.push(<f32>(z - this.zRef));
        m.vertices.push(<f32>d);
        m.vertices.push(<f32>fx);
        m.vertices.push(<f32>fz);
        m.vertices.push(<f32>this.horizon.at(x, z));
        m.vertices.push(<f32>a);
        m.count++;
        if (d > 0.35 && a > 0.6) {
            const key = cellKey(Math.floor(x / SAMPLE_CELL), Math.floor(z / SAMPLE_CELL));
            if (!this.sampleCells.has(key)) {
                this.sampleCells.set(key, 1.0);
                m.samples.push(x);
                m.samples.push(z - this.zRef);
            }
        }
        m.box[0] = Math.min(m.box[0], x);
        m.box[1] = Math.min(m.box[1], z);
        m.box[2] = Math.max(m.box[2], x);
        m.box[3] = Math.max(m.box[3], z);
        return index;
    }
}

function buildWaterMesh(worldHandle: Shared<World>, seg: Segment, src: WaterSource): WaterMesh {
    const world = worldHandle.value;
    const level = src.level;
    const ground = new GroundSampler(worldHandle);
    const horizon = new HorizonSampler(worldHandle, level);
    const isLake = src.type == WATER_LAKE;
    const lattice = isLake ? lakeLattice(src) : riverLattice(src, ground, world);
    const cols = lattice.cols;
    const rows = lattice.rows;
    const lake: Feature = world.terrain.features(seg);

    // Rendered depth at every lattice vertex that can matter.
    const depth: number[] = [];
    for (let v = 0; v < cols * rows; v++) {
        let d = -9.0;
        if (!(isLake && src.depth[v] < -1.8) && lattice.fade[v] > 0.001) {
            d = level - ground.sample(lattice.x[v], lattice.z[v]);
        }
        depth.push(d);
    }

    const b = new MeshBuilder(level, src.zRef, horizon, lattice, depth);
    // (a block: `indices` borrows b.mesh, which is taken out of the builder after it)
    {
        const indices = b.mesh.indices;
        const corners: int[] = [0, 0, 0, 0];
        const grid: int[] = [];
        for (let j = 0; j < rows - 1; j++) {
            for (let i = 0; i < cols - 1; i++) {
                const a = j * cols + i;
                const bb = a + cols;
                const c = a + 1;
                const d = bb + 1;
                corners[0] = a;
                corners[1] = bb;
                corners[2] = c;
                corners[3] = d;
                const deepest = Math.max(Math.max(depth[a], depth[bb]), Math.max(depth[c], depth[d]));
                if (deepest < -0.4) {
                    continue;
                }
                if (Math.max(Math.max(lattice.fade[a], lattice.fade[bb]), Math.max(lattice.fade[c], lattice.fade[d])) <= 0.001) {
                    continue;
                }
                // Collapsed cells (river rows with no spread) draw nothing.
                const width = Math.max(Math.abs(lattice.z[bb] - lattice.z[a]), Math.abs(lattice.z[d] - lattice.z[c]));
                if (width < 0.05) {
                    continue;
                }
                if (isLake && src.depth[a] < -0.3 && src.depth[bb] < -0.3 && src.depth[c] < -0.3 && src.depth[d] < -0.3
                    && world.terrain.lakeQ(lake, lattice.x[a], lattice.z[a]) > 1.2) {
                    continue;
                }
                const shallowest = Math.min(Math.min(depth[a], depth[bb]), Math.min(depth[c], depth[d]));
                const edge = Math.max(width, hypot2(lattice.x[c] - lattice.x[a], lattice.z[c] - lattice.z[a]));
                const n: int = shallowest < 0.4 ? Math.min(4, Math.ceil(edge / SHORE_EDGE)) : 1;
                if (n <= 1) {
                    const ia = b.shared(a);
                    const ib = b.shared(bb);
                    const ic = b.shared(c);
                    const id = b.shared(d);
                    indices.push(ia);
                    indices.push(ib);
                    indices.push(ic);
                    indices.push(ic);
                    indices.push(ib);
                    indices.push(id);
                    continue;
                }
                grid.length = 0;
                for (let q = 0; q <= n; q++) {
                    for (let k = 0; k <= n; k++) {
                        const u = k / n;
                        const t = q / n;
                        const isCorner = (k == 0 || k == n) && (q == 0 || q == n);
                        if (isCorner) {
                            grid.push(b.shared(corners[(k != 0 ? 2 : 0) + (q != 0 ? 1 : 0)]));
                            continue;
                        }
                        const x = wlerp(wlerp(lattice.x[a], lattice.x[c], u), wlerp(lattice.x[bb], lattice.x[d], u), t);
                        const z = wlerp(wlerp(lattice.z[a], lattice.z[c], u), wlerp(lattice.z[bb], lattice.z[d], u), t);
                        const fx = wlerp(wlerp(lattice.fx[a], lattice.fx[c], u), wlerp(lattice.fx[bb], lattice.fx[d], u), t);
                        const fz = wlerp(wlerp(lattice.fz[a], lattice.fz[c], u), wlerp(lattice.fz[bb], lattice.fz[d], u), t);
                        const fade = wlerp(wlerp(lattice.fade[a], lattice.fade[c], u), wlerp(lattice.fade[bb], lattice.fade[d], u), t);
                        grid.push(b.push(x, z, level - ground.sample(x, z), fx, fz, fade));
                    }
                }
                for (let q = 0; q < n; q++) {
                    for (let k = 0; k < n; k++) {
                        const p0 = q * (n + 1) + k;
                        const p1 = p0 + n + 1;
                        const va = grid[p0];
                        const vb = grid[p1];
                        const vc = grid[p0 + 1];
                        const vd = grid[p1 + 1];
                        if (Math.max(Math.max(b.depthOf(va), b.depthOf(vb)), Math.max(b.depthOf(vc), b.depthOf(vd))) < -0.2) {
                            continue;
                        }
                        indices.push(va);
                        indices.push(vb);
                        indices.push(vc);
                        indices.push(vc);
                        indices.push(vb);
                        indices.push(vd);
                    }
                }
            }
        }
    }
    // take the mesh out of the builder
    let mesh = new WaterMesh();
    [mesh, b.mesh] = [b.mesh, mesh];
    return mesh;
}

// --- Ripples (ripples.js) ------------------------------------------------------------------------------

const RIPPLE_SIZE: int = 256;
const RIPPLE_WAVES: int = 96;

// three's DataUtils.toHalfFloat (the mantissa truncated), or rounded to nearest even as a GPU stores it.
function toHalf(v: number, round: boolean): int {
    const f = toF32(v);
    const sign: int = f < 0.0 ? 0x8000 : 0;
    const a = Math.min(Math.abs(f), 65504.0);
    if (a < 6.103515625e-5) {
        const m = a / 5.960464477539063e-8;
        let q: int = round ? Math.round(m) : Math.floor(m);
        if (round && Math.abs(m - Math.floor(m) - 0.5) < 1e-12 && (Math.floor(m) % 2) == 0) {
            q = Math.floor(m);
        }
        return sign | q;
    }
    let e: int = Math.floor(Math.log(a) / Math.LN2);
    while (Math.pow(2.0, e) > a) {
        e--;
    }
    while (Math.pow(2.0, e + 1) <= a) {
        e++;
    }
    const m = (a / Math.pow(2.0, e) - 1.0) * 1024.0;
    let q: int = Math.floor(m);
    if (round) {
        const r = m - q;
        if (r > 0.5 || (r == 0.5 && (q & 1) == 1)) {
            q++;
        }
        if (q == 1024) {
            q = 0;
            e++;
        }
    }
    return sign | ((e + 15) << 10) | q;
}

function fromHalf(h: int): number {
    const sign = (h & 0x8000) != 0 ? -1.0 : 1.0;
    const e = (h >> 10) & 31;
    const m = h & 1023;
    if (e == 0) {
        return sign * m * 5.960464477539063e-8;
    }
    return sign * Math.pow(2.0, e - 15) * (1.0 + m / 1024.0);
}

// The ripple field's levels as RGBA16F texels, two halves per int.
@final
export class RippleLevel {
    @keeps("data")
    constructor(public data: int[], public size: int) {
    }
}

export function rippleLevels(): RippleLevel[] {
    const N = RIPPLE_SIZE;
    const rand = new Rng(90210.0);
    const su: number[] = [];
    const sv: number[] = [];
    for (let i = 0; i < N * N; i++) {
        su.push(0.0);
        sv.push(0.0);
    }
    for (let w = 0; w < RIPPLE_WAVES; w++) {
        // Log-uniform wavelengths from a third of the tile down to about seven texels.
        const mag = 3.0 * Math.pow(12.0, rand.next());
        // Mostly running with the wind (+u), some crossing it.
        let spread = 0.0;
        if (rand.next() < 0.25) {
            spread = (rand.next() - 0.5) * Math.PI * 2.0;
        } else {
            const r1 = rand.next();
            const r2 = rand.next();
            spread = (r1 + r2 - 1.0) * 1.15;
        }
        const m = Math.round(Math.cos(spread) * mag);
        const n = Math.round(Math.sin(spread) * mag);
        if (m == 0.0 && n == 0.0) {
            continue;
        }
        const k = hypot2(m, n);
        const amp = Math.pow(k, -1.5) * (0.55 + rand.next() * 0.9);
        const phase = rand.next() * Math.PI * 2.0;
        const ax = amp * m;
        const ay = amp * n;
        const stepRe = Math.cos((Math.PI * 2.0 * m) / N);
        const stepIm = Math.sin((Math.PI * 2.0 * m) / N);
        for (let y = 0; y < N; y++) {
            const start = phase + (Math.PI * 2.0 * n * y) / N;
            let re = Math.cos(start);
            let im = Math.sin(start);
            for (let x = 0; x < N; x++) {
                const i = y * N + x;
                su[i] += ax * re;
                sv[i] += ay * re;
                const next = re * stepRe - im * stepIm;
                im = re * stepIm + im * stepRe;
                re = next;
            }
        }
    }
    // Normalise to unit RMS slope.
    let energy = 0.0;
    for (let i = 0; i < N * N; i++) {
        energy += su[i] * su[i] + sv[i] * sv[i];
    }
    const scale = 1.0 / Math.sqrt(energy / (N * N));

    // Level 0 as three stores it, then the box-filtered chain the GPU makes from it.
    let texels: number[] = [];
    for (let i = 0; i < N * N; i++) {
        const a = su[i] * scale;
        const b = sv[i] * scale;
        texels.push(fromHalf(toHalf(a, false)));
        texels.push(fromHalf(toHalf(b, false)));
        texels.push(fromHalf(toHalf(a * a, false)));
        texels.push(fromHalf(toHalf(b * b, false)));
    }
    const levels: RippleLevel[] = [];
    let size = N;
    for (;;) {
        const packed: int[] = [];
        for (let i = 0; i < size * size * 2; i++) {
            const lo = toHalf(texels[i * 2], true);
            const hi = toHalf(texels[i * 2 + 1], true);
            packed.push(lo | (hi << 16));
        }
        levels.push(new RippleLevel(packed, size));
        if (size == 1) {
            break;
        }
        const half: int = size >> 1;
        const next: number[] = [];
        for (let y = 0; y < half; y++) {
            for (let x = 0; x < half; x++) {
                for (let c = 0; c < 4; c++) {
                    const s = texels[((y * 2) * size + x * 2) * 4 + c] + texels[((y * 2) * size + x * 2 + 1) * 4 + c]
                        + texels[((y * 2 + 1) * size + x * 2) * 4 + c] + texels[((y * 2 + 1) * size + x * 2 + 1) * 4 + c];
                    next.push(fromHalf(toHalf(s * 0.25, true)));
                }
            }
        }
        texels = next;
        size = half;
    }
    return levels;
}

// --- The renderer: bodies, the mirror's choice, drawing (index.js, reflection.js) ---------------------

const SEG_BEHIND = 1300.0;
const SEG_AHEAD = 2700.0;
const MIN_SOLID_ANGLE = 2.5e-4;
const SIGHT_MEMORY: int = 24;
const RAYS_PER_FRAME: int = 2;
const RAYS_ON_CUT: int = 20;
// The water's fog trick in the mirrored pass (see WaterRenderer.mirrorMistDrop).
const FOG_FOLD = 0.8;

// Ripple layers: integer a, b and power-of-two tile sizes; the wind's drift.
const LAYER_A: number[] = [1.0, 3.0, -1.0];
const LAYER_B: number[] = [2.0, 2.0, 3.0];
const LAYER_SIZE: number[] = [8.0, 32.0, 64.0];
const LAYER_WIND: number[] = [0.06, 0.17, 0.17, 0.25, -0.06, 0.44];
const FLOW_PERIOD = 7.0;

// struct WaterGlobals
const WATER_GLOBAL_FLOATS: int = 20;

function fract(v: number): number {
    return v - Math.floor(v);
}

function sightSteps(): number[] {
    const steps: number[] = [];
    for (let i = 0; i < 30; i++) {
        steps.push((i + 1) / 33.0);
    }
    const tail: number[] = [0.93, 0.945, 0.958, 0.97, 0.98, 0.99];
    for (const t of tail) {
        steps.push(t);
    }
    return steps;
}

@final
class WaterBody {
    vertexBuffer: BufferHandle | null = null;
    indexBuffer: BufferHandle | null = null;
    indexCount: int = 0;
    samples: number[] = [];
    box: number[] = [];
    sight: int = 0;
    fresh = true;
    cursor = 0.0;
    planar = 0.0;

    constructor(public index: int, public type: int, public level: number, public zRef: number) {
    }
}

@final
export class WaterRenderer {
    private app: App;
    private world: Shared<World>;
    private bodies: WaterBody[] = [];
    private steps: number[];

    private vs: ShaderHandle;
    private ps: ShaderHandle;
    private inputLayout: InputLayoutHandle;
    private layout: BindingLayoutHandle;
    private globalsBuffer: BufferHandle;
    private sceneGlobals: BufferHandle;
    private noise: TextureHandle;
    private ripples: TextureHandle;
    private set: BindingSet;
    private hasSet = false;
    private pipeline: GraphicsPipelineHandle | null = null;

    private globals: f32[] = [];
    private push: f32[] = [0.0, 0.0, 0.0, 0.0];
    // the segment index of the body that owned the mirror last (-1: none)
    private primary: int = -1;
    private fade = 0.0;
    private snap = true;
    private seen: int[] = [];

    // The water bodies built and dropped since the reeds last took them (takeFresh, takeDropped).
    private fresh: WaterSource[] = [];
    private dropped: int[] = [];

    // The level of the body that owns the mirror this frame (when mirrorOn).
    mirrorOn = false;
    mirrorLevel = 0.0;

    constructor(app: App, world: Shared<World>) {
        this.app = app;
        this.world = world;
        this.steps = sightSteps();
        for (let i = 0; i < WATER_GLOBAL_FLOATS; i++) {
            this.globals.push(<f32>0.0);
        }
    }

    init(sceneGlobals: BufferHandle, noise: TextureHandle): boolean {
        const app = this.app;
        this.vs = app.createShader("golden_line_water.hlsl", "water_vs", ShaderType.Vertex);
        this.ps = app.createShader("golden_line_water.hlsl", "water_ps", ShaderType.Pixel);
        if (!this.vs || !this.ps) {
            return false;
        }
        this.sceneGlobals = sceneGlobals;
        this.noise = noise;
        const stride = WATER_VERTEX_FLOATS * 4;
        const layoutDesc = InputLayoutDesc.create();
        layoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
        layoutDesc.addVertexAttribute("WATER", Format.RGBA32_FLOAT, 12, 0, stride);
        layoutDesc.addVertexAttribute("FADE", Format.R32_FLOAT, 28, 0, stride);
        this.inputLayout = app.createInputLayout(layoutDesc, this.vs);

        const levels = rippleLevels();
        const commandList = app.createCommandList();
        commandList.open();
        this.ripples = app.createTextureWithLevels(RIPPLE_SIZE, RIPPLE_SIZE, levels.length, Format.RGBA16_FLOAT, "Ripples");
        for (let level = 0; level < levels.length; level++) {
            const lv = levels[level];
            commandList.writeTextureLevel(this.ripples, level, Ref(lv.data[0]), lv.size * 8);
        }
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();
        app.releaseResource(commandList.handle);

        this.globalsBuffer = app.createVolatileConstantBuffer(WATER_GLOBAL_FLOATS * 4, "WaterGlobals");
        const desc = BindingLayoutDesc.create();
        desc.layoutVolatileConstantBuffer(0);
        desc.layoutPushConstants(1, 16);
        desc.layoutVolatileConstantBuffer(2);
        desc.layoutTextureSRV(0);
        desc.layoutTextureSRV(3);
        desc.layoutTextureSRV(4);
        desc.layoutSampler(0);
        desc.layoutSampler(1);
        this.layout = app.createBindingLayout(desc, ShaderType.All);
        return true;
    }

    // The pipeline and bindings for the scene's framebuffer and the mirror image (made again with them).
    createPipelines(framebuffer: FramebufferHandle, mirror: TextureHandle) {
        const app = this.app;
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, this.sceneGlobals);
        setDesc.bindPushConstants(1, 16);
        setDesc.bindEntireConstantBuffer(2, this.globalsBuffer);
        setDesc.bindTextureSRV(0, this.noise);
        setDesc.bindTextureSRV(3, this.ripples);
        setDesc.bindTextureSRV(4, mirror);
        setDesc.bindSampler(0, app.getCommonSampler(CommonSampler.AnisotropicWrap));
        setDesc.bindSampler(1, app.getCommonSampler(CommonSampler.LinearClamp));
        this.set = app.createBindingSetForLayout(setDesc, this.layout);
        this.hasSet = true;
        const pipeDesc = GraphicsPipelineDesc.create(this.vs, this.ps);
        pipeDesc.setInputLayout(this.inputLayout);
        pipeDesc.addBindingLayout(this.layout);
        pipeDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        pipeDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        pipeDesc.setBlendState(true, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add);
        this.pipeline = app.createGraphicsPipelineFromDesc(pipeDesc, framebuffer);
    }

    releasePipelines() {
        this.app.releaseResources([this.pipeline]);
        this.pipeline = null;
        this.hasSet = false;
    }

    // Keeps the water segments about the camera (the streamer's range), and about elsewhereZ (NaN: none; where
    // the director is about to send the train): at most one new body a frame, nearest to either first (those
    // about elsewhereZ alone only when `elsewhereNow`); all of those about the camera when `all`. Says whether
    // it built one about elsewhereZ alone.
    stream(commandList: CommandList, cameraZ: number, elsewhereZ: number, elsewhereNow: boolean, all: boolean): boolean {
        const world = this.world.value;
        const two = elsewhereZ == elsewhereZ;
        world.layout.ensure(Math.max(cameraZ, two ? elsewhereZ : cameraZ) + SEG_AHEAD + 900.0);
        const wanted = world.layout.inRange(cameraZ - SEG_BEHIND, cameraZ + SEG_AHEAD);
        const near = wanted.length;
        if (two) {
            for (const sIndex of world.layout.inRange(elsewhereZ - SEG_BEHIND, elsewhereZ + SEG_AHEAD)) {
                let has = false;
                for (let k = 0; k < near; k++) {
                    if (wanted[k] == sIndex) {
                        has = true;
                    }
                }
                if (!has) {
                    wanted.push(sIndex);
                }
            }
        }
        // Keep the wanted bodies in order, compacted in place; the rest are dropped.
        const bodies = this.bodies;
        let keptCount = 0;
        for (let i = 0; i < bodies.length; i++) {
            const body = bodies[i];
            let keep = false;
            for (let k = 0; k < wanted.length; k++) {
                if (wanted[k] == body.index) {
                    keep = true;
                }
            }
            if (keep) {
                if (keptCount != i) {
                    [bodies[keptCount], bodies[i]] = [bodies[i], bodies[keptCount]];
                }
                keptCount++;
            } else {
                this.dropped.push(body.index);
                this.app.releaseResources([body.vertexBuffer, body.indexBuffer]);
                if (this.primary == body.index) {
                    this.primary = -1;
                }
            }
        }
        while (bodies.length > keptCount) {
            bodies.pop();
        }
        let built = 0;
        for (;;) {
            let best = -1;
            let bestDistance = 1e30;
            let bestElsewhere = false;
            for (let k = 0; k < (all || !elsewhereNow ? near : wanted.length); k++) {
                const sIndex = wanted[k];
                const s = world.layout.segments[sIndex];
                if (s.type != SEG_LAKE && s.type != SEG_RIVER && s.type != SEG_VIADUCT) {
                    continue;
                }
                if (this.hasBody(s.index)) {
                    continue;
                }
                const distance = two ? Math.min(Math.abs(s.zc - cameraZ), Math.abs(s.zc - elsewhereZ)) : Math.abs(s.zc - cameraZ);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    best = sIndex;
                    bestElsewhere = k >= near;
                }
            }
            if (best < 0 || (!all && built >= 1)) {
                return false;
            }
            this.build(commandList, world.layout.segments[best]);
            built++;
            if (bestElsewhere) {
                return true;
            }
        }
    }

    // Whether the water bodies of the segments within [z - behind, z + ahead] are all built (streamer.js's isReady).
    streamedAround(z: number, behind: number, ahead: number): boolean {
        const world = this.world.value;
        for (const sIndex of world.layout.inRange(z - behind, z + ahead)) {
            const s = world.layout.segments[sIndex];
            if ((s.type == SEG_LAKE || s.type == SEG_RIVER || s.type == SEG_VIADUCT) && !this.hasBody(s.index)) {
                return false;
            }
        }
        return true;
    }

    // The source grids of the bodies built since the last call.
    takeFresh(): WaterSource[] {
        let out: WaterSource[] = [];
        [out, this.fresh] = [this.fresh, out];
        return out;
    }

    // The segment indices of the bodies dropped since the last call.
    takeDropped(): int[] {
        let out: int[] = [];
        [out, this.dropped] = [this.dropped, out];
        return out;
    }

    private hasBody(index: int): boolean {
        for (const b of this.bodies) {
            if (b.index == index) {
                return true;
            }
        }
        return false;
    }

    private build(commandList: CommandList, seg: Segment) {
        const src = buildWaterSource(this.world.value, seg);
        const body = new WaterBody(seg.index, src ? src.type : -1, src ? src.level : 0.0, src ? src.zRef : 0.0);
        if (!src) {
            this.bodies.push(body);
            return;
        }
        // (the body goes into the list, and the source into `fresh`, once filled in)
        const mesh = buildWaterMesh(this.world, seg, src as WaterSource);
        this.fresh.push(src as WaterSource);
        if (mesh.indices.length == 0) {
            this.bodies.push(body);
            return;
        }
        body.vertexBuffer = this.app.createStaticVertexBuffer(commandList, Ref(mesh.vertices[0]), mesh.vertices.length * 4, "WaterVertices");
        body.indexBuffer = this.app.createStaticIndexBuffer(commandList, Ref(mesh.indices[0]), mesh.indices.length * 4, "WaterIndices");
        body.indexCount = mesh.indices.length;
        [body.samples, mesh.samples] = [mesh.samples, body.samples];
        [body.box, mesh.box] = [mesh.box, body.box];
        this.bodies.push(body);
    }

    // The frame's ripple drift and wind (index.js's animate); the camera's projection and frame size.
    update(time: number, p00: number, p11: number, width: int, height: int) {
        const g = this.globals;
        for (let k = 0; k < 3; k++) {
            const vx = LAYER_WIND[k * 2];
            const vz = LAYER_WIND[k * 2 + 1];
            const a = LAYER_A[k];
            const b = LAYER_B[k];
            const at = k < 2 ? k * 2 : 4;
            g[at] = <f32>fract(((a * vx + b * vz) / LAYER_SIZE[k]) * time);
            g[at + 1] = <f32>fract(((a * vz - b * vx) / LAYER_SIZE[k]) * time);
        }
        g[6] = <f32>fract(time / (FLOW_PERIOD * 2.0));
        g[7] = <f32>fract(time / (FLOW_PERIOD * 2.0) + 0.5);
        g[8] = <f32>fract(time * 0.0019);
        g[9] = <f32>fract(time * 0.00045);
        g[10] = <f32>fract(time * 0.0031);
        g[11] = <f32>fract(time * 0.0016);
        g[12] = <f32>fract(time * 0.0072);
        g[13] = <f32>fract(-time * 0.0043);
        g[14] = <f32>((time * 7.0) % 4096.0);
        g[15] = <f32>0.0;
        g[16] = <f32>p00;
        g[17] = <f32>p11;
        g[18] = <f32>width;
        g[19] = <f32>height;
    }

    // Picks the body that owns the mirror this frame (reflection.js's choose) and fades its share in.
    // m: the frame's worldToClip by rows (render space); camera in render space.
    choose(m: f32[], cx: number, cy: number, cz: number, originZ: number, dt: number) {
        const planes: number[] = [];
        for (let k = 0; k < 6; k++) {
            const r = k < 2 ? 0 : k < 4 ? 1 : 2;
            const s = k == 4 ? 0.0 : (k & 1) == 0 ? 1.0 : -1.0;
            for (let c = 0; c < 4; c++) {
                planes.push(k == 4 ? m[8 + c] : m[12 + c] + s * m[r * 4 + c]);
            }
        }
        // an index into bodies (-1: none)
        let best = -1;
        let bestScore = 0.0;
        for (let bi = 0; bi < this.bodies.length; bi++) {
            const body = this.bodies[bi];
            if (body.indexCount == 0) {
                continue;
            }
            let score = this.measure(body, m, planes, cx, cy, cz, originZ);
            if (score < MIN_SOLID_ANGLE) {
                body.sight = 0;
                body.fresh = true;
                continue;
            }
            if (this.inSight(body, cx, cy, cz, originZ, this.snap || body.fresh ? RAYS_ON_CUT : RAYS_PER_FRAME)) {
                body.sight = SIGHT_MEMORY;
            } else if (this.snap) {
                body.sight = 0;
            } else if (body.sight > 0) {
                body.sight--;
            }
            body.fresh = false;
            if (body.sight <= 0) {
                continue;
            }
            if (body.index == this.primary) {
                score *= 1.4;
            }
            if (score > bestScore) {
                best = bi;
                bestScore = score;
            }
        }
        for (const body of this.bodies) {
            body.planar = 0.0;
        }
        if (best >= 0 && this.bodies[best].index != this.primary) {
            this.primary = this.bodies[best].index;
            this.fade = this.snap ? 1.0 : 0.0;
        }
        this.mirrorOn = best >= 0;
        if (best >= 0) {
            this.fade = this.snap ? 1.0 : Math.min(1.0, this.fade + Math.max(dt, 1.0 / 120.0) / 0.45);
            const owner = this.bodies[best];
            this.mirrorLevel = owner.level;
            owner.planar = this.fade;
        }
        this.snap = false;
    }

    // How far the valley mist's floor drops for the mirrored pass: the virtual camera sits below the water,
    // so the straight mirrored ray would otherwise dip deep under the mist.
    mirrorMistDrop(cy: number): number {
        return FOG_FOLD * Math.max(0.0, cy - this.mirrorLevel);
    }

    // Solid angle (steradians) a body fills on screen; 0 out of view. Keeps its visible samples in `seen`.
    private measure(body: WaterBody, m: f32[], planes: number[], cx: number, cy: number, cz: number, originZ: number): number {
        const height = cy - body.level;
        if (height < 0.12) {
            return 0.0;
        }
        // The box against the frustum.
        const lo: number[] = [body.box[0], body.level - 0.1, body.box[1] - originZ];
        const hi: number[] = [body.box[2], body.level + 0.1, body.box[3] - originZ];
        for (let k = 0; k < 6; k++) {
            let d = planes[k * 4 + 3];
            for (let c = 0; c < 3; c++) {
                const p = planes[k * 4 + c];
                d += p * (p > 0.0 ? hi[c] : lo[c]);
            }
            if (d < 0.0) {
                return 0.0;
            }
        }
        const samples = body.samples;
        const y = body.level;
        const area = SAMPLE_CELL * SAMPLE_CELL;
        let sum = 0.0;
        this.seen.length = 0;
        for (let i = 0; i < samples.length; i += 2) {
            const x = samples[i];
            const z = samples[i + 1] + body.zRef - originZ;
            const w = m[12] * x + m[13] * y + m[14] * z + m[15];
            if (w <= 0.05) {
                continue;
            }
            const sx = m[0] * x + m[1] * y + m[2] * z + m[3];
            const sy = m[4] * x + m[5] * y + m[6] * z + m[7];
            if (Math.abs(sx) > w * 1.08 || Math.abs(sy) > w * 1.08) {
                continue;
            }
            const dx = x - cx;
            const dz = z - cz;
            const d2 = Math.max(dx * dx + dz * dz + height * height, 9.0);
            sum += (area * height) / (d2 * Math.sqrt(d2));
            if (Math.abs(sx) <= w * 1.01 && Math.abs(sy) <= w * 1.01) {
                this.seen.push(i);
            }
        }
        return sum;
    }

    // Can a few of the visible sample points really be seen past the ground?
    private inSight(body: WaterBody, cx: number, cy: number, cz: number, originZ: number, rays: int): boolean {
        const total = this.seen.length;
        const terrain = this.world.value.terrain;
        for (let r = 0; r < Math.min(rays, total); r++) {
            body.cursor = (body.cursor + 0.618034) % 1.0;
            const i = this.seen[Math.floor(body.cursor * total)];
            const x = body.samples[i];
            const z = body.samples[i + 1] + body.zRef - originZ;
            let clear = true;
            for (let k = 0; k < this.steps.length && clear; k++) {
                const t = this.steps[k];
                const px = cx + (x - cx) * t;
                const py = cy + (body.level - cy) * t;
                const pz = cz + (z - cz) * t;
                if (terrain.height(px, pz + originZ, true) > py + 0.12) {
                    clear = false;
                }
            }
            if (clear) {
                return true;
            }
        }
        return false;
    }

    // The water, after the opaque world and the sky.
    draw(commandList: CommandList, frame: Frame, framebuffer: FramebufferHandle, originZ: number) {
        const pipeline = this.pipeline;
        if (!pipeline || !this.hasSet) {
            return;
        }
        commandList.writeBuffer(this.globalsBuffer, Ref(this.globals[0]), WATER_GLOBAL_FLOATS * 4);
        for (const body of this.bodies) {
            if (body.indexCount == 0) {
                continue;
            }
            frame.beginDrawToFramebuffer(pipeline, framebuffer);
            frame.drawAddBindingSet(this.set);
            frame.drawAddVertexBuffer(body.vertexBuffer, 0, 0);
            frame.drawSetIndexBuffer(body.indexBuffer);
            this.push[0] = <f32>(body.zRef - originZ);
            this.push[1] = <f32>body.planar;
            frame.drawIndexedWithPushConstants(body.indexCount, Ref(this.push[0]), 16);
        }
    }

    // A new view: everything near it is chosen afresh.
    cut() {
        this.snap = true;
    }
}
