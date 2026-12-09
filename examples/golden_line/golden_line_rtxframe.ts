// The Golden Line's RTX showcase (-rtx; not part of the original page): the frame DLSS Ray Reconstruction makes of the
// scene. The scene's two guide targets (albedo and metalness; normal and roughness, written by the lit shaders'
// GL_RTX entries, shaders/golden_line_guides.hlsli), the albedo pass that splits them into DLSS-RR's diffuse and
// specular albedo (shaders/golden_line_rtxframe.hlsl), the projection's jitter, and DLSS-RR's evaluation into a
// display-size output the bloom and the tone map read, and the scene's depth at that size, which the steam, the birds
// and the motes drawn over the output test against. See docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md.
//
// On -rtx's portable path (fsr; docs/superpowers/specs/2026-12-09-golden-line-rtx-amd-design.md) AMD FSR upscales the
// scene instead (core/fsr.cpp), and NRD (core/nrd.cpp) denoises the sun's shadow: the guide targets are still written (the views of -rtxView show them),
// the jitter's sequence is FSR's length, and the rest (the render size, the output, the depth brought up) is the same.
//
// Imported with `import { RtxFrame } from "./golden_line_rtxframe";` (from examples/golden_line/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Dlss, DlssNeuralRendering, DlssRayReconstruction, Frame, GraphicsPipelineDesc }
    from "../../core/donut";
import { Fsr } from "../../core/fsr";
import { Nrd } from "../../core/nrd";

// the jitter's sequence: Halton (2, 3), this many phases
const JITTER_PHASES: int = 32;
// DLSS-RR's render preset: NGX's default for the quality
const RR_PRESET: int = 0;
// FSR's quality modes for NGX's qualities (index): 0 performance, 1 balanced, 2 quality, 3 ultra performance, 4 (none),
// 5 DLAA as native AA
const FSR_MODES: int[] = [3, 2, 1, 4, -1, 0];

// The radical inverse of index in base: the Halton sequence's index-th value (index from 1).
function halton(index: int, base: int): number {
    let f = 1.0;
    let r = 0.0;
    let i = index;
    while (i > 0) {
        f = f / base;
        r = r + f * (i % base);
        i = Math.floor(i / base);
    }
    return r;
}

/** DLSS Ray Reconstruction over the RTX scene: its guides, its jitter and its output. */
@final
// the sun ray's distance where it reached the sun (golden_line_shadow.hlsli's RTX_SUN_MISS)
const RTX_SUN_MISS = 65504.0;
// NRD's denoisers, by their bits in core/nrd's masks
const NRD_SIGMA_SHADOW: int = 1;

export class RtxFrame {
    private app: App;
    private dlss: Dlss = new Dlss(null);
    private rayReconstruction: DlssRayReconstruction = new DlssRayReconstruction(null);
    // NGX's quality (0 performance, 1 balanced, 2 quality, 3 ultra performance, 4 ultra quality, 5 DLAA; before
    // createTargets, then setQuality)
    quality: int = 2;
    // a quality set since the targets were made: they're to be made again
    qualityChanged = false;
    // the scene's size (DLSS-RR's input) and the output's
    renderWidth: int = 0;
    renderHeight: int = 0;
    outputWidth: int = 0;
    outputHeight: int = 0;
    // -test's checks: the frames it ran, and the times its history was reset
    evaluations: int = 0;
    resets: int = 0;
    // AMD FSR in DLSS-RR's place (before init; -rtx's portable path), and the FSR version asked for (-rtxFsr <n>: the
    // newest offered whose name is "FSR <n>..."; 0: the loader's default, falling back to FSR 3 where it can't run)
    fsr = false;
    fsrVersion: int = 0;
    // on Vulkan (before init: FSR's DLLs' names in its errors)
    vulkan = false;
    private upscaler: Fsr = new Fsr(null);
    // (the portable path) NRD's SIGMA, which denoises the sun's shadow: made with the targets, at the render size
    private denoiser: Nrd = new Nrd(null);
    private fsrVersionIndex: int = -1;
    private jitterPhases: int = JITTER_PHASES;

    private albedoCS: ShaderHandle | null = null;
    private albedoLayout: BindingLayoutHandle | null = null;
    private albedoSet: BindingSet = new BindingSet(null);
    private albedoPipeline: ComputePipelineHandle | null = null;
    private albedoMetal: TextureHandle | null = null;
    private normalRoughness: TextureHandle | null = null;
    private diffuseAlbedo: TextureHandle | null = null;
    private specularAlbedo: TextureHandle | null = null;
    private outputTexture: TextureHandle | null = null;
    // (the portable path) the lit shaders' sun's direct light and its ray's distance with the depth of the surface that
    // wrote them (golden_line_guides.hlsli's rtxp entries), and the composite that puts the light back, which FSR reads
    private directTexture: TextureHandle | null = null;
    private sunTexture: TextureHandle | null = null;
    private compositeTarget: TextureHandle | null = null;
    private compositeCS: ShaderHandle | null = null;
    private compositeLayout: BindingLayoutHandle | null = null;
    private compositeSet: BindingSet = new BindingSet(null);
    private compositePipeline: ComputePipelineHandle | null = null;
    // composites made, for the log
    composites: int = 0;
    // the output's depth (reversed, cleared by the upsampling) and the framebuffer of the two
    private displayDepthTexture: TextureHandle | null = null;
    private display: FramebufferHandle | null = null;
    private depthVS: ShaderHandle | null = null;
    private depthPS: ShaderHandle | null = null;
    private depthLayout: BindingLayoutHandle | null = null;
    private depthSet: BindingSet = new BindingSet(null);
    private depthPipeline: GraphicsPipelineHandle | null = null;
    private depthPush: f32[] = [<f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0];
    // this frame's jitter (jitter()), in render pixels
    jitterX = 0.0;
    jitterY = 0.0;

    constructor(app: App) {
        this.app = app;
    }

    /**
     * The upscaler (DLSS-RR's NGX objects, or FSR) and the albedo and depth passes. Throws where it can't run (-rtx needs
     * it), or has no such quality.
     */
    init() {
        const app = this.app;
        if (this.fsr) {
            this.initFsr();
        } else {
            this.initDlss();
        }
        if (this.fsr) {
            this.compositeCS = app.createShader("golden_line_rtxp.hlsl", "rtxp_composite_cs", ShaderType.Compute);
            const compositeDesc = BindingLayoutDesc.create();
            compositeDesc.layoutTextureSRV(0);
            compositeDesc.layoutTextureSRV(1);
            compositeDesc.layoutTextureSRV(2);
            compositeDesc.layoutTextureSRV(3);
            compositeDesc.layoutTextureUAV(0);
            this.compositeLayout = app.createBindingLayout(compositeDesc, ShaderType.Compute);
            this.compositePipeline = app.createComputePipelineWithLayout(this.compositeCS as ShaderHandle, this.compositeLayout as BindingLayoutHandle);
        }
        this.albedoCS = app.createShader("golden_line_rtxframe.hlsl", "albedo_cs", ShaderType.Compute);
        const desc = BindingLayoutDesc.create();
        desc.layoutVolatileConstantBuffer(0);
        desc.layoutTextureSRV(0);
        desc.layoutTextureSRV(1);
        desc.layoutTextureUAV(0);
        desc.layoutTextureUAV(1);
        this.albedoLayout = app.createBindingLayout(desc, ShaderType.Compute);
        this.albedoPipeline = app.createComputePipelineWithLayout(this.albedoCS as ShaderHandle, this.albedoLayout as BindingLayoutHandle);
        this.depthVS = app.createShaderWithDefine("golden_line_rtxframe.hlsl", "depth_vs", ShaderType.Vertex, "RTX_DEPTH", "1");
        this.depthPS = app.createShaderWithDefine("golden_line_rtxframe.hlsl", "depth_ps", ShaderType.Pixel, "RTX_DEPTH", "1");
        const depthDesc = BindingLayoutDesc.create();
        depthDesc.layoutPushConstants(1, 16);
        depthDesc.layoutTextureSRV(0);
        this.depthLayout = app.createBindingLayout(depthDesc, ShaderType.All);
    }

    /** The NGX objects. Throws where DLSS-RR can't run (-rtx needs it), or has no such quality. */
    private initDlss() {
        const app = this.app;
        if (!RtxFrame.hasQuality(this.quality)) {
            throw new Error(`-rtxQuality: DLSS Ray Reconstruction has no quality ${this.quality} (0 performance, 1 balanced, 2 quality, 3 ultra performance, 5 DLAA)`);
        }
        this.dlss = app.createDlss();
        if (!this.dlss.isNull()) {
            this.rayReconstruction = app.createDlssRayReconstruction(this.dlss);
        }
        if (this.dlss.isNull() || this.rayReconstruction.isNull()) {
            throw new Error("-rtx: DLSS Ray Reconstruction isn't available (a DLSS build, an RTX GPU, nvngx_dlssd.dll beside the executable)");
        }
    }

    /** FSR's loader and the version asked for. Throws where FSR can't run, or hasn't the version or the quality. */
    private initFsr() {
        if (!RtxFrame.hasQuality(this.quality)) {
            throw new Error(`-rtxQuality: FSR has no quality ${this.quality} (0 performance, 1 balanced, 2 quality, 3 ultra performance, 5 native AA)`);
        }
        const upscaler = Fsr.create(this.app.getNvrhiDevice());
        if (upscaler.isNull()) {
            const api = this.vulkan ? "vk" : "dx12";
            throw new Error(`-rtx: AMD FSR isn't available: amd_fidelityfx_loader_${api}.dll and amd_fidelityfx_upscaler_${api}.dll beside the executable, with the Visual C++ runtime (see the log's FSR warning)`);
        }
        this.upscaler = upscaler;
        if (this.fsrVersion > 0) {
            this.fsrVersionIndex = this.versionIndex(this.fsrVersion);
            if (this.fsrVersionIndex < 0) {
                throw new Error(`-rtxFsr: no FSR ${this.fsrVersion} upscaler here (offered: ${this.versionNames()})`);
            }
        }
    }

    /** The first (newest) version offered whose number is <major>.x ("3.1.6", or "FSR 3.1.6"), or -1. */
    private versionIndex(major: int): int {
        const count = this.upscaler.getVersionCount();
        for (let i = 0; i < count; i++) {
            const name = this.upscaler.getVersionName(i);
            if (name.startsWith(`${major}.`) || name.startsWith(`FSR ${major}.`)) {
                return i;
            }
        }
        return -1;
    }

    /** The versions offered, for the errors. */
    private versionNames(): string {
        let names = "";
        const count = this.upscaler.getVersionCount();
        for (let i = 0; i < count; i++) {
            names = names + (i > 0 ? ", " : "") + this.upscaler.getVersionName(i);
        }
        return names;
    }

    /** The upscaler, for the log: "DLSS-RR", or the FSR version running ("FSR 3.1.6"). */
    upscalerName(): string {
        if (!this.fsr) {
            return "DLSS-RR";
        }
        const name = this.upscaler.getActiveVersion();
        return name.startsWith("FSR") ? name : `FSR ${name}`;
    }

    /** Frees FSR's loader and context (before the app; nothing for DLSS-RR, which the app's NGX frees). */
    destroy() {
        if (!this.denoiser.isNull()) {
            this.denoiser.destroy();
            this.denoiser = new Nrd(null);
        }
        if (!this.upscaler.isNull()) {
            this.upscaler.destroy();
            this.upscaler = new Fsr(null);
        }
    }

    /** DLSS 5 (-dlss5) from this NGX instance, as rtxpt shares one: null where it isn't to be had. */
    createNeuralRendering(): DlssNeuralRendering {
        return this.app.createDlssNeuralRendering(this.dlss);
    }

    /**
     * The targets for an output this size, the scene drawn at DLSS-RR's render size for the quality; DLSS-RR made for
     * the two (throws if it can't be).
     */
    createTargets(sceneGlobals: BufferHandle, width: int, height: int) {
        const app = this.app;
        this.outputWidth = width;
        this.outputHeight = height;
        // (NGX's or FSR's render size for the quality: width | height << 16; the output's where it has none)
        const size = this.fsr ? this.upscaler.getRenderSize(width, height, FSR_MODES[this.quality])
            : app.getDlssOptimalRenderSize(this.dlss, width, height, this.quality);
        const renderWidth: int = size % 65536;
        const renderHeight: int = (size - renderWidth) / 65536;
        this.renderWidth = renderWidth > 0 && renderHeight > 0 ? renderWidth : width;
        this.renderHeight = renderWidth > 0 && renderHeight > 0 ? renderHeight : height;
        this.qualityChanged = false;
        const w = this.renderWidth;
        const h = this.renderHeight;
        const albedoMetal = app.createRenderTargetTexture(w, h, Format.RGBA8_UNORM, "RtxAlbedoMetal");
        const normalRoughness = app.createRenderTargetTexture(w, h, Format.RGBA16_FLOAT, "RtxNormalRoughness");
        const diffuseAlbedo = app.createUAVTextureWithFormat(w, h, Format.RGBA16_FLOAT, "RtxDiffuseAlbedo");
        const specularAlbedo = app.createUAVTextureWithFormat(w, h, Format.RGBA16_FLOAT, "RtxSpecularAlbedo");
        this.albedoMetal = albedoMetal;
        this.normalRoughness = normalRoughness;
        if (this.fsr) {
            this.directTexture = app.createRenderTargetTexture(w, h, Format.RGBA16_FLOAT, "RtxDirect");
            this.sunTexture = app.createRenderTargetTexture(w, h, Format.RG32_FLOAT, "RtxSun");
            this.compositeTarget = app.createUAVTextureWithFormat(w, h, Format.RGBA16_FLOAT, "RtxComposite");
        }
        this.diffuseAlbedo = diffuseAlbedo;
        this.specularAlbedo = specularAlbedo;
        const output = app.createRenderTargetUAVTexture(width, height, Format.RGBA16_FLOAT, "RtxOutput");
        this.outputTexture = output;
        const displayDepth = app.createDepthTexture(width, height, Format.D32, 0.0, "RtxDisplayDepth");
        this.displayDepthTexture = displayDepth;
        const display = app.createFramebuffer(output, displayDepth);
        this.display = display;
        const depthDesc = GraphicsPipelineDesc.create(this.depthVS, this.depthPS);
        depthDesc.addBindingLayout(this.depthLayout);
        depthDesc.setDepthState(1, 1, ComparisonFunc.Always);
        depthDesc.setRasterState(CullMode.None, FillMode.Solid, 0);
        depthDesc.setColorWriteMask(ColorMask.None);
        this.depthPipeline = app.createGraphicsPipelineFromDesc(depthDesc, display);
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, sceneGlobals);
        setDesc.bindTextureSRV(0, albedoMetal);
        setDesc.bindTextureSRV(1, normalRoughness);
        setDesc.bindTextureUAV(0, diffuseAlbedo);
        setDesc.bindTextureUAV(1, specularAlbedo);
        this.albedoSet = app.createBindingSetForLayout(setDesc, this.albedoLayout);
        if (this.fsr) {
            this.createFsrContext(w, h, width, height);
            this.createDenoiser(w, h);
        } else if (this.rayReconstruction.init(w, h, width, height, this.quality, RR_PRESET) == 0) {
            throw new Error(`-rtx: DLSS Ray Reconstruction can't be made for ${w}x${h} into ${width}x${height}`);
        }
    }

    /**
     * FSR's context for w x h into width x height: the version asked for, else the loader's default; where that can't be
     * made, FSR 3 (FSR 4's ML upscaler runs on AMD's GPUs only), said in the log. Throws if none can. Its jitter's length.
     */
    private createFsrContext(w: int, h: int, width: int, height: int) {
        const upscaler = this.upscaler;
        if (upscaler.createContext(w, h, width, height, this.fsrVersionIndex) == 0) {
            const fsr3 = this.versionIndex(3);
            if (this.fsrVersion > 0 || fsr3 < 0 || upscaler.createContext(w, h, width, height, fsr3) == 0) {
                throw new Error(`-rtx: FSR can't be made for ${w}x${h} into ${width}x${height} (offered: ${this.versionNames()})`);
            }
            console.log("RTX: FSR 4 can't run here, FSR 3 instead");
            this.fsrVersionIndex = fsr3;
        }
        this.jitterPhases = Math.max(upscaler.getJitterPhaseCount(w, width), 1);
        console.log(`RTX: FSR upscaler ${this.upscalerName()} ${w}x${h} -> ${width}x${height}, ${this.jitterPhases} jitter phases (offered: ${this.versionNames()})`);
    }

    /** NRD's SIGMA at w x h (made the first time, its textures made again after): throws where NRD can't be made. */
    private createDenoiser(w: int, h: int) {
        if (this.denoiser.isNull()) {
            const denoiser = Nrd.create(this.app.getNvrhiDevice(), NRD_SIGMA_SHADOW, w, h);
            if (denoiser.isNull()) {
                const api = this.vulkan ? "spirv" : "dxil";
                throw new Error(`-rtx: NRD isn't available (shaders/nrd/${api} beside the executable; see the log's NRD line)`);
            }
            this.denoiser = denoiser;
        } else if (this.denoiser.resize(w, h) == 0) {
            throw new Error(`-rtx: NRD's textures can't be made for ${w}x${h}`);
        }
        console.log(`RTX: NRD ${this.denoiser.getVersion()} SIGMA ${w}x${h}`);
    }

    /** Whether DLSS-RR has a quality (NGX's values): all but ultra quality (4), which NGX gives no render size for. */
    static hasQuality(quality: int): boolean {
        return quality >= 0 && quality <= 5 && quality != 4;
    }

    /** A new quality (as above): the targets are made again for it before the next frame (qualityChanged). */
    setQuality(quality: int) {
        if (RtxFrame.hasQuality(quality) && quality != this.quality) {
            this.quality = quality;
            this.qualityChanged = true;
        }
    }

    releaseTargets() {
        // (the binding sets too: each holds its textures)
        this.app.releaseBindingSets([this.albedoSet, this.depthSet, this.compositeSet]);
        this.app.releaseResources([this.depthPipeline, this.display, this.displayDepthTexture, this.albedoMetal, this.normalRoughness,
            this.diffuseAlbedo, this.specularAlbedo, this.outputTexture, this.directTexture, this.sunTexture, this.compositeTarget]);
        this.compositeSet = new BindingSet(null);
        this.directTexture = null;
        this.sunTexture = null;
        this.compositeTarget = null;
        this.albedoSet = new BindingSet(null);
        this.depthSet = new BindingSet(null);
        this.depthPipeline = null;
        this.display = null;
        this.displayDepthTexture = null;
        this.albedoMetal = null;
        this.normalRoughness = null;
        this.diffuseAlbedo = null;
        this.specularAlbedo = null;
        this.outputTexture = null;
    }

    /**
     * Frame frame's jitter into jitterX and jitterY, in render pixels (-0.5..0.5): Halton (2, 3) over JITTER_PHASES phases
     * (FSR's: the length it asks for).
     */
    jitter(frame: int) {
        const index = frame % this.jitterPhases + 1;
        this.jitterX = halton(index, 2) - 0.5;
        this.jitterY = halton(index, 3) - 0.5;
    }

    /**
     * The guide targets the lit shaders write: [albedo and metalness, normal and roughness], and on the portable path the
     * sun's direct light and its ray's [distance, surface depth] (valid after createTargets).
     */
    guideTargets(): TextureHandle[] {
        if (this.fsr) {
            return [this.albedoMetal as TextureHandle, this.normalRoughness as TextureHandle, this.directTexture as TextureHandle,
                this.sunTexture as TextureHandle];
        }
        return [this.albedoMetal as TextureHandle, this.normalRoughness as TextureHandle];
    }

    /** DLSS-RR's output, the output's size (valid after createTargets). */
    output(): TextureHandle {
        return this.outputTexture as TextureHandle;
    }

    /** DLSS-RR's output with the output's depth: what the steam, the birds and the motes draw into (valid after createTargets). */
    displayFramebuffer(): FramebufferHandle {
        return this.display as FramebufferHandle;
    }

    /** The output's depth (reversed; valid after createTargets). */
    displayDepth(): TextureHandle {
        return this.displayDepthTexture as TextureHandle;
    }

    /**
     * The scene's depth (renderDepth: single sampled, the render size; the same texture every frame until the
     * targets are made again) at the output's size: the nearest scene pixel's, into displayDepth().
     */
    upsampleDepth(frame: Frame, renderDepth: TextureHandle) {
        const pipeline = this.depthPipeline;
        const display = this.display;
        if (!pipeline || !display) {
            return;
        }
        if (this.depthSet.isNull()) {
            const setDesc = BindingSetDesc.create();
            setDesc.bindPushConstants(1, 16);
            setDesc.bindTextureSRV(0, renderDepth);
            this.depthSet = this.app.createBindingSetForLayout(setDesc, this.depthLayout);
        }
        this.depthPush[0] = <f32>(this.renderWidth / this.outputWidth);
        this.depthPush[1] = <f32>(this.renderHeight / this.outputHeight);
        this.depthPush[2] = <f32>this.jitterX;
        this.depthPush[3] = <f32>this.jitterY;
        frame.beginDrawToFramebuffer(pipeline, display);
        frame.drawAddBindingSet(this.depthSet);
        frame.drawVerticesWithPushConstants(3, Ref(this.depthPush[0]), 16);
    }

    /** Clears the guide targets to what the sky leaves: albedo (1, 1, 1), not metal; the normal up, rough. */
    clearGuides(commandList: CommandList) {
        const albedoMetal = this.albedoMetal;
        const normalRoughness = this.normalRoughness;
        if (albedoMetal && normalRoughness) {
            commandList.clearTextureFloat(albedoMetal, 1.0, 1.0, 1.0, 0.0);
            commandList.clearTextureFloat(normalRoughness, 0.0, 1.0, 0.0, 1.0);
        }
        // (the portable path: no direct light, no sun ray, a depth no surface writes)
        const direct = this.directTexture;
        const sun = this.sunTexture;
        if (direct && sun) {
            commandList.clearTextureFloat(direct, 0.0, 0.0, 0.0, 0.0);
            commandList.clearTextureFloat(sun, RTX_SUN_MISS, -1.0, 0.0, 0.0);
        }
    }

    /**
     * Denoises, anti-aliases and upscales color (the scene's HDR image) into output(), guided by depth (reversed) and
     * motion (pixels, previous minus current, unjittered), the view's worldToView and unjittered viewToClip (Donut's
     * row-vector matrices, 16 floats each), and the jitter the scene was drawn with. reset: no history. FSR's: the camera's
     * near and far planes, its vertical field of view (radians) and the frame's time (ms).
     */
    evaluate(commandList: CommandList, color: TextureHandle, depth: TextureHandle, motion: TextureHandle, worldToView: f32[],
        viewToClip: f32[], jitterX: number, jitterY: number, reset: boolean, cameraNear: number, cameraFar: number, fovY: number,
        frameMs: number) {
        if (this.fsr) {
            const output = this.outputTexture;
            const composite = this.compositeTarget;
            const compositePipeline = this.compositePipeline;
            if (!output || !composite || !compositePipeline) {
                return;
            }
            // the sun's direct light put back, times its shadow (the scene's colour and depth: the same textures every
            // frame until the targets are made again)
            if (this.compositeSet.isNull()) {
                const setDesc = BindingSetDesc.create();
                setDesc.bindTextureSRV(0, color);
                setDesc.bindTextureSRV(1, this.directTexture as TextureHandle);
                setDesc.bindTextureSRV(2, this.sunTexture as TextureHandle);
                setDesc.bindTextureSRV(3, depth);
                setDesc.bindTextureUAV(0, composite);
                this.compositeSet = this.app.createBindingSetForLayout(setDesc, this.compositeLayout);
            }
            commandList.dispatch(compositePipeline, this.compositeSet, Math.floor((this.renderWidth + 7) / 8), Math.floor((this.renderHeight + 7) / 8), 1);
            this.composites++;
            if (this.upscaler.dispatch(commandList.handle, composite, depth, motion, output, jitterX, jitterY, this.renderWidth,
                this.renderHeight, frameMs, cameraNear, cameraFar, fovY, reset ? 1 : 0) == 0) {
                throw new Error("-rtx: FSR's dispatch failed");
            }
            this.evaluations++;
            if (reset) {
                this.resets++;
            }
            return;
        }
        const albedoPipeline = this.albedoPipeline;
        const normalRoughness = this.normalRoughness;
        const diffuseAlbedo = this.diffuseAlbedo;
        const specularAlbedo = this.specularAlbedo;
        const output = this.outputTexture;
        if (!albedoPipeline || !normalRoughness || !diffuseAlbedo || !specularAlbedo || !output) {
            return;
        }
        commandList.dispatch(albedoPipeline, this.albedoSet, Math.floor((this.renderWidth + 7) / 8), Math.floor((this.renderHeight + 7) / 8), 1);
        // (the specular motion: the surfaces' own, as DLSS-RR's default without reflection motion)
        commandList.evaluateDlssRayReconstruction(this.rayReconstruction, color, output, depth, motion, diffuseAlbedo, specularAlbedo,
            normalRoughness, motion, Ref(worldToView[0]), Ref(viewToClip[0]), jitterX, jitterY, reset ? 1 : 0);
        // (-rtx asked for it: a failed evaluation is an error, not a stale frame)
        if (!this.rayReconstruction.isInitialized()) {
            throw new Error("-rtx: DLSS Ray Reconstruction's evaluation failed (see the log's NGX warning)");
        }
        this.evaluations++;
        if (reset) {
            this.resets++;
        }
    }
}
