// The Golden Line's per-vertex light baker for the Pullman saloon: a port of golden-line's src/train/bake.js
// (createBaker, bakeGeometry; github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// Ambient occlusion, how much of each side's windows a point can see (cosine weighted, so it behaves like an
// area light) and the light from the little lamps. Occluders are simple boxes. Results are cached by
// position within a bay, so the bays share the work. The cache is first-come (a cell keeps the value of the
// first vertex that lands in it), so vertices must be baked in the JS order to reproduce its output.

import {
    COACH_INNER_HALF, COACH_FLOOR_Y, COACH_SILL_Y, COACH_HEAD_Y, COACH_WINDOW_WIDTH, COACH_WINDOW_CENTRES,
} from "./golden_line_wheels";

const BAKE_CELL: number = 0.055;
const BAKE_BIN: number = 0.7;
const BAKE_BIN_OFFSET: int = 32;     // bins k in [-32, 31]
const BAKE_RAYS: int = 18;

/** A point lamp: { x, y, z, power, soft, range, reach, shade, down } of bake.js. */
export class BAKE_Lamp {
    x: number = 0.0;
    y: number = 0.0;
    z: number = 0.0;
    power: number = 0.0;
    soft: number = 0.0;
    range: number = 0.0;
    reach: number = 0.0;
    shade: boolean = false;
    down: boolean = false;
}

export function BAKE_lamp(x: number, y: number, z: number, power: number, soft: number, range: number, reach: number, shade: boolean, down: boolean): BAKE_Lamp {
    const l = new BAKE_Lamp();
    l.x = x; l.y = y; l.z = z; l.power = power; l.soft = soft; l.range = range; l.reach = reach; l.shade = shade; l.down = down;
    return l;
}

function BAKE_floorInt(v: number): int {
    const f: int = Math.floor(v);
    return f;
}
/** JS Math.round (ties toward +infinity). */
function BAKE_round(v: number): int {
    const f: int = Math.floor(v + 0.5);
    return f;
}

@final
export class BAKE_Baker {
    /** bins[k + BAKE_BIN_OFFSET]: boxes [x0, y0, z0, x1, y1, z1] overlapping that slice of z. */
    bins: number[][][] = [];
    dirs: number[][] = [];
    lamps: BAKE_Lamp[] = [];
    cache: Map<int, int> = new Map<int, int>();
    values: number[] = [];
    /** Cells baked (the size of bake.js's cache). */
    cells: int = 0;
    /** Keys that fell outside the packed range (should stay 0). */
    keyOverflow: int = 0;

    /** Does the segment from o to o + d (|d| is its length) hit a box? Returns the entry fraction or 2. */
    hit(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number {
        const k0 = BAKE_floorInt(Math.min(oz, oz + dz) / BAKE_BIN), k1 = BAKE_floorInt(Math.max(oz, oz + dz) / BAKE_BIN);
        const ix = 1.0 / (dx !== 0.0 ? dx : 1e-9), iy = 1.0 / (dy !== 0.0 ? dy : 1e-9), iz = 1.0 / (dz !== 0.0 ? dz : 1e-9);
        let best = 2.0;
        for (let k = k0; k <= k1; k++) {
            const slot: int = k + BAKE_BIN_OFFSET;
            if (slot < 0 || slot >= this.bins.length) continue;
            const list = this.bins[slot];
            for (let n = 0; n < list.length; n++) {
                const b = list[n];
                let a = (b[0] - ox) * ix, c = (b[3] - ox) * ix;
                let near = a < c ? a : c, far = a < c ? c : a;
                if (far < 0.0 || near > best) continue;
                a = (b[1] - oy) * iy; c = (b[4] - oy) * iy;
                let lo = a < c ? a : c, hi = a < c ? c : a;
                if (lo > near) near = lo;
                if (hi < far) far = hi;
                if (near > far) continue;
                a = (b[2] - oz) * iz; c = (b[5] - oz) * iz;
                lo = a < c ? a : c; hi = a < c ? c : a;
                if (lo > near) near = lo;
                if (hi < far) far = hi;
                if (near > far || far < 0.0 || near > 1.0) continue;
                const t = near < 0.0 ? 0.0 : near;
                if (t < best) best = t;
            }
        }
        return best;
    }

    occlusion(px: number, py: number, pz: number, nx: number, ny: number, nz: number): number {
        // orthonormal basis around the normal
        const side = Math.abs(ny) < 0.9;
        let tx = side ? nz : 0.0, ty = side ? 0.0 : -nz, tz = side ? -nx : ny;
        let tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
        if (tl === 0.0) tl = 1.0;
        tx /= tl; ty /= tl; tz /= tl;
        const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
        const reach = 0.42;
        let occ = 0.0;
        for (let q = 0; q < this.dirs.length; q++) {
            const dd0 = this.dirs[q][0], dd1 = this.dirs[q][1], dd2 = this.dirs[q][2];
            const dx = (tx * dd0 + bx * dd1 + nx * dd2) * reach;
            const dy = (ty * dd0 + by * dd1 + ny * dd2) * reach;
            const dz = (tz * dd0 + bz * dd1 + nz * dd2) * reach;
            let t = this.hit(px, py, pz, dx, dy, dz);
            // the shell: walls, floor and ceiling
            if (dx > 1e-6) t = Math.min(t, (COACH_INNER_HALF - px) / dx);
            if (dx < -1e-6) t = Math.min(t, (-COACH_INNER_HALF - px) / dx);
            if (dy < -1e-6) t = Math.min(t, (COACH_FLOOR_Y - py) / dy);
            if (dy > 1e-6) t = Math.min(t, (3.8 - py) / dy);
            if (Math.abs(dz) > 1e-6) t = Math.min(t, ((dz > 0.0 ? 7.55 : -7.55) - pz) / dz);
            if (t >= 0.0 && t < 1.0) occ += 1.0 - t * 0.75;
        }
        return Math.max(0.06, 1.0 - (occ / BAKE_RAYS) * 1.12);
    }

    windowLight(px: number, py: number, pz: number, nx: number, ny: number, nz: number, side: number): number {
        const wx = side * COACH_INNER_HALF;
        let sum = 0.0;
        const area = (COACH_WINDOW_WIDTH * (COACH_HEAD_Y - COACH_SILL_Y)) / 6.0;
        for (let w = 0; w < COACH_WINDOW_CENTRES.length; w++) {
            const zk = COACH_WINDOW_CENTRES[w];
            if (Math.abs(zk - pz) > 3.3) continue;
            for (let i = -1; i <= 1; i++) {
                for (let j = 0; j < 2; j++) {
                    const dx = wx - px, dy = (j !== 0 ? 2.745 : 2.275) - py, dz = zk + i * 0.5 - pz;
                    const d2 = dx * dx + dy * dy + dz * dz;
                    let d = Math.sqrt(d2);
                    if (d === 0.0) d = 1.0;
                    const cp = (nx * dx + ny * dy + nz * dz) / d;
                    const cw = (side * dx) / d;
                    if (cp <= 0.0 || cw <= 0.0) continue;
                    const f = (cp * cw * area) / (Math.PI * d2 + area);
                    if (f < 0.002) continue;
                    if (this.hit(px, py, pz, dx * 0.97, dy * 0.97, dz * 0.97) <= 1.0) continue;
                    sum += f;
                }
            }
        }
        return Math.min(0.75, sum);
    }

    lampLight(px: number, py: number, pz: number, nx: number, ny: number, nz: number): number {
        let sum = 0.0;
        for (let q = 0; q < this.lamps.length; q++) {
            const l = this.lamps[q];
            const dx = l.x - px, dy = l.y - py, dz = l.z - pz;
            if (Math.abs(dz) > l.range) continue;
            const d2 = dx * dx + dy * dy + dz * dz;
            let d = Math.sqrt(d2);
            if (d === 0.0) d = 1.0;
            const cp = Math.max(0.0, (nx * dx + ny * dy + nz * dz) / d) * 0.82 + 0.18;
            // silk shades throw most of their light up and down
            let shape = 1.0;
            if (l.shade) shape = 0.38 + 0.62 * Math.pow(Math.abs(dy / d), 0.8);
            else if (l.down) shape = 0.35 + 0.65 * Math.max(0.0, dy / d);
            const e = (l.power * cp * shape) / (d2 + l.soft);
            if (e < 0.02) continue;
            const stop = Math.max(0.0, 1.0 - l.reach / d);
            sum += this.hit(px, py, pz, dx * stop, dy * stop, dz * stop) <= 1.0 ? e * 0.16 : e;
        }
        return Math.min(5.0, sum);
    }

    /** [occlusion, right windows, lamps, left windows] at a point with normal n (mirrored by x < 0). */
    sample(x: number, y: number, z: number, nx: number, ny: number, nz: number): number[] {
        const mirrored = x < 0.0;
        const ax = Math.abs(x), mnx = mirrored ? -nx : nx;
        const inner = Math.abs(z) < 5.2;
        const zr = inner ? z - Math.floor(z / 2.1 + 0.5) * 2.1 : z;
        const kx = BAKE_round(ax / BAKE_CELL), ky = BAKE_round(y / BAKE_CELL), kz = BAKE_round(zr / BAKE_CELL);
        const knx = BAKE_round(mnx * 2.6), kny = BAKE_round(ny * 2.6), knz = BAKE_round(nz * 2.6);
        if (kx < 0 || kx >= 32 || ky < 0 || ky >= 128 || kz < -256 || kz >= 256) this.keyOverflow++;
        const key: int = (((((((inner ? 1 : 0) * 32 + kx) * 128 + ky) * 512 + (kz + 256)) * 7 + (knx + 3)) * 7 + (kny + 3)) * 7 + (knz + 3));
        let at: int = -1;
        if (this.cache.has(key)) {
            at = this.cache.get(key);
        } else {
            const qx = ax, qz = inner ? zr : z;
            const ox = qx + mnx * 0.028, oy = y + ny * 0.028, oz = qz + nz * 0.028;
            at = this.values.length;
            this.values.push(this.occlusion(ox, oy, oz, mnx, ny, nz));
            this.values.push(this.windowLight(ox, oy, oz, mnx, ny, nz, 1.0));
            this.values.push(this.lampLight(ox, oy, oz, mnx, ny, nz));
            this.values.push(this.windowLight(ox, oy, oz, mnx, ny, nz, -1.0));
            this.cache.set(key, at);
            this.cells++;
        }
        const v = this.values;
        return mirrored ? [v[at], v[at + 3], v[at + 2], v[at + 1]] : [v[at], v[at + 1], v[at + 2], v[at + 3]];
    }
}

/** createBaker({ boxes, lamps }); boxes are [x0, y0, z0, x1, y1, z1]. */
export function BAKE_createBaker(boxes: number[][], lamps: BAKE_Lamp[]): BAKE_Baker {
    const b = new BAKE_Baker();
    for (let k = 0; k < BAKE_BIN_OFFSET * 2; k++) b.bins.push([]);
    for (let q = 0; q < boxes.length; q++) {
        const box = boxes[q];
        for (let k = BAKE_floorInt(box[2] / BAKE_BIN); k <= BAKE_floorInt(box[5] / BAKE_BIN); k++) {
            const slot: int = k + BAKE_BIN_OFFSET;
            if (slot >= 0 && slot < b.bins.length) b.bins[slot].push([box[0], box[1], box[2], box[3], box[4], box[5]]);
        }
    }
    // cosine-weighted directions on a hemisphere (golden spiral)
    for (let i = 0; i < BAKE_RAYS; i++) {
        const r = Math.sqrt((i + 0.5) / BAKE_RAYS), a = i * 2.39996;
        b.dirs.push([Math.cos(a) * r, Math.sin(a) * r, Math.sqrt(1.0 - r * r)]);
    }
    for (let q = 0; q < lamps.length; q++) {
        const l = lamps[q];
        b.lamps.push(BAKE_lamp(l.x, l.y, l.z, l.power, l.soft, l.range, l.reach, l.shade, l.down));
    }
    return b;
}

/**
 * Fill the bake channel (4 per vertex) from float32 positions and normals. `two` bakes whichever face of a
 * double-sided sheet is lit better.
 */
export function BAKE_bakeGeometry(baker: BAKE_Baker, p: number[], n: number[], out: number[], two: boolean): void {
    for (let i = 0, j = 0; i < p.length; i += 3, j += 4) {
        let v = baker.sample(p[i], p[i + 1], p[i + 2], n[i], n[i + 1], n[i + 2]);
        if (two) {
            const w = baker.sample(p[i], p[i + 1], p[i + 2], -n[i], -n[i + 1], -n[i + 2]);
            if (w[0] + w[1] + w[2] * 0.2 + w[3] > v[0] + v[1] + v[2] * 0.2 + v[3]) v = w;
        }
        out[j] = v[0]; out[j + 1] = v[1]; out[j + 2] = v[2]; out[j + 3] = v[3];
    }
}
