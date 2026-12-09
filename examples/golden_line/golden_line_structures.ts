// The Golden Line's structures on the GPU with Donut: a port of the drawing parts of golden-line's
// src/structures/index.js, trackway.js and lineside.js (github.com/StarKnightt/golden-line, MIT License,
// Copyright (c) 2026 Prasenjit (StarKnightt)). The streaming and packing (the track, the sleepers, the lineside
// pools, the wires, the bridges, the tunnels and the towns) are golden_line_structurecore.ts's, shared with the NRI
// example: this makes the buffers it asks for, applies its writes and replays its draw lists.
// shaders/golden_line_structures.hlsl draws it all; the surface textures come from golden_line_surfaces.ts.

import { RtxStructures } from "./golden_line_rtxstructures";
import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc, InputLayoutDesc } from "../../core/donut";
import { World, TerrainMesh } from "./golden_line_world";
import { TN_STRIDE } from "./golden_line_tunnel";
import { litMirrorShader, litPixelShader, maskGuides } from "./golden_line_rtxshader";
import { SG_ATLAS_W, SG_ATLAS_H, SG_ATLAS_LEVELS } from "./golden_line_signs";
import { surfaceLayer, surfaceChain, SURF_SIZE, SURF_LAYERS } from "./golden_line_surfaces";
import { MipLevel } from "./golden_line_textures";
import { LsFarmSite } from "./golden_line_lineside";
import { SkGround } from "./golden_line_structkit";
import {
    StructureCore, StDrawList, ST_BUILT_FLOATS, ST_TRACK_FLOATS, ST_WIRE_CAP, ST_LEAF_FLOATS, ST_BANK_FLOATS, ST_IVY_SIZE,
    ST_IVY_LEVELS, ST_PLAIN_FLOATS, ST_TOWN_SLOTS, SP_TRACK, SP_TRACK_MIRROR, SP_BUILT, SP_BUILT_MIRROR, SP_TWO, SP_MASONRY,
    SP_MASONRY_MIRROR, SP_MERGED, SP_MERGED_MIRROR, SP_LINING, SP_IVY, SP_TURF, SP_STRAW, SP_SIGN, SP_GLOW, SP_WIRE,
    SP_BUILT_SHADOW, SP_TWO_SHADOW, SP_TRACK_SHADOW, SP_MERGED_SHADOW, SP_LINING_SHADOW, SP_IVY_SHADOW, SP_COUNT,
    SW_INSTANCES, SW_WIRES,
} from "./golden_line_structurecore";

export { LS_POLES, LS_POSTS, LS_RAILS, LS_MILES, LS_BALES, LS_OLD_BALES, LS_TOE, LS_WALLS, LS_FARM0 } from "./golden_line_structurecore";

@final
export class StructuresRenderer {
    // -rtx: the reflection rays' structures (set before streaming): the meshes placed alone go into it as they stream
    rtxScene: RtxStructures | null = null;
    // the sun's shadow cascades (golden_line_shadows.ts), read in register space 1 by every pipeline here
    private shadowLayout: BindingLayoutHandle | null = null;
    private shadowSet: BindingSet = new BindingSet(null);

    /** The shadow cascades' binding layout and set; before createPipelines. */
    setShadows(layout: BindingLayoutHandle, set: BindingSetHandle): void {
        this.shadowLayout = layout;
        this.shadowSet = new BindingSet(set);
    }

    /** The scene is multisampled (before init): the ivy and the wires by alpha to coverage, as three's. */
    multisampled = false;
    /** -rtx (before init): the lit pixel shaders that cast the sun's shadow rays (golden_line_rtxshader.ts). */
    rtx = false;

    private app: App;
    private core: StructureCore;

    private builtVS: ShaderHandle | null = null;
    private builtPS: ShaderHandle | null = null;
    private trackVS: ShaderHandle | null = null;
    private trackPS: ShaderHandle | null = null;
    private wireVS: ShaderHandle | null = null;
    private wirePS: ShaderHandle | null = null;
    // (the wires as the 1x mirror draws them: blended by their coverage)
    private wirePlainPS: ShaderHandle | null = null;
    private mergedVS: ShaderHandle | null = null;
    private masonryPS: ShaderHandle | null = null;
    private liningVS: ShaderHandle | null = null;
    private trackShadowVS: ShaderHandle | null = null;
    private ivyShadowPS: ShaderHandle | null = null;
    private plainVS: ShaderHandle | null = null;
    private signPS: ShaderHandle | null = null;
    private glowPS: ShaderHandle | null = null;
    private liningPS: ShaderHandle | null = null;
    private leafVS: ShaderHandle | null = null;
    private bankVS: ShaderHandle | null = null;
    private ivyPS: ShaderHandle | null = null;
    private turfPS: ShaderHandle | null = null;
    private strawPS: ShaderHandle | null = null;
    // -rtx: the mirror's (litMirrorShader)
    private builtMirrorPS: ShaderHandle | null = null;
    private trackMirrorPS: ShaderHandle | null = null;
    private masonryMirrorPS: ShaderHandle | null = null;
    private ivyMirrorPS: ShaderHandle | null = null;
    private turfMirrorPS: ShaderHandle | null = null;
    private strawMirrorPS: ShaderHandle | null = null;
    private signMirrorPS: ShaderHandle | null = null;
    private builtLayout: InputLayoutHandle | null = null;
    private trackLayout: InputLayoutHandle | null = null;
    private trackShadowLayout: InputLayoutHandle | null = null;
    private liningLayout: InputLayoutHandle | null = null;
    private plainLayout: InputLayoutHandle | null = null;
    private leafLayout: InputLayoutHandle | null = null;
    private bankLayout: InputLayoutHandle | null = null;
    private drawLayout: BindingLayoutHandle | null = null;
    private drawSet: BindingSet;
    private builtPipeline: GraphicsPipelineHandle | null = null;
    private builtMirrorPipeline: GraphicsPipelineHandle | null = null;
    private twoPipeline: GraphicsPipelineHandle | null = null;
    private trackPipeline: GraphicsPipelineHandle | null = null;
    private trackMirrorPipeline: GraphicsPipelineHandle | null = null;
    private wirePipeline: GraphicsPipelineHandle | null = null;
    private masonryPipeline: GraphicsPipelineHandle | null = null;
    private masonryMirrorPipeline: GraphicsPipelineHandle | null = null;
    private mergedPipeline: GraphicsPipelineHandle | null = null;
    private mergedMirrorPipeline: GraphicsPipelineHandle | null = null;
    private liningPipeline: GraphicsPipelineHandle | null = null;
    private ivyPipeline: GraphicsPipelineHandle | null = null;
    private turfPipeline: GraphicsPipelineHandle | null = null;
    private strawPipeline: GraphicsPipelineHandle | null = null;
    private signPipeline: GraphicsPipelineHandle | null = null;
    // into the sun's cascades (depth only; three draws a front-sided material's back faces there)
    private builtShadowPipeline: GraphicsPipelineHandle | null = null;
    private twoShadowPipeline: GraphicsPipelineHandle | null = null;
    private trackShadowPipeline: GraphicsPipelineHandle | null = null;
    private mergedShadowPipeline: GraphicsPipelineHandle | null = null;
    private liningShadowPipeline: GraphicsPipelineHandle | null = null;
    private ivyShadowPipeline: GraphicsPipelineHandle | null = null;
    private glowPipeline: GraphicsPipelineHandle | null = null;
    // the water's mirror image's pipelines by kind (SP_*, up to the shadows'), when the scene is multisampled
    private mirrorPipelines: (GraphicsPipelineHandle | null)[] = [];

    private textures: TextureHandle[] = [];
    private ivyTexture: TextureHandle | null = null;
    private glyphTexture: TextureHandle | null = null;
    private signBuffer: BufferHandle | null = null;
    private globalsBuffer: BufferHandle | null = null;
    private instanceBuffer: BufferHandle | null = null;
    private wireBuffer: BufferHandle | null = null;
    // the core's meshes, by id (null: none, or freed)
    private meshVB: (BufferHandle | null)[] = [];
    private meshIB: (BufferHandle | null)[] = [];

    private pushConstants: f32[] = [0.0, 0.0, 0.0, 0.0];

    /** The tunnel take's extra exposure (main.js's frame.dazzle): the dark of a mouth stays dark under it. */
    get dazzle(): number {
        return this.core.dazzle;
    }

    set dazzle(value: number) {
        this.core.dazzle = value;
    }

    /** How dark the viewer's surroundings are for the eye, 0..1 (shots.js's eye.dark): set by tunnelFactor. */
    get eyeDark(): number {
        return this.core.eyeDark;
    }

    constructor(app: App, world: Shared<World>) {
        this.app = app;
        this.core = new StructureCore(world);
    }

    init(sceneGlobals: BufferHandle, noise: TextureHandle, normal: TextureHandle, sh: BufferHandle, mediaDir: string): boolean {
        const app = this.app;
        const file = "golden_line_structures.hlsl";
        this.liningVS = app.createShader(file, "lining_vs", ShaderType.Vertex);
        this.trackShadowVS = app.createShader(file, "track_shadow_vs", ShaderType.Vertex);
        this.ivyShadowPS = app.createShader(file, "ivy_shadow_ps", ShaderType.Pixel);
        this.liningPS = app.createShader(file, "lining_ps", ShaderType.Pixel);
        this.leafVS = app.createShader(file, "leaf_vs", ShaderType.Vertex);
        this.bankVS = app.createShader(file, "bank_vs", ShaderType.Vertex);
        this.ivyPS = litPixelShader(app, file, "ivy_ps", this.rtx);
        this.turfPS = litPixelShader(app, file, "turf_ps", this.rtx);
        this.strawPS = litPixelShader(app, file, "strawbank_ps", this.rtx);
        if (!this.liningVS || !this.liningPS || !this.leafVS || !this.bankVS || !this.ivyPS || !this.turfPS || !this.strawPS) {
            return false;
        }
        this.plainVS = app.createShader(file, "plain_vs", ShaderType.Vertex);
        this.signPS = litPixelShader(app, file, "sign_ps", this.rtx);
        this.glowPS = app.createShader(file, "glow_ps", ShaderType.Pixel);
        if (!this.plainVS || !this.signPS || !this.glowPS) {
            return false;
        }
        this.builtVS = app.createShader(file, "built_vs", ShaderType.Vertex);
        this.builtPS = litPixelShader(app, file, "built_ps", this.rtx);
        this.trackVS = app.createShader(file, "track_vs", ShaderType.Vertex);
        this.trackPS = litPixelShader(app, file, "track_ps", this.rtx);
        this.wireVS = app.createShader(file, "wire_vs", ShaderType.Vertex);
        this.wirePS = app.createShaderWithDefine(file, "wire_ps", ShaderType.Pixel, "WIRE_COVERAGE", this.multisampled ? "1" : "0");
        this.wirePlainPS = this.multisampled ? app.createShaderWithDefine(file, "wire_ps", ShaderType.Pixel, "WIRE_COVERAGE", "0") : this.wirePS;
        this.mergedVS = app.createShader(file, "merged_vs", ShaderType.Vertex);
        this.masonryPS = litPixelShader(app, file, "masonry_ps", this.rtx);
        // (-rtx: the mirror's own, without the guides)
        if (this.rtx) {
            this.builtMirrorPS = litMirrorShader(app, file, "built_ps");
            this.trackMirrorPS = litMirrorShader(app, file, "track_ps");
            this.masonryMirrorPS = litMirrorShader(app, file, "masonry_ps");
            this.ivyMirrorPS = litMirrorShader(app, file, "ivy_ps");
            this.turfMirrorPS = litMirrorShader(app, file, "turf_ps");
            this.strawMirrorPS = litMirrorShader(app, file, "strawbank_ps");
            this.signMirrorPS = litMirrorShader(app, file, "sign_ps");
        }
        if (!this.builtVS || !this.builtPS || !this.trackVS || !this.trackPS || !this.wireVS || !this.wirePS
            || !this.mergedVS || !this.masonryPS) {
            return false;
        }
        const bs = ST_BUILT_FLOATS * 4;
        const builtDesc = InputLayoutDesc.create();
        builtDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, bs);
        builtDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, bs);
        builtDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, bs);
        builtDesc.addVertexAttribute("COLOR", Format.RGB32_FLOAT, 32, 0, bs);
        builtDesc.addVertexAttribute("INFO", Format.RGBA32_FLOAT, 44, 0, bs);
        this.builtLayout = app.createInputLayout(builtDesc, this.builtVS);
        const ts = ST_TRACK_FLOATS * 4;
        const trackDesc = InputLayoutDesc.create();
        trackDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ts);
        trackDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, ts);
        trackDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, ts);
        trackDesc.addVertexAttribute("TRACK", Format.RGBA32_FLOAT, 32, 0, ts);
        trackDesc.addVertexAttribute("SIDE", Format.RG32_FLOAT, 48, 0, ts);
        this.trackLayout = app.createInputLayout(trackDesc, this.trackVS);
        // (into the cascades the track is read for its positions alone)
        const trackShadowDesc = InputLayoutDesc.create();
        trackShadowDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ts);
        this.trackShadowLayout = app.createInputLayout(trackShadowDesc, this.trackShadowVS);
        const ls = (8 + TN_STRIDE) * 4;
        const liningDesc = InputLayoutDesc.create();
        liningDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ls);
        liningDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, ls);
        liningDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, ls);
        liningDesc.addVertexAttribute("LINE", Format.RGBA32_FLOAT, 32, 0, ls);
        liningDesc.addVertexAttribute("PART", Format.R32_FLOAT, 48, 0, ls);
        this.liningLayout = app.createInputLayout(liningDesc, this.liningVS);
        const ps = ST_PLAIN_FLOATS * 4;
        const plainDesc = InputLayoutDesc.create();
        plainDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ps);
        plainDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, ps);
        plainDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, ps);
        this.plainLayout = app.createInputLayout(plainDesc, this.plainVS);
        const fs = ST_LEAF_FLOATS * 4;
        const leafDesc = InputLayoutDesc.create();
        leafDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, fs);
        leafDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, fs);
        leafDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, fs);
        leafDesc.addVertexAttribute("EXTRA", Format.RG32_FLOAT, 32, 0, fs);
        this.leafLayout = app.createInputLayout(leafDesc, this.leafVS);
        const ks = ST_BANK_FLOATS * 4;
        const bankDesc = InputLayoutDesc.create();
        bankDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, ks);
        bankDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, ks);
        bankDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, ks);
        bankDesc.addVertexAttribute("EXTRA", Format.RGBA32_FLOAT, 32, 0, ks);
        this.bankLayout = app.createInputLayout(bankDesc, this.bankVS);

        this.instanceBuffer = app.createStructuredBuffer(16, this.core.instanceTotal * 4, "StructureInstances");
        this.wireBuffer = app.createStructuredBuffer(16, ST_WIRE_CAP * 2, "TelegraphWires");
        this.globalsBuffer = app.createVolatileConstantBuffer(48, "StructureGlobals");

        const commandList = app.createCommandList();
        commandList.open();
        // the prefabs and the wires' strip
        this.drain(commandList);
        // the surface layers: albedo then normal, each with its mips
        const albedoTextures: TextureHandle[] = [];
        const normalTextures: TextureHandle[] = [];
        for (let layer = 0; layer < SURF_LAYERS; layer++) {
            const albedo: u8[] = [];
            const normalBytes: u8[] = [];
            surfaceLayer(layer, albedo, normalBytes);
            albedoTextures.push(this.uploadSurface(commandList, surfaceChain(albedo), "StructureSurfaceAlbedo"));
            normalTextures.push(this.uploadSurface(commandList, surfaceChain(normalBytes), "StructureSurfaceNormal"));
        }
        for (const t of albedoTextures) {
            this.textures.push(t);
        }
        for (const t of normalTextures) {
            this.textures.push(t);
        }
        // The portals' ivy (textures.js's createIvyTexture, read back from the page with its mips laid out
        // beside it: the full level, then the rest stacked to its right), copied into one mipped texture.
        const ivyAtlas = app.loadTexture(commandList, mediaDir + "ivy.png", 1);
        const ivy = app.createTextureWithLevels(ST_IVY_SIZE, ST_IVY_SIZE, ST_IVY_LEVELS, Format.SRGBA8_UNORM, "PortalIvy");
        commandList.copyTextureRegion(ivy, 0, 0, 0, ivyAtlas, 0, 0, 0, ST_IVY_SIZE, ST_IVY_SIZE);
        let atlasY = 0;
        for (let level = 1; level < ST_IVY_LEVELS; level++) {
            const size = ST_IVY_SIZE >> level;
            commandList.copyTextureRegion(ivy, level, 0, 0, ivyAtlas, 0, ST_IVY_SIZE, atlasY, size, size);
            atlasY += size;
        }
        this.ivyTexture = ivy;
        // the name boards' lettering (golden_line_signs.ts), its mips laid out under the full level
        const glyphAtlas = app.loadTexture(commandList, mediaDir + "sign_glyphs.png", 0);
        const glyphs = app.createTextureWithLevels(SG_ATLAS_W, SG_ATLAS_H, SG_ATLAS_LEVELS, Format.RGBA8_UNORM, "SignGlyphs");
        commandList.copyTextureRegion(glyphs, 0, 0, 0, glyphAtlas, 0, 0, 0, SG_ATLAS_W, SG_ATLAS_H);
        let glyphX = 0;
        for (let level = 1; level < SG_ATLAS_LEVELS; level++) {
            const w = SG_ATLAS_W >> level, h = SG_ATLAS_H >> level;
            commandList.copyTextureRegion(glyphs, level, 0, 0, glyphAtlas, 0, glyphX, SG_ATLAS_H, w, h);
            glyphX += w;
        }
        this.glyphTexture = glyphs;
        this.signBuffer = app.createStructuredBuffer(16, ST_TOWN_SLOTS * 64, "TownSigns");
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();
        app.releaseResource(commandList.handle);
        app.releaseResource(ivyAtlas);
        app.releaseResource(glyphAtlas);

        const desc = BindingLayoutDesc.create();
        desc.layoutVolatileConstantBuffer(0);
        desc.layoutPushConstants(1, 16);
        desc.layoutVolatileConstantBuffer(2);
        desc.layoutTextureSRV(0);
        desc.layoutTextureSRV(1);
        desc.layoutStructuredBufferSRV(2);
        for (let t = 0; t < 16; t++) {
            desc.layoutTextureSRV(3 + t);
        }
        desc.layoutStructuredBufferSRV(19);
        desc.layoutStructuredBufferSRV(20);
        desc.layoutTextureSRV(21);
        desc.layoutStructuredBufferSRV(22);
        desc.layoutTextureSRV(23);
        desc.layoutSampler(0);
        desc.layoutSampler(1);
        // (descriptor set 0: the sun's shadow layout beside it is set 1, and NVRHI wants them alike)
        desc.setDescriptorSet(0);
        this.drawLayout = app.createBindingLayout(desc, ShaderType.All);
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, sceneGlobals);
        setDesc.bindPushConstants(1, 16);
        setDesc.bindEntireConstantBuffer(2, this.globalsBuffer);
        setDesc.bindTextureSRV(0, noise);
        setDesc.bindTextureSRV(1, normal);
        setDesc.bindStructuredBufferSRV(2, sh);
        for (let t = 0; t < 16; t++) {
            setDesc.bindTextureSRV(3 + t, this.textures[t]);
        }
        setDesc.bindStructuredBufferSRV(19, this.instanceBuffer);
        setDesc.bindStructuredBufferSRV(20, this.wireBuffer);
        setDesc.bindTextureSRV(21, this.ivyTexture);
        setDesc.bindStructuredBufferSRV(22, this.signBuffer);
        setDesc.bindTextureSRV(23, this.glyphTexture);
        setDesc.bindSampler(0, app.getCommonSampler(CommonSampler.LinearWrap));
        setDesc.bindSampler(1, app.getCommonSampler(CommonSampler.AnisotropicWrap));
        this.drawSet = app.createBindingSetForLayout(setDesc, this.drawLayout);
        return true;
    }

    private uploadSurface(commandList: CommandList, levels: MipLevel[], name: string): TextureHandle {
        const tex = this.app.createTextureWithLevels(SURF_SIZE, SURF_SIZE, levels.length, Format.RGBA8_UNORM, name);
        for (let level = 0; level < levels.length; level++) {
            const lv = levels[level];
            commandList.writeTextureLevel(tex, level, Ref(lv.data[0]), lv.width * 4);
        }
        return tex;
    }

    /**
     * The pipelines that draw into the scene's framebuffer, and into the water's mirror image: single sampled
     * (three's reflector), so a multisampled scene gets a second set for it.
     */
    createPipelines(framebuffer: FramebufferHandle, mirrorFramebuffer: FramebufferHandle) {
        this.mirrorPipelines = [];
        // (-rtx: the scene's framebuffer has the guide targets too, the mirror's not)
        if (this.multisampled || this.rtx) {
            this.swapMirrorShaders();
            this.buildPipelines(mirrorFramebuffer, false);
            this.swapMirrorShaders();
            for (let kind = 0; kind < SP_BUILT_SHADOW; kind++) {
                this.mirrorPipelines.push(this.pipelineOf(kind));
            }
        }
        this.buildPipelines(framebuffer, this.multisampled);
    }

    // -rtx: the mirror's pixel shaders in place of the scene's, or back
    private swapMirrorShaders() {
        if (!this.rtx) {
            return;
        }
        [this.builtPS, this.builtMirrorPS] = [this.builtMirrorPS, this.builtPS];
        [this.trackPS, this.trackMirrorPS] = [this.trackMirrorPS, this.trackPS];
        [this.masonryPS, this.masonryMirrorPS] = [this.masonryMirrorPS, this.masonryPS];
        [this.ivyPS, this.ivyMirrorPS] = [this.ivyMirrorPS, this.ivyPS];
        [this.turfPS, this.turfMirrorPS] = [this.turfMirrorPS, this.turfPS];
        [this.strawPS, this.strawMirrorPS] = [this.strawMirrorPS, this.strawPS];
        [this.signPS, this.signMirrorPS] = [this.signMirrorPS, this.signPS];
    }

    // ms: the framebuffer is multisampled (the ivy and the wires by alpha to coverage, as three's)
    private buildPipelines(framebuffer: FramebufferHandle, ms: boolean) {
        const app = this.app;
        // prefabs are written outward-facing, counter-clockwise (three's front side); the mirror turns them round
        for (let k = 0; k < 3; k++) {
            const d = GraphicsPipelineDesc.create(this.builtVS, this.builtPS);
            d.setInputLayout(this.builtLayout);
            d.addBindingLayout(this.drawLayout);
            d.addBindingLayout(this.shadowLayout);
            d.setDepthState(1, 1, ComparisonFunc.Greater);
            d.setRasterState(k == 2 ? CullMode.None : CullMode.Back, FillMode.Solid, k == 1 ? 0 : 1);
            const pipeline = app.createGraphicsPipelineFromDesc(d, framebuffer);
            if (k == 0) {
                this.builtPipeline = pipeline;
            } else if (k == 1) {
                this.builtMirrorPipeline = pipeline;
            } else {
                this.twoPipeline = pipeline;
            }
        }
        for (let k = 0; k < 2; k++) {
            const d = GraphicsPipelineDesc.create(this.trackVS, this.trackPS);
            d.setInputLayout(this.trackLayout);
            d.addBindingLayout(this.drawLayout);
            d.addBindingLayout(this.shadowLayout);
            d.setDepthState(1, 1, ComparisonFunc.Greater);
            d.setRasterState(CullMode.Back, FillMode.Solid, k == 0 ? 1 : 0);
            const pipeline = app.createGraphicsPipelineFromDesc(d, framebuffer);
            if (k == 0) {
                this.trackPipeline = pipeline;
            } else {
                this.trackMirrorPipeline = pipeline;
            }
        }
        // the bridges: masonry, and merged built pieces (the girders), each also turned round for the mirror
        for (let k = 0; k < 4; k++) {
            const d = GraphicsPipelineDesc.create(this.mergedVS, k < 2 ? this.masonryPS : this.builtPS);
            d.setInputLayout(this.builtLayout);
            d.addBindingLayout(this.drawLayout);
            d.addBindingLayout(this.shadowLayout);
            d.setDepthState(1, 1, ComparisonFunc.Greater);
            d.setRasterState(CullMode.Back, FillMode.Solid, k % 2 == 0 ? 1 : 0);
            const pipeline = app.createGraphicsPipelineFromDesc(d, framebuffer);
            if (k == 0) {
                this.masonryPipeline = pipeline;
            } else if (k == 1) {
                this.masonryMirrorPipeline = pipeline;
            } else if (k == 2) {
                this.mergedPipeline = pipeline;
            } else {
                this.mergedMirrorPipeline = pipeline;
            }
        }
        // the tunnels (never in the water's mirror): the lining seen from inside, the ivy and scrub and the
        // bank grass from both sides, and the turf pulled toward the eye (three's polygon offset -1, -2;
        // reversed depth: a positive bias)
        const ld = GraphicsPipelineDesc.create(this.liningVS, this.liningPS);
        ld.setInputLayout(this.liningLayout);
        ld.addBindingLayout(this.drawLayout);
        ld.addBindingLayout(this.shadowLayout);
        ld.setDepthState(1, 1, ComparisonFunc.Greater);
        ld.setRasterState(CullMode.Back, FillMode.Solid, 1);
        maskGuides(ld, this.rtx);
        this.liningPipeline = app.createGraphicsPipelineFromDesc(ld, framebuffer);
        const id = GraphicsPipelineDesc.create(this.leafVS, this.ivyPS);
        id.setInputLayout(this.leafLayout);
        id.addBindingLayout(this.drawLayout);
        id.addBindingLayout(this.shadowLayout);
        id.setDepthState(1, 1, ComparisonFunc.Greater);
        id.setRasterState(CullMode.None, FillMode.Solid, 1);
        id.setAlphaToCoverage(ms);
        this.ivyPipeline = app.createGraphicsPipelineFromDesc(id, framebuffer);
        const td = GraphicsPipelineDesc.create(this.leafVS, this.turfPS);
        td.setInputLayout(this.leafLayout);
        td.addBindingLayout(this.drawLayout);
        td.addBindingLayout(this.shadowLayout);
        td.setDepthState(1, 1, ComparisonFunc.Greater);
        td.setRasterState(CullMode.Back, FillMode.Solid, 1);
        td.setDepthBias(2, 0.0, 1.0);
        this.turfPipeline = app.createGraphicsPipelineFromDesc(td, framebuffer);
        const sd = GraphicsPipelineDesc.create(this.bankVS, this.strawPS);
        sd.setInputLayout(this.bankLayout);
        sd.addBindingLayout(this.drawLayout);
        sd.addBindingLayout(this.shadowLayout);
        sd.setDepthState(1, 1, ComparisonFunc.Greater);
        sd.setRasterState(CullMode.None, FillMode.Solid, 1);
        this.strawPipeline = app.createGraphicsPipelineFromDesc(sd, framebuffer);
        // the town's name boards (lit, both sides), and the pools of lamp light added over the ground
        // (three's polygon offset -2, -4; no depth writes)
        const nd = GraphicsPipelineDesc.create(this.plainVS, this.signPS);
        nd.setInputLayout(this.plainLayout);
        nd.addBindingLayout(this.drawLayout);
        nd.addBindingLayout(this.shadowLayout);
        nd.setDepthState(1, 1, ComparisonFunc.Greater);
        nd.setRasterState(CullMode.None, FillMode.Solid, 1);
        this.signPipeline = app.createGraphicsPipelineFromDesc(nd, framebuffer);
        const gd = GraphicsPipelineDesc.create(this.plainVS, this.glowPS);
        gd.setInputLayout(this.plainLayout);
        gd.addBindingLayout(this.drawLayout);
        gd.addBindingLayout(this.shadowLayout);
        gd.setDepthState(1, 0, ComparisonFunc.Greater);
        gd.setRasterState(CullMode.None, FillMode.Solid, 1);
        gd.setDepthBias(4, 0.0, 2.0);
        gd.setBlendState(true, BlendFactor.One, BlendFactor.One, BlendOp.Add, BlendFactor.Zero, BlendFactor.One, BlendOp.Add);
        maskGuides(gd, this.rtx);
        this.glowPipeline = app.createGraphicsPipelineFromDesc(gd, framebuffer);
        // the wires: blended by their coverage (multisampled: that share of the samples), after the sky (they
        // leave the depth alone)
        const wd = GraphicsPipelineDesc.create(this.wireVS, ms ? this.wirePS : this.wirePlainPS);
        wd.addBindingLayout(this.drawLayout);
        wd.addBindingLayout(this.shadowLayout);
        wd.setDepthState(1, 0, ComparisonFunc.Greater);
        wd.setRasterState(CullMode.None, FillMode.Solid, 1);
        if (ms) {
            wd.setAlphaToCoverage(true);
        } else {
            wd.setBlendState(true, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add);
        }
        maskGuides(wd, this.rtx);
        this.wirePipeline = app.createGraphicsPipelineFromDesc(wd, framebuffer);
    }

    /** The depth-only pipelines that draw into the sun's cascades (any one of their framebuffers). */
    createShadowPipelines(framebuffer: FramebufferHandle) {
        this.builtShadowPipeline = this.shadowPipeline(this.builtVS, null, this.builtLayout, CullMode.Front, framebuffer);
        this.twoShadowPipeline = this.shadowPipeline(this.builtVS, null, this.builtLayout, CullMode.None, framebuffer);
        this.trackShadowPipeline = this.shadowPipeline(this.trackShadowVS, null, this.trackShadowLayout, CullMode.Front, framebuffer);
        this.mergedShadowPipeline = this.shadowPipeline(this.mergedVS, null, this.builtLayout, CullMode.Front, framebuffer);
        // (the lining: shadowSide DoubleSide; the ivy: double sided, alpha tested)
        this.liningShadowPipeline = this.shadowPipeline(this.liningVS, null, this.liningLayout, CullMode.None, framebuffer);
        this.ivyShadowPipeline = this.shadowPipeline(this.leafVS, this.ivyShadowPS, this.leafLayout, CullMode.None, framebuffer);
    }

    private shadowPipeline(vs: ShaderHandle | null, ps: ShaderHandle | null, layout: InputLayoutHandle | null, cull: CullMode,
        framebuffer: FramebufferHandle): GraphicsPipelineHandle | null {
        const d = GraphicsPipelineDesc.create(vs, ps);
        d.setInputLayout(layout);
        d.addBindingLayout(this.drawLayout);
        d.setDepthState(1, 1, ComparisonFunc.Less);
        d.setRasterState(cull, FillMode.Solid, 1);
        return this.app.createGraphicsPipelineFromDesc(d, framebuffer);
    }

    // The pipeline of each of the core's kinds (SP_*).
    private pipelineOf(kind: int): GraphicsPipelineHandle | null {
        if (kind == SP_TRACK) return this.trackPipeline;
        if (kind == SP_TRACK_MIRROR) return this.trackMirrorPipeline;
        if (kind == SP_BUILT) return this.builtPipeline;
        if (kind == SP_BUILT_MIRROR) return this.builtMirrorPipeline;
        if (kind == SP_TWO) return this.twoPipeline;
        if (kind == SP_MASONRY) return this.masonryPipeline;
        if (kind == SP_MASONRY_MIRROR) return this.masonryMirrorPipeline;
        if (kind == SP_MERGED) return this.mergedPipeline;
        if (kind == SP_MERGED_MIRROR) return this.mergedMirrorPipeline;
        if (kind == SP_LINING) return this.liningPipeline;
        if (kind == SP_IVY) return this.ivyPipeline;
        if (kind == SP_TURF) return this.turfPipeline;
        if (kind == SP_STRAW) return this.strawPipeline;
        if (kind == SP_SIGN) return this.signPipeline;
        if (kind == SP_GLOW) return this.glowPipeline;
        if (kind == SP_WIRE) return this.wirePipeline;
        if (kind == SP_BUILT_SHADOW) return this.builtShadowPipeline;
        if (kind == SP_TWO_SHADOW) return this.twoShadowPipeline;
        if (kind == SP_TRACK_SHADOW) return this.trackShadowPipeline;
        if (kind == SP_MERGED_SHADOW) return this.mergedShadowPipeline;
        if (kind == SP_LINING_SHADOW) return this.liningShadowPipeline;
        if (kind == SP_IVY_SHADOW) return this.ivyShadowPipeline;
        return null;
    }

    releasePipelines() {
        // (one at a time: an array of pipelines isn't taken for an array of resources, TSLANG_ISSUES 261)
        for (const pipeline of this.mirrorPipelines) {
            if (pipeline) {
                this.app.releaseResource(pipeline);
            }
        }
        this.mirrorPipelines = [];
        this.app.releaseResources([this.builtShadowPipeline, this.twoShadowPipeline, this.trackShadowPipeline,
            this.mergedShadowPipeline, this.liningShadowPipeline, this.ivyShadowPipeline]);
        this.builtShadowPipeline = null;
        this.twoShadowPipeline = null;
        this.trackShadowPipeline = null;
        this.mergedShadowPipeline = null;
        this.liningShadowPipeline = null;
        this.ivyShadowPipeline = null;
        this.app.releaseResources([this.builtPipeline, this.builtMirrorPipeline, this.twoPipeline, this.trackPipeline,
            this.trackMirrorPipeline, this.wirePipeline, this.masonryPipeline, this.masonryMirrorPipeline, this.mergedPipeline,
            this.mergedMirrorPipeline, this.liningPipeline, this.ivyPipeline, this.turfPipeline, this.strawPipeline,
            this.signPipeline, this.glowPipeline]);
        this.signPipeline = null;
        this.glowPipeline = null;
        this.liningPipeline = null;
        this.ivyPipeline = null;
        this.turfPipeline = null;
        this.strawPipeline = null;
        this.builtPipeline = null;
        this.builtMirrorPipeline = null;
        this.twoPipeline = null;
        this.trackPipeline = null;
        this.trackMirrorPipeline = null;
        this.wirePipeline = null;
        this.masonryPipeline = null;
        this.masonryMirrorPipeline = null;
        this.mergedPipeline = null;
        this.mergedMirrorPipeline = null;
    }

    // ---------------------------------------------------------------- the core's queues

    /** Makes the meshes the core asks for, frees the ones it dropped and applies its writes, in order. */
    private drain(commandList: CommandList): void {
        const app = this.app;
        for (const m of this.core.takeMeshes()) {
            while (this.meshVB.length <= m.id) {
                this.meshVB.push(null);
                this.meshIB.push(null);
            }
            if (m.vertices.length > 0) {
                this.meshVB[m.id] = app.createStaticVertexBuffer(commandList, Ref(m.vertices[0]), m.vertices.length * 4, "Structure");
            }
            // (-rtx: a mesh placed alone goes into the reflection rays' scene too)
            const rtx = this.rtxScene;
            if (rtx && m.floats == ST_BUILT_FLOATS && m.vertices.length > 0 && this.core.isPlacedMesh(m.id)) {
                rtx.addMesh(commandList, m.id, m.vertices, m.indices);
            }
            this.meshIB[m.id] = app.createStaticIndexBuffer(commandList, Ref(m.indices[0]), m.indices.length * 4, "StructureIndices");
        }
        for (const id of this.core.takeFreed()) {
            app.releaseResources([this.meshVB[id], this.meshIB[id]]);
            this.meshVB[id] = null;
            this.meshIB[id] = null;
            const rtx = this.rtxScene;
            if (rtx) {
                rtx.removeMesh(id);
            }
        }
        for (const w of this.core.takeWrites()) {
            const target = w.target == SW_INSTANCES ? this.instanceBuffer : w.target == SW_WIRES ? this.wireBuffer : this.signBuffer;
            commandList.writeBufferAt(target, w.offset, Ref(w.data[0]), w.data.length * 4);
        }
    }

    // ---------------------------------------------------------------- streaming

    /** Build a streamed chunk's track, sleepers and lineside plan (index.js's addChunk). */
    addChunk(commandList: CommandList, index: int, shared: Shared<TerrainMesh>, farm: LsFarmSite) {
        this.core.addChunk(index, shared, farm);
        this.drain(commandList);
    }

    /** addChunk's, with the chunk's ground (skBuildGround) already worked out. */
    addChunkGround(commandList: CommandList, index: int, shared: Shared<TerrainMesh>, farm: LsFarmSite, ground: SkGround) {
        this.core.addChunkGround(index, shared, farm, ground);
        this.drain(commandList);
    }

    removeChunk(index: int) {
        this.core.removeChunk(index);
        for (const id of this.core.takeFreed()) {
            this.app.releaseResources([this.meshVB[id], this.meshIB[id]]);
            this.meshVB[id] = null;
            this.meshIB[id] = null;
            const rtx = this.rtxScene;
            if (rtx) {
                rtx.removeMesh(id);
            }
        }
    }

    /** -rtx: the meshes placed alone this frame and their z in render space (StructureCore.rtxPlaced), appended. */
    rtxPlaced(meshes: int[], zs: number[], originZ: number): void {
        this.core.rtxPlaced(meshes, zs, originZ);
    }

    // ---------------------------------------------------------------- per frame

    /**
     * The frame's work: the tunnel state, the stone window and the re-packing of the lineside pools.
     * Camera in true world coordinates; forward: the sign of its view along +z; all: do everything now
     * (the first frame, a cut, a test).
     */
    update(commandList: CommandList, originZ: number, camX: number, camY: number, camZ: number, forwardZ: number,
        interior: boolean, all: boolean) {
        const core = this.core;
        // (the globals first, as before: the core's update computes them before streaming)
        core.update(originZ, camX, camY, camZ, forwardZ, interior, all);
        commandList.writeBuffer(this.globalsBuffer, Ref(core.globals[0]), 48);
        this.drain(commandList);
    }

    /**
     * The engine's firebox glow and headlamp (true world positions, from LOCO_ANCHORS), where its leading
     * vehicle is along the line, and how far the lamps are lit; before update.
     */
    setEngine(cab: number[], head: number[], locoZ: number, lamps: number): void {
        this.core.setEngine(cab, head, locoZ, lamps);
    }

    /**
     * How far a camera (true world position) is inside a bore, 0..1 (shots.js's insideTunnel), finding the
     * nearest bore on the way (index.js's updateTunnelLight).
     */
    tunnelFactor(camX: number, camY: number, camZ: number): number {
        return this.core.tunnelFactor(camX, camY, camZ);
    }

    /**
     * A composed camera take can ask for a stretch of the pole line [z0, z1] to be left out of its frame
     * (an empty list: none). A change re-packs the pools on the spot, where the cut hides it.
     */
    /**
     * StructureCore.elsewhereZ: where the director is about to send the train (NaN: nowhere); and
     * StructureCore.streamDeadline: when the frame's time for building ahead runs out (Date.now()'s).
     */
    setElsewhere(z: number, deadline: number): void {
        this.core.elsewhereZ = z;
        this.core.streamDeadline = deadline;
    }

    setClearPoles(range: number[]): void {
        this.core.setClearPoles(range);
    }

    // ---------------------------------------------------------------- drawing

    /** Replays the core's list: the shadow set too, except into the cascades. mirror: into the water's mirror image. */
    private replay(frame: Frame, framebuffer: FramebufferHandle, mirror: boolean): void {
        const list = this.core.list;
        const pc = this.pushConstants;
        const mirrorPipelines = this.mirrorPipelines;
        for (let d = 0; d < list.length; d++) {
            const kind = list.pipelines[d];
            const pipeline = mirror && kind < mirrorPipelines.length ? mirrorPipelines[kind] : this.pipelineOf(kind);
            if (!pipeline) {
                continue;
            }
            const mesh = list.meshes[d];
            frame.beginDrawToFramebuffer(pipeline, framebuffer);
            frame.drawAddBindingSet(this.drawSet);
            if (kind < SP_BUILT_SHADOW) {
                frame.drawAddBindingSet(this.shadowSet);
            }
            const vb = this.meshVB[mesh];
            if (vb) {
                frame.drawAddVertexBuffer(vb, 0, 0);
            }
            frame.drawSetIndexBuffer(this.meshIB[mesh]);
            for (let k = 0; k < 4; k++) {
                pc[k] = list.push[d * 4 + k];
            }
            frame.drawIndexedInstancedWithPushConstants(list.indexCounts[d], list.instances[d], Ref(pc[0]), 16);
        }
    }

    /** The track, the sleepers, the stones and the lineside items (opaque). mirror: into the water's mirror image. */
    draw(frame: Frame, framebuffer: FramebufferHandle, mirror: boolean, originZ: number) {
        this.core.drawMain(mirror, originZ);
        this.replay(frame, framebuffer, mirror);
    }

    /** What of the structures casts into a sun cascade (depth only): StructureCore.drawShadows. */
    drawShadows(frame: Frame, framebuffer: FramebufferHandle, originZ: number) {
        this.core.drawShadows(originZ);
        this.replay(frame, framebuffer, false);
    }

    /** The pools of lamp light the towns' lamps throw after dark (additive, after the sky). */
    drawGlow(frame: Frame, framebuffer: FramebufferHandle, originZ: number) {
        this.core.drawGlow(originZ);
        this.replay(frame, framebuffer, false);
    }

    /** The telegraph wires, blended after the sky. mirror: into the water's mirror image. */
    drawWires(frame: Frame, framebuffer: FramebufferHandle, originZ: number, mirror: boolean) {
        this.core.drawWires(originZ);
        this.replay(frame, framebuffer, mirror);
    }
}
