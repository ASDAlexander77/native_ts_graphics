// The Golden Line's steam on screen with Donut: what golden_line_steamcore.ts (a port of golden-line's
// src/effects/index.js, field.js, lighting.js, smoke-material.js and ground-shadow.js; github.com/StarKnightt/
// golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)) moves, lights and splats, drawn
// (shaders/golden_line_steam.hlsl): one instanced draw of eight-sided cards, back to front, over everything
// else (never in the water's mirror), and before them the plume's soft shadow on the land, a box multiplying
// the finished colour.
//
// Imported with `import { Steam, SteamLight } from "./golden_line_steam";` (from examples/golden_line/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc } from "../../core/donut";
import { World } from "./golden_line_world";
import {
    steamNoiseBytes, perlinBytes, puffVariants, PF_N, PF_GRID, PF_SIZE, PF_LEVELS, PF_TILE, PF_VARIANTS,
} from "./golden_line_puffs";
import { PLUME_CAPACITY, PLUME_FLOATS, PLUME_GRID } from "./golden_line_plume";
import { SteamCore, SteamLight, SM_FIELD_W, SM_FIELD_H, SM_FLOAT4S } from "./golden_line_steamcore";

export { SteamLight } from "./golden_line_steamcore";

// ---------------------------------------------------------------- the textures

/** The steam's textures (golden_line_puffs.ts's data, baked with shaders/golden_line_puffs.hlsl): the air's noise volume and the baked puff atlas (two textures, mipped). */
@final
class SteamTextures {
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

/** The engine's plume, drawn. */
@final
export class Steam extends SteamCore {
    private app: App;
    readonly textures = new SteamTextures();
    private puffBuffer: BufferHandle | null = null;
    private constantBuffer: BufferHandle | null = null;
    private indexBuffer: BufferHandle | null = null;
    private fieldTexture: TextureHandle | null = null;
    private coverTexture: TextureHandle | null = null;
    private airSampler: SamplerHandle | null = null;
    private clampSampler: SamplerHandle | null = null;
    private layout: BindingLayoutHandle | null = null;
    private set: BindingSet = new BindingSet(null);
    private steamVS: ShaderHandle | null = null;
    private steamPS: ShaderHandle | null = null;
    private shadowVS: ShaderHandle | null = null;
    private shadowPS: ShaderHandle | null = null;
    private framebuffer: FramebufferHandle | null = null;
    private steamPipeline: GraphicsPipelineHandle | null = null;
    private shadowPipeline: GraphicsPipelineHandle | null = null;
    /** The scene is multisampled (before init): the depth is read per sample, the cards cover only the samples
     * they pass (three's depth test in its 4x pass). */
    multisampled = false;

    constructor(app: App, world: Shared<World>) {
        super(world);
        this.app = app;
    }

    /** Bakes the textures and makes the buffers, the shaders and the binding layout. */
    init(commandList: CommandList, sceneGlobals: BufferHandle, shaderFile: string) {
        const app = this.app;
        this.textures.create(app, commandList, "golden_line_puffs.hlsl");
        this.puffBuffer = app.createStructuredBuffer(16, PLUME_CAPACITY * 5, "SteamPuffs");
        this.constantBuffer = app.createVolatileConstantBuffer(SM_FLOAT4S * 16, "SteamConstants");
        // an eight-sided card: the centre, then the ring (golden_line_steam.hlsl's octagonCorner)
        const indices: int[] = [];
        for (let i = 0; i < 8; i++) {
            indices.push(0);
            indices.push(1 + i);
            indices.push(1 + ((i + 1) % 8));
        }
        this.indexBuffer = app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, "SteamCard");
        this.fieldTexture = app.createTextureWithLevels(SM_FIELD_W, SM_FIELD_H, 1, Format.RGBA8_UNORM, "SteamField");
        commandList.writeTextureLevel(this.fieldTexture, 0, Ref(this.fieldBytes[0]), SM_FIELD_W * 4);
        this.coverTexture = app.createTextureWithLevels(PLUME_GRID, PLUME_GRID, 1, Format.RGBA8_UNORM, "SteamShadow");
        commandList.writeTextureLevel(this.coverTexture, 0, Ref(this.coverBytes[0]), PLUME_GRID * 4);
        this.airSampler = app.createSamplerWithDesc(1, 1, 0, SamplerAddressMode.Wrap, 0.0, 0.0, 0.0, 1.0);
        this.clampSampler = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Clamp, 0.0, 0.0, 1000.0, 1.0);
        this.steamVS = app.createShader(shaderFile, "steam_vs", ShaderType.Vertex);
        const msaa = this.multisampled ? "1" : "0";
        this.steamPS = app.createShaderWithDefine(shaderFile, "steam_ps", ShaderType.Pixel, "MSAA", msaa);
        this.shadowVS = app.createShader(shaderFile, "shadow_vs", ShaderType.Vertex);
        this.shadowPS = app.createShaderWithDefine(shaderFile, "shadow_ps", ShaderType.Pixel, "MSAA", msaa);
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutVolatileConstantBuffer(0);
        layoutDesc.layoutVolatileConstantBuffer(1);
        layoutDesc.layoutStructuredBufferSRV(3);
        for (let t = 4; t <= 9; t++) {
            layoutDesc.layoutTextureSRV(t);
        }
        layoutDesc.layoutSampler(1);
        layoutDesc.layoutSampler(2);
        this.layout = app.createBindingLayout(layoutDesc, ShaderType.All);
        this.sceneGlobals = sceneGlobals;
    }

    private sceneGlobals: BufferHandle | null = null;

    /** The pipelines and the binding set for this size of frame: colour only, the depth is read (both of the scene's
     * samples, if multisampled). */
    createPipelines(hdr: TextureHandle, depth: TextureHandle) {
        const app = this.app;
        const framebuffer = app.createFramebuffer(hdr, null);
        this.framebuffer = framebuffer;
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, this.sceneGlobals);
        setDesc.bindEntireConstantBuffer(1, this.constantBuffer);
        setDesc.bindStructuredBufferSRV(3, this.puffBuffer);
        setDesc.bindTextureSRV(4, this.textures.noise);
        setDesc.bindTextureSRV(5, this.textures.atlasA);
        setDesc.bindTextureSRV(6, this.textures.atlasB);
        setDesc.bindTextureSRV(7, this.fieldTexture);
        setDesc.bindTextureSRV(8, depth);
        setDesc.bindTextureSRV(9, this.coverTexture);
        setDesc.bindSampler(1, this.airSampler);
        setDesc.bindSampler(2, this.clampSampler);
        this.set = app.createBindingSetForLayout(setDesc, this.layout);
        // the steam: normal alpha blending over everything, no depth (it softens against the depth itself)
        const steam = GraphicsPipelineDesc.create(this.steamVS, this.steamPS);
        steam.addBindingLayout(this.layout);
        steam.setDepthState(0, 0, ComparisonFunc.Always);
        steam.setRasterState(CullMode.None, FillMode.Solid, 0);
        steam.setBlendState(true, BlendFactor.SrcAlpha, BlendFactor.InvSrcAlpha, BlendOp.Add, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add);
        this.steamPipeline = app.createGraphicsPipelineFromDesc(steam, framebuffer);
        // its shadow multiplies what is there
        const shadow = GraphicsPipelineDesc.create(this.shadowVS, this.shadowPS);
        shadow.addBindingLayout(this.layout);
        shadow.setDepthState(0, 0, ComparisonFunc.Always);
        shadow.setRasterState(CullMode.None, FillMode.Solid, 0);
        shadow.setBlendState(true, BlendFactor.Zero, BlendFactor.SrcColor, BlendOp.Add, BlendFactor.Zero, BlendFactor.One, BlendOp.Add);
        this.shadowPipeline = app.createGraphicsPipelineFromDesc(shadow, framebuffer);
    }

    releasePipelines() {
        this.app.releaseResources([this.steamPipeline, this.shadowPipeline, this.framebuffer, this.set.handle]);
        this.steamPipeline = null;
        this.shadowPipeline = null;
        this.framebuffer = null;
        this.set = new BindingSet(null);
    }

    /**
     * Moves the plume on by the frame's dt and gets everything it draws ready (SteamCore.prepare), copied in.
     * `frame` (and tanX, tanY, ahead) must be set first.
     */
    update(commandList: CommandList, light: SteamLight, width: int, height: int) {
        this.prepare(light, width, height);
        const drawn = this.drawnCount;
        if (drawn > 0) {
            commandList.writeBuffer(this.puffBuffer, Ref(this.puffData[0]), drawn * PLUME_FLOATS * 4);
        }
        if (this.fieldDirty) {
            commandList.writeTextureLevel(this.fieldTexture, 0, Ref(this.fieldBytes[0]), SM_FIELD_W * 4);
            this.fieldDirty = false;
        }
        if (this.shadowOn) {
            commandList.writeTextureLevel(this.coverTexture, 0, Ref(this.coverBytes[0]), PLUME_GRID * 4);
        }
    }

    /** The shadow, then the steam, over the finished frame (after the water: three draws them last). */
    draw(commandList: CommandList, frame: Frame) {
        const steam = this.steamPipeline;
        const shadow = this.shadowPipeline;
        const framebuffer = this.framebuffer;
        const set = this.set;
        if (!steam || !shadow || !framebuffer || set.isNull()) {
            return;
        }
        if (!this.shadowOn && this.drawnCount == 0) {
            return;
        }
        commandList.writeBuffer(this.constantBuffer, Ref(this.constants[0]), SM_FLOAT4S * 16);
        if (this.shadowOn) {
            frame.beginDrawToFramebuffer(shadow, framebuffer);
            frame.drawAddBindingSet(set);
            frame.drawVertices(36);
        }
        if (this.drawnCount > 0) {
            frame.beginDrawToFramebuffer(steam, framebuffer);
            frame.drawAddBindingSet(set);
            frame.drawSetIndexBuffer(this.indexBuffer);
            frame.drawIndexedInstanced(24, this.drawnCount);
        }
    }
}
