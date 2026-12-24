// Groups a hairstyle's strands into locks by their whole shape. Ported from Humanoit (github.com/azakhary/humanoit,
// src/hair-studio/locks/cluster.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under the MIT
// License: drawn_head.ts has its text. It leaves out what the exports don't have: pins, braids, zones and layers.
//
// Imported with `import { clusterStrands } from "./hair_clusters";` and listed in humanoit_viewer's sources.

import { floatZeros } from "./drawn_surface";

// A strand's points, and the floats of all of them.
export const STATIONS = 24;
export const STRIDE = 72;

// What strands are compared by: 13 points evenly along them, how they bend, their length, and 5 of their own points.
const SPANS = 12;
const POINTS = 39;
const LENGTH = 48;
const OWN = 51;
const ROW = 66;

// A strand stays with its card's unless another lock is closer by more than this.
const HINT = 0.0002;

// Where in Humanoit's space, in metres, hair below is on the shoulders.
const SHOULDER = 1.53;

@final
export class Lock {
    members: int[] = [];
    // Locks don't cross these: the parting, and whether it falls behind or ahead of the shoulders.
    seam: int = 0;
    // The strand in the middle and the one furthest from it.
    rep: int = 0;
    pole: int = 0;
    mean: number[] = [];
    score = 0.0;
}

@final
class Clusters {
    rows: f32[];
    private cards: int[] = [];

    constructor(points: f32[], cards: int[], count: int) {
        this.rows = floatZeros(count * ROW);
        for (const card of cards) {
            this.cards.push(card);
        }
        for (let i = 0; i < count; i++) {
            this.describe(points, i);
        }
    }

    private describe(points: f32[], strand: int) {
        const start = strand * STRIDE;
        const row = strand * ROW;
        const arc: number[] = [0.0];
        let length = 0.0;
        for (let j = 1; j < STATIONS; j++) {
            const k = start + j * 3;
            const x: number = points[k] - points[k - 3];
            const y: number = points[k + 1] - points[k - 2];
            const z: number = points[k + 2] - points[k - 1];
            length += Math.sqrt(x * x + y * y + z * z);
            arc.push(length);
        }
        let k: int = 1;
        for (let j = 0; j <= SPANS; j++) {
            const at = length * (j / <number>SPANS);
            while (k < STATIONS - 1 && arc[k] < at) {
                k++;
            }
            const step = arc[k] - arc[k - 1];
            const t = (at - arc[k - 1]) / (step != 0.0 ? step : 1.0);
            const a = start + (k - 1) * 3;
            for (let d = 0; d < 3; d++) {
                this.rows[row + 3 * j + d] = points[a + d] + (points[a + d + 3] - points[a + d]) * t;
            }
        }
        for (let j = 0; j < 3; j++) {
            for (let d = 0; d < 3; d++) {
                const at = row + 3 * (5 + 3 * j) + d;
                this.rows[row + POINTS + j * 3 + d] = 0.65 * (this.rows[at - 3] - 2.0 * this.rows[at] + this.rows[at + 3]);
            }
        }
        this.rows[row + LENGTH] = length * 0.45;
        for (let j = 0; j < 5; j++) {
            for (let d = 0; d < 3; d++) {
                this.rows[row + OWN + 3 * j + d] = points[start + (j * 4 + 4) * 3 + d] * 1.5;
            }
        }
    }

    // The seam a strand is on.
    seam(points: f32[], strand: int): int {
        const start = strand * STRIDE;
        const row = strand * ROW;
        let route: int = 0;
        for (let j = 1; j < STATIONS && route == 0; j++) {
            const z: number = points[start + j * 3 + 2];
            if (points[start + j * 3 + 1] < SHOULDER && Math.abs(z) > 0.012) {
                route = z < 0.0 ? 1 : 2;
            }
        }
        const side: number = this.rows[row + 3] + this.rows[row + 6] + this.rows[row + 9] + this.rows[row + 12];
        return route * 2 + (side < 0.0 ? 1 : 0);
    }

    private distance(a: int, b: int): number {
        let sum = 0.0;
        for (let j = 0; j < ROW; j++) {
            const d: number = this.rows[a * ROW + j] - this.rows[b * ROW + j];
            sum += d * d;
        }
        return sum;
    }

    analyse(lock: Lock) {
        const mean: number[] = [];
        for (let j = 0; j < ROW; j++) {
            mean.push(0.0);
        }
        for (const i of lock.members) {
            for (let j = 0; j < ROW; j++) {
                mean[j] = mean[j] + this.rows[i * ROW + j];
            }
        }
        const count = lock.members.length;
        for (let j = 0; j < ROW; j++) {
            mean[j] = mean[j] / count;
        }
        let near = 1.0e30;
        let far = -1.0;
        let error = 0.0;
        for (const i of lock.members) {
            let d = 0.0;
            for (let j = 0; j < ROW; j++) {
                const x = this.rows[i * ROW + j] - mean[j];
                d += x * x;
            }
            if (d < near) {
                near = d;
                lock.rep = i;
            }
            if (d > far) {
                far = d;
                lock.pole = i;
            }
            error += d;
        }
        lock.mean = mean;
        lock.score = count == 1 ? 0.0 : error + 4.0 * far + 0.00025 * count;
    }

    // Splits a lock across where it's widest: it keeps one half, the other is returned.
    split(lock: Lock): Lock {
        const a: number[] = [];
        const b: number[] = [];
        for (let j = 0; j < ROW; j++) {
            a.push(this.rows[lock.pole * ROW + j]);
            b.push(lock.mean[j]);
        }
        const half = new Lock();
        const other = new Lock();
        half.seam = lock.seam;
        other.seam = lock.seam;
        let nearCard = this.cards[lock.pole];
        let farCard = this.cards[lock.rep];
        for (let pass = 0; pass < 2; pass++) {
            const normal: number[] = [];
            let threshold = 0.0;
            for (let j = 0; j < ROW; j++) {
                normal.push(a[j] - b[j]);
                threshold += normal[j] * (pass == 0 ? b[j] : (a[j] + b[j]) * 0.5);
            }
            const ahead: int[] = [];
            const behind: int[] = [];
            for (const i of lock.members) {
                let projection = 0.0;
                for (let j = 0; j < ROW; j++) {
                    projection += this.rows[i * ROW + j] * normal[j];
                }
                if (nearCard != farCard) {
                    projection += this.cards[i] == nearCard ? 0.0001 : 0.0;
                    projection -= this.cards[i] == farCard ? 0.0001 : 0.0;
                }
                if (projection > threshold) {
                    ahead.push(i);
                } else {
                    behind.push(i);
                }
            }
            if (ahead.length == 0 || behind.length == 0) {
                if (pass == 0) {
                    // Strands at the same place.
                    const middle = lock.members.length >> 1;
                    for (let i = 0; i < lock.members.length; i++) {
                        if (i < middle) {
                            half.members.push(lock.members[i]);
                        } else {
                            other.members.push(lock.members[i]);
                        }
                    }
                    this.analyse(half);
                    this.analyse(other);
                }
                break;
            }
            half.members = ahead;
            other.members = behind;
            this.analyse(half);
            this.analyse(other);
            for (let j = 0; j < ROW; j++) {
                a[j] = half.mean[j];
                b[j] = other.mean[j];
            }
            nearCard = this.cards[half.rep];
            farCard = this.cards[other.rep];
        }
        const members: int[] = [];
        for (const i of half.members) {
            members.push(i);
        }
        lock.members = members;
        this.analyse(lock);
        return other;
    }

    // Lets every strand change to a lock closer to it than the one the splits left it in.
    refine(locks: Lock[]) {
        const count = locks.length;
        const next: int[][] = [];
        for (let i = 0; i < count; i++) {
            next.push([]);
        }
        for (let i = 0; i < count; i++) {
            const rep = locks[i].rep;
            // The 12 nearest.
            const near: int[] = [];
            const ways: number[] = [];
            for (let j = 0; j < count; j++) {
                if (i == j || locks[i].seam != locks[j].seam) {
                    continue;
                }
                const way = this.distance(rep, locks[j].rep);
                let at: int = near.length;
                near.push(j);
                ways.push(way);
                while (at > 0 && ways[at - 1] > way) {
                    near[at] = near[at - 1];
                    ways[at] = ways[at - 1];
                    at--;
                }
                near[at] = j;
                ways[at] = way;
            }
            for (const strand of locks[i].members) {
                let best = i;
                if (strand != rep) {
                    const card = this.cards[strand];
                    let score = this.distance(strand, rep) + (this.cards[rep] != card ? HINT : 0.0);
                    const limit = 4.0 * score;
                    for (let k = 0; k < near.length && k < 12; k++) {
                        if (ways[k] > limit) {
                            break;
                        }
                        const other = locks[near[k]].rep;
                        const error = this.distance(strand, other) + (this.cards[other] != card ? HINT : 0.0);
                        if (error < score) {
                            best = near[k];
                            score = error;
                        }
                    }
                }
                next[best].push(strand);
            }
        }
        for (let i = 0; i < count; i++) {
            // In their order, which decides between equals.
            const members: int[] = [];
            for (const strand of next[i]) {
                let at: int = members.length;
                members.push(strand);
                while (at > 0 && members[at - 1] > strand) {
                    members[at] = members[at - 1];
                    at--;
                }
                members[at] = strand;
            }
            locks[i].members = members;
            this.analyse(locks[i]);
        }
    }
}

// The strands of points (STRIDE floats each, from the root to the tip, in Humanoit's space), whose cards are given, in
// as many locks as target says or fewer.
export function clusterStrands(points: f32[], cards: int[], target: int): Lock[] {
    const count = cards.length;
    const clusters = new Clusters(points, cards, count);
    const locks: Lock[] = [];
    for (let i = 0; i < count; i++) {
        const seam = clusters.seam(points, i);
        let found: int = -1;
        for (let k = 0; k < locks.length; k++) {
            if (locks[k].seam == seam) {
                found = k;
            }
        }
        if (found < 0) {
            found = locks.length;
            const lock = new Lock();
            lock.seam = seam;
            locks.push(lock);
        }
        locks[found].members.push(i);
    }
    for (const lock of locks) {
        clusters.analyse(lock);
    }
    while (locks.length < target) {
        let best: int = 0;
        for (let j = 1; j < locks.length; j++) {
            if (locks[j].score > locks[best].score) {
                best = j;
            }
        }
        if (locks[best].score <= 0.0) {
            break;
        }
        locks.push(clusters.split(locks[best]));
    }
    clusters.refine(locks);
    return locks;
}
