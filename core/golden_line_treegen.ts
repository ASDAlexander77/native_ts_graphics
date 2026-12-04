// golden-line's tree prototypes (src/vegetation/treegen.js), ported to tslang.
// golden-line (MIT): see examples/golden_line.ts.
//
// Each prototype is grown once as tubes (trunk and limbs) and foliage cards, then emitted as a near
// mesh (bark and leaves apart) and a mid mesh (one merged mesh with fewer, larger cards), plus the
// shadow casters: opaque toothed polygons for the first three cascades (caster, casterFar, casterCoarse;
// same five vertex streams as the other meshes) and a flat outline for the last (silhouette, positions
// only). The vector maths follows three.js's Vector3 operation for operation, so the meshes match the
// original's.

import { Rng, smoothstep, hypot2, hypot3 } from "./golden_line_world";

// Foliage atlas cells (textures.js's LEAF).
export const LEAF_OAK_A: int = 0;
export const LEAF_OAK_B: int = 1;
export const LEAF_BEECH: int = 2;
export const LEAF_SPRUCE_A: int = 3;
export const LEAF_SPRUCE_B: int = 4;
export const LEAF_PINE_A: int = 5;
export const LEAF_PINE_B: int = 6;
export const LEAF_POPLAR: int = 7;
export const LEAF_BIRCH: int = 8;
export const LEAF_BUSH_A: int = 9;
export const LEAF_BUSH_B: int = 10;
export const LEAF_BRACKEN: int = 11;
export const LEAF_SPRUCE_TOP: int = 12;
export const LEAF_DENSE: int = 13;
export const LEAF_BARK: int = 14;

export const FOLIAGE_CELL: int = 512;
export const FOLIAGE_GRID: int = 4;

// UV rectangle [u0, v0, u1, v1] of a foliage cell, inset to stop bleeding. v grows downward.
export function leafRect(cell: int): number[] {
    const pad = 5.0 / (FOLIAGE_CELL * FOLIAGE_GRID);
    const cx: int = cell % FOLIAGE_GRID;
    const cy: int = Math.floor(cell / FOLIAGE_GRID);
    return [cx / FOLIAGE_GRID + pad, cy / FOLIAGE_GRID + pad, (cx + 1) / FOLIAGE_GRID - pad, (cy + 1) / FOLIAGE_GRID - pad];
}

// three.js's Vector3, the operations treegen uses, with the same arithmetic.
@final
export class Vec3 {
    constructor(public x: number, public y: number, public z: number) {
    }

    set(x: number, y: number, z: number): this {
        this.x = x;
        this.y = y;
        this.z = z;
        return this;
    }

    copy(v: Vec3): this {
        this.x = v.x;
        this.y = v.y;
        this.z = v.z;
        return this;
    }

    clone(): Vec3 {
        return new Vec3(this.x, this.y, this.z);
    }

    add(v: Vec3): this {
        this.x += v.x;
        this.y += v.y;
        this.z += v.z;
        return this;
    }

    sub(v: Vec3): this {
        this.x -= v.x;
        this.y -= v.y;
        this.z -= v.z;
        return this;
    }

    addScaledVector(v: Vec3, s: number): this {
        this.x += v.x * s;
        this.y += v.y * s;
        this.z += v.z * s;
        return this;
    }

    multiplyScalar(s: number): this {
        this.x *= s;
        this.y *= s;
        this.z *= s;
        return this;
    }

    negate(): this {
        this.x = -this.x;
        this.y = -this.y;
        this.z = -this.z;
        return this;
    }

    dot(v: Vec3): number {
        return this.x * v.x + this.y * v.y + this.z * v.z;
    }

    lengthSq(): number {
        return this.x * this.x + this.y * this.y + this.z * this.z;
    }

    length(): number {
        return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z);
    }

    normalize(): this {
        let l = this.length();
        if (l == 0.0) {
            l = 1.0;
        }
        this.multiplyScalar(1.0 / l);
        return this;
    }

    distanceTo(v: Vec3): number {
        const dx = this.x - v.x;
        const dy = this.y - v.y;
        const dz = this.z - v.z;
        return Math.sqrt(dx * dx + dy * dy + dz * dz);
    }

    lerp(v: Vec3, t: number): this {
        this.x += (v.x - this.x) * t;
        this.y += (v.y - this.y) * t;
        this.z += (v.z - this.z) * t;
        return this;
    }

    crossVectors(a: Vec3, b: Vec3): this {
        const ax = a.x;
        const ay = a.y;
        const az = a.z;
        const bx = b.x;
        const by = b.y;
        const bz = b.z;
        this.x = ay * bz - az * by;
        this.y = az * bx - ax * bz;
        this.z = ax * by - ay * bx;
        return this;
    }
}

function V(x: number, y: number, z: number): Vec3 {
    return new Vec3(x, y, z);
}

function V0(): Vec3 {
    return new Vec3(0.0, 0.0, 0.0);
}

const UP = new Vec3(0.0, 1.0, 0.0);

// One mesh's vertex streams: position 3, normal 3, uv 2, data 4, colour 3.
@final
export class Geo {
    pos: number[] = [];
    nor: number[] = [];
    uv: number[] = [];
    data: number[] = [];
    col: number[] = [];
    idx: int[] = [];
    n: int = 0;

    vert(p: Vec3, nrm: Vec3, u: number, v: number, d0: number, d1: number, d2: number, d3: number, c: number[]): int {
        this.pos.push(p.x);
        this.pos.push(p.y);
        this.pos.push(p.z);
        this.nor.push(nrm.x);
        this.nor.push(nrm.y);
        this.nor.push(nrm.z);
        this.uv.push(u);
        this.uv.push(v);
        this.data.push(d0);
        this.data.push(d1);
        this.data.push(d2);
        this.data.push(d3);
        this.col.push(c[0]);
        this.col.push(c[1]);
        this.col.push(c[2]);
        const index = this.n;
        this.n++;
        return index;
    }

    tri(a: int, b: int, c: int) {
        this.idx.push(a);
        this.idx.push(b);
        this.idx.push(c);
    }

    get triangles(): int {
        return this.idx.length / 3;
    }
}

@final
export class Tube {
    pts: Vec3[] = [];
    radii: number[] = [];
    level: int = 1;
}

@final
export class Crown {
    // outer: how much the crown's own shape turns the normals (0.62 unless a species says otherwise)
    @keeps("c", "r")
    constructor(public c: Vec3, public r: Vec3, public outer: number) {
    }
}

// A foliage card: centre, right and up axes, size, atlas cell, the clump it belongs to, colour jitter
// [hue, brightness, hand-over order], cup height share, ambient occlusion and flutter (< 0: from the corner).
@final
export class Card {
    cup = 0.17;
    ao = 1.0;
    flutter = -1.0;

    @keeps("c", "r", "u", "clump", "col")
    constructor(public c: Vec3, public r: Vec3, public u: Vec3, public w: number, public h: number, public cell: int,
        public clump: Vec3, public col: number[]) {
    }

    scaled(k: number): Card {
        // Copies of the vectors and the colour: the original card keeps its own (none of them changes after growth).
        const card = new Card(this.c.clone(), this.r.clone(), this.u.clone(), this.w * k, this.h * k, this.cell, this.clump.clone(),
            this.col.slice());
        card.cup = this.cup;
        card.ao = this.ao;
        card.flutter = this.flutter;
        return card;
    }
}

// A conifer branch spray: a drooping roof-shaped strip from the trunk outwards.
@final
export class Spray {
    @keeps("base", "dir", "col")
    constructor(public base: Vec3, public dir: Vec3, public len: number, public width: number, public droop: number,
        public lift: number, public roof: number, public cell: int, public col: number[]) {
    }
}

const BARK_OAK: int = 0;
const BARK_PINE: int = 1;
const BARK_BIRCH: int = 2;
const BARK_SPRUCE: int = 3;

const SPECIES_OAK: int = 0;
const SPECIES_SPRUCE: int = 1;
const SPECIES_PINE: int = 2;
const SPECIES_POPLAR: int = 3;
const SPECIES_BIRCH: int = 4;
const SPECIES_BUSH: int = 5;

// The bark of a species: its strip in the bark texture, colour and occlusion up the stem.
@final
class Bark {
    // solid colour, or the pine's and birch's height parameter
    r = 0.0;
    g = 0.0;
    b = 0.0;
    H = 0.0;
    // ao: below `aoAbove`, aoLow; above it, aoHigh
    aoAbove = 0.0;
    aoLow = 1.0;
    aoHigh = 1.0;

    constructor(public strip: int, public species: int) {
    }

    color(y: number, tube: Tube, out: number[]) {
        if (this.species == SPECIES_PINE) {
            // Scots pine: grey plated butt, warm orange-red flaking bark above.
            const k = smoothstep(this.H * 0.22, this.H * 0.56, y);
            out[0] = 0.11 + 0.3 * k;
            out[1] = 0.082 + 0.065 * k;
            out[2] = 0.064 - 0.024 * k;
            return;
        }
        if (this.species == SPECIES_BIRCH) {
            // Silver-grey bark broken by dark rough patches; black at the butt, brown toward the top.
            if (tube.level >= 2) {
                out[0] = 0.075;
                out[1] = 0.05;
                out[2] = 0.036;
                return;
            }
            if (y < 1.5) {
                out[0] = 0.075;
                out[1] = 0.062;
                out[2] = 0.048;
                return;
            }
            const patch = Math.sin(y * 3.9 + tube.radii[0] * 40.0) + Math.sin(y * 1.65 + 1.3);
            if (patch > 0.85) {
                out[0] = 0.1;
                out[1] = 0.086;
                out[2] = 0.07;
                return;
            }
            const high = smoothstep(this.H * 0.5, this.H * 0.82, y);
            const k = 1.0 - 0.14 * Math.max(0.0, Math.sin(y * 7.3));
            out[0] = (0.25 - 0.16 * high) * k;
            out[1] = (0.23 - 0.16 * high) * k;
            out[2] = (0.19 - 0.14 * high) * k;
            return;
        }
        out[0] = this.r;
        out[1] = this.g;
        out[2] = this.b;
    }

    ao(y: number): number {
        return y > this.aoAbove ? this.aoHigh : this.aoLow;
    }
}

function solidBark(strip: int, r: number, g: number, b: number, aoAbove: number, aoLow: number, aoHigh: number): Bark {
    const bark = new Bark(strip, SPECIES_OAK);
    bark.r = r;
    bark.g = g;
    bark.b = b;
    bark.aoAbove = aoAbove;
    bark.aoLow = aoLow;
    bark.aoHigh = aoHigh;
    return bark;
}

// ------------------------------------------------------------------ emitters

// Swept tube along a polyline.
function emitTube(geo: Geo, tube: Tube, sides: int, bark: Bark, atlas: boolean) {
    // read through tube.pts, not a local of it: tslang -mm=own (pre-alpha145) takes an element of such a local, given to a
    // method returning `this`, for a stored borrow
    const radii = tube.radii;
    let frame = V0();
    let haveFrame = false;
    let length = 0.0;
    const rings: int[] = [];
    const rect = leafRect(LEAF_BARK);
    // One wrap around the trunk uses a 256 px strip, so one 1024 px repeat along it spans four circumferences.
    const vSpan = Math.max(0.9, Math.PI * 2.0 * (radii[0] * 0.8) * 4.0);
    const t = V0();
    const col: number[] = [0.0, 0.0, 0.0];
    const n = tube.pts.length;
    for (let i = 0; i < n; i++) {
        t.copy(tube.pts[Math.min(n - 1, i + 1)]).sub(tube.pts[Math.max(0, i - 1)]).normalize();
        if (!haveFrame) {
            haveFrame = true;
            frame.set(1.0, 0.0, 0.0);
            if (Math.abs(t.x) > 0.9) {
                frame.set(0.0, 0.0, 1.0);
            }
        }
        frame.addScaledVector(t, -frame.dot(t)).normalize();
        const side = V0().crossVectors(t, frame).normalize();
        if (i > 0) {
            length += tube.pts[i].distanceTo(tube.pts[i - 1]);
        }
        bark.color(tube.pts[i].y, tube, col);
        const ao = bark.ao(tube.pts[i].y);
        for (let k = 0; k <= sides; k++) {
            const ang = (k / sides) * Math.PI * 2.0;
            const dir = V0().addScaledVector(frame, Math.cos(ang)).addScaledVector(side, Math.sin(ang));
            const p = V0().copy(tube.pts[i]).addScaledVector(dir, radii[i]);
            let u = 0.0;
            let v = 0.0;
            if (atlas) {
                u = rect[0] + (rect[2] - rect[0]) * (k / sides) * 0.5;
                v = rect[1] + (rect[3] - rect[1]) * Math.min(1.0, length / 14.0);
            } else {
                u = bark.strip * 0.25 + (k / sides) * 0.25;
                v = length / vSpan;
            }
            rings.push(geo.vert(p, dir, u, v, ao, 0.0, 0.0, 1.0, col));
        }
    }
    const stride = sides + 1;
    for (let i = 0; i < n - 1; i++) {
        for (let k = 0; k < sides; k++) {
            const a = rings[i * stride + k];
            const b = rings[i * stride + k + 1];
            const c = rings[(i + 1) * stride + k];
            const d = rings[(i + 1) * stride + k + 1];
            geo.tri(a, b, c);
            geo.tri(b, d, c);
        }
    }
}

const tmpA = V0();
const tmpB = V0();
const tmpN = V0();

// Soft canopy normal: points out of the whole crown and out of its own clump, never along the card.
function crownNormal(p: Vec3, crown: Crown, clumpC: Vec3, faceN: Vec3): Vec3 {
    const out = V0();
    tmpA.set((p.x - crown.c.x) / crown.r.x, (p.y - crown.c.y) / crown.r.y, (p.z - crown.c.z) / crown.r.z).normalize();
    out.copy(tmpA).multiplyScalar(crown.outer);
    tmpB.copy(p).sub(clumpC).normalize();
    out.addScaledVector(tmpB, 0.5);
    tmpN.copy(faceN);
    if (tmpN.dot(out) < 0.0) {
        tmpN.negate();
    }
    out.addScaledVector(tmpN, 0.22);
    out.y += 0.12;
    out.normalize();
    return out;
}

// [occlusion, how far out in the crown]
function crownShade(p: Vec3, crown: Crown, clumpC: Vec3, out: number[]) {
    const rn = hypot3((p.x - crown.c.x) / crown.r.x, (p.y - crown.c.y) / crown.r.y, (p.z - crown.c.z) / crown.r.z);
    const radial = smoothstep(0.22, 1.02, rn);
    const height = smoothstep(crown.c.y - crown.r.y, crown.c.y + crown.r.y * 0.6, p.y);
    let ao = (0.2 + 0.8 * radial) * (0.55 + 0.45 * height);
    tmpB.copy(p).sub(clumpC).normalize();
    ao *= 0.74 + 0.26 * (tmpB.y * 0.5 + 0.5);
    out[0] = Math.min(1.0, ao * 1.12);
    out[1] = smoothstep(0.55, 1.0, rn);
}

// A cupped quad (four triangles around a raised centre) or a flat one.
function emitCard(geo: Geo, card: Card, crown: Crown, scale: number, flat: boolean) {
    const c = card.c;
    const r = card.r;
    const u = card.u;
    const w = card.w * scale;
    const h = card.h * scale;
    const rect = leafRect(card.cell);
    const faceN = V0().crossVectors(r, u).normalize();
    const shade: number[] = [0.0, 0.0];
    const add = (cx: number, cy: number, lift: number): int => {
        const p = V0().copy(c).addScaledVector(r, cx * w * 0.5).addScaledVector(u, cy * h * 0.5).addScaledVector(faceN, lift);
        const nrm = crownNormal(p, crown, card.clump, faceN);
        crownShade(p, crown, card.clump, shade);
        const tu = rect[0] + (rect[2] - rect[0]) * (cx * 0.5 + 0.5);
        const tv = rect[1] + (rect[3] - rect[1]) * (0.5 - cy * 0.5);
        const flutter = card.flutter >= 0.0 ? card.flutter : 0.55 + 0.45 * Math.abs(cx * cy);
        return geo.vert(p, nrm, tu, tv, shade[0] * card.ao, flutter, shade[1], 0.0, card.col);
    };
    const i0 = add(-1.0, -1.0, 0.0);
    const i1 = add(1.0, -1.0, 0.0);
    const i2 = add(1.0, 1.0, 0.0);
    const i3 = add(-1.0, 1.0, 0.0);
    const cup = flat ? 0.0 : card.cup * Math.min(w, h);
    if (cup == 0.0) {
        geo.tri(i0, i1, i2);
        geo.tri(i0, i2, i3);
    } else {
        const mid = add(0.0, 0.0, cup);
        geo.tri(i0, i1, mid);
        geo.tri(i1, i2, mid);
        geo.tri(i2, i3, mid);
        geo.tri(i3, i0, mid);
    }
}

function emitSpray(geo: Geo, s: Spray, crown: Crown, segments: int, widthScale: number) {
    const rect = leafRect(s.cell);
    const side = V0().crossVectors(UP, s.dir).normalize();
    const rows: int[] = [];
    for (let i = 0; i <= segments; i++) {
        const t = i / segments;
        const p = V0().copy(s.base).addScaledVector(s.dir, s.len * t);
        // Branches sag, then lift again at the growing tip.
        p.y += s.len * (-s.droop * Math.sin(t * Math.PI * 0.62) + s.lift * t * t * t);
        for (let j = -1; j <= 1; j++) {
            const q = V0().copy(p).addScaledVector(side, j * s.width * 0.5 * widthScale);
            q.y -= Math.abs(j) * s.width * s.roof * widthScale;
            const outward = V(q.x, 0.0, q.z).normalize();
            const nrm = V0().copy(outward).multiplyScalar(0.75).addScaledVector(UP, 0.62).addScaledVector(side, j * 0.5).normalize();
            const rn = hypot2(q.x / crown.r.x, q.z / crown.r.z);
            const taper = 1.0 - Math.max(0.0, Math.min(1.0, (q.y - crown.c.y + crown.r.y) / (crown.r.y * 2.0)));
            const radial = smoothstep(0.05, 0.85, rn / Math.max(0.18, taper));
            const height = smoothstep(0.0, crown.r.y * 1.4, q.y);
            const ao = (0.24 + 0.76 * (0.35 * radial + 0.65 * t)) * (0.6 + 0.4 * height) * (j == 0 ? 0.86 : 1.0);
            const tu = rect[0] + (rect[2] - rect[0]) * t;
            const tv = rect[1] + (rect[3] - rect[1]) * (0.5 + j * 0.5);
            rows.push(geo.vert(q, nrm, tu, tv, ao, t * 0.7, smoothstep(0.5, 1.0, t), 0.0, s.col));
        }
    }
    for (let i = 0; i < segments; i++) {
        for (let j = 0; j < 2; j++) {
            const a = rows[i * 3 + j];
            const b = rows[i * 3 + j + 1];
            const c = rows[(i + 1) * 3 + j];
            const d = rows[(i + 1) * 3 + j + 1];
            geo.tri(a, c, b);
            geo.tri(b, c, d);
        }
    }
}

// ------------------------------------------------------------------ growth

@final
class ClumpOptions {
    count: int = 0;
    size = 1.0;
    flat = 1.0;
    upBias = 0.0;
    hang = false;
    upright = false;
    aspect = 1.0;
    midCount: int = 3;
    midSize = 1.55;
    cells: int[] = [];
    midCells: int[] = [];
}

class Grower {
    rng: Rng;
    tubes: Tube[] = [];
    cards: Card[] = [];
    midCards: Card[] = [];
    sprays: Spray[] = [];
    // indices into sprays: the mid mesh's sprays are some of the near mesh's
    midSprays: int[] = [];

    constructor(seed: int) {
        this.rng = new Rng(seed);
    }

    rand(): number {
        return this.rng.next();
    }

    range(a: number, b: number): number {
        return a + (b - a) * this.rng.next();
    }

    pick(list: int[]): int {
        const i: int = Math.floor(this.rng.next() * list.length);
        return list[i];
    }

    unit(): Vec3 {
        const z = this.range(-1.0, 1.0);
        const a = this.range(0.0, Math.PI * 2.0);
        const r = Math.sqrt(1.0 - z * z);
        return V(r * Math.cos(a), z, r * Math.sin(a));
    }

    // [hue jitter, brightness jitter, hand-over order between detail levels]
    jitterColor(): number[] {
        const h = this.range(-1.0, 1.0);
        const b = this.range(-1.0, 1.0);
        return [h, b, this.rand()];
    }

    // A bending limb from `start` heading `dir`, curving toward `pull`.
    limb(start: Vec3, dir: Vec3, length: number, r0: number, r1: number, segments: int, pull: Vec3, strength: number,
        wander: number, level: int): Tube {
        const tube = new Tube();
        tube.level = level;
        tube.pts.push(start.clone());
        tube.radii.push(r0);
        const d = dir.clone().normalize();
        const p = start.clone();
        for (let i = 1; i <= segments; i++) {
            d.addScaledVector(pull, strength).addScaledVector(this.unit(), wander).normalize();
            p.addScaledVector(d, length / segments);
            tube.pts.push(p.clone());
            tube.radii.push(r0 + (r1 - r0) * (i / segments));
        }
        this.tubes.push(tube);
        return tube;
    }

    pointOn(tube: Tube, t: number): Vec3 {
        const f = t * (tube.pts.length - 1);
        const i: int = Math.min(tube.pts.length - 2, Math.floor(f));
        return V0().copy(tube.pts[i]).lerp(tube.pts[i + 1], f - i);
    }

    radiusOn(tube: Tube, t: number): number {
        const f = t * (tube.radii.length - 1);
        const i: int = Math.min(tube.radii.length - 2, Math.floor(f));
        return tube.radii[i] + (tube.radii[i + 1] - tube.radii[i]) * (f - i);
    }

    // Fill a leafy mass with randomly turned cards that roughly face outward.
    clump(centre: Vec3, radius: number, crown: Crown, o: ClumpOptions) {
        const col = this.jitterColor();
        const outCrown = V0().copy(centre).sub(crown.c);
        outCrown.x /= crown.r.x;
        outCrown.y /= crown.r.y;
        outCrown.z /= crown.r.z;
        outCrown.normalize();
        this.place(this.cards, o.count, 1.0, o.cells, 1.0, centre, radius, col, outCrown, o);
        this.place(this.midCards, o.midCount, o.midSize, o.midCells.length > 0 ? o.midCells : o.cells, 0.55, centre, radius, col, outCrown, o);
    }

    private place(list: Card[], n: int, s: number, cellList: int[], spreadScale: number, centre: Vec3, radius: number,
        col: number[], outCrown: Vec3, o: ClumpOptions) {
        for (let i = 0; i < n; i++) {
            const dir = this.unit();
            // Favour the side of the clump that faces out of the crown: that is what is seen and lit.
            if (dir.dot(outCrown) < -0.25 && this.rand() < 0.6) {
                dir.negate();
            }
            const q = (0.32 + 0.68 * Math.sqrt(this.rand())) * spreadScale;
            const c = V(dir.x * radius * q, dir.y * radius * q * o.flat, dir.z * radius * q).add(centre);
            const face = V0().copy(dir).multiplyScalar(0.9).addScaledVector(outCrown, 0.55).addScaledVector(this.unit(), 0.75);
            face.y += o.upBias;
            face.normalize();
            let up = V0();
            let right = V0();
            if (o.hang || o.upright) {
                const tilt = o.upright ? 0.32 : 0.12;
                const ux = this.range(-tilt, tilt);
                const uz = this.range(-tilt, tilt);
                up = V(ux, 1.0, uz).normalize();
                face.y *= 0.25;
                face.normalize();
                right = V0().crossVectors(up, face).normalize();
            } else {
                const ref = o.upBias > 0.5 ? V0().copy(dir).addScaledVector(UP, 0.8) : this.unit().addScaledVector(UP, 0.7);
                ref.normalize();
                right = V0();
                right.crossVectors(ref, face);
                if (right.lengthSq() < 1e-4) {
                    right.set(1.0, 0.0, 0.0);
                }
                right.normalize();
                up = V0().crossVectors(face, right).normalize();
            }
            const sz = o.size * s * this.range(0.82, 1.2);
            const j0 = col[0] + this.range(-0.35, 0.35);
            const j1 = col[1] + this.range(-0.35, 0.35);
            const jc: number[] = [j0, j1, this.rand()];
            const cell = this.pick(cellList);
            // each card owns a copy of the clump centre, which nothing changes after the clump is placed
            list.push(new Card(c, right, up, sz, sz * o.aspect, cell, centre.clone(), jc));
        }
    }
}

function limbOpts(g: Grower, start: Vec3, dir: Vec3, length: number, r0: number, r1: number, segments: int, strength: number,
    wander: number, level: int): Tube {
    return g.limb(start, dir, length, r0, r1, segments, UP, strength, wander, level);
}

// A grown tree: its parts, crown, bark and whether it is a conifer.
class Grown {
    conifer = false;

    constructor(public g: Grower, public crown: Crown, public bark: Bark) {
    }
}

function clampInside(p: Vec3, crown: Crown) {
    const d = V((p.x - crown.c.x) / crown.r.x, (p.y - crown.c.y) / crown.r.y, (p.z - crown.c.z) / crown.r.z);
    const l = d.length();
    if (l > 0.86) {
        d.multiplyScalar(0.86 / l);
        p.set(crown.c.x + d.x * crown.r.x, crown.c.y + d.y * crown.r.y, crown.c.z + d.z * crown.r.z);
    }
}

function growOak(seed: int, variant: int): Grown {
    const g = new Grower(seed);
    const broad = variant == 0;
    const crown = new Crown(V(0.0, broad ? 7.3 : 8.3, 0.0), broad ? V(6.1, 4.9, 5.9) : V(4.6, 6.1, 4.6), 0.62);
    const forkY = broad ? 2.5 : 2.9;
    const leanX = g.range(-0.12, 0.12);
    const leanZ = g.range(-0.12, 0.12);
    const trunk = limbOpts(g, V0(), V(leanX, 1.0, leanZ), forkY, broad ? 0.45 : 0.37, broad ? 0.34 : 0.3, 4, 0.4, 0.05, 0);
    trunk.radii[0] *= 1.55;
    trunk.radii[1] *= 1.06;
    const top = trunk.pts[trunk.pts.length - 1];
    const limbs = broad ? 7 : 6;
    const centres: Vec3[] = [];
    const a0 = g.range(0.0, 6.28);
    for (let i = 0; i < limbs; i++) {
        const az = a0 + i * 2.39996 + g.range(-0.3, 0.3);
        const el = broad ? g.range(0.14, 0.95) : g.range(0.45, 1.15);
        const dir = V(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
        const start = g.pointOn(trunk, g.range(0.78, 1.0));
        const len = broad ? g.range(3.6, 5.4) : g.range(3.0, 4.6);
        const limb = limbOpts(g, start, dir, len, 0.2, 0.07, 4, 0.16, 0.2, 1);
        const limbEnd = limb.pts[limb.pts.length - 1].clone();
        clampInside(limbEnd, crown);
        centres.push(limbEnd);
        for (let k = 0; k < 3; k++) {
            const t = 0.42 + k * 0.24 + g.range(-0.08, 0.08);
            const from = g.pointOn(limb, Math.min(1.0, t));
            const d2 = V0().copy(dir).addScaledVector(g.unit(), 0.8).addScaledVector(UP, 0.35).normalize();
            const subLen = g.range(1.4, 2.4);
            const sub = limbOpts(g, from, d2, subLen, g.radiusOn(limb, Math.min(1.0, t)) * 0.66, 0.025, 3, 0.18, 0.22, 2);
            const subEnd = sub.pts[sub.pts.length - 1].clone();
            clampInside(subEnd, crown);
            centres.push(subEnd);
        }
    }
    const lx = g.range(-0.2, 0.2);
    const lz = g.range(-0.2, 0.2);
    const leader = limbOpts(g, top, V(lx, 1.0, lz), broad ? 5.2 : 7.6, 0.25, 0.05, 5, 0.25, 0.14, 1);
    const leaderEnd = leader.pts[5].clone();
    clampInside(leaderEnd, crown);
    centres.push(leaderEnd);
    const ox = g.range(-1.5, 1.5);
    const oz = g.range(-1.5, 1.5);
    const leaderSide = leader.pts[3].clone().add(V(ox, 0.4, oz));
    clampInside(leaderSide, crown);
    centres.push(leaderSide);
    // A shell of masses over the whole crown, reaching low, so it reads as one body with a few deep gaps.
    const fill = broad ? 19 : 23;
    for (let i = 0; i < fill; i++) {
        const y = 0.96 - ((i + 0.5) / fill) * 1.7;
        const rr = Math.sqrt(Math.max(0.0, 1.0 - y * y));
        const az = i * 2.39996 + a0;
        const q = g.range(0.66, 0.86);
        centres.push(V(crown.c.x + Math.cos(az) * rr * crown.r.x * q, crown.c.y + y * crown.r.y * q, crown.c.z + Math.sin(az) * rr * crown.r.z * q));
    }
    // indices into centres
    const kept: int[] = [];
    for (let ci = 0; ci < centres.length; ci++) {
        const c = centres[ci];
        let near = false;
        for (let ki = 0; ki < kept.length; ki++) {
            if (centres[kept[ki]].distanceTo(c) < 1.0) {
                near = true;
                break;
            }
        }
        if (near) {
            continue;
        }
        kept.push(ci);
        const r = g.range(1.08, 1.6) * (broad ? 1.03 : 0.95);
        const o = new ClumpOptions();
        o.count = Math.round(14.0 * (r / 1.25));
        o.size = broad ? 1.16 : 1.06;
        o.cells = broad ? [LEAF_OAK_A, LEAF_OAK_A, LEAF_OAK_B] : [LEAF_BEECH, LEAF_BEECH, LEAF_OAK_B];
        o.midCount = 5;
        o.midSize = 1.46;
        o.midCells = broad ? [LEAF_OAK_A, LEAF_DENSE, LEAF_OAK_B] : [LEAF_BEECH, LEAF_DENSE];
        g.clump(c, r, crown, o);
    }
    // Shaded heart of the crown, so the sky only shows through at the ragged edge.
    for (let i = 0; i < 9; i++) {
        const a = i * 2.39996;
        const centre = V(crown.c.x + Math.cos(a) * crown.r.x * 0.28, crown.c.y + ((i / 8.0) - 0.5) * crown.r.y * 0.9, crown.c.z + Math.sin(a) * crown.r.z * 0.28);
        const right = V(Math.cos(a + 1.3), g.range(-0.3, 0.3), Math.sin(a + 1.3)).normalize();
        const ux = g.range(-0.3, 0.3);
        const uz = g.range(-0.3, 0.3);
        const up = V(ux, 1.0, uz).normalize();
        right.addScaledVector(up, -right.dot(up)).normalize();
        const clumpC = centre.clone();
        const card = new Card(centre, right, up, crown.r.x * 0.62, crown.r.y * 0.58, LEAF_DENSE, clumpC, g.jitterColor());
        card.cup = 0.2;
        card.ao = 0.62;
        card.flutter = 0.3;
        const scaled = card.scaled(1.12);
        g.cards.push(card);
        g.midCards.push(scaled);
    }
    return new Grown(g, crown, solidBark(BARK_OAK, 0.105, 0.088, 0.066, forkY + 1.2, 0.85, 0.4));
}

// The spruce's core cards, into g.cards or (mid) g.midCards.
function spruceCore(g: Grower, mid: boolean, h0: number, h1: number, w: number, count: int, ao: number) {
    for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI + g.range(-0.15, 0.15);
        const card = new Card(V(0.0, (h0 + h1) / 2.0, 0.0), V(Math.cos(a), 0.0, Math.sin(a)), UP.clone(), w, h1 - h0, LEAF_SPRUCE_TOP,
            V(0.0, (h0 + h1) / 2.0, 0.0), g.jitterColor());
        card.cup = 0.0;
        card.ao = ao;
        card.flutter = 0.15;
        if (mid) {
            g.midCards.push(card);
        } else {
            g.cards.push(card);
        }
    }
}

function growSpruce(seed: int, variant: int): Grown {
    const g = new Grower(seed);
    const H = variant != 0 ? 18.5 : 16.5;
    const reach = variant != 0 ? 2.55 : 3.25;
    const y0 = variant != 0 ? 2.1 : 1.25;
    const crown = new Crown(V(0.0, H * 0.5, 0.0), V(reach, H * 0.5, reach), 0.62);
    limbOpts(g, V0(), UP, H - 0.4, variant != 0 ? 0.27 : 0.32, 0.025, 7, 0.4, 0.012, 0).radii[0] *= 1.35;
    const cells: int[] = [LEAF_SPRUCE_A, LEAF_SPRUCE_B];
    let y = y0;
    let index = 0;
    while (y < H - 1.05) {
        const f = (y - y0) / (H - y0);
        const n = f > 0.82 ? 4 : 5;
        const a0 = g.range(0.0, 6.28);
        for (let i = 0; i < n; i++) {
            if (variant != 0 && g.rand() < 0.16 && f < 0.7) {
                continue;
            }
            const az = a0 + (i / n) * 6.283 + g.range(-0.35, 0.35);
            const len = (reach * Math.pow(1.0 - f, 0.8) + 0.46) * g.range(0.72, 1.16);
            const pitch = -0.2 + f * 0.72 + g.range(-0.14, 0.14);
            const dir = V(Math.cos(az) * Math.cos(pitch), Math.sin(pitch), Math.sin(az) * Math.cos(pitch));
            const base = V(Math.cos(az) * 0.08, y + g.range(-0.2, 0.2), Math.sin(az) * 0.08);
            const col = g.jitterColor();
            const width = len * g.range(0.62, 0.86) + 0.16;
            const droop = g.range(0.1, 0.26) * (1.0 - f * 0.6);
            const lift = g.range(0.04, 0.2);
            const roof = g.range(0.14, 0.27);
            const spray = new Spray(base.clone(), dir.clone(), len, width, droop, lift, roof, g.pick(cells), col.slice());
            if (index % 2 == 0) {
                g.midSprays.push(g.sprays.length);
            }
            g.sprays.push(spray);
            // A short hanging curtain fills the gap between whorls when seen from the side.
            if (len > 0.9) {
                const mid = V0().copy(base).addScaledVector(dir, len * 0.55);
                mid.y -= len * 0.16 + 0.12;
                const right = V(dir.x, dir.y * 0.4, dir.z).normalize();
                const cardUp = UP.clone();
                const cardClump = V(0.0, mid.y, 0.0);
                const card = new Card(mid, right, cardUp, len * 0.82, len * 0.4 + 0.2, g.pick(cells), cardClump, col);
                card.cup = 0.0;
                card.ao = 0.72;
                g.cards.push(card);
            }
            index++;
        }
        y += g.range(0.4, 0.56) * (1.0 - f * 0.28);
    }
    spruceCore(g, false, H - 3.1, H + 0.25, 1.75, 3, 1.0);
    spruceCore(g, false, y0 + 0.4, H - 1.8, reach * 1.15, 3, 0.45);
    spruceCore(g, true, H - 3.6, H + 0.3, 2.1, 2, 1.0);
    spruceCore(g, true, y0 - 0.2, H - 1.2, reach * 1.65, 3, 0.62);
    const grown = new Grown(g, crown, solidBark(BARK_SPRUCE, 0.12, 0.085, 0.062, 0.0, 0.6, 0.6));
    grown.conifer = true;
    return grown;
}

function pineClump(g: Grower, crown: Crown, c: Vec3, s: number) {
    const r = g.range(1.0, 1.38) * s;
    const o = new ClumpOptions();
    o.count = Math.round(22.0 * s);
    o.size = 1.02 * Math.min(1.1, s + 0.1);
    o.flat = 0.46;
    o.upBias = 0.85;
    o.cells = [LEAF_PINE_A, LEAF_PINE_B];
    o.midCount = 8;
    o.midSize = 1.3;
    g.clump(c, r, crown, o);
}

function growPine(seed: int, variant: int): Grown {
    const g = new Grower(seed);
    const H = variant != 0 ? 13.5 : 16.2;
    const base = variant != 0 ? 4.6 : 8.6;
    const crown = new Crown(V(0.0, (base + H) * 0.5 + 0.7, 0.0), V(variant != 0 ? 3.4 : 4.1, (H - base) * 0.66, variant != 0 ? 3.4 : 4.1), 0.42);
    const tx = g.range(-0.07, 0.07);
    const tz = g.range(-0.07, 0.07);
    const trunk = limbOpts(g, V0(), V(tx, 1.0, tz), H - 0.9, variant != 0 ? 0.25 : 0.31, 0.07, 8, 0.22, 0.045, 0);
    trunk.radii[0] *= 1.4;
    for (let i = 0; i < 5; i++) {
        const t = g.range(0.3, base / H);
        const az = g.range(0.0, 6.28);
        const from = g.pointOn(trunk, t);
        const dir = V(Math.cos(az), g.range(-0.15, 0.25), Math.sin(az));
        limbOpts(g, from, dir, g.range(0.35, 1.1), 0.045, 0.012, 2, 0.02, 0.25, 2);
    }
    const limbs = variant != 0 ? 12 : 10;
    const a0 = g.range(0.0, 6.28);
    for (let i = 0; i < limbs; i++) {
        const f = (i + g.range(0.1, 0.9)) / limbs;
        const y = base + f * (H - base - 1.8);
        const t = Math.min(0.97, y / (H - 0.9));
        const az = a0 + i * 2.39996 + g.range(-0.4, 0.4);
        const el = g.range(-0.02, 0.5) + f * 0.35;
        const len = (variant != 0 ? 2.7 : 3.4) * (1.0 - 0.55 * f * f) * g.range(0.7, 1.2);
        const limb = limbOpts(g, g.pointOn(trunk, t), V(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)), len, 0.11, 0.03, 4, 0.13, 0.26, 1);
        pineClump(g, crown, limb.pts[4].clone().add(V(0.0, 0.22, 0.0)), 1.0);
        if (g.rand() < 0.75) {
            const at = g.pointOn(limb, 0.6);
            const ox = g.range(-0.5, 0.5);
            const oz = g.range(-0.5, 0.5);
            pineClump(g, crown, at.add(V(ox, 0.42, oz)), 0.78);
        }
    }
    const tip = trunk.pts[trunk.pts.length - 1];
    pineClump(g, crown, tip.clone().add(V(0.0, 0.55, 0.0)), 1.08);
    const ax = g.range(-1.1, 1.1);
    const az2 = g.range(-1.1, 1.1);
    pineClump(g, crown, tip.clone().add(V(ax, -0.35, az2)), 0.85);
    const bx = g.range(-1.2, 1.2);
    const bz = g.range(-1.2, 1.2);
    pineClump(g, crown, tip.clone().add(V(bx, -0.8, bz)), 0.8);
    const bark = new Bark(BARK_PINE, SPECIES_PINE);
    bark.H = H;
    bark.aoAbove = base + 1.5;
    bark.aoLow = 1.0;
    bark.aoHigh = 0.62;
    return new Grown(g, crown, bark);
}

function growPoplar(seed: int): Grown {
    const g = new Grower(seed);
    const H = 19.5;
    const crown = new Crown(V(0.0, H * 0.54, 0.0), V(1.75, H * 0.48, 1.75), 0.8);
    const trunk = limbOpts(g, V0(), UP, H - 1.8, 0.33, 0.04, 7, 0.4, 0.02, 0);
    trunk.radii[0] *= 1.45;
    // Lombardy poplar: a dense flame, widest a third of the way up, drawn to a soft point.
    const profile = (y: number): number => {
        const t = Math.max(0.0, Math.min(1.0, (y - 0.9) / (H - 0.7)));
        return 1.72 * Math.pow(Math.max(0.0, Math.sin(Math.PI * Math.pow(t, 0.68))), 0.55);
    };
    for (let i = 0; i < 18; i++) {
        const t = g.range(0.1, 0.78);
        const az = g.range(0.0, 6.28);
        limbOpts(g, g.pointOn(trunk, t), V(Math.cos(az) * 0.36, 1.0, Math.sin(az) * 0.36), g.range(2.2, 4.2), 0.085, 0.018, 3, 0.3, 0.07, 2);
    }
    const n = 74;
    for (let i = 0; i < n; i++) {
        const f = (i + g.range(0.1, 0.9)) / n;
        const y = 1.7 + f * (H - 2.4);
        const az = i * 2.39996 + g.range(-0.5, 0.5);
        const R = profile(y);
        const off = R * g.range(0.3, 0.7);
        const c = V(Math.cos(az) * off, y, Math.sin(az) * off);
        const r = Math.max(0.36, Math.min(0.78, R * 0.5)) * g.range(0.85, 1.15);
        const o = new ClumpOptions();
        o.count = 8;
        o.size = 0.7;
        o.aspect = 1.45;
        o.upright = true;
        o.flat = 1.5;
        o.cells = [LEAF_POPLAR, LEAF_POPLAR, LEAF_BEECH];
        o.midCount = 3;
        o.midSize = 1.55;
        o.midCells = [LEAF_POPLAR, LEAF_DENSE];
        g.clump(c, r, crown, o);
    }
    const o = new ClumpOptions();
    o.count = 8;
    o.size = 0.55;
    o.aspect = 1.7;
    o.upright = true;
    o.flat = 2.2;
    o.cells = [LEAF_POPLAR];
    o.midCount = 3;
    o.midSize = 1.4;
    g.clump(V(0.0, H - 0.35, 0.0), 0.4, crown, o);
    return new Grown(g, crown, solidBark(BARK_OAK, 0.15, 0.12, 0.085, 0.0, 0.55, 0.55));
}

function birchHang(g: Grower, crown: Crown, c: Vec3, r: number, count: int) {
    const o = new ClumpOptions();
    o.count = count;
    o.size = 0.82;
    o.aspect = 1.45;
    o.flat = 1.15;
    o.hang = true;
    o.cells = [LEAF_BIRCH, LEAF_BIRCH, LEAF_BIRCH, LEAF_BUSH_B];
    o.midCount = 4;
    o.midSize = 1.38;
    g.clump(c, r, crown, o);
}

function growBirch(seed: int): Grown {
    const g = new Grower(seed);
    const H = 14.2;
    const crown = new Crown(V(0.0, 9.4, 0.0), V(3.35, 4.9, 3.35), 0.62);
    // A birch rarely stands straight: the stem leans, kinks and thins quickly, and often has a lesser fellow.
    const heel = g.range(0.0, 6.28);
    const trunk = limbOpts(g, V0(), V(Math.cos(heel) * 0.34, 1.0, Math.sin(heel) * 0.34), H - 1.6, 0.19, 0.018, 9, 0.13, 0.17, 0);
    trunk.radii[0] *= 1.45;
    trunk.radii[1] *= 1.1;
    const second = limbOpts(g, V(0.0, 0.2, 0.0), V(-Math.cos(heel) * 0.34, 1.0, -Math.sin(heel) * 0.34), H * 0.62, 0.12, 0.018, 6, 0.2, 0.14, 1);
    const down = V(0.0, -1.0, 0.0);
    const a0 = g.range(0.0, 6.28);
    for (let i = 0; i < 20; i++) {
        const f = (i + g.range(0.1, 0.9)) / 20.0;
        const t = 0.34 + f * 0.62;
        const az = a0 + i * 2.39996 + g.range(-0.4, 0.4);
        const el = g.range(0.4, 0.95);
        const len = (2.9 - 1.5 * f) * g.range(0.75, 1.2);
        const limb = g.limb(g.pointOn(trunk, t), V(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)), len, 0.06, 0.012, 4, down, 0.17, 0.2, 2);
        const at = limb.pts[4].clone().add(V(0.0, -0.35, 0.0));
        birchHang(g, crown, at, g.range(0.7, 0.98), 10);
        if (f < 0.75) {
            const p = g.pointOn(limb, 0.55);
            const ox = g.range(-0.4, 0.4);
            const oz = g.range(-0.4, 0.4);
            const at2 = p.add(V(ox, -0.2, oz));
            birchHang(g, crown, at2, g.range(0.55, 0.8), 6);
        }
    }
    birchHang(g, crown, trunk.pts[9].clone().add(V(0.0, 0.55, 0.0)), 0.85, 12);
    birchHang(g, crown, trunk.pts[8].clone().add(V(0.5, 0.1, -0.3)), 0.75, 9);
    birchHang(g, crown, second.pts[6].clone().add(V(0.0, 0.2, 0.0)), 0.8, 11);
    const sx = g.range(-0.5, 0.5);
    const sz = g.range(-0.5, 0.5);
    birchHang(g, crown, second.pts[4].clone().add(V(sx, 0.1, sz)), 0.7, 8);
    // Leaf sprays hang round the upper stem, so it is only glimpsed through the crown.
    for (let i = 0; i < 9; i++) {
        const at = g.pointOn(trunk, 0.48 + (i / 9.0) * 0.5);
        const turn = i * 2.39996;
        const ox = Math.cos(turn) * g.range(0.25, 0.75);
        const oy = g.range(-0.3, 0.2);
        const oz = Math.sin(turn) * g.range(0.25, 0.75);
        const c = at.add(V(ox, oy, oz));
        birchHang(g, crown, c, g.range(0.55, 0.82), 7);
    }
    const bark = new Bark(BARK_BIRCH, SPECIES_BIRCH);
    bark.H = H;
    // shaded like every other trunk under its own crown, deeper the higher it goes
    bark.aoAbove = H * 0.34;
    bark.aoLow = 0.72;
    bark.aoHigh = 0.46;
    return new Grown(g, crown, bark);
}

function growBush(seed: int, variant: int): Grown {
    const g = new Grower(seed);
    const low = variant == 1;
    const R = low ? 1.85 : 1.65;
    const H = low ? 1.75 : 2.7;
    const crown = new Crown(V(0.0, H * 0.42, 0.0), V(R, H * 0.62, R), 0.62);
    for (let i = 0; i < 6; i++) {
        const az = g.range(0.0, 6.28);
        limbOpts(g, V(Math.cos(az) * 0.2, 0.0, Math.sin(az) * 0.2), V(Math.cos(az) * 0.55, 1.0, Math.sin(az) * 0.55), H * g.range(0.55, 0.85), 0.06, 0.012, 3, 0.1, 0.22, 1);
    }
    const n = low ? 15 : 17;
    for (let i = 0; i < n; i++) {
        const f = (i + 0.5) / n;
        const az = i * 2.39996 + g.range(-0.4, 0.4);
        const rr = Math.sqrt(f) * R * g.range(0.62, 0.86);
        const y = Math.max(0.38, H * (0.88 - 0.62 * f) * g.range(0.82, 1.12));
        const c = V(Math.cos(az) * rr, y, Math.sin(az) * rr);
        const o = new ClumpOptions();
        o.count = 13;
        o.size = low ? 0.72 : 0.64;
        o.flat = 0.85;
        o.cells = low ? [LEAF_BRACKEN, LEAF_BRACKEN, LEAF_BUSH_B] : [LEAF_BUSH_A, LEAF_BUSH_A, LEAF_BUSH_B];
        o.midCount = 2;
        o.midSize = 1.85;
        g.clump(c, g.range(0.5, 0.78), crown, o);
    }
    return new Grown(g, crown, solidBark(BARK_OAK, 0.09, 0.065, 0.04, 0.0, 0.45, 0.45));
}

// Prototype order: two per species (spruce, Scots pine, oak/beech, poplar/birch, bush/bracken).
export const PROTO_NAMES: string[] = ["spruceA", "spruceB", "pineA", "pineB", "oak", "beech", "poplar", "birch", "bush", "bracken"];
export const PROTO_COUNT: int = 10;

function grow(index: int): Grown {
    switch (index) {
        case 0:
            return growSpruce(311, 0);
        case 1:
            return growSpruce(927, 1);
        case 2:
            return growPine(451, 0);
        case 3:
            return growPine(188, 1);
        case 4:
            return growOak(73, 0);
        case 5:
            return growOak(1204, 1);
        case 6:
            return growPoplar(52);
        case 7:
            return growBirch(634);
        case 8:
            return growBush(815, 0);
    }
    return growBush(266, 1);
}

function sidesFor(level: int, radius: number): int {
    return level == 0 ? 10 : level == 1 ? 6 : radius > 0.05 ? 4 : 3;
}

// The far cascade's caster: a flat ladder of quads in the xy plane (positions xyz, 16-bit-range indices).
@final
export class Silhouette {
    pos: number[] = [];
    idx: int[] = [];
}

@final
export class Prototype {
    wood = new Geo();
    leaf = new Geo();
    mid = new Geo();
    // Shadow casters: finely toothed for the nearest cascade, coarser for the second and third, a silhouette for the last.
    caster = new Geo();
    casterFar = new Geo();
    casterCoarse = new Geo();
    silhouette = new Silhouette();
    height = 0.0;
    radius = 0.0;

    constructor(public name: string) {
    }
}

export function buildPrototype(index: int): Prototype {
    const grown = grow(index);
    const g = grown.g;
    const crown = grown.crown;
    const bark = grown.bark;
    const proto = new Prototype(PROTO_NAMES[index]);
    // Near: bark and foliage as separate meshes.
    for (const tube of g.tubes) {
        emitTube(proto.wood, tube, sidesFor(tube.level, tube.radii[0]), bark, false);
    }
    for (const card of g.cards) {
        emitCard(proto.leaf, card, crown, 1.0, false);
    }
    for (const spray of g.sprays) {
        emitSpray(proto.leaf, spray, crown, 3, 1.0);
    }
    // Mid: one mesh; bark comes from the opaque swatch cell of the foliage atlas.
    for (const tube of g.tubes) {
        if (tube.level > 1) {
            continue;
        }
        if (grown.conifer && tube.level > 0) {
            continue;
        }
        if (tube.level == 0) {
            emitTube(proto.mid, tube, 5, bark, true);
            continue;
        }
        // copies of three of the limb's points (emitTube only reads them)
        const thin = new Tube();
        const n = tube.pts.length;
        thin.pts.push(tube.pts[0].clone());
        thin.pts.push(tube.pts[n >> 1].clone());
        thin.pts.push(tube.pts[n - 1].clone());
        const m = tube.radii.length;
        thin.radii.push(tube.radii[0]);
        thin.radii.push(tube.radii[m >> 1]);
        thin.radii.push(tube.radii[m - 1]);
        thin.level = 1;
        emitTube(proto.mid, thin, 3, bark, true);
    }
    for (const card of g.midCards) {
        emitCard(proto.mid, card, crown, 1.0, true);
    }
    for (const si of g.midSprays) {
        emitSpray(proto.mid, g.sprays[si], crown, 1, 1.45);
    }

    // Casters: finely toothed for the nearest cascade, coarser for the second and third, a silhouette for the last.
    const rand = new Rng(99);
    for (const tube of g.tubes) {
        if (tube.level > 1) {
            continue;
        }
        emitTube(proto.caster, tube, tube.level == 0 ? 5 : 3, bark, true);
        if (tube.level == 0) {
            // the stem's two ends (copies; emitTube only reads them)
            const ends = new Tube();
            ends.pts.push(tube.pts[0].clone());
            ends.pts.push(tube.pts[tube.pts.length - 1].clone());
            ends.radii.push(tube.radii[0] * 0.8);
            ends.radii.push(tube.radii[tube.radii.length - 1]);
            ends.level = 0;
            emitTube(proto.casterFar, ends, 3, bark, true);
        }
    }
    for (let i = 0; i < g.cards.length; i += 2) {
        const card = g.cards[i];
        if (card.cell == LEAF_SPRUCE_TOP) {
            casterCone(proto.caster, card, rand);
        } else {
            casterLeaf(proto.caster, card, 8, 1.08, rand);
        }
    }
    for (const spray of g.sprays) {
        casterSpray(proto.caster, spray, 5, 1.0);
    }
    for (let i = 0; i < g.midCards.length; i++) {
        const card = g.midCards[i];
        if (card.cell == LEAF_SPRUCE_TOP) {
            casterCone(proto.casterFar, card, rand);
        } else if (i % 2 == 0) {
            casterLeaf(proto.casterFar, card, 6, 1.2, rand);
        }
    }
    for (const si of g.midSprays) {
        casterSpray(proto.casterFar, g.sprays[si], 1, 1.3);
    }

    // Third cascade (60-220 m, texels of 15 cm and more): a few broad leaf masses are all it can resolve.
    // (only the foot of the stem: with the sun eight degrees up a whole bare trunk threw a hair-thin line
    // sixty metres long, which bent over every roll of the ground and read as tracks drawn on the field)
    const stem = g.tubes[0];
    const foot = new Tube();
    foot.pts.push(stem.pts[0].clone());
    const footEnd = stem.pts[0].clone();
    footEnd.lerp(stem.pts[stem.pts.length - 1], 0.14);
    foot.pts.push(footEnd);
    foot.radii.push(stem.radii[0] * 0.8);
    foot.radii.push(stem.radii[0] * 0.5);
    foot.level = 0;
    emitTube(proto.casterCoarse, foot, 3, bark, true);
    let k: int = 0;
    for (let i = 0; i < g.midCards.length; i++) {
        const card = g.midCards[i];
        if (card.cell == LEAF_SPRUCE_TOP) {
            casterCone(proto.casterCoarse, card, rand);
        } else {
            if (k % 4 == 0) {
                casterLeaf(proto.casterCoarse, card, 6, 1.6, rand);
            }
            k++;
        }
    }
    for (let i = 0; i < g.midSprays.length; i += 2) {
        casterSpray(proto.casterCoarse, g.sprays[g.midSprays[i]], 1, 1.8);
    }

    // Bounds for culling and for framing the impostor capture.
    let height = 0.0;
    let radius = 0.0;
    const both: Geo[] = [proto.leaf, proto.wood];
    for (const geo of both) {
        for (let i = 0; i < geo.pos.length; i += 3) {
            height = Math.max(height, geo.pos[i + 1]);
            radius = Math.max(radius, hypot2(geo.pos[i], geo.pos[i + 2]));
        }
    }
    proto.height = height;
    proto.radius = radius;
    silhouette(proto.silhouette, proto.leaf, proto.wood, height);
    return proto;
}

// ------------------------------------------------------------------ shadow casters
// Casters are opaque ragged polygons instead of alpha cards: no texture reads in the shadow passes and
// early depth rejection works, while their toothed outlines still throw a leafy, dappled shade.
// (At the end of the module: tslang -mm=own can take free functions declared before a class for ones
// that release that class's members.)

// A fan around `centre`: normal up, uv 0, data [1, flutter, 0, 0].
function emitFan(geo: Geo, centre: Vec3, ring: Vec3[], col: number[], flutter: number) {
    const mid = geo.vert(centre, UP, 0.0, 0.0, 1.0, flutter, 0.0, 0.0, col);
    const ids: int[] = [];
    for (const p of ring) {
        ids.push(geo.vert(p, UP, 0.0, 0.0, 1.0, flutter, 0.0, 0.0, col));
    }
    for (let i = 0; i < ids.length; i++) {
        geo.tri(mid, ids[i], ids[(i + 1) % ids.length]);
    }
}

// A card becomes a star of `points` alternating long and short teeth.
function casterLeaf(geo: Geo, card: Card, points: int, scale: number, rand: Rng) {
    const ring: Vec3[] = [];
    const turn = rand.next() * 6.283;
    for (let i = 0; i < points; i++) {
        const a = turn + (i / points) * Math.PI * 2.0;
        const q = (i % 2 != 0 ? 0.42 + rand.next() * 0.16 : 0.84 + rand.next() * 0.26) * scale;
        ring.push(V0().copy(card.c).addScaledVector(card.r, Math.cos(a) * q * card.w * 0.5).addScaledVector(card.u, Math.sin(a) * q * card.h * 0.5));
    }
    emitFan(geo, card.c.clone(), ring, card.col, 0.6);
}

function cardAt(card: Card, x: number, y: number): Vec3 {
    return V0().copy(card.c).addScaledVector(card.r, x * card.w * 0.5).addScaledVector(card.u, y * card.h * 0.5);
}

const CONE_STEPS: number[] = [0.45, -0.1, -0.62, -0.95];

// A narrow upright core card becomes a toothed cone.
function casterCone(geo: Geo, card: Card, rand: Rng) {
    const ring: Vec3[] = [cardAt(card, 0.0, 1.0)];
    // each side's teeth top down (outer tip, inner notch per step); the right side runs bottom up,
    // drawing its random tip widths in the original's top-down order first
    const n = CONE_STEPS.length;
    const jitter: number[] = [];
    for (let s = 0; s < 2; s++) {
        const side = s == 0 ? -1.0 : 1.0;
        jitter.length = 0;
        for (let i = 0; i < n; i++) {
            jitter.push(0.8 + rand.next() * 0.3);
        }
        for (let k = 0; k < n; k++) {
            const i = s == 0 ? k : n - 1 - k;
            const y = CONE_STEPS[i];
            const w = (1.0 - (y + 1.0) / 2.0) * 0.82 + 0.06;
            const tip = cardAt(card, side * w * jitter[i], y);
            const notch = cardAt(card, side * w * 0.45, y - 0.16);
            if (s == 0) {
                ring.push(tip);
                ring.push(notch);
            } else {
                ring.push(notch);
                ring.push(tip);
            }
        }
    }
    emitFan(geo, cardAt(card, 0.0, -0.35), ring, card.col, 0.1);
}

function sprayAt(s: Spray, side: Vec3, widthScale: number, t: number, w: number): Vec3 {
    const p = V0().copy(s.base).addScaledVector(s.dir, s.len * t).addScaledVector(side, w * s.width * 0.5 * widthScale);
    p.y += s.len * (-s.droop * Math.sin(t * Math.PI * 0.62) + s.lift * t * t * t) - Math.abs(w) * s.width * s.roof * widthScale;
    return p;
}

// [t, w] pairs of a spray's toothed outline (one side; mirrored for the other).
const SPRAY_TEETH: number[] = [0.2, 0.82, 0.34, 0.34, 0.52, 0.84, 0.66, 0.28, 0.8, 0.56];
const SPRAY_TOOTH: number[] = [0.4, 0.84];

function casterSpray(geo: Geo, s: Spray, teeth: int, widthScale: number) {
    const side = V0().crossVectors(UP, s.dir).normalize();
    const outline = teeth > 2 ? SPRAY_TEETH : SPRAY_TOOTH;
    const pairs: int = outline.length >> 1;
    const ring: Vec3[] = [sprayAt(s, side, widthScale, 0.0, 0.0)];
    for (let i = 0; i < pairs; i++) {
        ring.push(sprayAt(s, side, widthScale, outline[i * 2], outline[i * 2 + 1]));
    }
    ring.push(sprayAt(s, side, widthScale, 1.02, 0.0));
    for (let i = pairs - 1; i >= 0; i--) {
        ring.push(sprayAt(s, side, widthScale, outline[i * 2], -outline[i * 2 + 1]));
    }
    emitFan(geo, sprayAt(s, side, widthScale, 0.46, 0.0), ring, s.col, 0.5);
}

// Outline of the whole tree as the sun sees it, for the far cascade: widest reach in each height band.
function silhouette(out: Silhouette, leaf: Geo, wood: Geo, height: number) {
    const bands: int = 11;
    // a Float32Array in the original: every store rounds
    const reach: number[] = [];
    for (let b = 0; b < bands; b++) {
        reach.push(0.0);
    }
    widestReach(reach, leaf, height);
    widestReach(reach, wood, height);
    for (let b = 0; b <= bands; b++) {
        const y = (b / bands) * height;
        const w = b == bands ? 0.05 : (reach[b] * 0.8 + (b > 0 ? reach[b - 1] : reach[b]) * 0.1) * (b % 2 != 0 ? 1.0 : 0.84);
        out.pos.push(-w);
        out.pos.push(y);
        out.pos.push(0.0);
        out.pos.push(w);
        out.pos.push(y);
        out.pos.push(0.0);
        if (b < bands) {
            const a: int = b * 2;
            out.idx.push(a);
            out.idx.push(a + 1);
            out.idx.push(a + 2);
            out.idx.push(a + 1);
            out.idx.push(a + 3);
            out.idx.push(a + 2);
        }
    }
}

function widestReach(reach: number[], geo: Geo, height: number) {
    const bands: int = reach.length;
    for (let i = 0; i < geo.pos.length; i += 3) {
        const y = geo.pos[i + 1];
        const b: int = Math.max(0, Math.min(bands - 1, Math.floor((y / height) * bands)));
        reach[b] = Math.fround(Math.max(reach[b], Math.abs(geo.pos[i])));
    }
}
