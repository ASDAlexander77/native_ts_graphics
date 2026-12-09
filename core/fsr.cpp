// AMD FSR upscaling (the FSR SDK's ffx-api, github.com/GPUOpen-LibrariesAndSDKs/FidelityFX-SDK) on NVRHI's devices
// and command lists, for golden_line -rtx's portable path. The SDK's prebuilt, signed loader
// (amd_fidelityfx_loader_dx12.dll / amd_fidelityfx_loader_vk.dll) is loaded at run time from beside the executable,
// so an executable without it still starts (Donut_CreateFsr returns null); the loader finds the upscaler DLL
// (amd_fidelityfx_upscaler_*.dll) beside it. The loader offers the upscaler versions this device can run (FSR 4's ML
// upscaler on AMD's RDNA GPUs that have it, FSR 3 anywhere): the newest by default, or one picked by its index.
//
// The dispatch reads NVRHI's textures natively: their states set and committed through NVRHI first (inputs as
// shader resources, the output as UAV), and NVRHI's bindings cleared after, as the upscaler binds its own.

#include <nvrhi/nvrhi.h>
#include <donut/core/log.h>

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "donut_api.h"

#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
#include <windows.h>
#include <d3d12.h>
#include <ffx_api.h>
#include <ffx_api_loader.h>
#include <ffx_upscale.h>
#include <dx12/ffx_api_dx12.h>

// core/fsr_vk.cpp (the SDK's Vulkan header clashes with its D3D12 one)
ffxApiHeader* FsrCreateVkBackend(nvrhi::IDevice* device, void* getDeviceProcAddr);
void FsrDestroyVkBackend(ffxApiHeader* backend);
void* FsrVkDeviceContext(ffxApiHeader* backend);
FfxApiResource FsrVkResource(nvrhi::ITexture* texture, uint32_t state);
#endif

struct Fsr
{
#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
    nvrhi::IDevice* device = nullptr;
    nvrhi::GraphicsAPI api = nvrhi::GraphicsAPI::D3D12;
    HMODULE module = nullptr;
    ffxFunctions functions = {};
    ffxContext context = nullptr;
    ffxCreateBackendDX12Desc dx12 = {};
    ffxApiHeader* vk = nullptr;
    std::vector<uint64_t> versionIds;
    std::vector<std::string> versionNames;
    std::string active;

    ~Fsr()
    {
        if (vk)
            FsrDestroyVkBackend(vk);
    }
#endif
};

#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
namespace
{
    // The backend's description, chained after the effect's (a fresh copy's header: pNext cleared).
    ffxApiHeader* Backend(Fsr* fsr)
    {
        if (fsr->api == nvrhi::GraphicsAPI::D3D12)
        {
            fsr->dx12.header.pNext = nullptr;
            return &fsr->dx12.header;
        }
        fsr->vk->pNext = nullptr;
        return fsr->vk;
    }

    // vkGetDeviceProcAddr from the Vulkan loader Donut loaded (as core/clas.cpp's).
    void* GetDeviceProcAddr()
    {
        HMODULE loader = GetModuleHandleA("vulkan-1.dll");
        return loader ? reinterpret_cast<void*>(GetProcAddress(loader, "vkGetDeviceProcAddr")) : nullptr;
    }

    // An NVRHI texture as the upscaler's resource, in `state`.
    FfxApiResource Resource(Fsr* fsr, nvrhi::ITexture* texture, uint32_t state)
    {
        if (fsr->api == nvrhi::GraphicsAPI::D3D12)
        {
            auto* resource = static_cast<ID3D12Resource*>(texture->getNativeObject(nvrhi::ObjectTypes::D3D12_Resource).pointer);
            return ffxApiGetResourceDX12(resource, state);
        }
        return FsrVkResource(texture, state);
    }

    void DestroyContext(Fsr* fsr)
    {
        if (fsr->context)
        {
            // (the GPU may still read its resources)
            fsr->device->waitForIdle();
            fsr->functions.DestroyContext(&fsr->context, nullptr);
            fsr->context = nullptr;
        }
    }
}
#endif

extern "C"
{
    // FSR upscaling on the app's device (Donut_GetNvrhiDevice, D3D12 or Vulkan). Null where the FSR SDK's loader isn't
    // beside the executable or offers no upscaler for the device. Free it with Donut_DestroyFsr before the app.
    DONUT_API Fsr* Donut_CreateFsr(void* device)
    {
#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
        auto* nvrhiDevice = static_cast<nvrhi::IDevice*>(device);
        auto fsr = std::make_unique<Fsr>();
        fsr->device = nvrhiDevice;
        fsr->api = nvrhiDevice->getGraphicsAPI();
        void* versionDevice = nullptr;
        const char* loaderName = fsr->api == nvrhi::GraphicsAPI::D3D12 ? "amd_fidelityfx_loader_dx12.dll" : "amd_fidelityfx_loader_vk.dll";
        if (fsr->api == nvrhi::GraphicsAPI::D3D12)
        {
            fsr->module = LoadLibraryA(loaderName);
            fsr->dx12.header.type = FFX_API_CREATE_CONTEXT_DESC_TYPE_BACKEND_DX12;
            fsr->dx12.device = nvrhiDevice->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            versionDevice = fsr->dx12.device;
        }
        else if (fsr->api == nvrhi::GraphicsAPI::VULKAN)
        {
            fsr->vk = FsrCreateVkBackend(nvrhiDevice, GetDeviceProcAddr());
            if (!fsr->vk)
            {
                donut::log::warning("FSR: vkGetDeviceProcAddr isn't to be had from vulkan-1.dll");
                return nullptr;
            }
            fsr->module = LoadLibraryA(loaderName);
            versionDevice = FsrVkDeviceContext(fsr->vk);
        }
        if (!fsr->module)
        {
            // (missing, or a DLL it needs is: the upscaler and loader need the Visual C++ runtime)
            donut::log::warning("FSR: %s can't be loaded (Windows error %lu)", loaderName, GetLastError());
            return nullptr;
        }
        ffxLoadFunctions(&fsr->functions, fsr->module);
        if (!fsr->functions.CreateContext || !fsr->functions.Query || !fsr->functions.Dispatch)
        {
            donut::log::warning("FSR: %s doesn't export the ffx-api functions", loaderName);
            FreeLibrary(fsr->module);
            return nullptr;
        }
        // the upscaler versions offered for this device: the count, then the ids and names
        ffxQueryDescGetVersions query = {};
        query.header.type = FFX_API_QUERY_DESC_TYPE_GET_VERSIONS;
        query.createDescType = FFX_API_CREATE_CONTEXT_DESC_TYPE_UPSCALE;
        query.device = versionDevice;
        uint64_t count = 0;
        query.outputCount = &count;
        fsr->functions.Query(nullptr, &query.header);
        std::vector<const char*> names(count, nullptr);
        fsr->versionIds.resize(count);
        query.versionIds = fsr->versionIds.data();
        query.versionNames = names.data();
        if (count > 0)
            fsr->functions.Query(nullptr, &query.header);
        for (uint64_t i = 0; i < count; i++)
            fsr->versionNames.push_back(names[i] ? names[i] : "");
        if (count == 0)
        {
            donut::log::warning("FSR: the loader offers no upscaler for this device");
            FreeLibrary(fsr->module);
            return nullptr;
        }
        return fsr.release();
#else
        (void)device;
        return nullptr;
#endif
    }

    DONUT_API void Donut_DestroyFsr(Fsr* fsr)
    {
#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
        if (!fsr)
            return;
        DestroyContext(fsr);
        FreeLibrary(fsr->module);
#endif
        delete fsr;
    }

    // The upscaler versions offered (newest first, as the loader lists them) and their names ("FSR 4.1.2", ...).
    DONUT_API int Donut_GetFsrVersionCount(Fsr* fsr)
    {
#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
        return static_cast<int>(fsr->versionNames.size());
#else
        return 0;
#endif
    }

    DONUT_API const char* Donut_GetFsrVersionName(Fsr* fsr, int index)
    {
#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
        if (index >= 0 && index < static_cast<int>(fsr->versionNames.size()))
            return fsr->versionNames[index].c_str();
#endif
        return "";
    }

    // The upscaler for renders up to maxRenderWidth x maxRenderHeight into displayWidth x displayHeight: linear HDR
    // colour, reversed depth, the exposure computed by the upscaler. versionIndex -1: the loader's default (the
    // newest it offers), else that version. Any previous one is destroyed first (the GPU idled). 1 if made.
    DONUT_API int Donut_CreateFsrContext(Fsr* fsr, int maxRenderWidth, int maxRenderHeight, int displayWidth, int displayHeight,
        int versionIndex)
    {
#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
        DestroyContext(fsr);
        fsr->active.clear();
        ffxCreateContextDescUpscale desc = {};
        desc.header.type = FFX_API_CREATE_CONTEXT_DESC_TYPE_UPSCALE;
        desc.flags = FFX_UPSCALE_ENABLE_HIGH_DYNAMIC_RANGE | FFX_UPSCALE_ENABLE_DEPTH_INVERTED | FFX_UPSCALE_ENABLE_AUTO_EXPOSURE;
        desc.maxRenderSize = { static_cast<uint32_t>(maxRenderWidth), static_cast<uint32_t>(maxRenderHeight) };
        desc.maxUpscaleSize = { static_cast<uint32_t>(displayWidth), static_cast<uint32_t>(displayHeight) };
        ffxCreateContextDescUpscaleVersion version = {};
        version.header.type = FFX_API_CREATE_CONTEXT_DESC_TYPE_UPSCALE_VERSION;
        version.version = FFX_UPSCALER_VERSION;
        ffxOverrideVersion override = {};
        override.header.type = FFX_API_DESC_TYPE_OVERRIDE_VERSION;
        desc.header.pNext = &version.header;
        version.header.pNext = Backend(fsr);
        if (versionIndex >= 0)
        {
            if (versionIndex >= static_cast<int>(fsr->versionIds.size()))
                return 0;
            override.versionId = fsr->versionIds[versionIndex];
            override.header.pNext = version.header.pNext;
            version.header.pNext = &override.header;
        }
        ffxReturnCode_t created = fsr->functions.CreateContext(&fsr->context, &desc.header, nullptr);
        if (created != FFX_API_RETURN_OK)
        {
            donut::log::warning("FSR: the upscaler's context can't be made (ffx-api code %u; version %d)", created, versionIndex);
            fsr->context = nullptr;
            return 0;
        }
        ffxQueryGetProviderVersion provider = {};
        provider.header.type = FFX_API_QUERY_DESC_TYPE_GET_PROVIDER_VERSION;
        if (fsr->functions.Query(&fsr->context, &provider.header) == FFX_API_RETURN_OK && provider.versionName)
            fsr->active = provider.versionName;
        return 1;
#else
        (void)fsr; (void)maxRenderWidth; (void)maxRenderHeight; (void)displayWidth; (void)displayHeight; (void)versionIndex;
        return 0;
#endif
    }

    // The name of the version the context runs ("" before one is made).
    DONUT_API const char* Donut_GetFsrActiveVersion(Fsr* fsr)
    {
#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
        return fsr->active.c_str();
#else
        return "";
#endif
    }

    // The render size for a display size at a quality mode (0 native AA, 1 quality, 2 balanced, 3 performance, 4 ultra
    // performance): width | height << 16, 0 if the upscaler gives none.
    DONUT_API int Donut_GetFsrRenderSize(Fsr* fsr, int displayWidth, int displayHeight, int qualityMode)
    {
#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
        uint32_t w = 0;
        uint32_t h = 0;
        ffxQueryDescUpscaleGetRenderResolutionFromQualityMode query = {};
        query.header.type = FFX_API_QUERY_DESC_TYPE_UPSCALE_GETRENDERRESOLUTIONFROMQUALITYMODE;
        query.header.pNext = fsr->context ? nullptr : Backend(fsr);
        query.displayWidth = static_cast<uint32_t>(displayWidth);
        query.displayHeight = static_cast<uint32_t>(displayHeight);
        query.qualityMode = static_cast<uint32_t>(qualityMode);
        query.pOutRenderWidth = &w;
        query.pOutRenderHeight = &h;
        if (fsr->functions.Query(fsr->context ? &fsr->context : nullptr, &query.header) != FFX_API_RETURN_OK)
            return 0;
        return static_cast<int>(w | (h << 16));
#else
        (void)fsr; (void)displayWidth; (void)displayHeight; (void)qualityMode;
        return 0;
#endif
    }

    // The jitter sequence's length the upscaler wants for a render width into a display width.
    DONUT_API int Donut_GetFsrJitterPhaseCount(Fsr* fsr, int renderWidth, int displayWidth)
    {
#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
        int32_t count = 0;
        ffxQueryDescUpscaleGetJitterPhaseCount query = {};
        query.header.type = FFX_API_QUERY_DESC_TYPE_UPSCALE_GETJITTERPHASECOUNT;
        query.header.pNext = fsr->context ? nullptr : Backend(fsr);
        query.renderWidth = static_cast<uint32_t>(renderWidth);
        query.displayWidth = static_cast<uint32_t>(displayWidth);
        query.pOutPhaseCount = &count;
        if (fsr->functions.Query(fsr->context ? &fsr->context : nullptr, &query.header) != FFX_API_RETURN_OK)
            return 0;
        return count;
#else
        (void)fsr; (void)renderWidth; (void)displayWidth;
        return 0;
#endif
    }

    // Upscales color (linear HDR, renderWidth x renderHeight of it) into output (the context's display size), guided by
    // depth (reversed) and motion (render pixels, previous minus current), the jitter the scene was drawn with (render
    // pixels), the frame's time (ms), the camera's planes and vertical field of view (radians). reset: no history. 1
    // if dispatched.
    DONUT_API int Donut_DispatchFsr(Fsr* fsr, nvrhi::ICommandList* commandList, nvrhi::ITexture* color, nvrhi::ITexture* depth, nvrhi::ITexture* motion,
        nvrhi::ITexture* output, double jitterX, double jitterY, int renderWidth, int renderHeight, double frameTimeMs,
        double cameraNear, double cameraFar, double fovY, int reset)
    {
#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
        if (!fsr->context)
            return 0;
        nvrhi::ICommandList* cl = commandList;
        for (nvrhi::ITexture* input : { color, depth, motion })
            cl->setTextureState(input, nvrhi::AllSubresources, nvrhi::ResourceStates::ShaderResource);
        cl->setTextureState(output, nvrhi::AllSubresources, nvrhi::ResourceStates::UnorderedAccess);
        cl->commitBarriers();
        ffxDispatchDescUpscale desc = {};
        desc.header.type = FFX_API_DISPATCH_DESC_TYPE_UPSCALE;
        if (fsr->api == nvrhi::GraphicsAPI::D3D12)
            desc.commandList = cl->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList).pointer;
        else
            desc.commandList = cl->getNativeObject(nvrhi::ObjectTypes::VK_CommandBuffer).pointer;
        desc.color = Resource(fsr, color, FFX_API_RESOURCE_STATE_PIXEL_COMPUTE_READ);
        desc.depth = Resource(fsr, depth, FFX_API_RESOURCE_STATE_PIXEL_COMPUTE_READ);
        desc.motionVectors = Resource(fsr, motion, FFX_API_RESOURCE_STATE_PIXEL_COMPUTE_READ);
        desc.output = Resource(fsr, output, FFX_API_RESOURCE_STATE_UNORDERED_ACCESS);
        desc.jitterOffset = { static_cast<float>(jitterX), static_cast<float>(jitterY) };
        desc.motionVectorScale = { 1.0f, 1.0f };
        desc.renderSize = { static_cast<uint32_t>(renderWidth), static_cast<uint32_t>(renderHeight) };
        desc.upscaleSize = { output->getDesc().width, output->getDesc().height };
        desc.enableSharpening = false;
        desc.sharpness = 0.0f;
        desc.frameTimeDelta = static_cast<float>(frameTimeMs);
        desc.preExposure = 1.0f;
        desc.reset = reset != 0;
        desc.cameraNear = static_cast<float>(cameraNear);
        desc.cameraFar = static_cast<float>(cameraFar);
        desc.cameraFovAngleVertical = static_cast<float>(fovY);
        desc.viewSpaceToMetersFactor = 1.0f;
        ffxReturnCode_t result = fsr->functions.Dispatch(&fsr->context, &desc.header);
        // (the upscaler bound its own descriptor heaps and pipelines)
        cl->clearState();
        if (result != FFX_API_RETURN_OK)
            donut::log::warning("FSR: the dispatch failed (ffx-api code %u)", result);
        return result == FFX_API_RETURN_OK ? 1 : 0;
#else
        (void)fsr; (void)commandList; (void)color; (void)depth; (void)motion; (void)output; (void)jitterX; (void)jitterY;
        (void)renderWidth; (void)renderHeight; (void)frameTimeMs; (void)cameraNear; (void)cameraFar; (void)fovY; (void)reset;
        return 0;
#endif
    }
}
