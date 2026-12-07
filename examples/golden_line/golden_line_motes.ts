// The Golden Line's dust in the sunbeams: a port of golden-line's src/effects/motes.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// Dust hanging in the air of the camera coach. A mote only lights up where a shaft of low sun actually
// reaches it: for each one the shader (shaders/golden_line_motes.hlsl) looks back toward the sun and checks
// that the ray leaves through a window opening on that side, so the specks trace the same slanted shafts as
// the sun on the seats. Seen only from the window seat (frame.interior), additive, after the steam.
//
// Imported with `import { Motes, MoteView } from "./golden_line_motes";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc } from "../../core/donut";
import { maskGuides } from "./golden_line_rtxshader";
import { MotesCore, MoteView, MT_COUNT, MT_FLOATS, moteHomes } from "./golden_line_motescore";

export { MoteView };

/** The motes and their one instanced draw. */
@final
export class Motes extends MotesCore {
    private app: App;
    /** -rtx (before createPipelines): the scene's framebuffer has DLSS-RR's guide targets, left as they are. */
    rtx = false;
    private moteBuffer: BufferHandle | null = null;
    private indexBuffer: BufferHandle | null = null;
    private constantBuffer: BufferHandle | null = null;
    private layout: BindingLayoutHandle | null = null;
    private set: BindingSet = new BindingSet(null);
    private vs: ShaderHandle | null = null;
    private ps: ShaderHandle | null = null;
    private pipeline: GraphicsPipelineHandle | null = null;

    constructor(app: App) {
        super();
        this.app = app;
    }

    /** The motes' homes (drawn once, as the original's Float32Array), the shaders and the binding set. */
    init(commandList: CommandList, sceneGlobals: BufferHandle, shaderFile: string) {
        const app = this.app;
        const data = moteHomes();
        this.moteBuffer = app.createStaticShaderBuffer(commandList, Ref(data[0]), data.length * 4, 16, "Motes");
        const indices: int[] = [0, 1, 2, 0, 2, 3];
        this.indexBuffer = app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, "MoteQuad");
        this.constantBuffer = app.createVolatileConstantBuffer(MT_FLOATS * 4, "MoteConstants");
        this.vs = app.createShader(shaderFile, "mote_vs", ShaderType.Vertex);
        this.ps = app.createShader(shaderFile, "mote_ps", ShaderType.Pixel);
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutVolatileConstantBuffer(0);
        layoutDesc.layoutVolatileConstantBuffer(1);
        layoutDesc.layoutStructuredBufferSRV(3);
        this.layout = app.createBindingLayout(layoutDesc, ShaderType.All);
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, sceneGlobals);
        setDesc.bindEntireConstantBuffer(1, this.constantBuffer);
        setDesc.bindStructuredBufferSRV(3, this.moteBuffer);
        this.set = app.createBindingSetForLayout(setDesc, this.layout);
    }

    /** The pipeline, for the frame's HDR framebuffer: additive, depth tested, not written. */
    createPipelines(framebuffer: FramebufferHandle) {
        const desc = GraphicsPipelineDesc.create(this.vs, this.ps);
        desc.addBindingLayout(this.layout);
        desc.setDepthState(1, 0, ComparisonFunc.Greater);
        desc.setRasterState(CullMode.None, FillMode.Solid, 0);
        desc.setBlendState(true, BlendFactor.SrcAlpha, BlendFactor.One, BlendOp.Add, BlendFactor.SrcAlpha, BlendFactor.One, BlendOp.Add);
        maskGuides(desc, this.rtx);
        this.pipeline = this.app.createGraphicsPipelineFromDesc(desc, framebuffer);
    }

    releasePipelines() {
        this.app.releaseResources([this.pipeline]);
        this.pipeline = null;
    }

    /** The motes, into the HDR framebuffer (after the steam). */
    draw(commandList: CommandList, frame: Frame, framebuffer: FramebufferHandle) {
        const pipeline = this.pipeline;
        if (!pipeline || !this.visible) {
            return;
        }
        commandList.writeBuffer(this.constantBuffer, Ref(this.constants[0]), MT_FLOATS * 4);
        frame.beginDrawToFramebuffer(pipeline, framebuffer);
        frame.drawAddBindingSet(this.set);
        frame.drawSetIndexBuffer(this.indexBuffer);
        frame.drawIndexedInstanced(6, MT_COUNT);
    }
}
