// The Golden Line's birds: a port of golden-line's src/effects/birds.js (github.com/StarKnightt/golden-line,
// MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// A few flocks in the middle distance: rooks straggling in a loose crowd, a skein of geese in a ragged V,
// a knot of woodpigeons. Each bird is a small silhouette with a jointed wing that beats from the shoulder,
// the outer half lagging behind, and now and then it glides. At a few pixels across it must still read as
// two wings, never as a black fleck on the lens: each wing keeps a stroke about a pixel wide however
// edge-on it is seen, the haze of the air takes the colour toward the sky with distance, birds too small to
// show a shape fade out, and none is drawn across the train. The flocks fly on the CPU (in the original's
// order of random draws, with its fdlibm trigonometry); shaders/golden_line_birds.hlsl beats the wings.
//
// Imported with `import { Birds } from "./golden_line_birds";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc } from "../../core/donut";
import { maskGuides } from "./golden_line_rtxshader";
import { World } from "./golden_line_world";
import { BirdsCore, BD_MAX, BD_FLOATS, BD_CONSTANTS, birdSilhouette } from "./golden_line_birdscore";

/** The flocks, and their one instanced draw. */
@final
export class Birds extends BirdsCore {
    private app: App;
    /** -rtx (before createPipelines): the scene's framebuffer has DLSS-RR's guide targets, left as they are. */
    rtx = false;
    private shapeBuffer: BufferHandle | null = null;
    private indexBuffer: BufferHandle | null = null;
    private birdBuffer: BufferHandle | null = null;
    private constantBuffer: BufferHandle | null = null;
    private layout: BindingLayoutHandle | null = null;
    private set: BindingSet = new BindingSet(null);
    private vs: ShaderHandle | null = null;
    private ps: ShaderHandle | null = null;
    private pipeline: GraphicsPipelineHandle | null = null;
    private vertexCount: int = 0;

    constructor(app: App, world: Shared<World>) {
        super(world);
        this.app = app;
    }

    /** The shape and instance buffers, the shaders and the binding set. */
    init(commandList: CommandList, sceneGlobals: BufferHandle, shaderFile: string) {
        const app = this.app;
        const shape = birdSilhouette();
        this.vertexCount = shape.length / 4;
        const indices: int[] = [];
        for (let i = 0; i < this.vertexCount; i++) {
            indices.push(i);
        }
        this.shapeBuffer = app.createStaticShaderBuffer(commandList, Ref(shape[0]), shape.length * 4, 16, "BirdShape");
        this.indexBuffer = app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, "BirdIndices");
        this.birdBuffer = app.createStructuredBuffer(16, BD_MAX * 3, "Birds");
        this.constantBuffer = app.createVolatileConstantBuffer(BD_CONSTANTS * 4, "BirdConstants");
        this.vs = app.createShader(shaderFile, "bird_vs", ShaderType.Vertex);
        this.ps = app.createShader(shaderFile, "bird_ps", ShaderType.Pixel);
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutVolatileConstantBuffer(0);
        layoutDesc.layoutVolatileConstantBuffer(1);
        layoutDesc.layoutStructuredBufferSRV(3);
        layoutDesc.layoutStructuredBufferSRV(4);
        this.layout = app.createBindingLayout(layoutDesc, ShaderType.All);
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, sceneGlobals);
        setDesc.bindEntireConstantBuffer(1, this.constantBuffer);
        setDesc.bindStructuredBufferSRV(3, this.shapeBuffer);
        setDesc.bindStructuredBufferSRV(4, this.birdBuffer);
        this.set = app.createBindingSetForLayout(setDesc, this.layout);
    }

    /** The pipeline, for the frame's HDR framebuffer (depth tested, not written; both faces). */
    createPipelines(framebuffer: FramebufferHandle) {
        const desc = GraphicsPipelineDesc.create(this.vs, this.ps);
        desc.addBindingLayout(this.layout);
        desc.setDepthState(1, 0, ComparisonFunc.Greater);
        desc.setRasterState(CullMode.None, FillMode.Solid, 0);
        desc.setBlendState(true, BlendFactor.SrcAlpha, BlendFactor.InvSrcAlpha, BlendOp.Add, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add);
        maskGuides(desc, this.rtx);
        this.pipeline = this.app.createGraphicsPipelineFromDesc(desc, framebuffer);
    }

    releasePipelines() {
        this.app.releaseResources([this.pipeline]);
        this.pipeline = null;
    }

    /** Flies the flocks on by the view's dt and uploads them (birds.js's update). */
    update(commandList: CommandList) {
        this.prepare();
        if (this.count > 0) {
            commandList.writeBuffer(this.birdBuffer, Ref(this.data[0]), this.count * BD_FLOATS * 4);
        }
    }

    /** The flocks, into the HDR framebuffer (after the water, before the steam). */
    draw(commandList: CommandList, frame: Frame, framebuffer: FramebufferHandle) {
        const pipeline = this.pipeline;
        if (!pipeline || this.count == 0) {
            return;
        }
        commandList.writeBuffer(this.constantBuffer, Ref(this.constants[0]), BD_CONSTANTS * 4);
        frame.beginDrawToFramebuffer(pipeline, framebuffer);
        frame.drawAddBindingSet(this.set);
        frame.drawSetIndexBuffer(this.indexBuffer);
        frame.drawIndexedInstanced(this.vertexCount, this.count);
    }
}
