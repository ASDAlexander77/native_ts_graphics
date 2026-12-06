// The Golden Line's bloom without the GPU: a port of golden-line's render/pipeline.js glow, three.js r187's
// BloomNode (examples/jsm/tsl/display/BloomNode.js; three.js MIT License, Copyright 2010-2026 three.js authors;
// golden-line MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// Bloom on real light only: what in the HDR image is brighter than the threshold (linear, before the
// exposure) is cut out at half size, each pixel's share capped; blurred by a separable gaussian into five
// ever smaller and wider levels; and the levels summed, the wider ones weighed up by the radius, into a
// glow at half size that the tone mapping adds to the image (shaders/golden_line_bloom.hlsl). An eye open
// in the dark of a tunnel lowers the threshold and widens the glow, so the daylight beyond a mouth spills
// over the arch (setGlare).
//
// BloomCore holds the settings, the levels' sizes, the gaussians and the push constants of each pass;
// golden_line_bloom.ts (Donut) and examples/golden_line_nri/golden_line_nri_bloom.ts (NRI) extend it with the
// targets and the draws: the high pass, then each level blurred across and down, then the composite.
//
// Imported with `import { BloomCore } from "./golden_line_bloomcore";` (from examples/golden_line/).

import { skExp } from "./golden_line_structkit";

export const BL_MIPS: int = 5;
const BL_KERNELS: int[] = [6, 10, 14, 18, 22];      // each level's gaussian (BloomNode's kernelSizeArray)
const BL_TAPS: int = 11;                           // bilinear tap pairs of the widest kernel
export const BL_PUSH_FLOATS: int = 32;             // BloomPush (shaders/golden_line_bloom.hlsl): 128 bytes
const BL_STRENGTH = 0.2;                           // pipeline.js's REST
const BL_RADIUS = 0.55;
const BL_THRESHOLD = 1.35;
const BL_NO_CAP = 60000.0;

/** The glow's settings, levels and push constants (a renderer extends it with the targets and draws). */
export class BloomCore {
    // set by setGlare (BloomNode's uniforms, and pipeline.js's cap)
    private strength = BL_STRENGTH;
    private radius = BL_RADIUS;
    private threshold = BL_THRESHOLD;
    private smoothWidth = 0.01;
    private cap = BL_NO_CAP;
    // each level's gaussian, as bilinear taps: the centre weight, then offset / weight pairs
    private kernels: f32[] = [];
    /** The push constants of the pass being drawn (BloomPush), as the *Push methods leave them. */
    push: f32[] = [];
    /** Each level's size: half the frame, then halved for each level, rounded down (setSize). */
    widths: int[] = [];
    heights: int[] = [];

    constructor() {
        for (let i = 0; i < BL_PUSH_FLOATS; i++) {
            this.push.push(<f32>0.0);
        }
        for (let m = 0; m < BL_MIPS; m++) {
            blKernel(BL_KERNELS[m], this.kernels);
            this.widths.push(1);
            this.heights.push(1);
        }
    }

    /** The levels of a frame this size (BloomNode's setSize); the bright cut-out is level 0's size. */
    setSize(width: int, height: int) {
        let w: int = Math.floor(width * 0.5);
        let h: int = Math.floor(height * 0.5);
        for (let m = 0; m < BL_MIPS; m++) {
            this.widths[m] = Math.max(1, w);
            this.heights[m] = Math.max(1, h);
            w = Math.floor(w / 2);
            h = Math.floor(h / 2);
        }
    }

    /**
     * An eye wide open in the dark of a tunnel: the daylight beyond the mouth is then a real, overwhelming
     * light source, so it spills over the arch and lifts the blacks around it. `open` 0..1 follows that eye;
     * `dazzle` 0..1 is a shot's own glare. Both 0 restore the everyday bloom (pipeline.js's setGlare).
     */
    setGlare(open: number, dazzle: number) {
        this.strength = BL_STRENGTH + open * 0.16 + dazzle * 0.4;
        this.radius = BL_RADIUS + open * 0.32 + dazzle * 0.38;
        this.threshold = BL_THRESHOLD - open * 0.86 - dazzle * (1.0 - open) * 0.68;
        this.smoothWidth = 0.01 + open * 0.3 + dazzle * 0.25;
        // (and while a shot dazzles, no lone hot pixel may blossom into a lamp)
        this.cap = open > 0.02 ? 1.05 + (1.0 - open) * 7.0 : dazzle > 0.02 ? 6.0 : BL_NO_CAP;
    }

    /** 1. The bright areas: into the bright cut-out, from the HDR image. */
    highPassPush() {
        const p = this.push;
        this.setTarget(0);
        p[4] = <f32>this.threshold;
        p[5] = <f32>this.smoothWidth;
        p[6] = <f32>this.cap;
    }

    /** 2. Level m blurred across (horizontal), then down, from the level before it (the cut-out for 0). */
    blurPush(m: int, horizontal: boolean) {
        const p = this.push;
        this.setTarget(m);
        const base = m * (1 + 2 * BL_TAPS);
        p[6] = <f32>(BL_KERNELS[m] / 2);
        p[7] = this.kernels[base];
        for (let i = 0; i < BL_TAPS; i++) {
            p[8 + i] = this.kernels[base + 1 + i];
            p[20 + i] = this.kernels[base + 1 + BL_TAPS + i];
        }
        p[4] = horizontal ? <f32>1.0 : <f32>0.0;
        p[5] = horizontal ? <f32>0.0 : <f32>1.0;
    }

    /** 3. The levels summed into the glow (level 0's across target). */
    compositePush() {
        const p = this.push;
        this.setTarget(0);
        p[4] = <f32>this.strength;
        p[5] = <f32>this.radius;
    }

    // The size of the level drawn into: its texel (uv per pixel) in xy, as BloomNode's invSize.
    private setTarget(m: int) {
        this.push[0] = <f32>(1.0 / this.widths[m]);
        this.push[1] = <f32>(1.0 / this.heights[m]);
        this.push[2] = <f32>this.widths[m];
        this.push[3] = <f32>this.heights[m];
    }
}

// One level's gaussian as BloomNode builds it (sigma = radius / 3, adjacent taps merged into single
// bilinear fetches), appended to out: the centre weight, then BL_TAPS offsets and BL_TAPS weights (unused
// ones 0; a kernel of radius r has r / 2 of them).
function blKernel(kernelRadius: int, out: f32[]) {
    const sigma = kernelRadius / 3.0;
    const coefficients: number[] = [];
    for (let i = 0; i < kernelRadius; i++) {
        coefficients.push(0.39894 * skExp(-0.5 * i * i / (sigma * sigma)) / sigma);
    }
    const offsets: number[] = [];
    const weights: number[] = [];
    for (let i = 1; i < kernelRadius; i += 2) {
        const wa = coefficients[i];
        const wb = i + 1 < kernelRadius ? coefficients[i + 1] : 0.0;
        const w = wa + wb;
        offsets.push((i * wa + (i + 1) * wb) / w);
        weights.push(w);
    }
    out.push(<f32>coefficients[0]);
    for (let i = 0; i < BL_TAPS; i++) {
        out.push(<f32>(i < offsets.length ? offsets[i] : 0.0));
    }
    for (let i = 0; i < BL_TAPS; i++) {
        out.push(<f32>(i < weights.length ? weights[i] : 0.0));
    }
}
