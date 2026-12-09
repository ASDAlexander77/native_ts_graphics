// The Golden Line's train on the GPU with Donut: what golden_line_traincore.ts (a port of golden-line's
// src/train/index.js, consist.js, ground.js and spill.js; github.com/StarKnightt/golden-line, MIT License,
// Copyright (c) 2026 Prasenjit (StarKnightt)) places, packs and lists, drawn with the shaders
// shaders/golden_line_train.hlsl (outside) and golden_line_interior.hlsl (inside).
//
// Imported with `import { TrainRenderer } from "./golden_line_train";` (from examples/golden_line/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc, InputLayoutDesc } from "../../core/donut";
import { World, TerrainMesh } from "./golden_line_world";
import { fadeSignals, litMirrorShader, litPixelShader, maskGuides, rtxSplitOn, unblendSunTarget } from "./golden_line_rtxshader";
import { octEncode, packRgb8 } from "./golden_line_rtxterrain";
import {
    TrainCore, TRN_PAINT_FLOATS, TRN_LAMP_FLOATS, TRN_GLASS_FLOATS, TRN_CAB_FLOATS, TRN_SALOON_FLOATS, TRN_CONTACT_TEXELS,
    TRN_OBJ_FLOATS, TM_PAINT, TM_LAMP, TM_GLASS, TM_CAB, TM_SALOON, TP_CAB, TP_CAB_MIRROR, TP_PAINT, TP_PAINT_MIRROR, TP_SALOON,
    TP_SALOON_TWO, TP_GLASS, TP_LENS, TP_CONTACT, TP_CLEAR, TP_CRYSTAL, TP_HALO, TP_SPILL, TP_CAB_SHADOW, TP_PAINT_SHADOW,
    TP_PROXY_SHADOW, TM_COUNT,
} from "./golden_line_traincore";

// DLSS 5's train motion pass (shaders/golden_line_dlss5.hlsl's MotionPush): the previous frame's worldToClip (16),
// the object drawn (as a float) and padding.
const MOTION_PUSH_FLOATS = 20;

export { TrackFrame, trackFrameAt, TRN_CAMERA_COACH } from "./golden_line_traincore";

/**
 * The train motion pass into one guide set's motion vectors (golden_line_guides.ts): its pipelines, one per mesh's
 * vertex stride (TM_*), and its binding set against that set's depth. DLSS-RR's guides (render size, -rtx) and DLSS 5's
 * (the output's size, -dlss5) each have their own.
 */
@final
export class TrainMotionTarget {
    pipelines: (GraphicsPipelineHandle | null)[] = [];
    set: BindingSet = new BindingSet(null);
}

@final
export class TrainRenderer {
    // the sun's shadow cascades (golden_line_shadows.ts), read in register space 1 by every pipeline here
    private shadowLayout: BindingLayoutHandle | null = null;
    private shadowSet: BindingSet = new BindingSet(null);
    /** -rtx (before init): the lit pixel shaders that cast the sun's shadow rays (golden_line_rtxshader.ts). */
    rtx = false;

    /** The shadow cascades' binding layout and set; before createPipelines. */
    setShadows(layout: BindingLayoutHandle, set: BindingSetHandle): void {
        this.shadowLayout = layout;
        this.shadowSet = new BindingSet(set);
    }

    private app: App;
    private core: TrainCore;

    private paintVS: ShaderHandle | null = null;
    private paintPS: ShaderHandle | null = null;
    // -rtx: the mirror's (litMirrorShader)
    private paintMirrorPS: ShaderHandle | null = null;
    private glassVS: ShaderHandle | null = null;
    private glassPS: ShaderHandle | null = null;
    private lensVS: ShaderHandle | null = null;
    private lensPS: ShaderHandle | null = null;
    private haloVS: ShaderHandle | null = null;
    private haloPS: ShaderHandle | null = null;
    private contactVS: ShaderHandle | null = null;
    private contactPS: ShaderHandle | null = null;
    // (-rtx's portable path: contact_rtxp_ps, the multiplier on the sun's direct light too)
    private contactSplitPS: ShaderHandle | null = null;
    private spillVS: ShaderHandle | null = null;
    private spillPS: ShaderHandle | null = null;
    private cabVS: ShaderHandle | null = null;
    private cabPS: ShaderHandle | null = null;
    private saloonVS: ShaderHandle | null = null;
    private saloonPS: ShaderHandle | null = null;
    private crystalPS: ShaderHandle | null = null;
    private clearVS: ShaderHandle | null = null;
    private clearPS: ShaderHandle | null = null;
    private paintLayout: InputLayoutHandle | null = null;
    private lampLayout: InputLayoutHandle | null = null;
    private glassLayout: InputLayoutHandle | null = null;
    private cabLayout: InputLayoutHandle | null = null;
    private saloonLayout: InputLayoutHandle | null = null;
    private clearLayout: InputLayoutHandle | null = null;
    private paintPipeline: GraphicsPipelineHandle | null = null;
    private paintMirrorPipeline: GraphicsPipelineHandle | null = null;
    // the water's mirror image's pipelines by kind (TP_*, up to the shadows'), when the scene is multisampled
    private mirrorPipelines: (GraphicsPipelineHandle | null)[] = [];
    private glassPipeline: GraphicsPipelineHandle | null = null;
    private lensPipeline: GraphicsPipelineHandle | null = null;
    private haloPipeline: GraphicsPipelineHandle | null = null;
    private contactPipeline: GraphicsPipelineHandle | null = null;
    private spillPipeline: GraphicsPipelineHandle | null = null;
    private cabPipeline: GraphicsPipelineHandle | null = null;
    private cabMirrorPipeline: GraphicsPipelineHandle | null = null;
    // into the sun's cascades (depth only; three draws a front-sided material's back faces there)
    private paintShadowPipeline: GraphicsPipelineHandle | null = null;
    private cabShadowPipeline: GraphicsPipelineHandle | null = null;
    private proxyShadowPipeline: GraphicsPipelineHandle | null = null;
    private saloonPipeline: GraphicsPipelineHandle | null = null;
    private saloonTwoPipeline: GraphicsPipelineHandle | null = null;
    private crystalPipeline: GraphicsPipelineHandle | null = null;
    private clearPipeline: GraphicsPipelineHandle | null = null;
    private drawLayout: BindingLayoutHandle;
    private drawSet: BindingSet;

    private paintVB: BufferHandle;
    private paintIB: BufferHandle;
    private lampVB: BufferHandle;
    private lampIB: BufferHandle;
    private glassVB: BufferHandle;
    private glassIB: BufferHandle;
    private cabVB: BufferHandle;
    private cabIB: BufferHandle;
    private saloonVB: BufferHandle;
    private saloonIB: BufferHandle;
    private objectBuffer: BufferHandle;
    private rowBuffer: BufferHandle;
    private contactTexture: TextureHandle;
    private decalTexture: TextureHandle;
    private woodTexture: TextureHandle;
    private inlayTexture: TextureHandle;
    private carpetTexture: TextureHandle;
    private artTexture: TextureHandle;
    private push: int[] = [0, 0, 0, 0];
    // the guides' train motion (golden_line_guides.ts: -dlss5, -rtx): the objects as the previous frame placed them,
    // and the pass that draws the train's own motion (its pipelines per guide set: TrainMotionTarget)
    private previousObjectBuffer: BufferHandle | null = null;
    private motionVS: ShaderHandle | null = null;
    private motionPS: ShaderHandle | null = null;
    private motionLayout: BindingLayoutHandle | null = null;
    private motionInputLayouts: InputLayoutHandle[] = [];
    private motionPush: f32[] = [];

    constructor(app: App, world: Shared<World>) {
        this.app = app;
        this.core = new TrainCore(world);
    }

    /** The train's length, front buffer to tail (metres). */
    get length(): number {
        return this.core.length;
    }

    init(sceneGlobals: BufferHandle, noise: TextureHandle, sh: BufferHandle, mediaDir: string): boolean {
        this.core.build();
        const app = this.app;
        const file = "golden_line_train.hlsl";
        this.paintVS = app.createShader(file, "paint_vs", ShaderType.Vertex);
        this.paintPS = litPixelShader(app, file, "paint_ps", this.rtx);
        // (-rtx: the mirror's own, without the guides)
        if (this.rtx) {
            this.paintMirrorPS = litMirrorShader(app, file, "paint_ps");
        }
        this.glassVS = app.createShader(file, "glass_vs", ShaderType.Vertex);
        // (-rtx: the panes' and the lenses' entries that reflect by rays, their colour alone)
        this.glassPS = this.rtx ? app.createShaderWithDefine(file, "glass_rtx_color_ps", ShaderType.Pixel, "GL_RTX", "1")
            : app.createShader(file, "glass_ps", ShaderType.Pixel);
        this.lensVS = app.createShader(file, "lens_vs", ShaderType.Vertex);
        this.lensPS = this.rtx ? app.createShaderWithDefine(file, "lens_rtx_color_ps", ShaderType.Pixel, "GL_RTX", "1")
            : app.createShader(file, "lens_ps", ShaderType.Pixel);
        this.haloVS = app.createShader(file, "halo_vs", ShaderType.Vertex);
        this.haloPS = app.createShader(file, "halo_ps", ShaderType.Pixel);
        this.contactVS = app.createShader(file, "contact_vs", ShaderType.Vertex);
        this.contactPS = app.createShader(file, "contact_ps", ShaderType.Pixel);
        this.contactSplitPS = rtxSplitOn(this.rtx) ? app.createShader(file, "contact_rtxp_ps", ShaderType.Pixel) : null;
        this.spillVS = app.createShader(file, "spill_vs", ShaderType.Vertex);
        this.spillPS = app.createShader(file, "spill_ps", ShaderType.Pixel);
        const inside = "golden_line_interior.hlsl";
        this.cabVS = app.createShader(inside, "cab_vs", ShaderType.Vertex);
        this.cabPS = app.createShader(inside, "cab_ps", ShaderType.Pixel);
        this.saloonVS = app.createShader(inside, "saloon_vs", ShaderType.Vertex);
        this.saloonPS = app.createShader(inside, "saloon_ps", ShaderType.Pixel);
        // (the portable path: the panes and the glassware fade the signals behind them too)
        this.crystalPS = app.createShader(inside, rtxSplitOn(this.rtx) ? "crystal_rtxp_ps" : "crystal_ps", ShaderType.Pixel);
        this.clearVS = app.createShader(inside, "clear_vs", ShaderType.Vertex);
        this.clearPS = app.createShader(inside, rtxSplitOn(this.rtx) ? "clear_rtxp_ps" : "clear_ps", ShaderType.Pixel);
        if (!this.paintVS || !this.paintPS || !this.glassVS || !this.glassPS || !this.lensVS || !this.lensPS || !this.haloVS
            || !this.haloPS || !this.contactVS || !this.contactPS || !this.spillVS || !this.spillPS || !this.cabVS || !this.cabPS
            || !this.saloonVS || !this.saloonPS || !this.crystalPS || !this.clearVS || !this.clearPS) {
            return false;
        }

        const ps = TRN_PAINT_FLOATS * 4;
        const paintDesc = InputLayoutDesc.create();
        paintDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ps);
        paintDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, ps);
        paintDesc.addVertexAttribute("COLOR", Format.RGB32_FLOAT, 24, 0, ps);
        paintDesc.addVertexAttribute("SURF", Format.RGBA32_FLOAT, 36, 0, ps);
        paintDesc.addVertexAttribute("PANEL", Format.RGBA32_FLOAT, 52, 0, ps);
        paintDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 68, 0, ps);
        this.paintLayout = app.createInputLayout(paintDesc, this.paintVS);
        const ls = TRN_LAMP_FLOATS * 4;
        const lampDesc = InputLayoutDesc.create();
        lampDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ls);
        lampDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, ls);
        lampDesc.addVertexAttribute("COLOR", Format.RGB32_FLOAT, 24, 0, ls);
        this.lampLayout = app.createInputLayout(lampDesc, this.lensVS);
        const gs = TRN_GLASS_FLOATS * 4;
        const glassDesc = InputLayoutDesc.create();
        glassDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, gs);
        glassDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, gs);
        glassDesc.addVertexAttribute("GL", Format.RGBA32_FLOAT, 24, 0, gs);
        this.glassLayout = app.createInputLayout(glassDesc, this.glassVS);
        const cs = TRN_CAB_FLOATS * 4;
        const cabDesc = InputLayoutDesc.create();
        cabDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, cs);
        cabDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, cs);
        cabDesc.addVertexAttribute("COLOR", Format.RGB32_FLOAT, 24, 0, cs);
        cabDesc.addVertexAttribute("SURF", Format.RGBA32_FLOAT, 36, 0, cs);
        cabDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 52, 0, cs);
        this.cabLayout = app.createInputLayout(cabDesc, this.cabVS);
        const ss = TRN_SALOON_FLOATS * 4;
        const saloonDesc = InputLayoutDesc.create();
        saloonDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ss);
        saloonDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, ss);
        saloonDesc.addVertexAttribute("COLOR", Format.RGB32_FLOAT, 24, 0, ss);
        saloonDesc.addVertexAttribute("SURF", Format.RGBA32_FLOAT, 36, 0, ss);
        saloonDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 52, 0, ss);
        saloonDesc.addVertexAttribute("SR", Format.RG32_FLOAT, 60, 0, ss);
        this.saloonLayout = app.createInputLayout(saloonDesc, this.saloonVS);
        const clearDesc = InputLayoutDesc.create();
        clearDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, gs);
        clearDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, gs);
        this.clearLayout = app.createInputLayout(clearDesc, this.clearVS);

        const core = this.core;
        const commandList = app.createCommandList();
        commandList.open();
        this.paintVB = app.createStaticRawVertexBuffer(commandList, Ref(core.paintGeo.vertices[0]), core.paintGeo.vertices.length * 4, "TrainPaintVertices");
        this.paintIB = app.createStaticIndexBuffer(commandList, Ref(core.paintGeo.indices[0]), core.paintGeo.indices.length * 4, "TrainPaintIndices");
        this.lampVB = app.createStaticRawVertexBuffer(commandList, Ref(core.lampGeo.vertices[0]), core.lampGeo.vertices.length * 4, "TrainLampVertices");
        this.lampIB = app.createStaticIndexBuffer(commandList, Ref(core.lampGeo.indices[0]), core.lampGeo.indices.length * 4, "TrainLampIndices");
        this.glassVB = app.createStaticRawVertexBuffer(commandList, Ref(core.glassGeo.vertices[0]), core.glassGeo.vertices.length * 4, "TrainGlassVertices");
        this.glassIB = app.createStaticIndexBuffer(commandList, Ref(core.glassGeo.indices[0]), core.glassGeo.indices.length * 4, "TrainGlassIndices");
        this.cabVB = app.createStaticRawVertexBuffer(commandList, Ref(core.cabGeo.vertices[0]), core.cabGeo.vertices.length * 4, "TrainCabVertices");
        this.cabIB = app.createStaticIndexBuffer(commandList, Ref(core.cabGeo.indices[0]), core.cabGeo.indices.length * 4, "TrainCabIndices");
        this.saloonVB = app.createStaticRawVertexBuffer(commandList, Ref(core.saloonVertices[0]), core.saloonVertices.length * 4, "TrainSaloonVertices");
        this.saloonIB = app.createStaticIndexBuffer(commandList, Ref(core.saloonIndices[0]), core.saloonIndices.length * 4, "TrainSaloonIndices");
        this.contactTexture = app.createTextureWithLevels(TRN_CONTACT_TEXELS, 1, 1, Format.RGBA8_UNORM, "TrainContact");
        commandList.writeTextureLevel(this.contactTexture, 0, Ref(core.profile[0]), TRN_CONTACT_TEXELS * 4);
        // The lettering (canvas text in Georgia), the saloon's wood, marquetry, carpet and prints, read back
        // from the original's canvases (textures.js): media/golden_line/train_*.png and .jpg.
        this.decalTexture = app.loadTextureWithMips(commandList, mediaDir + "train_decals.png", 1);
        this.woodTexture = app.loadTextureWithMips(commandList, mediaDir + "train_wood.jpg", 1);
        this.inlayTexture = app.loadTextureWithMips(commandList, mediaDir + "train_inlay.jpg", 1);
        this.carpetTexture = app.loadTextureWithMips(commandList, mediaDir + "train_carpet.jpg", 1);
        this.artTexture = app.loadTextureWithMips(commandList, mediaDir + "train_art.png", 1);
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();
        app.releaseResource(commandList.handle);

        this.objectBuffer = app.createStructuredBuffer(16, core.objectCount * (TRN_OBJ_FLOATS / 4), "TrainObjects");
        this.rowBuffer = app.createStructuredBuffer(16, core.contactRows * 2, "TrainContactRows");

        const clamp = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Clamp, 0.0, 0.0, 1000.0, 4.0);
        const wrap = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Wrap, 0.0, 0.0, 1000.0, 4.0);
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutVolatileConstantBuffer(0);
        layoutDesc.layoutPushConstants(1, 16);
        layoutDesc.layoutTextureSRV(0);
        layoutDesc.layoutStructuredBufferSRV(2);
        layoutDesc.layoutStructuredBufferSRV(3);
        layoutDesc.layoutTextureSRV(4);
        layoutDesc.layoutTextureSRV(5);
        layoutDesc.layoutStructuredBufferSRV(6);
        layoutDesc.layoutTextureSRV(7);
        layoutDesc.layoutTextureSRV(8);
        layoutDesc.layoutTextureSRV(9);
        layoutDesc.layoutTextureSRV(10);
        layoutDesc.layoutSampler(0);
        layoutDesc.layoutSampler(1);
        // (descriptor set 0: the sun's shadow layout beside it is set 1, and NVRHI wants them alike)
        layoutDesc.setDescriptorSet(0);
        this.drawLayout = app.createBindingLayout(layoutDesc, ShaderType.All);
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, sceneGlobals);
        setDesc.bindPushConstants(1, 16);
        setDesc.bindTextureSRV(0, noise);
        setDesc.bindStructuredBufferSRV(2, sh);
        setDesc.bindStructuredBufferSRV(3, this.objectBuffer);
        setDesc.bindTextureSRV(4, this.decalTexture);
        setDesc.bindTextureSRV(5, this.contactTexture);
        setDesc.bindStructuredBufferSRV(6, this.rowBuffer);
        setDesc.bindTextureSRV(7, this.woodTexture);
        setDesc.bindTextureSRV(8, this.inlayTexture);
        setDesc.bindTextureSRV(9, this.carpetTexture);
        setDesc.bindTextureSRV(10, this.artTexture);
        setDesc.bindSampler(0, wrap);
        setDesc.bindSampler(1, clamp);
        this.drawSet = app.createBindingSetForLayout(setDesc, this.drawLayout);
        return true;
    }

    /**
     * The pipelines that draw into the scene's framebuffer, and into the water's mirror image: single sampled
     * (three's reflector), so a multisampled scene (mirrorSeparate) gets a second set for it.
     */
    createPipelines(framebuffer: FramebufferHandle, mirrorFramebuffer: FramebufferHandle, mirrorSeparate: boolean) {
        this.mirrorPipelines = [];
        if (mirrorSeparate) {
            // (-rtx: the mirror's paint writes no guides)
            if (this.rtx) {
                [this.paintPS, this.paintMirrorPS] = [this.paintMirrorPS, this.paintPS];
            }
            this.buildPipelines(mirrorFramebuffer);
            if (this.rtx) {
                [this.paintPS, this.paintMirrorPS] = [this.paintMirrorPS, this.paintPS];
            }
            for (let kind = 0; kind < TP_CAB_SHADOW; kind++) {
                this.mirrorPipelines.push(this.pipelineOf(kind));
            }
        }
        this.buildPipelines(framebuffer);
    }

    private buildPipelines(framebuffer: FramebufferHandle) {
        const app = this.app;
        const paint = GraphicsPipelineDesc.create(this.paintVS, this.paintPS);
        paint.setInputLayout(this.paintLayout);
        paint.addBindingLayout(this.drawLayout);
        paint.addBindingLayout(this.shadowLayout);
        paint.setDepthState(1, 1, ComparisonFunc.Greater);
        paint.setRasterState(CullMode.Back, FillMode.Solid, 1);
        this.paintPipeline = app.createGraphicsPipelineFromDesc(paint, framebuffer);
        // the water's mirror image turns every triangle round
        const mirror = GraphicsPipelineDesc.create(this.paintVS, this.paintPS);
        mirror.setInputLayout(this.paintLayout);
        mirror.addBindingLayout(this.drawLayout);
        mirror.addBindingLayout(this.shadowLayout);
        mirror.setDepthState(1, 1, ComparisonFunc.Greater);
        mirror.setRasterState(CullMode.Back, FillMode.Solid, 0);
        this.paintMirrorPipeline = app.createGraphicsPipelineFromDesc(mirror, framebuffer);
        const cabDesc = GraphicsPipelineDesc.create(this.cabVS, this.cabPS);
        cabDesc.setInputLayout(this.cabLayout);
        cabDesc.addBindingLayout(this.drawLayout);
        cabDesc.addBindingLayout(this.shadowLayout);
        cabDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        cabDesc.setRasterState(CullMode.Back, FillMode.Solid, 1);
        maskGuides(cabDesc, this.rtx);
        this.cabPipeline = app.createGraphicsPipelineFromDesc(cabDesc, framebuffer);
        const cabMirror = GraphicsPipelineDesc.create(this.cabVS, this.cabPS);
        cabMirror.setInputLayout(this.cabLayout);
        cabMirror.addBindingLayout(this.drawLayout);
        cabMirror.addBindingLayout(this.shadowLayout);
        cabMirror.setDepthState(1, 1, ComparisonFunc.Greater);
        cabMirror.setRasterState(CullMode.Back, FillMode.Solid, 0);
        maskGuides(cabMirror, this.rtx);
        this.cabMirrorPipeline = app.createGraphicsPipelineFromDesc(cabMirror, framebuffer);
        const saloonDesc = GraphicsPipelineDesc.create(this.saloonVS, this.saloonPS);
        saloonDesc.setInputLayout(this.saloonLayout);
        saloonDesc.addBindingLayout(this.drawLayout);
        saloonDesc.addBindingLayout(this.shadowLayout);
        saloonDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        saloonDesc.setRasterState(CullMode.Back, FillMode.Solid, 1);
        maskGuides(saloonDesc, this.rtx);
        this.saloonPipeline = app.createGraphicsPipelineFromDesc(saloonDesc, framebuffer);
        // matte sheets, prints and lace, and the shades are seen from both sides
        const saloonTwo = GraphicsPipelineDesc.create(this.saloonVS, this.saloonPS);
        saloonTwo.setInputLayout(this.saloonLayout);
        saloonTwo.addBindingLayout(this.drawLayout);
        saloonTwo.addBindingLayout(this.shadowLayout);
        saloonTwo.setDepthState(1, 1, ComparisonFunc.Greater);
        saloonTwo.setRasterState(CullMode.None, FillMode.Solid, 1);
        maskGuides(saloonTwo, this.rtx);
        this.saloonTwoPipeline = app.createGraphicsPipelineFromDesc(saloonTwo, framebuffer);
        // the glassware and the real panes: blended over what is behind, after the sky
        const crystal = GraphicsPipelineDesc.create(this.saloonVS, this.crystalPS);
        crystal.setInputLayout(this.saloonLayout);
        crystal.addBindingLayout(this.drawLayout);
        crystal.addBindingLayout(this.shadowLayout);
        crystal.setDepthState(1, 0, ComparisonFunc.Greater);
        crystal.setRasterState(CullMode.Back, FillMode.Solid, 1);
        crystal.setBlendState(true, BlendFactor.SrcAlpha, BlendFactor.InvSrcAlpha, BlendOp.Add, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add);
        maskGuides(crystal, this.rtx);
        fadeSignals(crystal, this.rtx);
        this.crystalPipeline = app.createGraphicsPipelineFromDesc(crystal, framebuffer);
        const clear = GraphicsPipelineDesc.create(this.clearVS, this.clearPS);
        clear.setInputLayout(this.clearLayout);
        clear.addBindingLayout(this.drawLayout);
        clear.addBindingLayout(this.shadowLayout);
        clear.setDepthState(1, 0, ComparisonFunc.Greater);
        clear.setRasterState(CullMode.None, FillMode.Solid, 1);
        clear.setBlendState(true, BlendFactor.SrcAlpha, BlendFactor.InvSrcAlpha, BlendOp.Add, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add);
        maskGuides(clear, this.rtx);
        fadeSignals(clear, this.rtx);
        this.clearPipeline = app.createGraphicsPipelineFromDesc(clear, framebuffer);
        const glass = GraphicsPipelineDesc.create(this.glassVS, this.glassPS);
        glass.setInputLayout(this.glassLayout);
        glass.addBindingLayout(this.drawLayout);
        glass.addBindingLayout(this.shadowLayout);
        glass.setDepthState(1, 1, ComparisonFunc.Greater);
        glass.setRasterState(CullMode.None, FillMode.Solid, 1);
        maskGuides(glass, this.rtx);
        this.glassPipeline = app.createGraphicsPipelineFromDesc(glass, framebuffer);
        const lens = GraphicsPipelineDesc.create(this.lensVS, this.lensPS);
        lens.setInputLayout(this.lampLayout);
        lens.addBindingLayout(this.drawLayout);
        lens.addBindingLayout(this.shadowLayout);
        lens.setDepthState(1, 1, ComparisonFunc.Greater);
        lens.setRasterState(CullMode.None, FillMode.Solid, 1);
        maskGuides(lens, this.rtx);
        this.lensPipeline = app.createGraphicsPipelineFromDesc(lens, framebuffer);
        // additive: halos and window light
        const halo = GraphicsPipelineDesc.create(this.haloVS, this.haloPS);
        halo.addBindingLayout(this.drawLayout);
        halo.addBindingLayout(this.shadowLayout);
        halo.setDepthState(1, 0, ComparisonFunc.Greater);
        halo.setRasterState(CullMode.None, FillMode.Solid, 1);
        halo.setBlendState(true, BlendFactor.One, BlendFactor.One, BlendOp.Add, BlendFactor.Zero, BlendFactor.One, BlendOp.Add);
        maskGuides(halo, this.rtx);
        this.haloPipeline = app.createGraphicsPipelineFromDesc(halo, framebuffer);
        const spill = GraphicsPipelineDesc.create(this.spillVS, this.spillPS);
        spill.addBindingLayout(this.drawLayout);
        spill.addBindingLayout(this.shadowLayout);
        spill.setDepthState(1, 0, ComparisonFunc.Greater);
        spill.setRasterState(CullMode.None, FillMode.Solid, 1);
        spill.setBlendState(true, BlendFactor.One, BlendFactor.One, BlendOp.Add, BlendFactor.Zero, BlendFactor.One, BlendOp.Add);
        maskGuides(spill, this.rtx);
        this.spillPipeline = app.createGraphicsPipelineFromDesc(spill, framebuffer);
        // the contact shadow multiplies what is there (on the portable path the sun's direct light too: target 3)
        const split = rtxSplitOn(this.rtx);
        const contact = GraphicsPipelineDesc.create(this.contactVS, split ? this.contactSplitPS : this.contactPS);
        contact.addBindingLayout(this.drawLayout);
        contact.addBindingLayout(this.shadowLayout);
        contact.setDepthState(1, 0, ComparisonFunc.Greater);
        contact.setRasterState(CullMode.None, FillMode.Solid, 1);
        contact.setBlendState(true, BlendFactor.Zero, BlendFactor.SrcColor, BlendOp.Add, BlendFactor.Zero, BlendFactor.One, BlendOp.Add);
        maskGuides(contact, this.rtx);
        if (split) {
            contact.setTargetColorWriteMask(3, ColorMask.All);
            contact.setTargetColorWriteMask(5, ColorMask.All);
            contact.setTargetColorWriteMask(6, ColorMask.All);
            unblendSunTarget(contact, this.rtx);
        }
        this.contactPipeline = app.createGraphicsPipelineFromDesc(contact, framebuffer);
    }

    /** The depth-only pipelines that draw the train into the sun's cascades (any one of their framebuffers). */
    createShadowPipelines(framebuffer: FramebufferHandle) {
        const app = this.app;
        const paint = GraphicsPipelineDesc.create(this.paintVS, null);
        paint.setInputLayout(this.paintLayout);
        paint.addBindingLayout(this.drawLayout);
        paint.setDepthState(1, 1, ComparisonFunc.Less);
        paint.setRasterState(CullMode.Front, FillMode.Solid, 1);
        this.paintShadowPipeline = app.createGraphicsPipelineFromDesc(paint, framebuffer);
        const cab = GraphicsPipelineDesc.create(this.cabVS, null);
        cab.setInputLayout(this.cabLayout);
        cab.addBindingLayout(this.drawLayout);
        cab.setDepthState(1, 1, ComparisonFunc.Less);
        cab.setRasterState(CullMode.Front, FillMode.Solid, 1);
        this.cabShadowPipeline = app.createGraphicsPipelineFromDesc(cab, framebuffer);
        const proxy = GraphicsPipelineDesc.create(this.paintVS, null);
        proxy.setInputLayout(this.paintLayout);
        proxy.addBindingLayout(this.drawLayout);
        proxy.setDepthState(1, 1, ComparisonFunc.Less);
        proxy.setRasterState(CullMode.None, FillMode.Solid, 1);
        this.proxyShadowPipeline = app.createGraphicsPipelineFromDesc(proxy, framebuffer);
    }

    releasePipelines() {
        // (one at a time: an array of pipelines isn't taken for an array of resources, TSLANG_ISSUES 261)
        for (const pipeline of this.mirrorPipelines) {
            if (pipeline) {
                this.app.releaseResource(pipeline);
            }
        }
        this.mirrorPipelines = [];
        this.app.releaseResources([this.paintShadowPipeline, this.cabShadowPipeline, this.proxyShadowPipeline]);
        this.proxyShadowPipeline = null;
        this.paintShadowPipeline = null;
        this.cabShadowPipeline = null;
        this.app.releaseResources([this.paintPipeline, this.paintMirrorPipeline, this.glassPipeline, this.lensPipeline,
            this.haloPipeline, this.spillPipeline, this.contactPipeline, this.cabPipeline, this.cabMirrorPipeline,
            this.saloonPipeline, this.saloonTwoPipeline, this.crystalPipeline, this.clearPipeline]);
        this.saloonPipeline = null;
        this.saloonTwoPipeline = null;
        this.crystalPipeline = null;
        this.clearPipeline = null;
        this.cabPipeline = null;
        this.cabMirrorPipeline = null;
        this.paintPipeline = null;
        this.paintMirrorPipeline = null;
        this.glassPipeline = null;
        this.lensPipeline = null;
        this.haloPipeline = null;
        this.spillPipeline = null;
        this.contactPipeline = null;
    }

    // The pipeline of a kind (TP_*), and a mesh's (TM_*) buffers.
    private pipelineOf(kind: int): GraphicsPipelineHandle | null {
        switch (kind) {
            case TP_CAB: return this.cabPipeline;
            case TP_CAB_MIRROR: return this.cabMirrorPipeline;
            case TP_PAINT: return this.paintPipeline;
            case TP_PAINT_MIRROR: return this.paintMirrorPipeline;
            case TP_SALOON: return this.saloonPipeline;
            case TP_SALOON_TWO: return this.saloonTwoPipeline;
            case TP_GLASS: return this.glassPipeline;
            case TP_LENS: return this.lensPipeline;
            case TP_CONTACT: return this.contactPipeline;
            case TP_CLEAR: return this.clearPipeline;
            case TP_CRYSTAL: return this.crystalPipeline;
            case TP_HALO: return this.haloPipeline;
            case TP_SPILL: return this.spillPipeline;
            case TP_CAB_SHADOW: return this.cabShadowPipeline;
            case TP_PAINT_SHADOW: return this.paintShadowPipeline;
            case TP_PROXY_SHADOW: return this.proxyShadowPipeline;
        }
        return null;
    }

    private vertexBufferOf(mesh: int): BufferHandle | null {
        switch (mesh) {
            case TM_PAINT: return this.paintVB;
            case TM_LAMP: return this.lampVB;
            case TM_GLASS: return this.glassVB;
            case TM_CAB: return this.cabVB;
            case TM_SALOON: return this.saloonVB;
        }
        return null;
    }

    private indexBufferOf(mesh: int): BufferHandle | null {
        switch (mesh) {
            case TM_PAINT: return this.paintIB;
            case TM_LAMP: return this.lampIB;
            case TM_GLASS: return this.glassIB;
            case TM_CAB: return this.cabIB;
            case TM_SALOON: return this.saloonIB;
        }
        return null;
    }

    // Replays the core's draw list (the cascades' casters without the shadow set).
    // mirror: into the water's mirror image
    private replay(frame: Frame, framebuffer: FramebufferHandle, mirror: boolean): void {
        const list = this.core.list;
        const mirrorPipelines = this.mirrorPipelines;
        let kind = -1;
        let mesh = -2;
        let skip = false;
        for (let d = 0; d < list.length; d++) {
            if (list.pipelines[d] != kind || list.meshes[d] != mesh) {
                kind = list.pipelines[d];
                mesh = list.meshes[d];
                const pipeline = mirror && kind < mirrorPipelines.length ? mirrorPipelines[kind] : this.pipelineOf(kind);
                skip = !pipeline;
                if (pipeline) {
                    frame.beginDrawToFramebuffer(pipeline, framebuffer);
                    frame.drawAddBindingSet(this.drawSet);
                    if (kind < TP_CAB_SHADOW) {
                        frame.drawAddBindingSet(this.shadowSet);
                    }
                    const vb = this.vertexBufferOf(mesh);
                    const ib = this.indexBufferOf(mesh);
                    if (vb) frame.drawAddVertexBuffer(vb as BufferHandle, 0, 0);
                    if (ib) frame.drawSetIndexBuffer(ib as BufferHandle);
                }
            }
            if (skip) {
                continue;
            }
            this.push[0] = list.objects[d];
            this.push[1] = list.finishes[d];
            if (mesh >= 0) {
                frame.drawIndexedRangeWithPushConstants(list.counts[d], list.firsts[d], 0, Ref(this.push[0]), 16);
            } else {
                frame.drawVerticesWithPushConstants(list.counts[d], Ref(this.push[0]), 16);
            }
        }
        this.push[1] = 0;
    }

    /** The train into a sun cascade: the engine, tender and tail lamp as drawn, the footplate and its crew. */
    drawShadows(frame: Frame, framebuffer: FramebufferHandle) {
        if (!this.paintShadowPipeline || !this.cabShadowPipeline || !this.proxyShadowPipeline) {
            return;
        }
        this.core.drawShadows();
        this.replay(frame, framebuffer, false);
    }

    /** The train's solid parts, its glass and lenses, and the contact shadow under it. */
    draw(frame: Frame, framebuffer: FramebufferHandle, mirror: boolean) {
        const paint = mirror ? this.paintMirrorPipeline : this.paintPipeline;
        const cabPipeline = mirror ? this.cabMirrorPipeline : this.cabPipeline;
        if (!paint || !cabPipeline || !this.glassPipeline || !this.lensPipeline || !this.contactPipeline) {
            return;
        }
        this.core.drawMain(mirror);
        this.replay(frame, framebuffer, mirror);
    }

    /** The lamps' halos and, after dark, the window light on the ballast: additive, after the sky. */
    drawLights(frame: Frame, framebuffer: FramebufferHandle, mirror: boolean) {
        if (!this.haloPipeline || !this.spillPipeline || !this.clearPipeline || !this.crystalPipeline) {
            return;
        }
        this.core.drawLights(mirror);
        this.replay(frame, framebuffer, mirror);
    }

    // ---------------------------------------------------------------- the core's motion and state

    /** The terrain chunks, for the baked hill shadow along the line. */
    addChunk(index: int, mesh: Shared<TerrainMesh>) {
        this.core.addChunk(index, mesh);
    }

    removeChunk(index: int) {
        this.core.removeChunk(index);
    }

    /** The engine's headlight (TrainCore.headlight). */
    headlight(sFront: number): number[] {
        return this.core.headlight(sFront);
    }

    /** A new view: the next update settles at once instead of easing. */
    cut() {
        this.core.cut();
    }

    /** Places every vehicle for a train whose front buffer is at arc length sFront (TrainCore.place). */
    place(sFront: number, time: number, speed: number, dt: number, baseLamps: number, jumped: boolean) {
        this.core.place(sFront, time, speed, dt, baseLamps, jumped);
    }

    vehiclePoint(k: int, x: number, y: number, z: number): number[] {
        return this.core.vehiclePoint(k, x, y, z);
    }

    vehicleCount(): int {
        return this.core.vehicleCount();
    }

    vehicleLength(k: int): number {
        return this.core.vehicleLength(k);
    }

    vehicleForward(k: int): number[] {
        return this.core.vehicleForward(k);
    }

    vehicleMatrix(k: int): number[] {
        return this.core.vehicleMatrix(k);
    }

    vehicleUp(k: int): number[] {
        return this.core.vehicleUp(k);
    }

    /** The wheels, rods, lamps and fire for the train placed (TrainCore.update), copied in. */
    update(commandList: CommandList, sFront: number, time: number, speed: number, dt: number, originZ: number,
        baseLamps: number, eyeX: number, eyeY: number, eyeZ: number, interior: boolean) {
        const core = this.core;
        core.update(sFront, time, speed, dt, originZ, baseLamps, eyeX, eyeY, eyeZ, interior);
        commandList.writeBuffer(this.rowBuffer, Ref(core.rowData[0]), core.rowData.length * 4);
        // (DLSS 5's train motion: the objects as they were placed last time)
        const previousObjectBuffer = this.previousObjectBuffer;
        if (previousObjectBuffer) {
            commandList.copyBuffer(previousObjectBuffer, 0, this.objectBuffer, 0, core.objects.length * 4);
        }
        commandList.writeBuffer(this.objectBuffer, Ref(core.objects[0]), core.objects.length * 4);
    }

    // ---------------------------------------------------------------- DLSS 5's train motion

    /** The train motion pass's shaders and layouts, and the previous objects' buffer (-dlss5). */
    initMotion(shaderFile: string) {
        const app = this.app;
        this.previousObjectBuffer = app.createStructuredBuffer(16, this.core.objectCount * (TRN_OBJ_FLOATS / 4),
            "TrainPreviousObjects");
        const motionVS = app.createShaderWithDefine(shaderFile, "motion_vs", ShaderType.Vertex, "TRAIN_MOTION", "1");
        this.motionVS = motionVS;
        this.motionPS = app.createShaderWithDefine(shaderFile, "motion_ps", ShaderType.Pixel, "TRAIN_MOTION", "1");
        // the vertex strides by TM_*: only the position, first in each
        const strides: int[] = [TRN_PAINT_FLOATS, TRN_LAMP_FLOATS, TRN_GLASS_FLOATS, TRN_CAB_FLOATS, TRN_SALOON_FLOATS];
        for (let m = 0; m < TM_COUNT; m++) {
            const desc = InputLayoutDesc.create();
            desc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, strides[m] * 4);
            this.motionInputLayouts.push(app.createInputLayout(desc, motionVS));
        }
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutVolatileConstantBuffer(0);
        layoutDesc.layoutPushConstants(1, MOTION_PUSH_FLOATS * 4);
        layoutDesc.layoutTextureSRV(3);
        layoutDesc.layoutStructuredBufferSRV(4);
        layoutDesc.layoutStructuredBufferSRV(5);
        this.motionLayout = app.createBindingLayout(layoutDesc, ShaderType.All);
        for (let i = 0; i < MOTION_PUSH_FLOATS; i++) {
            this.motionPush.push(<f32>0.0);
        }
    }

    /** The train motion pass's pipelines into a guide set's motion vectors (framebuffer), against its depth. */
    createMotionTarget(framebuffer: FramebufferHandle, sceneGlobals: BufferHandle, depth: TextureHandle): TrainMotionTarget {
        const app = this.app;
        const target = new TrainMotionTarget();
        if (!this.motionLayout) {
            return target;
        }
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, sceneGlobals);
        setDesc.bindPushConstants(1, MOTION_PUSH_FLOATS * 4);
        setDesc.bindTextureSRV(3, depth);
        setDesc.bindStructuredBufferSRV(4, this.objectBuffer);
        setDesc.bindStructuredBufferSRV(5, this.previousObjectBuffer);
        target.set = app.createBindingSetForLayout(setDesc, this.motionLayout);
        for (let m = 0; m < TM_COUNT; m++) {
            const desc = GraphicsPipelineDesc.create(this.motionVS, this.motionPS);
            desc.setInputLayout(this.motionInputLayouts[m]);
            desc.addBindingLayout(this.motionLayout);
            desc.setDepthState(0, 0, ComparisonFunc.Always);
            desc.setRasterState(CullMode.None, FillMode.Solid, 0);
            target.pipelines.push(app.createGraphicsPipelineFromDesc(desc, framebuffer));
        }
        return target;
    }

    releaseMotionTarget(target: TrainMotionTarget) {
        // (one at a time: TSLANG_ISSUES 261)
        for (const pipeline of target.pipelines) {
            if (pipeline) {
                this.app.releaseResource(pipeline);
            }
        }
        this.app.releaseBindingSets([target.set]);
        target.pipelines = [];
        target.set = new BindingSet(null);
    }

    /**
     * The train's own motion into a guide set's motion vectors (target's, into framebuffer, after its camera pass): its solid parts, glass
     * and lenses as drawn, each point from its object's previous transform through previous (the previous frame's
     * worldToClip, by rows) to where it is now, where the train is what the depth holds. Returns the draws made (0
     * without the target's pipelines).
     */
    drawMotion(frame: Frame, target: TrainMotionTarget, framebuffer: FramebufferHandle, previous: f32[], jitterX: number, jitterY: number): int {
        let draws: int = 0;
        if (target.pipelines.length == 0) {
            return draws;
        }
        this.core.drawMain(false);
        const list = this.core.list;
        const p = this.motionPush;
        for (let i = 0; i < 16; i++) {
            p[i] = previous[i];
        }
        // (the jitter the projection was drawn with: the motion is unjittered)
        p[17] = <f32>jitterX;
        p[18] = <f32>jitterY;
        let mesh = -2;
        let skip = false;
        for (let d = 0; d < list.length; d++) {
            const kind = list.pipelines[d];
            // (the contact shadow and the lights have no mesh; the shadows' kinds aren't in this list)
            if (list.meshes[d] < 0 || kind == TP_CONTACT || kind >= TP_CAB_SHADOW) {
                continue;
            }
            if (list.meshes[d] != mesh) {
                mesh = list.meshes[d];
                const pipeline = target.pipelines[mesh];
                skip = !pipeline;
                if (pipeline) {
                    frame.beginDrawToFramebuffer(pipeline, framebuffer);
                    frame.drawAddBindingSet(target.set);
                    const vb = this.vertexBufferOf(mesh);
                    const ib = this.indexBufferOf(mesh);
                    if (vb) frame.drawAddVertexBuffer(vb as BufferHandle, 0, 0);
                    if (ib) frame.drawSetIndexBuffer(ib as BufferHandle);
                }
            }
            if (skip) {
                continue;
            }
            p[16] = <f32>list.objects[d];
            frame.drawIndexedRangeWithPushConstants(list.counts[d], list.firsts[d], 0, Ref(p[0]), MOTION_PUSH_FLOATS * 4);
            draws++;
        }
        return draws;
    }

    // ---------------------------------------------------------------- -rtx's ray-tracing scene

    /**
     * The train's shadow casters for the ray-tracing scene (golden_line_rtx.ts), as the sun's cascades have them
     * (drawShadows): [mesh, first index, count, object] per range: the engine, tender and tail lamp as drawn, the
     * footplate and its crew, and the coaches' solid shells (their bodies have open windows; the shells keep the sun off
     * the ground beneath, as three's casters do).
     */
    rtxRanges(): int[] {
        this.core.drawShadows();
        const list = this.core.list;
        const ranges: int[] = [];
        for (let d = 0; d < list.length; d++) {
            const mesh = list.meshes[d];
            if (mesh < 0) {
                continue;
            }
            ranges.push(mesh);
            ranges.push(list.firsts[d]);
            ranges.push(list.counts[d]);
            ranges.push(list.objects[d]);
        }
        return ranges;
    }

    /** A mesh's (TM_*) vertex floats (rtxStride(mesh) a vertex, the position first). */
    rtxVertexFloats(mesh: int): int {
        const core = this.core;
        switch (mesh) {
            case TM_PAINT: return core.paintGeo.vertices.length;
            case TM_LAMP: return core.lampGeo.vertices.length;
            case TM_GLASS: return core.glassGeo.vertices.length;
            case TM_CAB: return core.cabGeo.vertices.length;
        }
        return core.saloonVertices.length;
    }

    /** A mesh's (TM_*) indices. */
    rtxIndexCount(mesh: int): int {
        const core = this.core;
        switch (mesh) {
            case TM_PAINT: return core.paintGeo.indices.length;
            case TM_LAMP: return core.lampGeo.indices.length;
            case TM_GLASS: return core.glassGeo.indices.length;
            case TM_CAB: return core.cabGeo.indices.length;
        }
        return core.saloonIndices.length;
    }

    /**
     * Writes a mesh's (TM_*) vertices and indices into acceleration structure input buffers of rtxVertexFloats(mesh)
     * floats and rtxIndexCount(mesh) indices, recorded into commandList.
     */
    rtxWrite(commandList: CommandList, mesh: int, vertexBuffer: BufferHandle, indexBuffer: BufferHandle) {
        const core = this.core;
        switch (mesh) {
            case TM_PAINT:
                commandList.writeBuffer(vertexBuffer, Ref(core.paintGeo.vertices[0]), core.paintGeo.vertices.length * 4);
                commandList.writeBuffer(indexBuffer, Ref(core.paintGeo.indices[0]), core.paintGeo.indices.length * 4);
                return;
            case TM_LAMP:
                commandList.writeBuffer(vertexBuffer, Ref(core.lampGeo.vertices[0]), core.lampGeo.vertices.length * 4);
                commandList.writeBuffer(indexBuffer, Ref(core.lampGeo.indices[0]), core.lampGeo.indices.length * 4);
                return;
            case TM_GLASS:
                commandList.writeBuffer(vertexBuffer, Ref(core.glassGeo.vertices[0]), core.glassGeo.vertices.length * 4);
                commandList.writeBuffer(indexBuffer, Ref(core.glassGeo.indices[0]), core.glassGeo.indices.length * 4);
                return;
            case TM_CAB:
                commandList.writeBuffer(vertexBuffer, Ref(core.cabGeo.vertices[0]), core.cabGeo.vertices.length * 4);
                commandList.writeBuffer(indexBuffer, Ref(core.cabGeo.indices[0]), core.cabGeo.indices.length * 4);
                return;
        }
        commandList.writeBuffer(vertexBuffer, Ref(core.saloonVertices[0]), core.saloonVertices.length * 4);
        commandList.writeBuffer(indexBuffer, Ref(core.saloonIndices[0]), core.saloonIndices.length * 4);
    }

    /** A mesh's (TM_*) floats per vertex. */
    /**
     * -rtx's hit records of every mesh (TM_*; golden_line_rtxhitdata.hlsli's rtxMeshSurface), appended: per vertex 4 ints
     * into records (its normal, octahedral; its albedo, RGB8; its roughness and metalness, 8 bits each; 0), the meshes'
     * indices renumbered into the records into indices, each mesh's first record and first index into vertexBase and
     * indexBase.
     */
    rtxHitRecords(records: int[], indices: int[], vertexBase: int[], indexBase: int[]) {
        const core = this.core;
        this.rtxHitMesh(TM_PAINT, core.paintGeo.vertices, core.paintGeo.indices, records, indices, vertexBase, indexBase);
        this.rtxHitMesh(TM_LAMP, core.lampGeo.vertices, core.lampGeo.indices, records, indices, vertexBase, indexBase);
        this.rtxHitMesh(TM_GLASS, core.glassGeo.vertices, core.glassGeo.indices, records, indices, vertexBase, indexBase);
        this.rtxHitMesh(TM_CAB, core.cabGeo.vertices, core.cabGeo.indices, records, indices, vertexBase, indexBase);
        this.rtxHitMesh(TM_SALOON, core.saloonVertices, core.saloonIndices, records, indices, vertexBase, indexBase);
    }

    // One mesh's hit records (rtxHitRecords): its normal (floats 3-5 of every layout), its colour (6-8; the glass none: a
    // dark pane), its roughness and metalness (paint's and the cab's surf, the saloon's sr; the lamps and panes polished).
    private rtxHitMesh(mesh: int, vs: f32[], is: int[], records: int[], indices: int[], vertexBase: int[], indexBase: int[]) {
        const stride = this.rtxStride(mesh);
        const base: int = Math.floor(records.length / 4);
        vertexBase.push(base);
        indexBase.push(indices.length);
        const count: int = Math.floor(vs.length / stride);
        for (let v = 0; v < count; v++) {
            const o = v * stride;
            records.push(octEncode(vs[o + 3], vs[o + 4], vs[o + 5]));
            let roughness = 0.05;
            let metal = 0.0;
            let albedo = packRgb8(0.02, 0.02, 0.02);
            if (mesh != TM_GLASS) {
                albedo = packRgb8(vs[o + 6], vs[o + 7], vs[o + 8]);
            }
            if (mesh == TM_PAINT || mesh == TM_CAB) {
                roughness = vs[o + 9];
                metal = vs[o + 10];
            } else if (mesh == TM_SALOON) {
                roughness = vs[o + 15];
            } else if (mesh == TM_LAMP) {
                roughness = 0.3;
            }
            records.push(albedo);
            records.push(packRgb8(roughness, metal, 0.0));
            records.push(0);
        }
        for (let i = 0; i < is.length; i++) {
            indices.push(base + is[i]);
        }
    }

    rtxStride(mesh: int): int {
        const strides: int[] = [TRN_PAINT_FLOATS, TRN_LAMP_FLOATS, TRN_GLASS_FLOATS, TRN_CAB_FLOATS, TRN_SALOON_FLOATS];
        return strides[mesh];
    }

    /**
     * An object's local-to-render-space transform as update() placed it this frame (its z already less the origin):
     * 12 floats, a row-major 3x4, into out.
     */
    objectTransform(object: int, out: f32[]) {
        const objects = this.core.objects;
        const o = object * TRN_OBJ_FLOATS;
        for (let i = 0; i < 12; i++) {
            out[i] = objects[o + i];
        }
    }
}
