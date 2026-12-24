// The fine strands the realistic look's hair is drawn with, made from the exports' hair cards: every card taken apart
// into strands that leave its plane, the density of all of them for the light that gets through, and their order from
// far to near, as they are blended. After Humanoit (github.com/azakhary/humanoit, src/hair-studio/render.js,
// strand-detail.js, strand-light.js and locks/optics.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit
// contributors, under the MIT License: drawn_head.ts has its text. These follow the cards, but aren't the editor's own
// strands: those are only in the exports whose "Game hair" is "Strands", and are drawn as they are.
//
// Imported with `import { HairStrands } from "./hair_strands";` and listed in humanoit_viewer's sources.

import { STATIONS, STRIDE, clusterStrands } from "./hair_clusters";
import { floatZeros, smooth } from "./drawn_surface";
import { SCALP_HEIGHT, SCALP_WIDTH } from "./hair_locks";

// The strands of a character: half more than Humanoit draws an imported hairstyle with, and thinner by as much.
export const FINE_STRANDS: int = 30000;
const EDITOR_STRANDS = 20000.0;
// The locks an export's own strands move in.
const STRAND_LOCKS: int = 400;
// Between two of a strand's stations: a span, one instance.
const SPANS: int = STATIONS - 1;

// How wide a strand is for the light, in metres.
const EXTINCTION_WIDTH = 0.000055;
// The scalp's middle in Humanoit's space, in metres.
const SCALP_Y = 1.61;
const SCALP_Z = 0.01;

// Half a millimetre each, in depth.
const DEPTH_BINS: int = 8192;
const BINS_PER_METRE = 2000.0;

// How far strands leave their card's plane, in its widths and in metres at most; how far they wander across it.
const THICKNESS = 0.42;
const THICKEST = 0.007;
const WANDER = 0.2;
// How much wider than its card a lock is, and how much narrower its tip.
const SPREAD = 1.1;
const POINTED = 0.5;
// The bunches a lock falls into, and how close their strands get.
const BUNCHES = 3.0;
const BUNCHED = 0.5;
// How far from the skin the hair stays, at the roots and after them, in metres.
const ROOT_CLEARANCE = 0.00055;
const CLEARANCE = 0.0028;
// Waves of single strands, and strays that stand off the hair, in metres.
const FRIZZ = 0.0004;
const STRAY_SHARE = 0.008;
const STRAY_REACH = 0.013;

class HairRandom {
    private state: u32;

    constructor(seed: u32) {
        this.state = seed;
    }

    // From 0 to 1.
    next(): number {
        this.state = <u32>(this.state * <u32>1664525 + <u32>1013904223);
        return <number>(this.state >> <u32>8) / 16777216.0;
    }
}

// Three numbers of a vector of length 1.
function unit(v: number[]): number[] {
    const length = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) + 1.0e-12;
    return [v[0] / length, v[1] / length, v[2] / length];
}

function byte(v: number): u8 {
    return <u8><int>(v < 0.0 ? 0.0 : v > 255.0 ? 255.0 : v);
}

export class HairStrands {
    count: int;
    spanCount: int;
    // 4 floats a station: where it is and how far along the strand.
    paths: f32[] = [];
    // 4 floats a station: linear color.
    colors: f32[] = [];
    // 4 floats a strand: shade, length, the card's and its own random number.
    strands: f32[] = [];
    // The card of every strand, counted from 0, and the middle line of each card's strands: STATIONS points, 3 floats apiece.
    cards: u32[] = [];
    middles: f32[] = [];
    // The hair's density around, RGBA8: the density, what's above, and which way it gets thinner (x and z).
    volume: u8[] = [];
    volumeSize: int[] = [1, 1, 1];
    volumeOrigin: number[] = [0.0, 0.0, 0.0];
    volumeScale = 1.0;
    // The spans from far to near: strand * STATIONS + station.
    order: u32[] = [];

    // The skin's distance from the scalp's middle (GltfCharacter.copyScalp).
    private skin: f32[] = [];
    private keys: int[] = [];
    private starts: int[] = [];
    private sortedAxis: number[] = [0.0, 0.0, 0.0];
    // How many of the hairstyle's strands one of these stands for, in the light.
    private share: number;

    // Of strands as GltfCharacter.sampleHair finds them, those of a card one after the other; or the export's own (share is
    // how many of those there are for each, 0 for cards).
    constructor(points: f32[], colors: f32[], cards: int[], scalp: f32[], gain: number, share: number) {
        for (let i = 0; i < scalp.length; i++) {
            this.skin.push(scalp[i]);
        }
        this.count = cards.length;
        this.spanCount = this.count * SPANS;
        this.share = share > 0.0 ? share : EDITOR_STRANDS / this.count;
        const random = new HairRandom(746);
        if (share > 0.0) {
            this.addOwn(points, colors, cards, gain, random);
        }
        let first = share > 0.0 ? this.count : 0;
        while (first < this.count) {
            let last = first;
            while (last + 1 < this.count && cards[last + 1] == cards[first]) {
                last++;
            }
            this.addCard(points, colors, first, last, gain, random);
            this.addMiddle(first, last);
            first = last + 1;
        }
        this.bakeVolume();
        for (let i = 0; i < this.spanCount; i++) {
            this.order.push(0);
            this.keys.push(0);
        }
        for (let i = 0; i < DEPTH_BINS; i++) {
            this.starts.push(0);
        }
    }

    // The export's own strands, in locks.
    private addOwn(points: f32[], colors: f32[], cards: int[], gain: number, random: HairRandom) {
        const locks = clusterStrands(points, cards, STRAND_LOCKS);
        const groups: number[] = [];
        for (let i = 0; i < this.count; i++) {
            this.cards.push(0);
        }
        for (let i = 0; i < locks.length; i++) {
            groups.push(random.next());
            const members = locks[i].members;
            for (const strand of members) {
                this.cards[strand] = <u32>i;
            }
            for (let k = 0; k < STRIDE; k++) {
                let sum = 0.0;
                for (const strand of members) {
                    sum += points[strand * STRIDE + k];
                }
                this.middles.push(sum / members.length);
            }
        }
        for (let i = 0; i < this.count; i++) {
            let arc = 0.0;
            for (let j = 0; j < STATIONS; j++) {
                const k = i * STRIDE + j * 3;
                if (j > 0) {
                    const x: number = points[k] - points[k - 3];
                    const y: number = points[k + 1] - points[k - 2];
                    const z: number = points[k + 2] - points[k - 1];
                    arc += Math.sqrt(x * x + y * y + z * z);
                }
                for (let d = 0; d < 3; d++) {
                    this.paths.push(points[k + d]);
                    this.colors.push(colors[k + d] * gain);
                }
                this.paths.push(arc);
                this.colors.push(1.0);
            }
            this.strands.push(0.72 + 0.56 * random.next());
            this.strands.push(arc);
            this.strands.push(groups[this.cards[i]]);
            this.strands.push(random.next());
        }
    }

    // Moves a point that is in the skin of the head or too close to it out, as Humanoit's outsideSkin.
    private leaveSkin(p: number[], clearance: number) {
        const x = p[0];
        const y = p[1] - SCALP_Y;
        const z = p[2] - SCALP_Z;
        const distance = Math.sqrt(x * x + y * y + z * z);
        if (distance > 0.2 || distance < 1.0e-6 || y < -0.135) {
            return;
        }
        const u = SCALP_WIDTH * (0.5 + Math.atan2(x, z) / (2.0 * Math.PI)) - 0.5 + SCALP_WIDTH;
        const v = SCALP_HEIGHT * (0.5 + Math.atan2(y, Math.sqrt(x * x + z * z)) / Math.PI) - 0.5;
        const column: int = <int>u;
        const row: int = v < 0.0 ? 0 : v >= SCALP_HEIGHT - 1 ? SCALP_HEIGHT - 2 : <int>v;
        const s = u - column;
        const t = v < 0.0 ? 0.0 : v >= SCALP_HEIGHT - 1 ? 1.0 : v - row;
        const left = column % SCALP_WIDTH;
        const right = (column + 1) % SCALP_WIDTH;
        const skin = (1.0 - t) * (this.skin[row * SCALP_WIDTH + left] * (1.0 - s) + this.skin[row * SCALP_WIDTH + right] * s)
            + t * (this.skin[(row + 1) * SCALP_WIDTH + left] * (1.0 - s) + this.skin[(row + 1) * SCALP_WIDTH + right] * s);
        if (skin > 0.0 && distance < skin + clearance) {
            const scale = (skin + clearance) / distance;
            p[0] = x * scale;
            p[1] = y * scale + SCALP_Y;
            p[2] = z * scale + SCALP_Z;
        }
    }

    private addCard(points: f32[], colors: f32[], first: int, last: int, gain: number, random: HairRandom) {
        const middle = (first + last) / 2;
        const group = random.next();
        // The card's directions at every station: across it and out of it.
        const across: number[] = [];
        const out: number[] = [];
        const widths: number[] = [];
        for (let j = 0; j < STATIONS; j++) {
            const a = first * STRIDE + j * 3;
            const b = last * STRIDE + j * 3;
            const m = middle * STRIDE;
            const above = m + 3 * (j > 0 ? j - 1 : 0);
            const below = m + 3 * (j < SPANS ? j + 1 : SPANS);
            const wide: number[] = [];
            const along: number[] = [];
            for (let d = 0; d < 3; d++) {
                wide.push(points[b + d] - points[a + d]);
                along.push(points[below + d] - points[above + d]);
            }
            widths.push(Math.sqrt(wide[0] * wide[0] + wide[1] * wide[1] + wide[2] * wide[2]));
            const side = unit(wide);
            const n = unit([side[1] * along[2] - side[2] * along[1], side[2] * along[0] - side[0] * along[2],
                side[0] * along[1] - side[1] * along[0]]);
            const at = m + 3 * j;
            const outwards = n[0] * points[at] + n[1] * (points[at + 1] - SCALP_Y) + n[2] * (points[at + 2] - SCALP_Z);
            const sign = j == 0 ? (outwards < 0.0 ? -1.0 : 1.0)
                : (n[0] * out[j * 3 - 3] + n[1] * out[j * 3 - 2] + n[2] * out[j * 3 - 1] < 0.0 ? -1.0 : 1.0);
            for (let d = 0; d < 3; d++) {
                across.push(side[d]);
                out.push(sign * n[d]);
            }
        }

        const spacing = 1.0 / (last - first + 1);
        for (let i = first; i <= last; i++) {
            const shade = 0.72 + 0.56 * random.next();
            const place = (i - first + 0.5) * spacing - 0.5;
            const shift = (random.next() - 0.5) * 2.0 * spacing;
            const bunch = Math.round(place * BUNCHES) / BUNCHES - place;
            const depth = random.next() + random.next() - 1.0;
            const phase = 6.28 * random.next();
            const turns = 3.0 + 4.0 * random.next();
            const stray = random.next() < STRAY_SHARE ? STRAY_REACH * (0.35 + 0.65 * random.next()) : 0.0;
            const wild = stray > 0.0 ? 3.0 : 1.0;
            const own = random.next();
            let arc = 0.0;
            for (let j = 0; j < STATIONS; j++) {
                const t = <number>j / SPANS;
                const k = i * STRIDE + j * 3;
                const thick = THICKNESS * widths[j] < THICKEST ? THICKNESS * widths[j] : THICKEST;
                const free = smooth(0.0, 0.22, t);
                // From where the strand is on its card.
                const tip = POINTED * smooth(0.45, 1.0, t);
                const a = widths[j] * ((place * SPREAD + shift + BUNCHED * smooth(0.1, 0.6, t) * bunch + WANDER * free * Math.sin(phase + turns * t)) * (1.0 - tip) - place);
                const b = free * (1.0 - tip) * (thick * (0.8 * depth + 0.2 * Math.cos(1.7 * phase + turns * t))) + stray * Math.sin(3.14159 * smooth(0.0, 1.0, t));
                const f = FRIZZ * wild * free * (0.25 + t);
                const p: number[] = [];
                for (let d = 0; d < 3; d++) {
                    p.push(points[k + d] + a * across[j * 3 + d] + b * out[j * 3 + d]);
                }
                p[0] = p[0] + f * Math.sin(phase + 13.0 * t);
                p[2] = p[2] + f * Math.cos(phase + 10.0 * t);
                if (j > 0) {
                    this.leaveSkin(p, ROOT_CLEARANCE + (CLEARANCE - ROOT_CLEARANCE) * smooth(0.0, 4.0, j) * (0.4 + 0.6 * own));
                    const at = this.paths.length - 4;
                    const x = p[0] - this.paths[at];
                    const y = p[1] - this.paths[at + 1];
                    const z = p[2] - this.paths[at + 2];
                    arc += Math.sqrt(x * x + y * y + z * z);
                }
                for (let d = 0; d < 3; d++) {
                    this.paths.push(p[d]);
                    this.colors.push(colors[k + d] * gain);
                }
                this.paths.push(arc);
                this.colors.push(1.0);
            }
            this.strands.push(shade);
            this.strands.push(arc);
            this.strands.push(group);
            this.strands.push(own);
        }
    }

    private addMiddle(first: int, last: int) {
        const card = this.middles.length / STRIDE;
        for (let i = first; i <= last; i++) {
            this.cards.push(<u32>card);
        }
        for (let j = 0; j < STATIONS; j++) {
            for (let d = 0; d < 3; d++) {
                let sum = 0.0;
                for (let i = first; i <= last; i++) {
                    sum += this.paths[(i * STATIONS + j) * 4 + d];
                }
                this.middles.push(sum / (last - first + 1));
            }
        }
    }

    // The strands' projected area in every cell over the cell's, and the light that gets there from above.
    private bakeVolume() {
        const low: number[] = [1.0e30, 1.0e30, 1.0e30];
        const high: number[] = [-1.0e30, -1.0e30, -1.0e30];
        const stations = this.count * STATIONS;
        for (let i = 0; i < stations; i++) {
            for (let d = 0; d < 3; d++) {
                const v: number = this.paths[i * 4 + d];
                if (v < low[d]) {
                    low[d] = v;
                }
                if (v > high[d]) {
                    high[d] = v;
                }
            }
        }
        let widest = 0.0;
        for (let d = 0; d < 3; d++) {
            widest = high[d] - low[d] > widest ? high[d] - low[d] : widest;
        }
        const cell = widest / 96.0 > 0.005 ? widest / 96.0 : 0.005;
        const scale = 1.0 / cell;
        for (let d = 0; d < 3; d++) {
            const cells: int = <int>Math.ceil((high[d] - low[d]) * scale) + 8;
            this.volumeSize[d] = cells < 32 ? 32 : cells;
            this.volumeOrigin[d] = low[d] - 3.0 * cell;
        }
        this.volumeScale = scale;
        const w = this.volumeSize[0];
        const h = this.volumeSize[1];
        const l = this.volumeSize[2];
        const plane = w * h;
        const ox = this.volumeOrigin[0];
        const oy = this.volumeOrigin[1];
        const oz = this.volumeOrigin[2];
        const grid = floatZeros(plane * l);
        for (let strand = 0; strand < this.count; strand++) {
            for (let j = 1; j < STATIONS; j++) {
                const k = (strand * STATIONS + j) * 4;
                const x = (this.paths[k - 4] - ox) * scale;
                const y = (this.paths[k - 3] - oy) * scale;
                const z = (this.paths[k - 2] - oz) * scale;
                const dx = (this.paths[k] - this.paths[k - 4]) * scale;
                const dy = (this.paths[k + 1] - this.paths[k - 3]) * scale;
                const dz = (this.paths[k + 2] - this.paths[k - 2]) * scale;
                const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
                const steps: int = <int>Math.ceil(length);
                if (steps == 0) {
                    continue;
                }
                const past = ((j - 0.5) / SPANS - 0.69) / 0.31;
                const tip = past > 0.0 ? past : 0.0;
                const amount = length * EXTINCTION_WIDTH * this.share * scale * (1.0 - 0.95 * tip * tip * (3.0 - 2.0 * tip)) / steps;
                for (let s = 0; s < steps; s++) {
                    const t = (s + 0.5) / steps;
                    const a = x + t * dx;
                    const b = y + t * dy;
                    const c = z + t * dz;
                    const ia: int = <int>a;
                    const ib: int = <int>b;
                    const ic: int = <int>c;
                    for (let corner = 0; corner < 8; corner++) {
                        const right = corner & 1;
                        const up = (corner >> 1) & 1;
                        const far = corner >> 2;
                        const at = ia + right + w * (ib + up) + plane * (ic + far);
                        grid[at] = grid[at] + amount * (right == 1 ? a - ia : 1.0 - (a - ia)) * (up == 1 ? b - ib : 1.0 - (b - ib))
                            * (far == 1 ? c - ic : 1.0 - (c - ic));
                    }
                }
            }
        }

        // Out of the head and up: how far each sample is, in cells, and how much hair it stands for.
        const reach = [0.32, 1.12, 2.35, 3.9, 6.0];
        const weight = [0.56, 1.0, 1.38, 1.84, 2.25];
        for (let z = 0; z < l; z++) {
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const i = x + w * y + plane * z;
                    this.volume.push(byte(128.0 * grid[i] + 0.5));
                    if (x == 0 || y == 0 || z == 0 || x + 1 == w || y + 1 == h || z + 1 == l
                        || (grid[i] == 0.0 && grid[i - 1] == 0.0 && grid[i + 1] == 0.0 && grid[i - w] == 0.0 && grid[i + w] == 0.0
                            && grid[i - plane] == 0.0 && grid[i + plane] == 0.0)) {
                        this.volume.push(0);
                        this.volume.push(128);
                        this.volume.push(128);
                        continue;
                    }
                    const px = ox + x * cell;
                    const pz = oz + z * cell - SCALP_Z;
                    const above = oy + y * cell - SCALP_Y;
                    const py = above > 0.0 ? above : 0.0;
                    const up = unit([px, py + 0.55 * Math.sqrt(px * px + py * py + pz * pz) + 1.0e-7, pz]);
                    let depth = 0.0;
                    for (let s = 0; s < 5; s++) {
                        const a = x + reach[s] * up[0];
                        const b = y + reach[s] * up[1];
                        const c = z + reach[s] * up[2];
                        if (a <= 0.0 || b <= 0.0 || c <= 0.0 || a >= w - 1 || b >= h - 1 || c >= l - 1) {
                            continue;
                        }
                        const ia: int = <int>a;
                        const ib: int = <int>b;
                        const ic: int = <int>c;
                        const at = ia + w * ib + plane * ic;
                        const u = a - ia;
                        const v = b - ib;
                        const f = c - ic;
                        const near = (1.0 - v) * (grid[at] * (1.0 - u) + grid[at + 1] * u)
                            + v * (grid[at + w] * (1.0 - u) + grid[at + w + 1] * u);
                        const far = (1.0 - v) * (grid[at + plane] * (1.0 - u) + grid[at + plane + 1] * u)
                            + v * (grid[at + plane + w] * (1.0 - u) + grid[at + plane + w + 1] * u);
                        depth += weight[s] * (near * (1.0 - f) + far * f);
                    }
                    this.volume.push(byte(255.0 * depth / (1.0 + depth) + 0.5));
                    this.volume.push(byte(128.5 + 330.0 * (grid[i - 1] - grid[i + 1])));
                    this.volume.push(byte(128.5 + 330.0 * (grid[i - plane] - grid[i + plane])));
                }
            }
        }
    }

    // Puts the spans in order along the direction towards the viewer, in the hair's space. False if the last order
    // still does.
    sort(x: number, y: number, z: number): boolean {
        if (x * this.sortedAxis[0] + y * this.sortedAxis[1] + z * this.sortedAxis[2] > 0.99998) {
            return false;
        }
        this.sortedAxis[0] = x;
        this.sortedAxis[1] = y;
        this.sortedAxis[2] = z;
        for (let i = 0; i < DEPTH_BINS; i++) {
            this.starts[i] = 0;
        }
        const origin = y * SCALP_Y + z * SCALP_Z;
        const middle: int = DEPTH_BINS / 2;
        let span = 0;
        for (let strand = 0; strand < this.count; strand++) {
            let before = 0.0;
            for (let j = 0; j < STATIONS; j++) {
                const at = (strand * STATIONS + j) * 4;
                const depth = x * this.paths[at] + y * this.paths[at + 1] + z * this.paths[at + 2] - origin;
                if (j > 0) {
                    let bin: int = middle + <int>(0.5 * (before + depth) * BINS_PER_METRE);
                    bin = bin < 0 ? 0 : bin >= DEPTH_BINS ? DEPTH_BINS - 1 : bin;
                    this.keys[span] = bin;
                    this.starts[bin] = this.starts[bin] + 1;
                    span++;
                }
                before = depth;
            }
        }
        let start = 0;
        for (let i = 0; i < DEPTH_BINS; i++) {
            const size = this.starts[i];
            this.starts[i] = start;
            start += size;
        }
        span = 0;
        for (let strand = 0; strand < this.count; strand++) {
            for (let j = 0; j < SPANS; j++) {
                const bin = this.keys[span];
                this.order[this.starts[bin]] = <u32>(strand * STATIONS + j);
                this.starts[bin] = this.starts[bin] + 1;
                span++;
            }
        }
        return true;
    }
}
