// The Golden Line's bloom: a port of golden-line's render/pipeline.js glow, three.js r187's BloomNode
// (examples/jsm/tsl/display/BloomNode.js; three.js MIT License, Copyright 2010-2026 three.js authors;
// golden-line MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// golden_line_bloomcore.ts's passes drawn with Donut: the bright cut-out, each level's blurs and the composite,
// into half-size and smaller RGBA16F targets; the glow is the first level's across target, which the tone
// mapping adds to the image.
//
// Imported with `import { Bloom } from "./golden_line_bloom";` (from examples/golden_line/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, Frame, GraphicsPipelineDesc } from "../../core/donut";
import { BloomCore, BL_MIPS, BL_PUSH_FLOATS } from "./golden_line_bloomcore";

/** The glow: its targets and passes. */
@final
export class Bloom extends BloomCore {
    private app: App;
    private vs: ShaderHandle | null = null;
    private highPassPS: ShaderHandle | null = null;
    private blurPS: ShaderHandle | null = null;
    private compositePS: ShaderHandle | null = null;
    private sampler: SamplerHandle | null = null;
    private layout: BindingLayoutHandle | null = null;
    private compositeLayout: BindingLayoutHandle | null = null;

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
        super();
        this.app = app;
        for (let m = 0; m < BL_MIPS; m++) {
            this.horizontal.push(null);
            this.vertical.push(null);
            this.horizontalFramebuffers.push(null);
            this.verticalFramebuffers.push(null);
            this.horizontalSets.push(new BindingSet(null));
            this.verticalSets.push(new BindingSet(null));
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
        this.setSize(width, height);
        this.bright = app.createRenderTargetTexture(this.widths[0], this.heights[0], Format.RGBA16_FLOAT, "BloomBright");
        this.brightFramebuffer = app.createFramebuffer(this.bright, null);
        for (let m = 0; m < BL_MIPS; m++) {
            const horizontal = app.createRenderTargetTexture(this.widths[m], this.heights[m], Format.RGBA16_FLOAT, "BloomH");
            const vertical = app.createRenderTargetTexture(this.widths[m], this.heights[m], Format.RGBA16_FLOAT, "BloomV");
            this.horizontal[m] = horizontal;
            this.vertical[m] = vertical;
            this.horizontalFramebuffers[m] = app.createFramebuffer(horizontal, null);
            this.verticalFramebuffers[m] = app.createFramebuffer(vertical, null);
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
        this.highPassPush();
        frame.beginDrawToFramebuffer(highPass, this.brightFramebuffer);
        frame.drawAddBindingSet(this.highPassSet);
        frame.drawVerticesWithPushConstants(3, Ref(p[0]), BL_PUSH_FLOATS * 4);
        // 2. each level blurred across, then down, from the level before it
        for (let m = 0; m < BL_MIPS; m++) {
            this.blurPush(m, true);
            frame.beginDrawToFramebuffer(blur, this.horizontalFramebuffers[m]);
            frame.drawAddBindingSet(this.horizontalSets[m]);
            frame.drawVerticesWithPushConstants(3, Ref(p[0]), BL_PUSH_FLOATS * 4);
            this.blurPush(m, false);
            frame.beginDrawToFramebuffer(blur, this.verticalFramebuffers[m]);
            frame.drawAddBindingSet(this.verticalSets[m]);
            frame.drawVerticesWithPushConstants(3, Ref(p[0]), BL_PUSH_FLOATS * 4);
        }
        // 3. the levels summed into the glow
        this.compositePush();
        frame.beginDrawToFramebuffer(composite, this.horizontalFramebuffers[0]);
        frame.drawAddBindingSet(this.compositeSet);
        frame.drawVerticesWithPushConstants(3, Ref(p[0]), BL_PUSH_FLOATS * 4);
    }
}
