// The smooth surface the creature's back follows: the dunes blurred, so that their edges don't reach the rider, and
// splined, so that its slope and its bend are continuous.

import { duneHeight } from "./erg_dunes";

// The dunes are sampled on this lattice.
const SPACING = 4.0;
// The blur: a Gaussian of this many metres, cut at BLUR_REACH lattice steps (28 m).
const BLUR_SIGMA = 9.0;
const BLUR_REACH: int = 7;

// The blurred lattice is kept in tiles of TILE x TILE points, the tiles in sets by their place, WAYS a set.
const TILE: int = 16;
const SETS_SIDE: int = 8;
const WAYS: int = 4;
const TILES: int = SETS_SIDE * SETS_SIDE * WAYS;
// prepare() looks this many tiles around, 128 m at least: as far as the ride looks ahead.
const AROUND: int = 2;

/** The surface's height and slope anywhere, its lattice cached near where it is asked for. */
@final
export class RideSurface {
    private readonly kernel: number[] = [];
    // the tiles: the place of each, the prepare() it was last used after (0: never filled), its points
    private readonly tileX: int[] = [];
    private readonly tileZ: int[] = [];
    private readonly used: int[] = [];
    private readonly points: number[] = [];
    private clock: int = 1;
    // the tile the last point came from
    private last: int = 0;
    // a tile's samples while it's built: the dunes', then blurred along x
    private readonly samples: number[] = [];
    private readonly rows: number[] = [];
    // the spline's weights at a point, and their derivatives, along x and along z
    private readonly wx: number[] = [0.0, 0.0, 0.0, 0.0];
    private readonly wz: number[] = [0.0, 0.0, 0.0, 0.0];
    private readonly dx: number[] = [0.0, 0.0, 0.0, 0.0];
    private readonly dz: number[] = [0.0, 0.0, 0.0, 0.0];

    constructor() {
        let sum = 0.0;
        for (let i = -BLUR_REACH; i <= BLUR_REACH; i++) {
            const d = SPACING * i / BLUR_SIGMA;
            const w = Math.exp(-0.5 * d * d);
            this.kernel.push(w);
            sum += w;
        }
        for (let i = 0; i < this.kernel.length; i++) {
            this.kernel[i] = this.kernel[i] / sum;
        }
        for (let i = 0; i < TILES; i++) {
            this.tileX.push(0);
            this.tileZ.push(0);
            this.used.push(0);
        }
        for (let i = 0; i < TILES * TILE * TILE; i++) {
            this.points.push(0.0);
        }
        const side = TILE + 2 * BLUR_REACH;
        for (let i = 0; i < side * side; i++) {
            this.samples.push(0.0);
        }
        for (let i = 0; i < side * TILE; i++) {
            this.rows.push(0.0);
        }
    }

    /** The surface's height at (x, z). */
    height(x: number, z: number): number {
        const i = this.weights(x, this.wx, this.dx);
        const j = this.weights(z, this.wz, this.dz);
        return this.sum(i, j, this.wx, this.wz);
    }

    /** Its slope there: dy/dx and dy/dz into `out`. */
    slope(x: number, z: number, out: number[]) {
        const i = this.weights(x, this.wx, this.dx);
        const j = this.weights(z, this.wz, this.dz);
        out[0] = this.sum(i, j, this.dx, this.wz);
        out[1] = this.sum(i, j, this.wx, this.dz);
    }

    /** Builds a missing tile around (x, z), the nearest first; one at most, so that no frame builds several. */
    prepare(x: number, z: number) {
        this.clock++;
        const cx: int = Math.floor(x / (SPACING * TILE));
        const cz: int = Math.floor(z / (SPACING * TILE));
        for (let ring = 0; ring <= AROUND; ring++) {
            for (let j = -ring; j <= ring; j++) {
                for (let i = -ring; i <= ring; i++) {
                    if (Math.max(Math.abs(i), Math.abs(j)) == ring && this.find(cx + i, cz + j) < 0) {
                        this.build(cx + i, cz + j);
                        return;
                    }
                }
            }
        }
    }

    // The uniform cubic B-spline's four weights at `x` and their derivatives; returns the first one's lattice index.
    private weights(x: number, w: number[], d: number[]): int {
        const cell = Math.floor(x / SPACING);
        const t = x / SPACING - cell;
        const s = 1.0 - t;
        w[0] = s * s * s / 6.0;
        w[1] = (3.0 * t * t * t - 6.0 * t * t + 4.0) / 6.0;
        w[2] = (3.0 * s * s * s - 6.0 * s * s + 4.0) / 6.0;
        w[3] = t * t * t / 6.0;
        d[0] = -0.5 * s * s / SPACING;
        d[1] = (1.5 * t * t - 2.0 * t) / SPACING;
        d[2] = (2.0 * s - 1.5 * s * s) / SPACING;
        d[3] = 0.5 * t * t / SPACING;
        const first: int = cell - 1.0;
        return first;
    }

    private sum(i: int, j: int, wx: number[], wz: number[]): number {
        let y = 0.0;
        for (let b = 0; b < 4; b++) {
            let row = 0.0;
            for (let a = 0; a < 4; a++) {
                row += wx[a] * this.point(i + a, j + b);
            }
            y += wz[b] * row;
        }
        return y;
    }

    private point(i: int, j: int): number {
        const x: int = i >> 4;
        const z: int = j >> 4;
        let tile = this.last;
        if (this.used[tile] == 0 || this.tileX[tile] != x || this.tileZ[tile] != z) {
            tile = this.find(x, z);
            if (tile < 0) {
                tile = this.build(x, z);
            }
            this.used[tile] = this.clock;
            this.last = tile;
        }
        return this.points[tile * TILE * TILE + (j & (TILE - 1)) * TILE + (i & (TILE - 1))];
    }

    // The set's first slot for the tile at (x, z).
    private slots(x: int, z: int): int {
        return ((z & (SETS_SIDE - 1)) * SETS_SIDE + (x & (SETS_SIDE - 1))) * WAYS;
    }

    private find(x: int, z: int): int {
        const first = this.slots(x, z);
        for (let i = first; i < first + WAYS; i++) {
            if (this.used[i] != 0 && this.tileX[i] == x && this.tileZ[i] == z) {
                return i;
            }
        }
        return -1;
    }

    // Fills the tile at (x, z), in place of its set's least recently used; returns its slot.
    private build(x: int, z: int): int {
        const first = this.slots(x, z);
        let slot = first;
        for (let i = first + 1; i < first + WAYS; i++) {
            if (this.used[i] < this.used[slot]) {
                slot = i;
            }
        }
        const side = TILE + 2 * BLUR_REACH;
        for (let j = 0; j < side; j++) {
            for (let i = 0; i < side; i++) {
                this.samples[j * side + i] = duneHeight(SPACING * (x * TILE + i - BLUR_REACH), SPACING * (z * TILE + j - BLUR_REACH));
            }
        }
        for (let j = 0; j < side; j++) {
            for (let i = 0; i < TILE; i++) {
                let sum = 0.0;
                for (let k = 0; k <= 2 * BLUR_REACH; k++) {
                    sum += this.kernel[k] * this.samples[j * side + i + k];
                }
                this.rows[j * TILE + i] = sum;
            }
        }
        for (let j = 0; j < TILE; j++) {
            for (let i = 0; i < TILE; i++) {
                let sum = 0.0;
                for (let k = 0; k <= 2 * BLUR_REACH; k++) {
                    sum += this.kernel[k] * this.rows[(j + k) * TILE + i];
                }
                this.points[(slot * TILE + j) * TILE + i] = sum;
            }
        }
        this.tileX[slot] = x;
        this.tileZ[slot] = z;
        this.used[slot] = this.clock;
        return slot;
    }
}
