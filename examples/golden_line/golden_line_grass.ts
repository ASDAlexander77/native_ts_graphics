// The Golden Line's grass, wheat, wildflowers and reeds on the GPU with Donut: a port of golden-line's
// src/vegetation/grass.js and reeds.js (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026
// Prasenjit (StarKnightt)). The clumps, ground strips and reeds come from golden_line_grasscore.ts (shared
// with the NRI example); the shaders are shaders/golden_line_grass.hlsl.
//
// A sliding window of the chunks' ground data (height, crop masks, colour) sits in storage buffers; each
// frame a compute pass walks three rings of world-fixed candidate cells around the camera and appends
// the survivors to indirect draw lists. The reeds are planted along the shallows of every water body
// and the clumps near the camera copied into one instanced draw when the camera has moved a few metres.
//
// Imported with `import { GrassRenderer } from "./golden_line_grass";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc, InputLayoutDesc } from "../../core/donut";
import { World, TerrainMesh } from "./golden_line_world";
import { MipLevel } from "./golden_line_textures";
import { WaterSource } from "./golden_line_watercore";
import { litPixelShader } from "./golden_line_rtxshader";
import { RtxGrass, RTX_GRASS_CAP, RTX_GRASS_RADIUS } from "./golden_line_rtxgrass";
import {
    GrassCore, GroundStrip, GroundStripBuilder, GRASS_WINDOW, GRASS_ROWS, GRASS_TEXELS, GRASS_BUCKETS, GRASS_CANDIDATES, GRASS_DRAWS, GRASS_DRAW_ALPHA,
    REED_DRAW, REED_CAPACITY, GRASS_VERTEX_FLOATS, GRASS_GLOBAL_FLOATS,
} from "./golden_line_grasscore";

@final
export class GrassRenderer {
    // the sun's shadow cascades (golden_line_shadows.ts), read in register space 1 by every pipeline here
    private shadowLayout: BindingLayoutHandle | null = null;
    private shadowSet: BindingSet = new BindingSet(null);

    /** The shadow cascades' binding layout and set; before createPipelines. */
    setShadows(layout: BindingLayoutHandle, set: BindingSetHandle): void {
        this.shadowLayout = layout;
        this.shadowSet = new BindingSet(set);
    }

    /** The scene is multisampled (before createPipelines): the cut-out grass and the reeds by alpha to coverage. */
    multisampled = false;
    /** -rtx (before init): the lit pixel shaders that cast the sun's shadow rays (golden_line_rtxshader.ts). */
    rtx = false;
    /** -rtx (before init): on Vulkan (the cluster arguments' layout). */
    rtxVulkan = false;
    /** -rtx (before init): the ray-traced grass' radius (m) and the most clumps it may take (-rtxGrassRadius, -rtxGrassCap). */
    rtxGrassRadius = RTX_GRASS_RADIUS;
    rtxGrassCap: int = RTX_GRASS_CAP;
    /** -rtx (before init): the grass in the ray-tracing scene, casting the sun's shadows by rays (false: -rtx's portable
     * path, no clusters to build it from; the grass casts no shadow then, as without -rtx). */
    rtxCasters = true;
    /** -rtx: the grass near the camera in the ray-tracing scene (golden_line_rtxgrass.ts), made by init. */
    rtxGrass: RtxGrass | null = null;

    private app: App;
    private core: GrassCore;

    private vs: ShaderHandle;
    private ps: ShaderHandle;
    private alphaPS: ShaderHandle;
    private reedVS: ShaderHandle;
    private reedPS: ShaderHandle;
    private inputLayout: InputLayoutHandle;
    private reedLayout: InputLayoutHandle;
    private drawLayout: BindingLayoutHandle;
    private drawSet: BindingSet;
    private placeSet: BindingSet;
    private placePipeline: ComputePipelineHandle;
    private finalizePipeline: ComputePipelineHandle;

    private vertexBuffer: BufferHandle;
    private indexBuffer: BufferHandle;
    private groundA: BufferHandle;
    private groundB: BufferHandle;
    private rowBuffer: BufferHandle;
    private slotBuffer: BufferHandle;
    private recordBuffer: BufferHandle;
    private counterBuffer: BufferHandle;
    private argsBuffer: BufferHandle;
    private globalsBuffer: BufferHandle;
    private reedBuffer: BufferHandle;
    private atlas: TextureHandle;

    private pipeline: GraphicsPipelineHandle | null = null;
    private alphaPipeline: GraphicsPipelineHandle | null = null;
    private reedPipeline: GraphicsPipelineHandle | null = null;

    private zeros: int[] = [];
    private push: int[] = [0, 0, 0, 0];
    private reedArgs: int[] = [0];

    constructor(app: App, world: Shared<World>) {
        this.app = app;
        this.core = new GrassCore(world);
        for (let b = 0; b < GRASS_BUCKETS; b++) {
            this.zeros.push(0);
        }
    }

    // The clump meshes, the atlas and everything the placement and drawing use. sceneGlobals is
    // golden_line.hlsl's Globals (b0); noise, slopes and sky harmonics its t0 .. t2.
    init(sceneGlobals: BufferHandle, noise: TextureHandle, slopes: TextureHandle, sh: BufferHandle): boolean {
        const app = this.app;
        const file = "golden_line_grass.hlsl";
        this.vs = app.createShader(file, "grass_vs", ShaderType.Vertex);
        this.ps = litPixelShader(app, file, "grass_ps", this.rtx);
        this.alphaPS = litPixelShader(app, file, "grass_alpha_ps", this.rtx);
        this.reedVS = app.createShader(file, "reed_vs", ShaderType.Vertex);
        this.reedPS = litPixelShader(app, file, "reed_ps", this.rtx);
        const placeCS = app.createShaderWithDefine(file, "place_cs", ShaderType.Compute, "GRASS_PLACE", "1");
        const finalizeCS = app.createShaderWithDefine(file, "finalize_cs", ShaderType.Compute, "GRASS_PLACE", "1");
        if (!this.vs || !this.ps || !this.alphaPS || !this.reedVS || !this.reedPS || !placeCS || !finalizeCS) {
            return false;
        }

        const stride = GRASS_VERTEX_FLOATS * 4;
        const layoutDesc = InputLayoutDesc.create();
        layoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
        layoutDesc.addVertexAttribute("TANGENT", Format.RGB32_FLOAT, 12, 0, stride);
        layoutDesc.addVertexAttribute("BLADE", Format.RGBA32_FLOAT, 24, 0, stride);
        layoutDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 40, 0, stride);
        this.inputLayout = app.createInputLayout(layoutDesc, this.vs);
        const reedLayoutDesc = InputLayoutDesc.create();
        reedLayoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
        reedLayoutDesc.addVertexAttribute("BLADE", Format.RGBA32_FLOAT, 24, 0, stride);
        reedLayoutDesc.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 40, 0, stride);
        this.reedLayout = app.createInputLayout(reedLayoutDesc, this.reedVS);

        const meshes = this.core.buildMeshes();
        const vertices = meshes.vertices;
        const indices = meshes.indices;
        const args = meshes.args;
        const commandList = app.createCommandList();
        commandList.open();
        this.vertexBuffer = app.createStaticRawVertexBuffer(commandList, Ref(vertices[0]), vertices.length * 4, "GrassVertices");
        this.indexBuffer = app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, "GrassIndices");
        this.atlas = GrassRenderer.upload(app, commandList, meshes.atlas, "GrassAtlas");
        this.argsBuffer = app.createDrawIndexedIndirectBuffer(GRASS_DRAWS + 1, "GrassDraws");
        commandList.writeBuffer(this.argsBuffer, Ref(args[0]), args.length * 4);
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();
        app.releaseResource(commandList.handle);

        const clamp = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Clamp, 0.0, 0.0, 1000.0, 4.0);
        const wrap = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Wrap, 0.0, 0.0, 1000.0, 4.0);

        this.groundA = app.createStructuredBuffer(16, GRASS_WINDOW * GRASS_TEXELS, "GrassGroundA");
        this.groundB = app.createStructuredBuffer(16, GRASS_WINDOW * GRASS_TEXELS, "GrassGroundB");
        this.rowBuffer = app.createStructuredBuffer(4, GRASS_WINDOW * GRASS_ROWS, "GrassRows");
        this.slotBuffer = app.createStructuredBuffer(16, GRASS_WINDOW, "GrassSlots");
        this.recordBuffer = app.createRWStructuredBuffer(16, GrassCore.recordTotal() * 4, "GrassRecords");
        this.counterBuffer = app.createRWStructuredBuffer(4, GRASS_BUCKETS, "GrassCounters");
        this.globalsBuffer = app.createVolatileConstantBuffer(GRASS_GLOBAL_FLOATS * 4, "GrassGlobals");
        this.reedBuffer = app.createStructuredBuffer(16, REED_CAPACITY * 2, "Reeds");
        if (this.rtx && this.rtxCasters) {
            const rtxGrass = new RtxGrass(app, this.rtxVulkan);
            rtxGrass.radius = this.rtxGrassRadius;
            rtxGrass.cap = Math.max(0, Math.min(this.rtxGrassCap, RTX_GRASS_CAP));
            rtxGrass.init(meshes, this.atlas, sceneGlobals, this.globalsBuffer, noise, wrap, this.recordBuffer, this.counterBuffer, this.reedBuffer);
            this.rtxGrass = rtxGrass;
        }

        const placeLayoutDesc = BindingLayoutDesc.create();
        placeLayoutDesc.layoutVolatileConstantBuffer(2);
        placeLayoutDesc.layoutTextureSRV(0);
        placeLayoutDesc.layoutStructuredBufferSRV(3);
        placeLayoutDesc.layoutStructuredBufferSRV(4);
        placeLayoutDesc.layoutStructuredBufferSRV(5);
        placeLayoutDesc.layoutStructuredBufferSRV(6);
        placeLayoutDesc.layoutStructuredBufferUAV(0);
        placeLayoutDesc.layoutStructuredBufferUAV(1);
        placeLayoutDesc.layoutRawBufferUAV(2);
        placeLayoutDesc.layoutSampler(0);
        const placeLayout = app.createBindingLayout(placeLayoutDesc, ShaderType.Compute);
        const placeSetDesc = BindingSetDesc.create();
        placeSetDesc.bindEntireConstantBuffer(2, this.globalsBuffer);
        placeSetDesc.bindTextureSRV(0, noise);
        placeSetDesc.bindStructuredBufferSRV(3, this.groundA);
        placeSetDesc.bindStructuredBufferSRV(4, this.groundB);
        placeSetDesc.bindStructuredBufferSRV(5, this.rowBuffer);
        placeSetDesc.bindStructuredBufferSRV(6, this.slotBuffer);
        placeSetDesc.bindStructuredBufferUAV(0, this.recordBuffer);
        placeSetDesc.bindStructuredBufferUAV(1, this.counterBuffer);
        placeSetDesc.bindRawBufferUAV(2, this.argsBuffer);
        placeSetDesc.bindSampler(0, wrap);
        this.placeSet = app.createBindingSetForLayout(placeSetDesc, placeLayout);
        this.placePipeline = app.createComputePipelineWithLayout(placeCS, placeLayout);
        this.finalizePipeline = app.createComputePipelineWithLayout(finalizeCS, placeLayout);

        const drawLayoutDesc = BindingLayoutDesc.create();
        drawLayoutDesc.layoutVolatileConstantBuffer(0);
        drawLayoutDesc.layoutPushConstants(1, 16);
        drawLayoutDesc.layoutVolatileConstantBuffer(2);
        drawLayoutDesc.layoutTextureSRV(0);
        drawLayoutDesc.layoutTextureSRV(1);
        drawLayoutDesc.layoutStructuredBufferSRV(2);
        drawLayoutDesc.layoutStructuredBufferSRV(7);
        drawLayoutDesc.layoutTextureSRV(8);
        drawLayoutDesc.layoutStructuredBufferSRV(9);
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
        drawSetDesc.bindStructuredBufferSRV(7, this.recordBuffer);
        drawSetDesc.bindTextureSRV(8, this.atlas);
        drawSetDesc.bindStructuredBufferSRV(9, this.reedBuffer);
        drawSetDesc.bindSampler(0, wrap);
        drawSetDesc.bindSampler(1, clamp);
        this.drawSet = app.createBindingSetForLayout(drawSetDesc, this.drawLayout);
        app.releaseResources([placeCS, finalizeCS]);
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

    // The pipelines that draw into the scene's framebuffer (made again when it is).
    createPipelines(framebuffer: FramebufferHandle) {
        const app = this.app;
        const desc = GraphicsPipelineDesc.create(this.vs, this.ps);
        desc.setInputLayout(this.inputLayout);
        desc.addBindingLayout(this.drawLayout);
        desc.addBindingLayout(this.shadowLayout);
        desc.setDepthState(1, 1, ComparisonFunc.Greater);
        desc.setRasterState(CullMode.None, FillMode.Solid, 0);
        this.pipeline = app.createGraphicsPipelineFromDesc(desc, framebuffer);
        const alphaDesc = GraphicsPipelineDesc.create(this.vs, this.alphaPS);
        alphaDesc.setInputLayout(this.inputLayout);
        alphaDesc.addBindingLayout(this.drawLayout);
        alphaDesc.addBindingLayout(this.shadowLayout);
        alphaDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        alphaDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        alphaDesc.setAlphaToCoverage(this.multisampled);
        this.alphaPipeline = app.createGraphicsPipelineFromDesc(alphaDesc, framebuffer);
        const reedDesc = GraphicsPipelineDesc.create(this.reedVS, this.reedPS);
        reedDesc.setInputLayout(this.reedLayout);
        reedDesc.addBindingLayout(this.drawLayout);
        reedDesc.addBindingLayout(this.shadowLayout);
        reedDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        reedDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        reedDesc.setAlphaToCoverage(this.multisampled);
        this.reedPipeline = app.createGraphicsPipelineFromDesc(reedDesc, framebuffer);
    }

    releasePipelines() {
        this.app.releaseResources([this.pipeline, this.alphaPipeline, this.reedPipeline]);
        this.pipeline = null;
        this.alphaPipeline = null;
        this.reedPipeline = null;
    }

    // A chunk's terrain mesh: its ground strip is built when it first enters the window.
    addChunk(index: int, mesh: Shared<TerrainMesh>) {
        this.core.addChunk(index, mesh);
    }

    // addChunk's, with the chunk's ground strip already built: taken from its finished builder.
    addChunkFrom(index: int, mesh: Shared<TerrainMesh>, builder: GroundStripBuilder) {
        this.core.addChunkFrom(index, mesh, builder);
    }

    removeChunk(index: int) {
        this.core.removeChunk(index);
    }

    // A water body's source grid: its reed beds (reeds.js's addSegment).
    addWater(src: WaterSource) {
        this.core.addWater(src);
    }

    dropWater(segIndex: int) {
        this.core.dropWater(segIndex);
    }

    // Places the frame's grass, wheat and flowers and refreshes the reeds. worldToClip is golden_line.hlsl's
    // (by rows, render space); the camera in render space, cameraZ its true z; time in seconds; `all`
    // uploads every missing ground strip at once (the first frame, tests).
    update(commandList: CommandList, originZ: number, worldToClip: f32[], cx: number, cy: number, cz: number, time: number, all: boolean) {
        const core = this.core;
        core.prepare(originZ, worldToClip, cx, cy, cz, time, all);
        // Keeps the chunks around the camera resident (grass.js's slide).
        for (let u = 0; u + 1 < core.uploads.length; u += 2) {
            const slot = core.uploads[u];
            const c = core.chunks[core.uploads[u + 1]];
            const strip = c.strip as GroundStrip;
            commandList.writeBufferAt(this.groundA, slot * GRASS_TEXELS * 16, Ref(strip.a[0]), GRASS_TEXELS * 16);
            commandList.writeBufferAt(this.groundB, slot * GRASS_TEXELS * 16, Ref(strip.b[0]), GRASS_TEXELS * 16);
            commandList.writeBufferAt(this.rowBuffer, slot * GRASS_ROWS * 4, Ref(strip.rows[0]), GRASS_ROWS * 4);
        }
        // The reed clumps near the camera, refreshed only after it has moved a few metres (reeds.js's update).
        if (core.reedsChanged) {
            if (core.reedCount > 0) {
                commandList.writeBuffer(this.reedBuffer, Ref(core.reedInstances[0]), core.reedCount * 32);
            }
            this.reedArgs[0] = core.reedCount;
            commandList.writeBufferAt(this.argsBuffer, REED_DRAW * 20 + 4, Ref(this.reedArgs[0]), 4);
        }

        commandList.writeBuffer(this.slotBuffer, Ref(core.slotInfo[0]), GRASS_WINDOW * 16);
        commandList.writeBuffer(this.counterBuffer, Ref(this.zeros[0]), GRASS_BUCKETS * 4);
        commandList.writeBuffer(this.globalsBuffer, Ref(core.globals[0]), GRASS_GLOBAL_FLOATS * 4);
        commandList.dispatch(this.placePipeline, this.placeSet, (GRASS_CANDIDATES + 63) / 64, 1, 1);
        commandList.dispatch(this.finalizePipeline, this.placeSet, 1, 1, 1);
    }

    /** The reed clumps near the camera this frame (the ray-traced grass' count of them). */
    get reedCount(): int {
        return this.core.reedCount;
    }

    // The frame's grass and reeds (never in the water's mirror: grass.js's NO_REFLECT layer).
    draw(frame: Frame, framebuffer: FramebufferHandle) {
        const opaque = this.pipeline;
        const alpha = this.alphaPipeline;
        const reed = this.reedPipeline;
        if (!opaque || !alpha || !reed) {
            return;
        }
        // grass.js's render orders: near stems, near heads, the middle ring, the far ring.
        this.begin(frame, opaque, framebuffer);
        this.drawOne(frame, 0);
        this.drawOne(frame, 2);
        this.begin(frame, alpha, framebuffer);
        for (let d = 0; d < GRASS_DRAWS; d++) {
            if (GRASS_DRAW_ALPHA[d] != 0) {
                this.drawOne(frame, d);
            }
        }
        if (this.core.reedCount > 0) {
            this.begin(frame, reed, framebuffer);
            this.drawOne(frame, REED_DRAW);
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

    private drawOne(frame: Frame, d: int) {
        this.core.setPush(d);
        for (let i = 0; i < 4; i++) {
            this.push[i] = this.core.push[i];
        }
        frame.drawIndexedIndirectWithPushConstants(d * 20, 1, Ref(this.push[0]), 16);
    }
}
