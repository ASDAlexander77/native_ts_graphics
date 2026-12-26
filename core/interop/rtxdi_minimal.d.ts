/// <reference path="../donut_handles.d.ts" />
// The RTXDI Minimal Sample's constants (examples/rtxdi_minimal/rtxdi_minimal.cpp, over the sample's
// ShaderParameters.h, which lays them out; the rtxdi_minimal example links it with examples/rtxdi_minimal/rtxdi.cpp).

// The bytes of ResamplingConstants, the shaders' constant buffer.
@nodrops declare function Rtxdi_GetResamplingConstantsSize(): int;
// The frame's ResamplingConstants, written to buffer on the command list: the two views' constants, the runtime
// parameters and reservoir buffer indices from the context (frame index, the last frame's and this frame's buffers),
// lightCount local lights from the light buffer's start and the resampling's values: on or off, the reused samples'
// visibility ray traced for the bias correction (else the basic one), the initial local light and BRDF samples, the
// BRDF cutoff, the spatial samples, and the spatio-temporal reuse's history (frames), neighborhood (pixels), similarity
// thresholds, permuted temporal samples and visibility shortcut.
@nodrops declare function Rtxdi_WriteResamplingConstants(context: RtxdiDIContextHandle, commandList: CommandListHandle, buffer: BufferHandle,
    view: ViewHandle, prevView: ViewHandle, lightCount: int, enableResampling: boolean, rayTracedBiasCorrection: boolean,
    localLightSamples: int, brdfSamples: int, brdfCutoff: number, spatialSamples: int, historyFrames: int, neighborRadius: number,
    normalThreshold: number, depthThreshold: number, permuteTemporalSamples: boolean, visibilityShortcut: boolean): void;
