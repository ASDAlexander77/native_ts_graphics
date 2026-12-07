// The Golden Line with DLSS 5 (DLSS 3D-Guided Neural Rendering, -dlss5): NVIDIA's network enhances the tone-mapped
// image before the HUD, as in feature_demo and the rtxcr examples (Donut_CreateDlssNeuralRendering over the NGX
// instance of a Donut Dlss; DONUT_WITH_DLSS and DONUT_WITH_DLSS_NR builds, on an RTX GPU with a recent driver).
// Its guides come from shaders/golden_line_dlss5.hlsl: the scene's depth single sampled and the camera's motion
// vectors, then the train's own motion over them (golden_line_train.ts's drawMotion). Not part of the original page.
//
// Imported with `import { Dlss5 } from "./golden_line_dlss5";` (from examples/golden_line/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Dlss, DlssNeuralRendering, Frame, GraphicsPipelineDesc }
    from "../../core/donut";
import { TrainRenderer } from "./golden_line_train";

// GuidesPush: the previous worldToClip (16), the depth's a, b and the size (4), the origin's shift (4).
const PUSH_FLOATS = 24;

/** DLSS 5 over the tone-mapped image: the NGX objects, the guides' targets and pass. */
@final
export class Dlss5 {
    private app: App;
    private dlss: Dlss = new Dlss(null);
    private neuralRendering: DlssNeuralRendering = new DlssNeuralRendering(null);
    // whether it runs (the UI's switch), and whether it's ready for this size
    enabled = true;
    available = false;
    // the network's knobs (feature_demo's defaults): intensity, local tone and structure strengths, style (model A, B,
    // C), the auto mask and its skin strength (the mask on: with no mask at all, DLSS-NR blends nothing in)
    intensity = 1.0;
    toneStrength = 0.3;
    structureStrength = 0.7;
    model: int = 0;
    useAutoMask = true;
    skinStrength = 0.5;
    // -test's check: the frames it ran
    evaluations: int = 0;

    private vs: ShaderHandle | null = null;
    private ps: ShaderHandle | null = null;
    private layout: BindingLayoutHandle | null = null;
    private set: BindingSet = new BindingSet(null);
    private pipeline: GraphicsPipelineHandle | null = null;
    private depth: TextureHandle | null = null;
    private motion: TextureHandle | null = null;
    private framebuffer: FramebufferHandle | null = null;
    // the motion vectors alone: what the train's own motion is drawn into (golden_line_train.ts's drawMotion)
    motionFramebuffer: FramebufferHandle | null = null;
    private push: f32[] = [];
    // the previous frame's worldToClip and origin, and whether there is one (else no history: reset)
    private previous: f32[] = [];
    private previousOriginZ = 0.0;
    private hasPrevious = false;
    private ran = false;

    constructor(app: App) {
        this.app = app;
        for (let i = 0; i < PUSH_FLOATS; i++) {
            this.push.push(<f32>0.0);
        }
        for (let i = 0; i < 16; i++) {
            this.previous.push(<f32>0.0);
        }
    }

    /**
     * The NGX objects, the shaders and the binding layout. Throws where DLSS 5 isn't to be had (-dlss5 asked for
     * it): a build without it, another vendor's GPU, an old driver.
     */
    init(shaderFile: string, multisampled: boolean) {
        const app = this.app;
        this.dlss = app.createDlss();
        if (this.dlss.isNull()) {
            throw new Error("-dlss5: DLSS 5 isn't in this build (configure with DONUT_WITH_DLSS and DONUT_WITH_DLSS_NR)");
        }
        this.neuralRendering = app.createDlssNeuralRendering(this.dlss);
        if (this.neuralRendering.isNull()) {
            throw new Error("-dlss5: DLSS 5 isn't available on this system (it needs an NVIDIA RTX GPU and driver 616.92 or newer)");
        }
        this.vs = app.createShader(shaderFile, "guides_vs", ShaderType.Vertex);
        this.ps = app.createShaderWithDefine(shaderFile, "guides_ps", ShaderType.Pixel, "MSAA", multisampled ? "1" : "0");
        const desc = BindingLayoutDesc.create();
        desc.layoutVolatileConstantBuffer(0);
        desc.layoutPushConstants(1, PUSH_FLOATS * 4);
        desc.layoutTextureSRV(3);
        this.layout = app.createBindingLayout(desc, ShaderType.All);
    }

    /** The guides' targets for a frame this size, reading the scene's depth; the network made for the size (throws if it can't be). */
    createTargets(sceneGlobals: BufferHandle, sceneDepth: TextureHandle, width: int, height: int) {
        const app = this.app;
        if (this.neuralRendering.isNull()) {
            return;
        }
        const depth = app.createRenderTargetTexture(width, height, Format.R32_FLOAT, "Dlss5Depth");
        const motion = app.createRenderTargetTexture(width, height, Format.RG16_FLOAT, "Dlss5Motion");
        this.depth = depth;
        this.motion = motion;
        this.framebuffer = app.createFramebufferWithTwoTargets(depth, motion, null);
        this.motionFramebuffer = app.createFramebuffer(motion, null);
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, sceneGlobals);
        setDesc.bindPushConstants(1, PUSH_FLOATS * 4);
        setDesc.bindTextureSRV(3, sceneDepth);
        this.set = app.createBindingSetForLayout(setDesc, this.layout);
        const pipelineDesc = GraphicsPipelineDesc.create(this.vs, this.ps);
        pipelineDesc.addBindingLayout(this.layout);
        pipelineDesc.setDepthState(0, 0, ComparisonFunc.Always);
        pipelineDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        this.pipeline = app.createGraphicsPipelineFromDesc(pipelineDesc, this.framebuffer);
        this.available = this.neuralRendering.init(width, height) != 0;
        if (!this.available) {
            throw new Error(`-dlss5: DLSS 5 can't be made for ${width}x${height}`);
        }
        this.hasPrevious = false;
    }

    /** The guides' single-sampled depth (valid after createTargets). */
    guideDepth(): TextureHandle | null {
        return this.depth;
    }

    releaseTargets() {
        this.app.releaseResources([this.pipeline, this.framebuffer, this.motionFramebuffer, this.depth, this.motion]);
        this.motionFramebuffer = null;
        this.set = new BindingSet(null);
        this.pipeline = null;
        this.framebuffer = null;
        this.depth = null;
        this.motion = null;
    }

    /**
     * Enhances ldr (the tone-mapped image, SRGBA8) in place, after the guides of this frame: worldToClip (by rows,
     * render space), the reversed depth's a and b (depth = b / distance - a), the floating origin's z, and the
     * train's own motion. cut: a new take (no history).
     */
    draw(commandList: CommandList, frame: Frame, ldr: TextureHandle, worldToClip: f32[], a: number, b: number, originZ: number,
        width: int, height: int, cut: boolean, train: TrainRenderer) {
        const pipeline = this.pipeline;
        const depth = this.depth;
        const motion = this.motion;
        const runs = this.enabled && this.available && pipeline != null && depth != null && motion != null;
        if (runs && pipeline && depth && motion) {
            const p = this.push;
            const reset = cut || !this.hasPrevious || !this.ran;
            for (let i = 0; i < 16; i++) {
                p[i] = reset ? worldToClip[i] : this.previous[i];
            }
            p[16] = <f32>a;
            p[17] = <f32>b;
            p[18] = <f32>width;
            p[19] = <f32>height;
            p[20] = <f32>0.0;
            p[21] = <f32>0.0;
            p[22] = <f32>(reset ? 0.0 : originZ - this.previousOriginZ);
            p[23] = <f32>0.0;
            frame.beginDrawToFramebuffer(pipeline, this.framebuffer as FramebufferHandle);
            frame.drawAddBindingSet(this.set);
            frame.drawVerticesWithPushConstants(3, Ref(p[0]), PUSH_FLOATS * 4);
            // (with history: the previous frame placed the train too)
            const motionFramebuffer = this.motionFramebuffer;
            if (!reset && motionFramebuffer) {
                train.drawMotion(frame, motionFramebuffer, this.previous);
            }
            commandList.evaluateDlssNeuralRenderingTextures(this.neuralRendering, ldr, depth, motion, 0.0, 0.0, 1,
                this.intensity, this.toneStrength, this.structureStrength, this.model, this.useAutoMask ? 1 : 0, this.skinStrength,
                reset ? 1 : 0);
            if (this.neuralRendering.isInitialized()) {
                this.evaluations++;
            }
        }
        this.ran = runs;
        for (let i = 0; i < 16; i++) {
            this.previous[i] = worldToClip[i];
        }
        this.previousOriginZ = originZ;
        this.hasPrevious = true;
    }
}
