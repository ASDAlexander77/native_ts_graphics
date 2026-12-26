// C++ glue of the rtxdi_minimal example (NVIDIA's RTXDI Minimal Sample, github.com/NVIDIA-RTX/RTXDI,
// Samples/MinimalSample), the part that depends on the sample's ShaderParameters.h, included in place (this file's
// include path, set in CMakeLists.txt): the resampling constants, laid out as its shaders read them, with the values
// examples/rtxdi_minimal/rtxdi_di.ts gives. The code is this repository's.
// examples/rtxdi_minimal/rtxdi.cpp has the parts that don't depend on the sample. Built only with RTXDI_DIR.
//
// This software contains source code provided by NVIDIA Corporation.
//
// Copyright (c) 2025-2026, NVIDIA CORPORATION.  All rights reserved.
//
// NVIDIA CORPORATION and its licensors retain all intellectual property
// and proprietary rights in and to this software, related documentation
// and any modifications thereto.  Any use, reproduction, disclosure or
// distribution of this software and related documentation without an express
// license agreement from NVIDIA CORPORATION is strictly prohibited.

#include <cstdint>

#include <donut/core/math/math.h>
#include <donut/engine/View.h>
#include <nvrhi/nvrhi.h>

#include <Rtxdi/DI/ReSTIRDI.h>

#include "../../core/donut_api.h"

// The sample's constant buffer, task and light structures, which its shaders include (ShaderParameters.h,
// on donut::math's types).
using namespace donut::math;
#include "ShaderParameters.h"

// The layouts the shaders read: a drift (another RTXDI or Donut) fails here, not as a wrong picture.
static_assert(sizeof(RAB_LightInfo) == 32, "RAB_LightInfo is two uint4s");
static_assert(sizeof(PrepareLightsTask) == 16, "PrepareLightsTask is one uint4");
static_assert(sizeof(PrepareLightsConstants) == 4, "PrepareLightsConstants is one uint");
static_assert(sizeof(ResamplingConstants) % 16 == 0, "ResamplingConstants fills whole constant buffer registers");
// The ray masks examples/rtxdi_minimal/rtxdi_minimal.ts passes to Rtxdi_BuildSceneAccelStructs (examples/rtxdi_minimal/rtxdi.cpp).
static_assert(INSTANCE_MASK_OPAQUE == 1 && INSTANCE_MASK_ALPHA_TESTED == 2 && INSTANCE_MASK_TRANSPARENT == 4,
    "examples/rtxdi_minimal/rtxdi_minimal.ts's INSTANCE_MASK_* are the shaders'");
static_assert(RTXDI_INVALID_LIGHT_INDEX == 0xffffffffu, "examples/rtxdi_minimal/rtxdi_di.ts's INVALID_LIGHT_INDEX is -1");

extern "C"
{
    // The bytes of ResamplingConstants, the shaders' constant buffer.
    DONUT_API int Rtxdi_GetResamplingConstantsSize()
    {
        return int(sizeof(ResamplingConstants));
    }

    // The frame's ResamplingConstants into buffer: the views, the context's runtime parameters and reservoir buffers,
    // lightCount local lights from the light buffer's start (no infinite or environment lights) and the resampling's
    // values. The fields not set (infinite and environment light samples, the BRDF ray's minimum t, disocclusion
    // boost, naive sample discounting, ...) are zero, as the sample leaves them.
    DONUT_API void Rtxdi_WriteResamplingConstants(rtxdi::ReSTIRDIContext* context, nvrhi::ICommandList* commandList, nvrhi::IBuffer* buffer,
        donut::engine::IView* view, donut::engine::IView* prevView, int lightCount, bool enableResampling, bool rayTracedBiasCorrection,
        int localLightSamples, int brdfSamples, double brdfCutoff, int spatialSamples, int historyFrames, double neighborRadius,
        double normalThreshold, double depthThreshold, bool permuteTemporalSamples, bool visibilityShortcut)
    {
        ResamplingConstants constants = {};
        view->FillPlanarViewConstants(constants.view);
        prevView->FillPlanarViewConstants(constants.prevView);

        // The frame: the random sequence, the reservoirs read (last frame's) and written.
        constants.runtimeParams.frameIndex = context->GetFrameIndex();
        constants.runtimeParams.neighborOffsetMask = context->GetStaticParameters().NeighborOffsetCount - 1;
        constants.runtimeParams.activeCheckerboardField = 0;
        constants.restirDIReservoirBufferParams = context->GetReservoirBufferParameters();
        constants.inputBufferIndex = context->GetBufferIndices().temporalResamplingInputBufferIndex;
        constants.outputBufferIndex = context->GetBufferIndices().initialSamplingOutputBufferIndex;
        constants.lightBufferParams.localLightBufferRegion.numLights = uint32_t(lightCount);
        constants.lightBufferParams.environmentLightParams.lightIndex = RTXDI_INVALID_LIGHT_INDEX;

        constants.enableResampling = enableResampling ? 1u : 0u;
        RTXDI_DIInitialSamplingParameters& initial = constants.initialSamplingParams;
        initial.numLocalLightSamples = uint32_t(localLightSamples);
        initial.numBrdfSamples = uint32_t(brdfSamples);
        initial.brdfCutoff = float(brdfCutoff);
        RTXDI_DISpatioTemporalResamplingParameters& reuse = constants.spatioTemporalResamplingParams;
        reuse.numSamples = uint32_t(spatialSamples);
        reuse.biasCorrectionMode = rayTracedBiasCorrection
            ? ReSTIRDI_SpatioTemporalBiasCorrectionMode::Raytraced
            : ReSTIRDI_SpatioTemporalBiasCorrectionMode::Basic;
        reuse.maxHistoryLength = uint32_t(historyFrames);
        reuse.samplingRadius = float(neighborRadius);
        reuse.normalThreshold = float(normalThreshold);
        reuse.depthThreshold = float(depthThreshold);
        reuse.enablePermutationSampling = permuteTemporalSamples ? 1u : 0u;
        reuse.enableVisibilityShortcut = visibilityShortcut ? 1u : 0u;

        commandList->writeBuffer(buffer, &constants, sizeof(constants));
    }
}
