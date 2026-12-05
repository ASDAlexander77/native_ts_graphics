// The Golden Line's steam textures: a port of golden-line's src/effects/noise3d.js and puff-atlas.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// - The air's noise volume (64^3, tiling): R soft fbm, G billows (inverted cellular, round lumps), B fine
//   fbm; it tears and churns the steam in world space.
// - The puff atlas, baked on the GPU at start-up (shaders/golden_line_puffs.hlsl): each of its sixteen
//   tiles a real 3D cauliflower of billows, ray-marched toward the viewer and lit from six directions
//   ("six-way lighting"), so a flat card shades like a solid mass. Atlas A: light from +X, +Y, -X, -Y;
//   atlas B: from the front, from behind, coverage, thickness. Both carry their full mip chains.

import { App, BindingLayoutDesc, BindingSetDesc, CommandList } from "../../core/donut";
import { Rng } from "./golden_line_world";

export const PF_ATLAS_COLS: int = 4;
export const PF_VARIANTS: int = 16;
export const PF_WISPY_FIRST: int = 12;       // variants 12..15 are torn shreds, used for the thinning tail
const PF_TILE: int = 256;
const PF_GRID: int = 128;
const PF_SPHERES: int = 40;
const PF_N: int = 64;                        // the noise volumes' size
const PF_PERLIN_PERIOD: int = 16;            // lattice cells across the gradient-noise volume
const PF_SIZE: int = PF_TILE * PF_ATLAS_COLS;
const PF_LEVELS: int = 11;                   // 1024 down to 1
// per variant: the 40 lobes (centre, radius), then (seed xyz, wispy)
const PF_VARIANT_FLOATS: int = (PF_SPHERES + 1) * 4;

// mulberry32, as core/rng.js gives it
@final
class PfRand {
    private s: int;
    constructor(seed: int) {
        this.s = seed;
    }
    next(): number {
        this.s = this.s + 0x6d2b79f5;
        let t: int = this.s;
        t = Math.imul(t ^ pfUshr(t, 15), t | 1);
        t = t ^ (t + Math.imul(t ^ pfUshr(t, 7), t | 61));
        const d: number = t ^ pfUshr(t, 14);
        return (d < 0.0 ? d + 4294967296.0 : d) / 4294967296.0;
    }
}

function pfUshr(x: int, n: int): int {
    return (x >> n) & ((1 << (32 - n)) - 1);
}

// ---------------------------------------------------------------- the air's noise volume (noise3d.js)

// One octave of value noise, `period` cells across the tile, smoothly interpolated (Float32Array values).
function pfValueOctave(period: int, seed: int): f32[] {
    const rand = new PfRand(seed);
    const t: f32[] = [];
    for (let i = 0; i < period * period * period; i++) {
        t.push(<f32>rand.next());
    }
    const idx: int[] = [];
    const idx1: int[] = [];
    const w: f32[] = [];
    for (let i = 0; i < PF_N; i++) {
        const f = (i / PF_N) * period;
        const k: int = Math.floor(f);
        idx.push(k % period);
        idx1.push((k + 1) % period);
        const u = f - k;
        w.push(<f32>(u * u * (3.0 - 2.0 * u)));
    }
    const out: f32[] = [];
    for (let z = 0; z < PF_N; z++) {
        const z0 = idx[z] * period * period, z1 = idx1[z] * period * period;
        const wz: number = w[z];
        for (let y = 0; y < PF_N; y++) {
            const y0 = idx[y] * period, y1 = idx1[y] * period;
            const wy: number = w[y];
            for (let x = 0; x < PF_N; x++) {
                const x0 = idx[x], x1 = idx1[x];
                const wx: number = w[x];
                const a: number = t[z0 + y0 + x0] + (t[z0 + y0 + x1] - t[z0 + y0 + x0]) * wx;
                const b: number = t[z0 + y1 + x0] + (t[z0 + y1 + x1] - t[z0 + y1 + x0]) * wx;
                const c: number = t[z1 + y0 + x0] + (t[z1 + y0 + x1] - t[z1 + y0 + x0]) * wx;
                const d: number = t[z1 + y1 + x0] + (t[z1 + y1 + x1] - t[z1 + y1 + x0]) * wx;
                const ab = a + (b - a) * wy, cd = c + (d - c) * wy;
                out.push(<f32>(ab + (cd - ab) * wz));
            }
        }
    }
    return out;
}

// Inverted cellular noise: 1 at a feature point, falling off with the distance to the nearest.
function pfCellular(cells: int, seed: int): f32[] {
    const rand = new PfRand(seed);
    const pts: f32[] = [];
    for (let i = 0; i < cells * cells * cells * 3; i++) {
        pts.push(<f32>rand.next());
    }
    const out: f32[] = [];
    for (let z = 0; z < PF_N; z++) {
        const pz = (z / PF_N) * cells;
        const iz: int = Math.floor(pz);
        for (let y = 0; y < PF_N; y++) {
            const py = (y / PF_N) * cells;
            const iy: int = Math.floor(py);
            for (let x = 0; x < PF_N; x++) {
                const px = (x / PF_N) * cells;
                const ix: int = Math.floor(px);
                let best = 9.0;
                for (let dz = -1; dz <= 1; dz++) {
                    const cz = (iz + dz + cells) % cells;
                    for (let dy = -1; dy <= 1; dy++) {
                        const cy = (iy + dy + cells) % cells;
                        for (let dx = -1; dx <= 1; dx++) {
                            const cx = (ix + dx + cells) % cells;
                            const k = (cz * cells * cells + cy * cells + cx) * 3;
                            const ex = ix + dx + pts[k] - px, ey = iy + dy + pts[k + 1] - py, ez = iz + dz + pts[k + 2] - pz;
                            const d = ex * ex + ey * ey + ez * ez;
                            if (d < best) {
                                best = d;
                            }
                        }
                    }
                }
                out.push(<f32>(1.0 - Math.min(1.0, Math.sqrt(best))));
            }
        }
    }
    return out;
}

// A field stretched to 0..255 (its own minimum and maximum), into channel `c` of the RGBA bytes.
function pfStretch(field: f32[], bytes: u8[], c: int): void {
    let lo = 1e9, hi = -1e9;
    for (const v of field) {
        if (v < lo) {
            lo = v;
        }
        if (v > hi) {
            hi = v;
        }
    }
    const span = hi - lo;
    const k = 255.0 / (span != 0.0 ? span : 1.0);
    for (let i = 0; i < field.length; i++) {
        bytes[i * 4 + c] = <u8>Math.round((field[i] - lo) * k);
    }
}

/** noise3d.js's createNoise3D: the air's 64^3 RGBA8 volume (R soft fbm, G billows, B fine fbm). */
export function steamNoiseBytes(): u8[] {
    const total = PF_N * PF_N * PF_N;
    const o4 = pfValueOctave(4, 301), o8 = pfValueOctave(8, 302), o16 = pfValueOctave(16, 303), o32 = pfValueOctave(32, 304);
    const w5 = pfCellular(5, 401), w10 = pfCellular(10, 402);
    const soft: f32[] = [];
    const billow: f32[] = [];
    const fine: f32[] = [];
    for (let i = 0; i < total; i++) {
        soft.push(<f32>(o4[i] * 0.55 + o8[i] * 0.3 + o16[i] * 0.15));
        billow.push(<f32>(w5[i] * 0.66 + w10[i] * 0.34));
        fine.push(<f32>(o16[i] * 0.62 + o32[i] * 0.38));
    }
    const bytes: u8[] = [];
    for (let i = 0; i < total * 4; i++) {
        bytes.push((i & 3) == 3 ? <u8>255 : <u8>0);
    }
    pfStretch(soft, bytes, 0);
    pfStretch(billow, bytes, 1);
    pfStretch(fine, bytes, 2);
    return bytes;
}

// The twelve cube-edge gradients of Perlin noise.
const PF_EDGES: int[] = [1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1];

function pfFade(t: number): number {
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

/** noise3d.js's createPerlinVolume: tiling Perlin noise (about -1..1, stored 0..1), for the puff bake. */
export function perlinBytes(): u8[] {
    const rand = new PfRand(777);
    const P = PF_PERLIN_PERIOD;
    const grads: int[] = [];
    for (let i = 0; i < P * P * P; i++) {
        grads.push(Math.floor(rand.next() * 12.0));
    }
    const bytes: u8[] = [];
    for (let z = 0; z < PF_N; z++) {
        const pz = (z * P) / PF_N;
        const iz: int = Math.floor(pz);
        const fz = pz - iz, wz = pfFade(fz);
        for (let y = 0; y < PF_N; y++) {
            const py = (y * P) / PF_N;
            const iy: int = Math.floor(py);
            const fy = py - iy, wy = pfFade(fy);
            for (let x = 0; x < PF_N; x++) {
                const px = (x * P) / PF_N;
                const ix: int = Math.floor(px);
                const fx = px - ix, wx = pfFade(fx);
                let sum = 0.0;
                for (let c = 0; c < 8; c++) {
                    const cx = c & 1, cy = (c >> 1) & 1, cz = c >> 2;
                    const g = grads[((iz + cz) % P) * P * P + ((iy + cy) % P) * P + ((ix + cx) % P)] * 3;
                    const dot = PF_EDGES[g] * (fx - cx) + PF_EDGES[g + 1] * (fy - cy) + PF_EDGES[g + 2] * (fz - cz);
                    sum += dot * (cx != 0 ? wx : 1.0 - wx) * (cy != 0 ? wy : 1.0 - wy) * (cz != 0 ? wz : 1.0 - wz);
                }
                bytes.push(<u8>Math.round(Math.min(1.0, Math.max(0.0, sum * 0.5 + 0.5)) * 255.0));
                bytes.push(<u8>0);
                bytes.push(<u8>0);
                bytes.push(<u8>255);
            }
        }
    }
    return bytes;
}

// ---------------------------------------------------------------- the puffs' lobes (puff-atlas.js)

// A random direction on the unit sphere.
function pfRandomDir(rng: Rng): number[] {
    const z = rng.range(-1.0, 1.0), a = rng.range(0.0, Math.PI * 2.0), s = Math.sqrt(1.0 - z * z);
    return [Math.cos(a) * s, Math.sin(a) * s, z];
}

// A lobe at c of radius r, pulled in so it stays inside the tile; appended as (x, y, z, r).
function pfPush(out: number[], c: number[], r: number): void {
    const len = Math.sqrt(c[0] * c[0] + c[1] * c[1] + c[2] * c[2]);
    const limit = 0.8 - r;
    if (len > limit) {
        for (let k = 0; k < 3; k++) {
            out.push((c[k] * limit) / len);
        }
    } else {
        for (let k = 0; k < 3; k++) {
            out.push(c[k]);
        }
    }
    out.push(r);
}

/** One variant's lobe cluster: a few big billows, a ring of medium ones, many small knuckles. */
function pfLobes(rng: Rng, wispy: boolean): number[] {
    const out: number[] = [];
    pfPush(out, [rng.range(-0.08, 0.08), rng.range(-0.1, 0.06), 0.0], wispy ? 0.3 : rng.range(0.38, 0.43));
    for (let i = 0; i < 2; i++) {
        // (the original scales each component by its own draw)
        const d = pfRandomDir(rng);
        const kx = rng.range(0.16, 0.26);
        const ky = rng.range(0.16, 0.26);
        const kz = rng.range(0.16, 0.26);
        pfPush(out, [d[0] * kx, d[1] * ky, d[2] * kz], rng.range(0.27, 0.34));
    }
    const mids: int[] = [];
    for (let i = 0; i < 11; i++) {
        const d = pfRandomDir(rng);
        const dist = rng.range(wispy ? 0.36 : 0.34, wispy ? 0.62 : 0.52);
        pfPush(out, [d[0] * dist, d[1] * dist * 0.92, d[2] * dist * 0.8], rng.range(wispy ? 0.1 : 0.17, wispy ? 0.2 : 0.27));
        mids.push(out.length / 4 - 1);
    }
    while (out.length / 4 < PF_SPHERES) {
        const m = mids[rng.pick(mids.length)] * 4;
        const d = pfRandomDir(rng);
        const mx = out[m], my = out[m + 1], mz = out[m + 2], mw = out[m + 3];
        // (three's Vector3.normalize: a zero vector stays zero)
        const ml = Math.sqrt(mx * mx + my * my + mz * mz);
        const mi = ml != 0.0 ? 0.55 / ml : 0.0;
        let dx = d[0] + mx * mi, dy = d[1] + my * mi, dz = d[2] + mz * mi;
        const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dl != 0.0) {
            dx /= dl;
            dy /= dl;
            dz /= dl;
        }
        const k = mw * rng.range(0.78, 1.02);
        pfPush(out, [mx + dx * k, my + dy * k, mz + dz * k], rng.range(0.065, 0.13));
    }
    return out;
}

/** Every variant's lobes and seed (seed 51, drawn in the original's order): 40 (centre, radius), then (seed, wispy). */
export function puffVariants(): f32[] {
    const rng = new Rng(51);
    const variants: f32[] = [];
    for (let v = 0; v < PF_VARIANTS; v++) {
        const wispy = v >= PF_WISPY_FIRST;
        const list = pfLobes(rng, wispy);
        for (const x of list) {
            variants.push(<f32>x);
        }
        variants.push(<f32>rng.range(0.0, 40.0));
        variants.push(<f32>rng.range(0.0, 40.0));
        variants.push(<f32>rng.range(0.0, 40.0));
        variants.push(wispy ? <f32>1.0 : <f32>0.0);
    }
    return variants;
}

// ---------------------------------------------------------------- the textures

/** The steam's textures: the air's noise volume and the baked puff atlas (two textures, mipped). */
@final
export class SteamTextures {
    noise: TextureHandle | null = null;
    atlasA: TextureHandle | null = null;
    atlasB: TextureHandle | null = null;

    /** Makes the noise volume and bakes the atlas (seed 51, as the original's bakePuffAtlas). */
    create(app: App, commandList: CommandList, shaderFile: string): void {
        const noise = app.createVolumeTexture(PF_N, PF_N, PF_N, Format.RGBA8_UNORM, false, "SteamNoise");
        const noiseBytes = steamNoiseBytes();
        commandList.writeVolumeTexture(noise, Ref(noiseBytes[0]), PF_N * 4, PF_N * PF_N * 4);
        this.noise = noise;
        const perlin = app.createVolumeTexture(PF_N, PF_N, PF_N, Format.RGBA8_UNORM, false, "PuffPerlin");
        const perlinData = perlinBytes();
        commandList.writeVolumeTexture(perlin, Ref(perlinData[0]), PF_N * 4, PF_N * PF_N * 4);
        const volume = app.createVolumeTexture(PF_GRID, PF_GRID, PF_GRID, Format.RGBA8_UNORM, true, "PuffVolume");
        const atlasA = app.createMipmappedUAVTexture(PF_SIZE, PF_SIZE, PF_LEVELS, Format.RGBA8_UNORM, "PuffAtlasA");
        const atlasB = app.createMipmappedUAVTexture(PF_SIZE, PF_SIZE, PF_LEVELS, Format.RGBA8_UNORM, "PuffAtlasB");

        const variants = puffVariants();
        const variantBuffer = app.createStaticShaderBuffer(commandList, Ref(variants[0]), variants.length * 4, 16, "PuffVariants");

        const linearWrap = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Wrap, 0.0, 0.0, 1000.0, 1.0);
        const linearClamp = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Clamp, 0.0, 0.0, 1000.0, 1.0);
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutPushConstants(0, 16);
        layoutDesc.layoutTextureSRV(0);
        layoutDesc.layoutTextureSRV(1);
        layoutDesc.layoutStructuredBufferSRV(2);
        layoutDesc.layoutTextureUAV(0);
        layoutDesc.layoutTextureUAV(1);
        layoutDesc.layoutSampler(0);
        layoutDesc.layoutSampler(1);
        const layout = app.createBindingLayout(layoutDesc, ShaderType.Compute);
        // the density pass writes the volume; the march reads it and writes the atlas
        const densityDesc = BindingSetDesc.create();
        densityDesc.bindPushConstants(0, 16);
        densityDesc.bindTextureSRV(0, perlin);
        densityDesc.bindTextureSRV(1, perlin);
        densityDesc.bindStructuredBufferSRV(2, variantBuffer);
        densityDesc.bindTextureUAV(0, volume);
        densityDesc.bindTextureUAV(1, atlasA);
        densityDesc.bindSampler(0, linearWrap);
        densityDesc.bindSampler(1, linearClamp);
        const densitySet = app.createBindingSetForLayout(densityDesc, layout);
        const marchDesc = BindingSetDesc.create();
        marchDesc.bindPushConstants(0, 16);
        marchDesc.bindTextureSRV(0, perlin);
        marchDesc.bindTextureSRV(1, volume);
        marchDesc.bindStructuredBufferSRV(2, variantBuffer);
        marchDesc.bindTextureUAV(0, atlasA);
        marchDesc.bindTextureUAV(1, atlasB);
        marchDesc.bindSampler(0, linearWrap);
        marchDesc.bindSampler(1, linearClamp);
        const marchSet = app.createBindingSetForLayout(marchDesc, layout);
        const densityCS = app.createShaderWithDefine(shaderFile, "puff_density_cs", ShaderType.Compute, "PUFF_DENSITY", "1");
        const marchCS = app.createShader(shaderFile, "puff_march_cs", ShaderType.Compute);
        const densityPipeline = app.createComputePipelineWithLayout(densityCS, layout);
        const marchPipeline = app.createComputePipelineWithLayout(marchCS, layout);
        const push: int[] = [0, 0, 0, 0];
        for (let v = 0; v < PF_VARIANTS; v++) {
            push[0] = v;
            commandList.dispatchWithPushConstants(densityPipeline, densitySet, Ref(push[0]), 16, PF_GRID >> 2, PF_GRID >> 2, PF_GRID >> 2);
            commandList.dispatchWithPushConstants(marchPipeline, marchSet, Ref(push[0]), 16, PF_TILE >> 3, PF_TILE >> 3, 1);
        }
        // the mips, as WebGPU makes them: each level the 2 x 2 average of the one above
        const mipsA = app.createMipMapGenPass(atlasA);
        const mipsB = app.createMipMapGenPass(atlasB);
        commandList.dispatchMipMapGen(mipsA);
        commandList.dispatchMipMapGen(mipsB);
        this.atlasA = atlasA;
        this.atlasB = atlasB;
        app.releaseResources([perlin, volume, variantBuffer, densitySet.handle, marchSet.handle, densityPipeline, marchPipeline,
            densityCS, marchCS, layout, linearWrap, linearClamp]);
    }
}
