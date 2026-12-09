// The Golden Line's guides for NVIDIA's networks (DLSS 5 over the tone-mapped image, -dlss5; DLSS Ray Reconstruction
// over the RTX scene, -rtx): the scene's depth single sampled and the camera's motion vectors, from that depth and
// the previous frame's worldToClip (shaders/golden_line_dlss5.hlsl), then the train's own motion over them
// (golden_line_train.ts's drawMotion). In pixels, previous minus current, unjittered, as DLSS takes them. Not part of
// the original page.
//
// Imported with `import { SceneGuides } from "./golden_line_guides";` (from examples/golden_line/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, Frame, GraphicsPipelineDesc } from "../../core/donut";
import { TrainMotionTarget, TrainRenderer } from "./golden_line_train";

// GuidesPush: the previous worldToClip (16), the depth's a, b and the size (4), the jitter and the origin's shift (4).
const PUSH_FLOATS = 24;

/** The depth and motion guides: their targets, their pass, and the previous frame they point back to. */
@final
export class SceneGuides {
    private app: App;
    private shaderFile: string;
    private vs: ShaderHandle | null = null;
    private ps: ShaderHandle | null = null;
    private layout: BindingLayoutHandle | null = null;
    private set: BindingSet = new BindingSet(null);
    private pipeline: GraphicsPipelineHandle | null = null;
    private depthTexture: TextureHandle | null = null;
    private motionTexture: TextureHandle | null = null;
    private framebuffer: FramebufferHandle | null = null;
    // the motion vectors alone: what the train's own motion is drawn into (golden_line_train.ts's drawMotion)
    motionFramebuffer: FramebufferHandle | null = null;
    // the train motion pass's pipelines into this set's motion vectors, and the frames it drew the train in (-test's
    // check: a frame counts only if draws were made through this set's own pipelines)
    private trainMotion: TrainMotionTarget = new TrainMotionTarget();
    trainMotionDraws: int = 0;
    private push: f32[] = [];
    // the previous frame's worldToClip (unjittered) and origin, and whether there is one (else no history: reset)
    private previous: f32[] = [];
    private previousOriginZ = 0.0;
    private hasPrevious = false;
    // (-rtx's portable path) the motion with its view Z change, NRD's 2.5D motion (RGBA16F; else DLSS's RG16F)
    viewZMotion = false;

    constructor(app: App, shaderFile: string) {
        this.app = app;
        this.shaderFile = shaderFile;
        for (let i = 0; i < PUSH_FLOATS; i++) {
            this.push.push(<f32>0.0);
        }
        for (let i = 0; i < 16; i++) {
            this.previous.push(<f32>0.0);
        }
    }

    /** The shaders (reading the scene's depth multisampled or not) and the binding layout. */
    init(multisampled: boolean) {
        const app = this.app;
        this.vs = app.createShader(this.shaderFile, "guides_vs", ShaderType.Vertex);
        this.ps = app.createShaderWithDefine(this.shaderFile, "guides_ps", ShaderType.Pixel, "MSAA", multisampled ? "1" : "0");
        const desc = BindingLayoutDesc.create();
        desc.layoutVolatileConstantBuffer(0);
        desc.layoutPushConstants(1, PUSH_FLOATS * 4);
        desc.layoutTextureSRV(3);
        this.layout = app.createBindingLayout(desc, ShaderType.All);
    }

    /** The guides' targets for a frame this size, reading the scene's depth; the train's motion pass into them. */
    createTargets(sceneGlobals: BufferHandle, sceneDepth: TextureHandle, width: int, height: int, train: TrainRenderer) {
        const app = this.app;
        const depth = app.createRenderTargetTexture(width, height, Format.R32_FLOAT, "GuideDepth");
        // (a UAV too: NRD's ReBLUR binds its motion input, IN_MV, as a read-write texture in its temporal stabilization,
        // though it only reads it)
        const motion = app.createRenderTargetUAVTexture(width, height, this.viewZMotion ? Format.RGBA16_FLOAT : Format.RG16_FLOAT,
            "GuideMotion");
        this.depthTexture = depth;
        this.motionTexture = motion;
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
        this.trainMotion = train.createMotionTarget(this.motionFramebuffer as FramebufferHandle, sceneGlobals, depth);
        this.hasPrevious = false;
    }

    releaseTargets(train: TrainRenderer) {
        train.releaseMotionTarget(this.trainMotion);
        this.app.releaseBindingSets([this.set]);
        this.app.releaseResources([this.pipeline, this.framebuffer, this.motionFramebuffer, this.depthTexture, this.motionTexture]);
        this.motionFramebuffer = null;
        this.set = new BindingSet(null);
        this.pipeline = null;
        this.framebuffer = null;
        this.depthTexture = null;
        this.motionTexture = null;
    }

    /** The single-sampled depth (valid after createTargets). */
    depth(): TextureHandle | null {
        return this.depthTexture;
    }

    /** The motion vectors (valid after createTargets). */
    motion(): TextureHandle | null {
        return this.motionTexture;
    }

    /**
     * This frame's guides: worldToClip (by rows, render space, unjittered), the reversed depth's a and b (depth =
     * b / distance - a), the floating origin's z, the frame's size and the jitter its projection was drawn with
     * (pixels), and the train's own motion. cut: a new take. True if there is no history (reset).
     */
    draw(frame: Frame, worldToClip: f32[], a: number, b: number, originZ: number, width: int, height: int, jitterX: number,
        jitterY: number, cut: boolean, train: TrainRenderer): boolean {
        const reset = cut || !this.hasPrevious;
        const pipeline = this.pipeline;
        if (pipeline) {
            const p = this.push;
            for (let i = 0; i < 16; i++) {
                p[i] = reset ? worldToClip[i] : this.previous[i];
            }
            p[16] = <f32>a;
            p[17] = <f32>b;
            p[18] = <f32>width;
            p[19] = <f32>height;
            p[20] = <f32>jitterX;
            p[21] = <f32>jitterY;
            p[22] = <f32>(reset ? 0.0 : originZ - this.previousOriginZ);
            p[23] = <f32>0.0;
            frame.beginDrawToFramebuffer(pipeline, this.framebuffer as FramebufferHandle);
            frame.drawAddBindingSet(this.set);
            frame.drawVerticesWithPushConstants(3, Ref(p[0]), PUSH_FLOATS * 4);
            // (with history: the previous frame placed the train too)
            const motionFramebuffer = this.motionFramebuffer;
            if (!reset && motionFramebuffer) {
                if (train.drawMotion(frame, this.trainMotion, motionFramebuffer, this.previous, jitterX, jitterY) > 0) {
                    this.trainMotionDraws++;
                }
            }
        }
        this.remember(worldToClip, originZ);
        return reset;
    }

    /** A frame not drawn: still the one the next frame's motion points back to. */
    remember(worldToClip: f32[], originZ: number) {
        for (let i = 0; i < 16; i++) {
            this.previous[i] = worldToClip[i];
        }
        this.previousOriginZ = originZ;
        this.hasPrevious = true;
    }
}
