// NVIDIA's Real-Time Denoisers (NRD) on NVRHI, for the TypeScript examples: golden_line -rtx's portable path denoises
// the sun's shadow with SIGMA (and its lighting and reflections with ReBLUR, later). NRD is fetched at configure time
// (WITH_NRD_SDK; NVIDIA RTX SDKs license, nothing of it here) as a static library, its shaders compiled to
// bin/shaders/nrd/<dxil|spirv> beside the module holding this code. The NVRHI side follows core/rtxcr.cpp's
// (pool textures, pipelines from NRD's shader identifiers, NRD's two register spaces), for several denoisers in one
// instance and NRD's own resource slots. Without WITH_NRD_SDK every call fails (Donut_CreateNrd returns null).

#include <nvrhi/nvrhi.h>
#include <donut/core/log.h>

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "donut_api.h"

#if defined(DONUT_WITH_NRD_SDK)
#include <array>
#include <cstring>
#include <filesystem>
#include <NRD.h>
#include <donut/app/ApplicationBase.h>
#include <donut/core/vfs/VFS.h>
#include <donut/engine/BindingCache.h>
#include <donut/engine/ShaderFactory.h>
#include <nvrhi/utils.h>
#ifdef _WIN32
#include <windows.h>
#endif

namespace
{
    // The denoisers' bits in Donut_CreateNrd's and Donut_DenoiseNrd's masks, and their NRD identifiers (the bit's).
    constexpr int NRD_SIGMA_SHADOW = 1;
    constexpr int NRD_REBLUR_DIFFUSE_SPECULAR = 2;

    // (the slots' values the TypeScript callers pass: examples/golden_line/golden_line_rtxframe.ts' NRD_* constants)
    static_assert(int(nrd::ResourceType::IN_MV) == 0 && int(nrd::ResourceType::IN_NORMAL_ROUGHNESS) == 1
        && int(nrd::ResourceType::IN_VIEWZ) == 2 && int(nrd::ResourceType::IN_PENUMBRA) == 15
        && int(nrd::ResourceType::OUT_SHADOW_TRANSLUCENCY) == 27, "NRD's resource slots moved: update the callers' constants");
    static_assert(int(nrd::ResourceType::IN_DIFF_RADIANCE_HITDIST) == 6 && int(nrd::ResourceType::IN_SPEC_RADIANCE_HITDIST) == 7
        && int(nrd::ResourceType::OUT_DIFF_RADIANCE_HITDIST) == 18 && int(nrd::ResourceType::OUT_SPEC_RADIANCE_HITDIST) == 19,
        "NRD's resource slots moved: update the callers' constants");

    nvrhi::Format nrdFormatToNvrhi(nrd::Format format)
    {
        switch (format)
        {
        case nrd::Format::R8_UNORM: return nvrhi::Format::R8_UNORM;
        case nrd::Format::R8_SNORM: return nvrhi::Format::R8_SNORM;
        case nrd::Format::R8_UINT: return nvrhi::Format::R8_UINT;
        case nrd::Format::R8_SINT: return nvrhi::Format::R8_SINT;
        case nrd::Format::RG8_UNORM: return nvrhi::Format::RG8_UNORM;
        case nrd::Format::RG8_SNORM: return nvrhi::Format::RG8_SNORM;
        case nrd::Format::RG8_UINT: return nvrhi::Format::RG8_UINT;
        case nrd::Format::RG8_SINT: return nvrhi::Format::RG8_SINT;
        case nrd::Format::RGBA8_UNORM: return nvrhi::Format::RGBA8_UNORM;
        case nrd::Format::RGBA8_SNORM: return nvrhi::Format::RGBA8_SNORM;
        case nrd::Format::RGBA8_UINT: return nvrhi::Format::RGBA8_UINT;
        case nrd::Format::RGBA8_SINT: return nvrhi::Format::RGBA8_SINT;
        case nrd::Format::RGBA8_SRGB: return nvrhi::Format::SRGBA8_UNORM;
        case nrd::Format::R16_UNORM: return nvrhi::Format::R16_UNORM;
        case nrd::Format::R16_SNORM: return nvrhi::Format::R16_SNORM;
        case nrd::Format::R16_UINT: return nvrhi::Format::R16_UINT;
        case nrd::Format::R16_SINT: return nvrhi::Format::R16_SINT;
        case nrd::Format::R16_SFLOAT: return nvrhi::Format::R16_FLOAT;
        case nrd::Format::RG16_UNORM: return nvrhi::Format::RG16_UNORM;
        case nrd::Format::RG16_SNORM: return nvrhi::Format::RG16_SNORM;
        case nrd::Format::RG16_UINT: return nvrhi::Format::RG16_UINT;
        case nrd::Format::RG16_SINT: return nvrhi::Format::RG16_SINT;
        case nrd::Format::RG16_SFLOAT: return nvrhi::Format::RG16_FLOAT;
        case nrd::Format::RGBA16_UNORM: return nvrhi::Format::RGBA16_UNORM;
        case nrd::Format::RGBA16_SNORM: return nvrhi::Format::RGBA16_SNORM;
        case nrd::Format::RGBA16_UINT: return nvrhi::Format::RGBA16_UINT;
        case nrd::Format::RGBA16_SINT: return nvrhi::Format::RGBA16_SINT;
        case nrd::Format::RGBA16_SFLOAT: return nvrhi::Format::RGBA16_FLOAT;
        case nrd::Format::R32_UINT: return nvrhi::Format::R32_UINT;
        case nrd::Format::R32_SINT: return nvrhi::Format::R32_SINT;
        case nrd::Format::R32_SFLOAT: return nvrhi::Format::R32_FLOAT;
        case nrd::Format::RG32_UINT: return nvrhi::Format::RG32_UINT;
        case nrd::Format::RG32_SINT: return nvrhi::Format::RG32_SINT;
        case nrd::Format::RG32_SFLOAT: return nvrhi::Format::RG32_FLOAT;
        case nrd::Format::RGB32_UINT: return nvrhi::Format::RGB32_UINT;
        case nrd::Format::RGB32_SINT: return nvrhi::Format::RGB32_SINT;
        case nrd::Format::RGB32_SFLOAT: return nvrhi::Format::RGB32_FLOAT;
        case nrd::Format::RGBA32_UINT: return nvrhi::Format::RGBA32_UINT;
        case nrd::Format::RGBA32_SINT: return nvrhi::Format::RGBA32_SINT;
        case nrd::Format::RGBA32_SFLOAT: return nvrhi::Format::RGBA32_FLOAT;
        case nrd::Format::R10_G10_B10_A2_UNORM: return nvrhi::Format::R10G10B10A2_UNORM;
        case nrd::Format::R11_G11_B10_UFLOAT: return nvrhi::Format::R11G11B10_FLOAT;
        default: return nvrhi::Format::UNKNOWN;
        }
    }

    // bin/shaders/nrd/<dxil|spirv>, beside the module holding this code (the executable, or donut_interop_shared
    // under the JIT).
    std::filesystem::path nrdShaderDirectory(nvrhi::GraphicsAPI api)
    {
        std::filesystem::path module;
#ifdef _WIN32
        HMODULE handle = nullptr;
        GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            reinterpret_cast<LPCWSTR>(&nrdShaderDirectory), &handle);
        wchar_t path[MAX_PATH] = {};
        GetModuleFileNameW(handle, path, MAX_PATH);
        module = path;
#endif
        return module.parent_path() / "shaders" / "nrd" / donut::app::GetShaderTypeName(api);
    }
}

struct Nrd
{
    nvrhi::DeviceHandle device;
    nrd::Instance* instance = nullptr;
    std::vector<nrd::DenoiserDesc> denoisers;
    std::string version;

    struct Pipeline
    {
        nvrhi::ShaderHandle shader;
        nvrhi::BindingLayoutHandle resourcesLayout;
        nvrhi::BindingLayoutHandle constantsLayout;
        nvrhi::ComputePipelineHandle pipeline;
    };
    nvrhi::BufferHandle constantBuffer;
    std::vector<nvrhi::SamplerHandle> samplers;
    std::vector<Pipeline> pipelines;
    std::vector<nvrhi::TextureHandle> permanentTextures;
    std::vector<nvrhi::TextureHandle> transientTextures;
    std::unique_ptr<donut::engine::BindingCache> bindingCache;
    // the caller's textures, by nrd::ResourceType
    std::array<nvrhi::ITexture*, size_t(nrd::ResourceType::MAX_NUM)> resources = {};

    nrd::CommonSettings common;
    nrd::SigmaSettings sigma;
    nrd::ReblurSettings reblur;
    // the previous frame's view (Donut's row-vector matrices) and jitter, for NRD's "previous" settings
    float worldToViewPrev[16] = {};
    float viewToClipPrev[16] = {};
    float jitterPrev[2] = {};
    bool hasPrevious = false;
    // IN_MV's z: the view Z's change (previous minus current) scaled by this (2.5D motion), 0 for 2D motion
    float motionViewZ = 0.0f;

    ~Nrd()
    {
        if (instance)
            nrd::DestroyInstance(*instance);
    }
};

namespace
{
    bool createNrdTextures(Nrd& n, uint32_t width, uint32_t height)
    {
        const nrd::InstanceDesc& desc = *nrd::GetInstanceDesc(*n.instance);
        n.permanentTextures.clear();
        n.transientTextures.clear();
        n.bindingCache->Clear();
        for (uint32_t i = 0; i < desc.permanentPoolSize + desc.transientPoolSize; ++i)
        {
            const bool permanent = i < desc.permanentPoolSize;
            const uint32_t index = permanent ? i : i - desc.permanentPoolSize;
            const nrd::TextureDesc& poolDesc = permanent ? desc.permanentPool[index] : desc.transientPool[index];
            const nvrhi::Format format = nrdFormatToNvrhi(poolDesc.format);
            if (format == nvrhi::Format::UNKNOWN)
            {
                donut::log::warning("NRD: a pool texture of a format that NVRHI doesn't have (%u)", uint32_t(poolDesc.format));
                return false;
            }
            nvrhi::TextureDesc textureDesc;
            // (a pool texture may be at a fraction of the size: NRD's downsample factor)
            textureDesc.width = (width + poolDesc.downsampleFactor - 1) / poolDesc.downsampleFactor;
            textureDesc.height = (height + poolDesc.downsampleFactor - 1) / poolDesc.downsampleFactor;
            textureDesc.format = format;
            textureDesc.dimension = nvrhi::TextureDimension::Texture2D;
            textureDesc.initialState = nvrhi::ResourceStates::ShaderResource;
            textureDesc.keepInitialState = true;
            textureDesc.isUAV = true;
            textureDesc.debugName = std::string("NRD ") + (permanent ? "permanent " : "transient ") + std::to_string(index);
            nvrhi::TextureHandle texture = n.device->createTexture(textureDesc);
            if (!texture)
                return false;
            (permanent ? n.permanentTextures : n.transientTextures).push_back(texture);
        }
        return true;
    }
}

extern "C"
{
    // An NRD instance with the denoisers of the mask (1 SIGMA_SHADOW, 2 REBLUR_DIFFUSE_SPECULAR) for textures of
    // width x height; null (the cause in the log) if NRD, a pool texture or a shader (bin/shaders/nrd) fails.
    DONUT_API Nrd* Donut_CreateNrd(void* device, int denoisers, int width, int height)
    {
        auto n = std::make_unique<Nrd>();
        n->device = static_cast<nvrhi::IDevice*>(device);
        n->bindingCache = std::make_unique<donut::engine::BindingCache>(n->device);
        if (denoisers & NRD_SIGMA_SHADOW)
            n->denoisers.push_back({ nrd::Identifier(NRD_SIGMA_SHADOW), nrd::Denoiser::SIGMA_SHADOW });
        if (denoisers & NRD_REBLUR_DIFFUSE_SPECULAR)
            n->denoisers.push_back({ nrd::Identifier(NRD_REBLUR_DIFFUSE_SPECULAR), nrd::Denoiser::REBLUR_DIFFUSE_SPECULAR });
        if (n->denoisers.empty())
        {
            donut::log::warning("NRD: no denoiser asked for");
            return nullptr;
        }

        const nrd::LibraryDesc& library = *nrd::GetLibraryDesc();
        n->version = std::to_string(library.versionMajor) + "." + std::to_string(library.versionMinor) + "."
            + std::to_string(library.versionBuild);
        nrd::InstanceCreationDesc creation = {};
        creation.denoisers = n->denoisers.data();
        creation.denoisersNum = uint32_t(n->denoisers.size());
        if (nrd::CreateInstance(creation, n->instance) != nrd::Result::SUCCESS)
        {
            donut::log::warning("NRD: the instance can't be made");
            return nullptr;
        }
        const nrd::InstanceDesc& desc = *nrd::GetInstanceDesc(*n->instance);

        n->constantBuffer = n->device->createBuffer(nvrhi::utils::CreateVolatileConstantBufferDesc(
            desc.constantBufferMaxDataSize, "NRD constants", desc.descriptorPoolDesc.setsMaxNum * 4));
        if (!n->constantBuffer)
            return nullptr;
        for (uint32_t i = 0; i < desc.samplersNum; ++i)
        {
            const bool linear = desc.samplers[i] == nrd::Sampler::LINEAR_CLAMP;
            n->samplers.push_back(n->device->createSampler(nvrhi::SamplerDesc()
                .setAllAddressModes(nvrhi::SamplerAddressMode::Clamp)
                .setAllFilters(linear)));
        }

        const std::filesystem::path shaderDirectory = nrdShaderDirectory(n->device->getGraphicsAPI());
        auto fileSystem = std::make_shared<donut::vfs::RootFileSystem>();
        fileSystem->mount("/shaders/nrd", shaderDirectory);
        donut::engine::ShaderFactory shaderFactory(n->device, fileSystem, "/shaders");

        const nvrhi::VulkanBindingOffsets offsets = nvrhi::VulkanBindingOffsets()
            .setSamplerOffset(library.spirvBindingOffsets.samplerOffset)
            .setShaderResourceOffset(library.spirvBindingOffsets.textureOffset)
            .setConstantBufferOffset(library.spirvBindingOffsets.constantBufferOffset)
            .setUnorderedAccessViewOffset(library.spirvBindingOffsets.storageTextureAndBufferOffset);
        const bool vulkan = n->device->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN;

        for (uint32_t i = 0; i < desc.pipelinesNum; ++i)
        {
            const nrd::PipelineDesc& pipelineDesc = desc.pipelines[i];
            // "file|MACRO=value|...": the file is in shaders/nrd, the macros pick the permutation
            const std::string identifier = pipelineDesc.shaderIdentifier;
            std::vector<donut::engine::ShaderMacro> macros;
            const size_t bar = identifier.find('|');
            const std::string fileName = "nrd/" + identifier.substr(0, bar);
            for (size_t at = bar; at != std::string::npos;)
            {
                const size_t next = identifier.find('|', at + 1);
                const std::string item = identifier.substr(at + 1, next == std::string::npos ? next : next - at - 1);
                const size_t equals = item.find('=');
                if (equals == std::string::npos)
                {
                    donut::log::warning("NRD: a shader identifier it can't read (%s)", identifier.c_str());
                    return nullptr;
                }
                macros.emplace_back(item.substr(0, equals), item.substr(equals + 1));
                at = next;
            }

            Nrd::Pipeline pipeline;
            pipeline.shader = shaderFactory.CreateShader(fileName.c_str(), desc.shaderEntryPoint, &macros, nvrhi::ShaderType::Compute);
            if (!pipeline.shader)
            {
                donut::log::warning("NRD: the shader %s isn't in %s", pipelineDesc.shaderIdentifier, shaderDirectory.string().c_str());
                return nullptr;
            }

            nvrhi::BindingLayoutDesc constantsLayout;
            constantsLayout.visibility = nvrhi::ShaderType::Compute;
            constantsLayout.registerSpace = desc.constantBufferAndSamplersSpaceIndex;
            constantsLayout.registerSpaceIsDescriptorSet = vulkan;
            constantsLayout.bindingOffsets = offsets;
            constantsLayout.bindings.push_back(nvrhi::BindingLayoutItem::VolatileConstantBuffer(desc.constantBufferRegisterIndex));
            for (uint32_t s = 0; s < desc.samplersNum; ++s)
                constantsLayout.bindings.push_back(nvrhi::BindingLayoutItem::Sampler(desc.samplersBaseRegisterIndex + s));
            pipeline.constantsLayout = n->device->createBindingLayout(constantsLayout);

            nvrhi::BindingLayoutDesc resourcesLayout;
            resourcesLayout.visibility = nvrhi::ShaderType::Compute;
            resourcesLayout.registerSpace = desc.resourcesSpaceIndex;
            resourcesLayout.registerSpaceIsDescriptorSet = vulkan;
            resourcesLayout.bindingOffsets = offsets;
            for (uint32_t r = 0; r < pipelineDesc.resourceRangesNum; ++r)
            {
                // each range counts its registers from the base: t0.. and u0..
                const nrd::ResourceRangeDesc& range = pipelineDesc.resourceRanges[r];
                for (uint32_t d = 0; d < range.descriptorsNum; ++d)
                {
                    const uint32_t slot = desc.resourcesBaseRegisterIndex + d;
                    resourcesLayout.bindings.push_back(range.descriptorType == nrd::DescriptorType::TEXTURE
                        ? nvrhi::BindingLayoutItem::Texture_SRV(slot) : nvrhi::BindingLayoutItem::Texture_UAV(slot));
                }
            }
            pipeline.resourcesLayout = n->device->createBindingLayout(resourcesLayout);

            nvrhi::ComputePipelineDesc computeDesc;
            computeDesc.bindingLayouts = { pipeline.resourcesLayout, pipeline.constantsLayout };
            computeDesc.CS = pipeline.shader;
            pipeline.pipeline = n->device->createComputePipeline(computeDesc);
            if (!pipeline.constantsLayout || !pipeline.resourcesLayout || !pipeline.pipeline)
            {
                donut::log::warning("NRD: the pipeline of %s can't be made", pipelineDesc.shaderIdentifier);
                return nullptr;
            }
            n->pipelines.push_back(pipeline);
        }

        if (!createNrdTextures(*n, uint32_t(width), uint32_t(height)))
            return nullptr;
        return n.release();
    }

    DONUT_API void Donut_DestroyNrd(Nrd* n)
    {
        delete n;
    }

    // NRD's version ("4.18.0").
    DONUT_API const char* Donut_GetNrdVersion(Nrd* n)
    {
        return n->version.c_str();
    }

    // The pool textures at a new size (the history is gone: the next denoise starts over). 0 if they can't be made.
    DONUT_API int Donut_ResizeNrd(Nrd* n, int width, int height)
    {
        n->device->waitForIdle();
        n->hasPrevious = false;
        return createNrdTextures(*n, uint32_t(width), uint32_t(height)) ? 1 : 0;
    }

    // The frame's view: worldToView and viewToClip (Donut's row-vector matrices, 16 floats; the projection without
    // the jitter), the jitter (render pixels) the scene was drawn with, the render size, the frame's index (one more every
    // frame), reset (no history), the distance past which nothing is denoised and the scene's milliseconds since the
    // last frame (NRD weighs the motion by them; 0: the wall clock's). The previous frame's are kept here. The motion
    // NRD reads (IN_MV) is in render pixels, previous minus current.
    DONUT_API void Donut_SetNrdCommon(Nrd* n, float* worldToView, float* viewToClip, double jitterX, double jitterY,
        int width, int height, int frameIndex, int reset, double denoisingRange, double frameMilliseconds)
    {
        nrd::CommonSettings& c = n->common;
        // (NRD's matrices are column-major with column vectors, which is Donut's row-major with row vectors)
        const bool previous = n->hasPrevious && !reset;
        memcpy(c.worldToViewMatrix, worldToView, sizeof(float) * 16);
        memcpy(c.viewToClipMatrix, viewToClip, sizeof(float) * 16);
        memcpy(c.worldToViewMatrixPrev, previous ? n->worldToViewPrev : worldToView, sizeof(float) * 16);
        memcpy(c.viewToClipMatrixPrev, previous ? n->viewToClipPrev : viewToClip, sizeof(float) * 16);
        c.cameraJitter[0] = float(jitterX);
        c.cameraJitter[1] = float(jitterY);
        c.cameraJitterPrev[0] = previous ? n->jitterPrev[0] : float(jitterX);
        c.cameraJitterPrev[1] = previous ? n->jitterPrev[1] : float(jitterY);
        c.motionVectorScale[0] = 1.0f / float(width);
        c.motionVectorScale[1] = 1.0f / float(height);
        c.motionVectorScale[2] = n->motionViewZ;
        const uint16_t w = uint16_t(width);
        const uint16_t h = uint16_t(height);
        c.resourceSize[0] = c.resourceSizePrev[0] = c.rectSize[0] = c.rectSizePrev[0] = w;
        c.resourceSize[1] = c.resourceSizePrev[1] = c.rectSize[1] = c.rectSizePrev[1] = h;
        c.denoisingRange = float(denoisingRange);
        c.frameIndex = uint32_t(frameIndex);
        c.timeDeltaBetweenFrames = float(frameMilliseconds);
        c.accumulationMode = reset ? nrd::AccumulationMode::CLEAR_AND_RESTART : nrd::AccumulationMode::CONTINUE;
        c.isMotionVectorInWorldSpace = false;
        c.isHistoryConfidenceAvailable = false;
        c.isDisocclusionThresholdMixAvailable = false;
        memcpy(n->worldToViewPrev, worldToView, sizeof(float) * 16);
        memcpy(n->viewToClipPrev, viewToClip, sizeof(float) * 16);
        n->jitterPrev[0] = float(jitterX);
        n->jitterPrev[1] = float(jitterY);
        n->hasPrevious = true;
    }

    // SIGMA's light: the direction to the sun (world).
    DONUT_API void Donut_SetNrdSigma(Nrd* n, double lightX, double lightY, double lightZ)
    {
        n->sigma.lightDirection[0] = float(lightX);
        n->sigma.lightDirection[1] = float(lightY);
        n->sigma.lightDirection[2] = float(lightZ);
    }

    // ReBLUR's hit distance normalization (ReblurSettings::hitDistanceParameters A, B, C), which the caller's
    // REBLUR_FrontEnd_GetNormHitDist must use too. Its outputs' .w is the history length in frames (not the occlusion).
    DONUT_API void Donut_SetNrdReblur(Nrd* n, double hitA, double hitB, double hitC)
    {
        n->reblur.returnHistoryLengthInsteadOfOcclusion = true;
        n->reblur.hitDistanceParameters.A = float(hitA);
        n->reblur.hitDistanceParameters.B = float(hitB);
        n->reblur.hitDistanceParameters.C = float(hitC);
    }

    // ReBLUR's budget: its history at most maxFrames frames (the fast history one less, at most 6) and its pre-pass blur
    // (diffuse 30, specular 50 pixels; prepass 0: none).
    DONUT_API void Donut_SetNrdReblurBudget(Nrd* n, int maxFrames, int prepass)
    {
        n->reblur.maxAccumulatedFrameNum = uint32_t(maxFrames);
        n->reblur.maxFastAccumulatedFrameNum = uint32_t(maxFrames - 1 < 6 ? maxFrames - 1 : 6);
        n->reblur.diffusePrepassBlurRadius = prepass ? 30.0f : 0.0f;
        n->reblur.specularPrepassBlurRadius = prepass ? 50.0f : 0.0f;
    }

    // IN_MV's third component is the view Z's change, previous minus current (NRD's 2.5D motion: moving surfaces keep
    // their history), with on != 0; else NRD takes the motion as 2D.
    DONUT_API void Donut_SetNrdMotionViewZ(Nrd* n, int on)
    {
        n->motionViewZ = on ? 1.0f : 0.0f;
    }

    // The world's origin moved by (x, y, z) since the last Donut_SetNrdCommon (a floating origin's step): the previous
    // view is put in the new coordinates (a point's new coordinates are its old ones minus the step), so the history
    // carries on.
    DONUT_API void Donut_ShiftNrdOrigin(Nrd* n, double x, double y, double z)
    {
        // (row vectors: [p + step, 1] M = [p, 1] M + step's rows 0..2 into row 3)
        float* m = n->worldToViewPrev;
        for (int j = 0; j < 4; ++j)
            m[12 + j] += float(x) * m[j] + float(y) * m[4 + j] + float(z) * m[8 + j];
    }

    // The texture of one of NRD's slots (an nrd::ResourceType: IN_MV, IN_NORMAL_ROUGHNESS, IN_VIEWZ, IN_PENUMBRA,
    // OUT_SHADOW_TRANSLUCENCY ...).
    DONUT_API void Donut_SetNrdResource(Nrd* n, int resourceType, nvrhi::ITexture* texture)
    {
        if (resourceType >= 0 && resourceType < int(nrd::ResourceType::MAX_NUM))
            n->resources[size_t(resourceType)] = texture;
    }

    // Runs the denoisers of the mask (of those the instance has) with the common settings and slots set, recorded
    // into commandList. 0 (the slot in the log) if a slot a dispatch reads or writes isn't set.
    DONUT_API int Donut_DenoiseNrd(Nrd* n, nvrhi::ICommandList* commandList, int denoisers)
    {
        nrd::SetCommonSettings(*n->instance, n->common);
        std::vector<nrd::Identifier> identifiers;
        for (const nrd::DenoiserDesc& d : n->denoisers)
        {
            if (!(denoisers & int(d.identifier)))
                continue;
            identifiers.push_back(d.identifier);
            if (d.denoiser == nrd::Denoiser::SIGMA_SHADOW)
                nrd::SetDenoiserSettings(*n->instance, d.identifier, &n->sigma);
            else
                nrd::SetDenoiserSettings(*n->instance, d.identifier, &n->reblur);
        }
        if (identifiers.empty())
            return 0;

        const nrd::DispatchDesc* dispatches = nullptr;
        uint32_t dispatchCount = 0;
        nrd::GetComputeDispatches(*n->instance, identifiers.data(), uint32_t(identifiers.size()), dispatches, dispatchCount);
        const nrd::InstanceDesc& desc = *nrd::GetInstanceDesc(*n->instance);

        for (uint32_t d = 0; d < dispatchCount; ++d)
        {
            const nrd::DispatchDesc& dispatch = dispatches[d];
            const Nrd::Pipeline& pipeline = n->pipelines[dispatch.pipelineIndex];
            const nrd::PipelineDesc& pipelineDesc = desc.pipelines[dispatch.pipelineIndex];

            nvrhi::BindingSetDesc resourcesSet;
            uint32_t resourceIndex = 0;
            for (uint32_t r = 0; r < pipelineDesc.resourceRangesNum; ++r)
            {
                const nrd::ResourceRangeDesc& range = pipelineDesc.resourceRanges[r];
                for (uint32_t i = 0; i < range.descriptorsNum; ++i, ++resourceIndex)
                {
                    const nrd::ResourceDesc& resource = dispatch.resources[resourceIndex];
                    nvrhi::ITexture* texture = nullptr;
                    if (resource.type == nrd::ResourceType::TRANSIENT_POOL)
                        texture = n->transientTextures[resource.indexInPool];
                    else if (resource.type == nrd::ResourceType::PERMANENT_POOL)
                        texture = n->permanentTextures[resource.indexInPool];
                    else
                        texture = n->resources[size_t(resource.type)];
                    if (!texture)
                    {
                        donut::log::warning("NRD: %s reads or writes slot %u, which isn't set", dispatch.name ? dispatch.name : "a dispatch",
                            uint32_t(resource.type));
                        return 0;
                    }
                    const uint32_t slot = desc.resourcesBaseRegisterIndex + i;
                    resourcesSet.bindings.push_back(range.descriptorType == nrd::DescriptorType::TEXTURE
                        ? nvrhi::BindingSetItem::Texture_SRV(slot, texture) : nvrhi::BindingSetItem::Texture_UAV(slot, texture));
                }
            }

            if (dispatch.name)
                commandList->beginMarker(dispatch.name);
            commandList->writeBuffer(n->constantBuffer, dispatch.constantBufferData, dispatch.constantBufferDataSize);
            nvrhi::BindingSetDesc constantsSet;
            constantsSet.bindings.push_back(nvrhi::BindingSetItem::ConstantBuffer(desc.constantBufferRegisterIndex, n->constantBuffer));
            for (uint32_t s = 0; s < desc.samplersNum; ++s)
                constantsSet.bindings.push_back(nvrhi::BindingSetItem::Sampler(desc.samplersBaseRegisterIndex + s, n->samplers[s]));

            nvrhi::ComputeState state;
            state.pipeline = pipeline.pipeline;
            state.bindings = { n->bindingCache->GetOrCreateBindingSet(resourcesSet, pipeline.resourcesLayout),
                n->bindingCache->GetOrCreateBindingSet(constantsSet, pipeline.constantsLayout) };
            commandList->setComputeState(state);
            commandList->dispatch(dispatch.gridWidth, dispatch.gridHeight);
            if (dispatch.name)
                commandList->endMarker();
        }
        return 1;
    }
}

#else

struct Nrd;

extern "C"
{
    DONUT_API Nrd* Donut_CreateNrd(void* device, int denoisers, int width, int height)
    {
        donut::log::warning("NRD: this build has no NRD (WITH_NRD_SDK)");
        return nullptr;
    }
    DONUT_API void Donut_DestroyNrd(Nrd* n) {}
    DONUT_API const char* Donut_GetNrdVersion(Nrd* n) { return ""; }
    DONUT_API int Donut_ResizeNrd(Nrd* n, int width, int height) { return 0; }
    DONUT_API void Donut_SetNrdCommon(Nrd* n, float* worldToView, float* viewToClip, double jitterX, double jitterY, int width, int height, int frameIndex, int reset, double denoisingRange, double frameMilliseconds) {}
    DONUT_API void Donut_SetNrdSigma(Nrd* n, double lightX, double lightY, double lightZ) {}
    DONUT_API void Donut_SetNrdReblur(Nrd* n, double hitA, double hitB, double hitC) {}
    DONUT_API void Donut_ShiftNrdOrigin(Nrd* n, double x, double y, double z) {}
    DONUT_API void Donut_SetNrdMotionViewZ(Nrd* n, int on) {}
    DONUT_API void Donut_SetNrdReblurBudget(Nrd* n, int maxFrames, int prepass) {}
    DONUT_API void Donut_SetNrdResource(Nrd* n, int resourceType, nvrhi::ITexture* texture) {}
    DONUT_API int Donut_DenoiseNrd(Nrd* n, nvrhi::ICommandList* commandList, int denoisers) { return 0; }
}

#endif
