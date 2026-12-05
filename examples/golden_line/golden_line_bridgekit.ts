// The Golden Line's bridges: the shared masonry grammar. A port of golden-line's
// src/structures/bridgekit.js (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026
// Prasenjit (StarKnightt)). Everything is authored along the curving line in (arc length s, lateral d,
// height y above the rail) and bent onto the track as it is written.
//
// The masonry writer carries aStone (4: metres below the ledge above, metres above the ground below,
// occlusion, soot) and aWall (3: warmth, horizon tangent, part) per vertex. Frames of the line are cached
// by s rounded to 5 mm, as the original's are: the first s to reach a key fixes its frame, so the calls
// keep the original's order.

import { World, hypot2, hashFloat } from "./golden_line_world";
import { SkWriter, SkLine, skLineAt, skHorizonTan, skSin, skCos, skAsin } from "./golden_line_structkit";

export const BK_DECK = -0.80;
export const BK_STRING_BOTTOM = -1.12;
export const BK_STRIDE: int = 7;

// how the ground below a part is found: the ground under the line, or the water's level
export const BK_BASE_GROUND: int = 0;
export const BK_BASE_WATER: int = 1;

// block's skip flags
export const BK_SKIP_TOP: int = 1;
export const BK_SKIP_BOTTOM: int = 2;
export const BK_SKIP_D0: int = 4;
export const BK_SKIP_D1: int = 8;
export const BK_SKIP_S0: int = 16;
export const BK_SKIP_S1: int = 32;

const BK_KEYS: int = 12;

/** The per-vertex data options of the original's data(): { ledge, base, ao, soot, part }. */
@final
export class BkOpt {
    ledge = BK_STRING_BOTTOM;
    base = -200.0;
    ao = 1.0;
    soot = 0.0;
    part = 0.0;

    copy(): BkOpt {
        const o = new BkOpt();
        o.ledge = this.ledge;
        o.base = this.base;
        o.ao = this.ao;
        o.soot = this.soot;
        o.part = this.part;
        return o;
    }

    withPart(part: number): BkOpt {
        const o = this.copy();
        o.part = part;
        return o;
    }

    withAo(ao: number): BkOpt {
        const o = this.copy();
        o.ao = ao;
        return o;
    }
}

export function bkOpt(ledge: number, base: number, ao: number, soot: number, part: number): BkOpt {
    const o = new BkOpt();
    o.ledge = ledge;
    o.base = base;
    o.ao = ao;
    o.soot = soot;
    o.part = part;
    return o;
}

/** A block's top or bottom: stations s0..s1, laterals d0..d1, at height y. */
@final
export class BkRect {
    s0: number;
    s1: number;
    d0: number;
    d1: number;
    y: number;

    constructor(s0: number, s1: number, d0: number, d1: number, y: number) {
        this.s0 = s0;
        this.s1 = s1;
        this.d0 = d0;
        this.d1 = d1;
        this.y = y;
    }
}

/** createBridgeContext: the frame of the line along a bridge and the faces written in it. */
@final
export class BridgeKit {
    s0: number;
    s1: number;
    zRef: number;
    warmth: number;
    private world: Shared<World>;
    // the frame cache: key = round(s * 200) -> slot in the arrays below (open addressing)
    private keys: int[] = [];
    private slots: int[] = [];
    private used: boolean[] = [];
    private mask: int = 0;
    private count: int = 0;
    private fx: number[] = [];
    private fy: number[] = [];
    private fz: number[] = [];
    private fsx: number[] = [];
    private fsz: number[] = [];
    private line = new SkLine();
    // the skyline toward the sun at deck level and down in the valley, along the bridge
    private deckH: number[] = [];
    private lowH: number[] = [];
    private lowY: number[] = [];

    constructor(world: Shared<World>, zRef: number, warmth: number, s0: number, s1: number) {
        this.world = world;
        this.zRef = zRef;
        this.warmth = warmth;
        this.s0 = s0;
        this.s1 = s1;
        this.resize(4096);
        const terrain = this.world.value.terrain;
        for (let k = 0; k <= BK_KEYS; k++) {
            const s = s0 + ((s1 - s0) * k) / BK_KEYS;
            const f = this.frame(s);
            const g = Math.min(this.ground(s, 0.0), -6.0);
            this.deckH.push(skHorizonTan(terrain, this.fx[f], this.fy[f], this.fz[f]));
            this.lowH.push(skHorizonTan(terrain, this.fx[f], this.fy[f] + g, this.fz[f]));
            this.lowY.push(g);
        }
    }

    private resize(n: int): void {
        const keys = this.keys;
        const slots = this.slots;
        const used = this.used;
        this.keys = [];
        this.slots = [];
        this.used = [];
        this.mask = n - 1;
        for (let i = 0; i < n; i++) {
            this.keys.push(0);
            this.slots.push(0);
            this.used.push(false);
        }
        for (let i = 0; i < used.length; i++) {
            if (used[i]) {
                const at = this.probe(keys[i]);
                this.used[at] = true;
                this.keys[at] = keys[i];
                this.slots[at] = slots[i];
            }
        }
    }

    private probe(key: int): int {
        let i: int = Math.imul(key, -1640531535) & this.mask;
        while (this.used[i] && this.keys[i] != key) {
            i = (i + 1) & this.mask;
        }
        return i;
    }

    /** The slot of the line's frame at arc length s (cached: thousands of vertices share a few hundred stations). */
    frame(s: number): int {
        const key: int = Math.floor(s * 200.0 + 0.5);
        let at = this.probe(key);
        if (this.used[at]) {
            return this.slots[at];
        }
        if ((this.count + 1) * 2 > this.mask) {
            this.resize((this.mask + 1) * 2);
            at = this.probe(key);
        }
        const world = this.world.value;
        const z = world.track.zOfS(s);
        skLineAt(world.track, z, this.line);
        const slot = this.fx.length;
        this.fx.push(this.line.x);
        this.fy.push(this.line.y);
        this.fz.push(this.line.z);
        this.fsx.push(this.line.sx);
        this.fsz.push(this.line.sz);
        this.used[at] = true;
        this.keys[at] = key;
        this.slots[at] = slot;
        this.count++;
        return slot;
    }

    fX(f: int): number {
        return this.fx[f];
    }
    fY(f: int): number {
        return this.fy[f];
    }
    fZ(f: int): number {
        return this.fz[f];
    }
    fSx(f: int): number {
        return this.fsx[f];
    }
    fSz(f: int): number {
        return this.fsz[f];
    }

    /** Local mesh coordinates of (s, d, y), appended to out. */
    P(s: number, d: number, y: number, out: number[]): void {
        const f = this.frame(s);
        out.push(this.fx[f] + this.fsx[f] * d);
        out.push(this.fy[f] + y);
        out.push(this.fz[f] - this.zRef + this.fsz[f] * d);
    }

    /** Outward unit normal sideways at s, appended to out. */
    side(s: number, sign: number, up: number, out: number[]): void {
        const f = this.frame(s);
        const l = hypot2(1.0, up);
        out.push((this.fsx[f] * sign) / l);
        out.push(up / l);
        out.push((this.fsz[f] * sign) / l);
    }

    /** Outward unit normal along the line at s, appended to out. */
    along(s: number, sign: number, up: number, out: number[]): void {
        const f = this.frame(s);
        const l = hypot2(1.0, up);
        out.push((-this.fsz[f] * sign) / l);
        out.push(up / l);
        out.push((this.fsx[f] * sign) / l);
    }

    /** Ground height relative to the rail at (s, d). */
    ground(s: number, d: number): number {
        const f = this.frame(s);
        return this.world.value.terrain.height(this.fx[f] + this.fsx[f] * d, this.fz[f] + this.fsz[f] * d, true) - this.fy[f];
    }

    horizon(s: number, y: number): number {
        const u = Math.min(BK_KEYS - 0.001, Math.max(0.0, ((s - this.s0) / (this.s1 - this.s0)) * BK_KEYS));
        const k: int = Math.floor(u);
        const t = u - k;
        const top = this.deckH[k] + (this.deckH[k + 1] - this.deckH[k]) * t;
        const bot = this.lowH[k] + (this.lowH[k + 1] - this.lowH[k]) * t;
        const floor = this.lowY[k] + (this.lowY[k + 1] - this.lowY[k]) * t;
        const h = Math.min(1.0, Math.max(0.0, y / floor));
        return top + (bot - top) * h;
    }

    makeWriter(): SkWriter {
        return new SkWriter(BK_STRIDE);
    }

    /** Per-vertex data, appended to out: aStone then aWall. */
    data(s: number, y: number, o: BkOpt, out: number[]): void {
        out.push(Math.max(0.0, o.ledge - y));
        out.push(Math.max(0.0, y - o.base));
        out.push(o.ao);
        out.push(o.soot);
        out.push(this.warmth);
        out.push(this.horizon(s, y));
        out.push(o.part);
    }

    /**
     * Quad from four (s, d, y) corners (c: 12). normal: 3 (one local vector) or 12 (one per corner). opts: 1
     * or 4. uvs: 8, or empty for (distance along the bridge or across it, height).
     */
    face(w: SkWriter, c: number[], normal: number[], opts: BkOpt[], uvs: number[]): void {
        const points: number[] = [];
        for (let i = 0; i < 4; i++) {
            this.P(c[i * 3], c[i * 3 + 1], c[i * 3 + 2], points);
        }
        const vals: number[] = [];
        for (let i = 0; i < 4; i++) {
            this.data(c[i * 3], c[i * 3 + 2], opts.length == 4 ? opts[i] : opts[0], vals);
        }
        if (uvs.length > 0) {
            w.quad(points, normal, uvs, vals);
            return;
        }
        const uv: number[] = [];
        {
            for (let i = 0; i < 4; i++) {
                const s = c[i * 3], d = c[i * 3 + 1], y = c[i * 3 + 2];
                const o = normal.length == 12 ? i * 3 : 0;
                if (Math.abs(normal[o + 1]) > 0.72) {
                    uv.push(s - this.s0);
                    uv.push(d);
                    continue;
                }
                const f = this.frame(s);
                const lateral = Math.abs(normal[o] * this.fsx[f] + normal[o + 2] * this.fsz[f]);
                uv.push(lateral > 0.7 ? s - this.s0 : d + (s - this.s0) * 0.001);
                uv.push(y);
            }
        }
        w.quad(points, normal, uv, vals);
    }

    /**
     * Sweep a (d, y) profile (2 per point) along s on one side (sign), from the inner foot round to the outer;
     * each segment is flat shaded. parts: one per segment, or empty for opts.part.
     */
    sweep(w: SkWriter, sFrom: number, sTo: number, step: number, sign: number, profile: number[], opts: BkOpt, parts: number[]): void {
        const n: int = Math.max(1, Math.ceil((sTo - sFrom) / step));
        const count: int = profile.length / 2;
        let cd = 0.0;
        let cy = 0.0;
        for (let i = 0; i < count; i++) {
            cd = cd + profile[i * 2];
        }
        cd = cd / count;
        for (let i = 0; i < count; i++) {
            cy = cy + profile[i * 2 + 1];
        }
        cy = cy / count;
        for (let i = 0; i < count - 1; i++) {
            const d0 = profile[i * 2], y0 = profile[i * 2 + 1], d1 = profile[i * 2 + 2], y1 = profile[i * 2 + 3];
            let nd = y1 - y0;
            let ny = -(d1 - d0);
            let l = hypot2(nd, ny);
            if (l == 0.0) {
                l = 1.0;
            }
            nd /= l;
            ny /= l;
            if (nd * ((d0 + d1) / 2.0 - cd) + ny * ((y0 + y1) / 2.0 - cy) < 0.0) {
                nd = -nd;
                ny = -ny;
            }
            const o = opts.withPart(parts.length > 0 ? parts[i] : opts.part);
            const os: BkOpt[] = [o];
            for (let k = 0; k < n; k++) {
                const a = sFrom + ((sTo - sFrom) * k) / n, b = sFrom + ((sTo - sFrom) * (k + 1)) / n;
                const fa = this.frame(a), fb = this.frame(b);
                const nax = this.fsx[fa] * nd * sign, naz = this.fsz[fa] * nd * sign;
                const nbx = this.fsx[fb] * nd * sign, nbz = this.fsz[fb] * nd * sign;
                const flat = Math.abs(ny) > 0.72;
                const v0 = flat ? d0 * sign : y0, v1 = flat ? d1 * sign : y1;
                this.face(w, [a, d0 * sign, y0, b, d0 * sign, y0, b, d1 * sign, y1, a, d1 * sign, y1],
                    [nax, ny, naz, nbx, ny, nbz, nbx, ny, nbz, nax, ny, naz], os,
                    [a - this.s0, v0, b - this.s0, v0, b - this.s0, v1, a - this.s0, v1]);
            }
        }
    }

    /** End cap of a swept profile at s, facing along the line. */
    cap(w: SkWriter, s: number, sign: number, profile: number[], dir: number, opts: BkOpt): void {
        const count: int = profile.length / 2;
        const pts: number[] = [];
        for (let i = 0; i < count; i++) {
            this.P(s, profile[i * 2] * sign, profile[i * 2 + 1], pts);
        }
        const vals: number[] = [];
        for (let i = 0; i < count; i++) {
            this.data(s, profile[i * 2 + 1], opts, vals);
        }
        const n: number[] = [];
        this.along(s, dir, 0.0, n);
        w.polyVals(pts, n[0], n[1], n[2], profile, vals);
    }

    /**
     * A block whose faces may batter, between a top and a bottom rect. skip: BK_SKIP_* flags. sOpts: the
     * options of the faces looking along the line (opts when the original gives none).
     */
    block(w: SkWriter, t: BkRect, b: BkRect, opts: BkOpt, skip: int, sOpts: BkOpt): void {
        const T: number[] = [t.s0, t.d0, t.y, t.s1, t.d0, t.y, t.s1, t.d1, t.y, t.s0, t.d1, t.y];
        const B: number[] = [b.s0, b.d0, b.y, b.s1, b.d0, b.y, b.s1, b.d1, b.y, b.s0, b.d1, b.y];
        const sm = (t.s0 + t.s1) / 2.0;
        let dSign = Math.sign(t.d1 - t.d0);
        if (dSign == 0.0 || dSign != dSign) {
            dSign = 1.0;
        }
        const h = Math.max(0.01, t.y - b.y);
        const none: number[] = [];
        const os: BkOpt[] = [opts.copy()];
        if ((skip & BK_SKIP_TOP) == 0) {
            this.face(w, T, [0.0, 1.0, 0.0], os, none);
        }
        if ((skip & BK_SKIP_BOTTOM) == 0) {
            this.face(w, B, [0.0, -1.0, 0.0], [opts.withAo(opts.ao * 0.6)], none);
        }
        // faces looking sideways
        if ((skip & BK_SKIP_D0) == 0) {
            const n: number[] = [];
            this.side(sm, -dSign, Math.abs(b.d0 - t.d0) / h, n);
            this.face(w, bkCorners(B, 0, B, 1, T, 1, T, 0), n, os, none);
        }
        if ((skip & BK_SKIP_D1) == 0) {
            const n: number[] = [];
            this.side(sm, dSign, Math.abs(b.d1 - t.d1) / h, n);
            this.face(w, bkCorners(B, 3, B, 2, T, 2, T, 3), n, os, none);
        }
        // faces looking along the line
        const ss: BkOpt[] = [sOpts.copy()];
        if ((skip & BK_SKIP_S0) == 0) {
            const n: number[] = [];
            this.along(t.s0, -1.0, Math.abs(b.s0 - t.s0) / h, n);
            this.face(w, bkCorners(B, 0, B, 3, T, 3, T, 0), n, ss, none);
        }
        if ((skip & BK_SKIP_S1) == 0) {
            const n: number[] = [];
            this.along(t.s1, 1.0, Math.abs(b.s1 - t.s1) / h, n);
            this.face(w, bkCorners(B, 1, B, 2, T, 2, T, 1), n, ss, none);
        }
    }
}

function bkCorners(a: number[], ia: int, b: number[], ib: int, c: number[], ic: int, d: number[], id: int): number[] {
    return [a[ia * 3], a[ia * 3 + 1], a[ia * 3 + 2], b[ib * 3], b[ib * 3 + 1], b[ib * 3 + 2],
        c[ic * 3], c[ic * 3 + 1], c[ic * 3 + 2], d[id * 3], d[id * 3 + 1], d[id * 3 + 2]];
}

/** Parapet and string course on both sides from sFrom to sTo. */
export function bkWriteCornice(kit: BridgeKit, w: SkWriter, sFrom: number, sTo: number, halfWidth: number, step: number): void {
    const out = halfWidth + 0.07;
    const SB = BK_STRING_BOTTOM;
    const DK = BK_DECK;
    const str: number[] = [
        halfWidth - 0.05, SB, halfWidth + 0.2, SB + 0.06, halfWidth + 0.28, SB + 0.15,
        halfWidth + 0.28, DK - 0.02, halfWidth + 0.06, DK + 0.02,
    ];
    const parapet: number[] = [
        halfWidth - 0.28, DK - 0.01, halfWidth - 0.28, 0.18, halfWidth - 0.36, 0.18, halfWidth - 0.36, 0.27,
        halfWidth - 0.14, 0.37, halfWidth + 0.14, 0.27, halfWidth + 0.14, 0.18, out, 0.18, out, DK - 0.01,
    ];
    const none: number[] = [];
    for (let k = 0; k < 2; k++) {
        const sign = k == 0 ? -1.0 : 1.0;
        kit.sweep(w, sFrom, sTo, step, sign, str, bkOpt(DK, -200.0, 1.0, 0.0, 2.0), none);
        kit.sweep(w, sFrom, sTo, step, sign, parapet, bkOpt(0.18, -200.0, 1.0, 0.0, 0.0), [0.0, 2.0, 2.0, 2.0, 2.0, 2.0, 2.0, 0.0]);
        for (let e = 0; e < 2; e++) {
            const s = e == 0 ? sFrom : sTo;
            const dir = e == 0 ? -1.0 : 1.0;
            kit.cap(w, s, sign, parapet, dir, bkOpt(0.18, -200.0, 1.0, 0.0, 0.0));
            kit.cap(w, s, sign, str, dir, bkOpt(DK, -200.0, 1.0, 0.0, 2.0));
        }
    }
}

/** Walking surface under the ballast. */
export function bkWriteDeck(kit: BridgeKit, w: SkWriter, sFrom: number, sTo: number, halfWidth: number, step: number): void {
    const n: int = Math.max(1, Math.ceil((sTo - sFrom) / step));
    const e = halfWidth - 0.26;
    const os: BkOpt[] = [bkOpt(0.0, -200.0, 0.85, 0.0, 3.0)];
    const none: number[] = [];
    for (let k = 0; k < n; k++) {
        const a = sFrom + ((sTo - sFrom) * k) / n, b = sFrom + ((sTo - sFrom) * (k + 1)) / n;
        kit.face(w, [a, -e, BK_DECK, b, -e, BK_DECK, b, e, BK_DECK, a, e, BK_DECK], [0.0, 1.0, 0.0], os, none);
    }
}

function bkPillarRect(s: number, d: number, h: number, grow: number, y: number): BkRect {
    return new BkRect(s - h - grow, s + h + grow, d - h - grow, d + h + grow, y);
}

/** Square pier of the parapet with a pyramid cap, closing off each end of a bridge. */
export function bkWritePillar(kit: BridgeKit, w: SkWriter, s: number, d: number, size: number, top: number): void {
    const h = size / 2.0;
    const a = bkOpt(top, -200.0, 1.0, 0.0, 0.0);
    kit.block(w, bkPillarRect(s, d, h, 0.0, top), bkPillarRect(s, d, h, 0.0, BK_DECK - 0.9), a, 0, a);
    const b = bkOpt(top + 0.2, -200.0, 1.0, 0.0, 2.0);
    kit.block(w, bkPillarRect(s, d, h, 0.11, top + 0.18), bkPillarRect(s, d, h, 0.11, top), b, 0, b);
    const c = bkOpt(top + 0.5, -200.0, 1.0, 0.0, 2.0);
    kit.block(w, bkPillarRect(s, d, h, -h + 0.06, top + 0.52), bkPillarRect(s, d, h, 0.06, top + 0.18), c, BK_SKIP_BOTTOM, c);
}

/** The arch bay's parameters (writeArchBay's object). */
@final
export class BkArch {
    sa = 0.0;
    sb = 0.0;
    halfWidth = 0.0;
    crown = 0.0;
    rise = 0.0;
    halfSpan = 0.0;
    ring = 0.0;
    segments: int = 28;
    voussoir = 0.56;
    seed: int = 1;
    // rand(i, k) = hashFloat(i, k, randC)
    randC: int = 0;
    // base(s): BK_BASE_GROUND (min(-5, ground under the line)) or BK_BASE_WATER (level - rail - 0.2)
    baseMode: int = BK_BASE_GROUND;
    level = 0.0;
}

/** The ground (or water) below the arch at s, as the bridge's base(s) gives it. */
export function bkBase(kit: BridgeKit, mode: int, level: number, s: number): number {
    if (mode == BK_BASE_WATER) {
        return level - kit.fY(kit.frame(s)) - 0.2;
    }
    return Math.min(-5.0, kit.ground(s, 0.0));
}

function bkArcS(sc: number, r: number, t: number): number {
    return sc + r * skSin(t);
}
function bkArcY(cy: number, r: number, t: number): number {
    return cy + r * skCos(t);
}

/**
 * Spandrel walls with an arch cut through, the voussoir ring on each face and the barrel soffit.
 * rise < radius gives a segmental arch. halfSpan is half the clear opening. rand(i, k) is
 * hashFloat(i, k, a.randC).
 */
export function bkWriteArchBay(kit: BridgeKit, w: SkWriter, a: BkArch): void {
    const sc = (a.sa + a.sb) / 2.0;
    const radius = (a.halfSpan * a.halfSpan + a.rise * a.rise) / (2.0 * a.rise);
    const centreY = a.crown - radius;
    const spring = a.crown - a.rise;
    const a0 = skAsin(Math.min(1.0, a.halfSpan / radius));   // half angle from the vertical
    const segments = a.segments;
    const halfWidth = a.halfWidth;
    const none: number[] = [];

    // wall columns from pier centre to pier centre
    const cs: number[] = [a.sa];
    const cy: number[] = [spring];
    for (let i = 0; i <= segments; i++) {
        const t = -a0 + (2.0 * a0 * i) / segments;
        cs.push(bkArcS(sc, radius, t));
        cy.push(bkArcY(centreY, radius, t));
    }
    cs.push(a.sb);
    cy.push(spring);
    for (let k = 0; k < 2; k++) {
        const sign = k == 0 ? -1.0 : 1.0;
        const d = halfWidth * sign;
        for (let i = 0; i < cs.length - 1; i++) {
            const s0 = cs[i], y0 = cy[i], s1 = cs[i + 1], y1 = cy[i + 1];
            if (s1 - s0 < 1e-4) {
                continue;
            }
            const n: number[] = [];
            kit.side(s0, sign, 0.0, n);
            kit.side(s1, sign, 0.0, n);
            kit.side(s1, sign, 0.0, n);
            kit.side(s0, sign, 0.0, n);
            const o = bkOpt(BK_STRING_BOTTOM, bkBase(kit, a.baseMode, a.level, s0), 1.0, 0.0, 0.0);
            kit.face(w, [s0, d, y0, s1, d, y1, s1, d, BK_STRING_BOTTOM, s0, d, BK_STRING_BOTTOM], n, [o], none);
        }
    }

    // barrel
    let arc = 0.0;
    const bands: number[] = [-halfWidth, -halfWidth * 0.62, halfWidth * 0.62, halfWidth];
    for (let i = 0; i < segments; i++) {
        const t0 = -a0 + (2.0 * a0 * i) / segments, t1 = -a0 + (2.0 * a0 * (i + 1)) / segments;
        const s0 = bkArcS(sc, radius, t0), y0 = bkArcY(centreY, radius, t0);
        const s1 = bkArcS(sc, radius, t1), y1 = bkArcY(centreY, radius, t1);
        const len = radius * (t1 - t0);
        for (let k = 0; k < 3; k++) {
            const n: number[] = [];
            bkBarrelNormal(kit, t0, s0, n);
            bkBarrelNormal(kit, t1, s1, n);
            bkBarrelNormal(kit, t1, s1, n);
            bkBarrelNormal(kit, t0, s0, n);
            const ledge = a.crown - 0.4;
            const os: BkOpt[] = [
                bkOpt(ledge, bkBase(kit, a.baseMode, a.level, s0), bkShade(bands[k], halfWidth), 0.0, 0.0),
                bkOpt(ledge, bkBase(kit, a.baseMode, a.level, s1), bkShade(bands[k], halfWidth), 0.0, 0.0),
                bkOpt(ledge, bkBase(kit, a.baseMode, a.level, s1), bkShade(bands[k + 1], halfWidth), 0.0, 0.0),
                bkOpt(ledge, bkBase(kit, a.baseMode, a.level, s0), bkShade(bands[k + 1], halfWidth), 0.0, 0.0),
            ];
            kit.face(w, [s0, bands[k], y0, s1, bands[k], y1, s1, bands[k + 1], y1, s0, bands[k + 1], y0], n, os,
                [bands[k], arc, bands[k], arc + len, bands[k + 1], arc + len, bands[k + 1], arc]);
        }
        arc += len;
    }

    // voussoirs: individual wedge stones standing a little proud of the wall, with a taller keystone
    let count: int = Math.max(7, Math.floor((2.0 * a0 * (radius + a.ring * 0.5)) / a.voussoir + 0.5));
    if (count % 2 == 0) {
        count++;
    }
    const seed = a.seed;
    for (let k = 0; k < 2; k++) {
        const sign = k == 0 ? -1.0 : 1.0;
        for (let i = 0; i < count; i++) {
            const key = i == (count - 1) / 2;
            const gap = 0.012 / radius;
            const t0 = -a0 + (2.0 * a0 * i) / count + gap, t1 = -a0 + (2.0 * a0 * (i + 1)) / count - gap;
            const r0 = radius - (key ? 0.05 : 0.0);
            const r1 = radius + a.ring + (key ? 0.2 : (hashFloat(i, seed, a.randC) - 0.5) * 0.045);
            const proud = (key ? 0.19 : 0.1) + hashFloat(i, seed + 3, a.randC) * 0.03;
            const As = bkArcS(sc, r0, t0), Ay = bkArcY(centreY, r0, t0);
            const Bs = bkArcS(sc, r0, t1), By = bkArcY(centreY, r0, t1);
            const Cs = bkArcS(sc, r1, t1), Cy = bkArcY(centreY, r1, t1);
            const Ds = bkArcS(sc, r1, t0), Dy = bkArcY(centreY, r1, t0);
            const front = (halfWidth + proud) * sign, back = (halfWidth - 0.02) * sign;
            const ao = 0.9 + hashFloat(i, seed + 7, a.randC) * 0.2;
            const o = bkOpt(BK_STRING_BOTTOM, bkBase(kit, a.baseMode, a.level, sc), ao, 0.0, 1.0);
            const os: BkOpt[] = [o];
            const uvShift = hashFloat(i, seed + 11, a.randC) * 40.0;
            const n: number[] = [];
            kit.side(sc, sign, 0.0, n);
            const q1 = uvShift * 0.37;
            kit.face(w, [As, front, Ay, Bs, front, By, Cs, front, Cy, Ds, front, Dy], n, os,
                [As - kit.s0 + uvShift, Ay + q1, Bs - kit.s0 + uvShift, By + q1,
                    Cs - kit.s0 + uvShift, Cy + q1, Ds - kit.s0 + uvShift, Dy + q1]);
            const tm = (t0 + t1) / 2.0;
            for (let e = 0; e < 4; e++) {
                // extrados, the two joints, the intrados return
                const p0s = e == 0 ? Ds : e == 1 ? As : e == 2 ? Bs : As;
                const p0y = e == 0 ? Dy : e == 1 ? Ay : e == 2 ? By : Ay;
                const p1s = e == 0 ? Cs : e == 1 ? Ds : e == 2 ? Cs : Bs;
                const p1y = e == 0 ? Cy : e == 1 ? Dy : e == 2 ? Cy : By;
                const ns = e == 0 ? skSin(tm) : e == 1 ? -skCos(t0) : e == 2 ? skCos(t1) : -skSin(tm);
                const ny = e == 0 ? skCos(tm) : e == 1 ? skSin(t0) : e == 2 ? -skSin(t1) : -skCos(tm);
                const f = kit.frame(sc);
                kit.face(w, [p0s, back, p0y, p1s, back, p1y, p1s, front, p1y, p0s, front, p0y],
                    [-kit.fSz(f) * ns, ny, kit.fSx(f) * ns], os,
                    [0.0, uvShift, 0.5, uvShift, 0.5, uvShift + 0.1, 0.0, uvShift + 0.1]);
            }
        }
    }
}

function bkShade(d: number, halfWidth: number): number {
    return Math.abs(d) >= halfWidth - 0.01 ? 0.84 : 0.6;
}

function bkBarrelNormal(kit: BridgeKit, t: number, s: number, out: number[]): void {
    const f = kit.frame(s);
    const sn = -skSin(t);
    out.push(-kit.fSz(f) * sn);
    out.push(-skCos(t));
    out.push(kit.fSx(f) * sn);
}
