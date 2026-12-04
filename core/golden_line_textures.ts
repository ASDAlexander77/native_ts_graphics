// golden-line's vegetation textures (src/vegetation/textures.js and atlas.js), ported to tslang.
// golden-line (MIT): see examples/golden_line.ts.
//
// Every texture is painted in code. The bark and the coverage-preserving mip chains are pure arithmetic
// and match the original. The foliage atlas was painted with a browser's 2D canvas; here a small
// rasteriser stands in (gradient-filled polygons, butt- and round-capped strokes, source-over), with the
// same random stream, so every leaf and needle lies where the original put it; only the antialiasing of
// the edges differs.
//
// Foliage atlas channels: R = leaf luminance, G = yellowness, B = twig mask, A = coverage.

import { Rng, hypot2 } from "./golden_line_world";
import { FOLIAGE_CELL, FOLIAGE_GRID } from "./golden_line_treegen";

// ------------------------------------------------------------------ coverage-preserving mips

@final
export class MipLevel {
    @keeps("data")
    constructor(public data: u8[], public width: int, public height: int) {
    }
}

// A texel rectangle (in level-0 texels) whose share of opaque texels every smaller level keeps.
@final
export class CoverageCell {
    constructor(public x: int, public y: int, public w: int, public h: int) {
    }
}

function u8Array(n: int): u8[] {
    let a: u8[] = [];
    for (let i = 0; i < n; i++) {
        a.push(0);
    }
    return a;
}

// Plain box-filtered alpha makes alpha-tested foliage thin out and vanish with distance, so every level
// is re-scaled per cell until it keeps the same share of opaque texels as the full-size art (atlas.js's
// makeCoverageTexture). Colour is averaged by alpha and dilated into transparent texels.
@keeps("rgba")
export function coverageChain(rgba: u8[], width: int, height: int, cells: CoverageCell[], levels: int, cutoff: number): MipLevel[] {
    const cut = cutoff * 255.0;
    const target: number[] = [];
    for (const c of cells) {
        let n = 0;
        for (let y = c.y; y < c.y + c.h; y++) {
            for (let x = c.x; x < c.x + c.w; x++) {
                if (rgba[(y * width + x) * 4 + 3] > cut) {
                    n++;
                }
            }
        }
        target.push(n / (c.w * c.h));
    }
    // level 0 is rgba itself (made after the targets are read out of it)
    const chain: MipLevel[] = [new MipLevel(rgba, width, height)];
    for (let l = 1; l < levels; l++) {
        const prev = chain[l - 1];
        const w: int = Math.max(1, prev.width >> 1);
        const h: int = Math.max(1, prev.height >> 1);
        const out = u8Array(w * h * 4);
        const src = prev.data;
        const sw = prev.width;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let r = 0.0;
                let g = 0.0;
                let b = 0.0;
                let a = 0.0;
                let wsum = 0.0;
                let pr = 0.0;
                let pg = 0.0;
                let pb = 0.0;
                for (let k = 0; k < 4; k++) {
                    const sx: int = Math.min(prev.width - 1, x * 2 + (k & 1));
                    const sy: int = Math.min(prev.height - 1, y * 2 + (k >> 1));
                    const o = (sy * sw + sx) * 4;
                    const al: number = src[o + 3];
                    const sr: number = src[o];
                    const sg: number = src[o + 1];
                    const sb: number = src[o + 2];
                    r += sr * al;
                    g += sg * al;
                    b += sb * al;
                    wsum += al;
                    a += al;
                    pr += sr;
                    pg += sg;
                    pb += sb;
                }
                const o = (y * w + x) * 4;
                if (wsum > 0.0) {
                    out[o] = <u8>(<int>(r / wsum));
                    out[o + 1] = <u8>(<int>(g / wsum));
                    out[o + 2] = <u8>(<int>(b / wsum));
                } else {
                    out[o] = <u8>(<int>(pr / 4.0));
                    out[o + 1] = <u8>(<int>(pg / 4.0));
                    out[o + 2] = <u8>(<int>(pb / 4.0));
                }
                out[o + 3] = <u8>(<int>(a / 4.0));
            }
        }
        chain.push(new MipLevel(out, w, h));
    }
    // Dilate colour into fully transparent texels from the next coarser level.
    for (let l = chain.length - 2; l >= 0; l--) {
        const lv = chain[l];
        const co = chain[l + 1];
        const d = lv.data;
        for (let y = 0; y < lv.height; y++) {
            for (let x = 0; x < lv.width; x++) {
                const o = (y * lv.width + x) * 4;
                if (d[o + 3] > 8) {
                    continue;
                }
                const cx: int = Math.min(co.width - 1, x >> 1);
                const cy: int = Math.min(co.height - 1, y >> 1);
                const p = (cy * co.width + cx) * 4;
                d[o] = co.data[p];
                d[o + 1] = co.data[p + 1];
                d[o + 2] = co.data[p + 2];
            }
        }
    }
    // Rescale alpha per cell so coverage survives.
    const histogram: int[] = [];
    for (let i = 0; i < 256; i++) {
        histogram.push(0);
    }
    for (let l = 1; l < chain.length; l++) {
        const lv = chain[l];
        for (let ci = 0; ci < cells.length; ci++) {
            const c = cells[ci];
            const x0: int = c.x >> l;
            const y0: int = c.y >> l;
            const x1: int = Math.max(x0 + 1, (c.x + c.w) >> l);
            const y1: int = Math.max(y0 + 1, (c.y + c.h) >> l);
            const count = (x1 - x0) * (y1 - y0);
            if (count == 0 || target[ci] <= 0.0) {
                continue;
            }
            for (let i = 0; i < 256; i++) {
                histogram[i] = 0;
            }
            for (let y = y0; y < y1; y++) {
                for (let x = x0; x < x1; x++) {
                    histogram[lv.data[(y * lv.width + x) * 4 + 3]]++;
                }
            }
            // the keep-th largest alpha (0-based), as sorting them in descending order would give
            const rounded: int = Math.round(target[ci] * count);
            const keep: int = Math.min(count - 1, Math.max(0, rounded - 1));
            let seen = 0;
            let kth = 0;
            for (let v = 255; v >= 0; v--) {
                seen += histogram[v];
                if (seen > keep) {
                    kth = v;
                    break;
                }
            }
            const threshold = Math.max(1.0, kth);
            const scale = Math.min(3.2, Math.max(1.0, (cut + 1.0) / threshold));
            for (let y = y0; y < y1; y++) {
                for (let x = x0; x < x1; x++) {
                    const o = (y * lv.width + x) * 4 + 3;
                    const al: number = lv.data[o];
                    lv.data[o] = <u8>(<int>Math.min(255.0, al * scale));
                }
            }
        }
    }
    return chain;
}

// ------------------------------------------------------------------ bark (opaque, tiles vertically)

// Value noise on a px x py lattice that wraps (textures.js's periodicNoise; the lattice holds f32s).
@final
class PeriodicNoise {
    private t: number[] = [];

    constructor(seed: int, private px: int, private py: int) {
        const rng = new Rng(seed);
        for (let i = 0; i < px * py; i++) {
            const v: f32 = rng.next();
            const back: number = v;
            this.t.push(back);
        }
    }

    at(x: number, y: number): number {
        const xi: int = Math.floor(x);
        const yi: int = Math.floor(y);
        const xf = x - xi;
        const yf = y - yi;
        const px = this.px;
        const py = this.py;
        const x0: int = ((xi % px) + px) % px;
        const y0: int = ((yi % py) + py) % py;
        const x1: int = (x0 + 1) % px;
        const y1: int = (y0 + 1) % py;
        const u = xf * xf * (3.0 - 2.0 * xf);
        const v = yf * yf * (3.0 - 2.0 * yf);
        const t = this.t;
        const a = t[y0 * px + x0];
        const b = t[y0 * px + x1];
        const c = t[y1 * px + x0];
        const d = t[y1 * px + x1];
        return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    }
}

// Voronoi plates for pine and spruce bark: at(u, v) fills [edge distance, plate id].
@final
class Plates {
    private pts: number[] = [];

    constructor(private cols: int, private rows: int, seed: int) {
        const r = new Rng(seed);
        for (let j = 0; j < rows; j++) {
            for (let i = 0; i < cols; i++) {
                const a = r.next();
                const b = r.next();
                this.pts.push(a);
                this.pts.push(b);
                this.pts.push(r.next());
            }
        }
    }

    at(u: number, v: number, out: number[]) {
        const cols = this.cols;
        const rows = this.rows;
        const x = u * cols;
        const y = v * rows;
        const ix: int = Math.floor(x);
        const iy: int = Math.floor(y);
        let f1 = 9.0;
        let f2 = 9.0;
        let id = 0.0;
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                const cx: int = (ix + dx + cols * 4) % cols;
                const cy: int = (iy + dy + rows * 4) % rows;
                const p = (cy * cols + cx) * 3;
                const ex = ix + dx + this.pts[p] - x;
                const ey = (iy + dy + this.pts[p + 1] - y) * 0.7;
                const d = hypot2(ex, ey);
                if (d < f1) {
                    f2 = f1;
                    f1 = d;
                    id = this.pts[p + 2];
                } else if (d < f2) {
                    f2 = d;
                }
            }
        }
        out[0] = f2 - f1;
        out[1] = id;
    }
}

function wrapDist(a: number, b: number, p: number): number {
    const d = Math.abs(a - b) % p;
    return d > p / 2.0 ? p - d : d;
}

export const BARK_SIZE: int = 1024;

// Four bark strips side by side: oak, pine plates, birch, spruce scales. R = luminance, G = dark marks.
export function paintBark(): u8[] {
    const W = BARK_SIZE;
    const H = BARK_SIZE;
    const SW = 256;
    const data = u8Array(W * H * 4);
    const n1 = new PeriodicNoise(5, 16, 16);
    const n2 = new PeriodicNoise(9, 32, 64);
    const n3 = new PeriodicNoise(13, 64, 256);
    const n4 = new PeriodicNoise(21, 8, 32);
    const n5 = new PeriodicNoise(23, 12, 24);
    const rand = new Rng(41);
    const pine = new Plates(8, 9, 3);
    const spruce = new Plates(10, 40, 7);
    // Birch lenticels (x, y, w, h each) and dark patches.
    const marks: number[] = [];
    for (let i = 0; i < 240; i++) {
        const x = rand.next() * SW;
        const y = rand.next() * H;
        const w = 6.0 + rand.next() * 34.0;
        marks.push(x);
        marks.push(y);
        marks.push(w);
        marks.push(1.5 + rand.next() * 4.0);
    }
    const patches: number[] = [];
    for (let i = 0; i < 13; i++) {
        const x = rand.next() * SW;
        const y = rand.next() * H;
        const w = 16.0 + rand.next() * 46.0;
        patches.push(x);
        patches.push(y);
        patches.push(w);
        patches.push(18.0 + rand.next() * 60.0);
    }
    const plate: number[] = [0.0, 0.0];
    for (let y = 0; y < H; y++) {
        const v = y / H;
        for (let x = 0; x < W; x++) {
            const strip: int = x / SW;
            const lx: int = x % SW;
            const u = lx / SW;
            let lum = 0.6;
            let mark = 0.0;
            if (strip == 0) {
                // Oak: long interlacing ridges split by deep furrows.
                const warp = (n1.at(u * 16.0, v * 16.0) - 0.5) * 2.6 + (n4.at(u * 8.0, v * 32.0) - 0.5) * 0.9;
                const ridge = Math.abs(n2.at(u * 11.0 + warp, v * 9.0) - 0.5) * 2.0;
                const crack = Math.abs(n3.at(u * 30.0 + warp * 1.7, v * 34.0) - 0.5) * 2.0;
                lum = 0.24 + Math.pow(Math.min(1.0, ridge * 2.1), 0.7) * 0.46 + crack * 0.2 + (n3.at(u * 64.0, v * 200.0) - 0.5) * 0.24;
            } else if (strip == 1) {
                // Scots pine: tall flaking plates with soft fissures and thin peeling scales.
                pine.at(u + (n1.at(u * 16.0, v * 16.0) - 0.5) * 0.16, v + (n4.at(u * 8.0, v * 32.0) - 0.5) * 0.05, plate);
                const fissure = Math.min(1.0, plate[0] * 2.4);
                const flake = (n2.at(u * 22.0, v * 52.0) - 0.5) * 0.34 + (n3.at(u * 52.0, v * 150.0) - 0.5) * 0.24;
                lum = 0.36 + fissure * (0.3 + plate[1] * 0.24) + flake;
            } else if (strip == 2) {
                lum = 0.86 + (n2.at(u * 32.0, v * 64.0) - 0.5) * 0.16 + (n4.at(u * 8.0, v * 32.0) - 0.5) * 0.18;
                for (let m = 0; m < marks.length; m += 4) {
                    const my = marks[m + 1];
                    const mh = marks[m + 3];
                    if (Math.abs(y - my) > mh) {
                        continue;
                    }
                    if (wrapDist(lx, marks[m], SW) < marks[m + 2] * 0.5 * (1.0 - Math.abs(y - my) / mh)) {
                        mark = 0.75;
                        lum *= 0.45;
                        break;
                    }
                }
                for (let p = 0; p < patches.length; p += 4) {
                    const dx = wrapDist(lx, patches[p], SW) / patches[p + 2];
                    const dy = wrapDist(y, patches[p + 1], H) / patches[p + 3];
                    if (dx * dx + dy * dy < 0.25 + n5.at(u * 12.0, v * 24.0) * 0.7) {
                        mark = 1.0;
                        lum = 0.16 + n3.at(u * 64.0, v * 256.0) * 0.2;
                        break;
                    }
                }
            } else {
                spruce.at(u, v, plate);
                lum = 0.3 + Math.min(1.0, plate[0] * 3.0) * (0.35 + plate[1] * 0.35) + (n3.at(u * 64.0, v * 256.0) - 0.5) * 0.24;
            }
            const o = (y * W + x) * 4;
            data[o] = <u8>(<int>Math.max(0.0, Math.min(255.0, lum * 255.0)));
            data[o + 1] = <u8>(<int>(mark * 255.0));
            data[o + 2] = 0;
            data[o + 3] = 255;
        }
    }
    return data;
}

export function barkChain(): MipLevel[] {
    const cells: CoverageCell[] = [new CoverageCell(0, 0, BARK_SIZE, BARK_SIZE)];
    return coverageChain(paintBark(), BARK_SIZE, BARK_SIZE, cells, 8, 0.5);
}

// ------------------------------------------------------------------ a small 2D canvas

const CAP_BUTT: int = 0;
const CAP_ROUND: int = 1;
const SUBROWS: int = 4;

// Premultiplied float RGBA, painted like a browser canvas with an identity, translated or rotated
// transform. Colours are given as encoded channels 0..1 plus alpha.
class Canvas {
    px: number[] = [];
    // transform: x' = a x + c y + e, y' = b x + d y + f
    private m: number[] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    private stack: number[] = [];
    private path: number[] = [];
    lineWidth = 1.0;
    lineCap: int = CAP_BUTT;
    private capStack: int[] = [];
    private widthStack: number[] = [];
    // solid colour
    private cr = 0.0;
    private cg = 0.0;
    private cb = 0.0;
    private ca = 1.0;
    // linear gradient: endpoints (user space), stop positions, 3 channels per stop
    private gradient = false;
    private stopAt: number[] = [];
    private g0x = 0.0;
    private g0y = 0.0;
    private g1x = 0.0;
    private g1y = 0.0;
    private stops: number[] = [];
    private acc: number[] = [];
    private crossX: number[] = [];
    private crossW: int[] = [];

    // the last point added to the path, in user space (for curves)
    private lastX = 0.0;
    private lastY = 0.0;

    constructor(public size: int, public height: int) {
        for (let i = 0; i < size * height * 4; i++) {
            this.px.push(0.0);
        }
        for (let i = 0; i < size + 2; i++) {
            this.acc.push(0.0);
        }
    }

    save() {
        for (const v of this.m) {
            this.stack.push(v);
        }
        this.capStack.push(this.lineCap);
        this.widthStack.push(this.lineWidth);
    }

    restore() {
        for (let i = 5; i >= 0; i--) {
            this.m[i] = this.stack.pop() as number;
        }
        this.lineCap = this.capStack.pop() as int;
        this.lineWidth = this.widthStack.pop() as number;
    }

    translate(x: number, y: number) {
        const m = this.m;
        m[4] += m[0] * x + m[2] * y;
        m[5] += m[1] * x + m[3] * y;
    }

    rotate(angle: number) {
        const m = this.m;
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        const a = m[0];
        const b = m[1];
        const cc = m[2];
        const d = m[3];
        m[0] = a * c + cc * s;
        m[1] = b * c + d * s;
        m[2] = -a * s + cc * c;
        m[3] = -b * s + d * c;
    }

    // An encoded colour (atlas.js's enc): channels truncated to bytes, alpha as given.
    setColor(r: number, g: number, b: number, a: number) {
        this.gradient = false;
        this.cr = encode(r);
        this.cg = encode(g);
        this.cb = encode(b);
        this.ca = a;
    }

    // A linear gradient with stops at 0, 0.48, 0.52 and 1 (r, g per stop, b = 0, opaque).
    setGradient(x0: number, y0: number, x1: number, y1: number, stops: number[]) {
        this.gradient = true;
        this.g0x = x0;
        this.g0y = y0;
        this.g1x = x1;
        this.g1y = y1;
        this.stops = [];
        this.stopAt = [0.0, 0.48, 0.52, 1.0];
        for (let i = 0; i < 4; i++) {
            this.stops.push(encode(stops[i * 2]));
            this.stops.push(encode(stops[i * 2 + 1]));
            this.stops.push(0.0);
        }
    }

    // A linear gradient with stops at `at` (ascending, from 0 to 1), each an encoded r, g, b; opaque.
    setGradientStops(x0: number, y0: number, x1: number, y1: number, at: number[], rgb: number[]) {
        this.gradient = true;
        this.g0x = x0;
        this.g0y = y0;
        this.g1x = x1;
        this.g1y = y1;
        this.stops = [];
        this.stopAt = [];
        for (let i = 0; i < at.length; i++) {
            this.stopAt.push(at[i]);
            for (let k = 0; k < 3; k++) {
                this.stops.push(encode(rgb[i * 3 + k]));
            }
        }
    }

    beginPath() {
        this.path = [];
    }

    moveTo(x: number, y: number) {
        this.lineTo(x, y);
    }

    lineTo(x: number, y: number) {
        this.lastX = x;
        this.lastY = y;
        const m = this.m;
        this.path.push(m[0] * x + m[2] * y + m[4]);
        this.path.push(m[1] * x + m[3] * y + m[5]);
    }

    // Curves are flattened into the path.
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
        const x0 = this.lastX;
        const y0 = this.lastY;
        const n = 16;
        for (let i = 1; i <= n; i++) {
            const t = i / n;
            const u = 1.0 - t;
            this.lineTo(u * u * x0 + 2.0 * u * t * cx + t * t * x, u * u * y0 + 2.0 * u * t * cy + t * t * y);
        }
    }

    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) {
        const x0 = this.lastX;
        const y0 = this.lastY;
        const n = 20;
        for (let i = 1; i <= n; i++) {
            const t = i / n;
            const u = 1.0 - t;
            const a = u * u * u;
            const b = 3.0 * u * u * t;
            const c = 3.0 * u * t * t;
            const d = t * t * t;
            this.lineTo(a * x0 + b * c1x + c * c2x + d * x, a * y0 + b * c1y + c * c2y + d * y);
        }
    }

    // A full circle (as arc(x, y, r, 0, 2 pi) after beginPath).
    circle(x: number, y: number, r: number) {
        const n: int = Math.max(12, Math.min(48, Math.ceil(r * 3.0)));
        for (let i = 0; i < n; i++) {
            const a = (i / n) * Math.PI * 2.0;
            this.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
        }
    }

    fill() {
        this.fillPolygon(this.path);
    }

    fillRect(x: number, y: number, w: number, h: number) {
        this.beginPath();
        this.lineTo(x, y);
        this.lineTo(x + w, y);
        this.lineTo(x + w, y + h);
        this.lineTo(x, y + h);
        this.fill();
    }

    // Strokes the one segment of the current path.
    stroke() {
        const p = this.path;
        if (p.length < 4) {
            return;
        }
        const x0 = p[0];
        const y0 = p[1];
        const x1 = p[2];
        const y1 = p[3];
        const len = Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0));
        if (len == 0.0) {
            return;
        }
        const hw = this.lineWidth * 0.5;
        const dx = (x1 - x0) / len;
        const dy = (y1 - y0) / len;
        const nx = -dy * hw;
        const ny = dx * hw;
        const poly: number[] = [];
        if (this.lineCap == CAP_ROUND) {
            const steps: int = Math.max(4, Math.min(16, Math.ceil(hw * 2.0)));
            const a0 = Math.atan2(ny, nx);
            for (let i = 0; i <= steps; i++) {
                const a = a0 + (i / steps) * Math.PI;
                poly.push(x0 + Math.cos(a) * hw);
                poly.push(y0 + Math.sin(a) * hw);
            }
            for (let i = 0; i <= steps; i++) {
                const a = a0 + Math.PI + (i / steps) * Math.PI;
                poly.push(x1 + Math.cos(a) * hw);
                poly.push(y1 + Math.sin(a) * hw);
            }
        } else {
            poly.push(x0 + nx);
            poly.push(y0 + ny);
            poly.push(x0 - nx);
            poly.push(y0 - ny);
            poly.push(x1 - nx);
            poly.push(y1 - ny);
            poly.push(x1 + nx);
            poly.push(y1 + ny);
        }
        const keepGradient = this.gradient;
        this.gradient = false;
        this.fillPolygon(poly);
        this.gradient = keepGradient;
    }

    // Nonzero fill with exact horizontal and SUBROWS-sample vertical coverage, composited source-over.
    private fillPolygon(pts: number[]) {
        const n = pts.length / 2;
        if (n < 3) {
            return;
        }
        let minX = 1e9;
        let maxX = -1e9;
        let minY = 1e9;
        let maxY = -1e9;
        for (let i = 0; i < n; i++) {
            minX = Math.min(minX, pts[i * 2]);
            maxX = Math.max(maxX, pts[i * 2]);
            minY = Math.min(minY, pts[i * 2 + 1]);
            maxY = Math.max(maxY, pts[i * 2 + 1]);
        }
        const S = this.size;
        const x0: int = Math.max(0, Math.floor(minX));
        const x1: int = Math.min(S - 1, Math.floor(maxX));
        const y0: int = Math.max(0, Math.floor(minY));
        const y1: int = Math.min(this.height - 1, Math.floor(maxY));
        if (x1 < x0 || y1 < y0) {
            return;
        }
        const acc = this.acc;
        const crossX = this.crossX;
        const crossW = this.crossW;
        for (let row = y0; row <= y1; row++) {
            for (let x = x0; x <= x1 + 1; x++) {
                acc[x - x0] = 0.0;
            }
            for (let k = 0; k < SUBROWS; k++) {
                const sy = row + (k + 0.5) / SUBROWS;
                // through the fields: tslang -mm=own (pre-alpha145) takes `local.length = 0` on a borrowed array for a store
                this.crossX.length = 0;
                this.crossW.length = 0;
                for (let i = 0; i < n; i++) {
                    const ax = pts[i * 2];
                    const ay = pts[i * 2 + 1];
                    const j = i + 1 < n ? i + 1 : 0;
                    const bx = pts[j * 2];
                    const by = pts[j * 2 + 1];
                    if (ay == by) {
                        continue;
                    }
                    const lo = Math.min(ay, by);
                    const hi = Math.max(ay, by);
                    if (sy < lo || sy >= hi) {
                        continue;
                    }
                    const x = ax + (sy - ay) * (bx - ax) / (by - ay);
                    // insertion by x
                    let at = crossX.length;
                    crossX.push(x);
                    crossW.push(by > ay ? 1 : -1);
                    while (at > 0 && crossX[at - 1] > x) {
                        crossX[at] = crossX[at - 1];
                        crossW[at] = crossW[at - 1];
                        at--;
                    }
                    crossX[at] = x;
                    crossW[at] = by > ay ? 1 : -1;
                }
                let winding = 0;
                for (let c = 0; c + 1 < crossX.length; c++) {
                    winding += crossW[c];
                    if (winding != 0) {
                        this.addSpan(crossX[c], crossX[c + 1], x0, x1, 1.0 / SUBROWS);
                    }
                }
            }
            for (let x = x0; x <= x1; x++) {
                const cover = Math.min(1.0, acc[x - x0]);
                if (cover > 0.0) {
                    this.blend(x, row, cover);
                }
            }
        }
    }

    private addSpan(xa: number, xb: number, x0: int, x1: int, weight: number) {
        const a = Math.max(xa, x0);
        const b = Math.min(xb, x1 + 1.0);
        if (b <= a) {
            return;
        }
        const first: int = Math.floor(a);
        const last: int = Math.min(x1, Math.floor(b));
        for (let p = first; p <= last; p++) {
            const overlap = Math.min(b, p + 1.0) - Math.max(a, p);
            if (overlap > 0.0) {
                this.acc[p - x0] += overlap * weight;
            }
        }
    }

    private blend(x: int, y: int, cover: number) {
        let r = this.cr;
        let g = this.cg;
        let b = this.cb;
        let a = this.ca;
        if (this.gradient) {
            // the pixel centre in user space: invert the (rotation + translation) transform
            const m = this.m;
            const px = x + 0.5 - m[4];
            const py = y + 0.5 - m[5];
            const det = m[0] * m[3] - m[1] * m[2];
            const ux = (m[3] * px - m[2] * py) / det;
            const uy = (-m[1] * px + m[0] * py) / det;
            const gx = this.g1x - this.g0x;
            const gy = this.g1y - this.g0y;
            let t = ((ux - this.g0x) * gx + (uy - this.g0y) * gy) / (gx * gx + gy * gy);
            t = Math.max(0.0, Math.min(1.0, t));
            const st = this.stops;
            const at = this.stopAt;
            let s = 0;
            while (s < at.length - 2 && t >= at[s + 1]) {
                s++;
            }
            const f = (t - at[s]) / (at[s + 1] - at[s]);
            r = st[s * 3] + (st[s * 3 + 3] - st[s * 3]) * f;
            g = st[s * 3 + 1] + (st[s * 3 + 4] - st[s * 3 + 1]) * f;
            b = st[s * 3 + 2] + (st[s * 3 + 5] - st[s * 3 + 2]) * f;
            a = 1.0;
        }
        const k = cover * a;
        const o = (y * this.size + x) * 4;
        const px = this.px;
        px[o] = r * k + px[o] * (1.0 - k);
        px[o + 1] = g * k + px[o + 1] * (1.0 - k);
        px[o + 2] = b * k + px[o + 2] * (1.0 - k);
        px[o + 3] = k + px[o + 3] * (1.0 - k);
    }

    // Writes the canvas, unpremultiplied, into a region of an RGBA8 image `width` texels wide.
    writeTo(out: u8[], width: int, ox: int, oy: int) {
        const S = this.size;
        for (let y = 0; y < this.height; y++) {
            for (let x = 0; x < S; x++) {
                const i = (y * S + x) * 4;
                const o = ((oy + y) * width + ox + x) * 4;
                const a = this.px[i + 3];
                if (a <= 0.0) {
                    continue;
                }
                out[o] = <u8>(<int>Math.round(Math.min(1.0, this.px[i] / a) * 255.0));
                out[o + 1] = <u8>(<int>Math.round(Math.min(1.0, this.px[i + 1] / a) * 255.0));
                out[o + 2] = <u8>(<int>Math.round(Math.min(1.0, this.px[i + 2] / a) * 255.0));
                out[o + 3] = <u8>(<int>Math.round(Math.min(1.0, a) * 255.0));
            }
        }
    }
}

// A channel as atlas.js's enc writes it into a CSS colour: a byte, truncated.
function encode(v: number): number {
    const b: int = Math.max(0.0, Math.min(255.0, v * 255.0));
    return b / 255.0;
}

// ------------------------------------------------------------------ leaf painters

const SHAPE_OAK: int = 0;
const SHAPE_OVAL: int = 1;
const SHAPE_DELTA: int = 2;
const SHAPE_BIRCH: int = 3;

function leafPath(ctx: Canvas, len: number, wid: number, shape: int, rand: Rng) {
    // The leaf grows along +x from the petiole at the origin.
    const N = shape == SHAPE_OAK ? 16 : 10;
    const xs: number[] = [];
    const ys: number[] = [];
    const phase = rand.next() * 6.28;
    for (let i = 0; i <= N; i++) {
        const s = i / N;
        let w = 0.0;
        if (shape == SHAPE_OAK) {
            w = Math.sin(Math.PI * Math.pow(s, 0.72)) * (0.78 + 0.34 * Math.abs(Math.sin(s * Math.PI * 4.1 + phase * 0.15)));
        } else if (shape == SHAPE_DELTA) {
            w = Math.pow(s < 0.32 ? s / 0.32 : (1.0 - s) / 0.68, 0.72) * (1.0 + 0.06 * Math.sin(s * 34.0));
        } else if (shape == SHAPE_BIRCH) {
            w = Math.pow(s < 0.36 ? s / 0.36 : (1.0 - s) / 0.64, 0.8) * (1.0 + 0.09 * Math.sin(s * 40.0));
        } else {
            w = Math.pow(Math.max(0.0, Math.sin(Math.PI * Math.pow(s, 0.82))), 0.8);
        }
        xs.push(s * len);
        ys.push(w * wid * 0.5);
    }
    ctx.beginPath();
    ctx.moveTo(0.0, 0.0);
    for (let i = 0; i < xs.length; i++) {
        ctx.lineTo(xs[i], ys[i]);
    }
    for (let i = xs.length - 1; i >= 0; i--) {
        ctx.lineTo(xs[i], -ys[i]);
    }
}

function drawLeaf(ctx: Canvas, rand: Rng, x: number, y: number, angle: number, len: number, wid: number, shape: int,
    lum: number, yellow: number) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    const stops: number[] = [lum * 1.14, yellow, lum * 1.02, yellow, lum * 0.82, yellow * 0.8, lum * 0.72, yellow * 0.8];
    ctx.setGradient(0.0, -wid * 0.5, len * 0.25, wid * 0.5, stops);
    leafPath(ctx, len, wid, shape, rand);
    ctx.fill();
    if (len > 20.0) {
        ctx.setColor(lum * 1.3, Math.min(1.0, yellow + 0.2), 0.0, 0.75);
        ctx.lineWidth = Math.max(1.0, len * 0.028);
        ctx.beginPath();
        ctx.moveTo(0.0, 0.0);
        ctx.lineTo(len * 0.86, 0.0);
        ctx.stroke();
    }
    ctx.restore();
}

function twig(ctx: Canvas, pts: number[], w0: number, w1: number, lum: number) {
    ctx.lineCap = CAP_ROUND;
    const n = pts.length / 2;
    for (let i = 0; i < n - 1; i++) {
        const t = i / (n - 1);
        ctx.setColor(lum, 0.2, 1.0, 1.0);
        ctx.lineWidth = w0 + (w1 - w0) * t;
        ctx.beginPath();
        ctx.moveTo(pts[i * 2], pts[i * 2 + 1]);
        ctx.lineTo(pts[i * 2 + 2], pts[i * 2 + 3]);
        ctx.stroke();
    }
}

// n + 1 points on the quadratic Bezier p0 p1 p2, as x, y pairs.
function bezierPts(p0x: number, p0y: number, p1x: number, p1y: number, p2x: number, p2y: number, n: int): number[] {
    const out: number[] = [];
    for (let i = 0; i <= n; i++) {
        const t = i / n;
        const u = 1.0 - t;
        out.push(u * u * p0x + 2.0 * u * t * p1x + t * t * p2x);
        out.push(u * u * p0y + 2.0 * u * t * p1y + t * t * p2y);
    }
    return out;
}

function needle(ctx: Canvas, x: number, y: number, a: number, len: number, w: number, lum: number, yellow: number) {
    ctx.setColor(lum, yellow, 0.0, 1.0);
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    ctx.stroke();
}

// Indices 0..n-1 ordered by key, ties kept in order (Array.prototype.sort is stable).
function sortedBy(keys: number[]): int[] {
    const order: int[] = [];
    for (let i = 0; i < keys.length; i++) {
        let at = order.length;
        order.push(i);
        while (at > 0 && keys[order[at - 1]] > keys[i]) {
            order[at] = order[at - 1];
            at--;
        }
        order[at] = i;
    }
    return order;
}

@final
class BroadOptions {
    shape: int = SHAPE_OVAL;
    leaf = 0.1;
    aspect = 0.6;
    count: int = 200;
    blobs: int = 6;
    spread = 0.24;
    blobR = 0.15;
    yellowBias = 0.35;
    squash = 1.0;
    twigs = true;
}

function broad(shape: int, leaf: number, aspect: number, count: int, blobs: int, spread: number, blobR: number, yellowBias: number): BroadOptions {
    const o = new BroadOptions();
    o.shape = shape;
    o.leaf = leaf;
    o.aspect = aspect;
    o.count = count;
    o.blobs = blobs;
    o.spread = spread;
    o.blobR = blobR;
    o.yellowBias = yellowBias;
    return o;
}

// A clump of broad leaves made of several overlapping sub-masses with ragged edges.
function broadClump(ctx: Canvas, rand: Rng, o: BroadOptions) {
    const S: number = FOLIAGE_CELL;
    const cx = S * 0.5;
    const cy = S * 0.5;
    const mx: number[] = [cx];
    const my: number[] = [cy];
    const mr: number[] = [o.blobR * 1.35 * S];
    const a0 = rand.next() * 6.28;
    for (let i = 0; i < o.blobs; i++) {
        const a = a0 + (i / o.blobs) * 6.283 + (rand.next() - 0.5) * 0.9;
        const d = o.spread * S * (0.7 + 0.5 * rand.next());
        mx.push(cx + Math.cos(a) * d);
        my.push(cy + Math.sin(a) * d * o.squash);
        mr.push(o.blobR * S * (0.65 + 0.55 * rand.next()));
    }
    if (o.twigs) {
        for (let i = 1; i < mx.length; i++) {
            twig(ctx, bezierPts(cx + (rand.next() - 0.5) * 30.0, S * 0.8, cx, cy, mx[i], my[i], 8), 7.0, 2.0, 0.4);
        }
    }
    let total = 0.0;
    for (const r of mr) {
        total += r * r;
    }
    const lx: number[] = [];
    const ly: number[] = [];
    const la: number[] = [];
    const depthOf: number[] = [];
    const lumOf: number[] = [];
    const yellowOf: number[] = [];
    for (let m = 0; m < mx.length; m++) {
        const n: int = Math.round((o.count * mr[m] * mr[m]) / total);
        const tone = 0.86 + rand.next() * 0.28;
        const mYellow = o.yellowBias + (rand.next() - 0.5) * 0.35;
        for (let k = 0; k < n; k++) {
            const a = rand.next() * 6.283;
            const q = Math.pow(rand.next(), 0.55);
            const x = mx[m] + Math.cos(a) * q * mr[m];
            const y = my[m] + Math.sin(a) * q * mr[m] * o.squash;
            const depth = rand.next();
            lx.push(x);
            ly.push(y);
            la.push(a + (rand.next() - 0.5) * 1.7 + 0.35 * Math.sin(a));
            depthOf.push(depth);
            lumOf.push((0.3 + 0.58 * Math.pow(depth, 1.15)) * tone + (rand.next() - 0.5) * 0.14);
            yellowOf.push(Math.max(0.0, Math.min(1.0, mYellow + (rand.next() - 0.5) * 0.5 + depth * 0.18 - 0.08)));
        }
    }
    for (const i of sortedBy(depthOf)) {
        const len = o.leaf * S * (0.74 + rand.next() * 0.5);
        // Keep the whole leaf inside the cell so no card ever shows a straight cut edge.
        const tx = lx[i] + Math.cos(la[i]) * len;
        const ty = ly[i] + Math.sin(la[i]) * len;
        if (tx < 10.0 || tx > S - 10.0 || ty < 10.0 || ty > S - 10.0 || lx[i] < 10.0 || lx[i] > S - 10.0 || ly[i] < 10.0 || ly[i] > S - 10.0) {
            continue;
        }
        const wid = len * o.aspect * (0.85 + rand.next() * 0.3);
        drawLeaf(ctx, rand, lx[i], ly[i], la[i], len, wid, o.shape, lumOf[i], yellowOf[i]);
    }
}

// Needles along a polyline (x, y pairs) on both sides.
function sprayNeedles(ctx: Canvas, rand: Rng, pts: number[], tone: number, tipLight: number) {
    const S: number = FOLIAGE_CELL;
    const n = pts.length / 2;
    for (let i = 0; i < n - 1; i++) {
        const x0 = pts[i * 2];
        const y0 = pts[i * 2 + 1];
        const x1 = pts[i * 2 + 2];
        const y1 = pts[i * 2 + 3];
        const dir = Math.atan2(y1 - y0, x1 - x0);
        const segLen = hypot2(x1 - x0, y1 - y0);
        const steps: int = Math.max(1, Math.round(segLen / 4.2));
        for (let s = 0; s < steps; s++) {
            const t = s / steps;
            const x = x0 + (x1 - x0) * t;
            const y = y0 + (y1 - y0) * t;
            const frac = (i + t) / (n - 1);
            const tip = Math.max(0.0, (frac - 0.62) / 0.38) * tipLight;
            for (let side = -1; side <= 1; side += 2) {
                const na = dir + side * (0.5 + rand.next() * 0.75);
                const nl = S * (0.022 + rand.next() * 0.018) * (1.0 - frac * 0.3);
                const ex = x + Math.cos(na) * nl;
                const ey = y + Math.sin(na) * nl;
                if (ex < 4.0 || ex > S - 4.0 || ey < 4.0 || ey > S - 4.0) {
                    continue;
                }
                const lum = tone * (0.72 + rand.next() * 0.55) + tip * 0.22;
                needle(ctx, x, y, na, nl, 3.1, lum, 0.2 + tip * 0.7 + rand.next() * 0.15);
            }
        }
    }
}

// A flat spruce branch seen from above: stem along +x, side shoots swept forward, dense short needles.
function spruceSpray(ctx: Canvas, rand: Rng, variant: int) {
    const S: number = FOLIAGE_CELL;
    const bend = (rand.next() - 0.5) * 0.05;
    const stemY = (u: number): number => S * (0.5 + bend * Math.sin(u * Math.PI));
    ctx.lineCap = CAP_ROUND;
    const su: number[] = [];
    const sang: number[] = [];
    const slen: number[] = [];
    const slayer: number[] = [];
    for (let u = 0.03; u < 0.9; u += variant != 0 ? 0.052 : 0.044) {
        for (let side = -1; side <= 1; side += 2) {
            const uu = u + (rand.next() - 0.5) * 0.03;
            if (rand.next() < 0.07) {
                continue;
            }
            const len = S * (0.4 * Math.pow(1.0 - uu, 0.75) + 0.05) * (0.72 + rand.next() * 0.45);
            const ang = side * (0.72 + rand.next() * 0.36 - uu * 0.12);
            su.push(uu);
            sang.push(ang);
            slen.push(len);
            slayer.push(rand.next());
        }
    }
    const stem: number[] = [S * 0.01, stemY(0.0), S * 0.5, stemY(0.5), S * 0.93, stemY(0.93)];
    twig(ctx, stem, 11.0, 3.0, 0.4);
    for (const k of sortedBy(slayer)) {
        const x = S * su[k];
        const y = stemY(su[k]);
        const ex = Math.min(S * 0.975, x + Math.cos(sang[k]) * slen[k]);
        const ey = Math.max(S * 0.03, Math.min(S * 0.97, y + Math.sin(sang[k]) * slen[k]));
        const pts = bezierPts(x, y, (x + ex) / 2.0 + slen[k] * 0.1, (y + ey) / 2.0, ex, ey, 7);
        twig(ctx, pts, 3.4, 1.4, 0.34);
        sprayNeedles(ctx, rand, pts, 0.34 + slayer[k] * 0.34, 0.9);
        // Secondary twiglets make the outline jagged.
        for (let p = 2; p < pts.length / 2 - 1; p += 2) {
            const px = pts[p * 2];
            const py = pts[p * 2 + 1];
            const a = sang[k] + (rand.next() < 0.5 ? -0.8 : 0.8);
            const l2 = slen[k] * 0.28 * (0.6 + rand.next() * 0.6);
            const e2x = Math.min(S * 0.97, px + Math.cos(a) * l2);
            const e2y = Math.max(S * 0.03, Math.min(S * 0.97, py + Math.sin(a) * l2));
            const p2: number[] = [px, py, (px + e2x) / 2.0 + 3.0, (py + e2y) / 2.0, e2x, e2y];
            sprayNeedles(ctx, rand, p2, 0.38 + slayer[k] * 0.34, 1.0);
        }
    }
    const tip: number[] = [S * 0.05, stemY(0.05), S * 0.5, stemY(0.5), S * 0.97, stemY(0.97)];
    sprayNeedles(ctx, rand, tip, 0.62, 0.8);
}

// Upright conical mass used for the leader at a spruce's tip and the shaded core.
function spruceTop(ctx: Canvas, rand: Rng) {
    const S: number = FOLIAGE_CELL;
    const cx = S * 0.5;
    const stem: number[] = [cx, S * 0.99, cx, S * 0.04];
    twig(ctx, stem, 12.0, 2.0, 0.35);
    for (let i = 0; i < 74; i++) {
        const v = Math.pow(i / 74.0, 0.92);
        const y = S * (0.97 - v * 0.9);
        const half = S * (0.44 * (1.0 - v) + 0.035) * (0.65 + rand.next() * 0.5);
        const side = i % 2 != 0 ? 1.0 : -1.0;
        const endX = cx + side * half;
        const endY = y + half * (0.22 + rand.next() * 0.3);
        const pts = bezierPts(cx, y, cx + side * half * 0.55, y - half * 0.08, endX, endY, 7);
        const n = pts.length / 2;
        for (let k = 0; k < n - 1; k++) {
            const x0 = pts[k * 2];
            const y0 = pts[k * 2 + 1];
            const x1 = pts[k * 2 + 2];
            const y1 = pts[k * 2 + 3];
            const dir = Math.atan2(y1 - y0, x1 - x0);
            for (let s = 0; s < 4; s++) {
                const t = s / 4.0;
                const x = x0 + (x1 - x0) * t;
                const yy = y0 + (y1 - y0) * t;
                for (let sd = -1; sd <= 1; sd += 2) {
                    const na = dir + sd * (0.6 + rand.next() * 0.8);
                    const nl = S * (0.018 + rand.next() * 0.018);
                    const tip = k / n;
                    const lum = 0.3 + rand.next() * 0.34 + tip * 0.24;
                    needle(ctx, x, yy, na, nl, 3.0, lum, 0.2 + tip * 0.4);
                }
            }
        }
    }
}

// Scots pine: several upturned shoots, each ending in a brush of long paired needles.
function pineTuft(ctx: Canvas, rand: Rng, variant: int) {
    const S: number = FOLIAGE_CELL;
    const rootX = S * 0.5;
    const rootY = S * 0.86;
    const n = variant != 0 ? 11 : 9;
    const ex: number[] = [];
    const ey: number[] = [];
    const ea: number[] = [];
    const layer: number[] = [];
    for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2.0 + ((i + 0.5) / n - 0.5) * 3.5 + (rand.next() - 0.5) * 0.35;
        const len = S * (0.16 + rand.next() * 0.2);
        ex.push(rootX + Math.cos(a) * len * 1.22);
        ey.push(rootY - S * 0.12 + Math.sin(a) * len * 0.95);
        ea.push(a);
        layer.push(rand.next());
    }
    ex.push(S * 0.5);
    ey.push(S * 0.48);
    ea.push(-Math.PI / 2.0);
    layer.push(0.9);
    ex.push(S * 0.38);
    ey.push(S * 0.62);
    ea.push(-2.2);
    layer.push(0.2);
    ex.push(S * 0.64);
    ey.push(S * 0.6);
    ea.push(-0.9);
    layer.push(0.4);
    ctx.lineCap = CAP_ROUND;
    for (const s of sortedBy(layer)) {
        const pts = bezierPts(rootX, rootY, (rootX + ex[s]) / 2.0, (rootY + ey[s]) / 2.0 + S * 0.05, ex[s], ey[s], 8);
        twig(ctx, pts, 8.0, 3.5, 0.42);
        const tone = 0.34 + layer[s] * 0.36;
        const np = pts.length / 2;
        for (let k = 0; k < 150; k++) {
            const t = 0.5 + Math.pow(rand.next(), 0.7) * 0.5;
            const i: int = Math.min(np - 2, Math.floor(t * (np - 1)));
            const f = t * (np - 1) - i;
            const x = pts[i * 2] + (pts[i * 2 + 2] - pts[i * 2]) * f;
            const y = pts[i * 2 + 1] + (pts[i * 2 + 3] - pts[i * 2 + 1]) * f;
            const a = ea[s] + (rand.next() - 0.5) * (t > 0.92 ? 3.4 : 2.5);
            const l = S * (0.085 + rand.next() * 0.085);
            const tx = x + Math.cos(a) * l;
            const ty = y + Math.sin(a) * l;
            if (tx < 6.0 || tx > S - 6.0 || ty < 6.0 || ty > S - 6.0) {
                continue;
            }
            const lum = tone * (0.7 + rand.next() * 0.6) + (t - 0.5) * 0.25;
            needle(ctx, x, y, a, l, 2.5, lum, 0.25 + rand.next() * 0.3 + (t - 0.7) * 0.5);
        }
    }
}

function birchStrands(ctx: Canvas, rand: Rng) {
    const S: number = FOLIAGE_CELL;
    const sx: number[] = [];
    const sy: number[] = [];
    const slen: number[] = [];
    const sway: number[] = [];
    const layer: number[] = [];
    for (let i = 0; i < 17; i++) {
        const x = S * (0.14 + 0.72 * ((i + rand.next()) / 17.0));
        const y = S * (0.04 + rand.next() * 0.26 + Math.abs(x / S - 0.5) * 0.18);
        const len = S * (0.38 + rand.next() * 0.34);
        const sw = (rand.next() - 0.5) * 0.24;
        sx.push(x);
        sy.push(y);
        slen.push(len);
        sway.push(sw);
        layer.push(rand.next());
    }
    twig(ctx, bezierPts(S * 0.5, S * 0.02, S * 0.34, S * 0.06, S * 0.14, S * 0.25, 8), 5.0, 2.0, 0.35);
    twig(ctx, bezierPts(S * 0.5, S * 0.02, S * 0.66, S * 0.06, S * 0.86, S * 0.25, 8), 5.0, 2.0, 0.35);
    for (const s of sortedBy(layer)) {
        const endX = sx[s] + sway[s] * S;
        const endY = Math.min(S * 0.93, sy[s] + slen[s]);
        const pts = bezierPts(sx[s], sy[s], sx[s] + (sx[s] - S * 0.5) * 0.18, sy[s] + slen[s] * 0.4, endX, endY, 12);
        twig(ctx, pts, 2.4, 1.0, 0.34);
        const n = pts.length / 2;
        for (let i = 1; i < n; i++) {
            for (let k = 0; k < 3; k++) {
                const x = pts[i * 2];
                const y = pts[i * 2 + 1];
                const side = (i + k) % 2 != 0 ? 1.0 : -1.0;
                const a = Math.PI / 2.0 + side * (0.35 + rand.next() * 1.0);
                const len = S * (0.04 + rand.next() * 0.024);
                const lx = x + (rand.next() - 0.5) * 14.0;
                const ly = y + (rand.next() - 0.5) * 20.0;
                if (lx < 16.0 || lx > S - 16.0 || ly > S - 40.0 || ly < 10.0) {
                    continue;
                }
                const lum = 0.42 + layer[s] * 0.34 + rand.next() * 0.22;
                const yellow = 0.3 + rand.next() * 0.6;
                drawLeaf(ctx, rand, lx, ly, a, len, len * 0.74, SHAPE_BIRCH, lum, yellow);
            }
        }
    }
}

function bracken(ctx: Canvas, rand: Rng) {
    const S: number = FOLIAGE_CELL;
    const rootX = S * 0.5;
    const rootY = S * 0.95;
    const fronds = 9;
    for (let i = 0; i < fronds; i++) {
        const a = ((i + 0.5) / fronds - 0.5) * 2.5 + (rand.next() - 0.5) * 0.25;
        const len = S * (0.48 + rand.next() * 0.3);
        const pts = bezierPts(rootX, rootY, rootX + Math.sin(a) * len * 0.45, rootY - Math.cos(a) * len * 0.85,
            rootX + Math.sin(a) * len * 0.75, rootY - Math.cos(a) * len * 0.72, 14);
        twig(ctx, pts, 4.0, 1.0, 0.5);
        const tone = 0.4 + rand.next() * 0.45;
        const yel = rand.next();
        const n = pts.length / 2;
        for (let k = 2; k < n; k++) {
            const t = k / n;
            const x = pts[k * 2];
            const y = pts[k * 2 + 1];
            const dir = Math.atan2(y - pts[k * 2 - 1], x - pts[k * 2 - 2]);
            const l = S * 0.13 * Math.sin(Math.PI * Math.min(0.98, t * 0.92 + 0.06)) * (0.8 + rand.next() * 0.35);
            for (let side = -1; side <= 1; side += 2) {
                const la = dir + side * (0.95 + rand.next() * 0.2);
                const ex = x + Math.cos(la) * l;
                const ey = y + Math.sin(la) * l;
                if (ex < 8.0 || ex > S - 8.0 || ey < 8.0 || ey > S - 8.0) {
                    continue;
                }
                drawLeaf(ctx, rand, x, y, la, l, l * 0.3, SHAPE_OAK, tone * (0.85 + rand.next() * 0.3), yel);
            }
        }
    }
}

function barkSwatch(ctx: Canvas, rand: Rng) {
    const S: number = FOLIAGE_CELL;
    ctx.setColor(0.52, 0.0, 0.0, 1.0);
    ctx.fillRect(0.0, 0.0, S, S);
    for (let i = 0; i < 900; i++) {
        const x = rand.next() * S;
        const y = rand.next() * S;
        ctx.setColor(0.25 + rand.next() * 0.65, 0.0, 0.0, 0.75);
        ctx.lineWidth = 2.0 + rand.next() * 8.0;
        ctx.beginPath();
        ctx.moveTo(x, y);
        const tx = x + (rand.next() - 0.5) * 18.0;
        ctx.lineTo(tx, y + 20.0 + rand.next() * 90.0);
        ctx.stroke();
    }
}

export const FOLIAGE_SIZE: int = 2048;
export const FOLIAGE_CELLS: int = 15;

function paintCell(ctx: Canvas, cell: int, rand: Rng) {
    switch (cell) {
        case 0:
            broadClump(ctx, rand, broad(SHAPE_OAK, 0.118, 0.62, 235, 6, 0.24, 0.15, 0.32));
            break;
        case 1:
            broadClump(ctx, rand, broad(SHAPE_OAK, 0.112, 0.6, 175, 7, 0.27, 0.12, 0.46));
            break;
        case 2:
            broadClump(ctx, rand, broad(SHAPE_OVAL, 0.092, 0.64, 290, 7, 0.24, 0.14, 0.4));
            break;
        case 3:
            spruceSpray(ctx, rand, 0);
            break;
        case 4:
            spruceSpray(ctx, rand, 1);
            break;
        case 5:
            pineTuft(ctx, rand, 0);
            break;
        case 6:
            pineTuft(ctx, rand, 1);
            break;
        case 7: {
            const delta = broad(SHAPE_DELTA, 0.074, 0.82, 330, 6, 0.23, 0.14, 0.45);
            delta.squash = 1.2;
            broadClump(ctx, rand, delta);
            break;
        }
        case 8:
            birchStrands(ctx, rand);
            break;
        case 9:
            broadClump(ctx, rand, broad(SHAPE_OVAL, 0.066, 0.62, 470, 8, 0.25, 0.13, 0.34));
            break;
        case 10:
            broadClump(ctx, rand, broad(SHAPE_DELTA, 0.062, 0.7, 390, 8, 0.27, 0.12, 0.55));
            break;
        case 11:
            bracken(ctx, rand);
            break;
        case 12:
            spruceTop(ctx, rand);
            break;
        case 13: {
            const dense = broad(SHAPE_OVAL, 0.075, 0.7, 520, 7, 0.23, 0.17, 0.38);
            dense.twigs = false;
            broadClump(ctx, rand, dense);
            break;
        }
        default:
            barkSwatch(ctx, rand);
            break;
    }
}

// The 4 x 4 foliage atlas (15 cells painted), RGBA8.
export function paintFoliage(): u8[] {
    const size = FOLIAGE_SIZE;
    const out = u8Array(size * size * 4);
    for (let i = 0; i < FOLIAGE_CELLS; i++) {
        const ctx = new Canvas(FOLIAGE_CELL, FOLIAGE_CELL);
        paintCell(ctx, i, new Rng(1000 + i * 77));
        ctx.writeTo(out, size, (i % FOLIAGE_GRID) * FOLIAGE_CELL, Math.floor(i / FOLIAGE_GRID) * FOLIAGE_CELL);
    }
    return out;
}

export function foliageChain(): MipLevel[] {
    const cells: CoverageCell[] = [];
    for (let i = 0; i < FOLIAGE_CELLS; i++) {
        cells.push(new CoverageCell((i % FOLIAGE_GRID) * FOLIAGE_CELL, Math.floor(i / FOLIAGE_GRID) * FOLIAGE_CELL, FOLIAGE_CELL, FOLIAGE_CELL));
    }
    return coverageChain(paintFoliage(), FOLIAGE_SIZE, FOLIAGE_SIZE, cells, 7, 0.45);
}

// ------------------------------------------------------------------ the grass atlas (grass-textures.js)
// R = luminance, G = head / petal mask, B = flower-centre mask, A = coverage.

export const GRASS_SIZE: int = 1024;

// The atlas's cells (GRASS_CELLS): the four wheat ears, four seed heads, four flowers, the solid
// swatch, the plume, the wheat and grass cards.
export const GRASS_EAR: int = 0;
export const GRASS_SEED: int = 4;
export const GRASS_FLOWER: int = 8;
export const GRASS_SOLID: int = 12;
export const GRASS_PLUME: int = 13;
export const GRASS_WHEAT_CARD: int = 14;
export const GRASS_GRASS_CARD: int = 15;

// [u0, v0, u1, v1] of a cell, v increasing downwards (image rows).
export function grassRect(cell: int): number[] {
    let x = 0.0;
    let y = 0.0;
    let w = 128.0;
    let h = 128.0;
    let pad = 3.0;
    if (cell < GRASS_SEED) {
        x = cell * 128.0;
        h = 512.0;
    } else if (cell < GRASS_FLOWER) {
        x = 512.0 + (cell - GRASS_SEED) * 128.0;
        h = 256.0;
    } else if (cell < GRASS_SOLID) {
        x = 512.0 + (cell - GRASS_FLOWER) * 128.0;
        y = 256.0;
        pad = 4.0;
    } else if (cell == GRASS_SOLID) {
        x = 512.0 + 16.0;
        y = 400.0;
        w = 96.0;
        h = 96.0;
        pad = 8.0;
    } else if (cell == GRASS_PLUME) {
        x = 640.0;
        y = 384.0;
    } else {
        y = cell == GRASS_WHEAT_CARD ? 512.0 : 768.0;
        w = 1024.0;
        h = 256.0;
        pad = 2.0;
    }
    const S = GRASS_SIZE;
    return [(x + pad) / S, (y + pad) / S, (x + w - pad) / S, (y + h - pad) / S];
}

function gLine(ctx: Canvas, x0: number, y0: number, x1: number, y1: number, w: number, r: number, g: number, b: number) {
    ctx.setColor(r, g, b, 1.0);
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
}

// A stroked quadratic curve: the flattened curve stroked segment by segment (round caps join them).
function gCurve(ctx: Canvas, x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, w: number,
    r: number, g: number, b: number) {
    const n = 10;
    let px = x0;
    let py = y0;
    for (let i = 1; i <= n; i++) {
        const t = i / n;
        const u = 1.0 - t;
        const qx = u * u * x0 + 2.0 * u * t * cx + t * t * x1;
        const qy = u * u * y0 + 2.0 * u * t * cy + t * t * y1;
        gLine(ctx, px, py, qx, qy, w, r, g, b);
        px = qx;
        py = qy;
    }
}

function spikelet(ctx: Canvas, x: number, y: number, angle: number, len: number, wid: number, lum: number, head: number) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.setGradientStops(-wid / 2.0, 0.0, wid / 2.0, 0.0, [0.0, 0.45, 1.0],
        [lum * 0.62, head, 0.0, Math.min(1.0, lum * 1.12), head, 0.0, lum * 0.74, head, 0.0]);
    ctx.beginPath();
    ctx.moveTo(0.0, 0.0);
    ctx.quadraticCurveTo(wid * 0.72, -len * 0.42, 0.0, -len);
    ctx.quadraticCurveTo(-wid * 0.72, -len * 0.42, 0.0, 0.0);
    ctx.fill();
    ctx.restore();
}

// A bearded wheat ear: two ranks of plump spikelets and long fine awns reaching upward.
function wheatEar(ctx: Canvas, rand: Rng, variant: int) {
    ctx.lineCap = CAP_ROUND;
    const cx = 64.0;
    const awn = variant == 2 ? 0.45 : variant == 3 ? 0.78 : 1.0;
    const bodyTop = 215.0 + (variant % 2) * 22.0;
    gLine(ctx, cx, 512.0, cx, 480.0, 7.0, 0.55, 0.35, 0.0);
    const n: int = variant % 2 != 0 ? 11 : 13;
    const step = (488.0 - bodyTop) / n;
    const bow = (rand.next() - 0.5) * 12.0;
    // Awns first so the grain sits over them.
    for (let i = 0; i < n; i++) {
        const t = i / n;
        const y = 480.0 - i * step;
        const side = i % 2 != 0 ? 1.0 : -1.0;
        const x = cx + side * 11.0 + bow * Math.sin(t * 3.14);
        for (let k = 0; k < 2; k++) {
            const len = (150.0 + rand.next() * 120.0) * awn;
            const ex = x + side * (6.0 + rand.next() * 34.0) * (1.0 - t * 0.5) + (k - 0.5) * 12.0;
            const ey = Math.max(6.0, y - 42.0 - len);
            const ccx = x + side * (22.0 + rand.next() * 12.0);
            const lum = 0.66 + rand.next() * 0.3;
            gCurve(ctx, x + side * 8.0, y - 36.0, ccx, y - 42.0 - len * 0.45, Math.max(6.0, Math.min(122.0, ex)), ey, 2.1, lum, 0.8, 0.0);
        }
    }
    for (let i = 0; i < n; i++) {
        const t = i / n;
        const y = 484.0 - i * step;
        const side = i % 2 != 0 ? 1.0 : -1.0;
        const x = cx + side * 8.0 + bow * Math.sin(t * 3.14);
        const size = (0.72 + 0.42 * Math.sin(Math.PI * (0.12 + t * 0.78))) * (0.92 + rand.next() * 0.16);
        spikelet(ctx, x - side * 3.0, y + 2.0, side * 0.1, 50.0 * size, 25.0 * size, 0.42 + rand.next() * 0.18, 1.0);
        const a = side * (0.36 + rand.next() * 0.14);
        spikelet(ctx, x + side * 6.0, y, a, 52.0 * size, 27.0 * size, 0.66 + rand.next() * 0.3, 1.0);
    }
    spikelet(ctx, cx + bow * 0.2, bodyTop + 26.0, 0.0, 46.0, 20.0, 0.8, 1.0);
}

function seedHead(ctx: Canvas, rand: Rng, kind: int) {
    ctx.lineCap = CAP_ROUND;
    const cx = 64.0;
    gLine(ctx, cx, 256.0, cx, 200.0, 4.5, 0.55, 0.2, 0.0);
    if (kind == 0) {
        // Foxtail: a dense soft spike.
        for (let i = 0; i < 520; i++) {
            const t = rand.next();
            const y = 204.0 - t * 178.0;
            const half = 17.0 * Math.sin(Math.PI * Math.min(0.97, t * 0.9 + 0.06));
            const x = cx + (rand.next() - 0.5) * half * 1.5;
            const a = -Math.PI / 2.0 + (rand.next() - 0.5) * 1.5;
            gLine(ctx, x, y, x + Math.cos(a) * 11.0, y + Math.sin(a) * 11.0, 2.4, 0.45 + rand.next() * 0.55, 1.0, 0.0);
        }
    } else if (kind == 1) {
        // Open panicle: fine branches carrying small seeds.
        gLine(ctx, cx, 200.0, cx + 3.0, 34.0, 3.0, 0.5, 0.4, 0.0);
        for (let i = 0; i < 17; i++) {
            const y = 196.0 - i * 9.6;
            const side = i % 2 != 0 ? 1.0 : -1.0;
            const len = 52.0 * (1.0 - i / 22.0) * (0.7 + rand.next() * 0.5);
            const ex = cx + side * len;
            const ey = y - 22.0 - rand.next() * 24.0;
            gCurve(ctx, cx, y, cx + side * len * 0.4, y - 28.0, ex, ey, 1.8, 0.6, 0.6, 0.0);
            for (let k = 0; k < 8; k++) {
                const t = 0.35 + (k / 8.0) * 0.65;
                const sx = cx + (ex - cx) * t + (rand.next() - 0.5) * 8.0;
                const sy = y + (ey - y) * t - Math.sin(t * 3.1) * 8.0;
                const a = (rand.next() - 0.5) * 1.6;
                const l = 11.0 + rand.next() * 5.0;
                spikelet(ctx, sx, sy, a, l, 5.5, 0.6 + rand.next() * 0.4, 1.0);
            }
        }
    } else if (kind == 2) {
        gLine(ctx, cx, 200.0, cx - 2.0, 22.0, 3.0, 0.52, 0.4, 0.0);
        for (let i = 0; i < 19; i++) {
            const y = 204.0 - i * 9.4;
            const side = i % 2 != 0 ? 1.0 : -1.0;
            const a = side * (0.34 + rand.next() * 0.2);
            spikelet(ctx, cx - 1.0, y, a, 30.0 - i * 0.5, 9.5, 0.55 + rand.next() * 0.45, 1.0);
            gLine(ctx, cx + side * 9.0, y - 20.0, cx + side * 15.0, y - 40.0, 1.4, 0.75, 0.8, 0.0);
        }
    } else {
        // Reed or pampas plume drooping to one side.
        gLine(ctx, cx, 200.0, cx, 90.0, 3.4, 0.5, 0.3, 0.0);
        for (let i = 0; i < 90; i++) {
            const t = rand.next();
            const y = 176.0 - t * 130.0;
            const len = 26.0 + rand.next() * 40.0 * (1.0 - t * 0.5);
            const ex = cx + 10.0 + rand.next() * 40.0 * (0.3 + t);
            const ey = y + (rand.next() - 0.62) * len;
            const sx = cx + (rand.next() - 0.5) * 5.0;
            gCurve(ctx, sx, y, cx + 20.0, y - len * 0.5, Math.min(122.0, ex), ey, 1.7, 0.5 + rand.next() * 0.5, 1.0, 0.0);
            const a = 1.9 + rand.next();
            spikelet(ctx, Math.min(120.0, ex), ey, a, 9.0, 3.5, 0.6 + rand.next() * 0.4, 1.0);
        }
    }
}

function petal(ctx: Canvas, a: number, len: number, wid: number, lum: number, from: number) {
    ctx.save();
    ctx.translate(64.0, 64.0);
    ctx.rotate(a);
    ctx.setGradientStops(from, 0.0, len, 0.0, [0.0, 0.5, 1.0],
        [lum * 0.7, 1.0, 0.0, lum, 1.0, 0.0, Math.min(1.0, lum * 1.08), 1.0, 0.0]);
    ctx.beginPath();
    ctx.moveTo(from, 0.0);
    ctx.bezierCurveTo(len * 0.35, -wid, len * 1.02, -wid * 0.72, len, 0.0);
    ctx.bezierCurveTo(len * 1.02, wid * 0.72, len * 0.35, wid, from, 0.0);
    ctx.fill();
    ctx.restore();
}

function disc(ctx: Canvas, x: number, y: number, r: number, cr: number, cg: number, cb: number) {
    ctx.setColor(cr, cg, cb, 1.0);
    ctx.beginPath();
    ctx.circle(x, y, r);
    ctx.fill();
}

function flower(ctx: Canvas, rand: Rng, kind: int) {
    if (kind == 0) {
        for (let i = 0; i < 19; i++) {
            const a = (i / 19.0) * 6.283 + rand.next() * 0.15;
            const len = 50.0 + rand.next() * 9.0;
            petal(ctx, a, len, 8.5, 0.8 + rand.next() * 0.2, 9.0);
        }
        disc(ctx, 64.0, 64.0, 16.0, 0.7, 0.0, 1.0);
        for (let i = 0; i < 40; i++) {
            const x = 64.0 + (rand.next() - 0.5) * 24.0;
            const y = 64.0 + (rand.next() - 0.5) * 24.0;
            disc(ctx, x, y, 2.2, 0.55 + rand.next() * 0.45, 0.0, 1.0);
        }
    } else if (kind == 1) {
        for (let i = 0; i < 5; i++) {
            petal(ctx, (i / 5.0) * 6.283, 56.0, 31.0, 0.76 + rand.next() * 0.24, 0.0);
        }
        disc(ctx, 64.0, 64.0, 11.0, 0.55, 0.0, 1.0);
    } else if (kind == 2) {
        for (let i = 0; i < 4; i++) {
            petal(ctx, (i / 4.0) * 6.283 + (i % 2) * 0.15, 55.0 - (i % 2) * 6.0, 46.0, 0.66 + (i % 2) * 0.3, 0.0);
        }
        disc(ctx, 64.0, 64.0, 13.0, 0.12, 0.2, 0.0);
        for (let i = 0; i < 24; i++) {
            const a = rand.next() * 6.283;
            disc(ctx, 64.0 + Math.cos(a) * 17.0, 64.0 + Math.sin(a) * 17.0, 2.4, 0.1, 0.2, 0.0);
        }
    } else {
        // Knapweed / scabious: a fuzzy head of thin florets.
        for (let i = 0; i < 150; i++) {
            const a = rand.next() * 6.283;
            const r = 20.0 + rand.next() * 36.0;
            gLine(ctx, 64.0 + Math.cos(a) * 8.0, 64.0 + Math.sin(a) * 8.0, 64.0 + Math.cos(a) * r, 64.0 + Math.sin(a) * r, 3.0,
                0.55 + rand.next() * 0.45, 1.0, 0.0);
        }
        disc(ctx, 64.0, 64.0, 15.0, 0.62, 1.0, 0.0);
    }
}

// A strip of standing wheat seen from the side, used by the far ring. Ears carry G = 1.
function wheatCard(ctx: Canvas, rand: Rng) {
    ctx.lineCap = CAP_ROUND;
    const xs: number[] = [];
    const hs: number[] = [];
    const leans: number[] = [];
    const depths: number[] = [];
    for (let i = 0; i < 230; i++) {
        const x = 14.0 + rand.next() * 996.0;
        const edge = Math.min(1.0, Math.min(x, 1024.0 - x) / 110.0);
        const h = (118.0 + rand.next() * 118.0) * (0.62 + 0.38 * edge);
        const lean = (rand.next() - 0.5) * 34.0;
        xs.push(x);
        hs.push(h);
        leans.push(lean);
        depths.push(rand.next());
    }
    const order = sortedBy(depths);
    for (let n = 0; n < order.length; n++) {
        const s = order[n];
        const sx = xs[s];
        const sh = hs[s];
        const lean = leans[s];
        const lum = 0.36 + depths[s] * 0.5;
        const tx = sx + lean;
        const ty = 256.0 - sh;
        gCurve(ctx, sx, 258.0, sx + lean * 0.15, 256.0 - sh * 0.55, tx, ty, 3.4, lum * 0.9, 0.0, 0.0);
        if (rand.next() < 0.55) {
            const c1 = sx + (rand.next() - 0.5) * 50.0;
            const e1 = sx + (rand.next() - 0.5) * 78.0;
            gCurve(ctx, sx, 256.0 - sh * 0.25, c1, 256.0 - sh * 0.5, e1, 256.0 - sh * 0.36, 3.2, lum * 0.7, 0.0, 0.0);
        }
        // Nodding ear.
        const dir = lean >= 0.0 ? 1.0 : -1.0;
        const droop = 0.35 + rand.next() * 1.5;
        let px = tx;
        let py = ty;
        for (let k = 0; k < 6; k++) {
            const a = -Math.PI / 2.0 + dir * droop * (k / 6.0);
            px += Math.cos(a) * 5.2;
            py += Math.sin(a) * 5.2;
            spikelet(ctx, px, py + 5.0, a + Math.PI / 2.0 + (k % 2 != 0 ? 0.45 : -0.45), 13.0, 7.5, Math.min(1.0, lum + 0.16 + rand.next() * 0.2), 1.0);
            const b1 = a + (rand.next() - 0.5) * 0.9;
            const b2 = a + (rand.next() - 0.5) * 0.9;
            gLine(ctx, px, py, px + Math.cos(b1) * 17.0, py + Math.sin(b2) * 17.0, 1.3, Math.min(1.0, lum + 0.24), 0.75, 0.0);
        }
    }
    // A dense dim skirt so the foot of the crop is closed.
    for (let i = 0; i < 520; i++) {
        const x = 6.0 + rand.next() * 1012.0;
        const h = 24.0 + rand.next() * 82.0 * Math.min(1.0, Math.min(x, 1024.0 - x) / 90.0);
        const ex = x + (rand.next() - 0.5) * 26.0;
        gLine(ctx, x, 258.0, ex, 256.0 - h, 3.6, 0.18 + rand.next() * 0.3, 0.0, 0.0);
    }
}

function grassCard(ctx: Canvas, rand: Rng) {
    ctx.lineCap = CAP_ROUND;
    const xs: number[] = [];
    const hs: number[] = [];
    const leans: number[] = [];
    const depths: number[] = [];
    for (let i = 0; i < 640; i++) {
        const clump: int = Math.floor(rand.next() * 11.0);
        const x = 50.0 + clump * 92.0 + (rand.next() - 0.5) * 110.0;
        const edge = Math.min(1.0, Math.max(0.15, Math.min(x, 1024.0 - x) / 100.0));
        const sc = Math.sin(clump * 2.3);
        const h = (46.0 + Math.pow(rand.next(), 1.4) * 165.0 * (0.55 + 0.45 * sc * sc)) * edge;
        const lean = (rand.next() - 0.5) * 100.0;
        xs.push(Math.max(4.0, Math.min(1020.0, x)));
        hs.push(h);
        leans.push(lean);
        depths.push(rand.next());
    }
    const order = sortedBy(depths);
    for (let n = 0; n < order.length; n++) {
        const s = order[n];
        const bx = xs[s];
        const bh = hs[s];
        const lean = leans[s];
        const depth = depths[s];
        const tx = Math.max(3.0, Math.min(1021.0, bx + lean));
        const ty = 256.0 - bh;
        gCurve(ctx, bx, 258.0, bx + lean * 0.18, 256.0 - bh * 0.72, tx, ty, 2.2 + depth * 2.2, 0.3 + depth * 0.55 + rand.next() * 0.12, 0.0, 0.0);
        if (rand.next() < 0.07) {
            for (let k = 0; k < 10; k++) {
                const sx = tx + (rand.next() - 0.5) * 7.0;
                const a = (rand.next() - 0.5) * 1.5;
                spikelet(ctx, sx, ty - k * 3.0 + 12.0, a, 9.0, 4.0, 0.7 + rand.next() * 0.3, 1.0);
            }
        }
    }
}

// The grass atlas, RGBA8 (createGrassAtlas).
export function paintGrass(): u8[] {
    const size = GRASS_SIZE;
    const out = u8Array(size * size * 4);
    for (let i = 0; i < 4; i++) {
        const ctx = new Canvas(128, 512);
        wheatEar(ctx, new Rng(500 + i), i);
        ctx.writeTo(out, size, i * 128, 0);
    }
    for (let i = 0; i < 4; i++) {
        const ctx = new Canvas(128, 256);
        seedHead(ctx, new Rng(600 + i), i);
        ctx.writeTo(out, size, 512 + i * 128, 0);
    }
    for (let i = 0; i < 4; i++) {
        const ctx = new Canvas(128, 128);
        flower(ctx, new Rng(700 + i), i);
        ctx.writeTo(out, size, 512 + i * 128, 256);
    }
    const solid = new Canvas(128, 128);
    solid.setColor(0.8, 0.0, 0.0, 1.0);
    solid.fillRect(0.0, 0.0, 128.0, 128.0);
    solid.writeTo(out, size, 512, 384);
    const wheat = new Canvas(1024, 256);
    wheatCard(wheat, new Rng(811));
    wheat.writeTo(out, size, 0, 512);
    const grass = new Canvas(1024, 256);
    grassCard(grass, new Rng(913));
    grass.writeTo(out, size, 0, 768);
    return out;
}

export function grassChain(): MipLevel[] {
    const cells: CoverageCell[] = [];
    for (let i = 0; i < 4; i++) {
        cells.push(new CoverageCell(i * 128, 0, 128, 512));
    }
    for (let i = 0; i < 4; i++) {
        cells.push(new CoverageCell(512 + i * 128, 0, 128, 256));
    }
    for (let i = 0; i < 4; i++) {
        cells.push(new CoverageCell(512 + i * 128, 256, 128, 128));
    }
    cells.push(new CoverageCell(512, 384, 128, 128));
    cells.push(new CoverageCell(640, 384, 128, 128));
    cells.push(new CoverageCell(768, 384, 256, 128));
    cells.push(new CoverageCell(0, 512, 1024, 256));
    cells.push(new CoverageCell(0, 768, 1024, 256));
    return coverageChain(paintGrass(), GRASS_SIZE, GRASS_SIZE, cells, 7, 0.4);
}
