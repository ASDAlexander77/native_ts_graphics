// The meshes of erg's creature, made here: armour plates, the hide under them, the mouth and its teeth, the brow, eyes, paddles and the
// tail. Metres: x to the right, y up from the middle of the back, z ahead. Nothing here knows the GPU or the ride.

import { BODY_WIDTH } from "./erg_ride";

export enum Shape { Plate, PlateB, PlateC, SideRight, SideLeft, SideRightB, SideLeftB, Saddle, Nose, Brow, Hide, Tail, PaddleRight, PaddleLeft, Eye, Teeth }
export const SHAPES: int = 16;

/** A vertex: its place, how deep in a seam it is (0 to 1), its normal, and how far along the outline across the
 * body it is, metres. */
export const SHAPE_FLOATS: int = 8;

/** The plates' length, and how far one's middle is behind the last one's. */
export const PLATE_LENGTH = 7.5;
export const PLATE_PITCH = 5.0;
/** The hide's rings overlap. */
export const HIDE_LENGTH = 6.0;
/** The head's two pieces: the mouth begins at the body's front (the nose, in the shapes' names), the brow lies over it. */
const BROW_LENGTH = 7.0;
// (erg_creature.ts puts its middle there)
const BROW_BACK = 6.1;
const PADDLE_LENGTH = 5.0;

const HALF = 0.5 * BODY_WIDTH;
// the right eye's place on the brow: across (as across()), and from its rear to its front
const EYE_ACROSS = 0.66;
const EYE_ALONG = 0.52;
// where the back meets level sand
const SAND_DOWN = -4.0;

function hash(i: int, k: int, seed: int): number {
    const v = Math.sin(i * 127.1 + k * 311.7 + seed * 74.7) * 43758.5453;
    return v - Math.floor(v);
}

// Smooth noise, -1 to 1.
function lumps(x: number, z: number, seed: int): number {
    const i: int = Math.floor(x);
    const k: int = Math.floor(z);
    const u = x - i;
    const v = z - k;
    const a = u * u * (3.0 - 2.0 * u);
    const b = v * v * (3.0 - 2.0 * v);
    const near = hash(i, k, seed) * (1.0 - a) + hash(i + 1, k, seed) * a;
    const far = hash(i, k + 1, seed) * (1.0 - a) + hash(i + 1, k + 1, seed) * a;
    return 2.0 * (near * (1.0 - b) + far * b) - 1.0;
}

function smooth(low: number, high: number, x: number): number {
    const t = Math.max(0.0, Math.min(1.0, (x - low) / (high - low)));
    return t * t * (3.0 - 2.0 * t);
}

// Across the body: x and y at `u` (0: the middle; 1: the widest, at the level of the sand; further: down its side), of a
// back `half` wide to each side and `top` high.
function across(u: number, half: number, top: number, out: number[]) {
    const a = Math.abs(u);
    const s = u < 0.0 ? -1.0 : 1.0;
    if (a <= 1.0) {
        out[0] = u * half;
        out[1] = top + (SAND_DOWN - top) * Math.pow(a, 2.4);
    } else {
        out[0] = s * half * (1.0 - 0.12 * (a - 1.0));
        out[1] = SAND_DOWN - 6.0 * (a - 1.0);
    }
}

// The shield `back` metres behind the front: half its width, and the height of its middle.
function shieldHalf(back: number): number {
    return 7.0 + 2.6 * Math.pow(Math.min(Math.max(back, 0.0) / 9.6, 1.0), 0.8);
}

function shieldTop(back: number): number {
    return -0.1 - 0.4 * Math.pow(Math.max(0.0, 1.0 - back / 8.8), 1.6);
}

// The mouth, from the collar's rear over the lip and down the throat: metres ahead of the nose's middle, half its width and
// height there, and how far down the throat it is.
const MOUTH_AHEAD: number[] = [-3.6, -1.8, 0.0, 1.5, 2.6, 3.3, 3.6, 3.4, 2.7, 1.6, 0.2, -1.4, -3.0, -4.4];
const MOUTH_WIDE: number[] = [8.7, 8.3, 7.8, 7.4, 7.1, 6.7, 6.2, 5.7, 5.3, 4.9, 4.4, 3.8, 3.0, 0.02];
const MOUTH_HIGH: number[] = [4.4, 4.7, 5.0, 5.2, 5.2, 5.0, 4.6, 4.2, 3.9, 3.6, 3.2, 2.7, 2.1, 0.02];
const MOUTH_DEEP: number[] = [0.4, 0.1, 0.0, 0.0, 0.0, 0.1, 0.25, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95, 1.0];
// (its middle, a little under the sand)
export const MOUTH_UP = -4.7;

/** How far a slab stands off the body's outline (up) at (a, b), 0 to 1 across and from its rear to its front. */
type Raised = (a: number, b: number) => number;
/** The body's half width and the height of its back there, `b` from the rear (0) to the front (1). */
type Along = (b: number) => number;

@final
export class Shapes {
    readonly vertices: f32[] = [];
    readonly first: int[] = [];
    readonly count: int[] = [];
    /** Where the right eye is on the brow. */
    readonly eye: number[] = [0.0, 0.0, 0.0];

    private readonly p: number[] = [0.0, 0.0];
    private readonly q: number[] = [0.0, 0.0];

    constructor() {
        const plain: Along = (b) => HALF;
        const level: Along = (b) => 0.0;
        for (let k = 0; k < SHAPES; k++) {
            const begin: int = this.vertices.length / SHAPE_FLOATS;
            this.first.push(begin);
            if (k <= Shape.PlateC) {
                this.slab(-0.52, 0.52, PLATE_LENGTH, 12, 10, 0.6, 10 + k, plain, level, (a, b) => this.plate(a, b, 10 + k));
            } else if (k <= Shape.SideLeftB) {
                const right = k == Shape.SideRight || k == Shape.SideRightB;
                const seed = k <= Shape.SideLeft ? 20 : 21;
                this.slab(right ? 0.42 : -0.42, right ? 1.5 : -1.5, PLATE_LENGTH, 12, 10, 0.6, seed, plain, level,
                    (a, b) => this.plate(a, b, seed) - 0.3);
            } else if (k == Shape.Saddle) {
                this.slab(-0.6, 0.6, PLATE_LENGTH, 24, 16, 0.6, 30, plain, level, (a, b) => {
                    // (flat where the deck stands)
                    const flat = 1.0 - smooth(0.42, 0.75, Math.max(Math.abs(2.0 * a - 1.0) * 1.4, Math.abs(2.0 * b - 1.0) * 0.75));
                    return -flat * SAND_DOWN * Math.pow(0.6 * Math.abs(2.0 * a - 1.0), 2.4) + (1.0 - flat) * (0.6 * this.plate(a, b, 30) - 0.1);
                });
            } else if (k == Shape.Nose) {
                this.mouth();
            } else if (k == Shape.Teeth) {
                // (three rows, each behind and between the last one's)
                this.teeth(7, 34, 2.1, 0.0);
                this.teeth(9, 30, 1.7, 0.5);
                this.teeth(10, 24, 1.3, 0.0);
            } else if (k == Shape.Brow) {
                const half: Along = (b) => shieldHalf(BROW_BACK + BROW_LENGTH * (0.5 - b));
                const top: Along = (b) => shieldTop(BROW_BACK + BROW_LENGTH * (0.5 - b));
                this.slab(-1.45, 1.45, BROW_LENGTH, 58, 24, 1.1, 50, half, top, (a, b) => this.brow(a, b));
                // (the eye sits in its hollow)
                across(EYE_ACROSS, half(EYE_ALONG), top(EYE_ALONG), this.p);
                this.eye[0] = this.p[0];
                this.eye[0] += 0.3;
                this.eye[1] = this.p[1] + 0.15;
                this.eye[2] = BROW_LENGTH * (EYE_ALONG - 0.5);
            } else if (k == Shape.Hide) {
                this.slab(-1.6, 1.6, HIDE_LENGTH, 28, 3, 0.0, 60, plain, level, (a, b) => -0.8);
            } else if (k == Shape.Tail) {
                this.ball(1.0, 1.0, 1.0, 16, 10);
            } else if (k == Shape.Eye) {
                this.ball(1.0, 1.0, 1.0, 16, 10);
            } else {
                this.paddle(k == Shape.PaddleRight ? 1.0 : -1.0);
            }
            this.count.push(<int>(this.vertices.length / SHAPE_FLOATS) - begin);
        }
    }

    // A worn plate: tucked under the one before at its front, raised at its rear, its edges rounded off.
    private plate(a: number, b: number, seed: int): number {
        const side = Math.abs(2.0 * a - 1.0);
        const rounded = 0.35 * Math.pow(side, 6.0) + 0.15 * Math.pow(1.0 - b, 10.0);
        return 0.65 - 1.45 * b + 0.2 * lumps(4.0 * a, 3.0 * b, seed) + 0.09 * lumps(11.0 * a, 8.0 * b, seed + 7) - rounded;
    }

    // The shield's second piece: a ridge along its middle, and at each side a brow over a hollow.
    private brow(a: number, b: number): number {
        const u = 1.45 * Math.abs(2.0 * a - 1.0);
        const along = Math.exp(-16.0 * (b - EYE_ALONG) * (b - EYE_ALONG));
        const over = 0.95 * Math.exp(-6.0 * (b - EYE_ALONG) * (b - EYE_ALONG)) * Math.exp(-90.0 * (u - 0.48) * (u - 0.48));
        const hollow = 1.0 * along * Math.exp(-70.0 * (u - EYE_ACROSS) * (u - EYE_ACROSS));
        return 0.4 + 0.4 * Math.exp(-140.0 * u * u) + over - hollow + 0.18 * lumps(8.0 * a, 4.0 * b, 50) + 0.08 * lumps(23.0 * a, 9.0 * b, 51)
            + 0.15 * (1.0 - b);
    }

    // The collar, the lip and the throat, all in one: rings of places around the way ahead, their ends under the sand.
    private mouth() {
        const around: int = 96;
        const rings: int = MOUTH_AHEAD.length - 1;
        const place: number[] = [];
        const deep: number[] = [];
        const along: number[] = [];
        for (let j = 0; j <= rings; j++) {
            for (let i = 0; i <= around; i++) {
                const a = 2.0 * Math.PI * (1.0 * i / around - 0.5);
                // (the lip is lobed and worn, the throat ribbed)
                const t = Math.exp(-0.25 * (j - 5.0) * (j - 5.0));
                const lobe = Math.abs(Math.sin(5.5 * a));
                const out = 1.0 + t * (0.05 * lobe - 0.03 + 0.03 * lumps(30.0 * i / around, 0.7 * j, 40)) + 0.012 * lumps(50.0 * i / around, 1.3 * j, 41);
                place.push(out * MOUTH_WIDE[j] * Math.sin(a));
                place.push(MOUTH_UP + out * MOUTH_HIGH[j] * Math.cos(a));
                place.push(MOUTH_AHEAD[j] + t * 0.45 * (lobe - 0.6));
                deep.push(MOUTH_DEEP[j]);
                along.push(MOUTH_WIDE[j] * a);
            }
        }
        this.grid(place, deep, along, around, rings, true);
    }

    // A row of teeth on the mouth's ring `ring`, about `length` long, bent towards the throat; `shift`: by how much of a tooth.
    private teeth(ring: int, count: int, length: number, shift: number) {
        const sides: int = 7;
        const parts: int = 6;
        for (let i = 0; i < count; i++) {
            const a = 2.0 * Math.PI * ((i + shift + 0.25 * (hash(i, ring, 70) - 0.5)) / count - 0.5);
            const x = MOUTH_WIDE[ring] * Math.sin(a), y = MOUTH_UP + MOUTH_HIGH[ring] * Math.cos(a);
            // (those under the sand)
            if (y < -5.0) {
                continue;
            }
            const own = length * (0.8 + 0.4 * hash(i, ring, 71));
            // inwards, and along the ring
            const ix = -Math.sin(a), iy = -Math.cos(a);
            const lean = 0.25 * (hash(i, ring, 72) - 0.5);
            let cx = x - 0.3 * ix, cy = y - 0.3 * iy, cz = MOUTH_AHEAD[ring];
            const place: number[] = [];
            const normal: number[] = [];
            for (let j = 0; j <= parts; j++) {
                const t = 1.0 * j / parts;
                // from ahead to back into the throat
                const bend = 0.75 - 1.5 * t;
                const cb = Math.cos(bend), sb = Math.sin(bend);
                const thick = own * 0.16 * Math.pow(1.0 - t, 0.7);
                for (let s = 0; s <= sides; s++) {
                    const e = 2.0 * Math.PI * (s % sides) / sides;
                    // (across the tooth: along the ring, and at right angles to it and to the tooth)
                    const u = Math.cos(e), v = Math.sin(e);
                    const nx = -iy * u - ix * sb * v, ny = ix * u - iy * sb * v, nz = cb * v;
                    place.push(cx + thick * nx);
                    place.push(cy + thick * ny);
                    place.push(cz + thick * nz);
                    normal.push(nx);
                    normal.push(ny);
                    normal.push(nz);
                }
                const step = own / parts;
                cx += step * (cb * ix - lean * iy);
                cy += step * (cb * iy + lean * ix);
                cz += step * sb;
            }
            for (let j = 0; j < parts; j++) {
                for (let s = 0; s < sides; s++) {
                    const p = j * (sides + 1) + s;
                    const q = p + sides + 1;
                    for (const w of [p, p + 1, q, p + 1, q + 1, q]) {
                        this.vertex(place, normal, 3 * w, w >= q ? 1.0 * (j + 1) / parts : 1.0 * j / parts, 0.0);
                    }
                }
            }
        }
    }

    // A slab over the body's outline from u0 to u1 and `length` long, `raised` off it, with a rim `thick` high all around.
    private slab(u0: number, u1: number, length: number, nu: int, nb: int, thick: number, seed: int, half: Along, top: Along, raised: Raised) {
        const place: number[] = [];
        const under: number[] = [];
        const deep: number[] = [];
        const along: number[] = [];
        const p = this.p;
        const q = this.q;
        for (let j = 0; j <= nb; j++) {
            for (let i = 0; i <= nu; i++) {
                const a = 1.0 * i / nu;
                const b = 1.0 * j / nb;
                // (its outline is broken, but for the hide's)
                const rough = thick > 0.0 ? 1.0 : 0.0;
                const edgeB = b < 0.5 ? 1.0 - smooth(0.0, 0.25, b) : smooth(0.75, 1.0, b);
                const u = u0 + (u1 - u0) * a;
                const w = half(b);
                const t = top(b);
                across(u, w, t, p);
                across(u + 0.01, w, t, q);
                const dx = q[0] - p[0];
                const dy = q[1] - p[1];
                const d = Math.sqrt(dx * dx + dy * dy);
                const nx = -dy / d;
                const ny = dx / d;
                const h = raised(a, b);
                const z = length * (b - 0.5) + rough * edgeB * 0.3 * lumps(9.0 * a, 3.0, seed + 3);
                place.push(p[0] + h * nx);
                place.push(p[1] + h * ny);
                place.push(z);
                under.push(p[0] + (h - thick) * nx);
                under.push(p[1] + (h - thick) * ny);
                under.push(z);
                const inside = Math.min(Math.min(a, 1.0 - a) * Math.abs(u1 - u0) * HALF, Math.min(b, 1.0 - b) * length);
                along.push(u * HALF);
                deep.push(thick > 0.0 ? 1.0 - smooth(0.0, 0.7, inside) : 1.0);
            }
        }
        this.grid(place, deep, along, nu, nb, u1 > u0);
        if (thick > 0.0) {
            for (let i = 0; i < nu; i++) {
                this.rim(place, under, i, i + 1, u1 > u0);
                this.rim(place, under, nb * (nu + 1) + i + 1, nb * (nu + 1) + i, u1 > u0);
            }
            for (let j = 0; j < nb; j++) {
                this.rim(place, under, (j + 1) * (nu + 1), j * (nu + 1), u1 > u0);
                this.rim(place, under, j * (nu + 1) + nu, (j + 1) * (nu + 1) + nu, u1 > u0);
            }
        }
    }

    // The top of a slab: (nu + 1) x (nb + 1) places, smooth.
    private grid(place: number[], deep: number[], along: number[], nu: int, nb: int, ahead: boolean) {
        const n: number[] = [];
        for (let i = 0; i < place.length; i++) {
            n.push(0.0);
        }
        const flip = ahead ? 1.0 : -1.0;
        for (let j = 0; j <= nb; j++) {
            for (let i = 0; i <= nu; i++) {
                const l = 3 * (j * (nu + 1) + Math.max(i - 1, 0));
                const r = 3 * (j * (nu + 1) + Math.min(i + 1, nu));
                const o = 3 * (Math.max(j - 1, 0) * (nu + 1) + i);
                const f = 3 * (Math.min(j + 1, nb) * (nu + 1) + i);
                const ax = place[r] - place[l], ay = place[r + 1] - place[l + 1], az = place[r + 2] - place[l + 2];
                const bx = place[f] - place[o], by = place[f + 1] - place[o + 1], bz = place[f + 2] - place[o + 2];
                // (across x ahead points down: ahead x across)
                const x = by * az - bz * ay, y = bz * ax - bx * az, z = bx * ay - by * ax;
                const d = flip / Math.sqrt(x * x + y * y + z * z);
                const at = 3 * (j * (nu + 1) + i);
                n[at] = x * d;
                n[at + 1] = y * d;
                n[at + 2] = z * d;
            }
        }
        for (let j = 0; j < nb; j++) {
            for (let i = 0; i < nu; i++) {
                const a = j * (nu + 1) + i;
                const c = a + nu + 1;
                for (const v of [a, a + 1, c, a + 1, c + 1, c]) {
                    this.vertex(place, n, 3 * v, deep[v], along[v]);
                }
            }
        }
    }

    // A piece of a slab's rim, from place a to place b and down to those under them.
    private rim(place: number[], under: number[], a: int, b: int, ahead: boolean) {
        const p: number[] = [];
        for (const v of [a, b]) {
            for (let k = 0; k < 3; k++) {
                p.push(place[3 * v + k]);
            }
        }
        for (const v of [a, b]) {
            for (let k = 0; k < 3; k++) {
                p.push(under[3 * v + k]);
            }
        }
        const ax = p[3] - p[0], ay = p[4] - p[1], az = p[5] - p[2];
        const bx = p[6] - p[0], by = p[7] - p[1], bz = p[8] - p[2];
        const x = by * az - bz * ay, y = bz * ax - bx * az, z = bx * ay - by * ax;
        const d = (ahead ? -1.0 : 1.0) / Math.max(Math.sqrt(x * x + y * y + z * z), 1e-9);
        const n: number[] = [];
        for (let i = 0; i < 4; i++) {
            n.push(x * d);
            n.push(y * d);
            n.push(z * d);
        }
        for (const v of [0, 1, 2, 1, 3, 2]) {
            this.vertex(p, n, 3 * v, v < 2 ? 0.8 : 1.0, p[3 * v]);
        }
    }

    private vertex(p: number[], n: number[], at: int, deep: number, along: number) {
        const v = this.vertices;
        v.push(<f32>p[at]);
        v.push(<f32>p[at + 1]);
        v.push(<f32>p[at + 2]);
        v.push(<f32>deep);
        v.push(<f32>n[at]);
        v.push(<f32>n[at + 1]);
        v.push(<f32>n[at + 2]);
        v.push(<f32>along);
    }

    // An ellipsoid.
    private ball(rx: number, ry: number, rz: number, around: int, up: int) {
        const p: number[] = [];
        const n: number[] = [];
        for (let j = 0; j <= up; j++) {
            for (let i = 0; i <= around; i++) {
                const a = 2.0 * Math.PI * (i % around) / around;
                const e = Math.PI * j / up;
                const r = j == 0 || j == up ? 0.0 : Math.sin(e);
                const x = r * Math.cos(a), y = Math.cos(e), z = r * Math.sin(a);
                p.push(rx * x);
                p.push(ry * y);
                p.push(rz * z);
                n.push(x);
                n.push(y);
                n.push(z);
            }
        }
        for (let j = 0; j < up; j++) {
            for (let i = 0; i < around; i++) {
                const a = j * (around + 1) + i;
                const c = a + around + 1;
                if (j > 0) {
                    for (const v of [a, a + 1, c + 1]) {
                        this.vertex(p, n, 3 * v, 0.0, p[3 * v]);
                    }
                }
                if (j < up - 1) {
                    for (const v of [a, c + 1, c]) {
                        this.vertex(p, n, 3 * v, 0.0, p[3 * v]);
                    }
                }
            }
        }
    }

    // A paddle, from its joint out to the side `s`: a blade, thick at the joint.
    private paddle(s: number) {
        const along: int = 10;
        const around: int = 8;
        const p: number[] = [];
        const n: number[] = [];
        for (let j = 0; j <= along; j++) {
            const t = 1.0 * j / along;
            const wide = j == along ? 0.0 : 0.55 + 0.75 * Math.sin(Math.PI * Math.pow(t, 0.7));
            const thick = j == along ? 0.0 : 0.38 - 0.26 * t;
            for (let i = 0; i <= around; i++) {
                const a = 2.0 * Math.PI * (i % around) / around;
                p.push(s * PADDLE_LENGTH * t);
                p.push(thick * Math.sin(a) - 0.5 * t * t);
                p.push(wide * Math.cos(a) - 0.9 * t * t);
                const nz = Math.cos(a) * thick, ny = Math.sin(a) * wide;
                const d = Math.max(Math.sqrt(nz * nz + ny * ny), 1e-6);
                n.push(j == along ? s : 0.0);
                n.push(j == along ? 0.0 : ny / d);
                n.push(j == along ? 0.0 : nz / d);
            }
        }
        for (let j = 0; j < along; j++) {
            for (let i = 0; i < around; i++) {
                const a = j * (around + 1) + i;
                const c = a + around + 1;
                for (const v of [a, a + 1, c]) {
                    this.vertex(p, n, 3 * v, 0.3, p[3 * v]);
                }
                if (j < along - 1) {
                    for (const v of [a + 1, c + 1, c]) {
                        this.vertex(p, n, 3 * v, 0.3, p[3 * v]);
                    }
                }
            }
        }
    }
}
