// Where golden-line's trees stand (src/world/chunk.js's buildTrees), ported to tslang.
// golden-line (MIT): see examples/golden_line/golden_line.ts.
//
// Every chunk plants woodland on jittered grids, scrub, hedgerows, the composed opening, lineside thorn,
// bank scrub, waterside growth and town gardens, then groups the trees by 50 m cell and species. The
// values the renderer reads go through f32, as the original's Float32Array does.

import {
    World, Terrain, Track, Noise, Segment, Feature, Biome, TownPlan,
    hashFloat, toInt32, smoothstep, lerp, hypot2,
    CHUNK_LEN, TERRAIN_HALF_W, SUN_DIR_X, SUN_DIR_Z, NO_WATER, LINE_TUNNEL, LINE_BRIDGE,
    SEG_VIADUCT, SEG_RIVER, SEG_LAKE, SEG_TOWN, OPENING_Z0, OPENING_Z1, OPENING_NEAR, OPENING_FAR,
} from "./golden_line_world";

export const TREE_SPRUCE: int = 0;
export const TREE_PINE: int = 1;
export const TREE_OAK: int = 2;
export const TREE_POPLAR: int = 3;
export const TREE_BUSH: int = 4;
export const TREE_TYPES: int = 5;
// x, y, z (chunk-local), scale, yaw, tint, seed, horizon tangent
export const TREE_STRIDE: int = 8;
const TREE_CELL_SIZE = 50.0;
const CELLS_ACROSS: int = 105;
const CELLS_ALONG: int = 8;

const CROWN_HORIZON_STEPS: number[] = [7.0, 14.0, 24.0, 36.0, 52.0, 72.0, 98.0, 130.0, 170.0, 220.0, 285.0, 365.0, 465.0, 590.0, 740.0];

// The planting of the opening shot, placed by hand: z, metres from the line, oak (1) or poplar (0), scale.
const OPENING_TREES: number[] = [
    1649.0, 25.8, 0.0, 0.5, 1652.5, 27.4, 0.0, 0.38, 1681.0, 25.0, 1.0, 0.62, 1706.0, 24.4, 0.0, 0.7,
    1709.5, 26.8, 0.0, 0.46, 1724.0, 15.5, 0.0, 0.42, 1731.0, 24.6, 0.0, 0.97, 1736.0, 26.4, 0.0, 0.56,
    1740.0, 23.6, 0.0, 0.55, 1749.0, 24.4, 0.0, 0.9, 1759.0, 25.8, 0.0, 0.5, 1774.0, 24.6, 0.0, 0.9,
    1789.0, 24.6, 0.0, 0.62, 1798.0, 26.0, 0.0, 0.9, 1815.0, 24.2, 0.0, 0.95, 1837.0, 26.4, 1.0, 0.55,
    1850.0, 24.4, 0.0, 0.86, 1856.0, 26.2, 0.0, 0.58, 1866.0, 24.6, 0.0, 0.94, 1886.0, 25.6, 1.0, 0.66,
    1907.0, 24.5, 0.0, 0.88, 1924.0, 26.3, 0.0, 0.52, 1928.0, 24.7, 0.0, 0.72, 1957.0, 26.8, 1.0, 0.72,
    1975.0, 24.4, 0.0, 0.78, 1979.0, 26.1, 0.0, 0.56, 2006.0, 25.0, 0.0, 0.64, 2031.0, 26.5, 1.0, 0.6,
    2050.0, 24.6, 0.0, 0.74, 2054.0, 25.9, 0.0, 0.5,
    // standard trees in the far hedge
    1668.0, 61.5, 1.0, 0.6, 1717.0, 62.0, 1.0, 0.5, 1760.0, 60.9, 1.0, 0.72, 1842.0, 62.4, 1.0, 0.52,
    1926.0, 61.2, 1.0, 0.66, 2014.0, 61.8, 1.0, 0.58,
];

// The value a Float32Array would hold.
export function toF32(v: number): number {
    const f: f32 = v;
    const back: number = f;
    return back;
}

@final
class TreeItem {
    constructor(public x: number, public y: number, public z: number, public d: number, public type: int,
        public scale: number, public yaw: number, public tint: number, public seed: number) {
    }
}

// One chunk's trees: per 50 m cell a box (min x y z, max x y z, chunk-local z) and, per species, the
// first tree and how many; then TREE_STRIDE values per tree.
@final
export class TreeChunk {
    boxes: number[] = [];
    ranges: int[] = [];
    data: number[] = [];

    get cellCount(): int {
        return this.ranges.length / (TREE_TYPES * 2);
    }

    get treeCount(): int {
        return this.data.length / TREE_STRIDE;
    }
}

class Planter {
    list: TreeItem[] = [];
    // The bridge decks' [spanA, spanB] and the lakes' [offset, rx, fz, rz] (sides apart), copied out of the
    // terrain's features, which do not change once worked out.
    private bridges: number[] = [];
    private lakes: number[] = [];
    private lakeSides: int[] = [];

    constructor(private world: Shared<World>, private z0: number, private z1: number) {
        const w = world.value;
        const terrain = w.terrain;
        for (const sIndex of w.layout.inRange(z0 - 500.0, z1 + 500.0)) {
            const s = w.layout.segments[sIndex];
            if (s.type == SEG_VIADUCT || s.type == SEG_RIVER) {
                const f = terrain.bridgeSpan(s);
                this.bridges.push(f.spanA);
                this.bridges.push(f.spanB);
            } else if (s.type == SEG_LAKE) {
                const f = terrain.features(s);
                this.lakeSides.push(f.side);
                this.lakes.push(f.offset);
                this.lakes.push(f.rx);
                this.lakes.push(f.fz);
                this.lakes.push(f.rz);
            }
        }
    }

    biomeAt(z: number): Biome {
        const key = Math.floor(z / 20.0);
        return this.world.value.terrain.biomeAt(key * 20.0 + 10.0);
    }

    // The composed parcels of the opening: nothing grows there by chance.
    inOpeningField(z: number, d: number): boolean {
        return z > OPENING_Z0 && z < OPENING_Z1 && d > OPENING_NEAR && d < OPENING_FAR;
    }

    // Between the carriage and the water only low growth, so the lake is seen from the line.
    lakeView(z: number, d: number): boolean {
        const lakes = this.lakes;
        for (let i = 0; i < this.lakeSides.length; i++) {
            const sd = this.lakeSides[i] * d;
            if (sd > 9.0 && sd < lakes[i * 4] - 0.6 * lakes[i * 4 + 1] && Math.abs(z - lakes[i * 4 + 2]) < 0.9 * lakes[i * 4 + 3]) {
                return true;
            }
        }
        return false;
    }

    blocked(x: number, z: number, h: number, d: number): boolean {
        const terrain = this.world.value.terrain;
        const ad = Math.abs(terrain.perpendicularD(x, z));
        if (ad < 8.4) {
            // Under a high bridge deck low trees may grow beneath the line, and the hill over a tunnel is just hill.
            let under = false;
            for (let i = 0; i < this.bridges.length; i += 2) {
                if (z > this.bridges[i] + 4.0 && z < this.bridges[i + 1] - 4.0) {
                    under = true;
                    break;
                }
            }
            const buried = !under && terrain.lineStateAt(z) == LINE_TUNNEL;
            if (!buried && (!under || this.world.value.track.Y(z) - h < 15.0 || ad < 6.0)) {
                return true;
            }
        }
        const level = terrain.waterLevelAt(x, z);
        if (level != NO_WATER && h < level + 0.25) {
            return true;
        }
        if (terrain.townInfluence(x, z)) {
            const p = terrain.townPlan as TownPlan;
            if (Math.abs(z - p.zc) < 64.0 && Math.abs(d) < 18.0) {
                return true;
            }
            for (const s of p.streets) {
                if (z > s.z0 - 2.0 && z < s.z1 + 2.0 && Math.abs(d - s.d) < s.width / 2.0 + 1.8) {
                    return true;
                }
            }
            for (const l of p.lanes) {
                if (Math.abs(z - l.z) < l.width / 2.0 + 1.8 && d > Math.min(l.d0, l.d1) && d < Math.max(l.d0, l.d1)) {
                    return true;
                }
            }
            for (const house of p.houses) {
                if (hypot2(d - house.d, z - house.z) < house.radius + 1.0) {
                    return true;
                }
            }
            if (hypot2(d - p.churchD, z - p.churchZ) < 17.0) {
                return true;
            }
        }
        return false;
    }

    add(x: number, h: number, z: number, d: number, kind: int, size: number, key: int) {
        let type = kind;
        let scale = size;
        // The lineside fence runs about ten metres out: no bush grows through it.
        if (type == TREE_BUSH && Math.abs(d) < 14.6) {
            return;
        }
        if (type != TREE_BUSH && this.lakeView(z, d)) {
            if (hashFloat(key, 4, 0) > 0.2) {
                return;
            }
            type = TREE_BUSH;
            scale *= 0.8;
        }
        this.list.push(new TreeItem(x, h - 0.12, z, d, type, scale,
            hashFloat(key, 1, 0) * Math.PI * 2.0, hashFloat(key, 2, 0), hashFloat(key, 3, 0)));
    }

    // Woodland and scattered trees on jittered grids that get coarser with distance from the line.
    woodland(chunkIndex: int) {
        for (let bi = 0; bi < 3; bi++) {
            for (let sign = -1; sign <= 1; sign += 2) {
                this.woodlandBand(chunkIndex, bi, sign);
            }
        }
    }

    // One band (0 near .. 2 far) of the woodland on one side (sign -1 or 1).
    woodlandBand(chunkIndex: int, bi: int, sign: int) {
        const terrain = this.world.value.terrain;
        const track = this.world.value.track;
        const noise = this.world.value.noise;
        const z0 = this.z0;
        const z1 = this.z1;
        const bandMin: number[] = [0.0, 330.0, 1000.0];
        const bandMax: number[] = [330.0, 1000.0, 2150.0];
        const bandStep: number[] = [6.4, 11.0, 19.0];
        const bandBoost: number[] = [1.0, 1.28, 1.75];
        {
            const step = bandStep[bi];
            {
                const nz: int = Math.ceil(CHUNK_LEN / step);
                const nd: int = Math.ceil((bandMax[bi] - bandMin[bi]) / step);
                for (let iz = 0; iz < nz; iz++) {
                    for (let id = 0; id < nd; id++) {
                        const key: int = Math.imul(chunkIndex, 100003) ^ (bi * 7919) ^ (sign * 104729) ^ (iz * 1201 + id);
                        const z = z0 + (iz + 0.1 + 0.8 * hashFloat(key, 5, 0)) * (CHUNK_LEN / nz);
                        const d = sign * (bandMin[bi] + (id + 0.1 + 0.8 * hashFloat(key, 6, 0)) * step);
                        const x = track.X(z) + d;
                        const h = terrain.height(x, z, false);
                        const e = step * 0.5;
                        const slope = hypot2(terrain.height(x + e, z, false) - h, terrain.height(x, z + e, false) - h) / e;
                        const biome = this.biomeAt(z);
                        const forest = terrain.forestAt(x, z, h, slope, d, biome);
                        const roll = hashFloat(key, 7, 0);
                        const lone = bi == 0 && roll > 0.9945;
                        if (roll > forest * 0.96 && !lone) {
                            continue;
                        }
                        if (this.blocked(x, z, h, d) || this.inOpeningField(z, d)) {
                            continue;
                        }
                        const species = noise.noise2(x / 170.0 + 7.0, z / 170.0 - 3.0) + (hashFloat(key, 8, 0) - 0.5) * 0.55;
                        const conifer = Math.max(biome.pine, biome.tunnel * 0.6, smoothstep(450.0, 800.0, Math.abs(d)) * 0.75);
                        let type: int = TREE_OAK;
                        if (hashFloat(key, 9, 0) < conifer * 0.9) {
                            type = species > -0.05 ? TREE_SPRUCE : TREE_PINE;
                        } else if (species > 0.34) {
                            type = TREE_SPRUCE;
                        } else if (species < -0.44) {
                            type = TREE_POPLAR;
                        }
                        if (bi == 0 && forest < 0.55 && hashFloat(key, 10, 0) < 0.2) {
                            type = TREE_BUSH;
                        }
                        if (lone) {
                            type = hashFloat(key, 11, 0) < 0.7 ? TREE_OAK : TREE_POPLAR;
                        }
                        let scale = lerp(0.68, 1.25, hashFloat(key, 12, 0)) * bandBoost[bi];
                        if (forest > 0.75 && biome.pine > 0.5) {
                            scale *= 1.08;
                        }
                        this.add(x, h, z, d, type, scale, key);
                        // Understorey along forest edges closes the gap between trunks and ground.
                        if (bi == 0 && forest > 0.35 && Math.abs(d) < 120.0 && hashFloat(key, 13, 0) < 0.22) {
                            const bx = x + (hashFloat(key, 14, 0) - 0.5) * 5.0;
                            const bz = z + (hashFloat(key, 15, 0) - 0.5) * 5.0;
                            const bh = terrain.height(bx, bz, false);
                            if (bz >= z0 && bz < z1 && !this.blocked(bx, bz, bh, bx - track.X(bz))) {
                                this.add(bx, bh, bz, bx - track.X(bz), TREE_BUSH, lerp(0.6, 1.1, hashFloat(key, 16, 0)), key ^ 55);
                            }
                        }
                    }
                }
            }
        }
    }

    // Scrub on the open sides of the viaduct valley and the fells: gorse, hawthorn and bracken in clumps,
    // thick in some folds of the ground and missing from the next.
    scrub() {
        const terrain = this.world.value.terrain;
        const track = this.world.value.track;
        const SCRUB = 12.0;
        for (let z = this.z0 + SCRUB * 0.5; z < this.z1; z += SCRUB) {
            const biome = this.biomeAt(z);
            if (Math.max(biome.viaduct, biome.tunnel * 0.5) < 0.35) {
                continue;
            }
            for (let off = -520.0; off <= 520.0 && this.list.length < 5300; off += SCRUB) {
                const key: int = toInt32(Math.round(z * 1.9) * 6151.0 + Math.round(off * 1.3) * 389.0);
                const cz = z + (hashFloat(key, 51, 0) - 0.5) * SCRUB;
                const d = off + (hashFloat(key, 52, 0) - 0.5) * SCRUB;
                if (Math.abs(d) < 22.0) {
                    continue;
                }
                const cx = track.X(cz) + d;
                if (this.world.value.noise.noise2(cx / 57.0 - 11.0, cz / 57.0 + 3.0) < 0.03 || hashFloat(key, 53, 0) > 0.7) {
                    continue;
                }
                const size: int = 2 + Math.floor(hashFloat(key, 54, 0) * 5.0);
                for (let i = 0; i < size; i++) {
                    const x = cx + (hashFloat(key, 60 + i, 0) - 0.5) * 8.0;
                    const at = cz + (hashFloat(key, 70 + i, 0) - 0.5) * 8.0;
                    if (at < this.z0 || at >= this.z1) {
                        continue;
                    }
                    const h = terrain.height(x, at, false);
                    const dd = x - track.X(at);
                    if (this.blocked(x, at, h, dd)) {
                        continue;
                    }
                    this.add(x, h, at, dd, TREE_BUSH, lerp(0.55, 1.45, hashFloat(key, 80 + i, 0) * hashFloat(key, 90 + i, 0) + 0.2),
                        key ^ Math.imul(i, 977));
                }
            }
        }
    }

    // Hedgerows follow field boundaries, with the odd standard tree.
    hedgerows() {
        const terrain = this.world.value.terrain;
        const track = this.world.value.track;
        const HS = 2.7;
        for (let z = this.z0 + HS * 0.5; z < this.z1; z += HS) {
            const biome = this.biomeAt(z);
            if (biome.pine > 0.5 || biome.tunnel > 0.5) {
                continue;
            }
            const cx = track.X(z);
            for (let d = -300.0; d <= 300.0; d += HS) {
                if (Math.abs(d) < 12.0) {
                    continue;
                }
                const key: int = toInt32(Math.round(z * 3.7) * 7717.0 + Math.round(d * 2.3));
                const jx = cx + d + (hashFloat(key, 21, 0) - 0.5) * 1.5;
                const jz = z + (hashFloat(key, 22, 0) - 0.5) * 1.5;
                if (jz < this.z0 || jz >= this.z1) {
                    continue;
                }
                const f = terrain.fieldAt(jx, jz);
                if (!f.hedge || f.track || f.edge > 1.7) {
                    continue;
                }
                if (hashFloat(key, 23, 0) > 0.86) {
                    continue;
                }
                const h = terrain.height(jx, jz, false);
                const dd = jx - track.X(jz);
                if (this.blocked(jx, jz, h, dd) || terrain.townInfluence(jx, jz)) {
                    continue;
                }
                const slope = Math.abs(terrain.height(jx + 3.0, jz, false) - h) / 3.0;
                if (slope > 0.4) {
                    continue;
                }
                const roll = hashFloat(key, 24, 0);
                if (roll < 0.045) {
                    this.add(jx, h, jz, dd, TREE_OAK, lerp(0.62, 1.05, hashFloat(key, 25, 0)), key);
                } else {
                    this.add(jx, h, jz, dd, TREE_BUSH, lerp(0.74, 1.3, hashFloat(key, 25, 0)), key);
                }
            }
        }
    }

    // The composed opening: placed straight into the list, between the line and the lake. The seed
    // picks the prototype within the species.
    opening() {
        for (let i = 0; i < OPENING_TREES.length / 4; i++) {
            const z = OPENING_TREES[i * 4];
            const d = OPENING_TREES[i * 4 + 1];
            const oak = OPENING_TREES[i * 4 + 2] > 0.5;
            const scale = OPENING_TREES[i * 4 + 3];
            if (z < this.z0 || z >= this.z1) {
                continue;
            }
            const x = this.world.value.track.X(z) + d;
            const key: int = 90001 + i;
            this.list.push(new TreeItem(x, this.world.value.terrain.height(x, z, false) - 0.12, z, d, oak ? TREE_OAK : TREE_POPLAR, scale,
                hashFloat(key, 1, 0) * Math.PI * 2.0, 0.25 + 0.6 * hashFloat(key, 2, 0), oak ? 0.0075 : 0.0101));
        }
    }

    // Along the near side of the line: ragged clumps of thorn, bracken and bramble, bunched in places and
    // missing for long stretches. Not by the opening shot, by towns, nor at tunnels and bridges.
    lineside() {
        const terrain = this.world.value.terrain;
        const track = this.world.value.track;
        const noise = this.world.value.noise;
        for (let z = this.z0 + 1.6; z < this.z1; z += 3.2) {
            if (z > OPENING_Z0 - 20.0 && z < OPENING_Z1 + 20.0) {
                continue;
            }
            const biome = this.biomeAt(z);
            if (biome.town > 0.1 || biome.tunnel > 0.15 || biome.viaduct > 0.4) {
                continue;
            }
            if (noise.noise2(z / 31.0 + 4.7, 0.37) + 0.35 * noise.noise2(z / 11.0, 8.1) < 0.2) {
                continue;
            }
            const key: int = toInt32(Math.round(z * 7.3) * 4099.0);
            const count: int = 1 + Math.floor(hashFloat(key, 91, 0) * 3.0);
            for (let i = 0; i < count; i++) {
                const d = -(8.6 + hashFloat(key, 92 + i, 0) * hashFloat(key, 96 + i, 0) * 11.0);
                const at = z + (hashFloat(key, 100 + i, 0) - 0.5) * 3.4;
                if (at < this.z0 || at >= this.z1) {
                    continue;
                }
                const x = track.X(at) + d;
                const h = terrain.height(x, at, false);
                const level = terrain.waterLevelAt(x, at);
                const state = terrain.lineStateAt(at);
                if ((level != NO_WATER && h < level + 0.3) || state == LINE_TUNNEL || state == LINE_BRIDGE) {
                    continue;
                }
                if (h - track.Y(at) > 1.6) {
                    continue;
                }
                this.list.push(new TreeItem(x, h - 0.12, at, d, TREE_BUSH, 0.2 + 0.3 * hashFloat(key, 104 + i, 0),
                    hashFloat(key, 108 + i, 0) * 6.283, hashFloat(key, 112 + i, 0), hashFloat(key, 116 + i, 0)));
            }
        }
    }

    // Under the viaduct the river banks are thick with alder and willow scrub.
    bankScrub() {
        const terrain = this.world.value.terrain;
        const track = this.world.value.track;
        for (const segIndex of this.world.value.layout.inRange(this.z0 - 700.0, this.z1 + 700.0)) {
            const seg = this.world.value.layout.segments[segIndex];
            if (seg.type != SEG_VIADUCT) {
                continue;
            }
            const f = terrain.features(seg);
            for (let i = 0; i < 1500; i++) {
                const key: int = toInt32(seg.index * 49979687.0 + i);
                const x = f.fx + (hashFloat(key, 36, 0) - 0.5) * 880.0;
                const bank = hashFloat(key, 37, 0) < 0.5 ? -1.0 : 1.0;
                const z = terrain.valleyRiverZ(seg, f, x) + bank * (9.0 + hashFloat(key, 38, 0) * hashFloat(key, 39, 0) * 20.0);
                if (z < this.z0 || z >= this.z1 || this.list.length >= 5600) {
                    continue;
                }
                if (this.world.value.noise.noise2(x / 41.0 - 7.0, z / 41.0 + 5.0) < -0.05) {
                    continue;
                }
                const h = terrain.height(x, z, false);
                const d = x - track.X(z);
                if (this.blocked(x, z, h, d)) {
                    continue;
                }
                this.add(x, h, z, d, TREE_BUSH, lerp(0.55, 1.35, hashFloat(key, 40, 0)), key);
            }
        }
    }

    // Waterside growth: willowy clumps and poplar stands along banks.
    waterside() {
        const terrain = this.world.value.terrain;
        const track = this.world.value.track;
        for (const segIndex of this.world.value.layout.inRange(this.z0 - 500.0, this.z1 + 500.0)) {
            const seg = this.world.value.layout.segments[segIndex];
            if (seg.type != SEG_RIVER && seg.type != SEG_LAKE) {
                continue;
            }
            const f = terrain.features(seg);
            for (let i = 0; i < 900; i++) {
                const key: int = toInt32(seg.index * 15485863.0 + i);
                let x = 0.0;
                let z = 0.0;
                if (seg.type == SEG_RIVER) {
                    x = f.fx + (hashFloat(key, 31, 0) - 0.5) * 760.0;
                    const side = hashFloat(key, 32, 0) < 0.5 ? -1.0 : 1.0;
                    z = terrain.riverZ(seg, f, x) + side * (terrain.riverWidth(seg, f, x) + 3.0 + hashFloat(key, 33, 0) * 12.0);
                } else {
                    const a = hashFloat(key, 31, 0) * Math.PI * 2.0;
                    const q = 1.1 + hashFloat(key, 32, 0) * 0.32;
                    x = f.fx + Math.cos(a) * f.rx * q;
                    z = f.fz + Math.sin(a) * f.rz * q;
                }
                if (z < this.z0 || z >= this.z1) {
                    continue;
                }
                if (this.world.value.noise.noise2(x / 55.0 + 19.0, z / 55.0) < 0.08) {
                    continue;
                }
                const h = terrain.height(x, z, false);
                const d = x - track.X(z);
                if (Math.abs(d) < 22.0 || this.blocked(x, z, h, d)) {
                    continue;
                }
                const roll = hashFloat(key, 34, 0);
                const type: int = roll < 0.38 ? TREE_BUSH : roll < 0.66 ? TREE_OAK : roll < 0.82 ? TREE_POPLAR : TREE_SPRUCE;
                this.add(x, h, z, d, type, lerp(0.6, 1.1, hashFloat(key, 35, 0)), key);
            }
        }
    }

    // Gardens and churchyard trees in the towns.
    gardens() {
        const terrain = this.world.value.terrain;
        const track = this.world.value.track;
        for (const segIndex of this.world.value.layout.inRange(this.z0 - 300.0, this.z1 + 300.0)) {
            const seg = this.world.value.layout.segments[segIndex];
            if (seg.type != SEG_TOWN) {
                continue;
            }
            const planZc = (terrain.features(seg).plan as TownPlan).zc;
            for (let i = 0; i < 260; i++) {
                const key: int = toInt32(seg.index * 32452843.0 + i);
                const d = (hashFloat(key, 41, 0) - 0.5) * 340.0;
                const z = planZc + (hashFloat(key, 42, 0) - 0.5) * 430.0;
                if (z < this.z0 || z >= this.z1) {
                    continue;
                }
                const x = track.X(z) + d;
                const h = terrain.height(x, z, false);
                if (this.blocked(x, z, h, d)) {
                    continue;
                }
                const roll = hashFloat(key, 43, 0);
                this.add(x, h, z, d, roll < 0.45 ? TREE_OAK : roll < 0.62 ? TREE_POPLAR : TREE_BUSH, lerp(0.5, 0.95, hashFloat(key, 44, 0)), key);
            }
        }
    }

    // Skyline toward the sun as seen from the crown, so woods in a hill's shadow go dark together.
    crownHorizon(t: TreeItem): number {
        const y = t.y + 6.5 * t.scale;
        let best = -0.2;
        for (let i = 1; i < CROWN_HORIZON_STEPS.length; i++) {
            const dist = CROWN_HORIZON_STEPS[i];
            const h = this.world.value.terrain.naturalRaw(t.x + SUN_DIR_X * dist, t.z + SUN_DIR_Z * dist, false);
            best = Math.max(best, (h - y) / dist);
        }
        return best;
    }
}

// The trees of chunk `index` (chunk.js's buildTrees).
export function buildTrees(world: Shared<World>, index: int): TreeChunk {
    const builder = new TreeBuilder(world, index);
    while (!builder.step()) {
    }
    return builder.takeTrees();
}

// The cells a TreeBuilder step writes out.
const TB_CELLS: int = 24;

// Plants chunk `index`'s trees a piece a step (buildTrees's work, in its order), so that a streamed chunk can
// be spread over frames: the woodland a band and side at a time, the other plantings, then the cells.
@final
export class TreeBuilder {
    out = new TreeChunk();
    private stage = 0;
    private planter: Planter;
    private z0: number;
    private chunkIndex: int;
    // the grouping: cells in the order they are first met, each cell's trees of each species in list order
    // (a counting sort by cell and species)
    private order: int[] = [];
    private starts: int[] = [];
    private sorted: int[] = [];
    private cell: int = 0;
    private written: int = 0;

    constructor(world: Shared<World>, index: int) {
        const z0 = index * CHUNK_LEN;
        const z1 = z0 + CHUNK_LEN;
        world.value.layout.ensure(z1 + 900.0);
        this.z0 = z0;
        this.planter = new Planter(world, z0, z1);
        this.chunkIndex = Math.round(z0 / CHUNK_LEN);
    }

    get done(): boolean {
        return this.stage >= 11;
    }

    /** The finished trees, given up (the builder is left none). */
    takeTrees(): TreeChunk {
        let trees = new TreeChunk();
        [trees, this.out] = [this.out, trees];
        return trees;
    }

    // One piece; true once the trees are complete.
    step(): boolean {
        const planter = this.planter;
        const stage = this.stage;
        if (stage < 6) {
            // (bands near to far, the left side first)
            planter.woodlandBand(this.chunkIndex, stage >> 1, (stage & 1) == 0 ? -1 : 1);
            this.stage++;
        } else if (stage == 6) {
            planter.scrub();
            this.stage++;
        } else if (stage == 7) {
            planter.hedgerows();
            this.stage++;
        } else if (stage == 8) {
            planter.opening();
            planter.lineside();
            planter.bankScrub();
            planter.waterside();
            planter.gardens();
            this.stage++;
        } else if (stage == 9) {
            this.group();
            this.stage++;
        } else if (stage == 10) {
            this.writeCells();
        }
        return this.done;
    }

    // Group by cell and species, cells in the order they are first met.
    private group() {
        const list = this.planter.list;
        const z0 = this.z0;
        const cellOf: int[] = [];
        for (let i = 0; i < CELLS_ACROSS * CELLS_ALONG; i++) {
            cellOf.push(-1);
        }
        const order = this.order;
        const cellOfTree: int[] = [];
        for (const t of list) {
            const cx: int = Math.floor((t.d + TERRAIN_HALF_W) / TREE_CELL_SIZE);
            const cz: int = Math.floor((t.z - z0) / TREE_CELL_SIZE) + 2;
            const key = cx * CELLS_ALONG + cz;
            if (cellOf[key] < 0) {
                cellOf[key] = order.length;
                order.push(key);
            }
            cellOfTree.push(cellOf[key]);
        }
        const buckets = order.length * TREE_TYPES;
        const starts = this.starts;
        for (let b = 0; b <= buckets; b++) {
            starts.push(0);
        }
        for (let i = 0; i < list.length; i++) {
            const type = list[i].type;
            if (type >= 0 && type < TREE_TYPES) {
                starts[cellOfTree[i] * TREE_TYPES + type + 1]++;
            }
        }
        for (let b = 0; b < buckets; b++) {
            starts[b + 1] += starts[b];
        }
        const sorted = this.sorted;
        for (let k = 0; k < starts[buckets]; k++) {
            sorted.push(0);
        }
        const fill: int[] = [];
        for (let b = 0; b < buckets; b++) {
            fill.push(starts[b]);
        }
        for (let i = 0; i < list.length; i++) {
            const type = list[i].type;
            if (type >= 0 && type < TREE_TYPES) {
                const b = cellOfTree[i] * TREE_TYPES + type;
                sorted[fill[b]] = i;
                fill[b]++;
            }
        }
    }

    // The next cells' trees, by species, with their boxes.
    private writeCells() {
        const planter = this.planter;
        const list = planter.list;
        const out = this.out;
        const z0 = this.z0;
        const starts = this.starts;
        const sorted = this.sorted;
        let w = this.written;
        const end: int = this.cell + TB_CELLS < this.order.length ? this.cell + TB_CELLS : this.order.length;
        for (let c = this.cell; c < end; c++) {
            let minX = 1e9;
            let minY = 1e9;
            let minZ = 1e9;
            let maxX = -1e9;
            let maxY = -1e9;
            let maxZ = -1e9;
            for (let type = 0; type < TREE_TYPES; type++) {
                const first = w;
                const b = c * TREE_TYPES + type;
                for (let k = starts[b]; k < starts[b + 1]; k++) {
                    const t = list[sorted[k]];
                    out.data.push(toF32(t.x));
                    out.data.push(toF32(t.y));
                    out.data.push(toF32(t.z - z0));
                    out.data.push(toF32(t.scale));
                    out.data.push(toF32(t.yaw));
                    out.data.push(toF32(t.tint));
                    out.data.push(toF32(t.seed));
                    out.data.push(toF32(planter.crownHorizon(t)));
                    w++;
                    minX = Math.min(minX, t.x);
                    minY = Math.min(minY, t.y);
                    minZ = Math.min(minZ, t.z - z0);
                    maxX = Math.max(maxX, t.x);
                    maxY = Math.max(maxY, t.y);
                    maxZ = Math.max(maxZ, t.z - z0);
                }
                out.ranges.push(first);
                out.ranges.push(w - first);
            }
            out.boxes.push(minX);
            out.boxes.push(minY);
            out.boxes.push(minZ);
            out.boxes.push(maxX);
            out.boxes.push(maxY);
            out.boxes.push(maxZ);
        }
        this.written = w;
        this.cell = end;
        if (end >= this.order.length) {
            this.stage++;
        }
    }
}
