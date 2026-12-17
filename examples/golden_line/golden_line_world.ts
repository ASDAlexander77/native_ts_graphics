// The Golden Line's world, generated on the CPU: the seeded noise, the endless line's set pieces,
// the railway's centre line, the ground's height and colour, and the terrain mesh of one 200 m
// chunk. A port of golden-line's src/core and src/world (github.com/StarKnightt/golden-line, MIT
// License, Copyright (c) 2026 Prasenjit (StarKnightt)), which computes in doubles and in 32-bit
// integers as the JavaScript does, so the same seed gives the same world (checked against the
// original's arrays).
//
// Imported with `import { ... } from "./golden_line_world";` (from examples/), and listed in the
// example's add_tslang_example sources.

// --- Math (src/core/math.js) ---------------------------------------------------------------------

export function saturate(v: number): number {
    return v < 0.0 ? 0.0 : v > 1.0 ? 1.0 : v;
}

export function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

// GLSL's smoothstep, also for e0 > e1 (a falling edge).
export function smoothstep(e0: number, e1: number, v: number): number {
    const t = saturate((v - e0) / (e1 - e0));
    return t * t * (3.0 - 2.0 * t);
}

export function deg(d: number): number {
    return (d * Math.PI) / 180.0;
}

// sRGB byte hex to linear RGB, into out at offset.
export function linearFromHex(hex: int, out: number[], offset: int) {
    for (let c = 0; c < 3; c++) {
        const v = ((hex >> (16 - c * 8)) & 255) / 255.0;
        out[offset + c] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
}

// --- Hashing and random streams (src/core/rng.js) ----------------------------------------------

// JavaScript's ToInt32 of a double that holds an integer (as `x | 0`).
export function toInt32(x: number): int {
    let y = x - 4294967296.0 * Math.floor(x / 4294967296.0);
    if (y >= 2147483648.0) {
        y -= 4294967296.0;
    }
    const i: int = y;
    return i;
}

// The rng.js constants.
const H0: int = 0x9e3779b9;
const H1: int = 0x85ebca6b;
const H2: int = 0x2c1b3c6d;
const H3: int = 0xc2b2ae35;
const H4: int = 0x297a2d39;
const H5: int = 0x27d4eb2f;
const H6: int = 0x165667b1;
const MULBERRY: int = 0x6d2b79f5;

// Math.hypot as V8 computes it (scaled by the largest value, Kahan-summed): tslang's own differs in
// the last bit for about a third of all inputs.
function hypotStep(sum: number[], v: number, m: number) {
    const n = v / m;
    const summand = n * n - sum[1];
    const preliminary = sum[0] + summand;
    sum[1] = (preliminary - sum[0]) - summand;
    sum[0] = preliminary;
}

export function hypot2(a: number, b: number): number {
    const x = Math.abs(a);
    const y = Math.abs(b);
    const m = Math.max(x, y);
    if (m == 0.0) {
        return 0.0;
    }
    const sum: number[] = [0.0, 0.0];
    hypotStep(sum, x, m);
    hypotStep(sum, y, m);
    return Math.sqrt(sum[0]) * m;
}

export function hypot3(a: number, b: number, c: number): number {
    const x = Math.abs(a);
    const y = Math.abs(b);
    const z = Math.abs(c);
    const m = Math.max(x, Math.max(y, z));
    if (m == 0.0) {
        return 0.0;
    }
    const sum: number[] = [0.0, 0.0];
    hypotStep(sum, x, m);
    hypotStep(sum, y, m);
    hypotStep(sum, z, m);
    return Math.sqrt(sum[0]) * m;
}

export function hash32(a: int, b: int, c: int): number {
    let h: int = H0 ^ Math.imul(a, H1);
    h = Math.imul(h ^ (h >>> 15), H2);
    h = h ^ Math.imul(b, H3);
    h = Math.imul(h ^ (h >>> 13), H4);
    h = h ^ Math.imul(c, H5);
    h = Math.imul(h ^ (h >>> 16), H6);
    return (h ^ (h >>> 15)) >>> 0;
}

// Uniform [0, 1) from integer coordinates.
export function hashFloat(a: int, b: int, c: int): number {
    return hash32(a, b, c) / 4294967296.0;
}

@final
export class Rng {
    private s: int;

    constructor(seed: number) {
        this.s = toInt32(seed);
    }

    // mulberry32
    next(): number {
        this.s = this.s + MULBERRY;
        let t: int = this.s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t = t ^ (t + Math.imul(t ^ (t >>> 7), t | 61));
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296.0;
    }

    range(a: number, b: number): number {
        return a + (b - a) * this.next();
    }

    int(a: int, b: int): int {
        const i: int = Math.floor(this.range(a, b + 1));
        return i;
    }

    sign(): int {
        return this.next() < 0.5 ? -1 : 1;
    }

    chance(p: number): boolean {
        return this.next() < p;
    }

    // An index into a list of `length` entries (rng.js's pick, which returns the entry).
    pick(length: int): int {
        const i: int = Math.floor(this.next() * length);
        return i;
    }

    shuffle(list: int[]) {
        for (let i = list.length - 1; i > 0; i--) {
            const j: int = Math.floor(this.next() * (i + 1));
            const t = list[i];
            list[i] = list[j];
            list[j] = t;
        }
    }
}

// --- Seeded 2D simplex noise (src/core/noise.js), output roughly in [-1, 1] -----------------------

const F2 = 0.5 * (Math.sqrt(3.0) - 1.0);
const G2 = (3.0 - Math.sqrt(3.0)) / 6.0;

@final
export class Noise {
    private perm: int[] = [];
    private permMod8: int[] = [];
    private grad: number[] = [1.0, 1.0, -1.0, 1.0, 1.0, -1.0, -1.0, -1.0, 1.0, 0.0, -1.0, 0.0, 0.0, 1.0, 0.0, -1.0];

    constructor(seed: int) {
        const rand = new Rng(seed);
        const p: int[] = [];
        for (let i = 0; i < 256; i++) {
            p.push(i);
        }
        for (let i = 255; i > 0; i--) {
            const j: int = Math.floor(rand.next() * (i + 1));
            const t = p[i];
            p[i] = p[j];
            p[j] = t;
        }
        for (let i = 0; i < 512; i++) {
            this.perm.push(p[i & 255]);
            this.permMod8.push((p[i & 255] & 7) * 2);
        }
    }

    noise2(xin: number, yin: number): number {
        const s = (xin + yin) * F2;
        const i: int = Math.floor(xin + s);
        const j: int = Math.floor(yin + s);
        const t = (i + j) * G2;
        const x0 = xin - i + t;
        const y0 = yin - j + t;
        const i1: int = x0 > y0 ? 1 : 0;
        const j1: int = x0 > y0 ? 0 : 1;
        const x1 = x0 - i1 + G2;
        const y1 = y0 - j1 + G2;
        const x2 = x0 - 1.0 + 2.0 * G2;
        const y2 = y0 - 1.0 + 2.0 * G2;
        const ii = i & 255;
        const jj = j & 255;
        const perm = this.perm;
        const permMod8 = this.permMod8;
        const grad = this.grad;
        let n = 0.0;
        let a = 0.5 - x0 * x0 - y0 * y0;
        if (a > 0.0) {
            const g = permMod8[ii + perm[jj]];
            a *= a;
            n += a * a * (grad[g] * x0 + grad[g + 1] * y0);
        }
        let b = 0.5 - x1 * x1 - y1 * y1;
        if (b > 0.0) {
            const g = permMod8[ii + i1 + perm[jj + j1]];
            b *= b;
            n += b * b * (grad[g] * x1 + grad[g + 1] * y1);
        }
        let c = 0.5 - x2 * x2 - y2 * y2;
        if (c > 0.0) {
            const g = permMod8[ii + 1 + perm[jj + 1]];
            c *= c;
            n += c * c * (grad[g] * x2 + grad[g + 1] * y2);
        }
        return 70.0 * n;
    }

    // noise.js's fbm(x, y, octaves) with its default gain 0.5 and lacunarity 2.03.
    fbm(x: number, y: number, octaves: int): number {
        let sum = 0.0;
        let amp = 0.5;
        let f = 1.0;
        for (let o = 0; o < octaves; o++) {
            sum += amp * this.noise2(x * f + o * 17.13, y * f - o * 9.71);
            f *= 2.03;
            amp *= 0.5;
        }
        return sum;
    }

    // Ridged fractal in [0, 1]: sharp crests for mountain lines.
    ridged(x: number, y: number, octaves: int): number {
        let sum = 0.0;
        let amp = 0.5;
        let f = 1.0;
        let prev = 1.0;
        for (let o = 0; o < octaves; o++) {
            let n = 1.0 - Math.abs(this.noise2(x * f + o * 31.7, y * f + o * 3.3));
            n *= n;
            sum += n * amp * prev;
            prev = n;
            f *= 2.07;
            amp *= 0.5;
        }
        return Math.min(1.0, sum);
    }

    noise1(x: number, lane: number): number {
        return this.noise2(x, lane * 57.31 + 0.5);
    }
}

function imin(a: int, b: int): int {
    return a < b ? a : b;
}

function imax(a: int, b: int): int {
    return a > b ? a : b;
}

// --- World-wide constants (src/world/config.js) --------------------------------------------------

export const SEED: int = 1927;
export const CHUNK_LEN = 200.0;          // metres of line per streamed chunk
export const ORIGIN_STEP = 1024.0;       // the floating origin snaps by this; world-space patterns tile in a divisor of it
export const START_Z = 1675.0;           // where the opening shot begins: the lake is already in view
export const LAYOUT_BEGIN_Z = -2000.0;

// The first view, composed like a film set (lateral figures in metres from the line, + the sun side).
export const OPENING_Z0 = 1545.0;
export const OPENING_Z1 = 2110.0;
export const OPENING_NEAR = -78.0;
const OPENING_LANE = 25.0;
const OPENING_GREEN = 38.0;
const OPENING_HEDGE = 60.5;
export const OPENING_FAR = 64.0;

// One sun, at a fixed azimuth measured from +Z (the direction of travel) toward +X.
export const SUN_AZIMUTH = deg(38.0);
export const SUN_DIR_X = Math.sin(SUN_AZIMUTH);
export const SUN_DIR_Z = Math.cos(SUN_AZIMUTH);

export const FORMATION = -0.78;          // terrain level under the ballast prism, relative to the rail head
export const TUNNEL_COVER = 11.0;        // natural ground must be this far above the rail at the portal
export const PORTAL_HALF_W = 9.0;        // stone facade half-width; terrain quads inside it at the portal are omitted
export const TERRAIN_HALF_W = 2600.0;    // lateral reach of the terrain on each side of the line

// --- The endless line as a sequence of set pieces (src/world/layout.js) --------------------------

export const SEG_FIELDS: int = 0;
export const SEG_LAKE: int = 1;
export const SEG_PINE: int = 2;
export const SEG_TUNNEL: int = 3;
export const SEG_VIADUCT: int = 4;
export const SEG_TOWN: int = 5;
export const SEG_RIVER: int = 6;

// From the type names in layout.js: their length * 131 + first character code seeds each segment.
const SEG_NAME_SALT: int[] = [6 * 131 + 102, 4 * 131 + 108, 4 * 131 + 112, 6 * 131 + 116, 7 * 131 + 118, 4 * 131 + 116, 5 * 131 + 114];
const SEG_LENGTH_MIN: number[] = [480.0, 640.0, 460.0, 620.0, 760.0, 600.0, 420.0];
const SEG_LENGTH_MAX: number[] = [760.0, 860.0, 700.0, 760.0, 900.0, 700.0, 560.0];

// The hand-picked opening, so the first minute plays like the start of a film.
const OPENING_TYPES: int[] = [SEG_FIELDS, SEG_FIELDS, SEG_LAKE, SEG_PINE, SEG_TUNNEL, SEG_VIADUCT, SEG_FIELDS, SEG_TOWN, SEG_RIVER];
const OPENING_LENGTHS: number[] = [2600.0, 650.0, 880.0, 560.0, 680.0, 840.0, 620.0, 640.0, 480.0];

const NAMES_A: string[] = ["Ash", "Elm", "Mill", "Kings", "Alder", "Raven", "Stone", "Otter", "Hollin", "Brack", "Wick", "Thorn", "Marl", "Fern", "Gold", "Harrow", "Linden", "Cray", "Wren", "Birch"];
const NAMES_B: string[] = ["ford", "combe", "bury", "wick", "stead", "ley", "brook", "mere", "holt", "by", "dale", "worth", "field", "gate", "moor", "thorpe"];
const NAMES_C: string[] = ["", "", "", " Halt", " Junction", " Road", " Vale", " St. Anne"];

@final
export class Segment {
    index: int;
    type: int;
    z0: number;
    z1: number;
    zc: number;
    length: number;
    side: int;
    seed: number;
    // lake: centre z, offset from the line, radii
    lakeZ = 0.0;
    lakeOffset = 0.0;
    lakeRx = 0.0;
    lakeRz = 0.0;
    // viaduct valley, tunnel ridge, river, town: centre z; half width (valley, ridge), depth
    // (valley), height (ridge), width (river), phase, amplitude (valley, river), skew (river)
    featureZ = 0.0;
    half = 0.0;
    depth = 0.0;
    height = 0.0;
    width = 0.0;
    phase = 0.0;
    amp = 0.0;
    skew = 0.0;
    townName = "";

    constructor(index: int, type: int, z0: number, z1: number, side: int, seed: number) {
        this.index = index;
        this.type = type;
        this.z0 = z0;
        this.z1 = z1;
        this.zc = (z0 + z1) / 2.0;
        this.length = z1 - z0;
        this.side = side;
        this.seed = seed;
    }
}

@final
export class Layout {
    segments: Segment[] = [];
    private rng: Rng;
    private seed: int;
    private nextZ = LAYOUT_BEGIN_Z;
    private bag: int[] = [];
    private bagNext: int = 0;
    private lastType: int = -1;
    private townNames: string[] = [];

    constructor(seed: int) {
        this.seed = seed;
        this.rng = new Rng(hash32(seed, 77, 0));
    }

    private makeName(r: Rng): string {
        for (let i = 0; i < 20; i++) {
            const a = NAMES_A[r.pick(NAMES_A.length)];
            const b = NAMES_B[r.pick(NAMES_B.length)];
            const c = NAMES_C[r.pick(NAMES_C.length)];
            const n = a + b + c;
            let taken = false;
            for (const t of this.townNames) {
                if (t == n) {
                    taken = true;
                }
            }
            if (!taken) {
                this.townNames.push(n);
                return n;
            }
        }
        const a = NAMES_A[r.pick(NAMES_A.length)];
        return a + NAMES_B[r.pick(NAMES_B.length)];
    }

    // Every bag holds each marquee view once, so the shots keep coming back without a fixed rhythm.
    private refillBag() {
        const base: int[] = [SEG_FIELDS, SEG_LAKE, SEG_PINE, SEG_TUNNEL, SEG_VIADUCT, SEG_TOWN, SEG_RIVER, SEG_FIELDS];
        for (let attempt = 0; attempt < 60; attempt++) {
            const shuffled: int[] = [];
            for (const t of base) {
                shuffled.push(t);
            }
            this.rng.shuffle(shuffled);
            // A tunnel should often open onto a view: pull the viaduct or lake right after it.
            const ti = shuffled.indexOf(SEG_TUNNEL);
            const view: int = this.rng.chance(0.6) ? SEG_VIADUCT : SEG_LAKE;
            const vi = shuffled.indexOf(view);
            const order: int[] = [];
            for (let k = 0; k < shuffled.length; k++) {
                if (k == vi) {
                    continue;
                }
                order.push(shuffled[k]);
                if (shuffled[k] == SEG_TUNNEL) {
                    order.push(view);
                }
            }
            let ok = ti >= 0;
            let prev = this.lastType;
            for (const t of order) {
                if (t == prev) {
                    ok = false;
                    break;
                }
                if ((t == SEG_TOWN && (prev == SEG_TUNNEL || prev == SEG_VIADUCT))
                    || (prev == SEG_TOWN && (t == SEG_TUNNEL || t == SEG_VIADUCT))) {
                    ok = false;
                    break;
                }
                prev = t;
            }
            if (ok || attempt == 59) {
                this.bag = order;
                this.bagNext = 0;
                return;
            }
        }
    }

    private push(type: int, length: number) {
        const index = this.segments.length;
        const r = new Rng(hash32(this.seed, 1000 + index, SEG_NAME_SALT[type]));
        const z0 = this.nextZ;
        const z1 = z0 + length;
        const zc = (z0 + z1) / 2.0;
        const side = r.sign();
        const seg = new Segment(index, type, z0, z1, side, hash32(this.seed, index, 4242));
        if (type == SEG_LAKE) {
            // The opening lake sits toward the sun so the first frame has a glitter path.
            if (index == 2) {
                seg.side = 1;
            }
            seg.lakeZ = zc + r.range(-40.0, 60.0);
            seg.lakeOffset = r.range(190.0, 260.0);
            seg.lakeRx = r.range(120.0, 165.0);
            seg.lakeRz = r.range(230.0, Math.min(320.0, length * 0.4));
        } else if (type == SEG_VIADUCT) {
            seg.featureZ = zc + r.range(-20.0, 20.0);
            seg.half = r.range(205.0, 245.0);
            seg.depth = r.range(48.0, 64.0);
            seg.phase = r.range(0.0, 6.283);
            seg.amp = r.range(45.0, 85.0);
        } else if (type == SEG_TUNNEL) {
            seg.featureZ = zc + r.range(-25.0, 25.0);
            seg.half = r.range(190.0, 230.0);
            seg.height = r.range(46.0, 62.0);
            seg.phase = r.range(0.0, 6.283);
        } else if (type == SEG_RIVER) {
            seg.featureZ = zc + r.range(-50.0, 50.0);
            seg.width = r.range(13.0, 19.0);
            seg.phase = r.range(0.0, 6.283);
            seg.amp = r.range(35.0, 70.0);
            seg.skew = r.range(-0.25, 0.25);
        } else if (type == SEG_TOWN) {
            seg.featureZ = zc;
            seg.townName = this.makeName(r);
        }
        this.segments.push(seg);
        this.nextZ = z1;
        this.lastType = type;
    }

    private generateNext() {
        if (this.segments.length < OPENING_TYPES.length) {
            const i = this.segments.length;
            this.push(OPENING_TYPES[i], OPENING_LENGTHS[i]);
            return;
        }
        if (this.bagNext >= this.bag.length) {
            this.refillBag();
        }
        const type = this.bag[this.bagNext];
        this.bagNext++;
        this.push(type, Math.round(this.rng.range(SEG_LENGTH_MIN[type], SEG_LENGTH_MAX[type])));
    }

    ensure(z: number) {
        while (this.nextZ <= z) {
            this.generateNext();
        }
    }

    indexAt(z: number): int {
        this.ensure(z + 1.0);
        let lo = 0;
        let hi = this.segments.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.segments[mid].z0 <= z) {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        return lo;
    }

    @lends("this")
    segmentAt(z: number): Segment {
        return this.segments[this.indexAt(z)];
    }

    // The index of the first segment of `type` whose centre lies beyond z (layout.js's nextOfType).
    nextOfType(type: int, z: number): int {
        let i = this.indexAt(z);
        for (;;) {
            while (i >= this.segments.length) {
                this.generateNext();
            }
            const seg = this.segments[i];
            if (seg.type == type && seg.zc > z) {
                return i;
            }
            i++;
        }
    }

    // The indices in segments of all segments overlapping [a, b].
    inRange(a: number, b: number): int[] {
        this.ensure(b + 1.0);
        const out: int[] = [];
        for (let i = this.indexAt(Math.max(a, LAYOUT_BEGIN_Z)); i < this.segments.length && this.segments[i].z0 <= b; i++) {
            out.push(i);
        }
        return out;
    }
}

// A cache's slot for a key (its index in an owned array), or -1.
function wlSlotGet(slots: Map<int, int>, key: int): int {
    return slots.has(key) ? slots.get(key)! : -1;
}

// --- The railway's centre line (src/world/track.js) ----------------------------------------------
// z is the direction of travel; the line is x = X(z), y = Y(z), Y the rail head's height.

const X_STEP = 2.0;

@final
class TrackAnchor {
    constructor(public zc: number, public dx: number, public y: number) {
    }
}

@final
export class Track {
    layout: Layout;
    noise: Noise;
    // Cached lists of segment indices and anchors, by slot.
    private binSlots = new Map<int, int>();
    private binLists: int[][] = [];
    private anchorSlots = new Map<int, int>();
    private anchorList: TrackAnchor[] = [];
    private xs: number[] = [];
    // arc[i]: the distance along the line at z = LAYOUT_BEGIN_Z + i (metres)
    private arc: number[] = [];
    private lastX = 0.0;
    private lastY = 0.0;

    @keeps("layout", "noise")
    constructor(layout: Layout, noise: Noise) {
        this.layout = layout;
        this.noise = noise;
        this.xs.push(this.rawX(LAYOUT_BEGIN_Z));
        this.arc.push(0.0);
        this.lastX = this.X(LAYOUT_BEGIN_Z);
        this.lastY = this.Y(LAYOUT_BEGIN_Z);
    }

    private rawX(z: number): number {
        return 66.0 * this.noise.noise1(z / 1280.0, 3.0) + 15.0 * this.noise.noise1(z / 540.0, 8.0);
    }

    private rawY(z: number): number {
        return 3.0 * this.noise.noise1(z / 1750.0, 12.0) + 0.9 * this.noise.noise1(z / 690.0, 19.0);
    }

    // Stations are straight and level; viaducts and river bridges are level.
    @lends("this")
    private flatteners(z: number): int[] {
        const bin: int = Math.floor(z / 128.0);
        const slot = wlSlotGet(this.binSlots, bin);
        if (slot >= 0) {
            return this.binLists[slot];
        }
        const list: int[] = [];
        for (const i of this.layout.inRange(bin * 128.0 - 440.0, bin * 128.0 + 570.0)) {
            const type = this.layout.segments[i].type;
            if (type == SEG_TOWN || type == SEG_VIADUCT || type == SEG_RIVER) {
                list.push(i);
            }
        }
        this.binSlots.set(bin, this.binLists.length);
        this.binLists.push(list);
        return this.binLists[this.binLists.length - 1];
    }

    @lends("this")
    private anchor(seg: Segment): TrackAnchor {
        const slot = wlSlotGet(this.anchorSlots, seg.index);
        if (slot >= 0) {
            return this.anchorList[slot];
        }
        const zc = seg.featureZ;
        this.anchorSlots.set(seg.index, this.anchorList.length);
        this.anchorList.push(new TrackAnchor(zc, (this.rawX(zc + 5.0) - this.rawX(zc - 5.0)) / 10.0, this.rawY(zc)));
        return this.anchorList[this.anchorList.length - 1];
    }

    // Stations straighten the line by blending the SLOPE and integrating it, so curvature stays gentle.
    private blendedSlope(z: number): number {
        let slope = (this.rawX(z + 2.0) - this.rawX(z - 2.0)) / 4.0;
        for (const sIndex of this.flatteners(z)) {
            const s = this.layout.segments[sIndex];
            if (s.type != SEG_TOWN) {
                continue;
            }
            const a = this.anchor(s);
            const w = smoothstep(430.0, 165.0, Math.abs(z - a.zc));
            if (w > 0.0) {
                slope = lerp(slope, a.dx, w);
            }
        }
        return slope;
    }

    private ensureX(i: int) {
        const xs = this.xs;
        while (xs.length <= i) {
            const z = LAYOUT_BEGIN_Z + (xs.length - 1) * X_STEP;
            xs.push(xs[xs.length - 1] + this.blendedSlope(z + X_STEP / 2.0) * X_STEP);
        }
    }

    // Catmull-Rom through the integrated table: smooth position and slope.
    X(z: number): number {
        const f = Math.max(1.0, (z - LAYOUT_BEGIN_Z) / X_STEP);
        const i: int = Math.floor(f);
        this.ensureX(i + 2);
        const t = f - i;
        const xs = this.xs;
        const p0 = xs[i - 1];
        const p1 = xs[i];
        const p2 = xs[i + 1];
        const p3 = xs[i + 2];
        return p1 + 0.5 * t * (p2 - p0 + t * (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3 + t * (3.0 * (p1 - p2) + p3 - p0)));
    }

    Y(z: number): number {
        let y = this.rawY(z);
        for (const sIndex of this.flatteners(z)) {
            const s = this.layout.segments[sIndex];
            const a = this.anchor(s);
            const reach = s.type == SEG_VIADUCT ? 420.0 : 320.0;
            const w = smoothstep(reach, reach - 170.0, Math.abs(z - a.zc));
            if (w > 0.0) {
                y = lerp(y, a.y, w);
            }
        }
        return y;
    }

    slopeX(z: number): number {
        return (this.X(z + 1.0) - this.X(z - 1.0)) / 2.0;
    }

    slopeY(z: number): number {
        return (this.Y(z + 1.0) - this.Y(z - 1.0)) / 2.0;
    }

    private extendArc() {
        const z = LAYOUT_BEGIN_Z + this.arc.length;
        const x = this.X(z);
        const y = this.Y(z);
        const dx = x - this.lastX;
        const dy = y - this.lastY;
        this.arc.push(this.arc[this.arc.length - 1] + Math.sqrt(dx * dx + dy * dy + 1.0));
        this.lastX = x;
        this.lastY = y;
    }

    // Distance along the line at z.
    sOfZ(z: number): number {
        const f = Math.max(0.0, z - LAYOUT_BEGIN_Z);
        const i: int = Math.floor(f);
        while (this.arc.length <= i + 1) {
            this.extendArc();
        }
        return this.arc[i] + (this.arc[i + 1] - this.arc[i]) * (f - i);
    }

    zOfS(s: number): number {
        while (this.arc[this.arc.length - 1] <= s) {
            this.extendArc();
        }
        let lo = 0;
        let hi = this.arc.length - 1;
        while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (this.arc[mid] <= s) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let span = this.arc[hi] - this.arc[lo];
        if (span == 0.0) {
            span = 1.0;
        }
        return LAYOUT_BEGIN_Z + (lo + (s - this.arc[lo]) / span);
    }
}

// --- A town's plan (src/world/town.js): streets, lanes, houses, church, lamps, in (d, z): d is the offset from the line

@final
export class Street {
    constructor(public d: number, public z0: number, public z1: number, public width: number) {
    }
}

@final
export class Lane {
    constructor(public z: number, public d0: number, public d1: number, public width: number) {
    }
}

@final
export class House {
    constructor(public d: number, public z: number, public radius: number, public variant: int,
        public yaw: number, public scale: number, public tint: number) {
    }
}

// A gas lamp: on the platform, or along a street.
export const LAMP_PLATFORM: int = 0;
export const LAMP_STREET: int = 1;

@final
export class Lamp {
    constructor(public d: number, public z: number, public kind: int) {
    }
}

const HOUSE_VARIANTS: int = 6;

@final
export class TownPlan {
    name: string;
    zc: number;
    side: int;
    streets: Street[] = [];
    lanes: Lane[] = [];
    houses: House[] = [];
    lamps: Lamp[] = [];
    churchD: number;
    churchZ: number;
    churchYaw: number;
    private buildingD: number;
    private buildingZ: number;

    constructor(seg: Segment) {
        const r = new Rng(hash32(toInt32(seg.seed), 99, 0));
        const zc = seg.featureZ;
        const side = seg.side;
        this.name = seg.townName;
        this.zc = zc;
        this.side = side;
        this.buildingD = side * 12.4;
        this.buildingZ = zc - 6.0;
        const crossingZ = zc + 118.0;
        this.streets.push(new Street(side * 30.0, zc - 170.0, zc + 170.0, 6.5));
        this.streets.push(new Street(side * 68.0, zc - 130.0, zc + 120.0, 5.5));
        this.streets.push(new Street(-side * 34.0, zc - 90.0, zc + 130.0, 4.5));
        this.lanes.push(new Lane(crossingZ, -side * 90.0, side * 120.0, 5.0));
        this.lanes.push(new Lane(zc - 74.0, side * 22.0, side * 110.0, 4.5));
        this.churchD = side * (94.0 + r.range(-6.0, 8.0));
        this.churchZ = zc + r.range(-52.0, 24.0);
        this.churchYaw = r.range(-0.2, 0.2);

        // Houses front the streets, then a looser scatter fills the edges.
        for (let si = 0; si < this.streets.length; si++) {
            const s = this.streets[si];
            for (let z = s.z0 + 6.0; z < s.z1; z += r.range(11.0, 16.0)) {
                for (let face = -1; face <= 1; face += 2) {
                    if (!r.chance(0.82)) {
                        continue;
                    }
                    const variant = r.int(0, HOUSE_VARIANTS - 1);
                    const radius = variant >= 4 ? 7.2 : 5.6;
                    const d = s.d + face * (s.width / 2.0 + r.range(5.2, 8.2));
                    const hz = z + r.range(-2.0, 2.0);
                    if (this.clash(d, hz, radius)) {
                        continue;
                    }
                    const yaw = (face > 0 ? -Math.PI / 2.0 : Math.PI / 2.0) + r.range(-0.08, 0.08);
                    const scale = r.range(0.9, 1.12);
                    this.houses.push(new House(d, hz, radius, variant, yaw, scale, r.next()));
                }
            }
        }
        for (let i = 0; i < 40; i++) {
            const towardSide = r.chance(0.75);
            const d = (towardSide ? side : -side) * r.range(40.0, 165.0);
            const z = zc + r.range(-210.0, 210.0);
            const variant = r.int(0, HOUSE_VARIANTS - 1);
            const radius = 7.0;
            if (this.clash(d, z, radius)) {
                continue;
            }
            const yaw = r.range(0.0, Math.PI * 2.0);
            const scale = r.range(0.85, 1.05);
            this.houses.push(new House(d, z, radius, variant, yaw, scale, r.next()));
        }

        // platform lamps, then the street lamps (the station's platform is 92 m long)
        for (let z = zc - 92.0 / 2.0 + 8.0; z <= zc + 92.0 / 2.0 - 6.0; z += 15.5) {
            this.lamps.push(new Lamp(side * 6.4, z, LAMP_PLATFORM));
        }
        for (let si = 0; si < this.streets.length; si++) {
            const s = this.streets[si];
            for (let z = s.z0 + 10.0; z < s.z1; z += 34.0) {
                this.lamps.push(new Lamp(s.d + s.width / 2.0 + 0.6, z + r.range(-3.0, 3.0), LAMP_STREET));
            }
        }
    }

    private clash(d: number, z: number, rad: number): boolean {
        if (Math.abs(d - this.buildingD) < 14.0 && Math.abs(z - this.buildingZ) < 24.0) {
            return true;
        }
        if (hypot2(d - this.churchD, z - this.churchZ) < rad + 17.0) {
            return true;
        }
        for (const l of this.lanes) {
            if (Math.abs(z - l.z) < l.width / 2.0 + rad * 0.8 && d * Math.sign(l.d1) > -90.0) {
                return true;
            }
        }
        for (const s of this.streets) {
            if (Math.abs(d - s.d) < s.width / 2.0 + 3.2 && z > s.z0 - 4.0 && z < s.z1 + 4.0) {
                return true;
            }
        }
        for (const h of this.houses) {
            if (hypot2(d - h.d, z - h.z) < rad + h.radius + 1.2) {
                return true;
            }
        }
        return Math.abs(d) < 14.0;
    }
}

// --- The ground (src/world/terrain.js) ------------------------------------------------------------
// Rolling base country, then the set-piece landforms (ridge, valley, rivers, lakes, town sites), then
// the railway earthworks. Also answers "what grows here" for colouring.

const SEGMENT_REACH = 720.0;

// What a set piece does to the ground, worked out once per segment.
@final
export class Feature {
    // The feature's centre: the lake's, the valley's, the ridge's, the river's or the town's z,
    // and the lake's, the valley's or the river's x.
    fz = 0.0;
    fx = 0.0;
    // lake
    rx = 0.0;
    rz = 0.0;
    offset = 0.0;
    side: int = 0;
    // valley, ridge
    half = 0.0;
    depth = 0.0;
    height = 0.0;
    phase = 0.0;
    amp = 0.0;
    // river
    width = 0.0;
    skew = 0.0;
    // the water's level (lake, valley, river)
    level = 0.0;
    // valley
    deckY = 0.0;
    floorY = 0.0;
    // town: the line's height at its centre, and its plan
    y = 0.0;
    plan: TownPlan | null = null;
    // the tunnel's portals or the bridge deck's extent, once scanned
    spanSet = false;
    spanA = 0.0;
    spanB = 0.0;
}

// How much of each kind of country is about, along the line.
@final
export class Biome {
    pine = 0.0;
    tunnel = 0.0;
    viaduct = 0.0;
    town = 0.0;
    lake = 0.0;
}

// One farm parcel (terrain.js's field).
@final
export class Field {
    id: int = 0;
    // 0 standing wheat, 1 pasture, 2 stubble, 3 plough, 4 hay meadow, 5 green crop
    kind: int = 0;
    edge = 0.0;
    tint = 0.0;
    hedge = false;
    track = false;
    row: int = 0;
}

// What materialAt fills: the colour (linear RGB), w = [grass, wheat, forest floor, rock],
// e = [ballast, shore, road], f = [how clearly the field's drill rows show, their direction 0 or 1].
@final
export class GroundSample {
    color: number[] = [0.0, 0.0, 0.0];
    w: number[] = [0.0, 0.0, 0.0, 0.0];
    e: number[] = [0.0, 0.0, 0.0];
    f: number[] = [0.0, 0.0];
}

// The ground's palette (sRGB bytes), as offsets into Terrain's linear colours.
const COL_WHEAT_A: int = 0;
const COL_WHEAT_B: int = 3;
const COL_WHEAT_C: int = 6;
const COL_PASTURE: int = 9;
const COL_PASTURE_B: int = 12;
const COL_STUBBLE: int = 15;
const COL_PLOUGH: int = 18;
const COL_MEADOW: int = 21;
const COL_BEET: int = 24;
const COL_BEET_B: int = 27;
const COL_VERGE: int = 30;
const COL_DRY: int = 33;
const COL_SOIL: int = 36;
const COL_FOREST: int = 39;
const COL_FOREST_MOSS: int = 42;
const COL_FAR_FOREST: int = 45;
const COL_ROCK: int = 48;
const COL_ROCK_WARM: int = 51;
const COL_SAND: int = 54;
const COL_MUD: int = 57;
const COL_SEDGE: int = 60;
const COL_REED_BED: int = 63;
const COL_ROAD: int = 66;
const COL_GARDEN: int = 69;
const COL_YARD: int = 72;
const COL_TRACK: int = 75;
const COL_CINDER: int = 78;
const COL_HEATH: int = 81;
const PALETTE: int[] = [
    0xc49a44, 0xd9b862, 0xab8234, 0x566a26, 0x758032, 0xc2a268, 0x5a4532, 0x817f36, 0x45581f, 0x5d6a24,
    0x77743a, 0xa88f52, 0x6f5a43, 0x363018, 0x45431d, 0x27321d, 0x7b7065, 0x93806a, 0x8f7b58, 0x4f4330,
    0x55501f, 0x6e5a2a, 0x93805f, 0x6c7436, 0x8a775a, 0xa08a66, 0x716452, 0x6e5f3c,
];

// out = a + (b - a) * t, for the colours at the offsets (out may be a).
function mix3(out: number[], a: number[], ao: int, b: number[], bo: int, t: number) {
    for (let k = 0; k < 3; k++) {
        out[k] = a[ao + k] + (b[bo + k] - a[ao + k]) * t;
    }
}

// The line's state at a z (Terrain.lineStateAt).
export const LINE_GROUND: int = 0;
export const LINE_TUNNEL: int = 1;
export const LINE_BRIDGE: int = 2;

// Water level returned where there is none (terrain.js's null).
export const NO_WATER = -1.0e9;

const FIELD_COS = Math.cos(0.23);
const FIELD_SIN = Math.sin(0.23);

@final
export class Terrain {
    track: Track;
    // Cached features and lists of segment indices, by slot.
    private featureSlots = new Map<int, int>();
    private featureList: Feature[] = [];
    private nearSlots = new Map<int, int>();
    private nearLists: int[][] = [];
    private field = new Field();
    private col: number[] = [];
    private tmp: number[] = [0.0, 0.0, 0.0];
    // townInfluence's results
    townM = 0.0;
    private townSlot = -1;

    @keeps("track")
    constructor(track: Track) {
        this.track = track;
        for (let i = 0; i < PALETTE.length * 3; i++) {
            this.col.push(0.0);
        }
        for (let i = 0; i < PALETTE.length; i++) {
            linearFromHex(PALETTE[i], this.col, i * 3);
        }
    }

    @lends("this")
    get layout(): Layout {
        return this.track.layout;
    }

    @lends("this")
    get noise(): Noise {
        return this.track.noise;
    }

    // The plan of the town townInfluence found.
    @lends("this")
    get townPlan(): TownPlan | null {
        return this.townSlot >= 0 ? this.featureList[this.townSlot].plan : null;
    }

    // The set pieces that shape the ground about z: ridges rise first, then water cuts, then towns
    // level the ground.
    // (Indices in layout.segments.)
    @lends("this")
    near(z: number): int[] {
        const bin: int = Math.floor(z / 100.0);
        const slot = wlSlotGet(this.nearSlots, bin);
        if (slot >= 0) {
            return this.nearLists[slot];
        }
        const segs = this.layout.segments;
        const list: int[] = [];
        for (const i of this.layout.inRange(bin * 100.0 - SEGMENT_REACH, bin * 100.0 + 100.0 + SEGMENT_REACH)) {
            const type = segs[i].type;
            if (type == SEG_FIELDS || type == SEG_PINE) {
                continue;
            }
            // Insertion sort, stable: by order of application, then by index.
            let at = list.length;
            list.push(i);
            while (at > 0 && Terrain.order(segs[list[at - 1]].type) > Terrain.order(type)) {
                list[at] = list[at - 1];
                at--;
            }
            list[at] = i;
        }
        this.nearSlots.set(bin, this.nearLists.length);
        this.nearLists.push(list);
        return this.nearLists[this.nearLists.length - 1];
    }

    private static order(type: int): int {
        return type == SEG_TUNNEL ? 0 : type == SEG_VIADUCT ? 1 : type == SEG_RIVER ? 2 : type == SEG_LAKE ? 3 : 4;
    }

    @lends("this")
    features(seg: Segment): Feature {
        const slot = wlSlotGet(this.featureSlots, seg.index);
        if (slot >= 0) {
            return this.featureList[slot];
        }
        const f = new Feature();
        const track = this.track;
        if (seg.type == SEG_LAKE) {
            f.fz = seg.lakeZ;
            f.fx = track.X(seg.lakeZ) + seg.side * seg.lakeOffset;
            f.rx = seg.lakeRx;
            f.rz = seg.lakeRz;
            f.offset = seg.lakeOffset;
            f.side = seg.side;
            f.level = track.Y(seg.lakeZ) - 3.4;
        } else if (seg.type == SEG_VIADUCT) {
            f.fz = seg.featureZ;
            f.fx = track.X(seg.featureZ);
            f.half = seg.half;
            f.depth = seg.depth;
            f.phase = seg.phase;
            f.amp = seg.amp;
            f.deckY = track.Y(seg.featureZ);
            f.floorY = f.deckY - seg.depth;
            f.level = f.floorY - 0.5;
        } else if (seg.type == SEG_TUNNEL) {
            f.fz = seg.featureZ;
            f.half = seg.half;
            f.height = seg.height;
            f.phase = seg.phase;
        } else if (seg.type == SEG_RIVER) {
            f.fz = seg.featureZ;
            f.fx = track.X(seg.featureZ);
            f.width = seg.width;
            f.phase = seg.phase;
            f.amp = seg.amp;
            f.skew = seg.skew;
            f.level = track.Y(seg.featureZ) - 4.0;
        } else if (seg.type == SEG_TOWN) {
            f.fz = seg.featureZ;
            f.side = seg.side;
            f.y = track.Y(seg.featureZ);
            f.plan = new TownPlan(seg);
        }
        this.featureSlots.set(seg.index, this.featureList.length);
        this.featureList.push(f);
        return this.featureList[this.featureList.length - 1];
    }

    // ---- centre lines of the two meandering water courses ----
    valleyCentre(seg: Segment, f: Feature, x: number): number {
        const noise = this.noise;
        return f.fz + f.amp * (Math.sin((x - f.fx) * 0.0042 + f.phase) - Math.sin(f.phase))
            + 38.0 * (noise.noise1(x / 430.0, seg.index) - noise.noise1(f.fx / 430.0, seg.index));
    }

    valleyRiverZ(seg: Segment, f: Feature, x: number): number {
        return this.valleyCentre(seg, f, x) + 34.0 * Math.sin(x / 97.0 + f.phase * 2.0) + 14.0 * this.noise.noise1(x / 61.0, seg.index + 3);
    }

    riverZ(seg: Segment, f: Feature, x: number): number {
        const noise = this.noise;
        return f.fz + f.skew * (x - f.fx) + f.amp * (Math.sin((x - f.fx) * 0.0085 + f.phase) - Math.sin(f.phase))
            + 16.0 * (noise.noise1(x / 96.0, seg.index) - noise.noise1(f.fx / 96.0, seg.index));
    }

    riverSlope(seg: Segment, f: Feature, x: number): number {
        return (this.riverZ(seg, f, x + 2.0) - this.riverZ(seg, f, x - 2.0)) / 4.0;
    }

    riverWidth(seg: Segment, f: Feature, x: number): number {
        return f.width * (1.0 + 0.22 * this.noise.noise1(x / 130.0, seg.index + 9));
    }

    lakeQ(f: Feature, x: number, z: number): number {
        const qx = (x - f.fx) / f.rx;
        const qz = (z - f.fz) / f.rz;
        return Math.sqrt(qx * qx + qz * qz) + 0.17 * this.noise.noise2(x / 96.0, z / 96.0) + 0.07 * this.noise.noise2(x / 29.0, z / 29.0);
    }

    // ---- landforms ----
    private base(x: number, z: number, d: number, trackY: number, detail: boolean): number {
        const noise = this.noise;
        const ad = Math.abs(d);
        let h = trackY - 1.1;
        h += lerp(2.4, 31.0, smoothstep(30.0, 520.0, ad)) * noise.fbm(x / 290.0, z / 290.0, detail ? 4 : 3) * 1.5;
        h += lerp(0.8, 5.5, smoothstep(14.0, 280.0, ad)) * noise.fbm(x / 78.0 + 5.1, z / 78.0 - 2.7, detail ? 3 : 2) * 1.3;
        if (detail) {
            h += 0.16 * noise.noise2(x / 11.0, z / 11.0) + 0.05 * noise.noise2(x / 3.3, z / 3.3);
        }
        const far = smoothstep(560.0, 1900.0, ad);
        if (far > 0.0) {
            // Broken ranges: gates in the mountains leave long open vistas.
            const gate = smoothstep(-0.4, 0.4, noise.noise2(x / 1900.0 + 11.0, z / 1900.0 - 4.0));
            // Ease off the sharpest crests: a lone spike on the coarse far mesh reads as a pyramid.
            const crest = noise.ridged(x / 840.0, z / 840.0, detail ? 4 : 3);
            h += far * (18.0 + 235.0 * (crest > 0.46 ? 0.46 + (crest - 0.46) * 0.45 : crest) * gate);
        }
        return h;
    }

    // Landforms only: no tunnel cover clamp, no railway earthworks.
    naturalRaw(x: number, z: number, detail: boolean): number {
        const track = this.track;
        const noise = this.noise;
        const trackY = track.Y(z);
        const d = x - track.X(z);
        let h = this.base(x, z, d, trackY, detail);
        const list = this.near(z);
        for (let k = 0; k < list.length; k++) {
            const seg = this.layout.segments[list[k]];
            const f = this.features(seg);
            if (seg.type == SEG_TUNNEL) {
                const zc = f.fz + 34.0 * (Math.sin(d * 0.0058 + f.phase) - Math.sin(f.phase));
                const t = Math.abs(z - zc) / f.half;
                if (t >= 1.0) {
                    continue;
                }
                const shape = (1.0 - t * t) * (1.0 - t * t);
                const lateral = 0.86 + 0.34 * noise.fbm(x / 230.0, z / 230.0, 3) + 0.3 * smoothstep(60.0, 520.0, Math.abs(d));
                h += f.height * shape * lateral + 7.0 * shape * noise.ridged(x / 95.0, z / 95.0, 3) * smoothstep(8.0, 60.0, Math.abs(d));
            } else if (seg.type == SEG_VIADUCT) {
                if (Math.abs(z - f.fz) > 640.0) {
                    continue;
                }
                const zc = this.valleyCentre(seg, f, x);
                const widen = 1.0 + 0.55 * smoothstep(130.0, 950.0, Math.abs(x - f.fx));
                let t = Math.abs(z - zc) / (f.half * widen);
                if (t < 1.4) {
                    t += 0.1 * noise.noise2(x / 135.0, z / 135.0) * smoothstep(0.12, 0.6, t);
                    const p = 1.0 - smoothstep(0.24, 1.06, t);
                    if (p > 0.0) {
                        const floor = f.floorY + 1.4 + 2.0 * noise.fbm(x / 150.0, z / 150.0, 3) + 2.2 * smoothstep(0.0, 0.3, t) + Math.abs(x - f.fx) * 0.004;
                        h = lerp(h, Math.min(h, Math.max(floor, f.level + 0.45)), p);
                    }
                    // Well away from the viaduct the ground mesh is coarse, so there the banks are
                    // made broad and rounded.
                    const coarse = smoothstep(120.0, 240.0, Math.abs(d));
                    const dist = Math.abs(z - this.valleyRiverZ(seg, f, x)) / (1.0 + 0.4 * coarse);
                    if (dist < 16.0 + 10.0 * coarse) {
                        const bed = f.level - 1.7 + 2.9 * smoothstep(4.0, 14.0, dist) + Math.max(0.0, dist - 14.0) * 0.9 * coarse;
                        const kk = 2.4 * coarse;
                        const over = kk > 0.01 ? Math.max(0.0, kk - Math.abs(h - bed)) : 0.0;
                        h = Math.min(h, bed) - (over * over) / (4.0 * Math.max(kk, 0.01));
                    }
                }
            } else if (seg.type == SEG_RIVER) {
                if (Math.abs(z - f.fz) > 640.0) {
                    continue;
                }
                const reach = smoothstep(1150.0, 780.0, Math.abs(d));
                if (reach <= 0.0) {
                    continue;
                }
                const sl = this.riverSlope(seg, f, x);
                const dist = Math.abs(z - this.riverZ(seg, f, x)) / Math.sqrt(1.0 + sl * sl);
                if (dist >= 170.0) {
                    continue;
                }
                const w = this.riverWidth(seg, f, x);
                const top = f.level + 1.0 + Math.max(0.0, dist - w) * 0.075 + 0.5 * noise.noise2(x / 24.0, z / 24.0);
                h = lerp(h, Math.min(h, top), smoothstep(170.0, 85.0, dist) * reach);
                if (dist < w + 5.0) {
                    const bed = f.level - 2.4 + 3.3 * smoothstep(w * 0.45, w + 4.0, dist);
                    h = lerp(h, Math.min(h, bed), reach);
                }
            } else if (seg.type == SEG_LAKE) {
                const dz = Math.abs(z - f.fz);
                if (dz > f.rz * 2.1) {
                    continue;
                }
                // Open the view: keep the ground low between the line and the water.
                const sd = f.side * d;
                if (sd > 5.0 && sd < f.offset + 20.0) {
                    const open = smoothstep(5.0, 34.0, sd) * smoothstep(f.rz * 1.3, f.rz * 0.8, dz);
                    if (open > 0.0) {
                        h = lerp(h, Math.min(h, f.level + 2.0 + 0.9 * noise.noise2(x / 45.0, z / 45.0)), open);
                    }
                }
                if (Math.abs(x - f.fx) > f.rx * 2.1) {
                    continue;
                }
                const q = this.lakeQ(f, x, z);
                if (q >= 1.9) {
                    continue;
                }
                const target = Math.max(f.level - 6.5, f.level + (q - 1.0) * 21.0);
                h = lerp(h, Math.min(h, target), smoothstep(1.9, 1.28, q));
                if (q < 1.06) {
                    h = Math.min(h, f.level + (q - 1.0) * 14.0);
                } else {
                    h = Math.max(h, f.level + 0.3 * smoothstep(1.06, 1.16, q));
                }
            } else if (seg.type == SEG_TOWN) {
                const m = smoothstep(310.0, 185.0, Math.abs(z - f.fz)) * smoothstep(255.0, 150.0, Math.abs(d));
                if (m > 0.0) {
                    const flat = f.y - 0.62 + 0.22 * noise.noise2(x / 42.0, z / 42.0)
                        + 3.5 * smoothstep(75.0, 245.0, Math.abs(d)) * noise.fbm(x / 120.0, z / 120.0, 2);
                    h = lerp(h, flat, m);
                }
            }
        }
        return h;
    }

    // ---- spans where the line leaves the ground ----

    private covered(z: number): boolean {
        return this.naturalRaw(this.track.X(z), z, true) - this.track.Y(z) > TUNNEL_COVER;
    }

    private hanging(z: number, gap: number): boolean {
        return this.track.Y(z) - this.naturalRaw(this.track.X(z), z, true) > gap;
    }

    // Tunnel portal positions [spanA (in), spanB (out)] in the segment's feature.
    @lends("this")
    tunnelSpan(seg: Segment): Feature {
        const f = this.features(seg);
        if (!f.spanSet) {
            const zc = Math.round(f.fz);
            let a = zc;
            let b = zc;
            while (a > zc - f.half && this.covered(a - 1.0)) {
                a -= 1.0;
            }
            while (b < zc + f.half && this.covered(b + 1.0)) {
                b += 1.0;
            }
            f.spanA = a;
            f.spanB = b;
            f.spanSet = true;
        }
        return f;
    }

    // Bridge deck extent [spanA, spanB] for viaducts and river bridges, in the segment's feature.
    @lends("this")
    bridgeSpan(seg: Segment): Feature {
        const f = this.features(seg);
        if (!f.spanSet) {
            const viaduct = seg.type == SEG_VIADUCT;
            const gap = viaduct ? 6.0 : 2.7;
            let centre = Math.round(f.fz);
            // The deepest point can sit a little off the nominal centre when the river meanders.
            for (let o = 0; o < 90 && !this.hanging(centre, gap); o++) {
                if (this.hanging(centre + o, gap)) {
                    centre += o;
                } else if (this.hanging(centre - o, gap)) {
                    centre -= o;
                }
            }
            const maxReach = viaduct ? 340.0 : 70.0;
            let a = centre;
            let b = centre;
            while (a > centre - maxReach && this.hanging(a - 1.0, gap)) {
                a -= 1.0;
            }
            while (b < centre + maxReach && this.hanging(b + 1.0, gap)) {
                b += 1.0;
            }
            f.spanA = a;
            f.spanB = b;
            f.spanSet = true;
        }
        return f;
    }

    // What the line is doing at z: LINE_GROUND, LINE_TUNNEL or LINE_BRIDGE.
    lineStateAt(z: number): int {
        for (const segIndex of this.near(z)) {
            const seg = this.layout.segments[segIndex];
            if (seg.type == SEG_TUNNEL) {
                const f = this.tunnelSpan(seg);
                if (z > f.spanA && z < f.spanB) {
                    return LINE_TUNNEL;
                }
            } else if (seg.type == SEG_VIADUCT || seg.type == SEG_RIVER) {
                const f = this.bridgeSpan(seg);
                if (z > f.spanA && z < f.spanB) {
                    return LINE_BRIDGE;
                }
            }
        }
        return LINE_GROUND;
    }

    // Landforms plus the soil cover that keeps tunnel portals buried.
    natural(x: number, z: number, detail: boolean): number {
        let h = this.naturalRaw(x, z, detail);
        const list = this.near(z);
        for (let k = 0; k < list.length; k++) {
            const seg = this.layout.segments[list[k]];
            if (seg.type != SEG_TUNNEL) {
                continue;
            }
            const f = this.tunnelSpan(seg);
            const a = f.spanA;
            const b = f.spanB;
            if (z < a || z > b) {
                continue;
            }
            const trackY = this.track.Y(z);
            const ad = Math.abs(x - this.track.X(z));
            if (ad < 18.0) {
                const floor = trackY + TUNNEL_COVER + 0.2 - 4.0 * smoothstep(PORTAL_HALF_W + 1.0, 18.0, ad);
                h = Math.max(h, floor);
                // At the faces the ground meets the top of the stone facade.
                const face = Math.max(smoothstep(14.0, 0.0, z - a), smoothstep(14.0, 0.0, b - z)) * smoothstep(15.0, PORTAL_HALF_W, ad);
                if (face > 0.0) {
                    h = lerp(h, Math.min(h, trackY + TUNNEL_COVER + 1.2), face);
                }
            }
        }
        return h;
    }

    perpendicularD(x: number, z: number): number {
        const s = this.track.slopeX(z);
        return (x - this.track.X(z)) / Math.sqrt(1.0 + s * s);
    }

    private nearPortal(z: number): number {
        for (const segIndex of this.near(z)) {
            const seg = this.layout.segments[segIndex];
            if (seg.type != SEG_TUNNEL) {
                continue;
            }
            const f = this.tunnelSpan(seg);
            const gap = z <= f.spanA ? f.spanA - z : z >= f.spanB ? z - f.spanB : 0.0;
            if (gap < 110.0) {
                return smoothstep(110.0, 40.0, gap);
            }
        }
        return 0.0;
    }

    // Final ground height including cuttings and embankments.
    height(x: number, z: number, detail: boolean): number {
        const track = this.track;
        const h = this.natural(x, z, detail);
        const rough = Math.abs(x - track.X(z));
        if (rough > 130.0) {
            return h;
        }
        if (this.lineStateAt(z) != LINE_GROUND) {
            return h;
        }
        const ad = Math.abs(this.perpendicularD(x, z));
        const formation = track.Y(z) + FORMATION;
        if (ad <= 3.1) {
            return formation;
        }
        const diff = h - formation;
        const rock = this.nearPortal(z);
        let width = Math.max(4.5, diff > 0.0 ? diff * lerp(1.35, 0.55, rock) : -diff * 1.55);
        // On the near side of the opening the bank is eased into a long ramp, so the standing crop
        // runs right up toward the line and the train's shadow lies flat on it.
        if (diff < 0.0 && x < track.X(z)) {
            const ease = smoothstep(OPENING_Z0, OPENING_Z0 + 50.0, z) * smoothstep(OPENING_Z1, OPENING_Z1 - 50.0, z);
            if (ease > 0.0) {
                width = lerp(width, Math.max(Math.max(width, -diff * 6.5), 10.0), ease);
            }
        }
        const lin01 = saturate((ad - 3.1) / width);
        const t = lerp(lin01, lin01 * lin01 * (3.0 - 2.0 * lin01), 0.55);
        return lerp(formation, h, t);
    }

    // ---- water ----
    // The water surface level covering (x, z), or NO_WATER.
    waterLevelAt(x: number, z: number): number {
        for (const segIndex of this.near(z)) {
            const seg = this.layout.segments[segIndex];
            const f = this.features(seg);
            if (seg.type == SEG_LAKE) {
                if (Math.abs(x - f.fx) < f.rx * 1.35 && Math.abs(z - f.fz) < f.rz * 1.35 && this.lakeQ(f, x, z) < 1.07) {
                    return f.level;
                }
            } else if (seg.type == SEG_RIVER) {
                if (Math.abs(x - this.track.X(z)) < 1150.0 && Math.abs(z - this.riverZ(seg, f, x)) < this.riverWidth(seg, f, x) + 6.0) {
                    return f.level;
                }
            } else if (seg.type == SEG_VIADUCT) {
                if (Math.abs(z - f.fz) < 640.0 && Math.abs(z - this.valleyRiverZ(seg, f, x)) < 15.0) {
                    return f.level;
                }
            }
        }
        return NO_WATER;
    }

    // ---- farmland patchwork ----

    // The composed parcels of the opening. Fills the field and returns true inside it.
    private openingField(x: number, z: number): boolean {
        if (z <= OPENING_Z0 || z >= OPENING_Z1) {
            return false;
        }
        const d = x - this.track.X(z);
        if (d <= OPENING_NEAR || d >= OPENING_FAR) {
            return false;
        }
        const field = this.field;
        const ends = Math.min(z - OPENING_Z0, OPENING_Z1 - z);
        const sunSide = d >= 0.0;
        const green = d >= OPENING_GREEN;
        const toLane = Math.abs(d - OPENING_LANE);
        const toGreen = Math.abs(d - OPENING_GREEN);
        const toHedge = Math.abs(d - OPENING_HEDGE);
        field.id = green ? -3 : sunSide ? -2 : -1;
        field.kind = green ? 5 : 0;
        field.tint = green ? 0.45 : sunSide ? 0.28 : 0.8;
        field.row = sunSide ? 0 : 1;
        const sunEdge = sunSide ? Math.min(Math.min(toLane + 0.9, toGreen + 1.9), toHedge) : 99.0;
        field.edge = Math.min(Math.min(Math.min(ends, d - OPENING_NEAR), OPENING_FAR - d), sunEdge);
        field.hedge = toHedge < Math.min(toLane, toGreen) && ends > 4.0;
        field.track = sunSide && toLane <= Math.min(toHedge, toGreen);
        return true;
    }

    @lends("this")
    fieldAt(x: number, z: number): Field {
        const field = this.field;
        if (this.openingField(x, z)) {
            return field;
        }
        const u = x * FIELD_COS - z * FIELD_SIN;
        const v = x * FIELD_SIN + z * FIELD_COS;
        const cw = 74.0;
        const ch = 106.0;
        const iu: int = Math.floor(u / cw);
        const iv: int = Math.floor(v / ch);
        let best = 1e9;
        let second = 1e9;
        let bi: int = 0;
        let bj: int = 0;
        let si: int = 0;
        let sj: int = 0;
        for (let di = -1; di <= 1; di++) {
            for (let dj = -1; dj <= 1; dj++) {
                const i: int = iu + di;
                const j: int = iv + dj;
                const pu = (i + 0.24 + 0.52 * hashFloat(i, j, 11)) * cw;
                const pv = (j + 0.24 + 0.52 * hashFloat(i, j, 12)) * ch;
                // Chebyshev metric gives rectangular, hand-ploughed looking parcels.
                const dist = Math.max(Math.abs(u - pu) / cw, Math.abs(v - pv) / ch);
                if (dist < best) {
                    second = best;
                    si = bi;
                    sj = bj;
                    best = dist;
                    bi = i;
                    bj = j;
                } else if (dist < second) {
                    second = dist;
                    si = i;
                    sj = j;
                }
            }
        }
        // Neighbouring parcels always carry different crops, so the country reads as a patchwork.
        const turn: int = (((2 * bi + bj) % 5) + 5) % 5;
        const swap = hashFloat(bi, bj, 13);
        field.id = bi * 7349 + bj;
        field.kind = swap < 0.09 ? 5 : swap > 0.9 ? 0 : turn;
        field.edge = (second - best) * 44.0;
        field.tint = hashFloat(bi, bj, 14);
        const pair = hashFloat(imin(bi, si) * 31 + imax(bi, si), imin(bj, sj) * 31 + imax(bj, sj), 15);
        field.hedge = pair < 0.56;
        field.track = pair > 0.87;
        field.row = hashFloat(bi, bj, 16) < 0.5 ? 0 : 1;
        return field;
    }

    // ---- biome weights along the line ----
    private segmentWeight(type: int, z: number, fade: number): number {
        let w = 0.0;
        for (const sIndex of this.layout.inRange(z - fade, z + fade)) {
            const s = this.layout.segments[sIndex];
            if (s.type != type) {
                continue;
            }
            w = Math.max(w, smoothstep(s.z0 - fade, s.z0 + fade * 0.5, z) * smoothstep(s.z1 + fade, s.z1 - fade * 0.5, z));
        }
        return w;
    }

    // Whether (x, z) lies in a town; if so, townM and townPlan say how much and which.
    townInfluence(x: number, z: number): boolean {
        for (const segIndex of this.near(z)) {
            const seg = this.layout.segments[segIndex];
            if (seg.type != SEG_TOWN) {
                continue;
            }
            const f = this.features(seg);
            const m = smoothstep(260.0, 190.0, Math.abs(z - f.fz)) * smoothstep(190.0, 135.0, Math.abs(x - this.track.X(z)));
            if (m > 0.0) {
                this.townM = m;
                this.townSlot = wlSlotGet(this.featureSlots, seg.index);
                return true;
            }
        }
        return false;
    }

    // Tree cover 0..1 at a point. `slope` is rise/run.
    forestAt(x: number, z: number, h: number, slope: number, d: number, biome: Biome): number {
        const noise = this.noise;
        const ad = Math.abs(d);
        const patch = noise.fbm(x / 250.0 + 3.1, z / 250.0 - 8.2, 3);
        let f = smoothstep(0.13, 0.34, patch) * 0.62;
        if (biome.pine > 0.0) {
            const clearing = smoothstep(0.28, 0.55, noise.noise2(x / 74.0 - 4.0, z / 74.0 + 9.0));
            f = lerp(f, 0.97 - clearing * 0.85, biome.pine);
        }
        if (biome.tunnel > 0.0) {
            f = lerp(f, 0.85 - 0.45 * smoothstep(0.1, 0.4, noise.noise2(x / 90.0, z / 90.0)), biome.tunnel);
        }
        if (biome.viaduct > 0.0) {
            const wooded = smoothstep(0.1, 0.24, slope) * (0.55 + 0.45 * smoothstep(-0.25, 0.15, patch));
            f = lerp(f, Math.max(wooded, f * 0.5), biome.viaduct);
        }
        // Foothill forests with ragged edges, thinning above the tree line.
        const hills = smoothstep(430.0, 760.0, ad) * smoothstep(-0.18, 0.2, noise.fbm(x / 420.0, z / 420.0, 2));
        f = Math.max(f, hills * 0.92);
        const above = h - this.track.Y(z);
        f *= smoothstep(205.0, 135.0, above + 45.0 * noise.noise2(x / 160.0, z / 160.0));
        f *= smoothstep(1.25, 0.8, slope);
        // The foreground along the line stays open outside the woods so the country can be seen.
        // The top of a tunnel hill is not foreground.
        const open = lerp(lerp(0.12, 1.0, smoothstep(25.0, 120.0, ad)), 1.0, Math.max(biome.pine, biome.tunnel * 0.8));
        if (open < 0.999 && this.lineStateAt(z) != LINE_TUNNEL) {
            f *= open;
        }
        return saturate(f);
    }

    biomeAt(z: number): Biome {
        const b = new Biome();
        b.pine = this.segmentWeight(SEG_PINE, z, 90.0);
        b.tunnel = this.segmentWeight(SEG_TUNNEL, z, 60.0);
        b.viaduct = this.segmentWeight(SEG_VIADUCT, z, 70.0);
        b.town = this.segmentWeight(SEG_TOWN, z, 90.0);
        b.lake = this.segmentWeight(SEG_LAKE, z, 90.0);
        return b;
    }

    // ---- ground colour ----
    // Fills out (see GroundSample); `ny` is the up component of the surface normal. Returns the tree
    // cover.
    materialAt(x: number, z: number, h: number, ny: number, d: number, biome: Biome, out: GroundSample): number {
        const noise = this.noise;
        const COL = this.col;
        const tmp = this.tmp;
        const c = out.color;
        const w = out.w;
        const e = out.e;
        const ad = Math.abs(d);
        const slope = Math.sqrt(Math.max(0.0, 1.0 - ny * ny)) / Math.max(0.05, ny);
        const n1 = noise.noise2(x / 37.0, z / 37.0);
        const n2 = noise.noise2(x / 9.5 + 40.0, z / 9.5);
        const fld = this.fieldAt(x, z);
        // Nobody ploughs the floor of the viaduct valley: out there it is all grazing and hay.
        const kind: int = biome.viaduct > 0.35 && (fld.kind == 3 || fld.kind == 2) ? (fld.kind == 3 ? 4 : 1) : fld.kind;
        const farOpen = smoothstep(900.0, 600.0, ad);
        w[0] = 0.0;
        w[1] = 0.0;
        w[2] = 0.0;
        w[3] = 0.0;
        e[0] = 0.0;
        e[1] = 0.0;
        e[2] = 0.0;
        // Stubble shows its rows plainly, plough furrows nearly as much, standing wheat only faintly.
        let rows: number = kind == 2 ? 1.0 : kind == 3 ? 0.9 : kind == 0 ? 0.3 : kind == 5 ? 0.55 : 0.0;

        if (kind == 0) {
            mix3(c, COL, COL_WHEAT_A, COL, fld.tint > 0.5 ? COL_WHEAT_B : COL_WHEAT_C, Math.abs(fld.tint - 0.5) * 1.6);
            w[1] = 1.0;
        } else if (kind == 1) {
            mix3(c, COL, COL_PASTURE, COL, COL_PASTURE_B, fld.tint);
            w[0] = 1.0;
        } else if (kind == 2) {
            mix3(c, COL, COL_STUBBLE, COL, COL_DRY, fld.tint * 0.6);
            w[1] = 0.25;
            w[0] = 0.25;
        } else if (kind == 3) {
            mix3(c, COL, COL_PLOUGH, COL, COL_SOIL, fld.tint * 0.7);
        } else if (kind == 5) {
            mix3(c, COL, COL_BEET, COL, COL_BEET_B, fld.tint);
            w[0] = 1.0;
        } else {
            mix3(c, COL, COL_MEADOW, COL, COL_DRY, fld.tint);
            w[0] = 0.9;
        }

        // Field margins and cart tracks.
        const margin = smoothstep(3.4, 1.4, fld.edge) * farOpen;
        if (margin > 0.0) {
            rows *= 1.0 - margin;
            mix3(c, c, 0, COL, fld.track ? COL_TRACK : COL_VERGE, margin);
            w[1] *= 1.0 - margin;
            w[0] = lerp(w[0], fld.track ? 0.0 : 1.0, margin);
            if (fld.track) {
                e[2] = margin * 0.8;
            }
        }

        // Outside the farmed belt the country turns to rough grass and heath.
        const wild = Math.max(Math.max(1.0 - farOpen, smoothstep(0.16, 0.3, slope)), Math.max(biome.tunnel, biome.viaduct * smoothstep(0.1, 0.2, slope)));
        if (wild > 0.0) {
            mix3(tmp, COL, COL_MEADOW, COL, COL_HEATH, saturate(0.5 + n1));
            mix3(c, c, 0, tmp, 0, wild);
            w[1] *= 1.0 - wild;
            w[0] = lerp(w[0], 0.8, wild);
            rows *= 1.0 - wild;
        }

        // Over a tunnel or under a bridge there is no railway on the ground, so none of its paint either.
        let lineD = ad;
        if (ad < 20.0) {
            if (this.lineStateAt(z) != LINE_GROUND) {
                lineD = 100.0;
            }
        }

        // Verge along the line: tall dry grass and flowers. In the opening the crop is drilled almost
        // to the cinders on the near side, and the verge is narrow on both.
        const opening = z > OPENING_Z0 && z < OPENING_Z1;
        const verge = opening
            ? (d < 0.0 ? smoothstep(5.5 + n1 * 0.7, 4.5, lineD) : smoothstep(11.0 + n1 * 2.0, 8.0, lineD))
            : smoothstep(10.0 + n1 * 3.5, 6.0, lineD);
        if (verge > 0.0) {
            mix3(tmp, COL, COL_VERGE, COL, COL_DRY, saturate(0.55 + n2 * 0.8));
            mix3(c, c, 0, tmp, 0, verge);
            w[1] *= 1.0 - verge;
            w[0] = lerp(w[0], 1.0, verge);
            e[2] *= 1.0 - verge;
            rows *= 1.0 - verge;
        }

        const forest = this.forestAt(x, z, h, slope, d, biome);
        if (forest > 0.05) {
            const k = smoothstep(0.15, 0.6, forest) * smoothstep(7.0, 11.0, lineD);
            mix3(tmp, COL, COL_FOREST, COL, COL_FOREST_MOSS, saturate(0.5 + n2));
            // Distant woodland is painted as canopy, because the individual trees thin out.
            mix3(tmp, tmp, 0, COL, COL_FAR_FOREST, smoothstep(350.0, 800.0, ad));
            mix3(c, c, 0, tmp, 0, k);
            w[2] = k;
            w[1] *= 1.0 - k;
            w[0] *= 1.0 - k * 0.65;
            rows *= 1.0 - k;
        }

        const rocky = Math.max(smoothstep(0.62, 0.95, slope + 0.1 * n1), smoothstep(185.0, 235.0, h - this.track.Y(z) + 30.0 * n1) * 0.9);
        if (rocky > 0.0) {
            mix3(tmp, COL, COL_ROCK, COL, COL_ROCK_WARM, saturate(0.5 + noise.noise2(x / 21.0, h / 6.0)));
            mix3(c, c, 0, tmp, 0, rocky);
            w[3] = rocky;
            w[0] *= 1.0 - rocky;
            w[1] *= 1.0 - rocky;
            w[2] *= 1.0 - rocky * 0.7;
            rows *= 1.0 - rocky;
        }

        if (this.townInfluence(x, z)) {
            const k = this.townM;
            mix3(tmp, COL, COL_GARDEN, COL, COL_YARD, smoothstep(-0.15, 0.35, noise.noise2(x / 14.0, z / 14.0)));
            mix3(c, c, 0, tmp, 0, k);
            w[1] *= 1.0 - k;
            w[2] *= 1.0 - k;
            w[0] = lerp(w[0], 0.7, k);
            rows *= 1.0 - k;
            let road = 0.0;
            const plan = this.townPlan;
            if (plan) {
                for (const s of plan.streets) {
                    if (z > s.z0 && z < s.z1) {
                        road = Math.max(road, smoothstep(s.width / 2.0 + 0.9, s.width / 2.0 - 0.3, Math.abs(d - s.d)));
                    }
                }
                for (const l of plan.lanes) {
                    if (d > Math.min(l.d0, l.d1) && d < Math.max(l.d0, l.d1)) {
                        road = Math.max(road, smoothstep(l.width / 2.0 + 0.9, l.width / 2.0 - 0.3, Math.abs(z - l.z)));
                    }
                }
            }
            if (road > 0.0) {
                mix3(c, c, 0, COL, COL_ROAD, road);
                e[2] = Math.max(e[2], road);
                w[0] *= 1.0 - road;
            }
        }

        const level = this.waterLevelAt(x, z);
        if (level != NO_WATER) {
            const wet = smoothstep(level + 1.9, level + 0.35, h);
            if (wet > 0.0) {
                // sedge and reed litter above the water line, in clumps; bare silt below it
                mix3(tmp, COL, COL_SEDGE, COL, COL_REED_BED, saturate(0.5 + n2 * 1.4));
                mix3(tmp, tmp, 0, COL, COL_SAND, smoothstep(0.35, 0.7, noise.noise2(x / 53.0 + 7.0, z / 53.0)) * 0.5);
                mix3(tmp, tmp, 0, COL, COL_MUD, smoothstep(level + 0.12, level - 1.6, h));
                mix3(c, c, 0, tmp, 0, wet);
                e[1] = wet;
                w[0] *= 1.0 - wet;
                w[1] *= 1.0 - wet;
                w[2] *= 1.0 - wet;
                rows *= 1.0 - wet;
            }
        }

        // Cinders and spilled ballast right beside the track.
        const cinder = smoothstep(4.7, 3.25, lineD + n2 * 0.75);
        if (cinder > 0.0) {
            mix3(c, c, 0, COL, COL_CINDER, cinder);
            e[0] = cinder;
            w[0] *= 1.0 - cinder;
            w[1] *= 1.0 - cinder;
            rows *= 1.0 - cinder;
        }
        // The headland: round the edge of a field the drill has turned and run the other way.
        out.f[0] = rows;
        out.f[1] = fld.id > 0 || fld.id < -3 ? (fld.edge < 10.0 ? 1 - fld.row : fld.row) : fld.row;

        // Patchy sun-bleached and damp areas keep big surfaces from reading as one flat tone.
        const shade = 1.0 + 0.13 * n1 + 0.07 * n2 + 0.08 * noise.noise2(x / 170.0, z / 170.0);
        c[0] *= shade;
        c[1] *= shade;
        c[2] *= shade;
        return forest;
    }
}

// --- The terrain mesh of one chunk (buildTerrain in src/world/chunk.js) ---------------------------

const ROW_STEP = 2.5;
const NEAR_STRIP = 140.0;
const HALF_COLUMNS: number[] = [
    0.0, 1.6, 2.6, 3.1, 3.8, 4.6, 5.5, 6.6, 7.8, PORTAL_HALF_W, 10.4, 12.0, 13.8, 15.8, 18.0, 20.4, 23.0, 26.0, 29.0, 32.5, 36.0, 40.0, 44.0,
    48.5, 53.0, 58.0, 63.5, 69.0, 75.0, 81.0, 87.5, 94.0, 101.0, 108.0, 115.5, 123.0, 131.0, 139.0, 147.5, 156.0, 165.0, 174.0, 184.0, 194.0, 204.5,
    215.0, 226.0, 237.5, 249.0, 261.0, 273.5, 286.0, 299.0, 313.0, 328.0, 344.0, 362.0, 382.0, 404.0, 430.0, 460.0, 494.0, 532.0, 574.0, 620.0, 670.0, 724.0,
    782.0, 842.0, 906.0, 974.0, 1046.0, 1122.0, 1202.0, 1286.0, 1374.0, 1466.0, 1562.0, 1662.0, 1766.0, 1874.0, 1986.0, 2102.0, 2222.0, 2346.0, 2472.0,
    TERRAIN_HALF_W,
];

// Lateral offsets of the mesh's columns from the line, -TERRAIN_HALF_W .. TERRAIN_HALF_W.
export function terrainColumns(): number[] {
    const columns: number[] = [];
    for (let i = HALF_COLUMNS.length - 1; i >= 1; i--) {
        columns.push(-HALF_COLUMNS[i]);
    }
    for (const v of HALF_COLUMNS) {
        columns.push(v);
    }
    return columns;
}

const HORIZON_STEPS: number[] = [7.0, 14.0, 24.0, 36.0, 52.0, 72.0, 98.0, 130.0, 170.0, 220.0, 285.0, 365.0, 465.0, 590.0, 740.0];

@value
class MeshRow {
    // cut: 0 a plain row, 1 carved ground in front of a tunnel face, 2 the hill behind it
    constructor(public readonly z: number, public readonly cut: int, public readonly sample: number, public readonly portalPair: boolean) {
    }
}

// One of a chunk's three index ranges: the far left wing, the near strip (which casts shadows), the
// far right wing, with its bounding box (chunk-local).
@final
export class TerrainPart {
    indices: int[] = [];
    box: number[] = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
}

// A chunk's terrain mesh. Positions are world x and y, and z relative to the chunk's start z0.
@final
export class TerrainMesh {
    z0 = 0.0;
    vertexCount: int = 0;
    position: f32[] = [];
    normal: f32[] = [];
    color: f32[] = [];
    // grass, wheat, forest floor, rock
    weights: f32[] = [];
    // ballast, shore, road, the skyline's tangent toward the sun (the baked hill shadow)
    extra: f32[] = [];
    // how clearly drill rows show, their direction
    furrows: f32[] = [];
    // each row's true z (a tunnel face has two coincident rows), for horizonAt
    rowZ: number[] = [];
    parts: TerrainPart[] = [];
    minY = 1e9;
    maxY = -1e9;
}

function rowsFor(terrain: Terrain, z0: number, z1: number): MeshRow[] {
    const rows: MeshRow[] = [];
    for (let z = z0; z <= z1 + 1e-6; z += ROW_STEP) {
        rows.push(new MeshRow(z, 0, z, false));
    }
    // A tunnel face gets two coincident rows: carved ground in front, the hill behind it.
    for (const segIndex of terrain.layout.inRange(z0 - 400.0, z1 + 400.0)) {
        const seg = terrain.layout.segments[segIndex];
        if (seg.type != SEG_TUNNEL) {
            continue;
        }
        const f = terrain.tunnelSpan(seg);
        for (let k = 0; k < 2; k++) {
            const pz = k == 0 ? f.spanA : f.spanB;
            const entering = k == 0;
            if (pz <= z0 || pz > z1) {
                continue;
            }
            rows.push(new MeshRow(pz - 0.02, entering ? 1 : 2, pz - 0.3, false));
            rows.push(new MeshRow(pz + 0.02, entering ? 2 : 1, pz + 0.3, true));
        }
    }
    // Stable sort by z.
    const sorted: MeshRow[] = [];
    for (const r of rows) {
        let at = sorted.length;
        while (at > 0 && sorted[at - 1].z > r.z) {
            at--;
        }
        sorted.splice(at, 0, r);
    }
    // Drop regular rows that sit almost on top of a portal row.
    const kept: MeshRow[] = [];
    for (const r of sorted) {
        let near = false;
        for (let k = 0; k < sorted.length; k++) {
            if (sorted[k].cut != 0 && Math.abs(sorted[k].z - r.z) < 0.4) {
                near = true;
            }
        }
        if (r.cut != 0 || !near) {
            kept.push(r);
        }
    }
    return kept;
}

// The terrain mesh of the chunk from z0 to z1.
export function buildTerrain(terrain: Terrain, z0: number, z1: number): TerrainMesh {
    const builder = new TerrainBuilder(z0, z1);
    while (!builder.step(terrain)) {
    }
    return builder.takeMesh();
}

// Rows of the mesh a TerrainBuilder step works through, by stage.
const TB_HEIGHT_ROWS: int = 8;
const TB_VERTEX_ROWS: int = 8;
const TB_HORIZON_ROWS: int = 2;

// Builds the terrain mesh of the chunk from z0 to z1 a piece a step (buildTerrain's work, in its order), so
// that a streamed chunk can be spread over frames: the heights, the vertices and the skyline a few rows at a
// time.
@final
export class TerrainBuilder {
    private mesh = new TerrainMesh();
    private stage = 0;
    private row: int = 0;
    private columns: number[] = [];
    private rows: MeshRow[] = [];
    private all: MeshRow[] = [];
    private pts: number[] = [];
    private biomeRows: Biome[] = [];
    private out = new GroundSample();
    private latRows: int[] = [];
    private horizon: f32[] = [];

    constructor(private z0: number, private z1: number) {
    }

    get done(): boolean {
        return this.stage >= 5;
    }

    /** The finished mesh, given up (the builder is left an empty one). */
    takeMesh(): TerrainMesh {
        let mesh = new TerrainMesh();
        [mesh, this.mesh] = [this.mesh, mesh];
        return mesh;
    }

    // One piece; true once the mesh is complete.
    step(terrain: Terrain): boolean {
        switch (this.stage) {
        case 0:
            this.begin(terrain);
            break;
        case 1:
            this.heights(terrain);
            break;
        case 2:
            this.vertices(terrain);
            break;
        case 3:
            this.skyline(terrain);
            break;
        case 4:
            this.finish();
            break;
        }
        return this.done;
    }

    private next() {
        this.stage++;
        this.row = 0;
    }

    private begin(terrain: Terrain) {
        const z0 = this.z0;
        const z1 = this.z1;
        terrain.layout.ensure(z1 + 900.0);
        this.columns = terrainColumns();
        this.rows = rowsFor(terrain, z0, z1);
        // One ghost row on each side keeps normals continuous across chunk borders.
        this.all.push(new MeshRow(z0 - ROW_STEP, 0, z0 - ROW_STEP, false));
        for (const r of this.rows) {
            this.all.push(r);
        }
        this.all.push(new MeshRow(z1 + ROW_STEP, 0, z1 + ROW_STEP, false));
        const mesh = this.mesh;
        mesh.z0 = z0;
        mesh.vertexCount = this.rows.length * this.columns.length;
        for (const r of this.rows) {
            mesh.rowZ.push(r.z);
        }
        for (const r of this.rows) {
            this.biomeRows.push(terrain.biomeAt(r.z));
        }
        this.next();
    }

    private heights(terrain: Terrain) {
        const track = terrain.track;
        const columns = this.columns;
        const nc = columns.length;
        const end = imin(this.all.length, this.row + TB_HEIGHT_ROWS);
        for (let j = this.row; j < end; j++) {
            const row = this.all[j];
            const z = row.z;
            const cx = track.X(z);
            for (let i = 0; i < nc; i++) {
                const x = cx + columns[i];
                this.pts.push(x);
                this.pts.push(terrain.height(x, row.sample, true));
                this.pts.push(z);
            }
        }
        this.row = end;
        if (end >= this.all.length) {
            this.next();
        }
    }

    private vertices(terrain: Terrain) {
        const columns = this.columns;
        const all = this.all;
        const pts = this.pts;
        const mesh = this.mesh;
        const out = this.out;
        const z0 = this.z0;
        const nc = columns.length;
        const nr = this.rows.length;
        const end = imin(nr, this.row + TB_VERTEX_ROWS);
        for (let j = this.row; j < end; j++) {
            const g = j + 1;
            // Never difference across a tunnel face.
            let jm = g - 1;
            let jp = g + 1;
            if (all[g].cut != 0) {
                if (all[g].portalPair) {
                    jm = g;
                } else {
                    jp = g;
                }
            }
            for (let i = 0; i < nc; i++) {
                const k = (g * nc + i) * 3;
                const x = pts[k];
                const y = pts[k + 1];
                const z = pts[k + 2];
                mesh.position.push(<f32>x);
                mesh.position.push(<f32>y);
                mesh.position.push(<f32>(z - z0));
                if (y < mesh.minY) {
                    mesh.minY = y;
                }
                if (y > mesh.maxY) {
                    mesh.maxY = y;
                }

                const il = (g * nc + imax(0, i - 1)) * 3;
                const ir = (g * nc + imin(nc - 1, i + 1)) * 3;
                const rm = (jm * nc + i) * 3;
                const rp = (jp * nc + i) * 3;
                const ax = pts[rp] - pts[rm];
                const ay = pts[rp + 1] - pts[rm + 1];
                const az = pts[rp + 2] - pts[rm + 2];
                const bx = pts[ir] - pts[il];
                const by = pts[ir + 1] - pts[il + 1];
                const bz = pts[ir + 2] - pts[il + 2];
                let nx = ay * bz - az * by;
                let ny = az * bx - ax * bz;
                let nz = ax * by - ay * bx;
                let len = Math.sqrt(nx * nx + ny * ny + nz * nz);
                if (len == 0.0) {
                    len = 1.0;
                }
                nx /= len;
                ny /= len;
                nz /= len;
                mesh.normal.push(<f32>nx);
                mesh.normal.push(<f32>ny);
                mesh.normal.push(<f32>nz);

                terrain.materialAt(x, z, y, Math.max(0.05, ny), columns[i], this.biomeRows[j], out);
                for (let c = 0; c < 3; c++) {
                    mesh.color.push(<f32>out.color[c]);
                }
                for (let c = 0; c < 4; c++) {
                    mesh.weights.push(<f32>out.w[c]);
                }
                for (let c = 0; c < 3; c++) {
                    mesh.extra.push(<f32>out.e[c]);
                }
                mesh.extra.push(<f32>0.0);
                mesh.furrows.push(<f32>out.f[0]);
                mesh.furrows.push(<f32>out.f[1]);
            }
        }
        this.row = end;
        if (end >= nr) {
            // the skyline's rows (the next stage): every other one, and the last
            for (let j = 0; j < nr; j += 2) {
                this.latRows.push(j);
            }
            if (this.latRows[this.latRows.length - 1] != nr - 1) {
                this.latRows.push(nr - 1);
            }
            this.next();
        }
    }

    // Horizon toward the sun: the tangent of the highest skyline angle. The shader compares it with
    // the sun's elevation, which gives kilometre-long hill shadows that lengthen as the sun sets.
    private skyline(terrain: Terrain) {
        const mesh = this.mesh;
        const nc = this.columns.length;
        const z0 = this.z0;
        const end = imin(this.latRows.length, this.row + TB_HORIZON_ROWS);
        for (let a = this.row; a < end; a++) {
            const j = this.latRows[a];
            for (let i = 0; i < nc; i++) {
                const v = j * nc + i;
                const x: number = mesh.position[v * 3];
                const y: number = mesh.position[v * 3 + 1];
                const z: number = mesh.position[v * 3 + 2];
                const zz = z + z0;
                let best = -0.2;
                for (const t of HORIZON_STEPS) {
                    const h = terrain.naturalRaw(x + SUN_DIR_X * t, zz + SUN_DIR_Z * t, false);
                    const slope = (h - y - 2.2) / t;
                    if (slope > best) {
                        best = slope;
                    }
                }
                this.horizon.push(<f32>best);
            }
        }
        this.row = end;
        if (end >= this.latRows.length) {
            this.next();
        }
    }

    private finish() {
        const mesh = this.mesh;
        const columns = this.columns;
        const rows = this.rows;
        const latRows = this.latRows;
        const horizon = this.horizon;
        const nc = columns.length;
        const nr = rows.length;
        for (let a = 0; a < latRows.length - 1; a++) {
            const j0 = latRows[a];
            const j1 = latRows[a + 1];
            for (let j = j0; j <= j1; j++) {
                const t = (j - j0) / (j1 - j0 == 0 ? 1.0 : <number>(j1 - j0));
                for (let i = 0; i < nc; i++) {
                    const h0: number = horizon[a * nc + i];
                    const h1: number = horizon[(a + 1) * nc + i];
                    mesh.extra[(j * nc + i) * 4 + 3] = <f32>lerp(h0, h1, t);
                }
            }
        }

        // Three index ranges: far left wing, the near strip (which casts shadows), far right wing.
        let nearA = 0;
        while (columns[nearA] < -NEAR_STRIP) {
            nearA++;
        }
        let nearB = nc - 1;
        while (columns[nearB] > NEAR_STRIP) {
            nearB--;
        }
        const from: int[] = [0, nearA, nearB];
        const to: int[] = [nearA, nearB, nc - 1];
        for (let p = 0; p < 3; p++) {
            const part = new TerrainPart();
            for (let j = 0; j < nr - 1; j++) {
                const isFace = rows[j + 1].portalPair;
                for (let i = from[p]; i < to[p]; i++) {
                    if (isFace && columns[i] >= -PORTAL_HALF_W - 0.01 && columns[i + 1] <= PORTAL_HALF_W + 0.01) {
                        continue;
                    }
                    const a = j * nc + i;
                    const b = a + nc;
                    const c = a + 1;
                    const d = b + 1;
                    part.indices.push(a);
                    part.indices.push(b);
                    part.indices.push(c);
                    part.indices.push(c);
                    part.indices.push(b);
                    part.indices.push(d);
                }
            }
            for (let j = 0; j < nr; j++) {
                for (let i = from[p]; i <= to[p]; i++) {
                    const k = (j * nc + i) * 3;
                    for (let axis = 0; axis < 3; axis++) {
                        const v: number = mesh.position[k + axis];
                        part.box[axis] = Math.min(part.box[axis], v);
                        part.box[axis + 3] = Math.max(part.box[axis + 3], v);
                    }
                }
            }
            mesh.parts.push(part);
        }
        // (the working arrays go before the builder does)
        this.pts = [];
        this.horizon = [];
        this.next();
    }
}

// The deterministic world description: noise, the line's set pieces, the track and the ground.
@final
export class World {
    terrain: Terrain;

    constructor(seed: int) {
        this.terrain = new Terrain(new Track(new Layout(seed), new Noise(seed)));
    }

    @lends("this")
    get noise(): Noise {
        return this.terrain.track.noise;
    }

    @lends("this")
    get layout(): Layout {
        return this.terrain.track.layout;
    }

    @lends("this")
    get track(): Track {
        return this.terrain.track;
    }

    // The terrain mesh of chunk `index` (CHUNK_LEN metres from index * CHUNK_LEN).
    buildChunk(index: int): TerrainMesh {
        const z0 = index * CHUNK_LEN;
        const z1 = z0 + CHUNK_LEN;
        this.layout.ensure(z1 + 900.0);
        return buildTerrain(this.terrain, z0, z1);
    }

    /** Chunk `index`'s terrain mesh a piece a step (buildChunk's, to be spread over frames; step it with `terrain`). */
    chunkBuilder(index: int): TerrainBuilder {
        const z0 = index * CHUNK_LEN;
        return new TerrainBuilder(z0, z0 + CHUNK_LEN);
    }
}


// --- Tileable noise textures (src/render/noise-textures.js) ---------------------------------------
// Baked once at start-up; the shaders sample them in world space with tiles that divide 1024 m, so
// the floating origin never shifts a pattern.

export const NOISE_SIZE: int = 512;

function lattice(period: int, seed: int): number[] {
    const rand = new Rng(seed);
    const v: number[] = [];
    for (let i = 0; i < period * period; i++) {
        v.push(rand.next());
    }
    return v;
}

function periodicValue(table: number[], period: int, x: number, y: number): number {
    const xi: int = Math.floor(x);
    const yi: int = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const x0 = ((xi % period) + period) % period;
    const y0 = ((yi % period) + period) % period;
    const x1 = (x0 + 1) % period;
    const y1 = (y0 + 1) % period;
    const u = xf * xf * (3.0 - 2.0 * xf);
    const v = yf * yf * (3.0 - 2.0 * yf);
    const a = table[y0 * period + x0];
    const b = table[y0 * period + x1];
    const c = table[y1 * period + x0];
    const d = table[y1 * period + x1];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// Fractal sum over one tile, normalized to [0, 1]; `base` is the number of cells across the tile at
// the first octave.
function fbmField(base: int, octaves: int, gain: number, seed: int): number[] {
    const tables: number[][] = [];
    for (let o = 0; o < octaves; o++) {
        tables.push(lattice(base << o, seed + o * 101));
    }
    const out: number[] = [];
    let min = 1e9;
    let max = -1e9;
    for (let y = 0; y < NOISE_SIZE; y++) {
        for (let x = 0; x < NOISE_SIZE; x++) {
            let sum = 0.0;
            let amp = 1.0;
            let norm = 0.0;
            for (let o = 0; o < octaves; o++) {
                const period: int = base << o;
                sum += amp * periodicValue(tables[o], period, (x / <number>NOISE_SIZE) * period, (y / <number>NOISE_SIZE) * period);
                norm += amp;
                amp *= gain;
            }
            const v = sum / norm;
            out.push(v);
            if (v < min) {
                min = v;
            }
            if (v > max) {
                max = v;
            }
        }
    }
    for (let i = 0; i < out.length; i++) {
        out[i] = (out[i] - min) / (max - min);
    }
    return out;
}

// Tileable cellular noise: distance to the nearest jittered point, 0 at the point.
function cellField(cells: int, seed: int): number[] {
    const rand = new Rng(seed);
    const pts: number[] = [];
    for (let i = 0; i < cells * cells * 2; i++) {
        pts.push(rand.next());
    }
    const out: number[] = [];
    for (let y = 0; y < NOISE_SIZE; y++) {
        for (let x = 0; x < NOISE_SIZE; x++) {
            const px = (x / <number>NOISE_SIZE) * cells;
            const py = (y / <number>NOISE_SIZE) * cells;
            const ix: int = Math.floor(px);
            const iy: int = Math.floor(py);
            let best = 9.0;
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const cx = (ix + dx + cells) % cells;
                    const cy = (iy + dy + cells) % cells;
                    const k = (cy * cells + cx) * 2;
                    const ex = ix + dx + pts[k] - px;
                    const ey = iy + dy + pts[k + 1] - py;
                    const dist = ex * ex + ey * ey;
                    if (dist < best) {
                        best = dist;
                    }
                }
            }
            out.push(Math.min(1.0, Math.sqrt(best)));
        }
    }
    return out;
}

// RGBA8 texels packed 0xAABBGGRR, every level from NOISE_SIZE down to 1 (2 x 2 box filtered), one
// after the other.
function packLevels(r: number[], g: number[], b: number[], a: number[]): int[] {
    let level: number[] = [];
    for (let i = 0; i < NOISE_SIZE * NOISE_SIZE; i++) {
        level.push(Math.round(r[i] * 255.0));
        level.push(Math.round(g[i] * 255.0));
        level.push(Math.round(b[i] * 255.0));
        level.push(Math.round(a[i] * 255.0));
    }
    const out: int[] = [];
    let size = NOISE_SIZE;
    for (;;) {
        for (let i = 0; i < size * size; i++) {
            const t: int = level[i * 4] + level[i * 4 + 1] * 256.0 + level[i * 4 + 2] * 65536.0;
            const alpha: int = level[i * 4 + 3];
            out.push(t | (alpha << 24));
        }
        if (size == 1) {
            break;
        }
        const half = size >> 1;
        const next: number[] = [];
        for (let y = 0; y < half; y++) {
            for (let x = 0; x < half; x++) {
                for (let c = 0; c < 4; c++) {
                    const s = level[((y * 2) * size + x * 2) * 4 + c] + level[((y * 2) * size + x * 2 + 1) * 4 + c]
                        + level[((y * 2 + 1) * size + x * 2) * 4 + c] + level[((y * 2 + 1) * size + x * 2 + 1) * 4 + c];
                    next.push(Math.round(s / 4.0));
                }
            }
        }
        level = next;
        size = half;
    }
    return out;
}

// The two noise textures, as packLevels gives them:
// noise:  R broad fbm (6 octaves from 4 cells), G medium fbm (from 16 cells), B fine grain (from 64
//         cells), A cellular distance (24 cells);
// normal: RG the slope of the medium field, B the fine field, A finer fbm.
@final
export class NoiseTextures {
    noise: int[];
    normal: int[];

    constructor() {
        const broad = fbmField(4, 6, 0.55, 11);
        const medium = fbmField(16, 5, 0.55, 23);
        const fine = fbmField(64, 3, 0.62, 37);
        const cells = cellField(24, 51);
        const sx: number[] = [];
        const sy: number[] = [];
        const S = NOISE_SIZE;
        for (let y = 0; y < S; y++) {
            for (let x = 0; x < S; x++) {
                const dx = medium[y * S + ((x + 2) % S)] - medium[y * S + ((x + S - 2) % S)];
                const dy = medium[((y + 2) % S) * S + x] - medium[((y + S - 2) % S) * S + x];
                sx.push(Math.max(0.0, Math.min(1.0, 0.5 + dx * 2.6)));
                sy.push(Math.max(0.0, Math.min(1.0, 0.5 + dy * 2.6)));
            }
        }
        const fine2 = fbmField(128, 2, 0.6, 71);
        this.noise = packLevels(broad, medium, fine, cells);
        this.normal = packLevels(sx, sy, fine, fine2);
    }
}
