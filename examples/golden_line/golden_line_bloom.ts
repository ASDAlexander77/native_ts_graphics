// The Golden Line's bloom: a port of golden-line's render/pipeline.js glow, three.js r187's BloomNode
// (examples/jsm/tsl/display/BloomNode.js; three.js MIT License, Copyright 2010-2026 three.js authors;
// golden-line MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// Bloom on real light only: what in the HDR image is brighter than the threshold (linear, before the
// exposure) is cut out at half size, each pixel's share capped; blurred by a separable gaussian into five
// ever smaller and wider levels; and the levels summed, the wider ones weighed up by the radius, into a
// glow at half size that the tone mapping adds to the image (shaders/golden_line_bloom.hlsl). An eye open
// in the dark of a tunnel lowers the threshold and widens the glow, so the daylight beyond a mouth spills
// over the arch (setGlare).
//
// Imported with `import { Bloom } from "./golden_line_bloom";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, Frame, GraphicsPipelineDesc } from "../../core/donut";
import { skExp } from "./golden_line_structkit";

const BL_MIPS: int = 5;
const BL_KERNELS: int[] = [6, 10, 14, 18, 22];      // each level's gaussian (BloomNode's kernelSizeArray)
const BL_TAPS: int = 11;                           // bilinear tap pairs of the widest kernel
const BL_PUSH_FLOATS: int = 32;                    // BloomPush (shaders/golden_line_bloom.hlsl): 128 bytes
const BL_STRENGTH = 0.2;                           // pipeline.js's REST
const BL_RADIUS = 0.55;
const BL_THRESHOLD = 1.35;
const BL_NO_CAP = 60000.0;

/** The glow: its targets, passes and the settings the eye moves. */
@final
export class Bloom {
    private app: App;
    // set by setGlare (BloomNode's uniforms, and pipeline.js's cap)
    private strength = BL_STRENGTH;
    private radius = BL_RADIUS;
    private threshold = BL_THRESHOLD;
    private smoothWidth = 0.01;
    private cap = BL_NO_CAP;
    // each level's gaussian, as bilinear taps: the centre weight, then offset / weight pairs
    private kernels: f32[] = [];
    private push: f32[] = [];

    private vs: ShaderHandle | null = null;
    private highPassPS: ShaderHandle | null = null;
    private blurPS: ShaderHandle | null = null;
    private compositePS: ShaderHandle | null = null;
    private sampler: SamplerHandle | null = null;
    private layout: BindingLayoutHandle | null = null;
    private compositeLayout: BindingLayoutHandle | null = null;

    private widths: int[] = [];
    private heights: int[] = [];
    private bright: TextureHandle | null = null;
    private horizontal: (TextureHandle | null)[] = [];
    private vertical: (TextureHandle | null)[] = [];
    private brightFramebuffer: FramebufferHandle | null = null;
    private horizontalFramebuffers: (FramebufferHandle | null)[] = [];
    private verticalFramebuffers: (FramebufferHandle | null)[] = [];
    private highPassSet: BindingSet = new BindingSet(null);
    private horizontalSets: BindingSet[] = [];
    private verticalSets: BindingSet[] = [];
    private compositeSet: BindingSet = new BindingSet(null);
    private highPassPipeline: GraphicsPipelineHandle | null = null;
    private blurPipeline: GraphicsPipelineHandle | null = null;
    private compositePipeline: GraphicsPipelineHandle | null = null;

    constructor(app: App) {
        this.app = app;
        for (let i = 0; i < BL_PUSH_FLOATS; i++) {
            this.push.push(<f32>0.0);
        }
        for (let m = 0; m < BL_MIPS; m++) {
            blKernel(BL_KERNELS[m], this.kernels);
            this.horizontal.push(null);
            this.vertical.push(null);
            this.horizontalFramebuffers.push(null);
            this.verticalFramebuffers.push(null);
            this.horizontalSets.push(new BindingSet(null));
            this.verticalSets.push(new BindingSet(null));
            this.widths.push(1);
            this.heights.push(1);
        }
    }

    /** The shaders and the binding layouts. */
    init(shaderFile: string) {
        const app = this.app;
        this.vs = app.createShader(shaderFile, "bloom_vs", ShaderType.Vertex);
        this.highPassPS = app.createShader(shaderFile, "high_pass_ps", ShaderType.Pixel);
        this.blurPS = app.createShader(shaderFile, "blur_ps", ShaderType.Pixel);
        this.compositePS = app.createShader(shaderFile, "composite_ps", ShaderType.Pixel);
        this.sampler = app.createSampler(1, 0, 0);
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutPushConstants(0, BL_PUSH_FLOATS * 4);
        layoutDesc.layoutTextureSRV(0);
        layoutDesc.layoutSampler(0);
        this.layout = app.createBindingLayout(layoutDesc, ShaderType.All);
        const compositeDesc = BindingLayoutDesc.create();
        compositeDesc.layoutPushConstants(0, BL_PUSH_FLOATS * 4);
        for (let m = 0; m < BL_MIPS; m++) {
            compositeDesc.layoutTextureSRV(m);
        }
        compositeDesc.layoutSampler(0);
        this.compositeLayout = app.createBindingLayout(compositeDesc, ShaderType.All);
    }

    /** The glow at half the frame's size: what the tone mapping adds (valid after createTargets). */
    glow(): TextureHandle | null {
        return this.horizontal[0];
    }

    /** The targets of a frame this size, reading the HDR image. */
    createTargets(hdr: TextureHandle, width: int, height: int) {
        const app = this.app;
        // (BloomNode's setSize: half the frame, then halved for each level, rounded down)
        let w: int = Math.floor(width * 0.5);
        let h: int = Math.floor(height * 0.5);
        this.bright = app.createRenderTargetTexture(Math.max(1, w), Math.max(1, h), Format.RGBA16_FLOAT, "BloomBright");
        this.brightFramebuffer = app.createFramebuffer(this.bright, null);
        for (let m = 0; m < BL_MIPS; m++) {
            this.widths[m] = Math.max(1, w);
            this.heights[m] = Math.max(1, h);
            const horizontal = app.createRenderTargetTexture(this.widths[m], this.heights[m], Format.RGBA16_FLOAT, "BloomH");
            const vertical = app.createRenderTargetTexture(this.widths[m], this.heights[m], Format.RGBA16_FLOAT, "BloomV");
            this.horizontal[m] = horizontal;
            this.vertical[m] = vertical;
            this.horizontalFramebuffers[m] = app.createFramebuffer(horizontal, null);
            this.verticalFramebuffers[m] = app.createFramebuffer(vertical, null);
            w = Math.floor(w / 2);
            h = Math.floor(h / 2);
        }
        this.highPassSet = this.createSet(hdr);
        for (let m = 0; m < BL_MIPS; m++) {
            this.horizontalSets[m] = this.createSet(m == 0 ? this.bright : this.vertical[m - 1]);
            this.verticalSets[m] = this.createSet(this.horizontal[m]);
        }
        const compositeDesc = BindingSetDesc.create();
        compositeDesc.bindPushConstants(0, BL_PUSH_FLOATS * 4);
        for (let m = 0; m < BL_MIPS; m++) {
            compositeDesc.bindTextureSRV(m, this.vertical[m]);
        }
        compositeDesc.bindSampler(0, this.sampler);
        this.compositeSet = app.createBindingSetForLayout(compositeDesc, this.compositeLayout);

        this.highPassPipeline = this.createPipeline(this.highPassPS, this.layout, this.brightFramebuffer);
        this.blurPipeline = this.createPipeline(this.blurPS, this.layout, this.brightFramebuffer);
        this.compositePipeline = this.createPipeline(this.compositePS, this.compositeLayout, this.brightFramebuffer);
    }

    private createSet(source: TextureHandle | null): BindingSet {
        const desc = BindingSetDesc.create();
        desc.bindPushConstants(0, BL_PUSH_FLOATS * 4);
        desc.bindTextureSRV(0, source);
        desc.bindSampler(0, this.sampler);
        return this.app.createBindingSetForLayout(desc, this.layout);
    }

    private createPipeline(ps: ShaderHandle | null, layout: BindingLayoutHandle | null, framebuffer: FramebufferHandle | null): GraphicsPipelineHandle {
        const desc = GraphicsPipelineDesc.create(this.vs, ps);
        desc.addBindingLayout(layout);
        desc.setDepthState(0, 0, ComparisonFunc.Always);
        desc.setRasterState(CullMode.None, FillMode.Solid, 0);
        return this.app.createGraphicsPipelineFromDesc(desc, framebuffer);
    }

    releaseTargets() {
        const resources: (ResourceHandle | null)[] = [this.highPassPipeline, this.blurPipeline, this.compositePipeline,
            this.brightFramebuffer, this.bright];
        for (let m = 0; m < BL_MIPS; m++) {
            resources.push(this.horizontalFramebuffers[m]);
            resources.push(this.verticalFramebuffers[m]);
            resources.push(this.horizontal[m]);
            resources.push(this.vertical[m]);
            this.horizontalFramebuffers[m] = null;
            this.verticalFramebuffers[m] = null;
            this.horizontal[m] = null;
            this.vertical[m] = null;
        }
        this.app.releaseResources(resources);
        this.highPassPipeline = null;
        this.blurPipeline = null;
        this.compositePipeline = null;
        this.brightFramebuffer = null;
        this.bright = null;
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

    /** The glow of this frame's HDR image (BloomNode's updateBefore). */
    draw(frame: Frame) {
        const highPass = this.highPassPipeline;
        const blur = this.blurPipeline;
        const composite = this.compositePipeline;
        if (!highPass || !blur || !composite) {
            return;
        }
        const p = this.push;
        // 1. the bright areas
        this.setTarget(0);
        p[4] = <f32>this.threshold;
        p[5] = <f32>this.smoothWidth;
        p[6] = <f32>this.cap;
        frame.beginDrawToFramebuffer(highPass, this.brightFramebuffer);
        frame.drawAddBindingSet(this.highPassSet);
        frame.drawVerticesWithPushConstants(3, Ref(p[0]), BL_PUSH_FLOATS * 4);
        // 2. each level blurred across, then down, from the level before it
        for (let m = 0; m < BL_MIPS; m++) {
            this.setTarget(m);
            const base = m * (1 + 2 * BL_TAPS);
            p[6] = <f32>(BL_KERNELS[m] / 2);
            p[7] = this.kernels[base];
            for (let i = 0; i < BL_TAPS; i++) {
                p[8 + i] = this.kernels[base + 1 + i];
                p[20 + i] = this.kernels[base + 1 + BL_TAPS + i];
            }
            p[4] = <f32>1.0;
            p[5] = <f32>0.0;
            frame.beginDrawToFramebuffer(blur, this.horizontalFramebuffers[m]);
            frame.drawAddBindingSet(this.horizontalSets[m]);
            frame.drawVerticesWithPushConstants(3, Ref(p[0]), BL_PUSH_FLOATS * 4);
            p[4] = <f32>0.0;
            p[5] = <f32>1.0;
            frame.beginDrawToFramebuffer(blur, this.verticalFramebuffers[m]);
            frame.drawAddBindingSet(this.verticalSets[m]);
            frame.drawVerticesWithPushConstants(3, Ref(p[0]), BL_PUSH_FLOATS * 4);
        }
        // 3. the levels summed into the glow
        this.setTarget(0);
        p[4] = <f32>this.strength;
        p[5] = <f32>this.radius;
        frame.beginDrawToFramebuffer(composite, this.horizontalFramebuffers[0]);
        frame.drawAddBindingSet(this.compositeSet);
        frame.drawVerticesWithPushConstants(3, Ref(p[0]), BL_PUSH_FLOATS * 4);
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
