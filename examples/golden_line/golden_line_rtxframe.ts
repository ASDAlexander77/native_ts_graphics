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
import { NrdView } from "../../core/nrd_view";
import { RTX_SUN_RADIUS } from "./golden_line_shadows";
import { GpuProfile, PROFILE_NRD } from "./golden_line_profile";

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

// the sun ray's distance where it reached the sun (golden_line_shadow.hlsli's RTX_SUN_MISS)
const RTX_SUN_MISS = 65504.0;
// NRD's denoisers, by their bits in core/nrd's masks
const NRD_SIGMA_SHADOW: int = 1;
// NRD's slots (nrd::ResourceType in NRD 4.18.0's Include/NRDDescs.h; core/nrd.cpp asserts them)
const NRD_IN_MV: int = 0;
const NRD_IN_NORMAL_ROUGHNESS: int = 1;
const NRD_IN_VIEWZ: int = 2;
const NRD_IN_PENUMBRA: int = 15;
const NRD_OUT_SHADOW_TRANSLUCENCY: int = 27;
const NRD_IN_DIFF_RADIANCE_HITDIST: int = 6;
const NRD_IN_SPEC_RADIANCE_HITDIST: int = 7;
const NRD_OUT_DIFF_RADIANCE_HITDIST: int = 18;
const NRD_OUT_SPEC_RADIANCE_HITDIST: int = 19;
const NRD_REBLUR_DIFFUSE_SPECULAR: int = 2;
// ReBLUR's hit distance normalization (NRD's ReblurHitDistanceParameters defaults: A, B, C), set on NRD and used by the
// prep's REBLUR_FrontEnd_GetNormHitDist alike
const REBLUR_HIT_A = 3.0;
const REBLUR_HIT_B = 0.1;
const REBLUR_HIT_C = 20.0;
// ReBLUR's history by default (-rtxReblurFrames), NRD's own default
export const REBLUR_FRAMES: int = 30;

/** DLSS Ray Reconstruction over the RTX scene: its guides, its jitter and its output. */
@final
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
    private denoiserView: NrdView = new NrdView();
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
    // (the portable path) the lit shaders' signals: the sun's direct light, the rays' distances with the depth of the
    // surface that wrote them (RGBA32F: the sun's, the depth, the lighting's, the reflection's), the lighting and the
    // reflection rays' light (golden_line_guides.hlsli's rtxp entries); and the composite that puts them back, which FSR
    // reads
    private directTexture: TextureHandle | null = null;
    private sunTexture: TextureHandle | null = null;
    private diffuseSignal: TextureHandle | null = null;
    private specularSignal: TextureHandle | null = null;
    private compositeTarget: TextureHandle | null = null;
    private compositeCS: ShaderHandle | null = null;
    private compositeLayout: BindingLayoutHandle | null = null;
    private compositeSet: BindingSet = new BindingSet(null);
    private compositePipeline: ComputePipelineHandle | null = null;
    // composites made, for the log
    composites: int = 0;
    // (the portable path) SIGMA denoises the sun's shadow (-rtxSigma 0: the composite takes the rays' raw visibility)
    sigma = true;
    // (the portable path) ReBLUR denoises the lighting and the reflection rays' light (-rtxReblur 0: their raw light)
    reblur = true;
    // (the portable path, -rtxView 6) the composite writes the lighting and reflection rays' light alone; (-rtxView 7)
    // ReBLUR's history length instead
    indirectView = false;
    historyView = false;
    // ReBLUR's budget (-rtxReblurFrames, -rtxNrdPrepass)
    reblurFrames: int = REBLUR_FRAMES;
    reblurPrepass = true;
    // NRD's denoises (SIGMA's, ReBLUR's or both) and their history's restarts, for the log
    denoises: int = 0;
    denoiseResets: int = 0;
    // the direction to the sun this frame (setSun), SIGMA's light
    private sun: number[] = [0.0, 1.0, 0.0];
    // NRD's inputs (the prep pass packs them from the guides) and SIGMA's output
    private nrdNormalRoughness: TextureHandle | null = null;
    private nrdViewZ: TextureHandle | null = null;
    private nrdPenumbra: TextureHandle | null = null;
    private nrdShadow: TextureHandle | null = null;
    private prepCS: ShaderHandle | null = null;
    private prepLayout: BindingLayoutHandle | null = null;
    private prepSet: BindingSet = new BindingSet(null);
    private prepPipeline: ComputePipelineHandle | null = null;
    private prepPush: f32[] = [<f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0,
        <f32>0.0, <f32>0.0];
    private sigmaCompositeCS: ShaderHandle | null = null;
    private sigmaCompositeLayout: BindingLayoutHandle | null = null;
    private sigmaCompositeSet: BindingSet = new BindingSet(null);
    private sigmaCompositePipeline: ComputePipelineHandle | null = null;
    // ReBLUR's inputs (the lighting and reflection rays' light, demodulated, with their hit distances) and outputs
    private nrdDiffuseIn: TextureHandle | null = null;
    private nrdSpecularIn: TextureHandle | null = null;
    private nrdDiffuseOut: TextureHandle | null = null;
    private nrdSpecularOut: TextureHandle | null = null;
    // the composite's: SIGMA's shadow, ReBLUR's light (1) or the raw ones (0)
    private compositePush: f32[] = [<f32>0.0, <f32>0.0, <f32>0.0, <f32>0.0];
    // the floating origin's z NRD's previous view was in (NaN: none yet)
    private nrdOriginZ = NaN;
    // the floating origin's steps passed to NRD (-test: golden_line.rtxp_reblur_origin's check)
    originSteps: int = 0;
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
            this.compositeCS = this.indirectView
                ? app.createShaderWithDefine("golden_line_rtxp.hlsl", "rtxp_indirect_cs", ShaderType.Compute, "RTXP_VIEW_INDIRECT", "1")
                : app.createShader("golden_line_rtxp.hlsl", "rtxp_composite_cs", ShaderType.Compute);
            const compositeDesc = BindingLayoutDesc.create();
            compositeDesc.layoutTextureSRV(0);
            compositeDesc.layoutTextureSRV(1);
            compositeDesc.layoutTextureSRV(2);
            compositeDesc.layoutTextureSRV(3);
            compositeDesc.layoutTextureSRV(5);
            compositeDesc.layoutTextureSRV(6);
            compositeDesc.layoutTextureUAV(0);
            this.compositeLayout = app.createBindingLayout(compositeDesc, ShaderType.Compute);
            this.compositePipeline = app.createComputePipelineWithLayout(this.compositeCS as ShaderHandle, this.compositeLayout as BindingLayoutHandle);
            if (this.sigma || this.reblur) {
                this.initSigma();
            }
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
            this.sunTexture = app.createRenderTargetTexture(w, h, Format.RGBA32_FLOAT, "RtxRays");
            this.diffuseSignal = app.createRenderTargetTexture(w, h, Format.RGBA16_FLOAT, "RtxDiffuse");
            this.specularSignal = app.createRenderTargetTexture(w, h, Format.RGBA16_FLOAT, "RtxSpecular");
            this.compositeTarget = app.createUAVTextureWithFormat(w, h, Format.RGBA16_FLOAT, "RtxComposite");
            if (this.sigma || this.reblur) {
                this.nrdDiffuseIn = app.createUAVTextureWithFormat(w, h, Format.RGBA16_FLOAT, "NrdDiffuseIn");
                this.nrdSpecularIn = app.createUAVTextureWithFormat(w, h, Format.RGBA16_FLOAT, "NrdSpecularIn");
                this.nrdDiffuseOut = app.createUAVTextureWithFormat(w, h, Format.RGBA16_FLOAT, "NrdDiffuseOut");
                this.nrdSpecularOut = app.createUAVTextureWithFormat(w, h, Format.RGBA16_FLOAT, "NrdSpecularOut");
                this.nrdNormalRoughness = app.createUAVTextureWithFormat(w, h, Format.R10G10B10A2_UNORM, "NrdNormalRoughness");
                this.nrdViewZ = app.createUAVTextureWithFormat(w, h, Format.R32_FLOAT, "NrdViewZ");
                this.nrdPenumbra = app.createUAVTextureWithFormat(w, h, Format.R16_FLOAT, "NrdPenumbra");
                this.nrdShadow = app.createUAVTextureWithFormat(w, h, Format.R16_FLOAT, "NrdShadow");
            }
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
            if (this.sigma || this.reblur) {
                this.createDenoiser(w, h);
            }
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

    /**
     * NRD's passes: the prep that packs its inputs (SIGMA's and ReBLUR's), and the composite with their signals
     * (golden_line_nrd.hlsl).
     */
    private initSigma() {
        const app = this.app;
        this.prepCS = app.createShaderWithDefine("golden_line_nrd.hlsl", "nrd_prep_cs", ShaderType.Compute, "NRD_PREP", "1");
        this.sigmaCompositeCS = this.indirectView
            ? app.createShaderWithDefine("golden_line_nrd.hlsl", "nrd_indirect_cs", ShaderType.Compute, "RTXP_VIEW_INDIRECT", "1")
            : app.createShaderWithDefine("golden_line_nrd.hlsl", "nrd_composite_cs", ShaderType.Compute, "NRD_COMPOSITE", "1");
        if (!this.prepCS || !this.sigmaCompositeCS) {
            throw new Error("-rtx: golden_line_nrd.hlsl's shaders aren't in shaders/golden_line (a build without WITH_NRD_SDK?)");
        }
        const prepDesc = BindingLayoutDesc.create();
        prepDesc.layoutPushConstants(0, 48);
        for (let t = 2; t <= 8; t++) {
            prepDesc.layoutTextureSRV(t);
        }
        for (let u = 1; u <= 5; u++) {
            prepDesc.layoutTextureUAV(u);
        }
        this.prepLayout = app.createBindingLayout(prepDesc, ShaderType.Compute);
        this.prepPipeline = app.createComputePipelineWithLayout(this.prepCS as ShaderHandle, this.prepLayout as BindingLayoutHandle);
        const compositeDesc = BindingLayoutDesc.create();
        compositeDesc.layoutPushConstants(0, 16);
        for (let t = 0; t <= 10; t++) {
            compositeDesc.layoutTextureSRV(t);
        }
        compositeDesc.layoutTextureUAV(0);
        this.sigmaCompositeLayout = app.createBindingLayout(compositeDesc, ShaderType.Compute);
        this.sigmaCompositePipeline = app.createComputePipelineWithLayout(this.sigmaCompositeCS as ShaderHandle,
            this.sigmaCompositeLayout as BindingLayoutHandle);
    }

    /** The direction to the sun this frame (world, unit): SIGMA's light. */
    setSun(light: number[]) {
        for (let k = 0; k < 3; k++) {
            this.sun[k] = light[k];
        }
    }

    /** NRD's denoisers this run, their bits in core/nrd's masks. */
    private nrdMask(): int {
        return (this.sigma ? NRD_SIGMA_SHADOW : 0) + (this.reblur ? NRD_REBLUR_DIFFUSE_SPECULAR : 0);
    }

    /** NRD's denoisers this run, for the log: "SIGMA", "REBLUR" or "SIGMA+REBLUR". */
    nrdDenoisers(): string {
        return this.sigma && this.reblur ? "SIGMA+REBLUR" : this.sigma ? "SIGMA" : "REBLUR";
    }

    /** NRD at w x h (made the first time, its textures made again after): throws where NRD can't be made. */
    private createDenoiser(w: int, h: int) {
        if (this.denoiser.isNull()) {
            const denoiser = Nrd.create(this.app.getNvrhiDevice(), this.nrdMask(), w, h);
            if (denoiser.isNull()) {
                const api = this.vulkan ? "spirv" : "dxil";
                throw new Error(`-rtx: NRD isn't available (shaders/nrd/${api} beside the executable; see the log's NRD line)`);
            }
            this.denoiser = denoiser;
        } else if (this.denoiser.resize(w, h) == 0) {
            throw new Error(`-rtx: NRD's textures can't be made for ${w}x${h}`);
        }
        this.denoiserView.forget();
        this.denoiser.setReblur(REBLUR_HIT_A, REBLUR_HIT_B, REBLUR_HIT_C);
        this.denoiser.setReblurBudget(this.reblurFrames, this.reblurPrepass ? 1 : 0);
        // (the guides' motion carries the view Z's change: golden_line_dlss5.hlsl)
        this.denoiser.setMotionViewZ(1);
        this.nrdOriginZ = NaN;
        console.log(`RTX: NRD ${this.denoiser.getVersion()} ${this.nrdDenoisers()} ${w}x${h}`);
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
        this.app.releaseBindingSets([this.albedoSet, this.depthSet, this.compositeSet, this.prepSet, this.sigmaCompositeSet]);
        this.app.releaseResources([this.depthPipeline, this.display, this.displayDepthTexture, this.albedoMetal, this.normalRoughness,
            this.diffuseAlbedo, this.specularAlbedo, this.outputTexture, this.directTexture, this.sunTexture, this.compositeTarget,
            this.diffuseSignal, this.specularSignal, this.nrdDiffuseIn, this.nrdSpecularIn, this.nrdDiffuseOut, this.nrdSpecularOut,
            this.nrdNormalRoughness, this.nrdViewZ, this.nrdPenumbra, this.nrdShadow]);
        this.compositeSet = new BindingSet(null);
        this.prepSet = new BindingSet(null);
        this.sigmaCompositeSet = new BindingSet(null);
        this.nrdNormalRoughness = null;
        this.nrdViewZ = null;
        this.nrdPenumbra = null;
        this.nrdShadow = null;
        this.nrdDiffuseIn = null;
        this.nrdSpecularIn = null;
        this.nrdDiffuseOut = null;
        this.nrdSpecularOut = null;
        this.directTexture = null;
        this.sunTexture = null;
        this.diffuseSignal = null;
        this.specularSignal = null;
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
                this.sunTexture as TextureHandle, this.diffuseSignal as TextureHandle, this.specularSignal as TextureHandle];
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
        // (the portable path: no signals, no rays, a depth no surface writes)
        const direct = this.directTexture;
        const sun = this.sunTexture;
        const diffuse = this.diffuseSignal;
        const specular = this.specularSignal;
        if (direct && sun && diffuse && specular) {
            commandList.clearTextureFloat(direct, 0.0, 0.0, 0.0, 0.0);
            commandList.clearTextureFloat(sun, RTX_SUN_MISS, -1.0, RTX_SUN_MISS, RTX_SUN_MISS);
            commandList.clearTextureFloat(diffuse, 0.0, 0.0, 0.0, 0.0);
            commandList.clearTextureFloat(specular, 0.0, 0.0, 0.0, 0.0);
        }
    }

    /**
     * The portable path, before evaluate: the rays' signals put back into color (the scene's HDR image without them),
     * into the composite FSR reads: the sun's direct light times its shadow (SIGMA's, or with -rtxSigma 0 the rays' raw
     * visibility) and the lighting and reflection rays' light (ReBLUR's, or with -rtxReblur 0 the raw light). From the
     * scene's depth (reversed) and motion (render pixels, previous minus current, unjittered), the view (Donut's
     * row-vector worldToView and unjittered viewToClip, about the floating origin at originZ), the jitter and reset (no
     * history), the frame's index and the scene's milliseconds since the last one; denoisingRange: past it nothing is
     * denoised (the camera's far plane). color and depth are the same textures every frame until the targets are made
     * again. Throws if NRD can't run.
     */
    denoise(commandList: CommandList, color: TextureHandle, depth: TextureHandle, motion: TextureHandle, worldToView: f32[],
        viewToClip: f32[], jitterX: number, jitterY: number, reset: boolean, frame: int, frameMilliseconds: number, denoisingRange: number,
        originZ: number, profile: GpuProfile | null) {
        const app = this.app;
        const composite = this.compositeTarget;
        const direct = this.directTexture;
        const sun = this.sunTexture;
        const diffuse = this.diffuseSignal;
        const specular = this.specularSignal;
        if (!this.fsr || !composite || !direct || !sun || !diffuse || !specular) {
            return;
        }
        const groupsX: int = Math.floor((this.renderWidth + 7) / 8);
        const groupsY: int = Math.floor((this.renderHeight + 7) / 8);
        const prepPipeline = this.prepPipeline;
        const nrdPipeline = this.sigmaCompositePipeline;
        const albedoPipeline = this.albedoPipeline;
        const normalRoughness = this.nrdNormalRoughness;
        const viewZ = this.nrdViewZ;
        const penumbra = this.nrdPenumbra;
        const shadow = this.nrdShadow;
        const diffuseIn = this.nrdDiffuseIn;
        const specularIn = this.nrdSpecularIn;
        const diffuseOut = this.nrdDiffuseOut;
        const specularOut = this.nrdSpecularOut;
        const diffuseAlbedo = this.diffuseAlbedo;
        const specularAlbedo = this.specularAlbedo;
        if ((this.sigma || this.reblur) && prepPipeline && nrdPipeline && albedoPipeline && normalRoughness && viewZ && penumbra
            && shadow && diffuseIn && specularIn && diffuseOut && specularOut && diffuseAlbedo && specularAlbedo) {
            // the diffuse and specular albedo from the guides (ReBLUR's light is demodulated by them)
            commandList.dispatch(albedoPipeline, this.albedoSet, groupsX, groupsY, 1);
            // NRD's inputs from the guides and the signals
            if (this.prepSet.isNull()) {
                const setDesc = BindingSetDesc.create();
                setDesc.bindPushConstants(0, 48);
                setDesc.bindTextureSRV(2, sun);
                setDesc.bindTextureSRV(3, depth);
                setDesc.bindTextureSRV(4, this.normalRoughness as TextureHandle);
                setDesc.bindTextureSRV(5, diffuse);
                setDesc.bindTextureSRV(6, specular);
                setDesc.bindTextureSRV(7, diffuseAlbedo);
                setDesc.bindTextureSRV(8, specularAlbedo);
                setDesc.bindTextureUAV(1, normalRoughness);
                setDesc.bindTextureUAV(2, viewZ);
                setDesc.bindTextureUAV(3, penumbra);
                setDesc.bindTextureUAV(4, diffuseIn);
                setDesc.bindTextureUAV(5, specularIn);
                this.prepSet = app.createBindingSetForLayout(setDesc, this.prepLayout);
            }
            // (viewToClip's [2][2], [2][3], [3][2], [3][3]: the view's z from the depth; a z past the range where
            // there's nothing to denoise; ReBLUR's hit distance normalization, as core/nrd's)
            const push = this.prepPush;
            push[0] = viewToClip[10];
            push[1] = viewToClip[11];
            push[2] = viewToClip[14];
            push[3] = viewToClip[15];
            push[4] = <f32>Math.tan(RTX_SUN_RADIUS);
            push[5] = <f32>(denoisingRange * 2.0);
            push[8] = <f32>REBLUR_HIT_A;
            push[9] = <f32>REBLUR_HIT_B;
            push[10] = <f32>REBLUR_HIT_C;
            commandList.dispatchWithPushConstants(prepPipeline, this.prepSet, Ref(push[0]), 48, groupsX, groupsY, 1);
            // SIGMA and ReBLUR (the previous view moved with the floating origin's step)
            const denoiser = this.denoiser;
            const lastOriginZ = this.nrdOriginZ;
            if (!reset && lastOriginZ == lastOriginZ && originZ != lastOriginZ) {
                this.denoiserView.shiftOrigin(0.0, 0.0, originZ - lastOriginZ);
                this.originSteps++;
            }
            this.nrdOriginZ = originZ;
            this.denoiserView.set(denoiser, worldToView, viewToClip, jitterX, jitterY, this.renderWidth, this.renderHeight, frame,
                reset, denoisingRange, frameMilliseconds);
            denoiser.setSigma(this.sun[0], this.sun[1], this.sun[2]);
            denoiser.setResource(NRD_IN_MV, motion);
            denoiser.setResource(NRD_IN_NORMAL_ROUGHNESS, normalRoughness);
            denoiser.setResource(NRD_IN_VIEWZ, viewZ);
            denoiser.setResource(NRD_IN_PENUMBRA, penumbra);
            denoiser.setResource(NRD_OUT_SHADOW_TRANSLUCENCY, shadow);
            denoiser.setResource(NRD_IN_DIFF_RADIANCE_HITDIST, diffuseIn);
            denoiser.setResource(NRD_IN_SPEC_RADIANCE_HITDIST, specularIn);
            denoiser.setResource(NRD_OUT_DIFF_RADIANCE_HITDIST, diffuseOut);
            denoiser.setResource(NRD_OUT_SPEC_RADIANCE_HITDIST, specularOut);
            // (-profile: NRD's own span)
            if (profile) {
                profile.begin(commandList, PROFILE_NRD);
            }
            const ran = denoiser.denoise(commandList.handle, this.nrdMask());
            if (profile) {
                profile.end(commandList, PROFILE_NRD);
            }
            if (ran == 0) {
                throw new Error(`-rtx: NRD's ${this.nrdDenoisers()} couldn't run (see the log's NRD line)`);
            }
            this.denoises++;
            if (reset) {
                this.denoiseResets++;
            }
            // the composite with their signals
            if (this.sigmaCompositeSet.isNull()) {
                const setDesc = BindingSetDesc.create();
                setDesc.bindPushConstants(0, 16);
                setDesc.bindTextureSRV(0, color);
                setDesc.bindTextureSRV(1, direct);
                setDesc.bindTextureSRV(2, sun);
                setDesc.bindTextureSRV(3, depth);
                setDesc.bindTextureSRV(4, shadow);
                setDesc.bindTextureSRV(5, diffuse);
                setDesc.bindTextureSRV(6, specular);
                setDesc.bindTextureSRV(7, diffuseAlbedo);
                setDesc.bindTextureSRV(8, specularAlbedo);
                setDesc.bindTextureSRV(9, diffuseOut);
                setDesc.bindTextureSRV(10, specularOut);
                setDesc.bindTextureUAV(0, composite);
                this.sigmaCompositeSet = app.createBindingSetForLayout(setDesc, this.sigmaCompositeLayout);
            }
            this.compositePush[0] = <f32>(this.sigma ? 1.0 : 0.0);
            this.compositePush[1] = <f32>(this.reblur ? 1.0 : 0.0);
            this.compositePush[2] = <f32>(this.historyView ? 1.0 : 0.0);
            commandList.dispatchWithPushConstants(nrdPipeline, this.sigmaCompositeSet, Ref(this.compositePush[0]), 16, groupsX, groupsY, 1);
        } else {
            const compositePipeline = this.compositePipeline;
            if (!compositePipeline) {
                return;
            }
            if (this.compositeSet.isNull()) {
                const setDesc = BindingSetDesc.create();
                setDesc.bindTextureSRV(0, color);
                setDesc.bindTextureSRV(1, direct);
                setDesc.bindTextureSRV(2, sun);
                setDesc.bindTextureSRV(3, depth);
                setDesc.bindTextureSRV(5, diffuse);
                setDesc.bindTextureSRV(6, specular);
                setDesc.bindTextureUAV(0, composite);
                this.compositeSet = app.createBindingSetForLayout(setDesc, this.compositeLayout);
            }
            commandList.dispatch(compositePipeline, this.compositeSet, groupsX, groupsY, 1);
        }
        this.composites++;
    }

    /** The portable path's composite: the frame FSR reads, the shadow it used in alpha (valid after createTargets). */
    compositeTexture(): TextureHandle {
        return this.compositeTarget as TextureHandle;
    }

    /** NRD's name and version, for the log ("NRD 4.18.0"; "" before it's made). */
    nrdName(): string {
        return this.denoiser.isNull() ? "" : `NRD ${this.denoiser.getVersion()}`;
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
            // (FSR upscales the composite: denoise's)
            const output = this.outputTexture;
            const composite = this.compositeTarget;
            if (!output || !composite) {
                return;
            }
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
