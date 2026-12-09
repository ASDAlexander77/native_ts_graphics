// The Golden Line's trees on the GPU with Donut: a port of golden-line's src/vegetation/trees.js, impostor.js,
// palette.js and ground.js (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026
// Prasenjit (StarKnightt)). What needs no graphics API (the prototypes, the planting, the culling's
// inputs, the impostor capture's filtering) is examples/golden_line/golden_line_treecore.ts, shared
// with the NRI example; the trees themselves come from examples/golden_line/golden_line_trees.ts, their
// meshes from examples/golden_line/golden_line_treegen.ts and their textures from
// examples/golden_line/golden_line_textures.ts; the shaders are shaders/golden_line_trees.hlsl.
//
// Imported with `import { TreeRenderer } from "./golden_line_vegetation";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc, InputLayoutDesc } from "../../core/donut";
import { World, TerrainMesh } from "./golden_line_world";
import { LsFarmSite } from "./golden_line_lineside";
import { TreeChunk } from "./golden_line_trees";
import { PROTO_COUNT } from "./golden_line_treegen";
import { litMirrorShader, litPixelShader } from "./golden_line_rtxshader";
import { MipLevel, barkChain, foliageChain } from "./golden_line_textures";
import {
    TreeCore, VEG_SLOTS, VEG_SLOT_CAP, VEG_BUCKETS, VEG_DRAWS, VEG_D_SHADOW, VEG_VERTEX_FLOATS, VEG_GLOBAL_FLOATS, VEG_VIEWS,
    VEG_CAPTURE_W, VEG_CAPTURE_H, MODE_BARK, MODE_NEAR, MODE_MID,
} from "./golden_line_treecore";
import { RTX_TREE_BAND_CAP, RTX_TREE_CAP, RtxTrees } from "./golden_line_rtxtrees";

@final
export class TreeRenderer {
    // the sun's shadow cascades (golden_line_shadows.ts), read in register space 1 by every pipeline here
    private shadowLayout: BindingLayoutHandle | null = null;
    private shadowSet: BindingSet = new BindingSet(null);

    /** The shadow cascades' binding layout and set; before createPipelines. */
    setShadows(layout: BindingLayoutHandle, set: BindingSetHandle): void {
        this.shadowLayout = layout;
        this.shadowSet = new BindingSet(set);
    }

    /** The scene is multisampled (before createPipelines): the leaves and the photographs by alpha to coverage. */
    multisampled = false;
    /** -rtx (before init): the lit pixel shaders that cast the sun's shadow rays (golden_line_rtxshader.ts). */
    rtx = false;
    /** -rtx: the trees in the ray-tracing scene (made by init), and the instances they may take (before init). */
    rtxTrees: RtxTrees | null = null;
    rtxTreeCap: int = RTX_TREE_CAP;
    rtxTreeBand: int = RTX_TREE_BAND_CAP;
    /** -rtx (before init): the leaves cut out by opacity micromaps (RtxTrees.micromaps). */
    rtxMicromaps = true;
    /** The caster batches drawn into the cascades since the last cull (-test: none while the rays cast the shadows). */
    casterBatches: int = 0;

    private app: App;
    private core: TreeCore;

    private treeVS: ShaderHandle;
    private leafPS: ShaderHandle;
    private barkPS: ShaderHandle;
    private impostorVS: ShaderHandle;
    private impostorPS: ShaderHandle;
    // -rtx: the mirror's (litMirrorShader)
    private leafMirrorPS: ShaderHandle;
    private barkMirrorPS: ShaderHandle;
    private impostorMirrorPS: ShaderHandle;
    private shadowVS: ShaderHandle | null = null;
    private casterLayout: InputLayoutHandle | null = null;
    private outlineLayout: InputLayoutHandle | null = null;
    private farShadowVS: ShaderHandle | null = null;
    private inputLayout: InputLayoutHandle;
    private impostorLayout: InputLayoutHandle;
    private drawLayout: BindingLayoutHandle;
    private drawSet: BindingSet;
    private cullSet: BindingSet;
    private cullPipeline: ComputePipelineHandle;
    private finalizePipeline: ComputePipelineHandle;

    private vertexBuffer: BufferHandle;
    private indexBuffer: BufferHandle;
    private treeBuffer: BufferHandle;
    private slotBuffer: BufferHandle;
    private protoBuffer: BufferHandle;
    private visibleBuffer: BufferHandle;
    private counterBuffer: BufferHandle;
    private argsBuffer: BufferHandle;
    private globalsBuffer: BufferHandle;
    private foliage: TextureHandle;
    private bark: TextureHandle;
    private impostorAlbedo: TextureHandle;
    private impostorNormal: TextureHandle;

    private barkPipeline: GraphicsPipelineHandle | null = null;
    private leafPipeline: GraphicsPipelineHandle | null = null;
    private impostorPipeline: GraphicsPipelineHandle | null = null;
    private leafMirrorPipeline: GraphicsPipelineHandle | null = null;
    private impostorMirrorPipeline: GraphicsPipelineHandle | null = null;
    private shadowPipeline: GraphicsPipelineHandle | null = null;
    private farShadowPipeline: GraphicsPipelineHandle | null = null;

    // The trees the culling sees (for the example's tests).
    get treeCount(): int {
        return this.core.treeCount;
    }

    constructor(app: App, world: Shared<World>) {
        this.app = app;
        this.core = new TreeCore(world);
    }

    // The prototypes, textures and impostors, and everything the culling and drawing use. sceneGlobals
    // is golden_line.hlsl's Globals (b0); noise, slopes and sky harmonics its t0 .. t2.
    init(sceneGlobals: BufferHandle, noise: TextureHandle, slopes: TextureHandle, sh: BufferHandle): boolean {
        const app = this.app;
        const file = "golden_line_trees.hlsl";
        this.treeVS = app.createShader(file, "tree_vs", ShaderType.Vertex);
        this.leafPS = litPixelShader(app, file, "leaf_ps", this.rtx);
        this.barkPS = litPixelShader(app, file, "bark_ps", this.rtx);
        this.impostorVS = app.createShader(file, "impostor_vs", ShaderType.Vertex);
        this.shadowVS = app.createShader(file, "tree_shadow_vs", ShaderType.Vertex);
        this.farShadowVS = app.createShader(file, "tree_far_shadow_vs", ShaderType.Vertex);
        this.impostorPS = litPixelShader(app, file, "impostor_ps", this.rtx);
        // (-rtx: the mirror's own, without the guides)
        if (this.rtx) {
            this.leafMirrorPS = litMirrorShader(app, file, "leaf_ps");
            this.barkMirrorPS = litMirrorShader(app, file, "bark_ps");
            this.impostorMirrorPS = litMirrorShader(app, file, "impostor_ps");
        }
        const cullCS = app.createShaderWithDefine(file, "cull_cs", ShaderType.Compute, "TREES_CULL", "1");
        const finalizeCS = app.createShaderWithDefine(file, "finalize_cs", ShaderType.Compute, "TREES_CULL", "1");
        const captureLeafVS = app.createShader(file, "capture_leaf_vs", ShaderType.Vertex);
        const captureWoodVS = app.createShader(file, "capture_wood_vs", ShaderType.Vertex);
        const captureLeafPS = app.createShader(file, "capture_leaf_ps", ShaderType.Pixel);
        const captureWoodPS = app.createShader(file, "capture_wood_ps", ShaderType.Pixel);
        if (!this.treeVS || !this.leafPS || !this.barkPS || !this.impostorVS || !this.impostorPS || !cullCS || !finalizeCS
            || !captureLeafVS || !captureWoodVS || !captureLeafPS || !captureWoodPS || !this.shadowVS || !this.farShadowVS) {
            return false;
        }

        const stride = VEG_VERTEX_FLOATS * 4;
        const layoutDesc = InputLayoutDesc.create();
        layoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
        layoutDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, stride);
        layoutDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, stride);
        layoutDesc.addVertexAttribute("DATA", Format.RGBA32_FLOAT, 32, 0, stride);
        layoutDesc.addVertexAttribute("COLOR", Format.RGB32_FLOAT, 48, 0, stride);
        this.inputLayout = app.createInputLayout(layoutDesc, this.treeVS);
        const impostorLayoutDesc = InputLayoutDesc.create();
        impostorLayoutDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 24, 0, stride);
        this.impostorLayout = app.createInputLayout(impostorLayoutDesc, this.impostorVS);
        // the casters read their positions and wind data; the far silhouettes only their positions
        const casterLayoutDesc = InputLayoutDesc.create();
        casterLayoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
        casterLayoutDesc.addVertexAttribute("DATA", Format.RGBA32_FLOAT, 32, 0, stride);
        this.casterLayout = app.createInputLayout(casterLayoutDesc, this.shadowVS);
        const outlineLayoutDesc = InputLayoutDesc.create();
        outlineLayoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
        this.outlineLayout = app.createInputLayout(outlineLayoutDesc, this.farShadowVS);

        const meshes = this.core.buildMeshes();
        const vertices = meshes.vertices;
        const indices = meshes.indices;
        const protoInfo = meshes.protoInfo;
        const args = meshes.args;
        const parts = meshes.parts;

        const foliageLevels = foliageChain();
        const barkLevels = barkChain();

        const commandList = app.createCommandList();
        commandList.open();
        this.vertexBuffer = app.createStaticRawVertexBuffer(commandList, Ref(vertices[0]), vertices.length * 4, "TreeVertices");
        this.indexBuffer = app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, "TreeIndices");
        const rawIndices = app.createStaticShaderBuffer(commandList, Ref(indices[0]), indices.length * 4, 0, "TreeIndicesRaw");
        this.protoBuffer = app.createStaticShaderBuffer(commandList, Ref(protoInfo[0]), protoInfo.length * 4, 16, "TreeProtos");
        const partBuffer = app.createStaticShaderBuffer(commandList, Ref(parts[0]), parts.length * 4, 16, "TreeCaptureParts");
        this.foliage = TreeRenderer.upload(app, commandList, foliageLevels, "Foliage");
        this.bark = TreeRenderer.upload(app, commandList, barkLevels, "Bark");
        this.argsBuffer = app.createDrawIndexedIndirectBuffer(VEG_DRAWS, "TreeDraws");
        commandList.writeBuffer(this.argsBuffer, Ref(args[0]), args.length * 4);
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();

        const clamp = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Clamp, 0.0, 0.0, 1000.0, 4.0);
        const wrap = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Wrap, 0.0, 0.0, 1000.0, 4.0);

        // The impostor photographs.
        const captureLayoutDesc = BindingLayoutDesc.create();
        captureLayoutDesc.layoutTextureSRV(6);
        captureLayoutDesc.layoutTextureSRV(7);
        captureLayoutDesc.layoutStructuredBufferSRV(10);
        captureLayoutDesc.layoutRawBufferSRV(11);
        captureLayoutDesc.layoutRawBufferSRV(12);
        captureLayoutDesc.layoutStructuredBufferSRV(13);
        captureLayoutDesc.layoutSampler(0);
        captureLayoutDesc.layoutSampler(1);
        const captureLayout = app.createBindingLayout(captureLayoutDesc, ShaderType.All);
        const captureSetDesc = BindingSetDesc.create();
        captureSetDesc.bindTextureSRV(6, this.foliage);
        captureSetDesc.bindTextureSRV(7, this.bark);
        captureSetDesc.bindStructuredBufferSRV(10, this.protoBuffer);
        captureSetDesc.bindRawBufferSRV(11, this.vertexBuffer);
        captureSetDesc.bindRawBufferSRV(12, rawIndices);
        captureSetDesc.bindStructuredBufferSRV(13, partBuffer);
        captureSetDesc.bindSampler(0, wrap);
        captureSetDesc.bindSampler(1, clamp);
        const captureSet = app.createBindingSetForLayout(captureSetDesc, captureLayout);
        this.capture(commandList, captureLayout, captureSet, captureLeafVS, captureWoodVS, captureLeafPS, captureWoodPS,
            meshes.leafTotal, meshes.woodTotal);
        app.releaseResources([captureLeafVS, captureWoodVS, captureLeafPS, captureWoodPS, rawIndices, partBuffer]);
        app.releaseResource(commandList.handle);

        // Every tree, its slot's place, the lists the culling fills.
        this.treeBuffer = app.createStructuredBuffer(16, VEG_SLOTS * VEG_SLOT_CAP * 2, "Trees");
        this.slotBuffer = app.createStructuredBuffer(16, VEG_SLOTS, "TreeSlots");
        this.visibleBuffer = app.createRWStructuredBuffer(4, TreeCore.visibleTotal(), "TreesVisible");
        this.counterBuffer = app.createRWStructuredBuffer(4, VEG_BUCKETS, "TreeCounters");
        this.globalsBuffer = app.createVolatileConstantBuffer(VEG_GLOBAL_FLOATS * 4, "TreeGlobals");
        // -rtx: the trees' BLASes, built from the same meshes
        if (this.rtx) {
            const rtxTrees = new RtxTrees(app);
            rtxTrees.cap = Math.max(0, Math.min(this.rtxTreeCap, RTX_TREE_CAP));
            rtxTrees.bandCap = Math.max(0, Math.min(this.rtxTreeBand, RTX_TREE_BAND_CAP));
            rtxTrees.micromaps = this.rtxMicromaps;
            rtxTrees.init(meshes, this.core, this.treeBuffer, this.slotBuffer, this.globalsBuffer, this.protoBuffer, this.foliage);
            this.rtxTrees = rtxTrees;
        }

        const cullLayoutDesc = BindingLayoutDesc.create();
        cullLayoutDesc.layoutVolatileConstantBuffer(2);
        cullLayoutDesc.layoutStructuredBufferSRV(3);
        cullLayoutDesc.layoutStructuredBufferSRV(4);
        cullLayoutDesc.layoutStructuredBufferSRV(10);
        cullLayoutDesc.layoutStructuredBufferUAV(0);
        cullLayoutDesc.layoutStructuredBufferUAV(1);
        cullLayoutDesc.layoutRawBufferUAV(2);
        const cullLayout = app.createBindingLayout(cullLayoutDesc, ShaderType.Compute);
        const cullSetDesc = BindingSetDesc.create();
        cullSetDesc.bindEntireConstantBuffer(2, this.globalsBuffer);
        cullSetDesc.bindStructuredBufferSRV(3, this.treeBuffer);
        cullSetDesc.bindStructuredBufferSRV(4, this.slotBuffer);
        cullSetDesc.bindStructuredBufferSRV(10, this.protoBuffer);
        cullSetDesc.bindStructuredBufferUAV(0, this.visibleBuffer);
        cullSetDesc.bindStructuredBufferUAV(1, this.counterBuffer);
        cullSetDesc.bindRawBufferUAV(2, this.argsBuffer);
        this.cullSet = app.createBindingSetForLayout(cullSetDesc, cullLayout);
        this.cullPipeline = app.createComputePipelineWithLayout(cullCS, cullLayout);
        this.finalizePipeline = app.createComputePipelineWithLayout(finalizeCS, cullLayout);

        const drawLayoutDesc = BindingLayoutDesc.create();
        drawLayoutDesc.layoutVolatileConstantBuffer(0);
        drawLayoutDesc.layoutPushConstants(1, 16);
        drawLayoutDesc.layoutVolatileConstantBuffer(2);
        for (let t = 0; t < 2; t++) {
            drawLayoutDesc.layoutTextureSRV(t);
        }
        drawLayoutDesc.layoutStructuredBufferSRV(2);
        drawLayoutDesc.layoutStructuredBufferSRV(3);
        drawLayoutDesc.layoutStructuredBufferSRV(4);
        drawLayoutDesc.layoutStructuredBufferSRV(5);
        for (let t = 6; t < 10; t++) {
            drawLayoutDesc.layoutTextureSRV(t);
        }
        drawLayoutDesc.layoutStructuredBufferSRV(10);
        drawLayoutDesc.layoutSampler(0);
        drawLayoutDesc.layoutSampler(1);
        // (descriptor set 0: the sun's shadow layout beside it is set 1, and NVRHI wants them alike)
        drawLayoutDesc.setDescriptorSet(0);
        this.drawLayout = app.createBindingLayout(drawLayoutDesc, ShaderType.All);
        const drawSetDesc = BindingSetDesc.create();
        drawSetDesc.bindEntireConstantBuffer(0, sceneGlobals);
        drawSetDesc.bindPushConstants(1, 16);
        drawSetDesc.bindEntireConstantBuffer(2, this.globalsBuffer);
        drawSetDesc.bindTextureSRV(0, noise);
        drawSetDesc.bindTextureSRV(1, slopes);
        drawSetDesc.bindStructuredBufferSRV(2, sh);
        drawSetDesc.bindStructuredBufferSRV(3, this.treeBuffer);
        drawSetDesc.bindStructuredBufferSRV(4, this.slotBuffer);
        drawSetDesc.bindStructuredBufferSRV(5, this.visibleBuffer);
        drawSetDesc.bindTextureSRV(6, this.foliage);
        drawSetDesc.bindTextureSRV(7, this.bark);
        drawSetDesc.bindTextureSRV(8, this.impostorAlbedo);
        drawSetDesc.bindTextureSRV(9, this.impostorNormal);
        drawSetDesc.bindStructuredBufferSRV(10, this.protoBuffer);
        drawSetDesc.bindSampler(0, wrap);
        drawSetDesc.bindSampler(1, clamp);
        this.drawSet = app.createBindingSetForLayout(drawSetDesc, this.drawLayout);
        return true;
    }

    private static upload(app: App, commandList: CommandList, levels: MipLevel[], name: string): TextureHandle {
        const texture = app.createTextureWithLevels(levels[0].width, levels[0].height, levels.length, Format.RGBA8_UNORM, name);
        for (let level = 0; level < levels.length; level++) {
            const lv = levels[level];
            commandList.writeTextureLevel(texture, level, Ref(lv.data[0]), lv.width * 4);
        }
        return texture;
    }

    // Photographs every near prototype from eight headings (impostor.js): albedo (leaf luminance / 2,
    // yellowness, bark flag) and tree-space normals, supersampled twice; TreeCore.impostorLevels filters them.
    private capture(commandList: CommandList, layout: BindingLayoutHandle, set: BindingSet, leafVS: ShaderHandle,
        woodVS: ShaderHandle, leafPS: ShaderHandle, woodPS: ShaderHandle, leafTotal: int, woodTotal: int) {
        const app = this.app;
        const W: int = VEG_CAPTURE_W;
        const H: int = VEG_CAPTURE_H;
        const albedoTarget = app.createRenderTargetTexture(W, H, Format.RGBA8_UNORM, "ImpostorCaptureAlbedo");
        const normalTarget = app.createRenderTargetTexture(W, H, Format.RGBA8_UNORM, "ImpostorCaptureNormal");
        const depth = app.createDepthTexture(W, H, Format.D32, 0.0, "ImpostorCaptureDepth");
        const framebuffer = app.createFramebufferWithTwoTargets(albedoTarget, normalTarget, depth);
        const leafDesc = GraphicsPipelineDesc.create(leafVS, leafPS);
        leafDesc.addBindingLayout(layout);
        leafDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        leafDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        const leafPipeline = app.createGraphicsPipelineFromDesc(leafDesc, framebuffer);
        const woodDesc = GraphicsPipelineDesc.create(woodVS, woodPS);
        woodDesc.addBindingLayout(layout);
        woodDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        woodDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        const woodPipeline = app.createGraphicsPipelineFromDesc(woodDesc, framebuffer);

        commandList.open();
        commandList.clearTextureFloat(albedoTarget, 0.0, 0.0, 0.0, 0.0);
        commandList.clearTextureFloat(normalTarget, 0.0, 0.0, 0.0, 0.0);
        commandList.clearDepth(depth, 0.0);
        commandList.draw(leafPipeline, framebuffer, set, leafTotal * VEG_VIEWS);
        commandList.draw(woodPipeline, framebuffer, set, woodTotal * VEG_VIEWS);
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();

        let albedoBig: u8[] = [];
        let normalBig: u8[] = [];
        for (let i = 0; i < W * H * 4; i++) {
            albedoBig.push(0);
            normalBig.push(0);
        }
        app.readTextureLevel(albedoTarget, 0, Ref(albedoBig[0]), W * H * 4);
        app.readTextureLevel(normalTarget, 0, Ref(normalBig[0]), W * H * 4);
        app.releaseResources([leafPipeline, woodPipeline, framebuffer, albedoTarget, normalTarget, depth]);

        const levels = TreeCore.impostorLevels(albedoBig, normalBig);
        commandList.open();
        this.impostorAlbedo = TreeRenderer.upload(app, commandList, levels.albedo, "ImpostorAlbedo");
        this.impostorNormal = TreeRenderer.upload(app, commandList, levels.normal, "ImpostorNormal");
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();
    }

    // The pipelines that draw into the scene's framebuffer (made again when it is), and the cards and photographs
    // into the water's mirror image: single sampled (three's reflector), their own pair when the scene isn't.
    createPipelines(framebuffer: FramebufferHandle, mirrorFramebuffer: FramebufferHandle) {
        // (-rtx: the scene's framebuffer has the guide targets too, the mirror's not: its shaders write none)
        if (this.multisampled || this.rtx) {
            this.swapMirrorShaders();
            this.buildPipelines(mirrorFramebuffer, false);
            this.swapMirrorShaders();
            this.leafMirrorPipeline = this.leafPipeline;
            this.impostorMirrorPipeline = this.impostorPipeline;
            this.app.releaseResources([this.barkPipeline]);
        }
        this.buildPipelines(framebuffer, this.multisampled);
    }

    // -rtx: the mirror's pixel shaders in place of the scene's, or back
    private swapMirrorShaders() {
        if (!this.rtx) {
            return;
        }
        [this.leafPS, this.leafMirrorPS] = [this.leafMirrorPS, this.leafPS];
        [this.barkPS, this.barkMirrorPS] = [this.barkMirrorPS, this.barkPS];
        [this.impostorPS, this.impostorMirrorPS] = [this.impostorMirrorPS, this.impostorPS];
    }

    // ms: the framebuffer is multisampled (the leaves and the photographs by alpha to coverage)
    private buildPipelines(framebuffer: FramebufferHandle, ms: boolean) {
        const app = this.app;
        const barkDesc = GraphicsPipelineDesc.create(this.treeVS, this.barkPS);
        barkDesc.setInputLayout(this.inputLayout);
        barkDesc.addBindingLayout(this.drawLayout);
        barkDesc.addBindingLayout(this.shadowLayout);
        barkDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        barkDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        this.barkPipeline = app.createGraphicsPipelineFromDesc(barkDesc, framebuffer);
        const leafDesc = GraphicsPipelineDesc.create(this.treeVS, this.leafPS);
        leafDesc.setInputLayout(this.inputLayout);
        leafDesc.addBindingLayout(this.drawLayout);
        leafDesc.addBindingLayout(this.shadowLayout);
        leafDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        leafDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        leafDesc.setAlphaToCoverage(ms);
        this.leafPipeline = app.createGraphicsPipelineFromDesc(leafDesc, framebuffer);
        const impostorDesc = GraphicsPipelineDesc.create(this.impostorVS, this.impostorPS);
        impostorDesc.setInputLayout(this.impostorLayout);
        impostorDesc.addBindingLayout(this.drawLayout);
        impostorDesc.addBindingLayout(this.shadowLayout);
        impostorDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        impostorDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        impostorDesc.setAlphaToCoverage(ms);
        this.impostorPipeline = app.createGraphicsPipelineFromDesc(impostorDesc, framebuffer);
    }

    // The depth-only pipelines that draw the casters into the sun's cascades (double sided).
    createShadowPipelines(framebuffer: FramebufferHandle) {
        for (let k = 0; k < 2; k++) {
            const d = GraphicsPipelineDesc.create(k == 0 ? this.shadowVS : this.farShadowVS, null);
            d.setInputLayout(k == 0 ? this.casterLayout : this.outlineLayout);
            d.addBindingLayout(this.drawLayout);
            d.setDepthState(1, 1, ComparisonFunc.Less);
            d.setRasterState(CullMode.None, FillMode.Solid, 1);
            const pipeline = this.app.createGraphicsPipelineFromDesc(d, framebuffer);
            if (k == 0) {
                this.shadowPipeline = pipeline;
            } else {
                this.farShadowPipeline = pipeline;
            }
        }
    }

    // The trees that cast into cascade i (culled with the frame's view, cull's caster lists).
    drawShadows(frame: Frame, framebuffer: FramebufferHandle, i: int) {
        const pipeline = i == 3 ? this.farShadowPipeline : this.shadowPipeline;
        if (!pipeline) {
            return;
        }
        this.casterBatches++;
        frame.beginDrawToFramebuffer(pipeline, framebuffer);
        frame.drawAddBindingSet(this.drawSet);
        frame.drawAddVertexBuffer(this.vertexBuffer, 0, 0);
        frame.drawSetIndexBuffer(this.indexBuffer);
        frame.drawSetIndirectBuffer(this.argsBuffer);
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.drawOne(frame, VEG_D_SHADOW + i * PROTO_COUNT + p, MODE_NEAR);
        }
    }

    releasePipelines() {
        this.app.releaseResources([this.shadowPipeline, this.farShadowPipeline]);
        this.shadowPipeline = null;
        this.farShadowPipeline = null;
        this.app.releaseResources([this.barkPipeline, this.leafPipeline, this.impostorPipeline, this.leafMirrorPipeline,
            this.impostorMirrorPipeline]);
        this.leafMirrorPipeline = null;
        this.impostorMirrorPipeline = null;
        this.barkPipeline = null;
        this.leafPipeline = null;
        this.impostorPipeline = null;
    }

    hasChunk(index: int): boolean {
        return this.core.hasChunk(index);
    }

    /** The farm sited by the last addChunk (none if it planted nothing), for the lineside planner. */
    farmSite(): LsFarmSite {
        return this.core.farmSite();
    }

    // Plants chunk `index`'s trees (trees.js's addChunk) on its terrain mesh.
    addChunk(commandList: CommandList, index: int, mesh: TerrainMesh) {
        const planted = this.core.plant(index, mesh);
        if (planted && planted.count > 0) {
            commandList.writeBufferAt(this.treeBuffer, planted.slot * VEG_SLOT_CAP * 32, Ref(planted.data[0]), planted.count * 32);
        }
    }

    // addChunk's, with the chunk's trees already built (a TreeBuilder spread over frames).
    addChunkBuilt(commandList: CommandList, index: int, mesh: TerrainMesh, trees: TreeChunk) {
        const planted = this.core.plantBuilt(index, mesh, trees);
        if (planted && planted.count > 0) {
            commandList.writeBufferAt(this.treeBuffer, planted.slot * VEG_SLOT_CAP * 32, Ref(planted.data[0]), planted.count * 32);
        }
    }

    removeChunk(index: int) {
        this.core.removeChunk(index);
    }

    // TreeCore.keepViewOpen.
    keepViewOpen(rule: int, cut: int, jumped: boolean, eyeX: number, eyeY: number, eyeZ: number, forwardY: number,
        fovDeg: number, originZ: number, camX: number, camZ: number) {
        this.core.keepViewOpen(rule, cut, jumped, eyeX, eyeY, eyeZ, forwardY, fovDeg, originZ, camX, camZ);
    }

    // Sorts the trees into the frame's draw lists. worldToClip is golden_line.hlsl's (by rows, render
    // space); camera in render space; fovY in radians; time in seconds.
    cull(commandList: CommandList, originZ: number, worldToClip: f32[], cx: number, cy: number, cz: number, fovY: number, time: number) {
        const core = this.core;
        this.casterBatches = 0;
        core.prepareCull(originZ, worldToClip, cx, cy, cz, fovY, time);
        commandList.writeBuffer(this.slotBuffer, Ref(core.slotInfo[0]), VEG_SLOTS * 16);
        commandList.writeBuffer(this.counterBuffer, Ref(core.zeros[0]), VEG_BUCKETS * 4);
        commandList.writeBuffer(this.globalsBuffer, Ref(core.globals[0]), VEG_GLOBAL_FLOATS * 4);
        commandList.dispatch(this.cullPipeline, this.cullSet, (VEG_SLOTS * VEG_SLOT_CAP) / 64, 1, 1);
        commandList.dispatch(this.finalizePipeline, this.cullSet, Math.floor((VEG_DRAWS + 63) / 64), 1, 1);
    }

    // The frame's trees: bark and leaves near (unless `near` is false: the water's mirror leaves them
    // out), merged cards in the middle distance, impostors beyond.
    draw(frame: Frame, framebuffer: FramebufferHandle, near: boolean) {
        const bark = this.barkPipeline;
        // (the mirror's own pair when the scene is multisampled)
        const leaf = !near && this.leafMirrorPipeline ? this.leafMirrorPipeline : this.leafPipeline;
        const impostor = !near && this.impostorMirrorPipeline ? this.impostorMirrorPipeline : this.impostorPipeline;
        if (!bark || !leaf || !impostor) {
            return;
        }
        if (near) {
            this.begin(frame, bark, framebuffer);
            for (let p = 0; p < PROTO_COUNT; p++) {
                this.drawOne(frame, p * 4, MODE_BARK);
            }
        }
        this.begin(frame, leaf, framebuffer);
        if (near) {
            for (let p = 0; p < PROTO_COUNT; p++) {
                this.drawOne(frame, p * 4 + 1, MODE_NEAR);
            }
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.drawOne(frame, p * 4 + 2, MODE_MID);
            this.drawOne(frame, p * 4 + 3, MODE_MID);
        }
        this.begin(frame, impostor, framebuffer);
        for (let band = 0; band < 3; band++) {
            this.drawOne(frame, 4 * PROTO_COUNT + band, MODE_MID);
        }
    }

    private begin(frame: Frame, pipeline: GraphicsPipelineHandle, framebuffer: FramebufferHandle) {
        frame.beginDrawToFramebuffer(pipeline, framebuffer);
        frame.drawAddBindingSet(this.drawSet);
        frame.drawAddBindingSet(this.shadowSet);
        frame.drawAddVertexBuffer(this.vertexBuffer, 0, 0);
        frame.drawSetIndexBuffer(this.indexBuffer);
        frame.drawSetIndirectBuffer(this.argsBuffer);
    }

    private drawOne(frame: Frame, d: int, mode: int) {
        this.core.setPush(d, mode);
        frame.drawIndexedIndirectWithPushConstants(d * 20, 1, Ref(this.core.push[0]), 16);
    }
}
