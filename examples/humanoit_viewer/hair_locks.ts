// The solid locks the anime look's hair is drawn with, made from the strands of the exports' hair cards. Ported from
// Humanoit (github.com/azakhary/humanoit, src/hair-studio/anime-locks.js, anime-motion.js, scalp-field.js,
// locks/frames.js, locks/optics.js and locks/optics-sheen.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under the MIT License:
// drawn_head.ts has its text. The locks' colors come from the cards'. They don't move by themselves,
// and clothes don't push them.
//
// Imported with `import { HairLocks } from "./hair_locks";` and listed in humanoit_viewer's sources.

import { Lock, STATIONS, STRIDE, clusterStrands } from "./hair_clusters";
import { clamp, floatZeros, lerp, smooth } from "./drawn_surface";

// Floats of a vertex: position, normal, the middle of the lock, color, and where in the lock it is (across, along),
// the lock's seed and how much light reaches it; how far from the scalp it is, in metres, and how low the lock grows.
export const HAIR_VERTEX_FLOATS = 18;

// The strands the locks are made from, at most, and how many the editor has: they decide how much light gets through.
export const HAIR_STRANDS: int = 4096;
const EDITOR_STRANDS = 12000.0;

// The scalp's middle in Humanoit's space, in metres.
const SCALP_Y = 1.61;
const SCALP_Z = 0.01;

// The skin's distance from there, by longitude and latitude (GltfCharacter.copyScalp).
export const SCALP_WIDTH: int = 160;
export const SCALP_HEIGHT: int = 96;
// The cards' vertices are this much brighter than the dye, to make up for their texture.
export const CARD_GAIN = 1.18;

// Below this latitude there's the neck, no skull.
const NECK_LATITUDE = -0.91;

const LAST: int = STATIONS - 1;
// A lock is a tube, with a ring of vertices at the strand's points and between them.
const ROWS: int = 2 * LAST + 1;
const SIDES: int = 14;

// The hair that lies on a point within this far out shades it; how wide a strand is for that; metres.
const REACH = 0.055;
const EXTINCTION_WIDTH = 0.000055;

function smaller(a: number, b: number): number {
    return a < b ? a : b;
}

function larger(a: number, b: number): number {
    return a > b ? a : b;
}

function luma(red: number, green: number, blue: number): number {
    return 0.213 * red + 0.715 * green + 0.072 * blue;
}

function sortNumbers(values: number[]) {
    let gap: int = values.length >> 1;
    while (gap > 0) {
        for (let i = gap; i < values.length; i++) {
            const value = values[i];
            let at: int = i;
            while (at >= gap && values[at - gap] > value) {
                values[at] = values[at - gap];
                at -= gap;
            }
            values[at] = value;
        }
        gap = gap >> 1;
    }
}

// Whether the strands' roots are about as far from the scalp's middle as a head's are: that they're in Humanoit's space.
export function growsFromScalp(points: f32[], strands: int): boolean {
    let sum = 0.0;
    for (let i = 0; i < strands; i++) {
        const x: number = points[i * STRIDE];
        const y = points[i * STRIDE + 1] - SCALP_Y;
        const z = points[i * STRIDE + 2] - SCALP_Z;
        sum += Math.sqrt(x * x + y * y + z * z);
    }
    return sum > 0.05 * strands && sum < 0.16 * strands;
}

// What a lock has besides its strands.
@final
class LockStyle {
    seed = 0.0;
    // Whether it's a second, narrower one over a wide lock.
    accent = false;
    length = 0.0;
    curls = false;
}

@final
export class HairLocks {
    vertices: f32[] = [];
    indices: int[] = [];
    lockCount: int = 0;

    // The strands; those in the middle of a lock become its middle line.
    private points: f32[];
    private colors: f32[];
    private strands: int;

    // The locks', STATIONS of each: the middle line and its frame (3 floats a station), how wide and deep the most
    // of it is (2), how far along it that is, and how much light reaches it.
    centers: f32[] = [];
    private tangents: f32[] = [];
    private normals: f32[] = [];
    private binormals: f32[] = [];
    private radii: f32[] = [];
    private cores: f32[] = [];
    private arcs: f32[] = [];
    private light: number[] = [];
    // How far the normals are turned about the line, against no more than it turns.
    private twists: f32[] = [];
    private scalp: f32[];

    // The strands as GltfCharacter.copyHair gives them, and the scalp as its copyScalp does.
    constructor(points: f32[], colors: f32[], cards: int[], scalp: f32[]) {
        this.scalp = floatZeros(scalp.length);
        for (let i = 0; i < scalp.length; i++) {
            this.scalp[i] = scalp[i];
        }
        this.raiseScalp(points, cards.length);
        this.strands = cards.length;
        this.points = floatZeros(points.length);
        this.colors = floatZeros(colors.length);
        for (let i = 0; i < points.length; i++) {
            this.points[i] = points[i];
            this.colors[i] = colors[i] / CARD_GAIN;
        }

        const count = this.strands;
        const target = clamp(Math.floor(Math.sqrt(count) * 1.68 + 0.5), 12.0, 112.0);
        const found = clusterStrands(this.points, cards, <int>target);
        const locks: Lock[] = [];
        const styles: LockStyle[] = [];
        const least = Math.floor(count * 0.0014);
        for (const lock of found) {
            if (lock.members.length >= least) {
                locks.push(this.copyLock(lock));
                styles.push(new LockStyle());
            }
        }
        for (const lock of locks) {
            this.fairMiddle(lock);
        }
        this.buildFrames(locks, styles);

        const plain = locks.length;
        for (let i = 0; i < plain; i++) {
            styles[i].seed = ((i + 1) * 0.61803399) % 1.0;
            const span: number = this.cores[2 * (i * STATIONS + LAST - 5)];
            if (locks[i].members.length < 28 || span < 0.016 || span < 0.135 * styles[i].length) {
                continue;
            }
            const style = new LockStyle();
            style.accent = true;
            style.seed = styles[i].seed;
            locks.push(this.copyLock(locks[i]));
            styles.push(style);
        }
        if (locks.length > plain) {
            this.buildFrames(locks, styles);
        }
        this.bakeLight(locks);
        for (let i = 0; i < locks.length; i++) {
            this.sweepTip(locks[i], styles[i], i);
            this.addLock(locks[i], styles[i], i, target);
        }
        this.lockCount = locks.length;
    }

    // The exports' heads may be smaller than the one the hair was made on: raises the scalp to the roots around.
    private raiseScalp(points: f32[], count: int) {
        const roots: number[] = [];
        const step: int = count > 1024 ? count / 1024 : 1;
        for (let i = 0; i < count; i += step) {
            const x: number = points[i * STRIDE];
            const y = points[i * STRIDE + 1] - SCALP_Y;
            const z = points[i * STRIDE + 2] - SCALP_Z;
            const radius = larger(1.0e-6, Math.sqrt(x * x + y * y + z * z));
            roots.push(x / radius);
            roots.push(y / radius);
            roots.push(z / radius);
            roots.push(radius);
        }
        const nearest = Math.cos(0.35);
        for (let j = SCALP_HEIGHT >> 1; j < SCALP_HEIGHT; j++) {
            const latitude = ((j + 0.5) / SCALP_HEIGHT - 0.5) * Math.PI;
            for (let i = 0; i < SCALP_WIDTH; i++) {
                const longitude = ((i + 0.5) / SCALP_WIDTH - 0.5) * 2.0 * Math.PI;
                const x = Math.cos(latitude) * Math.sin(longitude);
                const y = Math.sin(latitude);
                const z = Math.cos(latitude) * Math.cos(longitude);
                let sum = 0.0;
                let weights = 0.0;
                for (let k = 0; k < roots.length; k += 4) {
                    const near = x * roots[k] + y * roots[k + 1] + z * roots[k + 2] - nearest;
                    if (near > 0.0) {
                        sum += near * near * roots[k + 3];
                        weights += near * near;
                    }
                }
                if (weights > 0.0) {
                    const at = j * SCALP_WIDTH + i;
                    this.scalp[at] = larger(this.scalp[at], sum / weights);
                }
            }
        }
    }

    private copyLock(lock: Lock): Lock {
        const copy = new Lock();
        copy.rep = lock.rep;
        for (const i of lock.members) {
            copy.members.push(i);
        }
        return copy;
    }

    // Replaces a lock's middle strand by a smooth line through the middle of them all.
    private fairMiddle(lock: Lock) {
        const line: number[] = [];
        for (let j = 0; j < STATIONS; j++) {
            const k = lock.rep * STRIDE + 3 * j;
            const sum: number[] = [0.0, 0.0, 0.0];
            let weights = 0.0;
            for (const m of lock.members) {
                const b = m * STRIDE + 3 * j;
                const dx: number = this.points[b] - this.points[k];
                const dy: number = this.points[b + 1] - this.points[k + 1];
                const dz: number = this.points[b + 2] - this.points[k + 2];
                const weight = 1.0 / (1.0 + 1100.0 * (dx * dx + dy * dy + dz * dz));
                for (let d = 0; d < 3; d++) {
                    sum[d] = sum[d] + weight * this.points[b + d];
                }
                weights += weight;
            }
            for (let d = 0; d < 3; d++) {
                line.push(sum[d] / weights);
            }
        }
        for (let k = 0; k < STRIDE; k++) {
            const ends = k < 3 || k >= STRIDE - 3;
            this.points[lock.rep * STRIDE + k] = ends ? line[k] : 0.25 * (line[k - 3] + line[k + 3]) + 0.5 * line[k];
        }
    }

    private buildFrames(locks: Lock[], styles: LockStyle[]) {
        const count = locks.length;
        this.centers = floatZeros(count * STRIDE);
        this.tangents = floatZeros(count * STRIDE);
        this.normals = floatZeros(count * STRIDE);
        this.binormals = floatZeros(count * STRIDE);
        this.radii = floatZeros(count * STATIONS * 2);
        this.cores = floatZeros(count * STATIONS * 2);
        this.arcs = floatZeros(count * STATIONS);
        this.twists = floatZeros(count * STATIONS);
        for (let i = 0; i < count; i++) {
            for (let k = 0; k < STRIDE; k++) {
                this.centers[i * STRIDE + k] = this.points[locks[i].rep * STRIDE + k];
            }
            this.trace(i, false);
            this.measure(i, styles[i]);
            this.orient(i, locks[i]);
            this.envelope(i, locks[i]);
        }
    }

    // A frame along a lock's middle line that turns no more than the line does; again: once the line has moved, from the
    // frame at its root on, with the twists it had.
    private trace(lock: int, again: boolean) {
        const p = this.centers;
        const start = lock * STRIDE;
        let ax = 0.0;
        let ay = 0.0;
        let az = 0.0;
        let px = 0.0;
        let py = 0.0;
        let pz = 0.0;
        let nx = 0.0;
        let ny = 0.0;
        let nz = 0.0;
        for (let i = start; i < start + STRIDE; i += 3) {
            let dx = 0.0;
            let dy = 0.0;
            let dz = 0.0;
            let k: int = i + 3;
            while (k < start + STRIDE) {
                dx = p[k] - p[i];
                dy = p[k + 1] - p[i + 1];
                dz = p[k + 2] - p[i + 2];
                const chord = Math.sqrt(dx * dx + dy * dy + dz * dz);
                if (chord > 0.0) {
                    dx /= chord;
                    dy /= chord;
                    dz /= chord;
                    break;
                }
                k += 3;
            }
            let tx = ax + dx;
            let ty = ay + dy;
            let tz = az + dz;
            const length = Math.sqrt(tx * tx + ty * ty + tz * tz);
            if (length > 1.0e-5) {
                tx /= length;
                ty /= length;
                tz /= length;
            } else if (dx != 0.0 || dy != 0.0 || dz != 0.0) {
                tx = dx;
                ty = dy;
                tz = dz;
            } else {
                tx = 0.0;
                ty = -1.0;
                tz = 0.0;
            }
            if (k == i + 3) {
                ax = dx;
                ay = dy;
                az = dz;
            }
            if (i == start && again) {
                px = this.tangents[i];
                py = this.tangents[i + 1];
                pz = this.tangents[i + 2];
                nx = this.normals[i];
                ny = this.normals[i + 1];
                nz = this.normals[i + 2];
            } else if (i == start) {
                const x: number = p[i];
                const y = larger(0.0, p[i + 1] - SCALP_Y);
                const z = p[i + 2] - SCALP_Z;
                nx = y * tz - z * ty;
                ny = z * tx - x * tz;
                nz = x * ty - y * tx;
                if (nx * nx + ny * ny + nz * nz < 1.0e-12) {
                    if (Math.abs(tz) < 0.9) {
                        nx = -ty;
                        ny = tx;
                        nz = 0.0;
                    } else {
                        nx = tz;
                        ny = 0.0;
                        nz = -tx;
                    }
                }
            }
            const d = 1.0 + px * tx + py * ty + pz * tz;
            if (d > 1.0e-6) {
                const a = -(nx * tx + ny * ty + nz * tz) / d;
                nx += a * (px + tx);
                ny += a * (py + ty);
                nz += a * (pz + tz);
            }
            const projection = nx * tx + ny * ty + nz * tz;
            nx -= projection * tx;
            ny -= projection * ty;
            nz -= projection * tz;
            const unit = Math.sqrt(nx * nx + ny * ny + nz * nz);
            nx /= unit;
            ny /= unit;
            nz /= unit;
            px = tx;
            py = ty;
            pz = tz;
            this.tangents[i] = tx;
            this.tangents[i + 1] = ty;
            this.tangents[i + 2] = tz;
            const bx = ty * nz - tz * ny;
            const by = tz * nx - tx * nz;
            const bz = tx * ny - ty * nx;
            const twist: number = again ? this.twists[lock * STATIONS + (i - start) / 3] : 0.0;
            const c = Math.cos(twist);
            const s = Math.sin(twist);
            this.normals[i] = c * nx + s * bx;
            this.normals[i + 1] = c * ny + s * by;
            this.normals[i + 2] = c * nz + s * bz;
            this.binormals[i] = c * bx - s * nx;
            this.binormals[i + 1] = c * by - s * ny;
            this.binormals[i + 2] = c * bz - s * nz;
        }
    }

    private dotAt(a: f32[], b: f32[], at: int): number {
        return a[at] * b[at] + a[at + 1] * b[at + 1] + a[at + 2] * b[at + 2];
    }

    // How long a lock is, and whether it curls.
    private measure(lock: int, style: LockStyle) {
        const p = this.centers;
        const base = lock * STRIDE;
        let length = 0.0;
        for (let j = 1; j < STATIONS; j++) {
            const k = base + 3 * j;
            const x: number = p[k] - p[k - 3];
            const y: number = p[k + 1] - p[k - 2];
            const z: number = p[k + 2] - p[k - 1];
            length += Math.sqrt(x * x + y * y + z * z);
            this.arcs[lock * STATIONS + j] = length;
        }
        style.length = length;
        style.curls = false;
        if (length < 0.07) {
            return;
        }
        const first = base + 3 * 8;
        const last = base + 3 * LAST;
        const axis: number[] = [];
        let square = 0.0;
        for (let d = 0; d < 3; d++) {
            axis.push(p[last + d] - p[first + d]);
            square += axis[d] * axis[d];
        }
        const extent = Math.sqrt(square) > 0.0 ? Math.sqrt(square) : 1.0;
        const before: number[] = [0.0, 0.0, 0.0];
        let turn = 0.0;
        let spin = 0.0;
        for (let k = first; k <= last; k += 3) {
            const t: number[] = [];
            const next = k + 3 < last ? k + 3 : last;
            let sum = 0.0;
            for (let d = 0; d < 3; d++) {
                t.push(2.0 * this.tangents[k + d] + this.tangents[k - 3 + d] + this.tangents[next + d]);
                sum += t[d] * t[d];
            }
            for (let d = 0; d < 3; d++) {
                t[d] = t[d] / Math.sqrt(sum);
            }
            if (k > first) {
                const x = before[1] * t[2] - before[2] * t[1];
                const y = before[2] * t[0] - before[0] * t[2];
                const z = before[0] * t[1] - before[1] * t[0];
                turn += Math.atan2(Math.sqrt(x * x + y * y + z * z), before[0] * t[0] + before[1] * t[1] + before[2] * t[2]);
                spin += (x * axis[0] + y * axis[1] + z * axis[2]) / extent;
            }
            for (let d = 0; d < 3; d++) {
                before[d] = t[d];
            }
        }
        style.curls = turn > 3.8 && Math.abs(spin) > 1.6;
    }

    // Outwards from the head, which goes on as a cylinder below the ears.
    private outwards(at: int): number[] {
        const x: number = this.centers[at];
        const y = larger(0.0, this.centers[at + 1] - SCALP_Y);
        const z = this.centers[at + 2] - SCALP_Z;
        const length = Math.sqrt(x * x + y * y + z * z);
        const unit = length > 0.0 ? length : 1.0;
        return [x / unit, y / unit, z / unit];
    }

    // Turns the frames for the normals to go along the way the strands are spread out most.
    private orient(lock: int, strands: Lock) {
        const scores: number[] = [];
        for (let j = 0; j < STATIONS; j++) {
            const i = lock * STRIDE + 3 * j;
            let xx = 0.0;
            let xy = 0.0;
            let yy = 0.0;
            for (const member of strands.members) {
                const at = member * STRIDE + 3 * j;
                let x = 0.0;
                let y = 0.0;
                for (let d = 0; d < 3; d++) {
                    const way: number = this.points[at + d] - this.centers[i + d];
                    x += way * this.normals[i + d];
                    y += way * this.binormals[i + d];
                }
                xx += x * x;
                xy += x * y;
                yy += y * y;
            }
            const out = this.outwards(i);
            const x = this.binormals[i] * out[0] + this.binormals[i + 1] * out[1] + this.binormals[i + 2] * out[2];
            const y = -(this.normals[i] * out[0] + this.normals[i + 1] * out[1] + this.normals[i + 2] * out[2]);
            const scale = 1.0 / (xx + yy + strands.members.length * 1.0e-6);
            scores.push((xx - yy) * scale + 0.32 * (x * x - y * y));
            scores.push(2.0 * (xy * scale + 0.32 * x * y));
        }
        const roll: number[] = [];
        let theta = 0.0;
        for (let j = 0; j < STATIONS; j++) {
            const before = j > 0 ? 2 * j - 2 : 0;
            const after = j < LAST ? 2 * j + 2 : 2 * LAST;
            const x = scores[before] + 2.0 * scores[2 * j] + scores[after];
            const y = scores[before + 1] + 2.0 * scores[2 * j + 1] + scores[after + 1];
            if (x * x + y * y > 1.0e-6) {
                const desired = Math.atan2(y, x) * 0.5;
                const delta = desired + Math.floor((theta - desired) / Math.PI + 0.5) * Math.PI - theta;
                theta += j == 0 ? delta : clamp(delta, -0.32, 0.32);
            }
            roll.push(theta);
        }
        // The same side of all of it outwards.
        let facing = 0.0;
        for (let j = 0; j < STATIONS; j++) {
            const i = lock * STRIDE + 3 * j;
            const out = this.outwards(i);
            for (let d = 0; d < 3; d++) {
                facing += (this.binormals[i + d] * Math.cos(roll[j]) - this.normals[i + d] * Math.sin(roll[j])) * out[d];
            }
        }
        for (let j = 0; j < STATIONS; j++) {
            const angle = roll[j] + (facing < 0.0 ? Math.PI : 0.0);
            this.twists[lock * STATIONS + j] = roll[j] - roll[0];
            const c = Math.cos(angle);
            const s = Math.sin(angle);
            for (let d = 0; d < 3; d++) {
                const k = lock * STRIDE + 3 * j + d;
                const x: number = this.normals[k];
                const y: number = this.binormals[k];
                this.normals[k] = c * x + s * y;
                this.binormals[k] = c * y - s * x;
            }
        }
    }

    private envelope(lock: int, strands: Lock) {
        const last = strands.members.length - 1;
        const core: int = <int>Math.ceil(0.95 * strands.members.length) - 1;
        for (let j = 0; j < STATIONS; j++) {
            const i = lock * STRIDE + 3 * j;
            const width: number[] = [];
            const depth: number[] = [];
            for (const member of strands.members) {
                const at = member * STRIDE + 3 * j;
                let x = 0.0;
                let y = 0.0;
                for (let d = 0; d < 3; d++) {
                    const way: number = this.points[at + d] - this.centers[i + d];
                    x += way * this.normals[i + d];
                    y += way * this.binormals[i + d];
                }
                width.push(Math.abs(x));
                depth.push(Math.abs(y));
            }
            sortNumbers(width);
            sortNumbers(depth);
            const s = 2 * (lock * STATIONS + j);
            this.radii[s] = width[last] + 0.00005;
            this.radii[s + 1] = depth[last] + 0.00005;
            this.cores[s] = width[core] + 0.00005;
            this.cores[s + 1] = depth[core] + 0.00005;
        }
    }

    // How much light gets to the locks through the hair around: from the density of all strands, on average to the
    // four sides, spread over the hair near by.
    private bakeLight(locks: Lock[]) {
        const low: number[] = [1.0e30, 1.0e30, 1.0e30];
        const high: number[] = [-1.0e30, -1.0e30, -1.0e30];
        for (let i = 0; i < this.points.length; i++) {
            const d = i % 3;
            low[d] = smaller(low[d], this.points[i]);
            high[d] = larger(high[d], this.points[i]);
        }
        const widest = larger(high[0] - low[0], larger(high[1] - low[1], high[2] - low[2]));
        const cell = larger(0.005, widest / 96.0);
        const scale = 1.0 / cell;
        const w: int = <int>Math.ceil((high[0] - low[0]) * scale) + 4;
        const h: int = <int>Math.ceil((high[1] - low[1]) * scale) + 4;
        const l: int = <int>Math.ceil((high[2] - low[2]) * scale) + 4;
        const plane = w * h;
        const grid = floatZeros(plane * l);
        const strandWidth = EXTINCTION_WIDTH * EDITOR_STRANDS / this.strands;
        for (let strand = 0; strand < this.strands; strand++) {
            for (let j = 1; j < STATIONS; j++) {
                const k = strand * STRIDE + 3 * j;
                const x = (this.points[k - 3] - low[0]) * scale + 1.0;
                const y = (this.points[k - 2] - low[1]) * scale + 1.0;
                const z = (this.points[k - 1] - low[2]) * scale + 1.0;
                const dx = (this.points[k] - this.points[k - 3]) * scale;
                const dy = (this.points[k + 1] - this.points[k - 2]) * scale;
                const dz = (this.points[k + 2] - this.points[k - 1]) * scale;
                const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
                const steps: int = <int>Math.ceil(length);
                if (steps == 0) {
                    continue;
                }
                const tip = larger(0.0, ((j - 0.5) / LAST - 0.69) / 0.31);
                const amount = length * strandWidth * scale * (1.0 - 0.95 * tip * tip * (3.0 - 2.0 * tip)) / steps;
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

        const stations = locks.length * STATIONS;
        const visible: number[] = [];
        for (let s = 0; s < stations; s++) {
            visible.push(0.0);
        }
        for (let lock = 0; lock < locks.length; lock++) {
            for (let side = 0; side < 4; side++) {
                const row: number[] = [];
                for (let j = 0; j < STATIONS; j++) {
                    const s = lock * STATIONS + j;
                    const k = 3 * s;
                    const sign = side % 2 == 0 ? 1.0 : -1.0;
                    const way: number[] = [];
                    const at: number[] = [];
                    for (let d = 0; d < 3; d++) {
                        way.push(sign * (side < 2 ? this.normals[k + d] : this.binormals[k + d]));
                        at.push((this.centers[k + d] - low[d]) * scale + 1.0);
                    }
                    const start = 0.5 + 0.65 * this.radii[2 * s + (side >> 1)] * scale;
                    const end = start + REACH * scale;
                    let depth = 0.0;
                    for (let t = start; t < end; t += 1.0) {
                        const a = at[0] + t * way[0];
                        const b = at[1] + t * way[1];
                        const c = at[2] + t * way[2];
                        if (a < 0.0 || b < 0.0 || c < 0.0 || a >= w - 1 || b >= h - 1 || c >= l - 1) {
                            break;
                        }
                        const ia: int = <int>a;
                        const ib: int = <int>b;
                        const ic: int = <int>c;
                        const from = ia + w * ib + plane * ic;
                        const u = a - ia;
                        const v = b - ib;
                        const f = c - ic;
                        const near = (1.0 - v) * (grid[from] * (1.0 - u) + grid[from + 1] * u)
                            + v * (grid[from + w] * (1.0 - u) + grid[from + w + 1] * u);
                        const far = (1.0 - v) * (grid[from + plane] * (1.0 - u) + grid[from + plane + 1] * u)
                            + v * (grid[from + plane + w] * (1.0 - u) + grid[from + plane + w + 1] * u);
                        depth += (near * (1.0 - f) + far * f) * (1.0 - (t - start) / (end - start));
                    }
                    row.push(depth > 6.0 ? 0.0 : Math.exp(-depth));
                }
                for (let j = 0; j < STATIONS; j++) {
                    const s = lock * STATIONS + j;
                    visible[s] = visible[s] + 0.25 * (row[j > 0 ? j - 1 : 0] + 2.0 * row[j] + row[j < LAST ? j + 1 : LAST]) * 0.25;
                }
            }
        }
        this.spreadLight(locks, visible);
    }

    private spreadLight(locks: Lock[], visible: number[]) {
        const low: number[] = [1.0e30, 1.0e30, 1.0e30];
        const high: number[] = [-1.0e30, -1.0e30, -1.0e30];
        for (let i = 0; i < this.centers.length; i++) {
            const d = i % 3;
            low[d] = smaller(low[d], this.centers[i]);
            high[d] = larger(high[d], this.centers[i]);
        }
        const widest = larger(high[0] - low[0], larger(high[1] - low[1], high[2] - low[2]));
        const scale = 1.0 / larger(0.018, widest / 64.0);
        const w: int = <int>Math.ceil((high[0] - low[0]) * scale) + 2;
        const h: int = <int>Math.ceil((high[1] - low[1]) * scale) + 2;
        const l: int = <int>Math.ceil((high[2] - low[2]) * scale) + 2;
        const field = floatZeros(w * h * l * 2);
        this.light = [];
        for (let pass = 0; pass < 2; pass++) {
            for (let s = 0; s < visible.length; s++) {
                const j = s % STATIONS;
                const lock = (s - j) / STATIONS;
                const x = (this.centers[3 * s] - low[0]) * scale;
                const y = (this.centers[3 * s + 1] - low[1]) * scale;
                const z = (this.centers[3 * s + 2] - low[2]) * scale;
                const ix: int = <int>x;
                const iy: int = <int>y;
                const iz: int = <int>z;
                const before: number = j > 0 ? this.arcs[s] - this.arcs[s - 1] : 0.0;
                const after: number = j < LAST ? this.arcs[s + 1] - this.arcs[s] : 0.0;
                const mass = clamp(before + after, 0.0001, 0.05) * Math.sqrt(locks[lock].members.length);
                let masses = 0.0;
                let light = 0.0;
                for (let corner = 0; corner < 8; corner++) {
                    const right = corner & 1;
                    const up = (corner >> 1) & 1;
                    const far = corner >> 2;
                    const at = 2 * (ix + right + w * (iy + up) + w * h * (iz + far));
                    const weight = (right == 1 ? x - ix : 1.0 - (x - ix)) * (up == 1 ? y - iy : 1.0 - (y - iy))
                        * (far == 1 ? z - iz : 1.0 - (z - iz));
                    if (pass == 0) {
                        field[at] = field[at] + weight * mass;
                        field[at + 1] = field[at + 1] + weight * mass * visible[s];
                    } else {
                        masses += weight * field[at];
                        light += weight * field[at + 1];
                    }
                }
                if (pass == 1) {
                    this.light.push(light / masses);
                }
            }
        }
    }

    // Lets the end of a lock go where some of its strands do, not to the middle of the cut.
    private sweepTip(lock: Lock, style: LockStyle, index: int) {
        const n = lock.members.length;
        if (n < 8 || style.curls) {
            return;
        }
        const base = index * STRIDE;
        const k = base + 3 * LAST;
        const q = k - 12;
        let bend = 0.0;
        for (let d = 0; d < 3; d++) {
            bend += (this.centers[k + d] - 2.0 * this.centers[q + d] + this.centers[q + d - 12]) * this.normals[q + d];
        }
        const broad: number = this.cores[2 * (index * STATIONS + LAST - 5)];
        const wide = smooth(0.055, 0.14, broad / style.length);
        let side = style.seed < 0.5 ? -1.0 : 1.0;
        if (wide < 0.45 && Math.abs(bend) > 0.003) {
            side = bend < 0.0 ? -1.0 : 1.0;
        }
        if (style.accent) {
            side = -side;
        }
        const xs: number[] = [];
        const ys: number[] = [];
        const scores: number[] = [];
        const sorted: number[] = [];
        for (const m of lock.members) {
            const a = m * STRIDE + 3 * LAST;
            let x = 0.0;
            let y = 0.0;
            for (let d = 0; d < 3; d++) {
                const way: number = this.points[a + d] - this.centers[k + d];
                x += way * this.normals[q + d];
                y += way * this.tangents[q + d];
            }
            const score = side * x + (style.accent ? 0.86 : 0.23 - 0.65 * style.seed) * y;
            xs.push(x);
            ys.push(y);
            scores.push(score);
            sorted.push(score);
        }
        sortNumbers(sorted);
        const from: int = <int>Math.floor(0.72 * n);
        const to: int = <int>Math.ceil(0.96 * n);
        let x = 0.0;
        let y = 0.0;
        let count: int = 0;
        for (let i = 0; i < n; i++) {
            if (scores[i] >= sorted[from] && scores[i] <= sorted[to - 1]) {
                x += xs[i];
                y += ys[i];
                count++;
            }
        }
        const limit = clamp(broad, 0.005, 0.020 - 0.008 * wide);
        x = clamp(x / count * (1.18 - 0.5 * wide), -limit, limit);
        y = clamp(y / count, -0.009 + 0.003 * wide, style.accent ? 0.011 : 0.008 - 0.003 * wide);
        for (let j = 11; j < STATIONS; j++) {
            const s = base + j * 3;
            const t = (j - 11) / <number>(LAST - 11);
            const curve = t * t * (1.85 * t - 0.85) * (1.0 - wide) + smooth(0.26, 1.09, t) * wide;
            const lift = style.accent ? 0.004 * smooth(0.0, 0.72, t) : 0.0;
            for (let d = 0; d < 3; d++) {
                this.centers[s + d] = this.centers[s + d] + curve * this.normals[q + d] * x + t * t * this.tangents[q + d] * y
                    + lift * this.binormals[q + d];
            }
        }
    }

    // The skin's distance from the scalp's middle, in a direction.
    private skin(x: number, z: number, latitude: number): number {
        const u = SCALP_WIDTH * (0.5 + Math.atan2(x, z + 1.0e-7) / (2.0 * Math.PI)) - 0.5;
        const v = clamp(SCALP_HEIGHT * (0.5 + latitude / Math.PI) - 0.5, 0.0, SCALP_HEIGHT - 1.0);
        const left = Math.floor(u);
        const low = Math.floor(v);
        const a: int = (<int>left + SCALP_WIDTH) % SCALP_WIDTH;
        const b: int = (a + 1) % SCALP_WIDTH;
        const below: int = <int>low * SCALP_WIDTH;
        const above: int = <int>low + 1 < SCALP_HEIGHT ? below + SCALP_WIDTH : below;
        return lerp(lerp(this.scalp[below + a], this.scalp[below + b], u - left),
            lerp(this.scalp[above + a], this.scalp[above + b], u - left), v - low);
    }

    // Moves a point of the middle lines out of the skin, and margin off it.
    private pushOut(at: int, margin: number) {
        const x: number = this.centers[at];
        const y = this.centers[at + 1] - SCALP_Y;
        const z = this.centers[at + 2] - SCALP_Z;
        const square = x * x + y * y + z * z;
        if (y < -0.135 || square > 0.04 || square < 1.0e-12) {
            return;
        }
        const horizontal = Math.sqrt(x * x + z * z);
        let neck = 0.0;
        if (y < -0.041 && horizontal > 0.0001) {
            neck = smooth(0.041, 0.067, -y) * (1.0 - smooth(0.3, 0.7, z / horizontal) * smooth(-0.114, -0.084, y));
        }
        const latitude = Math.atan2(y, horizontal);
        const skin = this.skin(x, z, latitude + neck * larger(0.0, NECK_LATITUDE - latitude));
        const radius = skin + margin;
        if (neck == 0.0 && square >= radius * radius) {
            return;
        }
        const length = Math.sqrt(square);
        const radial = (1.0 - neck) * larger(0.0, radius / length - 1.0);
        let side = 0.0;
        if (neck > 0.0) {
            side = smooth(-0.135, -0.121, y)
                * larger(0.0, (skin * larger(Math.cos(NECK_LATITUDE), horizontal / length) + margin) / horizontal - 1.0);
        }
        const scale = 1.0 + radial + neck * side;
        this.centers[at] = x * scale;
        this.centers[at + 1] = y * (1.0 + radial) + SCALP_Y;
        this.centers[at + 2] = z * scale + SCALP_Z;
    }

    // Lays a lock down where it stands off the crown, which would have two peaks: it's wider than the strands were.
    private drape(index: int, depths: number[]) {
        for (let j = 0; j < STATIONS; j++) {
            const at = index * STRIDE + 3 * j;
            const x: number = this.centers[at];
            const y = this.centers[at + 1] - SCALP_Y;
            const z = this.centers[at + 2] - SCALP_Z;
            if (y >= 0.054) {
                const r = Math.sqrt(x * x + y * y + z * z);
                const excess = clamp(r - this.skin(x, z, Math.atan2(y, Math.sqrt(x * x + z * z))) - 0.015, 0.0, 0.04);
                const pull = 0.72 * excess * smooth(0.47, 0.84, y / r) * smooth(0.054, 0.094, y) / r;
                this.centers[at] = this.centers[at] - x * pull;
                this.centers[at + 1] = this.centers[at + 1] - y * pull;
                this.centers[at + 2] = this.centers[at + 2] - z * pull;
            }
            if (j > 0) {
                this.pushOut(at, 0.002 + 0.52 * depths[j]);
            }
        }
        this.trace(index, true);
    }

    // The color of a lock at every station: its strands' on average.
    private lockColors(lock: Lock): number[] {
        const colors: number[] = [];
        for (let k = 0; k < STRIDE; k++) {
            let sum = 0.0;
            for (const m of lock.members) {
                sum += this.colors[m * STRIDE + k];
            }
            colors.push(sum / lock.members.length);
        }
        return colors;
    }

    private addLock(lock: Lock, style: LockStyle, index: int, target: number) {
        const start = index * STATIONS;
        const seed = style.seed;
        const length = style.length;
        const weight = clamp(Math.sqrt(lock.members.length * target / this.strands), 0.48, 1.25);
        const girth = weight * (0.68 + 0.32 * smooth(0.07, 0.28, length));
        const low = 1.0 - smooth(0.022, 0.076, this.centers[start * 3 + 1] - SCALP_Y);
        const overlap = 1.0 - 0.40 * smooth(800.0, 4096.0, this.strands);
        const root = 0.65 + 0.35 * overlap;
        const widths: number[] = [];
        const depths: number[] = [];
        for (let j = 0; j < STATIONS; j++) {
            const t = j / <number>LAST;
            const at = start + j;
            const before = 2 * (j > 0 ? at - 1 : at);
            const after = 2 * (j < LAST ? at + 1 : at);
            const w = clamp(0.24 * this.cores[before] + 0.52 * this.cores[2 * at] + 0.24 * this.cores[after], 0.008, 0.026);
            const d = clamp(0.24 * this.cores[before + 1] + 0.52 * this.cores[2 * at + 1] + 0.24 * this.cores[after + 1], 0.004, 0.014);
            const tail = clamp((0.22 + 0.10 * seed) * length + 0.026, 0.046, 0.113 + 0.035 * seed);
            const time = (1.0 - t) / (0.31 + 0.21 * seed);
            const distance = (length - this.arcs[at]) / tail;
            const a = smaller(1.0, 0.78 * time + 0.22 * distance);
            const taper = a * (1.44 - 0.44 * a);
            const crown = 1.0 - 0.24 * smooth(1.675, 1.735, this.centers[at * 3 + 1]);
            const emerge = 1.0 - 0.58 * low * (1.0 - smooth(0.022, 0.082, this.arcs[at]));
            const shape = crown * emerge * (root + (1.0 - root) * smooth(0.0, 0.16, t)) * taper * (1.0 + 0.1 * (1.0 - taper))
                * (style.accent ? 0.57 : 1.0);
            const lift = 1.0 - (0.81 - 0.60 * overlap) * (1.0 - smooth(0.0, 0.12, t));
            widths.push(larger(0.00005, (0.005 + 0.82 * w) * (0.61 + 0.39 * girth) * shape));
            depths.push(larger(0.00005, (0.0028 + 0.77 * d) * (0.60 + 0.40 * girth) * shape * lift));
        }
        this.drape(index, depths);
        this.addTube(lock, style, index, widths, depths, low);
        this.addTriangles(index * ROWS * SIDES);
    }

    // A closed, flattened tube along a lock.
    private addTube(lock: Lock, style: LockStyle, index: int, widths: number[], depths: number[], low: number) {
        const size = 1.04;
        const colors = this.lockColors(lock);
        // The dye is at the tip: how far out the hair is dark as at its root, to half the tip's brightness, differs.
        const tipColor = 3 * LAST;
        const dye = luma(colors[tipColor], colors[tipColor + 1], colors[tipColor + 2]);
        let grown: int = 0;
        while (grown < LAST && luma(colors[3 * grown], colors[3 * grown + 1], colors[3 * grown + 2]) < 0.5 * dye) {
            grown++;
        }
        const span: number = this.arcs[index * STATIONS + grown];
        const base = index * STRIDE;
        for (let j = 0; j < ROWS; j++) {
            const k = j >> 1;
            const q = base + 3 * k;
            const a = q - 3 > base ? q - 3 : base;
            const b = q + 6 < base + STRIDE - 3 ? q + 6 : base + STRIDE - 3;
            const between = j % 2 == 1;
            const middle: number[] = [];
            const u: number[] = [];
            const v: number[] = [];
            let uu = 0.0;
            let vv = 0.0;
            for (let d = 0; d < 3; d++) {
                if (between) {
                    middle.push(0.5625 * (this.centers[q + d] + this.centers[q + d + 3])
                        - 0.0625 * (this.centers[a + d] + this.centers[b + d]));
                    u.push(this.normals[q + d] + this.normals[q + d + 3]);
                    v.push(this.binormals[q + d] + this.binormals[q + d + 3]);
                } else {
                    middle.push(this.centers[q + d]);
                    u.push(this.normals[q + d]);
                    v.push(this.binormals[q + d]);
                }
                uu += u[d] * u[d];
                vv += v[d] * v[d];
            }
            for (let d = 0; d < 3; d++) {
                u[d] = u[d] / Math.sqrt(uu);
                v[d] = v[d] / Math.sqrt(vv);
            }
            const s = index * STATIONS + k;
            const w = size * (between ? 0.5 * (widths[k] + widths[k + 1]) : widths[k]);
            const h = size * (between ? 0.5 * (depths[k] + depths[k + 1]) : depths[k]);
            const reach = between ? 0.5 * (this.light[s] + this.light[s + 1]) : this.light[s];
            const arc: number = between ? 0.5 * (this.arcs[s] + this.arcs[s + 1]) : this.arcs[s];
            const along = j / <number>(ROWS - 1);
            const taper = smooth(0.82, 1.0, along);
            // Tips next to each other don't end at the same height.
            const shift = (style.seed - 0.5) * taper * smaller(0.021, 1.8 * widths[LAST - 6]);
            const pointed = smaller(0.008, w * 0.75) * (1.0 - smooth(0.0, 5.0, j));
            const tangent: number[] = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            for (let d = 0; d < 3; d++) {
                middle[d] = middle[d] + tangent[d] * shift;
            }
            // Flat on the crown.
            const out: number[] = [middle[0], middle[1] - SCALP_Y, middle[2] - SCALP_Z];
            const height = Math.sqrt(out[0] * out[0] + out[1] * out[1] + out[2] * out[2]);
            const flatten = -0.89 * smooth(0.046, 0.106, middle[1] - SCALP_Y)
                * (u[0] * out[0] + u[1] * out[1] + u[2] * out[2]) / (height * height);
            for (let m = 0; m < SIDES; m++) {
                const angle = 2.0 * Math.PI * m / SIDES;
                const c = Math.cos(angle);
                const n = Math.sin(angle);
                const tip = (c * c - 0.55) * pointed;
                for (let d = 0; d < 3; d++) {
                    this.vertices.push(middle[d] + (u[d] + out[d] * flatten) * c * w + v[d] * n * h + tangent[d] * tip);
                }
                const unit = 1.0 / Math.sqrt(c * h * c * h + n * w * n * w);
                for (let d = 0; d < 3; d++) {
                    this.vertices.push((u[d] * c * h + v[d] * n * w) * unit);
                }
                for (let d = 0; d < 3; d++) {
                    this.vertices.push(middle[d]);
                }
                // Dark roots of a different length each.
                const at = arc + span * (0.08 + 0.22 * style.seed + 0.35 * c);
                let station: int = 0;
                while (station < LAST - 1 && this.arcs[index * STATIONS + station + 1] < at) {
                    station++;
                }
                const from: number = this.arcs[index * STATIONS + station];
                const step: number = this.arcs[index * STATIONS + station + 1] - from;
                const t = clamp((at - from) / (step > 0.0 ? step : 1.0), 0.0, 1.0);
                const through = span > 0.0 ? 0.16 + 0.18 * smooth(0.0, span * 1.3, arc) + 0.28 * low : 0.0;
                for (let d = 0; d < 3; d++) {
                    const color = lerp(colors[3 * station + d], colors[3 * station + 3 + d], t);
                    this.vertices.push(lerp(color, larger(color, colors[tipColor + d]), through));
                }
                this.vertices.push(c);
                this.vertices.push(along);
                this.vertices.push(style.seed);
                this.vertices.push(reach);
                this.vertices.push(arc);
                this.vertices.push(low);
            }
        }
    }

    private addTriangle(a: int, b: int, c: int) {
        this.indices.push(a);
        this.indices.push(b);
        this.indices.push(c);
    }

    private addTriangles(first: int) {
        for (let j = 0; j < ROWS - 1; j++) {
            for (let a = 0; a < SIDES; a++) {
                const v = first + j * SIDES + a;
                const w = first + j * SIDES + (a + 1) % SIDES;
                this.addTriangle(v, w, v + SIDES);
                this.addTriangle(w, w + SIDES, v + SIDES);
            }
        }
        const last = first + (ROWS - 1) * SIDES;
        for (let a = 1; a < SIDES - 1; a++) {
            this.addTriangle(first, first + a + 1, first + a);
            this.addTriangle(last, last + a, last + a + 1);
        }
    }
}
