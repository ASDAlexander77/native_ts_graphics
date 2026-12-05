// The Golden Line's tunnels: the bore. A port of golden-line's src/structures/tunnel.js buildLining
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)): one closed
// brick-and-stone section (drain ledge, walls, vault and floor) swept along the curve at shared stations
// so that it is watertight, shallow stone ribs, refuges, cable runs and oil lamps; and the dark end shown
// to a viewer outside beyond the way out. The portals are golden_line_portal.ts.
//
// The lining writer carries aLine (4: metres from the entrance, metres to the exit, lateral, height above
// the rail) and aPart (1: 0 brickwork, 1 rib, 2 floor, 3 iron, 4 recess, 5 lamp glass, 6 dressed stone,
// 7 drain ledge) per vertex.

import { World, Track, hashFloat, hypot2, toInt32 } from "./golden_line_world";
import { SkWriter, skSin, skCos } from "./golden_line_structkit";

export const TN_HALF_W = 5.0;           // config.js's TUNNEL_HALF_W
export const TN_SPRING = 3.0;           // TUNNEL_SPRING: wall height before the arch starts
export const TN_LAMP_FREE = 100.0;      // metres short of the way out with no oil lamp on the shadow-side wall
export const TN_STRIDE: int = 5;

const TN_LINING_R = TN_HALF_W + 0.035;
const TN_OPEN_BAYS: int = 2;            // bays inside each mouth with no raised walk
const TN_RIB_FREE = 34.0;               // metres short of the way out where the ribs stop
const TN_FLOOR = -0.97;                 // under the toe of the ballast
const TN_LEDGE = -0.6;                  // the platelayers' walk over the drain
const TN_KERB = 2.84;                   // its kerb stands just over the toe of the ballast
const TN_OVER = 0.06;                   // how far the floor runs past the cut

/** The bore's meshes: the lining in pieces (the original's order), and the dark end. */
@final
export class LiningBuild {
    pieces: SkWriter[] = [];
    end: SkWriter = new SkWriter(TN_STRIDE);
}

/** The walls and vault from one ledge over to the other, at radius r: (u, v) pairs. */
function tnProfile(r: number): number[] {
    const pts: number[] = [r, TN_LEDGE, r, 0.6, r, 1.8, r, TN_SPRING];
    const N: int = 24;
    for (let i = 1; i <= N; i++) {
        const t = (i / N) * Math.PI;
        pts.push(r * skCos(t));
        pts.push(TN_SPRING + r * skSin(t));
    }
    pts.push(-r);
    pts.push(1.8);
    pts.push(-r);
    pts.push(0.6);
    pts.push(-r);
    pts.push(TN_LEDGE);
    return pts;
}

/** The inward normal of the section at (u, v), appended to out. */
function tnInward(u: number, v: number, out: number[]): void {
    if (v <= TN_SPRING + 1e-3) {
        out.push(u > 0.0 ? -1.0 : 1.0);
        out.push(0.0);
        out.push(0.0);
        return;
    }
    let l = hypot2(u, v - TN_SPRING);
    if (l == 0.0) {
        l = 1.0;
    }
    out.push(-u / l);
    out.push(-(v - TN_SPRING) / l);
    out.push(0.0);
}

@final
class LiningBuilder {
    private world: Shared<World>;
    private a: number;
    private b: number;
    private zRef: number;
    private out = new LiningBuild();
    private slab: int = 0;

    constructor(world: Shared<World>, a: number, b: number, zRef: number) {
        this.world = world;
        this.a = a;
        this.b = b;
        this.zRef = zRef;
        this.out.pieces.push(new SkWriter(TN_STRIDE));
    }

    /** The writer being filled: the last piece. */
    @lends("this")
    private get w(): SkWriter {
        return this.out.pieces[this.out.pieces.length - 1];
    }

    private P(track: Track, u: number, v: number, z: number, out: number[]): void {
        out.push(track.X(z) + u);
        out.push(track.Y(z) + v);
        out.push(z - this.zRef);
    }

    /** Quad from four (u, v, z) corners. normal: 3 or 12. uvs: 8, or empty for (z - a, v). */
    private quad(c: number[], normal: number[], part: number, uvs: number[]): void {
        const track = this.world.value.track;
        const w = this.w;
        w.cur[4] = part;
        const pts: number[] = [];
        for (let i = 0; i < 4; i++) {
            this.P(track, c[i * 3], c[i * 3 + 1], c[i * 3 + 2], pts);
        }
        const values: number[] = [];
        for (let i = 0; i < 4; i++) {
            const u = c[i * 3], v = c[i * 3 + 1], z = c[i * 3 + 2];
            values.push(z - this.a);
            values.push(this.b - z);
            values.push(u);
            values.push(v);
            values.push(part);
        }
        if (uvs.length > 0) {
            w.quad(pts, normal, uvs, values);
            return;
        }
        const uv: number[] = [];
        for (let i = 0; i < 4; i++) {
            uv.push(c[i * 3 + 2] - this.a);
            uv.push(c[i * 3 + 1]);
        }
        w.quad(pts, normal, uv, values);
    }

    private sweepRing(r: number, z0: number, z1: number, part: number): void {
        const pts = tnProfile(r);
        const count: int = pts.length / 2;
        let arc = 0.0;
        const a = this.a;
        for (let i = 0; i < count - 1; i++) {
            const u0 = pts[i * 2], v0 = pts[i * 2 + 1], u1 = pts[i * 2 + 2], v1 = pts[i * 2 + 3];
            const len = hypot2(u1 - u0, v1 - v0);
            const n0: number[] = [];
            tnInward(u0, v0, n0);
            const n1: number[] = [];
            tnInward(u1, v1, n1);
            const wall = Math.abs(u1 - u0) < 1e-4;
            const nax = wall ? (u0 > 0.0 ? -1.0 : 1.0) : n0[0], nay = wall ? 0.0 : n0[1], naz = wall ? 0.0 : n0[2];
            const nbx = wall ? nax : n1[0], nby = wall ? nay : n1[1], nbz = wall ? naz : n1[2];
            this.quad([u0, v0, z0, u1, v1, z0, u1, v1, z1, u0, v0, z1],
                [nax, nay, naz, nbx, nby, nbz, nbx, nby, nbz, nax, nay, naz], part,
                [z0 - a, arc, z0 - a, arc + len, z1 - a, arc + len, z1 - a, arc]);
            arc += len;
        }
    }

    private flat(z0: number, z1: number, p0u: number, p0v: number, p1u: number, p1v: number, nx: number, ny: number, nz: number,
        part: number, v0: number, v1: number): void {
        const a = this.a;
        this.quad([p0u, p0v, z0, p1u, p1v, z0, p1u, p1v, z1, p0u, p0v, z1], [nx, ny, nz], part,
            [z0 - a, v0, z0 - a, v1, z1 - a, v1, z1 - a, v0]);
    }

    /** Floor, kerbs and ledges between two stations; `open`: the bays inside each mouth (no ledge). */
    private sweepInvert(z0: number, z1: number, open: boolean): void {
        const R = TN_LINING_R;
        if (open) {
            this.flat(z0, z1, -R, TN_FLOOR, R, TN_FLOOR, 0.0, 1.0, 0.0, 2.0, -R, R);
            for (let k = 0; k < 2; k++) {
                const s = k == 0 ? -1.0 : 1.0;
                this.flat(z0, z1, s * R, TN_FLOOR, s * R, TN_LEDGE, -s, 0.0, 0.0, 0.0, 0.0, TN_LEDGE - TN_FLOOR);
            }
            return;
        }
        this.flat(z0, z1, -TN_KERB, TN_FLOOR, TN_KERB, TN_FLOOR, 0.0, 1.0, 0.0, 2.0, -TN_KERB, TN_KERB);
        for (let k = 0; k < 2; k++) {
            const s = k == 0 ? -1.0 : 1.0;
            this.flat(z0, z1, s * TN_KERB, TN_FLOOR, s * TN_KERB, TN_LEDGE - 0.07, -s, 0.0, 0.0, 7.0, 0.0, 0.3);
            this.flat(z0, z1, s * TN_KERB, TN_LEDGE - 0.07, s * (TN_KERB + 0.07), TN_LEDGE, -s * 0.7, 0.7, 0.0, 7.0, 0.3, 0.4);
            this.flat(z0, z1, s * (TN_KERB + 0.07), TN_LEDGE, s * R, TN_LEDGE, 0.0, 1.0, 0.0, 2.0, 0.4, 0.4 + R - TN_KERB - 0.07);
        }
    }

    private lay(): number {
        this.slab++;
        return hashFloat(this.slab, 29, toInt32(this.zRef) & 0xffff);
    }

    build(): LiningBuild {
        const a = this.a, b = this.b;
        const R = TN_LINING_R;
        // the section, stationed closely enough to follow the curve; walls and invert share every station inside
        const z0 = a + 0.6, z1 = b - 0.6;
        const steps: int = Math.ceil((z1 - z0) / 2.5);
        for (let i = 0; i < steps; i++) {
            const sa = z0 + ((z1 - z0) * i) / steps, sb = z0 + ((z1 - z0) * (i + 1)) / steps;
            this.sweepRing(R, sa, sb, 0.0);
            this.sweepInvert(sa, sb, i < TN_OPEN_BAYS || i >= steps - TN_OPEN_BAYS);
            if (i == steps >> 1) {
                this.out.pieces.push(new SkWriter(TN_STRIDE));
            }
        }
        const stOpen = z0 + ((z1 - z0) * TN_OPEN_BAYS) / steps;
        const stClose = z0 + ((z1 - z0) * (steps - TN_OPEN_BAYS)) / steps;
        for (let k = 0; k < 2; k++) {
            const s = k == 0 ? -1.0 : 1.0;
            // (they stop short of each mouth: seen from outside in the sun, flags at the threshold read as a plank deck)
            let n: int = 0;
            for (let z = stOpen + 0.05; z < stClose - 0.4; n++) {
                const length = 0.55 + this.lay() * 0.75;
                const end = Math.min(stClose - 0.03, z + length);
                const inner = TN_KERB + 0.09 + this.lay() * 0.07;
                const outer = R - 0.12 - this.lay() * this.lay() * 0.5;
                const rise = 0.018 + this.lay() * 0.045;
                const tip = (this.lay() - 0.5) * 0.024;
                // v carries which flag this is, so each takes its own tone
                const id = (n * 2 + (s > 0.0 ? 1 : 0)) * 10 + 1;
                const z0f = z + 0.016, z1f = end - 0.016;
                const y = TN_LEDGE + rise;
                this.quad([s * inner, y + tip, z0f, s * outer, y + -tip, z0f, s * outer, y + -tip * 0.4, z1f, s * inner, y + tip * 0.6, z1f],
                    [0.0, 1.0, 0.0], 7.0, [z0f - a, id, z0f - a, id + 1.6, z1f - a, id + 1.6, z1f - a, id]);
                for (let e = 0; e < 4; e++) {
                    // the four sides: (p, q, normal)
                    const pu = e == 0 ? inner : e == 1 ? outer : e == 2 ? outer : inner;
                    const pz = e == 0 ? z0f : e == 1 ? z1f : e == 2 ? z0f : z1f;
                    const pt = e == 0 ? tip : e == 1 ? -tip * 0.4 : e == 2 ? -tip : tip * 0.6;
                    const qu = e == 0 ? inner : e == 1 ? outer : e == 2 ? inner : outer;
                    const qz = e == 0 ? z1f : e == 1 ? z0f : e == 2 ? z0f : z1f;
                    const qt = e == 0 ? tip * 0.6 : e == 1 ? -tip : e == 2 ? tip : -tip * 0.4;
                    const nx = e == 0 ? -s : e == 1 ? s : 0.0;
                    const nz = e == 2 ? -1.0 : e == 3 ? 1.0 : 0.0;
                    this.quad([s * pu, TN_LEDGE, pz, s * qu, TN_LEDGE, qz, s * qu, TN_LEDGE + rise + qt, qz, s * pu, TN_LEDGE + rise + pt, pz],
                        [nx, 0.4, nz], 7.0, [pz - a, id, qz - a, id, qz - a, id + 0.1, pz - a, id + 0.1]);
                }
                z = end;
            }
        }

        // the invert ends flush with the cut at both portals, where the open ground takes over, and is closed off
        this.sweepInvert(a - TN_OVER, z0, true);
        this.sweepInvert(z1, b + TN_OVER, true);
        // where the walk begins its end is closed, in the dark of a recess
        for (let e = 0; e < 2; e++) {
            const z = e == 0 ? stOpen : stClose;
            const dir = e == 0 ? -1.0 : 1.0;
            for (let k = 0; k < 2; k++) {
                const s = k == 0 ? -1.0 : 1.0;
                this.quad([s * TN_KERB, TN_FLOOR, z, s * R, TN_FLOOR, z, s * R, TN_LEDGE - 0.07, z, s * TN_KERB, TN_LEDGE - 0.07, z],
                    [0.0, 0.0, dir], 4.0, [TN_KERB, 0.0, R, 0.0, R, 0.3, TN_KERB, 0.3]);
                this.quad([s * TN_KERB, TN_LEDGE - 0.07, z, s * R, TN_LEDGE - 0.07, z, s * R, TN_LEDGE, z, s * (TN_KERB + 0.07), TN_LEDGE, z],
                    [0.0, 0.0, dir], 4.0, [TN_KERB, 0.3, R, 0.3, R, 0.37, TN_KERB, 0.37]);
            }
        }

        // shallow stone ribs every 12 m, chamfered front and back
        const RIB = R - 0.15, HALF = 0.36, CHAMFER = 0.17;
        const outerP = tnProfile(R), innerP = tnProfile(RIB);
        const pc: int = innerP.length / 2;
        for (let z = a + 7.0; z < b - TN_RIB_FREE; z += 12.0) {
            let arc = 0.0;
            for (let i = 0; i < pc - 1; i++) {
                const len = hypot2(innerP[i * 2 + 2] - innerP[i * 2], innerP[i * 2 + 3] - innerP[i * 2 + 1]);
                this.ribStrip(outerP, z - HALF, innerP, z - HALF + CHAMFER, -(R - RIB), innerP, i, arc, len, CHAMFER);
                this.ribStrip(innerP, z - HALF + CHAMFER, innerP, z + HALF - CHAMFER, 0.0, innerP, i, arc, len, CHAMFER);
                this.ribStrip(innerP, z + HALF - CHAMFER, outerP, z + HALF, R - RIB, innerP, i, arc, len, CHAMFER);
                arc += len;
            }
        }

        // refuges (manholes) for the platelayers
        let side = 1.0;
        const ref: number[] = [-0.8, TN_LEDGE, -0.8, 1.35, -0.62, 1.75, -0.32, 2.0, 0.0, 2.1, 0.32, 2.0, 0.62, 1.75, 0.8, 1.35, 0.8, TN_LEDGE];
        for (let z = a + 13.0; z < b - 9.0; z += 18.0) {
            side = -side;
            const u = side * (R - 0.012);
            const track = this.world.value.track;
            const w = this.w;
            w.cur[4] = 4.0;
            const pts: number[] = [];
            const uvs: number[] = [];
            const vals: number[] = [];
            for (let i = 0; i < 9; i++) {
                const dz = ref[i * 2], v = ref[i * 2 + 1];
                this.P(track, u, v, z + dz, pts);
                uvs.push(z + dz - a);
                uvs.push(v);
                vals.push(z + dz - a);
                vals.push(b - (z + dz));
                vals.push(u);
                vals.push(v);
                vals.push(4.0);
            }
            w.polyVals(pts, -side, 0.0, 0.0, uvs, vals);
            for (let i = 0; i < 8; i++) {
                const za = ref[i * 2], va = ref[i * 2 + 1], zb = ref[i * 2 + 2], vb = ref[i * 2 + 3];
                const grow = 1.22;
                const face = side * (R - 0.07);
                this.quad([face, va, z + za, face, vb, z + zb, face, tnLift(vb), z + zb * grow, face, tnLift(va), z + za * grow],
                    [-side, 0.0, 0.0], 6.0, []);
                this.quad([face, va, z + za, face, vb, z + zb, u, vb, z + zb, u, va, z + za], [0.0, -1.0, 0.0], 6.0, []);
            }
        }

        // cable runs along both walls: long lines of reflected light that give the ride its speed
        for (let k = 0; k < 4; k++) {
            const s = k < 2 ? -1.0 : 1.0;
            const v = k == 0 ? 1.02 : k == 1 ? 1.26 : k == 2 ? 0.86 : 3.85;
            const r = k == 0 ? 0.05 : k == 1 ? 0.035 : k == 2 ? 0.06 : 0.03;
            const uu = s * (R - 0.22);   // carried clear of the ribs, so the runs never break
            for (let z = a + 1.2; z < b - 1.2; z += 3.0) {
                const zn = Math.min(b - 1.2, z + 3.0);
                this.quad([uu - s * r, v - r, z, uu - s * r, v + r, z, uu - s * r, v + r, zn, uu - s * r, v - r, zn], [-s, 0.0, 0.0], 3.0, []);
                this.quad([uu - s * r, v + r, z, uu + s * r, v + r, z, uu + s * r, v + r, zn, uu - s * r, v + r, zn], [0.0, 1.0, 0.0], 3.0, []);
                this.quad([uu - s * r, v - r, z, uu + s * r, v - r, z, uu + s * r, v - r, zn, uu - s * r, v - r, zn], [0.0, -1.0, 0.0], 3.0, []);
                this.quad([s * R, v - 0.03, z, uu - s * r, v - 0.03, z, uu - s * r, v + 0.03, z, s * R, v + 0.03, z], [0.0, 0.0, 1.0], 3.0, []);
            }
        }

        // oil lamps, placed where the lining shader puts their light
        for (let k = 0; ; k++) {
            const z = a + 18.0 + 36.0 * k;
            if (z > b - 5.0) {
                break;
            }
            const s = k % 2 != 0 ? 1.0 : -1.0;
            if (s < 0.0 && b - z < TN_LAMP_FREE) {
                continue;   // one lamp near the mouth is plenty from outside
            }
            const u = s * 4.72;
            this.box(u - 0.052, u + 0.052, 2.47, 2.65, z - 0.052, z + 0.052, 5.0);
            this.box(u - 0.1, u + 0.1, 2.65, 2.72, z - 0.1, z + 0.1, 3.0);
            this.box(u - 0.075, u + 0.075, 2.41, 2.47, z - 0.075, z + 0.075, 3.0);
            for (let i = 0; i < 2; i++) {
                const du = i == 0 ? -0.062 : 0.062;
                for (let j = 0; j < 2; j++) {
                    const dz = j == 0 ? -0.062 : 0.062;
                    this.box(u + du - 0.007, u + du + 0.007, 2.47, 2.65, z + dz - 0.007, z + dz + 0.007, 3.0);
                }
            }
            this.box(u - 0.064, u + 0.064, 2.555, 2.568, z - 0.064, z + 0.064, 3.0);
            this.box(Math.min(u, s * R), Math.max(u, s * R), 2.74, 2.79, z - 0.02, z + 0.02, 3.0);
        }

        // A dark end to the bore, shown only to a viewer outside beyond the way out.
        const prof = tnProfile(R);
        const sec: number[] = [R, TN_FLOOR];
        for (let i = 3; i < prof.length / 2 - 3; i++) {
            sec.push(prof[i * 2]);
            sec.push(prof[i * 2 + 1]);
        }
        sec.push(-R);
        sec.push(TN_FLOOR);
        const track = this.world.value.track;
        const zEnd = a + 9.0;
        const pts: number[] = [];
        const vals: number[] = [];
        const n: int = sec.length / 2;
        for (let i = 0; i < n; i++) {
            this.P(track, sec[i * 2], sec[i * 2 + 1], zEnd, pts);
            vals.push(120.0);
            vals.push(120.0);
            vals.push(sec[i * 2]);
            vals.push(sec[i * 2 + 1]);
            vals.push(2.0);
        }
        this.out.end.polyVals(pts, 0.0, 0.0, 1.0, sec, vals);
        return tnTake(this.out);
    }

    private ribStrip(from: number[], zf: number, to: number[], zt: number, tilt: number, inner: number[], i: int, arc: number,
        len: number, chamfer: number): void {
        const n: number[] = [];
        for (let k = i; k <= i + 1; k++) {
            const m: number[] = [];
            tnInward(inner[k * 2], inner[k * 2 + 1], m);
            if (tilt != 0.0) {
                const l = hypot2(chamfer, tilt);
                n.push((m[0] * chamfer) / l);
                n.push((m[1] * chamfer) / l);
                n.push(tilt / l);
            } else {
                n.push(m[0]);
                n.push(m[1]);
                n.push(0.0);
            }
        }
        const a = this.a;
        this.quad([from[i * 2], from[i * 2 + 1], zf, from[i * 2 + 2], from[i * 2 + 3], zf, to[i * 2 + 2], to[i * 2 + 3], zt, to[i * 2], to[i * 2 + 1], zt],
            [n[0], n[1], n[2], n[3], n[4], n[5], n[3], n[4], n[5], n[0], n[1], n[2]], 1.0,
            [zf - a, arc, zf - a, arc + len, zt - a, arc + len, zt - a, arc]);
    }

    private box(u0: number, u1: number, v0: number, v1: number, za: number, zb: number, part: number): void {
        this.quad([u0, v0, za, u1, v0, za, u1, v1, za, u0, v1, za], [0.0, 0.0, -1.0], part, []);
        this.quad([u0, v0, zb, u1, v0, zb, u1, v1, zb, u0, v1, zb], [0.0, 0.0, 1.0], part, []);
        this.quad([u0, v0, za, u0, v0, zb, u0, v1, zb, u0, v1, za], [-1.0, 0.0, 0.0], part, []);
        this.quad([u1, v0, za, u1, v0, zb, u1, v1, zb, u1, v1, za], [1.0, 0.0, 0.0], part, []);
        this.quad([u0, v1, za, u1, v1, za, u1, v1, zb, u0, v1, zb], [0.0, 1.0, 0.0], 3.0, []);
        this.quad([u0, v0, za, u1, v0, za, u1, v0, zb, u0, v0, zb], [0.0, -1.0, 0.0], 3.0, []);
    }
}

function tnLift(v: number): number {
    return v > 0.0 ? v * 1.0 + (v > 1.2 ? 0.2 : 0.0) : v;
}

/** The finished build, moved out of its builder. */
function tnTake(out: LiningBuild): LiningBuild {
    const r = new LiningBuild();
    while (out.pieces.length > 0) {
        r.pieces.push(out.pieces.shift());
    }
    const end = r.end;
    const src = out.end;
    for (const v of src.p) end.p.push(v);
    for (const v of src.n) end.n.push(v);
    for (const v of src.u) end.u.push(v);
    for (const v of src.x) end.x.push(v);
    for (const v of src.idx) end.idx.push(v);
    end.count = src.count;
    return r;
}

/** Builds the bore of the tunnel from a (the entrance) to b (the way out), at zRef. */
export function buildLining(world: Shared<World>, a: number, b: number, zRef: number): LiningBuild {
    return new LiningBuilder(world, a, b, zRef).build();
}
