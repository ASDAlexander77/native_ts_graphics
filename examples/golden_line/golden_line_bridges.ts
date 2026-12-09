// The Golden Line's bridges: the great stone viaduct and the river crossings. A port of golden-line's
// src/structures/viaduct.js and riverbridge.js (github.com/StarKnightt/golden-line, MIT License,
// Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// The viaduct: semicircular arches on tapering piers that follow the curve of the line and reach the
// valley floor, with voussoir rings, impost and string courses, corbels, pilasters, refuges, cutwaters in
// the river and abutments where it meets the hillsides. A river is crossed, as the segment's seed chooses,
// by a low stone bridge of segmental arches with pointed cutwaters, or by riveted plate girders on stone
// piers.
//
// The builds come out as the original's meshes do (the same pieces, in the same order): masonry writers
// (BK_STRIDE extras) and, for the girders, one built writer.

import { World, Segment, hashFloat, hypot2, toInt32, SEG_VIADUCT } from "./golden_line_world";
import {
    SkWriter, skBuiltWriter, skPaint, skHorizonTan, skSin, SKIP_SIDE0, KIND_IRON, KIND_RUST, KIND_TIMBER,
} from "./golden_line_structkit";
import {
    BridgeKit, BkOpt, BkRect, BkArch, bkOpt, bkWriteArchBay, bkWriteCornice, bkWriteDeck, bkWritePillar,
    BK_DECK, BK_STRING_BOTTOM, BK_BASE_GROUND, BK_BASE_WATER,
    BK_SKIP_TOP, BK_SKIP_BOTTOM, BK_SKIP_S0, BK_SKIP_S1,
} from "./golden_line_bridgekit";

const VI_HALF_W = 3.55;
const VI_CROWN = -2.55;
const VI_PIER_T = 3.5;
const VI_BAY_TARGET = 21.4;
const VI_RING = 0.94;
const VI_BATTER_S = 1.0 / 25.0;
const VI_BATTER_D = 1.0 / 27.0;

const SB = BK_STRING_BOTTOM;

/** A finished bridge: its pieces in the original's order, at zRef. built[k]: the piece is built (iron), else masonry. */
@final
export class BridgeBuild {
    zRef = 0.0;
    pieces: SkWriter[] = [];
    built: boolean[] = [];
    // the deck's extent along the line (the terrain's bridge span)
    spanA = 0.0;
    spanB = 0.0;
}

/** Builds segment segIndex's bridge (a viaduct or a river crossing). */
export function buildBridge(world: Shared<World>, segIndex: int): BridgeBuild {
    const seg = world.value.layout.segments[segIndex];
    if (seg.type == SEG_VIADUCT) {
        return new ViaductBuilder(world, segIndex).build();
    }
    return new RiverBridgeBuilder(world, segIndex).build();
}

/** buildBridge's bridge a part a step (a viaduct a bay at a time; a river bridge whole), to spread it over frames. */
@final
export class BridgeBuilder {
    private viaduct: ViaductBuilder | null = null;
    private result: BridgeBuild | null = null;

    constructor(world: Shared<World>, segIndex: int) {
        const seg = world.value.layout.segments[segIndex];
        if (seg.type == SEG_VIADUCT) {
            this.viaduct = new ViaductBuilder(world, segIndex);
        } else {
            this.result = new RiverBridgeBuilder(world, segIndex).build();
        }
    }

    /** One part; true once the bridge is complete. */
    step(): boolean {
        const viaduct = this.viaduct;
        return viaduct ? viaduct.step() : true;
    }

    /** The finished bridge, given up. */
    take(): BridgeBuild {
        const viaduct = this.viaduct;
        if (viaduct) {
            return viaduct.take();
        }
        let result: BridgeBuild | null = null;
        [result, this.result] = [this.result, result];
        return result as BridgeBuild;
    }
}

/** The finished build, moved out of its builder (which is left an empty one). */
function bridgeTake(out: BridgeBuild): BridgeBuild {
    const r = new BridgeBuild();
    r.zRef = out.zRef;
    r.spanA = out.spanA;
    r.spanB = out.spanB;
    while (out.pieces.length > 0) {
        r.pieces.push(out.pieces.shift());
        r.built.push(out.built.shift());
    }
    return r;
}

function round(x: number): number {
    return Math.floor(x + 0.5);
}

function opt(ledge: number, base: number): BkOpt {
    return bkOpt(ledge, base, 1.0, 0.0, 0.0);
}

// ---------------------------------------------------------------- viaduct.js

@final
class ViaductBuilder {
    private world: Shared<World>;
    private segIndex: int;
    private kit: BridgeKit;
    private out = new BridgeBuild();
    private sA = 0.0;
    private sB = 0.0;
    private spring = 0.0;
    private randC: int = 0;
    private level = 0.0;

    constructor(world: Shared<World>, segIndex: int) {
        this.world = world;
        this.segIndex = segIndex;
        const w = this.world.value;
        const seg = w.layout.segments[segIndex];
        const span = w.terrain.bridgeSpan(seg);
        const a = span.spanA, b = span.spanB;
        this.level = w.terrain.features(seg).level;
        this.sA = w.track.sOfZ(a);
        this.sB = w.track.sOfZ(b);
        const zRef = round((a + b) / 2.0);
        const seed = toInt32(seg.seed);
        const warmth = 0.2 + hashFloat(seed, 3, 0) * 0.55;
        this.kit = new BridgeKit(this.world, zRef, warmth, this.sA - 4.0, this.sB + 4.0);
        this.randC = seed & 0xffff;
        this.out.zRef = zRef;
        this.out.spanA = a;
        this.out.spanB = b;
        this.out.pieces.push(this.kit.makeWriter());
        this.out.built.push(false);
    }

    /** The writer being filled: the last piece. */
    @lends("this")
    private get writer(): SkWriter {
        return this.out.pieces[this.out.pieces.length - 1];
    }

    private rand(i: int, k: int): number {
        return hashFloat(i, k, this.randC);
    }

    private halfT(y: number): number {
        return VI_PIER_T / 2.0 + Math.max(0.0, this.spring - y) * VI_BATTER_S;
    }

    private halfW(y: number): number {
        return VI_HALF_W + Math.max(0.0, this.spring - y) * VI_BATTER_D;
    }

    private flush(): void {
        if (this.writer.count == 0) {
            return;
        }
        this.out.pieces.push(this.kit.makeWriter());
        this.out.built.push(false);
    }

    build(): BridgeBuild {
        while (!this.step()) {
        }
        return this.take();
    }

    // the bays, and the next one a step writes (bays + 1: the courses and the ends)
    private bays: int = -1;
    private bayAt: int = 0;

    /** One bay (its pier, arch and corbels) a step, then the courses, the deck and the ends; true once complete. */
    step(): boolean {
        const sA = this.sA, sB = this.sB;
        if (this.bays < 0) {
            const bays: int = Math.max(3, round((sB - sA) / VI_BAY_TARGET));
            this.bays = bays;
            const bay = (sB - sA) / bays;
            const radius = (bay - VI_PIER_T) / 2.0;
            this.spring = VI_CROWN - radius;
        }
        if (this.bayAt <= this.bays) {
            this.writeBay(this.bayAt);
        } else {
            this.writeEnds();
        }
        this.bayAt++;
        return this.bayAt > this.bays + 1;
    }

    /** The finished bridge, given up. */
    take(): BridgeBuild {
        return bridgeTake(this.out);
    }

    private writeBay(i: int): void {
        const kit = this.kit;
        const sA = this.sA, sB = this.sB;
        const bays = this.bays;
        const bay = (sB - sA) / bays;
        const radius = (bay - VI_PIER_T) / 2.0;
        {
            this.writePier(i, bay);
            if (i < bays) {
                const sa = sA + i * bay;
                const arch = new BkArch();
                arch.sa = sa;
                arch.sb = sa + bay;
                arch.halfWidth = VI_HALF_W;
                arch.crown = VI_CROWN;
                arch.rise = radius;
                arch.halfSpan = radius;
                arch.ring = VI_RING;
                arch.baseMode = BK_BASE_GROUND;
                arch.segments = 28;
                arch.voussoir = 0.58;
                arch.seed = i * 17 + 5;
                arch.randC = this.randC;
                bkWriteArchBay(kit, this.writer, arch);
                this.writeCorbels(sa, sa + bay);
            }
            if (i % 3 == 2 || i == bays) {
                this.flush();
            }
        }
    }

    private writeEnds(): void {
        const kit = this.kit;
        const sA = this.sA, sB = this.sB;
        // continuous courses, parapets and deck
        const courseStart = sA - 3.4, courseLength = sB - sA + 6.8;
        for (let q = 0; q < 4; q++) {
            bkWriteCornice(kit, this.writer, courseStart + (courseLength * q) / 4.0, courseStart + (courseLength * (q + 1)) / 4.0, VI_HALF_W, 3.2);
            if (q % 2 == 1) {
                this.flush();
            }
        }
        bkWriteDeck(kit, this.writer, sA - 3.4, sB + 3.4, VI_HALF_W, 6.0);
        this.writeAbutment(sA, -1.0);
        this.writeAbutment(sB, 1.0);
        for (let e = 0; e < 2; e++) {
            const s = e == 0 ? sA : sB;
            const dir = e == 0 ? -1.0 : 1.0;
            for (let k = 0; k < 2; k++) {
                const sign = k == 0 ? -1.0 : 1.0;
                bkWritePillar(kit, this.writer, s + dir * 3.9, sign * (VI_HALF_W - 0.1), 1.05, 0.78);
            }
        }
        this.flush();
        // (flush leaves a fresh writer last: it holds nothing)
        if (this.writer.count == 0) {
            this.out.pieces.pop();
            this.out.built.pop();
        }
    }

    private writeCorbels(sa: number, sb: number): void {
        const spacing = 0.92;
        const count: int = Math.floor((sb - sa) / spacing);
        const o = bkOpt(SB, -200.0, 0.92, 0.0, 2.0);
        for (let k = 0; k < count; k++) {
            const s = sa + (k + 0.5) * ((sb - sa) / count);
            if (s - sa < 1.5 || sb - s < 1.5) {
                continue;
            }
            for (let j = 0; j < 2; j++) {
                const sign = j == 0 ? -1.0 : 1.0;
                this.kit.block(this.writer,
                    new BkRect(s - 0.15, s + 0.15, sign * (VI_HALF_W - 0.02), sign * (VI_HALF_W + 0.23), SB + 0.05),
                    new BkRect(s - 0.15, s + 0.15, sign * (VI_HALF_W - 0.02), sign * (VI_HALF_W + 0.08), SB - 0.24),
                    o, BK_SKIP_TOP, o);
            }
        }
    }

    private shaft(p: number, y: number, grow: number): BkRect {
        return new BkRect(p - this.halfT(y) - grow, p + this.halfT(y) + grow, -this.halfW(y) - grow, this.halfW(y) + grow, y);
    }

    private strip(p: number, sign: number, y: number, extra: number, w: number, proud: number): BkRect {
        return new BkRect(p - w / 2.0 - extra * 0.3, p + w / 2.0 + extra * 0.3,
            sign * (this.halfW(y) - 0.05), sign * (this.halfW(y) + proud + extra), y);
    }

    private stage(p: number, sign: number, y: number, extra: number, wide: number, proud: number): BkRect {
        return new BkRect(p - wide / 2.0 - 0.55 - extra * 0.3, p + wide / 2.0 + 0.55 + extra * 0.3,
            sign * (this.halfW(y) - 0.05), sign * (this.halfW(y) + proud + 0.65 + extra), y);
    }

    private ring(p: number, y: number, g: number, side: number): BkRect {
        return new BkRect(p - this.halfT(y) - g, p + this.halfT(y) + g, -this.halfW(y) - g - side, this.halfW(y) + g + side, y);
    }

    private writePier(i: int, bay: number): void {
        const kit = this.kit;
        const w = this.writer;
        const spring = this.spring;
        const p = this.sA + i * bay;
        // Every fifth pier is a buttress pier: broad, stepped, and carried up past the parapet into a refuge,
        // so the long run of arches has a beat and the level line of the deck is broken.
        const king = i % 5 == 2;
        // No two piers weathered alike: some are streaked and sooted dark, some were repointed pale.
        const soot = this.rand(i, 41) < 0.3 ? 0.3 + this.rand(i, 42) * 0.35 : this.rand(i, 43) * 0.16;
        const tone = 0.86 + this.rand(i, 44) * 0.28;
        // find the ground under the footprint
        let lowest = kit.ground(p, 0.0);
        let highest = lowest;
        const guess = Math.min(lowest, spring - 1.0);
        for (let a = 0; a < 2; a++) {
            const ds = a == 0 ? -1.0 : 1.0;
            for (let b = 0; b < 2; b++) {
                const dd = b == 0 ? -1.0 : 1.0;
                const g = kit.ground(p + ds * (this.halfT(guess) + 0.4), dd * (this.halfW(guess) + 0.4));
                lowest = Math.min(lowest, g);
                highest = Math.max(highest, g);
            }
        }
        const bottom = Math.min(lowest - 2.2, spring - 2.5);
        const base = Math.min(-5.0, highest);
        const capBottom = spring - 0.46;
        kit.block(w, this.shaft(p, capBottom, 0.0), this.shaft(p, bottom, 0.0), bkOpt(capBottom, base, 0.97 * tone, soot, 0.0),
            BK_SKIP_TOP | BK_SKIP_BOTTOM, bkOpt(capBottom, base, 0.76 * tone, soot, 0.0));
        // impost course where the arches spring
        const imp = bkOpt(spring, base, 1.0, 0.0, 2.0);
        kit.block(w, this.shaft(p, spring + 0.04, 0.2), this.shaft(p, capBottom, 0.2), imp, 0, imp);
        const imp2 = bkOpt(capBottom, base, 0.8, 0.0, 2.0);
        kit.block(w, this.shaft(p, capBottom, 0.2), this.shaft(p, capBottom - 0.24, 0.02), imp2, BK_SKIP_TOP | BK_SKIP_BOTTOM, imp2);
        const up = bkOpt(SB, base, 0.98 * tone, soot * 0.6, 0.0);
        kit.block(w, this.shaft(p, SB, 0.0), this.shaft(p, spring + 0.04, 0.0), up, BK_SKIP_TOP | BK_SKIP_BOTTOM | BK_SKIP_S0 | BK_SKIP_S1, up);

        // pilaster strips up both faces; the buttress piers carry a broad stepped buttress and a refuge
        const wide = king ? 4.5 : 1.55;
        const proud = king ? 1.05 : 0.3;
        for (let k = 0; k < 2; k++) {
            const sign = k == 0 ? -1.0 : 1.0;
            const o1 = bkOpt(capBottom, base, 1.04 * tone, soot * 0.5, 0.0);
            kit.block(w, this.strip(p, sign, capBottom - 0.2, 0.0, wide, proud), this.strip(p, sign, bottom, king ? 1.15 : 0.45, wide, proud),
                o1, BK_SKIP_TOP | BK_SKIP_BOTTOM, o1);
            if (king) {
                // a second, deeper stage with a sloped weathering half way down
                const waist = bottom + (capBottom - bottom) * 0.55;
                const o2 = bkOpt(waist, base, 0.98 * tone, soot * 0.4, 0.0);
                kit.block(w, this.stage(p, sign, waist, 0.0, wide, proud), this.stage(p, sign, bottom, 1.1, wide, proud), o2, BK_SKIP_TOP | BK_SKIP_BOTTOM, o2);
                const o3 = bkOpt(waist + 0.8, base, 1.0, 0.0, 2.0);
                kit.block(w, this.strip(p, sign, waist + 0.75, 0.04, wide, proud), this.stage(p, sign, waist, 0.05, wide, proud), o3, BK_SKIP_BOTTOM, o3);
            }
            const top = king ? BK_DECK - 0.1 : SB;
            const o4 = bkOpt(SB, base, 1.02 * tone, soot * 0.5, 0.0);
            kit.block(w, this.strip(p, sign, top, 0.0, wide, proud), this.strip(p, sign, spring + 0.04, 0.0, wide, proud), o4,
                (king ? 0 : BK_SKIP_TOP) | BK_SKIP_BOTTOM, o4);
            if (king) {
                const o5 = bkOpt(BK_DECK, base, 1.0, 0.0, 2.0);
                kit.block(w, this.refuge(p, sign, wide, 0.2, BK_DECK + 0.1, proud), this.refuge(p, sign, wide, 0.0, BK_DECK - 0.3, proud), o5, 0, o5);
                const o6 = bkOpt(0.86, base, tone, 0.0, 0.0);
                kit.block(w, this.refuge(p, sign, wide, 0.0, 0.86, proud), this.refuge(p, sign, wide, 0.0, BK_DECK + 0.1, proud), o6, BK_SKIP_BOTTOM | BK_SKIP_TOP, o6);
                const o7 = bkOpt(1.12, base, 1.0, 0.0, 2.0);
                kit.block(w, this.refuge(p, sign, wide, 0.18, 1.12, proud), this.refuge(p, sign, wide, 0.18, 0.86, proud), o7, 0, o7);
            }
        }

        // a broad rough footing, then the dressed plinth, where the pier meets the ground
        const footTop = Math.min(highest + 0.75, spring - 3.2);
        if (footTop > bottom + 1.0) {
            const grow = 1.45 + (king ? 0.8 : 0.0);
            const o = bkOpt(footTop, base, 0.82, 0.4, 0.0);
            kit.block(w, this.ring(p, footTop, grow, 0.35), this.ring(p, bottom, grow + 0.35, 0.35), o, BK_SKIP_BOTTOM, o);
        }
        const plinthTop = Math.min(highest + 2.3, spring - 1.8);
        if (plinthTop > bottom + 1.0) {
            const grow = 0.68 + (king ? 0.7 : 0.0);
            const o = bkOpt(plinthTop, base, 1.0, 0.0, 0.0);
            kit.block(w, this.ring(p, plinthTop, grow, 0.2), this.ring(p, bottom, grow + 0.15, 0.2), o, BK_SKIP_TOP | BK_SKIP_BOTTOM, o);
            const o2 = bkOpt(plinthTop + 0.4, base, 1.0, 0.0, 2.0);
            kit.block(w, this.ring(p, plinthTop + 0.38, 0.12, 0.2), this.ring(p, plinthTop, grow + 0.12, 0.2), o2, BK_SKIP_BOTTOM, o2);
        }

        // piers standing in the river get pointed cutwaters
        const f = kit.frame(p);
        const world = this.world.value;
        const seg = world.layout.segments[this.segIndex];
        const riverZ = world.terrain.valleyRiverZ(seg, world.terrain.features(seg), kit.fX(f));
        const waterRel = this.level - kit.fY(f);
        if (Math.abs(kit.fZ(f) - riverZ) < 19.0 && highest < waterRel + 1.6) {
            const topY = waterRel + 2.4;
            for (let k = 0; k < 2; k++) {
                const sign = k == 0 ? -1.0 : 1.0;
                const wTop = this.halfW(topY) + 0.3, wBot = this.halfW(bottom) + 0.5;
                const tT = this.halfT(topY) + 0.25, tB = this.halfT(bottom) + 0.4;
                const noseTopD = sign * (wTop + 2.6), noseBotD = sign * (wBot + 3.1);
                for (let j = 0; j < 2; j++) {
                    const ds = j == 0 ? -1.0 : 1.0;
                    const n0: number[] = [];
                    kit.along(p, ds, 0.0, n0);
                    const n1: number[] = [];
                    kit.side(p, sign, 0.0, n1);
                    const nx = (n0[0] + n1[0]) * 0.707, nz = (n0[2] + n1[2]) * 0.707;
                    const none: number[] = [];
                    kit.face(w, [p + ds * tB, sign * wBot, bottom, p, noseBotD, bottom, p, noseTopD, topY, p + ds * tT, sign * wTop, topY],
                        [nx, 0.0, nz], [bkOpt(topY, base, 0.95, 0.0, 0.0)], none);
                    kit.face(w, [p + ds * tT, sign * wTop, topY, p, noseTopD, topY, p, sign * (wTop - 0.4), topY + 1.3, p + ds * 0.05, sign * (wTop - 0.4), topY + 1.3],
                        [nx * 0.6, 0.8, nz * 0.6], [bkOpt(topY + 1.3, base, 1.0, 0.0, 2.0)], none);
                }
            }
        }
    }

    private refuge(p: number, sign: number, wide: number, grow: number, y: number, deep: number): BkRect {
        return new BkRect(p - wide / 2.0 - grow, p + wide / 2.0 + grow, sign * (VI_HALF_W - 0.1), sign * (VI_HALF_W + deep + grow), y);
    }

    /** Solid masonry where the bridge runs into the embankment, with splayed shoulders that hold the fill. */
    private writeAbutment(end: number, dir: number): void {
        const kit = this.kit;
        const w = this.writer;
        const sIn = end - dir * 1.4, sOut = end + dir * 3.2;
        const s0 = Math.min(sIn, sOut), s1 = Math.max(sIn, sOut);
        const reach = 10.5;
        const g0 = kit.ground(sIn, -reach), g1 = kit.ground(sIn, reach), g2 = kit.ground(sIn, 0.0), g3 = kit.ground(sIn - dir * 2.0, 0.0);
        const floor = Math.min(Math.min(g0, g1), Math.min(g2, g3)) - 2.5;
        const shL = this.shoulder(sIn, floor, -1.0, reach);
        const shR = this.shoulder(sIn, floor, 1.0, reach);
        const od: number[] = [-reach, -reach, -VI_HALF_W - 0.5, VI_HALF_W + 0.5, reach, reach];
        const oy: number[] = [floor, shL, SB - 0.04, SB - 0.04, shR, floor];
        const none: number[] = [];
        const nIn: number[] = [];
        kit.along(sIn, -dir, 0.0, nIn);
        const fo = [opt(SB, floor + 2.5)];
        for (let i = 0; i < 5; i++) {
            const d0 = od[i], y0 = oy[i], d1 = od[i + 1], y1 = oy[i + 1];
            if (Math.abs(d1 - d0) < 0.01) {
                continue;
            }
            kit.face(w, [sIn, d0, floor, sIn, d1, floor, sIn, d1, y1, sIn, d0, y0], nIn, fo, none);
        }
        for (let i = 0; i < 5; i++) {
            const d0 = od[i], y0 = oy[i], d1 = od[i + 1], y1 = oy[i + 1];
            let nd = -(y1 - y0);
            let ny = d1 - d0;
            const l = hypot2(nd, ny);
            nd /= l;
            ny /= l;
            const n: number[] = [];
            kit.side((s0 + s1) / 2.0, 1.0, 0.0, n);
            const bank = ny > 0.5 && ny < 0.99;
            kit.face(w, [s0, d0, y0, s1, d0, y0, s1, d1, y1, s0, d1, y1], [n[0] * nd, ny, n[2] * nd],
                [bank ? bkOpt(90.0, floor + 2.5, 0.95, 0.0, 4.0) : bkOpt(SB, floor + 2.5, 1.0, 0.0, 0.0)],
                bank ? [0.0, d0, s1 - s0, d0, s1 - s0, d1, 0.0, d1] : []);
        }
        // coping along the sloping shoulders
        for (let k = 0; k < 2; k++) {
            const sign = k == 0 ? -1.0 : 1.0;
            const f0 = sign * (VI_HALF_W + 0.5), f1 = SB + 0.02;
            const t0 = sign * reach, t1 = this.shoulder(sIn, floor, sign, reach) + 0.08;
            const e = sIn - dir * 0.18, back = sIn + dir * 0.55;
            kit.face(w, [e, f0, f1 + 0.16, back, f0, f1 + 0.16, back, t0, t1 + 0.16, e, t0, t1 + 0.16], [0.0, 1.0, 0.0],
                [bkOpt(f1, -200.0, 1.0, 0.0, 2.0)], none);
            const nb: number[] = [];
            kit.along(back, dir, 0.0, nb);
            kit.face(w, [back, f0, f1 - 0.14, back, t0, t1 - 0.14, back, t0, t1 + 0.16, back, f0, f1 + 0.16], nb,
                [bkOpt(f1 + 0.2, -200.0, 1.0, 0.0, 2.0)], none);
            const ne: number[] = [];
            kit.along(e, -dir, 0.0, ne);
            kit.face(w, [e, f0, f1 - 0.14, e, t0, t1 - 0.14, e, t0, t1 + 0.16, e, f0, f1 + 0.16], ne,
                [bkOpt(f1 + 0.2, -200.0, 1.0, 0.0, 2.0)], none);
        }
    }

    private shoulder(sIn: number, floor: number, sign: number, reach: number): number {
        return Math.max(floor + 1.5, Math.min(-3.4, this.kit.ground(sIn, sign * reach) + 0.9));
    }
}

// ---------------------------------------------------------------- riverbridge.js

@final
class RiverBridgeBuilder {
    private world: Shared<World>;
    private kit: BridgeKit;
    private out = new BridgeBuild();
    private sA = 0.0;
    private sB = 0.0;
    private stone = false;
    private seed: int = 0;
    private randC: int = 0;
    private level = 0.0;

    constructor(world: Shared<World>, segIndex: int) {
        this.world = world;
        const wv = this.world.value;
        const seg = wv.layout.segments[segIndex];
        const span = wv.terrain.bridgeSpan(seg);
        const a = span.spanA, b = span.spanB;
        this.level = wv.terrain.features(seg).level;
        this.sA = wv.track.sOfZ(a) - 0.6;
        this.sB = wv.track.sOfZ(b) + 0.6;
        const zRef = round((a + b) / 2.0);
        this.stone = hashFloat(seg.index, 77, 0) < 0.55;
        this.seed = toInt32(seg.seed);
        const warmth = this.stone ? 0.55 + hashFloat(this.seed, 5, 0) * 0.4 : 0.3;
        this.kit = new BridgeKit(this.world, zRef, warmth, this.sA - 4.0, this.sB + 4.0);
        this.randC = this.seed & 0xffff;
        this.out.zRef = zRef;
        this.out.spanA = a;
        this.out.spanB = b;
        this.out.pieces.push(this.kit.makeWriter());
        this.out.built.push(false);
    }

    /** The writer being filled: the last piece. */
    @lends("this")
    private get w(): SkWriter {
        return this.out.pieces[this.out.pieces.length - 1];
    }

    private waterAt(s: number): number {
        return this.level - this.kit.fY(this.kit.frame(s));
    }

    /** A pier standing in the stream with pointed noses to part the current, upstream and down. */
    private pier(s: number, thickness: number, halfWidth: number, top: number): void {
        const kit = this.kit;
        const w = this.w;
        const gA = kit.ground(s, -halfWidth), gB = kit.ground(s, halfWidth), gC = kit.ground(s, 0.0);
        const bed = Math.min(Math.min(gA, gB), gC) - 1.2;
        const bottom = Math.min(bed, this.waterAt(s) - 2.2);
        const water = this.waterAt(s);
        const o = opt(top, water - 0.2);
        kit.block(w, this.pierRing(s, thickness, halfWidth, top, 0.0), this.pierRing(s, thickness, halfWidth, bottom, 0.28), o, BK_SKIP_BOTTOM | BK_SKIP_TOP, o);
        const o2 = bkOpt(top + 0.1, water - 0.2, 1.0, 0.0, 2.0);
        kit.block(w, this.pierRing(s, thickness, halfWidth, top + 0.08, 0.16), this.pierRing(s, thickness, halfWidth, top - 0.24, 0.16), o2, 0, o2);
        const capY = Math.min(top - 0.35, water + 1.35);
        const none: number[] = [];
        for (let k = 0; k < 2; k++) {
            const sign = k == 0 ? -1.0 : 1.0;
            for (let j = 0; j < 2; j++) {
                const dir = j == 0 ? -1.0 : 1.0;
                const t = thickness / 2.0 + 0.06;
                const n0: number[] = [];
                kit.along(s, dir, 0.0, n0);
                const n1: number[] = [];
                kit.side(s, sign, 0.0, n1);
                const nx = n0[0] * 0.8 + n1[0] * 0.6, nz = n0[2] * 0.8 + n1[2] * 0.6;
                kit.face(w, [s + dir * (t + 0.24), sign * halfWidth, bottom, s, sign * (halfWidth + 2.1 + 0.35), bottom,
                    s, sign * (halfWidth + 2.1 + 0.0), capY, s + dir * t, sign * halfWidth, capY],
                    [nx, 0.0, nz], [opt(capY, water - 0.25)], none);
                kit.face(w, [s + dir * t, sign * halfWidth, capY, s, sign * (halfWidth + 2.1 + 0.0), capY,
                    s, sign * halfWidth, capY + 0.95, s + dir * 0.04, sign * halfWidth, capY + 0.95],
                    [nx * 0.65, 0.76, nz * 0.65], [bkOpt(capY + 1.0, water - 0.25, 1.0, 0.0, 2.0)], none);
            }
        }
    }

    private pierRing(s: number, thickness: number, halfWidth: number, y: number, grow: number): BkRect {
        return new BkRect(s - thickness / 2.0 - grow, s + thickness / 2.0 + grow, -halfWidth - grow * 0.4, halfWidth + grow * 0.4, y);
    }

    /** Bank seat with splayed wing walls where the bridge meets the embankment. */
    private abutment(end: number, dir: number, halfWidth: number): void {
        const kit = this.kit;
        const w = this.w;
        const s0 = end - dir * 1.2, s1 = end + dir * 2.6;
        const gA = kit.ground(s0, 0.0), gB = kit.ground(s0, -9.0), gC = kit.ground(s0, 9.0), gD = this.waterAt(end);
        const lo = Math.min(Math.min(gA, gB), Math.min(gC, gD)) - 1.6;
        const top = new BkRect(Math.min(s0, s1), Math.max(s0, s1), -halfWidth - 0.15, halfWidth + 0.15, SB - 0.02);
        const bot = new BkRect(Math.min(s0, s1), Math.max(s0, s1), -halfWidth - 0.45, halfWidth + 0.45, lo);
        const ob = opt(SB, this.waterAt(end) - 0.2);
        kit.block(w, top, bot, ob, BK_SKIP_BOTTOM | BK_SKIP_TOP, ob);
        const none: number[] = [];
        for (let k = 0; k < 2; k++) {
            const sign = k == 0 ? -1.0 : 1.0;
            const reach = 6.5;
            const fs = s1 - dir * 1.4, fd = sign * (halfWidth + 0.1);
            const ts = s1 - dir * 4.4, td = sign * (halfWidth + reach);
            const yFrom = SB + 0.05;
            const yTo = Math.max(this.waterAt(end) + 0.8, kit.ground(ts, td) + 0.35);
            const t = 0.7;
            const n: number[] = [];
            kit.along(fs, -dir, 0.0, n);
            kit.face(w, [fs, fd, lo, ts, td, lo, ts, td, yTo, fs, fd, yFrom], n, [opt(yFrom, this.waterAt(end) - 0.2)], none);
            const n2: number[] = [];
            kit.along(fs, dir, 0.0, n2);
            kit.face(w, [fs + dir * t, fd, lo, ts + dir * t, td, lo, ts + dir * t, td, yTo, fs + dir * t, fd, yFrom], n2, [opt(yFrom, -200.0)], none);
            kit.face(w, [fs - dir * 0.12, fd, yFrom + 0.2, ts - dir * 0.12, td, yTo + 0.2, ts + dir * (t + 0.12), td, yTo + 0.2, fs + dir * (t + 0.12), fd, yFrom + 0.2],
                [0.0, 1.0, 0.0], [bkOpt(yFrom + 0.2, -200.0, 1.0, 0.0, 2.0)], none);
            kit.face(w, [fs - dir * 0.12, fd, yFrom - 0.1, ts - dir * 0.12, td, yTo - 0.1, ts - dir * 0.12, td, yTo + 0.2, fs - dir * 0.12, fd, yFrom + 0.2],
                n, [bkOpt(yFrom + 0.3, -200.0, 1.0, 0.0, 2.0)], none);
            const n3: number[] = [];
            kit.side(ts, sign, 0.0, n3);
            kit.face(w, [ts, td, lo, ts + dir * t, td, lo, ts + dir * t, td, yTo + 0.2, ts, td, yTo + 0.2], n3, [opt(yTo, -200.0)], none);
        }
    }

    build(): BridgeBuild {
        const kit = this.kit;
        const sA = this.sA, sB = this.sB;
        const length = sB - sA;
        if (this.stone) {
            const HALF = 3.55;
            const spans: int = Math.max(2, round(length / 15.5));
            const bay = length / spans;
            const PIER = 2.0;
            const halfSpan = (bay - PIER) / 2.0;
            const crown = -1.68;
            let rise = 0.0;
            for (let i = 0; i < spans; i++) {
                rise = Math.max(rise, Math.min(halfSpan * 0.55, crown - this.waterAt(sA + (i + 0.5) * bay) - 0.45));
            }
            rise = Math.max(1.4, rise);
            for (let i = 0; i < spans; i++) {
                const arch = new BkArch();
                arch.sa = sA + i * bay;
                arch.sb = sA + (i + 1) * bay;
                arch.halfWidth = HALF;
                arch.crown = crown;
                arch.rise = rise;
                arch.halfSpan = halfSpan;
                arch.ring = 0.55;
                arch.baseMode = BK_BASE_WATER;
                arch.level = this.level;
                arch.segments = 18;
                arch.voussoir = 0.44;
                arch.seed = i * 13 + 2;
                arch.randC = this.randC;
                bkWriteArchBay(kit, this.w, arch);
            }
            for (let i = 1; i < spans; i++) {
                this.pier(sA + i * bay, PIER, HALF, crown - rise);
                // pilaster and parapet refuge over each pier
                for (let k = 0; k < 2; k++) {
                    const sign = k == 0 ? -1.0 : 1.0;
                    const s = sA + i * bay;
                    const o = opt(SB, this.waterAt(s) - 0.2);
                    kit.block(this.w, this.refuge(s, sign, 0.0, 0.3, HALF), this.refuge(s, sign, 0.0, crown - rise, HALF), o, BK_SKIP_BOTTOM, o);
                    const o2 = bkOpt(0.5, -200.0, 1.0, 0.0, 2.0);
                    kit.block(this.w, this.refuge(s, sign, 0.12, 0.5, HALF), this.refuge(s, sign, 0.12, 0.3, HALF), o2, 0, o2);
                }
            }
            bkWriteCornice(kit, this.w, sA - 2.6, sB + 2.6, HALF, 2.6);
            bkWriteDeck(kit, this.w, sA - 2.6, sB + 2.6, HALF, 5.0);
            this.abutment(sA, -1.0, HALF);
            this.abutment(sB, 1.0, HALF);
            for (let e = 0; e < 2; e++) {
                const s = e == 0 ? sA : sB;
                const dir = e == 0 ? -1.0 : 1.0;
                for (let k = 0; k < 2; k++) {
                    const sign = k == 0 ? -1.0 : 1.0;
                    bkWritePillar(kit, this.w, s + dir * 3.1, sign * (HALF - 0.1), 0.95, 0.75);
                }
            }
            this.finish();
            return bridgeTake(this.out);
        }

        // ---------------------------------------------------------------- riveted plate girders
        const spans: int = Math.max(2, round(length / 19.0));
        const bay = length / spans;
        const HALF = 3.62;
        const seat = -2.35;
        for (let i = 1; i < spans; i++) {
            this.pier(sA + i * bay, 2.4, 3.95, seat - 0.12);
        }
        this.abutment(sA, -1.0, 3.8);
        this.abutment(sB, 1.0, 3.8);
        for (let e = 0; e < 2; e++) {
            const s = e == 0 ? sA : sB;
            const dir = e == 0 ? -1.0 : 1.0;
            for (let k = 0; k < 2; k++) {
                const sign = k == 0 ? -1.0 : 1.0;
                bkWritePillar(kit, this.w, s + dir * 1.9, sign * 4.05, 1.05, 1.05);
            }
        }
        bkWriteDeck(kit, this.w, sA - 2.4, sA, 3.55, 3.0);
        bkWriteDeck(kit, this.w, sB, sB + 2.4, 3.55, 3.0);
        this.finish();

        this.out.pieces.push(skBuiltWriter());
        this.out.built.push(true);
        const iron = this.w;
        const mid = kit.frame((sA + sB) / 2.0);
        iron.cur[6] = skHorizonTan(this.world.value.terrain, kit.fX(mid), kit.fY(mid), kit.fZ(mid));
        const paintHex: int = hashFloat(this.seed, 9, 0) < 0.5 ? 0x6e3a2c : 0x3f4d4a;
        const BOTTOM = -2.28;
        const N: int = 16;
        for (let i = 0; i < spans; i++) {
            const s0 = sA + i * bay + 0.18, s1 = sA + (i + 1) * bay - 0.18;
            for (let k = 0; k < 2; k++) {
                const sign = k == 0 ? -1.0 : 1.0;
                const d = sign * HALF;
                for (let j = 0; j < N; j++) {
                    const t0 = j / N, t1 = (j + 1) / N;
                    const p = s0 + (s1 - s0) * t0, q = s0 + (s1 - s0) * t1;
                    skPaint(iron, KIND_IRON, paintHex, 0, 0);
                    this.bar(p, q, d - 0.035, d + 0.035, BOTTOM, girderTop(t0), BOTTOM, girderTop(t1));                       // web
                    this.bar(p, q, d - 0.24, d + 0.24, girderTop(t0) - 0.03, girderTop(t0) + 0.07, girderTop(t1) - 0.03, girderTop(t1) + 0.07); // top flange
                    this.bar(p, q, d - 0.24, d + 0.24, BOTTOM - 0.1, BOTTOM + 0.02, BOTTOM - 0.1, BOTTOM + 0.02);              // bottom flange
                    // rivet rows along both flanges, outer face
                    skPaint(iron, KIND_RUST, 0x5a3426, 0, 0);
                    for (let r = 0; r < 7; r++) {
                        const u = (r + 0.5) / 7.0, s = p + (q - p) * u;
                        const y = girderTop(t0 + (t1 - t0) * u);
                        for (let e = 0; e < 2; e++) {
                            const yy = e == 0 ? y - 0.13 : BOTTOM + 0.13;
                            const c: number[] = [];
                            kit.P(s, d + sign * 0.048, yy, c);
                            iron.cube(c[0], c[1], c[2], 0.05, 0.05, 0.05, SKIP_SIDE0);
                        }
                    }
                }
                for (let j = 0; j <= N; j++) {
                    const t = j / N, s = s0 + (s1 - s0) * t;
                    skPaint(iron, KIND_IRON, paintHex, 0, 0);
                    this.bar(s - 0.045, s + 0.045, d + sign * 0.03, d + sign * 0.21, BOTTOM, girderTop(t) - 0.02, BOTTOM, girderTop(t) - 0.02); // stiffener
                    this.bar(s - 0.045, s + 0.045, d - sign * 0.2, d - sign * 0.03, BOTTOM, girderTop(t) - 0.02, BOTTOM, girderTop(t) - 0.02);
                    skPaint(iron, KIND_RUST, 0x5a3426, 0, 0);
                    for (let y = BOTTOM + 0.35; y < girderTop(t) - 0.25; y += 0.21) {
                        const c: number[] = [];
                        kit.P(s, d + sign * 0.222, y, c);
                        iron.cube(c[0], c[1], c[2], 0.04, 0.045, 0.045, 0);
                    }
                }
                skPaint(iron, KIND_IRON, 0x23231f, 0, 0);
                for (let e = 0; e < 2; e++) {
                    const s = e == 0 ? s0 + 0.25 : s1 - 0.25;
                    this.bar(s - 0.3, s + 0.3, d - 0.3, d + 0.3, seat - 0.02, BOTTOM - 0.1, seat - 0.02, BOTTOM - 0.1);   // bearings
                }
            }
            // cross girders, rail bearers and the diagonal bracing seen from below
            for (let s = s0 + 0.4; s < s1; s += 2.4) {
                skPaint(iron, KIND_IRON, 0x2d2c28, 0, 0);
                this.bar(s - 0.09, s + 0.09, -HALF, HALF, -1.75, BK_DECK - 0.06, -1.75, BK_DECK - 0.06);
                const e = Math.min(s1 - 0.4, s + 2.4);
                const a1: number[] = [];
                kit.P(s, -HALF + 0.1, -2.1, a1);
                const b1: number[] = [];
                kit.P(e, HALF - 0.1, -2.1, b1);
                iron.beam(a1, b1, 0.1, 0.05, 0);
                const a2: number[] = [];
                kit.P(s, HALF - 0.1, -2.1, a2);
                const b2: number[] = [];
                kit.P(e, -HALF + 0.1, -2.1, b2);
                iron.beam(a2, b2, 0.1, 0.05, 0);
            }
            for (let k = 0; k < 2; k++) {
                const d = k == 0 ? -0.75 : 0.75;
                skPaint(iron, KIND_IRON, 0x2d2c28, 0, 0);
                this.bar(s0, s1, d - 0.08, d + 0.08, -1.5, BK_DECK - 0.06, -1.5, BK_DECK - 0.06);
            }
            skPaint(iron, KIND_TIMBER, 0x40362a, 0, 0);
            this.bar(s0 - 0.18, s1 + 0.18, -HALF + 0.05, HALF - 0.05, BK_DECK - 0.07, BK_DECK, BK_DECK - 0.07, BK_DECK);
        }
        this.finish();
        return bridgeTake(this.out);
    }

    private refuge(s: number, sign: number, grow: number, y: number, half: number): BkRect {
        return new BkRect(s - 0.75 - grow, s + 0.75 + grow, sign * (half - 0.05), sign * (half + 0.3 + grow), y);
    }

    /** Hexahedron from two cross sections (d0..d1 by y0..y1 at s0, y0b..y1b at s1). */
    private bar(s0: number, s1: number, d0: number, d1: number, y0: number, y1: number, y0b: number, y1b: number): void {
        const kit = this.kit;
        const b: number[] = [];
        kit.P(s0, d0, y0, b);
        kit.P(s1, d0, y0b, b);
        kit.P(s1, d1, y0b, b);
        kit.P(s0, d1, y0, b);
        const t: number[] = [];
        kit.P(s0, d0, y1, t);
        kit.P(s1, d0, y1b, t);
        kit.P(s1, d1, y1b, t);
        kit.P(s0, d1, y1, t);
        this.w.hexa(b, t, 0);
    }

    /** Drops the last piece if nothing was written to it (an empty writer would still cost a draw). */
    private finish(): void {
        if (this.w.count == 0) {
            this.out.pieces.pop();
            this.out.built.pop();
        }
    }
}

function girderTop(t: number): number {
    return 0.36 + 0.62 * skSin(Math.PI * Math.min(1.0, Math.max(0.0, t * 1.15 - 0.075)));
}
