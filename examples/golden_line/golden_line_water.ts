// The Golden Line's water with Donut: a port of golden-line's src/water (index.js, geometry.js, ripples.js,
// reflection.js) and chunk.js's buildWater (github.com/StarKnightt/golden-line, MIT License, Copyright
// (c) 2026 Prasenjit (StarKnightt)). Lakes, rivers and the valley rivers under the viaducts share one
// material (shaders/golden_line_water.hlsl) and one planar mirror, which the example draws. What needs no
// graphics API (the bodies, their meshes, the streaming, the mirror's choice) is
// examples/golden_line/golden_line_watercore.ts, shared with the NRI example.
//
// Imported with `import { WaterRenderer } from "./golden_line_water";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc, InputLayoutDesc } from "../../core/donut";
import { litPixelShader, unblendSunTarget } from "./golden_line_rtxshader";
import { World } from "./golden_line_world";
import {
    WaterCore, WaterSource, rippleLevels, RIPPLE_SIZE, WATER_VERTEX_FLOATS, WATER_GLOBAL_FLOATS, WATER_SEG_BEHIND, WATER_SEG_AHEAD,
} from "./golden_line_watercore";

@final
export class WaterRenderer {
    private app: App;
    /** -rtx (before createPipelines): the scene's framebuffer has DLSS-RR's guide targets, left as they are. */
    rtx = false;
    private core: WaterCore;

    private vs: ShaderHandle;
    private ps: ShaderHandle;
    private inputLayout: InputLayoutHandle;
    private layout: BindingLayoutHandle;
    private globalsBuffer: BufferHandle;
    private sceneGlobals: BufferHandle;
    private noise: TextureHandle;
    private ripples: TextureHandle;
    private set: BindingSet;
    private hasSet = false;
    private pipeline: GraphicsPipelineHandle | null = null;
    // the bodies' buffers, by WaterBody.gpu (freed slots null, reused)
    private vertexBuffers: (BufferHandle | null)[] = [];
    private indexBuffers: (BufferHandle | null)[] = [];
    private freeSlots: int[] = [];

    // The level of the body that owns the mirror this frame (when mirrorOn).
    get mirrorOn(): boolean {
        return this.core.mirrorOn;
    }

    get mirrorLevel(): number {
        return this.core.mirrorLevel;
    }

    constructor(app: App, world: Shared<World>) {
        this.app = app;
        this.core = new WaterCore(world);
    }

    init(sceneGlobals: BufferHandle, noise: TextureHandle): boolean {
        const app = this.app;
        this.vs = app.createShader("golden_line_water.hlsl", "water_vs", ShaderType.Vertex);
        // (-rtx: the entry that writes the water's own DLSS-RR guides)
        this.ps = litPixelShader(app, "golden_line_water.hlsl", "water_ps", this.rtx);
        if (!this.vs || !this.ps) {
            return false;
        }
        this.sceneGlobals = sceneGlobals;
        this.noise = noise;
        const stride = WATER_VERTEX_FLOATS * 4;
        const layoutDesc = InputLayoutDesc.create();
        layoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, stride);
        layoutDesc.addVertexAttribute("WATER", Format.RGBA32_FLOAT, 12, 0, stride);
        layoutDesc.addVertexAttribute("FADE", Format.R32_FLOAT, 28, 0, stride);
        this.inputLayout = app.createInputLayout(layoutDesc, this.vs);

        const levels = rippleLevels();
        const commandList = app.createCommandList();
        commandList.open();
        this.ripples = app.createTextureWithLevels(RIPPLE_SIZE, RIPPLE_SIZE, levels.length, Format.RGBA16_FLOAT, "Ripples");
        for (let level = 0; level < levels.length; level++) {
            const lv = levels[level];
            commandList.writeTextureLevel(this.ripples, level, Ref(lv.data[0]), lv.size * 8);
        }
        commandList.close();
        app.executeCommandList(commandList);
        app.waitForIdle();
        app.releaseResource(commandList.handle);

        this.globalsBuffer = app.createVolatileConstantBuffer(WATER_GLOBAL_FLOATS * 4, "WaterGlobals");
        const desc = BindingLayoutDesc.create();
        // (-rtx: beside the shadows' layout, descriptor set 1: register space 0 as set 0)
        if (this.rtx) {
            desc.setDescriptorSet(0);
        }
        desc.layoutVolatileConstantBuffer(0);
        desc.layoutPushConstants(1, 16);
        desc.layoutVolatileConstantBuffer(2);
        desc.layoutTextureSRV(0);
        desc.layoutTextureSRV(3);
        desc.layoutTextureSRV(4);
        desc.layoutSampler(0);
        desc.layoutSampler(1);
        this.layout = app.createBindingLayout(desc, ShaderType.All);
        return true;
    }

    // The pipeline and bindings for the scene's framebuffer and the mirror image (made again with them); -rtx: with the
    // shadows' layout (space 1: the TLAS and the hit records the reflection rays read).
    createPipelines(framebuffer: FramebufferHandle, mirror: TextureHandle, shadowLayout: BindingLayoutHandle) {
        const app = this.app;
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, this.sceneGlobals);
        setDesc.bindPushConstants(1, 16);
        setDesc.bindEntireConstantBuffer(2, this.globalsBuffer);
        setDesc.bindTextureSRV(0, this.noise);
        setDesc.bindTextureSRV(3, this.ripples);
        setDesc.bindTextureSRV(4, mirror);
        setDesc.bindSampler(0, app.getCommonSampler(CommonSampler.AnisotropicWrap));
        setDesc.bindSampler(1, app.getCommonSampler(CommonSampler.LinearClamp));
        this.set = app.createBindingSetForLayout(setDesc, this.layout);
        this.hasSet = true;
        const pipeDesc = GraphicsPipelineDesc.create(this.vs, this.ps);
        pipeDesc.setInputLayout(this.inputLayout);
        pipeDesc.addBindingLayout(this.layout);
        if (this.rtx) {
            pipeDesc.addBindingLayout(shadowLayout);
        }
        pipeDesc.setDepthState(1, 1, ComparisonFunc.Greater);
        pipeDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        pipeDesc.setBlendState(true, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add);
        // (-rtx: the guides written over, not blended)
        if (this.rtx) {
            pipeDesc.setTargetBlendEnable(1, false);
            pipeDesc.setTargetBlendEnable(2, false);
        }
        unblendSunTarget(pipeDesc, this.rtx);
        this.pipeline = app.createGraphicsPipelineFromDesc(pipeDesc, framebuffer);
    }

    releasePipelines() {
        this.app.releaseResources([this.pipeline]);
        this.pipeline = null;
        this.hasSet = false;
    }

    // WaterCore.stream, then the new bodies' meshes uploaded and the dropped ones' buffers released.
    stream(commandList: CommandList, cameraZ: number, elsewhereZ: number, elsewhereNow: boolean, all: boolean): boolean {
        return this.streamFor(commandList, cameraZ, elsewhereZ, elsewhereNow, all ? WATER_SEG_BEHIND : 0.0, all ? WATER_SEG_AHEAD : -1.0, -1.0);
    }

    // stream's, with WaterCore.streamFor's window of bodies built at once and time a frame for the next one.
    streamFor(commandList: CommandList, cameraZ: number, elsewhereZ: number, elsewhereNow: boolean, nowBehind: number, nowAhead: number,
        budgetMs: number): boolean {
        const result = this.core.streamFor(cameraZ, elsewhereZ, elsewhereNow, nowBehind, nowAhead, budgetMs);
        for (const slot of this.core.takeReleased()) {
            this.app.releaseResources([this.vertexBuffers[slot], this.indexBuffers[slot]]);
            this.vertexBuffers[slot] = null;
            this.indexBuffers[slot] = null;
            this.freeSlots.push(slot);
        }
        for (const body of this.core.bodies) {
            if (body.indexCount == 0 || body.gpu >= 0) {
                continue;
            }
            const vertexBuffer = this.app.createStaticVertexBuffer(commandList, Ref(body.vertices[0]), body.vertices.length * 4, "WaterVertices");
            const indexBuffer = this.app.createStaticIndexBuffer(commandList, Ref(body.indices[0]), body.indices.length * 4, "WaterIndices");
            if (this.freeSlots.length > 0) {
                body.gpu = this.freeSlots.pop();
                this.vertexBuffers[body.gpu] = vertexBuffer;
                this.indexBuffers[body.gpu] = indexBuffer;
            } else {
                body.gpu = this.vertexBuffers.length;
                this.vertexBuffers.push(vertexBuffer);
                this.indexBuffers.push(indexBuffer);
            }
            body.vertices.length = 0;
            body.indices.length = 0;
        }
        return result;
    }

    streamedAround(z: number, behind: number, ahead: number): boolean {
        return this.core.streamedAround(z, behind, ahead);
    }

    takeFresh(): WaterSource[] {
        return this.core.takeFresh();
    }

    takeDropped(): int[] {
        return this.core.takeDropped();
    }

    update(time: number, p00: number, p11: number, width: int, height: int) {
        this.core.update(time, p00, p11, width, height);
    }

    choose(m: f32[], cx: number, cy: number, cz: number, originZ: number, dt: number) {
        this.core.choose(m, cx, cy, cz, originZ, dt);
    }

    mirrorMistDrop(cy: number): number {
        return this.core.mirrorMistDrop(cy);
    }

    // The water, after the opaque world and the sky.
    draw(commandList: CommandList, frame: Frame, framebuffer: FramebufferHandle, originZ: number, shadowSet: BindingSet) {
        const pipeline = this.pipeline;
        if (!pipeline || !this.hasSet) {
            return;
        }
        const core = this.core;
        commandList.writeBuffer(this.globalsBuffer, Ref(core.globals[0]), WATER_GLOBAL_FLOATS * 4);
        for (const body of core.bodies) {
            if (body.indexCount == 0 || body.gpu < 0) {
                continue;
            }
            frame.beginDrawToFramebuffer(pipeline, framebuffer);
            frame.drawAddBindingSet(this.set);
            if (this.rtx) {
                frame.drawAddBindingSet(shadowSet);
            }
            frame.drawAddVertexBuffer(this.vertexBuffers[body.gpu], 0, 0);
            frame.drawSetIndexBuffer(this.indexBuffers[body.gpu]);
            core.setPush(body, originZ);
            frame.drawIndexedWithPushConstants(body.indexCount, Ref(core.push[0]), 16);
        }
    }

    // A new view: everything near it is chosen afresh.
    cut() {
        this.core.cut();
    }
}
