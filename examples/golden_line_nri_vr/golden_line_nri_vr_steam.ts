// The Golden Line's steam on NRI: what golden_line_steam.ts draws with Donut, from the same shaders
// (shaders/golden_line_puffs.hlsl to bake, golden_line_steam.hlsl to draw) and the same shared core
// (examples/golden_line/golden_line_steamcore.ts: the plume moved, lit and splatted, its shadow's map, the
// constants). This bakes the puff atlas once (golden_line_puffs.ts's data: two compute passes a variant, then
// the mips, each level the 2 x 2 average of the one above), copies the core's puffs, field and shadow map into
// a queued frame's own buffers and textures, and draws the plume's shadow on the land, then the steam, over the
// finished frame in a pass of its own that reads the scene's depth.
//
// Imported with `import { NriSteam } from "./golden_line_nri_vr_steam";` (from examples/golden_line_nri_vr/).

/// <reference path="../../core/nri/nri_interop.d.ts" />
import {
    Nri, NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc,
    NriPipelineLayout, NriPipelineLayoutDesc, NriQueue, NriTexture, NriTextureLevels,
} from "../../core/nri";
import { DonutBlit } from "../../core/nri_donut_blit";
import { World } from "../golden_line/golden_line_world";
import { steamNoiseBytes, perlinBytes, puffVariants, PF_N, PF_GRID, PF_SIZE, PF_LEVELS, PF_TILE, PF_VARIANTS } from "../golden_line/golden_line_puffs";
import { PLUME_CAPACITY, PLUME_FLOATS, PLUME_GRID } from "../golden_line/golden_line_plume";
import { SteamCore, SteamLight, SM_FIELD_W, SM_FIELD_H, SM_FLOAT4S } from "../golden_line/golden_line_steamcore";

const STEAM_CONSTANTS_STRIDE = 512;
const PUFFS_SIZE = PLUME_CAPACITY * PLUME_FLOATS * 4;

// What a queued frame owns: its constants' view, puffs, field and shadow map (with their upload buffers and the
// versions of them it holds), and its draw set.
@final
class SteamFrame {
    fieldVersion: int = -1;
    coverVersion: int = -1;
    // (stereo: the right eye's Globals and set, its depth; the left eye's are sceneView and set)
    rightSceneView: NriDescriptor | null = null;
    rightSet: NriDescriptorSet | null = null;

    constructor(public constantsView: NriDescriptor, public puffBuffer: NriBuffer, public puffView: NriDescriptor,
        public field: NriTexture, public fieldView: NriDescriptor, public fieldUpload: NriBuffer, public cover: NriTexture,
        public coverView: NriDescriptor, public coverUpload: NriBuffer, public sceneView: NriDescriptor, public set: NriDescriptorSet) {
    }
}

/** The engine's plume, drawn with NRI. */
@final
export class NriSteam extends SteamCore {
    /** Both eyes (before init): each copy of the Globals holds the left eye's then the right's, half the stride each;
     *  draw(…, 1) draws with the right eye's, against setRightDepth's depth. The plume is prepared once, from the
     *  camera between them. */
    stereo = false;
    /** The scene's samples per pixel (before init): the pipelines that draw into it, multisampled. */
    sampleCount: int = 1;

    private noise: NriTexture | null = null;
    private atlasA: NriTexture | null = null;
    private atlasB: NriTexture | null = null;
    private constantBuffer: NriBuffer | null = null;
    private indexBuffer: NriBuffer | null = null;
    private airSampler: NriDescriptor | null = null;
    private clampSampler: NriDescriptor | null = null;
    private pool: NriDescriptorPool | null = null;
    private layout: NriPipelineLayout | null = null;
    private steamPipeline: NriPipeline | null = null;
    private shadowPipeline: NriPipeline | null = null;
    private frames: SteamFrame[] = [];
    private views: NriDescriptor[] = [];
    private fieldRowPitch: int = 0;
    private coverRowPitch: int = 0;
    private fieldVersion: int = 0;
    private coverVersion: int = 0;
    private padded: u8[] = [];

    constructor(world: Shared<World>) {
        super(world);
    }

    // Everything: shaders (shaders/golden_line/<folder>/golden_line_; Donut's blit in shaders/framework/<folder>),
    // the scene's Globals (a queued frame's copy `copy` of `copies`, globalsStride bytes each), the scene's depth
    // (read; setDepth when it is made again), the HDR target's format.
    init(device: NriDevice, queue: NriQueue, shaders: string, globals: NriBuffer, globalsStride: int, copies: int, copy: int,
        queuedFrameNum: int, depthView: NriDescriptor, colorFormat: NriFormat): boolean {
        const folder = shaders.indexOf("/dxil/") >= 0 ? "dxil" : shaders.indexOf("/dxbc/") >= 0 ? "dxbc" : "spirv";
        if (!this.bake(device, queue, shaders, folder)) {
            console.log("Cannot bake the steam's textures");
            return false;
        }
        const noise = this.noise;
        const atlasA = this.atlasA;
        const atlasB = this.atlasB;
        // an eight-sided card: the centre, then the ring (golden_line_steam.hlsl's octagonCorner)
        const indices: int[] = [];
        for (let i = 0; i < 8; i++) {
            indices.push(0);
            indices.push(1 + i);
            indices.push(1 + ((i + 1) % 8));
        }
        this.indexBuffer = device.createUploadedBufferFromInts(queue, Ref(indices[0]), indices.length * 4, NriBufferUsage.IndexBuffer);
        this.constantBuffer = device.createHostBuffer(queuedFrameNum * STEAM_CONSTANTS_STRIDE, NriBufferUsage.ConstantBuffer);
        this.airSampler = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Nearest, NriAddressMode.Repeat, 1);
        this.clampSampler = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.ClampToEdge, 1);
        const constantBuffer = this.constantBuffer;
        const airSampler = this.airSampler;
        const clampSampler = this.clampSampler;
        if (!noise || !atlasA || !atlasB || !this.indexBuffer || !constantBuffer || !airSampler || !clampSampler) {
            return false;
        }
        const alignment = device.getUploadBufferTextureRowAlignment();
        this.fieldRowPitch = Math.floor((SM_FIELD_W * 4 + alignment - 1) / alignment) * alignment;
        this.coverRowPitch = Math.floor((PLUME_GRID * 4 + alignment - 1) / alignment) * alignment;
        for (let i = 0; i < Math.max(this.fieldRowPitch * SM_FIELD_H, this.coverRowPitch * PLUME_GRID); i++) {
            this.padded.push(<u8>0);
        }

        // set 0: Globals and SteamConstants (b0, b1), the puffs (t3), the air's noise, the atlas, the field, the
        // depth and the shadow's map (t4 - t9), the air's and clamped sampling (s1, s2)
        const desc = NriPipelineLayoutDesc.create();
        desc.addRange(0, 0, 2, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 3, 1, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 4, 6, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 1, 2, NriDescriptorType.Sampler, NriStage.AllGraphics, NriRangeFlags.None);
        this.layout = device.createPipelineLayoutFromDesc(desc);
        desc.destroy();
        const layout = this.layout;
        if (!layout) {
            return false;
        }
        // the steam: normal alpha blending over everything, no depth (it softens against the depth itself);
        // its shadow multiplies what is there
        for (let k = 0; k < 2; k++) {
            const name = k == 0 ? "steam" : "shadow";
            const pipelineDesc = NriPipelineDesc.create();
            let loaded = pipelineDesc.addShader(NriShaderStage.Vertex, `${shaders}steam_${name}_vs.bin`, `${name}_vs`) != 0;
            // (multisampled: the depth read per sample, the cards covering the samples they pass)
            loaded = loaded && pipelineDesc.addShaderPermutation(NriShaderStage.Pixel, `${shaders}steam_${name}_ps.bin`, `${name}_ps`,
                this.sampleCount > 1 ? "MSAA=1" : "MSAA=0") != 0;
            pipelineDesc.setColor(colorFormat, NriColorWrite.RGBA);
            pipelineDesc.setSampleCount(this.sampleCount);
            if (k == 0) {
                pipelineDesc.setBlend(NriBlendFactor.SrcAlpha, NriBlendFactor.OneMinusSrcAlpha, NriBlendOp.Add, NriBlendFactor.One,
                    NriBlendFactor.OneMinusSrcAlpha, NriBlendOp.Add);
            } else {
                pipelineDesc.setBlend(NriBlendFactor.Zero, NriBlendFactor.SrcColor, NriBlendOp.Add, NriBlendFactor.Zero, NriBlendFactor.One,
                    NriBlendOp.Add);
            }
            pipelineDesc.setCullMode(NriCullMode.None);
            const pipeline = loaded ? device.createPipelineFromDesc(layout, pipelineDesc) : null;
            pipelineDesc.destroy();
            if (!pipeline) {
                console.log(`Cannot create the steam's ${name} pipeline`);
                return false;
            }
            if (k == 0) {
                this.steamPipeline = pipeline;
            } else {
                this.shadowPipeline = pipeline;
            }
        }

        const q = queuedFrameNum;
        const sets = this.stereo ? 2 * q : q;
        const pool = device.createDescriptorPoolWithBuffers(sets, 2 * sets, 2 * sets, 6 * sets, 0, sets, 0, 0);
        this.pool = pool;
        const noiseView = noise.createVolumeView(NriFormat.RGBA8_UNORM);
        const atlasAView = atlasA.createView(NriFormat.RGBA8_UNORM);
        const atlasBView = atlasB.createView(NriFormat.RGBA8_UNORM);
        if (!pool || !noiseView || !atlasAView || !atlasBView) {
            return false;
        }
        for (let i = 0; i < q; i++) {
            const puffBuffer = device.createHostBufferWithStride(PUFFS_SIZE, NriBufferUsage.StructuredBuffer, 16);
            const fieldUpload = device.createHostBuffer(this.fieldRowPitch * SM_FIELD_H, NriBufferUsage.StructuredBuffer);
            const coverUpload = device.createHostBuffer(this.coverRowPitch * PLUME_GRID, NriBufferUsage.StructuredBuffer);
            const field = NriSteam.texture(device, queue, SM_FIELD_W, SM_FIELD_H, this.fieldBytes);
            const cover = NriSteam.texture(device, queue, PLUME_GRID, PLUME_GRID, this.coverBytes);
            const set = pool.allocateDescriptorSet(layout, 0, 0);
            if (!puffBuffer || !fieldUpload || !coverUpload || !field || !cover || !set) {
                return false;
            }
            const constantsView = constantBuffer.createConstantView(i * STEAM_CONSTANTS_STRIDE, STEAM_CONSTANTS_STRIDE);
            const sceneView = globals.createConstantView((i * copies + copy) * globalsStride, globalsStride);
            const puffView = puffBuffer.createStructuredView(0);
            const fieldView = field.createView(NriFormat.RGBA8_UNORM);
            const coverView = cover.createView(NriFormat.RGBA8_UNORM);
            if (!constantsView || !sceneView || !puffView || !fieldView || !coverView) {
                return false;
            }
            set.updateDescriptor(0, 0, sceneView);
            set.updateDescriptor(0, 1, constantsView);
            set.updateDescriptor(1, 0, puffView);
            set.updateDescriptor(2, 0, noiseView);
            set.updateDescriptor(2, 1, atlasAView);
            set.updateDescriptor(2, 2, atlasBView);
            set.updateDescriptor(2, 3, fieldView);
            set.updateDescriptor(2, 4, depthView);
            set.updateDescriptor(2, 5, coverView);
            set.updateDescriptor(3, 0, airSampler);
            set.updateDescriptor(3, 1, clampSampler);
            const frame = new SteamFrame(constantsView, puffBuffer, puffView, field, fieldView, fieldUpload, cover, coverView, coverUpload,
                sceneView, set);
            if (this.stereo) {
                const rightSet = pool.allocateDescriptorSet(layout, 0, 0);
                const rightSceneView = globals.createConstantView((i * copies + copy) * globalsStride + globalsStride / 2, globalsStride / 2);
                if (!rightSet || !rightSceneView) {
                    return false;
                }
                rightSet.updateDescriptor(0, 0, rightSceneView);
                rightSet.updateDescriptor(0, 1, constantsView);
                rightSet.updateDescriptor(1, 0, puffView);
                rightSet.updateDescriptor(2, 0, noiseView);
                rightSet.updateDescriptor(2, 1, atlasAView);
                rightSet.updateDescriptor(2, 2, atlasBView);
                rightSet.updateDescriptor(2, 3, fieldView);
                rightSet.updateDescriptor(2, 4, depthView);
                rightSet.updateDescriptor(2, 5, coverView);
                rightSet.updateDescriptor(3, 0, airSampler);
                rightSet.updateDescriptor(3, 1, clampSampler);
                frame.rightSet = rightSet;
                frame.rightSceneView = rightSceneView;
            }
            this.frames.push(frame);
        }
        this.views.push(noiseView, atlasAView, atlasBView);
        return true;
    }

    /** The scene's depth made again (a new size): every frame's set reads the new view. */
    setDepth(depthView: NriDescriptor) {
        for (const frame of this.frames) {
            frame.set.updateDescriptor(2, 4, depthView);
        }
    }

    /** Stereo: the right eye's depth (every frame's right set reads it). */
    setRightDepth(depthView: NriDescriptor) {
        for (const frame of this.frames) {
            const rightSet = frame.rightSet;
            if (rightSet) {
                rightSet.updateDescriptor(2, 4, depthView);
            }
        }
    }

    // A width x height RGBA8 texture with `bytes` in it, read by shaders.
    private static texture(device: NriDevice, queue: NriQueue, width: int, height: int, bytes: u8[]): NriTexture | null {
        const levels = NriTextureLevels.create(width, height, 1, NriFormat.RGBA8_UNORM);
        levels.setTextureLevel(0, <Opaque>Ref(bytes[0]), width * 4);
        const texture = device.createTextureFromLevels(queue, levels);
        levels.destroy();
        return texture;
    }

    // ---------------------------------------------------------------- the bake (golden_line_steam.ts's SteamTextures)

    // The air's noise volume, and the puff atlas (seed 51, as the original's bakePuffAtlas): for each variant the
    // density pass fills the volume and the march renders the variant's tile of both atlas textures; then the
    // mips, as WebGPU makes them (each level the 2 x 2 average of the one above: Donut's blit, linear, of a level
    // exactly twice the size).
    private bake(device: NriDevice, queue: NriQueue, shaders: string, folder: string): boolean {
        const noiseBytes = steamNoiseBytes();
        this.noise = device.createVolumeTexture(queue, PF_N, PF_N, PF_N, NriFormat.RGBA8_UNORM, <Opaque>Ref(noiseBytes[0]), PF_N * 4,
            PF_N * PF_N * 4, 0, NriTextureState.ShaderResource);
        const perlinData = perlinBytes();
        const perlin = device.createVolumeTexture(queue, PF_N, PF_N, PF_N, NriFormat.RGBA8_UNORM, <Opaque>Ref(perlinData[0]), PF_N * 4,
            PF_N * PF_N * 4, 0, NriTextureState.ComputeShaderResource);
        const zeros: u8[] = [];
        for (let i = 0; i < PF_GRID * PF_GRID * PF_GRID * 4; i++) {
            zeros.push(<u8>0);
        }
        const volume = device.createVolumeTexture(queue, PF_GRID, PF_GRID, PF_GRID, NriFormat.RGBA8_UNORM, <Opaque>Ref(zeros[0]), PF_GRID * 4,
            PF_GRID * PF_GRID * 4, 1, NriTextureState.Storage);
        this.atlasA = device.createMipmappedStorageTexture(queue, PF_SIZE, PF_SIZE, PF_LEVELS, NriFormat.RGBA8_UNORM);
        this.atlasB = device.createMipmappedStorageTexture(queue, PF_SIZE, PF_SIZE, PF_LEVELS, NriFormat.RGBA8_UNORM);
        const atlasA = this.atlasA;
        const atlasB = this.atlasB;
        const variants = puffVariants();
        const variantBuffer = device.createUploadedStructuredBuffer(queue, Ref(variants[0]), variants.length * 4, 16);
        const linearWrap = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.Repeat, 1);
        const linearClamp = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.ClampToEdge, 1);
        if (!this.noise || !perlin || !volume || !atlasA || !atlasB || !variantBuffer || !linearWrap || !linearClamp) {
            return false;
        }

        // the variant (b0), the gradient noise and the density volume (t0, t1), the variants (t2), what the
        // pass writes (u0, u1), wrapped and clamped sampling (s0, s1)
        const layoutDesc = NriPipelineLayoutDesc.create();
        layoutDesc.addRootConstants(0, 16, NriStage.Compute);
        layoutDesc.addRange(0, 0, 2, NriDescriptorType.Texture, NriStage.Compute, NriRangeFlags.None);
        layoutDesc.addRange(0, 2, 1, NriDescriptorType.StructuredBuffer, NriStage.Compute, NriRangeFlags.None);
        layoutDesc.addRange(0, 0, 2, NriDescriptorType.StorageTexture, NriStage.Compute, NriRangeFlags.None);
        layoutDesc.addRange(0, 0, 2, NriDescriptorType.Sampler, NriStage.Compute, NriRangeFlags.None);
        const layout = device.createPipelineLayoutFromDesc(layoutDesc);
        layoutDesc.destroy();
        if (!layout) {
            return false;
        }
        const density = device.createComputePipeline(layout, `${shaders}puffs_puff_density_cs.bin`, "puff_density_cs");
        const march = device.createComputePipeline(layout, `${shaders}puffs_puff_march_cs.bin`, "puff_march_cs");
        const pool = device.createDescriptorPoolWithBuffers(2, 4, 0, 4, 4, 2, 0, 0);
        const perlinView = perlin.createVolumeView(NriFormat.RGBA8_UNORM);
        const volumeView = volume.createVolumeView(NriFormat.RGBA8_UNORM);
        const volumeStorage = volume.createStorageVolumeView(NriFormat.RGBA8_UNORM);
        const atlasAStorage = atlasA.createStorageView(NriFormat.RGBA8_UNORM);
        const atlasBStorage = atlasB.createStorageView(NriFormat.RGBA8_UNORM);
        const variantView = variantBuffer.createStructuredView(0);
        if (!density || !march || !pool) {
            return false;
        }
        const densitySet = pool.allocateDescriptorSet(layout, 0, 0);
        const marchSet = pool.allocateDescriptorSet(layout, 0, 0);
        if (!densitySet || !marchSet) {
            return false;
        }
        densitySet.updateDescriptor(0, 0, perlinView);
        densitySet.updateDescriptor(0, 1, perlinView);
        densitySet.updateDescriptor(1, 0, variantView);
        densitySet.updateDescriptor(2, 0, volumeStorage);
        densitySet.updateDescriptor(2, 1, atlasAStorage);
        densitySet.updateDescriptor(3, 0, linearWrap);
        densitySet.updateDescriptor(3, 1, linearClamp);
        marchSet.updateDescriptor(0, 0, perlinView);
        marchSet.updateDescriptor(0, 1, volumeView);
        marchSet.updateDescriptor(1, 0, variantView);
        marchSet.updateDescriptor(2, 0, atlasAStorage);
        marchSet.updateDescriptor(2, 1, atlasBStorage);
        marchSet.updateDescriptor(3, 0, linearWrap);
        marchSet.updateDescriptor(3, 1, linearClamp);

        const allocator = queue.createCommandAllocator();
        const commandBuffer = allocator.createCommandBuffer();
        const push: f32[] = [0.0, 0.0, 0.0, 0.0];
        commandBuffer.begin();
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setComputePipelineLayout(layout);
        for (let v = 0; v < PF_VARIANTS; v++) {
            Nri.storeInt32(Ref(push[0]), v);
            if (v > 0) {
                commandBuffer.textureBarrier(volume, NriTextureState.ComputeShaderResource, NriTextureState.Storage);
            }
            commandBuffer.setPipeline(density);
            commandBuffer.setComputeDescriptorSet(0, densitySet);
            commandBuffer.setComputeRootConstants(0, Ref(push[0]), 16);
            commandBuffer.dispatch(PF_GRID >> 2, PF_GRID >> 2, PF_GRID >> 2);
            commandBuffer.textureBarrier(volume, NriTextureState.Storage, NriTextureState.ComputeShaderResource);
            commandBuffer.setPipeline(march);
            commandBuffer.setComputeDescriptorSet(0, marchSet);
            commandBuffer.setComputeRootConstants(0, Ref(push[0]), 16);
            commandBuffer.dispatch(PF_TILE >> 3, PF_TILE >> 3, 1);
            commandBuffer.textureBarrier(atlasA, NriTextureState.Storage, NriTextureState.Storage);
            commandBuffer.textureBarrier(atlasB, NriTextureState.Storage, NriTextureState.Storage);
        }
        commandBuffer.textureBarrier(atlasA, NriTextureState.Storage, NriTextureState.ShaderResource);
        commandBuffer.textureBarrier(atlasB, NriTextureState.Storage, NriTextureState.ShaderResource);
        commandBuffer.end();
        queue.submitCommandBuffer(commandBuffer);
        device.waitIdle();
        commandBuffer.destroy();
        allocator.destroy();

        const mipped = this.blitMips(device, queue, folder);
        for (const view of [perlinView, volumeView, volumeStorage, atlasAStorage, atlasBStorage, variantView]) {
            view.destroy();
        }
        pool.destroy();
        density.destroy();
        march.destroy();
        layout.destroy();
        linearWrap.destroy();
        linearClamp.destroy();
        variantBuffer.destroy();
        volume.destroy();
        perlin.destroy();
        return mipped;
    }

    // Both atlas textures' mips, each from the level above (in ShaderResource, left there).
    private blitMips(device: NriDevice, queue: NriQueue, folder: string): boolean {
        const atlasA = this.atlasA;
        const atlasB = this.atlasB;
        if (!atlasA || !atlasB) {
            return false;
        }
        const blit = new DonutBlit();
        if (!blit.init(device, folder, NriFormat.RGBA8_UNORM)) {
            return false;
        }
        const blits = 2 * (PF_LEVELS - 1);
        const pool = device.createDescriptorPoolWithBuffers(blits, blits, 0, blits, 0, 0, 0, 0);
        if (!pool) {
            blit.destroy();
            return false;
        }
        const allocator = queue.createCommandAllocator();
        const commandBuffer = allocator.createCommandBuffer();
        const views: NriDescriptor[] = [];
        commandBuffer.begin();
        commandBuffer.setDescriptorPool(pool);
        let ok = true;
        for (let t = 0; t < 2 && ok; t++) {
            const texture = t == 0 ? atlasA : atlasB;
            for (let mip = 1; mip < PF_LEVELS; mip++) {
                const source = texture.createMipView(NriFormat.RGBA8_UNORM, mip - 1);
                const target = texture.createColorAttachmentMipView(NriFormat.RGBA8_UNORM, mip);
                const set = blit.createSet(pool, source);
                if (set) {
                    commandBuffer.textureMipBarrier(texture, mip, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
                    commandBuffer.beginRendering(target);
                    blit.record(commandBuffer, set, Math.max(PF_SIZE >> mip, 1), Math.max(PF_SIZE >> mip, 1));
                    commandBuffer.endRendering();
                    commandBuffer.textureMipBarrier(texture, mip, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
                }
                // (destroyed once the blits are done)
                views.push(source, target);
                if (!set) {
                    ok = false;
                    break;
                }
            }
        }
        commandBuffer.end();
        queue.submitCommandBuffer(commandBuffer);
        device.waitIdle();
        commandBuffer.destroy();
        allocator.destroy();
        for (const view of views) {
            view.destroy();
        }
        pool.destroy();
        blit.destroy();
        return ok;
    }

    // ---------------------------------------------------------------- per frame

    /**
     * Moves the plume on by the frame's dt and gets everything it draws ready (SteamCore.prepare), into queued
     * frame frameSlot's buffers; the field and the shadow's map copied into its textures (outside a rendering
     * pass). `frame` (and tanX, tanY, ahead) must be set first.
     */
    update(commandBuffer: NriCommandBuffer, frameSlot: int, light: SteamLight, width: int, height: int) {
        this.prepare(light, width, height);
        const frame = this.frames[frameSlot];
        const constantBuffer = this.constantBuffer;
        if (!constantBuffer) {
            return;
        }
        constantBuffer.write(frameSlot * STEAM_CONSTANTS_STRIDE, Ref(this.constants[0]), SM_FLOAT4S * 16);
        if (this.drawnCount > 0) {
            frame.puffBuffer.write(0, Ref(this.puffData[0]), this.drawnCount * PLUME_FLOATS * 4);
        }
        if (this.fieldDirty) {
            this.fieldVersion++;
            this.fieldDirty = false;
        }
        if (this.shadowOn) {
            this.coverVersion++;
        }
        if (frame.fieldVersion != this.fieldVersion) {
            this.upload(commandBuffer, frame.field, frame.fieldUpload, SM_FIELD_W, SM_FIELD_H, this.fieldRowPitch, true);
            frame.fieldVersion = this.fieldVersion;
        }
        if (this.shadowOn && frame.coverVersion != this.coverVersion) {
            this.upload(commandBuffer, frame.cover, frame.coverUpload, PLUME_GRID, PLUME_GRID, this.coverRowPitch, false);
            frame.coverVersion = this.coverVersion;
        }
    }

    // The field's (or the shadow map's) bytes into a frame's texture, through its upload buffer (rows padded to
    // the upload pitch).
    private upload(commandBuffer: NriCommandBuffer, texture: NriTexture, buffer: NriBuffer, width: int, height: int, rowPitch: int,
        field: boolean) {
        const padded = this.padded;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width * 4; x++) {
                padded[y * rowPitch + x] = field ? this.fieldBytes[y * width * 4 + x] : this.coverBytes[y * width * 4 + x];
            }
        }
        buffer.writeBytes(0, <Opaque>Ref(padded[0]), rowPitch * height);
        commandBuffer.textureBarrier(texture, NriTextureState.ShaderResource, NriTextureState.CopyDestination);
        commandBuffer.uploadBufferToTexture(texture, width, height, buffer, 0, rowPitch);
        commandBuffer.textureBarrier(texture, NriTextureState.CopyDestination, NriTextureState.ShaderResource);
    }

    /** Whether there is anything to draw this frame. */
    get visible(): boolean {
        return this.shadowOn || this.drawnCount > 0;
    }

    /** The shadow, then the steam, over the finished frame (in a rendering pass of the HDR target alone); eye 1: the
     *  right eye's (stereo). */
    draw(commandBuffer: NriCommandBuffer, frameSlot: int, eye: int) {
        const pool = this.pool;
        const layout = this.layout;
        const steam = this.steamPipeline;
        const shadow = this.shadowPipeline;
        const indexBuffer = this.indexBuffer;
        if (!pool || !layout || !steam || !shadow || !indexBuffer || !this.visible) {
            return;
        }
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setPipelineLayout(layout);
        const frame = this.frames[frameSlot];
        const rightSet = frame.rightSet;
        commandBuffer.setDescriptorSet(0, eye == 1 && rightSet ? rightSet : frame.set);
        if (this.shadowOn) {
            commandBuffer.setPipeline(shadow);
            commandBuffer.draw(36, 1, 0, 0);
        }
        if (this.drawnCount > 0) {
            commandBuffer.setPipeline(steam);
            commandBuffer.setIndexBuffer(indexBuffer, 0, NriIndexType.UInt32);
            commandBuffer.drawIndexed(24, this.drawnCount, 0, 0, 0);
        }
    }

    destroy() {
        for (const frame of this.frames) {
            frame.constantsView.destroy();
            frame.sceneView.destroy();
            const rightSceneView = frame.rightSceneView;
            if (rightSceneView) {
                rightSceneView.destroy();
            }
            frame.puffView.destroy();
            frame.puffBuffer.destroy();
            frame.fieldView.destroy();
            frame.field.destroy();
            frame.fieldUpload.destroy();
            frame.coverView.destroy();
            frame.cover.destroy();
            frame.coverUpload.destroy();
        }
        for (const view of this.views) {
            view.destroy();
        }
        for (const pipeline of [this.steamPipeline, this.shadowPipeline]) {
            if (pipeline) {
                pipeline.destroy();
            }
        }
        const layout = this.layout;
        if (layout) {
            layout.destroy();
        }
        const pool = this.pool;
        if (pool) {
            pool.destroy();
        }
        for (const buffer of [this.constantBuffer, this.indexBuffer]) {
            if (buffer) {
                buffer.destroy();
            }
        }
        for (const texture of [this.noise, this.atlasA, this.atlasB]) {
            if (texture) {
                texture.destroy();
            }
        }
        for (const sampler of [this.airSampler, this.clampSampler]) {
            if (sampler) {
                sampler.destroy();
            }
        }
    }
}
