// The Golden Line's grass, wheat, wildflowers and reeds on the GPU: a port of golden-line's
// src/vegetation/grass.js, grass-geometry.js, reeds.js and chunk.js's buildGround
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)). The
// atlas comes from examples/golden_line/golden_line_textures.ts; the shaders are shaders/golden_line_grass.hlsl.
//
// A sliding window of the chunks' ground data (height, crop masks, colour) sits in storage buffers; each
// frame a compute pass walks three rings of world-fixed candidate cells around the camera and appends
// the survivors to indirect draw lists. The reeds are planted along the shallows of every water body
// and the clumps near the camera copied into one instanced draw when the camera has moved a few metres.
//
// Imported with `import { GrassRenderer } from "./golden_line_grass";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc, InputLayoutDesc } from "../../core/donut";
import {
    World, TerrainMesh, GroundSample, Rng, smoothstep, toInt32, hypot2, CHUNK_LEN, NO_WATER, LINE_GROUND,
} from "./golden_line_world";
import { TerrainHeights, frustumPlanes } from "./golden_line_treecore";
import {
    MipLevel, grassChain, grassRect, GRASS_EAR, GRASS_SEED, GRASS_FLOWER, GRASS_SOLID, GRASS_WHEAT_CARD, GRASS_GRASS_CARD,
} from "./golden_line_textures";
import { WaterSource } from "./golden_line_watercore";
import { toF32 } from "./golden_line_trees";

// The ground window (config.js): lateral offsets -128 .. 128 m around the line, 1 m apart, rows 2 m
// along it; eight chunks around the camera.
const GRASS_WINDOW: int = 8;
const GRASS_HALF_D = 128.0;
const GRASS_COLS: int = 257;
const GRASS_ROW_STEP = 2.0;
const GRASS_ROWS: int = 101;
const GRASS_TEXELS: int = GRASS_COLS * GRASS_ROWS;

// The draw lists: wheat, grass, flowers near; wheat, grass, flowers in the middle ring; wheat, grass far.
const GRASS_BUCKETS: int = 8;
const GRASS_CAPS: int[] = [7000, 7000, 1200, 9000, 9000, 2400, 9000, 9000];
// The candidate cells of the three rings (116^2 + 168^2 + 220^2).
const GRASS_CANDIDATES: int = 90080;

const GRASS_WHEAT: int = 0;
const GRASS_GRASS: int = 1;
const GRASS_FLOWER_TYPE: int = 2;

// Draws: per entry bucket, material type, ring, alpha-tested; the reeds' draw comes last.
const GRASS_DRAWS: int = 10;
const GRASS_DRAW_BUCKET: int[] = [0, 0, 1, 1, 2, 3, 4, 5, 6, 7];
const GRASS_DRAW_TYPE: int[] = [0, 0, 1, 1, 2, 0, 1, 2, 0, 1];
const GRASS_DRAW_RING: int[] = [0, 0, 0, 0, 0, 1, 1, 1, 2, 2];
const GRASS_DRAW_ALPHA: int[] = [0, 1, 0, 1, 1, 1, 1, 1, 1, 1];
const REED_DRAW: int = GRASS_DRAWS;

const REED_CAPACITY: int = 2500;
const REED_REACH = 340.0;
const REED_PER_SEGMENT: int = 5200;

// Vertex: position, tangent (3 floats each), blade (4), uv (2).
const GRASS_VERTEX_FLOATS: int = 12;

// struct GrassGlobals (golden_line_grass.hlsl).
const GRASS_GLOBAL_FLOATS: int = 48;

// ------------------------------------------------------------------ clump meshes (grass-geometry.js)
// x and z are metres around the clump centre; y is in units of the instance height (reeds: metres).
//   blade = [half width (signed, metres), height fraction, part, random]
//   part: 0 stem or leaf, 1 ear or seed head, 2 flower head (tangent.xy = corner offset), 3 far card

@final
class Clump {
    v: number[] = [];
    idx: int[] = [];
    n: int = 0;

    vert(px: number, py: number, pz: number, tx: number, ty: number, tz: number, w: number, h: number, part: number,
        rnd: number, u: number, vv: number): int {
        const v = this.v;
        v.push(px);
        v.push(py);
        v.push(pz);
        v.push(tx);
        v.push(ty);
        v.push(tz);
        v.push(w);
        v.push(h);
        v.push(part);
        v.push(rnd);
        v.push(u);
        v.push(vv);
        return this.n++;
    }

    // A ribbon along pts (x, y, z triples) with half widths `widths`; a zero width at the tip closes it to
    // a point. The solid swatch is sampled at its centre.
    ribbon(pts: number[], widths: number[], part: number, rnd: number, rect: number[], solid: boolean, vFrom: number, vTo: number) {
        const n: int = pts.length / 3;
        const first: int[] = [];
        const second: int[] = [];
        for (let i = 0; i < n; i++) {
            const a: int = Math.max(0, i - 1);
            const b: int = Math.min(n - 1, i + 1);
            const tx = pts[b * 3] - pts[a * 3];
            const ty = pts[b * 3 + 1] - pts[a * 3 + 1];
            const tz = pts[b * 3 + 2] - pts[a * 3 + 2];
            const f = i / (n - 1);
            const v = solid ? (rect[1] + rect[3]) / 2.0 : rect[1] + (rect[3] - rect[1]) * (vFrom + (vTo - vFrom) * f);
            const u0 = solid ? (rect[0] + rect[2]) / 2.0 : rect[0];
            const u1 = solid ? u0 : rect[2];
            const px = pts[i * 3];
            const py = pts[i * 3 + 1];
            const pz = pts[i * 3 + 2];
            const h = Math.max(0.0, py);
            if (widths[i] == 0.0 && i == n - 1) {
                first.push(this.vert(px, py, pz, tx, ty, tz, 0.0, h, part, rnd, (u0 + u1) / 2.0, v));
                second.push(-1);
            } else {
                first.push(this.vert(px, py, pz, tx, ty, tz, -widths[i], h, part, rnd, u0, v));
                second.push(this.vert(px, py, pz, tx, ty, tz, widths[i], h, part, rnd, u1, v));
            }
        }
        for (let i = 0; i < n - 1; i++) {
            if (second[i + 1] < 0) {
                this.idx.push(first[i]);
                this.idx.push(second[i]);
                this.idx.push(first[i + 1]);
            } else {
                this.idx.push(first[i]);
                this.idx.push(second[i]);
                this.idx.push(first[i + 1]);
                this.idx.push(second[i]);
                this.idx.push(second[i + 1]);
                this.idx.push(first[i + 1]);
            }
        }
    }

    // A small card that turns toward the camera and tips up toward the sky (flower heads).
    head(cx: number, cy: number, cz: number, radius: number, rnd: number, rect: number[]) {
        const corners: number[] = [-1.0, -1.0, 1.0, -1.0, 1.0, 1.0, -1.0, 1.0];
        const ids: int[] = [];
        for (let k = 0; k < 4; k++) {
            const ox = corners[k * 2];
            const oy = corners[k * 2 + 1];
            const u = rect[0] + (rect[2] - rect[0]) * (ox * 0.5 + 0.5);
            const v = rect[1] + (rect[3] - rect[1]) * (oy * 0.5 + 0.5);
            ids.push(this.vert(cx, cy, cz, ox * radius, oy * radius, 0.0, 0.0, cy, 2.0, rnd, u, v));
        }
        this.idx.push(ids[0]);
        this.idx.push(ids[1]);
        this.idx.push(ids[2]);
        this.idx.push(ids[0]);
        this.idx.push(ids[2]);
        this.idx.push(ids[3]);
    }
}

function solidRibbon(c: Clump, pts: number[], widths: number[], part: number, rnd: number) {
    c.ribbon(pts, widths, part, rnd, grassRect(GRASS_SOLID), true, 1.0, 0.0);
}

function cellRibbon(c: Clump, pts: number[], widths: number[], part: number, rnd: number, cell: int) {
    c.ribbon(pts, widths, part, rnd, grassRect(cell), false, 1.0, 0.0);
}

// A point in a disc spread by the golden angle: [x, z].
function inDisc(r: Rng, radius: number, i: int, n: int): number[] {
    const a = i * 2.39996 + r.next() * 0.9;
    const q = radius * Math.sqrt((i + r.range(0.1, 0.9)) / n);
    return [Math.cos(a) * q, Math.sin(a) * q];
}

function curvePts(bx: number, bz: number, height: number, dx: number, dz: number, lean: number, segments: int, power: number): number[] {
    const pts: number[] = [];
    for (let i = 0; i <= segments; i++) {
        const t = i / segments;
        const p = Math.pow(t, power);
        pts.push(bx + dx * lean * p);
        pts.push(height * (t - 0.12 * lean * t * t));
        pts.push(bz + dz * lean * p);
    }
    return pts;
}

// The nodding axis of an ear: starts along the stalk at (tx, ty, tz) and curls over toward the direction.
function earAxis(tx: number, ty: number, tz: number, dx: number, dz: number, length: number, droop: number, segments: int, start: number): number[] {
    const pts: number[] = [tx, ty, tz];
    let px = tx;
    let py = ty;
    let pz = tz;
    for (let i = 1; i <= segments; i++) {
        const a = start + droop * (i / segments);
        const step = length / segments;
        px = px + dx * Math.sin(a) * step;
        py = py + Math.cos(a) * step * 1.08;
        pz = pz + dz * Math.sin(a) * step;
        pts.push(px);
        pts.push(py);
        pts.push(pz);
    }
    return pts;
}

@final
class Stalk {
    bx = 0.0;
    bz = 0.0;
    dx = 0.0;
    dz = 0.0;
    height = 0.0;
    lean = 0.0;
    droop = 0.0;
    variant: int = 0;
    rnd = 0.0;
    earLen = 0.0;
}

function wheatStalks(r: Rng, count: int, radius: number): Stalk[] {
    const out: Stalk[] = [];
    for (let i = 0; i < count; i++) {
        const s = new Stalk();
        const base = inDisc(r, radius, i, count);
        s.bx = base[0];
        s.bz = base[1];
        const a = r.range(0.0, 6.283);
        s.dx = Math.cos(a);
        s.dz = Math.sin(a);
        const h = r.range(0.68, 0.98);
        s.height = h * (r.next() < 0.12 ? 1.12 : 1.0);
        s.lean = r.range(0.02, 0.16);
        // most ears stand or nod; only a few hang right over
        s.droop = 0.15 + 1.75 * Math.pow(r.next(), 1.7);
        s.variant = Math.floor(r.range(0.0, 3.999));
        s.rnd = r.next();
        s.earLen = r.range(0.19, 0.26);
        out.push(s);
    }
    return out;
}

// The awns: fine pale bristles rising past the ear.
function awns(c: Clump, r: Rng, axis: number[], s: Stalk, count: int, width: number) {
    const n: int = axis.length / 3;
    for (let i = 0; i < count; i++) {
        const from: int = Math.max(0, n - 2 - (i % 2));
        const tip = n - 1;
        const a = r.range(0.0, 6.283);
        const spread = r.range(0.025, 0.06);
        const reach = r.range(0.07, 0.13);
        const pts: number[] = [axis[from * 3], axis[from * 3 + 1], axis[from * 3 + 2],
            axis[tip * 3] + Math.cos(a) * spread, axis[tip * 3 + 1] + reach, axis[tip * 3 + 2] + Math.sin(a) * spread];
        solidRibbon(c, pts, [width, 0.0], 0.0, s.rnd);
    }
}

function wheatNear(stems: Clump, ears: Clump) {
    const r = new Rng(11);
    for (const s of wheatStalks(r, 12, 0.2)) {
        const pts = curvePts(s.bx, s.bz, s.height, s.dx, s.dz, s.lean, 3, 2.0);
        solidRibbon(stems, pts, [0.0032, 0.0028, 0.0024, 0.0019], 0.0, s.rnd);
        // Dry flag leaves hang from the stalk.
        if (r.next() < 0.8) {
            const t = r.range(0.22, 0.62);
            const fx = s.bx + s.dx * s.lean * t * t;
            const fy = s.height * t;
            const fz = s.bz + s.dz * s.lean * t * t;
            const a = r.range(0.0, 6.283);
            const reach = r.range(0.09, 0.22);
            const my = fy + r.range(0.04, 0.13);
            const ey = fy + r.range(-0.1, 0.05);
            const leaf: number[] = [fx, fy, fz, fx + Math.cos(a) * reach * 0.55, my, fz + Math.sin(a) * reach * 0.55,
                fx + Math.cos(a) * reach, ey, fz + Math.sin(a) * reach];
            solidRibbon(stems, leaf, [0.0052, 0.004, 0.0], 0.0, r.next());
        }
        // Withered lower leaves close the dark foot of the crop.
        {
            const a = r.range(0.0, 6.283);
            const reach = r.range(0.05, 0.16);
            const fx = s.bx + r.range(-0.05, 0.05);
            const fz = s.bz + r.range(-0.05, 0.05);
            const my = r.range(0.14, 0.3);
            const ey = r.range(0.1, 0.34);
            const leaf: number[] = [fx, 0.0, fz, fx + Math.cos(a) * reach * 0.5, my, fz + Math.sin(a) * reach * 0.5,
                fx + Math.cos(a) * reach, ey, fz + Math.sin(a) * reach];
            solidRibbon(stems, leaf, [0.009, 0.007, 0.0], 0.0, r.next());
        }
        const start = Math.atan(s.lean * 2.0 / Math.max(0.3, s.height));
        const axis = earAxis(pts[9], pts[10], pts[11], s.dx, s.dz, s.earLen, s.droop, 3, start);
        cellRibbon(ears, axis, [0.027, 0.032, 0.033, 0.03], 1.0, s.rnd, GRASS_EAR + s.variant);
        awns(stems, r, axis, s, 3, 0.0011);
    }
}

function wheatMid(c: Clump) {
    const r = new Rng(23);
    for (const s of wheatStalks(r, 9, 0.36)) {
        const pts = curvePts(s.bx, s.bz, s.height, s.dx, s.dz, s.lean, 2, 2.0);
        solidRibbon(c, pts, [0.0055, 0.0045, 0.0038], 0.0, s.rnd);
        const axis = earAxis(pts[6], pts[7], pts[8], s.dx, s.dz, s.earLen * 1.08, s.droop, 2, 0.1);
        cellRibbon(c, axis, [0.035, 0.043, 0.039], 1.0, s.rnd, GRASS_EAR + s.variant);
        awns(c, r, axis, s, 2, 0.0014);
        if (r.next() < 0.5) {
            const a = r.range(0.0, 6.283);
            const fy = s.height * 0.35;
            const leaf: number[] = [s.bx, fy, s.bz, s.bx + Math.cos(a) * 0.1, fy + 0.12, s.bz + Math.sin(a) * 0.1,
                s.bx + Math.cos(a) * 0.2, fy + 0.08, s.bz + Math.sin(a) * 0.2];
            solidRibbon(c, leaf, [0.008, 0.006, 0.0], 0.0, r.next());
        }
    }
}

function cards(c: Clump, seed: int, cell: int, count: int, radius: number, width: number, height: number, span: number) {
    const r = new Rng(seed);
    const rect = grassRect(cell);
    for (let i = 0; i < count; i++) {
        const p = inDisc(r, radius, i, count);
        const h = height * r.range(0.86, 1.14);
        const u0 = r.range(0.0, 1.0 - span);
        const du = rect[2] - rect[0];
        const sub: number[] = [rect[0] + du * u0, rect[1], rect[0] + du * (u0 + span), rect[3]];
        c.ribbon([p[0], -0.04, p[1], p[0], h, p[1]], [width / 2.0, width / 2.0], 3.0, r.next(), sub, false, 1.0, 0.0);
    }
}

function blades(c: Clump, r: Rng, count: int, radius: number, segments: int, width: number) {
    for (let i = 0; i < count; i++) {
        const base = inDisc(r, radius, i, count);
        const out = Math.atan2(base[1], base[0]) + r.range(-1.2, 1.2);
        const height = 0.26 + Math.pow(r.next(), 0.9) * 0.74;
        const lean = r.range(0.05, 0.42) * (1.2 - height * 0.4);
        const pts = curvePts(base[0], base[1], height, Math.cos(out), Math.sin(out), lean, segments, 2.2);
        const w = width * r.range(0.7, 1.3);
        const widths: number[] = [];
        for (let k = 0; k <= segments; k++) {
            widths.push(k == segments ? 0.0 : w * (1.0 - 0.45 * (k / segments)));
        }
        solidRibbon(c, pts, widths, 0.0, r.next());
    }
}

function seedStems(c: Clump, r: Rng, count: int, radius: number, headWidth: number, headLength: number, stemWidth: number) {
    for (let i = 0; i < count; i++) {
        const base = inDisc(r, radius, i, count);
        const a = r.range(0.0, 6.283);
        const dx = Math.cos(a);
        const dz = Math.sin(a);
        const height = r.range(0.72, 1.12);
        const lean = r.range(0.04, 0.24);
        const pts = curvePts(base[0], base[1], height, dx, dz, lean, 2, 2.0);
        const rnd = r.next();
        solidRibbon(c, pts, [stemWidth, stemWidth * 0.85, stemWidth * 0.7], 0.0, rnd);
        const kind: int = Math.floor(r.range(0.0, 3.999)) % 3;
        const len = headLength * r.range(0.8, 1.2);
        const droop = r.range(0.15, 1.1);
        const axis = earAxis(pts[6], pts[7], pts[8], dx, dz, len, droop, 2, 0.15);
        cellRibbon(c, axis, [headWidth * 0.9, headWidth, headWidth * 0.9], 1.0, rnd, GRASS_SEED + kind);
    }
}

function grassNear(stems: Clump, heads: Clump) {
    const r = new Rng(41);
    blades(stems, r, 30, 0.2, 3, 0.0055);
    seedStems(heads, r, 4, 0.15, 0.03, 0.17, 0.0022);
}

function grassMid(c: Clump) {
    const r = new Rng(47);
    blades(c, r, 17, 0.38, 2, 0.0105);
    seedStems(c, r, 3, 0.3, 0.045, 0.2, 0.0042);
}

function flowers(c: Clump, seed: int, count: int, radius: number, head: number, leaves: int) {
    const r = new Rng(seed);
    for (let i = 0; i < count; i++) {
        const base = inDisc(r, radius, i, count);
        const a = r.range(0.0, 6.283);
        const height = r.range(0.55, 1.0);
        const lean = r.range(0.02, 0.14);
        const pts = curvePts(base[0], base[1], height, Math.cos(a), Math.sin(a), lean, 2, 2.0);
        const rnd = r.next();
        solidRibbon(c, pts, [0.0032, 0.0028, 0.0022], 0.0, rnd);
        c.head(pts[6], pts[7], pts[8], head * r.range(0.72, 1.25), rnd, grassRect(GRASS_FLOWER));
    }
    blades(c, r, leaves, radius, 2, 0.008);
}

// A stand of reeds, in metres: arching blades, feathery plumes and a few brown cat's-tails.
function reedClump(c: Clump) {
    const r = new Rng(67);
    for (let i = 0; i < 22; i++) {
        const base = inDisc(r, 0.5, i, 22);
        const a = r.range(0.0, 6.283);
        const height = r.range(0.75, 1.65);
        const lean = r.range(0.06, 0.55);
        const pts = curvePts(base[0], base[1], height, Math.cos(a), Math.sin(a), lean, 3, 2.4);
        const w = r.range(0.007, 0.013);
        solidRibbon(c, pts, [w, w * 0.9, w * 0.62, 0.0], 0.0, r.next());
    }
    for (let i = 0; i < 7; i++) {
        const base = inDisc(r, 0.42, i, 7);
        const a = r.range(0.0, 6.283);
        const dx = Math.cos(a);
        const dz = Math.sin(a);
        const height = r.range(1.35, 1.9);
        const lean = r.range(0.04, 0.2);
        const pts = curvePts(base[0], base[1], height, dx, dz, lean, 2, 2.0);
        const cattail = i > 4;
        const rnd = cattail ? r.range(0.82, 0.98) : r.range(0.05, 0.68);
        solidRibbon(c, pts, [0.0055, 0.0045, 0.0035], 0.0, rnd * 0.7);
        const droop = cattail ? 0.1 : r.range(0.4, 1.3);
        const axis = earAxis(pts[6], pts[7], pts[8], dx, dz, cattail ? 0.24 : 0.36, droop, 2, 0.08);
        const half = cattail ? 0.032 : 0.07;
        cellRibbon(c, axis, [half, half * 1.05, half], 1.0, rnd, GRASS_SEED + (cattail ? 0 : 3));
    }
}

// Where a clump's mesh sits in the shared buffers.
@final
class GrassRange {
    constructor(public firstIndex: int, public indexCount: int) {
    }
}

// ------------------------------------------------------------------ the ground strip (chunk.js's buildGround)

// Height, crop masks and colour on a regular strip along the line: a = (height on the drawn terrain,
// wheat, grass, field kind + tint), b = (ground colour, baked skyline tangent); rows = the line's x per row.
@final
class GroundStrip {
    a: f32[] = [];
    b: f32[] = [];
    rows: f32[] = [];
}

function buildGround(world: World, index: int, mesh: TerrainMesh): GroundStrip {
    const terrain = world.terrain;
    const track = world.track;
    const z0 = index * CHUNK_LEN;
    const out = new GroundSample();
    const step = (2.0 * GRASS_HALF_D) / (GRASS_COLS - 1);
    // Heights first, with one ghost row each side, so every sample gets its true slope.
    const heights: number[] = [];
    for (let j = -1; j <= GRASS_ROWS; j++) {
        const z = z0 + j * GRASS_ROW_STEP;
        const cx = track.X(z);
        for (let i = 0; i < GRASS_COLS; i++) {
            heights.push(terrain.height(cx - GRASS_HALF_D + i * step, z, true));
        }
    }
    // Plants stand on the drawn terrain triangles rather than the analytic height (grass.js's addChunk).
    const drawn = new TerrainHeights(mesh);
    const strip = new GroundStrip();
    for (let j = 0; j < GRASS_ROWS; j++) {
        const z = z0 + j * GRASS_ROW_STEP;
        const zl = j * GRASS_ROW_STEP;
        const cx = track.X(z);
        const drift = track.slopeX(z);
        const biome = terrain.biomeAt(z);
        const state = terrain.lineStateAt(z);
        strip.rows.push(<f32>cx);
        for (let i = 0; i < GRASS_COLS; i++) {
            const d = -GRASS_HALF_D + i * step;
            const x = cx + d;
            const row = (j + 1) * GRASS_COLS;
            const h = heights[row + i];
            const il: int = Math.max(0, i - 1);
            const ir: int = Math.min(GRASS_COLS - 1, i + 1);
            const gx = (heights[row + ir] - heights[row + il]) / ((ir - il) * step);
            // Rows follow the curving line, so take the sideways drift back out of the along-line difference.
            const gz = (heights[row + GRASS_COLS + i] - heights[row - GRASS_COLS + i]) / (2.0 * GRASS_ROW_STEP) - gx * drift;
            const forest = terrain.materialAt(x, z, h, 1.0 / Math.sqrt(1.0 + gx * gx + gz * gz), d, biome, out);
            let wheat = out.w[1];
            let grass = out.w[0];
            const level = terrain.waterLevelAt(x, z);
            if (level != NO_WATER && h < level + 0.3) {
                wheat = 0.0;
                grass = 0.0;
            }
            if (Math.abs(d) < 3.4 && state == LINE_GROUND) {
                wheat = 0.0;
                grass = 0.0;
            }
            // Thin ground cover survives under trees; tall crops do not.
            grass = Math.max(grass, forest * 0.22) * (1.0 - out.e[2]);
            wheat *= (1.0 - out.e[2]) * (1.0 - smoothstep(0.1, 0.45, forest));
            const fld = terrain.fieldAt(x, z);
            strip.a.push(<f32>drawn.height(mesh, d, zl));
            strip.a.push(<f32>wheat);
            strip.a.push(<f32>grass);
            strip.a.push(<f32>(fld.kind + Math.min(0.99, fld.tint)));
            strip.b.push(<f32>out.color[0]);
            strip.b.push(<f32>out.color[1]);
            strip.b.push(<f32>out.color[2]);
            strip.b.push(<f32>drawn.horizon(mesh, d, zl));
        }
    }
    return strip;
}

@final
class GrassChunk {
    strip: GroundStrip | null = null;

    // the chunk's terrain mesh, shared with its owner (the example) and the train
    constructor(public index: int, public mesh: Shared<TerrainMesh>) {
    }
}

// A water body's reed clumps: x, y, z (true), scale, yaw per clump.
@final
class ReedBed {
    constructor(public segIndex: int, public data: number[]) {
    }
}

@final
export class GrassRenderer {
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

    private ranges: GrassRange[] = [];
    private reedRange: GrassRange;

    private vs: ShaderHandle;
    private ps: ShaderHandle;
    private alphaPS: ShaderHandle;
    private reedVS: ShaderHandle;
    private reedPS: ShaderHandle;
    private inputLayout: InputLayoutHandle;
    private reedLayout: InputLayoutHandle;
    private drawLayout: BindingLayoutHandle;
    private drawSet: BindingSet;
    private placeSet: BindingSet;
    private placePipeline: ComputePipelineHandle;
    private finalizePipeline: ComputePipelineHandle;

    private vertexBuffer: BufferHandle;
    private indexBuffer: BufferHandle;
    private groundA: BufferHandle;
    private groundB: BufferHandle;
    private rowBuffer: BufferHandle;
    private slotBuffer: BufferHandle;
    private recordBuffer: BufferHandle;
    private counterBuffer: BufferHandle;
    private argsBuffer: BufferHandle;
    private globalsBuffer: BufferHandle;
    private reedBuffer: BufferHandle;
    private atlas: TextureHandle;

    private pipeline: GraphicsPipelineHandle | null = null;
    private alphaPipeline: GraphicsPipelineHandle | null = null;
    private reedPipeline: GraphicsPipelineHandle | null = null;

    private chunks: GrassChunk[] = [];
    private inWindow: int[] = [];
    private first = true;
    private bucketOffsets: int[] = [];
    private zeros: int[] = [];
    private slotInfo: f32[] = [];
    private globals: f32[] = [];
    private push: int[] = [0, 0, 0, 0];

    private beds: ReedBed[] = [];
    private reedLastX = 0.0;
    private reedLastZ = 1e30;
    private reedBaseZ = 0.0;
    private reedCount: int = 0;
    private reedInstances: f32[] = [];
    private reedArgs: int[] = [0];

    constructor(app: App, world: Shared<World>) {
        this.app = app;
        this.world = world;
        let total = 0;
        for (let b = 0; b < GRASS_BUCKETS; b++) {
            this.bucketOffsets.push(total);
            total += GRASS_CAPS[b];
            this.zeros.push(0);
        }
        for (let i = 0; i < GRASS_WINDOW; i++) {
            this.inWindow.push(-1000000);
        }
        for (let i = 0; i < GRASS_WINDOW * 4; i++) {
            this.slotInfo.push(<f32>-1e6);
        }
        for (let i = 0; i < GRASS_GLOBAL_FLOATS; i++) {
            this.globals.push(<f32>0.0);
        }
        this.reedRange = new GrassRange(0, 0);
    }

    // The clump meshes, the atlas and everything the placement and drawing use. sceneGlobals is
    // golden_line.hlsl's Globals (b0); noise, slopes and sky harmonics its t0 .. t2.
    init(sceneGlobals: BufferHandle, noise: TextureHandle, slopes: TextureHandle, sh: BufferHandle): boolean {
        const app = this.app;
        const file = "golden_line_grass.hlsl";
        this.vs = app.createShader(file, "grass_vs", ShaderType.Vertex);
        this.ps = app.createShader(file, "grass_ps", ShaderType.Pixel);
        this.alphaPS = app.createShader(file, "grass_alpha_ps", ShaderType.Pixel);
        this.reedVS = app.createShader(file, "reed_vs", ShaderType.Vertex);
        this.reedPS = app.createShader(file, "reed_ps", ShaderType.Pixel);
        const placeCS = app.createShaderWithDefine(file, "place_cs", ShaderType.Compute, "GRASS_PLACE", "1");
        const finalizeCS = app.createShaderWithDefine(file, "finalize_cs", ShaderType.Compute, "GRASS_PLACE", "1");
        if (!this.vs || !this.ps || !this.alphaPS || !this.reedVS || !this.reedPS || !placeCS || !finalizeCS) {
            return false;
        }

        const stride = GRASS_VERTEX_FLOATS * 4;
        const layoutDesc = InputLayoutDesc.create();
        layoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
        layoutDesc.addVertexAttribute("TANGENT", Format.RGB32_FLOAT, 12, 0, stride);
        layoutDesc.addVertexAttribute("BLADE", Format.RGBA32_FLOAT, 24, 0, stride);
        layoutDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 40, 0, stride);
        this.inputLayout = app.createInputLayout(layoutDesc, this.vs);
        const reedLayoutDesc = InputLayoutDesc.create();
        reedLayoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
        reedLayoutDesc.addVertexAttribute("BLADE", Format.RGBA32_FLOAT, 24, 0, stride);
        reedLayoutDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 40, 0, stride);
        this.reedLayout = app.createInputLayout(reedLayoutDesc, this.reedVS);

        // The clumps, in draw order (grass.js's draws), then the reeds.
        const wnStems = new Clump();
        const wnHeads = new Clump();
        wheatNear(wnStems, wnHeads);
        const gnStems = new Clump();
        const gnHeads = new Clump();
        grassNear(gnStems, gnHeads);
        const flowersNear = new Clump();
        flowers(flowersNear, 53, 9, 0.22, 0.027, 8);
        const wm = new Clump();
        wheatMid(wm);
        const gm = new Clump();
        grassMid(gm);
        const flowersMid = new Clump();
        flowers(flowersMid, 59, 8, 0.34, 0.038, 4);
        const wf = new Clump();
        cards(wf, 31, GRASS_WHEAT_CARD, 4, 0.72, 1.05, 1.04, 0.27);
        const gf = new Clump();
        cards(gf, 37, GRASS_GRASS_CARD, 5, 0.76, 0.92, 1.02, 0.22);
        const reeds = new Clump();
        reedClump(reeds);
        const clumps: Clump[] = [wnStems, wnHeads, gnStems, gnHeads, flowersNear, wm, gm, flowersMid, wf, gf];
        const vertices: f32[] = [];
        const indices: int[] = [];
        for (const c of clumps) {
            this.ranges.push(GrassRenderer.append(c, vertices, indices));
        }
        this.reedRange = GrassRenderer.append(reeds, vertices, indices);

        // The draws' fixed arguments; the placement writes their instance counts (the CPU the reeds').
        const args: int[] = [];
        for (let d = 0; d <= GRASS_DRAWS; d++) {
            const range = d < GRASS_DRAWS ? this.ranges[d] : this.reedRange;
            args.push(range.indexCount);
            args.push(0);
            args.push(range.firstIndex);
            args.push(0);
            args.push(0);
        }

        const atlasLevels = grassChain();
        const commandList = app.createCommandList();
        commandList.open();
        this.vertexBuffer = app.createStaticRawVertexBuffer(commandList, Ref(vertices[0]), vertices.length * 4, "GrassVertices");
        this.indexBuffer = app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, "GrassIndices");
        this.atlas = GrassRenderer.upload(app, commandList, atlasLevels, "GrassAtlas");
        this.argsBuffer = app.createDrawIndexedIndirectBuffer(GRASS_DRAWS + 1, "GrassDraws");
        commandList.writeBuffer(this.argsBuffer, Ref(args[0]), args.length * 4);
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();
        app.releaseResource(commandList.handle);

        const clamp = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Clamp, 0.0, 0.0, 1000.0, 4.0);
        const wrap = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Wrap, 0.0, 0.0, 1000.0, 4.0);

        this.groundA = app.createStructuredBuffer(16, GRASS_WINDOW * GRASS_TEXELS, "GrassGroundA");
        this.groundB = app.createStructuredBuffer(16, GRASS_WINDOW * GRASS_TEXELS, "GrassGroundB");
        this.rowBuffer = app.createStructuredBuffer(4, GRASS_WINDOW * GRASS_ROWS, "GrassRows");
        this.slotBuffer = app.createStructuredBuffer(16, GRASS_WINDOW, "GrassSlots");
        let total = 0;
        for (let b = 0; b < GRASS_BUCKETS; b++) {
            total += GRASS_CAPS[b];
        }
        this.recordBuffer = app.createRWStructuredBuffer(16, total * 4, "GrassRecords");
        this.counterBuffer = app.createRWStructuredBuffer(4, GRASS_BUCKETS, "GrassCounters");
        this.globalsBuffer = app.createVolatileConstantBuffer(GRASS_GLOBAL_FLOATS * 4, "GrassGlobals");
        this.reedBuffer = app.createStructuredBuffer(16, REED_CAPACITY * 2, "Reeds");
        for (let i = 0; i < REED_CAPACITY * 8; i++) {
            this.reedInstances.push(<f32>0.0);
        }

        const placeLayoutDesc = BindingLayoutDesc.create();
        placeLayoutDesc.layoutVolatileConstantBuffer(2);
        placeLayoutDesc.layoutTextureSRV(0);
        placeLayoutDesc.layoutStructuredBufferSRV(3);
        placeLayoutDesc.layoutStructuredBufferSRV(4);
        placeLayoutDesc.layoutStructuredBufferSRV(5);
        placeLayoutDesc.layoutStructuredBufferSRV(6);
        placeLayoutDesc.layoutStructuredBufferUAV(0);
        placeLayoutDesc.layoutStructuredBufferUAV(1);
        placeLayoutDesc.layoutRawBufferUAV(2);
        placeLayoutDesc.layoutSampler(0);
        const placeLayout = app.createBindingLayout(placeLayoutDesc, ShaderType.Compute);
        const placeSetDesc = BindingSetDesc.create();
        placeSetDesc.bindEntireConstantBuffer(2, this.globalsBuffer);
        placeSetDesc.bindTextureSRV(0, noise);
        placeSetDesc.bindStructuredBufferSRV(3, this.groundA);
        placeSetDesc.bindStructuredBufferSRV(4, this.groundB);
        placeSetDesc.bindStructuredBufferSRV(5, this.rowBuffer);
        placeSetDesc.bindStructuredBufferSRV(6, this.slotBuffer);
        placeSetDesc.bindStructuredBufferUAV(0, this.recordBuffer);
        placeSetDesc.bindStructuredBufferUAV(1, this.counterBuffer);
        placeSetDesc.bindRawBufferUAV(2, this.argsBuffer);
        placeSetDesc.bindSampler(0, wrap);
        this.placeSet = app.createBindingSetForLayout(placeSetDesc, placeLayout);
        this.placePipeline = app.createComputePipelineWithLayout(placeCS, placeLayout);
        this.finalizePipeline = app.createComputePipelineWithLayout(finalizeCS, placeLayout);

        const drawLayoutDesc = BindingLayoutDesc.create();
        drawLayoutDesc.layoutVolatileConstantBuffer(0);
        drawLayoutDesc.layoutPushConstants(1, 16);
        drawLayoutDesc.layoutVolatileConstantBuffer(2);
        drawLayoutDesc.layoutTextureSRV(0);
        drawLayoutDesc.layoutTextureSRV(1);
        drawLayoutDesc.layoutStructuredBufferSRV(2);
        drawLayoutDesc.layoutStructuredBufferSRV(7);
        drawLayoutDesc.layoutTextureSRV(8);
        drawLayoutDesc.layoutStructuredBufferSRV(9);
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
        drawSetDesc.bindStructuredBufferSRV(7, this.recordBuffer);
        drawSetDesc.bindTextureSRV(8, this.atlas);
        drawSetDesc.bindStructuredBufferSRV(9, this.reedBuffer);
        drawSetDesc.bindSampler(0, wrap);
        drawSetDesc.bindSampler(1, clamp);
        this.drawSet = app.createBindingSetForLayout(drawSetDesc, this.drawLayout);
        app.releaseResources([placeCS, finalizeCS]);
        return true;
    }

    private static append(c: Clump, vertices: f32[], indices: int[]): GrassRange {
        const base: int = vertices.length / GRASS_VERTEX_FLOATS;
        for (const v of c.v) {
            vertices.push(<f32>v);
        }
        const first = indices.length;
        for (const i of c.idx) {
            indices.push(base + i);
        }
        return new GrassRange(first, c.idx.length);
    }

    private static upload(app: App, commandList: CommandList, levels: MipLevel[], name: string): TextureHandle {
        const texture = app.createTextureWithLevels(levels[0].width, levels[0].height, levels.length, Format.RGBA8_UNORM, name);
        for (let level = 0; level < levels.length; level++) {
            const lv = levels[level];
            commandList.writeTextureLevel(texture, level, Ref(lv.data[0]), lv.width * 4);
        }
        return texture;
    }

    // The pipelines that draw into the scene's framebuffer (made again when it is).
    createPipelines(framebuffer: FramebufferHandle) {
        const app = this.app;
        const desc = GraphicsPipelineDesc.create(this.vs, this.ps);
        desc.setInputLayout(this.inputLayout);
        desc.addBindingLayout(this.drawLayout);
        desc.addBindingLayout(this.shadowLayout);
        desc.setDepthState(1, 1, ComparisonFunc.Greater);
        desc.setRasterState(CullMode.None, FillMode.Solid, 0);
        this.pipeline = app.createGraphicsPipelineFromDesc(desc, framebuffer);
        const alphaDesc = GraphicsPipelineDesc.create(this.vs, this.alphaPS);
        alphaDesc.setInputLayout(this.inputLayout);
        alphaDesc.addBindingLayout(this.drawLayout);
        alphaDesc.addBindingLayout(this.shadowLayout);
        alphaDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        alphaDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        this.alphaPipeline = app.createGraphicsPipelineFromDesc(alphaDesc, framebuffer);
        const reedDesc = GraphicsPipelineDesc.create(this.reedVS, this.reedPS);
        reedDesc.setInputLayout(this.reedLayout);
        reedDesc.addBindingLayout(this.drawLayout);
        reedDesc.addBindingLayout(this.shadowLayout);
        reedDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        reedDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        this.reedPipeline = app.createGraphicsPipelineFromDesc(reedDesc, framebuffer);
    }

    releasePipelines() {
        this.app.releaseResources([this.pipeline, this.alphaPipeline, this.reedPipeline]);
        this.pipeline = null;
        this.alphaPipeline = null;
        this.reedPipeline = null;
    }

    // A chunk's terrain mesh: its ground strip is built when it first enters the window.
    addChunk(index: int, mesh: Shared<TerrainMesh>) {
        this.removeChunk(index);
        this.chunks.push(new GrassChunk(index, mesh));
    }

    removeChunk(index: int) {
        // The other chunks stay, in order, compacted in place.
        const chunks = this.chunks;
        let keptCount = 0;
        for (let i = 0; i < chunks.length; i++) {
            if (chunks[i].index != index) {
                if (keptCount != i) {
                    [chunks[keptCount], chunks[i]] = [chunks[i], chunks[keptCount]];
                }
                keptCount++;
            }
        }
        while (chunks.length > keptCount) {
            chunks.pop();
        }
        const slot = ((index % GRASS_WINDOW) + GRASS_WINDOW) % GRASS_WINDOW;
        if (this.inWindow[slot] == index) {
            this.inWindow[slot] = -1000000;
            this.slotInfo[slot * 4] = <f32>-1e6;
        }
    }

    // A water body's source grid: its reed beds (reeds.js's addSegment).
    addWater(src: WaterSource) {
        this.dropWater(src.segIndex);
        if (src.indices.length == 0) {
            return;
        }
        const world = this.world.value;
        const rand = new Rng(toInt32(src.seed) ^ 0x5eed);
        const position = src.position;
        const depth = src.depth;
        const indices = src.indices;
        const zRef = src.zRef;
        const out: number[] = [];
        // Walk the water grid's quads that straddle the shore and drop clumps in the shallows.
        for (let k = 0; k + 5 < indices.length && out.length < REED_PER_SEGMENT * 5; k += 6) {
            const a = indices[k];
            const b = indices[k + 1];
            const c = indices[k + 2];
            const d = indices[k + 5];
            const da = toF32(depth[a]);
            const db = toF32(depth[b]);
            const dc = toF32(depth[c]);
            const dd = toF32(depth[d]);
            const lo = Math.min(Math.min(da, db), Math.min(dc, dd));
            const hi = Math.max(Math.max(da, db), Math.max(dc, dd));
            if (lo > 0.45 || hi < -0.2) {
                continue;
            }
            const cx = toF32(position[a * 3]);
            const cz = toF32(position[a * 3 + 2]) + zRef;
            const bed = world.noise.noise2(cx / 31.0 + 3.3, cz / 31.0);
            if (bed < -0.3) {
                continue;
            }
            const tries: int = Math.max(1, Math.round(10.0 + bed * 22.0));
            for (let n = 0; n < tries; n++) {
                const u = rand.next();
                const v = rand.next();
                const deep = (da * (1.0 - u) + dc * u) * (1.0 - v) + (db * (1.0 - u) + dd * u) * v;
                if (deep < -0.22 || deep > 0.5) {
                    continue;
                }
                const x = (toF32(position[a * 3]) * (1.0 - u) + toF32(position[c * 3]) * u) * (1.0 - v)
                    + (toF32(position[b * 3]) * (1.0 - u) + toF32(position[d * 3]) * u) * v;
                const z = (toF32(position[a * 3 + 2]) * (1.0 - u) + toF32(position[c * 3 + 2]) * u) * (1.0 - v)
                    + (toF32(position[b * 3 + 2]) * (1.0 - u) + toF32(position[d * 3 + 2]) * u) * v + zRef;
                if (Math.abs(x - world.track.X(z)) < 9.0) {
                    continue;
                }
                const y = toF32(position[a * 3 + 1]) - Math.max(deep, -0.05) - 0.08;
                out.push(x);
                out.push(y);
                out.push(z);
                out.push(0.7 + rand.next() * 0.6 + Math.max(0.0, bed) * 0.45);
                out.push(rand.next() * 6.283);
            }
        }
        if (out.length > 0) {
            this.beds.push(new ReedBed(src.segIndex, out));
        }
        this.reedLastZ = 1e30;
    }

    dropWater(segIndex: int) {
        // The other beds stay, in order, compacted in place.
        const beds = this.beds;
        let keptCount = 0;
        for (let i = 0; i < beds.length; i++) {
            if (beds[i].segIndex != segIndex) {
                if (keptCount != i) {
                    [beds[keptCount], beds[i]] = [beds[i], beds[keptCount]];
                }
                keptCount++;
            }
        }
        if (keptCount != beds.length) {
            this.reedLastZ = 1e30;
        }
        while (beds.length > keptCount) {
            beds.pop();
        }
    }

    // Keeps the chunks around the camera resident; `budget` limits uploads per frame (grass.js's slide).
    private slide(commandList: CommandList, cameraZ: number, budget: int) {
        const centre: int = Math.floor(cameraZ / CHUNK_LEN);
        const offsets: int[] = [0, 1, -1, 2, -2, 3, -3, 4];
        let done = 0;
        for (let k = 0; k < offsets.length; k++) {
            const index = centre + offsets[k];
            const slot = ((index % GRASS_WINDOW) + GRASS_WINDOW) % GRASS_WINDOW;
            if (this.inWindow[slot] == index) {
                continue;
            }
            // an index into chunks (-1: none); the last one with the index, as before
            let chunk = -1;
            for (let ci = 0; ci < this.chunks.length; ci++) {
                if (this.chunks[ci].index == index) {
                    chunk = ci;
                }
            }
            if (chunk < 0) {
                this.inWindow[slot] = -1000000;
                this.slotInfo[slot * 4] = <f32>-1e6;
                continue;
            }
            if (done >= budget) {
                break;
            }
            const c = this.chunks[chunk];
            if (!c.strip) {
                c.strip = buildGround(this.world.value, c.index, c.mesh.value);
            }
            const strip = c.strip as GroundStrip;
            commandList.writeBufferAt(this.groundA, slot * GRASS_TEXELS * 16, Ref(strip.a[0]), GRASS_TEXELS * 16);
            commandList.writeBufferAt(this.groundB, slot * GRASS_TEXELS * 16, Ref(strip.b[0]), GRASS_TEXELS * 16);
            commandList.writeBufferAt(this.rowBuffer, slot * GRASS_ROWS * 4, Ref(strip.rows[0]), GRASS_ROWS * 4);
            this.inWindow[slot] = index;
            this.slotInfo[slot * 4] = <f32>index;
            done++;
        }
    }

    // Places the frame's grass, wheat and flowers and refreshes the reeds. worldToClip is golden_line.hlsl's
    // (by rows, render space); the camera in render space, cameraZ its true z; time in seconds; `all`
    // uploads every missing ground strip at once (the first frame, tests).
    update(commandList: CommandList, originZ: number, worldToClip: f32[], cx: number, cy: number, cz: number, time: number, all: boolean) {
        const cameraZ = cz + originZ;
        this.slide(commandList, cameraZ, this.first || all ? GRASS_WINDOW : 1);
        this.first = false;

        const g = this.globals;
        frustumPlanes(worldToClip, g);
        g[24] = <f32>cx;
        g[25] = <f32>cy;
        g[26] = <f32>cz;
        g[27] = <f32>this.world.value.terrain.height(cx, cameraZ, false);
        const spacing: number[] = [0.32, 0.64, 1.28];
        for (let r = 0; r < 3; r++) {
            g[28 + r * 2] = <f32>Math.floor(cx / spacing[r]);
            g[29 + r * 2] = <f32>Math.floor(cz / spacing[r]);
            g[36 + r] = <f32>Math.round(originZ / spacing[r]);
        }
        g[34] = <f32>(((originZ % CHUNK_LEN) + CHUNK_LEN) % CHUNK_LEN);
        g[35] = <f32>Math.floor(originZ / CHUNK_LEN);
        g[39] = <f32>1.0;
        const wl = Math.sqrt(0.86 * 0.86 + 0.51 * 0.51);
        g[40] = <f32>(0.86 / wl);
        g[41] = <f32>(0.51 / wl);
        g[42] = <f32>(time % 4096.0);
        g[43] = <f32>1.0;

        this.updateReeds(commandList, cx, cameraZ, all);
        g[44] = <f32>(this.reedBaseZ - originZ);

        commandList.writeBuffer(this.slotBuffer, Ref(this.slotInfo[0]), GRASS_WINDOW * 16);
        commandList.writeBuffer(this.counterBuffer, Ref(this.zeros[0]), GRASS_BUCKETS * 4);
        commandList.writeBuffer(this.globalsBuffer, Ref(g[0]), GRASS_GLOBAL_FLOATS * 4);
        commandList.dispatch(this.placePipeline, this.placeSet, (GRASS_CANDIDATES + 63) / 64, 1, 1);
        commandList.dispatch(this.finalizePipeline, this.placeSet, 1, 1, 1);
    }

    // The reed clumps near the camera, refreshed only after it has moved a few metres (reeds.js's update).
    private updateReeds(commandList: CommandList, camX: number, camZ: number, all: boolean) {
        if (hypot2(camX - this.reedLastX, camZ - this.reedLastZ) <= 7.0 && !all) {
            return;
        }
        this.reedLastX = camX;
        this.reedLastZ = camZ;
        this.reedBaseZ = Math.round(camZ / 256.0) * 256.0;
        const out = this.reedInstances;
        let count = 0;
        // Three passes, near first, so a full pool never drops the clumps closest to the camera.
        const bandMin: number[] = [0.0, 90.0, 190.0];
        const bandMax: number[] = [90.0, 190.0, REED_REACH];
        const bandStride: int[] = [1, 1, 3];
        for (let band = 0; band < 3; band++) {
            const stride = bandStride[band];
            for (let b = 0; b < this.beds.length; b++) {
                const bed = this.beds[b].data;
                // far off, one clump in three, drawn broader: enough to rim the farther shore
                for (let o = 0; o < bed.length && count < REED_CAPACITY; o += 5 * stride) {
                    const dist = hypot2(bed[o] - camX, bed[o + 2] - camZ);
                    if (dist < bandMin[band] || dist >= bandMax[band]) {
                        continue;
                    }
                    const thin = stride > 1 ? 2.1 : dist > 120.0 ? 1.18 : 1.0;
                    const k = count * 8;
                    out[k] = <f32>bed[o];
                    out[k + 1] = <f32>bed[o + 1];
                    out[k + 2] = <f32>(bed[o + 2] - this.reedBaseZ);
                    out[k + 3] = <f32>(bed[o + 3] * thin);
                    out[k + 4] = <f32>bed[o + 3];
                    out[k + 5] = <f32>bed[o + 4];
                    count++;
                }
            }
        }
        this.reedCount = count;
        if (count > 0) {
            commandList.writeBuffer(this.reedBuffer, Ref(out[0]), count * 32);
        }
        this.reedArgs[0] = count;
        commandList.writeBufferAt(this.argsBuffer, REED_DRAW * 20 + 4, Ref(this.reedArgs[0]), 4);
    }

    // The frame's grass and reeds (never in the water's mirror: grass.js's NO_REFLECT layer).
    draw(frame: Frame, framebuffer: FramebufferHandle) {
        const opaque = this.pipeline;
        const alpha = this.alphaPipeline;
        const reed = this.reedPipeline;
        if (!opaque || !alpha || !reed) {
            return;
        }
        // grass.js's render orders: near stems, near heads, the middle ring, the far ring.
        this.begin(frame, opaque, framebuffer);
        this.drawOne(frame, 0);
        this.drawOne(frame, 2);
        this.begin(frame, alpha, framebuffer);
        for (let d = 0; d < GRASS_DRAWS; d++) {
            if (GRASS_DRAW_ALPHA[d] != 0) {
                this.drawOne(frame, d);
            }
        }
        if (this.reedCount > 0) {
            this.begin(frame, reed, framebuffer);
            this.push[0] = 0;
            this.push[1] = 0;
            this.push[2] = 0;
            this.push[3] = 0;
            frame.drawIndexedIndirectWithPushConstants(REED_DRAW * 20, 1, Ref(this.push[0]), 16);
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

    private drawOne(frame: Frame, d: int) {
        this.push[0] = this.bucketOffsets[GRASS_DRAW_BUCKET[d]];
        this.push[1] = GRASS_DRAW_TYPE[d];
        this.push[2] = GRASS_DRAW_RING[d];
        this.push[3] = GRASS_DRAW_ALPHA[d];
        frame.drawIndexedIndirectWithPushConstants(d * 20, 1, Ref(this.push[0]), 16);
    }
}
