// RTXDI's ReSTIR DI (github.com/NVIDIA-RTX/RTXDI) on Donut, the parts its samples share: the ReSTIR DI
// context (examples/rtxdi_minimal/rtxdi.cpp and examples/rtxdi_minimal/rtxdi_minimal.cpp, over RTXDI's runtime library), its buffers
// and the light preparation, the G-buffer render targets of the current and the previous frame, and the PrepareLights
// pass, which turns the scene's emissive triangles into RTXDI's light buffer; and the Minimal Sample's fused
// Render pass with its settings.
// Written from the Minimal Sample's RtxdiResources, RenderTargets, PrepareLightsPass and RenderPass; the
// shaders are the sample's, compiled in place from RTXDI_DIR (rtxdi_minimal_shaders in CMakeLists.txt).
//
// Imported with `import { RtxdiDI, ... } from "./rtxdi_di";` (from examples/); list examples/rtxdi_minimal/rtxdi_di.ts with
// examples/rtxdi_minimal/rtxdi.cpp and examples/rtxdi_minimal/rtxdi_minimal.cpp (RTXDI_GLUE_SOURCES) in the example's add_tslang_example sources.
//
// The sample is under the NVIDIA RTX SDKs License. This software contains source code provided by NVIDIA
// Corporation.

/// <reference path="../../core/donut_interop.d.ts" />

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Program, Scene, SceneGraph } from "../../core/donut";

// PrepareLights.hlsl's [numthreads(256, 1, 1)]: a thread per light (emissive triangle).
const PREPARE_LIGHTS_GROUP_SIZE = 256;
// sizeof(PrepareLightsConstants) in the sample's ShaderParameters.h: numTasks, a uint.
const PREPARE_LIGHTS_CONSTANTS_SIZE = 4;
// RTXDI_SCREEN_SPACE_GROUP_SIZE, Render.hlsl's [numthreads(8, 8, 1)]: defined (8) in the Minimal Sample's
// Shaders/ShaderParameters.h; RTXDI's library headers (Libraries/Rtxdi/Include) don't define it.
const RTXDI_SCREEN_SPACE_GROUP_SIZE = 8;

// The bytes of the shaders' elements (ShaderParameters.h's; examples/rtxdi_minimal/rtxdi_minimal.cpp asserts them):
// PrepareLightsTask (the mesh instance, the geometry in its mesh, its triangles, its first light) and RAB_LightInfo.
const TASK_INTS: int = 4;
const LIGHT_INFO_SIZE: int = 32;
// RTXDI_INVALID_LIGHT_INDEX: a geometry instance without lights.
const INVALID_LIGHT_INDEX: int = -1;

// The geometries of an emissive material, in instance then geometry order, before their lights' places in the light
// buffer are decided: TASK_INTS ints each, the mesh instance, the geometry in its mesh, its triangles and the geometry
// instance (the index of the geometry instance to light map).
function findEmissiveGeometries(graph: SceneGraph, intensityCounts: boolean): int[] {
    const found: int[] = [];
    const emissive: f32[] = [0.0, 0.0, 0.0, 0.0];
    const instances = graph.getMeshInstanceCount();
    for (let i = 0; i < instances; i++) {
        const geometries = graph.getMeshInstanceGeometryCount(i);
        for (let k = 0; k < geometries; k++) {
            graph.getMeshInstanceGeometryEmissive(i, k, Ref(emissive[0]));
            const colored = emissive[0] != 0.0 || emissive[1] != 0.0 || emissive[2] != 0.0;
            if (!colored || (intensityCounts && emissive[3] <= 0.0)) {
                continue;
            }
            found.push(graph.getMeshInstanceIndex(i));
            found.push(k);
            found.push(graph.getMeshInstanceGeometryIndexCount(i, k) / 3);
            found.push(graph.getMeshInstanceFirstGeometryInstance(i) + k);
        }
    }
    return found;
}

// RTXDI's ReSTIR DI context for a render size and the shaders' buffers sized for a scene (the sample's ReSTIRDIContext
// and RtxdiResources), with the CPU part of the light preparation. Made again on resize (dispose, then a new one), as
// the sample drops both in BackBufferResized. isNull() when a buffer couldn't be made (logged).
@final
export class RtxdiDI {
    readonly context: RtxdiDIContextHandle;
    // PrepareLights' tasks, one per emissive geometry, and the lights it writes, one per emissive triangle.
    readonly tasks: BufferHandle;
    readonly lightData: BufferHandle;
    // A geometry instance's first light.
    readonly geometryInstanceToLight: BufferHandle;
    // Two signed normalized bytes each, read as float2.
    readonly neighborOffsets: BufferHandle;
    readonly lightReservoirs: BufferHandle;
    // ResamplingConstants, rewritten every frame.
    readonly resamplingConstants: BufferHandle;
    // The last prepareLights: its tasks (the PrepareLights push constant) and its lights.
    taskCount: int = 0;
    lightCount: int = 0;

    // How many tasks, lights and geometry instances the buffers have room for (at least one: NVRHI has no empty
    // buffers).
    private maxTasks: int = 1;
    private maxLights: int = 1;
    private maxGeometryInstances: int = 1;
    // A scene grown past them is logged once, not every frame.
    private overflowLogged: boolean = false;
    // The neighbor offsets are written once (they don't change with the frame).
    private neighborOffsetsWritten: boolean = false;

    constructor(private app: App, scene: Scene, readonly width: int, readonly height: int) {
        this.context = Rtxdi_CreateDIContext(width, height);

        // Room for every geometry with an emissive color: the intensity is looked at when the lights are laid out.
        const graph = scene.getSceneGraph();
        const emissive = findEmissiveGeometries(graph, false);
        let triangles = 0;
        for (let k = 0; k < emissive.length; k += TASK_INTS) {
            triangles += emissive[k + 2];
        }
        this.maxTasks = Math.max(emissive.length / TASK_INTS, 1);
        this.maxLights = Math.max(triangles, 1);
        this.maxGeometryInstances = Math.max(graph.getGeometryInstanceCount(), 1);

        this.tasks = app.createRWStructuredBuffer(TASK_INTS * 4, this.maxTasks, "RTXDI PrepareLights tasks");
        this.lightData = app.createRWStructuredBuffer(LIGHT_INFO_SIZE, this.maxLights, "RTXDI lights");
        this.geometryInstanceToLight = app.createStructuredBuffer(4, this.maxGeometryInstances, "RTXDI geometry instance lights");
        this.neighborOffsets = app.createTypedBuffer(Format.RG8_SNORM, Rtxdi_GetNeighborOffsetCount(this.context) * 2,
            "RTXDI neighbor offsets");
        this.lightReservoirs = app.createRWStructuredBuffer(Rtxdi_GetLightReservoirSize(), Rtxdi_GetLightReservoirCount(this.context),
            "RTXDI light reservoirs");
        // (16 versions a frame, as the sample has)
        this.resamplingConstants = app.createVolatileConstantBufferWithVersions(Rtxdi_GetResamplingConstantsSize(),
            "RTXDI resampling constants", 16);
        if (this.isNull()) {
            console.log("Cannot create RTXDI's buffers");
        }
    }

    isNull(): boolean {
        return !this.tasks || !this.lightData || !this.geometryInstanceToLight || !this.neighborOffsets || !this.lightReservoirs
            || !this.resamplingConstants;
    }

    // The neighbor offsets of the spatial resampling, written on the command list the first time.
    initializeNeighborOffsets(commandList: CommandList): void {
        if (!this.neighborOffsetsWritten) {
            Rtxdi_InitializeNeighborOffsets(this.context, commandList.handle, this.neighborOffsets);
            this.neighborOffsetsWritten = true;
        }
    }

    // The frame the context's runtime parameters are for (the random seed, the reservoir buffers read and
    // written): the app's frame index, before the frame's resampling constants.
    setFrameIndex(frameIndex: int): void {
        Rtxdi_SetFrameIndex(this.context, frameIndex);
    }

    // The CPU part of the light preparation: the emissive geometries' triangles laid out one after the other in the
    // light buffer, their tasks and the geometry instance to light map written on the command list. Geometries past
    // the buffers' room are left out (and unlit).
    prepareLights(commandList: CommandList, scene: Scene): void {
        const graph = scene.getSceneGraph();
        const firstLights: int[] = [];
        const geometryInstances = Math.min(graph.getGeometryInstanceCount(), this.maxGeometryInstances);
        for (let i = 0; i < geometryInstances; i++) {
            firstLights.push(INVALID_LIGHT_INDEX);
        }

        const emissive = findEmissiveGeometries(graph, true);
        const tasks: int[] = [];
        let taskCount = 0;
        let lightCount = 0;
        for (let k = 0; k < emissive.length; k += TASK_INTS) {
            const triangles = emissive[k + 2];
            const geometryInstance = emissive[k + 3];
            if (geometryInstance >= geometryInstances || taskCount >= this.maxTasks || lightCount + triangles > this.maxLights) {
                if (!this.overflowLogged) {
                    console.log("The scene has more emissive geometries than RTXDI's buffers were made for; they are not lit");
                    this.overflowLogged = true;
                }
                continue;
            }
            firstLights[geometryInstance] = lightCount;
            tasks.push(emissive[k]);
            tasks.push(emissive[k + 1]);
            tasks.push(triangles);
            tasks.push(lightCount);
            taskCount++;
            lightCount += triangles;
        }

        // NVRHI has no empty writes: with no tasks the map is all invalid and the shaders see no lights.
        if (firstLights.length > 0) {
            commandList.writeBuffer(this.geometryInstanceToLight, Ref(firstLights[0]), firstLights.length * 4);
        }
        if (tasks.length > 0) {
            commandList.writeBuffer(this.tasks, Ref(tasks[0]), tasks.length * 4);
        }
        this.taskCount = taskCount;
        this.lightCount = lightCount;
    }

    // Frees the buffers and the context; NVRHI keeps the buffers alive while the GPU uses them. Before the app.
    dispose(): void {
        this.app.releaseResources([this.tasks, this.lightData, this.geometryInstanceToLight, this.neighborOffsets, this.lightReservoirs,
            this.resamplingConstants]);
        Rtxdi_DestroyDIContext(this.context);
    }
}

// The G-buffer the sample's RenderTargets keeps a current and a previous one of (swapped every frame): depth
// (R32_FLOAT), normals, geometry normals, diffuse albedo and specular / roughness (R32_UINT, packed). UAV
// textures resting at UnorderedAccess, as the sample's.
@final
export class RtxdiGBuffer {
    readonly depth: TextureHandle;
    readonly normals: TextureHandle;
    readonly geoNormals: TextureHandle;
    readonly diffuseAlbedo: TextureHandle;
    readonly specularRough: TextureHandle;

    // prefix: "" for the current frame's, "Prev" for the previous one's (the sample's debug names).
    constructor(app: App, width: int, height: int, prefix: string) {
        this.depth = app.createUAVTextureWithFormat(width, height, Format.R32_FLOAT, `${prefix}DepthBuffer`);
        this.diffuseAlbedo = app.createUAVTextureWithFormat(width, height, Format.R32_UINT, `${prefix}GBufferDiffuseAlbedo`);
        this.specularRough = app.createUAVTextureWithFormat(width, height, Format.R32_UINT, `${prefix}GBufferSpecularRough`);
        this.normals = app.createUAVTextureWithFormat(width, height, Format.R32_UINT, `${prefix}GBufferNormals`);
        this.geoNormals = app.createUAVTextureWithFormat(width, height, Format.R32_UINT, `${prefix}GBufferGeoNormals`);
    }

    release(app: App): void {
        app.releaseResource(this.depth);
        app.releaseResource(this.diffuseAlbedo);
        app.releaseResource(this.specularRough);
        app.releaseResource(this.normals);
        app.releaseResource(this.geoNormals);
    }
}

// The sample's RenderTargets: the G-buffers of this frame and the last (swap() after each frame, its
// NextFrame) and the HDR color the shading writes (RGBA16_FLOAT, one: it isn't kept across frames).
@final
export class RtxdiRenderTargets {
    current: RtxdiGBuffer;
    previous: RtxdiGBuffer;
    readonly hdrColor: TextureHandle;

    // public readonly: tslang makes no parameter property of `readonly` alone.
    constructor(app: App, public readonly width: int, public readonly height: int) {
        this.current = new RtxdiGBuffer(app, width, height, "");
        this.previous = new RtxdiGBuffer(app, width, height, "Prev");
        this.hdrColor = app.createUAVTextureWithFormat(width, height, Format.RGBA16_FLOAT, "HdrColor");
    }

    swap(): void {
        [this.current, this.previous] = [this.previous, this.current];
    }

    release(app: App): void {
        this.current.release(app);
        this.previous.release(app);
        app.releaseResource(this.hdrColor);
    }
}

// The sample's PrepareLightsPass: its compute shader (rtxdi_minimal's PrepareLights.hlsl) writes a
// RAB_LightInfo per emissive triangle of the scene into the light data buffer, from the tasks
// RtxdiDI.prepareLights wrote, the scene's instances, geometries and materials and, through the bindless
// descriptor table the scene was loaded with, its vertex and index buffers and emissive textures.
// Registers as PrepareLights.hlsl's: b0 the push constants (numTasks), u0 the light data, t0 the tasks,
// t2 / t3 / t4 the instance, geometry and material buffers, s0 the anisotropic wrap sampler.
@final
export class PrepareLightsPass {
    private bindingLayout: BindingLayoutHandle;
    private pipeline: ComputePipelineHandle | null = null;
    private bindingSet: BindingSet = new BindingSet(null);
    // PrepareLightsConstants, pushed with the dispatch.
    private constants: int[] = [0];

    // descriptorTable: the table of the descriptor table manager the scene was loaded with (over bindlessLayout).
    constructor(private app: App, private bindlessLayout: BindingLayoutHandle, private scene: Scene,
        private descriptorTable: DescriptorTableHandle) {
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutPushConstants(0, PREPARE_LIGHTS_CONSTANTS_SIZE);
        layoutDesc.layoutStructuredBufferUAV(0);
        layoutDesc.layoutStructuredBufferSRV(0);
        layoutDesc.layoutStructuredBufferSRV(2);
        layoutDesc.layoutStructuredBufferSRV(3);
        layoutDesc.layoutStructuredBufferSRV(4);
        layoutDesc.layoutSampler(0);
        this.bindingLayout = app.createBindingLayout(layoutDesc, ShaderType.Compute);
    }

    // The pipeline (CreatePipeline); false if the shader isn't there (logged by Donut).
    createPipeline(): boolean {
        const shader = this.app.createShader("PrepareLights.hlsl", "main", ShaderType.Compute);
        if (!shader) {
            return false;
        }
        const pipeline = this.app.createComputePipelineWithLayouts(shader, this.bindingLayout, this.bindlessLayout);
        if (!pipeline) {
            return false;
        }
        this.pipeline = pipeline;
        return true;
    }

    // The binding set over di's buffers (CreateBindingSet): after each new RtxdiDI.
    createBindingSet(di: RtxdiDI): void {
        this.releaseBindingSet();
        const setDesc = BindingSetDesc.create();
        setDesc.bindPushConstants(0, PREPARE_LIGHTS_CONSTANTS_SIZE);
        setDesc.bindStructuredBufferUAV(0, di.lightData);
        setDesc.bindStructuredBufferSRV(0, di.tasks);
        setDesc.bindStructuredBufferSRV(2, this.scene.getBuffer(SceneBuffer.Instances));
        setDesc.bindStructuredBufferSRV(3, this.scene.getBuffer(SceneBuffer.Geometries));
        setDesc.bindStructuredBufferSRV(4, this.scene.getBuffer(SceneBuffer.Materials));
        setDesc.bindSampler(0, this.app.getCommonSampler(CommonSampler.AnisotropicWrap));
        this.bindingSet = this.app.createBindingSetForLayout(setDesc, this.bindingLayout);
    }

    releaseBindingSet(): void {
        const bindingSet = this.bindingSet;
        if (!bindingSet.isNull()) {
            this.app.releaseResource(bindingSet.handle);
            this.bindingSet = new BindingSet(null);
        }
    }

    // PrepareLightsPass::Process: di's light preparation on the command list, then the shader over the lights,
    // a thread each (no dispatch without lights). Returns the number of lights.
    dispatch(commandList: CommandList, di: RtxdiDI): int {
        commandList.beginMarker("PrepareLights");
        di.prepareLights(commandList, this.scene);
        const lightCount = di.lightCount;
        const pipeline = this.pipeline;
        if (lightCount > 0 && pipeline) {
            this.constants[0] = di.taskCount;
            const groups: int = Math.floor((lightCount + PREPARE_LIGHTS_GROUP_SIZE - 1) / PREPARE_LIGHTS_GROUP_SIZE);
            commandList.dispatchWithDescriptorTableAndPushConstants(pipeline, this.bindingSet, this.descriptorTable,
                Ref(this.constants[0]), PREPARE_LIGHTS_CONSTANTS_SIZE, groups, 1, 1);
        }
        commandList.endMarker();
        return lightCount;
    }
}

// The Minimal Sample's RenderPass::Settings, which its UI changes: resampling on or off, unbiased mode (ray traced
// bias correction in the spatio-temporal resampling, else basic), the initial local light and BRDF samples, the
// BRDF cutoff and the spatial samples; they start as the sample's.
@final
export class RtxdiMinimalSettings {
    enableResampling: boolean = true;
    unbiasedMode: boolean = false;
    numLocalLightSamples: int = 8;
    numBrdfSamples: int = 1;
    brdfCutoff: number = 0.0;
    numSpatialSamples: int = 2;
}

// What the sample doesn't let its UI change: the spatio-temporal reuse's history (frames), neighborhood (pixels), how
// different a neighbor's normal and depth may be, its temporal samples permuted, and no visibility rays for reused samples.
const HISTORY_FRAMES: int = 20;
const NEIGHBOR_RADIUS = 32.0;
const NORMAL_THRESHOLD = 0.5;
const DEPTH_THRESHOLD = 0.1;
const PERMUTE_TEMPORAL_SAMPLES = true;
const VISIBILITY_SHORTCUT = true;

// The Minimal Sample's RenderPass: Render.hlsl (rtxdi_minimal's), a thread per pixel tracing the primary ray,
// writing the G-buffer, sampling the lights, resampling with the last frame's reservoirs and G-buffer (fused
// spatio-temporal) and shading into the HDR color. Two binding sets over the render targets (registers as
// RAB_Buffers.hlsli's): the active one reads the previous G-buffer (t0..t4) and writes the current one (u2..u6),
// the other the reverse; nextFrame() swaps them as RtxdiRenderTargets.swap() swaps the targets, so the active
// set always reads the previous frame's. Besides: t30 the TLAS, t32 / t33 / t34 the scene's instances,
// geometries and materials, t20 the light data, t21 the neighbor offsets (typed), t22 the geometry instance to
// light map, u0 the light reservoirs, u1 the HDR color, b0 the resampling constants (volatile), s0 and s1
// linear wrap samplers (the sample binds both; the shader reads s0).
@final
export class RenderPass {
    private bindingLayout: BindingLayoutHandle;
    private pipeline: ComputePipelineHandle | null = null;
    private bindingSet: BindingSet = new BindingSet(null);
    private prevBindingSet: BindingSet = new BindingSet(null);

    // descriptorTable: the table of the descriptor table manager the scene was loaded with (over bindlessLayout).
    constructor(private app: App, private bindlessLayout: BindingLayoutHandle, private scene: Scene,
        private descriptorTable: DescriptorTableHandle) {
        const layoutDesc = BindingLayoutDesc.create();
        for (let slot = 0; slot <= 4; slot++) {
            layoutDesc.layoutTextureSRV(slot);
        }
        layoutDesc.layoutAccelStruct(30);
        layoutDesc.layoutStructuredBufferSRV(32);
        layoutDesc.layoutStructuredBufferSRV(33);
        layoutDesc.layoutStructuredBufferSRV(34);
        layoutDesc.layoutStructuredBufferSRV(20);
        layoutDesc.layoutTypedBufferSRV(21);
        layoutDesc.layoutStructuredBufferSRV(22);
        layoutDesc.layoutStructuredBufferUAV(0);
        for (let slot = 1; slot <= 6; slot++) {
            layoutDesc.layoutTextureUAV(slot);
        }
        layoutDesc.layoutVolatileConstantBuffer(0);
        layoutDesc.layoutSampler(0);
        layoutDesc.layoutSampler(1);
        this.bindingLayout = app.createBindingLayout(layoutDesc, ShaderType.Compute);
    }

    // The pipeline (CreatePipeline); false if the shader isn't there (logged by Donut).
    createPipeline(): boolean {
        const shader = this.app.createShader("Render.hlsl", "main", ShaderType.Compute);
        if (!shader) {
            return false;
        }
        const pipeline = this.app.createComputePipelineWithLayouts(shader, this.bindingLayout, this.bindlessLayout);
        if (!pipeline) {
            return false;
        }
        this.pipeline = pipeline;
        return true;
    }

    // The two binding sets (CreateBindingSet), after new render targets or RTXDI resources: the active one reads
    // targets.previous and writes targets.current.
    createBindingSets(tlas: AccelStructHandle, targets: RtxdiRenderTargets, di: RtxdiDI): void {
        this.releaseBindingSets();
        this.bindingSet = this.createBindingSet(tlas, targets, di, targets.previous, targets.current);
        this.prevBindingSet = this.createBindingSet(tlas, targets, di, targets.current, targets.previous);
    }

    private createBindingSet(tlas: AccelStructHandle, targets: RtxdiRenderTargets, di: RtxdiDI,
        read: RtxdiGBuffer, write: RtxdiGBuffer): BindingSet {
        const setDesc = BindingSetDesc.create();
        setDesc.bindTextureSRV(0, read.depth);
        setDesc.bindTextureSRV(1, read.normals);
        setDesc.bindTextureSRV(2, read.geoNormals);
        setDesc.bindTextureSRV(3, read.diffuseAlbedo);
        setDesc.bindTextureSRV(4, read.specularRough);

        setDesc.bindAccelStruct(30, tlas);
        setDesc.bindStructuredBufferSRV(32, this.scene.getBuffer(SceneBuffer.Instances));
        setDesc.bindStructuredBufferSRV(33, this.scene.getBuffer(SceneBuffer.Geometries));
        setDesc.bindStructuredBufferSRV(34, this.scene.getBuffer(SceneBuffer.Materials));

        setDesc.bindStructuredBufferSRV(20, di.lightData);
        setDesc.bindTypedBufferSRV(21, di.neighborOffsets);
        setDesc.bindStructuredBufferSRV(22, di.geometryInstanceToLight);

        setDesc.bindStructuredBufferUAV(0, di.lightReservoirs);
        setDesc.bindTextureUAV(1, targets.hdrColor);
        setDesc.bindTextureUAV(2, write.depth);
        setDesc.bindTextureUAV(3, write.normals);
        setDesc.bindTextureUAV(4, write.geoNormals);
        setDesc.bindTextureUAV(5, write.diffuseAlbedo);
        setDesc.bindTextureUAV(6, write.specularRough);

        setDesc.bindEntireConstantBuffer(0, di.resamplingConstants);
        const sampler = this.app.getCommonSampler(CommonSampler.LinearWrap);
        setDesc.bindSampler(0, sampler);
        setDesc.bindSampler(1, sampler);
        return this.app.createBindingSetForLayout(setDesc, this.bindingLayout);
    }

    releaseBindingSets(): void {
        const bindingSet = this.bindingSet;
        if (!bindingSet.isNull()) {
            this.app.releaseResource(bindingSet.handle);
            this.bindingSet = new BindingSet(null);
        }
        const prevBindingSet = this.prevBindingSet;
        if (!prevBindingSet.isNull()) {
            this.app.releaseResource(prevBindingSet.handle);
            this.prevBindingSet = new BindingSet(null);
        }
    }

    // RenderPass::Render: the resampling constants (the views, the settings, the context's frame index and
    // reservoir buffers, the light buffer parameters of the frame's light preparation: after
    // RtxdiDI.setFrameIndex and PrepareLightsPass.dispatch), then a thread per pixel of width x height.
    render(commandList: CommandList, di: RtxdiDI, view: ViewHandle, prevView: ViewHandle, s: RtxdiMinimalSettings,
        width: int, height: int): void {
        // (unbiased: the reused samples' visibility is ray traced)
        Rtxdi_WriteResamplingConstants(di.context, commandList.handle, di.resamplingConstants, view, prevView, di.lightCount,
            s.enableResampling, s.unbiasedMode, s.numLocalLightSamples, s.numBrdfSamples, s.brdfCutoff, s.numSpatialSamples,
            HISTORY_FRAMES, NEIGHBOR_RADIUS, NORMAL_THRESHOLD, DEPTH_THRESHOLD, PERMUTE_TEMPORAL_SAMPLES, VISIBILITY_SHORTCUT);

        commandList.beginMarker("Render");
        const pipeline = this.pipeline;
        if (pipeline) {
            const groupsX: int = Math.floor((width + RTXDI_SCREEN_SPACE_GROUP_SIZE - 1) / RTXDI_SCREEN_SPACE_GROUP_SIZE);
            const groupsY: int = Math.floor((height + RTXDI_SCREEN_SPACE_GROUP_SIZE - 1) / RTXDI_SCREEN_SPACE_GROUP_SIZE);
            commandList.dispatchWithDescriptorTable(pipeline, this.bindingSet, this.descriptorTable, groupsX, groupsY, 1);
        }
        commandList.endMarker();
    }

    // NextFrame: the other binding set, after the frame (with RtxdiRenderTargets.swap()).
    nextFrame(): void {
        const bindingSet = this.bindingSet;
        this.bindingSet = this.prevBindingSet;
        this.prevBindingSet = bindingSet;
    }
}

// The bits of a half (IEEE 754 binary16) as a float's: subnormals, infinities and NaNs included.
function halfToFloatBits(half: int): int {
    const sign: int = (half & 0x8000) << 16;
    let exponent: int = (half >> 10) & 0x1f;
    let mantissa: int = half & 0x3ff;
    if (exponent == 31) {
        return sign | 0x7f800000 | (mantissa << 13);
    }
    if (exponent == 0) {
        if (mantissa == 0) {
            return sign;
        }
        // Subnormal: normalized.
        exponent = 1;
        while ((mantissa & 0x400) == 0) {
            mantissa <<= 1;
            exponent--;
        }
        mantissa &= 0x3ff;
    }
    return sign | ((exponent + 127 - 15) << 23) | (mantissa << 13);
}

// Writes an RGBA16_FLOAT texture of width x height pixels to a file, for comparing frames: width and height (int32), then
// RGBA float32 pixels, little-endian, top row first. It waits for the GPU: call it while no other immediate command list
// is open. False (after logging why) if it can't.
export function saveTextureAsFloats(app: App, texture: TextureHandle, width: int, height: int, path: string): boolean {
    // (two halves an int)
    const halves: int[] = [];
    const count: int = width * height * 2;
    for (let i = 0; i < count; i++) {
        halves.push(0);
    }
    if (app.readTextureLevel(texture, 0, Ref(halves[0]), count * 4) != count * 4) {
        console.log("Cannot read the texture back");
        return false;
    }
    const file: int[] = [width, height];
    for (let i = 0; i < count; i++) {
        file.push(halfToFloatBits(halves[i] & 0xffff));
        file.push(halfToFloatBits((halves[i] >> 16) & 0xffff));
    }
    return Program.writeBinaryFile(path, Ref(file[0]), file.length * 4) != 0;
}
